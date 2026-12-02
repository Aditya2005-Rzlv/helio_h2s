// HELIOS Food: where Singapore's food comes from, as arcs on a map, and what a cut does to them.
// Pure functions: no network, no React. Every share comes from lib/food/sgImports.ts; nothing is
// added here except map positions, which say where to draw a country and are not statistics.
//
// Basis labels (same three as the rest of the food layer)
//   measured  the share as printed in the source named in sgImports.ts.
//   modelled  computed here or in sgImports.ts from measured and assumed figures.
//   assumed   a stated placeholder (for example local chicken and rice taken as zero).
//
// How a cut changes the arcs
//   · A cut source shrinks by the share that is cut.
//   · Every source that is not cut (local farms included) grows by the percentage simulateSgShock
//     reports as othersIncreasePct. That is what they WOULD HAVE to deliver to close the gap. It is
//     not a forecast that they can.
//   · Extra rooftop vegetables are a separate local entry. Consumption is held fixed (as in
//     vegLocalShare), so they first fill a vegetable gap and any surplus replaces imports.
//   · Where no source is left to raise deliveries, the unfilled part is its own entry, so the
//     shares of a food always add to 100.

import type { Basis } from "./types";
import {
  SG_CATEGORIES, SG_CATEGORY_IDS, SG_SOURCES, simulateSgShock,
  type SgCategoryId, type SgCut, type SgFigure, type SgShockResult,
} from "./sgImports";

export const FOOD_ARCS_VERSION = "food-arcs-2026-11-26";

export type LonLat = [number, number];

export interface ArcPosition { lon: number; lat: number; label: string; note: string }

/**
 * Where each source is drawn. Approximate centre points of each country, used only to place an
 * arc and a label on the map. They are map positions, not statistics, and carry no basis label.
 */
export const FOOD_ARC_POSITIONS: Record<string, ArcPosition> = {
  singapore: { lon: 103.82, lat: 1.35, label: "Singapore", note: "Centre of the main island." },
  malaysia: { lon: 102.0, lat: 4.2, label: "Malaysia", note: "Centre of Peninsular Malaysia, where the road and sea links to Singapore start. The centre of the whole country falls in the sea." },
  indonesia: { lon: 113.92, lat: -0.79, label: "Indonesia", note: "Approximate centre of the country." },
  thailand: { lon: 100.99, lat: 15.87, label: "Thailand", note: "Approximate centre of the country." },
  vietnam: { lon: 108.28, lat: 14.06, label: "Vietnam", note: "Approximate centre of the country." },
  china: { lon: 104.2, lat: 35.86, label: "China", note: "Approximate centre of the country." },
  india: { lon: 78.96, lat: 20.59, label: "India", note: "Approximate centre of the country." },
  brazil: { lon: -51.93, lat: -14.24, label: "Brazil", note: "Approximate centre of the country." },
  usa: { lon: -95.71, lat: 37.09, label: "United States", note: "Approximate centre of the contiguous states." },
};

export const SINGAPORE_POSITION: LonLat = [FOOD_ARC_POSITIONS.singapore.lon, FOOD_ARC_POSITIONS.singapore.lat];

/** A source's position with its longitude shifted by a whole turn where that is the shorter way round to Singapore. */
export function drawPosition(sourceId: string): LonLat | null {
  const p = FOOD_ARC_POSITIONS[sourceId];
  if (!p) return null;
  let lon = p.lon;
  const d = lon - SINGAPORE_POSITION[0];
  if (d > 180) lon -= 360;
  else if (d < -180) lon += 360;
  return [lon, p.lat];
}

export type FoodArcKind = "import" | "other" | "local" | "local_extra" | "shortfall";
export type FoodArcShape = "arc" | "ring" | "dot";
export type FoodArcStatus = "same" | "cut" | "removed" | "grown" | "displaced" | "new" | "unfilled";

export interface FoodArc {
  id: string;
  category: SgCategoryId;
  categoryLabel: string;
  sourceId: string;
  sourceLabel: string;
  kind: FoodArcKind;
  /** arc: drawn from a country to Singapore. ring: drawn around Singapore. dot: drawn on Singapore. */
  shape: FoodArcShape;
  /** Start of the arc, longitude and latitude. Null for rings and dots. */
  from: LonLat | null;
  to: LonLat;
  /** Percent of that food's normal supply. */
  shareBefore: number;
  /** Percent of that food's normal supply while the cut lasts and with any extra rooftop vegetables. */
  shareAfter: number;
  changePp: number;
  /** Line widths in pixels, from the shares. Zero when the share is zero. */
  widthBefore: number;
  widthAfter: number;
  /** Share of this source's deliveries that is cut, 0 to 1. */
  cutShare: number;
  status: FoodArcStatus;
  /** Basis of the share before any change. */
  shareBasis: Basis;
  /** Basis of the share shown now: the same as shareBasis when nothing changed, otherwise modelled. */
  basis: Basis;
  /** Year the share before is for, where the source states one. */
  year?: number | string;
  /** What the percentage is a share of, for example "of supply" or "of imports by value". */
  unit: string;
  tooltip: string;
}

export interface BuildArcsInput {
  cuts?: SgCut[];
  /** Extra vegetables from rooftop farms, tonnes a year. */
  extraLocalVegT?: number;
}

const MIN_WIDTH_PX = 1, WIDTH_PX_PER_100 = 14;
/** Line width in pixels for a share in percent. A zero share has no line. */
export const arcWidth = (sharePct: number) => (sharePct > 0 ? Math.round((MIN_WIDTH_PX + (Math.min(100, sharePct) / 100) * WIDTH_PX_PER_100) * 100) / 100 : 0);

const round2 = (v: number) => Math.round(v * 100) / 100;
const pct = (v: number) => (v > 0 && v < 0.1 ? "under 0.1" : String(Math.round(v * 10) / 10));
const unitOf = (f: SgFigure) => f.unit.replace(/^%\s*/, "");
const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

interface Draft {
  sourceId: string; sourceLabel: string; kind: FoodArcKind; shape: FoodArcShape; from: LonLat | null;
  before: number; after: number; cutShare: number; shareBasis: Basis; year?: number | string; unit: string; status: FoodArcStatus;
}

/**
 * One entry per food per source: named countries as arcs, "all other countries" as a ring around
 * Singapore, local farms as a dot on Singapore. With no cut and no extra tonnes, after equals before.
 */
export function buildArcs(input: BuildArcsInput = {}): FoodArc[] {
  return buildArcSet(input).arcs;
}

/** The arcs together with the shock result they were built from, so a panel can show both from one run. */
export function buildArcSet(input: BuildArcsInput = {}): { arcs: FoodArc[]; result: SgShockResult; changed: boolean } {
  const result = simulateSgShock({ cuts: input.cuts ?? [], extraLocalVegT: input.extraLocalVegT ?? 0 });
  const arcs: FoodArc[] = [];

  for (const id of SG_CATEGORY_IDS) {
    const cat = SG_CATEGORIES[id];
    const res = result.categories.find((c) => c.id === id)!;
    const cutBy = new Map(res.cutSources.map((s) => [s.id, clamp01(s.cutShare)]));
    const extra = id === "vegetables" ? result.vegLocal.changePp : 0;

    const drafts: Draft[] = [];
    drafts.push({
      sourceId: "local", sourceLabel: "Local farms", kind: "local", shape: "dot", from: null,
      before: cat.localShare.value, after: cat.localShare.value, cutShare: 0, shareBasis: cat.localShare.basis, year: cat.localShare.year ?? cat.localProduction.year, unit: unitOf(cat.localShare), status: "same",
    });
    for (const s of cat.imports) {
      const other = s.id === "other";
      drafts.push({
        sourceId: s.id, sourceLabel: s.name, kind: other ? "other" : "import", shape: other ? "ring" : "arc", from: other ? null : drawPosition(s.id),
        before: s.share.value, after: s.share.value, cutShare: cutBy.get(s.id) ?? 0, shareBasis: s.share.basis, year: s.share.year, unit: unitOf(s.share), status: "same",
      });
    }

    // 1. Cut sources shrink by the cut share.
    let lost = 0, uncut = 0;
    for (const d of drafts) {
      if (d.cutShare > 0) {
        lost += d.before * d.cutShare;
        d.after = d.before * (1 - d.cutShare);
        d.status = d.after <= 1e-9 ? "removed" : "cut";
        if (d.status === "removed") d.after = 0;
      } else uncut += d.before;
    }
    // 2. Extra local vegetables fill the gap first.
    const gap = Math.max(0, lost - Math.min(lost, extra));
    // 3. Sources that are not cut grow by what the shock model says they would have to deliver.
    let unfilled = 0;
    if (gap > 1e-9) {
      if (uncut > 0) {
        const grow = 1 + gap / uncut; // the same ratio simulateSgShock rounds into othersIncreasePct
        for (const d of drafts) if (d.cutShare === 0 && d.before > 0) { d.after = d.before * grow; d.status = "grown"; }
      } else unfilled = gap;
    }
    // 4. Extra local vegetables beyond the gap replace imports, because consumption is held fixed.
    const surplus = Math.max(0, extra - lost);
    if (surplus > 1e-9) {
      const imports = drafts.filter((d) => d.kind !== "local");
      const total = imports.reduce((s, d) => s + d.after, 0);
      const keep = total > 0 ? Math.max(0, total - surplus) / total : 1;
      for (const d of imports) if (d.after > 0) { d.after *= keep; if (d.status === "same") d.status = "displaced"; }
    }
    if (extra > 0) {
      drafts.push({ sourceId: "local_extra", sourceLabel: "Extra rooftop farms", kind: "local_extra", shape: "dot", from: null, before: 0, after: extra, cutShare: 0, shareBasis: "modelled", unit: "of supply", status: "new" });
    }
    if (unfilled > 0) {
      drafts.push({ sourceId: "shortfall", sourceLabel: "Not filled", kind: "shortfall", shape: "ring", from: null, before: 0, after: unfilled, cutShare: 0, shareBasis: "modelled", unit: unitOf(cat.imports[0].share), status: "unfilled" });
    }

    for (const d of drafts) {
      const before = round2(d.before), after = round2(d.after);
      const changed = d.status !== "same";
      const head = d.kind === "local" ? `${cat.label} from local farms` : d.kind === "local_extra" ? `${cat.label} from extra rooftop farms` : d.kind === "shortfall" ? `${cat.label} with no source left to supply it` : `${cat.label} from ${d.sourceLabel === "All other countries" ? "all other countries" : d.sourceLabel}`;
      const was = `${pct(before)}% ${d.unit} (${d.shareBasis}${d.year != null ? `, ${d.year}` : ""})`;
      let tooltip: string;
      if (d.status === "same") tooltip = `${head}: ${was}.`;
      else if (d.status === "removed") tooltip = `${head}: ${was}. All of it is cut, so nothing arrives while the cut lasts (modelled).`;
      else if (d.status === "cut") tooltip = `${head}: ${was}. ${Math.round(d.cutShare * 100)}% of it is cut, leaving ${pct(after)}% while the cut lasts (modelled).`;
      else if (d.status === "grown") tooltip = `${head}: ${was}. To close the gap it would have to deliver ${res.othersIncreasePct == null ? "more" : `${pct(res.othersIncreasePct)}% more`}, which is ${pct(after)}% (modelled). This is what would be needed, not what is certain to arrive.`;
      else if (d.status === "displaced") tooltip = `${head}: ${was}. Extra rooftop vegetables replace part of it, leaving ${pct(after)}% (modelled).`;
      else if (d.status === "new") tooltip = `${head}: ${pct(after)}% ${d.unit} (modelled from the extra tonnes a year, with consumption held fixed).`;
      else tooltip = `${head}: ${pct(after)}% of normal supply. Every source is cut, so no other source is left to make it up (modelled).`;
      arcs.push({
        id: `${id}:${d.sourceId}`, category: id, categoryLabel: cat.label, sourceId: d.sourceId, sourceLabel: d.sourceLabel, kind: d.kind, shape: d.shape,
        from: d.from, to: SINGAPORE_POSITION, shareBefore: before, shareAfter: after, changePp: round2(after - before),
        widthBefore: arcWidth(before), widthAfter: arcWidth(after), cutShare: d.cutShare, status: d.status,
        shareBasis: d.shareBasis, basis: changed ? "modelled" : d.shareBasis, year: d.year, unit: d.unit, tooltip,
      });
    }
  }
  return { arcs, result, changed: arcs.some((a) => a.status !== "same") };
}

/** Every source id that needs a map position (named import countries across all foods). */
export function arcSourceIds(): string[] {
  const ids = new Set<string>();
  for (const id of SG_CATEGORY_IDS) for (const s of SG_CATEGORIES[id].imports) if (s.id !== "other") ids.add(s.id);
  return [...ids];
}

/** Years the source shares are for, per food, read from the figures themselves. */
export function shareYears(): { category: SgCategoryId; label: string; year: number | string | undefined; unit: string; source?: string }[] {
  return SG_CATEGORY_IDS.map((id) => {
    const first = SG_CATEGORIES[id].imports[0];
    const source = first.share.sourceId ? SG_SOURCES[first.share.sourceId].name.split(",")[0] : undefined;
    return { category: id, label: SG_CATEGORIES[id].label, year: first.share.year, unit: unitOf(first.share), source };
  });
}

/** Caption for the map, written from the years on the figures. */
export function arcsCaption(): string {
  const years = shareYears();
  const main = years.filter((y) => y.year === 2021).map((y) => y.label.toLowerCase());
  const rest = years.filter((y) => y.year !== 2021);
  const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  let out = `Source shares for ${list(main)} are from 2021, the last year published.`;
  for (const r of rest) out += ` ${r.label} shares are ${r.unit.replace(/^of imports /, "")} for ${r.year}${r.source ? ` (${r.source})` : ""}.`;
  return out;
}

// ── Geometry for drawing ─────────────────────────────────────────────────────────────────────

const RAD = Math.PI / 180;
const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * RAD) / 2)) / RAD;
/** Web Mercator vertical position of a latitude, in the same units as degrees of longitude. */
export const mercatorY = mercY;
const invMercY = (y: number) => (2 * Math.atan(Math.exp(y * RAD)) - Math.PI / 2) / RAD;

/**
 * Points along a curved line from `from` to `to`, bowed to one side so that lines from the same
 * country do not sit on top of each other. Drawn on a Web Mercator map it is a smooth curve.
 * `bow` is the height of the curve as a share of its length.
 */
export function arcPath(from: LonLat, to: LonLat, bow = 0.18, steps = 40): LonLat[] {
  const ax = from[0], ay = mercY(from[1]), bx = to[0], by = mercY(to[1]);
  const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
  let px = -dy / len, py = dx / len;
  if (py < 0) { px = -px; py = -py; }
  const cx = (ax + bx) / 2 + px * bow * len, cy = (ay + by) / 2 + py * bow * len;
  const out: LonLat[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    out.push([u * u * ax + 2 * u * t * cx + t * t * bx, invMercY(u * u * ay + 2 * u * t * cy + t * t * by)]);
  }
  return out;
}

/** Bow for a food's arcs, so the five foods fan out from a shared country. */
export const bowFor = (category: SgCategoryId) => 0.1 + SG_CATEGORY_IDS.indexOf(category) * 0.05;

/** Colour of each food on the map, red green blue. */
export const CATEGORY_COLOURS: Record<SgCategoryId, [number, number, number]> = {
  vegetables: [134, 239, 172],
  eggs: [229, 231, 235],
  seafood: [125, 211, 252],
  chicken: [253, 186, 116],
  rice: [216, 180, 254],
};
