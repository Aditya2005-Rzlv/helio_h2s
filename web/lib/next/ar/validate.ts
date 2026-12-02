// Strict validation of an AR Scan request. Returns clean WorldModifiers (only the fields the
// scene builder reads), so nothing unexpected from the request body reaches the geometry code.

import type { WorldModifier, ModifierGeometry } from "@/lib/compass/world/types";
import { distM, type LngLat } from "../geo";

export const AR_MAX_MODIFIERS = 40;
const MAX_POINTS = 2000;
const MAX_FROM_AREA_M = 30_000;

export type ArRequest = { areaId: string; year: number; modifiers: WorldModifier[] };
export type Validation = { ok: true; value: ArRequest } | { ok: false; error: string };

const NUM_EFFECTS = ["shadeDelta", "rainProtectionDelta", "carTimePenaltyMin", "busWaitDeltaMin", "cycleMaxKmExtension", "solarAnnualKWhDelta", "batteryCapacityKWhDelta", "chargingCapacityKWDelta"] as const;
const MAP_EFFECTS = ["comfortDelta", "safetyDelta", "travelTimeMultiplier", "costMultiplier"] as const;
const MODES = ["car", "bus", "mrt", "walk", "cycle"];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function point(v: unknown, centre: LngLat): LngLat | null {
  if (!Array.isArray(v) || v.length < 2 || !fin(v[0]) || !fin(v[1])) return null;
  if (Math.abs(v[0]) > 180 || Math.abs(v[1]) > 90) return null;
  const p: LngLat = [v[0], v[1]];
  return distM(p, centre) <= MAX_FROM_AREA_M ? p : null;
}

function geometry(g: unknown, centre: LngLat): ModifierGeometry | string {
  if (!isObj(g)) return "geometry is missing";
  const far = "has a point that is not a valid coordinate near this area";
  if (g.type === "Point") {
    const p = point(g.coordinates, centre);
    return p ? { type: "Point", coordinates: p } : far;
  }
  if (g.type === "LineString") {
    if (!Array.isArray(g.coordinates) || g.coordinates.length < 2 || g.coordinates.length > MAX_POINTS) return `needs a line of 2 to ${MAX_POINTS} points`;
    const pts = g.coordinates.map((p) => point(p, centre));
    if (pts.some((p) => !p)) return far;
    return { type: "LineString", coordinates: pts as LngLat[] };
  }
  if (g.type === "Polygon") {
    const ring = Array.isArray(g.coordinates) ? g.coordinates[0] : null;
    if (!Array.isArray(ring) || ring.length < 3 || ring.length > MAX_POINTS) return `needs a zone of 3 to ${MAX_POINTS} points`;
    const pts = ring.map((p) => point(p, centre));
    if (pts.some((p) => !p)) return far;
    const distinct = new Set((pts as LngLat[]).map((p) => p.join(","))).size;
    if (distinct < 3) return "needs a zone with at least 3 different corners";
    return { type: "Polygon", coordinates: [pts as LngLat[]] };
  }
  return "has an unknown geometry type";
}

function effects(e: unknown): WorldModifier["effects"] {
  const out: Record<string, unknown> = {};
  if (!isObj(e)) return out;
  for (const k of NUM_EFFECTS) if (fin(e[k])) out[k] = e[k];
  for (const k of MAP_EFFECTS) {
    const v = e[k];
    if (!isObj(v)) continue;
    const m: Record<string, number> = {};
    for (const mode of MODES) if (fin(v[mode])) m[mode] = v[mode] as number;
    out[k] = m;
  }
  if (Array.isArray(e.allowedModesAdd)) out.allowedModesAdd = e.allowedModesAdd.filter((x) => typeof x === "string" && MODES.includes(x));
  return out as WorldModifier["effects"];
}

/** `centre` is the area's centre: every coordinate must be within 30 km of it. */
export function validateArRequest(body: unknown, centre: LngLat): Validation {
  if (!isObj(body)) return { ok: false, error: "Send a JSON object: { areaId, modifiers, year }." };
  const { areaId, year, modifiers } = body;
  if (typeof areaId !== "string" || !/^[a-z0-9_]{1,64}$/.test(areaId)) return { ok: false, error: "Unknown area." };
  if (!fin(year) || !Number.isInteger(year) || year < 2000 || year > 2100) return { ok: false, error: "Year must be a whole number between 2000 and 2100." };
  if (!Array.isArray(modifiers)) return { ok: false, error: "modifiers must be a list." };
  if (modifiers.length > AR_MAX_MODIFIERS) return { ok: false, error: `AR Scan shows at most ${AR_MAX_MODIFIERS} changes at once; this plan has ${modifiers.length}.` };

  const seen = new Set<string>();
  const clean: WorldModifier[] = [];
  for (let i = 0; i < modifiers.length; i++) {
    const m = modifiers[i];
    if (!isObj(m)) return { ok: false, error: `Change ${i + 1} is not an object.` };
    const g = geometry(m.geometry, centre);
    if (typeof g === "string") return { ok: false, error: `Change ${i + 1} ${g}.` };
    let id = typeof m.id === "string" && /^[\w.:-]{1,100}$/.test(m.id) ? m.id : `change_${i + 1}`;
    if (seen.has(id)) id = `${id}_${i + 1}`;
    seen.add(id);
    const meta = isObj(m.metadata) ? m.metadata : {};
    const built = fin(meta.builtYear) ? Math.round(Math.min(2200, Math.max(1900, meta.builtYear))) : year;
    clean.push({
      id,
      label: (typeof m.label === "string" && m.label.trim() ? m.label.trim() : `Change ${i + 1}`).slice(0, 120),
      geometry: g,
      effects: effects(m.effects),
      economics: { capexUsd: 0, annualOpexUsd: 0, lifetimeYears: 1 },
      metadata: { createdBy: "user", confidence: "speculative", builtYear: built },
      ...(typeof m.kind === "string" && /^[a-z0-9_]{1,40}$/.test(m.kind) ? { kind: m.kind } : {}),
    });
  }
  return { ok: true, value: { areaId, year, modifiers: clean } };
}
