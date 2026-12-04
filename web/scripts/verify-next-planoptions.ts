// verify-next-planoptions.ts — checks for the three-plan search (Safe / Balanced / Stretch).
//
// Run: npx tsx scripts/verify-next-planoptions.ts
// No server and no browser. Most checks use a stub simulator whose answer is known by hand; the
// last block runs one goal on Jurong East through the engine itself with a low run limit.

import { parseGoal, candidateSites, areaDataFromWorld, progressOf, levelText, goalText, type Candidate, type Goal, type SimResult, type Simulate } from "../lib/next/autopilot";
import { planOptions, runPlanOptions, pickOptions, planVariants, spreadCaveat, PLAN_ROLES, ROLE_META, type EvaluatedPlan, type PlanOptionsStep } from "../lib/next/planOptions";
import { makeFastModel } from "../lib/next/planOptionsFast";
import { makePreRank } from "../lib/next/surrogate";
import { presetShockCases, type ShockCase } from "../lib/next/redteam";
import { loadBaselineWorld } from "../lib/compass/world/buildWorld";
import { simulateTimeline } from "../lib/compass/world/simulateTimeline";
import { formatMoney } from "../lib/compass/finance/currency";
import type { Shock, WorldModifier } from "../lib/compass/world/types";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

// ---- Stub world --------------------------------------------------------------------------------
// Heat index 100 a year with no plan. Each change takes `heat` points off in calm conditions; under
// a shock its effect is multiplied by the factor listed for that shock type (1 when not listed).

interface StubSpec { id: string; heat: number; cost: number; under?: Partial<Record<Shock["type"], number>>; inert?: boolean }

const stubCandidate = (s: StubSpec): Candidate => ({
  id: s.id, kind: "trees", label: `Change ${s.id}`, where: "in the stub", costUsd: s.cost, inert: !!s.inert,
  modifier: { id: s.id, label: `Change ${s.id}`, geometry: { type: "Point", coordinates: [103.74, 1.33] }, effects: {}, economics: { capexUsd: s.cost, annualOpexUsd: 0, lifetimeYears: 15 }, metadata: { createdBy: "optimizer", confidence: "calibrated proxy", builtYear: 2027 } },
});

function stubSimulator(specs: StubSpec[]) {
  const byId = new Map(specs.map((s) => [s.id, s]));
  const calls: string[] = [];
  const simulate: Simulate = async (mods: WorldModifier[], shocks: Shock[]): Promise<SimResult> => {
    calls.push(`${mods.map((m) => m.id).join("+")}|${shocks.map((s) => s.type).join("+")}`);
    const heat = mods.reduce((t, m) => {
      const s = byId.get(m.id);
      return t + (s ? shocks.reduce((h, k) => h * (s.under?.[k.type] ?? 1), s.heat) : 0);
    }, 0);
    const year = (h: number) => ({ heatExposureIndex: h, transportCO2Tonnes: 500 });
    return { summary: { cumulativeCO2AvoidedTonnes: 0 }, timeline: [year(100 - heat), year(100 - heat)], baselineTimeline: [year(100), year(100)] };
  };
  return { simulate, calls };
}

const CASES: ShockCase[] = [
  { ids: ["heatwave"], label: "Heatwave", shocks: [{ type: "heatwave", startYear: 2029, durationYears: 3, severity: 0.6 }] },
  { ids: ["pandemic"], label: "Pandemic", shocks: [{ type: "pandemic", startYear: 2030, durationYears: 2, demandDropPct: 45, recoveryYears: 3 }] },
  { ids: ["oil"], label: "Oil price spike", shocks: [{ type: "oil_price_spike", startYear: 2028, durationYears: 3, carCostIncreasePct: 40 }] },
];
const heatGoal = (pct: number, budgetUsd: number): Goal => ({ metric: "heat", direction: "decrease", targetChangePct: pct, budgetUsd });

// A is strong but collapses in a heatwave, B is steady, C soars with an oil price spike and sags in a pandemic.
const SPECS: StubSpec[] = [
  { id: "A", heat: 10, cost: 300_000, under: { heatwave: 0.2 } },
  { id: "B", heat: 6, cost: 300_000 },
  { id: "C", heat: 7, cost: 300_000, under: { oil_price_spike: 2, pandemic: 0.5 } },
];

const BANNED = /probab|chance|likely|\bP10\b|\bP90\b/i;

async function stubChecks() {
  console.log("selection (stub simulator)");
  const cands = SPECS.map(stubCandidate);
  {
    const { simulate, calls } = stubSimulator(SPECS);
    const steps: PlanOptionsStep[] = [];
    for await (const s of planOptions(heatGoal(10, 300_000), cands, simulate, { shockCases: CASES })) steps.push(s);
    const r = steps[steps.length - 1].result!;
    const o = r.options!;
    check("the last step carries the result and earlier steps report progress", steps[steps.length - 1].phase === "done" && steps[0].phase === "greedy" && steps.some((s) => s.phase === "evaluate") && steps.every((s, i) => i === 0 || s.engineRuns >= steps[i - 1].engineRuns));
    check("every plan is run under calm conditions and each shock", r.caseLabels.join() === "Calm conditions,Heatwave,Pandemic,Oil price spike" && r.evaluated.every((p) => p.cases.length === 4));
    check("Safe is the steady plan", o.safe.ids.join() === "B" && near(o.safe.worst, 6), `${o.safe.ids.join()} ${o.safe.worst}`);
    check("Balanced is the plan with the best median", o.balanced.ids.join() === "A" && near(o.balanced.median, 10), `${o.balanced.ids.join()} ${o.balanced.median}`);
    check("Stretch is the plan with the best best case", o.stretch.ids.join() === "C" && near(o.stretch.best, 14), `${o.stretch.ids.join()} ${o.stretch.best}`);
    check("Safe has the best worst case among the plans that were run", r.evaluated.every((p) => p.worst <= o.safe.worst + 1e-12));
    check("Balanced has the best median among the plans that were run", r.evaluated.every((p) => p.median <= o.balanced.median + 1e-12));
    check("Stretch has the best best case among the plans that were run", r.evaluated.every((p) => p.best <= o.stretch.best + 1e-12));
    check("the worst case is named", o.balanced.worstCase.label === "Heatwave" && near(o.balanced.worstCase.value, 2) && o.stretch.worstCase.label === "Pandemic" && o.stretch.bestCase.label === "Oil price spike");
    check("worst, median and best are the minimum, middle and maximum of the case values", r.evaluated.every((p) => { const v = p.cases.map((c) => c.value).sort((a, b) => a - b); return near(p.worst, v[0]) && near(p.best, v[3]) && near(p.median, (v[1] + v[2]) / 2) && near(p.calm, p.cases[0].value); }));
    check("the changes that differ are listed per plan", o.safe.differing.map((d) => d.id).join() === "B" && o.balanced.differing.map((d) => d.id).join() === "A" && o.stretch.differing.map((d) => d.id).join() === "C" && r.common.length === 0 && r.identical.length === 0 && r.identicalNote === "");
    check("goal reach is reported for worst, median and calm", o.balanced.reachesGoal.calm && o.balanced.reachesGoal.median && !o.balanced.reachesGoal.worst && !o.safe.reachesGoal.calm);
    let ok = true;
    for (const role of PLAN_ROLES) for (const c of o[role].cases) {
      const shocks = c.ids.length ? CASES.find((k) => k.ids[0] === c.ids[0])!.shocks : [];
      if (!near(c.value, progressOf(heatGoal(10, 0), await simulate(o[role].plan, shocks)))) ok = false;
    }
    check("every reported figure equals a fresh simulation of that plan under that case", ok);
    check("the run count is the number of simulator calls", r.engineRuns === calls.length - PLAN_ROLES.length * 4, `${r.engineRuns} vs ${calls.length - 12}`);
    check("no plan is simulated twice under the same shocks", new Set(calls.slice(0, r.engineRuns)).size === r.engineRuns);
    check("the caveat names the cases and says each counts equally", r.caveat.includes("each counted equally") && r.caveat.includes("Heatwave") && r.caveat.includes("4 cases"), r.caveat);
    check("no wording of odds anywhere in the result text", !BANNED.test(JSON.stringify([r.caveat, r.identicalNote, steps.map((s) => s.note), Object.values(ROLE_META)])));
  }

  console.log("budget");
  {
    const specs: StubSpec[] = [...SPECS, { id: "D", heat: 3, cost: 150_000 }, { id: "E", heat: 2, cost: 100_000, under: { heatwave: 1.5 } }, { id: "F", heat: 0, cost: 50_000, inert: true }];
    const pool = specs.map(stubCandidate);
    for (const budget of [300_000, 450_000, 700_000, 2_000_000]) {
      const { simulate } = stubSimulator(specs);
      const r = await runPlanOptions(heatGoal(10, budget), pool, simulate, { shockCases: CASES, maxEngineRuns: 400 });
      const cost = (ids: string[]) => ids.reduce((s, id) => s + specs.find((x) => x.id === id)!.cost, 0);
      check(`no evaluated plan costs more than ${budget}`, r.evaluated.length > 0 && r.evaluated.every((p) => p.costUsd <= budget && p.costUsd === cost(p.ids)), `${r.evaluated.length} plans, max ${Math.max(...r.evaluated.map((p) => p.costUsd))}`);
      check(`a change with no modelled effect is never bought (${budget})`, r.evaluated.every((p) => !p.ids.includes("F")));
    }
    // With a large budget everything fits, and the fill variant is the plan with every useful change.
    const { simulate } = stubSimulator(specs);
    const r = await runPlanOptions(heatGoal(10, 2_000_000), pool, simulate, { shockCases: CASES, maxEngineRuns: 400 });
    check("the full-budget fill is among the plans run", r.evaluated.some((p) => p.origin === "fill" && p.ids.join() === "A,B,C,D,E"));
    check("with every change affordable, Safe is the plan with all of them", r.options!.safe.ids.join() === "A,B,C,D,E", r.options!.safe.ids.join());
    // Starting plan: stays in every option and is not charged.
    const start = [stubCandidate(specs[1]).modifier];
    const s2 = stubSimulator(specs);
    const kept = await runPlanOptions(heatGoal(10, 300_000), pool, s2.simulate, { shockCases: CASES, startPlan: start });
    check("changes already in the plan stay in every option and are not charged", PLAN_ROLES.every((role) => kept.options![role].plan[0].id === "B" && !kept.options![role].ids.includes("B") && kept.options![role].costUsd <= 300_000));
  }

  console.log("identical plans");
  {
    const specs: StubSpec[] = [{ id: "X", heat: 9, cost: 200_000 }, { id: "Y", heat: 4, cost: 200_000 }, { id: "Z", heat: 3, cost: 200_000, under: { heatwave: 0.5 } }];
    const { simulate } = stubSimulator(specs);
    const r = await runPlanOptions(heatGoal(8, 200_000), specs.map(stubCandidate), simulate, { shockCases: CASES });
    const o = r.options!;
    check("when one plan is best on every count, all three roles name it", o.safe.key === o.balanced.key && o.balanced.key === o.stretch.key && o.safe.ids.join() === "X");
    check("the result says the three are the same plan", r.identical.length === 1 && r.identical[0].length === 3 && r.identicalNote.includes("same plan") && o.safe.sameAs.sort().join() === "balanced,stretch", r.identicalNote);
    check("no difference is invented", PLAN_ROLES.every((role) => o[role].differing.length === 0) && r.common.map((c) => c.id).join() === "X");

    // Two of three: P is best on worst case and median, Q only on best case.
    const two: StubSpec[] = [{ id: "P", heat: 8, cost: 200_000 }, { id: "Q", heat: 7, cost: 200_000, under: { oil_price_spike: 2 } }];
    const r2 = await runPlanOptions(heatGoal(8, 200_000), two.map(stubCandidate), stubSimulator(two).simulate, { shockCases: CASES });
    check("when two roles agree, the result names the pair", r2.identical.length === 1 && r2.identical[0].join() === "safe,balanced" && r2.identicalNote.startsWith("Safe and Balanced are the same plan") && r2.options!.stretch.ids.join() === "Q" && r2.options!.stretch.sameAs.length === 0, r2.identicalNote);
  }

  console.log("selection rule on its own");
  {
    const plan = (key: string, worst: number, median: number, best: number, costUsd: number): EvaluatedPlan => ({ key, ids: [key], origin: "add", plan: [], costUsd, worst, median, best, calm: median, worstCase: { ids: [], label: "", value: worst }, bestCase: { ids: [], label: "", value: best }, cases: [], reachesGoal: { worst: false, median: false, calm: false } });
    const picked = pickOptions([plan("a", 5, 6, 7, 300), plan("b", 5, 6, 7, 200), plan("c", 4, 9, 9, 100), plan("d", 1, 2, 12, 100)])!;
    check("a tie on every figure goes to the cheaper plan", picked.safe.key === "b");
    check("each role reads its own figure", picked.balanced.key === "c" && picked.stretch.key === "d");
    check("nothing evaluated gives no options", pickOptions([]) === null);
    const vs = planVariants(["A"], SPECS.map(stubCandidate), 600_000, () => 1);
    check("variants are unique and within budget", new Set(vs.map((v) => v.key)).size === vs.length && vs.every((v) => v.costUsd <= 600_000) && vs.some((v) => v.origin === "remove" && v.ids.length === 0) && vs.some((v) => v.origin === "swap") && vs.some((v) => v.origin === "add"));
    check("the caveat for calm only still reads as a sentence", spreadCaveat(["Calm conditions"]).includes("1 cases") || spreadCaveat(["Calm conditions"]).length > 20);
  }

  console.log("stop and run limit");
  {
    const specs: StubSpec[] = [...SPECS, { id: "D", heat: 3, cost: 150_000 }, { id: "E", heat: 2, cost: 100_000 }];
    const pool = specs.map(stubCandidate);
    for (const cap of [3, 9, 12, 25, 60]) {
      const { simulate, calls } = stubSimulator(specs);
      const r = await runPlanOptions(heatGoal(10, 700_000), pool, simulate, { shockCases: CASES, maxEngineRuns: cap });
      check(`a limit of ${cap} runs is never exceeded`, calls.length <= cap && r.engineRuns === calls.length && r.maxEngineRuns === cap, `${calls.length} runs, ${r.evaluated.length} plans, stopped=${r.stopped}`);
      if (cap === 3) check("a limit too low for one whole plan gives no options and says why", r.options === null && r.stopped === "cap");
      if (cap === 25) check("a plan is only reported when all of its cases were run", r.evaluated.every((p) => p.cases.length === 4) && r.stopped === "cap" && r.notEvaluated > 0);
    }
    // Stop after the 14th engine run.
    const { simulate, calls } = stubSimulator(specs);
    let stopAt = 14;
    const steps: PlanOptionsStep[] = [];
    for await (const s of planOptions(heatGoal(10, 700_000), pool, simulate, { shockCases: CASES, maxEngineRuns: 400, shouldStop: () => calls.length >= stopAt })) steps.push(s);
    const r = steps[steps.length - 1].result!;
    check("a stop request ends the search with a final step", steps[steps.length - 1].phase === "done" && r.stopped === "user");
    check("no engine run starts after the stop request", calls.length === stopAt, String(calls.length));
    check("a plan interrupted part way is not reported", r.evaluated.every((p) => p.cases.length === 4));
    stopAt = 0;
    const none = await runPlanOptions(heatGoal(10, 700_000), pool, stubSimulator(specs).simulate, { shockCases: CASES, shouldStop: () => true });
    check("stopping at once gives no options", none.options === null && none.stopped === "user" && none.evaluated.length === 0);
  }

  console.log("fast model is for ordering only");
  {
    const specs: StubSpec[] = [...SPECS, { id: "D", heat: 3, cost: 150_000 }, { id: "E", heat: 2, cost: 100_000 }];
    const pool = specs.map(stubCandidate);
    const plain = await runPlanOptions(heatGoal(10, 700_000), pool, stubSimulator(specs).simulate, { shockCases: CASES, maxEngineRuns: 1000 });
    // A model that is badly wrong: it scores a plan by minus its size.
    const wrong = await runPlanOptions(heatGoal(10, 700_000), pool, stubSimulator(specs).simulate, { shockCases: CASES, maxEngineRuns: 1000, fastModel: (mods) => -mods.length });
    check("the basis of the ordering is reported", plain.shortlistBasis === "greedy_trials" && wrong.shortlistBasis === "fast_model");
    check("with enough runs a wrong model changes the order, not the answer", PLAN_ROLES.every((role) => wrong.options![role].key === plain.options![role].key && near(wrong.options![role].worst, plain.options![role].worst) && near(wrong.options![role].best, plain.options![role].best)));
    const noModel = await runPlanOptions(heatGoal(10, 700_000), pool, stubSimulator(specs).simulate, { shockCases: CASES, maxEngineRuns: 1000, fastModel: () => null });
    check("a model that does not cover the request is not used", noModel.shortlistBasis === "greedy_trials" && noModel.options!.safe.key === plain.options!.safe.key);
    // Exhaustive check: with every variant run, Safe / Balanced / Stretch match a brute force over the same variants.
    const { simulate } = stubSimulator(specs);
    const g = heatGoal(10, 700_000);
    let bestWorst = -Infinity, bestMedian = -Infinity, bestBest = -Infinity;
    for (const p of plain.evaluated) {
      const vals: number[] = [];
      for (const shocks of [[], ...CASES.map((c) => c.shocks)]) vals.push(progressOf(g, await simulate(p.plan, shocks)));
      vals.sort((a, b) => a - b);
      bestWorst = Math.max(bestWorst, vals[0]);
      bestMedian = Math.max(bestMedian, (vals[1] + vals[2]) / 2);
      bestBest = Math.max(bestBest, vals[3]);
    }
    check("the three picks match a brute force over every plan that was run", near(plain.options!.safe.worst, bestWorst) && near(plain.options!.balanced.median, bestMedian) && near(plain.options!.stretch.best, bestBest) && plain.stopped === null, `${plain.evaluated.length} plans`);
    const again = await runPlanOptions(heatGoal(10, 700_000), pool, stubSimulator(specs).simulate, { shockCases: CASES, maxEngineRuns: 1000 });
    check("same input, same result", JSON.stringify(again) === JSON.stringify(plain));
  }
}

async function engineCase() {
  const CAP = Number(process.env.PLAN_OPTIONS_CAP ?? 45);
  console.log(`real engine, Jurong East (limit ${CAP} engine runs)`);
  const world = await loadBaselineWorld("jurong_east", 2026);
  let sims = 0;
  const simulate = async (mods: WorldModifier[], shocks: Shock[]) => {
    sims++;
    return simulateTimeline(world, mods, 2026, 2036, "target_achieved", shocks);
  };
  const cands = candidateSites(areaDataFromWorld(world, 2027));
  const goalSentence = process.env.PLAN_OPTIONS_GOAL ?? "cut CO2 by 600 tonnes for under S$1M";
  const goal = parseGoal(goalSentence)!;
  const scope = { areaId: "jurong_east", pathway: "target_achieved", evDisplacement: "base", startYear: 2026, endYear: 2036 };
  const money = (usd: number) => formatMoney(usd, "SGD");
  const t0 = Date.now();
  let last: PlanOptionsStep | null = null;
  for await (const s of planOptions(goal, cands, simulate, { maxEngineRuns: CAP, preRank: makePreRank(scope, 5), fastModel: makeFastModel(scope, goal), money })) {
    last = s;
    console.log(`      [${s.phase}] ${s.engineRuns}/${s.maxEngineRuns} runs · ${s.note}`);
  }
  const seconds = (Date.now() - t0) / 1000;
  const r = last!.result!;
  check("the search ends with a result inside the run limit", !!r && r.engineRuns <= CAP && sims === r.engineRuns, `${sims} engine calls`);
  check("at least one plan was run under every case", r.evaluated.length >= 1 && !!r.options);
  if (r.options) {
    const n = presetShockCases().length + 1;
    check("every plan was run under calm conditions and each preset shock", r.evaluated.every((p) => p.cases.length === n) && r.caseLabels.length === n, `${n} cases`);
    check("every option fits the budget", PLAN_ROLES.every((role) => r.options![role].costUsd <= goal.budgetUsd));
    check("Safe, Balanced and Stretch each lead their own figure", r.evaluated.every((p) => p.worst <= r.options!.safe.worst && p.median <= r.options!.balanced.median && p.best <= r.options!.stretch.best));
    const safe = r.options.safe;
    const fresh = progressOf(goal, await simulate(safe.plan, presetShockCases().find((c) => c.ids[0] === safe.worstCase.ids[0])?.shocks ?? []));
    check("Safe's worst case matches a fresh engine run", near(fresh, safe.worst, 1e-9), `${fresh} vs ${safe.worst}`);
    console.log(`      goal: ${goalText(goal, money)}`);
    for (const role of PLAN_ROLES) {
      const o = r.options[role];
      console.log(`      ${ROLE_META[role].label.padEnd(8)} ${money(o.costUsd).padStart(9)} · worst ${levelText(goal, o.worst)} (${o.worstCase.label}) · median ${levelText(goal, o.median)} · best ${levelText(goal, o.best)} (${o.bestCase.label}) · calm ${levelText(goal, o.calm)} · ${o.origin}`);
      console.log(`               changes: ${o.ids.map((id) => cands.find((c) => c.id === id)!.label).join("; ") || "none"}`);
      console.log(`               differs: ${o.differing.map((d) => d.label).join("; ") || "nothing"}${o.sameAs.length ? ` · same plan as ${o.sameAs.join(", ")}` : ""}`);
    }
    if (r.identicalNote) console.log(`      ${r.identicalNote}`);
    console.log(`      ${r.caveat}`);
  }
  console.log(`      ${r.evaluated.length} plans compared, ${r.variantsGenerated} variants within budget, ordered by ${r.shortlistBasis}; ${r.greedyRuns} greedy runs + ${r.engineRuns - r.greedyRuns} comparison runs = ${r.engineRuns}; stopped=${r.stopped}; wall time ${seconds.toFixed(1)} s (${(seconds / Math.max(1, r.engineRuns) * 1000).toFixed(0)} ms per run)`);
}

async function main() {
  await stubChecks();
  if (process.env.PLAN_OPTIONS_SKIP_ENGINE !== "1") await engineCase();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
