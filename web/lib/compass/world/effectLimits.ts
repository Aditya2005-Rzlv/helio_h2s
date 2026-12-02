// Allowed ranges for a change's effects and for the years of a run. Anything outside is refused
// by the routes before it reaches the simulation, so a mistyped or hostile request cannot produce
// a confident-looking result from an impossible input.
import type { WorldModifier } from "./types";

type Range = [min: number, max: number];

const NUMBER_LIMITS: Record<string, Range> = {
  shadeDelta: [0, 1],
  rainProtectionDelta: [0, 1],
  carTimePenaltyMin: [0, 30],
  busWaitDeltaMin: [-15, 15],
  cycleMaxKmExtension: [0, 10],
  solarAnnualKWhDelta: [0, 50_000_000],
  batteryCapacityKWhDelta: [0, 1_000_000],
  chargingCapacityKWDelta: [0, 50_000],
};
const MODE_LIMITS: Record<string, Range> = {
  comfortDelta: [-1, 1],
  safetyDelta: [-1, 1],
  travelTimeMultiplier: [0.3, 3],
  costMultiplier: [0.3, 5],
};
const MODES = new Set(["car", "bus", "mrt", "walk", "cycle"]);

export const YEAR_LIMITS = { first: 2020, last: 2060, longest: 30 };

/** An error message for a year range the simulation should not run, or null. */
export function yearError(startYear: unknown, endYear: unknown): string | null {
  if (!Number.isInteger(startYear) || !Number.isInteger(endYear)) return "startYear and endYear must be whole years";
  const a = startYear as number, b = endYear as number;
  if (a < YEAR_LIMITS.first || b > YEAR_LIMITS.last) return `years must be between ${YEAR_LIMITS.first} and ${YEAR_LIMITS.last}`;
  if (b < a || b - a > YEAR_LIMITS.longest) return `endYear must be from startYear to ${YEAR_LIMITS.longest} years after it`;
  return null;
}

/** An error message for a change whose effects or costs are out of range, or null. */
export function effectError(m: Pick<WorldModifier, "effects" | "economics" | "label">): string | null {
  const name = typeof m.label === "string" && m.label ? m.label.slice(0, 60) : "a change";
  const e = (m.effects ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(e)) {
    if (v === undefined || v === null) continue;
    if (k in NUMBER_LIMITS) {
      const [lo, hi] = NUMBER_LIMITS[k];
      if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) return `${name}: ${k} must be a number from ${lo} to ${hi}`;
    } else if (k in MODE_LIMITS) {
      const [lo, hi] = MODE_LIMITS[k];
      if (typeof v !== "object" || Array.isArray(v)) return `${name}: ${k} must be a value per mode`;
      for (const [mode, x] of Object.entries(v as Record<string, unknown>)) {
        if (!MODES.has(mode)) return `${name}: ${k} has an unknown mode "${mode.slice(0, 20)}"`;
        if (typeof x !== "number" || !Number.isFinite(x) || x < lo || x > hi) return `${name}: ${k}.${mode} must be a number from ${lo} to ${hi}`;
      }
    } else if (k === "accessNode") {
      if (v !== "rail" && v !== "bus") return `${name}: accessNode must be "rail" or "bus"`;
    } else if (k === "allowedModesAdd") {
      if (!Array.isArray(v) || v.some((x) => !MODES.has(x as string))) return `${name}: allowedModesAdd must list known modes`;
    }
  }
  const capex = Number(m.economics?.capexUsd ?? 0), opex = Number(m.economics?.annualOpexUsd ?? 0);
  if (!Number.isFinite(capex) || capex < 0 || capex > 1e11) return `${name}: cost must be from 0 to 100 billion`;
  if (!Number.isFinite(opex) || opex < 0 || opex > 1e10) return `${name}: yearly cost must be from 0 to 10 billion`;
  return null;
}
