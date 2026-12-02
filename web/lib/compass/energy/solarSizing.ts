// Size of a solar installation from the area it sits on (data/assumptions/solar.json).
// Pure: no file access. Roof lists are loaded by roofData.ts.

import type { ModifierGeometry } from "../world/types";
import { polylineLengthKm } from "../world/geo";
import cfg from "@/data/assumptions/solar.json";

export const SOLAR = {
  usableRoof: cfg.usable_roof_share.value,
  usableRoofPublicHousing: cfg.usable_roof_share_public_housing.value,
  usableCanopy: cfg.usable_canopy_share.value,
  kwpPerM2: cfg.kwp_per_m2.value,
  yieldKWhPerKwp: cfg.yield_kwh_per_kwp.value,
  canopyWidthM: cfg.canopy_width_m.value,
  minRoofM2: cfg.min_roof_m2.value,
  defaultSiteKWh: cfg.default_site_kwh.value,
} as const;

export interface SolarSize {
  kwp: number;
  kwh: number;
  /** Panel-bearing area before the usable share is applied, m2. */
  areaM2: number;
  basis: "roof" | "drawn area" | "canopy along a line" | "default site";
}

const size = (area: number, usable: number, basis: SolarSize["basis"]): SolarSize => {
  const areaM2 = Number.isFinite(area) && area > 0 ? area : 0;
  const kwp = areaM2 * usable * SOLAR.kwpPerM2;
  return { kwp, kwh: kwp * SOLAR.yieldKWhPerKwp, areaM2, basis };
};

export type RoofKind = "public_housing" | "other";

/** Share of a roof that carries panels, by the kind of building. */
export const roofShare = (kind: RoofKind = "other"): number => (kind === "public_housing" ? SOLAR.usableRoofPublicHousing : SOLAR.usableRoof);

/** Solar on a roof of the given footprint. */
export function roofSolar(footprintM2: number, kind: RoofKind = "other"): SolarSize {
  return size(Math.max(0, footprintM2), roofShare(kind), "roof");
}

/** Area of a ring in m2 (planar approximation, fine at city scale). */
export function ringAreaM2(ring: [number, number][]): number {
  if (ring.length < 3) return 0;
  const lat0 = ring[0][1];
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180), ky = 110_574;
  // Longitude differences are wrapped so a zone that crosses the 180th meridian is not measured the long way round.
  const dx = (lng: number) => ((((lng - ring[0][0]) % 360) + 540) % 360) - 180;
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += dx(ring[j][0]) * kx * ((ring[i][1] - lat0) * ky) - dx(ring[i][0]) * kx * ((ring[j][1] - lat0) * ky);
  }
  return Math.abs(a) / 2;
}

/**
 * Solar drawn by a planner: a zone is sized from its area, a line as a canopy of fixed width along
 * it, and a single point (nothing to measure) as a default site.
 */
export function solarForGeometry(g: ModifierGeometry): SolarSize {
  if (g.type === "Polygon") return size(ringAreaM2(g.coordinates[0] ?? []), SOLAR.usableRoof, "drawn area");
  if (g.type === "LineString") return size(polylineLengthKm(g.coordinates) * 1000 * SOLAR.canopyWidthM, SOLAR.usableCanopy, "canopy along a line");
  return { kwp: SOLAR.defaultSiteKWh / SOLAR.yieldKWhPerKwp, kwh: SOLAR.defaultSiteKWh, areaM2: 0, basis: "default site" };
}

/** A roof the optimiser can propose solar for. */
export interface Roof {
  lng: number;
  lat: number;
  areaM2: number;
  name?: string;
  /** Public housing roofs carry panels on a smaller share of the roof. */
  kind?: RoofKind;
  /** Measured potential (Google Solar API) when the building has one. */
  measuredKWh?: number;
}
