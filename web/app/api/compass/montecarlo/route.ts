import { areaIdError, failure, geometryError, readJson } from "@/lib/compass/apiErrors";
import { effectError, yearError } from "@/lib/compass/world/effectLimits";
import { NextRequest, NextResponse } from "next/server";
import { loadBaselineWorld } from "@/lib/compass/world/buildWorld";
import { monteCarloFull } from "@/lib/compass/act/monteCarloFull";
import { sensitivityTornado } from "@/lib/compass/act/sensitivity";
import { PATHWAY_IDS, type PathwayId } from "@/lib/compass/policy/applyPolicy";
import type { WorldModifier, Shock } from "@/lib/compass/world/types";

export const runtime = "nodejs";
export const maxDuration = 120;

const MAX_MODIFIERS = 50;
// Each draw is a full engine run (about 0.6 s on a laptop, about 2 s on the hosted service), so the
// number of draws is kept small enough for the slowest request to answer in about a minute.
const cache = new Map<string, unknown>();
const MIN_DRAWS = 16;
const DEFAULT_DRAWS = 20;
const MAX_DRAWS = 30;

/**
 * FULL Monte Carlo: re-runs the real simulation N times with sampled inputs
 * (behavioural response, EV displacement, capex) and returns the resulting
 * distribution of net CO₂ avoided and cost-per-tonne. Frozen-world only.
 */
export async function POST(req: NextRequest) {
  const parsed = await readJson(req);
  if ("refusal" in parsed) return parsed.refusal;
  const body = parsed.body as {
    districtId?: string;
    startYear?: number;
    endYear?: number;
    modifiers?: WorldModifier[];
    policyPathway?: string;
    shocks?: Shock[];
    draws?: number;
  };
  const {
    districtId = "jurong_east",
    startYear = 2026,
    endYear = 2036,
    modifiers = [],
    policyPathway = "target_achieved",
    shocks = [],
    draws = DEFAULT_DRAWS,
  } = body;

  if (!Array.isArray(modifiers) || modifiers.length === 0 || modifiers.length > MAX_MODIFIERS) {
    return NextResponse.json({ error: `modifiers must be a non-empty array of ≤${MAX_MODIFIERS}` }, { status: 400 });
  }
  if (!PATHWAY_IDS.includes(policyPathway as PathwayId)) {
    return NextResponse.json({ error: "invalid policyPathway" }, { status: 400 });
  }
  const badYears = yearError(startYear, endYear);
  if (badYears) return NextResponse.json({ error: badYears }, { status: 400 });
  for (const m of modifiers) {
    const bad = m?.effects && typeof m.effects === "object" ? effectError(m) ?? geometryError(m.geometry, m.label) : "each modifier needs geometry and effects";
    if (bad) return NextResponse.json({ error: bad }, { status: 400 });
  }
  if (areaIdError(districtId)) return NextResponse.json({ error: "Unknown area." }, { status: 404 });
  // The same defaults the scenario route applies, so a change sent without costs or a build year still runs.
  const sane: WorldModifier[] = modifiers.map((m) => ({
    ...m,
    economics: { capexUsd: Number(m.economics?.capexUsd) || 0, annualOpexUsd: Number(m.economics?.annualOpexUsd) || 0, lifetimeYears: Number(m.economics?.lifetimeYears) || 15 },
    metadata: { createdBy: m.metadata?.createdBy ?? "user", confidence: m.metadata?.confidence ?? "calibrated proxy", builtYear: Number(m.metadata?.builtYear) || startYear, notes: m.metadata?.notes },
  }));
  const nDraws = Math.max(MIN_DRAWS, Math.min(MAX_DRAWS, Number(draws) || DEFAULT_DRAWS));

  // The band is seeded from the plan, so the same request gives the same answer: keep it.
  const key = JSON.stringify([districtId, startYear, endYear, policyPathway, shocks, nDraws, sane]);
  const hit = cache.get(key);
  if (hit) return NextResponse.json(hit);

  try {
    const world = await loadBaselineWorld(districtId, startYear);
    const result = monteCarloFull(
      world,
      sane,
      startYear,
      endYear,
      policyPathway as PathwayId,
      (shocks as Shock[]) ?? [],
      nDraws
    );
    // Same world load → also run the OAT sensitivity tornado (≈7 real sims).
    const sensitivity = sensitivityTornado(world, sane, startYear, endYear, (shocks as Shock[]) ?? []);
    // Drop the raw sample array from the wire payload (keep it lean).
    const { co2Samples, ...lean } = result;
    const answer = { ...lean, histogram: histogram(co2Samples), sensitivity };
    if (cache.size > 100) cache.clear();
    cache.set(key, answer);
    return NextResponse.json(answer);
  } catch (e) {
    return failure(e);
  }
}

/** Coarse 12-bin histogram of the CO₂ samples for a sparkline. */
function histogram(samples: number[], bins = 12): { x: number; n: number }[] {
  if (samples.length === 0) return [];
  const lo = Math.min(...samples);
  const hi = Math.max(...samples);
  const w = (hi - lo) / bins || 1;
  const counts = new Array(bins).fill(0);
  for (const s of samples) {
    const b = Math.min(bins - 1, Math.max(0, Math.floor((s - lo) / w)));
    counts[b]++;
  }
  return counts.map((n, i) => ({ x: Math.round(lo + (i + 0.5) * w), n }));
}
