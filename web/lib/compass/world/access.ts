// Access model: how long residents take to reach a bus stop or a rail station, and how mode
// shares move when that changes.
//
// The corridor model (agentChoice.ts) only contains trips between existing stops, so it cannot
// value a stop or a station that brings transport to people who had none nearby. This module works
// from where people live instead:
//
//   1. Residents are grouped on a grid (cells) from an area's mapped buildings.
//   2. Each cell gets an access time to bus and to rail, in weighted minutes: walking and waiting
//      count for more than riding (data/assumptions/access.json).
//   3. Cells start from shares that differ with their access and average to the area's census
//      shares (constants solved by contraction, the same idea as the planning-area constants).
//   4. A change in access moves each cell's shares by incremental (pivot-point) nested logit:
//        P'(m|k) = P(m|k) e^{dV_m/λ_k} / S_k,   S_k = Σ_{j∈k} P(j|k) e^{dV_j/λ_k}
//        P'(k)   = P(k) S_k^{λ_k} / Σ_l P(l) S_l^{λ_l}
//      which needs only the starting shares and the change in utility, not the full utility.
//
// Everything here is pure (no file access); loaders live in accessData.ts.
//
// Limits: where a new station lets people go is not modelled, only how quickly they reach it.
// Residents who move in because of a station are not modelled. Rail access by feeder bus uses the
// nearest stop only.

import type { Mode, ModeSplit } from "../types";
import { pointToPolylineKm } from "./geo";
import { PARAM_OVERRIDES } from "./agentChoice";

export type LngLat = [number, number];

export interface AccessCell {
  lng: number;
  lat: number;
  /** Residents represented by the cell. */
  people: number;
  /** Of those, residents of public housing blocks (when the building data marks them). */
  hdbPeople?: number;
}

export interface AccessParams {
  /** Walking minutes in ride-minute equivalents; walking to rail and to bus are valued differently. */
  walkWeight: number;
  /** Optional separate weight for the walk to a bus stop (defaults to walkWeight). */
  walkWeightBus?: number;
  waitWeight: number;
  /**
   * Walk-or-feeder choice for reaching rail: P(walk) = 1 / (1 + exp(-(constant + perMetre x extra metres walked))).
   * When absent, residents take whichever is quicker.
   */
  walkChoice?: { constant: number; perMetre: number };
  detourFactor: number;
  transferPenaltyMin: number;
  walkKmh: number;
  busKmh: number;
  busWaitMin: number;
  /**
   * How much further people will walk under cover or shade. A sheltered stretch of a walk is
   * weighted 1 / shelterFactor of an open one. Absent or 1: shelter has no effect.
   */
  shelterFactor?: number;
  /** A walk counts as sheltered where it runs within this distance of a sheltered line. */
  shelterReachKm?: number;
  /** Utility per weighted minute (negative). */
  betaTime: number;
  lambda: { pt: number; active: number };
}

const MODES: Mode[] = ["car", "bus", "mrt", "walk", "cycle"];
const NESTS: Record<"car" | "pt" | "active", Mode[]> = { car: ["car"], pt: ["bus", "mrt"], active: ["walk", "cycle"] };
const KM_PER_DEG_LAT = 110.574;

function kmBetween(a: LngLat, b: LngLat): number {
  const kx = 111.32 * Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180));
  return Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * KM_PER_DEG_LAT);
}

// ---- Cells -------------------------------------------------------------------

function ringAreaAndCentroid(ring: LngLat[]): { areaM2: number; c: LngLat } | null {
  if (ring.length < 3) return null;
  const lat0 = ring[0][1];
  const kx = 111_320 * Math.cos(lat0 * (Math.PI / 180));
  const ky = KM_PER_DEG_LAT * 1000;
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = (ring[i][0] - ring[0][0]) * kx, yi = (ring[i][1] - lat0) * ky;
    const xj = (ring[j][0] - ring[0][0]) * kx, yj = (ring[j][1] - lat0) * ky;
    const f = xj * yi - xi * yj;
    a += f;
    cx += (xi + xj) * f;
    cy += (yi + yj) * f;
  }
  if (Math.abs(a) < 1e-6) return null;
  return { areaM2: Math.abs(a) / 2, c: [ring[0][0] + cx / (3 * a) / kx, lat0 + cy / (3 * a) / ky] };
}

/**
 * Groups an area's residents on a grid. Each building takes a share of the population in
 * proportion to footprint area × height; buildings are then summed by grid cell.
 */
export function buildCells(buildings: { polygon: LngLat[]; height?: number }[], population: number, cellM: number): AccessCell[] {
  const parts: { c: LngLat; w: number }[] = [];
  let total = 0;
  for (const b of buildings) {
    const g = ringAreaAndCentroid(b.polygon ?? []);
    if (!g) continue;
    const w = g.areaM2 * Math.max(3, b.height ?? 3);
    parts.push({ c: g.c, w });
    total += w;
  }
  if (!total || !(population > 0)) return [];
  const lat0 = parts[0].c[1];
  const dLat = cellM / (KM_PER_DEG_LAT * 1000);
  const dLng = cellM / (111_320 * Math.cos(lat0 * (Math.PI / 180)));
  const cells = new Map<string, AccessCell & { w: number }>();
  for (const p of parts) {
    const ix = Math.floor(p.c[0] / dLng), iy = Math.floor(p.c[1] / dLat);
    const key = `${ix}:${iy}`;
    const cur = cells.get(key);
    if (cur) {
      cur.lng = (cur.lng * cur.w + p.c[0] * p.w) / (cur.w + p.w);
      cur.lat = (cur.lat * cur.w + p.c[1] * p.w) / (cur.w + p.w);
      cur.w += p.w;
    } else cells.set(key, { lng: p.c[0], lat: p.c[1], people: 0, w: p.w });
  }
  return [...cells.values()].map((c) => ({ lng: c.lng, lat: c.lat, people: (population * c.w) / total }));
}

/**
 * Residents on the grid with public and private housing kept apart: public-housing residents are
 * placed on the blocks marked as public housing, everyone else on the other buildings. Falls back
 * to one pool when the area has no marked blocks or no other buildings.
 */
export function buildResidentCells(buildings: { polygon: LngLat[]; height?: number; hdb?: boolean }[], population: number, shareHdb: number, cellM: number): AccessCell[] {
  const hdb = buildings.filter((b) => b.hdb), other = buildings.filter((b) => !b.hdb);
  const share = Math.max(0, Math.min(1, shareHdb));
  if (!hdb.length || !other.length || share <= 0 || share >= 1) return buildCells(buildings, population, cellM);
  const a = buildCells(hdb, population * share, cellM), b = buildCells(other, population * (1 - share), cellM);
  if (!a.length || !b.length) return buildCells(buildings, population, cellM);
  return [...a.map((c) => ({ ...c, hdbPeople: c.people })), ...b.map((c) => ({ ...c, hdbPeople: 0 }))];
}

// ---- Access time -------------------------------------------------------------

/** Nearest-point lookup on a coarse grid. Returns straight-line km (Infinity when there are no points). */
export function nearestFinder(points: LngLat[]): (p: LngLat) => number {
  const find = nearestPointFinder(points);
  return (p) => find(p).km;
}

/** As nearestFinder, also returning the point found. */
export function nearestPointFinder(points: LngLat[]): (p: LngLat) => { km: number; at: LngLat | null } {
  if (!points.length) return () => ({ km: Infinity, at: null });
  const STEP = 0.01; // about 1.1 km
  const grid = new Map<string, LngLat[]>();
  for (const q of points) {
    const k = `${Math.floor(q[0] / STEP)}:${Math.floor(q[1] / STEP)}`;
    const list = grid.get(k);
    if (list) list.push(q);
    else grid.set(k, [q]);
  }
  return (p) => {
    const ix = Math.floor(p[0] / STEP), iy = Math.floor(p[1] / STEP);
    let best = Infinity;
    let at: LngLat | null = null;
    for (let r = 1; r <= 40; r++) {
      for (let x = ix - r; x <= ix + r; x++) {
        for (let y = iy - r; y <= iy + r; y++) {
          if (r > 1 && Math.max(Math.abs(x - ix), Math.abs(y - iy)) < r) continue; // inner rings already searched
          const list = grid.get(`${x}:${y}`);
          if (!list) continue;
          for (const q of list) {
            const d = kmBetween(p, q);
            if (d < best) {
              best = d;
              at = q;
            }
          }
        }
      }
      // Anything outside ring r is at least (r - 1) grid steps away.
      if (best <= (r - 1) * STEP * 110) break;
    }
    return { km: best, at };
  };
}

export interface CellAccess {
  /** Weighted minutes to board a bus: the walk to the nearest stop. */
  busMin: number;
  /** Weighted minutes to reach rail: the quicker of walking to a station and a feeder bus. */
  railMin: number;
  /** Straight-line km to the nearest station and stop. */
  stationKm: number;
  stopKm: number;
}

/** A sheltered or shaded line people can walk along, and how complete its cover is (0 to 1). */
export interface Shelter {
  line: LngLat[];
  strength: number;
}

const WALK_SAMPLES = 8;

/**
 * Factor on the walking weight of the straight walk from `from` to `to`: 1 with no shelter, down
 * to 1 / shelterFactor when the whole walk runs beside a fully covered line.
 */
function shelterWeight(from: LngLat, to: LngLat | null, shelters: Shelter[], p: AccessParams): number {
  const f = p.shelterFactor ?? 1;
  if (!to || !shelters.length || f <= 1) return 1;
  const reach = p.shelterReachKm ?? 0.075;
  let cover = 0;
  for (let i = 0; i < WALK_SAMPLES; i++) {
    const t = (i + 0.5) / WALK_SAMPLES;
    const q: LngLat = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
    let best = 0;
    for (const s of shelters) if (s.line.length >= 2 && pointToPolylineKm(q, s.line) <= reach) best = Math.max(best, s.strength);
    cover += best;
  }
  cover /= WALK_SAMPLES;
  return 1 - cover * (1 - 1 / f);
}

/** Access times for every cell given the stops and stations that exist, and any sheltered walks. */
export function accessTimes(cells: AccessCell[], stations: LngLat[], stops: LngLat[], p: AccessParams, shelters: Shelter[] = []): CellAccess[] {
  const findStation = nearestPointFinder(stations);
  const findStop = nearestPointFinder(stops);
  const walkMin = (km: number) => ((km * p.detourFactor) / p.walkKmh) * 60;
  const rideMin = (km: number) => ((km * p.detourFactor) / p.busKmh) * 60;
  return cells.map((c) => {
    const here: LngLat = [c.lng, c.lat];
    const station = findStation(here), stop = findStop(here);
    const stationKm = station.km, stopKm = stop.km;
    const busMin = (p.walkWeightBus ?? p.walkWeight) * shelterWeight(here, stop.at, shelters, p) * walkMin(stopKm);
    const walkToRail = p.walkWeight * shelterWeight(here, station.at, shelters, p) * walkMin(stationKm);
    // Feeder: walk to the nearest stop, wait, ride about as far as the station, change.
    const feeder = busMin + p.waitWeight * p.busWaitMin + rideMin(stationKm) + p.transferPenaltyMin;
    let railMin = Math.min(walkToRail, feeder);
    if (p.walkChoice && Number.isFinite(walkToRail) && Number.isFinite(feeder)) {
      // Share who walk falls smoothly with the extra distance walking costs over taking the feeder.
      const extraM = Math.max(0, stationKm - stopKm) * p.detourFactor * 1000;
      const pWalk = 1 / (1 + Math.exp(-(p.walkChoice.constant + p.walkChoice.perMetre * extraM)));
      railMin = pWalk * walkToRail + (1 - pWalk) * feeder;
    }
    return { busMin, railMin, stationKm, stopKm };
  });
}

// ---- Shares ------------------------------------------------------------------

/** Incremental (pivot-point) nested logit: new shares from starting shares and a change in utility. */
export function pivotShares(base: ModeSplit, dV: Partial<Record<Mode, number>>, lambda: { pt: number; active: number }): ModeSplit {
  const lam = { car: 1, pt: lambda.pt, active: lambda.active };
  const out = {} as ModeSplit;
  const nestTerm: Record<string, number> = {};
  const within: Record<string, number[]> = {};
  let denom = 0;
  for (const k of Object.keys(NESTS) as (keyof typeof NESTS)[]) {
    const ms = NESTS[k];
    const pk = ms.reduce((s, m) => s + base[m], 0);
    if (pk <= 0) {
      nestTerm[k] = 0;
      within[k] = ms.map(() => 0);
      continue;
    }
    const terms = ms.map((m) => (base[m] / pk) * Math.exp((dV[m] ?? 0) / lam[k]));
    const S = terms.reduce((a, b) => a + b, 0);
    within[k] = terms.map((t) => t / S);
    nestTerm[k] = pk * Math.pow(S, lam[k]);
    denom += nestTerm[k];
  }
  for (const k of Object.keys(NESTS) as (keyof typeof NESTS)[]) NESTS[k].forEach((m, i) => (out[m] = denom > 0 ? (nestTerm[k] / denom) * within[k][i] : 0));
  return out;
}

/** Gain in expected utility per trip from a change in utility (the change in the nested logsum). */
export function pivotGain(base: ModeSplit, dV: Partial<Record<Mode, number>>, lambda: { pt: number; active: number }): number {
  const lam = { car: 1, pt: lambda.pt, active: lambda.active };
  let denom = 0;
  for (const k of Object.keys(NESTS) as (keyof typeof NESTS)[]) {
    const ms = NESTS[k];
    const pk = ms.reduce((s, m) => s + base[m], 0);
    if (pk <= 0) continue;
    const S = ms.reduce((a, m) => a + (base[m] / pk) * Math.exp((dV[m] ?? 0) / lam[k]), 0);
    denom += pk * Math.pow(S, lam[k]);
  }
  return denom > 0 ? Math.log(denom) : 0;
}

function accessUtility(a: CellAccess, p: AccessParams): Partial<Record<Mode, number>> {
  // Follows the uncertainty override on time sensitivity, like the corridor model.
  const beta = p.betaTime * PARAM_OVERRIDES.betaTimeMult;
  return { bus: beta * a.busMin, mrt: beta * a.railMin };
}

function weightedMean(cells: AccessCell[], shares: ModeSplit[]): ModeSplit {
  const out = { car: 0, bus: 0, mrt: 0, walk: 0, cycle: 0 } as ModeSplit;
  let n = 0;
  cells.forEach((c, i) => {
    n += c.people;
    for (const m of MODES) out[m] += shares[i][m] * c.people;
  });
  for (const m of MODES) out[m] = n ? out[m] / n : 0;
  return out;
}

/**
 * Starting shares per cell. Cells differ by their access time and their population-weighted mean
 * equals the area's shares. The per-mode constants are found by contraction: add
 * ln(target / current) until the mean matches.
 */
export function cellBaseShares(cells: AccessCell[], access: CellAccess[], area: ModeSplit, p: AccessParams): ModeSplit[] {
  const total = cells.reduce((s, c) => s + c.people, 0) || 1;
  const mean = { bus: 0, mrt: 0 };
  cells.forEach((c, i) => {
    mean.bus += (access[i].busMin * c.people) / total;
    mean.mrt += (access[i].railMin * c.people) / total;
  });
  const rel = access.map((a) => ({ bus: p.betaTime * (a.busMin - mean.bus), mrt: p.betaTime * (a.railMin - mean.mrt) }));
  const k: Record<Mode, number> = { car: 0, bus: 0, mrt: 0, walk: 0, cycle: 0 };
  let shares: ModeSplit[] = [];
  for (let it = 0; it < 200; it++) {
    shares = rel.map((r) => pivotShares(area, { car: k.car, bus: r.bus + k.bus, mrt: r.mrt + k.mrt, walk: k.walk, cycle: k.cycle }, p.lambda));
    const now = weightedMean(cells, shares);
    let worst = 0;
    for (const m of MODES) {
      if (area[m] <= 0 || now[m] <= 0) continue;
      const step = Math.log(area[m] / now[m]);
      k[m] += step;
      worst = Math.max(worst, Math.abs(step));
    }
    if (worst < 1e-10) break;
  }
  return shares;
}

export interface AccessChangeResult {
  before: ModeSplit;
  after: ModeSplit;
  /** Change in share, percentage points. */
  changePp: Record<Mode, number>;
  residents: number;
  /** Residents whose weighted access time to rail or bus fell by at least one minute. */
  residentsGaining: number;
  /** Mean weighted minutes saved among those residents. */
  meanMinutesSaved: number;
  /** Mean gain in expected utility per resident trip (divide by the cost coefficient for money). */
  meanUtilityGain: number;
  /** Residents within 400 m and 800 m (straight line) of a station, before and after. */
  nearRail: { m400: [number, number]; m800: [number, number] };
  /** Per cell, in the order of the cells: weighted minutes saved, gain in expected utility, and change in car share. */
  cells: { minutesSaved: number[]; gain: number[]; carChange: number[] };
}

/**
 * The effect of adding stops or stations on an area's mode shares. `area` is the share that holds
 * in the world described by `stations` and `stops`; the result compares it with the world that
 * also has `added`.
 */
export function accessChange(
  cells: AccessCell[],
  area: ModeSplit,
  world: { stations: LngLat[]; stops: LngLat[] },
  added: { stations?: LngLat[]; stops?: LngLat[]; shelters?: Shelter[] },
  p: AccessParams,
): AccessChangeResult {
  const a0 = accessTimes(cells, world.stations, world.stops, p);
  const a1 = accessTimes(cells, [...world.stations, ...(added.stations ?? [])], [...world.stops, ...(added.stops ?? [])], p, added.shelters ?? []);
  const base = cellBaseShares(cells, a0, area, p);
  let gain = 0, gainN = 0;
  const perCell = { minutesSaved: [] as number[], gain: [] as number[], carChange: [] as number[] };
  const next = base.map((s, i) => {
    const u0 = accessUtility(a0[i], p), u1 = accessUtility(a1[i], p);
    const dV = { bus: u1.bus! - u0.bus!, mrt: u1.mrt! - u0.mrt! };
    const g = pivotGain(s, dV, p.lambda);
    gain += g * cells[i].people;
    gainN += cells[i].people;
    const after = pivotShares(s, dV, p.lambda);
    perCell.gain.push(g);
    perCell.minutesSaved.push(Math.max(0, a0[i].railMin - a1[i].railMin, a0[i].busMin - a1[i].busMin));
    perCell.carChange.push(after.car - s.car);
    return after;
  });
  const before = weightedMean(cells, base), after = weightedMean(cells, next);
  let residents = 0, gaining = 0, saved = 0;
  const near = { m400: [0, 0] as [number, number], m800: [0, 0] as [number, number] };
  cells.forEach((c, i) => {
    residents += c.people;
    const d = Math.max(a0[i].railMin - a1[i].railMin, a0[i].busMin - a1[i].busMin);
    if (d >= 1) {
      gaining += c.people;
      saved += d * c.people;
    }
    if (a0[i].stationKm <= 0.4) near.m400[0] += c.people;
    if (a1[i].stationKm <= 0.4) near.m400[1] += c.people;
    if (a0[i].stationKm <= 0.8) near.m800[0] += c.people;
    if (a1[i].stationKm <= 0.8) near.m800[1] += c.people;
  });
  const changePp = {} as Record<Mode, number>;
  for (const m of MODES) changePp[m] = (after[m] - before[m]) * 100;
  return { before, after, changePp, residents, residentsGaining: gaining, meanMinutesSaved: gaining ? saved / gaining : 0, meanUtilityGain: gainN ? gain / gainN : 0, nearRail: near, cells: perCell };
}

// ---- Use by the timeline simulation --------------------------------------------

/** Everything the simulation needs to value new stops and stations in one area. */
export interface AccessContext {
  cells: AccessCell[];
  /** Mode shares that hold today. */
  area: ModeSplit;
  stations: LngLat[];
  stops: LngLat[];
  /** Trips a day made by the residents whose shares these are (commuters x 2). */
  tripsDaily: number;
  /** A sample of the area's residents with a home cell each (accessData.ts), for asking who gains. */
  people?: { list: Person[]; weight: number };
  /** Mean length of those trips, km. When absent the simulation uses its corridors' mean length. */
  tripKm?: number;
  params: AccessParams;
  /**
   * The same for people who work in the area: where their jobs are, the modes they arrive by, and
   * their trips. A new station shortens the last leg of their journey as it shortens the first leg
   * of a resident's.
   */
  work?: AccessContext;
}

/** One sampled resident. Not a real person: drawn from the survey's tables. */
export interface Person {
  age: number;
  /** Household income from work below S$3,000 a month. */
  lowIncome: boolean;
  /** Lives in public housing. */
  hdb: boolean;
  /** Travels to work. */
  commutes: boolean;
  /** Index of the home cell. */
  cell: number;
}

export interface GroupGain {
  /** Share of all residents in the group. */
  shareOfPeople: number;
  /** Share of the total gain that goes to the group. Above shareOfPeople: the change favours them. */
  shareOfGain: number;
  /** People in the group at least a minute closer to a stop or station. */
  closer: number;
}

export interface WhoGains {
  /** Residents at least a weighted minute closer to a stop or station. */
  residentsCloser: number;
  /** Commuters expected to leave the car. */
  commutersLeavingCar: number;
  seniors: GroupGain;
  lowIncome: GroupGain;
  publicHousing: GroupGain;
  /** Sampled residents behind these figures, and how many real residents each stands for. */
  sample: number;
  weight: number;
  /** False when fewer than thirty sampled residents gain: the group shares are then too noisy to quote. */
  sharesReliable: boolean;
}

/** Who gains from a change in access, from the area's sampled residents. Null when there are none or nothing changed. */
export function whoGains(ctx: AccessContext, r: AccessChangeResult): WhoGains | null {
  const people = ctx.people;
  if (!people?.list.length) return null;
  const total = { n: 0, gain: 0, closer: 0, leaving: 0, gainers: 0 };
  const group = () => ({ n: 0, gain: 0, closer: 0 });
  const g = { seniors: group(), lowIncome: group(), publicHousing: group() };
  for (const person of people.list) {
    const raw = r.cells.gain[person.cell] ?? 0;
    const gain = raw > 1e-9 ? raw : 0;
    const closer = (r.cells.minutesSaved[person.cell] ?? 0) >= 1 ? 1 : 0;
    total.n++;
    total.gain += gain;
    if (gain > 0) total.gainers++;
    total.closer += closer;
    if (person.commutes) total.leaving += Math.max(0, -(r.cells.carChange[person.cell] ?? 0));
    for (const [key, isIn] of [["seniors", person.age >= 65], ["lowIncome", person.lowIncome], ["publicHousing", person.hdb]] as const) {
      if (!isIn) continue;
      g[key].n++;
      g[key].gain += gain;
      g[key].closer += closer;
    }
  }
  if (total.gain <= 0) return null;
  const w = people.weight;
  const out = (x: { n: number; gain: number; closer: number }): GroupGain => ({ shareOfPeople: x.n / total.n, shareOfGain: x.gain / total.gain, closer: Math.round(x.closer * w) });
  return {
    residentsCloser: Math.round(total.closer * w),
    commutersLeavingCar: Math.round(total.leaving * w),
    seniors: out(g.seniors),
    lowIncome: out(g.lowIncome),
    publicHousing: out(g.publicHousing),
    sample: total.n,
    weight: w,
    sharesReliable: total.gainers >= 30,
  };
}

const effectCache = new WeakMap<AccessContext, Map<string, AccessChangeResult>>();

/** accessChange for a context, remembered per set of added points. */
export function accessEffect(ctx: AccessContext, added: { stations: LngLat[]; stops: LngLat[]; shelters?: Shelter[] }): AccessChangeResult {
  const key = JSON.stringify([added.stations, added.stops, added.shelters ?? [], PARAM_OVERRIDES.betaTimeMult]);
  let m = effectCache.get(ctx);
  if (!m) effectCache.set(ctx, (m = new Map()));
  let r = m.get(key);
  if (!r) {
    r = accessChange(ctx.cells, ctx.area, { stations: ctx.stations, stops: ctx.stops }, added, ctx.params);
    if (m.size > 200) m.clear();
    m.set(key, r);
  }
  return r;
}

const contexts = new Map<string, AccessContext | null>();

/** The access context of an area once loaded (accessData.ts), or null. */
export function accessContext(areaId: string): AccessContext | null {
  return contexts.get(areaId) ?? null;
}
export function hasAccessContext(areaId: string): boolean {
  return contexts.has(areaId);
}
export function setAccessContext(areaId: string, ctx: AccessContext | null): void {
  contexts.set(areaId, ctx);
}
