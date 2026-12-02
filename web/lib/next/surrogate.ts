// Fast model: a modelled stand-in for the scenario engine, for ordering options before simulating.
//
// One gradient-boosted regressor per metric, trained on the engine's own runs (ml/surrogate/train.py)
// and shipped as plain trees in data/next/surrogate.json. Evaluating it is a few thousand
// comparisons, so a plan is scored in well under a millisecond once its features are known.
//
// What it is for: putting the most promising options first, so a search can simulate fewer of
// them. What it is not: a replacement for the engine. Every figure shown as a result must still
// come from a simulation; anything from this file is to be worded as "modelled".
//
// The model is trained for one area, one policy pathway, one EV setting and the preset shocks.
// `inScope` says whether a request is inside that; outside it the model has not been tested.

import type { Shock, WorldModifier } from "@/lib/compass/world/types";
import type { Aim, Candidate, MetricId } from "./autopilot";
import { kindOf } from "./kinds";
import { FACTOR_GROUPS, FEATURE_NAMES, KINDS_AFTER_TRAINING, makeFeaturizer, type AreaTable, type PlanFeatures } from "./surrogateFeatures";
import raw from "@/data/next/surrogate.json";

// ---- Model file ------------------------------------------------------------------------------

interface TreeFile {
  /** Prediction before any tree is added. */
  base: number;
  /** Index of each tree's first node. */
  roots: number[];
  /** Per node: feature index, or -1 for a leaf. */
  f: number[];
  /** Per node: split threshold, or the leaf's value. */
  v: number[];
  /** Per node: index of the right child. The left child is the next node. */
  r: number[];
}

interface ModelFile {
  version: number;
  trainedAt: string;
  scope: { districtId: string; startYear: number; endYear: number; pathway: string; evDisplacement: string };
  trainingPlans: number;
  heldOutPlans: number;
  featureNames: string[];
  metrics: Record<MetricId, { unit: string; mae: number; p90AbsError: number; r2: number }>;
  shockPresets: { id: string; label: string; shock: Shock }[];
  baselines: Record<string, Record<MetricId, number>>;
  area: AreaTable;
  models: Record<MetricId, TreeFile>;
}

const FILE = raw as unknown as ModelFile;

export const SURROGATE_METRICS = Object.keys(FILE.models) as MetricId[];

/** Where the model comes from and how far off it was on plans it had not seen (measured in training). */
export const SURROGATE_INFO = {
  trainedAt: FILE.trainedAt,
  scope: FILE.scope,
  trainingPlans: FILE.trainingPlans,
  heldOutPlans: FILE.heldOutPlans,
  /** Per metric: unit, mean absolute error, 90th-percentile error and R2 on held-out plans. */
  metrics: FILE.metrics,
};

/** True when the feature list in the model file is the one this code computes. */
export const featuresMatchModel = (): boolean => FILE.featureNames.length === FEATURE_NAMES.length && FILE.featureNames.every((n, i) => n === FEATURE_NAMES[i]);

interface Trees {
  base: number;
  roots: Int32Array;
  f: Int16Array;
  v: Float64Array;
  r: Int32Array;
}

// Splits were learned on 32-bit inputs, so thresholds and inputs are both rounded to 32 bits here.
// That makes every comparison identical to the trained model's.
const TREES = Object.fromEntries(
  SURROGATE_METRICS.map((id) => {
    const t = FILE.models[id];
    const v = Float64Array.from(t.v);
    for (let i = 0; i < v.length; i++) if (t.f[i] >= 0) v[i] = Math.fround(v[i]);
    return [id, { base: t.base, roots: Int32Array.from(t.roots), f: Int16Array.from(t.f), v, r: Int32Array.from(t.r) }];
  }),
) as Record<MetricId, Trees>;

function evalTrees(t: Trees, x: Float32Array): number {
  let sum = t.base;
  for (let k = 0; k < t.roots.length; k++) {
    let i = t.roots[k];
    while (t.f[i] >= 0) i = x[t.f[i]] <= t.v[i] ? i + 1 : t.r[i];
    sum += t.v[i];
  }
  return sum;
}

// ---- Features --------------------------------------------------------------------------------

const featurizer = makeFeaturizer(FILE.area);

/** A plan and its shocks as the numbers the model reads. No simulation is run. */
export function planFeatures(modifiers: WorldModifier[], shocks: Shock[] = []): PlanFeatures {
  return featurizer.features(modifiers, shocks);
}

// ---- Prediction ------------------------------------------------------------------------------

/**
 * Modelled change of each metric against the same years with no plan, in the metric's own unit:
 * heat index points cut (last year, and all years added up) and tonnes of CO2 avoided. Positive is
 * an improvement. This is `baseline - value` of the readings the search uses.
 */
export function predict(features: PlanFeatures): Record<MetricId, number> {
  const x = Float32Array.from(features);
  const out = {} as Record<MetricId, number>;
  for (const id of SURROGATE_METRICS) out[id] = evalTrees(TREES[id], x);
  return out;
}

const stable = (s: Shock) => JSON.stringify(Object.entries(s).sort(([a], [b]) => (a < b ? -1 : 1)));
const PRESET_BY_SHOCK = new Map(FILE.shockPresets.map((p) => [stable(p.shock), p.id]));

/** Preset ids for a list of shocks, or null when one of them is not a preset at its default year. */
function presetIds(shocks: Shock[]): string[] | null {
  const ids: string[] = [];
  for (const s of shocks) {
    const id = PRESET_BY_SHOCK.get(stable(s));
    if (!id) return null;
    ids.push(id);
  }
  return ids.sort();
}

/**
 * The no-plan level of each metric under these shocks, as the engine computed it when the training
 * runs were made (a simulated figure, not a modelled one). Null for a shock set that was not run.
 */
export function baselineFor(shocks: Shock[] = []): Record<MetricId, number> | null {
  const ids = presetIds(shocks);
  return ids ? FILE.baselines[ids.join("+")] ?? null : null;
}

export interface Estimate {
  /** Modelled change against no plan, in `unit`. Positive is an improvement. */
  change: number;
  /** The same change as a percentage of the no-plan level; null when that level is not known. */
  changePct: number | null;
  /** No-plan level from the engine's stored runs; null for a shock set that was not run. */
  baseline: number | null;
  unit: string;
  /** Mean absolute error on plans held out of training, in `unit`. */
  typicalError: number;
}

/** Modelled figures for a plan, with the error to show beside each. */
export function estimate(modifiers: WorldModifier[], shocks: Shock[] = []): Record<MetricId, Estimate> {
  const change = predict(planFeatures(modifiers, shocks));
  const base = baselineFor(shocks);
  const out = {} as Record<MetricId, Estimate>;
  for (const id of SURROGATE_METRICS) {
    const b = base?.[id] ?? null;
    out[id] = { change: change[id], changePct: b ? (change[id] / Math.abs(b)) * 100 : null, baseline: b, unit: FILE.metrics[id].unit, typicalError: FILE.metrics[id].mae };
  }
  return out;
}

export interface ScopeRequest {
  areaId: string;
  pathway?: string;
  evDisplacement?: string;
  startYear?: number;
  endYear?: number;
}

/**
 * Whether a request is inside what the model was trained and tested on. When `ok` is false the
 * model should not be used to order options; `reasons` says why in plain words.
 */
export function inScope(req: ScopeRequest, modifiers: WorldModifier[] = [], shocks: Shock[] = []): { ok: boolean; reasons: string[] } {
  const s = FILE.scope;
  const reasons: string[] = [];
  if (req.areaId !== s.districtId) reasons.push("The fast model was trained for a different area.");
  if (req.pathway != null && req.pathway !== s.pathway) reasons.push("The fast model was trained for a different policy pathway.");
  if (req.evDisplacement != null && req.evDisplacement !== s.evDisplacement) reasons.push("The fast model was trained for a different EV setting.");
  if ((req.startYear ?? s.startYear) !== s.startYear || (req.endYear ?? s.endYear) !== s.endYear) reasons.push("The fast model was trained for a different range of years.");
  if (baselineFor(shocks) == null) reasons.push("The fast model was trained on the preset shocks, up to two at a time.");
  if (modifiers.some((m) => kindOf(m) === "mrt_station" || KINDS_AFTER_TRAINING.includes(kindOf(m)))) reasons.push("The plan has a kind of change the fast model was not trained on.");
  return { ok: reasons.length === 0, reasons };
}

// ---- Explanation -----------------------------------------------------------------------------

export interface Factor {
  id: string;
  label: string;
  /** How much of the modelled change goes away when this factor is removed, in the metric's unit. */
  effect: number;
}

const GROUP_INDEX = FACTOR_GROUPS.map((g) => ({ id: g.id, label: g.label, idx: g.features.map((n) => FEATURE_NAMES.indexOf(n)).filter((i) => i >= 0) }));

/**
 * What mattered most for each metric, largest first.
 *
 * Method: leave one factor at its baseline. Features are grouped into factors (all the shade
 * features, all the solar features, one shock, and so on). For each factor the model is run again
 * with that factor's features set to their value for an empty plan with no shock, which is zero
 * for every feature, and the factor's effect is the modelled figure minus that re-run. This is not
 * a tree-path attribution: effects of different factors need not add up to the total, because
 * factors interact.
 */
export function explain(features: PlanFeatures, top = 3): Record<MetricId, Factor[]> {
  const x = Float32Array.from(features);
  const full = {} as Record<MetricId, number>;
  const out = {} as Record<MetricId, Factor[]>;
  for (const id of SURROGATE_METRICS) {
    full[id] = evalTrees(TREES[id], x);
    out[id] = [];
  }
  const held = new Float32Array(x.length);
  for (const g of GROUP_INDEX) {
    if (!g.idx.some((i) => x[i] !== 0)) continue;
    held.set(x);
    for (const i of g.idx) held[i] = 0;
    for (const id of SURROGATE_METRICS) out[id].push({ id: g.id, label: g.label, effect: full[id] - evalTrees(TREES[id], held) });
  }
  for (const id of SURROGATE_METRICS) out[id] = out[id].sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect)).slice(0, top);
  return out;
}

export interface ChangeEffect {
  modifierId: string;
  label: string;
  /** Modelled change with the whole plan minus the modelled change without this one change. */
  effect: Record<MetricId, number>;
}

/** The modelled effect of each change in the plan: the plan scored with and without it. */
export function explainChanges(modifiers: WorldModifier[], shocks: Shock[] = []): ChangeEffect[] {
  const full = predict(planFeatures(modifiers, shocks));
  return modifiers.map((m, k) => {
    const without = predict(planFeatures(modifiers.filter((_, i) => i !== k), shocks));
    const effect = {} as Record<MetricId, number>;
    for (const id of SURROGATE_METRICS) effect[id] = full[id] - without[id];
    return { modifierId: m.id, label: m.label, effect };
  });
}

// ---- Ordering options for a search -----------------------------------------------------------

export interface Ranked {
  candidate: Candidate;
  /** Modelled movement toward the aim from adding this candidate to the plan, in the metric's unit. */
  modelledGain: number;
  modelledGainPerDollar: number;
}

export interface PreRankOptions {
  /** Changes already in the plan; each candidate is scored as an addition to it. */
  plan?: WorldModifier[];
  shocks?: Shock[];
  /** Order by gain per dollar (the search's own rule) or by gain alone. Default: per dollar. */
  by?: "perDollar" | "gain";
}

/**
 * Order candidates by their modelled gain toward an aim, best first. The order is a guess to
 * decide which options to simulate first; it settles nothing. Candidates with no effect the
 * engine models are given a gain of zero, as the search treats them.
 */
export function preRank(candidates: Candidate[], aim: Pick<Aim, "metric" | "direction">, options: PreRankOptions = {}): Ranked[] {
  const plan = options.plan ?? [], shocks = options.shocks ?? [];
  const sign = aim.direction === "increase" ? -1 : 1;
  const now = predict(planFeatures(plan, shocks))[aim.metric];
  const ranked = candidates.map((candidate, order) => {
    const gain = candidate.inert ? 0 : sign * (predict(planFeatures([...plan, candidate.modifier], shocks))[aim.metric] - now);
    return { order, candidate, modelledGain: gain, modelledGainPerDollar: gain / Math.max(1, candidate.costUsd) };
  });
  const key = options.by === "gain" ? (r: Ranked) => r.modelledGain : (r: Ranked) => r.modelledGainPerDollar;
  return ranked.sort((a, b) => key(b) - key(a) || a.candidate.costUsd - b.candidate.costUsd || a.order - b.order).map(({ candidate, modelledGain, modelledGainPerDollar }) => ({ candidate, modelledGain, modelledGainPerDollar }));
}

/** The shape a search takes as an optional hook: given the round's options, return the ones to simulate, best first. */
export type PreRank = (candidates: Candidate[], plan: WorldModifier[], shocks: Shock[], aim: Aim) => Candidate[];

/**
 * A hook for a search: keep the `keep` candidates the model ranks highest, so the engine is run on
 * those only. Returns the candidates unchanged when the request is outside the model's scope.
 */
export function makePreRank(req: ScopeRequest, keep = 5): PreRank {
  return (candidates, plan, shocks, aim) => {
    if (candidates.length <= keep || !inScope(req, [...plan, ...candidates.map((c) => c.modifier)], shocks).ok) return candidates;
    return preRank(candidates, aim, { plan, shocks }).slice(0, keep).map((r) => r.candidate);
  };
}
