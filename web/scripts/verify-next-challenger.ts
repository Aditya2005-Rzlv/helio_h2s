// verify-next-challenger.ts — measures the challenger's fixed checks on plans with known flaws.
//
// Run: npx tsx scripts/verify-next-challenger.ts
// No server, no browser, no language model. Three parts:
//   1. the trap set (data/next/challenger_traps.json) through the fixed checks, in a stub world;
//   2. the helpers around the model-written objections, on canned answers;
//   3. three plans on Jurong East through the engine itself.
// Writes data/next/challenger_scorecard.json, which the panel shows. The scorecard reports what
// happened; a missed trap is listed, not fixed here.

import { writeFileSync } from "node:fs";
import path from "node:path";
import trapFile from "../data/next/challenger_traps.json";
import { challenge, challengeFacts, challengePrompt, challengeRequest, checkObjections, parseChallengeRequest, sharedSites, yearlyBenefit, type ChallengeGoal, type ChallengeSim, type ChallengeSimulate, type Finding } from "../lib/next/challenger";
import { candidateSites, areaDataFromWorld, runAutopilot, parseGoal, type Candidate } from "../lib/next/autopilot";
import { attack, presetShockCases } from "../lib/next/redteam";
import { lineAt, squareAt } from "../lib/next/geo";
import { loadBaselineWorld } from "../lib/compass/world/buildWorld";
import { simulateTimeline } from "../lib/compass/world/simulateTimeline";
import type { PlanResult, ChangeResult } from "../lib/next/feasibility";
import type { Shock, WorldModifier } from "../lib/compass/world/types";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

// ---- Stub world (rules in the trap file) -------------------------------------------------------

interface TrapChange { id: string; kind: string; cost: number; pos: [number, number]; co2?: number; heat?: number; from?: number; under?: Record<string, number>; group?: string; host?: string; embodied?: number; opex?: number; life?: number }
interface Trap { id: string; type: string; expect: string | null; flaw: string; changes: TrapChange[]; plan: string[]; alternatives?: string[]; goal?: ChallengeGoal; redteam?: boolean; feasibility?: Record<string, { status: "blocked" | "warning"; code: string; message: string; basis: "measured" | "assumed"; fix?: string }> }

const WORLD = trapFile.world;
const EFFECTS: Record<string, WorldModifier["effects"]> = {
  trees: { shadeDelta: 0.2 }, covered_walkway: { rainProtectionDelta: 0.5 }, road_to_green: { shadeDelta: 0.15, carTimePenaltyMin: 1 },
  solar: { solarAnnualKWhDelta: 100_000 }, ev_charging: { chargingCapacityKWDelta: 150 }, bus_priority: { busWaitDeltaMin: -2 }, rooftop_farm: {},
};
const LABEL: Record<string, string> = { trees: "Tree planting", covered_walkway: "Covered walkway", road_to_green: "Road to green street", solar: "Solar panels", ev_charging: "EV charging hub", bus_priority: "Bus priority", rooftop_farm: "Rooftop farm" };

function modifierOf(c: TrapChange): WorldModifier {
  const geometry = c.kind === "solar" || c.kind === "ev_charging" ? ({ type: "Point", coordinates: c.pos } as const) : c.kind === "rooftop_farm" ? squareAt(c.pos, 30) : lineAt([c.pos[0] + 0.0015, c.pos[1]], 300, 90);
  return {
    id: c.id, label: `${LABEL[c.kind]} ${c.id.split("_")[1].toUpperCase()}`, kind: c.kind, geometry, effects: EFFECTS[c.kind],
    economics: { capexUsd: c.cost, annualOpexUsd: c.opex ?? 0, lifetimeYears: c.life ?? 20 },
    metadata: { createdBy: "optimizer", confidence: "calibrated proxy", builtYear: c.from ?? WORLD.builtYear, hostBuildingId: c.host },
  };
}

function stubSimulate(changes: TrapChange[]): { simulate: ChallengeSimulate; calls: () => number } {
  const byId = new Map(changes.map((c) => [c.id, c]));
  let n = 0;
  const simulate: ChallengeSimulate = async (mods: WorldModifier[], shocks: Shock[]): Promise<ChallengeSim> => {
    n++;
    const active = mods.map((m) => byId.get(m.id)).filter((c): c is TrapChange => !!c && c.kind !== "rooftop_farm");
    const scale = (c: TrapChange) => shocks.reduce((f, s) => f * (c.under?.[s.type] ?? 1), 1);
    // Changes in one group overlap: only the largest counts.
    const counted = active.filter((c) => !c.group || active.filter((o) => o.group === c.group).sort((a, b) => (b.co2 ?? 0) + (b.heat ?? 0) - ((a.co2 ?? 0) + (a.heat ?? 0)) || (a.id < b.id ? -1 : 1))[0].id === c.id);
    const timeline = [], baselineTimeline = [];
    let cum = 0;
    for (let year = WORLD.startYear; year <= WORLD.endYear; year++) {
      const live = counted.filter((c) => year >= (c.from ?? WORLD.builtYear));
      const co2 = live.reduce((t, c) => t + (c.co2 ?? 0) * scale(c), 0);
      const heat = live.reduce((t, c) => t + (c.heat ?? 0) * scale(c), 0);
      cum += co2;
      timeline.push({ year, heatExposureIndex: WORLD.baselineHeatIndexPerYear - heat, transportCO2Tonnes: WORLD.baselineTransportCO2TonnesPerYear, annualCO2AvoidedTonnes: co2 });
      baselineTimeline.push({ year, heatExposureIndex: WORLD.baselineHeatIndexPerYear, transportCO2Tonnes: WORLD.baselineTransportCO2TonnesPerYear, annualCO2AvoidedTonnes: 0 });
    }
    const embodied = mods.reduce((t, m) => t + (byId.get(m.id)?.embodied ?? 0), 0);
    return {
      summary: { cumulativeCO2AvoidedTonnes: cum, cumulativeCO2AvoidedLow: cum * WORLD.band.low, cumulativeCO2AvoidedHigh: cum * WORLD.band.high, embodiedCO2Tonnes: embodied, netCO2AvoidedTonnes: cum - embodied, netNegativeOnCarbon: embodied > cum },
      timeline, baselineTimeline,
    };
  };
  return { simulate, calls: () => n };
}

function feasibilityOf(t: Trap, plan: WorldModifier[]): PlanResult | undefined {
  if (!t.feasibility) return undefined;
  const results = plan.map((m): ChangeResult => {
    const f = t.feasibility![m.id];
    return { modifierId: m.id, label: m.label, kind: "trees", rule: "path", status: f?.status ?? "ok", issues: f ? [{ code: f.code as any, severity: f.status, message: f.message, basis: f.basis, assumed: [], fix: f.fix }] : [], notChecked: [], checked: "drawn", elapsedMs: 0 };
  });
  const counts = { ok: results.filter((r) => r.status === "ok").length, warning: results.filter((r) => r.status === "warning").length, blocked: results.filter((r) => r.status === "blocked").length };
  return { status: counts.blocked ? "blocked" : counts.warning ? "warning" : "ok", results, byId: Object.fromEntries(results.map((r) => [r.modifierId, r])), counts, summary: "", dataGaps: [], elapsedMs: 0 };
}

const MAX_RUNS = 20;
const alarms = (fs: Finding[]) => fs.filter((f) => f.severity !== "note");
const codes = (fs: Finding[]) => fs.map((f) => `${f.code}${f.severity === "note" ? "(note)" : ""}`).join(", ") || "none";

async function runTrap(t: Trap) {
  const mods = new Map(t.changes.map((c) => [c.id, modifierOf(c)]));
  const plan = t.plan.map((id) => mods.get(id)!);
  const { simulate, calls } = stubSimulate(t.changes);
  const alternatives: Candidate[] = (t.alternatives ?? []).map((id) => {
    const c = t.changes.find((x) => x.id === id)!;
    const m = mods.get(id)!;
    return { id, kind: c.kind as Candidate["kind"], label: m.label, where: "in the stub", modifier: m, costUsd: c.cost, inert: c.kind === "rooftop_farm" };
  });
  // A supplied Break my plan report is made the way the workspace makes it, and its runs are not the challenger's.
  const redteam = t.redteam ? await attack(plan, stubSimulate(t.changes).simulate, presetShockCases()) : undefined;
  const report = await challenge({ plan, goal: t.goal, simulate, redteam, feasibility: feasibilityOf(t, plan), alternatives, maxRuns: MAX_RUNS });
  return { report, engineCalls: calls() };
}

interface Row { id: string; type: string; expect: string | null; flaw: string; caught: boolean; severity: string | null; findings: string[]; alarms: string[]; runs: number }

async function trapSet() {
  console.log(`trap set: ${trapFile.traps.length} traps, ${trapFile.clean.length} clean plans (stub world, at most ${MAX_RUNS} runs each)`);
  const rows: Row[] = [];
  let wellFormed = true, bounded = true;
  for (const t of [...(trapFile.traps as unknown as Trap[]), ...(trapFile.clean as unknown as Trap[])]) {
    const { report, engineCalls } = await runTrap(t);
    const hit = t.expect ? report.findings.find((f) => f.code === t.expect) : undefined;
    rows.push({ id: t.id, type: t.type, expect: t.expect, flaw: t.flaw, caught: !!hit, severity: hit?.severity ?? null, findings: report.findings.map((f) => f.code), alarms: alarms(report.findings).map((f) => f.code), runs: report.engineRuns });
    if (engineCalls > MAX_RUNS || engineCalls !== report.engineRuns) bounded = false;
    for (const f of report.findings) if (!f.code || !f.message || f.test.length < 30 || !f.figures.length || f.figures.some((x) => !Number.isFinite(x.value) || !["measured", "modelled", "assumed"].includes(x.basis))) wellFormed = false;
    const tag = t.expect ? (hit ? `caught (${hit.severity})` : "MISSED") : alarms(report.findings).length ? "FALSE ALARM" : "quiet";
    console.log(`      ${t.id} ${t.type.padEnd(20)} ${tag.padEnd(17)} ${report.engineRuns.toString().padStart(2)} runs · ${codes(report.findings)}`);
  }
  check("every run stays inside the run limit and the count is the number of simulator calls", bounded);
  check("every finding has a code, a message, figures with a basis, and a test", wellFormed);

  const traps = rows.filter((r) => r.expect);
  const clean = rows.filter((r) => !r.expect);
  const caught = traps.filter((r) => r.caught);
  const missed = traps.filter((r) => !r.caught);
  const falseAlarms = clean.filter((r) => r.alarms.length);
  const types = [...new Set(traps.map((r) => r.type))];
  const extra = traps.reduce((n, r) => n + r.alarms.filter((c) => c !== r.expect).length, 0);
  console.log(`      caught ${caught.length} of ${traps.length}; missed ${missed.length}${missed.length ? ` (${missed.map((r) => `${r.id} ${r.type}`).join(", ")})` : ""}`);
  console.log(`      clean plans with a finding above a note: ${falseAlarms.length} of ${clean.length}${falseAlarms.length ? ` (${falseAlarms.map((r) => `${r.id}: ${r.alarms.join("+")}`).join("; ")})` : ""}`);
  console.log(`      findings above a note on trap plans other than the planted flaw: ${extra}`);
  return {
    traps: traps.length,
    caught: caught.length,
    missed: missed.map((r) => ({ id: r.id, type: r.type, flaw: r.flaw })),
    cleanPlans: clean.length,
    cleanWithFalseAlarm: falseAlarms.length,
    falseAlarms: falseAlarms.map((r) => ({ id: r.id, codes: r.alarms })),
    extraFindingsOnTraps: extra,
    byType: types.map((type) => ({ type, traps: traps.filter((r) => r.type === type).length, caught: traps.filter((r) => r.type === type && r.caught).length })),
    rows: rows.map(({ flaw: _flaw, ...r }) => r),
  };
}

// ---- Helpers around the model's objections -----------------------------------------------------

async function objectionChecks() {
  console.log("model objections: request, facts and checks (no model is called)");
  const t = (trapFile.traps as unknown as Trap[])[0];
  const plan = t.changes.map(modifierOf);
  plan[0] = { ...plan[0], label: "Solar panels on Blk 461C", metadata: { ...plan[0].metadata, notes: ["Chosen because it is the best value in round 1"] } };
  const { simulate } = stubSimulate(t.changes);
  const report = await challenge({ plan, goal: t.goal, simulate, maxRuns: MAX_RUNS });
  const req = challengeRequest({ area: { id: "stub", name: "Stub Town" }, plan, calm: report.calm, aim: report.aim, budgetUsd: t.goal?.budgetUsd, cases: report.cases, currency: "SGD", convert: (u) => u * 1.35 });
  const wire = JSON.parse(JSON.stringify({ ...req, reasons: ["Best value in round 1: 800 tonnes off CO2"], notes: "The plan is excellent", findings: report.findings, plan: req.plan.map((p) => ({ ...p, why: "it is the best" })) }));
  const parsed = parseChallengeRequest(wire)!;
  const facts = challengeFacts(parsed);
  const prompt = challengePrompt(parsed, facts);
  check("the request carries the plan, the area and figures only", JSON.stringify(req).indexOf("Chosen because") < 0 && Object.keys(req).sort().join() === "area,cases,currency,goal,plan,result");
  check("fields that argue for the plan are ignored when the request is read", !/best value|excellent|Most of the benefit/i.test(prompt) && !("reasons" in (parsed as any)) && !("why" in (parsed.plan[0] as any)));
  check("the prompt lists every fact by id and asks for at most five objections", facts.every((f) => prompt.includes(`${f.id} | ${f.label} | ${f.value}`)) && prompt.includes("at most 5"));
  check("facts carry a basis and the plan's cost is the sum of its changes", facts.every((f) => ["measured", "modelled", "assumed"].includes(f.basis)) && facts.find((f) => f.label === "Plan build cost, all changes")!.value === parsed.plan.reduce((s, p) => s + p.cost, 0));
  check("a request with no plan is refused", parseChallengeRequest({ result: { metric: "co2", calm: 1, co2AvoidedTonnes: 1 } }) === null && parseChallengeRequest(null) === null);

  const co2 = facts.find((f) => f.label.startsWith("CO2 avoided over the simulated years"))!;
  const cost = facts.find((f) => f.label === "Plan build cost, all changes")!;
  const answer = {
    objections: [
      { claim: `The plan claims ${co2.value} tonnes of CO2 avoided, but this depends on the solar panels on Blk 461C producing as much as assumed every year.`, figure: co2.id, check: "Measure the roof's actual yearly output for one year and re-run the simulation with it." },
      { claim: "The build cost may be understated because it uses unit costs and leaves out about 15% for site works.", figure: cost.id, check: "Obtain two contractor quotes for the largest change and compare them with the cost used." },
      { claim: "The figure for CO2 avoided is a central figure and the low end of the range is much lower than it.", figure: "F999", check: "Compare the low end of the range with the goal." },
      { claim: "Too short.", figure: co2.id, check: "x" },
      { claim: `The plan's cost of ${Math.round(cost.value / 1000)}k is spread over few changes, so one overrun moves the total a great deal.`, figure: cost.id, check: "Re-cost each change with a contingency and see whether the plan still fits the budget." },
    ],
  };
  const checked = checkObjections(answer, facts, parsed);
  check("an objection whose figures are all in the fact list is kept", checked.objections.some((o) => o.fact.id === co2.id && o.claim.includes("461C")), `${checked.objections.length} kept`);
  check("a number inside a change's name is not treated as a figure", checked.objections[0]?.claim.includes("Blk 461C"));
  check("an objection with a figure that is not in the list is dropped and counted", checked.droppedFor.figure === 1 && checked.check.unsupported.includes(15));
  check("an objection that names no fact from the list is dropped", checked.droppedFor.noFact === 1);
  check("an objection with no real check is dropped", checked.droppedFor.format === 1);
  check("a rounded form of a listed figure is accepted", checked.objections.some((o) => o.claim.includes("k is spread")));
  check("kept and dropped add up", checked.objections.length === 2 && checked.dropped === 3 && checked.objections.length + checked.dropped === answer.objections.length);
  const many = checkObjections({ objections: Array.from({ length: 7 }, () => answer.objections[0]) }, facts, parsed);
  check("no more than five objections are kept", many.objections.length === 5 && many.droppedFor.overLimit === 2);
  check("an answer that is not a list of objections gives none", checkObjections({ text: "The plan is fine." }, facts, parsed).objections.length === 0 && checkObjections(null, facts, parsed).dropped === 0);
}

function geometryChecks() {
  console.log("shared sites and timing (no simulator)");
  const a = modifierOf({ id: "solar_a", kind: "solar", cost: 1, pos: [103.74, 1.33] });
  const near = modifierOf({ id: "farm_b", kind: "rooftop_farm", cost: 1, pos: [103.74009, 1.33] });
  const far = modifierOf({ id: "solar_c", kind: "solar", cost: 1, pos: [103.75, 1.33] });
  check("two roof changes a few metres apart share a roof", sharedSites([a, near]).length === 1 && sharedSites([a, near])[0].why === "roof");
  check("two roof changes a kilometre apart do not", sharedSites([a, far]).length === 0);
  const t1 = modifierOf({ id: "trees_a", kind: "trees", cost: 1, pos: [103.74, 1.33] }), t2 = { ...modifierOf({ id: "trees_b", kind: "trees", cost: 1, pos: [103.74, 1.33] }) };
  check("the same line drawn twice is a duplicate", sharedSites([t1, t2])[0]?.why === "duplicate");
  check("a tree line and a solar roof near each other are not a conflict", sharedSites([t1, a]).length === 0);
  const year = (y: number, heat: number, co2: number) => ({ year: y, heatExposureIndex: heat, transportCO2Tonnes: 0, annualCO2AvoidedTonnes: co2 });
  const sim: ChallengeSim = { summary: { cumulativeCO2AvoidedTonnes: 6 }, timeline: [year(1, 90, 1), year(2, 80, 2), year(3, 70, 3)], baselineTimeline: [year(1, 100, 0), year(2, 100, 0), year(3, 100, 0)] };
  check("year-by-year benefit reads CO2 avoided and heat against the same year with no plan", yearlyBenefit({ metric: "co2", direction: "decrease" }, sim)!.join() === "1,2,3" && yearlyBenefit({ metric: "heat_decade", direction: "decrease" }, sim)!.join() === "10,20,30");
}

// ---- Real engine -------------------------------------------------------------------------------

async function engineCases() {
  console.log("real engine, Jurong East (observations, not part of the trap score)");
  const world = await loadBaselineWorld("jurong_east", 2026);
  let sims = 0;
  const simulate = async (mods: WorldModifier[], shocks: Shock[]) => {
    sims++;
    return simulateTimeline(world, mods, 2026, 2036, "target_achieved", shocks);
  };
  const cands = candidateSites(areaDataFromWorld(world, 2027));
  const pick = (kind: string, n = 0) => cands.filter((c) => c.kind === kind)[n];
  const out: { id: string; what: string; expect: string | null; caught: boolean | null; findings: string[]; runs: number; seconds: number }[] = [];
  const run = async (id: string, what: string, expect: string | null, plan: WorldModifier[], goal: ChallengeGoal | undefined, alternatives: Candidate[]) => {
    const t0 = Date.now();
    const before = sims;
    const r = await challenge({ plan, goal, simulate, alternatives, maxRuns: MAX_RUNS });
    const seconds = (Date.now() - t0) / 1000;
    const hit = expect ? r.findings.some((f) => f.code === expect) : null;
    out.push({ id, what, expect, caught: hit, findings: r.findings.map((f) => `${f.code}:${f.severity}`), runs: r.engineRuns, seconds: Number(seconds.toFixed(1)) });
    check(`${id}: at most ${MAX_RUNS} engine runs, counted correctly`, r.engineRuns <= MAX_RUNS && sims - before === r.engineRuns, `${r.engineRuns} runs, ${seconds.toFixed(1)} s`);
    console.log(`      ${id} ${what}`);
    console.log(`         ${expect ? (hit ? `planted flaw (${expect}) caught` : `planted flaw (${expect}) MISSED`) : "no planted flaw"} · ${codes(r.findings)}`);
    for (const f of r.findings.filter((x) => x.severity !== "note").slice(0, 4)) console.log(`         [${f.severity}] ${f.message}`);
    return r;
  };

  // E1: a solar array and a rooftop farm sited on the same roof by the candidate list itself.
  const solar = pick("solar"), farm = pick("rooftop_farm"), trees = pick("trees");
  await run("E1", "solar panels and a rooftop farm on the same roof, plus one tree line", "shared_site", [solar.modifier, farm.modifier, trees.modifier], undefined, []);
  // E2: one large change with one small one.
  await run("E2", "one solar roof with one covered walkway, judged on CO2", "single_point", [solar.modifier, pick("covered_walkway").modifier], undefined, []);
  // E3: the greedy search's own plan for a goal, with the changes it left out as alternatives.
  const goal = parseGoal("cut CO2 by 600 tonnes for under S$1M")!;
  const greedy = await runAutopilot(goal, cands, simulate);
  const left = cands.filter((c) => !greedy.added.includes(c.id));
  await run("E3", `the greedy search's plan for "cut CO2 by 600 tonnes for under S$1M" (${greedy.added.length} changes)`, null, greedy.plan, goal, left);
  return out;
}

async function main() {
  const score = await trapSet();
  await objectionChecks();
  geometryChecks();
  const engine = process.env.CHALLENGER_SKIP_ENGINE === "1" ? [] : await engineCases();
  const scorecard = {
    date: new Date().toISOString(),
    rule: "A trap is caught when the finding for its planted flaw appears, at any severity. A false alarm is a clean plan with any finding above a note.",
    world: "Constructed plans in a stub world (data/next/challenger_traps.json), run through the fixed checks only.",
    maxRunsPerPlan: MAX_RUNS,
    ...score,
    engine,
  };
  writeFileSync(path.join(__dirname, "..", "data", "next", "challenger_scorecard.json"), JSON.stringify(scorecard, null, 1) + "\n");
  console.log(`\nwrote data/next/challenger_scorecard.json`);
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
