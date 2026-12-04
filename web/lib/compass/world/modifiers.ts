// Generic world-modifier application. The core rule of HELIOS Flow:
// modifiers edit graph attributes; they NEVER carry hardcoded carbon outcomes.

import type { Mode } from "../types";
import type { WorldState, WorldModifier, CorridorEdge, EdgeEnv } from "./types";
import { distKm, pointToPolylineKm, pointInPolygon } from "./geo";
import { accessContext } from "./access";
import wd from "@/data/assumptions/world_defaults.json";

const POINT_RADIUS_KM = (wd.modifier_reach as any).point_radius_km.value as number;
const LINE_BUFFER_KM = (wd.modifier_reach as any).line_buffer_km.value as number;
const ADOPTION_RAMP = (wd.economics as any).adoption_ramp.value as number[];

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** Benefit phase-in: a 10-year logistic adoption S-curve (calibrated proxy).
 *  Behaviour keeps shifting across the whole horizon — habit formation and
 *  network effects accrue over a decade rather than saturating in 4 years. */
export function adoptionRamp(yearsSinceBuilt: number): number {
  if (yearsSinceBuilt < 0) return 0;
  const idx = Math.min(yearsSinceBuilt, ADOPTION_RAMP.length - 1);
  return ADOPTION_RAMP[idx];
}

/** An edge counts as meaningfully affected above this weight. */
const AFFECT_THRESHOLD = 0.05;

/** Corridor endpoints get partial exposure (first/last-mile), midpoints full. */
const ENDPOINT_WEIGHT = 0.6;

/** Samples along a corridor used to measure how much of it a linear/area intervention covers. */
const COVERAGE_SAMPLES = 12;

/**
 * Proximity-weighted targeting: effect strength decays linearly with distance
 * from the drawn geometry (1 at the geometry → 0 at the reach limit). A corridor
 * whose midpoint sits on the drawn corridor feels it fully; one that merely
 * starts nearby feels it partially.
 */
/** Per-corridor proximity samples for one change: one value for a point, several along the corridor for a line or area. */
function edgeSamples(world: WorldState, modifier: WorldModifier): Map<string, number[]> {
  const nodeById = new Map(world.nodes.map((n) => [n.id, n]));
  const out = new Map<string, number[]>();
  const g = modifier.geometry;

  const proximity = (p: [number, number]): number => {
    if (g.type === "Point") {
      return Math.max(0, 1 - distKm(p, g.coordinates) / POINT_RADIUS_KM);
    }
    if (g.type === "LineString") {
      return Math.max(0, 1 - pointToPolylineKm(p, g.coordinates) / LINE_BUFFER_KM);
    }
    const ring = g.coordinates[0] ?? [];
    return ring.length >= 3 && pointInPolygon(p, ring) ? 1 : 0;
  };

  for (const edge of world.edges) {
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    let samples: number[];
    if (g.type === "Point" || !from || !to) {
      // Point interventions (EV hub, bus stop, station-area works) act per TRIP that starts or
      // ends in their catchment — catchment semantics are right here.
      samples = [
        Math.max(
          proximity([edge.midLng, edge.midLat]),
          from ? ENDPOINT_WEIGHT * proximity([from.lng, from.lat]) : 0,
          to ? ENDPOINT_WEIGHT * proximity([to.lng, to.lat]) : 0
        ),
      ];
    } else {
      // Linear / area interventions (shaded walkway, cycle lane, bus priority) only change the
      // PART of a trip that runs alongside them. Coverage = mean proximity along the corridor,
      // i.e. the share of the trip's length inside the intervention's catchment.
      samples = [];
      for (let i = 0; i < COVERAGE_SAMPLES; i++) {
        const t = (i + 0.5) / COVERAGE_SAMPLES;
        samples.push(proximity([from.lng + (to.lng - from.lng) * t, from.lat + (to.lat - from.lat) * t]));
      }
    }
    if (samples.some((x) => x > 0)) out.set(edge.id, samples);
  }
  return out;
}

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

/**
 * Proximity-weighted targeting: effect strength decays linearly with distance
 * from the drawn geometry (1 at the geometry → 0 at the reach limit). A corridor
 * whose midpoint sits on the drawn corridor feels it fully; one that merely
 * starts nearby feels it partially.
 */
export function affectedEdgeWeights(
  world: WorldState,
  modifier: WorldModifier
): Map<string, number> {
  const weights = new Map<string, number>();
  for (const [id, samples] of edgeSamples(world, modifier)) {
    const w = mean(samples);
    if (w > AFFECT_THRESHOLD) weights.set(id, w);
  }
  return weights;
}

/**
 * What has already been applied this year, per kind of change and corridor. Two changes of the same
 * kind cover a corridor like two coats of paint: the second counts only where the first did not
 * reach. Changes of different kinds still add up.
 */
export type AppliedCoverage = Map<string, Map<string, number[]>>;

/** Changes that count as the same thing when they overlap. */
function overlapKey(m: WorldModifier): string {
  return m.kind ?? Object.keys(m.effects).sort().join("+");
}

/** A line that shades or shelters people on foot (covered walkway, tree row). */
export function isShelterLine(m: WorldModifier): boolean {
  return m.geometry.type === "LineString" && ((m.effects.rainProtectionDelta ?? 0) > 0 || (m.effects.shadeDelta ?? 0) > 0);
}

function mergeModeMap(
  target: Partial<Record<Mode, number>>,
  source: Partial<Record<Mode, number>> | undefined,
  ramp: number,
  combine: (cur: number, val: number) => number,
  neutral: number
) {
  if (!source) return;
  for (const [m, v] of Object.entries(source) as [Mode, number][]) {
    // Scale multiplier effects toward neutral by the ramp; additive effects by ramp.
    const scaled = neutral === 1 ? 1 + (v - 1) * ramp : v * ramp;
    target[m] = combine(target[m] ?? neutral, scaled);
  }
}

/**
 * Apply one modifier's effects to every affected edge, scaled by adoption ramp
 * × proximity weight. Mutates `world` (callers pass a per-year clone, never the
 * baseline). Pass the same `applied` map for every change in a year so that overlapping changes
 * of one kind are not counted twice.
 */
export function applyModifier(world: WorldState, modifier: WorldModifier, year: number, applied?: AppliedCoverage): number {
  const ramp = adoptionRamp(year - modifier.metadata.builtYear);
  if (ramp <= 0) return 0;
  const e = modifier.effects;
  const samples = edgeSamples(world, modifier);
  let seen: Map<string, number[]> | undefined;
  if (applied) {
    const key = overlapKey(modifier);
    seen = applied.get(key);
    if (!seen) applied.set(key, (seen = new Map()));
  }
  // The walk to a stop or station under this shelter is valued from where residents live
  // (access.ts), so bus and rail trips on the corridor do not also count it.
  const shelterInAccess = isShelterLine(modifier) && accessContext(world.districtId) !== null;
  let meaningful = 0;

  for (const edge of world.edges) {
    const now = samples.get(edge.id);
    if (!now) continue;
    const full = mean(now);
    if (full <= AFFECT_THRESHOLD) continue;
    // Report only meaningfully-affected corridors (weight ≥ 0.3), not every corridor grazed by the decay tail.
    if (full >= 0.3) meaningful++;
    let w = full;
    if (seen) {
      const before = seen.get(edge.id);
      if (before && before.length === now.length) {
        const union = now.map((x, i) => Math.max(x * ramp, before[i]));
        w = (mean(union) - mean(before)) / ramp;
        seen.set(edge.id, union);
      } else seen.set(edge.id, now.map((x) => x * ramp));
    }
    if (w <= 0) continue;
    const k = ramp * w;
    const a: EdgeEnv = edge.attrs;
    if (e.shadeDelta) {
      const was = a.shadeScore;
      a.shadeScore = clamp01(a.shadeScore + e.shadeDelta * k);
      if (shelterInAccess) a.accessShade = (a.accessShade ?? 0) + (a.shadeScore - was);
    }
    if (e.rainProtectionDelta) {
      const was = a.rainExposure;
      a.rainExposure = clamp01(a.rainExposure - e.rainProtectionDelta * k);
      if (shelterInAccess) a.accessRain = (a.accessRain ?? 0) + (was - a.rainExposure);
    }
    if (e.carTimePenaltyMin) a.carTimePenaltyMin += e.carTimePenaltyMin * k;
    if (e.busWaitDeltaMin) a.busWaitDeltaMin += e.busWaitDeltaMin * k;
    if (e.cycleMaxKmExtension) a.cycleMaxKmExtension += e.cycleMaxKmExtension * k;
    mergeModeMap(a.comfortBonus, e.comfortDelta, k, (c, v) => c + v, 0);
    mergeModeMap(a.safetyBonus, e.safetyDelta, k, (c, v) => c + v, 0);
    mergeModeMap(a.travelTimeMultiplier, e.travelTimeMultiplier, k, (c, v) => c * v, 1);
    mergeModeMap(a.costMultiplier, e.costMultiplier, k, (c, v) => c * v, 1);
    const charge = e.costMultiplier?.car ?? 1;
    if (charge > 1) a.chargeMult = (a.chargeMult ?? 1) * (1 + (charge - 1) * k);
    for (const pt of ["bus", "mrt"] as const) {
      const fare = e.costMultiplier?.[pt] ?? 1;
      if (fare !== 1) a.fareMult = { ...a.fareMult, [pt]: (a.fareMult?.[pt] ?? 1) * (1 + (fare - 1) * k) };
    }
  }

  // District-wide energy additions (detailed dispatch arrives in M5).
  if (e.solarAnnualKWhDelta) world.energy.addedSolarAnnualKWh += e.solarAnnualKWhDelta * ramp;
  if (e.batteryCapacityKWhDelta) world.energy.addedBatteryKWh += e.batteryCapacityKWhDelta * ramp;
  if (e.chargingCapacityKWDelta) world.energy.addedChargingKW += e.chargingCapacityKWDelta * ramp;

  return meaningful;
}

/** Cheap world clone: nodes/cohorts are immutable in M1, edges + energy mutate. */
export function cloneWorld(world: WorldState, year: number): WorldState {
  return {
    ...world,
    year,
    edges: world.edges.map((edge) => ({
      ...edge,
      attrs: {
        ...edge.attrs,
        comfortBonus: { ...edge.attrs.comfortBonus },
        safetyBonus: { ...edge.attrs.safetyBonus },
        travelTimeMultiplier: { ...edge.attrs.travelTimeMultiplier },
        costMultiplier: { ...edge.attrs.costMultiplier },
      },
    })),
    energy: { ...world.energy },
  };
}
