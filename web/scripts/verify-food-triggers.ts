// verify-food-triggers.ts: checks for pay-before-the-shock triggers (lib/food/triggers.ts, lib/food/triggerPay.ts).
//
// Run: npx tsx scripts/verify-food-triggers.ts
// No server, no browser and no PayPal: the money path runs against the simulated PayPal client,
// which enforces idempotent writes, one capture per hold and no capture after a void.
// A fired rule waits for a person: only approveTrigger() may capture or pay.

import { promises as fs } from "fs";
import os from "os";
import path from "path";
import type { BacktestYear, FoodDistrict, Range } from "../lib/food/types";
import { simulateFood } from "../lib/food/engine";
import {
  DEFAULT_SWEEP_THRESHOLDS, DEFAULT_TRIGGER_RULE, classifyYear, districtSeries, explainTrigger, normaliseRule, replayTrigger, sweepThresholds, triggerSignal,
} from "../lib/food/triggers";
import type { TriggerOutcome, TriggerRule, TriggerSeriesRow, TriggerSummary } from "../lib/food/triggers";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
async function throws(fn: () => Promise<unknown>, status?: number): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (e: any) {
    return status == null || e?.status === status;
  }
}

// ---- Fixtures ----------------------------------------------------------------------------------

const rng = (p10: number, p50: number, p90: number): Range => ({ p10, p50, p90 });
const SUKHA: FoodDistrict = {
  lgd: 9001, name: "Sukha", state: "Test State", lon: 77, lat: 20,
  pop: 2_000_000, u5: 220_000, rural: 0.8, needT: 360_000, prodT: 250_000, areaHa: 300_000, pdsT: 90_000,
  irrigated: 0.3, rainfed: 0.7, smallMarginal: 0.85, milletsShare: 0.1, pulsesShare: 0.1,
  stunting: 40, underweight: 38, wasting: 18, nutritionRound: "test",
  rain: { neutral: 0, lanina: 8, elnino: -12, elnino_strong: -25 },
  shock: { neutral: rng(-4, 0, 4), lanina: rng(-2, 3, 8), elnino: rng(-16, -9, -2), elnino_strong: rng(-30, -20, -10) },
  years: 20,
};

const row = (year: number, pred: number | null, actual: number, lo: number | null = pred === null ? null : pred - 15, hi: number | null = pred === null ? null : pred + 15): TriggerSeriesRow => ({ year, phase: "Neutral", pred, lo, hi, actual });
/** Two years without a forecast, then one of each outcome at threshold -20 and loss -10, then a spread. */
const SERIES: TriggerSeriesRow[] = [
  row(2006, null, -45), row(2007, null, 12),
  row(2008, -25, -30), // hit
  row(2009, -22, 4), // false alarm
  row(2010, -3, -28), // miss
  row(2011, 6, 9), // quiet
  row(2012, -35, -40), row(2013, -12, -15), row(2014, -8, 2), row(2015, -18, -22), row(2016, 1, -11), row(2017, -28, -6),
];
const RULE: TriggerRule = { ...DEFAULT_TRIGGER_RULE };
const sameSummaryArithmetic = (s: TriggerSummary) =>
  s.hits + s.falseAlarms === s.timesFired && s.hits + s.misses === s.lossYears && s.hits + s.falseAlarms + s.misses + s.quiet === s.yearsTested;

async function main() {
  // ---- Classification ----------------------------------------------------------------------------
  console.log("Outcome classification");
  const table: [number | null, number, TriggerOutcome, boolean, boolean][] = [
    [-25, -30, "hit", true, true],
    [-25, 5, "false_alarm", true, false],
    [-5, -30, "miss", false, true],
    [-5, 5, "quiet", false, false],
    [null, -30, "no_forecast", false, true],
    [null, 5, "no_forecast", false, false],
    [-20, -10, "hit", true, true], // both limits are inclusive
    [-19.9, -9.9, "quiet", false, false],
  ];
  check("truth table: fired or not, loss or not, and no forecast", table.every(([sig, act, o, f, l]) => {
    const c = classifyYear(sig, act, -20, -10);
    return c.outcome === o && c.fired === f && c.realLoss === l;
  }));
  check("the signal is the likely forecast or the low end, and null without a forecast", triggerSignal({ pred: -5, lo: -30 }) === -5 && triggerSignal({ pred: -5, lo: -30 }, "low") === -30 && triggerSignal({ pred: null, lo: null }, "low") === null && triggerSignal({ pred: null, lo: -30 }, "low") === null);

  const rep = replayTrigger(SUKHA, SERIES, RULE);
  const byYear = Object.fromEntries(rep.years.map((y) => [y.year, y]));
  check("replay labels each fixture year as the truth table says", byYear[2008].outcome === "hit" && byYear[2009].outcome === "false_alarm" && byYear[2010].outcome === "miss" && byYear[2011].outcome === "quiet" && byYear[2006].outcome === "no_forecast");
  check("replay keeps every year, oldest first, with phase and forecast range", rep.years.length === SERIES.length && rep.years.every((y, i) => i === 0 || y.year > rep.years[i - 1].year) && byYear[2008].lo === -40 && byYear[2008].phase === "Neutral");
  const lowRep = replayTrigger(SUKHA, SERIES, { ...RULE, useRange: "low" });
  check("comparing the low end fires in every year the likely forecast does, and more", rep.years.every((y) => !y.fired || lowRep.years.find((l) => l.year === y.year)!.fired) && lowRep.summary.timesFired > rep.summary.timesFired);

  // ---- No-forecast years ---------------------------------------------------------------------------
  console.log("Years without a forecast");
  const s = rep.summary;
  check("years without a forecast never fire and are left out of every count", rep.years.filter((y) => y.pred === null).every((y) => !y.fired && y.outcome === "no_forecast" && y.costInr === 0 && y.peopleProtected === 0) && s.yearsTested === 10 && s.yearsWithoutForecast === 2 && sameSummaryArithmetic(s));
  const loose = replayTrigger(SUKHA, SERIES, { ...RULE, thresholdPct: 0, lossPct: 0 }).summary;
  check("a 2006 loss with no forecast is not counted as a miss, at any threshold", loose.yearsTested === 10 && loose.lossYears === SERIES.filter((r) => r.pred !== null && r.actual <= 0).length);
  const none = replayTrigger(SUKHA, SERIES.slice(0, 2), RULE);
  check("a record with no forecast at all: nothing tested, rates are null, and the text says so", none.summary.yearsTested === 0 && none.summary.hitRate === null && none.summary.falseAlarmRate === null && none.summary.totalCostInr === 0 && /cannot be tested/.test(explainTrigger(none.summary).join(" ")));

  // ---- Cost and people -----------------------------------------------------------------------------
  console.log("Cost and people protected");
  check("cost and people protected are zero in every year the rule did not fire", rep.years.filter((y) => !y.fired).every((y) => y.costInr === 0 && y.peopleProtected === 0));
  check("a fired year has a cost", rep.years.filter((y) => y.fired).length > 0 && rep.years.filter((y) => y.fired).every((y) => y.costInr > 0));
  const direct = simulateFood({ ...SUKHA, shock: { ...SUKHA.shock, neutral: rng(-30, -30, -30) } }, { scenario: "neutral" }, [RULE.decision]);
  check("a fired year uses the food engine on the yield change that really happened", byYear[2008].costInr === direct.totalCostInr && byYear[2008].peopleProtected === direct.peopleProtected, `${byYear[2008].peopleProtected} vs ${direct.peopleProtected}`);
  check("a payment ahead of a deep loss protects people; one ahead of a good year protects nobody", byYear[2008].peopleProtected > 0 && byYear[2009].peopleProtected === 0);
  check("the district passed in is not changed by the replay", SUKHA.shock.neutral.p50 === 0 && SUKHA.shock.neutral.p10 === -4);
  const zeroCash = replayTrigger(SUKHA, SERIES, { ...RULE, decision: { kind: "cash_transfer", inrPerHousehold: 0, groups: ["rural_labour"] } }).summary;
  check("a payment of zero costs nothing and protects nobody, so cost per person is null", zeroCash.totalCostInr === 0 && zeroCash.peopleProtected === 0 && zeroCash.costPerPersonProtectedInr === null && zeroCash.timesFired === s.timesFired);

  // ---- Summary arithmetic --------------------------------------------------------------------------
  console.log("Summary");
  const fired = rep.years.filter((y) => y.fired);
  const sumCost = fired.reduce((a, y) => a + y.costInr, 0), sumPeople = fired.reduce((a, y) => a + y.peopleProtected, 0);
  check("counts add up: fired = hits + false alarms; tested = all four outcomes", sameSummaryArithmetic(s) && s.timesFired === fired.length && s.hits === rep.years.filter((y) => y.outcome === "hit").length && s.misses === rep.years.filter((y) => y.outcome === "miss").length);
  check("fixture counts are as built: 4 fired, 2 hits, 2 false alarms, 4 misses, 2 quiet", s.timesFired === 4 && s.hits === 2 && s.falseAlarms === 2 && s.misses === 4 && s.quiet === 2, JSON.stringify([s.timesFired, s.hits, s.falseAlarms, s.misses, s.quiet]));
  check("hit rate = hits / loss years; false alarm rate = false alarms / times fired", s.hitRate === s.hits / (s.hits + s.misses) && s.falseAlarmRate === s.falseAlarms / s.timesFired);
  check("total cost and people protected are the sums over fired years", s.totalCostInr === sumCost && s.peopleProtected === sumPeople);
  check("cost per person protected = total cost / people protected", s.costPerPersonProtectedInr === Math.round(sumCost / sumPeople));
  check("money spent on false alarms is the cost of the false alarm years only", s.falseAlarmCostInr === rep.years.filter((y) => y.outcome === "false_alarm").reduce((a, y) => a + y.costInr, 0) && s.falseAlarmCostInr > 0 && s.falseAlarmCostInr < s.totalCostInr);
  const never = replayTrigger(SUKHA, SERIES, { ...RULE, thresholdPct: -40 }).summary;
  check("a rule that never fires: no cost, null false alarm rate, hit rate zero", never.timesFired === 0 && never.totalCostInr === 0 && never.falseAlarmRate === null && never.hitRate === 0 && never.costPerPersonProtectedInr === null);

  // ---- Thresholds ----------------------------------------------------------------------------------
  console.log("Thresholds");
  const sweep = sweepThresholds(SUKHA, SERIES, RULE, DEFAULT_SWEEP_THRESHOLDS);
  const stepsOk = (f: (a: TriggerSummary, b: TriggerSummary) => boolean) => sweep.every((x, i) => i === 0 || f(sweep[i - 1], x));
  check("sweep returns one summary per threshold, lowest first", sweep.length === DEFAULT_SWEEP_THRESHOLDS.length && stepsOk((a, b) => a.thresholdPct < b.thresholdPct));
  check("a lower threshold never fires more often", stepsOk((a, b) => a.timesFired <= b.timesFired));
  check("along the sweep, misses never rise and false alarms and cost never fall", stepsOk((a, b) => a.misses >= b.misses && a.falseAlarms <= b.falseAlarms && a.totalCostInr <= b.totalCostInr));
  check("every sweep summary adds up and tests the same years", sweep.every((x) => sameSummaryArithmetic(x) && x.yearsTested === s.yearsTested && x.lossYears === s.lossYears));
  check("the sweep at the rule's own threshold equals the replay summary", JSON.stringify(sweep.find((x) => x.thresholdPct === RULE.thresholdPct)) === JSON.stringify(s));
  check("sweep sorts and de-duplicates the thresholds it is given", sweepThresholds(SUKHA, SERIES, RULE, [0, -20, -20, -40]).map((x) => x.thresholdPct).join() === "-40,-20,0");
  const subset = [-40, -30, -20, -10, 0].every((t) => {
    const a = replayTrigger(SUKHA, SERIES, { ...RULE, thresholdPct: t }).years, b = replayTrigger(SUKHA, SERIES, { ...RULE, thresholdPct: t - 5 }).years;
    return b.every((y, i) => !y.fired || a[i].fired);
  });
  check("years fired at a lower threshold are a subset of those at a higher one", subset);

  // ---- Rule input and wording ----------------------------------------------------------------------
  console.log("Rule input and wording");
  const n = normaliseRule({ thresholdPct: -500, lossPct: 30, useRange: "sideways", decision: { kind: "cash_transfer", inrPerHousehold: -5, groups: ["urban_poor", "nobody"] } });
  check("a rule from outside is kept inside its limits", n.thresholdPct === -40 && n.lossPct === 0 && n.useRange === "likely" && n.decision.kind === "cash_transfer" && n.decision.inrPerHousehold === 0 && n.decision.groups.join() === "urban_poor");
  const d = normaliseRule(null);
  check("an empty rule becomes the default: -20, likely forecast, cash transfer, loss -10", d.thresholdPct === -20 && d.useRange === "likely" && d.lossPct === -10 && d.decision.kind === "cash_transfer");
  const text = explainTrigger(s).join(" ");
  check("the explanation carries the summary's own numbers", text.includes(`${s.yearsTested} past years`) && text.includes(s.totalCostInr.toLocaleString("en-IN")) && text.includes(`${s.hits} of them`) && text.includes(`missed ${s.misses}`));
  const all = [text, rep.notes.join(" "), explainTrigger(never).join(" "), explainTrigger(none.summary).join(" ")].join(" ");
  check("wording: modelled and assumed are said, no em dash, no NaN or undefined", /modelled/.test(all) && /assumed/.test(rep.notes.join(" ")) && /household/.test(rep.notes.join(" ")) && !/\u2014|NaN|undefined|Infinity/.test(all));
  check("the replay is labelled modelled", rep.basis === "modelled");

  // ---- Real data -----------------------------------------------------------------------------------
  console.log("Real data");
  const root = path.join(__dirname, "..");
  const districts = JSON.parse(await fs.readFile(path.join(root, "data/food/districts.json"), "utf8")) as FoodDistrict[];
  const backtest = JSON.parse(await fs.readFile(path.join(root, "data/food/backtest.json"), "utf8")) as BacktestYear[];
  check("districts and backtest load", districts.length > 100 && backtest.length >= 20);
  const bhilwara = districts.find((x) => x.name === "Bhilwara");
  check("Bhilwara is in the district file", !!bhilwara);
  let firingYear = 0, quietYear = 0;
  if (bhilwara) {
    const series = districtSeries(backtest, bhilwara.lgd);
    const r = replayTrigger(bhilwara, series, RULE);
    const firedYears = r.years.filter((y) => y.fired).map((y) => y.year);
    console.log(`       Bhilwara at -20 (likely forecast): fired in ${firedYears.join(", ") || "no year"}; ${r.summary.hits} hits, ${r.summary.falseAlarms} false alarms, ${r.summary.misses} misses over ${r.summary.yearsTested} years`);
    check("Bhilwara replays over its whole record without error", r.years.length === series.length && series.length >= 20 && sameSummaryArithmetic(r.summary));
    check("Bhilwara: no forecast before 2008, a forecast every year from 2008", r.years.every((y) => (y.year < 2008 ? y.outcome === "no_forecast" : y.outcome !== "no_forecast")) && r.summary.yearsTested === r.years.filter((y) => y.year >= 2008).length);
    check("Bhilwara at -20 fires at least once, and every number is finite", firedYears.length > 0 && r.years.every((y) => Number.isFinite(y.costInr) && Number.isInteger(y.peopleProtected) && y.peopleProtected >= 0 && y.peopleProtected <= bhilwara.pop));
    const sw = sweepThresholds(bhilwara, series, RULE);
    check("Bhilwara sweep: fires never fall as the threshold rises", sw.every((x, i) => i === 0 || x.timesFired >= sw[i - 1].timesFired) && sw.every(sameSummaryArithmetic));
    firingYear = firedYears[0] ?? 0;
    quietYear = r.years.find((y) => y.outcome !== "no_forecast" && !y.fired)?.year ?? 0;
  }
  let bad = 0;
  for (const dist of districts.slice(0, 60)) {
    const r = replayTrigger(dist, districtSeries(backtest, dist.lgd), RULE);
    if (!sameSummaryArithmetic(r.summary) || r.years.some((y) => !Number.isFinite(y.costInr) || !Number.isFinite(y.peopleProtected) || (!y.fired && y.costInr !== 0))) bad++;
  }
  check("60 more districts replay with sound counts and finite numbers", bad === 0, `${bad} bad`);

  // ---- Payment path (simulated PayPal) -------------------------------------------------------------
  console.log("Payment path");
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "helios-food-triggers-"));
  process.env.FOOD_TRIGGER_DATA_DIR = tmp;
  const { SimulatedPayPal, setPayApi } = await import("../lib/next/pay/paypal");
  const pay = await import("../lib/food/triggerPay");
  const sim = new SimulatedPayPal();
  setPayApi(sim);
  const ops = (op: string) => sim.writes.filter((w) => w.op === op).length;
  const stored = async (id: string) => JSON.parse(await fs.readFile(path.join(tmp, `${id}.json`), "utf8"));
  try {
    if (!bhilwara || !firingYear || !quietYear) {
      check("a firing year and a quiet year exist for the payment checks", false);
    } else {
      const lgd = bhilwara.lgd;
      check("arming needs a district, a payee email and a sane test amount", (await throws(() => pay.armTrigger({ lgd: -1, rule: RULE, payeeEmail: "a@example.com" }), 404)) && (await throws(() => pay.armTrigger({ lgd, rule: RULE, payeeEmail: "nobody" }), 400)) && (await throws(() => pay.armTrigger({ lgd, rule: RULE, payeeEmail: "a@example.com", amountCents: 500000 }), 400)) && ops("order") === 0);

      const a = await pay.armTrigger({ lgd, rule: RULE, amountCents: 500, payeeEmail: "payee@example.com" });
      const auth = await sim.getAuthorization(a.paypal.authorizationId!);
      check("arm places one hold and reads it back", a.state === "armed" && a.mode === "simulated" && ops("order") === 1 && auth.status === "CREATED" && a.paypal.heldCents === 500 && a.paypal.authorizationStatus === "CREATED");
      check("the record is stored, with the amount labelled as a stand-in for the programme budget", (await stored(a.id)).state === "armed" && a.amountBasis === "assumed" && /stands in for the programme budget/.test(a.amountNote) && a.currency === "USD");
      check("the browser view has no owner key and a masked email", !("ownerKey" in pay.triggerView(a)) && !pay.triggerView(a).payeeEmail.includes("payee@"));
      check("acting needs the owner key", (await throws(() => pay.fireTrigger(a.id, "wrong", firingYear), 403)) && (await throws(() => pay.voidTrigger(a.id, "wrong"), 403)) && (await throws(() => pay.getTrigger(a.id, undefined), 403)) && (await throws(() => pay.fireTrigger("0".repeat(24), a.ownerKey, firingYear), 404)));

      const q = await pay.fireTrigger(a.id, a.ownerKey, quietYear);
      check(`fire in ${quietYear}, a year that did not trigger, moves no money`, !q.movedMoney && !q.year.fired && q.record.state === "armed" && ops("capture") === 0 && ops("payout") === 0 && (await sim.getAuthorization(a.paypal.authorizationId!)).status === "CREATED" && /No money moved/.test(q.message));
      const nf = await pay.fireTrigger(a.id, a.ownerKey, 2005);
      check("fire in a year with no forecast moves no money", !nf.movedMoney && nf.year.outcome === "no_forecast" && nf.record.state === "armed" && ops("capture") === 0);
      check("fire in a year outside the record is refused", (await throws(() => pay.fireTrigger(a.id, a.ownerKey, 1990), 400)) && (await throws(() => pay.fireTrigger(a.id, a.ownerKey, "soon"), 400)));
      check("approval without a fired rule is refused, and so is a refusal", (await throws(() => pay.approveTrigger(a.id, a.ownerKey, "officer"), 409)) && (await throws(() => pay.declineTrigger(a.id, a.ownerKey, "officer"), 409)) && ops("capture") === 0 && ops("payout") === 0 && (await stored(a.id)).state === "armed" && (await stored(a.id)).decisions.length === 0);

      // ---- A fired rule waits for a person ----
      const f = await pay.fireTrigger(a.id, a.ownerKey, firingYear);
      const held = async (id: string) => (await sim.getAuthorization((await stored(id)).paypal.authorizationId)).status;
      check(`fire in ${firingYear}, a triggering year, does not pay: it waits for approval`, !f.movedMoney && f.year.fired && f.record.state === "awaiting_approval" && f.record.firedYear === null && ops("capture") === 0 && ops("payout") === 0 && (await held(a.id)) === "CREATED" && /waits for approval/.test(f.message) && /No money/.test(f.message));
      const ev = f.record.pending!;
      const realRow = replayTrigger(bhilwara, districtSeries(backtest, lgd), RULE).years.find((y) => y.year === firingYear)!;
      check("the waiting record carries the evidence: year, forecast, threshold and replay result", !!ev && ev.year === firingYear && ev.forecastPct === realRow.signal && ev.thresholdPct === RULE.thresholdPct && ev.forecastPct <= ev.thresholdPct && ev.outcome === realRow.outcome && ev.actualPct === realRow.actual && ev.pred === realRow.pred && ev.lo === realRow.lo && ev.hi === realRow.hi && ev.comparedWith === "likely");
      check("the browser view shows the evidence and the waiting state in words", pay.triggerView(f.record).pending?.year === firingYear && /Waiting for approval/.test(pay.triggerView(f.record).stateWords) && (await stored(a.id)).state === "awaiting_approval");
      const replayAgain = await pay.fireTrigger(a.id, a.ownerKey, firingYear);
      check("replaying the fired year again still pays nothing", !replayAgain.movedMoney && replayAgain.record.state === "awaiting_approval" && ops("capture") === 0 && ops("payout") === 0);
      check("while waiting, another year cannot be replayed and the hold cannot be cancelled", (await throws(() => pay.fireTrigger(a.id, a.ownerKey, quietYear), 409)) && (await throws(() => pay.voidTrigger(a.id, a.ownerKey), 409)) && ops("void") === 0 && (await held(a.id)) === "CREATED");
      check("approving needs the owner key and a known role", (await throws(() => pay.approveTrigger(a.id, "wrong", "officer"), 403)) && (await throws(() => pay.approveTrigger(a.id, a.ownerKey, "resident"), 400)) && (await throws(() => pay.approveTrigger(a.id, a.ownerKey, undefined), 400)) && (await throws(() => pay.declineTrigger(a.id, "wrong", "officer"), 403)) && (await throws(() => pay.declineTrigger(a.id, a.ownerKey, "nobody"), 400)) && ops("capture") === 0 && (await stored(a.id)).decisions.length === 0);

      const ap = await pay.approveTrigger(a.id, a.ownerKey, "officer");
      check("approval captures the hold and pays", ap.movedMoney && ap.record.state === "paid" && ap.record.firedYear === firingYear && ops("capture") === 1 && ops("payout") === 1 && ap.record.paypal.captureStatus === "COMPLETED" && ap.record.paypal.payoutItemStatus === "SUCCESS" && ap.record.paypal.capturedCents === 500 && /Approved/.test(ap.message));
      const dec = ap.record.decisions;
      check("the approval is in the record: who (role), when, which year", dec.length === 1 && dec[0].action === "approved" && dec[0].role === "officer" && dec[0].roleBasis === "self-declared" && dec[0].year === firingYear && !Number.isNaN(Date.parse(dec[0].at)) && ap.record.events.some((e) => /approved by a district officer/.test(e.text)) && ap.record.replays.some((r) => r.year === firingYear && r.fired && r.movedMoney));
      const again = await pay.approveTrigger(a.id, a.ownerKey, "planner");
      const refire = await pay.fireTrigger(a.id, a.ownerKey, firingYear);
      check("approving or replaying a paid rule again pays nothing more and adds no decision", !again.movedMoney && !refire.movedMoney && again.record.state === "paid" && again.record.decisions.length === 1 && ops("capture") === 1 && ops("payout") === 1);
      check("a paid rule cannot pay for another year, be declined or be cancelled", (await throws(() => pay.fireTrigger(a.id, a.ownerKey, quietYear), 409)) && (await throws(() => pay.voidTrigger(a.id, a.ownerKey), 409)) && (await throws(() => pay.declineTrigger(a.id, a.ownerKey, "officer"), 409)) && ops("void") === 0);
      check("the stored record matches what was returned", (await stored(a.id)).state === "paid" && (await pay.getTrigger(a.id, a.ownerKey)).state === "paid");

      // ---- Decline ----
      const dcl = await pay.armTrigger({ lgd, rule: RULE, payeeEmail: "payee@example.com" });
      await pay.fireTrigger(dcl.id, dcl.ownerKey, firingYear);
      const refused = await pay.declineTrigger(dcl.id, dcl.ownerKey, "planner", "  Rain  arrived\nlate; wait. ");
      check("decline pays nothing and leaves the hold in place", refused.state === "declined" && (await held(dcl.id)) === "CREATED" && ops("capture") === 1 && ops("payout") === 1 && ops("void") === 0 && refused.firedYear === null && refused.pending === null && !refused.paypal.captureId);
      check("the refusal is in the record: role, time, year and reason", refused.decisions.length === 1 && refused.decisions[0].action === "declined" && refused.decisions[0].role === "planner" && refused.decisions[0].year === firingYear && refused.decisions[0].reason === "Rain arrived late; wait." && !Number.isNaN(Date.parse(refused.decisions[0].at)) && (await stored(dcl.id)).state === "declined" && refused.events.some((e) => /declined by a state or national planner/.test(e.text) && /hold was not released/.test(e.text)));
      check("a declined payout cannot be approved, or declined twice", (await throws(() => pay.approveTrigger(dcl.id, dcl.ownerKey, "officer"), 409)) && (await throws(() => pay.declineTrigger(dcl.id, dcl.ownerKey, "officer"), 409)) && ops("capture") === 1 && ops("payout") === 1);
      const quietAfter = await pay.fireTrigger(dcl.id, dcl.ownerKey, quietYear);
      const refired = await pay.fireTrigger(dcl.id, dcl.ownerKey, firingYear);
      check("after a refusal the rule can be replayed; a firing year waits for approval again", quietAfter.record.state === "declined" && !quietAfter.movedMoney && refired.record.state === "awaiting_approval" && !refired.movedMoney && ops("capture") === 1);
      await pay.declineTrigger(dcl.id, dcl.ownerKey, "officer");
      const released = await pay.voidTrigger(dcl.id, dcl.ownerKey);
      check("only cancelling the rule releases a declined hold", released.state === "voided" && (await held(dcl.id)) === "VOIDED" && ops("void") === 1 && released.decisions.length === 2 && ops("capture") === 1);

      /** Replay the firing year, then approve as an officer. */
      const fireAndApprove = async (id: string, key: string) => {
        const fired = await pay.fireTrigger(id, key, firingYear);
        if (fired.movedMoney) throw new Error("a replay moved money");
        return pay.approveTrigger(id, key, "officer");
      };

      const c1 = await pay.armTrigger({ lgd, rule: RULE, payeeEmail: "payee@example.com" });
      await pay.fireTrigger(c1.id, c1.ownerKey, firingYear);
      const both = await Promise.all([pay.approveTrigger(c1.id, c1.ownerKey, "officer"), pay.approveTrigger(c1.id, c1.ownerKey, "officer")]);
      check("two approvals at once capture and pay once", both.every((r) => r.record.state === "paid") && ops("capture") === 2 && ops("payout") === 2 && both.filter((r) => r.movedMoney).length === 1 && (await stored(c1.id)).decisions.length === 1);

      const b = await pay.armTrigger({ lgd, rule: RULE, payeeEmail: "payee@example.com" });
      sim.payoutOutcome = "FAILED";
      const fail = await fireAndApprove(b.id, b.ownerKey);
      check("a failed payout is reported as not paid", fail.record.state === "payout_failed" && /Not paid/.test(fail.message) && !!fail.record.paypal.payoutError && fail.record.paypal.captureStatus === "COMPLETED" && (await stored(b.id)).state === "payout_failed");
      check("after the capture, the payout cannot be declined", (await throws(() => pay.declineTrigger(b.id, b.ownerKey, "officer"), 409)) && (await stored(b.id)).state === "payout_failed");
      sim.payoutOutcome = "SUCCESS";
      const retry = await pay.approveTrigger(b.id, b.ownerKey, "officer");
      check("trying again sends a new payout batch and does not capture twice", retry.record.state === "paid" && retry.record.paypal.payoutTry === 2 && ops("capture") === 3 && ops("payout") === 4 && retry.record.decisions.length === 1);

      const p = await pay.armTrigger({ lgd, rule: RULE, payeeEmail: "payee@example.com" });
      sim.payoutOutcome = "PENDING";
      const pend = await fireAndApprove(p.id, p.ownerKey);
      check("a payout PayPal has not settled is not called paid", pend.record.state === "released" && /Not yet paid/.test(pend.message));
      sim.settlePayout(pend.record.paypal.payoutBatchId!, "SUCCESS");
      check("reading the record again asks PayPal and marks it paid once settled", (await pay.getTrigger(p.id, p.ownerKey)).state === "paid" && ops("payout") === 5);
      sim.payoutOutcome = "SUCCESS";

      const e = await pay.armTrigger({ lgd, rule: RULE, payeeEmail: "payee@example.com" });
      await pay.fireTrigger(e.id, e.ownerKey, firingYear);
      sim.failNext = "capture";
      const capFailed = await throws(() => pay.approveTrigger(e.id, e.ownerKey, "officer"), 502);
      check("a failed capture leaves the rule waiting, the hold in place and nothing paid", capFailed && (await stored(e.id)).state === "awaiting_approval" && (await held(e.id)) === "CREATED" && ops("payout") === 5);
      const finish = await pay.approveTrigger(e.id, e.ownerKey, "officer");
      check("approving again finishes the payment, with one approval on record", finish.record.state === "paid" && ops("payout") === 6 && finish.record.decisions.length === 1);

      const v = await pay.armTrigger({ lgd, rule: RULE, payeeEmail: "payee@example.com" });
      const vd = await pay.voidTrigger(v.id, v.ownerKey);
      check("void releases the hold", vd.state === "voided" && (await sim.getAuthorization(v.paypal.authorizationId!)).status === "VOIDED" && ops("void") === 2);
      check("void twice is safe, and a cancelled rule cannot fire or be approved", (await pay.voidTrigger(v.id, v.ownerKey)).state === "voided" && ops("void") === 2 && (await throws(() => pay.fireTrigger(v.id, v.ownerKey, firingYear), 409)) && (await throws(() => pay.approveTrigger(v.id, v.ownerKey, "officer"), 409)));

      const old = await pay.armTrigger({ lgd, rule: RULE, payeeEmail: "payee@example.com" });
      const raw = await stored(old.id);
      delete raw.pending;
      delete raw.decisions;
      await fs.writeFile(path.join(tmp, `${old.id}.json`), JSON.stringify(raw));
      const capturesBefore = ops("capture");
      const oldFired = await pay.fireTrigger(old.id, old.ownerKey, firingYear);
      check("a record stored before the approval step still waits for approval when it fires", oldFired.record.state === "awaiting_approval" && Array.isArray(oldFired.record.decisions) && !oldFired.movedMoney && ops("capture") === capturesBefore);
      await pay.declineTrigger(old.id, old.ownerKey, "officer");
      await pay.voidTrigger(old.id, old.ownerKey);

      const src = await fs.readFile(path.join(root, "lib/food/triggerPay.ts"), "utf8");
      const body = (name: string) => { const at = src.indexOf(`export const ${name} =`); const end = src.indexOf("\nexport ", at + 10); return src.slice(at, end < 0 ? undefined : end); };
      check("in the code, only approveTrigger captures a hold or sends a payout", /captureAuthorization\(/.test(body("approveTrigger")) && /createPayout\(/.test(body("approveTrigger")) && ["fireTrigger", "declineTrigger", "voidTrigger", "getTrigger"].every((n) => body(n).length > 50 && !/captureAuthorization\(|createPayout\(/.test(body(n))) && (src.match(/captureAuthorization\(/g) ?? []).length === 1 && (src.match(/createPayout\(/g) ?? []).length === 1);
      check("declining calls PayPal for nothing", !/payApi\(|api\./.test(body("declineTrigger")));

      sim.failNext = "order";
      const before = (await fs.readdir(tmp)).length;
      const holdFailed = await throws(() => pay.armTrigger({ lgd, rule: RULE, payeeEmail: "payee@example.com" }), 502);
      const files = await fs.readdir(tmp);
      const last = await Promise.all(files.filter((x) => x.endsWith(".json")).map((x) => stored(x.slice(0, -5))));
      check("a hold that cannot be placed leaves no armed rule", holdFailed && files.length === before + 1 && last.filter((x) => x.fundingError).length === 1 && last.filter((x) => x.fundingError).every((x) => x.state === "voided"));

      const strict = await pay.armTrigger({ lgd, rule: { ...RULE, thresholdPct: -40 }, payeeEmail: "payee@example.com" });
      const strictFire = await pay.fireTrigger(strict.id, strict.ownerKey, firingYear);
      check("the server decides with the armed rule: a stricter rule does not fire in the same year", !strictFire.year.fired === !replayTrigger(bhilwara, districtSeries(backtest, lgd), { ...RULE, thresholdPct: -40 }).years.find((y) => y.year === firingYear)!.fired && !strictFire.movedMoney && (strictFire.year.fired ? strictFire.record.state === "awaiting_approval" : strictFire.record.state === "armed" && (await throws(() => pay.approveTrigger(strict.id, strict.ownerKey, "officer"), 409))));
      check("the PayPal environment guard still refuses anything but the sandbox", (() => {
        setPayApi(null);
        try {
          (require("../lib/next/pay/paypal") as typeof import("../lib/next/pay/paypal")).payApi({ PAYPAL_ENV: "live" });
          return false;
        } catch {
          return true;
        } finally {
          setPayApi(sim);
        }
      })());
    }
  } finally {
    setPayApi(null);
    await fs.rm(tmp, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
