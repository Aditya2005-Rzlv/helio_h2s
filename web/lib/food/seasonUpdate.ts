// HELIOS Food — mid-season satellite update.
//
// Given a district's forecast (yield change versus trend, %) and how green the district is this
// season against its own earlier years, returns the corrected forecast and its range, next to the
// uncorrected ones. The correction and both range widths come from data/food/season_update.json,
// written by heliosv2/ml/satellite-update/update.py, which also measured on later years whether
// the correction helped. This module only does the arithmetic and must stay in step with
// update_for() in that script; scripts/verify-food-seasonupdate.ts checks the two agree.
//
// District scales are the ones the calibrated yield range already uses (data/food/yield_range.json).
// HELIOS does not fetch this season's greenness: the anomaly is an input.
//
// Pure: no I/O beyond the bundled JSON, no randomness, no dates.

import artefactJson from "@/data/food/season_update.json";
import type { Basis } from "./types";
import { YIELD_RANGE, type YieldRangeArtefact } from "./yieldRange";

/** Error of the stored and the updated forecast on one set of held-out years. */
export interface SeasonUpdateError {
  n: number;
  baselineMae: number;
  updateMae: number;
  /** baselineMae − updateMae, percentage points. Positive means the update was closer. */
  gainPp: number;
  /** 90% interval for the gain when whole years are resampled. */
  gainCi90ByYear: [number, number];
  yearsBetter: number;
  years: number;
}

/** Range width and hit rate of the stored and the updated forecast on identical held-out rows. */
export interface SeasonUpdateRangeTest {
  n: number;
  years: [number, number];
  baseline: { inside: number; coverage: number; meanWidthPp: number };
  update: { inside: number; coverage: number; meanWidthPp: number };
  /** update − baseline mean width, percentage points. Negative means narrower. */
  widthChangePp: number;
  widthChangeCi90ByYear: [number, number];
  yearsNarrower: number;
}

export interface SeasonUpdateLevel {
  level: number;
  /** Calibrated score quantiles; each multiplies the district scale to give the half-width. */
  baselineQuantile: number;
  updateQuantile: number;
  heldOut: SeasonUpdateRangeTest;
}

export interface SeasonUpdateMonth {
  /** 1, 2 or 3: months into the kharif season. */
  month: number;
  /** Calendar month that has just ended. */
  name: string;
  /** One slope ("linear"), or the slope below normal then the slope above ("twoslope"); points of yield per point of anomaly. */
  coef: number[];
  fitRows: number;
  error: { all: SeasonUpdateError; selection: SeasonUpdateError; confirmation: SeasonUpdateError };
  levels: Record<string, SeasonUpdateLevel>;
}

export interface SeasonUpdateArtefact {
  builtAt: string;
  target: string;
  signal: { name: string; product: string; anomaly: string; district: string; ndviYears: [number, number]; clipPct: number };
  season: string;
  feature: "latest" | "todate";
  shape: "linear" | "twoslope";
  ridgeAlpha: number;
  forecastYears: [number, number];
  correctedYears: [number, number];
  selectionYears: [number, number];
  confirmationYears: [number, number];
  rangeYears: [number, number];
  rows: number;
  districts: number;
  minChangePct: number;
  maxChangePct: number;
  scaleSource: string;
  /** Copied from yield_range.json at build time, to detect the two files drifting apart. */
  pooledScale: number;
  scalesBuiltAt: string;
  months: Record<string, SeasonUpdateMonth>;
  /** District code → mean NDVI for June, July, August over ndviYears (null where unusable). */
  normals: Record<string, (number | null)[]>;
  sources: { name: string; url: string; terms: string; record: string }[];
  caveats: string[];
}

export const SEASON_UPDATE: SeasonUpdateArtefact = artefactJson as unknown as SeasonUpdateArtefact;

/** Months the artefact holds a correction for, ascending. */
export function seasonUpdateMonths(artefact: SeasonUpdateArtefact = SEASON_UPDATE): SeasonUpdateMonth[] {
  return Object.values(artefact?.months ?? {}).sort((a, b) => a.month - b.month);
}

/** Range levels calibrated for a month, ascending. */
export function seasonUpdateLevels(month: number, artefact: SeasonUpdateArtefact = SEASON_UPDATE): number[] {
  return Object.values(artefact?.months?.[String(month)]?.levels ?? {}).map((l) => l.level).sort((a, b) => a - b);
}

export interface SeasonUpdateInput {
  /** Local Government Directory code of the district. */
  lgd: number;
  /** The forecast before the update: likely yield change versus trend (%). */
  baselinePct: number | null | undefined;
  /** 1, 2 or 3: months into the kharif season. */
  month: number;
  /** Greenness anomaly (%), as defined in artefact.signal.anomaly. Zero means a normal season so far. */
  anomalyPct: number | null | undefined;
  /** Target share of outcomes inside the range, one of seasonUpdateLevels(month). */
  level: number;
  /** Edible foodgrain grown in the latest year (tonnes). When given, the updated forecast is also returned in tonnes. */
  prodT?: number | null;
}

export type SeasonVerdict = "improved" | "no_measurable_gain" | "worse";

export interface SeasonUpdateResult {
  ok: true;
  month: number;
  monthName: string;
  level: number;
  /** The anomaly after clipping to the range the correction was fitted on. */
  anomalyUsedPct: number;
  clipped: boolean;
  baselinePct: number;
  /** updatedPct − baselinePct. Exactly zero for a zero anomaly. */
  correctionPp: number;
  updatedPct: number;
  /** Range around the forecast before and after, both calibrated on the same back-test rows. */
  before: { lowPct: number; highPct: number };
  after: { lowPct: number; highPct: number };
  /** Half-width after minus half-width before, percentage points, ignoring the −100% floor. Negative means narrower. */
  halfWidthChangePp: number;
  /** Updated forecast in tonnes, never negative. Null when prodT was not given. */
  updatedT: number | null;
  /** Where the width came from: the district's own past swing, or the pooled figure. */
  scaleSource: "district" | "pooled";
  /** Whether the correction beat the stored forecast on the confirmation years. */
  verdict: SeasonVerdict;
  /** What each part rests on. */
  basis: { baseline: Basis; anomaly: Basis; updated: Basis; range: Basis; verdict: Basis };
}

export type SeasonUpdateRefusal = {
  ok: false;
  reason: "no_forecast" | "no_anomaly" | "unknown_month" | "unknown_level" | "no_calibration" | "missing_input";
  message: string;
};

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const refuse = (reason: SeasonUpdateRefusal["reason"], message: string): SeasonUpdateRefusal => ({ ok: false, reason, message });
const clamp = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi);

/**
 * Whether the update beat the stored forecast on the years that played no part in choosing it.
 * "improved" and "worse" need the year-block interval to exclude zero; otherwise there is no
 * measurable difference.
 */
export function seasonVerdict(month: number, artefact: SeasonUpdateArtefact = SEASON_UPDATE): SeasonVerdict | null {
  const c = artefact?.months?.[String(month)]?.error?.confirmation;
  if (!c || !Array.isArray(c.gainCi90ByYear) || !isNum(c.gainCi90ByYear[0]) || !isNum(c.gainCi90ByYear[1])) return null;
  if (c.gainCi90ByYear[0] > 0) return "improved";
  if (c.gainCi90ByYear[1] < 0) return "worse";
  return "no_measurable_gain";
}

/** Yield correction (percentage points) for an anomaly already clipped to the fitted range. */
function correction(coef: number[], a: number): number {
  if (coef.length === 1) return coef[0] * a;
  return coef[0] * Math.min(a, 0) + coef[1] * Math.max(a, 0);
}

/**
 * The forecast and range after a mid-season greenness reading. Refuses, with a reason, rather than
 * guess when the forecast, the anomaly, the month, the level or the calibration is missing.
 */
export function seasonUpdate(
  input: SeasonUpdateInput,
  artefact: SeasonUpdateArtefact = SEASON_UPDATE,
  scales: Pick<YieldRangeArtefact, "scales" | "pooledScale"> = YIELD_RANGE,
): SeasonUpdateResult | SeasonUpdateRefusal {
  if (!input || !isNum(input.baselinePct)) return refuse("no_forecast", "This district has no forecast, so there is nothing to update.");
  if (!isNum(input.lgd)) return refuse("missing_input", "The district code is missing.");
  if (!isNum(input.anomalyPct)) return refuse("no_anomaly", "Enter this season's greenness anomaly. HELIOS does not fetch it.");
  if (!artefact || !artefact.months || !artefact.signal || !isNum(artefact.signal.clipPct) || !isNum(artefact.minChangePct) || !isNum(artefact.maxChangePct)) {
    return refuse("no_calibration", "The season-update file is missing or incomplete.");
  }
  const m = Object.values(artefact.months).find((x) => x.month === input.month);
  if (!m) return refuse("unknown_month", `No update was fitted for month ${String(input.month)}. Available: ${seasonUpdateMonths(artefact).map((x) => x.month).join(", ")}.`);
  const wanted = artefact.shape === "linear" ? 1 : artefact.shape === "twoslope" ? 2 : -1;
  if (!Array.isArray(m.coef) || m.coef.length !== wanted || !m.coef.every(isNum)) return refuse("no_calibration", "The correction for this month is missing or has the wrong form.");
  const lv = Object.values(m.levels ?? {}).find((l) => isNum(l.level) && Math.abs(l.level - input.level) < 1e-9);
  if (!lv) return refuse("unknown_level", `No range was calibrated for ${String(input.level)}. Available: ${seasonUpdateLevels(input.month, artefact).join(", ")}.`);
  if (!isNum(lv.baselineQuantile) || !isNum(lv.updateQuantile) || lv.baselineQuantile < 0 || lv.updateQuantile < 0) return refuse("no_calibration", "The calibrated width is missing for this level.");
  const own = scales?.scales?.[String(input.lgd)];
  const scale = isNum(own) ? own : scales?.pooledScale;
  if (!isNum(scale) || scale <= 0) return refuse("no_calibration", "The district scale is missing from the calibration file.");

  const clip = artefact.signal.clipPct;
  const a = clamp(input.anomalyPct, -clip, clip);
  const baseline = input.baselinePct;
  const updated = clamp(baseline + correction(m.coef, a), artefact.minChangePct, artefact.maxChangePct);
  const verdict = seasonVerdict(m.month, artefact);
  if (!verdict) return refuse("no_calibration", "The back-test result for this month is missing.");

  return {
    ok: true,
    month: m.month,
    monthName: m.name,
    level: lv.level,
    anomalyUsedPct: a,
    clipped: a !== input.anomalyPct,
    baselinePct: baseline,
    correctionPp: updated - baseline,
    updatedPct: updated,
    before: { lowPct: Math.max(baseline - lv.baselineQuantile * scale, artefact.minChangePct), highPct: baseline + lv.baselineQuantile * scale },
    after: { lowPct: Math.max(updated - lv.updateQuantile * scale, artefact.minChangePct), highPct: updated + lv.updateQuantile * scale },
    halfWidthChangePp: (lv.updateQuantile - lv.baselineQuantile) * scale,
    updatedT: isNum(input.prodT) && input.prodT >= 0 ? Math.max(0, input.prodT * (1 + updated / 100)) : null,
    scaleSource: isNum(own) ? "district" : "pooled",
    verdict,
    basis: { baseline: "modelled", anomaly: "assumed", updated: "modelled", range: "modelled", verdict: "measured" },
  };
}

/**
 * The greenness anomaly (%) for an NDVI reading, against the district's mean for that month over
 * artefact.signal.ndviYears. Null when the district or month has no mean, or the reading is not an NDVI.
 */
export function anomalyFromNdvi(lgd: number, month: number, ndvi: number, artefact: SeasonUpdateArtefact = SEASON_UPDATE): number | null {
  const normal = artefact?.normals?.[String(lgd)]?.[month - 1];
  if (!isNum(normal) || normal <= 0 || !isNum(ndvi) || ndvi < 0 || ndvi > 1 || !Number.isInteger(month)) return null;
  return (100 * (ndvi - normal)) / normal;
}

export interface SeasonStatement {
  /** Plain-English sentence carrying the measured figures. */
  text: string;
  basis: Basis;
}

const count = (n: number) => n.toLocaleString("en-IN");
const pp = (x: number, d = 2) => `${Math.abs(x).toFixed(d)} points`;

/**
 * What the back-test measured for a month: the error of the stored and the updated forecast on the
 * years that played no part in choosing the correction. Null when the month was not fitted.
 */
export function gainStatement(month: number, artefact: SeasonUpdateArtefact = SEASON_UPDATE): (SeasonStatement & { verdict: SeasonVerdict }) | null {
  const m = artefact?.months?.[String(month)];
  const verdict = seasonVerdict(month, artefact);
  const c = m?.error?.confirmation;
  if (!m || !c || !verdict || !(c.n > 0)) return null;
  const [from, to] = artefact.confirmationYears;
  const head = `Tested on ${count(c.n)} district forecasts from ${from} to ${to}, years the correction had not seen: with greenness to the end of ${m.name}, the average miss was ${c.updateMae.toFixed(2)} points against ${c.baselineMae.toFixed(2)} without it.`;
  const tail =
    verdict === "improved" ? ` That is ${pp(c.gainPp)} closer, and closer in ${c.yearsBetter} of ${c.years} years.`
    : verdict === "worse" ? ` That is ${pp(c.gainPp)} further off; the update was closer in only ${c.yearsBetter} of ${c.years} years.`
    : ` The difference of ${pp(c.gainPp)} is too small to tell from chance (closer in ${c.yearsBetter} of ${c.years} years), so greenness did not measurably improve the forecast.`;
  return { text: head + tail, basis: "measured", verdict };
}

/**
 * What the back-test measured for the range at a level: mean width and hit rate before and after.
 * Null when the month or level was not calibrated.
 */
export function rangeStatement(month: number, level: number, artefact: SeasonUpdateArtefact = SEASON_UPDATE): (SeasonStatement & { narrower: boolean | null }) | null {
  const lv = Object.values(artefact?.months?.[String(month)]?.levels ?? {}).find((l) => Math.abs(l.level - level) < 1e-9);
  const h = lv?.heldOut;
  if (!h || !(h.n > 0)) return null;
  const [lo, hi] = h.widthChangeCi90ByYear;
  const narrower = hi < 0 ? true : lo > 0 ? false : null;
  const share = (x: number) => `${Math.round(x * 100)}%`;
  const text =
    `On ${count(h.n)} forecasts from ${h.years[0]} to ${h.years[1]}, the range was ${h.update.meanWidthPp.toFixed(1)} points wide on average with the update and ${h.baseline.meanWidthPp.toFixed(1)} without, ` +
    `and held the real harvest ${share(h.update.coverage)} and ${share(h.baseline.coverage)} of the time (the aim is ${share(level)}). ` +
    (narrower === true ? `The range tightened by ${pp(h.widthChangePp)}.` : narrower === false ? `The range did not tighten: it was ${pp(h.widthChangePp)} wider.` : "The range did not measurably tighten.");
  return { text, basis: "measured", narrower };
}
