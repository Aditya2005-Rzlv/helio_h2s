// Allowed shock parameter ranges. Mirrors engine/helios_engine/agents/shock_schema.py so the web
// routes reject the same out-of-range input the agents' schema does.
import type { Shock } from "./types";

type Range = [min: number, max: number, exclusiveMin?: boolean];

// durationYears allows 11 (the full 2026–2036 horizon) for the MRT loop-closure preset; the agent schema caps at 10.
const COMMON: Record<string, Range> = { startYear: [2026, 2036], durationYears: [1, 11] };
const LIMITS: Record<Shock["type"], Record<string, Range>> = {
  heatwave: { severity: [0, 1, true] },
  heavy_rain: { severity: [0, 1, true] },
  oil_price_spike: { carCostIncreasePct: [0, 200, true] },
  pandemic: { demandDropPct: [0, 95, true], recoveryYears: [0, 10] },
  grid_carbon_spike: { gridFactorMultiplier: [1, 3, true] },
  mrt_loop_closure: { mrtSpeedupPct: [0, 50, true] },
  haze: { psi: [51, 500], daysPerYear: [1, 180] },
};

/** Returns an error message for an invalid shock, or null when it is within range. */
export function shockError(s: any): string | null {
  const own = LIMITS[s?.type as Shock["type"]];
  if (!own) return `unknown shock type "${s?.type}"`;
  for (const [k, [lo, hi, excl]] of Object.entries({ ...COMMON, ...own })) {
    const v = s[k];
    if (typeof v !== "number" || !Number.isFinite(v) || (excl ? v <= lo : v < lo) || v > hi) {
      return `${s.type}.${k} must be a number ${excl ? ">" : "≥"} ${lo} and ≤ ${hi}`;
    }
  }
  return null;
}
