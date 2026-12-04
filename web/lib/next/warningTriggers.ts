// HELIOS Next: warning rule design for heat and heavy rain. Pure code: no I/O, no randomness, no clock.
//
// An officer writes a warning rule for one part of a city ("warn when the daily maximum has been at or
// above 38 °C for 2 days running") and this file replays it over a daily record to count how often it
// would have fired, how many events it was ahead of, how many it missed and how many warnings were
// followed by nothing.
//
// What the record is: daily values from the Open-Meteo Historical Weather API (a reanalysis: a weather
// model re-run with past observations), for the same sample point the early-warning grid uses. It is the
// only multi-year record HELIOS reads for these cells. It is not station data and not a record of
// disasters, damage or hospital admissions.
//
// Two consequences that the screen must state:
//   1. No archive of past FORECASTS is held, so a rule cannot be replayed against what the forecast said
//      at the time. The rule reads the days already recorded up to the day it is checked, and the warning
//      covers the days that follow. That is a rule an officer can run from recorded values alone; it says
//      nothing about how a forecast-based rule would have done.
//   2. An "event" is defined from the same record: a run of days at or above the event threshold. Hits and
//      misses are measured against that definition, not against recorded impacts.
//
// Basis of each figure (same three words as the food layer):
//   modelled  the daily record (reanalysis), and so every count scored on it
//   assumed   the rule, the event threshold, how long a warning stays in force, any cost entered

import type { Basis } from "../food/types";
import { HEAT_BANDS, RAIN_BANDS } from "./india/warning";
import type { ArchiveDay } from "./india/warning";

export const WARNING_TRIGGERS_VERSION = "warning-triggers-2026-11-29";

export type Hazard = "heat" | "rain";
export type WarningVariable = "apparentMax" | "tMax" | "rainMm";

export interface WarningRule {
  hazard: Hazard;
  /** Which daily value the rule and the event are read from. Heat: feels-like or air temperature maximum. Rain: daily total. */
  variable: WarningVariable;
  /** Heat: warn when the daily maximum is at or above this (°C) on every one of `days` days running.
   *  Rain: warn when the rain total over the last `days` days is at or above this (mm). */
  threshold: number;
  /** Heat: days running. Rain: length of the totalling window in days. */
  days: number;
  /** A day counts towards an event when its recorded value is at or above this (°C, or mm in a day). */
  eventThreshold: number;
  /** A warning stays in force this many days after the last day its condition held. */
  leadDays: number;
}

export const HAZARD_LABEL: Record<Hazard, string> = { heat: "Heat", rain: "Heavy rain" };
export const VARIABLE_LABEL: Record<WarningVariable, string> = {
  apparentMax: "daily maximum feels-like temperature",
  tMax: "daily maximum air temperature",
  rainMm: "daily rain total",
};
export const VARIABLES_FOR: Record<Hazard, WarningVariable[]> = { heat: ["apparentMax", "tMax"], rain: ["rainMm"] };
export const UNIT: Record<Hazard, string> = { heat: "°C", rain: "mm" };

export const RULE_LIMITS = {
  heat: { thresholdMin: 25, thresholdMax: 50, thresholdStep: 0.5, daysMin: 1, daysMax: 7 },
  rain: { thresholdMin: 1, thresholdMax: 400, thresholdStep: 0.5, daysMin: 1, daysMax: 3 },
  leadMin: 1,
  leadMax: 7,
} as const;

// Starting rules. Event thresholds reuse the screening band edges of the early-warning grid ("High" heat
// band, "Heavy" rain band); the warning thresholds below them are HELIOS starting points for the officer
// to move, not recommendations.
export const DEFAULT_RULES: Record<Hazard, WarningRule> = {
  heat: { hazard: "heat", variable: "apparentMax", threshold: 38, days: 2, eventThreshold: HEAT_BANDS[2].minC, leadDays: 3 },
  rain: { hazard: "rain", variable: "rainMm", threshold: 30, days: 1, eventThreshold: RAIN_BANDS[2].min24, leadDays: 2 },
};
export const DEFAULT_SWEEP: Record<Hazard, number[]> = {
  heat: Array.from({ length: 17 }, (_, i) => 30 + i),
  rain: Array.from({ length: 20 }, (_, i) => 5 + 5 * i),
};

/** A replay over less than this many years of tested days is reported as too short to read rates from. */
export const MIN_YEARS_FOR_RATES = 3;
/** Years of daily record the replay asks for. */
export const REPLAY_YEARS = 10;
/** The archive lags the present by a few days; the record ends this many days before today. */
export const ARCHIVE_LAG_DAYS = 7;

// ---- Dates -----------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const r1 = (x: number) => Math.round(x * 10) / 10;

/** Calendar date "YYYY-MM-DD" as a whole day number. Null when the text is not a real date. */
export function dayNumber(iso: unknown): number | null {
  const m = typeof iso === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return Math.round(t.getTime() / DAY_MS);
}
export const dayIso = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

/** The period a replay covers: `years` years ending `lagDays` before `todayIso`. */
export function replayPeriod(todayIso: string, years = REPLAY_YEARS, lagDays = ARCHIVE_LAG_DAYS): { start: string; end: string } {
  const today = dayNumber(todayIso);
  if (today == null) throw new Error("replayPeriod needs a date as YYYY-MM-DD.");
  if (!Number.isInteger(years) || years < 1 || !Number.isInteger(lagDays) || lagDays < 0) throw new Error("replayPeriod needs whole, positive years and a lag of zero or more days.");
  const end = dayIso(today - lagDays);
  const [y, m, d] = end.split("-").map(Number);
  const back = new Date(Date.UTC(y - years, m - 1, d)); // 29 Feb rolls to 1 Mar in a non-leap year
  return { start: dayIso(Math.round(back.getTime() / DAY_MS) + 1), end };
}

// ---- The daily record ------------------------------------------------------------------------------

/** One day of the record. `signal` is what the rule may read on that day; `observed` is what events are defined on. */
export interface WarningDay { date: string; signal: number | null; observed: number | null }

/** Sort by date and fill missing calendar days with empty rows, so that index arithmetic is day arithmetic. */
export function continuousSeries(rows: WarningDay[]): WarningDay[] {
  if (!Array.isArray(rows)) throw new Error("The daily record must be a list of days.");
  const byDay = new Map<number, WarningDay>();
  for (const r of rows) {
    const n = dayNumber(r?.date);
    if (n == null) throw new Error(`The daily record has a day without a valid date: ${JSON.stringify(r?.date)}.`);
    if (byDay.has(n)) throw new Error(`The daily record has ${r.date} twice.`);
    byDay.set(n, { date: r.date, signal: isNum(r.signal) ? r.signal : null, observed: isNum(r.observed) ? r.observed : null });
  }
  if (!byDay.size) return [];
  const keys = [...byDay.keys()];
  const first = Math.min(...keys), last = Math.max(...keys);
  const out: WarningDay[] = [];
  for (let n = first; n <= last; n++) out.push(byDay.get(n) ?? { date: dayIso(n), signal: null, observed: null });
  return out;
}

/** The record for one variable. The rule and the event read the same recorded value, because no past forecasts are held. */
export function seriesFromArchive(days: ArchiveDay[], variable: WarningVariable): WarningDay[] {
  return continuousSeries(days.map((d) => ({ date: d.date, signal: d[variable], observed: d[variable] })));
}

/** Column form of the record for sending to the browser (one date, three arrays). */
export interface PackedArchive { start: string; tMax: (number | null)[]; apparentMax: (number | null)[]; rainMm: (number | null)[] }

export function packArchive(days: ArchiveDay[]): PackedArchive {
  const full = continuousSeries(days.map((d) => ({ date: d.date, signal: null, observed: null })));
  const at = new Map(days.map((d) => [d.date, d]));
  const col = (k: WarningVariable) => full.map((f) => { const v = at.get(f.date)?.[k]; return isNum(v) ? v : null; });
  return { start: full[0]?.date ?? "", tMax: col("tMax"), apparentMax: col("apparentMax"), rainMm: col("rainMm") };
}

export function unpackArchive(p: PackedArchive): ArchiveDay[] {
  const first = dayNumber(p?.start);
  const n = Array.isArray(p?.tMax) ? p.tMax.length : -1;
  if (n === 0) return [];
  if (first == null || n < 0 || !Array.isArray(p.apparentMax) || !Array.isArray(p.rainMm) || p.apparentMax.length !== n || p.rainMm.length !== n) throw new Error("The daily record is unreadable.");
  const v = (x: unknown) => (isNum(x) ? x : null);
  return p.tMax.map((_, i) => ({ date: dayIso(first + i), tMax: v(p.tMax[i]), apparentMax: v(p.apparentMax[i]), rainMm: v(p.rainMm[i]) }));
}

// ---- Rules -----------------------------------------------------------------------------------------

export type RuleCheck = { ok: true; rule: WarningRule } | { ok: false; errors: string[] };

/** Check a rule from untrusted input. Nothing is clamped or filled in: a rule that is out of range is refused with the reasons. */
export function validateRule(input: unknown): RuleCheck {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, errors: ["A rule must be an object."] };
  const r = input as Record<string, unknown>;
  if (r.hazard !== "heat" && r.hazard !== "rain") return { ok: false, errors: ["hazard must be heat or rain."] };
  const hazard: Hazard = r.hazard;
  const lim = RULE_LIMITS[hazard], unit = UNIT[hazard];
  const errors: string[] = [];
  if (!(VARIABLES_FOR[hazard] as unknown[]).includes(r.variable)) errors.push(`variable must be ${VARIABLES_FOR[hazard].join(" or ")} for a ${hazard} rule.`);
  const inRange = (name: string, v: unknown) => {
    if (!isNum(v)) errors.push(`${name} must be a number.`);
    else if (v < lim.thresholdMin || v > lim.thresholdMax) errors.push(`${name} must be between ${lim.thresholdMin} and ${lim.thresholdMax} ${unit}.`);
  };
  inRange("threshold", r.threshold);
  inRange("eventThreshold", r.eventThreshold);
  if (!Number.isInteger(r.days) || (r.days as number) < lim.daysMin || (r.days as number) > lim.daysMax) errors.push(`days must be a whole number from ${lim.daysMin} to ${lim.daysMax}.`);
  if (!Number.isInteger(r.leadDays) || (r.leadDays as number) < RULE_LIMITS.leadMin || (r.leadDays as number) > RULE_LIMITS.leadMax) errors.push(`leadDays must be a whole number from ${RULE_LIMITS.leadMin} to ${RULE_LIMITS.leadMax}.`);
  if (errors.length) return { ok: false, errors };
  return { ok: true, rule: { hazard, variable: r.variable as WarningVariable, threshold: r.threshold as number, days: r.days as number, eventThreshold: r.eventThreshold as number, leadDays: r.leadDays as number } };
}

export class WarningRuleError extends Error {
  errors: string[];
  constructor(errors: string[]) {
    super(`This warning rule cannot be tested: ${errors.join(" ")}`);
    this.name = "WarningRuleError";
    this.errors = errors;
  }
}

function mustBeValid(input: unknown): WarningRule {
  const c = validateRule(input);
  if (c.ok === false) throw new WarningRuleError(c.errors);
  return c.rule;
}

const n1 = (x: number) => String(r1(x));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The rule as one sentence. */
export function describeRule(rule: WarningRule): string {
  const what = VARIABLE_LABEL[rule.variable];
  const cond = rule.hazard === "heat"
    ? `the recorded ${what} has been at or above ${n1(rule.threshold)} °C ${rule.days === 1 ? "for a day" : `for ${rule.days} days running`}`
    : `the recorded rain over ${rule.days === 1 ? "one day" : `${rule.days} days`} is at or above ${n1(rule.threshold)} mm`;
  return `Warn when ${cond}. The warning stays in force for ${plural(rule.leadDays, "day")} after the last day that holds.`;
}

/** What counts as an event, as one sentence. */
export function describeEvent(rule: WarningRule): string {
  return rule.hazard === "heat"
    ? `An event is a run of one or more days with the recorded ${VARIABLE_LABEL[rule.variable]} at or above ${n1(rule.eventThreshold)} °C.`
    : `An event is a run of one or more days with ${n1(rule.eventThreshold)} mm of recorded rain or more in the day.`;
}

// ---- Replay ----------------------------------------------------------------------------------------

/** ahead: an event began while the warning was in force. late: an event was already under way. false_alarm: no event day at all. open: the record ends before the warning does, and no event is seen yet. */
export type WarningOutcome = "ahead" | "late" | "false_alarm" | "open";
export const WARNING_OUTCOME_LABEL: Record<WarningOutcome, string> = {
  ahead: "Issued before an event began",
  late: "Issued after an event had begun",
  false_alarm: "No event followed",
  open: "Record ends before the warning does",
};

export interface IssuedWarning {
  /** First day the rule's condition held. The warning is issued at the end of this day. */
  issued: string;
  /** Last day of the unbroken run on which the condition held. */
  lastTrigger: string;
  triggerDays: number;
  /** In force from the day after issue to `leadDays` after the last trigger day (cut at the end of the record). */
  inForceFrom: string;
  inForceTo: string;
  daysInForce: number;
  outcome: WarningOutcome;
  /** First days of the events that began while this warning was in force. */
  eventOnsets: string[];
}

export type EventOutcome = "warned" | "missed" | "not_tested";
export const EVENT_OUTCOME_LABEL: Record<EventOutcome, string> = {
  warned: "A warning was in force when it began",
  missed: "No warning was in force when it began",
  not_tested: "The rule could not be checked on the days before it",
};

export interface ScoredEvent {
  /** First day at or above the event threshold. */
  onset: string;
  end: string;
  days: number;
  /** Heat: highest daily value in the run. Rain: wettest day in the run. */
  peak: number;
  outcome: EventOutcome;
  /** The day the warning in force at onset was issued. */
  warnedOn: string | null;
  /** Days from that issue day to the onset. */
  leadDays: number | null;
}

export interface WarningSummary {
  threshold: number;
  daysInRecord: number;
  /** Days on which the rule could be checked (every value in its window is present). */
  daysTested: number;
  recordYears: number;
  /** Warnings with an outcome: ahead + late + false alarms. Open warnings are left out. */
  warnings: number;
  ahead: number;
  late: number;
  falseAlarms: number;
  openWarnings: number;
  /** Events that could be scored: hits + misses. */
  events: number;
  hits: number;
  misses: number;
  eventsNotTested: number;
  /** hits / events. Null when no event could be scored. */
  hitRate: number | null;
  /** falseAlarms / warnings. Null when no warning was scored. */
  falseAlarmRate: number | null;
  daysInForce: number;
  /** daysInForce / daysInRecord. */
  shareOfDaysInForce: number | null;
  /** Days in force that belong to false alarms. */
  falseAlarmDays: number;
  /** Lead time over the events that were warned of, in days. Null when there are none. */
  leadMedian: number | null;
  leadMin: number | null;
  leadMax: number | null;
  warningsPerYear: number | null;
  eventsPerYear: number | null;
}

/** How each figure should be labelled on screen. */
export const SUMMARY_BASIS: Record<"record" | "daysTested" | "warnings" | "events" | "hits" | "misses" | "falseAlarms" | "late" | "hitRate" | "falseAlarmRate" | "daysInForce" | "lead" | "rule" | "eventDefinition" | "cost", Basis> = {
  record: "modelled",
  daysTested: "modelled",
  warnings: "modelled",
  events: "modelled",
  hits: "modelled",
  misses: "modelled",
  falseAlarms: "modelled",
  late: "modelled",
  hitRate: "modelled",
  falseAlarmRate: "modelled",
  daysInForce: "modelled",
  lead: "modelled",
  rule: "assumed",
  eventDefinition: "assumed",
  cost: "assumed",
};

export interface WarningReplay {
  basis: "modelled";
  version: string;
  rule: WarningRule;
  period: { start: string; end: string } | null;
  warnings: IssuedWarning[];
  events: ScoredEvent[];
  summary: WarningSummary;
  /** False when the record is shorter than MIN_YEARS_FOR_RATES: counts are still exact, rates should not be read from them. */
  enoughHistory: boolean;
  notes: string[];
}

interface Run { a: number; b: number }

function runsOf(flags: boolean[]): Run[] {
  const out: Run[] = [];
  for (let i = 0; i < flags.length; i++) {
    if (!flags[i]) continue;
    let j = i;
    while (j + 1 < flags.length && flags[j + 1]) j++;
    out.push({ a: i, b: j });
    i = j;
  }
  return out;
}

/** For each day: could the rule be checked, and did its condition hold. */
export function triggerDays(series: WarningDay[], rule: WarningRule): { fired: boolean[]; evaluable: boolean[] } {
  const n = series.length, fired = new Array<boolean>(n).fill(false), evaluable = new Array<boolean>(n).fill(false);
  for (let d = rule.days - 1; d < n; d++) {
    let complete = true, all = true, sum = 0;
    for (let k = d - rule.days + 1; k <= d; k++) {
      const v = series[k].signal;
      if (v == null) { complete = false; break; }
      sum += v;
      if (v < rule.threshold) all = false;
    }
    if (!complete) continue;
    evaluable[d] = true;
    fired[d] = rule.hazard === "heat" ? all : r1(sum) >= rule.threshold;
  }
  return { fired, evaluable };
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function score(series: WarningDay[], rule: WarningRule): { warnings: IssuedWarning[]; events: ScoredEvent[]; summary: WarningSummary } {
  const n = series.length, L = rule.leadDays;
  const { fired, evaluable } = triggerDays(series, rule);
  const isEvent = series.map((d) => d.observed != null && d.observed >= rule.eventThreshold);
  const fireRuns = runsOf(fired), eventRuns = runsOf(isEvent);
  const onsetAt = new Set(eventRuns.map((e) => e.a));
  const inForce = new Array<boolean>(n).fill(false);

  const warnings: IssuedWarning[] = fireRuns.map(({ a, b }) => {
    const to = Math.min(n - 1, b + L), cut = b + L > n - 1;
    const eventOnsets: string[] = [];
    let anyEventDay = isEvent[a];
    for (let d = a + 1; d <= to; d++) {
      inForce[d] = true;
      if (isEvent[d]) anyEventDay = true;
      if (onsetAt.has(d)) eventOnsets.push(series[d].date);
    }
    const outcome: WarningOutcome = eventOnsets.length ? "ahead" : anyEventDay ? "late" : cut ? "open" : "false_alarm";
    const daysInForce = Math.max(0, to - a);
    return { issued: series[a].date, lastTrigger: series[b].date, triggerDays: b - a + 1, inForceFrom: series[Math.min(n - 1, a + 1)].date, inForceTo: series[to].date, daysInForce, outcome, eventOnsets };
  });

  const events: ScoredEvent[] = eventRuns.map(({ a, b }) => {
    let peak = -Infinity;
    for (let d = a; d <= b; d++) peak = Math.max(peak, series[d].observed as number);
    const from = Math.max(0, a - L);
    let checked = false;
    for (let d = from; d < a; d++) if (evaluable[d]) { checked = true; break; }
    // A warning covers the onset when its condition held on at least one of the L days before it.
    const cover = fireRuns.find((w) => w.a <= a - 1 && w.b >= a - L);
    const outcome: EventOutcome = cover ? "warned" : checked ? "missed" : "not_tested";
    return { onset: series[a].date, end: series[b].date, days: b - a + 1, peak, outcome, warnedOn: cover ? series[cover.a].date : null, leadDays: cover ? a - cover.a : null };
  });

  const count = <T extends { outcome: string }>(xs: T[], o: string) => xs.filter((x) => x.outcome === o).length;
  const ahead = count(warnings, "ahead"), late = count(warnings, "late"), falseAlarms = count(warnings, "false_alarm");
  const hits = count(events, "warned"), misses = count(events, "missed");
  const scored = ahead + late + falseAlarms;
  const leads = events.filter((e) => e.leadDays != null).map((e) => e.leadDays as number);
  const daysInForce = inForce.filter(Boolean).length;
  const recordYears = n / 365.25;
  const summary: WarningSummary = {
    threshold: rule.threshold,
    daysInRecord: n,
    daysTested: evaluable.filter(Boolean).length,
    recordYears,
    warnings: scored,
    ahead,
    late,
    falseAlarms,
    openWarnings: count(warnings, "open"),
    events: hits + misses,
    hits,
    misses,
    eventsNotTested: count(events, "not_tested"),
    hitRate: hits + misses > 0 ? hits / (hits + misses) : null,
    falseAlarmRate: scored > 0 ? falseAlarms / scored : null,
    daysInForce,
    shareOfDaysInForce: n > 0 ? daysInForce / n : null,
    falseAlarmDays: warnings.filter((w) => w.outcome === "false_alarm").reduce((s, w) => s + w.daysInForce, 0),
    leadMedian: median(leads),
    leadMin: leads.length ? Math.min(...leads) : null,
    leadMax: leads.length ? Math.max(...leads) : null,
    warningsPerYear: n > 0 ? scored / recordYears : null,
    eventsPerYear: n > 0 ? (hits + misses) / recordYears : null,
  };
  return { warnings, events, summary };
}

/**
 * Replay one rule over a daily record.
 *
 * A warning is an unbroken run of days on which the rule's condition held. It is issued at the end of the
 * first of those days and is in force from the next day until `leadDays` after the last of them.
 * An event is an unbroken run of days at or above the event threshold; it is scored on its first day.
 * Hit: a warning was in force on that first day. Miss: none was. Lead time: days from the issue day to it.
 * A warning with no event day from its issue day to its last day in force is a false alarm.
 */
export function replayWarningRule(seriesInput: WarningDay[], ruleInput: unknown): WarningReplay {
  const rule = mustBeValid(ruleInput);
  const series = continuousSeries(seriesInput);
  const { warnings, events, summary } = score(series, rule);
  const enoughHistory = summary.daysTested / 365.25 >= MIN_YEARS_FOR_RATES;
  const notes: string[] = [
    "The record is a reanalysis (a weather model re-run with past observations) at one grid point. It is not station data. Nearby parts of the city can share the same grid point.",
    `${describeEvent(rule)} That is a definition chosen here, not a record of deaths, illness, flooding or damage. Hits and misses are measured against it.`,
    "No archive of past forecasts is held, so the rule reads the days already recorded and warns about the days that follow. This does not show how a rule based on a weather forecast would have done.",
    "A warning is one unbroken run of days on which the rule held. Lead time counts from the day it was issued to the first day of the event, so a warning that stayed in force for weeks shows a long lead without being foresight. Read lead time together with days under warning.",
  ];
  if (rule.hazard === "rain") notes.push("A grid value is an average over an area of several kilometres, so a short, very local downpour can be missing from the record. Heavy-rain days are not floods: drainage, tides and river levels are not in this record.");
  if (rule.threshold >= rule.eventThreshold && rule.days === 1) notes.push("The warning threshold is not below the event threshold, so the rule can only hold once an event day has already happened. A lower warning threshold gives it a chance to be ahead.");
  const missing = summary.daysInRecord - summary.daysTested;
  if (missing > 0) notes.push(`The rule could not be checked on ${plural(missing, "day")} (${rule.days > 1 ? `the first ${plural(rule.days - 1, "day")} of the record, or days with a missing value` : "days with a missing value"}).`);
  if (summary.eventsNotTested > 0) notes.push(`${plural(summary.eventsNotTested, "event")} began where the rule could not be checked on the days before and ${summary.eventsNotTested === 1 ? "is" : "are"} left out of the counts.`);
  if (summary.openWarnings > 0) notes.push(`${plural(summary.openWarnings, "warning")} was still in force when the record ends and ${summary.openWarnings === 1 ? "is" : "are"} left out of the counts.`);
  if (!enoughHistory) notes.push(`The record covers ${n1(summary.daysTested / 365.25)} years of tested days, fewer than the ${MIN_YEARS_FOR_RATES} needed here to read rates from. Counts are shown; rates are not.`);
  return { basis: "modelled", version: WARNING_TRIGGERS_VERSION, rule, period: series.length ? { start: series[0].date, end: series[series.length - 1].date } : null, warnings, events, summary, enoughHistory, notes };
}

/** The same rule at each warning threshold, lowest first: the trade-off between misses and false alarms. */
export function sweepWarningThresholds(seriesInput: WarningDay[], ruleInput: unknown, thresholds?: number[]): WarningSummary[] {
  const rule = mustBeValid(ruleInput);
  const series = continuousSeries(seriesInput);
  const lim = RULE_LIMITS[rule.hazard];
  const list = (thresholds ?? DEFAULT_SWEEP[rule.hazard]).filter((t) => isNum(t) && t >= lim.thresholdMin && t <= lim.thresholdMax);
  return [...new Set(list)].sort((a, b) => a - b).map((threshold) => score(series, { ...rule, threshold }).summary);
}

/** The default sweep with the rule's own threshold added, so the chosen rule is always one of the points. */
export const sweepList = (rule: WarningRule): number[] => [...new Set([...DEFAULT_SWEEP[rule.hazard], rule.threshold])].sort((a, b) => a - b);

export interface YearCount { year: number; warnings: number; ahead: number; late: number; falseAlarms: number; events: number; hits: number; misses: number }

/** Counts by calendar year: warnings by the year they were issued, events by the year they began. Open warnings and untested events are left out. */
export function countsByYear(replay: Pick<WarningReplay, "warnings" | "events" | "period">): YearCount[] {
  if (!replay.period) return [];
  const y0 = Number(replay.period.start.slice(0, 4)), y1 = Number(replay.period.end.slice(0, 4));
  const rows = new Map<number, YearCount>();
  for (let y = y0; y <= y1; y++) rows.set(y, { year: y, warnings: 0, ahead: 0, late: 0, falseAlarms: 0, events: 0, hits: 0, misses: 0 });
  for (const w of replay.warnings) {
    const r = rows.get(Number(w.issued.slice(0, 4)));
    if (!r || w.outcome === "open") continue;
    r.warnings++;
    if (w.outcome === "ahead") r.ahead++; else if (w.outcome === "late") r.late++; else r.falseAlarms++;
  }
  for (const e of replay.events) {
    const r = rows.get(Number(e.onset.slice(0, 4)));
    if (!r || e.outcome === "not_tested") continue;
    r.events++;
    if (e.outcome === "warned") r.hits++; else r.misses++;
  }
  return [...rows.values()];
}

export interface CostLine { costPerWarningDayInr: number; totalInr: number; falseAlarmInr: number; perYearInr: number | null }

/**
 * Cost of acting on the warnings, from one figure the officer enters: the cost of one day under warning.
 * The food layer's cost model prices food decisions for a district's households and has no meaning for a
 * city heat or rain warning, so it is not reused here. Null when no usable figure is entered.
 */
export function costLine(s: Pick<WarningSummary, "daysInForce" | "falseAlarmDays" | "recordYears">, costPerWarningDayInr: unknown): CostLine | null {
  if (!isNum(costPerWarningDayInr) || costPerWarningDayInr <= 0) return null;
  const totalInr = s.daysInForce * costPerWarningDayInr;
  return { costPerWarningDayInr, totalInr, falseAlarmInr: s.falseAlarmDays * costPerWarningDayInr, perYearInr: s.recordYears > 0 ? totalInr / s.recordYears : null };
}

/** Plain sentences for the summary. */
export function explainWarningReplay(replay: WarningReplay): string[] {
  const s = replay.summary, rule = replay.rule;
  if (s.daysTested === 0) return ["There is no daily record to test this rule on."];
  const span = replay.period ? `from ${replay.period.start} to ${replay.period.end}` : "in the record";
  const out: string[] = [];
  out.push(`Over ${plural(s.daysTested, "day")} of record ${span}, this rule would have issued ${s.warnings === 0 ? "no warnings" : plural(s.warnings, "warning")} and kept the area under warning for ${plural(s.daysInForce, "day")} (modelled).`);
  if (s.events === 0) out.push(`The record has no ${rule.hazard === "heat" ? "heat" : "heavy-rain"} event at the threshold you set, so the rule had nothing to catch.`);
  else out.push(`The record has ${plural(s.events, "event")} by your definition. A warning was already in force when ${s.hits} of them began; ${s.misses} began with no warning.`);
  if (s.warnings > 0) {
    out.push(s.falseAlarms === 0 ? "No warning was a false alarm: each one had an event day while it was in force." : `${plural(s.falseAlarms, "warning")} out of ${s.warnings} ${s.falseAlarms === 1 ? "was" : "were"} followed by no event day at all (false alarms).`);
    if (s.late > 0) out.push(`${plural(s.late, "warning")} came after an event had already begun, so ${s.late === 1 ? "it gave" : "they gave"} no head start.`);
  }
  if (s.leadMedian != null) out.push(`Where a warning was ahead, the middle lead time was ${plural(r1(s.leadMedian), "day")} (shortest ${s.leadMin}, longest ${s.leadMax}).`);
  if (s.misses > 0 && s.falseAlarms > 0) out.push("A lower warning threshold catches more events but puts the area under warning on more days. A higher one does the opposite.");
  else if (s.misses > 0) out.push("A lower warning threshold would catch more events, at the price of more days under warning.");
  if (!replay.enoughHistory) out.push("The record is too short to read rates from.");
  else out.push("These counts describe the past record at one grid point. They are a guide to the trade-off, not a promise about next season.");
  return out;
}
