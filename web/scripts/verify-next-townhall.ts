// verify-next-townhall.ts — checks for the synthetic town hall (personas, stance rule, statements, diff).
//
// Run: npx tsx scripts/verify-next-townhall.ts
// No server, no browser and no Gemini: results are small stubs and every statement is the code-written one.

import type { WorldModifier, YearResult } from "../lib/compass/world/types";
import { checkNumbers } from "../lib/next/numbers";
import {
  MEASURES, PERSONAS, STANCES, STANCE_OPENING, STANCE_THRESHOLD,
  checkStatement, codeStatement, diff, factNumbers, facts, personaById, personalImpact, plainStatement, planSummary, stanceOf, statementPrompt, townhall,
  type Persona, type PersonaImpact, type TownResult,
} from "../lib/next/townhall";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const year = (y: number, heat: number, share: Partial<YearResult["modeShare"]> = {}, co2 = 1000): YearResult => ({
  year: y, modeShare: { car: 0.3, bus: 0.25, mrt: 0.25, walk: 0.15, cycle: 0.05, ...share } as YearResult["modeShare"],
  transportCO2Tonnes: co2, annualCO2AvoidedTonnes: 0, cumulativeCO2AvoidedTonnes: 0, heatExposureIndex: heat,
  solarKWh: 0, evChargingKWh: 0, evCO2AvoidedTonnes: 0, demandFactor: 1, capexSpentUsd: 0, cumulativeCostUsd: 0,
});
/** A stub run: two years, with the plan's last year set by the arguments. */
const run = (planHeat = 100, planShare: Partial<YearResult["modeShare"]> = {}, avoided = 0): TownResult => ({
  baselineTimeline: [year(2026, 100), year(2027, 100)],
  timeline: [year(2026, 100), year(2027, planHeat, planShare)],
  summary: { cumulativeCO2AvoidedTonnes: avoided },
});
const FLAT = run();
let seq = 0;
const mod = (effects: WorldModifier["effects"], kind?: string): WorldModifier => ({
  id: `m${++seq}`, label: kind ?? "change", kind, geometry: { type: "Point", coordinates: [103.74, 1.33] }, effects,
  economics: { capexUsd: 100_000, annualOpexUsd: 2_000, lifetimeYears: 20 },
  metadata: { createdBy: "user", confidence: "calibrated proxy", builtYear: 2026 },
});
const WALKWAY = () => mod({ rainProtectionDelta: 0.5 }, "covered_walkway");
const TREES = () => mod({ shadeDelta: 0.45 }, "trees");
const CAR_FREE = () => mod({ carTimePenaltyMin: 3 }, "car_free");
const PRICING = () => mod({ costMultiplier: { car: 1.25 } }, "congestion_zone");
const CYCLE = () => mod({ cycleMaxKmExtension: 1.5, safetyDelta: { cycle: 0.3 } }, "cycle_lane");
const P = (id: string) => personaById(id) as Persona;
/** An impact with a given total, for the stance rule on its own. */
const impactOf = (p: Persona, total: number): PersonaImpact => {
  const m = p.priorities[0];
  const score = total / m.weight;
  return { personaId: p.id, total, lines: [{ measure: m.measure, label: MEASURES[m.measure].label, unit: MEASURES[m.measure].unit, source: MEASURES[m.measure].source, value: 1, weight: m.weight, wants: m.wants, score, contribution: total, text: "one thing changes by 1" }] };
};

function main() {
  console.log("\nPersonas");
  check("five personas", PERSONAS.length === 5 && new Set(PERSONAS.map((p) => p.id)).size === 5);
  check("the five asked for", ["hawker", "cyclist", "elderly", "driver", "parent"].every((id) => !!personaById(id)));
  check("every persona has a voice", PERSONAS.every((p) => typeof p.voice === "string" && p.voice.length > 0));
  check("every persona has its own voice", new Set(PERSONAS.map((p) => p.voice)).size === PERSONAS.length);
  check("every persona has a label and a profile", PERSONAS.every((p) => p.label.length > 3 && p.profile.length > 20));
  for (const p of PERSONAS) {
    const sum = p.priorities.reduce((s, x) => s + x.weight, 0);
    check(`${p.id}: weights add to 1`, Math.abs(sum - 1) < 1e-9, `sum ${sum}`);
    check(`${p.id}: every priority is a known measure, used once`, p.priorities.every((x) => x.measure in MEASURES) && new Set(p.priorities.map((x) => x.measure)).size === p.priorities.length);
  }
  check("no em dashes in persona text", PERSONAS.every((p) => !/[—–]/.test(p.label + p.profile)));

  console.log("\nStance rule: truth table");
  const table: [number, string][] = [[0.6, "support"], [STANCE_THRESHOLD, "support"], [0.149, "unsure"], [0, "unsure"], [-0.149, "unsure"], [-STANCE_THRESHOLD, "oppose"], [-0.6, "oppose"]];
  for (const [total, want] of table) {
    const got = stanceOf(P("driver"), impactOf(P("driver"), total)).stance;
    check(`total ${total} is ${want}`, got === want, `got ${got}`);
  }
  check("stance is one of the three", STANCES.length === 3);

  console.log("\nStance from stub results");
  const none = townhall(FLAT, FLAT, []);
  check("no plan: everyone is unsure with a total of 0", none.every((v) => v.stance === "unsure" && v.total === 0));
  check("no plan: no facts and no reason", none.every((v) => v.facts.length === 0 && v.reason === ""));
  check("no results at all: still five unsure residents", townhall(null, null, []).every((v) => v.stance === "unsure"));

  const driverHit = townhall(FLAT, FLAT, [CAR_FREE(), PRICING()]).find((v) => v.persona.id === "driver")!;
  check("driver opposes a car-light street plus congestion pricing", driverHit.stance === "oppose", `total ${driverHit.total}`);
  check("driver's biggest reason is the cost of driving (25% more)", driverHit.reasonMeasure === "car_cost" && driverHit.reason.includes("25%"), driverHit.reason);
  const parentQuiet = townhall(FLAT, FLAT, [CAR_FREE(), PRICING()]).find((v) => v.persona.id === "parent")!;
  check("parent supports the same plan (quieter streets)", parentQuiet.stance === "support" && parentQuiet.reasonMeasure === "car_limits", `total ${parentQuiet.total}`);
  const hawkerHit = townhall(FLAT, FLAT, [CAR_FREE(), PRICING()]).find((v) => v.persona.id === "hawker")!;
  check("hawker opposes it (deliveries and customers who drive)", hawkerHit.stance === "oppose", `total ${hawkerHit.total}`);

  const cooler = run(90, { walk: 0.16, cycle: 0.06, car: 0.28 }, 100);
  const cyc = townhall(FLAT, cooler, [CYCLE(), TREES()]).find((v) => v.persona.id === "cyclist")!;
  check("cyclist supports a cycle lane with trees and cooler routes", cyc.stance === "support", `total ${cyc.total}`);
  const heatLine = cyc.impact.lines.find((l) => l.measure === "heat")!;
  check("heat is read from the last simulated year (-10%)", heatLine.value === -10 && heatLine.score === 1, `value ${heatLine.value}`);
  const shareLine = cyc.impact.lines.find((l) => l.measure === "cycle_share")!;
  check("cycle share is read as a change in percentage points (+1)", shareLine.value === 1, `value ${shareLine.value}`);
  const co2Line = cyc.impact.lines.find((l) => l.measure === "co2")!;
  check("CO2 is avoided tonnes over no-plan tonnes (100 of 2000 = 5%)", co2Line.value === 5, `value ${co2Line.value}`);
  const hotter = townhall(FLAT, run(112), []).find((v) => v.persona.id === "elderly")!;
  check("elderly resident opposes a plan that makes routes 12% hotter", hotter.stance === "oppose" && hotter.reasonMeasure === "heat", `total ${hotter.total}`);
  check("the no-plan level comes from the plan run's own no-plan years", personalImpact(P("elderly"), run(50), run(90), []).lines.find((l) => l.measure === "heat")!.value === -10);

  console.log("\nCovered walkway and the elderly resident");
  const before = townhall(FLAT, run(98), [TREES()]);
  const after = townhall(FLAT, run(98), [TREES(), WALKWAY()]);
  const eBefore = before.find((v) => v.persona.id === "elderly")!, eAfter = after.find((v) => v.persona.id === "elderly")!;
  check("adding a covered walkway raises the elderly resident's total", eAfter.total > eBefore.total, `${eBefore.total} to ${eAfter.total}`);
  check("it moves them from unsure to support", eBefore.stance === "unsure" && eAfter.stance === "support", `${eBefore.stance} to ${eAfter.stance}`);
  check("two walkways never score lower than one", townhall(FLAT, run(98), [TREES(), WALKWAY(), WALKWAY()]).find((v) => v.persona.id === "elderly")!.total >= eAfter.total);

  console.log("\nDiff");
  const d = diff(before, after);
  const de = d.find((c) => c.personaId === "elderly");
  check("diff reports the elderly resident", !!de && de.from === "unsure" && de.to === "support");
  check("diff names the covered walkway as the reason", de?.measure === "shelter" && /Covered walkways in the plan went from 0 to 1/.test(de?.why ?? ""), de?.why);
  check("diff lists only residents whose stance moved", d.every((c) => c.from !== c.to) && d.length === before.filter((b, i) => b.stance !== after[i].stance).length);
  check("diff of a plan with itself is empty", diff(after, after).length === 0);
  check("diff works in the other direction", diff(after, before).some((c) => c.personaId === "elderly" && c.from === "support" && c.to === "unsure"));

  console.log("\nFacts and code statements");
  const plans: [string, TownResult, WorldModifier[]][] = [
    ["no changes", FLAT, []],
    ["walkway and trees", run(98), [TREES(), WALKWAY()]],
    ["car limits", FLAT, [CAR_FREE(), PRICING()]],
    ["cycle lane, cooler", cooler, [CYCLE(), TREES()]],
    ["hotter", run(112.34, { car: 0.317 }, -37), [mod({ busWaitDeltaMin: -3 }, "bus_stop"), mod({ chargingCapacityKWDelta: 150 }, "ev_charging")]],
    ["everything", run(91.7, { walk: 0.163, cycle: 0.058, car: 0.279 }, 61.3), [TREES(), WALKWAY(), CAR_FREE(), PRICING(), CYCLE(), mod({ busWaitDeltaMin: -1.5 })]],
  ];
  let allPass = true, allTwo = true, allOpen = true, allClean = true, factsOk = true;
  for (const [name, r, mods] of plans) {
    for (const v of townhall(FLAT, r, mods)) {
      const nums = factNumbers(v.facts);
      const c = checkNumbers(v.statement, nums);
      if (!c.ok) { allPass = false; console.log(`       ${name} / ${v.persona.id}: ${c.unsupported.join(", ")} in "${v.statement}"`); }
      if ((v.statement.match(/[.!?]+(?=\s|$)/g) ?? []).length !== 2) { allTwo = false; console.log(`       ${name} / ${v.persona.id}: "${v.statement}"`); }
      if (!checkStatement(v.statement, v.stance, nums).ok) { allOpen = false; console.log(`       ${name} / ${v.persona.id}: ${checkStatement(v.statement, v.stance, nums).why}`); }
      if (/[—–]|undefined|NaN/.test(v.statement)) allClean = false;
      if (v.facts.some((f) => f.value <= 0 || !f.label.includes(String(f.value))) || v.facts.length !== v.impact.lines.filter((l) => l.value !== 0).length) factsOk = false;
    }
  }
  check("every code statement passes the number check against its facts", allPass);
  check("every code statement is exactly two sentences", allTwo);
  check("every code statement passes the same check a model's text must pass", allOpen);
  check("no em dashes, undefined or NaN in any statement", allClean);
  check("one fact per measure that moved, each a positive number that appears in its label", factsOk);
  check("facts() matches the facts in the view", JSON.stringify(facts(P("elderly"), eAfter.impact)) === JSON.stringify(eAfter.facts));
  check("codeStatement() matches the statement in the view", codeStatement(P("elderly"), eAfter.impact, eAfter.stance) === eAfter.statement);
  check("a support statement opens with the fixed words", eAfter.statement.startsWith(STANCE_OPENING.support), eAfter.statement);

  console.log("\nChecking a model's text");
  const nums = factNumbers(driverHit.facts);
  check("a reworded statement with the same numbers passes", checkStatement("I oppose this plan because driving in the zone will cost me 25% more. It also adds up to 3 minutes to my trip.", "oppose", nums).ok);
  check("a number that is not in the facts fails", !checkStatement("I oppose this plan because driving will cost me 40% more. That is too much.", "oppose", nums).ok);
  check("a changed stance fails", !checkStatement("I support this plan even though driving costs 25% more. It is fine.", "oppose", nums).ok);
  check("three sentences fail", !checkStatement("I oppose this plan. Driving costs 25% more. I am not happy.", "oppose", nums).ok);
  check("an empty answer fails", !checkStatement("  ", "oppose", nums).ok);
  check("plainStatement keeps the stance and passes with no facts", STANCES.every((s) => checkStatement(plainStatement(s, ""), s, []).ok));
  check("plainStatement with a reason passes against that reason's number", checkStatement(plainStatement("oppose", driverHit.reason), "oppose", nums).ok);
  const prompt = statementPrompt({ persona: P("driver"), stance: "oppose", reason: driverHit.reason, facts: driverHit.facts, planSummary: planSummary([CAR_FREE(), PRICING()], "Jurong East") });
  check("the prompt fixes the stance and lists every fact", prompt.includes(STANCE_OPENING.oppose) && driverHit.facts.every((f) => prompt.includes(f.label)));
  check("the plan summary has no numbers in it", checkNumbers(planSummary([CAR_FREE(), PRICING(), WALKWAY(), WALKWAY()], "Jurong East"), []).ok);

  console.log("\nDeterminism");
  const mods = [TREES(), WALKWAY(), CAR_FREE()];
  check("same inputs give the same output", JSON.stringify(townhall(FLAT, cooler, mods)) === JSON.stringify(townhall(FLAT, cooler, mods)));
  check("inputs are not changed", JSON.stringify(FLAT) === JSON.stringify(run()));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main();
