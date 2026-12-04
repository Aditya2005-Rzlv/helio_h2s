// verify-next-autopilot.ts — checks for the autopilot search and the break-my-plan attack.
//
// Run: npx tsx scripts/verify-next-autopilot.ts
// No server and no browser. Most checks use a stub simulator whose metric is linear and additive,
// so the right answer is known by hand; the last block runs one real goal on Jurong East through
// the engine itself.

import {
  autopilot, runAutopilot, parseGoal, candidateSites, areaDataFromWorld, progressOf, readMetrics, progress, targetOf, goalText,
  type AreaData, type AutopilotStep, type Candidate, type Goal, type SimResult, type Simulate,
} from "../lib/next/autopilot";
import { attack, patch, planTargets, presetShockCases, outcomeText, type ShockCase } from "../lib/next/redteam";
import { loadBaselineWorld } from "../lib/compass/world/buildWorld";
import { simulateTimeline } from "../lib/compass/world/simulateTimeline";
import { DISTRICT_BUDGET_USD } from "../lib/compass/finance/intervention";
import type { Shock, WorldModifier } from "../lib/compass/world/types";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

// ---- Stub world --------------------------------------------------------------------------------
// Two years. With no plan: heat index 100 a year, transport CO2 500 tonnes a year. Each change
// takes a fixed number of heat points off every year and avoids a fixed number of tonnes in total.
// A pandemic scales CO2 avoided by (1 - drop); a heatwave scales heat points by (1 - severity).

interface StubSpec { id: string; heat: number; co2: number; cost: number; inert?: boolean }

const stubCandidate = (s: StubSpec): Candidate => ({
  id: s.id,
  kind: "trees",
  label: `Change ${s.id}`,
  where: "in the stub",
  costUsd: s.cost,
  inert: !!s.inert,
  modifier: {
    id: s.id,
    label: `Change ${s.id}`,
    geometry: { type: "Point", coordinates: [103.74, 1.33] },
    effects: {},
    economics: { capexUsd: s.cost, annualOpexUsd: 0, lifetimeYears: 15 },
    metadata: { createdBy: "optimizer", confidence: "calibrated proxy", builtYear: 2027 },
  },
});

function stubSimulator(specs: StubSpec[]) {
  const byId = new Map(specs.map((s) => [s.id, s]));
  const calls: string[] = [];
  const simulate: Simulate = async (mods: WorldModifier[], shocks: Shock[]): Promise<SimResult> => {
    calls.push(`${mods.map((m) => m.id).join("+")}|${shocks.map((s) => s.type).join("+")}`);
    let heatScale = 1, co2Scale = 1;
    for (const s of shocks) {
      if (s.type === "pandemic") co2Scale *= 1 - s.demandDropPct / 100;
      if (s.type === "heatwave") heatScale *= 1 - s.severity;
    }
    const heat = mods.reduce((t, m) => t + (byId.get(m.id)?.heat ?? 0), 0) * heatScale;
    const co2 = mods.reduce((t, m) => t + (byId.get(m.id)?.co2 ?? 0), 0) * co2Scale;
    const year = (h: number) => ({ heatExposureIndex: h, transportCO2Tonnes: 500 });
    return { summary: { cumulativeCO2AvoidedTonnes: co2 }, timeline: [year(100 - heat), year(100 - heat)], baselineTimeline: [year(100), year(100)] };
  };
  return { simulate, calls };
}

async function collect(goal: Goal, cands: Candidate[], simulate: Simulate, shocks: Shock[] = [], startPlan: WorldModifier[] = []): Promise<AutopilotStep[]> {
  const steps: AutopilotStep[] = [];
  for await (const s of autopilot(goal, cands, simulate, shocks, { startPlan })) steps.push(s);
  return steps;
}

const SPECS: StubSpec[] = [
  { id: "A", heat: 6, co2: 10, cost: 300_000 },
  { id: "B", heat: 5, co2: 40, cost: 300_000 },
  { id: "C", heat: 10, co2: 5, cost: 500_000 },
  { id: "D", heat: 1, co2: 30, cost: 100_000 },
];
const heatGoal = (pct: number, budgetUsd: number): Goal => ({ metric: "heat", direction: "decrease", targetChangePct: pct, budgetUsd });

async function stubChecks() {
  console.log("greedy search (stub simulator)");
  const cands = SPECS.map(stubCandidate);

  // Target 6%: A alone reaches it.
  {
    const { simulate, calls } = stubSimulator(SPECS);
    const steps = await collect(heatGoal(6, 2_000_000), cands, simulate);
    const round1 = steps.find((s) => s.phase === "search")!;
    const final = steps[steps.length - 1];
    check("the first step is the starting plan", steps[0].phase === "start" && steps[0].metricValue === 0 && steps[0].plan.length === 0);
    check("round 1 tries every candidate", round1.tried.length === 4);
    check("gain is the simulated change", near(round1.tried.find((t) => t.candidateId === "C")!.gain, 10) && near(round1.tried.find((t) => t.candidateId === "D")!.gain, 1));
    check("gain per dollar is gain over cost", round1.tried.every((t) => near(t.gainPerDollar, t.gain / t.costUsd, 1e-12)));
    check("it picks the best gain per dollar (a tie goes to the cheaper change)", round1.chosen === "A", String(round1.chosen));
    check("it stops as soon as the target is reached", steps.filter((s) => s.phase === "search").length === 1 && final.reached && final.stop === "reached");
    check("the final step carries the plan and its cost", final.done === true && final.added.join() === "A" && final.spentUsd === 300_000 && final.plan.map((m) => m.id).join() === "A");
    check("no second round is simulated after the target", !calls.some((c) => c.startsWith("A+")), calls.join(" "));
    check("the reported metric is the last simulation of the final plan", near(final.metricValue, progressOf(heatGoal(6, 0), await simulate(final.plan, []))));
    check("each chosen change has a reason in words", final.reasons?.length === 1 && final.reasons[0].candidateId === "A" && final.reasons[0].text.includes("round 1"));
    check("the first two changes left out have reasons", final.rejected?.length === 2 && final.rejected.every((r) => r.text.length > 20), JSON.stringify(final.rejected));
    check("left-out changes are listed best value first", final.rejected?.map((r) => r.candidateId).join() === "C,B", final.rejected?.map((r) => r.candidateId).join());
  }

  // Target 10%: greedy takes A then C, then the swap pass finds that C alone is enough.
  {
    const { simulate } = stubSimulator(SPECS);
    const steps = await collect(heatGoal(10, 2_000_000), cands, simulate);
    const search = steps.filter((s) => s.phase === "search");
    const beforeSwap = search[search.length - 1];
    const swap = steps.find((s) => s.phase === "swap")!;
    const final = steps[steps.length - 1];
    check("greedy chooses A then C", search.map((s) => s.chosen).join() === "A,C", search.map((s) => s.chosen).join());
    check("the plan grows one change per round", search.map((s) => s.plan.length).join() === "1,2");
    check("the swap pass removes a change the goal does not need", swap.swaps?.length === 1 && swap.swaps[0].out === "A" && swap.swaps[0].in === null && swap.swaps[0].savedUsd === 300_000, JSON.stringify(swap.swaps));
    check("the swap pass never makes the plan dearer", final.spentUsd <= beforeSwap.spentUsd && final.spentUsd === 500_000, `${beforeSwap.spentUsd} → ${final.spentUsd}`);
    check("the plan still reaches the goal after the swap pass", final.reached && near(final.metricValue, 10));
    check("a change removed by the swap pass is explained", !!final.rejected?.find((r) => r.candidateId === "A")?.text.includes("removed"));
  }

  // A cheaper replacement: greedy takes X then Z (14 points, 750k); Y can stand in for X (10 points, 600k).
  {
    const specs: StubSpec[] = [
      { id: "X", heat: 8, co2: 0, cost: 400_000 },
      { id: "Y", heat: 4, co2: 0, cost: 250_000 },
      { id: "Z", heat: 6, co2: 0, cost: 350_000 },
    ];
    const { simulate } = stubSimulator(specs);
    const steps = await collect(heatGoal(10, 2_000_000), specs.map(stubCandidate), simulate);
    const final = steps[steps.length - 1];
    const swap = steps.find((s) => s.phase === "swap")!;
    check("the swap pass replaces a change with a cheaper one that still reaches the goal", swap.swaps?.[0]?.out === "X" && swap.swaps[0].in === "Y" && final.added.join() === "Y,Z" && final.spentUsd === 600_000 && final.reached && near(final.metricValue, 10), JSON.stringify(swap.swaps));
    check("a change put in by the swap pass is explained", !!final.reasons?.find((r) => r.candidateId === "Y")?.text.includes("in place of"));
  }

  // Budget.
  {
    const { simulate } = stubSimulator(SPECS);
    const steps = await collect(heatGoal(50, 400_000), cands, simulate);
    const final = steps[steps.length - 1];
    check("it never spends more than the budget", steps.every((s) => s.spentUsd <= 400_000) && final.spentUsd === 400_000, String(final.spentUsd));
    check("with A bought, only D still fits", final.added.join() === "A,D", final.added.join());
    check("changes that do not fit are not simulated", steps.filter((s) => s.phase === "search")[1].unaffordable.sort().join() === "B,C" && steps.filter((s) => s.phase === "search")[1].tried.length === 1);
    check("it stops when the budget is exhausted", final.stop === "budget" && !final.reached);
    check("no swap pass runs when the goal was not reached", !steps.some((s) => s.phase === "swap"));
    const tight = await collect(heatGoal(50, 50_000), cands, simulate);
    check("a budget below every candidate buys nothing", tight[tight.length - 1].added.length === 0 && tight[tight.length - 1].stop === "budget");
  }

  // Nothing helps, inert candidates, starting plans.
  {
    const specs: StubSpec[] = [{ id: "N1", heat: 0, co2: 0, cost: 100_000 }, { id: "N2", heat: -2, co2: 0, cost: 100_000 }];
    const { simulate } = stubSimulator(specs);
    const steps = await collect(heatGoal(5, 1_000_000), specs.map(stubCandidate), simulate);
    const final = steps[steps.length - 1];
    check("it stops when nothing helps", final.stop === "no_gain" && final.added.length === 0 && final.spentUsd === 0);
    check("a change that makes things worse is never chosen", !final.added.includes("N2") && !!final.rejected?.find((r) => r.candidateId === "N2")?.text.includes("wrong way"));

    const withInert: StubSpec[] = [...SPECS, { id: "F", heat: 0, co2: 0, cost: 50_000, inert: true }];
    const s2 = stubSimulator(withInert);
    const run = await collect(heatGoal(6, 2_000_000), withInert.map(stubCandidate), s2.simulate);
    check("a change with no modelled effect is not simulated and never chosen", !s2.calls.some((c) => c.includes("F")) && !run[run.length - 1].added.includes("F"));

    const s3 = stubSimulator(SPECS);
    const start = [stubCandidate(SPECS[1]).modifier];
    const kept = await collect(heatGoal(10, 2_000_000), cands, s3.simulate, [], start);
    const end = kept[kept.length - 1];
    check("changes already in the plan stay and are not charged", end.plan[0].id === "B" && end.reached && !end.added.includes("B") && end.spentUsd === end.added.reduce((t, id) => t + SPECS.find((s) => s.id === id)!.cost, 0), `${end.added.join()} ${end.spentUsd}`);
    const already = await collect(heatGoal(4, 2_000_000), cands, s3.simulate, [], start);
    check("a plan that already reaches the goal adds nothing", already[already.length - 1].added.length === 0 && already[already.length - 1].reached && already[already.length - 1].spentUsd === 0);

    const empty = await collect(heatGoal(5, 1_000_000), [], stubSimulator([]).simulate);
    check("no candidates ends cleanly", empty[empty.length - 1].done === true && empty[empty.length - 1].stop === "no_candidates");

    let n = 0;
    const s4 = stubSimulator(SPECS);
    const halted: AutopilotStep[] = [];
    for await (const s of autopilot(heatGoal(50, 2_000_000), cands, s4.simulate, [], { shouldStop: () => ++n > 3 })) halted.push(s);
    check("a stop request ends the search with a final step", halted[halted.length - 1].done === true && halted[halted.length - 1].stop === "stopped");
  }

  // Absolute targets and shocks.
  {
    const { simulate } = stubSimulator(SPECS);
    const goal: Goal = { metric: "co2", direction: "decrease", target: 60, budgetUsd: 2_000_000 };
    const final = await runAutopilot(goal, cands, simulate);
    check("an absolute CO2 target is met by value for money (D then B)", final.added.join() === "D,B" && near(final.metricValue, 70) && final.reached, `${final.added.join()} ${final.metricValue}`);
    const pandemic: Shock = { type: "pandemic", startYear: 2030, durationYears: 2, demandDropPct: 50, recoveryYears: 3 };
    const shocked = await runAutopilot(goal, cands, simulate, [pandemic]);
    check("shocks are passed to every simulation", near(shocked.metricValue, 42.5) && !shocked.reached && shocked.added.length === 4, `${shocked.metricValue} ${shocked.added.join()}`);
  }

  // Determinism.
  {
    const a = await collect(heatGoal(10, 2_000_000), cands, stubSimulator(SPECS).simulate);
    const b = await collect(heatGoal(10, 2_000_000), cands, stubSimulator(SPECS).simulate);
    check("same input, same steps", JSON.stringify(a) === JSON.stringify(b));
    const shuffledTies = await collect(heatGoal(6, 2_000_000), [SPECS[2], SPECS[0], SPECS[1], SPECS[3]].map(stubCandidate), stubSimulator(SPECS).simulate);
    check("ties do not depend on list order when costs differ", shuffledTies.find((s) => s.phase === "search")!.chosen === "A");
  }
}

function parseChecks() {
  console.log("parseGoal");
  const sgd = (x: number) => Math.round(x / 1.35);
  const g1 = parseGoal("cut heat exposure 20% for under S$5M");
  check("percent, heat and an S$ budget", g1?.metric === "heat" && g1.direction === "decrease" && g1.targetChangePct === 20 && g1.budgetUsd === sgd(5_000_000) && !g1.budgetAssumed, JSON.stringify(g1));
  const g2 = parseGoal("Reduce CO2 by 600 tonnes with US$750k");
  check("tonnes, CO2 and a US$ budget", g2?.metric === "co2" && g2.target === 600 && g2.targetChangePct === undefined && g2.budgetUsd === 750_000, JSON.stringify(g2));
  const g3 = parseGoal("lower carbon emissions 5 percent, budget of 2 million SGD");
  check("the word percent, carbon and a spelled-out budget", g3?.metric === "co2" && g3.targetChangePct === 5 && g3.budgetUsd === sgd(2_000_000), JSON.stringify(g3));
  const g4 = parseGoal("make it 8% cooler across every year for $1.5m");
  check("a bare $ is read as Singapore dollars; 'every year' picks the all-years metric", g4?.metric === "heat_decade" && g4.targetChangePct === 8 && g4.budgetUsd === sgd(1_500_000), JSON.stringify(g4));
  const g5 = parseGoal("cut heat exposure 10%");
  check("no budget in the sentence uses the district budget and says so", g5?.budgetUsd === DISTRICT_BUDGET_USD && g5.budgetAssumed === true, JSON.stringify(g5));
  const g6 = parseGoal("avoid 2k tonnes of CO₂ for under 900k");
  check("k suffixes on tonnes and on a budget with no currency", g6?.metric === "co2" && g6.target === 2000 && g6.budgetUsd === sgd(900_000) && g6.direction === "decrease", JSON.stringify(g6));
  const g7 = parseGoal("Cut heat exposure by 12.5 % for S$ 1,200,000");
  check("decimals, spaces and thousands separators", g7?.targetChangePct === 12.5 && g7.budgetUsd === sgd(1_200_000), JSON.stringify(g7));
  check("the budget is not mistaken for the target", parseGoal("cut co2 for under S$500 by 300 tonnes")?.target === 300 && parseGoal("cut heat for S$20M")?.targetChangePct === undefined);
  check("no metric gives null", parseGoal("make the area nicer by 20% for S$1M") === null);
  check("no amount gives null", parseGoal("cut heat exposure for under S$1M") === null && parseGoal("cut heat") === null);
  check("heat needs a percentage, not tonnes", parseGoal("cut heat by 300 tonnes for S$1M") === null);
  check("impossible percentages give null", parseGoal("cut heat 0% for S$1M") === null && parseGoal("cut co2 250% for S$1M") === null);
  check("empty and odd input give null", parseGoal("") === null && parseGoal("   ") === null && parseGoal(undefined as unknown as string) === null);
  check("the same sentence parses the same way twice", JSON.stringify(parseGoal("cut heat exposure 20% for under S$5M")) === JSON.stringify(g1));
  check("a goal reads back as a sentence", goalText(g1!, (u) => `US$${u}`).startsWith("Cut heat exposure by 20%"));
}

function candidateChecks() {
  console.log("candidateSites");
  const corridor = (i: number, rev = false) => ({
    id: rev ? `s${i + 1}->s${i}` : `s${i}->s${i + 1}`,
    from: rev ? `Stop ${i + 1}` : `Stop ${i}`,
    to: rev ? `Stop ${i}` : `Stop ${i + 1}`,
    fromPos: [103.74 + (rev ? i + 1 : i) * 0.01, 1.33] as [number, number],
    toPos: [103.74 + (rev ? i : i + 1) * 0.01, 1.33] as [number, number],
    tripsPerDay: 1000 - i * 100,
    distKm: 1.1,
    shadeDeficit: 900 - i * 100,
  });
  const area: AreaData = {
    builtYear: 2027,
    corridors: [corridor(0), corridor(0, true), corridor(1), corridor(2), corridor(3)],
    roofs: [{ name: "Small Hall", pos: [103.75, 1.34], kwp: 200 }, { name: "Big Mall", pos: [103.76, 1.34], kwp: 900 }, { name: "Mid Block", pos: [103.77, 1.34], kwp: 500 }],
  };
  const a = candidateSites(area), b = candidateSites(area);
  check("about twelve candidates", a.length === 12, String(a.length));
  check("the same area gives the same candidates, ids and costs", JSON.stringify(a) === JSON.stringify(b));
  check("ids are unique and stable", new Set(a.map((c) => c.id)).size === a.length && a.every((c) => c.id.startsWith("auto_") && c.id === c.modifier.id));
  check("the kinds are trees, covered walkways, green streets, solar and a rooftop farm", ["trees", "covered_walkway", "road_to_green", "solar", "rooftop_farm"].every((k) => a.some((c) => c.kind === k)) && a.every((c) => c.modifier.kind === c.kind));
  check("the two directions of one street count once", a.filter((c) => c.kind === "trees").length === 4);
  check("the busiest unshaded corridor comes first", a[0].where.includes("Stop 0") && a[0].where.includes("Stop 1"));
  check("solar goes on the largest roofs", a.filter((c) => c.kind === "solar").map((c) => c.where).join() === "on Big Mall,on Mid Block");
  check("every candidate is costed and built in the given year", a.every((c) => c.costUsd > 0 && c.costUsd === c.modifier.economics.capexUsd && c.modifier.metadata.builtYear === 2027));
  check("only the rooftop farm has no modelled effect", a.filter((c) => c.inert).map((c) => c.kind).join() === "rooftop_farm");
  const trees = a.find((c) => c.kind === "trees")!;
  const [p, q] = (trees.modifier.geometry as { coordinates: [number, number][] }).coordinates;
  check("tree planting lies on its corridor and is at most 1.2 km", p[0] >= 103.74 - 1e-9 && q[0] <= 103.75 + 1e-9 && near(p[1], 1.33) && near(q[1], 1.33));
  check("an area with no data gives no candidates", candidateSites({ builtYear: 2027, corridors: [], roofs: [] }).length === 0);
  check("bad positions are skipped", candidateSites({ builtYear: 2027, corridors: [{ ...corridor(0), fromPos: [NaN, 1] as [number, number] }], roofs: [{ name: "x", pos: undefined as unknown as [number, number] }] }).length === 0);
}

async function redteamChecks() {
  console.log("break my plan (stub simulator)");
  const specs: StubSpec[] = [
    { id: "P1", heat: 6, co2: 60, cost: 300_000 },
    { id: "P2", heat: 4, co2: 40, cost: 300_000 },
    { id: "E1", heat: 0, co2: 30, cost: 100_000 },
    { id: "E2", heat: 0, co2: 80, cost: 400_000 },
    { id: "E3", heat: 1, co2: 0, cost: 50_000 },
  ];
  const plan = [specs[0], specs[1]].map((s) => stubCandidate(s).modifier);
  const pool = specs.map(stubCandidate);
  const cases: ShockCase[] = [
    { ids: ["mild"], label: "Mild pandemic", shocks: [{ type: "pandemic", startYear: 2030, durationYears: 1, demandDropPct: 10, recoveryYears: 1 }] },
    { ids: ["severe"], label: "Severe pandemic", shocks: [{ type: "pandemic", startYear: 2030, durationYears: 2, demandDropPct: 40, recoveryYears: 3 }] },
    { ids: ["heat"], label: "Heatwave", shocks: [{ type: "heatwave", startYear: 2029, durationYears: 3, severity: 0.2 }] },
    { ids: ["oil"], label: "Oil price spike", shocks: [{ type: "oil_price_spike", startYear: 2028, durationYears: 3, carCostIncreasePct: 40 }] },
  ];
  const { simulate, calls } = stubSimulator(specs);

  const targets = planTargets(await simulate(plan, []));
  check("targets are what the plan achieves with no shock", targets.length === 2 && near(targetOf(targets.find((t) => t.metric === "co2")!), 100) && near(targetOf(targets.find((t) => t.metric === "heat_decade")!), 10), JSON.stringify(targets));

  calls.length = 0;
  let ticks = 0;
  const report = await attack(plan, simulate, cases, undefined, { onProgress: () => ticks++ });
  check("every shock and every pair is simulated", report.tested === 10 && calls.length === 11 && ticks === 11, `${report.tested} ${calls.length} ${ticks}`);
  check("it returns the three worst cases", report.cases.length === 3 && !report.holds);
  check("the most damaging case is first", report.cases[0].ids.join("+") === "mild+severe" && near(report.cases[0].lossPct, 46), `${report.cases[0].ids.join("+")} ${report.cases[0].lossPct}`);
  check("cases are in order of loss", report.cases[0].lossPct >= report.cases[1].lossPct && report.cases[1].lossPct >= report.cases[2].lossPct);
  check("on equal loss the pair that also hurts a second target ranks above the single", report.cases[1].ids.join("+") === "severe+heat" && report.cases[2].ids.join("+") === "severe", report.cases.map((c) => c.ids.join("+")).join(" "));
  const worst = report.cases[0];
  check("it names the metric that failed and by how much", worst.failed.length === 1 && worst.failed[0].aim.metric === "co2" && near(worst.failed[0].target, 100) && near(worst.failed[0].achieved, 54) && near(worst.failed[0].lossPct, 46));
  check("a metric that holds is not reported as failed", worst.outcomes.find((o) => o.aim.metric === "heat_decade")!.failed === false);
  check("the outcome reads as a sentence", outcomeText(worst.failed[0]) === "CO2 avoided falls from 100 tonnes to 54 tonnes, 46% short", outcomeText(worst.failed[0]));
  const both = report.cases[1];
  check("failed metrics are listed worst first", both.failed.map((f) => f.aim.metric).join() === "co2,heat_decade" && near(both.failed[1].lossPct, 20));

  const calm = await attack(plan, simulate, [cases[3]]);
  check("a plan that holds says so", calm.holds && calm.cases.length === 1 && calm.cases[0].failed.length === 0 && near(calm.cases[0].lossPct, 0));
  const given = await attack(plan, simulate, [cases[1]], [{ metric: "co2", direction: "decrease", target: 50 }]);
  check("explicit targets are used when given", given.holds && near(given.cases[0].lossPct, -20));
  check("a single shock ranks above a pair that is no worse", (await attack(plan, simulate, [cases[1], cases[3]])).cases[0].ids.join("+") === "severe");

  // Patch under the severe pandemic: 100 t promised, 60 t delivered. E2 (80 t, 48 under the shock) closes the gap.
  const severe = (await attack(plan, simulate, [cases[1]])).cases[0];
  const fix = await patch(plan, severe, pool, simulate, { budgetUsd: 1_000_000 });
  const after = progress(severe.failed[0].aim, readMetrics(await simulate(fix.plan, severe.shocks)).co2);
  check("the patch restores the failed metric under the shock", fix.ok && after >= 100 - 1e-9 && near(fix.after, after), `${fix.after} ${after}`);
  check("the patch keeps the original plan and only adds changes", fix.plan.slice(0, 2).map((m) => m.id).join() === "P1,P2" && fix.added.length === fix.plan.length - 2 && fix.added.every((c) => !["P1", "P2"].includes(c.id)));
  check("the patch is the cheapest set found, and is costed", fix.added.map((c) => c.id).join() === "E2" && fix.costUsd === 400_000, `${fix.added.map((c) => c.id).join()} ${fix.costUsd}`);
  check("the patch explains itself", fix.text.includes("Change E2") && fix.text.includes("Severe pandemic"));

  const poor = await patch(plan, severe, pool, simulate, { budgetUsd: 150_000 });
  check("a patch that cannot fit the budget reports failure and leaves the plan alone", !poor.ok && poor.added.length === 0 && poor.plan === plan && poor.costUsd === 0 && poor.text.includes("unchanged"), poor.text);
  const weak = await patch(plan, severe, [pool[4]], simulate, { budgetUsd: 1_000_000 });
  check("candidates that are not enough report failure", !weak.ok && weak.text.includes("None of the candidate changes is enough") && weak.plan === plan, weak.text);
  const none = await patch(plan, calm.cases[0], pool, simulate, { budgetUsd: 1_000_000 });
  check("nothing failed, nothing patched", none.ok && none.added.length === 0 && none.simulations === 0);
  check("the preset list covers every shock in the Shocks panel", presetShockCases().length >= 5 && presetShockCases().every((c) => c.ids.length === 1 && c.shocks.length === 1 && c.label.length > 3));
}

async function engineChecks() {
  console.log("real engine, Jurong East");
  const world = await loadBaselineWorld("jurong_east", 2026);
  let sims = 0;
  const simulate = async (mods: WorldModifier[], shocks: Shock[]) => {
    sims++;
    return simulateTimeline(world, mods, 2026, 2036, "target_achieved", shocks);
  };
  const cands = candidateSites(areaDataFromWorld(world, 2027));
  check("the area yields about twelve candidates", cands.length >= 10 && cands.length <= 14, String(cands.length));
  check("candidates are identical on a second call", JSON.stringify(cands) === JSON.stringify(candidateSites(areaDataFromWorld(world, 2027))));

  const goal = parseGoal("cut heat exposure 10% for under S$2M")!;
  const t0 = Date.now();
  const steps: AutopilotStep[] = [];
  for await (const s of autopilot(goal, cands, simulate)) steps.push(s);
  const ms = Date.now() - t0;
  const final = steps[steps.length - 1];
  console.log(`      ${final.note} (${final.simulations} simulations, ${(ms / 1000).toFixed(1)} s)`);
  check("the search terminates with a final step", final.done === true && steps.length >= 2 && steps.length <= cands.length + 4);
  check("it reaches the goal within the budget", final.reached && final.spentUsd <= goal.budgetUsd && final.spentUsd === final.added.reduce((t, id) => t + cands.find((c) => c.id === id)!.costUsd, 0), `${final.metricValue} ${final.spentUsd}`);
  const fresh = await simulate(final.plan, []);
  check("the reported metric matches a fresh simulation of the final plan", near(final.metricValue, progressOf(goal, fresh), 1e-9), `${final.metricValue} vs ${progressOf(goal, fresh)}`);
  check("the reported metric agrees with the header's rounded heat figure", Math.abs(final.metricValue - fresh.summary.heatExposureReducedPct) <= 0.6, `${final.metricValue} vs ${fresh.summary.heatExposureReducedPct}`);
  check("the simulation count is the number of engine calls", final.simulations === sims - 1, `${final.simulations} vs ${sims - 1}`);
  const again = await runAutopilot(goal, cands, simulate);
  check("a second run gives the same plan and metric", again.added.join() === final.added.join() && again.metricValue === final.metricValue);

  const report = await attack(final.plan, simulate, presetShockCases());
  const n = presetShockCases().length;
  check("the attack runs every shock and pair and returns three cases in order", report.tested === n + (n * (n - 1)) / 2 && report.cases.length === 3 && report.cases[0].lossPct >= report.cases[2].lossPct);
  console.log(`      worst case: ${report.cases[0].label} (${report.cases[0].outcomes.map(outcomeText).join("; ")})`);
  const fix = await patch(final.plan, report.cases[0], cands, simulate, { budgetUsd: DISTRICT_BUDGET_USD });
  console.log(`      ${fix.text}`);
  if (fix.ok && fix.aim) {
    const under = progress(fix.aim, readMetrics(await simulate(fix.plan, report.cases[0].shocks))[fix.aim.metric]);
    check("a patch that claims success holds in a fresh simulation under the shock", under >= fix.target - 1e-9 && near(under, fix.after, 1e-9), `${under} vs ${fix.target}`);
  } else check("a patch that fails leaves the plan unchanged", fix.plan === final.plan && fix.added.length === 0);
}

async function main() {
  await stubChecks();
  parseChecks();
  candidateChecks();
  await redteamChecks();
  await engineChecks();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
