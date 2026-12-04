// food-calibration-effect.ts: what switching the engine to survey-based household values would change.
//
// Run: npx tsx scripts/food-calibration-effect.ts [district name ...]
// Runs the engine twice per district, once with the assumed values in lib/food/params.ts and once
// with the recommended calibrated values for the district's State, and prints the headline outputs
// side by side. A third column adds the calibrated values that are offered but not recommended.
// No server, no browser, nothing written.

import districtsJson from "../data/food/districts.json";
import type { FoodDistrict } from "../lib/food/types";
import { simulateFood, type FoodDecision, type FoodResult, type FoodShock } from "../lib/food/engine";
import { HOUSEHOLD_CALIBRATION_IN_ENGINE, assumedHouseholdParams, householdParams, type HouseholdParamSet } from "../lib/food/householdCalibration";
import { withHouseholdParams } from "./food-calibration-harness";

const D = districtsJson as unknown as FoodDistrict[];
const DEFAULT = ["Bid", "Kalahandi", "Gaya"];
const SHOCK: FoodShock = { scenario: "elnino_strong" };
const CASH: FoodDecision[] = [{ kind: "cash_transfer", inrPerHousehold: 3000, groups: ["rural_labour", "small_farm"] }];
const nf = (x: number | null) => (x === null ? "none" : Math.round(x).toLocaleString("en-IN"));

function run(d: FoodDistrict, set: HouseholdParamSet): { base: FoodResult; cash: FoodResult } {
  return withHouseholdParams(set, () => ({ base: simulateFood(d, SHOCK), cash: simulateFood(d, SHOCK, CASH) }));
}

function main() {
  if (HOUSEHOLD_CALIBRATION_IN_ENGINE) {
    console.log("The engine already reads the calibration, so an assumed-against-calibrated comparison through params.ts no longer applies.");
    return;
  }
  const names = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT;
  for (const name of names) {
    const d = D.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!d) { console.log(`\n${name}: no such district`); continue; }
    const rec = householdParams(d.state), all = householdParams(d.state, { include: "all" });
    const sets: [string, HouseholdParamSet][] = [["assumed", assumedHouseholdParams()], ["calibrated", rec.values], ["calibrated + income", all.values]];
    const out = sets.map(([, s]) => run(d, s));
    const y = out[0].base.shock.yieldChangePct;
    console.log(`\n${d.name}, ${d.state}: strong El Niño, yield ${y.p50}% (range ${y.p10}% to ${y.p90}%), ${nf(d.pop)} people`);
    console.log(`  values from: ${Object.entries(rec.origin).filter(([, o]) => o !== "assumed").map(([k, o]) => `${k} (${o})`).join(", ")}`);
    const row = (label: string, f: (r: { base: FoodResult; cash: FoodResult }) => string) => console.log(`  ${label.padEnd(46)} ${out.map((r) => f(r).padStart(22)).join("")}`);
    console.log(`  ${"".padEnd(46)} ${sets.map(([n]) => n.padStart(22)).join("")}`);
    row("People cutting meals, worst month, no response", (r) => nf(r.base.peopleCuttingMealsNoDecisions));
    row("  low to high across the yield range", (r) => `${nf(r.base.peopleCuttingMealsLow)} to ${nf(r.base.peopleCuttingMealsHigh)}`);
    row("  share of people (%)", (r) => ((100 * r.base.peopleCuttingMealsNoDecisions) / Math.max(1, r.base.district.pop)).toFixed(1));
    row("Children at risk, no response", (r) => nf(r.base.childrenAtRiskNoDecisions));
    row("Person-months cutting meals", (r) => nf(r.base.personMonthsCuttingMeals));
    row("Households (all groups)", (r) => nf(r.base.groups.reduce((s, g) => s + g.households, 0)));
    row("Cash INR 3,000 to labour and small farms: cost", (r) => nf(r.cash.totalCostInr));
    row("  people protected", (r) => nf(r.cash.peopleProtected));
    row("  cost per person protected (INR)", (r) => nf(r.cash.costPerPersonProtectedInr));
    for (const g of out[0].base.groups) {
      row(`  ${g.label}: cutting meals`, (r) => nf(r.base.groups.find((x) => x.id === g.id)!.cuttingMealsNoDecisions));
    }
  }
}

main();
