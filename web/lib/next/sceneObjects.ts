// Turns the plan (generic WorldModifiers) into things you can see: placed 3D objects, painted
// ground surfaces and "planned" outlines — for a given year. Pure and deterministic: the same
// plan and year always give the same scene, in the app, in the tour and in the AR export.
//
// What appears is read from each modifier's EFFECTS (plus its optional kind), so a plan made
// before this feature shows up too.

import type { WorldModifier } from "@/lib/compass/world/types";
import { rampFor } from "@/lib/compass/flow/scenario";
import { componentsOf, kindOf, KIND_META, type ModifierKind } from "./kinds";
import type { MeshKey } from "./objectMeshes";
import { geometryCentre, lineLengthM, pointAlong, offset, ringAreaM2, pointInRing, toXY, toLngLat, headingDeg, distM, type LngLat } from "./geo";

type RGBA = [number, number, number, number];

export interface SceneInstance {
  mesh: MeshKey;
  modId: string;
  pos: LngLat;
  /** Metres above ground. */
  z: number;
  /** Degrees clockwise from north. */
  heading: number;
  scale: [number, number, number];
}

export interface SceneSurface {
  modId: string;
  type: "strip" | "area";
  path?: LngLat[];
  polygon?: LngLat[];
  widthM?: number;
  color: RGBA;
}

export interface SceneOutline {
  modId: string;
  path: LngLat[];
  color: RGBA;
  label: string;
}

export interface Scene {
  instances: SceneInstance[];
  surfaces: SceneSurface[];
  /** Changes not built yet in this year: a dashed footprint only. */
  outlines: SceneOutline[];
  /** Per change: what was drawn (for the legend and for tests). */
  summary: { modId: string; kind: ModifierKind; label: string; built: boolean; objects: number }[];
}

export interface SceneOptions {
  year: number;
  /** Colour-blind-safe palette for surfaces. */
  colourBlind?: boolean;
  /** Upper bound on objects per change (keeps big zones fast). */
  maxPerChange?: number;
}

// Deterministic 0..1 hash so trees get a stable, natural-looking size variation.
function hash(i: number, salt: number): number {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
}
const saltOf = (id: string) => [...id].reduce((s, ch) => (s * 31 + ch.charCodeAt(0)) % 9973, 7);

const SURFACE: Record<string, [number, number, number]> = {
  cycle: [34, 160, 94],
  walk: [203, 190, 160],
  bus: [200, 62, 52],
  restrict: [148, 163, 184],
  green: [74, 160, 90],
  solar: [37, 78, 140],
  pricing: [168, 85, 247],
};
const SURFACE_CB: Record<string, [number, number, number]> = {
  cycle: [0, 158, 115],
  walk: [230, 159, 0],
  bus: [213, 94, 0],
  restrict: [204, 121, 167],
  green: [0, 158, 115],
  solar: [0, 114, 178],
  pricing: [204, 121, 167],
};

/** Young trees start at about 45% of mature size and grow with the adoption ramp. */
export const treeGrowth = (ramp: number) => 0.45 + 0.55 * ramp;

function ringOf(m: WorldModifier): LngLat[] {
  const r = m.geometry.type === "Polygon" ? m.geometry.coordinates[0] ?? [] : [];
  return r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r;
}

/** Evenly spaced points inside a ring, at least `spacing` metres apart, capped at `max`. */
function gridInside(ring: LngLat[], spacing: number, max: number): LngLat[] {
  if (ring.length < 3) return [];
  const o = ring[0];
  const xy = ring.map((p) => toXY(p, o));
  const minX = Math.min(...xy.map((q) => q[0])), maxX = Math.max(...xy.map((q) => q[0]));
  const minY = Math.min(...xy.map((q) => q[1])), maxY = Math.max(...xy.map((q) => q[1]));
  const area = ringAreaM2(ring);
  const s = Math.max(spacing, Math.sqrt(area / Math.max(1, max)));
  const out: LngLat[] = [];
  let row = 0;
  for (let y = minY + s / 2; y < maxY; y += s, row++)
    for (let x = minX + s / 2 + (row % 2 ? s / 2 : 0); x < maxX; x += s) {
      const p = toLngLat([x, y], o);
      if (pointInRing(p, ring)) out.push(p);
      if (out.length >= max) return out;
    }
  return out;
}

export function buildScene(modifiers: WorldModifier[], opts: SceneOptions): Scene {
  const scene: Scene = { instances: [], surfaces: [], outlines: [], summary: [] };
  const cap = opts.maxPerChange ?? 260;
  const pal = opts.colourBlind ? SURFACE_CB : SURFACE;

  for (const m of modifiers) {
    const kind = kindOf(m);
    const meta = KIND_META[kind];
    const comps = componentsOf(m);
    const ramp = rampFor(opts.year, m.metadata.builtYear);
    const built = opts.year >= m.metadata.builtYear;
    const salt = saltOf(m.id);
    const before = scene.instances.length;
    const tint = opts.colourBlind ? meta.cbColor : meta.color;

    if (!built) {
      const g = m.geometry;
      const path: LngLat[] =
        g.type === "Point"
          ? Array.from({ length: 17 }, (_, i) => offset(g.coordinates, (i / 16) * 360, 18))
          : g.type === "LineString"
            ? g.coordinates
            : [...ringOf(m), ringOf(m)[0]];
      scene.outlines.push({ modId: m.id, path, color: [...tint, 200] as RGBA, label: `${m.label} · planned ${m.metadata.builtYear}` });
      scene.summary.push({ modId: m.id, kind, label: m.label, built: false, objects: 0 });
      continue;
    }

    const add = (mesh: MeshKey, pos: LngLat, heading = 0, scale: [number, number, number] = [1, 1, 1], z = 0) => {
      if (scene.instances.length - before < cap) scene.instances.push({ mesh, modId: m.id, pos, z, heading, scale });
    };
    const tree = (pos: LngLat, i: number) => {
      const s = treeGrowth(ramp) * (0.82 + 0.36 * hash(i, salt));
      add("tree", pos, hash(i, salt + 1) * 360, [s, s, s]);
    };
    const has = (c: (typeof comps)[number]) => comps.includes(c);
    const g = m.geometry;

    if (g.type === "LineString") {
      const line = g.coordinates;
      const len = lineLengthM(line);
      const elevated = has("bridge");
      // Ground surface: one strip per function, widest first.
      if (!elevated) {
        // A new road: its carriageway at the assumed two-lane width (lib/next/feasibility.ts, ASSUMED.newRoadWidthM).
        if (kind === "new_road") scene.surfaces.push({ modId: m.id, type: "strip", path: line, widthM: 7, color: [...tint, 235] as RGBA });
        if (has("restrict")) scene.surfaces.push({ modId: m.id, type: "strip", path: line, widthM: 9, color: [...(has("shade") ? pal.green : pal.restrict), 150] as RGBA });
        if (has("bus")) scene.surfaces.push({ modId: m.id, type: "strip", path: line, widthM: 3.5, color: [...pal.bus, 215] as RGBA });
        if (has("walk")) scene.surfaces.push({ modId: m.id, type: "strip", path: line, widthM: has("cycle") ? 5 : 2.8, color: [...pal.walk, 215] as RGBA });
        if (has("cycle")) scene.surfaces.push({ modId: m.id, type: "strip", path: line, widthM: 2.4, color: [...pal.cycle, 235] as RGBA });
      }
      // Modules along the line (6 m each).
      const moduleMesh: MeshKey | null = elevated ? "bridge" : has("solar") ? "solarCanopy" : has("rain") ? "canopy" : null;
      if (moduleMesh) {
        const n = Math.max(1, Math.min(cap, Math.round(len / 6)));
        const stretch = len / (n * 6);
        for (let i = 0; i < n; i++) {
          const at = pointAlong(line, (i + 0.5) * (len / n));
          add(moduleMesh, at.pos, at.heading, [1, stretch, 1]);
        }
        if (elevated && has("rain")) {
          for (let i = 0; i < n; i++) {
            const at = pointAlong(line, (i + 0.5) * (len / n));
            add("canopy", at.pos, at.heading, [1, stretch, 0.9], 5.55);
          }
        }
      }
      if (has("shade") && !elevated) {
        const side = moduleMesh ? 5.5 : has("restrict") ? 3.2 : 3.6;
        const step = Math.max(11, (len * 2) / Math.max(1, cap - (scene.instances.length - before)));
        let i = 0;
        for (let d = step / 2; d < len; d += step, i++) {
          const at = pointAlong(line, d);
          tree(offset(at.pos, at.heading + 90, side), i * 2);
          tree(offset(at.pos, at.heading - 90, side), i * 2 + 1);
        }
      }
      if (has("restrict")) {
        for (const d of [0, len]) {
          const at = pointAlong(line, d);
          for (const s of [-3, 0, 3]) add("planter", offset(at.pos, at.heading + 90, s), at.heading);
        }
      }
      if (has("bus") || kind === "bus_stop") {
        const a = pointAlong(line, Math.min(len, 12)), b = pointAlong(line, Math.max(0, len - 12));
        add("busShelter", offset(a.pos, a.heading + 90, 4.5), a.heading);
        if (len > 80) add("busShelter", offset(b.pos, b.heading - 90, 4.5), b.heading + 180);
      }
      if (has("ev")) {
        const at = pointAlong(line, len / 2);
        for (let i = 0; i < 4; i++) add("charger", offset(offset(at.pos, at.heading + 90, 7), at.heading, (i - 1.5) * 2.7), at.heading + 90);
      }
      if (has("battery")) {
        const at = pointAlong(line, len / 2);
        add("battery", offset(at.pos, at.heading - 90, 7), at.heading);
      }
      if (has("pricing")) for (const d of [0, len]) add("gantry", pointAlong(line, d).pos, pointAlong(line, d).heading);
      if (has("rail")) add("station", pointAlong(line, len / 2).pos, pointAlong(line, len / 2).heading);
      if (scene.instances.length === before && !scene.surfaces.some((s) => s.modId === m.id)) {
        scene.surfaces.push({ modId: m.id, type: "strip", path: line, widthM: 4, color: [...tint, 220] as RGBA });
      }
    } else if (g.type === "Polygon") {
      const ring = ringOf(m);
      const centre = geometryCentre(g);
      const fill: [number, number, number] | null = has("pricing") ? pal.pricing : has("shade") ? pal.green : has("restrict") ? pal.restrict : has("solar") ? pal.solar : has("cycle") ? pal.cycle : has("walk") ? pal.walk : null;
      scene.surfaces.push({ modId: m.id, type: "area", polygon: ring, color: [...(fill ?? tint), has("pricing") ? 60 : 110] as RGBA });
      if (has("solar")) {
        const pts = gridInside(ring, 5.2, has("shade") ? cap / 2 : cap);
        const heading = ring.length > 1 ? headingDeg(ring[0], ring[1]) : 0;
        pts.forEach((p) => add("panelRow", p, heading));
      }
      if (has("shade")) gridInside(ring, has("solar") ? 26 : 13, Math.max(0, cap - (scene.instances.length - before) - 12)).forEach((p, i) => tree(p, i));
      if (has("restrict") || has("pricing")) {
        // Mark the entrances: one object at the middle of each of the longest edges (up to 4).
        const edges = ring.map((p, i) => ({ a: p, b: ring[(i + 1) % ring.length] })).sort((x, y) => distM(y.a, y.b) - distM(x.a, x.b)).slice(0, 4);
        for (const e of edges) {
          const mid: LngLat = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2];
          add(has("pricing") ? "gantry" : "planter", mid, headingDeg(e.a, e.b) + 90);
        }
      }
      if (has("ev")) for (let i = 0; i < 6; i++) add("charger", offset(centre, 90, (i - 2.5) * 2.7), 0);
      if (has("battery")) add("battery", offset(centre, 0, 9), 90);
      if (has("bus")) add("busShelter", offset(centre, 180, 9), 90);
      if (has("rain") && !has("solar")) gridInside(ring, 9, 40).forEach((p) => add("canopy", p, 0));
      if (has("rail")) add("station", centre, 0);
      // A fare change builds nothing: one marker at the middle of the area shows where it applies.
      if (has("fares")) add("marker", centre, 0);
      if (kind === "rooftop_farm") {
        // 10 × 12 m farm modules on a 13 m grid; a roof too small for one gets a single scaled-down module.
        const heading = ring.length > 1 ? headingDeg(ring[0], ring[1]) : 0;
        const pts = gridInside(ring, 13, cap);
        if (pts.length > 1) pts.forEach((p) => add("farmPlot", p, heading));
        else {
          const s = Math.max(0.25, Math.min(1, Math.sqrt(ringAreaM2(ring)) / 13));
          add("farmPlot", centre, heading, [s, s, s]);
        }
      }
    } else {
      const c = g.coordinates;
      let placed = false;
      const ring2 = (n: number, r: number, f: (p: LngLat, i: number, heading: number) => void) => {
        for (let i = 0; i < n; i++) f(offset(c, (i / n) * 360, r), i, (i / n) * 360);
      };
      if (kind === "mrt_station" || has("rail")) { add("station", c, 20); placed = true; }
      else if (kind === "mobility_hub") { add("hub", c, 0); placed = true; }
      else if (kind === "bus_stop") { add("busShelter", c, 0); placed = true; }
      else if (kind === "rooftop_farm") { add("farmPlot", c, 0); placed = true; }
      else {
        if (has("solar")) { for (const dy of [-6, 0, 6]) add("solarCanopy", offset(c, 0, dy), 0); placed = true; }
        if (has("ev")) {
          const n = Math.max(2, Math.min(8, Math.round((m.effects.chargingCapacityKWDelta ?? 88) / 22)));
          for (let i = 0; i < n; i++) add("charger", offset(offset(c, 90, (i - (n - 1) / 2) * 2.7), 180, has("solar") ? 14 : 0), 0);
          placed = true;
        }
        if (has("battery")) { add("battery", offset(c, 270, has("solar") || has("ev") ? 14 : 0), 0); placed = true; }
        if (has("bus")) { add("busShelter", offset(c, 90, placed ? 16 : 0), 0); placed = true; }
        if (has("rain") && !has("solar")) { for (const dy of [-6, 0, 6]) add("canopy", offset(c, 0, dy), 0); placed = true; }
        if (has("shade")) { ring2(7, placed ? 20 : 9, (p, i) => tree(p, i)); if (!placed) tree(c, 99); placed = true; }
        if (has("restrict")) { ring2(6, 12, (p, _i, h) => add("planter", p, h)); placed = true; }
        if (has("pricing")) { add("gantry", c, 0); placed = true; }
        if (has("cycle") || has("walk") || has("bridge")) {
          scene.surfaces.push({ modId: m.id, type: "area", polygon: Array.from({ length: 20 }, (_, i) => offset(c, (i / 20) * 360, 14)), color: [...(has("cycle") ? pal.cycle : pal.walk), 170] as RGBA });
          if (!placed) add(has("bridge") ? "bridge" : "marker", c, 0);
          placed = true;
        }
      }
      if (!placed) add("marker", c, 0);
    }

    scene.summary.push({ modId: m.id, kind, label: m.label, built: true, objects: scene.instances.length - before });
  }
  return scene;
}
