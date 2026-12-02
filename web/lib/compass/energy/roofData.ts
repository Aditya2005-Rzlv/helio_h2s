// Server-side: the largest roofs of an area, from its mapped building footprints.
import { readAreaFile } from "../data";
import { ringAreaM2, roofSolar, SOLAR, type Roof } from "./solarSizing";
import hdb from "@/data/sg/hdb_blocks.json";

const HDB_POINTS = (hdb as unknown as { points: [number, number][] }).points;
const inRing = (p: [number, number], ring: [number, number][]) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

const cache = new Map<string, Roof[]>();

/** The area's largest roofs, biggest first. Empty when the area has no building file. */
export async function areaRoofs(areaId: string, limit = 12): Promise<Roof[]> {
  const hit = cache.get(areaId);
  if (hit) return hit.slice(0, limit);
  let roofs: Roof[] = [];
  try {
    const vector = JSON.parse(await readAreaFile(areaId, "vector")) as { buildings?: { polygon: [number, number][]; name?: string }[] };
    roofs = (vector.buildings ?? [])
      .map((b) => {
        const ring = b.polygon ?? [];
        const areaM2 = ringAreaM2(ring);
        const lng = ring.reduce((s, p) => s + p[0], 0) / (ring.length || 1);
        const lat = ring.reduce((s, p) => s + p[1], 0) / (ring.length || 1);
        return { lng, lat, areaM2, name: b.name, ring };
      })
      .filter((r) => r.areaM2 >= SOLAR.minRoofM2)
      .map(({ ring, ...r }) => {
        const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const publicHousing = HDB_POINTS.some((p) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1 && inRing(p, ring));
        return { ...r, kind: publicHousing ? ("public_housing" as const) : ("other" as const) };
      })
      // Largest installation first, which is not always the largest roof.
      .sort((a, b) => roofSolar(b.areaM2, b.kind).kwp - roofSolar(a.areaM2, a.kind).kwp);
  } catch {
    roofs = [];
  }
  cache.set(areaId, roofs);
  return roofs.slice(0, limit);
}
