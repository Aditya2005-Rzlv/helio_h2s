// Plan versus reality: the maths and the share shape behind the phone page that draws a plan's
// changes over the live camera view at the site.
//
// Everything here is pure and safe to bundle for the browser: no file access, no network.
//   - distance and bearing between two positions, and where a bearing falls across the screen
//   - the compass heading of the phone's rear camera from its orientation angles
//   - what a share contains (one point per change, nothing about cost or effects)
//   - strict validation of a share request

import type { ModifierGeometry, WorldModifier } from "@/lib/compass/world/types";
import { geometryCentre, type LngLat } from "./geo";
import { kindLabel } from "./kinds";

export type { LngLat } from "./geo";

// ---- constants -------------------------------------------------------------------------------

/** Mean Earth radius in metres (IUGG). */
export const EARTH_RADIUS_M = 6_371_008.8;

/**
 * ASSUMED. How many degrees the camera picture spans from its left edge to its right edge with
 * the phone held upright. A browser does not report this, and it differs by phone, by lens and
 * by how the video is cropped to the screen. 55 is a round middle value for a main rear camera
 * in portrait; it has not been measured on any device. A wrong value moves markers towards or
 * away from the centre of the picture; it does not change which side they are on.
 */
export const ASSUMED_HORIZONTAL_FOV_DEG = 55;

export const PLAN_REALITY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const PLAN_REALITY_MAX_CHANGES = 40;
export const PLAN_REALITY_MAX_BODY_BYTES = 64_000;
const MAX_LABEL = 120;
const MAX_KIND = 60;
/** A change further than this from the area's centre is refused: it is not part of this area's plan. */
const MAX_FROM_AREA_M = 30_000;

// ---- distance and bearing --------------------------------------------------------------------

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Any angle as 0 ≤ degrees < 360. */
export const normDeg = (d: number) => ((d % 360) + 360) % 360;

/** The signed turn from `from` to `to` in degrees: negative is left (anticlockwise), -180 < turn ≤ 180. */
export function turnDeg(from: number, to: number): number {
  const d = normDeg(to - from);
  return d > 180 ? d - 360 : d;
}

/** Great-circle distance in metres between two [lng, lat] positions (haversine). */
export function haversineM(a: LngLat, b: LngLat): number {
  const dLat = rad(b[1] - a[1]), dLng = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial great-circle bearing from a to b, degrees clockwise from true north, 0 ≤ bearing < 360. */
export function initialBearingDeg(a: LngLat, b: LngLat): number {
  const la = rad(a[1]), lb = rad(b[1]), dLng = rad(b[0] - a[0]);
  const y = Math.sin(dLng) * Math.cos(lb);
  const x = Math.cos(la) * Math.sin(lb) - Math.sin(la) * Math.cos(lb) * Math.cos(dLng);
  return normDeg(deg(Math.atan2(y, x)));
}

export interface ScreenPlace {
  /** 0 is the left edge of the picture, 1 the right edge. Null when the bearing is outside the picture. */
  x: number | null;
  /** Which way to turn to face it. "ahead" when it is inside the picture. */
  side: "left" | "ahead" | "right";
  /** Signed turn from the heading to the bearing, degrees; negative is left. */
  turn: number;
}

/**
 * Where a bearing falls across a camera picture, for a camera pointing along `headingDeg` whose
 * picture spans `fovDeg` from edge to edge. Uses the pinhole relation (position grows with the
 * tangent of the angle), so a bearing half the field of view off centre lands exactly on the edge.
 */
export function bearingToScreenX(bearingDeg: number, headingDeg: number, fovDeg: number = ASSUMED_HORIZONTAL_FOV_DEG): ScreenPlace {
  const turn = turnDeg(headingDeg, bearingDeg);
  const half = Math.min(89, Math.max(1, fovDeg / 2));
  if (Math.abs(turn) > half) return { x: null, side: turn < 0 ? "left" : "right", turn };
  return { x: 0.5 + Math.tan(rad(turn)) / (2 * Math.tan(rad(half))), side: "ahead", turn };
}

const COMPASS_WORDS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"] as const;
export type CompassWord = (typeof COMPASS_WORDS)[number];

/** The nearest of the eight compass directions, in words. */
export const compassWord = (bearingDeg: number): CompassWord => COMPASS_WORDS[Math.round(normDeg(bearingDeg) / 45) % 8];

/** Which way a change lies from where the person is facing, in words. */
export function facingWord(turn: number): "ahead" | "to your right" | "behind you" | "to your left" {
  const a = Math.abs(turn);
  if (a <= 30) return "ahead";
  if (a >= 150) return "behind you";
  return turn > 0 ? "to your right" : "to your left";
}

/** A distance as people say it. Rounded to 5 m because the position it comes from is no better than that. */
export function distanceWords(m: number): string {
  if (!Number.isFinite(m) || m < 0) return "";
  if (m < 10) return "under 10 m";
  if (m < 1000) return `about ${Math.round(m / 5) * 5} m`;
  return `about ${(m / 1000).toFixed(1)} km`;
}

// ---- compass heading from the phone's orientation --------------------------------------------

/**
 * The compass heading of the direction the rear camera points, from the orientation angles of a
 * `deviceorientationabsolute` event (alpha, beta, gamma in degrees, alpha measured from north).
 * This is the worked example in the W3C Device Orientation specification for a vector pointing
 * out of the back of the screen. Null when the phone lies flat, because the camera then points
 * at the ground or the sky and has no compass direction.
 */
export function cameraHeadingDeg(alpha: number, beta: number, gamma: number): number | null {
  if (![alpha, beta, gamma].every(Number.isFinite)) return null;
  const x = rad(beta), y = rad(gamma), z = rad(alpha);
  const vx = -Math.cos(z) * Math.sin(y) - Math.sin(z) * Math.sin(x) * Math.cos(y);
  const vy = -Math.sin(z) * Math.sin(y) + Math.cos(z) * Math.sin(x) * Math.cos(y);
  // Below this the camera is within about 20° of straight down or straight up.
  if (Math.hypot(vx, vy) < 0.35) return null;
  return normDeg(deg(Math.atan2(vx, vy)));
}

/** Move a heading part of the way towards a new reading, the short way round the circle. `weight` 1 jumps straight to it. */
export function smoothHeading(previous: number | null, next: number, weight: number): number {
  if (previous == null) return normDeg(next);
  return normDeg(previous + turnDeg(previous, next) * Math.min(1, Math.max(0, weight)));
}

// ---- the share -------------------------------------------------------------------------------

/** One planned change as the phone page needs it. No cost, no effects, no outline. */
export interface PlanRealityChange {
  id: string;
  label: string;
  /** Plain name of the kind of change, e.g. "Covered walkway". */
  kind: string;
  /** The year the plan says it is built. */
  builtYear: number;
  /** One representative point: the point itself, the middle of a line, or the centre of a zone. */
  point: LngLat;
  /** Id of a site photo check already ordered for this change (opens /check/<id>), when there is one. */
  checkId?: string;
}

export interface PlanRealityInput {
  areaId: string;
  areaName: string;
  changes: PlanRealityChange[];
}

export interface PlanRealityShare extends PlanRealityInput {
  id: string;
  /** ISO time. */
  createdAt: string;
  expiresAt: string;
}

/** The point a change is marked at: the point itself, halfway along a line, or the centre of a zone's corners. */
export const representativePoint = (g: ModifierGeometry): LngLat => {
  const p = geometryCentre(g);
  return [p[0], p[1]];
};

/** Reduce a plan to what is shared. `checks` maps a change id to the id of a site photo check ordered for it. */
export function shareChangesFrom(modifiers: WorldModifier[], checks: Record<string, string> = {}): PlanRealityChange[] {
  return modifiers.map((m) => {
    const checkId = Object.prototype.hasOwnProperty.call(checks, m.id) ? checks[m.id] : undefined;
    return { id: m.id, label: m.label, kind: kindLabel(m), builtYear: m.metadata.builtYear, point: representativePoint(m.geometry), ...(checkId ? { checkId } : {}) };
  });
}

export interface NearbyChange extends PlanRealityChange {
  distanceM: number;
  /** Compass bearing from the person to the change, degrees clockwise from north. */
  bearingDeg: number;
}

/** Every change with its distance and bearing from `here`, nearest first. */
export function nearestFirst(changes: PlanRealityChange[], here: LngLat): NearbyChange[] {
  return changes
    .map((c) => ({ ...c, distanceM: haversineM(here, c.point), bearingDeg: initialBearingDeg(here, c.point) }))
    .sort((a, b) => a.distanceM - b.distanceM);
}

// ---- validation ------------------------------------------------------------------------------

export type PlanRealityValidation = { ok: true; value: { areaId: string; changes: PlanRealityChange[] } } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const SHARE_ID_RE = /^[a-f0-9]{24}$/;
const CHECK_ID_RE = /^[a-f0-9]{20,40}$/;

export const isShareId = (id: unknown): id is string => typeof id === "string" && SHARE_ID_RE.test(id);

/** Text as it will be shown: control characters removed, spaces collapsed, cut to `max` characters. */
function cleanText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Check a share request: { areaId, changes: [{ id, label, kind, builtYear, point, checkId? }] }.
 * `centre` is the centre of the named area; every point must be a real coordinate within 30 km
 * of it. Returns only the fields a share holds, so nothing else in the body is ever stored.
 */
export function validatePlanRealityRequest(body: unknown, centre: LngLat): PlanRealityValidation {
  if (!isObj(body)) return { ok: false, error: "Send a JSON object: { areaId, changes }." };
  const { areaId, changes } = body;
  if (typeof areaId !== "string" || !/^[a-z0-9_]{1,64}$/.test(areaId)) return { ok: false, error: "Unknown area." };
  if (!Array.isArray(changes)) return { ok: false, error: "changes must be a list." };
  if (changes.length === 0) return { ok: false, error: "The plan has no changes to share yet." };
  if (changes.length > PLAN_REALITY_MAX_CHANGES) return { ok: false, error: `A link shows at most ${PLAN_REALITY_MAX_CHANGES} changes; this plan has ${changes.length}.` };

  const seen = new Set<string>();
  const clean: PlanRealityChange[] = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const n = i + 1;
    if (!isObj(c)) return { ok: false, error: `Change ${n} is not an object.` };
    const p = c.point;
    if (!Array.isArray(p) || p.length !== 2 || !fin(p[0]) || !fin(p[1]) || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90) return { ok: false, error: `Change ${n} has no valid position.` };
    const point: LngLat = [Number(p[0].toFixed(6)), Number(p[1].toFixed(6))];
    if (haversineM(point, centre) > MAX_FROM_AREA_M) return { ok: false, error: `Change ${n} is not in this area.` };
    if (!fin(c.builtYear) || !Number.isInteger(c.builtYear) || c.builtYear < 1900 || c.builtYear > 2200) return { ok: false, error: `Change ${n} needs a planned year between 1900 and 2200.` };
    let id = typeof c.id === "string" && /^[\w.:-]{1,100}$/.test(c.id) ? c.id : `change_${n}`;
    if (seen.has(id)) id = `${id}_${n}`;
    seen.add(id);
    if (c.checkId !== undefined && !(typeof c.checkId === "string" && CHECK_ID_RE.test(c.checkId))) return { ok: false, error: `Change ${n} has a site check id that is not valid.` };
    clean.push({
      id,
      label: cleanText(c.label, MAX_LABEL) || `Change ${n}`,
      kind: cleanText(c.kind, MAX_KIND),
      builtYear: c.builtYear,
      point,
      ...(typeof c.checkId === "string" ? { checkId: c.checkId } : {}),
    });
  }
  return { ok: true, value: { areaId, changes: clean } };
}
