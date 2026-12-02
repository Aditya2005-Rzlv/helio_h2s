// Builds the AR table model of a plan: a cropped block model of the surrounding city plus every
// planned object, scaled to sit on a table (1:500 by default), as one GLB.
//
// Honest by design: context buildings are extruded footprints with approximate heights, plan
// objects are the same schematic meshes the map uses. Not photoreal, not survey-accurate.
//
// Pure and deterministic: the same input always gives the same bytes.

import earcut from "earcut";
import type { WorldModifier } from "@/lib/compass/world/types";
import { MeshData, type V3 } from "../mesh";
import { objectMesh } from "../objectMeshes";
import { buildScene, type Scene } from "../sceneObjects";
import { geometryPoints, toXY, toLngLat, type LngLat, type XY } from "../geo";
import { writeGlb, type GlbPart, type GlbResult } from "./glb";

export const AR_MAX_BYTES = 4_000_000;
export const AR_MAX_TRIANGLES = 150_000;
/** Largest model edge we still call "table-sized", in metres. */
export const AR_MAX_TABLE_M = 1.6;

const CROP_MARGIN_M = 150, CROP_MIN_M = 300, CROP_MAX_M = 800;
const DEFAULT_BUILDING_HEIGHT_M = 8;
const SCALES = [500, 1000, 2000, 2500, 5000, 10_000];

const GROUND: V3 = [0.84, 0.85, 0.83];
const BUILDING: V3 = [0.66, 0.67, 0.68];
const ROAD: V3 = [0.3, 0.32, 0.35];
const ROAD_WIDTH_M: Record<string, number> = { motorway: 16, primary: 12, secondary: 9, tertiary: 7 };
const ROAD_RANK: Record<string, number> = { motorway: 0, primary: 1, secondary: 2, tertiary: 3 };

export interface ArBuilding {
  polygon: LngLat[];
  height?: number | null;
}
export interface ArRoad {
  path: LngLat[];
  kind?: string;
}

export interface ArModelInput {
  areaId: string;
  modifiers: WorldModifier[];
  year: number;
  buildings: ArBuilding[];
  roads: ArRoad[];
  /** Used as the model centre when the plan is empty. Falls back to the middle of the buildings. */
  areaCentre?: LngLat;
  /** Tighter limits than the defaults (never looser). Mainly for tests. */
  maxBytes?: number;
  maxTriangles?: number;
}

export interface ArStats {
  triangles: number;
  bytes: number;
  /** Real-world size of the model (metres, east-west and north-south). */
  widthM: number;
  depthM: number;
  /** Half-width of the square of city context around the plan. */
  cropRadiusM: number;
  /** Plan objects placed (trees, shelters, chargers...). All of them are always included. */
  objects: number;
  /** The model is 1:scale. */
  scale: number;
  /** Size of the model as it appears in AR (metres). */
  tableWidthM: number;
  tableDepthM: number;
  tableHeightM: number;
  surfaces: number;
  /** Changes not built yet in this year, drawn as outlines only. */
  planned: number;
  buildings: { included: number; available: number };
  roads: { included: number; available: number };
  materials: number;
  /** True when context was dropped to fit the size budget. */
  simplified: boolean;
  centre: LngLat;
}

export interface ArModel {
  glb: Uint8Array;
  stats: ArStats;
  /** What was drawn per change (from buildScene). */
  summary: Scene["summary"];
}

/** The plan itself does not fit the AR budget. Nothing is dropped silently; the caller must say so. */
export class ArBudgetError extends Error {
  constructor(public triangles: number, public bytes: number, maxTriangles = AR_MAX_TRIANGLES, maxBytes = AR_MAX_BYTES) {
    super(
      `This plan is too detailed for one AR model: its own objects need ${triangles.toLocaleString("en-SG")} triangles and ${(bytes / 1e6).toFixed(1)} MB ` +
        `(limits: ${maxTriangles.toLocaleString("en-SG")} triangles, ${(maxBytes / 1e6).toFixed(1)} MB). ` +
        `Nothing was left out. Scan fewer changes at a time, for example one neighbourhood.`,
    );
    this.name = "ArBudgetError";
  }
}

// ---- small geometry helpers (local metres) ---------------------------------------------------

const signedArea = (r: XY[]) => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i], q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

/** Open ring (no repeated closing point), without repeated or near-collinear vertices. */
function cleanRing(ring: XY[], tolM: number): XY[] {
  let r = ring.filter((p, i) => i === 0 || Math.hypot(p[0] - ring[i - 1][0], p[1] - ring[i - 1][1]) > 0.01);
  if (r.length > 1 && Math.hypot(r[0][0] - r[r.length - 1][0], r[0][1] - r[r.length - 1][1]) <= 0.01) r = r.slice(0, -1);
  if (tolM <= 0 || r.length <= 4) return r;
  const out: XY[] = [];
  for (let i = 0; i < r.length; i++) {
    const a = out.length ? out[out.length - 1] : r[(i - 1 + r.length) % r.length], b = r[i], c = r[(i + 1) % r.length];
    const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const d = len < 1e-6 ? Math.hypot(b[0] - a[0], b[1] - a[1]) : Math.abs((c[0] - a[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (c[1] - a[1])) / len;
    if (d > tolM) out.push(b);
  }
  return out.length >= 3 ? out : r;
}

/** Flat polygon at height z, facing up. */
function fillPolygon(m: MeshData, ring: XY[], z: number, color: V3) {
  if (ring.length < 3) return;
  const tris = earcut(ring.flat());
  for (let i = 0; i + 2 < tris.length; i += 3) {
    const a = ring[tris[i]], b = ring[tris[i + 1]], c = ring[tris[i + 2]];
    const up = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0;
    const pts: V3[] = up ? [[a[0], a[1], z], [b[0], b[1], z], [c[0], c[1], z]] : [[a[0], a[1], z], [c[0], c[1], z], [b[0], b[1], z]];
    m.face(pts, color);
  }
}

/** Extruded footprint: roof and walls (no floor; it sits on the slab). */
function prism(m: MeshData, ringIn: XY[], h: number, color: V3) {
  const ring = signedArea(ringIn) < 0 ? [...ringIn].reverse() : ringIn; // counter-clockwise
  fillPolygon(m, ring, h, color);
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    m.face([[a[0], a[1], 0], [b[0], b[1], 0], [b[0], b[1], h], [a[0], a[1], h]], color);
  }
}

/** A flat ribbon of constant width along a polyline, with mitred corners. */
function ribbon(m: MeshData, line: XY[], width: number, z: number, color: V3) {
  const p: XY[] = [];
  for (const q of line) if (!p.length || Math.hypot(q[0] - p[p.length - 1][0], q[1] - p[p.length - 1][1]) > 0.01) p.push(q);
  if (p.length < 2) return;
  const h = width / 2;
  const dir = (a: XY, b: XY): XY => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  const L: XY[] = [], R: XY[] = [];
  for (let i = 0; i < p.length; i++) {
    const din = i > 0 ? dir(p[i - 1], p[i]) : null, dout = i < p.length - 1 ? dir(p[i], p[i + 1]) : null;
    const ref = (dout ?? din)!;
    let tx = (din?.[0] ?? 0) + (dout?.[0] ?? 0), ty = (din?.[1] ?? 0) + (dout?.[1] ?? 0);
    const tl = Math.hypot(tx, ty);
    if (tl < 1e-6) { tx = ref[0]; ty = ref[1]; } else { tx /= tl; ty /= tl; }
    const nx = -ty, ny = tx; // left of travel
    const cos = Math.max(0.5, nx * -ref[1] + ny * ref[0]); // mitre, limited to 2x
    const k = h / cos;
    L.push([p[i][0] + nx * k, p[i][1] + ny * k]);
    R.push([p[i][0] - nx * k, p[i][1] - ny * k]);
  }
  for (let i = 0; i < p.length - 1; i++)
    m.face([[R[i][0], R[i][1], z], [R[i + 1][0], R[i + 1][1], z], [L[i + 1][0], L[i + 1][1], z], [L[i][0], L[i][1], z]], color);
}

/** Clip a segment to the square |x|,|y| <= half (Liang-Barsky). */
function clipSegment(a: XY, b: XY, half: number): [XY, XY] | null {
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const edges: [number, number][] = [[-dx, a[0] + half], [dx, half - a[0]], [-dy, a[1] + half], [dy, half - a[1]]];
  for (const [p, q] of edges) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
      else { if (r < t0) return null; if (r < t1) t1 = r; }
    }
  }
  if (t1 - t0 < 1e-9) return null;
  return [[a[0] + dx * t0, a[1] + dy * t0], [a[0] + dx * t1, a[1] + dy * t1]];
}

const finitePoint = (p: unknown): p is LngLat => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

// ---- the model -------------------------------------------------------------------------------

interface BuildingCandidate { ring: XY[]; h: number; area: number; bytes: number; tris: number }
interface RoadCandidate { segs: [XY, XY][]; width: number; rank: number; length: number; bytes: number; tris: number }

export function buildArModel(input: ArModelInput): ArModel {
  const { modifiers, year } = input;
  const maxBytes = Math.min(AR_MAX_BYTES, input.maxBytes ?? AR_MAX_BYTES);
  const maxTris = Math.min(AR_MAX_TRIANGLES, input.maxTriangles ?? AR_MAX_TRIANGLES);
  const scene = buildScene(modifiers, { year });

  // Centre and crop.
  const planPts = modifiers.flatMap((m) => geometryPoints(m.geometry)).filter(finitePoint);
  let centre: LngLat;
  let extent = 0;
  if (planPts.length) {
    const o = planPts[0];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of planPts) {
      const q = toXY(p, o);
      minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]);
      minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]);
    }
    centre = toLngLat([(minX + maxX) / 2, (minY + maxY) / 2], o);
    for (const p of planPts) extent = Math.max(extent, Math.hypot(...toXY(p, centre)));
  } else if (input.areaCentre && finitePoint(input.areaCentre)) {
    centre = input.areaCentre;
  } else {
    const pts = input.buildings.flatMap((b) => b.polygon ?? []).filter(finitePoint);
    if (!pts.length) throw new Error("Nothing to show: no plan, no area centre and no buildings.");
    let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
    for (const p of pts) { a = Math.min(a, p[0]); b = Math.max(b, p[0]); c = Math.min(c, p[1]); d = Math.max(d, p[1]); }
    centre = [(a + b) / 2, (c + d) / 2];
  }
  const cropRadiusM = Math.round(Math.min(CROP_MAX_M, Math.max(CROP_MIN_M, extent + CROP_MARGIN_M)));
  // The slab always covers the whole plan, even when the plan is wider than the context crop.
  const half = Math.max(cropRadiusM, Math.ceil(extent + 30));
  const scale = SCALES.find((s) => (2 * half) / s <= AR_MAX_TABLE_M) ?? Math.ceil((2 * half) / AR_MAX_TABLE_M / 1000) * 1000;
  const xyOf = (p: LngLat) => toXY(p, centre);

  // Vertical layering in real metres, sized so layers stay ~0.2 mm apart at table scale.
  const layer = 0.0002 * scale;
  const slabT = 0.004 * scale;
  const Z_ROAD = layer, Z_AREA = 2 * layer, Z_STRIP = 3 * layer;

  // ---- plan (never simplified) ----
  const ground = new MeshData();
  ground.box(0, 0, -slabT, 2 * half, 2 * half, slabT, GROUND);

  const surfaces = new MeshData();
  const opaque = (c: number[]): V3 => {
    const a = Math.max(0.55, Math.min(1, (c[3] ?? 255) / 255));
    return [0, 1, 2].map((k) => (c[k] / 255) * a + GROUND[k] * (1 - a)) as V3;
  };
  let strips = 0;
  const stripZ = () => Z_STRIP + (strips++ % 8) * (layer / 8);
  for (const s of scene.surfaces) {
    if (s.type === "area" && s.polygon) fillPolygon(surfaces, cleanRing(s.polygon.filter(finitePoint).map(xyOf), 0), Z_AREA, opaque(s.color));
    else if (s.type === "strip" && s.path) ribbon(surfaces, s.path.filter(finitePoint).map(xyOf), Math.max(2, s.widthM ?? 3), stripZ(), opaque(s.color));
  }
  for (const o of scene.outlines) ribbon(surfaces, o.path.filter(finitePoint).map(xyOf), 2, stripZ(), opaque([o.color[0], o.color[1], o.color[2], 255]));

  const objects = new MeshData();
  const lift = Z_STRIP + layer; // objects stand on top of the painted surfaces
  let objectTriangles = 0;
  for (const inst of scene.instances) {
    const mesh = objectMesh(inst.mesh);
    const [x, y] = xyOf(inst.pos);
    objects.add(mesh, x, y, lift + inst.z, inst.heading, inst.scale);
    objectTriangles += mesh.triangles;
  }

  const planParts: GlbPart[] = [
    { name: "ground", mesh: ground },
    { name: "plan_surfaces", mesh: surfaces, extras: { surfaces: scene.surfaces.length, planned: scene.outlines.length } },
    { name: "plan_objects", mesh: objects, extras: { instances: scene.instances.length, triangles: objectTriangles } },
  ];
  const glbOpts = { scale: 1 / scale, maxMaterials: 12 };
  const planOnly = writeGlb(planParts, glbOpts);
  if (planOnly.glb.byteLength > maxBytes || planOnly.triangles > maxTris) throw new ArBudgetError(planOnly.triangles, planOnly.glb.byteLength, maxTris, maxBytes);

  // ---- context candidates ----
  const buildings: BuildingCandidate[] = [];
  for (const b of input.buildings) {
    if (!Array.isArray(b.polygon) || b.polygon.length < 3 || !b.polygon.every(finitePoint)) continue;
    const ring = cleanRing(b.polygon.map(xyOf), 0.25);
    if (ring.length < 3) continue;
    const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length, cy = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    if (Math.abs(cx) > cropRadiusM || Math.abs(cy) > cropRadiusM) continue;
    if (!ring.every((p) => Math.abs(p[0]) <= half && Math.abs(p[1]) <= half)) continue;
    const area = Math.abs(signedArea(ring));
    if (area < 4) continue;
    const h = Math.min(400, Math.max(2, typeof b.height === "number" && Number.isFinite(b.height) && b.height > 0 ? b.height : DEFAULT_BUILDING_HEIGHT_M));
    const n = ring.length;
    buildings.push({ ring, h, area, bytes: 5 * n * 24 + (3 * n - 2) * 6, tris: 3 * n - 2 });
  }
  const roads: RoadCandidate[] = [];
  for (const r of input.roads) {
    const rank = ROAD_RANK[r.kind ?? ""];
    if (rank === undefined || !Array.isArray(r.path)) continue;
    const pts = r.path.filter(finitePoint).map(xyOf);
    const width = ROAD_WIDTH_M[r.kind ?? ""];
    const inner = cropRadiusM - width / 2; // keep the full width of the strip on the slab
    const segs: [XY, XY][] = [];
    let length = 0;
    for (let i = 1; i < pts.length; i++) {
      const c = clipSegment(pts[i - 1], pts[i], inner);
      if (!c) continue;
      const l = Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]);
      if (l < 0.5) continue;
      segs.push(c);
      length += l;
    }
    if (segs.length) roads.push({ segs, width, rank, length, bytes: segs.length * 108, tris: segs.length * 2 });
  }

  // ---- fit the budget: drop the smallest buildings first, then roads (minor before major) ----
  const roadOrder = roads.map((_, i) => i).sort((a, b) => roads[a].rank - roads[b].rank || roads[b].length - roads[a].length || a - b);
  const buildingOrder = buildings.map((_, i) => i).sort((a, b) => buildings[b].area - buildings[a].area || a - b);
  let allowBytes = maxBytes - planOnly.glb.byteLength - 8_000;
  let allowTris = maxTris - planOnly.triangles;
  let result: GlbResult = planOnly, usedBuildings = 0, usedRoads = 0;

  for (let attempt = 0; attempt < 16; attempt++) {
    let bytes = 0, tris = 0;
    const keepRoad = new Set<number>(), keepBuilding = new Set<number>();
    for (const i of roadOrder) {
      if (bytes + roads[i].bytes > allowBytes || tris + roads[i].tris > allowTris) continue;
      bytes += roads[i].bytes; tris += roads[i].tris; keepRoad.add(i);
    }
    for (const i of buildingOrder) {
      if (bytes + buildings[i].bytes > allowBytes || tris + buildings[i].tris > allowTris) continue;
      bytes += buildings[i].bytes; tris += buildings[i].tris; keepBuilding.add(i);
    }
    if (!keepRoad.size && !keepBuilding.size) break;

    const roadMesh = new MeshData(), buildingMesh = new MeshData();
    roads.forEach((r, i) => {
      if (!keepRoad.has(i)) return;
      for (const [a, b] of r.segs) {
        // Extend each piece by half its width so corners close, without leaving the slab.
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l, e = r.width / 2;
        const inner = cropRadiusM - e;
        const clampH = (v: number) => Math.max(-inner, Math.min(inner, v));
        const a2: XY = [clampH(a[0] - ux * e), clampH(a[1] - uy * e)], b2: XY = [clampH(b[0] + ux * e), clampH(b[1] + uy * e)];
        ribbon(roadMesh, [a2, b2], r.width, Z_ROAD, ROAD);
      }
    });
    buildings.forEach((b, i) => keepBuilding.has(i) && prism(buildingMesh, b.ring, b.h, BUILDING));

    const out = writeGlb(
      [
        planParts[0],
        { name: "context_roads", mesh: roadMesh, extras: { roads: keepRoad.size } },
        { name: "context_buildings", mesh: buildingMesh, extras: { buildings: keepBuilding.size, heights: "approximate" } },
        planParts[1],
        planParts[2],
      ],
      glbOpts,
    );
    if (out.glb.byteLength <= maxBytes && out.triangles <= maxTris) {
      result = out; usedBuildings = keepBuilding.size; usedRoads = keepRoad.size;
      break;
    }
    allowBytes = Math.floor(allowBytes * 0.85);
    allowTris = Math.floor(allowTris * 0.85);
  }

  const r3 = (v: number) => Number(v.toFixed(3));
  const has = Number.isFinite(result.min[0]);
  return {
    glb: result.glb,
    summary: scene.summary,
    stats: {
      triangles: result.triangles,
      bytes: result.glb.byteLength,
      widthM: 2 * half,
      depthM: 2 * half,
      cropRadiusM,
      objects: scene.instances.length,
      scale,
      tableWidthM: has ? r3(result.max[0] - result.min[0]) : 0,
      tableDepthM: has ? r3(result.max[2] - result.min[2]) : 0,
      tableHeightM: has ? r3(result.max[1] - result.min[1]) : 0,
      surfaces: scene.surfaces.length,
      planned: scene.outlines.length,
      buildings: { included: usedBuildings, available: buildings.length },
      roads: { included: usedRoads, available: roads.length },
      materials: result.materials,
      simplified: usedBuildings < buildings.length || usedRoads < roads.length,
      centre: [Number(centre[0].toFixed(6)), Number(centre[1].toFixed(6))],
    },
  };
}
