// verify-food-yieldrange.ts: checks for calibrated yield ranges (lib/food/yieldRange.ts).
//
// Run: npx tsx scripts/verify-food-yieldrange.ts
// No server and no browser. Parity is against heliosv2/ml/yield-range/fixture.json, written by
// calibrate.py in the same run as data/food/yield_range.json.

import { promises as fs } from "fs";
import path from "path";
import districtsJson from "../data/food/districts.json";
import backtestJson from "../data/food/backtest.json";
import { FOOD_SCENARIOS, type BacktestYear, type FoodDistrict } from "../lib/food/types";
import {
  MIN_GROUP_ROWS, YIELD_RANGE, coverageStatement, droughtCoverageStatement, levelWords, stateCoverageStatement, yieldRange, yieldRangeLevels,
  type YieldRange, type YieldRangeArtefact,
} from "../lib/food/yieldRange";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

interface FixtureCase {
  lgd: number; state: string; scenario: string; level: number; p10: number; p50: number; p90: number; prodT: number | null;
  expected: { lowPct: number; likelyPct: number; highPct: number; lowT?: number; likelyT?: number; highT?: number };
}
interface Fixture { builtAt: string; method: string; cases: FixtureCase[] }

const D = districtsJson as unknown as FoodDistrict[];
const B = backtestJson as unknown as BacktestYear[];
const A = YIELD_RANGE;
const ML = path.resolve(__dirname, "..", "..", "ml", "yield-range");
const okRange = (r: ReturnType<typeof yieldRange>): r is YieldRange => r.ok;
const gap = (a: number, b: number) => Math.abs(a - b) / Math.max(1, Math.abs(b));

async function main() {
  // ---- The calibration file ----------------------------------------------------------------------
  console.log("Calibration file");
  const levels = yieldRangeLevels();
  check("levels include 0.8 and 0.9, ascending", levels.includes(0.8) && levels.includes(0.9) && levels.every((l, i) => i === 0 || l > levels[i - 1]), levels.join(" "));
  check("the calibrated quantile grows with the level", levels.every((l, i) => i === 0 || A.levels[String(l)].quantile > A.levels[String(levels[i - 1])].quantile));
  check("held-out years come after the first calibration year and split into choice and confirmation", A.heldOutYears[0] > A.calibrationYears[0] && A.selectionYears[0] === A.heldOutYears[0] && A.selectionYears[1] < A.confirmationYears[0] && A.confirmationYears[1] === A.heldOutYears[1]);
  for (const l of levels) {
    const e = A.levels[String(l)];
    const years = Object.values(e.byYear);
    const sum = (f: (c: { n: number; inside: number }) => number) => years.reduce((s, c) => s + f(c), 0);
    check(`level ${l}: yearly counts add up to the held-out total`, sum((c) => c.n) === e.heldOut.n && sum((c) => c.inside) === e.heldOut.inside && e.selection.n + e.confirmation.n === e.heldOut.n && e.selection.inside + e.confirmation.inside === e.heldOut.inside);
    check(`level ${l}: state and rain breakdowns add up to the same total`, Object.values(e.byState).reduce((s, c) => s + c.n, 0) === e.heldOut.n && Object.values(e.byRain).reduce((s, c) => s + c.inside, 0) === e.heldOut.inside);
    check(`level ${l}: stated coverage is inside / n`, Math.abs((e.heldOut.coverage ?? -1) - e.heldOut.inside / e.heldOut.n) < 1e-4 && Math.abs((e.confirmation.coverage ?? -1) - e.confirmation.inside / e.confirmation.n) < 1e-4);
  }
  const scored = B.filter((y) => y.year >= A.heldOutYears[0] && y.year <= A.heldOutYears[1]).flatMap((y) => y.rows).filter((r) => r.pred !== null);
  check("held-out count equals the scored back-test rows in those years", scored.length === A.levels["0.8"].heldOut.n, `${scored.length} vs ${A.levels["0.8"].heldOut.n}`);
  check("enough held-out district-years to measure coverage", A.levels["0.8"].confirmation.n >= 1000, String(A.levels["0.8"].confirmation.n));
  const shippedInside = scored.filter((r) => r.actual >= r.lo! && r.actual <= r.hi!).length;
  check("the existing range's count is recomputed here from the back-test file", shippedInside === A.shippedRange.inside && scored.length === A.shippedRange.n, `${shippedInside} of ${scored.length}`);
  const modelled = D.filter((d) => d.shock.neutral);
  if (A.method === "district") {
    check("every district with a forecast has its own scale", modelled.every((d) => A.scales[String(d.lgd)] > 0), `${modelled.filter((d) => !(A.scales[String(d.lgd)] > 0)).length} missing`);
    check("scales are positive and the pooled scale lies among them", Object.values(A.scales).every((s) => s > 0) && A.pooledScale > Math.min(...Object.values(A.scales)) && A.pooledScale < Math.max(...Object.values(A.scales)));
  }

  // ---- Parity with Python ------------------------------------------------------------------------
  console.log("Parity with calibrate.py");
  const fixture = JSON.parse(await fs.readFile(path.join(ML, "fixture.json"), "utf8")) as Fixture;
  check("fixture and calibration file come from the same run", fixture.builtAt === A.builtAt && fixture.method === A.method, `${fixture.method} ${fixture.builtAt}`);
  let worst = 0, refused = 0, tonnesChecked = 0;
  for (const c of fixture.cases) {
    const r = yieldRange({ lgd: c.lgd, state: c.state, likelyPct: c.p50, p10: c.p10, p90: c.p90, prodT: c.prodT, level: c.level });
    if (!okRange(r)) { refused++; continue; }
    worst = Math.max(worst, gap(r.lowPct, c.expected.lowPct), gap(r.likelyPct, c.expected.likelyPct), gap(r.highPct, c.expected.highPct));
    if (c.expected.lowT !== undefined) {
      tonnesChecked++;
      if (!r.tonnes) { refused++; continue; }
      worst = Math.max(worst, gap(r.tonnes.low, c.expected.lowT), gap(r.tonnes.likely, c.expected.likelyT!), gap(r.tonnes.high, c.expected.highT!));
    } else if (r.tonnes !== null) refused++;
  }
  check(`${fixture.cases.length} fixture cases agree with Python to 1e-9`, fixture.cases.length >= 300 && refused === 0 && worst <= 1e-9, `largest relative gap ${worst.toExponential(2)}, ${tonnesChecked} with tonnes, ${refused} mismatched shape`);
  check("the fixture covers the floor and a district without history", fixture.cases.some((c) => c.expected.lowPct === A.minChangePct) && fixture.cases.some((c) => c.lgd === -1));

  // ---- Behaviour on every district ---------------------------------------------------------------
  console.log("Every district and scenario");
  let n = 0, nested = 0, ordered = 0, nonNeg = 0, floorOk = 0, symmetric = 0;
  for (const d of modelled) {
    for (const s of FOOD_SCENARIOS) {
      const f = d.shock[s]!;
      const rs = levels.map((level) => yieldRange({ lgd: d.lgd, state: d.state, likelyPct: f.p50, p10: f.p10, p90: f.p90, prodT: d.prodT, level }));
      if (!rs.every(okRange)) continue;
      const ok = rs as YieldRange[];
      n++;
      if (ok.every((r, i) => i === 0 || (r.lowPct <= ok[i - 1].lowPct && r.highPct > ok[i - 1].highPct && r.highPct - r.lowPct > ok[i - 1].highPct - ok[i - 1].lowPct))) nested++;
      if (ok.every((r) => r.lowPct <= r.likelyPct && r.likelyPct <= r.highPct)) ordered++;
      if (ok.every((r) => r.lowPct >= A.minChangePct && r.floored === (r.lowPct === A.minChangePct && r.likelyPct - r.lowPct < r.highPct - r.likelyPct - 1e-9))) floorOk++;
      if (ok.every((r) => (d.prodT === null ? r.tonnes === null : r.tonnes !== null && r.tonnes.low >= 0 && r.tonnes.low <= r.tonnes.likely && r.tonnes.likely <= r.tonnes.high))) nonNeg++;
      if (A.method !== "band" && ok.every((r) => r.floored || Math.abs(r.highPct - r.likelyPct - (r.likelyPct - r.lowPct)) < 1e-9)) symmetric++;
    }
  }
  check("a range for every modelled district in every scenario", n === modelled.length * FOOD_SCENARIOS.length, `${n} of ${modelled.length * FOOD_SCENARIOS.length}`);
  check("ranges widen with the level, each containing the one below", nested === n, `${nested} of ${n}`);
  check("low ≤ likely ≤ high", ordered === n);
  check("the low end never goes below −100% and the floor flag is truthful", floorOk === n, `${floorOk} of ${n}`);
  check("tonnes are never negative and are absent when production is not published", nonNeg === n, `${nonNeg} of ${n}`);
  if (A.method !== "band") check("ranges are symmetric about the forecast unless floored", symmetric === n);
  if (A.method === "district") {
    const byScale = [...modelled].sort((a, b) => A.scales[String(a.lgd)] - A.scales[String(b.lgd)]);
    const w = (d: FoodDistrict) => { const r = yieldRange({ lgd: d.lgd, likelyPct: 0, level: 0.8 }); return okRange(r) ? r.highPct - r.lowPct : NaN; };
    check("a district with a steadier past gets a narrower range", w(byScale[0]) < w(byScale[byScale.length - 1]), `${w(byScale[0]).toFixed(1)} vs ${w(byScale[byScale.length - 1]).toFixed(1)} points`);
    const unknown = yieldRange({ lgd: -1, likelyPct: 0, level: 0.8 });
    check("a district without history uses the pooled scale and says so", okRange(unknown) && unknown.scaleSource === "pooled" && Math.abs(unknown.highPct - A.levels["0.8"].quantile * A.pooledScale) < 1e-9);
  }
  const deep = yieldRange({ lgd: modelled[0].lgd, likelyPct: -99, level: 0.9, prodT: 5000 });
  check("a near-total loss floors at −100% and zero tonnes", okRange(deep) && deep.floored && deep.lowPct === -100 && deep.tonnes!.low === 0 && deep.tonnes!.likely > 0);
  const zeroProd = yieldRange({ lgd: modelled[0].lgd, likelyPct: 5, level: 0.8, prodT: 0 });
  check("zero production gives zero tonnes, not a refusal", okRange(zeroProd) && zeroProd.tonnes!.low === 0 && zeroProd.tonnes!.high === 0);

  // ---- Refusals ----------------------------------------------------------------------------------
  console.log("Refusals");
  const reason = (r: ReturnType<typeof yieldRange>) => (r.ok === false ? r.reason : "ok");
  const lgd = modelled[0].lgd;
  check("no forecast: null, undefined, NaN, infinity", [null, undefined, NaN, Infinity].every((v) => reason(yieldRange({ lgd, likelyPct: v as number, level: 0.8 })) === "no_forecast"));
  check("a district the model could not forecast is refused", D.filter((d) => !d.shock.neutral).every((d) => reason(yieldRange({ lgd: d.lgd, likelyPct: d.shock.neutral?.p50, level: 0.8 })) === "no_forecast"), `${D.filter((d) => !d.shock.neutral).length} districts`);
  check("a level that was not calibrated is refused", [0.95, 0.85, 0, 1, NaN, 80].every((l) => reason(yieldRange({ lgd, likelyPct: 1, level: l })) === "unknown_level"));
  check("a missing district code is refused", reason(yieldRange({ lgd: NaN, likelyPct: 1, level: 0.8 })) === "missing_input");
  check("an empty calibration file is refused", reason(yieldRange({ lgd, likelyPct: 1, level: 0.8 }, {} as YieldRangeArtefact)) === "no_calibration" && reason(yieldRange({ lgd, likelyPct: 1, level: 0.8 }, null as unknown as YieldRangeArtefact)) === "no_calibration");
  check("an unknown method is refused", reason(yieldRange({ lgd, likelyPct: 1, level: 0.8 }, { ...A, method: "other" as YieldRangeArtefact["method"] })) === "unknown_method");
  check("a missing width or scale is refused", reason(yieldRange({ lgd, likelyPct: 1, level: 0.8 }, { ...A, levels: { "0.8": { ...A.levels["0.8"], quantile: NaN } } })) === "no_calibration"
    && reason(yieldRange({ lgd: -1, likelyPct: 1, level: 0.8 }, { ...A, method: "district", scales: {}, pooledScale: NaN })) === "no_calibration");
  check("every refusal carries a sentence", [yieldRange({ lgd, likelyPct: null, level: 0.8 }), yieldRange({ lgd, likelyPct: 1, level: 0.95 })].every((r) => r.ok === false && r.message.length > 20));

  // ---- The other methods, on a hand-made calibration file -----------------------------------------
  console.log("Other methods");
  const lv = (q: number, extra: object = {}) => ({ ...A.levels["0.8"], quantile: q, ...extra });
  const g = yieldRange({ lgd: 1, likelyPct: -5, level: 0.8, prodT: 200 }, { ...A, method: "global", levels: { "0.8": lv(10) } });
  check("global: forecast ± width", okRange(g) && g.lowPct === -15 && g.highPct === 5 && g.tonnes!.low === 170 && g.tonnes!.high === 210 && g.scaleSource === "none");
  const st = { ...A, method: "state" as const, levels: { "0.8": lv(10, { quantileByState: { Kerala: 4 } }) } };
  const sk = yieldRange({ lgd: 1, state: "Kerala", likelyPct: 0, level: 0.8 }, st), so = yieldRange({ lgd: 1, state: "Elsewhere", likelyPct: 0, level: 0.8 }, st), sn = yieldRange({ lgd: 1, likelyPct: 0, level: 0.8 }, st);
  check("state: the state's own width, else the global one", okRange(sk) && sk.highPct === 4 && okRange(so) && so.highPct === 10 && okRange(sn) && sn.highPct === 10);
  const band = { ...A, method: "band" as const, levels: { "0.8": lv(3) } };
  const bd = yieldRange({ lgd: 1, likelyPct: -2, p10: -12, p90: 6, level: 0.8 }, band);
  check("band: the forecast's own ends moved out by the width", okRange(bd) && bd.lowPct === -15 && bd.highPct === 9);
  check("band: refused without the forecast's own ends", reason(yieldRange({ lgd: 1, likelyPct: -2, level: 0.8 }, band)) === "missing_input");

  // ---- The words ---------------------------------------------------------------------------------
  console.log("Coverage statements");
  for (const l of [0.8, 0.9]) {
    const s = coverageStatement(l)!, e = A.levels[String(l)];
    check(`level ${l}: the sentence quotes the confirmation years' count`, !!s && s.inside === e.confirmation.inside && s.total === e.confirmation.n && s.basis === "measured"
      && s.text.includes(e.confirmation.inside.toLocaleString("en-IN")) && s.text.includes(e.confirmation.n.toLocaleString("en-IN")) && s.text.includes(String(A.confirmationYears[0])) && /had not seen/.test(s.text));
    check(`level ${l}: the stated percentage is the measured one, not the aim`, s.text.includes(`(${Math.round((e.confirmation.inside / e.confirmation.n) * 100)}%`) && Math.abs(s.measured - e.confirmation.inside / e.confirmation.n) < 1e-12);
    const dr = droughtCoverageStatement(l);
    check(`level ${l}: drought years are reported separately`, !!dr && dr.inside === e.byRain.drought.inside && dr.total === e.byRain.drought.n);
  }
  const bigState = Object.entries(A.levels["0.8"].byState).find(([, c]) => c.n >= MIN_GROUP_ROWS)!, smallState = Object.entries(A.levels["0.8"].byState).find(([, c]) => c.n < MIN_GROUP_ROWS);
  const bs = stateCoverageStatement(bigState[0], 0.8);
  check("a state with enough held-out years gets its own count", !!bs && bs.inside === bigState[1].inside && bs.total === bigState[1].n && bs.text.includes(bigState[0]));
  check("a thin or unknown state gets no count", stateCoverageStatement("No Such State", 0.8) === null && stateCoverageStatement(null, 0.8) === null && (!smallState || stateCoverageStatement(smallState[0], 0.8) === null), smallState ? `${smallState[0]}: ${smallState[1].n}` : "no thin state");
  check("no sentence for a level that was not calibrated", coverageStatement(0.95) === null && droughtCoverageStatement(0.95) === null && stateCoverageStatement(bigState[0], 0.95) === null);
  check("level words", levelWords(0.8) === "8 in 10" && levelWords(0.9) === "9 in 10" && levelWords(0.5) === "1 in 2" && levelWords(0.95) === "95%");
  check("caveats say the weather was known in the tests", A.caveats.some((c) => /weather/.test(c) && /scenario/.test(c)));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
