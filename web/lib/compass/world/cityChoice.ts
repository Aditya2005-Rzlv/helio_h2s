// Mode choice for a city with no fitted local model.
//
// The Singapore model's time sensitivity and nesting are kept. Walking and waiting are weighted
// the way the city's own appraisal practice (or the worldwide range) weighs them, money is turned
// into minutes through a local value of time, and one constant per mode is solved so that the
// model reproduces the city's present mode shares over a mix of trip lengths. A change (a closer
// station, a more frequent bus, a fare, a charge on driving) then moves people between modes.
//
// Seven modes, because motorcycles and auto-rickshaws carry much of the travel in these cities:
//   car | motorcycle | auto-rickshaw | public transport nest (bus, rail) | active nest (walk, cycle)
// A city that records no auto-rickshaw trips is modelled without that mode.
//
// Pure arithmetic on data/assumptions/city_travel.json. A modelled reallocation, not a forecast.

import file from "@/data/assumptions/city_travel.json";

export const CITY_MODES = ["car", "motorcycle", "auto", "bus", "rail", "walk", "cycle"] as const;
export type CityMode = (typeof CITY_MODES)[number];
export type CityShares = Record<CityMode, number>;

type Weights = { walk: number; wait: number; transfer_min: number; label: string; source: string };
interface CityRow {
  name: string;
  country: string;
  weights: "india" | "worldwide";
  currency: string;
  per_usd: number;
  value_of_time_usd_per_hour: number;
  mode_share: Partial<CityShares>;
  /** The city's own mix of trip lengths, where a survey gives one. */
  trip_km?: { km: number[]; share: number[] };
  /** Added to a mode's attraction per unit of log trip length: how its pull grows or fades with distance beyond what time and money explain. */
  distance_terms?: Partial<CityShares>;
  cost_usd: Record<string, number>;
  label: string;
}

const CITIES = file.cities as unknown as Record<string, CityRow>;
type ModeRow = { speed_kmh: number; access_min: number; wait_min: number; interchanges?: number; max_km?: number };
const MODE_ROWS = file.modes as unknown as Record<CityMode, ModeRow>;
const MODE_ROWS_INDIA = file.modes_india as unknown as Partial<Record<CityMode, Partial<ModeRow>>>;
/** Speeds and access times: the general row, with the surveyed Indian values on top for an Indian city. */
const modeRow = (city: CityRow, m: CityMode): ModeRow => (city.country === "India" ? { ...MODE_ROWS[m], ...MODE_ROWS_INDIA[m] } : MODE_ROWS[m]);
const NEST: Record<CityMode, "car" | "motorcycle" | "auto" | "pt" | "active"> = { car: "car", motorcycle: "motorcycle", auto: "auto", bus: "pt", rail: "pt", walk: "active", cycle: "active" };
const LAMBDA = { car: 1, motorcycle: 1, auto: 1, pt: file.reference.lambda.pt, active: file.reference.lambda.active };
/** A mode the city does not record is left out of the choice. Only auto-rickshaws can be absent. */
const present = (city: CityRow, m: CityMode) => m !== "auto" || (city.mode_share.auto ?? 0) > 0;
/** How strongly money counts beside time: the general scale, or the one set for Indian cities. */
const costScale = (city: CityRow) => (city.country === "India" ? (file.reference as unknown as { cost_sensitivity_scale_india?: { value: number } }).cost_sensitivity_scale_india?.value : undefined) ?? file.reference.cost_sensitivity_scale.value;
const tripBins = (city: CityRow) => city.trip_km ?? file.trip_km_bins;
const BETA_TIME = file.reference.time_per_min;

const INDIA_DISTANCE = ((file as unknown as { distance_terms_india?: { terms: Partial<CityShares> } }).distance_terms_india?.terms ?? {}) as Partial<CityShares>;

export const TRAVEL_CITY_IDS = Object.keys(CITIES).filter((id) => id !== "india_default");

/** The parameter row for a city id, or the Indian default for an Indian city without its own row. Null for anything else. */
export function travelCity(id: string, country?: string): (CityRow & { id: string; usesDefault: boolean }) | null {
  const india = (row: CityRow) => (row.country === "India" ? { distance_terms: INDIA_DISTANCE } : {});
  if (CITIES[id] && id !== "india_default") return { ...CITIES[id], ...india(CITIES[id]), id, usesDefault: false };
  if (country === "India") return { ...CITIES.india_default, ...india(CITIES.india_default), id, usesDefault: true };
  return null;
}

/** What a planner can change. Every field is a difference from today. */
export interface CityChange {
  /** Minutes taken off the walk or feeder ride to rail (both ends together). */
  railAccessMinutesSaved?: number;
  /** Minutes taken off the wait for a bus. */
  busWaitMinutesSaved?: number;
  /** Minutes taken off the bus ride per 10 km (a bus lane). */
  busRideMinutesSavedPer10Km?: number;
  /** Fare change for bus and rail, percent (negative is cheaper). */
  farePct?: number;
  /** Fare change for rail alone, percent, on top of farePct. */
  railFarePct?: number;
  /** Charge on each car trip and each motorcycle trip, US dollars. */
  carChargeUsd?: number;
  motorcycleChargeUsd?: number;
  /** Share of motorcycle travel, and of auto-rickshaw travel, that moves to electric vehicles, percent. */
  motorcycleElectricPct?: number;
  autoElectricPct?: number;
  /** Share of travellers the change reaches (0 to 1). The rest behave as today. */
  reach?: number;
}

const beyond = (km: number, limit: number, spread: number) => 1 / (1 + Math.exp(-(km - limit) / spread));

function utilities(city: CityRow, km: number, asc: CityShares, ch: CityChange): CityShares {
  const w = (file.weights as Record<string, Weights>)[city.weights];
  const betaCost = ((BETA_TIME * 60) / city.value_of_time_usd_per_hour) * costScale(city); // per US dollar
  const fare = 1 + (ch.farePct ?? 0) / 100;
  const c = city.cost_usd;
  const out = {} as CityShares;
  for (const m of CITY_MODES) {
    if (!present(city, m)) {
      out[m] = -Infinity;
      continue;
    }
    const row = modeRow(city, m);
    let ride = (km / row.speed_kmh) * 60;
    let access = row.access_min;
    let wait = row.wait_min;
    let cost = 0;
    if (m === "car") cost = c.car_fixed + c.car_per_km * km + (ch.carChargeUsd ?? 0);
    if (m === "motorcycle") cost = c.motorcycle_fixed + c.motorcycle_per_km * km + (ch.motorcycleChargeUsd ?? 0);
    if (m === "auto") cost = c.auto_fixed + c.auto_per_km * km;
    if (m === "bus") {
      cost = (c.bus_fixed + c.bus_per_km * km) * fare;
      wait = Math.max(1, wait - (ch.busWaitMinutesSaved ?? 0));
      ride = Math.max(ride * 0.5, ride - ((ch.busRideMinutesSavedPer10Km ?? 0) * km) / 10);
    }
    if (m === "rail") {
      cost = (c.rail_fixed + c.rail_per_km * km) * fare * (1 + (ch.railFarePct ?? 0) / 100);
      access = Math.max(2, access - (ch.railAccessMinutesSaved ?? 0));
    }
    const publicTransport = m === "bus" || m === "rail";
    const minutes = ride + (publicTransport ? w.walk * access + w.wait * wait + w.transfer_min * (row.interchanges ?? 0) : access + wait);
    let u = asc[m] + BETA_TIME * minutes + betaCost * cost + (city.distance_terms?.[m] ?? 0) * Math.log(km);
    if (row.max_km) u += file.infeasible_penalty * beyond(km, row.max_km, (file.cutoff_spread_km as Record<string, number>)[m]);
    out[m] = u;
  }
  return out;
}

function nested(u: CityShares): CityShares {
  const nests = { car: 0, motorcycle: 0, auto: 0, pt: 0, active: 0 };
  for (const m of CITY_MODES) nests[NEST[m]] += Math.exp(u[m] / LAMBDA[NEST[m]]);
  let denom = 0;
  const top = {} as Record<keyof typeof nests, number>;
  for (const n of Object.keys(nests) as (keyof typeof nests)[]) {
    top[n] = Math.pow(nests[n], LAMBDA[n]);
    denom += top[n];
  }
  const out = {} as CityShares;
  for (const m of CITY_MODES) out[m] = nests[NEST[m]] > 0 ? (top[NEST[m]] / denom) * (Math.exp(u[m] / LAMBDA[NEST[m]]) / nests[NEST[m]]) : 0;
  return out;
}

function sharesOverTrips(city: CityRow, asc: CityShares, ch: CityChange): CityShares {
  const out = Object.fromEntries(CITY_MODES.map((m) => [m, 0])) as CityShares;
  const bins = tripBins(city);
  bins.km.forEach((km, i) => {
    const s = nested(utilities(city, km, asc, ch));
    for (const m of CITY_MODES) out[m] += s[m] * bins.share[i];
  });
  return out;
}

const ascCache = new Map<string, { asc: CityShares; worstMissPp: number }>();

/** One constant per mode, solved so today's shares over the trip-length mix equal the city's own. */
export function solveConstants(city: CityRow & { id: string }): { asc: CityShares; worstMissPp: number } {
  const key = `${city.id}|${JSON.stringify(city.mode_share)}|${city.value_of_time_usd_per_hour}|${costScale(city)}|${JSON.stringify(city.trip_km ?? null)}|${JSON.stringify(city.distance_terms ?? null)}`;
  const hit = ascCache.get(key);
  if (hit) return hit;
  const total = CITY_MODES.reduce((s, m) => s + (city.mode_share[m] ?? 0), 0);
  const target = Object.fromEntries(CITY_MODES.map((m) => [m, present(city, m) ? Math.max(1e-4, (city.mode_share[m] ?? 0) / total) : 0])) as CityShares;
  const asc = Object.fromEntries(CITY_MODES.map((m) => [m, 0])) as CityShares;
  let worst = 1;
  for (let it = 0; it < 400 && worst > 1e-6; it++) {
    const now = sharesOverTrips(city, asc, {});
    worst = 0;
    for (const m of CITY_MODES) {
      if (!present(city, m)) continue;
      asc[m] += 0.7 * Math.log(target[m] / Math.max(now[m], 1e-12));
      worst = Math.max(worst, Math.abs(now[m] - target[m]));
    }
    const shift = asc.car;
    for (const m of CITY_MODES) asc[m] -= shift;
  }
  const out = { asc, worstMissPp: worst * 100 };
  ascCache.set(key, out);
  return out;
}

/** Mode shares at one trip length, for a city row and its solved constants. */
export function sharesAtKm(city: CityRow, km: number, asc: CityShares): CityShares {
  return nested(utilities(city, km, asc, {}));
}

export type TravelCityRow = CityRow & { id: string; usesDefault: boolean };

export interface CityResult {
  city: { id: string; name: string; country: string; usesDefault: boolean };
  before: CityShares;
  after: CityShares;
  /** Percentage points, after minus before. */
  changePp: CityShares;
  people: number;
  tripsPerDay: number;
  /** Daily trips that leave a car or a motorcycle. */
  tripsLeavingPrivateDaily: number;
  /** Tonnes of CO2 a year; positive means less is emitted. */
  co2AvoidedTonnesPerYear: number;
  /** Money collected from charges, US dollars a year. */
  chargeRevenueUsdPerYear: number;
  meanTripKm: number;
}

/** What the change does for `people` residents of the city. */
export function cityEffect(cityId: string, country: string | undefined, change: CityChange, people: number): CityResult | { error: string } {
  const city = travelCity(cityId, country);
  if (!city) return { error: "There are no travel figures for this city." };
  if (!Number.isFinite(people) || people < 0 || people > 50_000_000) return { error: "People must be a number from 0 to 50 million." };
  const lim: [keyof CityChange, number, number][] = [["railAccessMinutesSaved", 0, 30], ["busWaitMinutesSaved", 0, 20], ["busRideMinutesSavedPer10Km", 0, 20], ["farePct", -100, 200], ["railFarePct", -100, 200], ["carChargeUsd", 0, 20], ["motorcycleChargeUsd", 0, 20], ["motorcycleElectricPct", 0, 100], ["autoElectricPct", 0, 100], ["reach", 0, 1]];
  for (const [k, lo, hi] of lim) {
    const v = change[k];
    if (v !== undefined && (!Number.isFinite(v) || v < lo || v > hi)) return { error: `${k} must be between ${lo} and ${hi}.` };
  }
  const { asc } = solveConstants(city);
  const reach = change.reach ?? 1;
  const before = sharesOverTrips(city, asc, {});
  const reached = sharesOverTrips(city, asc, change);
  const after = {} as CityShares, changePp = {} as CityShares;
  for (const m of CITY_MODES) {
    after[m] = before[m] + reach * (reached[m] - before[m]);
    changePp[m] = (after[m] - before[m]) * 100;
  }
  const trips = people * file.trips_per_person_day.value;
  // Emissions and revenue are summed over trip lengths, since long trips emit more.
  const ef = file.emissions_kg_per_passenger_km as unknown as Record<CityMode, number>;
  // Electric vehicles: the chosen share of that mode's travel emits at the electric rate.
  const electric = file.emissions_electric_kg_per_passenger_km as unknown as Partial<Record<CityMode, number>>;
  const efAfter = { ...ef };
  for (const [m, pct] of [["motorcycle", change.motorcycleElectricPct], ["auto", change.autoElectricPct]] as [CityMode, number | undefined][]) {
    const share = (reach * (pct ?? 0)) / 100;
    efAfter[m] = ef[m] * (1 - share) + (electric[m] ?? ef[m]) * share;
  }
  let kgBefore = 0, kgAfter = 0, revenue = 0, meanKm = 0;
  const bins = tripBins(city);
  bins.km.forEach((km, i) => {
    const share = bins.share[i];
    meanKm += km * share;
    const b = nested(utilities(city, km, asc, {})), a = nested(utilities(city, km, asc, change));
    for (const m of CITY_MODES) {
      const am = b[m] + reach * (a[m] - b[m]);
      kgBefore += trips * share * b[m] * km * ef[m];
      kgAfter += trips * share * am * km * efAfter[m];
    }
    revenue += trips * share * reach * (a.car * (change.carChargeUsd ?? 0) + a.motorcycle * (change.motorcycleChargeUsd ?? 0));
  });
  return {
    city: { id: city.id, name: city.name === "Indian city" ? cityId : city.name, country: city.country, usesDefault: city.usesDefault },
    before,
    after,
    changePp,
    people,
    tripsPerDay: trips,
    tripsLeavingPrivateDaily: trips * (before.car + before.motorcycle - after.car - after.motorcycle),
    co2AvoidedTonnesPerYear: ((kgBefore - kgAfter) * 365) / 1000,
    chargeRevenueUsdPerYear: revenue * 365,
    meanTripKm: meanKm,
  };
}
