// verify-food-calibration.ts: checks for the household calibration (lib/food/householdCalibration.ts).
//
// Run: npx tsx scripts/verify-food-calibration.ts
// No server and no browser. Parity is against heliosv2/ml/household-calibration/fixture.json, written
// by calibrate.py in the same run as data/food/household_calibration.json.

import { promises as fs } from "fs";
import path from "path";
import districtsJson from "../data/food/districts.json";
import type { FoodDistrict } from "../lib/food/types";
import { FOOD_PARAMS, FOOD_PARAMS_VERSION, GROUP_IDS, type GroupId } from "../lib/food/params";
import { householdGroups, simulateFood } from "../lib/food/engine";
import {
  CALIBRATION_BOUNDS, HOUSEHOLD_CALIBRATION, HOUSEHOLD_CALIBRATION_IN_ENGINE, assumedHouseholdParams, calibrationRows, householdParams,
  type CalibrationParameter, type HouseholdCalibrationArtefact, type HouseholdParamSet,
} from "../lib/food/householdCalibration";
import { withHouseholdParams } from "./food-calibration-harness";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

interface FixtureCase { lgd: number; state: string; scenario: "elnino" | "elnino_strong"; yieldChangePct: number; mode: "assumed" | "calibrated"; expected: { cutting: number; byGroup: Record<GroupId, number> } }
interface Fixture { builtAt: string; engineParamsVersion: string; assumed: Record<string, unknown>; cases: FixtureCase[] }

const D = districtsJson as unknown as FoodDistrict[];
const A = HOUSEHOLD_CALIBRATION;
const ML = path.resolve(__dirname, "..", "..", "ml", "household-calibration");
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const get = (o: unknown, id: string): unknown => id.split(".").reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Record<string, unknown>)[k] : undefined), o);
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const byId = (a: HouseholdCalibrationArtefact, id: string) => a.parameters.find((p) => p.id === id) as CalibrationParameter;

async function main() {
  // ---- The calibration file ----------------------------------------------------------------------
  console.log("Calibration file");
  check("built for the parameter version the engine declares", A.engineParamsVersion === FOOD_PARAMS_VERSION, `${A.engineParamsVersion} vs ${FOOD_PARAMS_VERSION}`);
  check("has a build date, groups and States", /^\d{4}-\d{2}-\d{2}$/.test(A.builtAt) && same(A.groups, GROUP_IDS) && A.states.length >= 30);
  check("parameter ids are unique and each names a value in params.ts", new Set(A.parameters.map((p) => p.id)).size === A.parameters.length && A.parameters.every((p) => get(FOOD_PARAMS, p.id) !== undefined), A.parameters.filter((p) => get(FOOD_PARAMS, p.id) === undefined).map((p) => p.id).join(" "));
  check("every 'assumed' value in the file is the one params.ts declares", A.parameters.every((p) => same((get(FOOD_PARAMS, p.id) as { value: unknown }).value, p.assumed)), A.parameters.filter((p) => !same((get(FOOD_PARAMS, p.id) as { value: unknown }).value, p.assumed)).map((p) => p.id).join(" "));
  check("every parameter has a label, unit, status, note and a measured/modelled/assumed label", A.parameters.every((p) => p.label.length > 5 && p.unit.length > 2 && ["calibrated", "checked", "assumed"].includes(p.status) && ["measured", "modelled", "assumed"].includes(p.basis) && p.note.length > 20));
  const calibrated = A.parameters.filter((p) => p.status === "calibrated");
  check("some parameters are calibrated and some are left assumed", calibrated.length >= 5 && A.parameters.some((p) => p.status === "assumed"), `${calibrated.length} calibrated, ${A.parameters.filter((p) => p.status === "assumed").length} assumed`);
  check("every calibrated or checked value has a source with report, table, page, period and link", A.parameters.filter((p) => p.status !== "assumed").every((p) => p.sources.length > 0 && p.sources.every((s) => s.title.length > 10 && s.table.length > 3 && s.page.length > 0 && s.period.length > 3 && /^https:\/\//.test(s.url) && !!A.sources[s.source])), A.parameters.filter((p) => p.status !== "assumed" && p.sources.length === 0).map((p) => p.id).join(" "));
  check("every calibrated value has a scope, a survey date and at least one survey figure", calibrated.every((p) => p.scope.length > 3 && p.date.length >= 4 && p.survey.length > 0 && p.survey.every((s) => isNum(s.value))));
  check("a parameter left assumed offers no calibrated value", A.parameters.filter((p) => p.status !== "calibrated").every((p) => p.calibrated === null && p.byState === null));
  check("a calibrated value is never labelled assumed", calibrated.every((p) => p.basis !== "assumed" && p.calibrated !== null));
  const bounds = new Map(CALIBRATION_BOUNDS.map((b) => [b.id, b]));
  check("every calibrated parameter is one the module knows how to bound", calibrated.every((p) => bounds.has(p.id)), calibrated.filter((p) => !bounds.has(p.id)).map((p) => p.id).join(" "));
  let outOfBounds: string[] = [];
  for (const p of calibrated) {
    const b = bounds.get(p.id);
    if (!b) continue;
    if (!b.ok(p.calibrated)) outOfBounds.push(`${p.id} national`);
    for (const [s, v] of Object.entries(p.byState ?? {})) if (!b.ok(v)) outOfBounds.push(`${p.id} ${s}`);
  }
  check("every national and State value is within sane bounds", outOfBounds.length === 0, outOfBounds.slice(0, 5).join("; "));
  check("State values are only for States the district file knows", calibrated.every((p) => Object.keys(p.byState ?? {}).every((s) => A.states.includes(s))) && A.states.every((s) => D.some((d) => d.state === s)));

  // ---- Values against what the surveys can plausibly say -----------------------------------------
  console.log("Survey values");
  const staple = byId(A, "groups.stapleShareOfFoodBudget"), size = byId(A, "household.size"), uptake = byId(A, "groups.rationUptake"), farm = byId(A, "population.farmShareOfRural"), under = byId(A, "children.underweightFallbackPct"), budget = byId(A, "groups.monthlyFoodBudgetInr");
  const rec = (v: unknown) => v as Record<GroupId, number>;
  check("grain share: one figure per sector, rural at or above urban nationally", rec(staple.calibrated).small_farm === rec(staple.calibrated).rural_labour && rec(staple.calibrated).urban_poor === rec(staple.calibrated).urban_other && rec(staple.calibrated).small_farm >= rec(staple.calibrated).urban_poor);
  check("grain share: every State between 5% and 45% of the food budget", Object.values(staple.byState ?? {}).every((v) => GROUP_IDS.every((g) => rec(v)[g] >= 0.05 && rec(v)[g] <= 0.45)), `${Object.keys(staple.byState ?? {}).length} States`);
  check("household size between 3 and 7", isNum(size.calibrated) && size.calibrated >= 3 && size.calibrated <= 7, String(size.calibrated));
  check("ration use keeps the assumed order of groups in every State", [uptake.calibrated, ...Object.values(uptake.byState ?? {})].every((v) => rec(v).rural_labour >= rec(v).small_farm && rec(v).small_farm >= rec(v).large_farm && rec(v).urban_poor >= rec(v).urban_other));
  const natUrban = 0.3 * rec(uptake.calibrated).urban_poor + 0.7 * rec(uptake.calibrated).urban_other;
  check("ration use: national urban average equals the coverage it was scaled to", Math.abs(natUrban - (uptake.survey.find((s) => /urban/.test(s.label))?.value ?? -1)) < 0.002, natUrban.toFixed(3));
  check("farm share between 20% and 85% of rural households in every State", [farm.calibrated, ...Object.values(farm.byState ?? {})].every((v) => isNum(v) && v >= 0.2 && v <= 0.85));
  check("underweight between 10% and 45% in every State", [under.calibrated, ...Object.values(under.byState ?? {})].every((v) => isNum(v) && v >= 10 && v <= 45));
  check("food budget: labour below farm, urban poor below other urban, in every State", [budget.calibrated, ...Object.values(budget.byState ?? {})].filter((v) => v !== null).every((v) => rec(v).urban_poor < rec(v).urban_other && rec(v).small_farm === rec(v).large_farm && GROUP_IDS.every((g) => rec(v)[g] >= 2000 && rec(v)[g] <= 60000)));

  // ---- The threshold fit -------------------------------------------------------------------------
  console.log("Cut-meals threshold fit");
  const fit = A.thresholdFit, side = fit.withCalibratedParameters, ladder = byId(A, "ladder.thresholds");
  check("fit and held-out States do not overlap and together cover every point", fit.split.train.every((s) => !fit.split.heldOut.includes(s)) && side.points.every((p) => fit.split.train.includes(p.state) !== fit.split.heldOut.includes(p.state)) && side.points.filter((p) => p.heldOut).length === side.heldOut.points && side.points.filter((p) => !p.heldOut).length === side.train.points);
  check("the fit says it is indirect and names its target", /indirect/i.test(fit.indirect) && /Table S2/.test(fit.target) && fit.adoptionRule.length > 40);
  const passes = side.heldOut.rho !== null && side.heldOut.rho >= 0.3 && side.heldOut.maePp < side.heldOut.baselineMaePp && !side.atGridEdge;
  check("the adoption decision follows the stated rule", side.passes === passes && fit.adopted === (passes && ladder.status === "calibrated"), `held-out rho ${side.heldOut.rho}, error ${side.heldOut.maePp} against ${side.heldOut.baselineMaePp}`);
  check("the threshold is calibrated only if the fit was adopted", (ladder.status === "calibrated") === fit.adopted && (fit.adopted || ladder.calibrated === null));
  check("held-out error is recomputed here from the listed points", Math.abs(side.points.filter((p) => p.heldOut).reduce((s, p) => s + Math.abs(p.modelledPct - p.observedPct), 0) / side.heldOut.points - side.heldOut.maePp) < 0.002);

  // ---- The module: resolution and fall-back ------------------------------------------------------
  console.log("Parameter sets and fall-back");
  const assumed = assumedHouseholdParams();
  check("the assumed set is exactly params.ts", CALIBRATION_BOUNDS.every((b) => same(assumed[b.key], (get(FOOD_PARAMS, b.id) as { value: unknown }).value)));
  check("changing a returned set does not change params.ts", (() => { const s = assumedHouseholdParams(); s.rationUptake.small_farm = 0; s.thresholds.cut_meals = 9; return FOOD_PARAMS.groups.rationUptake.value.small_farm !== 0 && FOOD_PARAMS.ladder.thresholds.value.cut_meals !== 9; })());
  const state = Object.keys(staple.byState ?? {}).find((s) => !same((staple.byState as Record<string, unknown>)[s], staple.calibrated)) as string;
  const forState = householdParams(state), national = householdParams(null), unknown = householdParams("No Such State");
  check("a State with its own figure gets it, and the set says so", same(forState.values.stapleShareOfFoodBudget, staple.byState![state]) && forState.origin.stapleShareOfFoodBudget === "state", state);
  check("no State, or an unknown one, gets the national figure", same(national.values.stapleShareOfFoodBudget, staple.calibrated) && national.origin.stapleShareOfFoodBudget === "national" && same(unknown.values, national.values) && unknown.origin.stapleShareOfFoodBudget === "national");
  check("a parameter with no State figures is national for every State", forState.origin.householdSize === "national" && forState.values.householdSize === size.calibrated);
  check("parameters left assumed keep the params.ts value", same(forState.values.cushion, assumed.cushion) && forState.origin.cushion === "assumed" && same(forState.values.ownFoodShare, assumed.ownFoodShare) && (fit.adopted || (same(forState.values.thresholds, assumed.thresholds) && forState.origin.thresholds === "assumed")));
  const review = calibrated.filter((p) => !p.engineUse);
  check("a value offered for review is applied only when asked for", review.every((p) => { const b = bounds.get(p.id)!; return same(householdParams(state).values[b.key], assumed[b.key]) && same(householdParams(state, { include: "all" }).values[b.key], p.byState?.[state] ?? p.calibrated); }), review.map((p) => p.id).join(" ") || "none offered");
  check("no file: every value is the assumed one", same(householdParams(state, { artefact: null }).values, assumed) && Object.values(householdParams(state, { artefact: null }).origin).every((o) => o === "assumed"));
  check("an empty or malformed file: every value is the assumed one", [{}, { parameters: "x" }, { parameters: [null, { id: 3 }] }].every((bad) => same(householdParams(state, { artefact: bad as unknown as HouseholdCalibrationArtefact }).values, assumed)));
  const broken = clone(A);
  (byId(broken, "groups.stapleShareOfFoodBudget").byState as Record<string, unknown>)[state] = { small_farm: 7, large_farm: 0.2, rural_labour: 0.2, urban_poor: 0.2, urban_other: 0.2 };
  byId(broken, "household.size").calibrated = -1;
  (byId(broken, "groups.rationUptake").calibrated as Record<string, unknown>).urban_poor = "many";
  delete (byId(broken, "groups.rationUptake").byState as Record<string, unknown>)[state];
  const fb = householdParams(state, { artefact: broken });
  check("an out-of-range State value falls back to the national one", same(fb.values.stapleShareOfFoodBudget, staple.calibrated) && fb.origin.stapleShareOfFoodBudget === "national");
  check("an out-of-range national value falls back to the assumed one", fb.values.householdSize === assumed.householdSize && fb.origin.householdSize === "assumed");
  check("a group table with one bad entry falls back whole", same(fb.values.rationUptake, assumed.rationUptake) && fb.origin.rationUptake === "assumed");
  const badLadder = clone(A);
  Object.assign(byId(badLadder, "ladder.thresholds"), { status: "calibrated", engineUse: true, calibrated: { cheaper_staples: 0.02, rations: 0.06, borrow_sell: 0.12, cut_meals: 0.1, migrate: 0.4 } });
  check("a ladder that does not rise is refused", same(householdParams(null, { artefact: badLadder }).values.thresholds, assumed.thresholds));
  check("every returned set is complete and within bounds, for every State", [null, ...A.states].every((s) => CALIBRATION_BOUNDS.every((b) => b.ok(householdParams(s, { include: "all" }).values[b.key]))));

  // ---- Rows for the table ------------------------------------------------------------------------
  console.log("Table rows");
  const rows = calibrationRows(state);
  check("one row per parameter, each with an assumed value", rows.length === A.parameters.length && rows.every((r) => r.assumed.length > 0 && r.label.length > 5));
  check("a row with a survey value names its source and is not labelled assumed", rows.filter((r) => r.calibrated.length > 0).every((r) => r.sources.length > 0 && r.basis !== "assumed" && r.sources.every((t) => / p\. \d|About NFSA/.test(t) && /Statement|Table|coverage/.test(t))));
  check("a row with no survey counterpart is labelled assumed and offers nothing", rows.filter((r) => r.status === "assumed" && r.survey.length === 0).every((r) => r.basis === "assumed" && r.calibrated.length === 0 && !r.recommended && !r.usedByEngine));
  check("rows do not claim the engine uses a value unless it is wired in", calibrationRows(state, A, false).every((r) => !r.usedByEngine) && calibrationRows(state, A, true).filter((r) => r.usedByEngine).length === calibrated.filter((p) => p.engineUse).length);
  check("rows for a State show its own figure, and say when it is the national one", rows.find((r) => r.id === "groups.stapleShareOfFoodBudget")!.calibratedFor === "state" && rows.find((r) => r.id === "household.size")!.calibratedFor === "national" && calibrationRows(null).every((r) => r.calibratedFor !== "state"));
  check("no rows from a missing file", calibrationRows(state, null).length === 0);

  // ---- The engine: which values it reads today ---------------------------------------------------
  console.log("Engine");
  const probe = D.find((d) => d.state === state && d.pop > 0)!;
  const g0 = householdGroups(probe).groups[0];
  const engineReadsCalibration = g0.stapleShareOfFoodBudget === forState.values.stapleShareOfFoodBudget[g0.id] && g0.stapleShareOfFoodBudget !== assumed.stapleShareOfFoodBudget[g0.id];
  check("HOUSEHOLD_CALIBRATION_IN_ENGINE matches what the engine actually reads", engineReadsCalibration === HOUSEHOLD_CALIBRATION_IN_ENGINE, `engine reads ${engineReadsCalibration ? "calibrated" : "assumed"} values, flag is ${HOUSEHOLD_CALIBRATION_IN_ENGINE}`);

  const fixture = JSON.parse(await fs.readFile(path.join(ML, "fixture.json"), "utf8")) as Fixture;
  check("fixture and calibration file come from the same run", fixture.builtAt === A.builtAt && fixture.engineParamsVersion === A.engineParamsVersion, fixture.builtAt);
  check("calibrate.py's copy of the assumed values is params.ts", Object.entries(fixture.assumed).every(([id, v]) => same((get(FOOD_PARAMS, id) as { value: unknown } | undefined)?.value, v)), Object.entries(fixture.assumed).filter(([id, v]) => !same((get(FOOD_PARAMS, id) as { value: unknown } | undefined)?.value, v)).map(([id]) => id).join(" "));
  if (!HOUSEHOLD_CALIBRATION_IN_ENGINE) {
    let worst = 0, nonZero = 0, restored = true;
    const before = JSON.stringify(FOOD_PARAMS);
    for (const c of fixture.cases) {
      const d = D.find((x) => x.lgd === c.lgd)!;
      const set: HouseholdParamSet = c.mode === "assumed" ? assumedHouseholdParams() : householdParams(d.state).values;
      // The engine's no-response count for the low end of the range is the Python case at that yield.
      const r = withHouseholdParams(set, () => simulateFood({ ...d, shock: { ...d.shock, [c.scenario]: { p10: c.yieldChangePct, p50: c.yieldChangePct, p90: c.yieldChangePct } } }, { scenario: c.scenario }));
      worst = Math.max(worst, Math.abs(r.peopleCuttingMealsNoDecisions - c.expected.cutting));
      if (c.expected.cutting > 0) nonZero++;
      if (JSON.stringify(FOOD_PARAMS) !== before) restored = false;
    }
    check(`${fixture.cases.length} engine runs agree with calibrate.py to within one person`, fixture.cases.length >= 100 && worst <= 1, `largest gap ${worst.toFixed(3)} people, ${nonZero} cases with people cutting meals`);
    check("the fixture exercises both parameter sets with non-zero counts", ["assumed", "calibrated"].every((m) => fixture.cases.some((c) => c.mode === m && c.expected.cutting > 0)));
    check("running with another parameter set leaves params.ts as declared", restored);
    check("the harness restores params.ts even when the run throws", (() => { try { withHouseholdParams(forState.values, () => { throw new Error("x"); }); } catch { /* expected */ } return JSON.stringify(FOOD_PARAMS) === before; })());

    // What switching would change, across every district with a forecast (information, not a pass/fail).
    const modelled = D.filter((d) => d.shock.elnino_strong && d.pop > 0);
    const total = (calibratedRun: boolean) => modelled.reduce((acc, d) => {
      const r = withHouseholdParams(calibratedRun ? householdParams(d.state).values : assumedHouseholdParams(), () => simulateFood(d, { scenario: "elnino_strong" }));
      return { people: acc.people + r.peopleCuttingMealsNoDecisions, districts: acc.districts + (r.peopleCuttingMealsNoDecisions > 0 ? 1 : 0) };
    }, { people: 0, districts: 0 });
    const a = total(false), c = total(true);
    console.log(`  note  strong El Niño, likely case, ${modelled.length} districts: people cutting meals ${a.people.toLocaleString("en-IN")} in ${a.districts} districts (assumed) against ${c.people.toLocaleString("en-IN")} in ${c.districts} districts (calibrated)`);
    check("calibrated values change the engine's output", a.people !== c.people);
  } else {
    const d = D.find((x) => x.state === state && x.shock.elnino_strong && x.pop > 0)!;
    const groups = householdGroups(d).groups;
    check("the wired engine reads every recommended value for the district's State", groups.every((g) => g.rationUptake === forState.values.rationUptake[g.id] && g.monthlyFoodBudgetInr === forState.values.monthlyFoodBudgetInr[g.id]) && Math.abs(groups[0].people / groups[0].households - forState.values.householdSize) < 1e-9);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
