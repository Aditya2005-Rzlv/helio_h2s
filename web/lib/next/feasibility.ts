// Physical feasibility screening for plan changes.
//
// Each change in a plan (a line, a zone or a point) is tested against the map: existing roads,
// building outlines, rail track, stations, bus stops, nature areas and the area boundary, and
// against the other changes in the same plan. The result says whether the change is ok, needs
// attention (warning) or cannot go where it was put (blocked), with the reason, the feature it
// conflicts with and the place on the map.
//
// These are screening checks on open map data, not engineering approval. They catch placements
// that cannot work as drawn; they do not replace a site survey, a structural check of a roof or
// a road-safety audit.
//
// Pure: no network, no DOM, no file access. The caller supplies the map data (see ContextInput;
// lib/next/feasibilityData.ts reads it from the repo's data files on the server).
//
// Every issue carries a `basis`:
//   "measured"  the conflict follows from mapped geometry alone (a line crosses an outline);
//   "assumed"   it also depends on a constant the map data does not hold (road width, a roof
//               setback, a stop spacing). The constants used are listed on the issue.

import type { WorldModifier, ModifierGeometry } from "@/lib/compass/world/types";
import { kindOf, KIND_META, presetFor, type ModifierKind } from "./kinds";
import { toXY, toLngLat, scaleGeometry, type LngLat, type XY } from "./geo";
import { ROOF_SCREENING } from "./askBuilding";
import { buildRoadGraphXY, routeModifier, routedOf, type RoadGraph, type RoutedModifier, type RoutedContext, type RoutingStatus } from "./roadRoute";

// ---- Assumed constants ---------------------------------------------------------------------------
// The road data carries a class but no width; building outlines carry no roof type; nothing in the
// data files gives a setback or a stop spacing. Each value below is therefore an assumption, named
// here once and reported on every issue that depends on it.

export interface AssumedConstant {
  value: number;
  unit: string;
  note: string;
}

export const ASSUMED = {
  laneWidthM: { value: 3.5, unit: "m", note: "Width of one traffic lane. The road data has no width, so carriageway width is lanes × this value." },
  newRoadWidthM: { value: 7, unit: "m", note: "Carriageway of a new road: two lanes of the assumed lane width." },
  roadConnectToleranceM: { value: 15, unit: "m", note: "How close a new road's end must come to an existing road to count as connected. Allows for the ~4 m simplification of the road lines." },
  roadOverlapMinM: { value: 30, unit: "m", note: "A new road following an existing one for longer than this is treated as lying on top of it, not crossing it." },
  roadParallelAngleDeg: { value: 20, unit: "°", note: "Two road lines within this angle of each other count as parallel." },
  junctionMinAngleDeg: { value: 60, unit: "°", note: "A crossing at a sharper angle than this is reported as a skewed junction." },
  crossingClusterM: { value: 40, unit: "m", note: "Crossings closer together than this are reported once (the two carriageways of a divided road, a pair of tracks)." },
  onRoadToleranceM: { value: 12, unit: "m", note: "A change that belongs on a road (bus lane, car-light street) counts as on the road within this distance of the carriageway edge." },
  onRoadMinShare: { value: 0.7, unit: "share", note: "Share of an on-road change that must follow an existing road before it passes without a warning." },
  onRoadBlockShare: { value: 0.2, unit: "share", note: "Below this share on an existing road, an on-road change is treated as having no road to sit on." },
  pathBuildingToleranceM: { value: 3, unit: "m", note: "A path may clip a building outline by this much before it counts as running through it (outline and position error)." },
  railReserveHalfWidthM: { value: 8, unit: "m", note: "Half-width of the strip kept clear around a mapped track. The rail data has track centre lines only and does not say whether the track is on a viaduct or in a tunnel." },
  railAlongMinM: { value: 30, unit: "m", note: "A change inside the rail strip for longer than this is treated as running along the track." },
  stationBoxRadiusM: { value: 45, unit: "m", note: "Stations are mapped as points. A circle of this radius stands in for the station building." },
  kerbsideToleranceM: { value: 20, unit: "m", note: "A kerbside change (bus stop, charger) must be within this distance of a carriageway edge." },
  duplicateStopM: { value: 30, unit: "m", note: "A new stop closer than this to an existing stop is treated as a duplicate of it." },
  minStopSpacingM: { value: 150, unit: "m", note: "Spacing below which a new stop is reported as close to an existing one." },
  minStationSpacingM: { value: 500, unit: "m", note: "Spacing below which a new rail station is reported as close to an existing one." },
  stationRailToleranceM: { value: 50, unit: "m", note: "A new rail station further than this from mapped track is reported as off the line." },
  boundaryToleranceM: { value: 25, unit: "m", note: "A change may sit this far outside the simulated district or the planning-area boundary before it counts as outside (the boundary is simplified)." },
  areaBlockShare: { value: 0.5, unit: "share", note: "A zone with at least this share covered by buildings, carriageway or rail is blocked rather than warned." },
  areaIgnoreShare: { value: 0.02, unit: "share", note: "Overlap below this share of a zone is ignored (sampling and outline error)." },
  minUsefulGreenAreaM2: { value: 100, unit: "m²", note: "Smallest plantable remainder that still counts as a useful green zone." },
  roofUsableShare: { value: ROOF_SCREENING.usableRoof, unit: "share", note: "Share of a roof left after plant, setbacks and access. The same share the building inspector uses (lib/next/askBuilding.ts)." },
  roofEdgeSetbackM: { value: 2, unit: "m", note: "Strip kept clear along the roof edge. The usable roof is the smaller of this inset and the usable share." },
  roofSnapToleranceM: { value: 30, unit: "m", note: "A roof change placed off an outline is checked against the nearest building within this distance, with a warning (listed building positions are address points and can sit beside the outline)." },
  minRoofInstallM2: { value: 20, unit: "m²", note: "Below this usable area no reduced size is offered." },
  solarKwpPerM2: { value: ROOF_SCREENING.kwpPerM2, unit: "kWp per m²", note: "Solar capacity per m² of usable roof, as in lib/next/askBuilding.ts." },
  solarYieldKWhPerKwp: { value: ROOF_SCREENING.yieldKWhPerKwp, unit: "kWh per kWp per year", note: "Annual yield used to turn a change's kWh into panel area, as in lib/next/askBuilding.ts." },
  shadeSearchM: { value: 60, unit: "m", note: "Neighbours within this distance are screened for shading." },
  shadeObstructionRatio: { value: 1, unit: "height : distance", note: "A neighbour taller than the roof by at least its distance (a 45° obstruction) is reported as heavy shading." },
  planOverlapShare: { value: 0.2, unit: "share", note: "Two zones in one plan sharing at least this share of the smaller one are treated as on the same ground." },
  duplicatePointM: { value: 30, unit: "m", note: "Two point changes of the same kind closer than this are treated as duplicates." },
  duplicateLineM: { value: 8, unit: "m", note: "Two lines of the same kind within this distance for half their length are treated as duplicates." },
} satisfies Record<string, AssumedConstant>;

export type AssumedKey = keyof typeof ASSUMED;

export type RoadClass = "motorway" | "trunk" | "primary" | "secondary" | "tertiary" | "residential" | "unclassified";

/** Lanes per mapped centre line (divided roads are mapped as one line per direction). Assumed. */
export const ROAD_LANES_ASSUMED: Record<RoadClass, number> = { motorway: 4, trunk: 3, primary: 3, secondary: 2, tertiary: 2, residential: 2, unclassified: 2 };
const EXPRESSWAY: RoadClass[] = ["motorway", "trunk"];
const MAJOR: RoadClass[] = ["motorway", "trunk", "primary"];
const CLASS_LABEL: Record<RoadClass, string> = {
  motorway: "an expressway",
  trunk: "a trunk road",
  primary: "a major road (primary class)",
  secondary: "a secondary road",
  tertiary: "a local road (tertiary class)",
  residential: "a residential street",
  unclassified: "a minor road",
};

/** What a point change inside a building outline means, by kind. */
const POINT_IN_BUILDING: Partial<Record<FeasibilityKind, Severity>> = { battery: "warning" };

// ---- Public types --------------------------------------------------------------------------------

export type Status = "ok" | "warning" | "blocked";
export type Severity = "warning" | "blocked";
export type Basis = "measured" | "assumed";
/** Change kinds the checks know: every kind in lib/next/kinds.ts (a new road is one of them). */
export type FeasibilityKind = ModifierKind | "new_road";
export type RuleFamily = "new_road" | "path" | "on_road" | "area" | "road_zone" | "policy_zone" | "roof" | "point";

export type IssueCode =
  | "invalid_geometry" | "outside_area" | "outside_planning_area"
  | "road_through_building" | "road_crosses_rail" | "road_through_station" | "road_through_water" | "road_through_nature"
  | "road_crosses_expressway" | "road_crosses_major_road" | "road_needs_junction" | "road_meets_roads" | "road_skewed_junction" | "road_overlaps_road"
  | "road_endpoint_unconnected" | "road_joins_expressway"
  | "path_through_building" | "path_on_rail" | "path_crosses_rail" | "path_through_water" | "path_through_nature"
  | "path_crosses_expressway" | "path_crosses_road" | "path_along_expressway"
  | "onroad_off_road"
  | "area_overlaps_building" | "area_overlaps_road" | "area_overlaps_rail" | "area_overlaps_station" | "area_overlaps_water"
  | "area_overlaps_nature" | "area_mostly_unusable" | "area_too_small" | "zone_no_road"
  | "roof_not_found" | "roof_nearest_used" | "roof_too_small" | "roof_overcommitted" | "roof_existing_solar" | "roof_shaded" | "roof_partly_off"
  | "point_in_building" | "point_far_from_road" | "point_on_expressway" | "point_on_rail" | "point_on_station"
  | "point_duplicate_stop" | "point_close_to_stop" | "station_off_rail" | "station_too_close"
  | "plan_overlaps_change" | "plan_duplicate" | "plan_road_through_change";

export interface FeatureRef {
  type: "road" | "building" | "rail" | "station" | "bus_stop" | "nature" | "water" | "boundary" | "change";
  id: string;
  name: string;
}

export interface Issue {
  /** Stable identifier of the rule that fired. */
  code: IssueCode;
  severity: Severity;
  /** Plain sentence naming the conflicting thing. */
  message: string;
  basis: Basis;
  /** The assumed constants the issue depends on (empty when basis is "measured"). */
  assumed: { name: AssumedKey | "roadLanes"; value: number; unit: string; note: string }[];
  feature?: FeatureRef;
  /** Where the conflict is, [lng, lat]. */
  location?: LngLat;
  /** The conflicting stretch of the change, when it is a stretch and not a spot. */
  segment?: LngLat[];
  /** Another change in the plan this one conflicts with. */
  otherModifierId?: string;
  /** What would resolve it. */
  fix?: string;
}

/** The largest size that passes, for the "reduce to feasible size" action. */
export interface Reduction {
  /** True when reduceToFeasible() can apply it to the modifier. */
  applicable: boolean;
  /** "Reduce to 240 m² (41 kWp)". */
  text: string;
  usableRoofM2?: number;
  /** Solar: capacity and yearly output at the reduced size. */
  kwp?: number;
  annualKWh?: number;
  /** Farm or zone: area to draw at the reduced size. */
  areaM2?: number;
}

export interface RoofUse {
  buildingId: string;
  buildingName: string;
  footprintM2: number;
  /** Usable roof after setback and usable share (or from a measured capacity when held). */
  usableM2: number;
  usableBasis: Basis;
  /** Usable roof this change asks for. */
  requestedM2: number;
  /** Usable roof already taken by earlier changes in the plan. */
  committedM2: number;
  heightM: number | null;
}

export interface ChangeResult {
  modifierId: string;
  label: string;
  kind: FeasibilityKind;
  rule: RuleFamily;
  status: Status;
  issues: Issue[];
  /** Set when a smaller version would pass. */
  reduction?: Reduction;
  roof?: RoofUse;
  /** Checks that could not run for this change because the data does not hold what they need. */
  notChecked: string[];
  /**
   * Which placement was checked: the change as drawn, or its street path or kerb position
   * (`modifier.routed`, see lib/next/roadRoute.ts) when it carries one.
   */
  checked: "drawn" | "routed";
  /** Share of a line that follows an existing road (0..1), for lines. */
  alongRoadShare?: number;
  /** Zones: share that is unusable and the area that remains. */
  unusableShare?: number;
  remainingAreaM2?: number;
  elapsedMs: number;
}

export interface PlanResult {
  status: Status;
  results: ChangeResult[];
  byId: Record<string, ChangeResult>;
  counts: Record<Status, number>;
  /** One line for the panel header: "5 changes: 3 ok, 1 needs attention, 1 cannot be built as drawn". */
  summary: string;
  /** Layers the context did not hold, so the checks that use them did not run. */
  dataGaps: string[];
  elapsedMs: number;
}

// ---- Context -------------------------------------------------------------------------------------

export interface RoadInput { id?: string; cls: RoadClass; path: LngLat[]; name?: string; widthM?: number }
export interface BuildingInput { id?: string; ring: LngLat[]; heightM?: number | null; name?: string; existingSolar?: boolean; measuredKwp?: number }
/** A listed building known by position only; attached to the outline that contains it or is nearest. */
export interface NamedBuildingInput { id: string; name: string; pos: LngLat; existingSolar?: boolean; measuredKwp?: number }
export interface RailInput { id?: string; type?: string; path: LngLat[] }
export interface PlaceInput { id: string; name?: string; pos: LngLat }
export interface ZoneInput { id?: string; kind: string; label: string; ring: LngLat[] }

/** Plain JSON the caller assembles from map data. Coordinates are [lng, lat]. */
export interface ContextInput {
  areaId: string;
  areaName: string;
  /**
   * Outer rings of the planning-area boundary. With no `district`, a change outside it is blocked;
   * with one, a change outside it but inside the district gets a warning. Omit to skip the check.
   */
  boundary?: LngLat[][];
  /**
   * Outer rings of the extent the simulation covers (the district its travel corridors span).
   * When supplied, a change is blocked only when it is outside both this and the boundary.
   */
  district?: LngLat[][];
  roads: RoadInput[];
  buildings: BuildingInput[];
  namedBuildings?: NamedBuildingInput[];
  rail: RailInput[];
  stations: PlaceInput[];
  busStops: PlaceInput[];
  /** Protected or sensitive nature polygons. */
  nature?: ZoneInput[];
  /** Water bodies. The repo's data files hold none; supply them when available. */
  water?: ZoneInput[];
  /** Layers known to be missing, reported back on every plan result. */
  dataGaps?: string[];
}

type BBox = [number, number, number, number];

interface Road { id: string; name: string | null; cls: RoadClass; halfW: number; widthAssumed: boolean; pts: XY[] }
interface Bld { id: string; aliasIds: string[]; name: string | null; /** Set when a station's mapped position falls inside the outline. */ station: string | null; ring: XY[]; bbox: BBox; areaM2: number; centre: XY; heightM: number | null; existingSolar: boolean; measuredKwp: number | null; cap?: RoofCap }
/** Usable roof of one building: by outline for any use, and for solar from a measured capacity when one is held. */
interface RoofCap { insetM2: number; geomM2: number; solarM2: number; solarBasis: Basis }
interface Rail { id: string; type: string; pts: XY[] }
interface Place { id: string; name: string; p: XY }
interface Zone { id: string; kind: string; label: string; ring: XY[]; bbox: BBox }
interface SegRef { f: number; i: number }

class Grid {
  private cells = new Map<number, number[]>();
  private boxes: BBox[] = [];
  private stamp: number[] = [];
  private tick = 0;
  constructor(private cell: number) {}
  private key(ix: number, iy: number) { return (ix + 50_000) * 100_003 + (iy + 50_000); }
  insert(b: BBox): number {
    const id = this.boxes.length;
    this.boxes.push(b);
    this.stamp.push(0);
    const c = this.cell;
    for (let ix = Math.floor(b[0] / c); ix <= Math.floor(b[2] / c); ix++)
      for (let iy = Math.floor(b[1] / c); iy <= Math.floor(b[3] / c); iy++) {
        const k = this.key(ix, iy);
        const list = this.cells.get(k);
        if (list) list.push(id);
        else this.cells.set(k, [id]);
      }
    return id;
  }
  query(b: BBox): number[] {
    const out: number[] = [];
    const c = this.cell, t = ++this.tick;
    for (let ix = Math.floor(b[0] / c); ix <= Math.floor(b[2] / c); ix++)
      for (let iy = Math.floor(b[1] / c); iy <= Math.floor(b[3] / c); iy++) {
        const list = this.cells.get(this.key(ix, iy));
        if (!list) continue;
        for (const id of list) {
          if (this.stamp[id] === t) continue;
          this.stamp[id] = t;
          const q = this.boxes[id];
          if (q[2] >= b[0] && q[0] <= b[2] && q[3] >= b[1] && q[1] <= b[3]) out.push(id);
        }
      }
    return out;
  }
}

export interface FeasibilityContext {
  areaId: string;
  areaName: string;
  origin: LngLat;
  dataGaps: string[];
  /** Counts of what was indexed, for reporting. */
  stats: { roads: number; roadSegments: number; buildings: number; namedBuildings: number; buildingsWithHeight: number; railSegments: number; stations: number; busStops: number; nature: number; water: number; buildMs: number };
  /** Internal indexes. Not part of the public contract. */
  _: {
    boundary: XY[][] | null;
    district: XY[][] | null;
    /** Routable street graph, built on first use (roadGraphOf). */
    graph: RoadGraph | null;
    roads: Road[]; roadSegs: SegRef[]; roadGrid: Grid;
    blds: Bld[]; bldGrid: Grid;
    rails: Rail[]; railSegs: SegRef[]; railGrid: Grid;
    stations: Place[]; busStops: Place[]; landmarks: Place[];
    nature: Zone[]; water: Zone[];
  };
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const GRID_CELL_M = 80;
const MAX_HALF_WIDTH_M = 12;

const openRing = <T extends number[]>(r: T[]): T[] => (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r);
const validPt = (p: unknown): p is LngLat => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

function bboxOf(pts: XY[], pad = 0): BBox {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

function ringArea(r: XY[]): number {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i], q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
}

function ringCentre(r: XY[]): XY {
  let x = 0, y = 0;
  for (const p of r) { x += p[0]; y += p[1]; }
  return [x / Math.max(1, r.length), y / Math.max(1, r.length)];
}

function inRing(p: XY, ring: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function distPtSeg(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function distPtRing(p: XY, ring: XY[]): number {
  let d = Infinity;
  for (let i = 0; i < ring.length; i++) d = Math.min(d, distPtSeg(p, ring[i], ring[(i + 1) % ring.length]));
  return d;
}

/** Intersection of segments ab and cd: parameter along ab, and the point. */
function segInt(a: XY, b: XY, c: XY, d: XY): { t: number; p: XY } | null {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, p: [a[0] + t * rx, a[1] + t * ry] };
}

function distSegSeg(a: XY, b: XY, c: XY, d: XY): number {
  if (segInt(a, b, c, d)) return 0;
  return Math.min(distPtSeg(a, c, d), distPtSeg(b, c, d), distPtSeg(c, a, b), distPtSeg(d, a, b));
}

/** Acute angle between two directions, degrees (0 = parallel, 90 = perpendicular). */
function acuteAngle(u: XY, v: XY): number {
  const lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1]);
  if (lu === 0 || lv === 0) return 90;
  return (Math.acos(Math.min(1, Math.abs(u[0] * v[0] + u[1] * v[1]) / (lu * lv))) * 180) / Math.PI;
}

const lineLen = (l: XY[]) => {
  let s = 0;
  for (let i = 1; i < l.length; i++) s += Math.hypot(l[i][0] - l[i - 1][0], l[i][1] - l[i - 1][1]);
  return s;
};

/** The stretches of a line that lie inside a ring. */
function lineInRing(line: XY[], ring: XY[]): { lengthM: number; stretches: XY[][] } {
  let lengthM = 0;
  const stretches: XY[][] = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const ts = [0, 1];
    for (let j = 0; j < ring.length; j++) {
      const x = segInt(a, b, ring[j], ring[(j + 1) % ring.length]);
      if (x) ts.push(x.t);
    }
    ts.sort((p, q) => p - q);
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let k = 1; k < ts.length; k++) {
      if (ts[k] - ts[k - 1] < 1e-9) continue;
      const m = (ts[k] + ts[k - 1]) / 2;
      if (!inRing([a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m], ring)) continue;
      const p: XY = [a[0] + (b[0] - a[0]) * ts[k - 1], a[1] + (b[1] - a[1]) * ts[k - 1]];
      const q: XY = [a[0] + (b[0] - a[0]) * ts[k], a[1] + (b[1] - a[1]) * ts[k]];
      lengthM += segLen * (ts[k] - ts[k - 1]);
      const last = stretches[stretches.length - 1];
      if (last && Math.hypot(last[last.length - 1][0] - p[0], last[last.length - 1][1] - p[1]) < 1e-6) last.push(q);
      else stretches.push([p, q]);
    }
  }
  return { lengthM, stretches };
}

interface Sample { p: XY; d: XY; s: number }

/** Points every `step` metres along a line, with the local direction and distance from the start. */
function walk(line: XY[], step: number): Sample[] {
  const out: Sample[] = [];
  let s0 = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len === 0) continue;
    const d: XY = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) out.push({ p: [a[0] + (b[0] - a[0]) * (k / n), a[1] + (b[1] - a[1]) * (k / n)], d, s: s0 + (len * k) / n });
    s0 += len;
  }
  return out;
}

/** Runs of consecutive flagged samples: [first index, last index, length in metres]. */
function runs(samples: Sample[], flag: (i: number) => boolean): [number, number, number][] {
  const out: [number, number, number][] = [];
  let start = -1;
  for (let i = 0; i <= samples.length; i++) {
    const on = i < samples.length && flag(i);
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      out.push([start, i - 1, samples[i - 1].s - samples[start].s]);
      start = -1;
    }
  }
  return out;
}

/** Sample points inside a ring on a square grid sized to give at most ~maxSamples points. */
function sampleRing(ring: XY[], maxSamples = 2500, minCell = 1): { pts: XY[]; cellM2: number } {
  const b = bboxOf(ring);
  const area = Math.max(1, ringArea(ring));
  const cell = Math.max(minCell, Math.sqrt(area / maxSamples));
  const pts: XY[] = [];
  for (let x = b[0] + cell / 2; x < b[2]; x += cell) for (let y = b[1] + cell / 2; y < b[3]; y += cell) if (inRing([x, y], ring)) pts.push([x, y]);
  if (!pts.length) pts.push(ringCentre(ring));
  return { pts, cellM2: area / pts.length };
}

/** Index the map data once per area. Checks then run against the returned context. */
export function buildContext(input: ContextInput): FeasibilityContext {
  const t0 = now();
  const firstPt = input.boundary?.[0]?.[0] ?? input.roads[0]?.path[0] ?? input.buildings[0]?.ring[0] ?? input.stations[0]?.pos ?? ([103.8, 1.35] as LngLat);
  let origin: LngLat = firstPt;
  if (input.boundary?.length) {
    const all = input.boundary.flat().filter(validPt);
    if (all.length) origin = [all.reduce((s, p) => s + p[0], 0) / all.length, all.reduce((s, p) => s + p[1], 0) / all.length];
  }
  const xy = (p: LngLat) => toXY(p, origin);
  const line = (pts: LngLat[]) => pts.filter(validPt).map(xy);

  const roads: Road[] = [], roadSegs: SegRef[] = [], roadGrid = new Grid(GRID_CELL_M);
  for (const r of input.roads) {
    const pts = line(r.path);
    if (pts.length < 2) continue;
    const cls: RoadClass = r.cls in ROAD_LANES_ASSUMED ? r.cls : "unclassified";
    const width = r.widthM && r.widthM > 0 ? r.widthM : ROAD_LANES_ASSUMED[cls] * ASSUMED.laneWidthM.value;
    const f = roads.length;
    roads.push({ id: r.id ?? `road_${cls}_${f}`, name: r.name?.trim() || null, cls, halfW: width / 2, widthAssumed: !(r.widthM && r.widthM > 0), pts });
    for (let i = 1; i < pts.length; i++) {
      roadGrid.insert(bboxOf([pts[i - 1], pts[i]]));
      roadSegs.push({ f, i });
    }
  }

  const blds: Bld[] = [], bldGrid = new Grid(GRID_CELL_M);
  for (const b of input.buildings) {
    const ring = openRing(line(b.ring));
    if (ring.length < 3) continue;
    const areaM2 = ringArea(ring);
    if (areaM2 < 1) continue;
    const bb = bboxOf(ring);
    bldGrid.insert(bb);
    blds.push({ id: b.id ?? `bld_${blds.length}`, aliasIds: [], name: b.name?.trim() || null, station: null, ring, bbox: bb, areaM2, centre: ringCentre(ring), heightM: typeof b.heightM === "number" && b.heightM > 0 ? b.heightM : null, existingSolar: !!b.existingSolar, measuredKwp: b.measuredKwp && b.measuredKwp > 0 ? b.measuredKwp : null });
  }
  // A listed building gives its name to the outline that contains its position. Positions that
  // fall outside every outline are left unattached: snapping them to the nearest outline was
  // found to put names on the wrong building (some listed positions are hundreds of metres off).
  let named = 0;
  for (const n of input.namedBuildings ?? []) {
    if (!validPt(n.pos)) continue;
    const p = xy(n.pos);
    const host = bldGrid.query([p[0], p[1], p[0], p[1]]).map((i) => blds[i]).find((b) => inRing(p, b.ring));
    if (!host) continue;
    named++;
    host.aliasIds.push(n.id);
    if (!host.name) host.name = n.name;
    if (n.existingSolar) host.existingSolar = true;
    if (n.measuredKwp && n.measuredKwp > 0) host.measuredKwp = Math.max(host.measuredKwp ?? 0, n.measuredKwp);
  }

  const rails: Rail[] = [], railSegs: SegRef[] = [], railGrid = new Grid(GRID_CELL_M);
  for (const r of input.rail) {
    const pts = line(r.path);
    if (pts.length < 2) continue;
    const f = rails.length;
    rails.push({ id: r.id ?? `rail_${f}`, type: r.type ?? "rail", pts });
    for (let i = 1; i < pts.length; i++) {
      railGrid.insert(bboxOf([pts[i - 1], pts[i]]));
      railSegs.push({ f, i });
    }
  }

  const place = (x: PlaceInput, fallback: string): Place => ({ id: x.id, name: x.name?.trim() || fallback, p: xy(x.pos) });
  const stations = input.stations.filter((s) => validPt(s.pos)).map((s) => place(s, "a rail station"));
  const busStops = input.busStops.filter((s) => validPt(s.pos)).map((s) => place(s, `bus stop ${s.id}`));
  for (const st of stations) {
    const host = bldGrid.query([st.p[0], st.p[1], st.p[0], st.p[1]]).map((i) => blds[i]).find((b) => inRing(st.p, b.ring));
    if (host) host.station = st.name;
  }
  const zone = (z: ZoneInput, i: number, pre: string): Zone | null => {
    const ring = openRing(line(z.ring));
    return ring.length < 3 ? null : { id: z.id ?? `${pre}_${i}`, kind: z.kind, label: z.label, ring, bbox: bboxOf(ring) };
  };
  const nature = (input.nature ?? []).map((z, i) => zone(z, i, "nature")).filter((z): z is Zone => !!z);
  const water = (input.water ?? []).map((z, i) => zone(z, i, "water")).filter((z): z is Zone => !!z);
  const landmarks: Place[] = [
    ...stations.map((s) => ({ ...s, name: `${s.name} station` })),
    ...blds.filter((b) => b.name).map((b) => ({ id: b.id, name: b.name as string, p: b.centre })),
    ...input.busStops.filter((s) => validPt(s.pos) && s.name?.trim()).map((s) => ({ id: s.id, name: `the ${s.name!.trim()} bus stop`, p: xy(s.pos) })),
  ];

  const dataGaps = [...(input.dataGaps ?? [])];
  const rings = (rs?: LngLat[][]) => (rs?.length ? rs.map((r) => openRing(line(r))).filter((r) => r.length >= 3) : null);
  const boundary = rings(input.boundary), district = rings(input.district);
  if (!boundary && !district) dataGaps.push("Area boundary not supplied: the outside-the-area check did not run.");
  else if (!district) dataGaps.push("The extent the simulation covers was not supplied: the planning-area boundary is used as the limit instead.");
  if (!roads.length) dataGaps.push("No roads supplied: road checks did not run.");
  if (!blds.length) dataGaps.push("No building outlines supplied: building and roof checks did not run.");
  if (!rails.length) dataGaps.push("No rail track supplied: rail checks did not run.");
  if (input.water === undefined) dataGaps.push("No water bodies supplied: water checks did not run.");

  return {
    areaId: input.areaId,
    areaName: input.areaName,
    origin,
    dataGaps,
    stats: { roads: roads.length, roadSegments: roadSegs.length, buildings: blds.length, namedBuildings: named, buildingsWithHeight: blds.filter((b) => b.heightM != null).length, railSegments: railSegs.length, stations: stations.length, busStops: busStops.length, nature: nature.length, water: water.length, buildMs: now() - t0 },
    _: { boundary, district, graph: null, roads, roadSegs, roadGrid, blds, bldGrid, rails, railSegs, railGrid, stations, busStops, landmarks, nature, water },
  };
}

// ---- Lookups -------------------------------------------------------------------------------------

type Ctx = FeasibilityContext;
const ll = (c: Ctx, p: XY): LngLat => {
  const q = toLngLat(p, c.origin);
  return [Number(q[0].toFixed(6)), Number(q[1].toFixed(6))];
};
const fmtM = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);
const fmtA = (a: number) => `${Math.round(a).toLocaleString("en-SG")} m²`;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const asm = (...names: AssumedKey[]) => names.map((name) => ({ name, ...ASSUMED[name] }));
const lanesAssumed = (r: Road): Issue["assumed"] => (r.widthAssumed ? [{ name: "roadLanes", value: ROAD_LANES_ASSUMED[r.cls], unit: "lanes", note: `Lanes assumed for ${CLASS_LABEL[r.cls]}; the road data has a class but no width.` }, ...asm("laneWidthM")] : []);

function nearLandmark(c: Ctx, p: XY, maxM = 400): string {
  let best: Place | null = null, bd = maxM;
  for (const l of c._.landmarks) {
    const d = Math.hypot(l.p[0] - p[0], l.p[1] - p[1]);
    if (d < bd) [best, bd] = [l, d];
  }
  return best ? ` near ${best.name}` : "";
}

/** A road in words. The road data has no street names, so an unnamed road is described by class and the nearest named place. */
function roadRef(c: Ctx, r: Road, at: XY): FeatureRef {
  return { type: "road", id: r.id, name: r.name ?? `${CLASS_LABEL[r.cls]}${nearLandmark(c, at)}` };
}
function bldRef(c: Ctx, b: Bld): FeatureRef {
  const q = ll(c, b.centre);
  return { type: "building", id: b.id, name: b.name ?? (b.station ? `the ${b.station} station building` : `the building at ${q[1].toFixed(5)}, ${q[0].toFixed(5)}`) };
}

interface NearSeg { f: number; d: number; dir: XY; a: XY; b: XY }

function nearestSeg(grid: Grid, segs: SegRef[], feats: { pts: XY[] }[], p: XY, maxD: number, accept?: (f: number) => boolean): NearSeg | null {
  let best: NearSeg | null = null;
  for (const id of grid.query([p[0] - maxD, p[1] - maxD, p[0] + maxD, p[1] + maxD])) {
    const s = segs[id];
    if (accept && !accept(s.f)) continue;
    const a = feats[s.f].pts[s.i - 1], b = feats[s.f].pts[s.i];
    const d = distPtSeg(p, a, b);
    if (d <= maxD && (!best || d < best.d)) best = { f: s.f, d, dir: [b[0] - a[0], b[1] - a[1]], a, b };
  }
  return best;
}

/** The road whose carriageway is nearest: distance is to the carriageway edge (0 when on it). */
function nearestRoad(c: Ctx, p: XY, maxEdgeM: number, accept?: (r: Road) => boolean): (NearSeg & { road: Road; edgeM: number }) | null {
  let best: (NearSeg & { road: Road; edgeM: number }) | null = null;
  const reach = maxEdgeM + MAX_HALF_WIDTH_M;
  for (const id of c._.roadGrid.query([p[0] - reach, p[1] - reach, p[0] + reach, p[1] + reach])) {
    const s = c._.roadSegs[id], road = c._.roads[s.f];
    if (accept && !accept(road)) continue;
    const a = road.pts[s.i - 1], b = road.pts[s.i];
    const d = distPtSeg(p, a, b);
    const edgeM = Math.max(0, d - road.halfW);
    if (edgeM <= maxEdgeM && (!best || edgeM < best.edgeM || (edgeM === best.edgeM && d < best.d))) best = { f: s.f, d, dir: [b[0] - a[0], b[1] - a[1]], a, b, road, edgeM };
  }
  return best;
}

interface Crossing { s: number; p: XY; f: number; angle: number; /** Direction of the line where it crosses. */ dir: XY }

/** Every place a line crosses the segments in an index, with the distance along the line. */
function crossings(grid: Grid, segs: SegRef[], feats: { pts: XY[] }[], line: XY[]): Crossing[] {
  const out: Crossing[] = [];
  let s0 = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (const id of grid.query(bboxOf([a, b]))) {
      const s = segs[id];
      const c = feats[s.f].pts[s.i - 1], d = feats[s.f].pts[s.i];
      const x = segInt(a, b, c, d);
      if (x) out.push({ s: s0 + x.t * len, p: x.p, f: s.f, angle: acuteAngle([b[0] - a[0], b[1] - a[1]], [d[0] - c[0], d[1] - c[1]]), dir: [b[0] - a[0], b[1] - a[1]] });
    }
    s0 += len;
  }
  return out.sort((p, q) => p.s - q.s);
}

/** Merge crossings that are close together along the line and share a group key. */
function cluster<T extends Crossing>(xs: T[], key: (x: T) => string): T[][] {
  const out: T[][] = [];
  const last = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x), g = last.get(k);
    if (g && x.s - g[g.length - 1].s <= ASSUMED.crossingClusterM.value) g.push(x);
    else {
      const n = [x];
      out.push(n);
      last.set(k, n);
    }
  }
  return out;
}

/**
 * True when an ordinary road (not an expressway) runs with direction `dir` at `p`: a line heading
 * that way is on a street there, not cutting across a carriageway.
 */
function withOrdinaryRoad(c: Ctx, p: XY, dir: XY): boolean {
  const tol = ASSUMED.onRoadToleranceM.value, reach = tol + MAX_HALF_WIDTH_M;
  for (const id of c._.roadGrid.query([p[0] - reach, p[1] - reach, p[0] + reach, p[1] + reach])) {
    const s = c._.roadSegs[id], road = c._.roads[s.f];
    if (EXPRESSWAY.includes(road.cls)) continue;
    const a = road.pts[s.i - 1], b = road.pts[s.i];
    if (distPtSeg(p, a, b) - road.halfW <= tol && acuteAngle(dir, [b[0] - a[0], b[1] - a[1]]) <= 35) return true;
  }
  return false;
}

const inStationBox = (c: Ctx, p: XY) => c._.stations.find((s) => Math.hypot(s.p[0] - p[0], s.p[1] - p[1]) <= ASSUMED.stationBoxRadiusM.value) ?? null;
const bldsNear = (c: Ctx, b: BBox) => c._.bldGrid.query(b).map((i) => c._.blds[i]);
const bldAt = (c: Ctx, p: XY) => bldsNear(c, [p[0], p[1], p[0], p[1]]).find((b) => inRing(p, b.ring)) ?? null;
const zoneAt = (zones: Zone[], p: XY) => zones.find((z) => p[0] >= z.bbox[0] && p[0] <= z.bbox[2] && p[1] >= z.bbox[1] && p[1] <= z.bbox[3] && inRing(p, z.ring)) ?? null;

// ---- Classifying a change ------------------------------------------------------------------------

/** The kind the checks use. A modifier whose `kind` is "new_road" (or "road") is a new road. */
export function feasibilityKind(m: Pick<WorldModifier, "effects" | "kind">): FeasibilityKind {
  return m.kind === "new_road" || m.kind === "road" ? "new_road" : kindOf(m);
}

const ON_ROAD_KINDS: FeasibilityKind[] = ["bus_priority", "car_free", "road_to_green"];

/** Which set of rules applies, from the kind and the geometry type. */
export function ruleFor(kind: FeasibilityKind, geometry: ModifierGeometry["type"]): RuleFamily {
  if (kind === "congestion_zone" || kind === "fare_change") return "policy_zone";
  if ((kind === "solar" || kind === "rooftop_farm") && geometry !== "LineString") return "roof";
  if (geometry === "Point") return "point";
  if (geometry === "LineString") return kind === "new_road" ? "new_road" : ON_ROAD_KINDS.includes(kind) ? "on_road" : "path";
  return ON_ROAD_KINDS.includes(kind) ? "road_zone" : "area";
}

const kindLabelOf = (k: FeasibilityKind) => (k === "new_road" ? "New road" : KIND_META[k].label);

interface Work {
  c: Ctx;
  m: WorldModifier;
  kind: FeasibilityKind;
  rule: RuleFamily;
  what: string;
  issues: Issue[];
  res: ChangeResult;
}

const MAX_ISSUES_PER_CODE = 4;

function push(w: Work, i: Omit<Issue, "assumed"> & { assumed?: Issue["assumed"] }) {
  const same = w.issues.filter((x) => x.code === i.code);
  if (same.length >= MAX_ISSUES_PER_CODE) {
    const first = same[0];
    const m = /\(and (\d+) more\)$/.exec(first.message);
    first.message = m ? first.message.replace(/\(and \d+ more\)$/, `(and ${Number(m[1]) + 1} more)`) : `${first.message} (and 1 more)`;
    return;
  }
  w.issues.push({ ...i, assumed: i.assumed ?? [] });
}

// ---- Rules: shared -------------------------------------------------------------------------------

function geometryXY(c: Ctx, g: ModifierGeometry): { pts: XY[]; ok: boolean } {
  const raw: unknown[] = g.type === "Point" ? [g.coordinates] : g.type === "LineString" ? g.coordinates : g.coordinates?.[0] ?? [];
  if (!Array.isArray(raw) || !raw.every(validPt)) return { pts: [], ok: false };
  let pts = (raw as LngLat[]).map((p) => toXY(p, c.origin));
  if (g.type === "Polygon") pts = openRing(pts);
  const need = g.type === "Point" ? 1 : g.type === "LineString" ? 2 : 3;
  return { pts, ok: pts.length >= need && (g.type !== "Polygon" || ringArea(pts) > 0.5) && (g.type !== "LineString" || lineLen(pts) > 0.5) };
}

/** Share of probe points outside every ring by more than the tolerance, and the first such point. */
function outsideRings(rings: XY[][], probe: XY[]): { share: number; first: XY | null } {
  const tol = ASSUMED.boundaryToleranceM.value;
  let out = 0, first: XY | null = null;
  for (const p of probe) {
    if (rings.some((r) => inRing(p, r))) continue;
    if (rings.some((r) => distPtRing(p, r) <= tol)) continue;
    out++;
    first ??= p;
  }
  return { share: probe.length ? out / probe.length : 0, first };
}

// The limit is the ground the product covers for the area: its planning-area polygon together with
// the extent the simulation covers, when the context holds one. The two do not coincide (the
// simulated district is a box that reaches into neighbouring planning areas and stops short of
// parts of this one), so a change is blocked only when it is outside both. Inside the simulated
// district but outside the planning-area polygon is a warning: buildable, but on a neighbour's
// ground. Without a district the planning-area boundary alone is the limit.
function checkBoundary(w: Work, pts: XY[], type: ModifierGeometry["type"]) {
  const { district, boundary } = w.c._;
  if (!district && !boundary) return;
  const probe = type === "Point" ? pts : walk(type === "Polygon" ? [...pts, pts[0]] : pts, 10).map((s) => s.p);
  const o = outsideRings([...(district ?? []), ...(boundary ?? [])], probe);
  if (o.first) {
    const limit = district && boundary ? `${w.c.areaName} and the district the simulation covers` : district ? `the district the simulation covers around ${w.c.areaName}` : w.c.areaName;
    push(w, {
      code: "outside_area",
      severity: "blocked",
      message: o.share >= 0.999 ? `${w.what} is outside ${limit}.` : `${pct(o.share)} of ${w.what} is outside ${district ? limit : `the ${w.c.areaName} boundary`}.`,
      basis: "measured",
      assumed: asm("boundaryToleranceM"),
      feature: { type: "boundary", id: w.c.areaId, name: district ? `${w.c.areaName} boundary and simulated district` : `${w.c.areaName} boundary` },
      location: ll(w.c, o.first),
      fix: `Move it inside ${district ? "the area the simulation covers" : w.c.areaName}.`,
    });
    return;
  }
  if (!district || !boundary) return;
  const soft = outsideRings(boundary, probe);
  if (!soft.first) return;
  push(w, {
    code: "outside_planning_area",
    severity: "warning",
    message: `${soft.share >= 0.999 ? w.what : `${pct(soft.share)} of ${w.what}`} is outside the ${w.c.areaName} planning-area boundary, on ground of a neighbouring planning area that the simulated district also covers.`,
    basis: "measured",
    assumed: asm("boundaryToleranceM"),
    feature: { type: "boundary", id: w.c.areaId, name: `${w.c.areaName} planning-area boundary` },
    location: ll(w.c, soft.first),
    fix: `Confirm who is responsible for that ground, or keep the change inside ${w.c.areaName}.`,
  });
}

/** Stretches of a line inside building outlines, longest first. */
function buildingHits(c: Ctx, line: XY[], pad = 0) {
  const hits: { b: Bld; lengthM: number; stretch: XY[] }[] = [];
  for (const b of bldsNear(c, bboxOf(line, pad))) {
    const x = lineInRing(line, b.ring);
    if (x.lengthM <= 0) continue;
    const stretch = x.stretches.reduce((a, s) => (lineLen(s) > lineLen(a) ? s : a), x.stretches[0]);
    hits.push({ b, lengthM: x.lengthM, stretch });
  }
  return hits.sort((p, q) => q.lengthM - p.lengthM);
}

const mid = (s: XY[]): XY => {
  const half = lineLen(s) / 2;
  let acc = 0;
  for (let i = 1; i < s.length; i++) {
    const l = Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
    if (acc + l >= half && l > 0) {
      const t = (half - acc) / l;
      return [s[i - 1][0] + (s[i][0] - s[i - 1][0]) * t, s[i - 1][1] + (s[i][1] - s[i - 1][1]) * t];
    }
    acc += l;
  }
  return s[0];
};

function zoneHits(zones: Zone[], line: XY[]) {
  const b = bboxOf(line);
  const out: { z: Zone; lengthM: number; stretch: XY[] }[] = [];
  for (const z of zones) {
    if (z.bbox[2] < b[0] || z.bbox[0] > b[2] || z.bbox[3] < b[1] || z.bbox[1] > b[3]) continue;
    const x = lineInRing(line, z.ring);
    if (x.lengthM > 0) out.push({ z, lengthM: x.lengthM, stretch: x.stretches[0] });
  }
  return out;
}

/** Share of a line's samples that follow an existing road, and the per-sample match. */
function alongRoads(c: Ctx, samples: Sample[], edgeTolM: number, maxAngle: number) {
  const hit = samples.map((s) => {
    const n = nearestRoad(c, s.p, edgeTolM);
    return n && acuteAngle(s.d, n.dir) <= maxAngle ? n : null;
  });
  return { hit, share: samples.length ? hit.filter(Boolean).length / samples.length : 0 };
}

function railAlong(w: Work, line: XY[], samples: Sample[], code: "path_on_rail" | "road_crosses_rail", exemptStations: boolean) {
  const c = w.c, half = ASSUMED.railReserveHalfWidthM.value;
  const near = samples.map((s) => {
    if (exemptStations && inStationBox(c, s.p)) return null;
    const n = nearestSeg(c._.railGrid, c._.railSegs, c._.rails, s.p, half);
    return n && acuteAngle(s.d, n.dir) <= 30 ? n : null;
  });
  for (const [a, b, len] of runs(samples, (i) => !!near[i])) {
    if (len < ASSUMED.railAlongMinM.value) continue;
    const m = samples[Math.floor((a + b) / 2)];
    const rail = c._.rails[near[Math.floor((a + b) / 2)]!.f];
    push(w, {
      code,
      severity: "blocked",
      message: `${w.what} runs along rail track for ${fmtM(len)}${nearLandmark(c, m.p)}.`,
      basis: "assumed",
      assumed: asm("railReserveHalfWidthM", "railAlongMinM"),
      feature: { type: "rail", id: rail.id, name: `${rail.type} track` },
      location: ll(c, m.p),
      segment: samples.slice(a, b + 1).map((s) => ll(c, s.p)),
      fix: "Move it clear of the track.",
    });
  }
}

// ---- Rule: new road ------------------------------------------------------------------------------
// A new road is blocked where it passes through a building, rail track, a station, water or a
// protected nature area. Meeting an existing road is a junction:
//   • crossing an expressway, trunk or primary road is blocked (a new at-grade crossing of a major
//     road is not something a district plan can add);
//   • crossing a smaller road is allowed with a "needs a new junction" warning, and a second warning
//     when the angle is sharper than the assumed minimum; two or more such crossings are also
//     reported once as a count ("meets N existing roads: each needs a junction");
//   • following an existing road lengthwise is blocked: it duplicates a road that is already there.
// Rail track can only be passed on a bridge or in an underpass, which a drawn road line is not.
// Each end should meet the existing network within a tolerance, otherwise a warning.

function checkNewRoad(w: Work, line: XY[]) {
  const c = w.c;
  const half = ASSUMED.newRoadWidthM.value / 2;
  const samples = walk(line, 5);
  const total = lineLen(line);

  const through = buildingHits(c, line);
  for (const h of through) {
    const ref = bldRef(c, h.b);
    push(w, { code: "road_through_building", severity: "blocked", message: `${w.what} passes through ${ref.name} for ${fmtM(h.lengthM)}.`, basis: "measured", feature: ref, location: ll(c, mid(h.stretch)), segment: h.stretch.map((p) => ll(c, p)), fix: "Realign the road around the building." });
  }
  const hitIds = new Set(through.map((h) => h.b.id));
  for (const b of bldsNear(c, bboxOf(line, half))) {
    if (hitIds.has(b.id)) continue;
    let d = Infinity, at: XY = b.centre;
    for (let i = 1; i < line.length; i++)
      for (let j = 0; j < b.ring.length; j++) {
        const x = distSegSeg(line[i - 1], line[i], b.ring[j], b.ring[(j + 1) % b.ring.length]);
        if (x < d) [d, at] = [x, b.ring[j]];
      }
    if (d >= half) continue;
    const ref = bldRef(c, b);
    push(w, { code: "road_through_building", severity: "blocked", message: `${w.what} comes within ${d.toFixed(1)} m of ${ref.name}; its carriageway needs ${half} m either side of the line.`, basis: "assumed", assumed: asm("newRoadWidthM"), feature: ref, location: ll(c, at), fix: "Move the road line away from the building." });
  }

  for (const g of cluster(crossings(c._.railGrid, c._.railSegs, c._.rails, line), () => "rail")) {
    const rail = c._.rails[g[0].f];
    push(w, {
      code: "road_crosses_rail",
      severity: "blocked",
      message: `${w.what} crosses ${rail.type} track${nearLandmark(c, g[0].p)}.`,
      basis: "measured",
      feature: { type: "rail", id: rail.id, name: `${rail.type} track` },
      location: ll(c, g[0].p),
      fix: "A road cannot cross rail track at grade: it needs a bridge or underpass. The rail data does not say whether the track is on a viaduct or in a tunnel here; realign, or confirm the road can pass under or over it.",
    });
  }
  railAlong(w, line, samples, "road_crosses_rail", false);

  for (const st of c._.stations) {
    let d = Infinity;
    for (let i = 1; i < line.length; i++) d = Math.min(d, distPtSeg(st.p, line[i - 1], line[i]));
    if (d > ASSUMED.stationBoxRadiusM.value) continue;
    push(w, { code: "road_through_station", severity: "blocked", message: `${w.what} passes through ${st.name} station (${Math.round(d)} m from its mapped position).`, basis: "assumed", assumed: asm("stationBoxRadiusM"), feature: { type: "station", id: st.id, name: `${st.name} station` }, location: ll(c, st.p), fix: "Route the road around the station." });
  }
  for (const h of zoneHits(c._.water, line)) push(w, { code: "road_through_water", severity: "blocked", message: `${w.what} passes through ${h.z.label} for ${fmtM(h.lengthM)}.`, basis: "measured", feature: { type: "water", id: h.z.id, name: h.z.label }, location: ll(c, mid(h.stretch)), segment: h.stretch.map((p) => ll(c, p)), fix: "Realign, or plan a bridge as a separate structure." });
  for (const h of zoneHits(c._.nature, line)) push(w, { code: "road_through_nature", severity: "blocked", message: `${w.what} passes through a mapped ${h.z.label.toLowerCase()} for ${fmtM(h.lengthM)}.`, basis: "measured", feature: { type: "nature", id: h.z.id, name: h.z.label }, location: ll(c, mid(h.stretch)), segment: h.stretch.map((p) => ll(c, p)), fix: "Realign the road outside the nature area." });

  // Lengthwise overlap with an existing road.
  const along = alongRoads(c, samples, 3, ASSUMED.roadParallelAngleDeg.value);
  const overlapped = new Set<number>();
  for (const [a, b, len] of runs(samples, (i) => !!along.hit[i])) {
    if (len < ASSUMED.roadOverlapMinM.value) continue;
    for (let i = a; i <= b; i++) overlapped.add(i);
    const k = Math.floor((a + b) / 2);
    const n = along.hit[k]!;
    const ref = roadRef(c, n.road, samples[k].p);
    push(w, { code: "road_overlaps_road", severity: "blocked", message: `${w.what} runs along ${ref.name} for ${fmtM(len)}: this duplicates an existing road.`, basis: "assumed", assumed: [...asm("roadOverlapMinM", "roadParallelAngleDeg"), ...lanesAssumed(n.road)], feature: ref, location: ll(c, samples[k].p), segment: samples.slice(a, b + 1).map((s) => ll(c, s.p)), fix: "Draw the new road where no road exists, or use a change that improves the existing road." });
  }
  w.res.alongRoadShare = along.share;

  // Junctions.
  const tol = ASSUMED.roadConnectToleranceM.value;
  const xs = crossings(c._.roadGrid, c._.roadSegs, c._.roads, line).filter((x) => x.s > tol && x.s < total - tol && !overlapped.has(Math.round(x.s / 5)));
  const group = (r: Road) => (EXPRESSWAY.includes(r.cls) ? "expressway" : r.cls);
  const met = cluster(xs, (x) => group(c._.roads[x.f]));
  const junctions = met.filter((g) => !MAJOR.includes(c._.roads[g[0].f].cls));
  if (junctions.length > 1) push(w, { code: "road_meets_roads", severity: "warning", message: `${w.what} meets ${junctions.length} existing roads: each needs a junction.`, basis: "measured", location: ll(c, junctions[0][0].p), fix: `Allow for ${junctions.length} junctions in the cost and design, or realign to cross fewer roads.` });
  for (const g of met) {
    const road = c._.roads[g[0].f], ref = roadRef(c, road, g[0].p);
    const at = ll(c, g[0].p), angle = Math.min(...g.map((x) => x.angle));
    if (EXPRESSWAY.includes(road.cls)) push(w, { code: "road_crosses_expressway", severity: "blocked", message: `${w.what} crosses ${ref.name}.`, basis: "measured", feature: ref, location: at, fix: "A road cannot cross an expressway at grade. End it before the expressway or plan a flyover as a separate structure." });
    else if (MAJOR.includes(road.cls)) push(w, { code: "road_crosses_major_road", severity: "blocked", message: `${w.what} crosses ${ref.name}.`, basis: "measured", feature: ref, location: at, fix: "End the new road at the major road (a side-road junction) instead of crossing it." });
    else {
      push(w, { code: "road_needs_junction", severity: "warning", message: `${w.what} crosses ${ref.name}: it needs a new junction there.`, basis: "measured", feature: ref, location: at, fix: "Allow for a junction in the cost and design." });
      if (angle < ASSUMED.junctionMinAngleDeg.value) push(w, { code: "road_skewed_junction", severity: "warning", message: `${w.what} meets ${ref.name} at about ${Math.round(angle)}°, a skewed junction.`, basis: "assumed", assumed: asm("junctionMinAngleDeg"), feature: ref, location: at, fix: "Realign so the roads meet closer to a right angle." });
    }
  }

  // Ends.
  for (const [end, name] of [[line[0], "start"], [line[line.length - 1], "end"]] as [XY, string][]) {
    const n = nearestRoad(c, end, tol);
    if (!n) push(w, { code: "road_endpoint_unconnected", severity: "warning", message: `The ${name} of ${w.what} does not meet an existing road within ${tol} m.`, basis: "assumed", assumed: asm("roadConnectToleranceM"), location: ll(c, end), fix: "Extend it to the nearest road so it connects to the network." });
    else if (EXPRESSWAY.includes(n.road.cls)) {
      const ref = roadRef(c, n.road, end);
      push(w, { code: "road_joins_expressway", severity: "warning", message: `The ${name} of ${w.what} joins ${ref.name}: that needs slip roads, not a simple junction.`, basis: "measured", feature: ref, location: ll(c, end), fix: "Connect to a lower-class road, or plan an interchange." });
    }
  }
}

// ---- Rule: paths (cycle lane, walking link, covered walkway, street trees, link bridge) ----------
// A path may follow an existing road (that is where it normally goes). It is blocked through a
// building, along rail track or through water; crossing rail track needs a bridge or underpass
// (warning). Where it cuts across a carriageway:
//   • an ordinary road: warning, it needs a marked crossing there;
//   • an expressway or trunk road: blocked, it needs a bridge or underpass.
// A crossing made together with an ordinary road (the path follows a street through a junction, or
// over a flyover or through an underpass that street uses) raises nothing: the crossing exists.
// The map data holds no footbridges or pedestrian underpasses, so one of those is not recognised.
// A link bridge is itself the crossing, so its road, rail and water crossings pass. A path may
// enter a station building (that is where it leads). Street trees are not a through route, so
// their crossings raise nothing.

function checkPath(w: Work, line: XY[]) {
  const c = w.c;
  const bridge = w.kind === "link_bridge";
  const crosses = !bridge && w.kind !== "trees";
  const samples = walk(line, 5);

  for (const h of buildingHits(c, line)) {
    if (h.lengthM <= ASSUMED.pathBuildingToleranceM.value || h.b.station) continue;
    const ref = bldRef(c, h.b);
    push(w, { code: "path_through_building", severity: "blocked", message: `${w.what} runs through ${ref.name} for ${fmtM(h.lengthM)}.`, basis: "measured", assumed: asm("pathBuildingToleranceM"), feature: ref, location: ll(c, mid(h.stretch)), segment: h.stretch.map((p) => ll(c, p)), fix: "Route it around the building or along the street." });
  }

  railAlong(w, line, samples, "path_on_rail", true);
  if (crosses) {
    for (const g of cluster(crossings(c._.railGrid, c._.railSegs, c._.rails, line).filter((x) => !inStationBox(c, x.p)), () => "rail")) {
      const rail = c._.rails[g[0].f];
      push(w, { code: "path_crosses_rail", severity: "warning", message: `${w.what} crosses ${rail.type} track${nearLandmark(c, g[0].p)}: it needs a bridge or underpass there.`, basis: "measured", feature: { type: "rail", id: rail.id, name: `${rail.type} track` }, location: ll(c, g[0].p), fix: "The rail data does not say whether the track is on a viaduct here. Confirm a crossing exists or add a link bridge." });
    }
    const xs = crossings(c._.roadGrid, c._.roadSegs, c._.roads, line).filter((x) => !withOrdinaryRoad(c, x.p, x.dir));
    for (const g of cluster(xs, (x) => (EXPRESSWAY.includes(c._.roads[x.f].cls) ? "expressway" : c._.roads[x.f].cls))) {
      const road = c._.roads[g[0].f], ref = roadRef(c, road, g[0].p);
      if (EXPRESSWAY.includes(road.cls)) push(w, { code: "path_crosses_expressway", severity: "blocked", message: `${w.what} crosses ${ref.name} where no road crosses it: it needs a bridge or underpass there.`, basis: "measured", feature: ref, location: ll(c, g[0].p), fix: "Use an existing road crossing, or add a link bridge. Footbridges and pedestrian underpasses are not in the map data: if one exists here, draw this stretch as a link bridge." });
      else push(w, { code: "path_crosses_road", severity: "warning", message: `${w.what} crosses the carriageway of ${ref.name}: it needs a marked crossing there.`, basis: "assumed", assumed: asm("onRoadToleranceM"), feature: ref, location: ll(c, g[0].p), fix: MAJOR.includes(road.cls) ? "Allow for a signalised crossing, or move the path to an existing junction." : "Allow for a marked crossing, or move the path to an existing junction." });
    }
  }

  const along = alongRoads(c, samples, ASSUMED.onRoadToleranceM.value, 35);
  w.res.alongRoadShare = along.share;
  if (crosses) {
    for (const [a, b, len] of runs(samples, (i) => !!along.hit[i] && EXPRESSWAY.includes(along.hit[i]!.road.cls) && along.hit[i]!.edgeM === 0)) {
      if (len < ASSUMED.roadOverlapMinM.value) continue;
      const k = Math.floor((a + b) / 2), ref = roadRef(c, along.hit[k]!.road, samples[k].p);
      push(w, { code: "path_along_expressway", severity: "warning", message: `${w.what} runs on ${ref.name} for ${fmtM(len)}; walkers and cyclists need a route separated from an expressway carriageway.`, basis: "assumed", assumed: [...asm("roadOverlapMinM"), ...lanesAssumed(along.hit[k]!.road)], feature: ref, location: ll(c, samples[k].p), segment: samples.slice(a, b + 1).map((s) => ll(c, s.p)), fix: "Move it to a parallel street or a separate corridor." });
    }
  }

  for (const h of zoneHits(c._.water, line)) push(w, { code: "path_through_water", severity: bridge ? "warning" : "blocked", message: `${w.what} runs through ${h.z.label} for ${fmtM(h.lengthM)}${bridge ? ": check the span is buildable" : ""}.`, basis: "measured", feature: { type: "water", id: h.z.id, name: h.z.label }, location: ll(c, mid(h.stretch)), segment: h.stretch.map((p) => ll(c, p)), fix: bridge ? "Confirm the span with a structural engineer." : "Route it around the water or add a link bridge." });
  for (const h of zoneHits(c._.nature, line)) push(w, { code: "path_through_nature", severity: "warning", message: `${w.what} runs through a mapped ${h.z.label.toLowerCase()} for ${fmtM(h.lengthM)}.`, basis: "measured", feature: { type: "nature", id: h.z.id, name: h.z.label }, location: ll(c, mid(h.stretch)), segment: h.stretch.map((p) => ll(c, p)), fix: "Check with the nature area's manager, or route it around." });
}

// ---- Rule: on-road changes (bus priority, car-light street, road to green street) -----------------
// These reallocate space on a road that exists, so most of the line must follow one.

function checkOnRoad(w: Work, line: XY[]) {
  const c = w.c;
  const samples = walk(line, 5);
  const along = alongRoads(c, samples, ASSUMED.onRoadToleranceM.value, 35);
  w.res.alongRoadShare = along.share;
  if (along.share < ASSUMED.onRoadMinShare.value) {
    const off = runs(samples, (i) => !along.hit[i]).sort((p, q) => q[2] - p[2])[0];
    const blocked = along.share < ASSUMED.onRoadBlockShare.value;
    push(w, {
      code: "onroad_off_road",
      severity: blocked ? "blocked" : "warning",
      message: `Only ${pct(along.share)} of ${w.what} follows an existing road; this kind of change reuses road space${blocked ? ", so it has no road to sit on" : ""}.`,
      basis: "assumed",
      assumed: asm("onRoadToleranceM", blocked ? "onRoadBlockShare" : "onRoadMinShare", "laneWidthM"),
      location: off ? ll(c, samples[Math.floor((off[0] + off[1]) / 2)].p) : undefined,
      segment: off ? samples.slice(off[0], off[1] + 1).map((s) => ll(c, s.p)) : undefined,
      fix: "Draw it along the street it changes.",
    });
  }
  for (const h of buildingHits(c, line)) {
    if (h.lengthM <= ASSUMED.pathBuildingToleranceM.value) continue;
    const ref = bldRef(c, h.b);
    push(w, { code: "path_through_building", severity: "blocked", message: `${w.what} runs through ${ref.name} for ${fmtM(h.lengthM)}.`, basis: "measured", assumed: asm("pathBuildingToleranceM"), feature: ref, location: ll(c, mid(h.stretch)), segment: h.stretch.map((p) => ll(c, p)), fix: "Draw it along the street, not through the building." });
  }
  railAlong(w, line, samples, "path_on_rail", true);
}

// ---- Rule: zones ---------------------------------------------------------------------------------
// A green zone cannot be planted on a carriageway, a building, rail track, a station or water. The
// zone is sampled on a grid; the unusable share and the remaining area are reported. It is blocked
// when at least half is unusable or the remainder is below the minimum useful area, otherwise a
// warning with the remaining area as the size to reduce to.

type Cover = "building" | "road" | "rail" | "station" | "water" | "nature";

function coverAt(c: Ctx, p: XY): { cover: Cover; id: string; ref: () => FeatureRef; assumedRoad?: Road } | null {
  const b = bldAt(c, p);
  if (b) return { cover: "building", id: b.id, ref: () => bldRef(c, b) };
  const r = nearestSeg(c._.railGrid, c._.railSegs, c._.rails, p, ASSUMED.railReserveHalfWidthM.value);
  if (r) return { cover: "rail", id: c._.rails[r.f].id, ref: () => ({ type: "rail", id: c._.rails[r.f].id, name: `${c._.rails[r.f].type} track` }) };
  const st = inStationBox(c, p);
  if (st) return { cover: "station", id: st.id, ref: () => ({ type: "station", id: st.id, name: `${st.name} station` }) };
  const road = nearestRoad(c, p, 0);
  if (road) return { cover: "road", id: road.road.id, ref: () => roadRef(c, road.road, p), assumedRoad: road.road };
  const wz = zoneAt(c._.water, p);
  if (wz) return { cover: "water", id: wz.id, ref: () => ({ type: "water", id: wz.id, name: wz.label }) };
  const nz = zoneAt(c._.nature, p);
  if (nz) return { cover: "nature", id: nz.id, ref: () => ({ type: "nature", id: nz.id, name: `a mapped ${nz.label.toLowerCase()}` }) };
  return null;
}

const AREA_CODE: Record<Cover, IssueCode> = { building: "area_overlaps_building", road: "area_overlaps_road", rail: "area_overlaps_rail", station: "area_overlaps_station", water: "area_overlaps_water", nature: "area_overlaps_nature" };
const COVER_WORD: Record<Cover, string> = { building: "building", road: "carriageway", rail: "rail track", station: "station", water: "water", nature: "protected nature area" };

function checkArea(w: Work, ring: XY[], mode: "green" | "road_zone" | "policy") {
  const c = w.c;
  const { pts, cellM2 } = sampleRing(ring);
  const area = ringArea(ring);
  const tally = new Map<Cover, { n: number; sum: XY; byFeature: Map<string, { n: number; at: XY; ref: () => FeatureRef; road?: Road }> }>();
  for (const p of pts) {
    const hit = coverAt(c, p);
    if (!hit) continue;
    const t = tally.get(hit.cover) ?? { n: 0, sum: [0, 0] as XY, byFeature: new Map() };
    t.n++;
    t.sum = [t.sum[0] + p[0], t.sum[1] + p[1]];
    const f = t.byFeature.get(hit.id) ?? { n: 0, at: p, ref: hit.ref, road: hit.assumedRoad };
    f.n++;
    t.byFeature.set(hit.id, f);
    tally.set(hit.cover, t);
  }
  const roadN = tally.get("road")?.n ?? 0;

  if (mode !== "green") {
    // A pricing zone or a road-space zone is meant to cover roads; without any it does nothing.
    if (!roadN) push(w, { code: "zone_no_road", severity: "warning", message: `${w.what} covers no mapped road, so there is no traffic for it to act on.`, basis: "assumed", assumed: asm("laneWidthM"), location: ll(c, ringCentre(ring)), fix: "Move or enlarge the zone so it covers the streets it is meant to change." });
    if (mode === "policy") return;
  }

  const counted: Cover[] = mode === "green" ? ["building", "road", "rail", "station", "water", "nature"] : ["building", "rail", "station", "water"];
  let unusable = 0;
  for (const cover of counted) {
    const t = tally.get(cover);
    if (!t) continue;
    const share = t.n / pts.length;
    if (share < ASSUMED.areaIgnoreShare.value) continue;
    unusable += t.n;
    const top = [...t.byFeature.values()].sort((p, q) => q.n - p.n)[0];
    const ref = top.ref();
    const others = t.byFeature.size - 1;
    const measured = cover === "building" || cover === "water" || cover === "nature";
    push(w, {
      code: AREA_CODE[cover],
      severity: "warning",
      message: `${pct(share)} of ${w.what} (${fmtA(t.n * cellM2)}) is ${COVER_WORD[cover]}: it overlaps ${ref.name}${others > 0 ? ` and ${others} more` : ""}.`,
      basis: measured ? "measured" : "assumed",
      assumed: cover === "road" ? (top.road ? lanesAssumed(top.road) : asm("laneWidthM")) : cover === "rail" ? asm("railReserveHalfWidthM") : cover === "station" ? asm("stationBoxRadiusM") : [],
      feature: ref,
      location: ll(c, top.at),
      fix: `Redraw the zone clear of the ${COVER_WORD[cover]}.`,
    });
  }
  const share = unusable / pts.length;
  const remaining = Math.max(0, area - unusable * cellM2);
  w.res.unusableShare = share;
  w.res.remainingAreaM2 = remaining;
  if (!unusable) return;

  const min = ASSUMED.minUsefulGreenAreaM2.value;
  const tooSmall = remaining < min;
  const mostly = share >= ASSUMED.areaBlockShare.value;
  if (mostly || tooSmall) {
    for (const i of w.issues) if (Object.values(AREA_CODE).includes(i.code)) i.severity = "blocked";
    push(w, {
      code: tooSmall ? "area_too_small" : "area_mostly_unusable",
      severity: "blocked",
      message: tooSmall ? `Only ${fmtA(remaining)} of ${w.what} is usable, below the ${min} m² that makes a useful zone.` : `${pct(share)} of ${w.what} cannot be used; ${fmtA(remaining)} remains.`,
      basis: "assumed",
      assumed: asm(tooSmall ? "minUsefulGreenAreaM2" : "areaBlockShare"),
      location: ll(c, ringCentre(ring)),
      fix: "Move the zone to open ground.",
    });
  } else {
    w.res.reduction = { applicable: false, areaM2: Math.round(remaining), text: `Redraw to the ${fmtA(remaining)} that is usable` };
  }
}

// ---- Rule: roofs (solar panels, rooftop farm) ----------------------------------------------------
// A roof change needs a building under it, enough usable roof for its size, and a roof that the
// rest of the plan has not already filled. Usable roof = the smaller of (outline × usable share)
// and (outline inset by the edge setback). Where a measured solar capacity is held for the
// building, that capacity is the limit for solar instead (it can exceed one mapped outline when
// the building is drawn as several parts). Changes on one roof share it by fraction: each takes
// its size ÷ the limit for its kind, and the fractions may not sum past 1.

function roofCap(b: Bld): RoofCap {
  if (b.cap) return b.cap;
  const setback = ASSUMED.roofEdgeSetbackM.value;
  const { pts, cellM2 } = sampleRing(b.ring, 1500, 0.5);
  const insetM2 = pts.filter((p) => distPtRing(p, b.ring) >= setback).length * cellM2;
  const geomM2 = Math.min(b.areaM2 * ASSUMED.roofUsableShare.value, insetM2);
  b.cap = b.measuredKwp ? { insetM2, geomM2, solarM2: b.measuredKwp / ASSUMED.solarKwpPerM2.value, solarBasis: "measured" } : { insetM2, geomM2, solarM2: geomM2, solarBasis: "assumed" };
  return b.cap;
}

/** The usable roof a kind may fill. A measured solar capacity applies to solar only; a farm uses the outline. */
const roofLimit = (b: Bld, kind: FeasibilityKind): { usableM2: number; basis: Basis } => {
  const cap = roofCap(b);
  return kind === "rooftop_farm" ? { usableM2: cap.geomM2, basis: "assumed" } : { usableM2: cap.solarM2, basis: cap.solarBasis };
};

function roofTarget(c: Ctx, m: WorldModifier, pts: XY[]): { b: Bld; offM: number } | null {
  const host = m.metadata?.hostBuildingId;
  if (host) {
    const b = c._.blds.find((x) => x.id === host || x.aliasIds.includes(host));
    if (b) return { b, offM: 0 };
  }
  const p = m.geometry.type === "Point" ? pts[0] : ringCentre(pts);
  const inside = bldAt(c, p);
  if (inside) return { b: inside, offM: 0 };
  const tol = ASSUMED.roofSnapToleranceM.value;
  let best: Bld | null = null, bd = Infinity;
  for (const b of bldsNear(c, [p[0] - tol, p[1] - tol, p[0] + tol, p[1] + tol])) {
    const d = distPtRing(p, b.ring);
    if (d < bd) [best, bd] = [b, d];
  }
  return best && bd <= tol ? { b: best, offM: bd } : null;
}

/** Usable roof a change asks for, m². A farm polygon is drawn as roof area, of which the usable share is planted. */
function roofDemandM2(m: WorldModifier, kind: FeasibilityKind, pts: XY[]): number {
  const drawn = m.geometry.type === "Polygon" ? ringArea(pts) : 0;
  if (kind === "rooftop_farm") return drawn * ASSUMED.roofUsableShare.value;
  if (drawn > 0) return drawn;
  const kwh = m.effects?.solarAnnualKWhDelta ?? 0;
  return kwh > 0 ? kwh / ASSUMED.solarYieldKWhPerKwp.value / ASSUMED.solarKwpPerM2.value : 0;
}

function roofReduction(kind: FeasibilityKind, m: WorldModifier, availableM2: number): Reduction | undefined {
  if (availableM2 < ASSUMED.minRoofInstallM2.value) return undefined;
  const usable = Math.floor(availableM2);
  if (kind === "rooftop_farm") {
    const areaM2 = Math.floor(usable / ASSUMED.roofUsableShare.value);
    return { applicable: m.geometry.type === "Polygon", usableRoofM2: usable, areaM2, text: `Reduce to ${fmtA(areaM2)} of roof (${fmtA(usable)} planted)` };
  }
  const kwp = Math.floor(usable * ASSUMED.solarKwpPerM2.value * 10) / 10;
  const annualKWh = Math.round(kwp * ASSUMED.solarYieldKWhPerKwp.value);
  return { applicable: true, usableRoofM2: usable, kwp, annualKWh, areaM2: m.geometry.type === "Polygon" ? usable : undefined, text: `Reduce to ${kwp.toLocaleString("en-SG")} kWp (${fmtA(usable)} of panels)` };
}

const ROOF_ASSUMED: AssumedKey[] = ["roofUsableShare", "roofEdgeSetbackM", "solarKwpPerM2", "solarYieldKWhPerKwp"];

function checkRoof(w: Work, pts: XY[]) {
  const c = w.c, m = w.m;
  const thing = w.kind === "rooftop_farm" ? "farm" : "solar";
  const at = m.geometry.type === "Point" ? pts[0] : ringCentre(pts);
  const target = roofTarget(c, m, pts);
  if (!target) {
    push(w, { code: "roof_not_found", severity: "blocked", message: `${w.what} is not on a building: no roof outline within ${ASSUMED.roofSnapToleranceM.value} m.`, basis: "assumed", assumed: asm("roofSnapToleranceM"), location: ll(c, at), fix: "Place it on a building." });
    return;
  }
  const { b } = target;
  const ref = bldRef(c, b);
  if (target.offM > 0) push(w, { code: "roof_nearest_used", severity: "warning", message: `${w.what} is not on a building outline; the nearest roof, ${ref.name} (${Math.round(target.offM)} m away), was used for the check.`, basis: "assumed", assumed: asm("roofSnapToleranceM"), feature: ref, location: ll(c, at), fix: "Place it on the roof it is meant for." });
  const u = roofLimit(b, w.kind);
  const demand = roofDemandM2(m, w.kind, pts);
  w.res.roof = { buildingId: b.id, buildingName: ref.name, footprintM2: Math.round(b.areaM2), usableM2: Math.round(u.usableM2), usableBasis: u.basis, requestedM2: Math.round(demand), committedM2: 0, heightM: b.heightM };
  const usableText = u.basis === "measured" ? `a measured capacity of ${b.measuredKwp!.toLocaleString("en-SG")} kWp (${fmtA(u.usableM2)} of panels)` : `${fmtA(u.usableM2)} of usable roof (outline ${fmtA(b.areaM2)}, ${pct(ASSUMED.roofUsableShare.value)} usable, ${ASSUMED.roofEdgeSetbackM.value} m edge setback)`;

  if (demand <= 0) w.res.notChecked.push("The change has no size (no drawn area and no yearly output), so roof capacity was not compared.");
  else if (demand > u.usableM2 + 0.5) {
    w.res.reduction = roofReduction(w.kind, m, u.usableM2);
    push(w, {
      code: "roof_too_small",
      severity: "blocked",
      message: `${w.what} needs ${fmtA(demand)} of usable roof; ${ref.name} has ${usableText}.`,
      basis: "assumed",
      assumed: asm(...ROOF_ASSUMED),
      feature: ref,
      location: ll(c, b.centre),
      fix: w.res.reduction ? `${w.res.reduction.text}, or choose a larger roof.` : "Choose a larger roof.",
    });
  }

  if (m.geometry.type === "Polygon") {
    const s = sampleRing(pts, 400);
    const on = s.pts.filter((p) => inRing(p, b.ring)).length / s.pts.length;
    if (on < 0.8) push(w, { code: "roof_partly_off", severity: on < 0.5 ? "blocked" : "warning", message: `Only ${pct(on)} of ${w.what} is over the roof of ${ref.name}.`, basis: "measured", feature: ref, location: ll(c, at), fix: "Redraw it inside the roof outline." });
  }
  if (b.existingSolar) push(w, { code: "roof_existing_solar", severity: "warning", message: `${ref.name} is recorded as already having solar panels; the free roof is smaller than the outline suggests.`, basis: "measured", feature: ref, location: ll(c, b.centre), fix: `Confirm the free roof area before adding ${thing}.` });

  if (b.heightM == null) w.res.notChecked.push("Roof height is not in the data for this building, so shading by neighbours was not screened.");
  else {
    const reach = ASSUMED.shadeSearchM.value;
    let worst: { n: Bld; over: number; d: number } | null = null, unknown = 0;
    for (const n of bldsNear(c, [b.bbox[0] - reach, b.bbox[1] - reach, b.bbox[2] + reach, b.bbox[3] + reach])) {
      if (n === b) continue;
      if (n.heightM == null) { unknown++; continue; }
      const d = Math.max(1, distPtRing(b.centre, n.ring));
      const over = n.heightM - b.heightM;
      if (d <= reach && over >= d * ASSUMED.shadeObstructionRatio.value && (!worst || over / d > worst.over / worst.d)) worst = { n, over, d };
    }
    if (worst) {
      const nref = bldRef(c, worst.n);
      push(w, { code: "roof_shaded", severity: "warning", message: `${ref.name} (${Math.round(b.heightM)} m) is likely to be heavily shaded by ${nref.name}, ${Math.round(worst.over)} m taller and ${Math.round(worst.d)} m away.`, basis: "assumed", assumed: asm("shadeSearchM", "shadeObstructionRatio"), feature: nref, location: ll(c, worst.n.centre), fix: `Check sun hours on this roof before committing to ${thing}.` });
    }
    if (unknown) w.res.notChecked.push(`${unknown} neighbouring building${unknown === 1 ? " has" : "s have"} no height in the data, so shading is only partly screened.`);
  }
  w.res.notChecked.push("Roof type, slope and load capacity are not in the data and were not checked.");
}

// ---- Rule: points (bus stop, EV chargers, battery, mobility hub, rail station) -------------------

function checkPoint(w: Work, p: XY) {
  const c = w.c, kind = w.kind;
  const at = ll(c, p);
  const b = bldAt(c, p);
  if (b) {
    const ref = bldRef(c, b);
    const severity = POINT_IN_BUILDING[kind] ?? "blocked";
    push(w, { code: "point_in_building", severity, message: `${w.what} sits inside the outline of ${ref.name}.`, basis: "measured", feature: ref, location: at, fix: severity === "blocked" ? "Move it to the kerb or open ground beside the building." : "Confirm there is a plant room or yard for it in this building." });
  }

  if (kind === "mrt_station") {
    const rail = nearestSeg(c._.railGrid, c._.railSegs, c._.rails, p, ASSUMED.stationRailToleranceM.value);
    if (!rail && c._.rails.length) push(w, { code: "station_off_rail", severity: "warning", message: `${w.what} is more than ${ASSUMED.stationRailToleranceM.value} m from any mapped rail track; it would need a new line.`, basis: "assumed", assumed: asm("stationRailToleranceM"), location: at, fix: "Place it on an existing line, or treat the new line as a separate project." });
    const near = c._.stations.map((s) => ({ s, d: Math.hypot(s.p[0] - p[0], s.p[1] - p[1]) })).sort((x, y) => x.d - y.d)[0];
    if (near && near.d < ASSUMED.minStationSpacingM.value) push(w, { code: "station_too_close", severity: "warning", message: `${w.what} is ${Math.round(near.d)} m from ${near.s.name} station.`, basis: "assumed", assumed: asm("minStationSpacingM"), feature: { type: "station", id: near.s.id, name: `${near.s.name} station` }, location: ll(c, near.s.p), fix: "Move it further along the line." });
    return;
  }

  const st = inStationBox(c, p);
  if (st && (kind === "ev_charging" || kind === "battery")) push(w, { code: "point_on_station", severity: "warning", message: `${w.what} is on ${st.name} station (${Math.round(Math.hypot(st.p[0] - p[0], st.p[1] - p[1]))} m from its mapped position).`, basis: "assumed", assumed: asm("stationBoxRadiusM"), feature: { type: "station", id: st.id, name: `${st.name} station` }, location: at, fix: "Move it to the car park or set-down bay beside the station." });
  if (!st) {
    const rail = nearestSeg(c._.railGrid, c._.railSegs, c._.rails, p, ASSUMED.railReserveHalfWidthM.value);
    if (rail) push(w, { code: "point_on_rail", severity: "warning", message: `${w.what} is ${Math.round(rail.d)} m from ${c._.rails[rail.f].type} track.`, basis: "assumed", assumed: asm("railReserveHalfWidthM"), feature: { type: "rail", id: c._.rails[rail.f].id, name: `${c._.rails[rail.f].type} track` }, location: at, fix: "The rail data does not say whether the track is on a viaduct here. Confirm the ground beneath is free, or move it." });
  }

  const kerbside = kind === "bus_stop" || kind === "ev_charging" || kind === "mobility_hub";
  if (kerbside && c._.roads.length) {
    const tol = ASSUMED.kerbsideToleranceM.value;
    const road = nearestRoad(c, p, tol);
    if (!road) {
      const far = nearestRoad(c, p, 400);
      push(w, {
        code: "point_far_from_road",
        severity: kind === "bus_stop" ? "blocked" : "warning",
        message: `${w.what} is ${far ? `${Math.round(far.edgeM)} m from the nearest mapped road` : "more than 400 m from any mapped road"}; it needs to be at a kerb.`,
        basis: "assumed",
        assumed: [...asm("kerbsideToleranceM"), ...(far ? lanesAssumed(far.road) : [])],
        feature: far ? roadRef(c, far.road, p) : undefined,
        location: at,
        fix: kind === "bus_stop" ? "Move it to the side of a road a bus can use." : "Move it to a kerb, or confirm there is vehicle access (car-park access roads are not all mapped).",
      });
    } else if (EXPRESSWAY.includes(road.road.cls) && !nearestRoad(c, p, tol, (r) => !EXPRESSWAY.includes(r.cls))) {
      const ref = roadRef(c, road.road, p);
      push(w, { code: "point_on_expressway", severity: "warning", message: `The only road within ${tol} m of ${w.what} is ${ref.name}; stopping at an expressway kerb is rarely possible.`, basis: "assumed", assumed: [...asm("kerbsideToleranceM"), ...lanesAssumed(road.road)], feature: ref, location: at, fix: "Move it to a street beside the expressway." });
    }
  }

  if (kind === "bus_stop") {
    const near = c._.busStops.map((s) => ({ s, d: Math.hypot(s.p[0] - p[0], s.p[1] - p[1]) })).sort((x, y) => x.d - y.d)[0];
    if (near && near.d < ASSUMED.duplicateStopM.value) push(w, { code: "point_duplicate_stop", severity: "blocked", message: `${w.what} is ${Math.round(near.d)} m from the existing ${near.s.name}: there is already a stop here.`, basis: "assumed", assumed: asm("duplicateStopM"), feature: { type: "bus_stop", id: near.s.id, name: near.s.name }, location: ll(c, near.s.p), fix: "Improve the existing stop, or move the new one where there is a gap." });
    else if (near && near.d < ASSUMED.minStopSpacingM.value) push(w, { code: "point_close_to_stop", severity: "warning", message: `${w.what} is ${Math.round(near.d)} m from the existing ${near.s.name}.`, basis: "assumed", assumed: asm("minStopSpacingM"), feature: { type: "bus_stop", id: near.s.id, name: near.s.name }, location: ll(c, near.s.p), fix: "A stop this close adds little access; move it toward the homes it is meant to serve." });
  }
}

// ---- Running the checks --------------------------------------------------------------------------

const worst = (issues: Issue[]): Status => (issues.some((i) => i.severity === "blocked") ? "blocked" : issues.length ? "warning" : "ok");

function individual(c: Ctx, m: WorldModifier): { res: ChangeResult; pts: XY[] } {
  const t0 = now();
  const kind = feasibilityKind(m);
  const type = m.geometry?.type ?? "Point";
  const rule = ruleFor(kind, type);
  // A change that carries a street path or kerb position is checked there: that is what gets built
  // and what the map draws. Otherwise the change is checked as drawn.
  const routed = m.geometry ? routedOf(m) : null;
  const res: ChangeResult = { modifierId: m.id, label: m.label, kind, rule, status: "ok", issues: [], notChecked: [], checked: routed ? "routed" : "drawn", elapsedMs: 0 };
  const w: Work = { c, m, kind, rule, what: `“${m.label || kindLabelOf(kind)}”`, issues: res.issues, res };
  const g = m.geometry ? geometryXY(c, routed?.geometry ?? m.geometry) : { pts: [], ok: false };
  if (!g.ok) {
    push(w, { code: "invalid_geometry", severity: "blocked", message: `${w.what} has no usable position on the map.`, basis: "measured", fix: "Remove it and add it again." });
  } else {
    // A fare change is a rule for the trips of the area, not something built on the ground, so its
    // drawn extent may reach past the boundary.
    if (w.m.kind !== "fare_change") checkBoundary(w, g.pts, type);
    if (rule === "new_road") checkNewRoad(w, g.pts);
    else if (rule === "path") checkPath(w, g.pts);
    else if (rule === "on_road") checkOnRoad(w, g.pts);
    else if (rule === "area") checkArea(w, g.pts, "green");
    else if (rule === "road_zone") checkArea(w, g.pts, "road_zone");
    else if (rule === "policy_zone") checkArea(w, g.pts, "policy");
    else if (rule === "roof") checkRoof(w, g.pts);
    else checkPoint(w, g.pts[0]);
  }
  res.status = worst(res.issues);
  res.elapsedMs = now() - t0;
  return { res, pts: g.ok ? g.pts : [] };
}

const summarise = (counts: Record<Status, number>, n: number) =>
  n === 0 ? "No changes to check." : `${n} change${n === 1 ? "" : "s"} checked: ${counts.ok} ok, ${counts.warning} need${counts.warning === 1 ? "s" : ""} attention, ${counts.blocked} cannot be built as drawn.`;

/**
 * Check every change in a plan against the map and against each other. Changes are taken in plan
 * order: where two conflict (the same ground, the same roof beyond its usable area, a duplicate),
 * the later one carries the issue.
 */
export function checkPlan(modifiers: WorldModifier[], context: FeasibilityContext): PlanResult {
  const t0 = now();
  const c = context;
  const items = modifiers.map((m) => ({ m, ...individual(c, m) }));
  const issue = (it: (typeof items)[number], i: Omit<Issue, "assumed"> & { assumed?: Issue["assumed"] }) => it.res.issues.push({ ...i, assumed: i.assumed ?? [] });
  const what = (m: WorldModifier) => `“${m.label}”`;
  const changeRef = (m: WorldModifier): FeatureRef => ({ type: "change", id: m.id, name: what(m) });

  // Roofs: the usable roof is shared by every roof change on the same building, by fraction.
  const committed = new Map<string, { share: number; by: WorldModifier[] }>();
  for (const it of items) {
    const roof = it.res.roof;
    if (it.res.rule !== "roof" || !roof) continue;
    const b = c._.blds.find((x) => x.id === roof.buildingId)!;
    const u = roofLimit(b, it.res.kind);
    const prior = committed.get(b.id) ?? { share: 0, by: [] };
    const free = Math.max(0, 1 - prior.share) * u.usableM2;
    roof.committedM2 = Math.round(u.usableM2 - free);
    const demand = roofDemandM2(it.m, it.res.kind, it.pts);
    if (prior.by.length && demand > free + 0.5) {
      // Whether or not it would fit an empty roof, the size that fits now is what is still free.
      it.res.reduction = roofReduction(it.res.kind, it.m, free);
      if (demand <= u.usableM2 + 0.5) {
        const first = prior.by[0];
        issue(it, {
          code: "roof_overcommitted",
          severity: "blocked",
          message: `${what(it.m)} needs ${fmtA(demand)} of usable roof on ${roof.buildingName}, but ${prior.by.map(what).join(" and ")} already take${prior.by.length === 1 ? "s" : ""} ${pct(prior.share)} of it; ${fmtA(free)} of ${fmtA(u.usableM2)} is free.`,
          basis: "assumed",
          assumed: asm(...ROOF_ASSUMED),
          feature: changeRef(first),
          otherModifierId: first.id,
          location: ll(c, b.centre),
          fix: it.res.reduction ? `${it.res.reduction.text}, or use another roof.` : "This roof is full: use another roof or remove the other change.",
        });
      }
    }
    committed.set(b.id, { share: prior.share + (u.usableM2 > 0 ? Math.min(demand, free) / u.usableM2 : 0), by: [...prior.by, it.m] });
  }

  const groundZone = (it: (typeof items)[number]) => (it.res.rule === "area" || it.res.rule === "road_zone") && it.pts.length >= 3;
  for (let j = 1; j < items.length; j++) {
    const b = items[j];
    if (!b.pts.length) continue;
    for (let i = 0; i < j; i++) {
      const a = items[i];
      if (!a.pts.length) continue;
      const sameKind = a.res.kind === b.res.kind;

      // Two zones on the same ground.
      if (groundZone(a) && groundZone(b)) {
        const [small, big] = ringArea(a.pts) <= ringArea(b.pts) ? [a, b] : [b, a];
        const bb = bboxOf(big.pts), sb = bboxOf(small.pts);
        if (bb[2] >= sb[0] && bb[0] <= sb[2] && bb[3] >= sb[1] && bb[1] <= sb[3]) {
          const s = sampleRing(small.pts, 600);
          const inside = s.pts.filter((p) => inRing(p, big.pts));
          const share = inside.length / s.pts.length;
          if (share >= ASSUMED.planOverlapShare.value)
            issue(b, { code: "plan_overlaps_change", severity: "blocked", message: `${what(b.m)} is on the same ground as ${what(a.m)}: they share ${fmtA(inside.length * s.cellM2)} (${pct(share)} of the smaller one).`, basis: "measured", assumed: asm("planOverlapShare"), feature: changeRef(a.m), otherModifierId: a.m.id, location: ll(c, inside[Math.floor(inside.length / 2)]), fix: "Move one of them, or combine them into one change." });
        }
      }

      // A new road through a planned zone (either order: the later change carries it).
      const road = a.res.rule === "new_road" ? a : b.res.rule === "new_road" ? b : null;
      const zone = road === a ? b : a;
      if (road && groundZone(zone)) {
        const x = lineInRing(road.pts, zone.pts);
        if (x.lengthM > 5) issue(b, { code: "plan_road_through_change", severity: "blocked", message: `${what(road.m)} passes through ${what(zone.m)} for ${fmtM(x.lengthM)}.`, basis: "measured", feature: changeRef(a.m), otherModifierId: a.m.id, location: ll(c, mid(x.stretches[0])), segment: x.stretches[0].map((p) => ll(c, p)), fix: "Realign the road or move the zone." });
      }

      // Duplicates of the same kind.
      if (sameKind && a.res.rule === "point" && b.res.rule === "point") {
        const d = Math.hypot(a.pts[0][0] - b.pts[0][0], a.pts[0][1] - b.pts[0][1]);
        if (d < ASSUMED.duplicatePointM.value) issue(b, { code: "plan_duplicate", severity: "blocked", message: `${what(b.m)} is ${Math.round(d)} m from ${what(a.m)}, the same kind of change in the same place.`, basis: "assumed", assumed: asm("duplicatePointM"), feature: changeRef(a.m), otherModifierId: a.m.id, location: ll(c, b.pts[0]), fix: "Remove one, or move it to serve a different place." });
      }
      if (sameKind && a.m.geometry.type === "LineString" && b.m.geometry.type === "LineString") {
        const tol = ASSUMED.duplicateLineM.value;
        const s = walk(b.pts, 10);
        const on = s.filter((q) => { for (let k = 1; k < a.pts.length; k++) if (distPtSeg(q.p, a.pts[k - 1], a.pts[k]) <= tol) return true; return false; });
        if (on.length / s.length >= 0.5) issue(b, { code: "plan_duplicate", severity: "warning", message: `${pct(on.length / s.length)} of ${what(b.m)} follows the same line as ${what(a.m)}, the same kind of change.`, basis: "assumed", assumed: asm("duplicateLineM"), feature: changeRef(a.m), otherModifierId: a.m.id, location: ll(c, on[Math.floor(on.length / 2)].p), fix: "Remove one, or shorten it to the stretch the other does not cover." });
      }
    }
  }

  // A new road may end on another new road in the same plan.
  const tol = ASSUMED.roadConnectToleranceM.value;
  for (const it of items) {
    if (it.res.rule !== "new_road") continue;
    const others = items.filter((o) => o !== it && o.res.rule === "new_road" && o.pts.length >= 2);
    if (!others.length) continue;
    it.res.issues = it.res.issues.filter((i) => {
      if (i.code !== "road_endpoint_unconnected" || !i.location) return true;
      const p = toXY(i.location, c.origin);
      return !others.some((o) => { for (let k = 1; k < o.pts.length; k++) if (distPtSeg(p, o.pts[k - 1], o.pts[k]) <= tol) return true; return false; });
    });
  }

  const counts: Record<Status, number> = { ok: 0, warning: 0, blocked: 0 };
  const byId: Record<string, ChangeResult> = {};
  for (const it of items) {
    it.res.status = worst(it.res.issues);
    counts[it.res.status]++;
    byId[it.res.modifierId] = it.res;
  }
  return { status: counts.blocked ? "blocked" : counts.warning ? "warning" : "ok", results: items.map((i) => i.res), byId, counts, summary: summarise(counts, items.length), dataGaps: c.dataGaps, elapsedMs: now() - t0 };
}

/**
 * Check one change. With `plan` (the changes already in the plan, in order) the change is also
 * checked against them as if it were added last; a change already in `plan` is checked in place.
 */
export function checkChange(modifier: WorldModifier, context: FeasibilityContext, plan: WorldModifier[] = []): ChangeResult {
  const inPlan = plan.some((m) => m.id === modifier.id);
  const all = inPlan ? plan.map((m) => (m.id === modifier.id ? modifier : m)) : [...plan, modifier];
  return checkPlan(all, context).byId[modifier.id];
}

// ---- Street paths and kerb positions -------------------------------------------------------------
// A line change is built along streets and a kerbside point at a kerb. lib/next/roadRoute.ts works
// out that placement from the same road and building data and stores it on the modifier as
// `routed`, beside the drawn geometry (which the simulation keeps reading). The checks above then
// screen the routed placement.

/** The routable street graph for the context's area, built once on first use. */
export function roadGraphOf(context: FeasibilityContext): RoadGraph {
  const c = context;
  if (!c._.graph) {
    c._.graph = buildRoadGraphXY({
      origin: c.origin,
      roads: c._.roads.map((r) => ({ cls: r.cls, pts: r.pts, halfW: r.halfW })),
      // A walking route may enter a station building, as a drawn path may (see checkPath).
      buildings: c._.blds.map((b) => ({ ring: b.ring, passable: !!b.station })),
    });
  }
  return c._.graph;
}

export interface RouteChangeOptions extends RoutedContext {
  /**
   * "always" (default): every street-following line and kerbside point gets its routed placement.
   * "if_blocked": only a change that is blocked as drawn is routed, and the routed placement is
   * kept only when it screens better. Use this for hand-drawn changes, where a path across open
   * ground that already passes should stay as drawn.
   */
  when?: "always" | "if_blocked";
}

export interface RoutedChange {
  modifier: RoutedModifier;
  routing: RoutingStatus;
  /** Why no placement was added, when routing is "failed". */
  message?: string;
}

const RANK: Record<Status, number> = { ok: 0, warning: 1, blocked: 2 };

/** One change with its street path or kerb position added in `routed` (see RouteChangeOptions). */
export function routeChange(modifier: WorldModifier, context: FeasibilityContext, opts: RouteChangeOptions = {}): RoutedChange {
  const { when = "always", ...ctx } = opts;
  if (when === "if_blocked") {
    const drawn = individual(context, { ...modifier, routed: undefined } as RoutedModifier).res;
    if (drawn.status !== "blocked") return { modifier, routing: "unchanged" };
    const r = routeModifier(modifier, roadGraphOf(context), ctx);
    if (r.status !== "street_path" && r.status !== "kerb") return { modifier: r.modifier, routing: r.status, message: r.message };
    const after = individual(context, r.modifier).res;
    return RANK[after.status] < RANK[drawn.status] ? { modifier: r.modifier, routing: r.status } : { modifier: { ...modifier, routed: undefined } as RoutedModifier, routing: "unchanged" };
  }
  const r = routeModifier(modifier, roadGraphOf(context), ctx);
  return { modifier: r.modifier, routing: r.status, message: r.message };
}

/** Every change in a plan with its routed placement added where it has one. Order and ids are kept. */
export function routePlan(modifiers: WorldModifier[], context: FeasibilityContext, opts: RouteChangeOptions = {}): RoutedModifier[] {
  return modifiers.map((m) => routeChange(m, context, opts).modifier);
}

// ---- Acting on a result --------------------------------------------------------------------------

/**
 * The same change at the largest size that passes, or null when the result offers none that code
 * can apply. Roof changes only: a solar change keeps its place and scales its output and cost, a
 * drawn farm or solar area is scaled about its centre and re-priced.
 */
export function reduceToFeasible(modifier: WorldModifier, result: ChangeResult): WorldModifier | null {
  const r = result.reduction;
  if (!r || !r.applicable || result.rule !== "roof" || !result.roof || !r.usableRoofM2) return null;
  const requested = result.roof.requestedM2;
  if (!(requested > 0) || r.usableRoofM2 >= requested) return null;
  const factor = r.usableRoofM2 / requested;
  const geometry = modifier.geometry.type === "Polygon" ? scaleGeometry(modifier.geometry, Math.sqrt(factor) * 0.999) : modifier.geometry;
  if (result.kind === "rooftop_farm") {
    const capex = presetFor("rooftop_farm")?.capexUsd(geometry) ?? Math.round(modifier.economics.capexUsd * factor);
    return { ...modifier, geometry, economics: { ...modifier.economics, capexUsd: capex, annualOpexUsd: Math.round(capex * 0.02) } };
  }
  const effects = { ...modifier.effects };
  if (effects.solarAnnualKWhDelta) effects.solarAnnualKWhDelta = modifier.geometry.type === "Polygon" ? Math.round(effects.solarAnnualKWhDelta * factor) : r.annualKWh ?? Math.round(effects.solarAnnualKWhDelta * factor);
  return { ...modifier, geometry, effects, economics: { ...modifier.economics, capexUsd: Math.round(modifier.economics.capexUsd * factor), annualOpexUsd: Math.round(modifier.economics.annualOpexUsd * factor) } };
}

export interface ConflictFeature {
  type: "Feature";
  geometry: { type: "Point"; coordinates: LngLat } | { type: "LineString"; coordinates: LngLat[] };
  properties: { modifierId: string; code: IssueCode; severity: Severity; message: string; featureType: FeatureRef["type"] | null; featureId: string | null; featureName: string | null; role: "spot" | "stretch" };
}

/**
 * GeoJSON for a map layer: a point at each conflict and a line along each conflicting stretch.
 * Accepts one change's result or a whole plan's.
 */
export function conflictHighlights(result: ChangeResult | PlanResult): ConflictFeature[] {
  const results = "results" in result ? result.results : [result];
  const out: ConflictFeature[] = [];
  for (const r of results)
    for (const i of r.issues) {
      const properties = { modifierId: r.modifierId, code: i.code, severity: i.severity, message: i.message, featureType: i.feature?.type ?? null, featureId: i.feature?.id ?? null, featureName: i.feature?.name ?? null };
      if (i.segment && i.segment.length >= 2) out.push({ type: "Feature", geometry: { type: "LineString", coordinates: i.segment }, properties: { ...properties, role: "stretch" } });
      if (i.location) out.push({ type: "Feature", geometry: { type: "Point", coordinates: i.location }, properties: { ...properties, role: "spot" } });
    }
  return out;
}

/** Words for a status, so it never rests on colour. */
export const STATUS_TEXT: Record<Status, string> = { ok: "Feasible", warning: "Needs attention", blocked: "Not feasible as drawn" };

/** One sentence for chat and autopilot messages: the status and the first reason. */
export function feasibilityLine(result: ChangeResult): string {
  if (result.status === "ok") return "Passed the placement screen.";
  const first = result.issues.find((i) => i.severity === "blocked") ?? result.issues[0];
  const more = result.issues.length - 1;
  return `${STATUS_TEXT[result.status]}: ${first.message}${more > 0 ? ` (${more} more issue${more === 1 ? "" : "s"})` : ""}${result.reduction ? ` ${result.reduction.text}.` : ""}`;
}
