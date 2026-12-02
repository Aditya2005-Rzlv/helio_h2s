// HELIOS Food: pay-before-the-shock triggers. Pure code: no I/O, no randomness, no clock.
//
// A trigger rule says: "when the season-ahead forecast for this district is at or below a threshold,
// act before the harvest fails". This file replays such a rule over the district's own record:
// the forecast each year was made with earlier years only (data/food/backtest.json), so the replay
// shows what the rule would have done had it been in place, without hindsight.
//
// Basis of each figure:
//   measured  the yield change that happened each year (`actual`)
//   modelled  the forecast (`pred`, `lo`, `hi`), so also whether the rule fired and how it scored;
//             people protected and cost, which come from the food engine
//   assumed   the rule itself (threshold, what counts as a loss, the size of the payment) and the
//             household response inside the food engine (lib/food/params.ts)

import type { BacktestYear, Basis, FoodDistrict, FoodScenario } from "./types";
import { GROUP_IDS } from "./params";
import type { GroupId } from "./params";
import { DECISION_SPECS, simulateFood } from "./engine";
import type { FoodDecision } from "./engine";

export const TRIGGERS_VERSION = "food-triggers-2026-11-17";

export type TriggerRange = "likely" | "low";

export interface TriggerRule {
  /** The rule fires when the forecast yield change (%) is at or below this, e.g. -20. */
  thresholdPct: number;
  /** Which forecast figure is compared: the likely value (`pred`) or the low end of the range (`lo`). Default "likely". */
  useRange?: TriggerRange;
  /** What is done when the rule fires. */
  decision: FoodDecision;
  /** A year counts as a real loss when the yield change that happened is at or below this (%). */
  lossPct: number;
}

export const TRIGGER_LIMITS = { thresholdMin: -40, thresholdMax: 0, lossMin: -40, lossMax: 0 } as const;
export const DEFAULT_CASH_GROUPS: GroupId[] = ["rural_labour", "urban_poor", "small_farm"];
export const DEFAULT_TRIGGER_RULE: TriggerRule = {
  thresholdPct: -20,
  useRange: "likely",
  decision: { kind: "cash_transfer", inrPerHousehold: 2000, groups: DEFAULT_CASH_GROUPS },
  lossPct: -10,
};
export const DEFAULT_SWEEP_THRESHOLDS: number[] = Array.from({ length: 21 }, (_, i) => -40 + 2 * i);

/** One district in one past year, as returned by /api/food/backtest?lgd=. */
export interface TriggerSeriesRow {
  year: number;
  phase: BacktestYear["phase"];
  pred: number | null;
  lo: number | null;
  hi: number | null;
  actual: number;
}

export type TriggerOutcome = "hit" | "false_alarm" | "miss" | "quiet" | "no_forecast";
export const OUTCOME_LABEL: Record<TriggerOutcome, string> = {
  hit: "Paid, and a loss followed",
  false_alarm: "Paid, but no loss followed",
  miss: "Did not pay, and a loss followed",
  quiet: "Did not pay, no loss",
  no_forecast: "No forecast that year",
};

export interface TriggerYear {
  year: number;
  phase: BacktestYear["phase"];
  pred: number | null;
  lo: number | null;
  hi: number | null;
  actual: number;
  /** The forecast figure the rule compared with the threshold. Null: no forecast. */
  signal: number | null;
  fired: boolean;
  realLoss: boolean;
  outcome: TriggerOutcome;
  /** Cost of the payment that year (INR). Zero when the rule did not fire. */
  costInr: number;
  /** People kept from cutting meals by the payment, given the yield change that really happened. Zero when the rule did not fire. */
  peopleProtected: number;
}

export interface TriggerSummary {
  thresholdPct: number;
  useRange: TriggerRange;
  lossPct: number;
  /** Years with a forecast. Years without one are left out of every count below. */
  yearsTested: number;
  yearsWithoutForecast: number;
  timesFired: number;
  hits: number;
  falseAlarms: number;
  misses: number;
  quiet: number;
  /** Years with a real loss among the tested years: hits + misses. */
  lossYears: number;
  /** Share of loss years in which the rule had fired: hits / (hits + misses). Null when no loss year was tested. */
  hitRate: number | null;
  /** Share of the times the rule fired that were not followed by a loss: false alarms / times fired. Null when it never fired. */
  falseAlarmRate: number | null;
  totalCostInr: number;
  peopleProtected: number;
  /** Total cost divided by people protected, over every year the rule fired. Null when nobody was protected. */
  costPerPersonProtectedInr: number | null;
  /** Cost of the payments made in false alarm years. */
  falseAlarmCostInr: number;
}

/** How each summary figure should be labelled on screen. */
export const SUMMARY_BASIS: Record<"yearsTested" | "timesFired" | "hits" | "falseAlarms" | "misses" | "hitRate" | "falseAlarmRate" | "totalCostInr" | "peopleProtected" | "costPerPersonProtectedInr" | "falseAlarmCostInr" | "actual" | "rule", Basis> = {
  yearsTested: "measured",
  timesFired: "modelled",
  hits: "modelled",
  falseAlarms: "modelled",
  misses: "modelled",
  hitRate: "modelled",
  falseAlarmRate: "modelled",
  totalCostInr: "modelled",
  peopleProtected: "modelled",
  costPerPersonProtectedInr: "modelled",
  falseAlarmCostInr: "modelled",
  actual: "measured",
  rule: "assumed",
};

export interface TriggerReplay {
  basis: "modelled";
  version: string;
  district: { lgd: number; name: string; state: string };
  rule: TriggerRule;
  years: TriggerYear[];
  summary: TriggerSummary;
  notes: string[];
}

// ---- Helpers -------------------------------------------------------------------------------------

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const nf = (x: number) => Math.round(x).toLocaleString("en-IN");
const signed = (x: number) => `${x > 0 ? "+" : ""}${Number(x.toFixed(1))}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The scenario slot the replay overwrites with the year's actual yield change. */
const REPLAY_SCENARIO: FoodScenario = "neutral";

/** One district's rows out of the full backtest, oldest first. */
export function districtSeries(years: BacktestYear[], lgd: number): TriggerSeriesRow[] {
  const out: TriggerSeriesRow[] = [];
  for (const y of years) {
    const r = y.rows.find((x) => x.lgd === lgd);
    if (r && isNum(r.actual)) out.push({ year: y.year, phase: y.phase, pred: r.pred, lo: r.lo, hi: r.hi, actual: r.actual });
  }
  return out.sort((a, b) => a.year - b.year);
}

/** Read a rule from untrusted input, filling defaults and keeping every number inside its limits. */
export function normaliseRule(input: unknown): TriggerRule {
  const r = (input && typeof input === "object" ? input : {}) as Record<string, any>;
  const thresholdPct = isNum(r.thresholdPct) ? clamp(r.thresholdPct, TRIGGER_LIMITS.thresholdMin, TRIGGER_LIMITS.thresholdMax) : DEFAULT_TRIGGER_RULE.thresholdPct;
  const lossPct = isNum(r.lossPct) ? clamp(r.lossPct, TRIGGER_LIMITS.lossMin, TRIGGER_LIMITS.lossMax) : DEFAULT_TRIGGER_RULE.lossPct;
  const useRange: TriggerRange = r.useRange === "low" ? "low" : "likely";
  return { thresholdPct, useRange, decision: normaliseDecision(r.decision), lossPct };
}

function normaliseDecision(input: unknown): FoodDecision {
  const d = (input && typeof input === "object" ? input : {}) as Record<string, any>;
  const n = (x: unknown) => (isNum(x) && x > 0 ? x : 0);
  switch (d.kind) {
    case "preposition_grain": return { kind: "preposition_grain", tonnes: n(d.tonnes) };
    case "extra_ration": return { kind: "extra_ration", kgPerPersonMonth: n(d.kgPerPersonMonth), months: n(d.months) };
    case "mobile_shops": return { kind: "mobile_shops", count: Math.round(n(d.count)) };
    case "community_kitchens": return { kind: "community_kitchens", mealsPerDay: n(d.mealsPerDay), weeks: n(d.weeks) };
    case "public_works": return { kind: "public_works", personDays: n(d.personDays) };
    case "seed_switch": return { kind: "seed_switch", shareOfRainfed: clamp(n(d.shareOfRainfed), 0, 1), weeksBeforeSowing: n(d.weeksBeforeSowing) };
    case "cash_transfer": {
      const groups = Array.isArray(d.groups) ? GROUP_IDS.filter((g) => d.groups.includes(g)) : DEFAULT_CASH_GROUPS;
      return { kind: "cash_transfer", inrPerHousehold: isNum(d.inrPerHousehold) ? n(d.inrPerHousehold) : 2000, groups };
    }
    default: return DEFAULT_TRIGGER_RULE.decision;
  }
}

/** The forecast figure a rule looks at in one year. Null when there was no forecast. */
export function triggerSignal(row: Pick<TriggerSeriesRow, "pred" | "lo">, useRange: TriggerRange = "likely"): number | null {
  if (!isNum(row.pred)) return null;
  if (useRange === "low") return isNum(row.lo) ? row.lo : null;
  return row.pred;
}

/** The truth table: fired or not, loss or not. */
export function classifyYear(signal: number | null, actual: number, thresholdPct: number, lossPct: number): { fired: boolean; realLoss: boolean; outcome: TriggerOutcome } {
  const realLoss = actual <= lossPct;
  if (signal === null) return { fired: false, realLoss, outcome: "no_forecast" };
  const fired = signal <= thresholdPct;
  return { fired, realLoss, outcome: fired ? (realLoss ? "hit" : "false_alarm") : realLoss ? "miss" : "quiet" };
}

/** What the decision would have cost and done in a year whose yield change was `actual`. */
function paymentEffect(district: FoodDistrict, actual: number, decision: FoodDecision): { costInr: number; peopleProtected: number } {
  const copy: FoodDistrict = { ...district, shock: { ...district.shock, [REPLAY_SCENARIO]: { p10: actual, p50: actual, p90: actual } } };
  const r = simulateFood(copy, { scenario: REPLAY_SCENARIO }, [decision]);
  return { costInr: r.totalCostInr, peopleProtected: r.peopleProtected };
}

function summarise(years: TriggerYear[], rule: TriggerRule): TriggerSummary {
  const tested = years.filter((y) => y.outcome !== "no_forecast");
  const count = (o: TriggerOutcome) => tested.filter((y) => y.outcome === o).length;
  const hits = count("hit"), falseAlarms = count("false_alarm"), misses = count("miss"), quiet = count("quiet");
  const timesFired = hits + falseAlarms;
  const totalCostInr = tested.reduce((s, y) => s + y.costInr, 0);
  const peopleProtected = tested.reduce((s, y) => s + y.peopleProtected, 0);
  return {
    thresholdPct: rule.thresholdPct,
    useRange: rule.useRange ?? "likely",
    lossPct: rule.lossPct,
    yearsTested: tested.length,
    yearsWithoutForecast: years.length - tested.length,
    timesFired,
    hits,
    falseAlarms,
    misses,
    quiet,
    lossYears: hits + misses,
    hitRate: hits + misses > 0 ? hits / (hits + misses) : null,
    falseAlarmRate: timesFired > 0 ? falseAlarms / timesFired : null,
    totalCostInr,
    peopleProtected,
    costPerPersonProtectedInr: peopleProtected > 0 ? Math.round(totalCostInr / peopleProtected) : null,
    falseAlarmCostInr: tested.filter((y) => y.outcome === "false_alarm").reduce((s, y) => s + y.costInr, 0),
  };
}

/** Replay with a shared cache of payment effects, so a sweep runs the food engine once per year, not once per threshold. */
function replayYears(district: FoodDistrict, series: TriggerSeriesRow[], rule: TriggerRule, effects: Map<number, { costInr: number; peopleProtected: number }>): TriggerYear[] {
  const useRange = rule.useRange ?? "likely";
  return [...series].sort((a, b) => a.year - b.year).map((row) => {
    const signal = triggerSignal(row, useRange);
    const c = classifyYear(signal, row.actual, rule.thresholdPct, rule.lossPct);
    let effect = { costInr: 0, peopleProtected: 0 };
    if (c.fired) {
      effect = effects.get(row.year) ?? paymentEffect(district, row.actual, rule.decision);
      effects.set(row.year, effect);
    }
    return { year: row.year, phase: row.phase, pred: row.pred, lo: row.lo, hi: row.hi, actual: row.actual, signal, ...c, ...effect };
  });
}

// ---- Public API ----------------------------------------------------------------------------------

/**
 * Replay one rule over one district's past years.
 * When the rule fired, cost and people protected come from the food engine run on the yield change
 * that really happened that year: "what would the payment have done, given what followed".
 */
export function replayTrigger(district: FoodDistrict, series: TriggerSeriesRow[], rule: TriggerRule): TriggerReplay {
  const years = replayYears(district, series, rule, new Map());
  const summary = summarise(years, rule);
  const spec = DECISION_SPECS[rule.decision.kind];
  const notes: string[] = [
    "Each forecast was made with earlier years only, so the replay does not use hindsight. The forecast is modelled; the yield change that followed is measured.",
    `The rule fires when the ${summary.useRange === "low" ? "low end of the forecast range" : "likely forecast"} is at or below ${signed(rule.thresholdPct)}. A real loss is a yield change at or below ${signed(rule.lossPct)}. Both are choices, not findings.`,
    "People protected and cost are modelled by the food engine on the yield change that really happened that year. How households respond to a payment is assumed, not observed: see the assumed values behind the household model.",
    `${spec.label}: unit costs are placeholders (assumed), so every rupee figure here is for comparing rules, not for a budget.`,
    "The replay holds the district as it is today (population, rations, farm mix) in every past year.",
  ];
  if (summary.yearsWithoutForecast > 0) notes.push(`${plural(summary.yearsWithoutForecast, "year")} had no forecast and ${summary.yearsWithoutForecast === 1 ? "is" : "are"} left out of every count.`);
  if (summary.yearsTested > 0 && summary.yearsTested < 20) notes.push(`${plural(summary.yearsTested, "year")} is a short record: one year more or less changes the rates a lot.`);
  if (summary.yearsTested === 0) notes.push("No year in this district's record has a forecast, so the rule cannot be tested here.");
  return { basis: "modelled", version: TRIGGERS_VERSION, district: { lgd: district.lgd, name: district.name, state: district.state }, rule: { ...rule, useRange: summary.useRange }, years, summary, notes };
}

/** The same rule at each threshold, lowest (strictest) first: the trade-off between misses and false alarms. */
export function sweepThresholds(district: FoodDistrict, series: TriggerSeriesRow[], rule: TriggerRule, thresholds: number[] = DEFAULT_SWEEP_THRESHOLDS): TriggerSummary[] {
  const effects = new Map<number, { costInr: number; peopleProtected: number }>();
  return [...new Set(thresholds.filter(isNum))].sort((a, b) => a - b).map((thresholdPct) => {
    const r = { ...rule, thresholdPct };
    return summarise(replayYears(district, series, r, effects), r);
  });
}

/** Plain sentences for the summary. */
export function explainTrigger(s: TriggerSummary): string[] {
  if (s.yearsTested === 0) return ["There is no past forecast for this district, so this rule cannot be tested here."];
  const out: string[] = [];
  const what = s.useRange === "low" ? "the low end of the forecast range" : "the likely forecast";
  out.push(`Over ${plural(s.yearsTested, "past year")} with a forecast, a rule that pays when ${what} is at or below ${signed(s.thresholdPct)} would have paid ${s.timesFired === 0 ? "in no year" : `in ${plural(s.timesFired, "year")}`} (modelled).`);
  if (s.lossYears === 0) out.push(`No tested year had a real loss (a yield change at or below ${signed(s.lossPct)}), so the rule had nothing to catch.`);
  else out.push(`${plural(s.lossYears, "year")} had a real loss (at or below ${signed(s.lossPct)}, measured). The rule paid ahead of ${s.hits} of them and missed ${s.misses}.`);
  if (s.timesFired > 0) {
    out.push(s.falseAlarms === 0 ? "Every payment was followed by a real loss." : `${plural(s.falseAlarms, "payment")} out of ${s.timesFired} ${s.falseAlarms === 1 ? "was" : "were"} not followed by a real loss. Those cost ₹${nf(s.falseAlarmCostInr)} (modelled, placeholder unit costs).`);
    out.push(
      s.costPerPersonProtectedInr === null
        ? `The payments cost ₹${nf(s.totalCostInr)} in total, and the household model does not show them keeping anyone from cutting meals in those years.`
        : `The payments cost ₹${nf(s.totalCostInr)} in total and kept about ${nf(s.peopleProtected)} people from cutting meals, counted once per year paid: about ₹${nf(s.costPerPersonProtectedInr)} per person protected (modelled; the household response is assumed).`
    );
  } else if (s.misses > 0) out.push("A threshold closer to zero would pay more often: it would catch more losses and also pay in more years without one.");
  if (s.misses > 0 && s.timesFired > 0) out.push("Moving the threshold closer to zero catches more losses but pays more often when none follows.");
  out.push(`${plural(s.yearsTested, "year")} is a short record. Treat these counts as a guide to the trade-off, not as a promise about the next season.`);
  return out;
}
