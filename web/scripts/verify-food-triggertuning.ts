// verify-food-triggertuning.ts: checks for trigger tuning (lib/food/triggerTuning.ts).
//
// Run: npx tsx scripts/verify-food-triggertuning.ts
// No server and no browser. Small cases are worked by hand in the comments; the rest runs on the
// real forecast record (data/food/backtest.json).

import { promises as fs } from "fs";
import path from "path";
import districtsJson from "../data/food/districts.json";
import backtestJson from "../data/food/backtest.json";
import type { BacktestYear, FoodDistrict } from "../lib/food/types";
import { DEFAULT_TRIGGER_RULE, classifyYear, districtSeries, replayTrigger, triggerSignal } from "../lib/food/triggers";
import type { TriggerRange, TriggerSeriesRow } from "../lib/food/triggers";
import {
  MIN_BAD_HELD_OUT, MIN_BAD_TRAIN, MIN_BAD_YEARS, MIN_TRAIN_YEARS, TUNING_GRID,
  chooseThreshold, fireProbability, fitLogistic, scoreThreshold, statePool, tuneTrigger, tuningCases, tuningCost,
} from "../lib/food/triggerTuning";
import type { PoolMember, TuningCase, TuningCounts, TuningInput, TuningResult } from "../lib/food/triggerTuning";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const D = districtsJson as unknown as FoodDistrict[];
const B = backtestJson as unknown as BacktestYear[];
const RATIOS = [0.5, 1, 1.5, 2, 3, 4, 5, 7.5, 10];
const RANGES: TriggerRange[] = ["likely", "low"];

const row = (year: number, pred: number | null, actual: number, lo: number | null = pred === null ? null : pred - 10, hi: number | null = pred === null ? null : pred + 10): TriggerSeriesRow => ({ year, phase: "Neutral", pred, lo, hi, actual });
const kase = (year: number, pred: number, actual: number, lgd = 1): TuningCase => ({ lgd, year, pred, lo: pred - 10, hi: pred + 10, actual });
const arithmetic = (c: TuningCounts, ratio: number) =>
  c.hits + c.misses === c.bad && c.hits + c.misses + c.falseFires + c.quiet === c.cases && Math.abs(c.cost - (c.falseFires + ratio * c.misses)) < 1e-9;
const input = (d: FoodDistrict, over: Partial<TuningInput> = {}): TuningInput => ({
  target: { lgd: d.lgd, name: d.name, state: d.state, series: districtSeries(B, d.lgd) },
  badPct: -10, costRatio: 3, current: { thresholdPct: -20, useRange: "likely" }, ...over,
});
const poolOf = (d: FoodDistrict): PoolMember[] => statePool(B, D, d.lgd)!.districts;
const named = (name: string) => D.find((d) => d.name === name)!;

async function main() {
  // ---- The cost-minimising threshold, by hand ----------------------------------------------------
  console.log("Cost-minimising threshold (hand-computed)");
  // Six years, bad at or below -10. Forecast -> outcome: -30 bad, -25 bad, -18 not, -12 bad, -5 not, +2 not.
  //   threshold t        false fires  misses   cost R=1   R=3   R=0.5
  //   t < -30                 0          3        3        9     1.5
  //   -30 <= t < -25          0          2        2        6     1
  //   -25 <= t < -18          0          1        1        3     0.5
  //   -18 <= t < -12          1          1        2        4     1.5
  //   -12 <= t < -5           1          0        1        1     1
  //   -5  <= t <= 0           2          0        2        2     2
  // R=1: lowest cost 1 on -25..-19 and again on -12..-6; the lowest run is -25..-19, its middle -22.
  // R=3: lowest cost 1 on -12..-6 only, middle -9.  R=0.5: lowest cost 0.5 on -25..-19, middle -22.
  const SIX = [kase(2001, -30, -20), kase(2002, -25, -11), kase(2003, -18, 4), kase(2004, -12, -15), kase(2005, -5, 0), kase(2006, 2, 6)];
  const c1 = chooseThreshold(SIX, "likely", -10, 1), c3 = chooseThreshold(SIX, "likely", -10, 3), ch = chooseThreshold(SIX, "likely", -10, 0.5);
  check("ratio 1: middle of the lowest equally good run, -22 from -25..-19, cost 1", c1.thresholdPct === -22 && c1.tiedFrom === -25 && c1.tiedTo === -19 && c1.trainCost === 1, JSON.stringify(c1));
  check("ratio 3: a missed year costs more, so the threshold moves to -9 (run -12..-6), cost 1", c3.thresholdPct === -9 && c3.tiedFrom === -12 && c3.tiedTo === -6 && c3.trainCost === 1, JSON.stringify(c3));
  check("ratio 0.5: -22 again, cost 0.5", ch.thresholdPct === -22 && ch.trainCost === 0.5, JSON.stringify(ch));
  const s22 = scoreThreshold(SIX, -22, "likely", -10, 1), s9 = scoreThreshold(SIX, -9, "likely", -10, 3), s0 = scoreThreshold(SIX, 0, "likely", -10, 3);
  check("scores match the table: -22 gives 2 hits, 1 miss, 0 false fires", s22.hits === 2 && s22.misses === 1 && s22.falseFires === 0 && s22.quiet === 3 && s22.cost === 1);
  check("scores match the table: -9 gives 3 hits, 0 misses, 1 false fire; 0 gives 2 false fires", s9.hits === 3 && s9.misses === 0 && s9.falseFires === 1 && s9.cost === 1 && s0.falseFires === 2 && s0.cost === 2);
  check("cost is false fires plus ratio times misses", tuningCost(2, 3, 2.5) === 9.5 && tuningCost(0, 0, 4) === 0);
  // On the low end of the range (forecast - 10): signals -40 bad, -35 bad, -28 not, -22 bad, -15 not, -8 not.
  // R=3: cost 1 on -22..-16, middle -19.
  const cl = chooseThreshold(SIX, "low", -10, 3);
  check("low end of the range, ratio 3: -19 from -22..-16", cl.thresholdPct === -19 && cl.tiedFrom === -22 && cl.tiedTo === -16, JSON.stringify(cl));
  check("limits are inclusive, as in the replay: a forecast exactly at the threshold fires, an outcome exactly at the definition is bad", (() => {
    const s = scoreThreshold([kase(2001, -20, -10)], -20, "likely", -10, 1);
    return s.hits === 1 && classifyYear(-20, -10, -20, -10).outcome === "hit";
  })());
  check("the grid search agrees with scoring each threshold one by one through the replay's own classifier", RANGES.every((r) => RATIOS.every((ratio) => {
    const c = chooseThreshold(SIX, r, -10, ratio);
    const costs = TUNING_GRID.map((t) => scoreThreshold(SIX, t, r, -10, ratio).cost);
    const best = Math.min(...costs);
    return Math.abs(c.trainCost - best) < 1e-9 && Math.abs(costs[TUNING_GRID.indexOf(c.thresholdPct)] - best) < 1e-9;
  })));
  check("cases without a full forecast are left out", tuningCases(7, [row(2006, null, -30), row(2007, -5, 2, null, 4), row(2008, -5, 2)]).length === 1);

  // ---- Rolling origin, by hand -------------------------------------------------------------------
  console.log("\nRolling origin (hand-computed)");
  // Six years, first split trains on three. Bad at or below -10, ratio 1.
  //   2001 forecast -30 -> -20 bad     2002 -5 -> +3     2003 -15 -> -12 bad
  //   2004 forecast -10 -> +5          2005 -12 -> -25 bad   2006 -20 -> -15 bad
  // Split 1, chosen on 2001-2003 (bad at -30 and -15, not bad at -5): cost 0 on -15..-6, middle -11.
  //   2004: forecast -10 is above -11, no fire, no bad year: quiet.
  // Split 2, chosen on 2001-2004 (adds not bad at -10): cost 0 on -15..-11, middle -13.
  //   2005: forecast -12 is above -13, no fire, bad year: miss.
  // Split 3, chosen on 2001-2005 (adds bad at -12): cost 0 on -12..-11, middle -12.
  //   2006: forecast -20 fires, bad year: hit.
  // Held out 2004-2006: 3 years, 2 bad, 1 hit, 1 miss, 0 false fires, cost 1.
  // A fixed -10 over the same years: 2004 false fire, 2005 hit, 2006 hit: cost 1.
  // The default -20: 2004 quiet, 2005 miss, 2006 hit: cost 1.
  // All six years: bad at -30, -20, -15, -12 and not bad at -10, -5: cost 0 on -12..-11, so -12 for the next season.
  const HAND: TriggerSeriesRow[] = [row(2001, -30, -20), row(2002, -5, 3), row(2003, -15, -12), row(2004, -10, 5), row(2005, -12, -25), row(2006, -20, -15)];
  const handOpts = { minTrainYears: 3, minBadYears: 2, minBadTrain: 1, minBadHeldOut: 1 };
  const hand = tuneTrigger({ target: { lgd: 1, name: "Hand", state: "Test State", series: HAND }, badPct: -10, costRatio: 1, current: { thresholdPct: -10, useRange: "likely" }, options: handOpts });
  const cand = (r: TuningResult, id: string) => r.candidates.find((c) => c.id === id)!;
  check("three splits: chosen -11 on 2001-2003, -13 on 2001-2004, -12 on 2001-2005", hand.splits.length === 3 && hand.splits.map((s) => s.chosenPct).join() === "-11,-13,-12" && hand.splits.map((s) => `${s.trainFrom}-${s.trainTo}>${s.testYear}`).join() === "2001-2003>2004,2001-2004>2005,2001-2005>2006", JSON.stringify(hand.splits));
  const hr = cand(hand, "recommended").heldOut;
  check("held out 2004-2006: 1 hit, 1 miss, 0 false fires, cost 1", hand.heldOut!.from === 2004 && hand.heldOut!.to === 2006 && hr.cases === 3 && hr.bad === 2 && hr.hits === 1 && hr.misses === 1 && hr.falseFires === 0 && hr.cost === 1, JSON.stringify(hr));
  const hc = cand(hand, "current").heldOut, hd = cand(hand, "default").heldOut;
  check("the officer's -10 on the same years: 2 hits, 1 false fire, cost 1", hc.cases === 3 && hc.hits === 2 && hc.falseFires === 1 && hc.misses === 0 && hc.cost === 1, JSON.stringify(hc));
  check("the default -20 on the same years: 1 hit, 1 miss, cost 1", hd.hits === 1 && hd.misses === 1 && hd.falseFires === 0 && hd.cost === 1 && cand(hand, "default").thresholdPct === DEFAULT_TRIGGER_RULE.thresholdPct, JSON.stringify(hd));
  check("next season: -12, chosen on all of 2001-2006", hand.recommended!.thresholdPct === -12 && hand.recommended!.chosenFrom === 2001 && hand.recommended!.chosenTo === 2006 && hand.recommended!.tiedFrom === -12 && hand.recommended!.tiedTo === -11);
  check("stability across the splits: -13 to -11, median -12, three distinct", hand.stability!.min === -13 && hand.stability!.max === -11 && hand.stability!.median === -12 && hand.stability!.distinct === 3 && hand.stability!.steady);
  check("verdicts: the same cost as the officer's threshold and as the default", hand.againstCurrent === "same" && hand.againstDefault === "same");
  check("for scale: never paying costs 2, paying every year costs 1", hand.reference!.neverFireCost === 2 && hand.reference!.alwaysFireCost === 1);
  check("the headline names the first split and the held-out counts", hand.headline.includes("Chosen on 2001–2003, then tested on 2004") && hand.headline.includes("caught 1 of 2 bad years with 0 false fires"), hand.headline);
  check("the sentence about the next season says the number itself is untested", hand.sentences.some((s) => s.includes("has not itself been tested on a later year")));

  // ---- Real record -------------------------------------------------------------------------------
  console.log("\nReal record");
  const rich = D.map((d) => ({ d, r: tuneTrigger(input(d)) })).filter((x) => x.r.status === "recommended");
  const thin = D.map((d) => ({ d, r: tuneTrigger(input(d)) })).filter((x) => x.r.needsPool);
  check("some districts have enough bad years on their own and many do not", rich.length > 20 && thin.length > 100, `${rich.length} alone, ${thin.length} need the state`);
  const sample = [...rich.slice(0, 40), ...thin.slice(0, 40).map((x) => ({ d: x.d, r: tuneTrigger(input(x.d, { pool: poolOf(x.d) })) })).filter((x) => x.r.status === "recommended")];
  check("every candidate is scored on the same held-out cases, and the counts add up", sample.every(({ r }) => r.candidates.length === 5 && r.candidates.every((c) => c.heldOut.cases === r.heldOut!.cases && c.heldOut.bad === r.heldOut!.bad && arithmetic(c.heldOut, r.costRatio) && arithmetic(c.district, r.costRatio) && c.district.cases <= c.heldOut.cases)));
  check("held-out years start after the first training window and each split trains on earlier years only", sample.every(({ r }) => r.splits.length === r.heldOut!.years && r.splits.every((s, i) => s.trainTo < s.testYear && (i === 0 || s.testYear > r.splits[i - 1].testYear)) && r.splits[0].trainCases > 0));
  check(`the first split trains on ${MIN_TRAIN_YEARS} forecast years`, rich.every(({ d, r }) => new Set(tuningCases(d.lgd, districtSeries(B, d.lgd)).filter((k) => k.year < r.splits[0].testYear).map((k) => k.year)).size === MIN_TRAIN_YEARS));
  check("each split's threshold is what the grid search gives on the earlier years alone", rich.slice(0, 25).every(({ d, r }) => {
    const all = tuningCases(d.lgd, districtSeries(B, d.lgd));
    return r.splits.every((s) => chooseThreshold(all.filter((k) => k.year < s.testYear), "likely", -10, 3).thresholdPct === s.chosenPct && chooseThreshold(all.filter((k) => k.year < s.testYear), "low", -10, 3).thresholdPct === s.otherRangeChosenPct);
  }));
  check("held-out counts are the sum, year by year, of scoring each test year with its own split's threshold", rich.slice(0, 25).every(({ d, r }) => {
    const all = tuningCases(d.lgd, districtSeries(B, d.lgd));
    let hits = 0, misses = 0, ff = 0;
    for (const s of r.splits) {
      const c = scoreThreshold(all.filter((k) => k.year === s.testYear), s.chosenPct, "likely", -10, 3);
      hits += c.hits; misses += c.misses; ff += c.falseFires;
    }
    const got = cand(r, "recommended").heldOut;
    return got.hits === hits && got.misses === misses && got.falseFires === ff;
  }));
  check("the officer's row agrees with the existing replay over the held-out years", rich.slice(0, 25).every(({ d, r }) => {
    const rep = replayTrigger(d, districtSeries(B, d.lgd), { ...DEFAULT_TRIGGER_RULE, thresholdPct: -20, lossPct: -10 });
    const ys = rep.years.filter((y) => y.year >= r.heldOut!.from && y.outcome !== "no_forecast");
    const got = cand(r, "current").heldOut;
    return got.hits === ys.filter((y) => y.outcome === "hit").length && got.misses === ys.filter((y) => y.outcome === "miss").length && got.falseFires === ys.filter((y) => y.outcome === "false_alarm").length;
  }));
  check("a recommended threshold is a whole percent the trigger rule accepts", sample.every(({ r }) => TUNING_GRID.includes(r.recommended!.thresholdPct) && TUNING_GRID.includes(r.otherRange!.thresholdPct) && r.recommended!.useRange === "likely" && r.otherRange!.useRange === "low"));
  check("tuning follows the forecast figure the officer's rule uses", (() => {
    const r = tuneTrigger(input(rich[0].d, { current: { thresholdPct: -30, useRange: "low" } }));
    return r.recommended!.useRange === "low" && r.otherRange!.useRange === "likely" && cand(r, "current").useRange === "low" && cand(r, "current").thresholdPct === -30 && r.recommended!.thresholdPct === rich[0].r.otherRange!.thresholdPct;
  })());
  check("the range verdict and the logistic verdict follow from the held-out costs shown", sample.every(({ r }) => {
    const rec = cand(r, "recommended").heldOut.cost, alt = cand(r, "other_range").heldOut.cost, lg = cand(r, "logistic").heldOut.cost;
    return (r.rangeVerdict!.otherIs === "better") === (alt < rec - 1e-9) && r.logistic!.helps === (lg < rec * 0.95 - 1e-9) && r.logistic!.cost === lg;
  }));

  // ---- Test years never influence the choice -----------------------------------------------------
  console.log("\nNo leakage from test years");
  const lenient = { minBadYears: 0, minBadTrain: 0, minBadHeldOut: 0 };
  const leakDistrict = rich[0].d;
  const leakPoolDistrict = thin[0].d;
  const mutate = (series: TriggerSeriesRow[], from: number, f: (r: TriggerSeriesRow) => number): TriggerSeriesRow[] => series.map((r) => (r.year >= from ? { ...r, actual: f(r) } : r));
  const flips: [string, (r: TriggerSeriesRow) => number][] = [["every later year made a disaster", () => -99], ["every later year made a bumper", () => 99], ["later outcomes reversed", (r) => -r.actual - 10]];
  for (const [what, f] of flips) {
    const ok = [leakDistrict].every((d) => {
      const base = tuneTrigger(input(d, { options: lenient }));
      return base.splits.every((cut) => {
        const changed = tuneTrigger(input(d, { options: lenient, target: { lgd: d.lgd, name: d.name, state: d.state, series: mutate(districtSeries(B, d.lgd), cut.testYear, f) } }));
        return base.splits.filter((s) => s.testYear <= cut.testYear).every((s) => {
          const t = changed.splits.find((x) => x.testYear === s.testYear)!;
          return t.chosenPct === s.chosenPct && t.otherRangeChosenPct === s.otherRangeChosenPct && t.trainBad === s.trainBad;
        });
      });
    });
    check(`one district: ${what} leaves every threshold chosen up to that year unchanged`, ok);
  }
  {
    // An empty target forces the pooled path whatever the outcomes are changed to.
    const pool = poolOf(leakPoolDistrict);
    const blank = { lgd: -1, name: "Pool only", state: leakPoolDistrict.state, series: [] as TriggerSeriesRow[] };
    const pooledRun = (members: PoolMember[]) => tuneTrigger({ target: blank, pool: members, badPct: -10, costRatio: 3, current: { thresholdPct: -20, useRange: "likely" }, options: { ...lenient, noLogistic: true } });
    const real = pooledRun(pool);
    const ok = real.status === "recommended" && real.scope === "state_pool" && real.poolRecord!.districts > 1 && flips.every(([, f]) => real.splits.every((cut) => {
      const changed = pooledRun(pool.map((m) => ({ ...m, series: mutate(m.series, cut.testYear, f) })));
      return changed.scope === "state_pool" && real.splits.filter((s) => s.testYear <= cut.testYear).every((s) => {
        const t = changed.splits.find((x) => x.testYear === s.testYear)!;
        return t.chosenPct === s.chosenPct && t.otherRangeChosenPct === s.otherRangeChosenPct;
      });
    }));
    check("state pool: changing every district's outcomes from a test year on leaves the earlier choices unchanged", ok, `${real.poolRecord?.districts} districts of ${leakPoolDistrict.state}`);
  }
  check("the check can fail: changing outcomes before a test year does move that year's threshold", (() => {
    const d = leakDistrict, base = tuneTrigger(input(d, { options: lenient }));
    const first = base.splits[0].testYear;
    const earlier = (actual: number) => tuneTrigger(input(d, { options: lenient, target: { lgd: d.lgd, name: d.name, state: d.state, series: districtSeries(B, d.lgd).map((r) => (r.year < first ? { ...r, actual } : r)) } })).splits[0].chosenPct;
    return earlier(-99) !== base.splits[0].chosenPct || earlier(99) !== base.splits[0].chosenPct;
  })());
  check("the logistic model is fitted on the cases it is given and nothing else", (() => {
    const all = tuningCases(leakDistrict.lgd, districtSeries(B, leakDistrict.lgd));
    const train = all.slice(0, 10), probe = all[12];
    const a = fitLogistic(train, -10)(probe), b = fitLogistic(train.map((k) => ({ ...k })), -10)({ ...probe, actual: -99 });
    return a === b && a > 0 && a < 1;
  })());

  // ---- Pooling -----------------------------------------------------------------------------------
  console.log("\nPooling by state");
  const few = thin.find((x) => x.r.districtRecord.bad < MIN_BAD_YEARS && x.r.districtRecord.years >= 17)!;
  check(`under ${MIN_BAD_YEARS} bad years and no pool supplied: no number, and the state's districts are asked for`, few.r.status === "not_enough" && few.r.needsPool && few.r.recommended === null && few.r.candidates.length === 0 && few.r.scope === "district" && few.r.headline.startsWith("Not enough bad years"), few.r.headline);
  const fewPooled = tuneTrigger(input(few.d, { pool: poolOf(few.d) }));
  check("with the pool supplied the threshold is learned from the state", fewPooled.status === "recommended" && fewPooled.scope === "state_pool" && !fewPooled.needsPool && fewPooled.poolRecord!.districts === poolOf(few.d).length && fewPooled.poolRecord!.cases > fewPooled.districtRecord.cases, `${few.d.name}: ${fewPooled.poolRecord?.districts} districts, ${fewPooled.poolRecord?.bad} bad of ${fewPooled.poolRecord?.cases}`);
  check("the bad-year counts on screen are the counts in the record", (() => {
    const own = districtSeries(B, few.d.lgd).filter((r) => r.pred !== null);
    const all = poolOf(few.d).flatMap((m) => m.series);
    return fewPooled.districtRecord.bad === own.filter((r) => r.actual <= -10).length && fewPooled.districtRecord.years === own.length && fewPooled.poolRecord!.bad === all.filter((r) => r.actual <= -10).length && fewPooled.poolRecord!.cases === all.length;
  })());
  check("pooled results also give the district alone, a subset of the pool's held-out cases", fewPooled.candidates.every((c) => c.district.cases === fewPooled.heldOut!.districtCases && c.district.cases < c.heldOut.cases && c.district.hits <= c.heldOut.hits && c.district.falseFires <= c.heldOut.falseFires));
  check("the pooling sentence names the count, the minimum and the state", fewPooled.sentences.some((s) => s.includes(`under the minimum of ${MIN_BAD_YEARS}`) && s.includes(few.d.state) && s.includes("pooled")));
  check("a district with enough bad years is not pooled even when the pool is supplied", (() => {
    const r = tuneTrigger(input(rich[0].d, { pool: poolOf(rich[0].d) }));
    return r.scope === "district" && r.poolRecord === null && r.recommended!.thresholdPct === rich[0].r.recommended!.thresholdPct && r.candidates.every((c) => c.district.cases === c.heldOut.cases);
  })());
  check("the pool counts the target once, whether or not the pool lists it", (() => {
    const pool = poolOf(few.d);
    const without = tuneTrigger(input(few.d, { pool: pool.filter((m) => m.lgd !== few.d.lgd) }));
    return without.poolRecord!.cases === fewPooled.poolRecord!.cases && without.recommended!.thresholdPct === fewPooled.recommended!.thresholdPct;
  })());
  check("statePool returns one state's districts with forecast years only", (() => {
    const p = statePool(B, D, few.d.lgd)!;
    return p.state === few.d.state && p.districts.every((m) => D.find((d) => d.lgd === m.lgd)!.state === few.d.state && m.series.every((r) => r.pred !== null)) && statePool(B, D, -1) === null;
  })());
  check("the minimums are the named constants", fewPooled.minimums.minBadYears === MIN_BAD_YEARS && fewPooled.minimums.minTrainYears === MIN_TRAIN_YEARS && fewPooled.minimums.minBadTrain === MIN_BAD_TRAIN && fewPooled.minimums.minBadHeldOut === MIN_BAD_HELD_OUT && fewPooled.notes.some((n) => n.includes("choices, not findings")));

  // ---- Refusal -----------------------------------------------------------------------------------
  console.log("\nNot enough bad years");
  const goa = named("South Goa");
  const refused = tuneTrigger(input(goa, { pool: poolOf(goa) }));
  check("South Goa with all of Goa pooled is still too thin: no number", refused.status === "not_enough" && refused.scope === "state_pool" && !refused.needsPool && refused.recommended === null && refused.otherRange === null && refused.candidates.length === 0 && refused.splits.length === 0 && refused.heldOut === null && refused.stability === null, refused.headline);
  check("the refusal states the counts and the minimum", refused.headline.startsWith("Not enough bad years to recommend") && refused.sentences.some((s) => s.includes(`${refused.districtRecord.bad} were bad years`)) && refused.sentences.some((s) => s.includes(`${refused.poolRecord!.bad} were bad`)) && refused.sentences.some((s) => s.includes(`minimum to learn from is ${MIN_BAD_YEARS}`)));
  check("a very severe definition is refused wherever too few such years exist, pool or not", (() => {
    const d = rich[0].d, r = tuneTrigger(input(d, { badPct: -40, pool: [{ lgd: d.lgd, series: districtSeries(B, d.lgd) }] }));
    return r.status === "not_enough" && r.recommended === null;
  })());
  check("bad years all on one side of the split are refused", (() => {
    // Six bad years, all in the first eight: nothing held out to catch.
    const early = Array.from({ length: 17 }, (_, i) => row(2008 + i, i < 6 ? -25 : 2, i < 6 ? -30 : 4));
    const late = Array.from({ length: 17 }, (_, i) => row(2008 + i, i >= 11 ? -25 : 2, i >= 11 ? -30 : 4));
    const a = tuneTrigger({ target: { lgd: 1, name: "Early", state: "Test State", series: early }, pool: [], badPct: -10, costRatio: 3, current: { thresholdPct: -20, useRange: "likely" } });
    const b = tuneTrigger({ target: { lgd: 1, name: "Late", state: "Test State", series: late }, pool: [], badPct: -10, costRatio: 3, current: { thresholdPct: -20, useRange: "likely" } });
    return a.status === "not_enough" && a.districtRecord.badHeldOut === 0 && b.status === "not_enough" && b.districtRecord.badBeforeFirstTest === 0;
  })());
  check("a record too short to hold a year out is refused", (() => {
    const short = Array.from({ length: 8 }, (_, i) => row(2008 + i, -25, -30));
    const r = tuneTrigger({ target: { lgd: 1, name: "Short", state: "Test State", series: short }, pool: [], badPct: -10, costRatio: 3, current: { thresholdPct: -20, useRange: "likely" } });
    return r.status === "not_enough" && r.districtRecord.firstTestYear === null;
  })());
  check("no forecast at all is refused without an error", tuneTrigger({ target: { lgd: 1, name: "Blank", state: "Test State", series: [row(2006, null, -30)] }, pool: [], badPct: -10, costRatio: 3, current: { thresholdPct: -20, useRange: "likely" } }).status === "not_enough");

  // ---- Cost ratio --------------------------------------------------------------------------------
  console.log("\nCost ratio");
  const nonDecreasing = (xs: number[]) => xs.every((x, i) => i === 0 || x >= xs[i - 1]);
  check("hand case: a higher ratio never moves the threshold away from zero", nonDecreasing(RATIOS.map((r) => chooseThreshold(SIX, "likely", -10, r).thresholdPct)) && nonDecreasing(RATIOS.map((r) => chooseThreshold(SIX, "low", -10, r).thresholdPct)));
  let monoChecked = 0;
  const monoOk = D.every((d) => {
    const cases = tuningCases(d.lgd, districtSeries(B, d.lgd));
    if (cases.length < 5) return true;
    monoChecked++;
    return RANGES.every((range) => [-5, -10, -20].every((bad) => nonDecreasing(RATIOS.map((r) => chooseThreshold(cases, range, bad, r).thresholdPct))));
  });
  check("every district, both forecast figures, three bad-year definitions: monotone in the ratio", monoOk && monoChecked > 600, `${monoChecked} districts`);
  check("pooled states: monotone in the ratio", ["Punjab", "Rajasthan", "Karnataka", "Bihar", "Uttar Pradesh"].every((state) => {
    const home = D.find((d) => d.state === state)!;
    const cases = poolOf(home).flatMap((m) => tuningCases(m.lgd, m.series));
    return RANGES.every((range) => nonDecreasing(RATIOS.map((r) => chooseThreshold(cases, range, -10, r).thresholdPct)));
  }));
  check("the recommended threshold and every split's threshold are monotone in the ratio too", rich.slice(0, 15).every(({ d }) => {
    const runs = RATIOS.map((r) => tuneTrigger(input(d, { costRatio: r, options: { noLogistic: true } })));
    return nonDecreasing(runs.map((r) => r.recommended!.thresholdPct)) && runs[0].splits.every((_, i) => nonDecreasing(runs.map((r) => r.splits[i].chosenPct)));
  }));
  check("a higher ratio never lowers the fires of the chosen rule on the years it was chosen from", nonDecreasing(RATIOS.map((r) => { const c = chooseThreshold(SIX, "likely", -10, r); const s = scoreThreshold(SIX, c.thresholdPct, "likely", -10, r); return s.hits + s.falseFires; })));
  check("the model's firing point falls as the ratio rises: 1/(1+ratio)", fireProbability(1) === 0.5 && fireProbability(3) === 0.25 && fireProbability(9) === 0.1);
  check("a ratio that is not a positive number falls back to the stated default", tuneTrigger(input(rich[0].d, { costRatio: -2 })).costRatio === 3 && tuneTrigger(input(rich[0].d, { costRatio: NaN })).costRatio === 3);

  // ---- Logistic comparison -----------------------------------------------------------------------
  console.log("\nLogistic comparison");
  check("on separable data the fitted chance is high where forecasts were followed by bad years and low elsewhere", (() => {
    const train = [-30, -28, -26, -24, -22, 2, 4, 6, 8, 10].map((p, i) => kase(2000 + i, p, p < 0 ? -25 : 5));
    const m = fitLogistic(train, -10);
    return m(kase(2020, -27, 0)) > 0.8 && m(kase(2020, 7, 0)) < 0.2 && m(kase(2020, -27, 0)) > m(kase(2020, -10, 0)) && m(kase(2020, -10, 0)) > m(kase(2020, 7, 0));
  })());
  check("with no bad year to learn from the fitted chance stays low, and with no cases it is zero", fitLogistic([kase(2001, -5, 4), kase(2002, 3, 6), kase(2003, -9, 1)], -10)(kase(2004, -20, 0)) < 0.5 && fitLogistic([], -10)(kase(2004, -20, 0)) === 0);
  check("the fit is deterministic", (() => {
    const all = tuningCases(rich[0].d.lgd, districtSeries(B, rich[0].d.lgd));
    return fitLogistic(all, -10)(all[3]) === fitLogistic(all, -10)(all[3]) && JSON.stringify(tuneTrigger(input(rich[0].d))) === JSON.stringify(tuneTrigger(input(rich[0].d)));
  })());
  check("signals are read through the replay's own function", triggerSignal(SIX[0], "low") === -40 && triggerSignal(SIX[0]) === -30);

  // ---- Source ------------------------------------------------------------------------------------
  console.log("\nSource");
  const root = path.resolve(__dirname, "..");
  const lib = await fs.readFile(path.join(root, "lib/food/triggerTuning.ts"), "utf8");
  const ui = await fs.readFile(path.join(root, "components/food/TriggerTuning.tsx"), "utf8");
  check("the module is pure: no I/O, clock or randomness", !/\b(fetch|Date\.now|new Date|Math\.random|require\(|from "fs")/.test(lib));
  check("the replay functions are imported, not copied", /import \{[^}]*classifyYear[^}]*triggerSignal[^}]*\} from "\.\/triggers"/.test(lib) && !/export function (classifyYear|triggerSignal|replayTrigger|sweepThresholds)\b/.test(lib));
  check("the section has a real table, labelled inputs, a status region and typed buttons", /<table/.test(ui) && /<caption/.test(ui) && /scope="col"/.test(ui) && /scope="row"/.test(ui) && /<label htmlFor=/.test(ui) && /role="status"/.test(ui) && (ui.match(/<button/g) ?? []).length === (ui.match(/<button type="button"/g) ?? []).length && /focus-visible:outline/.test(ui));
  check("the section offers the threshold through onUse and labels its figures", /onUse\(rec\.thresholdPct\)/.test(ui) && /Use this threshold/.test(ui) && /<Tag basis=/.test(ui) && /TUNING_BASIS\.costRatio/.test(ui));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
