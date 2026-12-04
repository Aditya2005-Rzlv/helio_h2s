// verify-food-prices.ts: checks for the measured cereal price response (lib/food/priceResponse.ts).
//
// Run: npx tsx scripts/verify-food-prices.ts
// No server and no browser. Parity is against heliosv2/ml/mandi-prices/fixture.json, written by
// estimate.py in the same run as data/food/price_response.json.

import { promises as fs } from "fs";
import path from "path";
import districtsJson from "../data/food/districts.json";
import { FOOD_PARAMS } from "../lib/food/params";
import type { FoodDistrict } from "../lib/food/types";
import {
  PRICE_RESPONSE, YIELD_CHANGE_BOUNDS, assumedStatement, findingStatement, nationwideStatement, outOfTimeStatement, priceRise, priceRisePctFor,
  recentPrices, recentZonePrices, stateSupported, yearOnYearPct,
  type PriceResponseArtefact, type PriceRise,
} from "../lib/food/priceResponse";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

interface FixtureCase {
  state: string | null; yieldChangePct: number;
  expected: { ok: true; basis: "measured" | "assumed"; priceRisePct: number; lowPct: number | null; highPct: number | null; passThrough: number };
}
interface Fixture { builtAt: string; cases: FixtureCase[]; refusals: { state: string; yieldChangePct: number | string; reason: string }[] }

const D = districtsJson as unknown as FoodDistrict[];
const A = PRICE_RESPONSE;
const ML = path.resolve(__dirname, "..", "..", "ml", "mandi-prices");
const ok = (p: ReturnType<typeof priceRise>): p is PriceRise => p.ok;
/** The refusal reason, or null when an answer was given. */
const refusal = (p: ReturnType<typeof priceRise>): string | null => (p.ok === false && p.message.length > 0 ? p.reason : null);
const near = (a: number | null, b: number | null, tol = 0.011) => (a === null || b === null ? a === b : Math.abs(a - b) <= tol);
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

async function main() {
  // ---- The artefact ------------------------------------------------------------------------------
  console.log("Price response file");
  const m = A.measured, o = A.outOfTime;
  check("the estimate and its interval are finite and ordered", isNum(m.passThrough) && m.interval[0] <= m.passThrough && m.passThrough <= m.interval[1] && m.interval95[0] <= m.interval[0] && m.interval[1] <= m.interval95[1], `${m.passThrough} in ${m.interval.join(" to ")}`);
  check("the estimate is within plausible bounds for a pass-through", Math.abs(m.passThrough) < 5 && Math.abs(m.interval[0]) < 5 && Math.abs(m.interval[1]) < 5);
  check("enough cells, states and years behind it", m.n >= 300 && m.states >= 15 && m.nYears >= 10 && m.years[1] - m.years[0] + 1 >= m.nYears, `${m.n} cells, ${m.states} states, ${m.nYears} years`);
  check("the assumed figure is the engine's constant", A.assumed.passThrough === FOOD_PARAMS.shocks.pricePassThrough.value, `${A.assumed.passThrough} vs ${FOOD_PARAMS.shocks.pricePassThrough.value}`);
  check("the finding follows from the interval", A.distinguishableFromZero === (m.interval[0] > 0 || m.interval[1] < 0)
    && A.finding === (!A.distinguishableFromZero ? "not_distinguishable_from_zero" : m.passThrough > 0 ? "price_rises_with_loss" : "price_falls_with_loss"), A.finding);
  check("'contains the assumed figure' follows from the interval", A.intervalContainsAssumed === (m.interval[0] <= A.assumed.passThrough && A.assumed.passThrough <= m.interval[1]));
  check("out of time: test years come after the fit years and the counts add up", o.fitYears[1] < o.testYears[0] && o.fitYears[0] === m.years[0] && o.testYears[1] === m.years[1] && o.nFit + o.nTest === m.n, `${o.nFit} + ${o.nTest} vs ${m.n}`);
  check("out of time: errors are positive and skill is 1 minus the error ratio squared", o.rmseNoResponse > 0 && o.rmseMeasured > 0 && o.rmseAssumed > 0
    && Math.abs(o.skillMeasured - (1 - (o.rmseMeasured / o.rmseNoResponse) ** 2)) < 5e-3 && Math.abs(o.skillAssumed - (1 - (o.rmseAssumed / o.rmseNoResponse) ** 2)) < 5e-3);
  check("out of time: yearly win counts fit in the test years", o.testYearCount === o.testYears[1] - o.testYears[0] + 1 && o.testYearsMeasuredBeatsNoResponse <= o.testYearCount && o.testYearsAssumedBeatsNoResponse <= o.testYearCount);
  const appStates = new Set(D.map((d) => d.state));
  check("supported states are states the app knows", A.supportedStates.length >= 10 && A.supportedStates.every((s) => appStates.has(s)), `${A.supportedStates.length} states`);
  check("the supported yield range brackets zero inside the allowed bounds", m.yieldChangeRangePct[0] < 0 && m.yieldChangeRangePct[1] > 0 && m.yieldChangeRangePct[0] >= YIELD_CHANGE_BOUNDS[0] && m.yieldChangeRangePct[1] <= YIELD_CHANGE_BOUNDS[1]);
  check("sources carry a licence and a link, and the build date is a date", A.sources.length >= 1 && !!A.sources[0].licence && /^https:\/\//.test(A.sources[0].url ?? "") && /^\d{4}-\d{2}-\d{2}$/.test(A.builtAt));
  check("caveats say the prices are retail and the comparison is between states", A.caveats.some((c) => /retail/i.test(c) && /mandi|wholesale/i.test(c)) && A.caveats.some((c) => /whole country|national/i.test(c)));
  check("the nation-wide check has an ordered interval", isNum(A.nationwide.passThrough) && A.nationwide.interval[0] <= A.nationwide.passThrough && A.nationwide.passThrough <= A.nationwide.interval[1]);

  // ---- Parity with Python -------------------------------------------------------------------------
  console.log("Parity with estimate.py");
  const fixture = JSON.parse(await fs.readFile(path.join(ML, "fixture.json"), "utf8")) as Fixture;
  check("fixture and price response file come from the same run", fixture.builtAt === A.builtAt, `${fixture.builtAt} vs ${A.builtAt}`);
  let bad = 0, firstBad = "";
  for (const c of fixture.cases) {
    const p = priceRise(c.yieldChangePct, c.state);
    const same = ok(p) && p.basis === c.expected.basis && near(p.priceRisePct, c.expected.priceRisePct) && near(p.lowPct, c.expected.lowPct) && near(p.highPct, c.expected.highPct) && Math.abs(p.passThrough - c.expected.passThrough) < 1e-9;
    if (!same) { bad++; firstBad ||= `${c.state} ${c.yieldChangePct}: ${JSON.stringify(p)} vs ${JSON.stringify(c.expected)}`; }
  }
  check(`all ${fixture.cases.length} fixture cases agree`, fixture.cases.length >= 50 && bad === 0, firstBad);
  check("the fixture covers both bases", fixture.cases.some((c) => c.expected.basis === "measured") && fixture.cases.some((c) => c.expected.basis === "assumed"));
  let badRefusal = 0;
  for (const c of fixture.refusals) {
    const v = typeof c.yieldChangePct === "string" ? Number(c.yieldChangePct) : c.yieldChangePct;
    const p = priceRise(v, c.state);
    if (refusal(p) !== c.reason) badRefusal++;
  }
  check(`all ${fixture.refusals.length} fixture refusals agree`, fixture.refusals.length >= 4 && badRefusal === 0);
  const card = JSON.parse(await fs.readFile(path.join(ML, "model_card.json"), "utf8"));
  const cp = card.primary.terms.d_ydev;
  check("the model card's primary estimate is the one the app reads", cp.passThrough === m.passThrough && cp.ci90[0] === m.interval[0] && cp.ci90[1] === m.interval[1] && card.primary.n === m.n && card.assumed === A.assumed.passThrough);
  check("the model card reports the other specifications and the out-of-time test", Array.isArray(card.otherSpecifications) && card.otherSpecifications.length >= 8 && card.outOfTime.rmseMeasured === o.rmseMeasured && card.outOfTime.perYear.length === o.testYearCount);

  // ---- Bounds --------------------------------------------------------------------------------------
  console.log("Bounds");
  const S = A.supportedStates[0];
  const [lo, hi] = m.yieldChangeRangePct;
  const grid: number[] = [];
  for (let v = -100; v <= 100; v += 0.5) grid.push(v);
  const all = [S, "No Such State", null, undefined].flatMap((s) => grid.map((v) => ({ s, v, p: priceRise(v, s) })));
  check("every in-bounds yield change gets an answer", all.every((e) => e.p.ok));
  check("a price rise is never negative, and a gain or no change gives zero", all.every((e) => ok(e.p) && e.p.priceRisePct >= 0 && (e.v < 0 || e.p.priceRisePct === 0)));
  check("measured answers carry an ordered interval around the figure; assumed answers carry none", all.every((e) => ok(e.p) && (e.p.basis === "measured"
    ? e.p.lowPct !== null && e.p.highPct !== null && e.p.lowPct >= 0 && e.p.lowPct <= e.p.priceRisePct + 0.011 && e.p.priceRisePct <= e.p.highPct + 0.011 && e.p.fallback === null
    : e.p.lowPct === null && e.p.highPct === null && e.p.fallback !== null)));
  check("measured only for a supported state inside the sample's yield range", all.every((e) => ok(e.p) && (e.p.basis === "measured") === (stateSupported(e.s) && e.v >= lo && e.v <= hi)));
  const within = grid.filter((v) => v >= lo && v <= 0).map((v) => priceRise(v, S)).filter(ok);
  check("within the measured range, a bigger loss never gives a smaller rise", within.every((p, i) => i === 0 || p.priceRisePct <= within[i - 1].priceRisePct + 1e-9));
  check("the price rise never exceeds the pass-through times a total loss", all.every((e) => ok(e.p) && e.p.priceRisePct <= Math.max(A.assumed.passThrough, Math.max(0, m.interval[1])) * 100 + 1e-9));
  const edgeIn = priceRise(lo, S), edgeOut = priceRise(lo - 0.1, S);
  check("the range ends are inside; a step beyond is outside", ok(edgeIn) && edgeIn.basis === "measured" && (lo - 0.1 < YIELD_CHANGE_BOUNDS[0] || (ok(edgeOut) && edgeOut.basis === "assumed" && edgeOut.fallback === "yield_change_outside_sample")));

  // ---- Fallback ------------------------------------------------------------------------------------
  console.log("Fallback");
  const unknown = priceRise(-20, "No Such State"), none = priceRise(-20, null), missing = priceRise(-20);
  check("an unknown or missing state uses the assumed constant and says why", [unknown, none, missing].every((p) => ok(p) && p.basis === "assumed" && p.fallback === "state_not_in_sample" && near(p.priceRisePct, 20 * A.assumed.passThrough, 1e-9)));
  const unsupported = [...appStates].filter((s) => !stateSupported(s));
  check("a state the app has but the sample lacks falls back", unsupported.length === 0 || unsupported.every((s) => { const p = priceRise(-10, s); return ok(p) && p.basis === "assumed"; }), `${unsupported.length} such states`);
  check("the fallback equals the engine's own derivation", ok(unknown) && near(unknown.priceRisePct, FOOD_PARAMS.shocks.pricePassThrough.value * 20, 1e-9));
  const flipped: PriceResponseArtefact = { ...A, measured: { ...m, passThrough: -0.3, interval: [-0.5, -0.1] } };
  const neg = priceRise(-20, S, flipped);
  check("a negative measured figure is floored at zero, not turned into a price fall", ok(neg) && neg.basis === "measured" && neg.priceRisePct === 0 && neg.lowPct === 0 && neg.highPct === 0);
  const strong: PriceResponseArtefact = { ...A, measured: { ...m, passThrough: 0.5, interval: [0.25, 0.75] } };
  const st = priceRise(-10, S, strong);
  check("a different file changes the answer in proportion", ok(st) && st.priceRisePct === 5 && st.lowPct === 2.5 && st.highPct === 7.5);
  const bare = priceRisePctFor(-20, S), bareUnknown = priceRisePctFor(-20, "No Such State");
  const full = priceRise(-20, S);
  check("the bare-number form matches the full answer", ok(full) && bare.priceRisePct === full.priceRisePct && bare.basis === full.basis && bareUnknown.basis === "assumed" && near(bareUnknown.priceRisePct, 16, 1e-9));

  // ---- Refusal on bad input -------------------------------------------------------------------------
  console.log("Refusal on bad input");
  const badInputs: unknown[] = [NaN, Infinity, -Infinity, null, undefined, "12", {}, [], true];
  check("a yield change that is not a finite number is refused", badInputs.every((v) => refusal(priceRise(v as number, S)) === "bad_yield_change"));
  check("a yield change outside -100 to 100 is refused", [-100.01, -250, 100.01, 1e9].every((v) => refusal(priceRise(v, S)) === "yield_change_out_of_bounds") && priceRise(-100, S).ok && priceRise(100, S).ok);
  const broken = [
    { ...A, measured: { ...m, passThrough: NaN } },
    { ...A, measured: { ...m, interval: [0.5, 0.1] } },
    { ...A, assumed: { ...A.assumed, passThrough: -1 } },
    { ...A, supportedStates: undefined },
    {},
  ] as unknown as PriceResponseArtefact[];
  check("an incomplete or inconsistent file is refused", broken.every((b) => refusal(priceRise(-10, S, b)) === "bad_artefact"));
  check("the bare-number form never throws or returns a non-number on bad input", badInputs.every((v) => { const p = priceRisePctFor(v as number, S); return p.basis === "assumed" && p.priceRisePct === 0; })
    && broken.every((b) => { const p = priceRisePctFor(-10, S, b); return isNum(p.priceRisePct) && p.priceRisePct >= 0 && p.basis === "assumed"; }) && priceRisePctFor(-250, S).priceRisePct === 100 * A.assumed.passThrough);

  // ---- Wording and recent prices ---------------------------------------------------------------------
  console.log("Wording and recent prices");
  const f = findingStatement(), as = assumedStatement(), ot = outOfTimeStatement(), nw = nationwideStatement();
  check("the finding sentence quotes the estimate, the years and the interval", f.basis === "measured" && f.text.includes(m.passThrough.toFixed(2)) && f.text.includes(String(m.years[0])) && f.text.includes(m.interval[1].toFixed(2)));
  check("the finding sentence says so when the response is not distinguishable from zero", (A.finding === "not_distinguishable_from_zero") === /not distinguishable/.test(f.text));
  check("the assumed sentence is labelled assumed and says whether the range includes it", as.basis === "assumed" && as.text.includes(String(A.assumed.passThrough)) && /does not include it/.test(as.text) === !A.intervalContainsAssumed);
  check("the out-of-time and nation-wide sentences quote their figures", !!ot && ot.text.includes(o.rmseAssumed.toFixed(1)) && ot.text.includes(String(o.testYears[0])) && !!nw && nw.text.includes(String(A.nationwide.nYears)) && /inflation/.test(nw.text));
  check("no sentence when the file lacks the test", outOfTimeStatement({ ...A, outOfTime: undefined } as unknown as PriceResponseArtefact) === null && nationwideStatement({ ...A, nationwide: undefined } as unknown as PriceResponseArtefact) === null);
  const rows = Object.entries(A.recentPrices.states);
  check("recent prices: plausible INR per kg with a month, for most states", rows.length >= 20 && rows.every(([, r]) => (["rice", "wheat"] as const).every((c) => !r[c] || (r[c]!.inrPerKg > 5 && r[c]!.inrPerKg < 300 && /^\d{4}-(0[1-9]|1[0-2])$/.test(r[c]!.month) && (r[c]!.centres ?? 0) >= 1))), `${rows.length} states`);
  const rp = recentPrices(rows[0][0]);
  check("recent prices for a known state; nothing for an unknown one", rp.level === "state" && (rp.rice !== null || rp.wheat !== null) && recentPrices("No Such State").level === null && recentPrices(null).level === null);
  const zones = recentZonePrices();
  check("zone averages are present and no older than the state centres", zones.length >= 1 && zones.every((z) => z.level === "zone" && !!z.rice && z.rice.month >= (rp.rice?.month ?? "0000-00")));
  check("year-on-year change is worked from the two prices, and absent without a year-ago figure", yearOnYearPct({ inrPerKg: 44, month: "2023-07", yearAgoInrPerKg: 40 }) === 10 && yearOnYearPct({ inrPerKg: 44, month: "2023-07", yearAgoInrPerKg: null }) === null && yearOnYearPct(null) === null);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
