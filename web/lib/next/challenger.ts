// Challenger: a second line of attack on a plan, apart from replaying shocks (redteam.ts).
//
// Layer A (this file, `challenge`) is a set of fixed checks on the plan's assumptions and internal
// consistency. No model is involved. Each finding carries the figures it used, where each figure
// comes from, and a test that would overturn it.
//
// Layer B (this file's request, fact, prompt and checking helpers; the call itself is in
// app/api/next/challenge/route.ts) asks a language model for objections. It is given only the plan,
// the area and the engine's figures. Nothing that argues for the plan (the search's reasons, notes,
// Layer A's findings) is sent, and every figure in its answer must be in the fact list.
//
// Pure: no network, no DOM, no data loaders. The caller injects `simulate`.

import type { AssumptionEntry, ScenarioResult, WorldModifier } from "@/lib/compass/world/types";
import { METRICS, defaultMoney, levelText, progress, reaches, targetOf, type Aim, type Candidate, type MetricId, type SimResult, type SimYear, type Simulate } from "./autopilot";
import { FAIL_TOLERANCE_PCT, presetShockCases, type AttackReport, type ShockCase } from "./redteam";
import { componentsOf, kindOf, KIND_META } from "./kinds";
import { distM, geometryCentre, pointInRing, type LngLat } from "./geo";
import { checkNumbers, clockOrCount, numberTokens, type NumberCheck } from "./numbers";
import type { GuardBasis } from "./guard";
import type { PlanResult } from "./feasibility";

// ---- Result view -----------------------------------------------------------------------------

/** One simulated year as the checks read it. A YearResult satisfies it. */
export interface ChallengeYear extends SimYear {
  year?: number;
  annualCO2AvoidedTonnes?: number;
}

/** The part of a simulation result the checks read. A full ScenarioResult satisfies it. */
export interface ChallengeSim extends SimResult {
  summary: SimResult["summary"] &
    Partial<Pick<ScenarioResult["summary"], "cumulativeCO2AvoidedLow" | "cumulativeCO2AvoidedHigh" | "embodiedCO2Tonnes" | "netCO2AvoidedTonnes" | "netNegativeOnCarbon" | "carbonPaybackYear" | "benefitCostRatio" | "heatExposureReducedPct" | "costPerTonneUsd">>;
  timeline: ChallengeYear[];
  baselineTimeline: ChallengeYear[];
  assumptions?: AssumptionEntry[];
  placementWarnings?: ScenarioResult["placementWarnings"];
}

export type ChallengeSimulate = Simulate<ChallengeSim>;

// ---- Findings --------------------------------------------------------------------------------

export type Severity = "serious" | "caution" | "note";
export const SEVERITIES: Severity[] = ["serious", "caution", "note"];
export const SEVERITY_LABEL: Record<Severity, string> = { serious: "Serious", caution: "Worth checking", note: "For the record" };

export type FigureBasis = "measured" | "modelled" | "assumed";

export interface Figure {
  label: string;
  value: number;
  unit?: string;
  basis: FigureBasis;
}

export type FindingCode =
  | "over_budget" | "goal_missed" | "single_point" | "dead_weight" | "late_benefit" | "calm_only" | "shock_shortfall"
  | "cheaper_alternative" | "blocked_change" | "feasibility_warning" | "placement_flag" | "shared_site"
  | "within_uncertainty" | "goal_inside_band" | "carbon_debt" | "no_modelled_effect" | "costs_exceed_benefits" | "speculative_basis";

export interface Finding {
  /** Stable identifier of the check that fired. */
  code: FindingCode;
  severity: Severity;
  title: string;
  /** Plain sentences. Every number in it is one of `figures`. */
  message: string;
  figures: Figure[];
  /** A concrete test whose outcome would overturn the finding. */
  test: string;
  /** The changes the finding is about. */
  changeIds: string[];
}

/** Thresholds of the checks. Fixed judgement calls, shown beside each finding as assumed figures. */
export const LIMITS = {
  /** Share of the benefit from one change at which the plan is said to depend on it. */
  singlePointCaution: 0.6,
  singlePointSerious: 0.8,
  /** A change that adds less than this share of the benefit is carrying no weight. */
  deadWeightShare: 0.02,
  /** Share of the horizon's benefit in its last three years. */
  lateCaution: 0.5,
  lateSerious: 0.7,
  /** Loss under a shock, as a share of the calm figure, reported when there is no goal to hold the plan to. */
  shockShortfall: 0.25,
  /** How many times dearer per unit the plan's weakest change is than the best change left out. */
  alternativeCaution: 3,
  alternativeSerious: 10,
  /** Two roof changes closer than this are treated as on one roof (metres). */
  sameRoofM: 25,
  /** Two changes of one kind closer than this are treated as the same change drawn twice (metres). */
  duplicateM: 10,
  /** Embodied carbon as a share of the CO2 avoided. */
  carbonDebtCaution: 0.5,
  /** Share of the plan's cost in changes the simulation gives no effect. */
  inertCostCaution: 0.1,
} as const;

export interface ChallengeGoal extends Aim {
  budgetUsd?: number;
}

export interface ChallengeInput {
  plan: WorldModifier[];
  /** What the plan is held to. Without it the checks measure the CO2 the plan avoids (or its heat cut when it avoids none). */
  goal?: ChallengeGoal;
  simulate: ChallengeSimulate;
  /** The plan's result with no shock, if the caller already has it (saves one run). */
  calm?: ChallengeSim;
  /** A Break my plan report for this plan. When given, no shock is run again. */
  redteam?: AttackReport;
  /** The feasibility screen's result for this plan. */
  feasibility?: PlanResult;
  /** Changes left out of the plan, best first. The first `maxAlternatives` are tried. */
  alternatives?: Candidate[];
  shockCases?: ShockCase[];
  /** Limit on engine runs for the whole challenge. */
  maxRuns?: number;
  maxLeaveOneOut?: number;
  maxAlternatives?: number;
  shouldStop?: () => boolean;
  onProgress?: (runs: number, maxRuns: number) => void;
  money?: (usd: number) => string;
}

export interface Contribution {
  modifierId: string;
  label: string;
  costUsd: number;
  /** The plan's figure minus the figure without this change, in the aim's unit. */
  amount: number;
  /** `amount` as a share of the plan's figure. */
  share: number;
}

export interface ChallengeReport {
  aim: Aim;
  /** The plan's figure with no shock, in the aim's unit. */
  calmValue: number;
  costUsd: number;
  findings: Finding[];
  counts: Record<Severity, number>;
  /** Per-change effect from runs with that change removed. Empty when those runs were not made. */
  contributions: Contribution[];
  /** The plan's figure under each case that was looked at. */
  cases: { label: string; value: number }[];
  /** Checks that could not run, with the reason. */
  notChecked: string[];
  engineRuns: number;
  maxRuns: number;
  /** The calm result the checks used, for the caller to reuse. */
  calm: ChallengeSim;
}

export const DEFAULT_CHALLENGE_RUNS = 20;

const pctOf = (share: number) => Math.round(share * 100);
const num = (x: number, digits = 0) => Number(x.toFixed(digits)).toLocaleString("en-US", { maximumFractionDigits: digits });
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const usd = (label: string, value: number): Figure => ({ label, value: Math.round(value), unit: "USD", basis: "assumed" });
const ROOF_KINDS = new Set(["solar", "rooftop_farm"]);

/** The metric's unit for an aim: percent for a percentage aim, otherwise tonnes or index points. */
export const aimUnit = (aim: Aim): string => (aim.targetChangePct != null ? "%" : METRICS[aim.metric].unit);

/** Year-by-year movement toward the aim in the metric's own unit, or null when the result does not hold it. */
export function yearlyBenefit(aim: Pick<Aim, "metric" | "direction">, r: ChallengeSim): number[] | null {
  const sign = aim.direction === "increase" ? -1 : 1;
  if (aim.metric === "co2") {
    if (!r.timeline.length || r.timeline.some((y) => typeof y.annualCO2AvoidedTonnes !== "number")) return null;
    return r.timeline.map((y) => sign * (y.annualCO2AvoidedTonnes as number));
  }
  if (r.timeline.length !== r.baselineTimeline.length) return null;
  return r.timeline.map((y, i) => sign * (r.baselineTimeline[i].heatExposureIndex - y.heatExposureIndex));
}

/** Pairs of changes that sit on the same roof or the same ground, from geometry alone. */
export function sharedSites(plan: WorldModifier[]): { a: WorldModifier; b: WorldModifier; why: "roof" | "overlap" | "duplicate"; metres: number }[] {
  const out: { a: WorldModifier; b: WorldModifier; why: "roof" | "overlap" | "duplicate"; metres: number }[] = [];
  const centre = (m: WorldModifier): LngLat => geometryCentre(m.geometry);
  const ring = (m: WorldModifier) => (m.geometry.type === "Polygon" ? m.geometry.coordinates[0] ?? [] : null);
  const ends = (m: WorldModifier) => (m.geometry.type === "LineString" ? [m.geometry.coordinates[0], m.geometry.coordinates[m.geometry.coordinates.length - 1]] : null);
  for (let i = 0; i < plan.length; i++)
    for (let j = i + 1; j < plan.length; j++) {
      const a = plan[i], b = plan[j];
      const ka = kindOf(a), kb = kindOf(b);
      const metres = distM(centre(a), centre(b));
      const host = a.metadata?.hostBuildingId && a.metadata.hostBuildingId === b.metadata?.hostBuildingId;
      if (ROOF_KINDS.has(ka) && ROOF_KINDS.has(kb) && (host || metres <= LIMITS.sameRoofM)) {
        out.push({ a, b, why: "roof", metres });
        continue;
      }
      if (ka === kb) {
        const ea = ends(a), eb = ends(b);
        const sameLine = ea && eb && ((distM(ea[0], eb[0]) <= LIMITS.duplicateM && distM(ea[1], eb[1]) <= LIMITS.duplicateM) || (distM(ea[0], eb[1]) <= LIMITS.duplicateM && distM(ea[1], eb[0]) <= LIMITS.duplicateM));
        if (sameLine || (!ea && !eb && metres <= LIMITS.duplicateM)) {
          out.push({ a, b, why: "duplicate", metres });
          continue;
        }
      }
      const ra = ring(a), rb = ring(b);
      if (ra && rb && (pointInRing(centre(a), rb) || pointInRing(centre(b), ra))) out.push({ a, b, why: "overlap", metres });
    }
  return out;
}

const SHARED_ISSUES = new Set(["roof_overcommitted", "plan_overlaps_change", "plan_duplicate", "plan_road_through_change"]);

/**
 * Layer A: run the fixed checks on a plan. Engine runs are bounded by `maxRuns`: one for calm
 * conditions (unless supplied), then one per change removed, then one per shock (unless a Break my
 * plan report is supplied), then one per alternative.
 */
export async function challenge(input: ChallengeInput): Promise<ChallengeReport> {
  const { plan } = input;
  const money = input.money ?? defaultMoney;
  const maxRuns = Math.max(1, Math.floor(input.maxRuns ?? DEFAULT_CHALLENGE_RUNS));
  let engineRuns = 0;
  const canRun = () => engineRuns < maxRuns && input.shouldStop?.() !== true;
  const run: ChallengeSimulate = async (mods, shocks) => {
    engineRuns++;
    const r = await input.simulate(mods, shocks);
    input.onProgress?.(engineRuns, maxRuns);
    return r;
  };
  const findings: Finding[] = [];
  const notChecked: string[] = [];
  const labelOf = (id: string) => plan.find((m) => m.id === id)?.label ?? id;

  const calm = input.calm ?? (await run(plan, []));

  // The aim the plan is measured on.
  let aim: Aim;
  if (input.goal) aim = { metric: input.goal.metric, direction: input.goal.direction, targetChangePct: input.goal.targetChangePct, target: input.goal.target };
  else {
    const co2: Aim = { metric: "co2", direction: "decrease" };
    aim = progress(co2, METRICS.co2.read(calm)) > 0 ? co2 : { metric: "heat_decade", direction: "decrease", targetChangePct: undefined };
  }
  const hasTarget = !!input.goal && (aim.targetChangePct != null || aim.target != null);
  const value = (r: SimResult) => progress(aim, METRICS[aim.metric].read(r));
  const level = (x: number) => levelText(aim, x);
  const unit = aimUnit(aim);
  const fig = (label: string, v: number, basis: FigureBasis = "modelled", u: string = unit): Figure => ({ label, value: v, unit: u, basis });
  const noun = aim.metric === "co2" ? "CO2 avoided" : `the cut in ${METRICS[aim.metric].noun}`;
  const full = value(calm);
  const target = hasTarget ? targetOf(aim) : null;
  const costOf = (m: WorldModifier) => m.economics?.capexUsd ?? 0;
  const costUsd = sum(plan.map(costOf));
  const active = plan.filter((m) => componentsOf(m).length > 0);
  const inert = plan.filter((m) => componentsOf(m).length === 0);

  // -- Budget and goal in calm conditions --------------------------------------------------------
  const budget = input.goal?.budgetUsd;
  if (budget != null && costUsd > budget)
    findings.push({
      code: "over_budget",
      severity: "serious",
      title: "The plan costs more than the budget",
      message: `The changes cost ${money(costUsd)} to build against a budget of ${money(budget)}.`,
      figures: [usd("Plan build cost", costUsd), { ...usd("Budget", budget), label: "Budget (as stated)" }],
      test: `Add up the build cost of every change. The finding goes away when the total is at most ${money(budget)}.`,
      changeIds: plan.map((m) => m.id),
    });
  const reachedCalm = target != null && reaches(aim, full);
  if (target != null && !reachedCalm)
    findings.push({
      code: "goal_missed",
      severity: "serious",
      title: "The plan does not reach its goal even in calm conditions",
      message: `With no shock the plan gives ${level(full)} of ${noun} against a goal of ${level(target)}.`,
      figures: [fig(`Plan, calm conditions: ${noun}`, full), fig("Goal (as stated)", target, "assumed")],
      test: `Simulate the plan with no shock. The finding goes away when ${noun} is at least ${level(target)}.`,
      changeIds: [],
    });

  // -- Each change removed in turn ---------------------------------------------------------------
  const contributions: Contribution[] = [];
  const looLimit = Math.max(0, input.maxLeaveOneOut ?? 6);
  if (active.length >= 2 && full > 0) {
    const order = [...active].sort((a, b) => costOf(b) - costOf(a)).slice(0, looLimit);
    for (const m of order) {
      if (!canRun()) break;
      const without = value(await run(plan.filter((x) => x.id !== m.id), []));
      contributions.push({ modifierId: m.id, label: m.label, costUsd: costOf(m), amount: full - without, share: (full - without) / full });
    }
    if (contributions.length < active.length) notChecked.push(`Only ${contributions.length} of ${active.length} changes were removed in turn (run limit), starting with the most expensive. A change that was not removed could matter more than the ones listed.`);
  } else if (active.length >= 2) notChecked.push("The plan does not move the measured figure in calm conditions, so no change's share of the benefit can be worked out.");

  if (contributions.length) {
    const top = [...contributions].sort((a, b) => b.share - a.share)[0];
    if (top.share >= LIMITS.singlePointCaution)
      findings.push({
        code: "single_point",
        severity: top.share >= LIMITS.singlePointSerious ? "serious" : "caution",
        title: "Most of the benefit rests on one change",
        message: `${top.label} accounts for ${pctOf(top.share)}% of ${noun}: the plan gives ${level(full)}, and ${level(full - top.amount)} without it. If that one change is delayed, shrunk or dropped, most of the plan goes with it.`,
        figures: [fig("Plan, calm conditions", full), fig(`Plan without ${top.label}`, full - top.amount), fig("Share of the benefit from that change", pctOf(top.share), "modelled", "%"), fig("Share at which this is reported", pctOf(LIMITS.singlePointCaution), "assumed", "%")],
        test: `Simulate the plan without ${top.label}. The finding goes away when the plan keeps more than ${pctOf(1 - LIMITS.singlePointCaution)}% of its ${noun} without it, for instance after adding a second change that works on its own.`,
        changeIds: [top.modifierId],
      });
    const dead = contributions.filter((c) => c.share < LIMITS.deadWeightShare && c.costUsd > 0);
    if (dead.length) {
      const deadCost = sum(dead.map((c) => c.costUsd));
      const harmful = dead.some((c) => c.amount < 0);
      findings.push({
        code: "dead_weight",
        severity: harmful || deadCost / Math.max(1, costUsd) >= LIMITS.inertCostCaution ? "caution" : "note",
        title: dead.length === 1 ? "One change adds almost nothing to the plan" : `${dead.length} changes add almost nothing to the plan`,
        message: `${dead.map((c) => `Removing ${c.label} changes ${noun} by ${level(c.amount)}`).join(". ")}. Together they cost ${money(deadCost)}. They may duplicate what another change already does, or work on a figure this plan is not measured on.`,
        figures: [...dead.map((c) => fig(`Effect of ${c.label} (plan with it less plan without it)`, c.amount)), usd("Build cost of these changes", deadCost), fig("Plan, calm conditions", full)],
        test: `Simulate the plan without ${dead.length === 1 ? dead[0].label : "each of these changes"}. The finding goes away when removing it costs more than ${pctOf(LIMITS.deadWeightShare)}% of ${noun}, or when it is in the plan for a benefit measured elsewhere.`,
        changeIds: dead.map((c) => c.modifierId),
      });
    }
  }

  // -- Benefit arriving late ---------------------------------------------------------------------
  const yearly = yearlyBenefit(aim, calm);
  if (!yearly) notChecked.push("The result does not hold a year-by-year figure for this metric, so the timing of the benefit was not checked.");
  else if (yearly.length >= 6) {
    const total = sum(yearly);
    const lastThree = sum(yearly.slice(-3));
    if (total > 0) {
      const share = lastThree / total;
      if (share >= LIMITS.lateCaution)
        findings.push({
          code: "late_benefit",
          severity: share >= LIMITS.lateSerious ? "serious" : "caution",
          title: "Most of the benefit arrives in the last three years",
          message: `${pctOf(share)}% of the benefit over the ${yearly.length} simulated years falls in the last three. An even spread would put ${pctOf(3 / yearly.length)}% there. A plan judged on its final total can look the same as one that delivers from the start, but it is exposed for longer to delay and to anything that changes before then.`,
          figures: [fig("Share of the benefit in the last three years", pctOf(share), "modelled", "%"), fig("Share if spread evenly", pctOf(3 / yearly.length), "modelled", "%"), fig("Simulated years", yearly.length, "modelled", "years")],
          test: `Read the year-by-year figure. The finding goes away when less than ${pctOf(LIMITS.lateCaution)}% of the benefit falls in the last three years, for instance by building the largest change earlier.`,
          changeIds: [],
        });
    }
  }

  // -- Calm conditions only ----------------------------------------------------------------------
  const cases: { label: string; value: number }[] = [];
  let worstLossPct: { label: string; lossPct: number; target: number; achieved: number; text: string } | null = null;
  if (input.redteam) {
    const same = (a: Aim) => a.metric === aim.metric && (a.targetChangePct != null) === (aim.targetChangePct != null);
    for (const c of input.redteam.cases) {
      const o = c.outcomes.find((x) => same(x.aim));
      if (o) cases.push({ label: c.label, value: o.achieved });
      for (const x of c.outcomes) if (!worstLossPct || x.lossPct > worstLossPct.lossPct) worstLossPct = { label: c.label, lossPct: x.lossPct, target: x.target, achieved: x.achieved, text: `${x.aim.metric === "co2" ? "CO2 avoided" : `the cut in ${METRICS[x.aim.metric].noun}`} falls from ${levelText(x.aim, x.target)} to ${levelText(x.aim, x.achieved)}` };
    }
    if (!cases.length && target != null) notChecked.push("The Break my plan report measures the plan in a different unit from the goal, so the goal itself was not re-tested under shocks; the report's own shortfall is used instead.");
  } else if (full > 0) {
    const shockCases = input.shockCases ?? presetShockCases();
    for (const c of shockCases) {
      if (!canRun()) break;
      cases.push({ label: c.label, value: value(await run(plan, c.shocks)) });
    }
    if (cases.length < shockCases.length) notChecked.push(`Only ${cases.length} of ${shockCases.length} shocks were run (run limit).`);
  }
  const worstCase = cases.length ? [...cases].sort((a, b) => a.value - b.value)[0] : null;
  if (target != null && reachedCalm && worstCase && !reaches(aim, worstCase.value) && (target - worstCase.value) / Math.abs(target || 1) > FAIL_TOLERANCE_PCT / 100) {
    const failing = cases.filter((c) => !reaches(aim, c.value));
    findings.push({
      code: "calm_only",
      severity: "serious",
      title: "The plan reaches its goal only when nothing goes wrong",
      message: `With no shock the plan gives ${level(full)} against a goal of ${level(target)}. Under ${worstCase.label} it gives ${level(worstCase.value)}. ${failing.length} of the ${cases.length} cases looked at ${failing.length === 1 ? "falls" : "fall"} below the goal: ${failing.map((c) => c.label).join(", ")}.`,
      figures: [fig("Plan, calm conditions", full), fig("Goal (as stated)", target, "assumed"), fig(`Plan under ${worstCase.label}`, worstCase.value), fig("Cases below the goal", failing.length, "modelled", "cases"), fig("Cases looked at", cases.length, "modelled", "cases")],
      test: `Simulate the plan under ${worstCase.label}. The finding goes away when ${noun} stays at or above ${level(target)} in every case, for instance after adding headroom above the goal.`,
      changeIds: [],
    });
  } else if (!findings.some((f) => f.code === "goal_missed")) {
    // No goal to hold the plan to (or the goal holds): report a large loss against the calm figure.
    const loss = worstCase && full > 0 ? { label: worstCase.label, share: (full - worstCase.value) / full, from: level(full), to: level(worstCase.value), figs: [fig("Plan, calm conditions", full), fig(`Plan under ${worstCase.label}`, worstCase.value)] } : null;
    const reported = !cases.length && worstLossPct ? { label: worstLossPct.label, share: worstLossPct.lossPct / 100, text: worstLossPct.text, figs: [{ label: "Calm conditions", value: worstLossPct.target, basis: "modelled" as const }, { label: `Under ${worstLossPct.label}`, value: worstLossPct.achieved, basis: "modelled" as const }] } : null;
    const hit = loss && loss.share >= LIMITS.shockShortfall ? { label: loss.label, share: loss.share, text: `${noun} falls from ${loss.from} to ${loss.to}`, figs: loss.figs } : reported && reported.share >= LIMITS.shockShortfall ? reported : null;
    if (hit)
      findings.push({
        code: "shock_shortfall",
        severity: "caution",
        title: "A shock takes away a large part of the benefit",
        message: `Under ${hit.label}, ${hit.text}: ${pctOf(hit.share)}% short of what the plan delivers in calm conditions.`,
        figures: [...hit.figs, fig("Shortfall against calm conditions", pctOf(hit.share), "modelled", "%"), fig("Shortfall at which this is reported", pctOf(LIMITS.shockShortfall), "assumed", "%")],
        test: `Simulate the plan under ${hit.label}. The finding goes away when the shortfall is under ${pctOf(LIMITS.shockShortfall)}% of the calm figure.`,
        changeIds: [],
      });
  }

  // -- A far cheaper alternative left out --------------------------------------------------------
  const inPlan = new Set(plan.map((m) => m.id));
  const alternatives = (input.alternatives ?? []).filter((c) => !inPlan.has(c.id) && !c.inert && c.costUsd > 0).slice(0, Math.max(0, input.maxAlternatives ?? 4));
  if (alternatives.length && full > 0) {
    let bestAlt: { c: Candidate; gain: number; perUnit: number } | null = null;
    let tried = 0;
    for (const c of alternatives) {
      if (!canRun()) break;
      tried++;
      const gain = value(await run([...plan, c.modifier], [])) - full;
      if (gain > 0 && (!bestAlt || c.costUsd / gain < bestAlt.perUnit)) bestAlt = { c, gain, perUnit: c.costUsd / gain };
    }
    if (tried < alternatives.length) notChecked.push(`Only ${tried} of ${alternatives.length} left-out changes were tried (run limit).`);
    // The plan's weakest change, from the removal runs; the plan's average when those were not made.
    const priced = contributions.filter((c) => c.costUsd > 0 && c.amount > 0).map((c) => ({ ...c, perUnit: c.costUsd / c.amount }));
    const weakest = priced.length ? [...priced].sort((a, b) => b.perUnit - a.perUnit)[0] : null;
    const planPerUnit = costUsd > 0 ? costUsd / full : 0;
    const against = weakest ? { label: weakest.label, perUnit: weakest.perUnit, id: weakest.modifierId, costUsd: weakest.costUsd, amount: weakest.amount } : planPerUnit > 0 ? { label: "the plan as a whole", perUnit: planPerUnit, id: null, costUsd, amount: full } : null;
    if (bestAlt && against) {
      const ratio = against.perUnit / bestAlt.perUnit;
      const per = unit === "%" ? "point" : unit === "tonnes" ? "tonne" : "index point";
      if (ratio >= LIMITS.alternativeCaution)
        findings.push({
          code: "cheaper_alternative",
          severity: ratio >= LIMITS.alternativeSerious ? "serious" : "caution",
          title: "A change left out gives far more for the money",
          message: `${bestAlt.c.label} is not in the plan. Added to it, it gives ${level(bestAlt.gain)} more for ${money(bestAlt.c.costUsd)}, which is ${money(bestAlt.perUnit)} per ${per}. ${against.id ? `${against.label}, which is in the plan, gives ${level(against.amount)} for ${money(against.costUsd)}` : `The plan as a whole gives ${level(against.amount)} for ${money(against.costUsd)}`}, which is ${money(against.perUnit)} per ${per}: ${num(ratio, ratio < 10 ? 1 : 0)} times as much.`,
          figures: [fig(`Gain from adding ${bestAlt.c.label}`, bestAlt.gain), usd(`Build cost of ${bestAlt.c.label}`, bestAlt.c.costUsd), fig(`Effect of ${against.label}`, against.amount), usd(`Build cost of ${against.label}`, against.costUsd), usd(`Cost per ${per}: ${bestAlt.c.label}`, bestAlt.perUnit), usd(`Cost per ${per}: ${against.label}`, against.perUnit), fig("Cost per unit, in the plan against left out", Number(ratio.toFixed(1)), "modelled", "times"), fig("Ratio at which this is reported", LIMITS.alternativeCaution, "assumed", "times")],
          test: against.id
            ? `Simulate the plan with ${bestAlt.c.label} in place of ${against.label}. The finding stands if the swapped plan gives at least as much for less money; it goes away if ${bestAlt.c.label} cannot be built, or its gain does not hold once it is in the plan.`
            : `Simulate the plan with ${bestAlt.c.label} added. The finding goes away if its gain does not hold or it cannot be built.`,
          changeIds: against.id ? [against.id] : [],
        });
    }
  }

  // -- Feasibility screen ------------------------------------------------------------------------
  const sharedFromScreen: { a: string; b: string; message: string }[] = [];
  if (input.feasibility) {
    const results = input.feasibility.results.filter((r) => inPlan.has(r.modifierId));
    for (const r of results) for (const i of r.issues) if (SHARED_ISSUES.has(i.code)) sharedFromScreen.push({ a: r.modifierId, b: i.otherModifierId ?? r.modifierId, message: i.message });
    const own = (r: (typeof results)[number]) => r.issues.filter((i) => !SHARED_ISSUES.has(i.code));
    for (const [status, code, severity] of [["blocked", "blocked_change", "serious"], ["warning", "feasibility_warning", "caution"]] as const) {
      const hit = results.filter((r) => r.status === status && own(r).some((i) => i.severity === status));
      if (!hit.length) continue;
      const hitCost = sum(hit.map((r) => costOf(plan.find((m) => m.id === r.modifierId)!)));
      const measured = hit.every((r) => own(r).every((i) => i.basis === "measured"));
      findings.push({
        code,
        severity,
        title: status === "blocked" ? (hit.length === 1 ? "One change cannot be built as drawn" : `${hit.length} changes cannot be built as drawn`) : hit.length === 1 ? "One change needs attention before it can be built" : `${hit.length} changes need attention before they can be built`,
        message: `${hit.map((r) => `${r.label}: ${own(r).filter((i) => i.severity === status).slice(0, 2).map((i) => i.message).join(" ")}`).join(" ")} ${status === "blocked" ? `The plan's figures count ${hit.length === 1 ? "this change" : "these changes"} as built; ${money(hitCost)} of the plan is in ${hit.length === 1 ? "it" : "them"}.` : ""}`.trim(),
        figures: [{ label: status === "blocked" ? "Changes the feasibility screen blocks" : "Changes the feasibility screen warns about", value: hit.length, unit: "changes", basis: measured ? "measured" : "assumed" }, usd("Build cost of these changes", hitCost), { label: "Changes in the plan", value: plan.length, unit: "changes", basis: "measured" }],
        test: `Open the feasibility screen for ${hit.length === 1 ? hit[0].label : "these changes"}. The finding goes away when the screen shows ${status === "blocked" ? "no blocking issue" : "no warning"}, after moving or resizing the change${own(hit[0]).find((i) => i.fix)?.fix ? ` (${own(hit[0]).find((i) => i.fix)!.fix})` : ""}.`,
        changeIds: hit.map((r) => r.modifierId),
      });
    }
  } else notChecked.push("No feasibility result was supplied, so whether each change can be built where it is drawn was not checked.");

  for (const w of calm.placementWarnings ?? []) {
    if (!inPlan.has(w.modifierId) || !w.flags.length) continue;
    findings.push({
      code: "placement_flag",
      severity: w.severity === "block" ? "serious" : "caution",
      title: `The simulation flags where ${w.label} is placed`,
      message: w.flags.slice(0, 2).map((f) => f.message).join(" "),
      figures: [{ label: "Placement flags on this change", value: w.flags.length, unit: "flags", basis: "measured" }],
      test: `Move the change as the flag suggests (${w.flags[0].fix}) and simulate again. The finding goes away when the result carries no placement flag for it.`,
      changeIds: [w.modifierId],
    });
  }

  // -- Two changes on one roof or footprint ------------------------------------------------------
  const pairs = sharedSites(plan);
  const pairKey = (a: string, b: string) => [a, b].sort().join("|");
  const seenPairs = new Set(pairs.map((p) => pairKey(p.a.id, p.b.id)));
  for (const p of pairs) {
    const roof = p.why === "roof";
    findings.push({
      code: "shared_site",
      severity: roof || p.why === "duplicate" ? "serious" : "caution",
      title: roof ? "Two changes are booked on the same roof" : p.why === "duplicate" ? "The same change appears twice" : "Two changes overlap on the ground",
      message: roof
        ? `${p.a.label} and ${p.b.label} sit ${num(p.metres)} m apart${p.a.metadata?.hostBuildingId && p.a.metadata.hostBuildingId === p.b.metadata?.hostBuildingId ? " on the same building" : ""}. The plan counts the full effect and the full cost of both, but one roof can only be used once.`
        : p.why === "duplicate"
          ? `${p.a.label} and ${p.b.label} are the same kind of change in the same place (${num(p.metres)} m apart). The plan pays for both.`
          : `${p.a.label} and ${p.b.label} cover the same ground (centres ${num(p.metres)} m apart). The plan counts both in full.`,
      figures: [{ label: "Distance between the two changes", value: Math.round(p.metres), unit: "m", basis: "measured" }, { label: roof ? "Distance under which two roof changes are treated as one roof" : "Distance under which two changes are treated as one place", value: roof ? LIMITS.sameRoofM : LIMITS.duplicateM, unit: "m", basis: "assumed" }, usd("Build cost of the two changes", costOf(p.a) + costOf(p.b))],
      test: roof
        ? `Check the usable roof area against what the two changes need together. The finding goes away when the roof holds both, or when one is moved to another roof.`
        : `Remove one of the two and simulate again. The finding goes away when the plan loses a real part of its benefit without it.`,
      changeIds: [p.a.id, p.b.id],
    });
  }
  for (const s of sharedFromScreen) {
    if (seenPairs.has(pairKey(s.a, s.b))) continue;
    seenPairs.add(pairKey(s.a, s.b));
    findings.push({
      code: "shared_site",
      severity: "serious",
      title: "Two changes compete for the same space",
      message: s.message,
      figures: [{ label: "Changes involved", value: s.a === s.b ? 1 : 2, unit: "changes", basis: "measured" }],
      test: `Open the feasibility screen for ${labelOf(s.a)}. The finding goes away when it no longer reports a conflict with another change.`,
      changeIds: s.a === s.b ? [s.a] : [s.a, s.b],
    });
  }

  // -- The simulator's own uncertainty band ------------------------------------------------------
  const low = calm.summary.cumulativeCO2AvoidedLow, high = calm.summary.cumulativeCO2AvoidedHigh;
  const central = calm.summary.cumulativeCO2AvoidedTonnes;
  if (aim.metric === "co2" && aim.targetChangePct == null && typeof low === "number" && typeof high === "number") {
    const down = central - low;
    if (target != null && reachedCalm && low < target)
      findings.push({
        code: "goal_inside_band",
        severity: "caution",
        title: "The goal is met on the central figure only",
        message: `The simulation gives ${num(central)} tonnes of CO2 avoided, with its own range running from ${num(low)} to ${num(high)} tonnes. The goal of ${num(target)} tonnes sits inside that range, so the low end of the simulator's range misses it.`,
        figures: [fig("CO2 avoided, central figure", central, "modelled", "tonnes"), fig("Low end of the simulator's range", low, "modelled", "tonnes"), fig("High end of the simulator's range", high, "modelled", "tonnes"), fig("Goal (as stated)", target, "assumed", "tonnes")],
        test: `Compare the low end of the range with the goal. The finding goes away when the low end is at least ${num(target)} tonnes, for instance after adding headroom.`,
        changeIds: [],
      });
    const small = contributions.filter((c) => c.amount > 0 && c.amount < down && c.share >= LIMITS.deadWeightShare);
    if (small.length && down > 0) {
      const smallCost = sum(small.map((c) => c.costUsd));
      findings.push({
        code: "within_uncertainty",
        // The range is one factor on the whole figure, not a spread on each change, so this stays a note.
        severity: "note",
        title: small.length === 1 ? "One change's effect is smaller than the simulator's own range" : `${small.length} changes have an effect smaller than the simulator's own range`,
        message: `The simulator's range on the plan's CO2 avoided reaches ${num(down)} tonnes below the central figure. ${small.map((c) => `${c.label} adds ${num(c.amount, c.amount < 10 ? 1 : 0)} tonnes`).join("; ")}. A difference that small cannot be told apart from the simulator's own spread; ${money(smallCost)} of the plan is in ${small.length === 1 ? "this change" : "these changes"}.`,
        figures: [fig("Central figure less the low end of the range", down, "modelled", "tonnes"), ...small.map((c) => fig(`Effect of ${c.label}`, c.amount, "modelled", "tonnes")), usd("Build cost of these changes", smallCost)],
        test: `Compare each change's effect with the width of the range. The finding goes away for a change whose effect is larger than ${num(down)} tonnes, or when it is in the plan for another reason.`,
        changeIds: small.map((c) => c.modifierId),
      });
    }
  } else if (aim.metric !== "co2" || aim.targetChangePct != null) notChecked.push("The simulation states a range for CO2 avoided only, so no effect on this metric was compared with it.");
  else notChecked.push("The result holds no range for CO2 avoided, so no effect was compared with it.");

  // -- Carbon spent building the plan ------------------------------------------------------------
  const embodied = calm.summary.embodiedCO2Tonnes;
  if (typeof embodied === "number" && embodied > 0) {
    const negative = calm.summary.netNegativeOnCarbon === true || embodied > central;
    const share = central > 0 ? embodied / central : Infinity;
    if (negative || share >= LIMITS.carbonDebtCaution)
      findings.push({
        code: "carbon_debt",
        severity: negative ? (aim.metric === "co2" ? "serious" : "note") : "caution",
        title: negative ? "Building the plan emits more CO2 than it avoids" : "Much of the CO2 avoided is spent building the plan",
        message: `The plan avoids ${num(central)} tonnes of CO2 in use over the simulated years, and building it emits ${num(embodied)} tonnes.${negative ? " Over these years it adds CO2 rather than removing it." : ` That is ${pctOf(share)}% of what it avoids.`}${calm.summary.carbonPaybackYear ? ` The simulation puts the year it breaks even at ${calm.summary.carbonPaybackYear}.` : ""}`,
        figures: [fig("CO2 avoided in use", central, "modelled", "tonnes"), fig("CO2 emitted building the plan", embodied, "modelled", "tonnes"), ...(Number.isFinite(share) && !negative ? [fig("Building emissions as a share of CO2 avoided", pctOf(share), "modelled", "%")] : [])],
        test: `Compare CO2 avoided in use with the CO2 emitted building the plan. The finding goes away when building emissions are under ${pctOf(LIMITS.carbonDebtCaution)}% of the CO2 avoided, for instance with lower-carbon materials or a longer horizon.`,
        changeIds: [],
      });
  }

  // -- Money on changes the simulation gives no effect -------------------------------------------
  if (inert.length && plan.length) {
    const inertCost = sum(inert.map(costOf));
    const share = costUsd > 0 ? inertCost / costUsd : 0;
    findings.push({
      code: "no_modelled_effect",
      severity: share >= LIMITS.inertCostCaution ? "caution" : "note",
      title: inert.length === 1 ? "One change has no effect the simulation models" : `${inert.length} changes have no effect the simulation models`,
      message: `${inert.map((m) => m.label).join(", ")}: the simulation models no effect of ${inert.length === 1 ? "this change" : "these changes"} on travel or energy, so ${inert.length === 1 ? "it adds" : "they add"} nothing to any figure of this plan. ${money(inertCost)} of the plan's ${money(costUsd)} is spent on ${inert.length === 1 ? "it" : "them"} (${pctOf(share)}%).`,
      figures: [usd("Build cost of changes with no modelled effect", inertCost), usd("Plan build cost", costUsd), { label: "Share of the plan's cost", value: pctOf(share), unit: "%", basis: "assumed" }],
      test: `Decide what ${inert.length === 1 ? "this change is" : "these changes are"} for. The finding goes away when the benefit is one the plan is not being judged on here (food grown, for a rooftop farm) and is costed and argued separately.`,
      changeIds: inert.map((m) => m.id),
    });
  }

  // -- Costs against benefits, as the simulation prices them -------------------------------------
  const bcr = calm.summary.benefitCostRatio;
  if (typeof bcr === "number" && bcr < 1)
    findings.push({
      code: "costs_exceed_benefits",
      severity: "caution",
      title: "The simulation prices the benefits below the costs",
      message: `The simulation's benefit to cost ratio for the plan is ${num(bcr, 2)}. Below 1, the priced benefits (carbon, energy and travellers' gains) are worth less than the plan costs.`,
      figures: [fig("Benefit to cost ratio", Number(bcr.toFixed(2)), "modelled", "ratio")],
      test: "Read the ratio after any change to the plan. The finding goes away at 1 or above, or when the plan is justified by a benefit the ratio does not price.",
      changeIds: [],
    });

  // -- Changes whose effect is a guess -----------------------------------------------------------
  const speculative = plan.filter((m) => m.metadata?.confidence === "speculative");
  if (speculative.length)
    findings.push({
      code: "speculative_basis",
      severity: "note",
      title: speculative.length === 1 ? "One change's effect is marked speculative" : `${speculative.length} changes have effects marked speculative`,
      message: `${speculative.map((m) => m.label).join(", ")}: the size of the effect is labelled speculative in the plan itself, so the figures that rest on ${speculative.length === 1 ? "it" : "them"} are weaker than the rest.`,
      figures: [{ label: "Changes marked speculative", value: speculative.length, unit: "changes", basis: "assumed" }, { label: "Changes in the plan", value: plan.length, unit: "changes", basis: "measured" }],
      test: "Find a measured or published effect size for the change. The finding goes away when its label is no longer speculative.",
      changeIds: speculative.map((m) => m.id),
    });

  const order = (s: Severity) => SEVERITIES.indexOf(s);
  findings.sort((a, b) => order(a.severity) - order(b.severity));
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, findings.filter((f) => f.severity === s).length])) as Record<Severity, number>;
  return { aim, calmValue: full, costUsd, findings, counts, contributions, cases, notChecked, engineRuns, maxRuns, calm };
}

// ---- Layer B: the model's objections ---------------------------------------------------------

export const CHALLENGE_FEATURE = "challenge.objections";
export const MAX_OBJECTIONS = 5;

/** Exactly what is sent to the route. Figures and names only: nothing that argues for the plan. */
export interface ChallengeRequest {
  area: { id: string; name: string };
  /** Currency the money figures are in. */
  currency: string;
  plan: { label: string; kind: string; cost: number; yearlyCost: number; builtYear: number; lifetimeYears: number }[];
  goal?: { metric: MetricId; direction: "decrease" | "increase"; target: number; unit: string; budget?: number };
  result: {
    startYear?: number;
    endYear?: number;
    metric: MetricId;
    /** The plan's figure on the goal's metric with no shock, in `unit`. */
    calm: number;
    unit: string;
    co2AvoidedTonnes: number;
    co2AvoidedLow?: number;
    co2AvoidedHigh?: number;
    embodiedCO2Tonnes?: number;
    netCO2AvoidedTonnes?: number;
    carbonPaybackYear?: number;
    heatCutPct?: number;
    benefitCostRatio?: number;
    costPerTonne?: number;
    lastThreeYearsSharePct?: number;
  };
  /** The plan's figure under each shock that was run, in `result.unit`. */
  cases?: { label: string; value: number }[];
}

export interface ChallengeFact {
  id: string;
  label: string;
  value: number;
  unit?: string;
  basis: GuardBasis;
}

const clean = (s: unknown, max: number) => String(s ?? "").replace(/[^\p{L}\p{N} .,:'()&/+-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const r1 = (x: number) => Number(x.toFixed(Math.abs(x) < 100 ? 1 : 0));

/** Build the request from the plan and the engine's result. Reads figures and labels only. */
export function challengeRequest(input: { area: { id: string; name: string }; plan: WorldModifier[]; calm: ChallengeSim; aim: Aim; budgetUsd?: number; cases?: { label: string; value: number }[]; currency?: string; convert?: (usd: number) => number; startYear?: number; endYear?: number }): ChallengeRequest {
  const conv = input.convert ?? ((x: number) => x);
  const s = input.calm.summary;
  const yearly = yearlyBenefit(input.aim, input.calm);
  const total = yearly ? sum(yearly) : 0;
  const opt = (x: unknown) => (finite(x) ? r1(x) : undefined);
  const years = input.calm.timeline.map((y) => y.year).filter(finite);
  const hasTarget = input.aim.targetChangePct != null || input.aim.target != null;
  return {
    area: input.area,
    currency: input.currency ?? "USD",
    plan: input.plan.map((m) => ({ label: m.label, kind: KIND_META[kindOf(m)].label, cost: Math.round(conv(m.economics?.capexUsd ?? 0)), yearlyCost: Math.round(conv(m.economics?.annualOpexUsd ?? 0)), builtYear: m.metadata?.builtYear ?? 0, lifetimeYears: m.economics?.lifetimeYears ?? 0 })),
    goal: hasTarget ? { metric: input.aim.metric, direction: input.aim.direction, target: targetOf(input.aim), unit: aimUnit(input.aim), budget: finite(input.budgetUsd) ? Math.round(conv(input.budgetUsd)) : undefined } : undefined,
    result: {
      startYear: input.startYear ?? (years.length ? Math.min(...years) : undefined),
      endYear: input.endYear ?? (years.length ? Math.max(...years) : undefined),
      metric: input.aim.metric,
      calm: r1(progress(input.aim, METRICS[input.aim.metric].read(input.calm))),
      unit: aimUnit(input.aim),
      co2AvoidedTonnes: r1(s.cumulativeCO2AvoidedTonnes),
      co2AvoidedLow: opt(s.cumulativeCO2AvoidedLow),
      co2AvoidedHigh: opt(s.cumulativeCO2AvoidedHigh),
      embodiedCO2Tonnes: opt(s.embodiedCO2Tonnes),
      netCO2AvoidedTonnes: opt(s.netCO2AvoidedTonnes),
      carbonPaybackYear: finite(s.carbonPaybackYear) ? s.carbonPaybackYear : undefined,
      heatCutPct: opt(s.heatExposureReducedPct),
      benefitCostRatio: finite(s.benefitCostRatio) ? Number(s.benefitCostRatio.toFixed(2)) : undefined,
      costPerTonne: finite(s.costPerTonneUsd) ? Math.round(conv(s.costPerTonneUsd)) : undefined,
      lastThreeYearsSharePct: yearly && yearly.length >= 6 && total > 0 ? Math.round((sum(yearly.slice(-3)) / total) * 100) : undefined,
    },
    cases: input.cases?.map((c) => ({ label: c.label, value: r1(c.value) })),
  };
}

/**
 * Read a request that arrived over the wire. Only the fields of ChallengeRequest are kept, names are
 * stripped to plain text, and anything else in the body is ignored. Null when there is no plan.
 */
export function parseChallengeRequest(body: unknown): ChallengeRequest | null {
  const b = (body ?? {}) as Record<string, any>;
  const plan = (Array.isArray(b.plan) ? b.plan : [])
    .slice(0, 30)
    .map((p: any) => ({ label: clean(p?.label, 90), kind: clean(p?.kind, 40), cost: Number(p?.cost), yearlyCost: Number(p?.yearlyCost ?? 0), builtYear: Number(p?.builtYear ?? 0), lifetimeYears: Number(p?.lifetimeYears ?? 0) }))
    .filter((p: ChallengeRequest["plan"][number]) => p.label && finite(p.cost) && p.cost >= 0);
  const r = b.result ?? {};
  const metric: MetricId | null = r.metric === "co2" || r.metric === "heat" || r.metric === "heat_decade" ? r.metric : null;
  if (!plan.length || !metric || !finite(Number(r.calm)) || !finite(Number(r.co2AvoidedTonnes))) return null;
  const opt = (x: unknown) => (x != null && finite(Number(x)) ? Number(x) : undefined);
  const g = b.goal;
  const goal = g && (g.metric === "co2" || g.metric === "heat" || g.metric === "heat_decade") && finite(Number(g.target)) ? { metric: g.metric as MetricId, direction: g.direction === "increase" ? ("increase" as const) : ("decrease" as const), target: Number(g.target), unit: clean(g.unit, 20), budget: opt(g.budget) } : undefined;
  return {
    area: { id: clean(b.area?.id, 60), name: clean(b.area?.name, 60) || "the area" },
    currency: /^[A-Z]{3}$/.test(String(b.currency)) ? String(b.currency) : "USD",
    plan,
    goal,
    result: {
      startYear: opt(r.startYear), endYear: opt(r.endYear), metric, calm: Number(r.calm), unit: clean(r.unit, 20) || METRICS[metric].unit,
      co2AvoidedTonnes: Number(r.co2AvoidedTonnes), co2AvoidedLow: opt(r.co2AvoidedLow), co2AvoidedHigh: opt(r.co2AvoidedHigh), embodiedCO2Tonnes: opt(r.embodiedCO2Tonnes),
      netCO2AvoidedTonnes: opt(r.netCO2AvoidedTonnes), carbonPaybackYear: opt(r.carbonPaybackYear), heatCutPct: opt(r.heatCutPct), benefitCostRatio: opt(r.benefitCostRatio),
      costPerTonne: opt(r.costPerTonne), lastThreeYearsSharePct: opt(r.lastThreeYearsSharePct),
    },
    cases: (Array.isArray(b.cases) ? b.cases : []).slice(0, 12).map((c: any) => ({ label: clean(c?.label, 60), value: Number(c?.value) })).filter((c: { label: string; value: number }) => c.label && finite(c.value)),
  };
}

/** The numbered fact list the model may quote from. Every value is a figure the request carried or a sum of them. */
export function challengeFacts(req: ChallengeRequest): ChallengeFact[] {
  const facts: Omit<ChallengeFact, "id">[] = [];
  const add = (label: string, value: number | undefined, unit: string | undefined, basis: GuardBasis) => {
    if (finite(value)) facts.push({ label, value, unit, basis });
  };
  const cur = req.currency;
  const total = sum(req.plan.map((p) => p.cost));
  const subject = req.result.metric === "co2" ? "CO2 avoided" : "cut in heat exposure";
  add("Changes in the plan", req.plan.length, "changes", "measured");
  add("Plan build cost, all changes", total, cur, "assumed");
  for (const p of req.plan) {
    add(`${p.label}: build cost`, p.cost, cur, "assumed");
    if (total > 0) add(`${p.label}: share of the plan's build cost`, Math.round((p.cost / total) * 100), "%", "assumed");
    if (p.yearlyCost > 0) add(`${p.label}: running cost per year`, p.yearlyCost, cur, "assumed");
    if (p.lifetimeYears > 0) add(`${p.label}: assumed lifetime`, p.lifetimeYears, "years", "assumed");
  }
  const running = sum(req.plan.map((p) => p.yearlyCost));
  if (running > 0) add("Plan running cost per year, all changes", running, cur, "assumed");
  if (req.goal) {
    add(`Goal: ${subject} wanted`, req.goal.target, req.goal.unit, "assumed");
    add("Budget", req.goal.budget, cur, "assumed");
  }
  const r = req.result;
  add(`Plan with no shock: ${subject}`, r.calm, r.unit, "modelled");
  add("CO2 avoided over the simulated years, central figure", r.co2AvoidedTonnes, "tonnes", "modelled");
  add("CO2 avoided, low end of the simulator's range", r.co2AvoidedLow, "tonnes", "modelled");
  add("CO2 avoided, high end of the simulator's range", r.co2AvoidedHigh, "tonnes", "modelled");
  add("CO2 emitted building the plan", r.embodiedCO2Tonnes, "tonnes", "modelled");
  add("CO2 avoided less CO2 emitted building the plan", r.netCO2AvoidedTonnes, "tonnes", "modelled");
  add("Heat exposure cut in the last simulated year", r.heatCutPct, "%", "modelled");
  add("Benefit to cost ratio", r.benefitCostRatio, "ratio", "modelled");
  add("Cost per tonne of CO2 avoided", r.costPerTonne, cur, "modelled");
  add("Share of the benefit that falls in the last three simulated years", r.lastThreeYearsSharePct, "%", "modelled");
  if (finite(r.startYear) && finite(r.endYear)) add("Simulated years", r.endYear - r.startYear + 1, "years", "modelled");
  for (const c of req.cases ?? []) add(`Plan under ${c.label}: ${subject}`, c.value, r.unit, "modelled");
  return facts.slice(0, 78).map((f, i) => ({ id: `F${i + 1}`, ...f }));
}

/** The prompt. It holds the fact list and the plan's change names, and nothing else about the plan. */
export function challengePrompt(req: ChallengeRequest, facts: ChallengeFact[]): string {
  return [
    `You are reviewing a city plan for ${req.area.name} as an independent challenger. You did not write the plan and you have no stake in it. Your job is to find reasons it may not deliver what its figures say.`,
    "",
    "You are given the plan's changes and a numbered list of figures. The figures come from a simulation and from unit costs. You are given nothing else, and no argument for the plan.",
    "",
    "Changes in the plan:",
    ...req.plan.map((p) => `- ${p.label} (${p.kind}), built ${p.builtYear || "at the start"}`),
    "",
    "Figures (id | what it is | value | unit | basis):",
    ...facts.map((f) => `${f.id} | ${f.label} | ${f.value} | ${f.unit ?? ""} | ${f.basis}`),
    "",
    `Write at most ${MAX_OBJECTIONS} objections. Fewer is fine; do not pad. Rules:`,
    "- Each objection must rest on one named figure from the list. Put its id in \"figure\".",
    "- Any number you write must be a value from the list, written as given or rounded. Do not compute new numbers (no sums, differences, ratios or percentages of your own). If a point needs a number that is not in the list, make it without a number.",
    "- Each objection needs a \"check\": one concrete test someone could run (a simulation to re-run, a measurement to take, a document to obtain) whose result would settle the objection either way.",
    "- Be specific to this plan. No general remarks about models or uncertainty.",
    "- Plain words, one or two sentences per field.",
    "",
    'Answer with JSON only: {"objections":[{"claim":"...","figure":"F3","check":"..."}]}',
  ].join("\n");
}

export interface Objection {
  claim: string;
  check: string;
  /** The fact the objection rests on. */
  fact: ChallengeFact;
}

export interface CheckedObjections {
  objections: Objection[];
  /** Objections the model wrote that were not kept. */
  dropped: number;
  droppedFor: { figure: number; noFact: number; format: number; overLimit: number };
  /** Everything the model wrote, as the number check read it. */
  text: string;
  /** The number check over all of it. */
  check: NumberCheck;
}

/**
 * Check the model's answer. An objection is kept only when it names a fact from the list, has a
 * claim and a check of sensible length, and every number in it is in the fact list. Numbers that
 * are part of a change's name (a block number) and years on the plan clock are not figures.
 */
export function checkObjections(raw: unknown, facts: ChallengeFact[], req: ChallengeRequest): CheckedObjections {
  const list: unknown[] = Array.isArray((raw as any)?.objections) ? (raw as any).objections : Array.isArray(raw) ? raw : [];
  const values = facts.map((f) => f.value);
  const byId = new Map(facts.map((f) => [f.id.toUpperCase(), f]));
  const inNames = new Set(numberTokens([...req.plan.map((p) => p.label), req.area.name, ...(req.cases ?? []).map((c) => c.label)].join(" ; ")).flatMap((t) => [t.value, Math.abs(t.value)]));
  const allow = (n: number) => clockOrCount(n) || inNames.has(n);
  const kept: Objection[] = [];
  const droppedFor = { figure: 0, noFact: 0, format: 0, overLimit: 0 };
  const texts: string[] = [];
  const unsupported: number[] = [];
  for (const item of list) {
    const o = (item ?? {}) as Record<string, unknown>;
    const claim = String(o.claim ?? "").replace(/\s+/g, " ").trim();
    const check = String(o.check ?? "").replace(/\s+/g, " ").trim();
    const text = `${claim} ${check}`.trim();
    if (text) texts.push(text);
    const numbers = checkNumbers(text, values, allow);
    unsupported.push(...numbers.unsupported);
    const fact = byId.get(String(o.figure ?? "").trim().toUpperCase());
    if (claim.length < 20 || claim.length > 500 || check.length < 10 || check.length > 400) droppedFor.format++;
    else if (!fact) droppedFor.noFact++;
    else if (!numbers.ok) droppedFor.figure++;
    else if (kept.length >= MAX_OBJECTIONS) droppedFor.overLimit++;
    else kept.push({ claim, check, fact });
  }
  return { objections: kept, dropped: list.length - kept.length, droppedFor, text: texts.join("\n"), check: { ok: unsupported.length === 0, unsupported } };
}
