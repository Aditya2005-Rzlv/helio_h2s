// HELIOS Food — who loses reach to a food shop under a heat or heavy-rain warning, and where
// mobile food vans would restore it. Pure functions: no network, no React, no file reads.
//
// Inputs
//   cells    the early-warning grid cells of one India city (lib/next/india/warning.ts). Reused, not copied.
//   shops    food outlets from OpenStreetMap, saved by scripts/fetch-food-india-shops.ts in
//            data/food/india_shops.json as [lon, lat, typeIndex].
//   warning  the ids of the cells that are under a warning (heat band or heavy-rain exposure band).
//
// Basis labels (same three as the rest of the food layer)
//   measured  shop positions as mapped in OpenStreetMap (incomplete, see ACCESS_CAVEATS)
//   modelled  every count this file returns
//   assumed   walking reach, warning bands, van reach, and the population fallback
//
// Population: the warning layer has NO population per cell. If the caller passes `pop` on every
// cell, results are in people. Otherwise the fallback is land area in square kilometres: each
// cell counts by its area, so a thinly settled square kilometre counts the same as a crowded one.
// The result says which unit it used (`unit`) and labels the fallback "assumed".

import type { Basis } from "./types";
import { MAX_LEVEL, buildGrid, heatBandName, modeLevel, rainBandName, type Bounds, type WarningCell } from "../next/india/warning";

export const CITY_ACCESS_VERSION = "food-city-access-2026-11-17";

export interface AccessParam<T = number> { value: T; unit: string; basis: "assumed"; note: string }
const assumed = <T,>(value: T, unit: string, note: string): AccessParam<T> => ({ value, unit, basis: "assumed", note });

/** Every threshold used here. All are our choices, to be replaced with local knowledge. */
export const ACCESS_PARAMS = {
  walkReachKm: assumed(1, "km", "How far a person is taken to walk to a food shop, in a straight line. Real walking routes are longer, so this is generous."),
  subSamplesPerSide: assumed(4, "points per cell side", "Each 2 km cell is split into 4 x 4 points (one every 500 m) so that a 1 km reach can be tested inside a cell. People or area are spread evenly over the points."),
  heatWarningMinLevel: assumed(2, "heat band (0 to 3)", "A cell counts as under a heat warning at band 2 (High, feels-like 40 °C or more) or above. These are HELIOS screening bands, not official IMD warnings."),
  floodWarningMinLevel: assumed(2, "heavy-rain band (0 to 4)", "A cell counts as under a flood warning at heavy-rain exposure band 2 (Heavy) or above. This is rain plus low ground, not a flood depth."),
  vanReachKm: assumed(1, "km", "People within this straight-line distance of a parked mobile food van count as having reach again."),
  maxVans: assumed(30, "vans", "Upper end of the slider. Not a statement about how many vans a city has."),
} as const;

export type Hazard = "heat" | "flood";
export const HAZARDS: Hazard[] = ["heat", "flood"];
export const HAZARD_LABEL: Record<Hazard, string> = { heat: "Heat", flood: "Heavy rain and flooding" };
export const defaultMinLevel = (hazard: Hazard) => (hazard === "heat" ? ACCESS_PARAMS.heatWarningMinLevel.value : ACCESS_PARAMS.floodWarningMinLevel.value);
export const maxLevelFor = (hazard: Hazard) => (hazard === "heat" ? 3 : MAX_LEVEL);
export const bandNameFor = (hazard: Hazard, level: number) => (hazard === "heat" ? heatBandName(level) : rainBandName(level));

/** What vans are placed for. "lost": people who lose reach because of the warning. "lost_or_unmapped": also people in warning cells with no mapped shop in reach. */
export type VanTarget = "lost" | "lost_or_unmapped";

export interface AccessCell {
  id: string;
  lat: number;
  lng: number;
  bounds: Bounds;
  /** People living in the cell. Leave out when unknown: the result then counts land area instead. */
  pop?: number | null;
  /** Left out of every count (likely water). */
  excluded?: boolean;
}

/** [lon, lat, typeIndex] exactly as stored in data/food/india_shops.json. */
export type Shop = readonly [number, number, number];

export interface ShopsCity { name: string; bounds: Bounds; fetchedAt: string; endpoint?: string; osmDataTimestamp?: string | null; query: string; count: number; byType: Record<string, number>; shops: Shop[] | number[][] }
export interface ShopsFile { source: string; attribution: string; licence: string; types: string[]; format?: string; caveats: string[]; cities: Record<string, ShopsCity | undefined> }

/** Shops of one city from the saved file, or null if the city has not been fetched. */
export function shopsForCity(file: ShopsFile, slug: string): ShopsCity | null {
  const c = file.cities?.[slug];
  return c && Array.isArray(c.shops) ? c : null;
}

/** Early-warning cells → the cells this file works on. Likely-water cells are left out of all counts. */
export function cellsFromWarning(cells: Pick<WarningCell, "id" | "lat" | "lng" | "bounds" | "likelyWater">[]): AccessCell[] {
  return cells.map((c) => ({ id: c.id, lat: c.lat, lng: c.lng, bounds: c.bounds, excluded: c.likelyWater }));
}

/** The same grid the early warning uses, built from a city's bounds (for use without a forecast). */
export function cellsFromBounds(bounds: Bounds): AccessCell[] {
  return buildGrid(bounds).cells.map((c) => ({ id: c.id, lat: c.lat, lng: c.lng, bounds: c.bounds }));
}

/** Ids of the cells under a warning for one hazard, using the early-warning layer's own band levels. */
export function warningCellIds(cells: Pick<WarningCell, "id" | "heat" | "rain" | "combined" | "likelyWater">[], hazard: Hazard, minLevel: number = defaultMinLevel(hazard)): string[] {
  const mode = hazard === "heat" ? "heat" : "rain";
  return cells.filter((c) => !c.likelyWater && modeLevel(c, mode) >= minLevel).map((c) => c.id);
}

export interface AccessCount {
  /** In `unit` of the result (people, or square kilometres of land). */
  value: number;
  /** Share of the city total, 0 to 1. */
  share: number;
  basis: Basis;
  label: string;
}

export interface VanSite {
  order: number;
  cellId: string;
  lat: number;
  lng: number;
  /** Reach restored by this van on top of the vans before it, in `unit`. */
  restored: number;
  inWarningCell: boolean;
  basis: Basis;
}

export interface CityAccessInput {
  cells: AccessCell[];
  shops: readonly (Shop | number[])[];
  warningCellIds: Iterable<string>;
  /** Number of mobile food vans to place. Default 0. */
  vans?: number;
  vanTarget?: VanTarget;
  reachKm?: number;
  vanReachKm?: number;
  subSamplesPerSide?: number;
  /** Say where `pop` came from when you pass it. Default "modelled" (gridded population estimates are models). */
  popBasis?: Basis;
}

export interface CityAccessResult {
  unit: "people" | "km2";
  unitLabel: string;
  unitBasis: Basis;
  unitNote: string;
  total: number;
  cellsCounted: number;
  warningCells: number;
  shopsUsed: number;
  shopsInWarning: number;
  /** No mapped shop within reach on a normal day. Mostly a sign of thin mapping, see caveats. */
  noShopInReach: AccessCount;
  /** Of those, the part living in a warning cell. */
  noShopInWarning: AccessCount;
  /** Has a mapped shop in reach on a normal day. */
  withShopNormally: AccessCount;
  /** Nearest shop is inside a warning cell. */
  nearestInWarning: AccessCount;
  /** Nearest shop is in a warning cell, but another shop in reach is outside it. */
  withAlternative: AccessCount;
  /** Nearest shop is in a warning cell and there is no other shop in reach outside it. */
  lostReach: AccessCount;
  /** What the vans are placed for (lostReach, plus noShopInWarning if vanTarget says so). */
  vanNeed: AccessCount;
  restoredByVans: AccessCount;
  stillWithoutReach: AccessCount;
  /** Shop in reach outside the warning area, or a van in reach. Never falls when vans are added. */
  withReachDuringWarning: AccessCount;
  vans: VanSite[];
  /** restoredCurve[k] = reach restored by the first k vans, for k = 0..vans placed. */
  restoredCurve: number[];
  params: { reachKm: number; vanReachKm: number; subSamplesPerSide: number; vanTarget: VanTarget; vansAsked: number };
  explanation: string[];
  caveats: string[];
}

export const ACCESS_CAVEATS: string[] = [
  "Shops come from OpenStreetMap, which volunteers map unevenly in Indian cities. Many small shops, street vendors and weekly markets are missing, and ration (fair price) shops are almost never tagged. A place shown with no shop in reach may simply be unmapped.",
  "So the counts describe reach to MAPPED shops. Treat them as a way to compare areas and responses, not as a census of who goes hungry.",
  "Warning cells are HELIOS screening cells from forecast model data (about 2 km squares). They are not official IMD or disaster-authority warnings, and heavy-rain exposure is not a flood depth.",
  "Distance is a straight line. Real routes, closed roads and waterlogged streets are not modelled.",
  "A shop inside a warning cell is treated as out of reach for the day. In practice some stay open and some people still go.",
  "Vans have no capacity limit here and are assumed able to drive into a warning cell. In a flood that may not be true.",
  "Raised or shaded walkways are not modelled.",
];

const KM_PER_DEG = 111.32;
const clampInt = (v: number | undefined, lo: number, hi: number, dflt: number) => (v == null || !Number.isFinite(v) ? dflt : Math.max(lo, Math.min(hi, Math.round(v))));

/** Area of a cell in square kilometres from its bounds. */
export function cellAreaKm2(b: Bounds): number {
  const midLat = (b.north + b.south) / 2;
  return Math.max(0, (b.north - b.south) * KM_PER_DEG) * Math.max(0, (b.east - b.west) * KM_PER_DEG * Math.cos((midLat * Math.PI) / 180));
}

/** Buckets of points on a flat local map, for "what is within r km of here" lookups. */
class Buckets {
  private map = new Map<string, number[]>();
  constructor(private size: number) {}
  private key(x: number, y: number) { return `${Math.floor(x / this.size)}:${Math.floor(y / this.size)}`; }
  add(i: number, x: number, y: number) {
    const k = this.key(x, y);
    const list = this.map.get(k);
    if (list) list.push(i); else this.map.set(k, [i]);
  }
  /** Calls f for every stored index whose bucket could hold a point within r of (x, y). */
  near(x: number, y: number, r: number, f: (i: number) => void) {
    const x0 = Math.floor((x - r) / this.size), x1 = Math.floor((x + r) / this.size), y0 = Math.floor((y - r) / this.size), y1 = Math.floor((y + r) / this.size);
    for (let bx = x0; bx <= x1; bx++) for (let by = y0; by <= y1; by++) {
      const list = this.map.get(`${bx}:${by}`);
      if (list) for (const i of list) f(i);
    }
  }
}

/**
 * Who has a food shop in walking reach, who loses it when the warning cells are treated as out of
 * reach, who can switch to another shop, and what `vans` greedily placed mobile food vans restore.
 */
export function cityFoodAccess(input: CityAccessInput): CityAccessResult {
  const reachKm = input.reachKm != null && input.reachKm > 0 ? input.reachKm : ACCESS_PARAMS.walkReachKm.value;
  const vanReachKm = input.vanReachKm != null && input.vanReachKm > 0 ? input.vanReachKm : ACCESS_PARAMS.vanReachKm.value;
  const n = clampInt(input.subSamplesPerSide, 1, 8, ACCESS_PARAMS.subSamplesPerSide.value);
  const vansAsked = clampInt(input.vans, 0, 500, 0);
  const vanTarget: VanTarget = input.vanTarget ?? "lost";
  const warn = new Set(input.warningCellIds);

  const cells = input.cells.filter((c) => !c.excluded);
  const hasPop = cells.length > 0 && cells.every((c) => typeof c.pop === "number" && Number.isFinite(c.pop) && c.pop >= 0);
  const unit: "people" | "km2" = hasPop ? "people" : "km2";
  const weightOf = (c: AccessCell) => (hasPop ? (c.pop as number) : cellAreaKm2(c.bounds));

  // Flat local map in kilometres around the middle of the city.
  const lat0 = cells.length ? cells.reduce((s, c) => s + c.lat, 0) / cells.length : 0;
  const kx = KM_PER_DEG * Math.cos((lat0 * Math.PI) / 180), ky = KM_PER_DEG;
  const X = (lon: number) => lon * kx, Y = (lat: number) => lat * ky;

  // Which cell is each shop in? Shops outside every counted cell are not used.
  const cellBuckets = new Buckets(4);
  cells.forEach((c, i) => cellBuckets.add(i, X(c.lng), Y(c.lat)));
  const shopX: number[] = [], shopY: number[] = [], shopWarn: boolean[] = [];
  for (const s of input.shops) {
    const lon = s[0], lat = s[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    let home = -1;
    cellBuckets.near(X(lon), Y(lat), 3, (i) => {
      const b = cells[i].bounds;
      if (home < 0 && lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east) home = i;
    });
    if (home < 0) continue;
    shopX.push(X(lon)); shopY.push(Y(lat)); shopWarn.push(warn.has(cells[home].id));
  }
  const shopBuckets = new Buckets(Math.max(0.25, reachKm));
  shopX.forEach((x, i) => shopBuckets.add(i, x, shopY[i]));

  // Sample points: n x n per cell, each carrying an equal part of the cell's people or area.
  // state: 0 no shop in reach · 1 nearest shop outside warning · 2 nearest in warning, alternative outside · 3 nearest in warning, no alternative
  const px: number[] = [], py: number[] = [], pw: number[] = [], state: number[] = [], pWarn: boolean[] = [];
  const r2 = reachKm * reachKm;
  let total = 0;
  for (const c of cells) {
    const w = weightOf(c) / (n * n);
    const inWarn = warn.has(c.id);
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
      const lat = c.bounds.south + ((c.bounds.north - c.bounds.south) * (a + 0.5)) / n;
      const lon = c.bounds.west + ((c.bounds.east - c.bounds.west) * (b + 0.5)) / n;
      const x = X(lon), y = Y(lat);
      let best = Infinity, bestWarn = false, altOutside = false;
      shopBuckets.near(x, y, reachKm, (i) => {
        const dx = shopX[i] - x, dy = shopY[i] - y, d2 = dx * dx + dy * dy;
        if (d2 > r2) return;
        if (!shopWarn[i]) altOutside = true;
        // Ties go to the shop outside the warning area, so a tie never counts as a loss.
        if (d2 < best || (d2 === best && bestWarn && !shopWarn[i])) { best = d2; bestWarn = shopWarn[i]; }
      });
      px.push(x); py.push(y); pw.push(w); pWarn.push(inWarn);
      state.push(best === Infinity ? 0 : !bestWarn ? 1 : altOutside ? 2 : 3);
      total += w;
    }
  }

  const sumWhere = (f: (i: number) => boolean) => { let s = 0; for (let i = 0; i < pw.length; i++) if (f(i)) s += pw[i]; return s; };
  const noShop = sumWhere((i) => state[i] === 0);
  const noShopWarn = sumWhere((i) => state[i] === 0 && pWarn[i]);
  const unaffected = sumWhere((i) => state[i] === 1);
  const alt = sumWhere((i) => state[i] === 2);
  const lost = sumWhere((i) => state[i] === 3);

  // Vans: greedy. Each van goes to the cell centre that restores reach to the most people not yet served.
  const needs = (i: number) => state[i] === 3 || (vanTarget === "lost_or_unmapped" && state[i] === 0 && pWarn[i]);
  const need = sumWhere(needs);
  const pointBuckets = new Buckets(Math.max(0.25, vanReachKm));
  for (let i = 0; i < pw.length; i++) if (needs(i)) pointBuckets.add(i, px[i], py[i]);
  const v2 = vanReachKm * vanReachKm;
  const cover: number[][] = cells.map((c) => {
    const x = X(c.lng), y = Y(c.lat), list: number[] = [];
    pointBuckets.near(x, y, vanReachKm, (i) => { const dx = px[i] - x, dy = py[i] - y; if (dx * dx + dy * dy <= v2) list.push(i); });
    return list;
  });
  const served = new Uint8Array(pw.length);
  const vans: VanSite[] = [];
  const restoredCurve = [0];
  let restored = 0;
  for (let k = 0; k < vansAsked; k++) {
    let bestCell = -1, bestGain = 0;
    for (let ci = 0; ci < cells.length; ci++) {
      if (!cover[ci].length) continue;
      let gain = 0;
      for (const i of cover[ci]) if (!served[i]) gain += pw[i];
      if (gain > bestGain + 1e-12) { bestGain = gain; bestCell = ci; } // first cell wins ties, so the order is repeatable
    }
    if (bestCell < 0) break; // nothing left that a van could restore
    for (const i of cover[bestCell]) served[i] = 1;
    restored += bestGain;
    const c = cells[bestCell];
    vans.push({ order: k + 1, cellId: c.id, lat: c.lat, lng: c.lng, restored: bestGain, inWarningCell: warn.has(c.id), basis: "modelled" });
    restoredCurve.push(restored);
  }
  restored = Math.min(restored, need);

  const popBasis: Basis = hasPop ? input.popBasis ?? "modelled" : "assumed";
  const count = (value: number, label: string): AccessCount => ({ value, share: total > 0 ? value / total : 0, basis: "modelled", label });
  const unitLabel = unit === "people" ? "people" : "km² of land";
  const unitNote = hasPop
    ? "Population per cell was supplied by the caller and is spread evenly inside each cell."
    : "The warning layer has no population per cell, so results count land area. Every square kilometre counts the same, whether crowded or empty. Pass `pop` on each cell to get people.";

  const result: CityAccessResult = {
    unit, unitLabel, unitBasis: popBasis, unitNote, total, cellsCounted: cells.length,
    warningCells: cells.filter((c) => warn.has(c.id)).length,
    shopsUsed: shopX.length, shopsInWarning: shopWarn.filter(Boolean).length,
    noShopInReach: count(noShop, "No mapped food shop within reach on a normal day"),
    noShopInWarning: count(noShopWarn, "No mapped food shop within reach, and inside the warning area"),
    withShopNormally: count(unaffected + alt + lost, "Has a mapped food shop within reach on a normal day"),
    nearestInWarning: count(alt + lost, "Nearest food shop is inside the warning area"),
    withAlternative: count(alt, "Can switch to another shop outside the warning area"),
    lostReach: count(lost, "Loses reach to any food shop during the warning"),
    vanNeed: count(need, vanTarget === "lost" ? "What the vans are placed for: people who lose reach" : "What the vans are placed for: people who lose reach, plus people in the warning area with no mapped shop"),
    restoredByVans: count(restored, "Reach restored by mobile food vans"),
    stillWithoutReach: count(Math.max(0, need - restored), "Still without reach after the vans"),
    withReachDuringWarning: count(unaffected + alt + restored, "Has a shop or a van within reach during the warning"),
    vans, restoredCurve,
    params: { reachKm, vanReachKm, subSamplesPerSide: n, vanTarget, vansAsked },
    explanation: [],
    caveats: ACCESS_CAVEATS,
  };
  result.explanation = explainAccess(result);
  return result;
}

const fmtN = (v: number, unit: "people" | "km2") => (unit === "people" ? Math.round(v).toLocaleString("en-IN") : (Math.round(v * 10) / 10).toLocaleString("en-IN"));
const pct = (s: number) => `${s > 0 && s < 0.01 ? "under 1" : Math.round(s * 100)}%`;
/** "12,400 people" or "38.5 km² of land". */
export const fmtAccess = (v: number, r: Pick<CityAccessResult, "unit">) => `${fmtN(v, r.unit)} ${r.unit === "people" ? "people" : "km²"}`;

/** Plain-language account of a result. Only states what the numbers say. */
export function explainAccess(r: CityAccessResult): string[] {
  const out: string[] = [];
  const f = (c: AccessCount) => `${fmtAccess(c.value, r)} (${pct(c.share)} of the city)`;
  if (r.unit === "km2") out.push("There is no population figure for each grid cell, so these results count land area, not people.");
  if (r.shopsUsed === 0) {
    out.push("No mapped food shops were found for this city, so nothing can be said about reach.");
    return out;
  }
  out.push(`On a normal day, ${f(r.withShopNormally)} ${r.unit === "people" ? "have" : "has"} a mapped food shop within ${r.params.reachKm} km. The rest, ${f(r.noShopInReach)}, ${r.unit === "people" ? "have" : "has"} none on the map. Much of that gap is missing map data, not missing shops.`);
  if (r.warningCells === 0) {
    out.push("No grid cell is under a warning at the chosen level, so nobody loses reach.");
    return out;
  }
  out.push(`${r.warningCells} of ${r.cellsCounted} grid cells are under the warning. They hold ${r.shopsInWarning} of the ${r.shopsUsed} mapped shops.`);
  out.push(`For ${f(r.nearestInWarning)} the nearest shop is inside the warning area. Of these, ${fmtAccess(r.withAlternative.value, r)} can switch to another shop outside it, and ${fmtAccess(r.lostReach.value, r)} cannot.`);
  if (r.params.vansAsked === 0) out.push("No mobile food vans are placed yet. Move the slider to see what they restore.");
  else if (!r.vans.length) out.push("Mobile food vans would not help here: nobody the vans are meant for is left without reach.");
  else {
    const share = r.vanNeed.value > 0 ? r.restoredByVans.value / r.vanNeed.value : 0;
    out.push(`${r.vans.length} mobile food ${r.vans.length === 1 ? "van" : "vans"}, each parked where it helps the most people not yet served, ${r.vans.length === 1 ? "restores" : "restore"} reach for ${fmtAccess(r.restoredByVans.value, r)} (${pct(share)} of those who need it). ${fmtAccess(r.stillWithoutReach.value, r)} ${r.unit === "people" ? "are" : "is"} still without reach.`);
    if (r.vans.length < r.params.vansAsked) out.push(`Only ${r.vans.length} of the ${r.params.vansAsked} vans were needed. The rest would have nobody new to serve.`);
    const first = r.vans[0], last = r.vans[r.vans.length - 1];
    if (r.vans.length > 2 && last.restored < first.restored * 0.25) out.push("Each extra van helps fewer people than the one before. The first few do most of the work.");
  }
  return out;
}

/** Flat list of every assumed parameter, for a ledger. */
export function accessAssumptions(): { key: string; value: number; unit: string; basis: "assumed"; note: string }[] {
  return Object.entries(ACCESS_PARAMS).map(([key, p]) => ({ key, value: p.value, unit: p.unit, basis: p.basis, note: p.note }));
}
