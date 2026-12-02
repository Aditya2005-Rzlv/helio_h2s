// Break my plan: run a plan under every shock and every pair of shocks, rank them by how far the
// plan falls short of what it delivers in calm conditions, and look for the cheapest fix.
//
// Pure and engine-agnostic like the autopilot: the caller injects `simulate(modifiers, shocks)`.
// The engine applies a shock to the city with and without the plan, so every figure here is the
// plan's own contribution under that shock, not the shock's damage to the city as a whole.

import type { WorldModifier, Shock } from "@/lib/compass/world/types";
import { SHOCK_PRESETS } from "@/lib/compass/flow/scenario";
import { METRICS, defaultMoney, levelText, progress, readMetrics, runAutopilot, targetOf, type Aim, type Candidate, type Simulate } from "./autopilot";

export interface ShockCase {
  /** Shock preset ids, as the Shocks panel knows them. */
  ids: string[];
  label: string;
  shocks: Shock[];
}

/** Every shock the workspace offers, each starting in its usual year. */
export const presetShockCases = (): ShockCase[] => SHOCK_PRESETS.map((p) => ({ ids: [p.id], label: p.label, shocks: [p.make(p.defaultYear)] }));

/** Losses smaller than this share of the target are treated as holding. */
export const FAIL_TOLERANCE_PCT = 1;

const MIN_TARGET = 0.05;

/**
 * What a plan delivers with no shock, as targets to hold it to: the CO2 it avoids (tonnes) and
 * its cut in heat exposure across all years (percent). A metric the plan does not improve is not
 * a target.
 */
export function planTargets(calm: Parameters<typeof readMetrics>[0]): Aim[] {
  const readings = readMetrics(calm);
  const co2: Aim = { metric: "co2", direction: "decrease", target: 0 };
  co2.target = progress(co2, readings.co2);
  const heat: Aim = { metric: "heat_decade", direction: "decrease", targetChangePct: 0 };
  heat.targetChangePct = progress(heat, readings.heat_decade);
  return [co2, heat].filter((a) => targetOf(a) > MIN_TARGET);
}

export interface TargetOutcome {
  aim: Aim;
  target: number;
  achieved: number;
  /** Shortfall as a percentage of the target. Negative when the plan does better under the shock. */
  lossPct: number;
  failed: boolean;
}

export interface AttackCase extends ShockCase {
  /** The largest shortfall across the targets, percent of target. */
  lossPct: number;
  outcomes: TargetOutcome[];
  /** Outcomes that fell short, worst first. */
  failed: TargetOutcome[];
}

export interface AttackReport {
  targets: Aim[];
  /** Number of single shocks and pairs simulated. */
  tested: number;
  /** The three most damaging cases, worst first. */
  cases: AttackCase[];
  /** True when no single shock or pair pushes any target below tolerance. */
  holds: boolean;
}

export interface AttackOptions {
  onProgress?: (done: number, total: number) => void;
  shouldStop?: () => boolean;
}

function pairs(cases: ShockCase[]): ShockCase[] {
  const out: ShockCase[] = [];
  for (let i = 0; i < cases.length; i++)
    for (let j = i + 1; j < cases.length; j++)
      out.push({ ids: [...cases[i].ids, ...cases[j].ids], label: `${cases[i].label} with ${cases[j].label}`, shocks: [...cases[i].shocks, ...cases[j].shocks] });
  return out;
}

/**
 * Run the plan under each shock and each pair and return the three worst cases.
 * `targets` defaults to what the plan achieves with no shock (one extra simulation).
 */
export async function attack(plan: WorldModifier[], simulate: Simulate, shockCases: ShockCase[], targets?: Aim[], options: AttackOptions = {}): Promise<AttackReport> {
  const runs = [...shockCases, ...pairs(shockCases)];
  const total = runs.length + (targets ? 0 : 1);
  let done = 0;
  const tick = () => options.onProgress?.(++done, total);

  let aims = targets;
  if (!aims) {
    aims = planTargets(await simulate(plan, []));
    tick();
  }

  const scored: (AttackCase & { order: number; totalLoss: number })[] = [];
  for (let i = 0; i < runs.length; i++) {
    if (options.shouldStop?.()) break;
    const c = runs[i];
    const readings = readMetrics(await simulate(plan, c.shocks));
    tick();
    const outcomes: TargetOutcome[] = aims.map((aim) => {
      const target = targetOf(aim);
      const achieved = progress(aim, readings[aim.metric]);
      const lossPct = target > 0 ? ((target - achieved) / target) * 100 : 0;
      return { aim, target, achieved, lossPct, failed: lossPct > FAIL_TOLERANCE_PCT };
    });
    const failed = outcomes.filter((o) => o.failed).sort((a, b) => b.lossPct - a.lossPct);
    scored.push({
      ...c,
      lossPct: outcomes.length ? Math.max(...outcomes.map((o) => o.lossPct)) : 0,
      outcomes,
      failed,
      order: i,
      totalLoss: outcomes.reduce((s, o) => s + Math.max(0, o.lossPct), 0),
    });
  }

  // Worst shortfall first; on a tie the larger combined shortfall, then the simpler case.
  scored.sort((a, b) => b.lossPct - a.lossPct || b.totalLoss - a.totalLoss || a.ids.length - b.ids.length || a.order - b.order);
  const cases: AttackCase[] = scored.slice(0, 3).map(({ order: _order, totalLoss: _totalLoss, ...c }) => c);
  return { targets: aims, tested: scored.length, cases, holds: scored.every((c) => c.failed.length === 0) };
}

const subject = (aim: Aim) => (aim.metric === "co2" && aim.target != null ? "CO2 avoided" : `the cut in ${METRICS[aim.metric].noun}`);

/** One outcome in plain words: "CO2 avoided falls from 1,240 tonnes to 870 tonnes, 30% short". */
export function outcomeText(o: TargetOutcome): string {
  const what = subject(o.aim);
  if (o.failed) return `${what} falls from ${levelText(o.aim, o.target)} to ${levelText(o.aim, o.achieved)}, ${Math.round(o.lossPct)}% short`;
  if (o.lossPct < -FAIL_TOLERANCE_PCT) return `${what} rises from ${levelText(o.aim, o.target)} to ${levelText(o.aim, o.achieved)}`;
  return `${what} holds at ${levelText(o.aim, o.achieved)}`;
}

export interface PatchResult {
  /** True when the failed metric is back at its target under the shock (or nothing had failed). */
  ok: boolean;
  /** The metric that was repaired, or null when the plan already held. */
  aim: Aim | null;
  target: number;
  before: number;
  after: number;
  /** Changes to add, in the order they were chosen. Empty when no fix was found. */
  added: Candidate[];
  costUsd: number;
  /** The plan with the patch applied; the original plan when no fix was found. */
  plan: WorldModifier[];
  simulations: number;
  text: string;
}

/**
 * Find the cheapest extra changes that bring the worst-hit metric back to its target under the
 * given shock case. Uses the same greedy rounds and cheaper-plan check as the autopilot, starting
 * from the existing plan. When the candidates cannot close the gap the plan is returned unchanged
 * and `text` says how close they came.
 */
export async function patch(
  plan: WorldModifier[],
  worst: AttackCase,
  candidates: Candidate[],
  simulate: Simulate,
  goal: { budgetUsd: number; money?: (usd: number) => string; shouldStop?: () => boolean }
): Promise<PatchResult> {
  const hit = worst.failed[0];
  if (!hit) return { ok: true, aim: null, target: 0, before: 0, after: 0, added: [], costUsd: 0, plan, simulations: 0, text: `The plan holds under ${worst.label}. No patch is needed.` };

  const inPlan = new Set(plan.map((m) => m.id));
  const pool = candidates.filter((c) => !inPlan.has(c.id));
  const final = await runAutopilot({ ...hit.aim, budgetUsd: goal.budgetUsd }, pool, simulate, worst.shocks, { startPlan: plan, money: goal.money, shouldStop: goal.shouldStop });
  const byId = new Map(pool.map((c) => [c.id, c]));
  const added = final.added.map((id) => byId.get(id)!).filter(Boolean);
  const what = subject(hit.aim);
  const money = goal.money ?? defaultMoney;
  const base = { aim: hit.aim, target: hit.target, before: hit.achieved, simulations: final.simulations };

  if (final.reached)
    return {
      ...base,
      ok: true,
      after: final.metricValue,
      added,
      costUsd: final.spentUsd,
      plan: final.plan,
      text: `Adding ${added.map((c) => c.label).join(" and ")} for ${money(final.spentUsd)} brings ${what} back to ${levelText(hit.aim, final.metricValue)} under ${worst.label} (target ${levelText(hit.aim, hit.target)}).`,
    };

  const why = final.stop === "stopped" ? "The search was stopped before it finished." : !pool.length ? "There are no unused candidate changes left to try." : final.stop === "budget" ? `The remaining candidates do not fit in the ${money(goal.budgetUsd)} patch budget.` : "None of the candidate changes is enough.";
  return {
    ...base,
    ok: false,
    after: final.metricValue,
    added: [],
    costUsd: 0,
    plan,
    text: `${why} The best they reach under ${worst.label} is ${levelText(hit.aim, final.metricValue)} for ${what}, against a target of ${levelText(hit.aim, hit.target)}. The plan is unchanged.`,
  };
}
