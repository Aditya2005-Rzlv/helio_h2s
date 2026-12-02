// HELIOS Food — calibrated yield ranges.
//
// Turns a district's point forecast (yield change versus trend, %) into a low-high range whose hit
// rate was measured on years the calibration had not seen. The numbers come from
// data/food/yield_range.json, written by heliosv2/ml/yield-range/calibrate.py (split conformal
// prediction on the stored forward test). This module only does the arithmetic and must stay in
// step with range_for() in that script; scripts/verify-food-yieldrange.ts checks the two agree.
//
// Pure: no I/O beyond the bundled JSON, no randomness, no dates.

import artefactJson from "@/data/food/yield_range.json";
import type { Basis } from "./types";

export type YieldRangeMethod = "global" | "district" | "state" | "band";

/** Hit count for a set of held-out district-years. */
export interface CoverageCount {
  n: number;
  inside: number;
  /** inside / n, or null when n is 0. */
  coverage: number | null;
  /** Mean high-minus-low width in percentage points, or null when n is 0. */
  meanWidthPp: number | null;
}

export interface YieldRangeLevel {
  /** Target share of outcomes inside the range (0–1). */
  level: number;
  /** Calibrated score quantile: multiplies the district scale ("district"), or is a width in points. */
  quantile: number;
  /** Per-state quantile, "state" method only. */
  quantileByState?: Record<string, number>;
  /** Every held-out year, each calibrated on earlier years only. */
  heldOut: CoverageCount & { coverageCi90ByYear: [number, number] };
  /** The years the method was chosen on. */
  selection: CoverageCount;
  /** Later years that played no part in choosing the method. The figure to quote. */
  confirmation: CoverageCount;
  byRain: Record<"drought" | "notDrought" | "rainUnknown", CoverageCount>;
  byPhase: Record<string, CoverageCount>;
  byState: Record<string, CoverageCount>;
  byYear: Record<string, CoverageCount>;
}

export interface YieldRangeArtefact {
  builtAt: string;
  method: YieldRangeMethod;
  window: string;
  target: string;
  calibrationYears: [number, number];
  calibrationRows: number;
  heldOutYears: [number, number];
  selectionYears: [number, number];
  confirmationYears: [number, number];
  /** Floor for the low end: a harvest cannot fall by more than all of it. */
  minChangePct: number;
  /** Main-season rain at or below this (% against normal) counts as a drought year in the breakdown. */
  droughtRainPct: number;
  /** Scale used for a district with no history of its own. */
  pooledScale: number;
  /** District code → past swing around trend, in percentage points ("district" method). */
  scales: Record<string, number>;
  levels: Record<string, YieldRangeLevel>;
  /** The range the district file already carries (p10–p90), scored on the same held-out years. */
  shippedRange: CoverageCount & { level: number; confirmation: CoverageCount; byRain: Record<string, CoverageCount> };
  caveats: string[];
}

export const YIELD_RANGE: YieldRangeArtefact = artefactJson as unknown as YieldRangeArtefact;

/** Levels the artefact was calibrated for, ascending. */
export function yieldRangeLevels(artefact: YieldRangeArtefact = YIELD_RANGE): number[] {
  return Object.values(artefact.levels).map((l) => l.level).sort((a, b) => a - b);
}

export interface YieldRangeInput {
  /** Local Government Directory code of the district. */
  lgd: number;
  /** Likely yield change versus trend (%). */
  likelyPct: number | null | undefined;
  /** Target share of outcomes inside the range, one of yieldRangeLevels(). */
  level: number;
  /** State name, needed by the "state" method. */
  state?: string | null;
  /** Ends of the district file's own range, needed by the "band" method. */
  p10?: number | null;
  p90?: number | null;
  /** Edible foodgrain grown in the latest year (tonnes). When given, the range is also returned in tonnes. */
  prodT?: number | null;
}

export interface YieldRange {
  ok: true;
  level: number;
  /** Yield change versus trend (%). lowPct is never below −100. */
  lowPct: number;
  likelyPct: number;
  highPct: number;
  /** Expected harvest in tonnes, never negative. Null when prodT was not given. */
  tonnes: { low: number; likely: number; high: number } | null;
  /** Where the width came from: the district's own past swing, or the pooled figure for a district without history. */
  scaleSource: "district" | "pooled" | "none";
  /** The low end was raised to the −100% floor. */
  floored: boolean;
  basis: Basis;
}

export type YieldRangeRefusal = { ok: false; reason: "no_forecast" | "unknown_level" | "unknown_method" | "no_calibration" | "missing_input"; message: string };

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const refuse = (reason: YieldRangeRefusal["reason"], message: string): YieldRangeRefusal => ({ ok: false, reason, message });
const levelEntry = (artefact: YieldRangeArtefact, level: number): YieldRangeLevel | null =>
  Object.values(artefact.levels ?? {}).find((l) => isNum(l.level) && Math.abs(l.level - level) < 1e-9) ?? null;

/**
 * The calibrated range for one district forecast. Refuses, with a reason, rather than guess when
 * the forecast, the level or the calibration is missing.
 */
export function yieldRange(input: YieldRangeInput, artefact: YieldRangeArtefact = YIELD_RANGE): YieldRange | YieldRangeRefusal {
  if (!input || !isNum(input.likelyPct)) return refuse("no_forecast", "This district has no forecast, so no range can be drawn.");
  if (!isNum(input.lgd)) return refuse("missing_input", "The district code is missing.");
  if (!artefact || !artefact.levels || !isNum(artefact.minChangePct)) return refuse("no_calibration", "The calibration file is missing or incomplete.");
  const entry = levelEntry(artefact, input.level);
  if (!entry) return refuse("unknown_level", `No range was calibrated for ${String(input.level)}. Available: ${yieldRangeLevels(artefact).join(", ")}.`);
  if (!isNum(entry.quantile) || entry.quantile < 0) return refuse("no_calibration", "The calibrated width is missing for this level.");

  const p50 = input.likelyPct;
  let lo: number, hi: number;
  let scaleSource: YieldRange["scaleSource"] = "none";
  if (artefact.method === "district") {
    const own = artefact.scales?.[String(input.lgd)];
    const scale = isNum(own) ? own : artefact.pooledScale;
    if (!isNum(scale) || scale <= 0) return refuse("no_calibration", "The district scale is missing from the calibration file.");
    scaleSource = isNum(own) ? "district" : "pooled";
    lo = p50 - entry.quantile * scale;
    hi = p50 + entry.quantile * scale;
  } else if (artefact.method === "band") {
    if (!isNum(input.p10) || !isNum(input.p90)) return refuse("missing_input", "This method needs the forecast's own low and high ends.");
    lo = input.p10 - entry.quantile;
    hi = input.p90 + entry.quantile;
  } else if (artefact.method === "state") {
    const own = input.state ? entry.quantileByState?.[input.state] : undefined;
    const q = isNum(own) ? own : entry.quantile;
    lo = p50 - q;
    hi = p50 + q;
  } else if (artefact.method === "global") {
    lo = p50 - entry.quantile;
    hi = p50 + entry.quantile;
  } else {
    return refuse("unknown_method", `The calibration file names a method this code does not know: ${String(artefact.method)}.`);
  }
  const floored = lo < artefact.minChangePct;
  lo = Math.max(lo, artefact.minChangePct);

  let tonnes: YieldRange["tonnes"] = null;
  if (isNum(input.prodT) && input.prodT >= 0) {
    const t = (c: number) => Math.max(0, input.prodT! * (1 + c / 100));
    tonnes = { low: t(lo), likely: t(p50), high: t(hi) };
  }
  return { ok: true, level: entry.level, lowPct: lo, likelyPct: p50, highPct: hi, tonnes, scaleSource, floored, basis: "modelled" };
}

export interface CoverageStatement {
  /** Plain-English sentence with the measured count. */
  text: string;
  inside: number;
  total: number;
  /** Target share (0–1) and measured share (0–1). */
  target: number;
  measured: number;
  years: [number, number];
  basis: Basis;
}

const count = (n: number) => n.toLocaleString("en-IN");
const share = (x: number) => `${Math.round(x * 100)}%`;

/**
 * The measured hit rate for a level, on the years that played no part in choosing the method.
 * Null when the level was not calibrated or nothing was held out.
 */
export function coverageStatement(level: number, artefact: YieldRangeArtefact = YIELD_RANGE): CoverageStatement | null {
  const entry = artefact?.levels ? levelEntry(artefact, level) : null;
  const c = entry?.confirmation;
  if (!entry || !c || !(c.n > 0) || !isNum(c.inside)) return null;
  const [from, to] = artefact.confirmationYears;
  const measured = c.inside / c.n;
  return {
    text: `In back-testing on years the method had not seen (${from} to ${to}), ranges like this contained the real harvest ${count(c.inside)} of ${count(c.n)} times (${share(measured)}; the aim is ${share(entry.level)}).`,
    inside: c.inside, total: c.n, target: entry.level, measured, years: [from, to], basis: "measured",
  };
}

/** Fewest held-out district-years before a subgroup's hit rate is worth stating. */
export const MIN_GROUP_ROWS = 100;

/**
 * The same count for one state, over every held-out year. Null when the state has too few
 * held-out district-years to say anything.
 */
export function stateCoverageStatement(state: string | null | undefined, level: number, artefact: YieldRangeArtefact = YIELD_RANGE): CoverageStatement | null {
  const entry = artefact?.levels ? levelEntry(artefact, level) : null;
  const c = state && entry ? entry.byState?.[state] : undefined;
  if (!entry || !c || c.n < MIN_GROUP_ROWS) return null;
  const [from, to] = artefact.heldOutYears;
  const measured = c.inside / c.n;
  return {
    text: `In ${state} alone (${from} to ${to}): ${count(c.inside)} of ${count(c.n)} (${share(measured)}).`,
    inside: c.inside, total: c.n, target: entry.level, measured, years: [from, to], basis: "measured",
  };
}

/** Hit rate in drought years against the rest, over every held-out year. */
export function droughtCoverageStatement(level: number, artefact: YieldRangeArtefact = YIELD_RANGE): CoverageStatement | null {
  const entry = artefact?.levels ? levelEntry(artefact, level) : null;
  const d = entry?.byRain?.drought, o = entry?.byRain?.notDrought;
  if (!entry || !d || !o || d.n < MIN_GROUP_ROWS || o.n < MIN_GROUP_ROWS) return null;
  const [from, to] = artefact.heldOutYears;
  const measured = d.inside / d.n;
  return {
    text: `Where the main-season rain fell ${Math.abs(artefact.droughtRainPct)}% or more short (${from} to ${to}): ${count(d.inside)} of ${count(d.n)} (${share(measured)}), against ${share(o.inside / o.n)} elsewhere.`,
    inside: d.inside, total: d.n, target: entry.level, measured, years: [from, to], basis: "measured",
  };
}

/** "8 in 10" for 0.8, "9 in 10" for 0.9, "1 in 2" for 0.5; otherwise a percentage. */
export function levelWords(level: number): string {
  if (Math.abs(level - 0.5) < 1e-9) return "1 in 2";
  const tenths = level * 10;
  return Math.abs(tenths - Math.round(tenths)) < 1e-9 ? `${Math.round(tenths)} in 10` : share(level);
}
