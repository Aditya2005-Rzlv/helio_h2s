// HELIOS Food: where the forecast was wrong. Pure code: no I/O, no randomness, no clock.
//
// For one past year of data/food/backtest.json this works out, for every district, the miss
// (forecast minus what happened, in percentage points), whether the outcome fell outside the
// forecast range (lo..hi), the largest misses by name, and whether districts outside the range
// bunch together in a few states.
//
// Basis of each figure:
//   measured  what happened (`actual`), and every count and share here, which only compare the
//             stored forecast with the stored outcome
//   modelled  the forecast and its range (`pred`, `lo`, `hi`), made with earlier years only

import type { BacktestRow, BacktestYear } from "./types";

/** A miss beyond this many points gets the strongest colour. Same span as the harvest scale on the map. */
export const MISS_SCALE_PP = 40;
/** A state needs at least this many scored districts to be ranked, so one district cannot top the list. */
export const MIN_STATE_DISTRICTS = 5;
/** How many districts and states are listed. */
export const LARGEST_MISSES = 10;
export const TOP_STATES = 5;
/** A state counts as standing out when its share outside the range is at least this many times the all-India share. */
export const STAND_OUT_RATIO = 2;

export type MissSide = "inside" | "below" | "above";

export interface DistrictMiss {
  lgd: number;
  name: string;
  state: string;
  /** Forecast yield change (%), made with earlier years only. */
  pred: number;
  lo: number;
  hi: number;
  /** Yield change that happened (%). */
  actual: number;
  /** pred − actual, percentage points. Positive: the forecast was too high (the harvest came in worse). */
  missPp: number;
  /** Where the outcome fell against the range: below it, above it, or inside. */
  side: MissSide;
}

export interface StateMisses {
  state: string;
  scored: number;
  outside: number;
  /** outside ÷ scored. */
  share: number;
}

export interface YearMisses {
  year: number;
  /** False when no district had a forecast that year. Every count is then zero. */
  hasForecast: boolean;
  /** Districts with a forecast, a range and an outcome. */
  scored: number;
  /** Districts in the year's rows that had no forecast or could not be matched to a name. */
  notScored: number;
  outside: number;
  /** outside ÷ scored. Null when nothing was scored. */
  outsideShare: number | null;
  /** Outcome below the range (worse than forecast) and above it (better than forecast). */
  below: number;
  above: number;
  /** Mean of |miss| and mean of the signed miss, percentage points. Null when nothing was scored. */
  meanAbsMissPp: number | null;
  meanMissPp: number | null;
  /** Every scored district, by district code. */
  byLgd: Map<number, DistrictMiss>;
  /** The largest misses by size, biggest first. */
  largest: DistrictMiss[];
  /** Every state with a scored district, highest share outside the range first. */
  states: StateMisses[];
  /** The top states among those with at least MIN_STATE_DISTRICTS scored districts. */
  topStates: StateMisses[];
  /** States (with enough districts) whose share is at least STAND_OUT_RATIO times the all-India share. */
  standOutStates: StateMisses[];
  /** Plain-language reading of the state figures. */
  clusterText: string;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const r1 = (x: number) => Math.round(x * 10) / 10;

/** The miss for one row, or null when the row has no forecast or no range. */
export function rowMiss(row: Pick<BacktestRow, "pred" | "lo" | "hi" | "actual">): { missPp: number; side: MissSide } | null {
  if (!row || !isNum(row.pred) || !isNum(row.lo) || !isNum(row.hi) || !isNum(row.actual)) return null;
  return { missPp: r1(row.pred - row.actual), side: row.actual < row.lo ? "below" : row.actual > row.hi ? "above" : "inside" };
}

const pctWord = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Everything the "where we were wrong" view shows for one year.
 * `districts` gives names and states; a row whose district is not in it is counted as not scored.
 */
export function yearMisses(year: Pick<BacktestYear, "year" | "rows">, districts: { lgd: number; name: string; state: string }[]): YearMisses {
  const names = new Map(districts.map((d) => [d.lgd, d]));
  const byLgd = new Map<number, DistrictMiss>();
  let notScored = 0;
  for (const row of year?.rows ?? []) {
    const m = rowMiss(row);
    const d = names.get(row.lgd);
    if (!m || !d) {
      notScored++;
      continue;
    }
    byLgd.set(row.lgd, { lgd: row.lgd, name: d.name, state: d.state, pred: row.pred as number, lo: row.lo as number, hi: row.hi as number, actual: row.actual, missPp: m.missPp, side: m.side });
  }
  const all = [...byLgd.values()];
  const scored = all.length;
  const outsideRows = all.filter((m) => m.side !== "inside");
  const outside = outsideRows.length;
  const outsideShare = scored > 0 ? outside / scored : null;

  const perState = new Map<string, StateMisses>();
  for (const m of all) {
    const s = perState.get(m.state) ?? { state: m.state, scored: 0, outside: 0, share: 0 };
    s.scored++;
    if (m.side !== "inside") s.outside++;
    perState.set(m.state, s);
  }
  const states = [...perState.values()].map((s) => ({ ...s, share: s.outside / s.scored })).sort((a, b) => b.share - a.share || b.outside - a.outside || a.state.localeCompare(b.state));
  const ranked = states.filter((s) => s.scored >= MIN_STATE_DISTRICTS);
  const topStates = ranked.slice(0, TOP_STATES);
  const standOutStates = outsideShare !== null && outsideShare > 0 ? ranked.filter((s) => s.share >= STAND_OUT_RATIO * outsideShare) : [];

  let clusterText: string;
  if (scored === 0) clusterText = "No district had a forecast this year, so there is nothing to compare by state.";
  else if (outside === 0) clusterText = "No outcome fell outside its forecast range this year.";
  else if (ranked.length === 0) clusterText = `No state had ${MIN_STATE_DISTRICTS} or more scored districts, so states are not ranked.`;
  else if (standOutStates.length > 0) {
    const inThem = standOutStates.reduce((a, s) => a + s.outside, 0);
    clusterText = `Yes, the misses bunch by state. Across India ${pctWord(outsideShare as number)} of districts fell outside the range. ${standOutStates.length} of ${ranked.length} states had at least double that share, and they hold ${inThem} of the ${outside} districts outside the range.`;
  } else {
    clusterText = `No clear bunching by state. Across India ${pctWord(outsideShare as number)} of districts fell outside the range, and no state with ${MIN_STATE_DISTRICTS} or more districts had double that share. The highest was ${topStates[0].state} at ${pctWord(topStates[0].share)}.`;
  }

  return {
    year: year?.year,
    hasForecast: scored > 0,
    scored,
    notScored,
    outside,
    outsideShare,
    below: outsideRows.filter((m) => m.side === "below").length,
    above: outsideRows.filter((m) => m.side === "above").length,
    meanAbsMissPp: scored > 0 ? all.reduce((a, m) => a + Math.abs(m.missPp), 0) / scored : null,
    meanMissPp: scored > 0 ? all.reduce((a, m) => a + m.missPp, 0) / scored : null,
    byLgd,
    largest: [...all].sort((a, b) => Math.abs(b.missPp) - Math.abs(a.missPp) || a.lgd - b.lgd).slice(0, LARGEST_MISSES),
    states,
    topStates,
    standOutStates,
    clusterText,
  };
}

/** No forecast, so no miss: the same dark grey the map uses for missing data. */
export const MISS_NO_DATA = "#3a4150";
const NEUTRAL = [122, 126, 132], TOO_HIGH = [230, 138, 46], TOO_LOW = [74, 144, 226];

/**
 * Diverging colour for a miss. Grey at zero; orange as the forecast was too high (the harvest came
 * in worse than forecast); blue as it was too low. Full strength at MISS_SCALE_PP points.
 */
export function missColour(missPp: number | null | undefined): string {
  if (!isNum(missPp)) return MISS_NO_DATA;
  const t = Math.max(-1, Math.min(1, missPp / MISS_SCALE_PP));
  const end = t >= 0 ? TOO_HIGH : TOO_LOW, k = Math.abs(t);
  return `rgb(${NEUTRAL.map((n, i) => Math.round(n + (end[i] - n) * k)).join(",")})`;
}

/** The miss in words, so colour is never the only signal. */
export function missWords(m: Pick<DistrictMiss, "missPp" | "side">): string {
  const size = Math.abs(m.missPp).toFixed(1);
  const dir = m.missPp > 0 ? `forecast ${size} points too high` : m.missPp < 0 ? `forecast ${size} points too low` : "forecast matched the outcome";
  return `${dir}; outcome ${m.side === "inside" ? "inside the range" : m.side === "below" ? "below the range" : "above the range"}`;
}
