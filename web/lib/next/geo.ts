// Local metric helpers for drawn geometry ([lng, lat] ↔ metres east/north of an origin).
// Planar approximation: under 0.1% error across a planning area at Singapore's latitude.

import type { ModifierGeometry } from "@/lib/compass/world/types";

export type LngLat = [number, number];
export type XY = [number, number];

const M_PER_DEG_LAT = 111_320;
export const mPerDegLng = (lat: number) => M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

export const toXY = (p: LngLat, o: LngLat): XY => [(p[0] - o[0]) * mPerDegLng(o[1]), (p[1] - o[1]) * M_PER_DEG_LAT];
export const toLngLat = (q: XY, o: LngLat): LngLat => [o[0] + q[0] / mPerDegLng(o[1]), o[1] + q[1] / M_PER_DEG_LAT];

export const distM = (a: LngLat, b: LngLat) => {
  const q = toXY(b, a);
  return Math.hypot(q[0], q[1]);
};

/** Heading from a to b in degrees clockwise from north. */
export const headingDeg = (a: LngLat, b: LngLat) => {
  const q = toXY(b, a);
  return (Math.atan2(q[0], q[1]) * 180) / Math.PI;
};

export const lineLengthM = (line: LngLat[]) => {
  let s = 0;
  for (let i = 1; i < line.length; i++) s += distM(line[i - 1], line[i]);
  return s;
};

export const ringAreaM2 = (ring: LngLat[]) => {
  if (ring.length < 3) return 0;
  const o = ring[0];
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = toXY(ring[i], o), q = toXY(ring[(i + 1) % ring.length], o);
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
};

export const centroid = (pts: LngLat[]): LngLat => {
  const n = Math.max(1, pts.length);
  return [pts.reduce((s, p) => s + p[0], 0) / n, pts.reduce((s, p) => s + p[1], 0) / n];
};

export function geometryCentre(g: ModifierGeometry): LngLat {
  if (g.type === "Point") return g.coordinates;
  if (g.type === "LineString") return pointAlong(g.coordinates, lineLengthM(g.coordinates) / 2).pos;
  const ring = g.coordinates[0] ?? [];
  return centroid(ring.slice(0, Math.max(1, ring.length - 1)));
}

export function geometryPoints(g: ModifierGeometry): LngLat[] {
  return g.type === "Point" ? [g.coordinates] : g.type === "LineString" ? g.coordinates : g.coordinates[0] ?? [];
}

/** Position and heading at `d` metres along a polyline. */
export function pointAlong(line: LngLat[], d: number): { pos: LngLat; heading: number } {
  if (line.length === 1) return { pos: line[0], heading: 0 };
  let left = Math.max(0, d);
  for (let i = 1; i < line.length; i++) {
    const seg = distM(line[i - 1], line[i]);
    if (left <= seg || i === line.length - 1) {
      const t = seg === 0 ? 0 : Math.min(1, left / seg);
      return {
        pos: [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t],
        heading: headingDeg(line[i - 1], line[i]),
      };
    }
    left -= seg;
  }
  return { pos: line[line.length - 1], heading: 0 };
}

/** Move a point `m` metres along a heading (degrees clockwise from north). */
export function offset(p: LngLat, heading: number, m: number): LngLat {
  const t = (heading * Math.PI) / 180;
  return toLngLat([Math.sin(t) * m, Math.cos(t) * m], p);
}

export function pointInRing(p: LngLat, ring: LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export interface Measure {
  /** Point: 0. Line: its length. Zone: its perimeter. */
  lengthM: number;
  areaM2: number;
  text: string;
}

const fmtLen = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);
const fmtArea = (a: number) => (a >= 10_000 ? `${(a / 10_000).toFixed(2)} ha` : `${Math.round(a).toLocaleString("en-SG")} m²`);

/** Real-world size of a drawn geometry, computed from its coordinates. */
export function measure(g: ModifierGeometry): Measure {
  if (g.type === "Point") return { lengthM: 0, areaM2: 0, text: "single site" };
  if (g.type === "LineString") {
    const l = lineLengthM(g.coordinates);
    return { lengthM: l, areaM2: 0, text: fmtLen(l) };
  }
  const ring = g.coordinates[0] ?? [];
  const a = ringAreaM2(ring), l = lineLengthM(ring);
  return { lengthM: l, areaM2: a, text: `${fmtArea(a)} · ${fmtLen(l)} around` };
}

/** Same for a draft still being drawn (open list of clicked points). */
export function measureDraft(pts: LngLat[], mode: "line" | "polygon"): Measure | null {
  if (pts.length < 2) return null;
  if (mode === "line" || pts.length < 3) return measure({ type: "LineString", coordinates: pts });
  return measure({ type: "Polygon", coordinates: [[...pts, pts[0]]] });
}

/** Shift a geometry by metres east / north. */
export function translate(g: ModifierGeometry, eastM: number, northM: number): ModifierGeometry {
  const mv = (p: LngLat): LngLat => [p[0] + eastM / mPerDegLng(p[1]), p[1] + northM / M_PER_DEG_LAT];
  if (g.type === "Point") return { type: "Point", coordinates: mv(g.coordinates) };
  if (g.type === "LineString") return { type: "LineString", coordinates: g.coordinates.map(mv) };
  return { type: "Polygon", coordinates: g.coordinates.map((r) => r.map(mv)) };
}

/** Move a geometry so its centre sits on `to`. */
export function moveTo(g: ModifierGeometry, to: LngLat): ModifierGeometry {
  const c = geometryCentre(g);
  const d = toXY(to, c);
  return translate(g, d[0], d[1]);
}

/** Scale a line or zone about its centre (factor 2 = twice as long / twice the side length). */
export function scaleGeometry(g: ModifierGeometry, factor: number): ModifierGeometry {
  if (g.type === "Point") return g;
  const c = geometryCentre(g);
  const sc = (p: LngLat): LngLat => {
    const q = toXY(p, c);
    return toLngLat([q[0] * factor, q[1] * factor], c);
  };
  if (g.type === "LineString") return { type: "LineString", coordinates: g.coordinates.map(sc) };
  return { type: "Polygon", coordinates: g.coordinates.map((r) => r.map(sc)) };
}

/** A straight line of `lengthM` centred on `c` along a heading. */
export const lineAt = (c: LngLat, lengthM: number, heading = 75): ModifierGeometry => ({
  type: "LineString",
  coordinates: [offset(c, heading + 180, lengthM / 2), offset(c, heading, lengthM / 2)],
});

/** A square zone of side `sideM` centred on `c`. */
export const squareAt = (c: LngLat, sideM: number): ModifierGeometry => {
  const h = sideM / 2;
  const ring = ([[-h, -h], [h, -h], [h, h], [-h, h], [-h, -h]] as XY[]).map((q) => toLngLat(q, c));
  return { type: "Polygon", coordinates: [ring] };
};
