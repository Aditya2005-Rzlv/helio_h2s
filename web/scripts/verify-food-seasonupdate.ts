// verify-food-seasonupdate.ts: checks for the mid-season satellite update (lib/food/seasonUpdate.ts).
//
// Run: npx tsx scripts/verify-food-seasonupdate.ts
// No server and no browser. Parity is against heliosv2/ml/satellite-update/fixture.json, written by
// update.py in the same run as data/food/season_update.json.

import { promises as fs } from "fs";
import path from "path";
import districtsJson from "../data/food/districts.json";
import backtestJson from "../data/food/backtest.json";
import { FOOD_SCENARIOS, type BacktestYear, type FoodDistrict } from "../lib/food/types";
import { YIELD_RANGE } from "../lib/food/yieldRange";
import {
  SEASON_UPDATE, anomalyFromNdvi, gainStatement, rangeStatement, seasonUpdate, seasonUpdateLevels, seasonUpdateMonths, seasonVerdict,
  type SeasonUpdateArtefact, type SeasonUpdateResult,
} from "../lib/food/seasonUpdate";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

interface FixtureCase {
  lgd: number; month: number; level: number; baselinePct: number; anomalyPct: number; prodT: number | null;
  expected: { correctionPp: number; updatedPct: number; before: { lowPct: number; highPct: number }; after: { lowPct: number; highPct: number }; updatedT?: number };
}
interface Fixture { builtAt: string; feature: string; shape: string; cases: FixtureCase[] }

const D = districtsJson as unknown as FoodDistrict[];
const B = backtestJson as unknown as BacktestYear[];
const A = SEASON_UPDATE;
const ML = path.resolve(__dirname, "..", "..", "ml", "satellite-update");
const okRes = (r: ReturnType<typeof seasonUpdate>): r is SeasonUpdateResult => r.ok;
const gap = (a: number, b: number) => Math.abs(a - b) / Math.max(1, Math.abs(b));
const clone = (): SeasonUpdateArtefact => JSON.parse(JSON.stringify(A)) as SeasonUpdateArtefact;

async function main() {
  // ---- The exported file -------------------------------------------------------------------------
  console.log("Season-update file");
  const months = seasonUpdateMonths();
  check("months 1, 2 and 3, each with a calendar month", months.map((m) => m.month).join() === "1,2,3" && months.every((m) => m.name.length > 2));
  check("each month has ranges at 0.8 and 0.9", months.every((m) => seasonUpdateLevels(m.month).join() === "0.8,0.9"));
  check("the correction has the number of slopes its shape needs", months.every((m) => m.coef.length === (A.shape === "linear" ? 1 : 2) && m.coef.every(Number.isFinite)), `${A.feature}/${A.shape}`);
  check("years are in order: forecasts, then corrected, split into choice and confirmation", A.forecastYears[0] < A.correctedYears[0] && A.selectionYears[0] === A.correctedYears[0] && A.selectionYears[1] < A.confirmationYears[0]
    && A.confirmationYears[1] === A.correctedYears[1] && A.rangeYears[0] > A.correctedYears[0] && A.rangeYears[1] === A.correctedYears[1]);
  check("greenness history starts before the first forecast it is compared with", A.signal.ndviYears[0] < A.forecastYears[0] && A.signal.clipPct > 0);
  for (const m of months) {
    const e = m.error;
    check(`month ${m.month}: choice and confirmation rows add up to the total`, e.selection.n + e.confirmation.n === e.all.n && e.all.n === A.rows);
    check(`month ${m.month}: the stated gain is the difference of the two errors`, [e.all, e.selection, e.confirmation].every((b) => Math.abs(b.baselineMae - b.updateMae - b.gainPp) <= 0.0015 && b.gainCi90ByYear[0] <= b.gainCi90ByYear[1] && b.yearsBetter <= b.years));
    for (const l of seasonUpdateLevels(m.month)) {
      const h = m.levels[String(l)].heldOut;
      check(`month ${m.month} level ${l}: range test figures are consistent`, h.n > 1000 && Math.abs(h.update.coverage - h.update.inside / h.n) < 1e-4 && Math.abs(h.baseline.coverage - h.baseline.inside / h.n) < 1e-4
        && Math.abs(h.update.meanWidthPp - h.baseline.meanWidthPp - h.widthChangePp) <= 0.011, `n ${h.n}`);
    }
  }
  const baseMae = months.map((m) => m.error.all.baselineMae);
  check("the stored forecast's error is the same whichever month is tested", baseMae.every((v) => v === baseMae[0]), baseMae.join(" "));
  const scored = B.filter((y) => y.year >= A.correctedYears[0] && y.year <= A.correctedYears[1]).flatMap((y) => y.rows).filter((r) => r.pred !== null);
  check("tested rows are the scored back-test rows of those years, less the few without greenness", A.rows <= scored.length && A.rows >= scored.length * 0.98, `${A.rows} of ${scored.length}`);
  check("district scales are the ones the yield range uses", A.scaleSource === "yield_range.json" && A.pooledScale === YIELD_RANGE.pooledScale && A.scalesBuiltAt === YIELD_RANGE.builtAt, `${A.scalesBuiltAt} vs ${YIELD_RANGE.builtAt}`);
  check("sources and caveats are listed, and say the reading is not fetched", A.sources.length >= 2 && A.sources.every((s) => s.name && s.url && s.terms) && A.caveats.some((c) => /does not fetch/.test(c)) && A.caveats.some((c) => /rain/.test(c)));

  // ---- Parity with Python ------------------------------------------------------------------------
  console.log("Parity with update.py");
  const fixture = JSON.parse(await fs.readFile(path.join(ML, "fixture.json"), "utf8")) as Fixture;
  check("fixture and exported file come from the same run", fixture.builtAt === A.builtAt && fixture.feature === A.feature && fixture.shape === A.shape, `${fixture.feature}/${fixture.shape} ${fixture.builtAt}`);
  let worst = 0, bad = 0, tonnes = 0;
  for (const c of fixture.cases) {
    const r = seasonUpdate({ lgd: c.lgd, baselinePct: c.baselinePct, month: c.month, anomalyPct: c.anomalyPct, level: c.level, prodT: c.prodT });
    if (!okRes(r)) { bad++; continue; }
    const e = c.expected;
    worst = Math.max(worst, gap(r.correctionPp, e.correctionPp), gap(r.updatedPct, e.updatedPct), gap(r.before.lowPct, e.before.lowPct), gap(r.before.highPct, e.before.highPct), gap(r.after.lowPct, e.after.lowPct), gap(r.after.highPct, e.after.highPct));
    if (e.updatedT !== undefined) {
      tonnes++;
      if (r.updatedT === null) bad++;
      else worst = Math.max(worst, gap(r.updatedT, e.updatedT));
    } else if (r.updatedT !== null) bad++;
  }
  check(`${fixture.cases.length} fixture cases agree with Python to 1e-9`, fixture.cases.length >= 300 && bad === 0 && worst <= 1e-9, `largest relative gap ${worst.toExponential(2)}, ${tonnes} with tonnes, ${bad} mismatched shape`);
  check("the fixture covers clipping, the floor, the ceiling and a district without history", fixture.cases.some((c) => Math.abs(c.anomalyPct) > A.signal.clipPct) && fixture.cases.some((c) => c.expected.after.lowPct === A.minChangePct) && fixture.cases.some((c) => c.baselinePct > 90) && fixture.cases.some((c) => c.lgd === -1));

  // ---- Behaviour on every district ---------------------------------------------------------------
  console.log("Every district, scenario and month");
  const modelled = D.filter((d) => d.shock.neutral);
  const clip = A.signal.clipPct;
  let n = 0, unchanged = 0, ordered = 0, bounded = 0, widthOk = 0, monotone = 0, sameBefore = 0, tonnesOk = 0;
  for (const d of modelled) {
    for (const s of FOOD_SCENARIOS) {
      const p50 = d.shock[s]!.p50;
      for (const m of months) {
        for (const level of seasonUpdateLevels(m.month)) {
          const at = (a: number) => seasonUpdate({ lgd: d.lgd, baselinePct: p50, month: m.month, anomalyPct: a, level, prodT: d.prodT });
          const zero = at(0), lo = at(-clip), mid = at(-clip / 2), hi = at(clip);
          if (!okRes(zero) || !okRes(lo) || !okRes(mid) || !okRes(hi)) continue;
          n++;
          if (zero.updatedPct === p50 && zero.correctionPp === 0 && !zero.clipped) unchanged++;
          const all = [zero, lo, mid, hi];
          if (all.every((r) => r.after.lowPct <= r.updatedPct && r.updatedPct <= r.after.highPct && r.before.lowPct <= r.baselinePct && r.baselinePct <= r.before.highPct)) ordered++;
          if (all.every((r) => r.updatedPct >= A.minChangePct && r.updatedPct <= A.maxChangePct && r.after.lowPct >= A.minChangePct && r.before.lowPct >= A.minChangePct)) bounded++;
          // The range may only be wider after the update where the calibration measured a larger quantile.
          const lv = m.levels[String(level)];
          const wider = lv.updateQuantile > lv.baselineQuantile;
          if (all.every((r) => (r.halfWidthChangePp > 0) === wider && (wider || r.after.highPct - r.after.lowPct <= r.before.highPct - r.before.lowPct + 1e-9 || r.before.lowPct === A.minChangePct))) widthOk++;
          const dir = Math.sign(lo.correctionPp);
          if (A.shape !== "linear" || (Math.sign(mid.correctionPp) === dir && Math.sign(hi.correctionPp) === -dir && Math.abs(mid.correctionPp) <= Math.abs(lo.correctionPp) + 1e-12)) monotone++;
          if (all.every((r) => r.before.lowPct === zero.before.lowPct && r.before.highPct === zero.before.highPct && r.baselinePct === p50)) sameBefore++;
          if (all.every((r) => (d.prodT === null ? r.updatedT === null : r.updatedT !== null && r.updatedT >= 0))) tonnesOk++;
        }
      }
    }
  }
  const expectN = modelled.length * FOOD_SCENARIOS.length * months.length * 2;
  check("a result for every modelled district, scenario, month and level", n === expectN, `${n} of ${expectN}`);
  check("a zero anomaly leaves the forecast exactly unchanged", unchanged === n, `${unchanged} of ${n}`);
  check("low ≤ likely ≤ high, before and after", ordered === n);
  check("forecast and range stay within −100% and +100% / the floor", bounded === n);
  check("the range is wider after the update only where the calibration measured it so", widthOk === n, `${widthOk} of ${n}; measured wider: ${months.flatMap((m) => seasonUpdateLevels(m.month).filter((l) => m.levels[String(l)].updateQuantile > m.levels[String(l)].baselineQuantile).map((l) => `month ${m.month} at ${l}`)).join(", ") || "none"}`);
  check("the correction grows with the anomaly and reverses with its sign", monotone === n);
  check("the 'before' forecast and range do not depend on the anomaly", sameBefore === n);
  check("tonnes are never negative and are absent when production is not published", tonnesOk === n);
  const lgd = modelled[0].lgd;
  const over = seasonUpdate({ lgd, baselinePct: 2, month: 2, anomalyPct: clip + 25, level: 0.8 }), edge = seasonUpdate({ lgd, baselinePct: 2, month: 2, anomalyPct: clip, level: 0.8 });
  check("an anomaly beyond the fitted range is clipped and flagged", okRes(over) && okRes(edge) && over.clipped && over.anomalyUsedPct === clip && over.updatedPct === edge.updatedPct && !edge.clipped);
  const unknown = seasonUpdate({ lgd: -1, baselinePct: 0, month: 1, anomalyPct: 10, level: 0.8 });
  check("a district without history uses the pooled scale and says so", okRes(unknown) && unknown.scaleSource === "pooled" && Math.abs(unknown.before.highPct - A.months["1"].levels["0.8"].baselineQuantile * YIELD_RANGE.pooledScale) < 1e-9);
  const some = seasonUpdate({ lgd, baselinePct: 1, month: 1, anomalyPct: 5, level: 0.8 });
  check("labels: the anomaly is assumed, the forecast modelled, the verdict measured", okRes(some) && some.basis.anomaly === "assumed" && some.basis.updated === "modelled" && some.basis.baseline === "modelled" && some.basis.range === "modelled" && some.basis.verdict === "measured");

  // ---- Refusals ----------------------------------------------------------------------------------
  console.log("Refusals");
  const reason = (r: ReturnType<typeof seasonUpdate>) => (r.ok === false ? r.reason : "ok");
  const base = { lgd, baselinePct: 1, month: 1, anomalyPct: 0, level: 0.8 };
  check("no forecast: null, undefined, NaN, infinity", [null, undefined, NaN, Infinity].every((v) => reason(seasonUpdate({ ...base, baselinePct: v as number })) === "no_forecast"));
  check("a district the model could not forecast is refused", D.filter((d) => !d.shock.neutral).every((d) => reason(seasonUpdate({ ...base, lgd: d.lgd, baselinePct: d.shock.neutral?.p50 })) === "no_forecast"), `${D.filter((d) => !d.shock.neutral).length} districts`);
  check("no anomaly: null, undefined, NaN, infinity", [null, undefined, NaN, -Infinity].every((v) => reason(seasonUpdate({ ...base, anomalyPct: v as number })) === "no_anomaly"));
  check("a month that was not fitted is refused", [0, 4, 1.5, NaN, -1].every((m) => reason(seasonUpdate({ ...base, month: m })) === "unknown_month"));
  check("a level that was not calibrated is refused", [0.5, 0.95, 0, 1, NaN].every((l) => reason(seasonUpdate({ ...base, level: l })) === "unknown_level"));
  check("a missing district code is refused", reason(seasonUpdate({ ...base, lgd: NaN })) === "missing_input");
  check("an empty season-update file is refused", reason(seasonUpdate(base, {} as SeasonUpdateArtefact)) === "no_calibration" && reason(seasonUpdate(base, null as unknown as SeasonUpdateArtefact)) === "no_calibration");
  const noCoef = clone(); noCoef.months["1"].coef = [];
  const badQ = clone(); badQ.months["1"].levels["0.8"].updateQuantile = NaN;
  const noTest = clone(); (noTest.months["1"].error as unknown as { confirmation: null }).confirmation = null;
  check("a missing slope, width or back-test result is refused", reason(seasonUpdate(base, noCoef)) === "no_calibration" && reason(seasonUpdate(base, badQ)) === "no_calibration" && reason(seasonUpdate(base, noTest)) === "no_calibration");
  check("missing district scales are refused", reason(seasonUpdate({ ...base, lgd: -1 }, A, { scales: {}, pooledScale: NaN })) === "no_calibration");
  check("every refusal carries a sentence", [seasonUpdate({ ...base, baselinePct: null }), seasonUpdate({ ...base, anomalyPct: null }), seasonUpdate({ ...base, month: 9 })].every((r) => r.ok === false && r.message.length > 20));

  // ---- Other shapes, on a hand-made file -----------------------------------------------------------
  console.log("Hand-made corrections");
  const lin = clone(); lin.shape = "linear"; lin.months["1"].coef = [0.5]; lin.months["1"].levels["0.8"].baselineQuantile = 1; lin.months["1"].levels["0.8"].updateQuantile = 0.5;
  const s1 = { scales: { "1": 10 }, pooledScale: 20 };
  const l1 = seasonUpdate({ lgd: 1, baselinePct: -5, month: 1, anomalyPct: -10, level: 0.8, prodT: 200 }, lin, s1);
  check("linear: forecast + slope × anomaly, range from the district scale", okRes(l1) && l1.updatedPct === -10 && l1.correctionPp === -5 && l1.before.lowPct === -15 && l1.before.highPct === 5 && l1.after.lowPct === -15 && l1.after.highPct === -5 && l1.updatedT === 180 && l1.halfWidthChangePp === -5);
  const two = clone(); two.shape = "twoslope"; two.months["1"].coef = [1, 0.25];
  const t1 = seasonUpdate({ lgd: 1, baselinePct: 0, month: 1, anomalyPct: -8, level: 0.8 }, two, s1), t2 = seasonUpdate({ lgd: 1, baselinePct: 0, month: 1, anomalyPct: 8, level: 0.8 }, two, s1);
  check("two slopes: one below normal, another above", okRes(t1) && t1.updatedPct === -8 && okRes(t2) && t2.updatedPct === 2);
  check("two slopes: refused when the file holds only one", reason(seasonUpdate(base, { ...clone(), shape: "twoslope" })) === (A.shape === "twoslope" ? "ok" : "no_calibration"));
  const deep = seasonUpdate({ lgd: 1, baselinePct: -99, month: 1, anomalyPct: -40, level: 0.8, prodT: 100 }, lin, s1);
  check("a near-total loss floors at −100% and zero tonnes", okRes(deep) && deep.updatedPct === -100 && deep.after.lowPct === -100 && deep.updatedT === 0);
  const verdictOf = (ci: [number, number]) => { const a = clone(); a.months["1"].error.confirmation.gainCi90ByYear = ci; return seasonVerdict(1, a); };
  check("verdict follows the year-block interval", verdictOf([0.1, 0.4]) === "improved" && verdictOf([-0.4, -0.1]) === "worse" && verdictOf([-0.1, 0.2]) === "no_measurable_gain" && seasonVerdict(7) === null);

  // ---- The words ---------------------------------------------------------------------------------
  console.log("Statements");
  for (const m of months) {
    const g = gainStatement(m.month)!, c = m.error.confirmation;
    check(`month ${m.month}: the sentence quotes the confirmation years' errors`, !!g && g.basis === "measured" && g.text.includes(c.updateMae.toFixed(2)) && g.text.includes(c.baselineMae.toFixed(2)) && g.text.includes(c.n.toLocaleString("en-IN")) && g.text.includes(String(A.confirmationYears[0])) && /had not seen/.test(g.text));
    check(`month ${m.month}: the sentence does not claim a gain the interval does not support`, g.verdict === seasonVerdict(m.month) && (g.verdict === "improved" ? /closer in/.test(g.text) && !/did not/.test(g.text) : g.verdict === "worse" ? /further off/.test(g.text) : /did not measurably improve/.test(g.text)), g.verdict);
    for (const l of seasonUpdateLevels(m.month)) {
      const r = rangeStatement(m.month, l)!, h = m.levels[String(l)].heldOut;
      const want = h.widthChangeCi90ByYear[1] < 0 ? true : h.widthChangeCi90ByYear[0] > 0 ? false : null;
      check(`month ${m.month} level ${l}: the range sentence quotes both widths and says whether it tightened`, !!r && r.basis === "measured" && r.text.includes(h.update.meanWidthPp.toFixed(1)) && r.text.includes(h.baseline.meanWidthPp.toFixed(1)) && r.narrower === want
        && (want === true ? /tightened by/.test(r.text) : want === false ? /did not tighten/.test(r.text) : /did not measurably tighten/.test(r.text)), String(want));
    }
  }
  check("no sentence for a month or level that was not fitted", gainStatement(4) === null && rangeStatement(4, 0.8) === null && rangeStatement(1, 0.95) === null);

  // ---- NDVI reading to anomaly ---------------------------------------------------------------------
  console.log("NDVI reading to anomaly");
  const withNormal = modelled.find((d) => typeof A.normals[String(d.lgd)]?.[0] === "number")!;
  const normal = A.normals[String(withNormal.lgd)][0]!;
  check("most modelled districts have a usual greenness for each month", modelled.filter((d) => A.normals[String(d.lgd)]?.every((v) => typeof v === "number" && v > 0 && v < 1)).length >= modelled.length * 0.98);
  check("a reading equal to the usual value is a zero anomaly; 10% above is +10", anomalyFromNdvi(withNormal.lgd, 1, normal) === 0 && Math.abs(anomalyFromNdvi(withNormal.lgd, 1, normal * 1.1)! - 10) < 1e-9);
  check("no anomaly for an unknown district, month or an impossible reading", anomalyFromNdvi(-1, 1, 0.4) === null && anomalyFromNdvi(withNormal.lgd, 4, 0.4) === null && anomalyFromNdvi(withNormal.lgd, 1, 1.4) === null && anomalyFromNdvi(withNormal.lgd, 1, NaN) === null);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
