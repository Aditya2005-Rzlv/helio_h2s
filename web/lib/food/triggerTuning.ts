// HELIOS Food: trigger tuning. Pure code: no I/O, no randomness, no clock.
//
// The trigger tab lets an officer pick the threshold by hand. This file recommends one from the
// record and checks the recommendation on years it did not see:
//
//   1. A bad year is a yield change at or below `badPct` (the officer's definition).
//   2. One missed bad year is taken to be as costly as `costRatio` false fires (the officer's input).
//      Cost of a rule over a set of years = false fires + costRatio x misses.
//   3. Rolling origin by year: for each test year, the threshold is chosen by grid search on the
//      years before it only, then scored on that year. Every held-out figure reported here comes
//      from a year that played no part in choosing the threshold applied to it.
//   4. The threshold recommended for the next season is chosen the same way on every year to date.
//      It has not itself been tested on a later year; what has been tested is the way it is chosen.
//
// One district has about 17 forecast years and often only a handful of bad ones. Below a stated
// minimum the threshold is learned from all districts of the state pooled; when the pool is also
// too thin the answer is "not enough bad years to recommend", not a number.
//
// Basis of each figure:
//   measured  the yield change that happened, so which years were bad
//   modelled  the forecast, so whether a rule fired, its hits, misses and false fires, and the
//             threshold chosen from them
//   assumed   the bad-year definition, the cost ratio, and the minimums named below

import type { BacktestYear, Basis, FoodDistrict } from "./types";
import { DEFAULT_TRIGGER_RULE, TRIGGER_LIMITS, classifyYear, districtSeries, triggerSignal } from "./triggers";
import type { TriggerRange, TriggerSeriesRow } from "./triggers";

export const TUNING_VERSION = "food-trigger-tuning-2026-11-29";

// ---- Choices (not findings) ----------------------------------------------------------------------

/** The first split trains on this many forecast years; every later year is a test year. */
export const MIN_TRAIN_YEARS = 8;
/** Bad years with a forecast needed before a threshold is learned from a record. Below this, one district is pooled with its state. */
export const MIN_BAD_YEARS = 6;
/** Of those, how many must fall in the first training window, so the first choice has something to learn from. */
export const MIN_BAD_TRAIN = 2;
/** And how many must fall in the held-out years, so the test has something to catch. */
export const MIN_BAD_HELD_OUT = 2;
/** Thresholds searched: every whole percent the trigger rule accepts. */
export const TUNING_GRID: number[] = Array.from({ length: TRIGGER_LIMITS.thresholdMax - TRIGGER_LIMITS.thresholdMin + 1 }, (_, i) => TRIGGER_LIMITS.thresholdMin + i);
/** One missed bad year counts as this many false fires unless the officer says otherwise. */
export const DEFAULT_COST_RATIO = 3;
export const COST_RATIO_LIMITS = { min: 0.5, max: 10, step: 0.5 } as const;
/** The chosen threshold is called steady when it moved by no more than this many points across the splits. */
export const STEADY_SPREAD_PCT = 5;
/** Ridge penalty of the logistic comparison model, on standardised inputs. */
export const LOGISTIC_RIDGE = 1;
/** The logistic model is said to help only when its held-out cost is lower than the tuned threshold's by at least this share. */
export const LOGISTIC_MIN_GAIN = 0.05;

/** How each kind of figure should be labelled on screen. */
export const TUNING_BASIS: Record<"badYears" | "heldOutCounts" | "threshold" | "cost" | "costRatio" | "badPct" | "minimums", Basis> = {
  badYears: "measured",
  heldOutCounts: "modelled",
  threshold: "modelled",
  cost: "modelled",
  costRatio: "assumed",
  badPct: "assumed",
  minimums: "assumed",
};

// ---- Types ---------------------------------------------------------------------------------------

/** One district in one year that has a forecast. */
export interface TuningCase {
  lgd: number;
  year: number;
  pred: number;
  lo: number;
  hi: number;
  actual: number;
}

export interface TuningCounts {
  /** District-years scored. */
  cases: number;
  /** Of those, bad ones: hits + misses. */
  bad: number;
  hits: number;
  misses: number;
  falseFires: number;
  quiet: number;
  /** false fires + costRatio x misses. */
  cost: number;
}

export interface ThresholdChoice {
  thresholdPct: number;
  /** Cost of the chosen threshold on the years it was chosen from. Never reported as a test result. */
  trainCost: number;
  /** The run of equally good thresholds the choice is the middle of. */
  tiedFrom: number;
  tiedTo: number;
}

export interface PoolMember {
  lgd: number;
  name?: string;
  series: TriggerSeriesRow[];
}

export interface TuningOptions {
  minTrainYears?: number;
  minBadYears?: number;
  minBadTrain?: number;
  minBadHeldOut?: number;
  grid?: number[];
  /** Skip the logistic comparison. */
  noLogistic?: boolean;
}

export interface TuningInput {
  target: { lgd: number; name: string; state: string; series: TriggerSeriesRow[] };
  /** Every district of the target's state, used only when the target alone has too few bad years. Leave out when not loaded yet. */
  pool?: PoolMember[];
  /** A bad year is a yield change (%) at or below this. */
  badPct: number;
  /** How many false fires one missed bad year is worth. */
  costRatio: number;
  /** The rule the officer has set now. */
  current: { thresholdPct: number; useRange: TriggerRange };
  options?: TuningOptions;
}

export interface ScopeSummary {
  districts: number;
  /** District-years with a forecast. */
  cases: number;
  /** Calendar years with a forecast. */
  years: number;
  firstYear: number | null;
  lastYear: number | null;
  /** Bad district-years. For one district this is its count of bad years. */
  bad: number;
  /** Calendar years in which at least one district had a bad year. */
  badYears: number;
  /** First held-out year. Null when the record is too short to hold any year out. */
  firstTestYear: number | null;
  badBeforeFirstTest: number;
  badHeldOut: number;
  enough: boolean;
  /** Why the record is not enough. Empty when it is. */
  shortfall: string;
}

export interface TuningSplit {
  testYear: number;
  trainFrom: number;
  trainTo: number;
  trainCases: number;
  trainBad: number;
  /** Chosen on the training years, for the forecast figure the officer's rule uses. */
  chosenPct: number;
  /** Chosen on the same training years for the other forecast figure. */
  otherRangeChosenPct: number;
}

export type TuningCandidateId = "current" | "recommended" | "default" | "other_range" | "logistic";

export interface TuningCandidate {
  id: TuningCandidateId;
  label: string;
  /** Which forecast figure is compared. Null for the logistic model, which uses all three. */
  useRange: TriggerRange | null;
  /** The threshold, when it is one fixed number. Null when it is chosen afresh at each split or comes from a model. */
  thresholdPct: number | null;
  /** Lowest and highest threshold applied across the splits, when it is chosen afresh. */
  thresholdSpan: [number, number] | null;
  /** Held-out years only, over the districts the threshold was learned from. */
  heldOut: TuningCounts;
  /** Held-out years only, the target district alone. Equal to `heldOut` when nothing was pooled. */
  district: TuningCounts;
}

export type Verdict = "better" | "same" | "worse";

export interface TuningResult {
  basis: "modelled";
  version: string;
  status: "recommended" | "not_enough";
  /** Where the threshold was learned. */
  scope: "district" | "state_pool";
  /** True when the district alone is too thin and no pool was supplied: load the state's districts and call again. */
  needsPool: boolean;
  target: { lgd: number; name: string; state: string };
  badPct: number;
  costRatio: number;
  current: { thresholdPct: number; useRange: TriggerRange };
  minimums: { minTrainYears: number; minBadYears: number; minBadTrain: number; minBadHeldOut: number };
  districtRecord: ScopeSummary;
  poolRecord: ScopeSummary | null;
  /** The threshold for the next season, chosen on every year to date. Null when there is not enough to learn from. */
  recommended: (ThresholdChoice & { useRange: TriggerRange; chosenFrom: number; chosenTo: number }) | null;
  /** The same for the other forecast figure. */
  otherRange: (ThresholdChoice & { useRange: TriggerRange }) | null;
  splits: TuningSplit[];
  stability: { min: number; max: number; median: number; distinct: number; spread: number; steady: boolean } | null;
  heldOut: { from: number; to: number; years: number; cases: number; bad: number; districtCases: number; districtBad: number } | null;
  /** Yours, recommended, default, the other forecast figure, and the logistic model, all on the same held-out years. */
  candidates: TuningCandidate[];
  /** Held-out cost of never paying and of paying every year, for scale. */
  reference: { neverFireCost: number; alwaysFireCost: number } | null;
  /** Recommended against the officer's threshold and against the default, on held-out cost. */
  againstCurrent: Verdict | null;
  againstDefault: Verdict | null;
  /** Whether tuning on the other forecast figure did better out of sample. */
  rangeVerdict: { tunedRange: TriggerRange; otherRange: TriggerRange; tunedCost: number; otherCost: number; otherIs: Verdict } | null;
  /** Whether the logistic model did measurably better out of sample than the tuned threshold. */
  logistic: { cost: number; thresholdCost: number; helps: boolean } | null;
  /** The headline, in one sentence. */
  headline: string;
  /** Plain sentences for the screen. */
  sentences: string[];
  notes: string[];
}

// ---- Helpers -------------------------------------------------------------------------------------

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const EPS = 1e-9;
const signed = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Number(Math.abs(x).toFixed(1))}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A cost in units of one false fire. */
export const costWords = (x: number) => String(Number(x.toFixed(1)));
const rangeWords = (r: TriggerRange) => (r === "low" ? "the low end of the forecast range" : "the likely forecast");
const otherOf = (r: TriggerRange): TriggerRange => (r === "low" ? "likely" : "low");

/** The district-years a threshold can be learned from or tested on: those with a full forecast. */
export function tuningCases(lgd: number, series: TriggerSeriesRow[]): TuningCase[] {
  const out: TuningCase[] = [];
  for (const r of series) {
    if (isNum(r.pred) && isNum(r.lo) && isNum(r.hi) && isNum(r.actual) && isNum(r.year)) out.push({ lgd, year: r.year, pred: r.pred, lo: r.lo, hi: r.hi, actual: r.actual });
  }
  return out.sort((a, b) => a.year - b.year || a.lgd - b.lgd);
}

/** Cost of a set of outcomes in units of one false fire. */
export function tuningCost(falseFires: number, misses: number, costRatio: number): number {
  return falseFires + costRatio * misses;
}

const zeroCounts = (): TuningCounts => ({ cases: 0, bad: 0, hits: 0, misses: 0, falseFires: 0, quiet: 0, cost: 0 });

function tally(c: TuningCounts, fired: boolean, bad: boolean): void {
  c.cases++;
  if (bad) c.bad++;
  if (fired && bad) c.hits++;
  else if (fired) c.falseFires++;
  else if (bad) c.misses++;
  else c.quiet++;
}

const withCost = (c: TuningCounts, costRatio: number): TuningCounts => ({ ...c, cost: tuningCost(c.falseFires, c.misses, costRatio) });

/** Whether a threshold rule fires for one case, by the same comparison the replay uses. */
function fires(k: TuningCase, thresholdPct: number, useRange: TriggerRange, badPct: number): boolean {
  return classifyYear(triggerSignal(k, useRange), k.actual, thresholdPct, badPct).fired;
}

/** Hits, misses, false fires and cost of one fixed threshold over a set of cases. */
export function scoreThreshold(cases: TuningCase[], thresholdPct: number, useRange: TriggerRange, badPct: number, costRatio: number): TuningCounts {
  const c = zeroCounts();
  for (const k of cases) tally(c, fires(k, thresholdPct, useRange, badPct), k.actual <= badPct);
  return withCost(c, costRatio);
}

/**
 * Grid search: the threshold with the lowest cost over `cases`.
 * Many thresholds usually tie, because cost only changes where a forecast sits. Among the equally
 * good ones the choice is the middle of the lowest run: the lowest run pays least often, and its
 * middle is furthest from the forecasts that mark the run's two ends. With this tie-break the
 * chosen threshold never moves away from zero when the cost ratio rises.
 */
export function chooseThreshold(cases: TuningCase[], useRange: TriggerRange, badPct: number, costRatio: number, grid: number[] = TUNING_GRID): ThresholdChoice {
  const g = [...new Set(grid.filter(isNum))].sort((a, b) => a - b);
  if (!g.length) throw new Error("chooseThreshold needs at least one threshold to search.");
  // Sort the signals once, then walk the grid: each case is counted as fired from its signal upward.
  const signals = cases.map((k) => ({ s: triggerSignal(k, useRange) as number, bad: k.actual <= badPct })).sort((a, b) => a.s - b.s);
  const totalBad = signals.filter((x) => x.bad).length;
  const costs: number[] = [];
  let i = 0, firedBad = 0, firedGood = 0;
  for (const t of g) {
    while (i < signals.length && signals[i].s <= t) {
      if (signals[i].bad) firedBad++;
      else firedGood++;
      i++;
    }
    costs.push(tuningCost(firedGood, totalBad - firedBad, costRatio));
  }
  const best = Math.min(...costs);
  let a = costs.findIndex((c) => c <= best + EPS);
  let e = a;
  while (e + 1 < g.length && costs[e + 1] <= best + EPS) e++;
  const mid = a + Math.floor((e - a) / 2);
  return { thresholdPct: g[mid], trainCost: costs[mid], tiedFrom: g[a], tiedTo: g[e] };
}

/** Every district of one state with its forecast years, for pooling. Rows without a forecast are left out. */
export function statePool(years: BacktestYear[], districts: Pick<FoodDistrict, "lgd" | "name" | "state">[], lgd: number): { state: string; districts: PoolMember[] } | null {
  const home = districts.find((d) => d.lgd === lgd);
  if (!home) return null;
  const members = districts
    .filter((d) => d.state === home.state)
    .map((d) => ({ lgd: d.lgd, name: d.name, series: districtSeries(years, d.lgd).filter((r) => isNum(r.pred)) }))
    .filter((m) => m.series.length > 0)
    .sort((a, b) => a.lgd - b.lgd);
  return { state: home.state, districts: members };
}

// ---- Logistic comparison -------------------------------------------------------------------------

const features = (k: TuningCase): number[] => [k.pred, k.pred - k.lo, k.hi - k.pred];
const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

/** Solve a small dense system by Gaussian elimination with partial pivoting. Null when singular. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j];
    x[r] = s / M[r][r];
  }
  return x;
}

/**
 * P(bad year | forecast, downside width, upside width): logistic regression with a ridge penalty,
 * fitted by Newton's method on the training cases only. Inputs are standardised with the training
 * mean and spread. Returns the fitted probability for any case.
 */
export function fitLogistic(train: TuningCase[], badPct: number): (k: TuningCase) => number {
  const X = train.map(features);
  const y = train.map((k) => (k.actual <= badPct ? 1 : 0));
  const n = X.length, p = 3;
  if (n === 0) return () => 0;
  const mean = Array.from({ length: p }, (_, j) => X.reduce((s, r) => s + r[j], 0) / n);
  const sd = Array.from({ length: p }, (_, j) => Math.sqrt(X.reduce((s, r) => s + (r[j] - mean[j]) ** 2, 0) / n) || 1);
  const z = (f: number[]) => [1, ...f.map((v, j) => (v - mean[j]) / sd[j])];
  const Z = X.map(z);
  const dot = (w: number[], r: number[]) => w.reduce((s, wj, j) => s + wj * r[j], 0);
  const loss = (w: number[]) => {
    let l = 0;
    for (let i = 0; i < n; i++) {
      const q = Math.min(1 - 1e-12, Math.max(1e-12, sigmoid(dot(w, Z[i]))));
      l -= y[i] ? Math.log(q) : Math.log(1 - q);
    }
    for (let j = 1; j <= p; j++) l += 0.5 * LOGISTIC_RIDGE * w[j] * w[j];
    return l;
  };
  let w = new Array(p + 1).fill(0);
  let cur = loss(w);
  for (let iter = 0; iter < 30; iter++) {
    const g = new Array(p + 1).fill(0);
    const H = Array.from({ length: p + 1 }, () => new Array(p + 1).fill(0));
    for (let i = 0; i < n; i++) {
      const q = sigmoid(dot(w, Z[i]));
      const v = Math.max(1e-9, q * (1 - q));
      for (let a = 0; a <= p; a++) {
        g[a] += (q - y[i]) * Z[i][a];
        for (let b = 0; b <= p; b++) H[a][b] += v * Z[i][a] * Z[i][b];
      }
    }
    for (let j = 1; j <= p; j++) {
      g[j] += LOGISTIC_RIDGE * w[j];
      H[j][j] += LOGISTIC_RIDGE;
    }
    const d = solve(H, g);
    if (!d) break;
    let step = 1, next = w, nextLoss = cur;
    for (let h = 0; h < 8; h++) {
      const trial = w.map((wj, j) => wj - step * d[j]);
      const l = loss(trial);
      if (l <= cur) {
        next = trial;
        nextLoss = l;
        break;
      }
      step /= 2;
    }
    const gain = cur - nextLoss;
    w = next;
    cur = nextLoss;
    if (gain < 1e-10) break;
  }
  return (k) => sigmoid(dot(w, z(features(k))));
}

/** With one miss worth `costRatio` false fires, paying is the cheaper bet once P(bad) reaches this. */
export const fireProbability = (costRatio: number) => 1 / (1 + costRatio);

// ---- Scope ---------------------------------------------------------------------------------------

function summariseScope(cases: TuningCase[], badPct: number, m: TuningResult["minimums"]): ScopeSummary {
  const years = [...new Set(cases.map((k) => k.year))].sort((a, b) => a - b);
  const bad = cases.filter((k) => k.actual <= badPct);
  const firstTestYear = years.length > m.minTrainYears ? years[m.minTrainYears] : null;
  const badBeforeFirstTest = firstTestYear === null ? bad.length : bad.filter((k) => k.year < firstTestYear).length;
  const badHeldOut = bad.length - badBeforeFirstTest;
  let shortfall = "";
  if (firstTestYear === null) shortfall = `${plural(years.length, "forecast year")}, and ${m.minTrainYears + 1} are needed to hold any year out`;
  else if (bad.length < m.minBadYears) shortfall = `${plural(bad.length, "bad year")} with a forecast, under the minimum of ${m.minBadYears}`;
  else if (badBeforeFirstTest < m.minBadTrain) shortfall = `only ${badBeforeFirstTest} of the bad years fall before ${firstTestYear}, under the minimum of ${m.minBadTrain} to learn from`;
  else if (badHeldOut < m.minBadHeldOut) shortfall = `only ${badHeldOut} of the bad years fall in ${firstTestYear} or later, under the minimum of ${m.minBadHeldOut} to test on`;
  return {
    districts: new Set(cases.map((k) => k.lgd)).size,
    cases: cases.length,
    years: years.length,
    firstYear: years[0] ?? null,
    lastYear: years[years.length - 1] ?? null,
    bad: bad.length,
    badYears: new Set(bad.map((k) => k.year)).size,
    firstTestYear,
    badBeforeFirstTest,
    badHeldOut,
    enough: shortfall === "",
    shortfall,
  };
}

const verdict = (mine: number, theirs: number): Verdict => (mine < theirs - EPS ? "better" : mine > theirs + EPS ? "worse" : "same");
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

// ---- Public API ----------------------------------------------------------------------------------

/**
 * Recommend a threshold and score the way it is chosen on years it did not see.
 * Every count under `candidates` comes from held-out years: the threshold applied to a year was
 * chosen from earlier years only, and the fixed thresholds it is compared with are scored on the
 * same years.
 */
export function tuneTrigger(input: TuningInput): TuningResult {
  const o = input.options ?? {};
  const minimums = {
    minTrainYears: Math.max(1, Math.round(o.minTrainYears ?? MIN_TRAIN_YEARS)),
    minBadYears: Math.max(0, o.minBadYears ?? MIN_BAD_YEARS),
    minBadTrain: Math.max(0, o.minBadTrain ?? MIN_BAD_TRAIN),
    minBadHeldOut: Math.max(0, o.minBadHeldOut ?? MIN_BAD_HELD_OUT),
  };
  const grid = o.grid ?? TUNING_GRID;
  const badPct = isNum(input.badPct) ? input.badPct : DEFAULT_TRIGGER_RULE.lossPct;
  const costRatio = isNum(input.costRatio) && input.costRatio > 0 ? input.costRatio : DEFAULT_COST_RATIO;
  const current = { thresholdPct: isNum(input.current?.thresholdPct) ? input.current.thresholdPct : DEFAULT_TRIGGER_RULE.thresholdPct, useRange: (input.current?.useRange === "low" ? "low" : "likely") as TriggerRange };
  const target = { lgd: input.target.lgd, name: input.target.name, state: input.target.state };

  const own = tuningCases(target.lgd, input.target.series);
  const districtRecord = summariseScope(own, badPct, minimums);

  let scope: TuningResult["scope"] = "district";
  let cases = own;
  let poolRecord: ScopeSummary | null = null;
  if (!districtRecord.enough && input.pool) {
    scope = "state_pool";
    const others = input.pool.filter((mbr) => mbr.lgd !== target.lgd).flatMap((mbr) => tuningCases(mbr.lgd, mbr.series));
    cases = [...own, ...others];
    poolRecord = summariseScope(cases, badPct, minimums);
  }
  const record = poolRecord ?? districtRecord;
  const needsPool = !districtRecord.enough && !input.pool;

  const badWords = `a yield change at or below ${signed(badPct)}`;
  const ownLine =
    districtRecord.cases === 0
      ? `${target.name} has no past forecast.`
      : `${target.name} has ${plural(districtRecord.years, "forecast year")} (${districtRecord.firstYear} to ${districtRecord.lastYear}), of which ${districtRecord.bad} ${districtRecord.bad === 1 ? "was a bad year" : "were bad years"}: ${badWords} (measured).`;
  const minimumLine = `The minimum to learn from is ${minimums.minBadYears} bad years, with at least ${minimums.minBadTrain} in the first ${minimums.minTrainYears} forecast years and at least ${minimums.minBadHeldOut} after them. These minimums are choices, not findings.`;
  const poolLine = poolRecord
    ? `That is too few (${districtRecord.shortfall}), so the threshold is learned from all ${plural(poolRecord.districts, "district")} of ${target.state} pooled: ${plural(poolRecord.cases, "district-year")}, of which ${poolRecord.bad} were bad, spread over ${plural(poolRecord.badYears, "calendar year")}.`
    : "";

  const base = {
    basis: "modelled" as const,
    version: TUNING_VERSION,
    scope,
    needsPool,
    target,
    badPct,
    costRatio,
    current,
    minimums,
    districtRecord,
    poolRecord,
  };

  if (!record.enough) {
    const where = poolRecord ? `${target.state} pooled (${plural(poolRecord.districts, "district")})` : target.name;
    const headline = needsPool
      ? `Not enough bad years in ${target.name} alone to recommend a threshold: ${districtRecord.shortfall}.`
      : `Not enough bad years to recommend a threshold. ${where}: ${record.shortfall}.`;
    const sentences = [ownLine];
    if (poolLine) sentences.push(poolLine);
    if (needsPool) sentences.push(`The other districts of ${target.state} are needed to go further.`);
    else sentences.push(poolRecord ? "Even the state pool is too thin, so no number is given. A less severe bad-year definition leaves more bad years to learn from." : "No number is given. A less severe bad-year definition leaves more bad years to learn from.");
    sentences.push(minimumLine);
    return {
      ...base,
      status: "not_enough",
      recommended: null,
      otherRange: null,
      splits: [],
      stability: null,
      heldOut: null,
      candidates: [],
      reference: null,
      againstCurrent: null,
      againstDefault: null,
      rangeVerdict: null,
      logistic: null,
      headline,
      sentences,
      notes: [minimumLine],
    };
  }

  // ---- Rolling origin: choose on the years before each test year, score on that year -------------
  const byYear = new Map<number, TuningCase[]>();
  for (const k of cases) {
    const list = byYear.get(k.year);
    if (list) list.push(k);
    else byYear.set(k.year, [k]);
  }
  const years = [...byYear.keys()].sort((a, b) => a - b);
  const tunedRange = current.useRange;
  const otherRange = otherOf(tunedRange);
  const defaultPct = DEFAULT_TRIGGER_RULE.thresholdPct;
  const defaultRange: TriggerRange = DEFAULT_TRIGGER_RULE.useRange ?? "likely";

  const ids: TuningCandidateId[] = ["current", "recommended", "default", "other_range", "logistic"];
  const pooled = Object.fromEntries(ids.map((id) => [id, zeroCounts()])) as Record<TuningCandidateId, TuningCounts>;
  const alone = Object.fromEntries(ids.map((id) => [id, zeroCounts()])) as Record<TuningCandidateId, TuningCounts>;
  const mark = (id: TuningCandidateId, k: TuningCase, fired: boolean) => {
    const bad = k.actual <= badPct;
    tally(pooled[id], fired, bad);
    if (k.lgd === target.lgd) tally(alone[id], fired, bad);
  };

  const splits: TuningSplit[] = [];
  const train: TuningCase[] = [];
  for (let i = 0; i < years.length; i++) {
    const test = byYear.get(years[i])!;
    if (i >= minimums.minTrainYears) {
      // `train` holds years[0..i-1] only: nothing from the test year or later has been added yet.
      const chosen = chooseThreshold(train, tunedRange, badPct, costRatio, grid);
      const chosenOther = chooseThreshold(train, otherRange, badPct, costRatio, grid);
      const model = o.noLogistic ? null : fitLogistic(train, badPct);
      const cut = fireProbability(costRatio);
      for (const k of test) {
        mark("recommended", k, fires(k, chosen.thresholdPct, tunedRange, badPct));
        mark("other_range", k, fires(k, chosenOther.thresholdPct, otherRange, badPct));
        mark("current", k, fires(k, current.thresholdPct, current.useRange, badPct));
        mark("default", k, fires(k, defaultPct, defaultRange, badPct));
        if (model) mark("logistic", k, model(k) >= cut);
      }
      splits.push({
        testYear: years[i],
        trainFrom: years[0],
        trainTo: years[i - 1],
        trainCases: train.length,
        trainBad: train.filter((k) => k.actual <= badPct).length,
        chosenPct: chosen.thresholdPct,
        otherRangeChosenPct: chosenOther.thresholdPct,
      });
    }
    for (const k of test) train.push(k);
  }

  const span = (xs: number[]): [number, number] => [Math.min(...xs), Math.max(...xs)];
  const chosenAll = splits.map((s) => s.chosenPct);
  const candidate = (id: TuningCandidateId, label: string, useRange: TriggerRange | null, thresholdPct: number | null, thresholdSpan: [number, number] | null): TuningCandidate => ({
    id, label, useRange, thresholdPct, thresholdSpan, heldOut: withCost(pooled[id], costRatio), district: withCost(alone[id], costRatio),
  });
  const candidates: TuningCandidate[] = [
    candidate("current", "Your threshold", current.useRange, current.thresholdPct, null),
    candidate("recommended", "Recommended: chosen on earlier years", tunedRange, null, span(chosenAll)),
    candidate("default", "Default", defaultRange, defaultPct, null),
    candidate("other_range", `Chosen the same way on ${rangeWords(otherRange)}`, otherRange, null, span(splits.map((s) => s.otherRangeChosenPct))),
  ];
  if (!o.noLogistic) candidates.push(candidate("logistic", "Logistic model of the chance of a bad year (comparison only)", null, null, null));
  const get = (id: TuningCandidateId) => candidates.find((c) => c.id === id)!;
  const rec = get("recommended"), mine = get("current"), dflt = get("default"), alt = get("other_range");

  const finalChoice = chooseThreshold(cases, tunedRange, badPct, costRatio, grid);
  const finalOther = chooseThreshold(cases, otherRange, badPct, costRatio, grid);
  const lo = Math.min(...chosenAll), hi = Math.max(...chosenAll);
  const stability = { min: lo, max: hi, median: median(chosenAll), distinct: new Set(chosenAll).size, spread: hi - lo, steady: hi - lo <= STEADY_SPREAD_PCT };
  const heldOut = {
    from: splits[0].testYear,
    to: splits[splits.length - 1].testYear,
    years: splits.length,
    cases: rec.heldOut.cases,
    bad: rec.heldOut.bad,
    districtCases: rec.district.cases,
    districtBad: rec.district.bad,
  };
  const reference = { neverFireCost: tuningCost(0, heldOut.bad, costRatio), alwaysFireCost: tuningCost(heldOut.cases - heldOut.bad, 0, costRatio) };
  const againstCurrent = verdict(rec.heldOut.cost, mine.heldOut.cost);
  const againstDefault = verdict(rec.heldOut.cost, dflt.heldOut.cost);
  const rangeVerdict = { tunedRange, otherRange, tunedCost: rec.heldOut.cost, otherCost: alt.heldOut.cost, otherIs: verdict(alt.heldOut.cost, rec.heldOut.cost) };
  const logisticRow = candidates.find((c) => c.id === "logistic");
  const logistic = logisticRow
    ? { cost: logisticRow.heldOut.cost, thresholdCost: rec.heldOut.cost, helps: logisticRow.heldOut.cost < rec.heldOut.cost * (1 - LOGISTIC_MIN_GAIN) - EPS }
    : null;

  // ---- Sentences -----------------------------------------------------------------------------------
  const unit = scope === "state_pool" ? "bad district-years" : "bad years";
  const first = splits[0];
  const headline = `Chosen on ${first.trainFrom}–${first.trainTo}, then tested on ${first.testYear}, and so on a year at a time to ${heldOut.to}, each time choosing on earlier years only: caught ${rec.heldOut.hits} of ${heldOut.bad} ${unit} with ${plural(rec.heldOut.falseFires, "false fire")} (modelled).`;
  const sentences: string[] = [ownLine];
  if (poolLine) sentences.push(poolLine);
  sentences.push(headline);
  if (scope === "state_pool") {
    sentences.push(
      heldOut.districtCases === 0
        ? `${target.name} has no forecast in ${heldOut.from}–${heldOut.to}, so there is no held-out result for it alone.`
        : heldOut.districtBad === 0
          ? `${target.name} alone had no bad year in ${heldOut.from}–${heldOut.to}, so there was nothing for the rule to catch there; it fired falsely ${rec.district.falseFires === 1 ? "once" : `${rec.district.falseFires} times`}.`
          : `In ${target.name} alone over ${heldOut.from}–${heldOut.to}: caught ${rec.district.hits} of ${plural(heldOut.districtBad, "bad year")} with ${plural(rec.district.falseFires, "false fire")}. ${heldOut.districtBad < minimums.minBadHeldOut ? "That is too few to judge the district on its own." : ""}`.trim()
    );
  }
  const cmp = (v: Verdict) => (v === "better" ? "lower than" : v === "worse" ? "higher than" : "the same as");
  sentences.push(
    `With one missed bad year counted as ${costWords(costRatio)} false fires (assumed), the held-out cost was ${costWords(rec.heldOut.cost)} for the recommended way of choosing: ${cmp(againstCurrent)} your threshold of ${signed(current.thresholdPct)} on ${rangeWords(current.useRange)} (${costWords(mine.heldOut.cost)}) and ${cmp(againstDefault)} the default of ${signed(defaultPct)} (${costWords(dflt.heldOut.cost)}).`
  );
  if (againstCurrent !== "better") sentences.push(againstCurrent === "same" ? "On held-out years the recommendation did no better than the threshold you have now." : "On held-out years the recommendation did worse than the threshold you have now. Keeping yours is the better-supported choice.");
  sentences.push(
    stability.spread === 0
      ? `The chosen threshold was ${signed(stability.min)} in every one of the ${plural(splits.length, "split")}: steady.`
      : `Across the ${plural(splits.length, "split")} the chosen threshold ranged from ${signed(stability.min)} to ${signed(stability.max)} (median ${signed(stability.median)}): ${stability.steady ? `steady, within ${STEADY_SPREAD_PCT} points` : `not steady, it moved by ${Number(stability.spread.toFixed(1))} points as years were added`}.`
  );
  sentences.push(
    `Recommended for the next season: pay when ${rangeWords(tunedRange)} is at or below ${signed(finalChoice.thresholdPct)}, chosen the same way on all of ${years[0]}–${years[years.length - 1]}${finalChoice.tiedFrom !== finalChoice.tiedTo ? ` (any threshold from ${signed(finalChoice.tiedFrom)} to ${signed(finalChoice.tiedTo)} scores the same on those years)` : ""}. This number has not itself been tested on a later year; the held-out figures test the way it is chosen.`
  );
  sentences.push(
    rangeVerdict.otherIs === "better"
      ? `Triggering on ${rangeWords(otherRange)} instead did better out of sample: held-out cost ${costWords(alt.heldOut.cost)} against ${costWords(rec.heldOut.cost)}, with a threshold of ${signed(finalOther.thresholdPct)} for the next season.`
      : `Triggering on ${rangeWords(otherRange)} instead did ${rangeVerdict.otherIs === "same" ? "no better" : "worse"} out of sample: held-out cost ${costWords(alt.heldOut.cost)} against ${costWords(rec.heldOut.cost)}.`
  );
  if (logistic) {
    sentences.push(
      logistic.helps
        ? `A logistic model of the chance of a bad year, using the forecast and both ends of its range, did better out of sample: held-out cost ${costWords(logistic.cost)} against ${costWords(logistic.thresholdCost)} over ${plural(heldOut.cases, scope === "state_pool" ? "held-out district-year" : "held-out year")}. It is shown for comparison only, because a trigger rule here is a single threshold.`
        : `A logistic model of the chance of a bad year, using the forecast and both ends of its range, did not measurably help out of sample: held-out cost ${costWords(logistic.cost)} against ${costWords(logistic.thresholdCost)} for the plain threshold.`
    );
  }
  const cheapestFixed = Math.min(reference.neverFireCost, reference.alwaysFireCost);
  if (rec.heldOut.cost >= cheapestFixed - EPS) {
    sentences.push(
      `For scale: over the same held-out years, ${reference.neverFireCost <= reference.alwaysFireCost ? "never paying" : "paying every year"} would have cost ${costWords(cheapestFixed)}, which is no more than the recommended rule. Under this cost ratio a rule that ignores the forecast did as well or better in those years.`
    );
  }

  const notes: string[] = [
    "Every count in the comparison comes from held-out years. The threshold applied to a year was chosen from earlier years only, and the fixed thresholds are scored on the same years.",
    `Cost = false fires + ${costWords(costRatio)} × misses. The ratio is your input (assumed), not a measured cost of a missed bad year.`,
    minimumLine,
    `${plural(heldOut.years, "held-out year")} is a short test. One year more or less can change which rule looks best.`,
  ];
  if (scope === "state_pool") notes.push("Districts of one state share the same monsoon, so pooled district-years are not independent: a bad season shows up in many districts at once. Splits are by calendar year for that reason, so no district's result for a year can inform the threshold tested on that year.");
  notes.push("Whether enough bad years exist is judged on the whole record, including the held-out years. That decides whether a number is shown at all; it does not enter the choice of threshold.");

  return {
    ...base,
    status: "recommended",
    recommended: { ...finalChoice, useRange: tunedRange, chosenFrom: years[0], chosenTo: years[years.length - 1] },
    otherRange: { ...finalOther, useRange: otherRange },
    splits,
    stability,
    heldOut,
    candidates,
    reference,
    againstCurrent,
    againstDefault,
    rangeVerdict,
    logistic,
    headline,
    sentences,
    notes,
  };
}
