// Routing along the mapped street network, and kerb placement for point changes.
//
// A line change (cycle lane, walking link, covered walkway, street trees, bus priority, green
// street, car-light street) is built along streets, not along the straight line between its two
// ends. This file turns the road polylines of an area into a routable graph once, finds the
// street path between two points, and moves a kerbside point change (bus stop, chargers, mobility
// hub) to the side of the nearest road, clear of building outlines.
//
// The simulation reads a modifier's `geometry` directly: the share of each travel corridor that
// lies near it, and its length for cost and embodied carbon. Replacing the drawn geometry with a
// street path would therefore change simulation results. The street path is carried beside it
// instead, in `modifier.routed`, and is what the map draws and the placement screen checks
// (lib/next/feasibility.ts). `geometry`, `effects` and `economics` are never touched here.
//
// These are screening aids on open map data, not a survey or a design. The road data has a class
// but no name, width, level or direction, so the constants below are assumptions and are marked
// as such.
//
// Pure: no network, no DOM, no file access.

import type { WorldModifier, ModifierGeometry } from "@/lib/compass/world/types";
import type { RoadClass } from "./feasibility";
import { kindOf } from "./kinds";
import { toXY, toLngLat, type LngLat, type XY } from "./geo";

// ---- Assumed constants ---------------------------------------------------------------------------

export const ROUTE_ASSUMED = {
  /** Road vertices closer together than this are one junction. Allows for the ~4 m simplification of the road lines. Assumed. */
  nodeSnapM: 5,
  /** A route may clip a building outline by this much on one stretch of road (outline and position error). Assumed; equals the placement screen's path tolerance. */
  buildingToleranceM: 3,
  /** An end further than this from every usable road is not routed. Assumed. */
  maxEndSnapM: 150,
  /** Distance kept between a kerbside point and the carriageway edge. Assumed. */
  kerbOffsetM: 2,
  /** A point already this close to a carriageway edge, off the carriageway and outside every building, is left where it is. Assumed. */
  kerbKeepWithinM: 12,
  /** How far from the requested position a kerb is looked for. Assumed. */
  kerbSearchM: 150,
  /** Spacing of the positions tried along each road when looking for a clear kerb. Assumed. */
  kerbStepM: 5,
  /** Carriageway width used when the caller gives none. Assumed (two 3.5 m lanes). */
  defaultRoadWidthM: 7,
} as const;

const CLASSES: RoadClass[] = ["motorway", "trunk", "primary", "secondary", "tertiary", "residential", "unclassified"];

/**
 * Road classes mapped as one line that passes over or under other roads. Where such a line crosses
 * another road without a shared vertex, the two are NOT joined (assumed grade separation: the data
 * has no level). They still join where the data gives a shared vertex or a road end (slip roads).
 */
const GRADE_SEPARATED: RoadClass[] = ["motorway", "trunk"];

export type RouteProfile = "active" | "street" | "bus" | "any";

/**
 * Cost per metre by road class, for each kind of change. Assumed weights, not measured:
 *   active  walking and cycling changes, street trees: never on an expressway, minor roads preferred;
 *   street  changes that give road space back (green street, car-light street): ordinary streets;
 *   bus     bus priority: the main roads buses use;
 *   any     plain shortest path.
 */
export const ROUTE_COST: Record<RouteProfile, Record<RoadClass, number>> = {
  active: { motorway: Infinity, trunk: 6, primary: 1.5, secondary: 1.2, tertiary: 1, residential: 0.9, unclassified: 0.95 },
  street: { motorway: Infinity, trunk: 4, primary: 1.4, secondary: 1, tertiary: 0.9, residential: 0.9, unclassified: 1 },
  bus: { motorway: Infinity, trunk: 1.2, primary: 0.8, secondary: 0.85, tertiary: 1, residential: 1.6, unclassified: 1.6 },
  any: { motorway: 1, trunk: 1, primary: 1, secondary: 1, tertiary: 1, residential: 1, unclassified: 1 },
};

const PROFILE_BY_KIND: Record<string, RouteProfile> = {
  trees: "active", cycle_lane: "active", covered_walkway: "active", walk_link: "active", mixed: "active",
  road_to_green: "street", car_free: "street",
  bus_priority: "bus",
};
/** Point changes that belong at a kerb. */
const KERB_KINDS = new Set(["bus_stop", "ev_charging", "mobility_hub"]);

/** The routing profile for a line change of this kind, or null when the kind is not built along streets (a link bridge, a new road). */
export function profileFor(m: Pick<WorldModifier, "effects" | "kind">): RouteProfile | null {
  if (m.kind === "new_road" || m.kind === "road") return null;
  return PROFILE_BY_KIND[kindOf(m)] ?? null;
}

// ---- Geometry helpers ----------------------------------------------------------------------------

type BBox = [number, number, number, number];

function projOnSeg(p: XY, a: XY, b: XY): { t: number; d: number; q: XY } {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  const q: XY = [a[0] + t * dx, a[1] + t * dy];
  return { t, d: Math.hypot(p[0] - q[0], p[1] - q[1]), q };
}

function segInt(a: XY, b: XY, c: XY, d: XY): { t: number; u: number; p: XY } | null {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u, p: [a[0] + t * rx, a[1] + t * ry] };
}

function inRing(p: XY, ring: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Length of segment ab inside a ring. */
function segInRingM(a: XY, b: XY, ring: XY[]): number {
  const ts = [0, 1];
  for (let j = 0; j < ring.length; j++) {
    const x = segInt(a, b, ring[j], ring[(j + 1) % ring.length]);
    if (x) ts.push(x.t);
  }
  ts.sort((p, q) => p - q);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  let inside = 0;
  for (let k = 1; k < ts.length; k++) {
    if (ts[k] - ts[k - 1] < 1e-9) continue;
    const m = (ts[k] + ts[k - 1]) / 2;
    if (inRing([a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m], ring)) inside += len * (ts[k] - ts[k - 1]);
  }
  return inside;
}

/** Uniform grid over bounding boxes; ids are returned once per query. */
class BoxGrid {
  private cells = new Map<number, number[]>();
  private stamp: number[] = [];
  private tick = 0;
  constructor(private cell: number) {}
  private key(ix: number, iy: number) { return (ix + 50_000) * 100_003 + (iy + 50_000); }
  insert(id: number, b: BBox) {
    this.stamp[id] = 0;
    const c = this.cell;
    for (let ix = Math.floor(b[0] / c); ix <= Math.floor(b[2] / c); ix++)
      for (let iy = Math.floor(b[1] / c); iy <= Math.floor(b[3] / c); iy++) {
        const k = this.key(ix, iy), list = this.cells.get(k);
        if (list) list.push(id);
        else this.cells.set(k, [id]);
      }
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
          out.push(id);
        }
      }
    return out;
  }
}

const segBox = (a: XY, b: XY, pad = 0): BBox => [Math.min(a[0], b[0]) - pad, Math.min(a[1], b[1]) - pad, Math.max(a[0], b[0]) + pad, Math.max(a[1], b[1]) + pad];
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

// ---- Graph ---------------------------------------------------------------------------------------

export interface RouteRoad { id?: string; cls: RoadClass; path: LngLat[]; widthM?: number }
export interface RouteBuilding {
  id?: string;
  ring: LngLat[];
  /** A building a walking route may enter (a station concourse). On-road profiles still avoid it. */
  passable?: boolean;
}
export interface RoadGraphInput {
  roads: RouteRoad[];
  /** Building outlines: stretches of road mapped through one are not routed over, and kerb points are kept outside them. */
  buildings?: RouteBuilding[];
  /** Origin of the local metric frame. Defaults to the first road vertex. */
  origin?: LngLat;
  nodeSnapM?: number;
}

/** The same input already projected to metres (used by the placement screen, which holds the data in that form). */
export interface RoadGraphInputXY {
  origin: LngLat;
  roads: { cls: RoadClass; pts: XY[]; halfW?: number }[];
  buildings?: { ring: XY[]; passable?: boolean }[];
  nodeSnapM?: number;
}

export interface RoadGraphStats {
  roads: number;
  nodes: number;
  edges: number;
  totalLengthM: number;
  lengthByClassM: Record<RoadClass, number>;
  components: number;
  /** Share of all road length in the largest connected component (0..1). */
  largestComponentShare: number;
  /** The same share with motorways left out of both the network and the total (no profile but "any" uses them). */
  largestComponentShareExMotorway: number;
  /** Junctions added where a road end met the middle of another road, and where two roads crossed with no shared vertex. */
  endSplits: number;
  crossingSplits: number;
  /** Crossings left unjoined because one road is of a grade-separated class. */
  crossingsNotJoined: number;
  /** Edges not routed over because they are mapped through a building outline, and their total length. */
  edgesThroughBuildings: number;
  lengthThroughBuildingsM: number;
  nodeSnapM: number;
  buildMs: number;
}

export interface RoadGraph {
  origin: LngLat;
  stats: RoadGraphStats;
  /** Internal arrays. Not part of the public contract. */
  _: {
    /** Junction positions (merged vertices share one), used for the search only. */
    x: Float64Array; y: Float64Array;
    ea: Int32Array; eb: Int32Array; elen: Float64Array; ecls: Uint8Array; ehalf: Float32Array;
    /** Each edge's own end points as mapped, so a path keeps to the road lines exactly. */
    eax: Float64Array; eay: Float64Array; ebx: Float64Array; eby: Float64Array;
    /** Metres of each edge inside building outlines: all buildings, and those a walking route may not enter. */
    ebld: Float32Array; ebldHard: Float32Array;
    adjStart: Int32Array; adjEdge: Int32Array;
    edgeGrid: BoxGrid;
    blds: { ring: XY[]; bbox: BBox; passable: boolean }[]; bldGrid: BoxGrid;
    comp: Map<string, Int32Array>;
    dist: Float64Array; prevEdge: Int32Array; seen: Int32Array; tick: number;
  };
}

const EDGE_CELL_M = 80;

/** Build the routable graph for an area from [lng, lat] road polylines. Once per area. */
export function buildRoadGraph(input: RoadGraphInput): RoadGraph {
  const origin: LngLat = input.origin ?? input.roads.find((r) => r.path.length)?.path[0] ?? [103.8, 1.35];
  const ok = (p: unknown): p is LngLat => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
  return buildRoadGraphXY({
    origin,
    nodeSnapM: input.nodeSnapM,
    roads: input.roads.map((r) => ({ cls: r.cls, pts: r.path.filter(ok).map((p) => toXY(p, origin)), halfW: r.widthM && r.widthM > 0 ? r.widthM / 2 : undefined })),
    buildings: (input.buildings ?? []).map((b) => ({ ring: b.ring.filter(ok).map((p) => toXY(p, origin)), passable: b.passable })),
  });
}

export function buildRoadGraphXY(input: RoadGraphInputXY): RoadGraph {
  const t0 = now();
  const tol = input.nodeSnapM ?? ROUTE_ASSUMED.nodeSnapM;
  const roads = input.roads.filter((r) => r.pts.length >= 2).map((r) => ({ ...r, cls: (CLASSES.includes(r.cls) ? r.cls : "unclassified") as RoadClass }));

  // 1. Index every road segment.
  const segRoad: number[] = [], segIdx: number[] = [];
  const segGrid = new BoxGrid(EDGE_CELL_M);
  roads.forEach((r, f) => {
    for (let i = 1; i < r.pts.length; i++) {
      segGrid.insert(segRoad.length, segBox(r.pts[i - 1], r.pts[i]));
      segRoad.push(f);
      segIdx.push(i);
    }
  });
  const segA = (s: number) => roads[segRoad[s]].pts[segIdx[s] - 1];
  const segB = (s: number) => roads[segRoad[s]].pts[segIdx[s]];

  // 2. Extra junction points: split[s] holds positions (0..1) along segment s.
  const split = new Map<number, number[]>();
  const addSplit = (s: number, t: number) => {
    const len = Math.hypot(segB(s)[0] - segA(s)[0], segB(s)[1] - segA(s)[1]);
    // Close to a vertex the vertex itself becomes the junction (merged in step 3).
    if (t * len <= tol || (1 - t) * len <= tol) return false;
    const list = split.get(s);
    // The same junction found twice (a road end that also touches the line as a crossing).
    if (list?.some((u) => Math.abs(u - t) * len <= tol)) return false;
    if (list) list.push(t);
    else split.set(s, [t]);
    return true;
  };
  let endSplits = 0, crossingSplits = 0, crossingsNotJoined = 0;
  // 2a. A road that ends on the middle of another road (the through road has no vertex there).
  roads.forEach((r, f) => {
    for (const e of [r.pts[0], r.pts[r.pts.length - 1]])
      for (const s of segGrid.query([e[0] - tol, e[1] - tol, e[0] + tol, e[1] + tol])) {
        if (segRoad[s] === f) continue;
        const pr = projOnSeg(e, segA(s), segB(s));
        if (pr.d <= tol && addSplit(s, pr.t)) endSplits++;
      }
  });
  // 2b. Two roads that cross with no shared vertex. Joined unless either is of a grade-separated class.
  for (let s = 0; s < segRoad.length; s++) {
    const a = segA(s), b = segB(s);
    for (const o of segGrid.query(segBox(a, b))) {
      if (o <= s || segRoad[o] === segRoad[s]) continue;
      const x = segInt(a, b, segA(o), segB(o));
      if (!x) continue;
      const lenS = Math.hypot(b[0] - a[0], b[1] - a[1]), lenO = Math.hypot(segB(o)[0] - segA(o)[0], segB(o)[1] - segA(o)[1]);
      const atVertex = (t: number, len: number) => t * len <= tol || (1 - t) * len <= tol;
      // Both roads have a vertex here: an ordinary mapped junction, merged in step 3.
      if (atVertex(x.t, lenS) && atVertex(x.u, lenO)) continue;
      if (GRADE_SEPARATED.includes(roads[segRoad[s]].cls) || GRADE_SEPARATED.includes(roads[segRoad[o]].cls)) {
        // A vertex of one road within tolerance of the other line still merges in step 3 only if
        // the other road has a vertex there too, so an unshared crossing stays unjoined.
        if (!atVertex(x.t, lenS) && !atVertex(x.u, lenO)) crossingsNotJoined++;
        continue;
      }
      const p = addSplit(s, x.t), q = addSplit(o, x.u);
      if (p || q) crossingSplits++;
    }
  }

  // 3. Nodes: every vertex and junction point, merged within the tolerance.
  const nx: number[] = [], ny: number[] = [];
  const nodeCells = new Map<number, number[]>();
  const cellKey = (ix: number, iy: number) => (ix + 500_000) * 1_000_003 + (iy + 500_000);
  const nodeAt = (p: XY): number => {
    const ix = Math.floor(p[0] / tol), iy = Math.floor(p[1] / tol);
    let best = -1, bd = tol;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const list = nodeCells.get(cellKey(ix + dx, iy + dy));
        if (!list) continue;
        for (const n of list) {
          const d = Math.hypot(nx[n] - p[0], ny[n] - p[1]);
          if (d <= bd) [best, bd] = [n, d];
        }
      }
    if (best >= 0) return best;
    const id = nx.length;
    nx.push(p[0]);
    ny.push(p[1]);
    const k = cellKey(ix, iy), list = nodeCells.get(k);
    if (list) list.push(id);
    else nodeCells.set(k, [id]);
    return id;
  };
  // Original vertices first, so junction points snap onto them and not the other way round.
  const vertexNode: number[][] = roads.map((r) => r.pts.map(nodeAt));

  // 4. Edges between consecutive nodes along each road.
  const ea: number[] = [], eb: number[] = [], elen: number[] = [], ecls: number[] = [], ehalf: number[] = [];
  const eax: number[] = [], eay: number[] = [], ebx: number[] = [], eby: number[] = [];
  const lengthByClassM = Object.fromEntries(CLASSES.map((c) => [c, 0])) as Record<RoadClass, number>;
  const edgeKeys = new Set<number>();
  let s = 0;
  roads.forEach((r, f) => {
    const cls = CLASSES.indexOf(r.cls);
    const half = r.halfW && r.halfW > 0 ? r.halfW : ROUTE_ASSUMED.defaultRoadWidthM / 2;
    for (let i = 1; i < r.pts.length; i++, s++) {
      const chain = [vertexNode[f][i - 1]];
      const at: XY[] = [r.pts[i - 1]];
      const ts = split.get(s);
      if (ts)
        for (const t of ts.sort((p, q) => p - q)) {
          const q: XY = [r.pts[i - 1][0] + (r.pts[i][0] - r.pts[i - 1][0]) * t, r.pts[i - 1][1] + (r.pts[i][1] - r.pts[i - 1][1]) * t];
          chain.push(nodeAt(q));
          at.push(q);
        }
      chain.push(vertexNode[f][i]);
      at.push(r.pts[i]);
      for (let k = 1; k < chain.length; k++) {
        const a = chain[k - 1], b = chain[k];
        if (a === b) continue;
        const key = Math.min(a, b) * 2_000_003 + Math.max(a, b);
        const len = Math.hypot(at[k][0] - at[k - 1][0], at[k][1] - at[k - 1][1]);
        // The same pair of junctions joined twice (overlapping source lines) is one edge.
        if (edgeKeys.has(key * 8 + cls)) continue;
        edgeKeys.add(key * 8 + cls);
        lengthByClassM[r.cls] += len;
        ea.push(a); eb.push(b); elen.push(len); ecls.push(cls); ehalf.push(half);
        eax.push(at[k - 1][0]); eay.push(at[k - 1][1]); ebx.push(at[k][0]); eby.push(at[k][1]);
      }
    }
  });
  const E = ea.length, N = nx.length;

  // 5. Adjacency (compressed rows).
  const deg = new Int32Array(N + 1);
  for (let e = 0; e < E; e++) { deg[ea[e] + 1]++; deg[eb[e] + 1]++; }
  for (let n = 0; n < N; n++) deg[n + 1] += deg[n];
  const adjStart = deg.slice();
  const fill = deg.slice(0, N);
  const adjEdge = new Int32Array(E * 2);
  for (let e = 0; e < E; e++) { adjEdge[fill[ea[e]]++] = e; adjEdge[fill[eb[e]]++] = e; }

  // 6. Buildings, and how much of each edge lies inside one.
  const blds: RoadGraph["_"]["blds"] = [];
  const bldGrid = new BoxGrid(EDGE_CELL_M);
  for (const b of input.buildings ?? []) {
    let ring = b.ring;
    if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring = ring.slice(0, -1);
    if (ring.length < 3) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of ring) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    bldGrid.insert(blds.length, [x0, y0, x1, y1]);
    blds.push({ ring, bbox: [x0, y0, x1, y1], passable: !!b.passable });
  }
  const ebld = new Float32Array(E), ebldHard = new Float32Array(E);
  const edgeGrid = new BoxGrid(EDGE_CELL_M);
  let edgesThroughBuildings = 0, lengthThroughBuildingsM = 0, totalLengthM = 0;
  for (let e = 0; e < E; e++) {
    const a: XY = [eax[e], eay[e]], b: XY = [ebx[e], eby[e]];
    const box = segBox(a, b);
    edgeGrid.insert(e, box);
    totalLengthM += elen[e];
    // The largest overlap with any one outline: the placement screen applies its tolerance per building.
    for (const i of bldGrid.query(box)) {
      const m = segInRingM(a, b, blds[i].ring);
      if (m > ebld[e]) ebld[e] = m;
      if (!blds[i].passable && m > ebldHard[e]) ebldHard[e] = m;
    }
    if (ebldHard[e] > ROUTE_ASSUMED.buildingToleranceM) { edgesThroughBuildings++; lengthThroughBuildingsM += elen[e]; }
  }

  const g: RoadGraph = {
    origin: input.origin,
    stats: { roads: roads.length, nodes: N, edges: E, totalLengthM, lengthByClassM, components: 0, largestComponentShare: 0, largestComponentShareExMotorway: 0, endSplits, crossingSplits, crossingsNotJoined, edgesThroughBuildings, lengthThroughBuildingsM, nodeSnapM: tol, buildMs: 0 },
    _: {
      x: Float64Array.from(nx), y: Float64Array.from(ny),
      ea: Int32Array.from(ea), eb: Int32Array.from(eb), elen: Float64Array.from(elen), ecls: Uint8Array.from(ecls), ehalf: Float32Array.from(ehalf),
      eax: Float64Array.from(eax), eay: Float64Array.from(eay), ebx: Float64Array.from(ebx), eby: Float64Array.from(eby),
      ebld, ebldHard, adjStart, adjEdge, edgeGrid, blds, bldGrid,
      comp: new Map(), dist: new Float64Array(N), prevEdge: new Int32Array(N), seen: new Int32Array(N), tick: 0,
    },
  };

  // 7. Connectivity of the whole network (every edge usable).
  const comp = components(g, () => true);
  const lenByComp = new Map<number, number>();
  for (let e = 0; e < E; e++) lenByComp.set(comp[ea[e]], (lenByComp.get(comp[ea[e]]) ?? 0) + elen[e]);
  g.stats.components = lenByComp.size;
  g.stats.largestComponentShare = totalLengthM > 0 ? Math.max(0, ...lenByComp.values()) / totalLengthM : 0;
  const mw = CLASSES.indexOf("motorway");
  const compEx = components(g, (e) => ecls[e] !== mw);
  const lenEx = new Map<number, number>();
  let totalEx = 0;
  for (let e = 0; e < E; e++) {
    if (ecls[e] === mw) continue;
    totalEx += elen[e];
    lenEx.set(compEx[ea[e]], (lenEx.get(compEx[ea[e]]) ?? 0) + elen[e]);
  }
  g.stats.largestComponentShareExMotorway = totalEx > 0 ? Math.max(0, ...lenEx.values()) / totalEx : 0;
  g.stats.buildMs = now() - t0;
  return g;
}

/** Component id per node over the edges `usable` accepts (-1 for a node with no usable edge). */
function components(g: RoadGraph, usable: (e: number) => boolean): Int32Array {
  const { ea, eb, adjStart, adjEdge } = g._;
  const N = g._.x.length;
  const comp = new Int32Array(N).fill(-1);
  const stack: number[] = [];
  let id = 0;
  for (let n = 0; n < N; n++) {
    if (comp[n] >= 0) continue;
    let any = false;
    for (let k = adjStart[n]; k < adjStart[n + 1]; k++) if (usable(adjEdge[k])) { any = true; break; }
    if (!any) continue;
    comp[n] = id;
    stack.push(n);
    while (stack.length) {
      const u = stack.pop()!;
      for (let k = adjStart[u]; k < adjStart[u + 1]; k++) {
        const e = adjEdge[k];
        if (!usable(e)) continue;
        const v = ea[e] === u ? eb[e] : ea[e];
        if (comp[v] < 0) { comp[v] = id; stack.push(v); }
      }
    }
    id++;
  }
  return comp;
}

// ---- Routing -------------------------------------------------------------------------------------

export interface RouteOptions {
  profile?: RouteProfile;
  /** Furthest an end may be from a usable road. */
  maxSnapM?: number;
  /** Route over stretches of road mapped through building outlines (off by default). */
  allowThroughBuildings?: boolean;
}

export interface Route {
  /** The street path, [lng, lat], from the point on the network nearest `from` to the one nearest `to`. */
  path: LngLat[];
  lengthM: number;
  /** Distance from each requested end to where the path starts and ends. */
  snappedFromM: number;
  snappedToM: number;
  /** Metres of the path on each road class. */
  classes: Partial<Record<RoadClass, number>>;
  /** Straight-line distance between the requested ends, for comparison. */
  straightM: number;
  profile: RouteProfile;
}

export type RouteFailureReason = "invalid_point" | "from_too_far" | "to_too_far" | "not_connected";
/**
 * A route, or the reason there is none. Both members carry every field (optional on the side that
 * does not set it) so the result reads the same with or without strict null checks.
 */
export type RouteOutcome =
  | ({ ok: true; reason?: undefined; message?: undefined } & Route)
  | ({ ok: false; reason: RouteFailureReason; message: string } & { [K in keyof Route]?: undefined });

interface Snap { e: number; t: number; q: XY; d: number }

function edgeUsable(g: RoadGraph, profile: RouteProfile, allowBld: boolean): (e: number) => boolean {
  const cost = ROUTE_COST[profile];
  const { ecls, ebld, ebldHard } = g._;
  const tol = ROUTE_ASSUMED.buildingToleranceM;
  // A walking route may enter a passable building (a station); other profiles may not.
  const bld = profile === "active" ? ebldHard : ebld;
  return (e) => Number.isFinite(cost[CLASSES[ecls[e]]]) && (allowBld || bld[e] <= tol);
}

function componentsFor(g: RoadGraph, profile: RouteProfile, allowBld: boolean): Int32Array {
  const key = `${profile}|${allowBld ? 1 : 0}`;
  let c = g._.comp.get(key);
  if (!c) g._.comp.set(key, (c = components(g, edgeUsable(g, profile, allowBld))));
  return c;
}

/** The nearest usable edge in each connected component within reach of a point, nearest first. */
function snaps(g: RoadGraph, p: XY, maxM: number, usable: (e: number) => boolean, comp: Int32Array): Map<number, Snap> {
  const { ea, eax, eay, ebx, eby, edgeGrid } = g._;
  const best = new Map<number, Snap>();
  for (const e of edgeGrid.query([p[0] - maxM, p[1] - maxM, p[0] + maxM, p[1] + maxM])) {
    if (!usable(e)) continue;
    const pr = projOnSeg(p, [eax[e], eay[e]], [ebx[e], eby[e]]);
    if (pr.d > maxM) continue;
    const c = comp[ea[e]], cur = best.get(c);
    if (!cur || pr.d < cur.d) best.set(c, { e, t: pr.t, q: pr.q, d: pr.d });
  }
  return best;
}

/** Binary min-heap of (key, node). */
class Heap {
  private k: number[] = [];
  private v: number[] = [];
  get size() { return this.k.length; }
  push(key: number, val: number) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p];
      i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop(): [number, number] {
    const k = this.k, v = this.v;
    const top: [number, number] = [k[0], v[0]];
    const key = k.pop()!, val = v.pop()!;
    const n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c]; v[i] = v[c];
        i = c;
      }
      k[i] = key; v[i] = val;
    }
    return top;
  }
}

/**
 * The street path between two points, with the reason when there is none: an end too far from any
 * usable road, or two ends on parts of the network that do not join.
 */
export function findRoute(from: LngLat, to: LngLat, graph: RoadGraph, opts: RouteOptions = {}): RouteOutcome {
  const g = graph;
  const profile = opts.profile ?? "any";
  const maxSnap = opts.maxSnapM ?? ROUTE_ASSUMED.maxEndSnapM;
  const allowBld = !!opts.allowThroughBuildings;
  const finite = (p: LngLat) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
  if (!finite(from) || !finite(to)) return { ok: false, reason: "invalid_point", message: "An end of the line has no usable position." };
  if (!g.stats.edges) return { ok: false, reason: "from_too_far", message: "No roads are held for this area." };

  const usable = edgeUsable(g, profile, allowBld);
  const comp = componentsFor(g, profile, allowBld);
  const a = toXY(from, g.origin), b = toXY(to, g.origin);
  const sa = snaps(g, a, maxSnap, usable, comp), sb = snaps(g, b, maxSnap, usable, comp);
  const what = profile === "any" ? "road" : "road this kind of change can follow";
  if (!sa.size) return { ok: false, reason: "from_too_far", message: `The start is more than ${Math.round(maxSnap)} m from any ${what}.` };
  if (!sb.size) return { ok: false, reason: "to_too_far", message: `The end is more than ${Math.round(maxSnap)} m from any ${what}.` };
  // Join the ends on the part of the network both can reach with the least total walk to it.
  let S: Snap | null = null, T: Snap | null = null, bd = Infinity;
  for (const [c, s] of sa) {
    const t = sb.get(c);
    if (t && s.d + t.d < bd) [S, T, bd] = [s, t, s.d + t.d];
  }
  if (!S || !T) return { ok: false, reason: "not_connected", message: "The roads nearest the two ends do not join each other in the mapped network." };

  const { x, y, ea, eb, elen, ecls, eax, eay, ebx, eby, adjStart, adjEdge, dist, prevEdge, seen } = g._;
  const cost = ROUTE_COST[profile];
  const mult = (e: number) => cost[CLASSES[ecls[e]]];
  const minMult = Math.min(...CLASSES.map((c) => cost[c]).filter(Number.isFinite));
  const tick = ++g._.tick;
  const heap = new Heap();
  // Junction positions can sit up to the snap tolerance from the mapped lines, so the straight-line
  // bound is reduced by that much at each end to stay a lower bound.
  const slack = 2 * g.stats.nodeSnapM;
  const h = (n: number) => Math.max(0, Math.hypot(x[n] - T!.q[0], y[n] - T!.q[1]) - slack) * minMult;
  const relax = (n: number, d: number, via: number) => {
    if (seen[n] === tick && dist[n] <= d) return;
    seen[n] = tick;
    dist[n] = d;
    prevEdge[n] = via;
    heap.push(d + h(n), n);
  };
  const mS = mult(S.e), mT = mult(T.e);
  relax(ea[S.e], S.t * elen[S.e] * mS, -1);
  relax(eb[S.e], (1 - S.t) * elen[S.e] * mS, -1);
  // Both ends on the same stretch of road: the direct run along it is one candidate.
  let bestCost = S.e === T.e ? Math.abs(S.t - T.t) * elen[S.e] * mS : Infinity;
  let bestEnd = -1;
  const ta = ea[T.e], tb = eb[T.e];
  while (heap.size) {
    const [f, u] = heap.pop();
    if (f >= bestCost) break;
    if (f > dist[u] + h(u) + 1e-9) continue;
    if (u === ta || u === tb) {
      const total = dist[u] + (u === ta ? T.t : 1 - T.t) * elen[T.e] * mT;
      if (total < bestCost) [bestCost, bestEnd] = [total, u];
    }
    for (let k = adjStart[u]; k < adjStart[u + 1]; k++) {
      const e = adjEdge[k];
      if (!usable(e)) continue;
      relax(ea[e] === u ? eb[e] : ea[e], dist[u] + elen[e] * mult(e), e);
    }
  }
  if (!Number.isFinite(bestCost)) return { ok: false, reason: "not_connected", message: "No street path joins the two ends in the mapped network." };

  // Rebuild the path: start point, junctions, end point.
  const pts: XY[] = [];
  const classM: Partial<Record<RoadClass, number>> = {};
  const add = (cls: number, m: number) => { if (m > 0) classM[CLASSES[cls]] = (classM[CLASSES[cls]] ?? 0) + m; };
  if (bestEnd < 0) {
    pts.push(S.q, T.q);
    add(ecls[S.e], Math.abs(S.t - T.t) * elen[S.e]);
  } else {
    // Edges from the end back to the start, each with the junction it was entered from.
    const steps: { e: number; from: number }[] = [];
    let n = bestEnd;
    for (;;) {
      const e = prevEdge[n];
      if (e < 0) break;
      add(ecls[e], elen[e]);
      const u = ea[e] === n ? eb[e] : ea[e];
      steps.push({ e, from: u });
      n = u;
    }
    steps.reverse();
    const endOf = (e: number, node: number): XY => (ea[e] === node ? [eax[e], eay[e]] : [ebx[e], eby[e]]);
    add(ecls[S.e], (n === ea[S.e] ? S.t : 1 - S.t) * elen[S.e]);
    add(ecls[T.e], (bestEnd === ta ? T.t : 1 - T.t) * elen[T.e]);
    pts.push(S.q, endOf(S.e, n));
    for (const st of steps) pts.push(endOf(st.e, st.from), endOf(st.e, ea[st.e] === st.from ? eb[st.e] : ea[st.e]));
    pts.push(endOf(T.e, bestEnd), T.q);
  }
  const clean: XY[] = [];
  for (const p of pts) if (!clean.length || Math.hypot(p[0] - clean[clean.length - 1][0], p[1] - clean[clean.length - 1][1]) > 0.25) clean.push(p);
  if (clean.length === 1) clean.push(pts[pts.length - 1]);
  let lengthM = 0;
  for (let i = 1; i < clean.length; i++) lengthM += Math.hypot(clean[i][0] - clean[i - 1][0], clean[i][1] - clean[i - 1][1]);
  const round = (p: XY): LngLat => {
    const q = toLngLat(p, g.origin);
    return [Number(q[0].toFixed(6)), Number(q[1].toFixed(6))];
  };
  for (const c of Object.keys(classM) as RoadClass[]) classM[c] = Math.round(classM[c]!);
  return { ok: true, path: clean.map(round), lengthM, snappedFromM: S.d, snappedToM: T.d, classes: classM, straightM: Math.hypot(b[0] - a[0], b[1] - a[1]), profile };
}

/** The street path between two points, or null when there is none (see findRoute for the reason). */
export function routeAlongRoads(from: LngLat, to: LngLat, graph: RoadGraph, opts: RouteOptions = {}): Route | null {
  const r = findRoute(from, to, graph, opts);
  if (!r.ok) return null;
  return { path: r.path, lengthM: r.lengthM, snappedFromM: r.snappedFromM, snappedToM: r.snappedToM, classes: r.classes, straightM: r.straightM, profile: r.profile };
}

// ---- Kerb placement ------------------------------------------------------------------------------

export interface KerbOptions {
  /** Distance kept from the carriageway edge. */
  offsetM?: number;
  /** How far from the requested position to look. */
  searchM?: number;
}

export interface KerbPlacement {
  point: LngLat;
  /** Distance from the requested position (0 when it was already at a kerb). */
  movedM: number;
  roadClass: RoadClass;
  /** Distance from the placed point to the road centre line. */
  centreLineM: number;
}

function insideBuilding(g: RoadGraph, p: XY): boolean {
  for (const i of g._.bldGrid.query([p[0], p[1], p[0], p[1]])) {
    const b = g._.blds[i];
    if (p[0] >= b.bbox[0] && p[0] <= b.bbox[2] && p[1] >= b.bbox[1] && p[1] <= b.bbox[3] && inRing(p, b.ring)) return true;
  }
  return false;
}

/** Distance from a point to the nearest carriageway edge (negative when on a carriageway), and that road. */
function carriageway(g: RoadGraph, p: XY, reach: number): { edgeM: number; e: number } | null {
  const { eax, eay, ebx, eby, ehalf, edgeGrid } = g._;
  let best: { edgeM: number; e: number } | null = null;
  const r = reach + 15;
  for (const e of edgeGrid.query([p[0] - r, p[1] - r, p[0] + r, p[1] + r])) {
    const d = projOnSeg(p, [eax[e], eay[e]], [ebx[e], eby[e]]).d - ehalf[e];
    if (d <= reach && (!best || d < best.edgeM)) best = { edgeM: d, e };
  }
  return best;
}

/**
 * Where a kerbside point change would stand: beside the road nearest the requested position, the
 * assumed offset back from the carriageway edge, outside every building outline and off every
 * carriageway. Expressway-class roads are not used. Returns null when no clear kerb is within reach.
 */
export function kerbPlacement(point: LngLat, graph: RoadGraph, opts: KerbOptions = {}): KerbPlacement | null {
  const g = graph;
  if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !g.stats.edges) return null;
  const offsetM = opts.offsetM ?? ROUTE_ASSUMED.kerbOffsetM;
  const searchM = opts.searchM ?? ROUTE_ASSUMED.kerbSearchM;
  const { eax, eay, ebx, eby, elen, ecls, ehalf, edgeGrid } = g._;
  const p = toXY(point, g.origin);
  const expressway = (e: number) => GRADE_SEPARATED.includes(CLASSES[ecls[e]]);

  // Already at a kerb: leave it.
  const here = carriageway(g, p, ROUTE_ASSUMED.kerbKeepWithinM);
  if (here && here.edgeM > 0 && !expressway(here.e) && !insideBuilding(g, p)) {
    return { point: [point[0], point[1]], movedM: 0, roadClass: CLASSES[ecls[here.e]], centreLineM: here.edgeM + ehalf[here.e] };
  }

  let best: { q: XY; d: number; e: number } | null = null;
  const step = ROUTE_ASSUMED.kerbStepM;
  for (const e of edgeGrid.query([p[0] - searchM, p[1] - searchM, p[0] + searchM, p[1] + searchM])) {
    if (expressway(e) || elen[e] < 0.5) continue;
    const a: XY = [eax[e], eay[e]], b: XY = [ebx[e], eby[e]];
    const pr = projOnSeg(p, a, b);
    const off = ehalf[e] + offsetM;
    // No position beside this road can beat the best found so far.
    if (pr.d - off > searchM || (best && pr.d - off >= best.d)) continue;
    const ux = (b[0] - a[0]) / elen[e], uy = (b[1] - a[1]) / elen[e];
    const n = Math.max(1, Math.round(elen[e] / step));
    const ts = [pr.t];
    for (let k = 0; k <= n; k++) ts.push(k / n);
    for (const t of ts)
      for (const side of [1, -1]) {
        const q: XY = [a[0] + (b[0] - a[0]) * t - uy * off * side, a[1] + (b[1] - a[1]) * t + ux * off * side];
        const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (d > searchM || (best && d >= best.d)) continue;
        if (insideBuilding(g, q)) continue;
        // Off every carriageway, this road's and any other's (a junction, the far side of a slip road).
        const c = carriageway(g, q, 0);
        if (c && c.edgeM < -0.01) continue;
        best = { q, d, e };
      }
  }
  if (!best) return null;
  const ll = toLngLat(best.q, g.origin);
  return { point: [Number(ll[0].toFixed(6)), Number(ll[1].toFixed(6))], movedM: best.d, roadClass: CLASSES[ecls[best.e]], centreLineM: ehalf[best.e] + offsetM };
}

/** The kerb position for a point change, or null when no clear kerb is within reach (see kerbPlacement). */
export function kerbPoint(point: LngLat, graph: RoadGraph, opts: KerbOptions = {}): LngLat | null {
  return kerbPlacement(point, graph, opts)?.point ?? null;
}

// ---- Routed modifiers ----------------------------------------------------------------------------

/** The buildable placement of a change, carried beside its drawn geometry. */
export interface RoutedPlacement {
  /** Fingerprint of the drawn geometry and kind this was computed from; a moved or resized change no longer matches. */
  source: string;
  /** What to draw and what the placement screen checks: the street path, or the point at the kerb. */
  geometry: ModifierGeometry;
  how: "street_path" | "kerb";
  /** Street path: its length, the drawn line's length, and how far each end was from the network. */
  lengthM?: number;
  drawnLengthM?: number;
  /** Length of the whole street path between the ends, when only a stretch of it was kept. */
  fullPathM?: number;
  snappedFromM?: number;
  snappedToM?: number;
  classes?: Partial<Record<RoadClass, number>>;
  profile?: RouteProfile;
  /** Kerb: how far the point moved. */
  movedM?: number;
}

/**
 * A modifier that may carry a routed placement. The simulation never reads `routed`: it still
 * reads `geometry`, so cost, embodied carbon and travel effects are those of the drawn change.
 */
export type RoutedModifier = WorldModifier & {
  routed?: RoutedPlacement;
  /**
   * Set where the change is created, when it is known that the line must join its two ends (a line
   * between two named places): "connect" routes the whole street path. Used when the caller of
   * routeModifier gives no `length` of its own. See RoutedContext.length.
   */
  routeLength?: "keep" | "connect";
};

export interface RoutedContext {
  /**
   * How long the street path may be.
   *   "keep" (default)  no longer than the drawn line: when the street path between the ends is
   *                     longer, the stretch of it nearest the drawn line is kept. The change stays
   *                     the size it was drawn and priced at.
   *   "connect"         the whole street path between the two ends, however long. For a line whose
   *                     ends are named places that it must join. The simulation still prices the
   *                     drawn length (see RoutedPlacement.lengthM and drawnLengthM).
   */
  length?: "keep" | "connect";
  maxSnapM?: number;
  kerbOffsetM?: number;
  kerbSearchM?: number;
}

export type RoutingStatus = "street_path" | "kerb" | "unchanged" | "not_applicable" | "failed";
export interface RoutingResult {
  modifier: RoutedModifier;
  status: RoutingStatus;
  /** Why no placement was added, in a plain sentence, when status is "failed". */
  message?: string;
}

const sourceOf = (m: Pick<WorldModifier, "geometry" | "kind" | "effects">): string => {
  const g = m.geometry;
  const pts: number[][] = g.type === "Point" ? [g.coordinates] : g.type === "LineString" ? g.coordinates : g.coordinates[0] ?? [];
  return `${kindOf(m)}|${g.type}|${pts.map((p) => `${Number(p[0]).toFixed(6)},${Number(p[1]).toFixed(6)}`).join(";")}`;
};

/** The routed placement of a change, or null when it has none or its drawn geometry has changed since. */
export function routedOf(m: WorldModifier): RoutedPlacement | null {
  const r = (m as RoutedModifier).routed;
  if (!r || !r.geometry || !m.geometry || r.geometry.type !== m.geometry.type) return null;
  return r.source === sourceOf(m) ? r : null;
}

/** The geometry to draw and to screen: the street path or kerb point when the change has one, else the drawn geometry. */
export const displayGeometry = (m: WorldModifier): ModifierGeometry => routedOf(m)?.geometry ?? m.geometry;

/**
 * The plan as the map should draw it: each change with its buildable placement as `geometry`.
 * For display only. Pass the original list, not this one, to the simulation.
 */
export function displayModifiers<T extends WorldModifier>(modifiers: T[]): T[] {
  return modifiers.map((m) => {
    const r = routedOf(m);
    return r ? { ...m, geometry: r.geometry } : m;
  });
}

/** The part of a polyline between two distances along it. */
function slice(line: XY[], d0: number, d1: number): XY[] {
  const out: XY[] = [];
  let acc = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > 0 && acc + len >= d0 && acc <= d1) {
      const t0 = Math.max(0, (d0 - acc) / len), t1 = Math.min(1, (d1 - acc) / len);
      if (!out.length) out.push([a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0]);
      out.push([a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1]);
    }
    acc += len;
  }
  return out;
}

/**
 * The stretch of a street path, `lengthM` long, that lies nearest a drawn line: the window whose
 * sample points are on average closest to it. Windows are tried every 10 m.
 */
function stretchNearest(path: LngLat[], lengthM: number, drawn: LngLat[], origin: LngLat): LngLat[] {
  const line = path.map((p) => toXY(p, origin)), ref = drawn.map((p) => toXY(p, origin));
  let total = 0;
  for (let i = 1; i < line.length; i++) total += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  if (total <= lengthM) return path;
  const toRef = (p: XY) => {
    let d = Infinity;
    for (let i = 1; i < ref.length; i++) d = Math.min(d, projOnSeg(p, ref[i - 1], ref[i]).d);
    return d;
  };
  // Distance to the drawn line at points every 10 m along the path, then the best run of them.
  const step = 10, n = Math.max(1, Math.round(lengthM / step));
  const marks: number[] = [];
  let acc = 0, next = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (next <= acc + len && len > 0) {
      const t = (next - acc) / len;
      marks.push(toRef([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]));
      next += step;
    }
    acc += len;
  }
  let sum = 0, best = Infinity, at = 0;
  for (let i = 0; i < marks.length; i++) {
    sum += marks[i];
    if (i > n) sum -= marks[i - n - 1];
    if (i >= n && sum < best - 1e-9) [best, at] = [sum, i - n];
  }
  const d0 = Math.min(at * step, total - lengthM);
  return slice(line, d0, d0 + lengthM).map((p) => {
    const q = toLngLat(p, origin);
    return [Number(q[0].toFixed(6)), Number(q[1].toFixed(6))] as LngLat;
  });
}

/** Metres of a path on each road class, read from the nearest edge at each segment's midpoint. */
function classesAlong(g: RoadGraph, path: LngLat[]): Partial<Record<RoadClass, number>> {
  const { eax, eay, ebx, eby, ecls, edgeGrid } = g._;
  const out: Partial<Record<RoadClass, number>> = {};
  const pts = path.map((p) => toXY(p, g.origin));
  for (let i = 1; i < pts.length; i++) {
    const mx = (pts[i][0] + pts[i - 1][0]) / 2, my = (pts[i][1] + pts[i - 1][1]) / 2;
    let be = -1, bd = 10;
    for (const e of edgeGrid.query([mx - 10, my - 10, mx + 10, my + 10])) {
      const d = projOnSeg([mx, my], [eax[e], eay[e]], [ebx[e], eby[e]]).d;
      if (d < bd) [be, bd] = [e, d];
    }
    if (be < 0) continue;
    const c = CLASSES[ecls[be]];
    out[c] = (out[c] ?? 0) + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  for (const c of Object.keys(out) as RoadClass[]) out[c] = Math.round(out[c]!);
  return out;
}

const without = (m: WorldModifier): RoutedModifier => {
  if (!("routed" in m)) return m;
  const { routed: _routed, ...rest } = m as RoutedModifier;
  return rest;
};

/**
 * Work out the buildable placement of one change: a line of a street-following kind gets the
 * street path through its vertices, a kerbside point gets its kerb position. The result reports
 * what was done and, when nothing could be, why. The drawn geometry is left as it is.
 */
export function routeModifier(mod: WorldModifier, graph: RoadGraph, ctx: RoutedContext = {}): RoutingResult {
  const g = mod.geometry;
  const base = without(mod);
  if (!g) return { modifier: base, status: "not_applicable" };

  if (g.type === "LineString") {
    const profile = profileFor(mod);
    if (!profile || g.coordinates.length < 2) return { modifier: base, status: "not_applicable" };
    const path: LngLat[] = [];
    const classes: Partial<Record<RoadClass, number>> = {};
    let lengthM = 0, drawnLengthM = 0, snappedFromM = 0, snappedToM = 0;
    for (let i = 1; i < g.coordinates.length; i++) {
      const leg = findRoute(g.coordinates[i - 1], g.coordinates[i], graph, { profile, maxSnapM: ctx.maxSnapM });
      if (!leg.ok) return { modifier: base, status: "failed", message: leg.message };
      if (i === 1) snappedFromM = leg.snappedFromM;
      snappedToM = leg.snappedToM;
      lengthM += leg.lengthM;
      drawnLengthM += leg.straightM;
      for (const [c, m] of Object.entries(leg.classes) as [RoadClass, number][]) classes[c] = (classes[c] ?? 0) + m;
      for (const p of leg.path) {
        const last = path[path.length - 1];
        if (!last || last[0] !== p[0] || last[1] !== p[1]) path.push(p);
      }
    }
    if (path.length < 2 || lengthM < 1) return { modifier: base, status: "failed", message: "Both ends fall on the same spot of the street network." };
    let kept = path, keptM = lengthM;
    if ((ctx.length ?? (mod as RoutedModifier).routeLength ?? "keep") === "keep" && lengthM > drawnLengthM + 1) {
      kept = stretchNearest(path, drawnLengthM, g.coordinates, graph.origin);
      keptM = drawnLengthM;
    }
    const routed: RoutedPlacement = {
      source: sourceOf(mod), geometry: { type: "LineString", coordinates: kept }, how: "street_path",
      lengthM: Math.round(keptM), drawnLengthM: Math.round(drawnLengthM), ...(kept === path ? {} : { fullPathM: Math.round(lengthM) }),
      snappedFromM: Math.round(snappedFromM), snappedToM: Math.round(snappedToM), classes: kept === path ? classes : classesAlong(graph, kept), profile,
    };
    return { modifier: { ...base, routed }, status: "street_path" };
  }

  if (g.type === "Point" && KERB_KINDS.has(kindOf(mod)) && mod.kind !== "new_road") {
    const k = kerbPlacement(g.coordinates, graph, { offsetM: ctx.kerbOffsetM, searchM: ctx.kerbSearchM });
    if (!k) return { modifier: base, status: "failed", message: `No clear kerb within ${Math.round(ctx.kerbSearchM ?? ROUTE_ASSUMED.kerbSearchM)} m.` };
    if (k.movedM === 0) return { modifier: base, status: "unchanged" };
    const routed: RoutedPlacement = { source: sourceOf(mod), geometry: { type: "Point", coordinates: k.point }, how: "kerb", movedM: Math.round(k.movedM) };
    return { modifier: { ...base, routed }, status: "kerb" };
  }
  return { modifier: base, status: "not_applicable" };
}

/**
 * The modifier with its buildable placement in `routed` (a street path for a line, a kerb position
 * for a kerbside point), or unchanged when the kind is not street-following or no placement could
 * be found. `geometry`, `effects` and `economics` are returned exactly as given.
 */
export function routedModifier(mod: WorldModifier, graph: RoadGraph, ctx: RoutedContext = {}): RoutedModifier {
  return routeModifier(mod, graph, ctx).modifier;
}
