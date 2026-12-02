// My block: find one building by postal code, address or name, and say what the plan means for
// it, keeping two scales apart. Pure functions: no network, no React, no clock.
//
//   your block  figures for the one building: what its roof could hold, its measured energy use,
//               and how far it is from the nearest change in the plan.
//   your area   figures the simulation gives for the whole planning area. The simulation does not
//               resolve single buildings, so these are never presented as the block's own.
//
// Basis labels (same three as the food layer)
//   measured  read from a listing or survey (BCA energy benchmarking, a measured roof survey).
//   modelled  computed here or by the simulation from measured and assumed figures.
//   assumed   rests on a stated placeholder (for example the rooftop farm yield).
//
// Lookup uses only the building listing the workspace already holds. It never calls a geocoder.

import type { Basis } from "@/lib/food/types";
import type { ScenarioResult, WorldModifier, YearResult, ModifierGeometry } from "@/lib/compass/world/types";
import { buildingFacts, ROOF_SCREENING } from "./askBuilding";
import { farmForGeometry, FARM_PARAMS } from "@/lib/food/farm";
import { ringAreaM2, toXY, type LngLat } from "./geo";

export const BLOCK_CARD_VERSION = "next-block-card-2026-11-26";

/**
 * A building as the workspace holds it (the BCA listing served by /api/sg/buildings). Every
 * DistrictBuilding fits this shape. `postal` is in the served data though not in that type.
 */
export interface BlockBuilding {
  id: string;
  name: string;
  address?: string;
  postal?: string;
  lat?: number;
  lng?: number;
  /** Planning area id. */
  area?: string | null;
  /** Measured energy use intensity by year, kWh per m² a year. */
  eui?: Record<string, number>;
  /** Measured roof survey, where one is held. */
  rooftop_solar?: { kwp: number; annual_kwh: number };
  /** Roof outline or size, where the caller already has it. */
  polygon?: [number, number][];
  footprintM2?: number;
  height?: number;
  hdb?: boolean;
}

/** A building outline from the area's map data (/api/district/{area}/vector). */
export interface BlockFootprint {
  polygon: [number, number][];
  height?: number;
  hdb?: boolean;
  /** How far the outline is from the building's listed position, metres. Zero when the position is inside it. Set by footprintFor. */
  distanceM?: number;
}

// ── Lookup ───────────────────────────────────────────────────────────────────────────────────

const ABBREVIATIONS: Record<string, string> = {
  rd: "road", st: "street", ave: "avenue", av: "avenue", dr: "drive", cres: "crescent", ctrl: "central", jln: "jalan", lor: "lorong",
  bt: "bukit", upp: "upper", nth: "north", sth: "south", pl: "place", cl: "close", ter: "terrace", hts: "heights", pk: "park", sq: "square",
  blvd: "boulevard", ind: "industrial", bldg: "building", ctr: "centre", center: "centre", intl: "international", tg: "tanjong", kg: "kampong",
};
const DROPPED = new Set(["blk", "block", "singapore", "sg", "s"]);

/** Lower-case words and numbers of a text, with common street abbreviations spelled out. */
export function blockTokens(text: string): string[] {
  return (text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’.]/g, "")
    .replace(/\bs(\d{6})\b/g, "$1")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((t) => ABBREVIATIONS[t] ?? t)
    .filter((t) => !DROPPED.has(t));
}

const isPostal = (t: string) => /^\d{6}$/.test(t);
const isNumber = (t: string) => /^\d+[a-z]?$/.test(t);

/** The 6-digit postal code of a building, from its own field or the end of its address. */
export function postalOf(b: BlockBuilding): string | null {
  if (b.postal && isPostal(String(b.postal).trim())) return String(b.postal).trim();
  const m = (b.address ?? "").match(/\b(\d{6})\b(?!.*\b\d{6}\b)/);
  return m ? m[1] : null;
}

export type BlockMatchedOn = "postal code" | "address" | "name";
export interface BlockMatch { building: BlockBuilding; matchedOn: BlockMatchedOn; score: number }

function fieldScore(query: string[], field: string[], full: number, partial: number): number {
  if (!query.length || !field.length) return 0;
  const has = (q: string) => (isNumber(q) ? field.includes(q) : field.some((f) => f === q || (q.length >= 3 && f.startsWith(q))));
  // A block or unit number must be there exactly: "21" never matches "210".
  if (query.some((q) => isNumber(q) && !has(q))) return 0;
  const hits = query.filter(has).length;
  const cover = hits / query.length;
  if (cover === 1) return full + (isNumber(query[0]) && field[0] === query[0] ? 5 : 0);
  return cover * partial;
}

const MIN_SCORE = 40;

/** Every building that matches, best first. Ties go to the shorter name, then the name, then the id. */
export function searchBlocks(query: string, buildings: BlockBuilding[], limit = 5): BlockMatch[] {
  const tokens = blockTokens(query);
  if (!tokens.length || !buildings?.length) return [];
  const postal = tokens.find(isPostal) ?? null;
  const rest = tokens.filter((t) => t !== postal);
  const wholeQuery = rest.join(" "), typed = (query ?? "").trim().toLowerCase();
  const out: (BlockMatch & { size: number })[] = [];
  for (const b of buildings) {
    const name = blockTokens(b.name ?? "");
    const bPostal = postalOf(b);
    const address = blockTokens(b.address ?? "").filter((t) => t !== bPostal);
    let score = 0, matchedOn: BlockMatchedOn = "name";
    if (postal && bPostal === postal) { score = 100; matchedOn = "postal code"; }
    if (rest.length) {
      const exactName = (b.name ?? "").trim().toLowerCase() === typed ? 98 : name.length > 0 && name.join(" ") === wholeQuery ? 95 : 0;
      const byAddress = fieldScore(rest, address, 85, 60);
      const byName = Math.max(exactName, fieldScore(rest, name, 80, 55));
      if (byAddress > score && byAddress >= byName) { score = byAddress; matchedOn = "address"; }
      else if (byName > score) { score = byName; matchedOn = "name"; }
    }
    if (score >= MIN_SCORE) out.push({ building: b, matchedOn, score: Math.round(score * 10) / 10, size: name.length });
  }
  out.sort((a, b) => b.score - a.score || a.size - b.size || (a.building.name ?? "").localeCompare(b.building.name ?? "") || String(a.building.id).localeCompare(String(b.building.id)));
  return out.slice(0, Math.max(1, limit)).map(({ size: _size, ...m }) => m);
}

/** Best match for a postal code, a block number and street, or a building name. Null when nothing fits. */
export function findBlock(query: string, buildings: BlockBuilding[]): BlockMatch | null {
  return searchBlocks(query, buildings, 1)[0] ?? null;
}

// ── Roof outline ─────────────────────────────────────────────────────────────────────────────

function inRing(p: LngLat, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segmentDistanceM(p: LngLat, a: LngLat, b: LngLat): number {
  const A = toXY(a, p), B = toXY(b, p);
  const dx = B[0] - A[0], dy = B[1] - A[1], len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(A[0] * dx + A[1] * dy) / len2));
  return Math.hypot(A[0] + t * dx, A[1] + t * dy);
}

function ringDistanceM(p: LngLat, ring: [number, number][]): number {
  if (ring.length === 1) return segmentDistanceM(p, ring[0], ring[0]);
  let best = Infinity;
  for (let i = 0; i < ring.length - 1; i++) best = Math.min(best, segmentDistanceM(p, ring[i], ring[i + 1]));
  return best;
}

/** Furthest a listed position may sit from an outline and still be taken as that building, metres. */
export const FOOTPRINT_MATCH_M = 80;

/** The outline under the building's listed position, or the nearest one within 80 m. Null when none is close. */
export function footprintFor(building: Pick<BlockBuilding, "lat" | "lng">, footprints: BlockFootprint[]): (BlockFootprint & { distanceM: number }) | null {
  if (building.lat == null || building.lng == null || !footprints?.length) return null;
  const p: LngLat = [building.lng, building.lat];
  let best: (BlockFootprint & { distanceM: number }) | null = null;
  for (const f of footprints) {
    if (!f?.polygon || f.polygon.length < 3) continue;
    // Cheap reject before the exact test: skip outlines whose first corner is over a kilometre away.
    if (Math.abs(f.polygon[0][1] - p[1]) > 0.01 || Math.abs(f.polygon[0][0] - p[0]) > 0.01) continue;
    const d = inRing(p, f.polygon) ? 0 : ringDistanceM(p, f.polygon);
    if (d <= FOOTPRINT_MATCH_M && (!best || d < best.distanceM)) best = { ...f, distanceM: d };
    if (d === 0) break;
  }
  return best;
}

/** Straight-line distance from a point to a drawn change, metres. Zero inside a zone. */
export function distanceToGeometryM(p: LngLat, g: ModifierGeometry): number {
  if (g.type === "Point") return segmentDistanceM(p, g.coordinates, g.coordinates);
  if (g.type === "LineString") return g.coordinates.length ? ringDistanceM(p, g.coordinates) : Infinity;
  const ring = g.coordinates[0] ?? [];
  if (ring.length >= 3 && inRing(p, ring)) return 0;
  return ring.length ? ringDistanceM(p, ring) : Infinity;
}

// ── The card ─────────────────────────────────────────────────────────────────────────────────

export type BlockScope = "block" | "area";
export const SCOPE_LABEL: Record<BlockScope, string> = { block: "your block", area: "your area" };

export interface BlockLine {
  id: string;
  scope: BlockScope;
  /** "your block" or "your area", shown beside every figure. */
  scopeLabel: string;
  label: string;
  /** Without the plan. Null where there is no "before" (for example distance to a change). */
  before: number | null;
  /** With the plan in the chosen year. Equal to `before` for figures the plan does not change. */
  after: number | null;
  unit: string;
  basis: Basis;
  /** Decimal places to show. */
  digits: number;
  /** Where the figure comes from, in plain words. */
  note: string;
}

export interface BlockCardInput {
  building: BlockBuilding;
  areaName: string;
  /** The run with no plan (policy only). Used when `result` is absent. */
  baseline: ScenarioResult | null;
  /** The run with the plan. Its own no-plan timeline is the comparison where present. */
  result: ScenarioResult | null;
  modifiers: WorldModifier[];
  year: number;
  /** Roof outline matched from the area's map data, where the caller found one. */
  footprint?: BlockFootprint | null;
}

export interface BlockCard {
  title: string;
  address: string | null;
  areaName: string;
  year: number;
  hasPlan: boolean;
  lines: BlockLine[];
  /** One sentence, written by code from the lines. */
  summary: string;
  /** What could not be shown and why. */
  missing: string[];
}

const yearOf = (tl: YearResult[] | undefined, year: number): YearResult | null => (tl?.length ? tl.find((y) => y.year === year) ?? tl[tl.length - 1] : null);
const round = (v: number, d: number) => { const k = 10 ** d; return Math.round(v * k) / k; };
const sharePct = (v: number) => round(v * 100, 1);

/** A number as the card shows it. */
export function formatBlockValue(v: number | null, digits = 0): string {
  if (v == null || !Number.isFinite(v)) return "none";
  return v.toLocaleString("en-SG", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Before and after as one string: a single number when the plan does not change it. */
export function formatBlockLine(l: BlockLine): string {
  if (l.before == null) return formatBlockValue(l.after, l.digits);
  if (l.after == null || round(l.before, l.digits) === round(l.after, l.digits)) return formatBlockValue(l.before, l.digits);
  return `${formatBlockValue(l.before, l.digits)} → ${formatBlockValue(l.after, l.digits)}`;
}

export function blockCard(input: BlockCardInput): BlockCard {
  const { building: b, areaName, baseline, result, year } = input;
  const modifiers = input.modifiers ?? [];
  const hasPlan = modifiers.length > 0;
  const lines: BlockLine[] = [];
  const missing: string[] = [];
  const line = (scope: BlockScope, l: Omit<BlockLine, "scope" | "scopeLabel">) => lines.push({ scope, scopeLabel: SCOPE_LABEL[scope], ...l });
  const title = b.name?.trim() || b.address?.trim() || "This building";

  // ---- Your block ------------------------------------------------------------------------------
  const polygon = b.polygon?.length ? b.polygon : input.footprint?.polygon?.length ? input.footprint.polygon : null;
  const footprintM2 = b.footprintM2 && b.footprintM2 > 0 ? b.footprintM2 : polygon ? ringAreaM2(polygon) : 0;
  const facts = footprintM2 > 0
    ? buildingFacts({ lng: b.lng ?? 0, lat: b.lat ?? 0, height: b.height ?? input.footprint?.height ?? 0, footprintM2, hdb: b.hdb ?? input.footprint?.hdb, areaName })
    : [];
  const fact = (field: string) => { const f = facts.find((x) => x.field === field); return typeof f?.value === "number" ? f.value : null; };
  const usable = `${ROOF_SCREENING.usableRoof * 100}% of a ${Math.round(footprintM2).toLocaleString("en-SG")} m² roof outline`;
  // An outline that is only near the listed position may belong to a neighbour. Say so on the figure.
  const offBy = !b.polygon?.length && !(b.footprintM2 && b.footprintM2 > 0) && input.footprint?.distanceM ? Math.round(input.footprint.distanceM) : 0;
  const outlineDoubt = offBy > 0 ? ` The outline used is the nearest one on the map, ${offBy} m from the building's listed position. If it is a neighbour's, this figure is wrong.` : "";

  if (b.rooftop_solar?.annual_kwh) {
    line("block", { id: "block_solar_potential", label: "Solar power the roof could make", before: b.rooftop_solar.annual_kwh, after: b.rooftop_solar.annual_kwh, unit: "kWh a year", basis: "measured", digits: 0, note: `Roof survey held for this building (${b.rooftop_solar.kwp.toLocaleString("en-SG")} kWp). A potential: the plan does not change it.` });
  } else if (fact("roof_solar_kwh_year") != null) {
    line("block", { id: "block_solar_potential", label: "Solar power the roof could make", before: fact("roof_solar_kwh_year"), after: fact("roof_solar_kwh_year"), unit: "kWh a year", basis: "modelled", digits: 0, note: `${usable}, ${ROOF_SCREENING.kwpPerM2} kWp per m², ${ROOF_SCREENING.yieldKWhPerKwp} kWh per kWp a year. A potential: the plan does not change it.${outlineDoubt}` });
  }

  const hosted = modifiers.filter((m) => m.metadata?.hostBuildingId === b.id && (m.metadata?.builtYear ?? 0) <= year);
  const hostedKWh = hosted.reduce((s, m) => s + (m.effects?.solarAnnualKWhDelta ?? 0), 0);
  if (hostedKWh > 0) {
    line("block", { id: "block_solar_in_plan", label: "Solar the plan puts on this roof", before: 0, after: hostedKWh, unit: "kWh a year", basis: "modelled", digits: 0, note: `From ${hosted.length === 1 ? "the change" : `${hosted.length} changes`} in the plan placed on this building and built by ${year}.` });
  }

  const people = polygon
    ? farmForGeometry({ type: "Polygon", coordinates: [polygon] }).peopleFed.typical
    : fact("roof_farm_people_fed");
  if (people != null && footprintM2 > 0) {
    line("block", { id: "block_farm_people", label: "People a rooftop farm here could supply with vegetables", before: Math.round(people), after: Math.round(people), unit: "people", basis: "assumed", digits: 0, note: `A farm on ${usable} at an assumed yield, ${FARM_PARAMS.vegNeedGPerDay.value} g of vegetables per person a day. Instead of the solar, not as well as. The roof's strength is not checked.${outlineDoubt}` });
  }
  if (footprintM2 <= 0 && !b.rooftop_solar?.annual_kwh) missing.push("No roof outline is held for this building, so no roof solar or rooftop farm figure is shown.");

  const euiYears = Object.keys(b.eui ?? {}).sort();
  const euiYear = euiYears[euiYears.length - 1];
  if (euiYear && Number.isFinite(b.eui![euiYear])) {
    line("block", { id: "block_eui", label: `Energy used per m² of floor (${euiYear})`, before: b.eui![euiYear], after: b.eui![euiYear], unit: "kWh per m² a year", basis: "measured", digits: 0, note: "BCA building energy benchmarking. The simulation does not change a single building's energy use." });
  }

  let nearest: { m: WorldModifier; d: number } | null = null;
  if (hasPlan && b.lat != null && b.lng != null) {
    for (const m of modifiers) {
      const d = distanceToGeometryM([b.lng, b.lat], m.geometry);
      if (Number.isFinite(d) && (!nearest || d < nearest.d)) nearest = { m, d };
    }
    if (nearest) {
      line("block", { id: "block_nearest_change", label: `Distance to the nearest change (${nearest.m.label})`, before: null, after: Math.round(nearest.d), unit: "m", basis: "modelled", digits: 0, note: `Straight line on the map from the building's listed position to the nearest of ${modifiers.length} ${modifiers.length === 1 ? "change" : "changes"}${nearest.m.metadata?.builtYear ? `, built in ${nearest.m.metadata.builtYear}` : ""}. Walking distance is longer.` });
    }
  } else if (hasPlan) missing.push("This building has no map position, so no distance to the plan is shown.");

  // ---- Your area -------------------------------------------------------------------------------
  const base = yearOf(result?.baselineTimeline?.length ? result.baselineTimeline : baseline?.timeline, year);
  const plan = hasPlan && result ? yearOf(result.timeline, year) : null;
  const shown = plan ?? base;
  if (base && shown) {
    const areaNote = `Whole of ${areaName}, ${shown.year}. The simulation works on trips between stops and stations across the area, not on single buildings.`;
    const bs = base.modeShare, ps = shown.modeShare;
    line("area", { id: "area_car_share", label: "Trips made by car", before: sharePct(bs.car), after: sharePct(ps.car), unit: "% of trips", basis: "modelled", digits: 1, note: areaNote });
    line("area", { id: "area_walk_cycle_share", label: "Trips made on foot or by bicycle", before: sharePct(bs.walk + bs.cycle), after: sharePct(ps.walk + ps.cycle), unit: "% of trips", basis: "modelled", digits: 1, note: areaNote });
    line("area", { id: "area_transit_share", label: "Trips made by bus or MRT", before: sharePct(bs.bus + bs.mrt), after: sharePct(ps.bus + ps.mrt), unit: "% of trips", basis: "modelled", digits: 1, note: areaNote });
    if (base.heatExposureIndex > 0) {
      line("area", { id: "area_heat", label: "Heat on walks and rides", before: 100, after: round((shown.heatExposureIndex / base.heatExposureIndex) * 100, 1), unit: "index, no plan = 100", basis: "modelled", digits: 1, note: `${areaNote} Exposure of walking and cycling trips to unshaded heat, weighted by distance travelled.` });
    }
    if (plan) {
      line("area", { id: "area_co2", label: "Transport CO₂ avoided this year", before: 0, after: round(plan.annualCO2AvoidedTonnes, 0), unit: "tonnes", basis: "modelled", digits: 0, note: areaNote });
    }
  } else missing.push(`No simulation result is held for ${areaName} yet, so no area figures are shown.`);

  // ---- Summary ---------------------------------------------------------------------------------
  const car = lines.find((l) => l.id === "area_car_share");
  const dist = nearest ? (nearest.d >= 1000 ? `${round(nearest.d / 1000, 1)} km` : `${Math.round(nearest.d)} m`) : null;
  const carPart = car
    ? car.before === car.after
      ? `car trips stay at ${formatBlockValue(car.before, 1)}% of all trips`
      : `car trips go from ${formatBlockValue(car.before, 1)}% to ${formatBlockValue(car.after, 1)}% of all trips`
    : null;
  let summary: string;
  if (!hasPlan) summary = `There is no plan yet, so this card shows what is held on ${title} and the no-plan figures for ${areaName}${shown ? ` in ${shown.year}` : ""}.`;
  else if (dist && carPart && plan) summary = `In ${plan.year} the nearest change in the plan is ${dist} from ${title}, and across the whole of ${areaName} ${carPart} (modelled).`;
  else if (dist) summary = `The nearest change in the plan is ${dist} from ${title}; the plan has not been simulated for ${areaName} yet, so no area change is shown.`;
  else if (carPart && plan) summary = `Across the whole of ${areaName} in ${plan.year} ${carPart} (modelled); ${title} has no map position, so no distance to the plan is shown.`;
  else summary = `The plan has ${modifiers.length} ${modifiers.length === 1 ? "change" : "changes"}, but neither a map position for ${title} nor a simulation result for ${areaName} is held yet.`;

  return { title, address: b.address?.trim() || null, areaName, year: shown?.year ?? year, hasPlan, lines, summary, missing };
}
