// Fits how each mode's pull changes with trip length in Indian cities, beyond what travel time and
// money already explain, from the National Household Travel Survey 2025-26 summary in
// data/india/travel_survey_2025_26.json.
//
// One number per mode (car is the reference) multiplies the log of trip length. The numbers are shared
// by every city. They are fitted on seven cities and scored on three that the fit never sees.
// Run: npx tsx scripts/fit-india-distance.ts          (prints the fit and the held-out score)
//      npx tsx scripts/fit-india-distance.ts --write  (also stores the terms in city_travel.json)
import fs from "node:fs";
import path from "node:path";
import { CITY_MODES, sharesAtKm, solveConstants, travelCity, type CityMode, type CityShares } from "../lib/compass/world/cityChoice";
import survey from "../data/india/travel_survey_2025_26.json";

const HELD_OUT = ["bengaluru", "kolkata", "jaipur"];
const MIN_TRIPS = 150;
const FREE = CITY_MODES.filter((m) => m !== "car");
type Terms = Partial<CityShares>;
const cities = Object.entries(survey.cities).filter(([id]) => id !== "india_default");
const train = cities.filter(([id]) => !HELD_OUT.includes(id)), test = cities.filter(([id]) => HELD_OUT.includes(id));

function rowFor(id: string, c: (typeof cities)[number][1], terms: Terms) {
  return { ...travelCity(id)!, mode_share: c.mode_share_distance_trips, trip_km: { km: c.trip_km.km, share: c.trip_km.share }, distance_terms: terms };
}

/** Information lost by using the model's shares in place of the survey's, and the average miss in points. */
function score(set: typeof cities, terms: Terms) {
  let loss = 0, miss = 0, cells = 0, within = 0;
  for (const [id, c] of set) {
    const row = rowFor(id, c, terms);
    const { asc } = solveConstants(row);
    c.mode_share_by_km.forEach((band, i) => {
      if (band.n < MIN_TRIPS) return;
      const model = sharesAtKm(row, band.km, asc);
      for (const m of CITY_MODES) {
        const seen = (band.share as Record<string, number>)[m];
        if (seen > 0) loss += c.trip_km.share[i] * seen * Math.log(seen / Math.max(model[m], 1e-9));
        const e = Math.abs(model[m] - seen) * 100;
        miss += e;
        cells++;
        if (e <= 5) within++;
      }
    });
  }
  return { loss: loss / set.length, miss: miss / cells, cells, within };
}

// Coordinate search with a shrinking step: small, smooth problem, six numbers.
const terms: Record<string, number> = Object.fromEntries(CITY_MODES.map((m) => [m, 0]));
let best = score(train, terms).loss;
for (let step = 0.8; step >= 0.0125; step /= 2) {
  let moved = true;
  for (let pass = 0; pass < 30 && moved; pass++) {
    moved = false;
    for (const m of FREE) {
      for (const d of [step, -step]) {
        const trial = { ...terms, [m]: terms[m] + d };
        const l = score(train, trial).loss;
        if (l < best - 1e-7) {
          terms[m] = trial[m];
          best = l;
          moved = true;
        }
      }
    }
  }
}
for (const m of CITY_MODES) terms[m] = Math.round(terms[m] * 1000) / 1000;

const none: Terms = {};
const line = (name: string, set: typeof cities) => {
  const a = score(set, none), b = score(set, terms);
  console.log(`  ${name.padEnd(34)} ${String(b.cells).padStart(3)} shares   average miss ${a.miss.toFixed(1)} -> ${b.miss.toFixed(1)} points   within 5 points ${a.within} -> ${b.within}`);
  return { before: a, after: b };
};
console.log("Distance terms (per unit of log km; car is the reference):");
console.log("  " + CITY_MODES.map((m: CityMode) => `${m} ${terms[m] >= 0 ? "+" : ""}${terms[m].toFixed(3)}`).join("   "));
console.log("\nMode shares by trip length, before and after the terms:");
const tr = line(`fitted on ${train.map(([, c]) => c.name).join(", ")}`.slice(0, 34), train);
const te = line(`held out: ${test.map(([, c]) => c.name).join(", ")}`, test);
for (const [id, c] of test) line(`  ${c.name}`, [[id, c]] as typeof cities);

if (process.argv.includes("--write")) {
  const file = path.join(process.cwd(), "data/assumptions/city_travel.json");
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  json.distance_terms_india = {
    label: "fitted",
    source: `Fitted to mode shares by trip length in ${train.map(([, c]) => c.name).join(", ")} (National Household Travel Survey 2025-26; data/india/travel_survey_2025_26.json), and scored on ${test.map(([, c]) => c.name).join(", ")}, which the fit did not see: the average miss there fell from ${te.before.miss.toFixed(1)} to ${te.after.miss.toFixed(1)} percentage points. scripts/fit-india-distance.ts.`,
    terms,
    fit: { cities: train.map(([id]) => id), average_miss_points: Number(tr.after.miss.toFixed(2)) },
    held_out: { cities: HELD_OUT, average_miss_points_before: Number(te.before.miss.toFixed(2)), average_miss_points: Number(te.after.miss.toFixed(2)), shares_compared: te.after.cells, within_5_points: te.after.within },
  };
  fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n");
  console.log("\nStored in data/assumptions/city_travel.json");
}
