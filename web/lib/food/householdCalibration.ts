// HELIOS Food — household parameters checked against published surveys.
//
// lib/food/params.ts declares every household parameter as an assumption. This module reads
// data/food/household_calibration.json, written by heliosv2/ml/household-calibration/calibrate.py
// from published survey tables, and returns the parameter set for a State: the State's own survey
// value where the survey gives one, the national value where it does not, and the assumed value
// from params.ts wherever the file has nothing usable. A missing, damaged or out-of-range entry
// never reaches the caller: it falls back.
//
// Pure: no I/O beyond the bundled JSON, no randomness, no dates. It does not change the engine;
// HOUSEHOLD_CALIBRATION_IN_ENGINE records whether lib/food/engine.ts has been pointed at it.

import artefactJson from "@/data/food/household_calibration.json";
import { FOOD_PARAMS, GROUP_IDS, type GroupId, type Rung } from "./params";
import type { Basis } from "./types";

/**
 * Whether lib/food/engine.ts reads its household parameters through householdParams().
 * Set to true in the same change that rewires the engine; scripts/verify-food-calibration.ts
 * fails if this flag and the engine's behaviour disagree.
 */
export const HOUSEHOLD_CALIBRATION_IN_ENGINE = false;

export type LadderRung = Exclude<Rung, "none">;
const LADDER: LadderRung[] = ["cheaper_staples", "rations", "borrow_sell", "cut_meals", "migrate"];

/** The household parameters the engine reads, in one flat set. */
export interface HouseholdParamSet {
  householdSize: number;
  farmShareOfRural: number;
  smallMarginalFallback: number;
  underweightFallbackPct: number;
  ownFoodShare: Record<GroupId, number>;
  incomeFallPerYieldFall: Record<GroupId, number>;
  rationUptake: Record<GroupId, number>;
  stapleShareOfFoodBudget: Record<GroupId, number>;
  cushion: Record<GroupId, number>;
  monthlyFoodBudgetInr: Record<GroupId, number>;
  thresholds: Record<LadderRung, number>;
}
export type HouseholdParamKey = keyof HouseholdParamSet;

/** Where a value in the returned set came from. */
export type ParamOrigin = "state" | "national" | "assumed";

export interface ResolvedHouseholdParams {
  values: HouseholdParamSet;
  origin: Record<HouseholdParamKey, ParamOrigin>;
  /** The State the lookup was made for, as given. */
  state: string | null;
}

export interface SourceRef {
  source: string;
  title: string;
  publisher: string;
  table: string;
  page: string;
  period: string;
  url: string;
}

export type CalibrationStatus = "calibrated" | "checked" | "assumed";
type Value = number | Record<string, number>;

export interface CalibrationParameter {
  /** Path of the parameter in FOOD_PARAMS, for example "groups.rationUptake". */
  id: string;
  label: string;
  unit: string;
  /** calibrated: a survey value is offered. checked: compared with a survey and kept. assumed: no counterpart. */
  status: CalibrationStatus;
  /** Label of the calibrated value: measured (read from a survey table) or modelled (built from one by a stated rule). */
  basis: Basis;
  /** Whether the calibrated value is recommended for the engine. */
  engineUse: boolean;
  assumed: Value;
  calibrated: Value | null;
  byState: Record<string, Value> | null;
  survey: { label: string; value: number | null }[];
  gap: number | Record<string, number> | null;
  note: string;
  sources: SourceRef[];
  scope: string;
  date: string;
}

export interface ThresholdFitSide {
  fittedThreshold: number;
  atGridEdge: boolean;
  train: { points: number; maePp: number; rho: number | null };
  heldOut: { points: number; maePp: number; rho: number | null; baselineMaePp: number; meanModelledPct: number; meanObservedPct: number };
  atAssumedThreshold: { threshold: number; meanModelledPct: number; meanObservedPct: number };
  passes: boolean;
}

export interface HouseholdCalibrationArtefact {
  builtAt: string;
  engineParamsVersion: string;
  groups: string[];
  states: string[];
  parameters: CalibrationParameter[];
  thresholdFit: {
    target: string;
    model: string;
    indirect: string;
    shockYear: number;
    districtsUsed: number;
    split: { rule: string; train: string[]; heldOut: string[] };
    adoptionRule: string;
    withCalibratedParameters: ThresholdFitSide & { points: { state: string; sector: string; heldOut: boolean; districts: number; observedPct: number; modelledPct: number; modelledAtAssumedPct: number }[] };
    withAssumedParameters: ThresholdFitSide;
    adopted: boolean;
  };
  sources: Record<string, { title: string; publisher: string; url: string; period: string }>;
  caveats: string[];
}

export const HOUSEHOLD_CALIBRATION: HouseholdCalibrationArtefact = artefactJson as unknown as HouseholdCalibrationArtefact;

// ---- The assumed set -----------------------------------------------------------------------------

/** The values lib/food/params.ts declares, copied so callers can change them freely. */
export function assumedHouseholdParams(): HouseholdParamSet {
  const P = FOOD_PARAMS;
  return {
    householdSize: P.household.size.value,
    farmShareOfRural: P.population.farmShareOfRural.value,
    smallMarginalFallback: P.population.smallMarginalFallback.value,
    underweightFallbackPct: P.children.underweightFallbackPct.value,
    ownFoodShare: { ...P.groups.ownFoodShare.value },
    incomeFallPerYieldFall: { ...P.groups.incomeFallPerYieldFall.value },
    rationUptake: { ...P.groups.rationUptake.value },
    stapleShareOfFoodBudget: { ...P.groups.stapleShareOfFoodBudget.value },
    cushion: { ...P.groups.cushion.value },
    monthlyFoodBudgetInr: { ...P.groups.monthlyFoodBudgetInr.value },
    thresholds: { ...P.ladder.thresholds.value },
  };
}

// ---- Reading the file safely ---------------------------------------------------------------------

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const between = (lo: number, hi: number) => (x: unknown): x is number => isNum(x) && x >= lo && x <= hi;

function groupRecord(ok: (x: unknown) => boolean) {
  return (v: unknown): v is Record<GroupId, number> => !!v && typeof v === "object" && GROUP_IDS.every((g) => ok((v as Record<string, unknown>)[g]));
}

function ladder(v: unknown): v is Record<LadderRung, number> {
  if (!v || typeof v !== "object") return false;
  const xs = LADDER.map((r) => (v as Record<string, unknown>)[r]);
  return xs.every((x) => isNum(x) && x > 0 && x <= 5) && xs.every((x, i) => i === 0 || (x as number) > (xs[i - 1] as number));
}

/** Parameter id in the file → key in the set, and what counts as a usable value. */
export const CALIBRATION_BOUNDS: { id: string; key: HouseholdParamKey; ok: (v: unknown) => boolean; range: string }[] = [
  { id: "household.size", key: "householdSize", ok: between(1, 12), range: "1 to 12 people" },
  { id: "population.farmShareOfRural", key: "farmShareOfRural", ok: between(0, 1), range: "0 to 1" },
  { id: "population.smallMarginalFallback", key: "smallMarginalFallback", ok: between(0, 1), range: "0 to 1" },
  { id: "children.underweightFallbackPct", key: "underweightFallbackPct", ok: between(0, 100), range: "0 to 100 percent" },
  { id: "groups.ownFoodShare", key: "ownFoodShare", ok: groupRecord(between(0, 1)), range: "0 to 1 for every group" },
  { id: "groups.incomeFallPerYieldFall", key: "incomeFallPerYieldFall", ok: groupRecord(between(0, 1.5)), range: "0 to 1.5 for every group" },
  { id: "groups.rationUptake", key: "rationUptake", ok: groupRecord(between(0, 1)), range: "0 to 1 for every group" },
  { id: "groups.stapleShareOfFoodBudget", key: "stapleShareOfFoodBudget", ok: groupRecord(between(0.02, 0.8)), range: "0.02 to 0.8 for every group" },
  { id: "groups.cushion", key: "cushion", ok: groupRecord(between(0, 1)), range: "0 to 1 for every group" },
  { id: "groups.monthlyFoodBudgetInr", key: "monthlyFoodBudgetInr", ok: groupRecord(between(500, 100000)), range: "INR 500 to 100,000 for every group" },
  { id: "ladder.thresholds", key: "thresholds", ok: ladder, range: "positive and rising up the ladder" },
];

export interface HouseholdParamOptions {
  /** "recommended" (default) applies only the parameters marked for the engine; "all" applies every calibrated one. */
  include?: "recommended" | "all";
  /** The calibration file to read. Defaults to the bundled one. */
  artefact?: HouseholdCalibrationArtefact | null;
}

function parameterList(artefact: HouseholdCalibrationArtefact | null | undefined): CalibrationParameter[] {
  return artefact && Array.isArray(artefact.parameters) ? artefact.parameters.filter((p) => p && typeof p.id === "string") : [];
}

/**
 * The household parameter set for a State. Each value is the State's survey figure, else the
 * national one, else the assumed value from params.ts; `origin` says which.
 */
export function householdParams(state?: string | null, options: HouseholdParamOptions = {}): ResolvedHouseholdParams {
  const artefact = options.artefact === undefined ? HOUSEHOLD_CALIBRATION : options.artefact;
  const all = options.include === "all";
  const values = assumedHouseholdParams();
  const origin = Object.fromEntries(CALIBRATION_BOUNDS.map((b) => [b.key, "assumed"])) as Record<HouseholdParamKey, ParamOrigin>;
  const byId = new Map(parameterList(artefact).map((p) => [p.id, p]));
  const set = <K extends HouseholdParamKey>(key: K, v: unknown) => {
    values[key] = (v && typeof v === "object" ? { ...(v as object) } : v) as HouseholdParamSet[K];
  };
  for (const b of CALIBRATION_BOUNDS) {
    const p = byId.get(b.id);
    if (!p || p.status !== "calibrated" || !(all || p.engineUse === true)) continue;
    const own = state && p.byState && typeof p.byState === "object" ? p.byState[state] : undefined;
    if (own !== undefined && b.ok(own)) {
      set(b.key, own);
      origin[b.key] = "state";
    } else if (b.ok(p.calibrated)) {
      set(b.key, p.calibrated);
      origin[b.key] = "national";
    }
  }
  return { values, origin, state: state ?? null };
}

// ---- Rows for the "Data and assumptions" table -----------------------------------------------------

export const GROUP_SHORT: Record<GroupId, string> = {
  small_farm: "small farm",
  large_farm: "larger farm",
  rural_labour: "rural labour",
  urban_poor: "urban poor",
  urban_other: "other urban",
};

export interface CalibrationRow {
  id: string;
  label: string;
  unit: string;
  status: CalibrationStatus;
  /** Lines to show for the assumed value (one per group for group tables). */
  assumed: string[];
  /** Lines to show for what the survey says; empty when there is no counterpart. */
  survey: string[];
  /** Label for the survey column: measured, modelled, or assumed when nothing was found. */
  basis: Basis;
  /** Calibrated value for the chosen State (or national), as lines; empty when none is offered. */
  calibrated: string[];
  /** Whether the calibrated lines are the State's own figures. */
  calibratedFor: ParamOrigin;
  /** Source lines: publisher's report, table, page, survey period. */
  sources: string[];
  note: string;
  /** Recommended for the engine by the calibration. */
  recommended: boolean;
  /** True only when the engine reads this parameter from the calibration today. */
  usedByEngine: boolean;
}

const fmtNum = (x: number) => (Math.abs(x) >= 100 ? Math.round(x).toLocaleString("en-IN") : String(Math.round(x * 1000) / 1000));

function lines(v: Value | null | undefined): string[] {
  if (v === null || v === undefined) return [];
  if (isNum(v)) return [fmtNum(v)];
  return Object.entries(v).filter(([, x]) => isNum(x)).map(([k, x]) => `${(GROUP_SHORT as Record<string, string>)[k] ?? k.replace(/_/g, " ")} ${fmtNum(x)}`);
}

/** One row per parameter in the file, for the State given (national values when it has none). */
export function calibrationRows(state?: string | null, artefact: HouseholdCalibrationArtefact | null = HOUSEHOLD_CALIBRATION, engineReads: boolean = HOUSEHOLD_CALIBRATION_IN_ENGINE): CalibrationRow[] {
  const bounds = new Map(CALIBRATION_BOUNDS.map((b) => [b.id, b]));
  return parameterList(artefact).map((p) => {
    const b = bounds.get(p.id);
    const own = state && p.byState ? p.byState[state] : undefined;
    const usable = (v: unknown) => p.status === "calibrated" && v !== undefined && v !== null && (!b || b.ok(v));
    const pick: { v: Value | null; from: ParamOrigin } = usable(own) ? { v: own as Value, from: "state" } : usable(p.calibrated) ? { v: p.calibrated, from: "national" } : { v: null, from: "assumed" };
    const recommended = p.status === "calibrated" && p.engineUse === true && pick.v !== null;
    return {
      id: p.id,
      label: p.label,
      unit: p.unit,
      status: p.status,
      assumed: lines(p.assumed),
      survey: (Array.isArray(p.survey) ? p.survey : []).filter((s) => isNum(s.value)).map((s) => `${s.label}: ${fmtNum(s.value as number)}`),
      basis: p.status === "calibrated" ? p.basis : p.status === "checked" ? "measured" : "assumed",
      calibrated: lines(pick.v),
      calibratedFor: pick.from,
      sources: (Array.isArray(p.sources) ? p.sources : []).map((s) => `${s.title}, ${s.table}, ${/^\d/.test(s.page) ? `p. ${s.page}` : s.page} (${s.period})`),
      note: p.note,
      recommended,
      usedByEngine: engineReads && recommended && !!b,
    };
  });
}
