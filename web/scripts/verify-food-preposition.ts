// verify-food-preposition.ts: checks for households protected and the pre-positioning plan (lib/food/prepositionPlan.ts).
//
// Run: npx tsx scripts/verify-food-preposition.ts
// No server and no browser. Each plan row is checked against a direct run of the food engine.

import districtsJson from "../data/food/districts.json";
import { DECISION_SPECS, decisionCapacity, simulateFood, type FoodShock } from "../lib/food/engine";
import { HOUSEHOLD_CALIBRATION, type HouseholdCalibrationArtefact } from "../lib/food/householdCalibration";
import { FOOD_PARAMS } from "../lib/food/params";
import { PREPOSITION_CSV_HEADER, householdSizeFor, householdsProtected, prepositionCsv, prepositionPlan } from "../lib/food/prepositionPlan";
import type { FoodDistrict } from "../lib/food/types";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const D = districtsJson as unknown as FoodDistrict[];
const poor = (d: FoodDistrict, sc: FoodShock["scenario"]): FoodDistrict => { const r = d.shock[sc]; return r ? { ...d, shock: { ...d.shock, [sc]: { p10: r.p10, p50: r.p10, p90: r.p50 } } } : d; };

/** A small CSV reader, to check the export parses back to the rows it was made from. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\r" && text[i + 1] === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; i++; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

// ---- Household size ------------------------------------------------------------------------------
console.log("Household size");
const p = HOUSEHOLD_CALIBRATION.parameters.find((x) => x.id === "household.size")!;
const size = householdSizeFor("Maharashtra");
console.log(`       ${size.label}`);
check("the calibration file holds one national survey figure and none per State", typeof p.calibrated === "number" && p.byState === null && p.scope === "All India" && /NFHS/.test(p.sources[0].title));
check("so the national figure is used, labelled assumed, with the survey named", size.value === p.calibrated && size.scope === "national" && size.basis === "assumed" && /assumed/.test(size.label) && /National Family Health Survey/.test(size.label) && size.label.includes(p.sources[0].table) && /No State or district figure/.test(size.label));
check("every State gets the same figure while the file has no State figures", new Set(HOUSEHOLD_CALIBRATION.states.map((s) => householdSizeFor(s).value)).size === 1 && householdSizeFor(null).value === size.value);
const withState = JSON.parse(JSON.stringify(HOUSEHOLD_CALIBRATION)) as HouseholdCalibrationArtefact;
withState.parameters.find((x) => x.id === "household.size")!.byState = { Kerala: 3.9 };
const kerala = householdSizeFor("Kerala", withState);
check("if a State figure is added to the file, it is used and labelled measured", kerala.value === 3.9 && kerala.scope === "state" && kerala.basis === "measured" && /measured/.test(kerala.label) && householdSizeFor("Bihar", withState).scope === "national");
const lost = householdSizeFor("Kerala", null);
check("with no usable file the placeholder is used and labelled assumed", lost.value === FOOD_PARAMS.household.size.value && lost.scope === "assumed" && lost.basis === "assumed" && /placeholder/.test(lost.label));
const bad = JSON.parse(JSON.stringify(HOUSEHOLD_CALIBRATION)) as HouseholdCalibrationArtefact;
bad.parameters.find((x) => x.id === "household.size")!.calibrated = 0;
check("an impossible household size in the file is not used", householdSizeFor("Kerala", bad).value === FOOD_PARAMS.household.size.value);
check("households are people ÷ household size, as a whole number", householdsProtected(44000, 4.4) === 10000 && householdsProtected(10, 4.4) === 2 && householdsProtected(1, 4.4) === 0);
check("nothing is invented for zero, negative or missing input", householdsProtected(0, 4.4) === 0 && householdsProtected(-5, 4.4) === 0 && householdsProtected(100, 0) === 0 && householdsProtected(NaN, 4.4) === 0 && householdsProtected(100, NaN) === 0);

// ---- The plan ------------------------------------------------------------------------------------
console.log("Pre-positioning plan: Maharashtra, strong El Niño, poor harvest");
const shock: FoodShock = { scenario: "elnino_strong", priceRisePct: null, supplyCut: null, heat: null };
const mh = D.filter((d) => d.state === "Maharashtra").map((d) => poor(d, shock.scenario));
const plan = prepositionPlan(mh, shock, 0.5);
const t = plan.totals;
console.log(`       ${t.districts} districts, ${t.tonnes.toLocaleString("en-IN")} t, INR ${t.costInr.toLocaleString("en-IN")} (assumed unit cost), ${t.peopleProtected.toLocaleString("en-IN")} people, ${t.householdsProtected.toLocaleString("en-IN")} households protected; ${plan.rows.filter((r) => r.peopleProtected === 0).length} districts where the grain protects nobody`);
check("one row per district of the state, in name order", plan.rows.length === mh.length && mh.length > 30 && plan.rows.every((r) => r.state === "Maharashtra") && plan.rows.every((r, i) => i === 0 || r.district.localeCompare(plan.rows[i - 1].district) >= 0) && new Set(plan.rows.map((r) => r.lgd)).size === mh.length);
let same = true, capped = true;
for (const r of plan.rows) {
  const d = mh.find((x) => x.lgd === r.lgd)!;
  if (!(d.pop > 0)) { if (r.tonnes !== 0 || r.costInr !== 0 || r.peopleProtected !== 0 || !/No population figure/.test(r.note)) same = false; continue; }
  const tonnes = Math.round(decisionCapacity(d, "preposition_grain") * 0.5);
  const direct = simulateFood(d, shock, [{ kind: "preposition_grain", tonnes }]);
  if (r.tonnes !== Math.round(direct.decisions[0].applied) || r.costInr !== Math.round(direct.totalCostInr) || r.peopleProtected !== direct.peopleProtected || r.leadWeeks !== direct.decisions[0].leadWeeks) same = false;
  if (r.householdsProtected !== Math.round(r.peopleProtected / size.value)) same = false;
  if (r.tonnes > decisionCapacity(d, "preposition_grain") + 1 || r.peopleProtected > d.pop) capped = false;
}
check("each row equals a direct run of the food engine with that one decision", same);
check("no row exceeds the district's storage limit or its population", capped);
check("cost is tonnes times the placeholder unit cost, and the spec still flags it as a placeholder", DECISION_SPECS.preposition_grain.costIsPlaceholder === true && DECISION_SPECS.preposition_grain.costBasis === "assumed" && plan.rows.every((r) => Math.abs(r.costInr - r.tonnes * DECISION_SPECS.preposition_grain.unitCostInr) <= DECISION_SPECS.preposition_grain.unitCostInr));
check("lead time is the engine's own figure", plan.rows.every((r) => r.leadWeeks === DECISION_SPECS.preposition_grain.leadWeeks));
const sum = (f: (r: (typeof plan.rows)[number]) => number) => plan.rows.reduce((a, r) => a + f(r), 0);
check("totals are the sums of the rows", t.tonnes === sum((r) => r.tonnes) && t.costInr === sum((r) => r.costInr) && t.peopleProtected === sum((r) => r.peopleProtected) && t.householdsProtected === sum((r) => r.householdsProtected) && t.districts === plan.rows.length);
check("every planned row says which figures are assumed: tonnes, lead weeks, cost, people, households", plan.rows.filter((r) => r.tonnes > 0).every((r) => /tonnes/.test(r.assumed) && /lead weeks/.test(r.assumed) && /cost \(placeholder unit cost\)/.test(r.assumed) && /people protected/.test(r.assumed) && /households \(4\.4 people per household, all-India average/.test(r.assumed)));
check("the notes name the placeholder cost, the storage limit and the household survey", plan.notes.some((n) => /placeholder, assumed, not a quoted price/.test(n)) && plan.notes.some((n) => /storage limit/.test(n)) && plan.notes.some((n) => /National Family Health Survey/.test(n) && /assumed/.test(n)) && plan.household.length === 1);
check("a district where nobody is cutting meals is shown as protecting nobody, with the reason", plan.rows.filter((r) => r.tonnes > 0 && r.peopleProtected === 0).every((r) => r.householdsProtected === 0 && (/protects nobody/.test(r.note) || r.note.length > 0)));
const more = prepositionPlan(mh, shock, 1), nothing = prepositionPlan(mh, shock, 0);
check("more grain never protects fewer people and always costs more; none costs nothing", more.totals.tonnes > t.tonnes && more.totals.costInr > t.costInr && more.totals.peopleProtected >= t.peopleProtected && nothing.totals.tonnes === 0 && nothing.totals.costInr === 0 && nothing.totals.peopleProtected === 0);
check("a share outside 0 to 1 is kept inside it", prepositionPlan(mh, shock, 7).totals.tonnes === more.totals.tonnes && prepositionPlan(mh, shock, -1).totals.tonnes === 0 && prepositionPlan(mh, shock, NaN).shareOfLimit === 0);
const before = JSON.stringify(mh[0]);
prepositionPlan(mh, shock, 0.5);
check("the districts passed in are not changed, and the plan is repeatable", JSON.stringify(mh[0]) === before && JSON.stringify(prepositionPlan(mh, shock, 0.5)) === JSON.stringify(plan));

console.log("Districts that cannot be planned");
const noPop = D.filter((d) => !(d.pop > 0));
const np = prepositionPlan(noPop.slice(0, 3), shock, 0.5);
check("a district with no population figure gets an empty row and a note, not a guess", noPop.length > 0 && np.rows.every((r) => r.tonnes === 0 && r.costInr === 0 && r.householdsProtected === 0 && /No population figure/.test(r.note)));
const noShock = D.find((d) => d.pop > 0 && !d.shock.elnino_strong);
check("a district with too little crop history says no yield change was used", !noShock || /Too little crop history/.test(prepositionPlan([noShock], shock, 0.5).rows[0].note));
check("an empty selection gives an empty plan", prepositionPlan([], shock, 0.5).rows.length === 0 && prepositionPlan([], shock, 0.5).totals.tonnes === 0);

// ---- CSV -----------------------------------------------------------------------------------------
console.log("CSV export");
const csv = prepositionCsv(plan);
const parsed = parseCsv(csv);
check("a header line, then one line per district, each with every column", parsed.length === plan.rows.length + 1 && parsed.every((r) => r.length === PREPOSITION_CSV_HEADER.length) && csv.endsWith("\r\n"));
const H = parsed[0];
check("the columns asked for are there, and the cost column is labelled assumed", ["District", "State", "Tonnes to pre-position", "Lead weeks", "People protected (modelled)", "Households protected", "Which figures are assumed"].every((h) => H.includes(h)) && H.some((h) => /^Cost/.test(h) && /assumed placeholder/.test(h)));
check("the file reads back to the same figures", parsed.slice(1).every((r, i) => { const x = plan.rows[i]; return r[0] === x.district && r[1] === x.state && Number(r[2]) === x.tonnes && Number(r[3]) === x.leadWeeks && Number(r[4]) === x.costInr && Number(r[5]) === x.peopleProtected && Number(r[6]) === x.householdsProtected && Number(r[7]) === x.householdSize && r[8] === x.assumed && r[9] === x.note; }));
check("numbers are plain digits, so a spreadsheet reads them as numbers", parsed.slice(1).every((r) => r.slice(2, 7).every((c) => /^\d+$/.test(c))));
const odd = { ...plan, rows: [{ ...plan.rows[0], district: 'Sant "Kabir", Nagar', note: "=SUM(A1)\nline two" }] };
const back = parseCsv(prepositionCsv(odd));
check("commas, quotes and line breaks in a name survive, and a cell that looks like a formula is made text", back.length === 2 && back[1][0] === 'Sant "Kabir", Nagar' && back[1][9] === "'=SUM(A1)\nline two");
check("wording: no em dash, NaN or undefined anywhere in the export or notes", !/—|NaN|undefined|Infinity/.test(csv + plan.notes.join(" ")));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
