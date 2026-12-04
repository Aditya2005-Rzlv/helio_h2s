// The borrowed-behaviour city travel model against what happened when fares changed and against
// surveys of what metro riders used before. Published figures are in data/backtests/observed.json.
// Nothing is fitted to these figures: this prints the model beside each figure and the size of the miss.
// Run: npx tsx scripts/backtest-city-travel.ts
import { CITY_MODES, cityEffect, sharesAtKm, solveConstants, travelCity, type CityChange, type CityResult } from "../lib/compass/world/cityChoice";
import survey from "../data/india/travel_survey_2025_26.json";
import observed from "../data/backtests/observed.json";

type Row = (typeof observed.city_travel.rows)[number];
const seen = Object.fromEntries(observed.city_travel.rows.map((r) => [r.id, r])) as Record<string, Row>;
const run = (city: string, ch: CityChange) => cityEffect(city, undefined, { ...ch, reach: 1 }, 1_000_000) as CityResult;
const railChangePct = (r: CityResult) => (r.after.rail / r.before.rail - 1) * 100;
const f = (x: number, d = 1) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;
let scored = 0, close = 0;
const line = (what: string, model: number, lo: number, hi: number, unit: string, checked: boolean, why = "figure not read at source; not scored") => {
  // A single surveyed figure counts as matched within 5 points; a range, when the model is inside it.
  const inside = lo === hi ? Math.abs(model - lo) <= 5 : model >= Math.min(lo, hi) && model <= Math.max(lo, hi);
  const nearest = Math.abs(model - lo) < Math.abs(model - hi) ? lo : hi;
  if (checked) {
    scored++;
    if (inside) close++;
  }
  const range = lo === hi ? f(lo) : `${f(lo)} to ${f(hi)}`;
  console.log(`  ${what.padEnd(64)} seen ${range.padStart(15)} ${unit.padEnd(8)} model ${f(model).padStart(7)}   ${inside ? (lo === hi ? "within 5 points" : "inside") : `off by ${f(model - nearest)}`}${checked ? "" : `   (${why})`}`);
};

console.log("Fares");
const cap = run("bangkok", { railFarePct: seen.bangkok_cap_fare.value });
line(`Bangkok: rail fare paid per rider ${f(seen.bangkok_cap_fare.value)}%, rail riders`, railChangePct(cap), seen.bangkok_cap_riders_5m.value, seen.bangkok_cap_riders_year.value, "%", false, "the cost scale was set to this figure; not scored");
const up = run("bangkok", { railFarePct: 10 }), down = run("bangkok", { railFarePct: -10 });
const railEl = Math.log(up.after.rail / down.after.rail) / Math.log(1.1 / 0.9);
line("Bangkok: rail's own fare elasticity", railEl, seen.bangkok_fare_elasticity_low.value, seen.bangkok_fare_elasticity_high.value, "", true);
console.log(`  ${"".padEnd(64)} the elevated railway alone was measured at ${seen.bangkok_bts_fare_elasticity.value}; the cap implies ${(Math.log(1 + seen.bangkok_cap_riders_5m.value / 100) / Math.log(1 + seen.bangkok_cap_fare.value / 100)).toFixed(2)} to ${(Math.log(1 + seen.bangkok_cap_riders_year.value / 100) / Math.log(1 + seen.bangkok_cap_fare.value / 100)).toFixed(2)}`);
line(`Delhi: metro fare ${f(seen.delhi_hike_fare.value)}%, metro riders`, railChangePct(run("delhi-ncr", { railFarePct: seen.delhi_hike_fare.value })), seen.delhi_hike_riders.value, seen.delhi_hike_riders.value, "%", false, "the India cost scale was set to this figure; not scored");
line(`Bengaluru: metro fare ${f(seen.bengaluru_hike_fare.value)}%, metro riders`, railChangePct(run("bengaluru", { railFarePct: seen.bengaluru_hike_fare.value })), seen.bengaluru_hike_riders.value, seen.bengaluru_hike_riders.value, "%", false);

// What new rail riders used before: bring a station 8 minutes closer and see where rail's gain comes from.
console.log("\nWhat rail's new riders used before");
for (const [city, rows] of [["delhi-ncr", [["bus", "delhi_from_bus"], ["private", "delhi_from_private"]]], ["mumbai", [["bus", "mumbai_from_bus"], ["motorcycle", "mumbai_from_two_wheeler"]]]] as const) {
  const r = run(city, { railAccessMinutesSaved: 8 });
  const gain = r.changePp.rail;
  const from = (k: string) => (k === "private" ? -(r.changePp.car + r.changePp.motorcycle) : -r.changePp[k as "bus"]) / gain * 100;
  for (const [k, id] of rows) line(`${r.city.name}: share of new rail riders who came from ${k === "private" ? "car or motorcycle" : k}`, from(k), seen[id].value, seen[id].value, "%", true);
  console.log(`  ${"".padEnd(64)} model: ${CITY_MODES.filter((m) => m !== "rail").map((m) => `${m} ${(-r.changePp[m] / gain * 100).toFixed(0)}%`).join(", ")}`);
}
console.log("  The Mumbai survey has 26.4% coming from suburban trains, which the model counts as rail already.");

// Mode by trip length in ten Indian cities. One constant per mode is solved to each city's overall
// shares on the trips that record a distance; the shares at each trip length are then the model's own
// and are compared with the survey. "No model" predicts the city's overall share at every length.
console.log("\nIndia: who uses what at each trip length (National Household Travel Survey 2025-26)");
let cells = 0, within = 0, errModel = 0, errFlat = 0;
const byMode: Record<string, { n: number; model: number; flat: number }> = {};
for (const [id, c] of Object.entries(survey.cities)) {
  if (id === "india_default") continue;
  const base = travelCity(id)!;
  const row = { ...base, mode_share: c.mode_share_distance_trips, trip_km: { km: c.trip_km.km, share: c.trip_km.share } };
  const { asc } = solveConstants(row);
  let cityCells = 0, cityModel = 0, cityFlat = 0, cityWithin = 0;
  for (const band of c.mode_share_by_km) {
    if (band.n < 150) continue;
    const model = sharesAtKm(row, band.km, asc);
    for (const m of CITY_MODES) {
      const seenPct = (band.share as Record<string, number>)[m] * 100, flat = (c.mode_share_distance_trips as Record<string, number>)[m] * 100;
      const e = Math.abs(model[m] * 100 - seenPct), e0 = Math.abs(flat - seenPct);
      cityCells++; cityModel += e; cityFlat += e0; if (e <= 5) cityWithin++;
      const t = (byMode[m] ??= { n: 0, model: 0, flat: 0 }); t.n++; t.model += e; t.flat += e0;
    }
  }
  cells += cityCells; within += cityWithin; errModel += cityModel; errFlat += cityFlat;
  console.log(`  ${c.name.padEnd(10)} ${String(cityCells).padStart(3)} shares compared   model off by ${(cityModel / cityCells).toFixed(1)} points on average   no model ${(cityFlat / cityCells).toFixed(1)}   within 5 points: ${cityWithin}`);
}
console.log(`  All ten    ${cells} shares compared   model off by ${(errModel / cells).toFixed(1)} points on average   no model ${(errFlat / cells).toFixed(1)}   within 5 points: ${within} (${((within / cells) * 100).toFixed(0)}%)`);
console.log(`  By mode, average miss in points (model, no model): ${CITY_MODES.map((m) => `${m} ${(byMode[m].model / byMode[m].n).toFixed(1)}, ${(byMode[m].flat / byMode[m].n).toFixed(1)}`).join("; ")}`);
const delhiRow = survey.cities["delhi-ncr"], dBase = travelCity("delhi-ncr")!;
const dRow = { ...dBase, mode_share: delhiRow.mode_share_distance_trips, trip_km: { km: delhiRow.trip_km.km, share: delhiRow.trip_km.share } }, dAsc = solveConstants(dRow).asc;
console.log("  Delhi in full (survey, model), percent of trips of that length:");
for (const band of delhiRow.mode_share_by_km) {
  const model = sharesAtKm(dRow, band.km, dAsc);
  console.log(`    about ${String(band.km).padStart(2)} km (${band.n} trips): ${CITY_MODES.map((m) => `${m} ${((band.share as Record<string, number>)[m] * 100).toFixed(0)}, ${(model[m] * 100).toFixed(0)}`).join("; ")}`);
}

const bkk = run("bangkok", {}).before, motor = bkk.car + bkk.motorcycle + bkk.bus + bkk.rail, s = observed.city_travel.mode_share_surveys.bangkok.share;
console.log("\nToday's mode shares used by the model against a travel survey");
console.log(`  Bangkok private vehicles, of motorised trips: model ${((bkk.car + bkk.motorcycle) / motor * 100).toFixed(1)}%   2022 survey ${s.private}%`);
console.log(`  Bangkok public transport, of motorised trips: model ${((bkk.bus + bkk.rail) / motor * 100).toFixed(1)}%   2022 survey ${s.public}%`);

console.log(`\n${close} of ${scored} scored comparisons fall inside what was seen`);
