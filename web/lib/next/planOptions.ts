// Three plans for one budget: Safe, Balanced and Stretch.
//
// The greedy search (autopilot.ts) gives one plan, judged in calm conditions. This file starts from
// that plan, builds a bounded set of variants (one or two changes added, removed or swapped, and a
// full-budget fill), and runs each shortlisted plan under no shock and under each single shock. The
// three plans it returns are the ones with the best worst case, the best median and the best best
// case of the metric the goal names.
//
// The spread is across the listed stress cases, each counted equally. It says nothing about how
// often any of them happens.
//
// Pure and engine-agnostic: the caller injects `simulate`. Every figure in the result comes from an
// engine run. The optional fast model only decides which variants are worth an engine run.

import type { Shock, WorldModifier } from "@/lib/compass/world/types";
import { METRICS, autopilot, progress, reaches, type AutopilotOptions, type AutopilotStep, type Candidate, type Goal, type Simulate } from "./autopilot";
import { presetShockCases, type ShockCase } from "./redteam";

export type PlanRole = "safe" | "balanced" | "stretch";
export const PLAN_ROLES: PlanRole[] = ["safe", "balanced", "stretch"];

export const ROLE_META: Record<PlanRole, { label: string; rule: string }> = {
  safe: { label: "Safe", rule: "Best worst case across the stress cases" },
  balanced: { label: "Balanced", rule: "Best median across the stress cases" },
  stretch: { label: "Stretch", rule: "Best best case across the stress cases" },
};

/** How a variant was made from the greedy plan. */
export type VariantOrigin = "greedy" | "add" | "remove" | "swap" | "add_two" | "swap_add" | "fill";

export interface CaseOutcome {
  /** Shock preset ids; empty for calm conditions. */
  ids: string[];
  label: string;
  /** Movement toward the goal in the goal's unit (percent of the no-plan level, tonnes or index points). */
  value: number;
}

/** One plan that was run through the engine under every case. */
export interface EvaluatedPlan {
  /** Candidate ids added to the starting plan, sorted. Identifies the plan. */
  key: string;
  ids: string[];
  origin: VariantOrigin;
  /** The starting plan followed by the added changes. */
  plan: WorldModifier[];
  /** Cost of the added changes. The starting plan is not charged, as in the greedy search. */
  costUsd: number;
  worst: number;
  median: number;
  best: number;
  /** With no shock. */
  calm: number;
  worstCase: CaseOutcome;
  bestCase: CaseOutcome;
  /** Every case, in the order they were run: calm first. */
  cases: CaseOutcome[];
  reachesGoal: { worst: boolean; median: boolean; calm: boolean };
}

export interface PlanOption extends EvaluatedPlan {
  role: PlanRole;
  /** Changes in this plan that are not in all three plans. Empty when the three are the same. */
  differing: { id: string; label: string }[];
  /** Other roles that picked the same plan. */
  sameAs: PlanRole[];
}

/** A shortlisting score for one plan under one list of shocks, in the goal's unit; null when the model does not cover it. */
export type FastModel = (modifiers: WorldModifier[], shocks: Shock[]) => number | null;

export interface PlanOptionsConfig {
  /** Changes already in the plan. They stay in every option and are not charged. */
  startPlan?: WorldModifier[];
  /** Hard limit on engine runs for the whole search. */
  maxEngineRuns?: number;
  /** Share of the run limit the greedy search may use before it is cut short (0..1). */
  greedyShare?: number;
  /** Stress cases; the shock presets by default. Calm conditions are always added. */
  shockCases?: ShockCase[];
  /** Asked before every engine run; return true to end the search with what has been evaluated. */
  shouldStop?: () => boolean;
  money?: (usd: number) => string;
  /** Passed to the greedy search. */
  preRank?: AutopilotOptions["preRank"];
  /** Fast model used to choose which variants get engine runs. Never used for a reported figure. */
  fastModel?: FastModel;
  /** Limit on generated variants before shortlisting. */
  maxVariants?: number;
}

export const DEFAULT_MAX_ENGINE_RUNS = 90;

export interface PlanOptionsResult {
  goal: Goal;
  /** Null when no plan could be evaluated in full (stopped or out of runs before the first one finished). */
  options: Record<PlanRole, PlanOption> | null;
  /** Groups of roles that picked the same plan, e.g. [["safe","balanced"]]. */
  identical: PlanRole[][];
  /** One sentence when two or three roles picked the same plan; empty otherwise. */
  identicalNote: string;
  /** Labels of the changes all three plans share. */
  common: { id: string; label: string }[];
  /** Every plan that was run under every case, in evaluation order. */
  evaluated: EvaluatedPlan[];
  /** Labels of the cases, calm first. */
  caseLabels: string[];
  variantsGenerated: number;
  /** How the variants were ordered for evaluation. */
  shortlistBasis: "fast_model" | "greedy_trials";
  /** Variants that fit the budget but were not run because the run limit was reached. */
  notEvaluated: number;
  engineRuns: number;
  maxEngineRuns: number;
  /** Engine runs the greedy search used. */
  greedyRuns: number;
  stopped: "cap" | "user" | null;
  /** How to read worst / median / best. */
  caveat: string;
}

export interface PlanOptionsStep {
  phase: "greedy" | "variants" | "evaluate" | "done";
  engineRuns: number;
  maxEngineRuns: number;
  plansEvaluated: number;
  /** Plans the remaining runs allow, including those already done. */
  plansPlanned: number;
  note: string;
  result?: PlanOptionsResult;
}

const keyOf = (ids: string[]) => [...ids].sort().join("|");
const shockKey = (shocks: Shock[]) => JSON.stringify(shocks);

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** The sentence that goes with every worst / median / best figure. */
export function spreadCaveat(caseLabels: string[]): string {
  const shocks = caseLabels.slice(1);
  return `Worst, median and best are taken across ${caseLabels.length} cases, each counted equally: calm conditions${shocks.length ? ` and ${shocks.join(", ")}` : ""}. They show the spread across these cases, not how often each one happens.`;
}

interface Variant {
  ids: string[];
  key: string;
  origin: VariantOrigin;
  costUsd: number;
  order: number;
}

/**
 * Variants of a plan within the budget: one change added, removed or swapped, two added, one
 * swapped and one added, and the plan filled up to the budget in value-for-money order.
 * `value` scores a candidate for the fill and for trimming the list to `limit`.
 */
export function planVariants(base: string[], pool: Candidate[], budgetUsd: number, value: (c: Candidate) => number, limit = 400): Variant[] {
  const byId = new Map(pool.map((c) => [c.id, c]));
  const cost = (ids: string[]) => ids.reduce((s, id) => s + (byId.get(id)?.costUsd ?? 0), 0);
  const unused = pool.filter((c) => !base.includes(c.id) && !c.inert);
  const out: Variant[] = [];
  const seen = new Set<string>();
  const push = (ids: string[], origin: VariantOrigin) => {
    const key = keyOf(ids);
    const costUsd = cost(ids);
    if (seen.has(key) || costUsd > budgetUsd) return;
    seen.add(key);
    out.push({ ids, key, origin, costUsd, order: out.length });
  };

  push(base, "greedy");
  // Fill: keep the base, add the best value unused changes while they fit.
  {
    const ids = [...base];
    let spent = cost(ids);
    for (const c of [...unused].sort((a, b) => value(b) / Math.max(1, b.costUsd) - value(a) / Math.max(1, a.costUsd))) {
      if (value(c) <= 0 || spent + c.costUsd > budgetUsd) continue;
      ids.push(c.id);
      spent += c.costUsd;
    }
    push(ids, "fill");
  }
  for (const c of unused) push([...base, c.id], "add");
  for (const a of base) push(base.filter((id) => id !== a), "remove");
  for (const a of base) for (const c of unused) push([...base.filter((id) => id !== a), c.id], "swap");
  for (let i = 0; i < unused.length; i++) for (let j = i + 1; j < unused.length; j++) push([...base, unused[i].id, unused[j].id], "add_two");
  for (const a of base)
    for (let i = 0; i < unused.length; i++) for (let j = i + 1; j < unused.length; j++) push([...base.filter((id) => id !== a), unused[i].id, unused[j].id], "swap_add");
  return out.slice(0, Math.max(1, limit));
}

/** Pick the three plans from the evaluated ones. Ties go to the stronger second figure, then the cheaper plan, then the earlier one. */
export function pickOptions(evaluated: EvaluatedPlan[]): Record<PlanRole, EvaluatedPlan> | null {
  if (!evaluated.length) return null;
  const order = new Map(evaluated.map((p, i) => [p.key, i]));
  const best = (primary: (p: EvaluatedPlan) => number, second: (p: EvaluatedPlan) => number) =>
    [...evaluated].sort((a, b) => primary(b) - primary(a) || second(b) - second(a) || a.costUsd - b.costUsd || order.get(a.key)! - order.get(b.key)!)[0];
  return {
    safe: best((p) => p.worst, (p) => p.median),
    balanced: best((p) => p.median, (p) => p.worst),
    stretch: best((p) => p.best, (p) => p.calm),
  };
}

function describe(picked: Record<PlanRole, EvaluatedPlan>, labelOf: (id: string) => string): Pick<PlanOptionsResult, "options" | "identical" | "identicalNote" | "common"> {
  const groups = new Map<string, PlanRole[]>();
  for (const role of PLAN_ROLES) groups.set(picked[role].key, [...(groups.get(picked[role].key) ?? []), role]);
  const identical = [...groups.values()].filter((g) => g.length > 1);
  const inAll = picked.safe.ids.filter((id) => picked.balanced.ids.includes(id) && picked.stretch.ids.includes(id));
  const options = Object.fromEntries(
    PLAN_ROLES.map((role) => {
      const p = picked[role];
      const option: PlanOption = {
        ...p,
        role,
        differing: p.ids.filter((id) => !inAll.includes(id)).map((id) => ({ id, label: labelOf(id) })),
        sameAs: (groups.get(p.key) ?? []).filter((r) => r !== role),
      };
      return [role, option];
    }),
  ) as Record<PlanRole, PlanOption>;
  const names = (g: PlanRole[]) => g.map((r) => ROLE_META[r].label).join(g.length > 2 ? ", " : " and ");
  const identicalNote =
    identical.length === 0
      ? ""
      : identical[0].length === 3
        ? "Safe, Balanced and Stretch are the same plan: among the plans that were run, one has the best worst case, the best median and the best best case."
        : `${names(identical[0])} are the same plan: among the plans that were run, one has the best figure on both counts.`;
  return { options, identical, identicalNote, common: inAll.map((id) => ({ id, label: labelOf(id) })) };
}

/**
 * Search for the three plans. Yields a step after the greedy search, after the variants are listed,
 * after each plan is evaluated, and at the end with the result. The number of engine runs never
 * exceeds `maxEngineRuns`; a plan whose cases cannot all be run inside the limit is not started.
 */
export async function* planOptions(goal: Goal, candidates: Candidate[], simulate: Simulate, config: PlanOptionsConfig = {}): AsyncGenerator<PlanOptionsStep, void, void> {
  const maxEngineRuns = Math.max(1, Math.floor(config.maxEngineRuns ?? DEFAULT_MAX_ENGINE_RUNS));
  const greedyCap = Math.max(1, Math.floor(maxEngineRuns * Math.min(1, Math.max(0.1, config.greedyShare ?? 0.5))));
  const startPlan = config.startPlan ?? [];
  const startIds = new Set(startPlan.map((m) => m.id));
  const pool = candidates.filter((c) => !startIds.has(c.id));
  const byId = new Map(pool.map((c) => [c.id, c]));
  const labelOf = (id: string) => byId.get(id)?.label ?? id;
  const cases: ShockCase[] = [{ ids: [], label: "Calm conditions", shocks: [] }, ...(config.shockCases ?? presetShockCases())];
  const caseLabels = cases.map((c) => c.label);
  const metric = METRICS[goal.metric];
  const userStop = () => config.shouldStop?.() === true;

  // Every engine run goes through here: counted, and remembered so no plan is run twice under the same shocks.
  let engineRuns = 0;
  const cache = new Map<string, number>();
  const runKey = (mods: WorldModifier[], shocks: Shock[]) => `${mods.map((m) => m.id).join("|")}#${shockKey(shocks)}`;
  // Whole results are kept only while the greedy search runs (it can ask for the same plan twice); after that only the figure is kept.
  let greedyResults: Map<string, Awaited<ReturnType<Simulate>>> | null = new Map();
  const counted: Simulate = async (mods, shocks) => {
    const key = runKey(mods, shocks);
    const seen = greedyResults?.get(key);
    if (seen) return seen;
    engineRuns++;
    const res = await simulate(mods, shocks);
    cache.set(key, progress(goal, metric.read(res)));
    greedyResults?.set(key, res);
    return res;
  };
  const planOf = (ids: string[]) => [...startPlan, ...ids.map((id) => byId.get(id)!.modifier)];
  const cachedValue = (mods: WorldModifier[], shocks: Shock[]) => cache.get(runKey(mods, shocks));

  const step = (phase: PlanOptionsStep["phase"], note: string, plansEvaluated: number, plansPlanned: number, result?: PlanOptionsResult): PlanOptionsStep => ({ phase, engineRuns, maxEngineRuns, plansEvaluated, plansPlanned, note, result });

  // 1. Greedy search in calm conditions, cut short if it would use more than its share of the runs.
  let final: AutopilotStep | null = null;
  const gains = new Map<string, number>();
  for await (const s of autopilot(goal, pool, counted, [], { startPlan, money: config.money, preRank: config.preRank, shouldStop: () => userStop() || engineRuns >= greedyCap })) {
    final = s;
    for (const t of s.tried) if (!gains.has(t.candidateId)) gains.set(t.candidateId, t.gain);
  }
  const greedyRuns = engineRuns;
  greedyResults = null;
  const base = final?.added ?? [];
  yield step("greedy", `Greedy search: ${base.length} ${base.length === 1 ? "change" : "changes"} chosen in ${greedyRuns} engine runs${final?.stop === "stopped" && !userStop() ? " (cut short to keep runs for the comparison)" : ""}.`, 0, 0);

  // 2. Variants, ordered for evaluation.
  // A candidate's value for the fill: its gain when the greedy search tried it, or, for one it never tried, the fast model's guess.
  const baseScore = config.fastModel?.(planOf(base), []) ?? null;
  const value = (c: Candidate) => {
    const seen = gains.get(c.id);
    if (seen !== undefined) return seen;
    const guess = baseScore == null ? null : config.fastModel!([...planOf(base), c.modifier], []);
    return guess == null ? 0 : guess - baseScore!;
  };
  const variants = planVariants(base, pool, goal.budgetUsd, value, config.maxVariants ?? 400);
  const additive = (v: Variant) => v.ids.reduce((s, id) => s + (gains.get(id) ?? 0), 0);
  let shortlistBasis: PlanOptionsResult["shortlistBasis"] = "greedy_trials";
  let queue: Variant[];
  const modelled = config.fastModel
    ? variants.map((v) => {
        const mods = planOf(v.ids);
        const xs = cases.map((c) => config.fastModel!(mods, c.shocks));
        return xs.every((x): x is number => x != null && Number.isFinite(x)) ? { v, worst: Math.min(...xs), median: median(xs), best: Math.max(...xs) } : null;
      })
    : null;
  if (modelled && modelled.every((m) => m !== null)) {
    // Take turns: the best modelled worst case, then median, then best case, and round again.
    shortlistBasis = "fast_model";
    const m = modelled as { v: Variant; worst: number; median: number; best: number }[];
    const lists = [(x: (typeof m)[number]) => x.worst, (x: (typeof m)[number]) => x.median, (x: (typeof m)[number]) => x.best].map((f) => [...m].sort((a, b) => f(b) - f(a) || a.v.costUsd - b.v.costUsd || a.v.order - b.v.order).map((x) => x.v));
    const taken = new Set<string>();
    queue = [];
    for (let i = 0; queue.length < variants.length && i < variants.length; i++) for (const list of lists) if (!taken.has(list[i].key)) (taken.add(list[i].key), queue.push(list[i]));
  } else {
    // No model for this request: order by the sum of each change's gain when the greedy search first tried it.
    queue = [...variants].sort((a, b) => additive(b) - additive(a) || a.costUsd - b.costUsd || a.order - b.order);
  }
  // The greedy plan is always evaluated first, so there is a result even when the limit is tight.
  const greedyVariant = variants.find((v) => v.origin === "greedy")!;
  queue = [greedyVariant, ...queue.filter((v) => v.key !== greedyVariant.key)];

  const needed = (v: Variant) => {
    const mods = planOf(v.ids);
    return cases.filter((c) => cachedValue(mods, c.shocks) === undefined).length;
  };
  const planned = (done: number, from: number) => {
    let left = maxEngineRuns - engineRuns, n = done;
    for (let i = from; i < queue.length; i++) {
      const need = needed(queue[i]);
      if (need > left) break;
      left -= need;
      n++;
    }
    return n;
  };
  yield step("variants", `${variants.length} ${variants.length === 1 ? "variant fits" : "variants fit"} the budget. Ordered by ${shortlistBasis === "fast_model" ? "the fast model" : "the gains seen in the greedy search"}; each one run takes up to ${cases.length} engine runs.`, 0, planned(0, 0));

  // 3. Engine runs: every shortlisted plan under every case.
  const evaluated: EvaluatedPlan[] = [];
  let stopped: PlanOptionsResult["stopped"] = null;
  let at = 0;
  for (; at < queue.length; at++) {
    const v = queue[at];
    if (userStop()) {
      stopped = "user";
      break;
    }
    if (needed(v) > maxEngineRuns - engineRuns) {
      stopped = "cap";
      break;
    }
    const mods = planOf(v.ids);
    const outcomes: CaseOutcome[] = [];
    let interrupted = false;
    for (const c of cases) {
      let value = cachedValue(mods, c.shocks);
      if (value === undefined) {
        if (userStop()) {
          interrupted = true;
          break;
        }
        await counted(mods, c.shocks);
        value = cachedValue(mods, c.shocks)!;
      }
      outcomes.push({ ids: c.ids, label: c.label, value });
    }
    if (interrupted) {
      stopped = "user";
      break;
    }
    const values = outcomes.map((o) => o.value);
    const worst = Math.min(...values), best = Math.max(...values), mid = median(values);
    evaluated.push({
      key: v.key,
      ids: [...v.ids].sort(),
      origin: v.origin,
      plan: mods,
      costUsd: v.costUsd,
      worst,
      median: mid,
      best,
      calm: outcomes[0].value,
      worstCase: outcomes.find((o) => o.value === worst)!,
      bestCase: outcomes.find((o) => o.value === best)!,
      cases: outcomes,
      reachesGoal: { worst: reaches(goal, worst), median: reaches(goal, mid), calm: reaches(goal, outcomes[0].value) },
    });
    yield step("evaluate", `Ran plan ${evaluated.length} under ${cases.length} cases.`, evaluated.length, planned(evaluated.length, at + 1));
  }

  const picked = pickOptions(evaluated);
  const described = picked ? describe(picked, labelOf) : { options: null, identical: [], identicalNote: "", common: [] };
  const result: PlanOptionsResult = {
    goal,
    ...described,
    evaluated,
    caseLabels,
    variantsGenerated: variants.length,
    shortlistBasis,
    notEvaluated: Math.max(0, queue.length - evaluated.length),
    engineRuns,
    maxEngineRuns,
    greedyRuns,
    stopped,
    caveat: spreadCaveat(caseLabels),
  };
  const end = !picked
    ? "No plan was run under every case before the search ended, so there is nothing to compare."
    : `Compared ${evaluated.length} ${evaluated.length === 1 ? "plan" : "plans"} in ${engineRuns} engine runs${stopped === "cap" ? `; ${result.notEvaluated} more fit the budget but were not run because the limit of ${maxEngineRuns} runs was reached` : stopped === "user" ? "; stopped before the rest were run" : ""}.`;
  yield step("done", end, evaluated.length, evaluated.length, result);
}

/** Run the search to its end and return the result. */
export async function runPlanOptions(goal: Goal, candidates: Candidate[], simulate: Simulate, config: PlanOptionsConfig = {}): Promise<PlanOptionsResult> {
  let result: PlanOptionsResult | undefined;
  for await (const s of planOptions(goal, candidates, simulate, config)) if (s.result) result = s.result;
  return result!;
}
