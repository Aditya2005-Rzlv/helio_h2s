// HELIOS Next — warning rule design checks.   npx tsx scripts/verify-next-warningtriggers.ts
// Offline: pure functions on hand-computed series, the saved real Open-Meteo archive sample
// (data/next/india_warning_sample.json) and the route's input checks, which need no network.
// LIVE (only with --live): one call to the Open-Meteo archive through the route; reported as SKIPPED if it cannot be reached.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { HEAT_BANDS, RAIN_BANDS, buildGrid, parseArchiveResponse } from "../lib/next/india/warning";
import { INDIA_CITIES } from "../lib/india/cities";
import {
  DEFAULT_RULES, DEFAULT_SWEEP, MIN_YEARS_FOR_RATES, REPLAY_YEARS, RULE_LIMITS, SUMMARY_BASIS, WarningRuleError,
  continuousSeries, costLine, countsByYear, dayIso, dayNumber, describeEvent, describeRule, explainWarningReplay, packArchive, replayPeriod,
  replayWarningRule, seriesFromArchive, sweepList, sweepWarningThresholds, triggerDays, unpackArchive, validateRule,
  type WarningDay, type WarningRule, type WarningSummary,
} from "../lib/next/warningTriggers";

let passed = 0, failed = 0, skipped = 0;
function check(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ok    ${name}`); }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e instanceof Error ? e.message : e}`); }
}
function skip(why: string) { skipped++; console.log(`  SKIPPED  ${why}`); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
const eq = (a: unknown, b: unknown, what: string) => assert(JSON.stringify(a) === JSON.stringify(b), `${what}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
const near = (a: number | null, b: number, eps = 1e-9) => a != null && Math.abs(a - b) <= eps;
const throws = (fn: () => unknown, type?: Function) => { try { fn(); return false; } catch (e) { return type ? e instanceof type : true; } };

/** A record starting 1 Mar 2024 with one value a day; the rule and the event read the same value. */
const START = dayNumber("2024-03-01")!;
const days = (values: (number | null)[]): WarningDay[] => values.map((v, i) => ({ date: dayIso(START + i), signal: v, observed: v }));
const date = (i: number) => dayIso(START + i);
const heat = (over: Partial<WarningRule> = {}): WarningRule => ({ hazard: "heat", variable: "apparentMax", threshold: 38, days: 2, eventThreshold: 40, leadDays: 2, ...over });
const rain = (over: Partial<WarningRule> = {}): WarningRule => ({ hazard: "rain", variable: "rainMm", threshold: 30, days: 1, eventThreshold: 64.5, leadDays: 2, ...over });
const arithmetic = (s: WarningSummary) => s.ahead + s.late + s.falseAlarms === s.warnings && s.hits + s.misses === s.events;

// Day:        0   1   2   3   4   5   6   7   8   9  10  11  12  13  14  15  16  17  18  19  20  21
const HEAT = [30, 38, 39, 41, 42, 36, 30, 38, 38, 35, 33, 30, 41, 30, 39, 40, 41, 30, 30, 30, 30, 30];
// Event days (>= 40): 3-4, 12, 15-16  →  three events, beginning on days 3, 12 and 15.

console.log("Dates and the daily record");
check("dayNumber accepts real calendar dates only and dayIso reverses it", () => {
  assert(dayNumber("2024-02-29") != null && dayNumber("2023-02-29") == null && dayNumber("2024-13-01") == null && dayNumber("1 March") == null && dayNumber(20240301) == null, "bad date accepted or good one refused");
  assert(dayIso(dayNumber("2024-02-29")!) === "2024-02-29" && dayNumber("2024-03-01")! - dayNumber("2024-02-28")! === 2, "leap day arithmetic wrong");
});
check("continuousSeries sorts, fills missing calendar days with empty rows, refuses duplicates and bad dates", () => {
  const s = continuousSeries([{ date: "2024-03-05", signal: 2, observed: 2 }, { date: "2024-03-02", signal: 1, observed: 1 }]);
  eq(s.map((d) => d.date), ["2024-03-02", "2024-03-03", "2024-03-04", "2024-03-05"], "dates");
  eq(s.map((d) => d.signal), [1, null, null, 2], "values");
  assert(throws(() => continuousSeries([{ date: "2024-03-02", signal: 1, observed: 1 }, { date: "2024-03-02", signal: 2, observed: 2 }])), "duplicate date accepted");
  assert(throws(() => continuousSeries([{ date: "2024-02-30", signal: 1, observed: 1 }])), "impossible date accepted");
  eq(continuousSeries([{ date: "2024-03-02", signal: NaN, observed: Infinity }]), [{ date: "2024-03-02", signal: null, observed: null }], "non-finite values");
  eq(continuousSeries([]), [], "empty record");
});
check("replayPeriod: ten years ending a week before today, no day counted twice", () => {
  eq(replayPeriod("2026-11-29"), { start: "2016-11-23", end: "2026-11-22" }, "period");
  eq(replayPeriod("2024-03-07", 1, 7), { start: "2023-03-02", end: "2024-02-29" }, "leap-day end");
  assert(throws(() => replayPeriod("today")) && throws(() => replayPeriod("2026-11-29", 0)) && throws(() => replayPeriod("2026-11-29", 2, -1)), "bad period input accepted");
});
check("packArchive and unpackArchive carry every value through, including gaps", () => {
  const a = [{ date: "2024-03-01", tMax: 30.1, apparentMax: 33.4, rainMm: 0 }, { date: "2024-03-03", tMax: 31, apparentMax: null, rainMm: 12.5 }];
  const p = packArchive(a);
  eq(p, { start: "2024-03-01", tMax: [30.1, null, 31], apparentMax: [33.4, null, null], rainMm: [0, null, 12.5] }, "packed");
  eq(unpackArchive(p), [a[0], { date: "2024-03-02", tMax: null, apparentMax: null, rainMm: null }, a[1]], "unpacked");
  assert(throws(() => unpackArchive({ start: "2024-03-01", tMax: [1, 2], apparentMax: [1], rainMm: [1, 2] })) && throws(() => unpackArchive({ start: "x", tMax: [1], apparentMax: [1], rainMm: [1] })), "unreadable record accepted");
  eq(unpackArchive(packArchive([])), [], "empty record");
});

console.log("Rules: refusal");
check("the starting rules are valid and their event thresholds are the grid's High and Heavy band edges", () => {
  assert(validateRule(DEFAULT_RULES.heat).ok && validateRule(DEFAULT_RULES.rain).ok, "a starting rule is invalid");
  assert(DEFAULT_RULES.heat.eventThreshold === HEAT_BANDS[2].minC && HEAT_BANDS[2].band === "High" && DEFAULT_RULES.rain.eventThreshold === RAIN_BANDS[2].min24 && RAIN_BANDS[2].band === "Heavy", "event thresholds drifted from the bands");
});
const BAD: [string, unknown, RegExp][] = [
  ["not an object", "heat at 40", /object/],
  ["null", null, /object/],
  ["a list", [heat()], /object/],
  ["unknown hazard", { ...heat(), hazard: "wind" }, /hazard/],
  ["rain variable on a heat rule", heat({ variable: "rainMm" }), /variable/],
  ["temperature on a rain rule", rain({ variable: "tMax" }), /variable/],
  ["threshold as text", { ...heat(), threshold: "38" }, /threshold must be a number/],
  ["threshold NaN", heat({ threshold: NaN }), /threshold must be a number/],
  ["heat threshold above the limit", heat({ threshold: 60 }), /threshold must be between 25 and 50/],
  ["rain threshold of zero", rain({ threshold: 0 }), /threshold must be between 1 and 400/],
  ["event threshold missing", { ...heat(), eventThreshold: undefined }, /eventThreshold must be a number/],
  ["event threshold below the limit", heat({ eventThreshold: 10 }), /eventThreshold must be between/],
  ["half a day", heat({ days: 1.5 }), /days must be a whole number/],
  ["zero days", heat({ days: 0 }), /days must be a whole number/],
  ["rain window of 4 days", rain({ days: 4 }), /days must be a whole number from 1 to 3/],
  ["lead of 0 days", heat({ leadDays: 0 }), /leadDays/],
  ["lead of 8 days", heat({ leadDays: 8 }), /leadDays/],
];
for (const [name, rule, why] of BAD) {
  check(`refused: ${name}`, () => {
    const c = validateRule(rule);
    assert(!c.ok, "accepted");
    assert(c.ok === false && c.errors.some((e) => why.test(e)), `reasons do not mention it: ${c.ok === false ? c.errors.join(" | ") : ""}`);
    assert(throws(() => replayWarningRule(days(HEAT), rule), WarningRuleError) && throws(() => sweepWarningThresholds(days(HEAT), rule), WarningRuleError), "replay or sweep ran a refused rule");
  });
}
check("a rule with several faults lists each of them and nothing is clamped", () => {
  const c = validateRule({ hazard: "heat", variable: "apparentMax", threshold: 99, days: 9, eventThreshold: 40, leadDays: 30 });
  assert(c.ok === false && c.errors.length === 3, `expected 3 reasons, got ${c.ok === false ? c.errors.length : 0}`);
  const ok = validateRule({ ...heat({ threshold: 37.5 }), extra: "ignored" });
  assert(ok.ok && ok.rule.threshold === 37.5 && !("extra" in ok.rule), "valid rule changed on the way through");
});

console.log("Trigger days");
check("heat: every one of N days running must be at or above the threshold", () => {
  const t = triggerDays(days(HEAT), heat());
  eq(t.fired.flatMap((f, i) => (f ? [i] : [])), [2, 3, 4, 8, 15, 16], "days the 2-day rule held");
  assert(!t.evaluable[0] && t.evaluable.slice(1).every(Boolean), "first day should be the only one that cannot be checked");
  eq(triggerDays(days(HEAT), heat({ days: 1 })).fired.flatMap((f, i) => (f ? [i] : [])), [1, 2, 3, 4, 7, 8, 12, 14, 15, 16], "days the 1-day rule held");
  eq(triggerDays(days([38, 38, 37.9, 38]), heat({ days: 2 })).fired, [false, true, false, false], "at-or-above edge");
});
check("rain: the total over the window is compared, and a missing day blocks the check", () => {
  eq(triggerDays(days([10, 25, 4, 0, 30]), rain({ days: 2 })).fired, [false, true, false, false, true], "2-day totals 35, 29, 4, 30");
  eq(triggerDays(days([0.1, 0.2, 29.7]), rain({ days: 3 })).fired, [false, false, true], "0.1 + 0.2 + 29.7 must count as 30.0");
  const t = triggerDays(days([40, null, 40, 40]), rain({ days: 2 }));
  eq(t.evaluable, [false, false, false, true], "days that can be checked around a gap");
  eq(t.fired, [false, false, false, true], "fired around a gap");
});

console.log("Hits, false alarms, misses and lead time (hand-computed)");
check("2 days at 38 or above, event at 40, in force 2 days: 3 warnings (1 ahead, 1 late, 1 false alarm), 3 events (1 hit, 2 misses)", () => {
  const r = replayWarningRule(days(HEAT), heat());
  eq(r.warnings.map((w) => [w.issued, w.lastTrigger, w.inForceFrom, w.inForceTo, w.daysInForce, w.outcome]), [
    [date(2), date(4), date(3), date(6), 4, "ahead"], // held on days 2-4, in force 3-6, the event beginning on day 3 falls inside
    [date(8), date(8), date(9), date(10), 2, "false_alarm"], // nothing at 40 or above on days 8-10
    [date(15), date(16), date(16), date(18), 3, "late"], // first held on day 15, the day the event began
  ], "warnings");
  eq(r.events.map((e) => [e.onset, e.end, e.days, e.peak, e.outcome, e.warnedOn, e.leadDays]), [
    [date(3), date(4), 2, 42, "warned", date(2), 1],
    [date(12), date(12), 1, 41, "missed", null, null], // the rule held on neither day 10 nor day 11
    [date(15), date(16), 2, 41, "missed", null, null], // the rule held on neither day 13 nor day 14
  ], "events");
  const s = r.summary;
  eq([s.warnings, s.ahead, s.late, s.falseAlarms, s.openWarnings], [3, 1, 1, 1, 0], "warning counts");
  eq([s.events, s.hits, s.misses, s.eventsNotTested], [3, 1, 2, 0], "event counts");
  assert(near(s.hitRate, 1 / 3) && near(s.falseAlarmRate, 1 / 3), `rates ${s.hitRate}, ${s.falseAlarmRate}`);
  eq([s.daysInRecord, s.daysTested, s.daysInForce, s.falseAlarmDays], [22, 21, 9, 2], "day counts");
  eq([s.leadMedian, s.leadMin, s.leadMax], [1, 1, 1], "lead time");
  assert(arithmetic(s) && r.period?.start === date(0) && r.period.end === date(21) && r.basis === "modelled", "summary does not add up");
});
check("1 day at 38 or above: 4 warnings, 2 hits with leads of 2 and 1 days, 1 miss", () => {
  const r = replayWarningRule(days(HEAT), heat({ days: 1 }));
  eq(r.warnings.map((w) => [w.issued, w.lastTrigger, w.outcome]), [[date(1), date(4), "ahead"], [date(7), date(8), "false_alarm"], [date(12), date(12), "late"], [date(14), date(16), "ahead"]], "warnings");
  eq(r.events.map((e) => [e.onset, e.outcome, e.warnedOn, e.leadDays]), [[date(3), "warned", date(1), 2], [date(12), "missed", null, null], [date(15), "warned", date(14), 1]], "events");
  const s = r.summary;
  eq([s.hits, s.misses, s.falseAlarms, s.late, s.leadMedian, s.leadMin, s.leadMax], [2, 1, 1, 1, 1.5, 1, 2], "summary");
  assert(near(s.hitRate, 2 / 3) && near(s.falseAlarmRate, 1 / 4) && arithmetic(s), "rates");
});
check("a longer time in force turns the miss into a hit, and lead counts from the day the warning was issued", () => {
  const r = replayWarningRule(days(HEAT), heat({ days: 1, leadDays: 4 }));
  const e = r.events.find((x) => x.onset === date(12))!;
  eq([e.outcome, e.warnedOn, e.leadDays], ["warned", date(7), 5], "event on day 12"); // warning issued day 7, last held day 8, in force to day 12
  // The warning issued on day 12 came with that day's event already under way, but it is in force on days 13-16, so it is ahead of the event beginning on day 15.
  eq(r.warnings.map((w) => [w.issued, w.outcome]), [[date(1), "ahead"], [date(7), "ahead"], [date(12), "ahead"], [date(14), "ahead"]], "warnings");
  const e15 = r.events.find((x) => x.onset === date(15))!;
  eq([e15.warnedOn, e15.leadDays], [date(12), 3], "event on day 15 takes the earliest warning in force");
  eq([r.summary.hits, r.summary.misses, r.summary.falseAlarms, r.summary.leadMax], [3, 0, 0, 5], "summary");
});
check("the warning threshold at the event threshold with a 1-day rule can only be late, and the notes say so", () => {
  const r = replayWarningRule(days([30, 41, 42, 30, 30, 30, 30]), heat({ days: 1, threshold: 40 }));
  eq([r.summary.warnings, r.summary.late, r.summary.hits, r.summary.misses], [1, 1, 0, 1], "counts");
  assert(r.notes.some((n) => /not below the event threshold/.test(n)), "no note about the threshold order");
});
check("an event on the first day is not scored; a warning still in force at the end of the record is left open", () => {
  const r = replayWarningRule(days([41, 30, 30, 30, 30, 38, 38]), heat());
  eq(r.events.map((e) => e.outcome), ["not_tested"], "event at the start");
  eq(r.warnings.map((w) => [w.issued, w.outcome, w.daysInForce]), [[date(6), "open", 0]], "warning at the end");
  eq([r.summary.events, r.summary.eventsNotTested, r.summary.warnings, r.summary.openWarnings, r.summary.hitRate, r.summary.falseAlarmRate], [0, 1, 0, 1, null, null], "summary");
  assert(r.notes.some((n) => /left out of the counts/.test(n)), "notes do not mention what was left out");
});
check("a missing value splits an event and blocks the rule on the days that need it", () => {
  const r = replayWarningRule(days([30, 38, 38, 41, null, 41, 30, 30, 30, 30]), heat());
  eq(r.events.map((e) => [e.onset, e.outcome, e.leadDays]), [[date(3), "warned", 1], [date(5), "warned", 3]], "events"); // one warning (days 2-3, in force to day 5) covers both
  eq(r.warnings.map((w) => [w.issued, w.lastTrigger, w.outcome, w.eventOnsets]), [[date(2), date(3), "ahead", [date(3), date(5)]]], "warnings");
  eq(r.summary.daysTested, 7, "days tested"); // not day 0, and not days 4 and 5, whose 2-day windows include the gap
});
check("rain: 30 mm in a day warns, 64.5 mm in a day is the event", () => {
  //             0   1   2   3   4   5   6   7   8   9  10  11
  const mm = [0, 35, 70, 0, 0, 0, 31, 0, 0, 0, 80, 0];
  const r = replayWarningRule(days(mm), rain());
  eq(r.warnings.map((w) => [w.issued, w.lastTrigger, w.outcome]), [[date(1), date(2), "ahead"], [date(6), date(6), "false_alarm"], [date(10), date(10), "late"]], "warnings");
  eq(r.events.map((e) => [e.onset, e.peak, e.outcome, e.leadDays]), [[date(2), 70, "warned", 1], [date(10), 80, "missed", null]], "events");
  assert(near(r.summary.hitRate, 0.5) && near(r.summary.falseAlarmRate, 1 / 3) && r.notes.some((n) => /not floods/.test(n)), "rain summary or notes");
});
check("a record with no event and no warning gives zero counts and no rates", () => {
  const s = replayWarningRule(days(Array(30).fill(28)), heat()).summary;
  eq([s.warnings, s.events, s.hits, s.misses, s.falseAlarms, s.daysInForce, s.hitRate, s.falseAlarmRate, s.leadMedian], [0, 0, 0, 0, 0, 0, null, null, null], "summary");
  eq(replayWarningRule([], heat()).summary.daysInRecord, 0, "empty record");
  eq(explainWarningReplay(replayWarningRule([], heat())), ["There is no daily record to test this rule on."], "empty wording");
});
check("replay does not change its inputs and gives the same answer twice", () => {
  const s = days(HEAT), rule = heat(), before = JSON.stringify([s, rule]);
  const a = replayWarningRule(s, rule), b = replayWarningRule(s, rule);
  assert(JSON.stringify([s, rule]) === before && JSON.stringify(a) === JSON.stringify(b), "input changed or result not repeatable");
});

console.log("Threshold sweep");
/** A fixed test record of just over three years: a seasonal curve plus a repeatable wobble. Used only here to exercise the sweep. */
function testRecord(kind: "heat" | "rain"): WarningDay[] {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const values = Array.from({ length: 1100 }, (_, i) => {
    const season = Math.sin(((i % 365) / 365) * 2 * Math.PI);
    if (kind === "heat") return Math.round((34 + 7 * season + (rnd() - 0.5) * 6) * 10) / 10;
    const wet = season < -0.3 && rnd() < 0.45;
    return wet ? Math.round(rnd() * rnd() * 160 * 10) / 10 : 0;
  });
  return days(values);
}
check("sweep is sorted, drops thresholds outside the limits and repeats, and each row equals a single replay", () => {
  const s = days(HEAT);
  const sweep = sweepWarningThresholds(s, heat(), [40, 36, 38, 38, 99, NaN, 20]);
  eq(sweep.map((x) => x.threshold), [36, 38, 40], "thresholds");
  for (const row of sweep) eq(row, replayWarningRule(s, heat({ threshold: row.threshold })).summary, `row at ${row.threshold}`);
  eq(sweepWarningThresholds(s, heat()).map((x) => x.threshold), DEFAULT_SWEEP.heat, "default heat sweep");
  assert(sweepList(heat({ threshold: 37.5 })).includes(37.5) && sweepList(heat()).length === DEFAULT_SWEEP.heat.length, "the chosen threshold is not always a sweep point");
});
check("hand-computed sweep on the 22-day record: hits 1, 1, 1, 0, 0 as the threshold rises from 36 to 40", () => {
  const sweep = sweepWarningThresholds(days(HEAT), heat(), [36, 37, 38, 39, 40]);
  // 36: holds on 2-5, 8, 15-16 → the event of day 3 is caught (lead 1); 37 is the same without day 5.
  // 39: holds on 3-4 and 15-16 only, both after their event began. 40: holds on 4 and 16 only.
  eq(sweep.map((x) => [x.threshold, x.hits, x.misses, x.falseAlarms, x.late]), [[36, 1, 2, 1, 1], [37, 1, 2, 1, 1], [38, 1, 2, 1, 1], [39, 0, 3, 0, 2], [40, 0, 3, 0, 2]], "sweep rows");
});
for (const kind of ["heat", "rain"] as const) {
  check(`${kind}: lowering the threshold never loses a hit, never adds a miss and never shortens the days under warning`, () => {
    const record = testRecord(kind), base = kind === "heat" ? heat() : rain();
    for (const d of [1, 2, 3]) for (const lead of [1, 3, 7]) {
      const sweep = sweepWarningThresholds(record, { ...base, days: d, leadDays: lead });
      assert(sweep.length === DEFAULT_SWEEP[kind].length && sweep.every(arithmetic), "sweep incomplete");
      assert(new Set(sweep.map((x) => x.events + x.eventsNotTested)).size === 1, "the number of events changed with the warning threshold");
      assert(sweep[0].events > 5, `test record has too few events (${sweep[0].events}) to mean anything`);
      for (let i = 1; i < sweep.length; i++) {
        const lo = sweep[i - 1], hi = sweep[i];
        assert(lo.hits >= hi.hits && lo.misses <= hi.misses && lo.daysInForce >= hi.daysInForce, `days ${d}, lead ${lead}: ${lo.threshold} → ${hi.threshold} broke the order (hits ${lo.hits} → ${hi.hits}, days ${lo.daysInForce} → ${hi.daysInForce})`);
        assert((lo.hitRate ?? 0) >= (hi.hitRate ?? 0), "hit rate rose with the threshold");
      }
      assert(sweep[0].hits > sweep[sweep.length - 1].hits, "the sweep shows no trade-off on the test record");
    }
  });
}
check("a longer time in force never loses a hit", () => {
  const record = testRecord("heat");
  let last = -1;
  for (let lead = RULE_LIMITS.leadMin; lead <= RULE_LIMITS.leadMax; lead++) {
    const h = replayWarningRule(record, heat({ leadDays: lead })).summary.hits;
    assert(h >= last, `hits fell from ${last} to ${h} at ${lead} days`);
    last = h;
  }
});

console.log("Years, cost and wording");
check("countsByYear puts warnings in the year issued and events in the year they began, and adds up to the summary", () => {
  const record = testRecord("heat"), r = replayWarningRule(record, heat());
  const rows = countsByYear(r);
  eq(rows.map((y) => y.year), [2024, 2025, 2026, 2027], "years"); // 1,100 days from 1 Mar 2024 end on 5 Mar 2027
  const sum = (k: keyof (typeof rows)[number]) => rows.reduce((s, y) => s + y[k], 0);
  eq([sum("warnings"), sum("ahead"), sum("late"), sum("falseAlarms"), sum("events"), sum("hits"), sum("misses")], [r.summary.warnings, r.summary.ahead, r.summary.late, r.summary.falseAlarms, r.summary.events, r.summary.hits, r.summary.misses], "totals");
  const small = countsByYear(replayWarningRule(days(HEAT), heat()));
  eq(small, [{ year: 2024, warnings: 3, ahead: 1, late: 1, falseAlarms: 1, events: 3, hits: 1, misses: 2 }], "22-day record");
});
check("cost line is plain multiplication of an entered figure, and is absent without one", () => {
  const s = replayWarningRule(days(HEAT), heat()).summary;
  const c = costLine(s, 50000)!;
  eq([c.totalInr, c.falseAlarmInr], [9 * 50000, 2 * 50000], "9 days under warning, 2 of them false alarm");
  assert(near(c.perYearInr, (9 * 50000) / (22 / 365.25), 1e-6), "per-year figure");
  assert(costLine(s, 0) === null && costLine(s, -5) === null && costLine(s, NaN) === null && costLine(s, "50000") === null && costLine(s, undefined) === null, "a cost appeared without a usable figure");
  assert(SUMMARY_BASIS.cost === "assumed" && SUMMARY_BASIS.rule === "assumed" && SUMMARY_BASIS.eventDefinition === "assumed", "rule, event definition and cost must be labelled assumed");
  assert((["record", "warnings", "events", "hits", "misses", "falseAlarms", "hitRate", "falseAlarmRate", "lead"] as const).every((k) => SUMMARY_BASIS[k] === "modelled"), "counts on a reanalysis record must be labelled modelled, never measured");
});
check("notes always state the event definition, the missing forecast archive and that the record is not station data", () => {
  for (const r of [replayWarningRule(days(HEAT), heat()), replayWarningRule(testRecord("rain"), rain())]) {
    assert(r.notes.some((n) => /not a record of deaths, illness, flooding or damage/.test(n) && /Hits and misses are measured against it/.test(n)), "event definition note missing");
    assert(r.notes.some((n) => /No archive of past forecasts/.test(n)), "forecast note missing");
    assert(r.notes.some((n) => /not station data/.test(n)), "station note missing");
  }
  assert(/38 °C for 2 days running/.test(describeRule(heat())) && /over one day is at or above 30 mm/.test(describeRule(rain())), "rule sentence wrong");
  assert(/at or above 40 °C/.test(describeEvent(heat())) && /64.5 mm/.test(describeEvent(rain())), "event sentence wrong");
});
check("a record under three years is flagged as too short for rates; three years is not", () => {
  const short = replayWarningRule(days(HEAT), heat()), long = replayWarningRule(testRecord("heat"), heat());
  assert(!short.enoughHistory && short.notes.some((n) => /fewer than the 3 needed/.test(n)) && explainWarningReplay(short).some((x) => /too short/.test(x)), "short record not flagged");
  assert(long.enoughHistory && long.summary.daysTested / 365.25 >= MIN_YEARS_FOR_RATES && !long.notes.some((n) => /fewer than/.test(n)), "three-year record flagged");
  const text = explainWarningReplay(long).join(" ");
  assert(text.includes(`${long.summary.warnings} warning`) && text.includes(`${long.summary.events} event`) && /not a promise/.test(text), "wording does not carry the counts");
});

console.log("Saved real archive sample (data/next/india_warning_sample.json)");
const sample = JSON.parse(readFileSync(join(__dirname, "..", "data", "next", "india_warning_sample.json"), "utf8"));
check("the only archive days saved in the repository are one week at one point: enough to check parsing, not to test a rule", () => {
  const a = parseArchiveResponse(sample.archive.response);
  eq(a.length, 7, "days in the saved sample");
  for (const v of ["apparentMax", "tMax", "rainMm"] as const) {
    const s = seriesFromArchive(a, v);
    assert(s.length === 7 && s.every((d, i) => d.signal === a[i][v] && d.observed === a[i][v]), `${v} not carried through`);
  }
  eq(unpackArchive(packArchive(a)), a, "pack and unpack of the real sample");
  const r = replayWarningRule(seriesFromArchive(a, "apparentMax"), DEFAULT_RULES.heat);
  assert(!r.enoughHistory && r.summary.daysInRecord === 7, "a one-week record was treated as enough history");
  console.log(`        ${a[0].date} to ${a[6].date}: feels-like maximum ${Math.max(...a.map((d) => d.apparentMax ?? -99))} °C, wettest day ${Math.max(...a.map((d) => d.rainMm ?? 0))} mm`);
});

async function routeChecks() {
  const { GET } = await import("../app/api/next/warning-triggers/route");
  const call = (qs: string) => GET(new NextRequest(`http://localhost/api/next/warning-triggers?${qs}`));
  console.log("Route input checks (no network)");
  for (const [qs, why] of [["city=atlantis&sample=s0_0", /Unknown city/], ["city=bengaluru", /sample=<id> or cell=<id>/], ["city=bengaluru&sample=s99_99", /Unknown sample point/], ["city=bengaluru&cell=r999c999", /Unknown cell/]] as [string, RegExp][]) {
    const res = await call(qs), body = await res.json();
    check(`400 for ?${qs}`, () => assert(res.status === 400 && why.test(body.error ?? ""), `HTTP ${res.status}: ${body.error}`));
  }
  check("every city has a sample point for the cell at its centre", () => {
    for (const city of INDIA_CITIES) {
      const g = buildGrid(city.bounds);
      const c = g.cells.find((x) => city.center.lat >= x.bounds.south && city.center.lat <= x.bounds.north && city.center.lng >= x.bounds.west && city.center.lng <= x.bounds.east);
      assert(c && g.samples.some((s) => s.id === c.sampleId), `${city.name}: no cell or sample at the centre`);
    }
  });

  if (!process.argv.includes("--live")) { console.log("LIVE archive check not run (add --live to call Open-Meteo once)"); return; }
  console.log("LIVE (Open-Meteo archive through the route)");
  const res = await call("city=delhi-ncr&cell=r18c21"), body = await res.json();
  if (res.status === 502) { skip(`archive not usable right now: ${body.error}`); return; }
  check(`LIVE Delhi NCR: about ${REPLAY_YEARS} years of daily values, replay and sweep run on them`, () => {
    assert(res.status === 200, `HTTP ${res.status}: ${body.error}`);
    const a = unpackArchive(body.days);
    assert(a.length > 365 * REPLAY_YEARS - 5 && a.length <= 366 * REPLAY_YEARS && a[0].date === body.period.start && a[a.length - 1].date === body.period.end, `${a.length} days for ${body.period.start} to ${body.period.end}`);
    const present = a.filter((d) => d.apparentMax != null && d.rainMm != null).length;
    assert(present / a.length > 0.98, `only ${present} of ${a.length} days have values`);
    const r = replayWarningRule(seriesFromArchive(a, "apparentMax"), DEFAULT_RULES.heat);
    assert(r.enoughHistory && arithmetic(r.summary), "replay on the live record failed");
    const sweep = sweepWarningThresholds(seriesFromArchive(a, "apparentMax"), DEFAULT_RULES.heat);
    for (let i = 1; i < sweep.length; i++) assert(sweep[i - 1].hits >= sweep[i].hits, "live sweep not ordered");
    console.log(`        ${body.period.start} to ${body.period.end}, grid point ${body.gridPoint?.lat}, ${body.gridPoint?.lng}`);
    console.log(`        ${explainWarningReplay(r).slice(0, 3).join(" ")}`);
  });
  const again = await call("city=delhi-ncr&cell=r18c21"), againBody = await again.json();
  check("LIVE second call is served from the cache", () => assert(again.status === 200 && againBody.fetchedAt === body.fetchedAt, "record was fetched twice"));
}

routeChecks().catch((e) => { failed++; console.log(`  FAIL  route checks crashed: ${e instanceof Error ? e.stack : e}`); }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped (LIVE)` : ""}`);
  process.exit(failed ? 1 : 0);
});
