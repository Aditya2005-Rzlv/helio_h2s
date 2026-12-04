// verify-food-errormap.ts: checks for the "where we were wrong" view (lib/food/errorMap.ts).
//
// Run: npx tsx scripts/verify-food-errormap.ts
// No server and no browser. Counts are recomputed here from data/food/backtest.json by a second route.

import districtsJson from "../data/food/districts.json";
import backtestJson from "../data/food/backtest.json";
import cardJson from "../data/food/model_card.json";
import type { BacktestYear, FoodDistrict, ModelCard } from "../lib/food/types";
import { LARGEST_MISSES, MIN_STATE_DISTRICTS, MISS_NO_DATA, MISS_SCALE_PP, STAND_OUT_RATIO, TOP_STATES, missColour, missWords, rowMiss, yearMisses } from "../lib/food/errorMap";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const D = districtsJson as unknown as FoodDistrict[];
const B = backtestJson as unknown as BacktestYear[];
const C = cardJson as unknown as ModelCard;
const rgb = (c: string) => (c.match(/\d+/g) ?? []).map(Number);

// ---- One row -------------------------------------------------------------------------------------
console.log("One district, one year");
check("the miss is forecast minus outcome, in points", rowMiss({ pred: -5, lo: -20, hi: 10, actual: -30 })?.missPp === 25 && rowMiss({ pred: 4, lo: -10, hi: 18, actual: 9.5 })?.missPp === -5.5);
check("an outcome below the range, above it and inside it is named", rowMiss({ pred: -5, lo: -20, hi: 10, actual: -30 })?.side === "below" && rowMiss({ pred: -5, lo: -20, hi: 10, actual: 12 })?.side === "above" && rowMiss({ pred: -5, lo: -20, hi: 10, actual: 0 })?.side === "inside");
check("the range ends count as inside", rowMiss({ pred: 0, lo: -20, hi: 10, actual: -20 })?.side === "inside" && rowMiss({ pred: 0, lo: -20, hi: 10, actual: 10 })?.side === "inside");
check("no forecast, or no range, gives no miss", rowMiss({ pred: null, lo: null, hi: null, actual: -30 }) === null && rowMiss({ pred: -5, lo: null, hi: 10, actual: 0 }) === null);

// ---- Fixture -------------------------------------------------------------------------------------
console.log("A small year");
const names = [
  ...Array.from({ length: 6 }, (_, i) => ({ lgd: 100 + i, name: `A${i}`, state: "Alpha" })),
  ...Array.from({ length: 12 }, (_, i) => ({ lgd: 200 + i, name: `B${i}`, state: "Beta" })),
  { lgd: 300, name: "C0", state: "Gamma" },
];
const fx = {
  year: 2020,
  rows: [
    // Alpha: 4 of 6 outside (3 below, 1 above)
    { lgd: 100, pred: 0, lo: -10, hi: 10, actual: -40, rain: 0 }, { lgd: 101, pred: 0, lo: -10, hi: 10, actual: -25, rain: 0 }, { lgd: 102, pred: 0, lo: -10, hi: 10, actual: -11, rain: 0 },
    { lgd: 103, pred: 0, lo: -10, hi: 10, actual: 30, rain: 0 }, { lgd: 104, pred: 0, lo: -10, hi: 10, actual: 1, rain: 0 }, { lgd: 105, pred: 0, lo: -10, hi: 10, actual: -2, rain: 0 },
    // Beta: none outside
    ...Array.from({ length: 12 }, (_, i) => ({ lgd: 200 + i, pred: 2, lo: -10, hi: 12, actual: i, rain: 0 })),
    // Gamma: one district, outside; too few to rank
    { lgd: 300, pred: 5, lo: 0, hi: 10, actual: 50, rain: 0 },
    // not scored: no forecast, and a district with no name
    { lgd: 104000, pred: 1, lo: 0, hi: 2, actual: 1, rain: 0 }, { lgd: 205000, pred: null, lo: null, hi: null, actual: 3, rain: 0 },
  ],
};
const m = yearMisses(fx, names);
check("counts: 19 scored, 2 not scored, 5 outside (3 below, 2 above)", m.scored === 19 && m.notScored === 2 && m.outside === 5 && m.below === 3 && m.above === 2 && m.hasForecast, JSON.stringify([m.scored, m.notScored, m.outside, m.below, m.above]));
check("share outside is outside ÷ scored", m.outsideShare === 5 / 19);
check("largest misses are sorted by size, whichever the direction", m.largest.map((r) => r.name).slice(0, 4).join() === "C0,A0,A3,A1" && m.largest[0].missPp === -45 && m.largest[1].missPp === 40);
check("states are ranked by share, and a state with one district is not ranked", m.states.length === 3 && m.topStates.map((s) => s.state).join() === "Alpha,Beta" && m.topStates[0].share === 4 / 6 && m.states[0].state === "Gamma");
check("bunching is called when a state has at least double the national share", 4 / 6 >= STAND_OUT_RATIO * (5 / 19) && m.standOutStates.map((s) => s.state).join() === "Alpha" && /bunch by state/.test(m.clusterText) && /1 of 2 states/.test(m.clusterText) && /4 of the 5 districts/.test(m.clusterText), m.clusterText);
const even = yearMisses({ year: 2021, rows: fx.rows.map((r) => (r.lgd >= 200 && r.lgd < 208 ? { ...r, actual: 40 } : r)) }, names);
check("when two states miss alike, no bunching is claimed", even.standOutStates.length === 0 && /No clear bunching/.test(even.clusterText), even.clusterText);
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const all = [...m.byLgd.values()];
check("mean misses are the means over scored districts", Math.abs((m.meanAbsMissPp ?? 0) - mean(all.map((r) => Math.abs(r.missPp)))) < 1e-9 && Math.abs((m.meanMissPp ?? 0) - mean(all.map((r) => r.missPp))) < 1e-9);
const none = yearMisses({ year: 2005, rows: fx.rows.map((r) => ({ ...r, pred: null, lo: null, hi: null })) }, names);
check("a year with no forecast says so and counts nothing", !none.hasForecast && none.scored === 0 && none.outside === 0 && none.outsideShare === null && none.meanAbsMissPp === null && none.largest.length === 0 && none.topStates.length === 0 && /No district had a forecast/.test(none.clusterText));
check("the rows passed in are not changed", fx.rows[0].actual === -40 && fx.rows.length === 21);

// ---- Colour and words ----------------------------------------------------------------------------
console.log("Colour and words");
const zero = rgb(missColour(0)), hi = rgb(missColour(MISS_SCALE_PP)), lo = rgb(missColour(-MISS_SCALE_PP));
check("the midpoint is a neutral grey", Math.max(...zero) - Math.min(...zero) <= 12);
check("the two ends differ in hue: orange for too high, blue for too low", hi[0] > hi[2] + 100 && lo[2] > lo[0] + 100);
check("the scale is symmetric in strength and saturates at the limit", missColour(MISS_SCALE_PP * 3) === missColour(MISS_SCALE_PP) && missColour(-MISS_SCALE_PP * 3) === missColour(-MISS_SCALE_PP) && rgb(missColour(20))[0] > zero[0] && rgb(missColour(20))[0] < hi[0]);
check("no forecast has its own dark colour, not the midpoint", missColour(null) === MISS_NO_DATA && missColour(undefined) === MISS_NO_DATA && missColour(NaN) === MISS_NO_DATA && MISS_NO_DATA !== missColour(0));
check("every miss is also said in words", /25\.0 points too high/.test(missWords({ missPp: 25, side: "below" })) && /below the range/.test(missWords({ missPp: 25, side: "below" })) && /5\.5 points too low/.test(missWords({ missPp: -5.5, side: "inside" })) && /inside the range/.test(missWords({ missPp: -5.5, side: "inside" })));

// ---- Real data -----------------------------------------------------------------------------------
console.log("Real data (data/food/backtest.json)");
let totalScored = 0, totalOutside = 0, sound = true, sorted = true, namedAll = true;
const lines: string[] = [];
for (const y of B) {
  const r = yearMisses(y, D);
  const scoredRows = y.rows.filter((x) => x.pred !== null && x.lo !== null && x.hi !== null);
  const outside = scoredRows.filter((x) => x.actual < x.lo! || x.actual > x.hi!).length;
  if (r.scored + r.notScored !== y.rows.length || r.scored !== scoredRows.length || r.outside !== outside || r.below + r.above !== r.outside) sound = false;
  if (r.states.reduce((a, s) => a + s.scored, 0) !== r.scored || r.states.reduce((a, s) => a + s.outside, 0) !== r.outside) sound = false;
  if (!r.largest.every((x, i) => i === 0 || Math.abs(x.missPp) <= Math.abs(r.largest[i - 1].missPp))) sorted = false;
  if (!r.largest.every((x) => x.name && x.state) || (r.hasForecast && r.largest.length !== LARGEST_MISSES)) namedAll = false;
  if (!r.topStates.every((s) => s.scored >= MIN_STATE_DISTRICTS) || r.topStates.length > TOP_STATES) sound = false;
  totalScored += r.scored;
  totalOutside += r.outside;
  if (r.hasForecast) lines.push(`${y.year}: ${r.outside}/${r.scored} outside (${Math.round((r.outsideShare ?? 0) * 100)}%), mean miss ${(r.meanAbsMissPp ?? 0).toFixed(1)}, top ${r.topStates[0]?.state} ${Math.round((r.topStates[0]?.share ?? 0) * 100)}%, bunching ${r.standOutStates.length > 0 ? "yes" : "no"}`);
}
for (const l of lines) console.log(`       ${l}`);
check("every year: counts match a direct recount of the file, and states add up to the total", sound);
check("every forecast year lists ten named districts, largest miss first", sorted && namedAll);
check("years before 2008 have no forecast and say so", B.filter((y) => y.year < 2008).every((y) => !yearMisses(y, D).hasForecast) && B.filter((y) => y.year >= 2008).every((y) => yearMisses(y, D).hasForecast));
const shareAll = totalOutside / totalScored;
check("over all years the share outside is one minus the coverage on the model card", Math.abs(1 - shareAll - C.rangeCoverage.forward) < 0.03, `${(shareAll * 100).toFixed(1)}% outside, card coverage ${C.rangeCoverage.forward}`);
const worst = B.map((y) => yearMisses(y, D)).filter((r) => r.hasForecast).sort((a, b) => (b.outsideShare ?? 0) - (a.outsideShare ?? 0))[0];
console.log(`       worst year: ${worst.year}, ${worst.outside} of ${worst.scored} outside; largest miss ${worst.largest[0].name} (${worst.largest[0].state}) ${worst.largest[0].missPp} points`);
check("the worst year has more outside the range than the range allows for", (worst.outsideShare ?? 0) > 1 - C.rangeCoverage.target);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
