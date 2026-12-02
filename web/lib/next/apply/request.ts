// Application agent: reading a request. Pure.
// The browser sends settings or a drawn shape; the farm is always recomputed here from those, so
// no figure in an answer comes from the browser.

import type { ModifierGeometry } from "@/lib/compass/world/types";
import { CROP_MIXES, FARM_DEFAULTS, FARM_SYSTEMS, farmForGeometry, simulateFarm, type FarmInput, type FarmResult } from "@/lib/food/farm";
import type { TenderApplicant, TenderSite } from "./farmTender";

export interface ApplyRequest {
  farm: FarmResult;
  site: TenderSite;
  applicant: TenderApplicant;
}

const MAX_TEXT = 120;
const MAX_RING_POINTS = 2000;

const text = (x: unknown): string | undefined => {
  if (typeof x !== "string") return undefined;
  const s = x.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  return s || undefined;
};
const num = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const lngLat = (p: unknown): p is [number, number] => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;

function polygon(g: any): ModifierGeometry | null {
  if (!g || g.type !== "Polygon" || !Array.isArray(g.coordinates) || g.coordinates.length < 1 || g.coordinates.length > 20) return null;
  const rings: [number, number][][] = [];
  for (const ring of g.coordinates) {
    if (!Array.isArray(ring) || ring.length < 4 || ring.length > MAX_RING_POINTS || !ring.every(lngLat)) return null;
    rings.push(ring.map((p: number[]) => [p[0], p[1]] as [number, number]));
  }
  return { type: "Polygon", coordinates: rings };
}

/** The farm settings a request may set. Anything else, and anything invalid, is dropped. */
function settings(x: any): Partial<FarmInput> {
  const out: Partial<FarmInput> = {};
  if (!x || typeof x !== "object") return out;
  if (typeof x.system === "string" && x.system in FARM_SYSTEMS) out.system = x.system;
  if (typeof x.cropMix === "string" && x.cropMix in CROP_MIXES) out.cropMix = x.cropMix;
  if (x.climate === "tropical" || x.climate === "temperate") out.climate = x.climate;
  const usable = num(x.usableShare), solar = num(x.solarShare), allowance = num(x.roofAllowanceKgM2), residents = num(x.residents);
  if (usable !== undefined) out.usableShare = Math.min(1, Math.max(0, usable));
  if (solar !== undefined) out.solarShare = Math.min(1, Math.max(0, solar));
  if (allowance !== undefined && allowance > 0) out.roofAllowanceKgM2 = allowance;
  if (residents !== undefined && residents > 0) out.residents = residents;
  return out;
}

/**
 * { geometry, overrides?, site, applicant } for a rooftop farm drawn in the plan, or
 * { farmInput, site, applicant } for a building. Throws an Error with a plain message when the
 * request cannot describe a roof.
 */
export function readApplyRequest(body: any): ApplyRequest {
  if (!body || typeof body !== "object") throw new Error("body must be JSON");
  let farm: FarmResult;
  if (body.geometry !== undefined) {
    const geometry = polygon(body.geometry);
    if (!geometry) throw new Error("geometry must be a polygon of longitude and latitude points");
    farm = farmForGeometry(geometry, settings(body.overrides));
  } else if (body.farmInput && typeof body.farmInput === "object") {
    const roofAreaM2 = num(body.farmInput.roofAreaM2);
    if (roofAreaM2 === undefined || roofAreaM2 <= 0 || roofAreaM2 > 1e7) throw new Error("farmInput.roofAreaM2 must be a roof area in square metres");
    farm = simulateFarm({ usableShare: FARM_DEFAULTS.usableShare, system: FARM_DEFAULTS.system, cropMix: FARM_DEFAULTS.cropMix, solarShare: FARM_DEFAULTS.solarShare, ...settings(body.farmInput), roofAreaM2 });
  } else {
    throw new Error("send a farm's geometry or a farmInput");
  }
  if (!(farm.roofAreaM2 > 0)) throw new Error("the roof has no area");
  return {
    farm,
    site: { name: text(body.site?.name) ?? "Rooftop farm site", address: text(body.site?.address), roofAreaM2: farm.roofAreaM2 },
    applicant: { company: text(body.applicant?.company), contact: text(body.applicant?.contact) },
  };
}
