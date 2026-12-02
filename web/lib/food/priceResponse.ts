// HELIOS Food — measured cereal price response.
//
// How far the grain price rises when a harvest falls short. The food engine assumes a constant
// (params.ts shocks.pricePassThrough). This module puts beside it a figure measured from retail
// rice and wheat prices at government price reporting centres, set against each state's yield
// change versus trend. The numbers come from data/food/price_response.json, written by
// heliosv2/ml/mandi-prices/estimate.py. This module only does the arithmetic and must stay in
// step with price_rise() in that script; scripts/verify-food-prices.ts checks the two agree.
//
// What "measured" covers: a state in the estimation sample and a yield change inside the range
// the sample saw. Anywhere else the answer falls back to the assumed constant and says so.
// The measured figure compares states within the same year, so it is a local response; it does
// not measure what a nation-wide shortfall does to the national price.
//
// Pure: no I/O beyond the bundled JSON, no randomness, no dates.

import artefactJson from "@/data/food/price_response.json";
import type { Basis } from "./types";

export type PriceFinding = "price_rises_with_loss" | "price_falls_with_loss" | "not_distinguishable_from_zero";

export interface PriceEstimate {
  /** Percent price rise per one percent of yield lost. Negative means prices fell where harvests fell. */
  passThrough: number;
  /** Year-block bootstrap interval for passThrough at intervalLevel. */
  interval: [number, number];
  intervalLevel: number;
  /** State-by-cereal-by-year cells behind the estimate. */
  n: number;
  /** First and last crop year. */
  years: [number, number];
  nYears: number;
}

export interface RecentPrice {
  inrPerKg: number;
  /** Month of the price, "YYYY-MM". */
  month: string;
  /** Reporting centres averaged. Absent for a zone average. */
  centres?: number;
  yearAgoInrPerKg: number | null;
}
export type RecentCereal = "rice" | "wheat";
export type RecentPriceRow = Partial<Record<RecentCereal, RecentPrice>>;

export interface PriceSource { name: string; origin: string; url: string | null; licence: string; fetched: string | null }

export interface PriceResponseArtefact {
  builtAt: string;
  scope: string;
  priceKind: string;
  measured: PriceEstimate & {
    interval95: [number, number];
    unit: string;
    states: number;
    /** State yield changes (%) between which the estimate is supported. */
    yieldChangeRangePct: [number, number];
    yieldChangeSdPp: number;
  };
  assumed: { passThrough: number; unit: string; source: string };
  finding: PriceFinding;
  distinguishableFromZero: boolean;
  intervalContainsAssumed: boolean;
  supportedStates: string[];
  method: { model: string; interval: string; outOfTime: string };
  outOfTime: {
    fitYears: [number, number];
    testYears: [number, number];
    nFit: number;
    nTest: number;
    passThroughFit: number;
    passThroughOnTestYearsAlone: number;
    /** Root mean square error of the price change on the test years, percentage points. */
    rmseNoResponse: number;
    rmseMeasured: number;
    rmseAssumed: number;
    skillMeasured: number;
    skillAssumed: number;
    testYearsMeasuredBeatsNoResponse: number;
    testYearsAssumedBeatsNoResponse: number;
    testYearCount: number;
  };
  /** The country as one series. A rough bound: prices are not deflated. */
  nationwide: PriceEstimate & { note: string };
  caveats: string[];
  sources: PriceSource[];
  recentPrices: { priceType: string; unit: string; states: Record<string, RecentPriceRow>; zones: Record<string, RecentPriceRow> };
}

export const PRICE_RESPONSE: PriceResponseArtefact = artefactJson as unknown as PriceResponseArtefact;

/** Yield changes outside these bounds are refused: a harvest cannot fall by more than all of it. */
export const YIELD_CHANGE_BOUNDS: [number, number] = [-100, 100];

export interface PriceRise {
  ok: true;
  /** "measured" where the estimate is supported, "assumed" where the constant is used. */
  basis: Extract<Basis, "measured" | "assumed">;
  /** Price rise in percent. Never negative: a yield gain gives zero. */
  priceRisePct: number;
  /** Ends of the measured interval, floored at zero. Null on the assumed basis. */
  lowPct: number | null;
  highPct: number | null;
  /** Percent price rise per one percent of yield lost that was applied. */
  passThrough: number;
  /** Why the assumed constant was used. Null on the measured basis. */
  fallback: "state_not_in_sample" | "yield_change_outside_sample" | null;
}
export type PriceRiseRefusal = { ok: false; reason: "bad_yield_change" | "yield_change_out_of_bounds" | "bad_artefact"; message: string };

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const r2 = (x: number) => Math.round(x * 100) / 100;

function usable(a: PriceResponseArtefact): boolean {
  const m = a?.measured, s = a?.assumed;
  return !!m && !!s && isNum(m.passThrough) && Array.isArray(m.interval) && isNum(m.interval[0]) && isNum(m.interval[1]) && m.interval[0] <= m.interval[1]
    && Array.isArray(m.yieldChangeRangePct) && isNum(m.yieldChangeRangePct[0]) && isNum(m.yieldChangeRangePct[1]) && isNum(s.passThrough) && s.passThrough >= 0 && Array.isArray(a.supportedStates);
}

/** True when the measured estimate applies to this state. */
export function stateSupported(state: string | null | undefined, artefact: PriceResponseArtefact = PRICE_RESPONSE): boolean {
  return typeof state === "string" && artefact.supportedStates.includes(state);
}

/**
 * Price rise (%) for a yield change (%) versus trend, with its basis.
 * Refuses a yield change that is not a finite number or lies outside −100 to 100.
 */
export function priceRise(yieldChangePct: number, state?: string | null, artefact: PriceResponseArtefact = PRICE_RESPONSE): PriceRise | PriceRiseRefusal {
  if (!isNum(yieldChangePct)) return { ok: false, reason: "bad_yield_change", message: "The yield change is not a number." };
  if (yieldChangePct < YIELD_CHANGE_BOUNDS[0] || yieldChangePct > YIELD_CHANGE_BOUNDS[1]) return { ok: false, reason: "yield_change_out_of_bounds", message: "The yield change must lie between -100% and 100%." };
  if (!usable(artefact)) return { ok: false, reason: "bad_artefact", message: "The price response file is missing or incomplete." };
  const loss = Math.max(0, -yieldChangePct);
  const m = artefact.measured;
  const inSample = stateSupported(state, artefact);
  const inRange = yieldChangePct >= m.yieldChangeRangePct[0] && yieldChangePct <= m.yieldChangeRangePct[1];
  if (inSample && inRange) {
    const per = Math.max(0, m.passThrough);
    return { ok: true, basis: "measured", priceRisePct: r2(per * loss), lowPct: r2(Math.max(0, m.interval[0]) * loss), highPct: r2(Math.max(0, m.interval[1]) * loss), passThrough: per, fallback: null };
  }
  const per = artefact.assumed.passThrough;
  return { ok: true, basis: "assumed", priceRisePct: r2(per * loss), lowPct: null, highPct: null, passThrough: per, fallback: inSample ? "yield_change_outside_sample" : "state_not_in_sample" };
}

/**
 * The same answer as a bare number, for a caller that needs one figure and cannot refuse:
 * a bad input or a bad file gives the assumed constant applied to the loss (zero when the loss is unknown).
 */
export function priceRisePctFor(yieldChangePct: number, state?: string | null, artefact: PriceResponseArtefact = PRICE_RESPONSE): { priceRisePct: number; basis: "measured" | "assumed" } {
  const p = priceRise(yieldChangePct, state, artefact);
  if (p.ok) return { priceRisePct: p.priceRisePct, basis: p.basis };
  const per = isNum(artefact?.assumed?.passThrough) && artefact.assumed.passThrough >= 0 ? artefact.assumed.passThrough : 0;
  const loss = isNum(yieldChangePct) ? Math.min(100, Math.max(0, -yieldChangePct)) : 0;
  return { priceRisePct: r2(per * loss), basis: "assumed" };
}

export interface PriceStatement { text: string; basis: Basis }
const f2 = (x: number) => (Object.is(Math.round(x * 100) / 100, -0) ? 0 : Math.round(x * 100) / 100).toFixed(2);
const f1 = (x: number) => x.toFixed(1);

/** The headline comparison in plain words. */
export function findingStatement(artefact: PriceResponseArtefact = PRICE_RESPONSE): PriceStatement {
  const m = artefact.measured;
  const level = Math.round(m.intervalLevel * 100);
  const range = `${f2(m.interval[0])}% to ${f2(m.interval[1])}%`;
  const base = `Across ${m.states} states and crop years ${m.years[0]} to ${m.years[1]}, a state that lost 1% more of its harvest than others in the same year saw retail rice and wheat prices move by ${f2(m.passThrough)}% (${level}% range ${range}).`;
  const verdict = artefact.finding === "not_distinguishable_from_zero"
    ? " That is not distinguishable from no response at all."
    : artefact.finding === "price_rises_with_loss" ? " Prices did rise where harvests fell." : " Prices fell, not rose, where harvests fell.";
  return { text: base + verdict, basis: "measured" };
}

/** How the assumed constant compares with the measured interval. */
export function assumedStatement(artefact: PriceResponseArtefact = PRICE_RESPONSE): PriceStatement {
  const a = artefact.assumed.passThrough, m = artefact.measured;
  const text = artefact.intervalContainsAssumed
    ? `The model's working figure is ${a}% per 1% of harvest lost. The measured range includes it.`
    : `The model's working figure is ${a}% per 1% of harvest lost. The measured range (${f2(m.interval[0])}% to ${f2(m.interval[1])}%) does not include it: for differences between states, ${a}% is ${a > m.interval[1] ? "too high" : "too low"}.`;
  return { text, basis: "assumed" };
}

/** The out-of-time result in plain words; null when the file has none. */
export function outOfTimeStatement(artefact: PriceResponseArtefact = PRICE_RESPONSE): PriceStatement | null {
  const o = artefact.outOfTime;
  if (!o || !isNum(o.rmseNoResponse) || !isNum(o.rmseMeasured) || !isNum(o.rmseAssumed)) return null;
  return {
    text: `Tested on years it had not seen (fitted on ${o.fitYears[0]} to ${o.fitYears[1]}, scored on ${o.testYears[0]} to ${o.testYears[1]}): the typical miss in a state's yearly price change was ${f1(o.rmseNoResponse)} points assuming no response, ${f1(o.rmseMeasured)} with the measured figure and ${f1(o.rmseAssumed)} with the assumed ${artefact.assumed.passThrough}%.`,
    basis: "measured",
  };
}

/** What the country-as-one-series check says; null when the file has none. */
export function nationwideStatement(artefact: PriceResponseArtefact = PRICE_RESPONSE): PriceStatement | null {
  const n = artefact.nationwide;
  if (!n || !isNum(n.passThrough) || !Array.isArray(n.interval)) return null;
  return {
    text: `A shortfall across the whole country is a different question, and the data here can only bound it roughly: taking India as one series (${n.nYears} crop years), the figure is ${f2(n.passThrough)}% per 1% lost, ${Math.round(n.intervalLevel * 100)}% range ${f2(n.interval[0])}% to ${f2(n.interval[1])}%. Prices in that check are not adjusted for inflation.`,
    basis: "measured",
  };
}

export interface RecentPriceReadout {
  /** "state" when the state's own centres reported; "zone" for the wider zone average; null when there is nothing. */
  level: "state" | "zone" | null;
  place: string | null;
  rice: RecentPrice | null;
  wheat: RecentPrice | null;
}

/** Latest retail prices for a state. Each price carries its own month: check it before calling it current. */
export function recentPrices(state: string | null | undefined, artefact: PriceResponseArtefact = PRICE_RESPONSE): RecentPriceReadout {
  const row = typeof state === "string" ? artefact.recentPrices?.states?.[state] : undefined;
  if (!row || (!row.rice && !row.wheat)) return { level: null, place: null, rice: null, wheat: null };
  return { level: "state", place: state as string, rice: row.rice ?? null, wheat: row.wheat ?? null };
}

/** Latest zone averages (five zones), which run later than the state centres in the source. */
export function recentZonePrices(artefact: PriceResponseArtefact = PRICE_RESPONSE): RecentPriceReadout[] {
  return Object.entries(artefact.recentPrices?.zones ?? {}).map(([place, row]) => ({ level: "zone" as const, place, rice: row.rice ?? null, wheat: row.wheat ?? null }));
}

/** Year-on-year change (%) of a recent price, or null when there is no year-ago figure. */
export function yearOnYearPct(p: RecentPrice | null | undefined): number | null {
  if (!p || !isNum(p.inrPerKg) || !isNum(p.yearAgoInrPerKg) || p.yearAgoInrPerKg <= 0) return null;
  return Math.round((p.inrPerKg / p.yearAgoInrPerKg - 1) * 1000) / 10;
}
