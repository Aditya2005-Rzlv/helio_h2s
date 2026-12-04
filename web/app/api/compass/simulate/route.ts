import { areaIdError, failure, geometryError, readJson } from "@/lib/compass/apiErrors";
import { affectedEdgeWeights } from "@/lib/compass/world/modifiers";
import { effectError, yearError } from "@/lib/compass/world/effectLimits";
import { NextRequest, NextResponse } from "next/server";
import { loadBaselineWorld } from "@/lib/compass/world/buildWorld";
import { simulateTimeline } from "@/lib/compass/world/simulateTimeline";
import { placementCheck } from "@/lib/compass/feasibility/placementCheck";
import { loadFeasibilityGeo } from "@/lib/compass/feasibility/geoData";
import { PATHWAY_IDS, type PathwayId } from "@/lib/compass/policy/applyPolicy";
import type { ScenarioRequest, WorldModifier, Shock } from "@/lib/compass/world/types";
import { shockError } from "@/lib/compass/world/shockLimits";

export const runtime = "nodejs";

const MAX_MODIFIERS = 50;
const MAX_SHOCKS = 10;

/**
 * HELIOS Flow scenario simulation. Frozen-JSON only — no live external API in
 * the demo hot path. Modifiers edit the world; agents react; carbon is emergent.
 */
export async function POST(req: NextRequest) {
  const parsed = await readJson(req);
  if ("refusal" in parsed) return parsed.refusal;
  const body = parsed.body as Partial<ScenarioRequest>;
  const {
    districtId = "jurong_east",
    startYear = 2026,
    endYear = 2036,
    modifiers = [],
    policyPathway = "target_achieved",
    shocks = [],
    evDisplacement = "base",
  } = body;
  const EV_LEVELS = new Set(["conservative", "base", "aggressive"]);
  const evLevel = EV_LEVELS.has(evDisplacement as string) ? evDisplacement : "base";

  if (!Array.isArray(modifiers) || modifiers.length > MAX_MODIFIERS) {
    return NextResponse.json({ error: `modifiers must be an array of ≤${MAX_MODIFIERS}` }, { status: 400 });
  }
  if (!PATHWAY_IDS.includes(policyPathway as PathwayId)) {
    return NextResponse.json({ error: `policyPathway must be one of ${PATHWAY_IDS.join(", ")}` }, { status: 400 });
  }
  if (!Array.isArray(shocks) || shocks.length > MAX_SHOCKS) {
    return NextResponse.json({ error: `shocks must be an array of ≤${MAX_SHOCKS}` }, { status: 400 });
  }
  for (const s of shocks as Shock[]) {
    const err = shockError(s);
    if (err) return NextResponse.json({ error: err }, { status: 400 });
  }
  const badYears = yearError(startYear, endYear);
  if (badYears) return NextResponse.json({ error: badYears }, { status: 400 });

  const sane: WorldModifier[] = [];
  for (const m of modifiers) {
    if (!m?.geometry?.type || !m?.effects || typeof m.effects !== "object") {
      return NextResponse.json({ error: "each modifier needs geometry and effects" }, { status: 400 });
    }
    const badGeometry = geometryError(m.geometry, m.label);
    if (badGeometry) return NextResponse.json({ error: badGeometry }, { status: 400 });
    const bad = effectError(m);
    if (bad) return NextResponse.json({ error: bad }, { status: 400 });
    sane.push({
      ...m,
      economics: {
        capexUsd: Number(m.economics?.capexUsd) || 0,
        annualOpexUsd: Number(m.economics?.annualOpexUsd) || 0,
        lifetimeYears: Number(m.economics?.lifetimeYears) || 15,
      },
      metadata: {
        createdBy: m.metadata?.createdBy ?? "user",
        confidence: m.metadata?.confidence ?? "calibrated proxy",
        builtYear: Number(m.metadata?.builtYear) || startYear,
        notes: m.metadata?.notes,
      },
    });
  }

  if (areaIdError(districtId)) return NextResponse.json({ error: "Unknown area." }, { status: 404 });

  try {
    const world = await loadBaselineWorld(districtId, startYear);
    const result = simulateTimeline(
      world,
      sane,
      startYear,
      endYear,
      policyPathway as PathwayId,
      shocks as Shock[],
      evLevel as "conservative" | "base" | "aggressive"
    );
    // Placement plausibility screen — flag physically questionable sitings
    // (EV on a rail platform, path on a rail alignment, solar without a host).
    const geo = await loadFeasibilityGeo();
    const placementWarnings = sane
      .map((m) => {
        const fc = placementCheck(m, world, geo);
        return fc.severity === "ok"
          ? null
          : { modifierId: m.id, label: m.label, severity: fc.severity as "block" | "review", flags: fc.flags.map((f) => ({ code: f.code, message: f.message, fix: f.fix })) };
      })
      .filter(Boolean) as { modifierId: string; label: string; severity: "block" | "review"; flags: { code: string; message: string; fix?: string }[] }[];
    // A change on the streets that touches none of the area's routes does nothing: say so rather than return a silent zero.
    for (const m of sane) {
      const e = m.effects as Record<string, unknown>;
      const energyOnly = Object.keys(e).every((k) => ["solarAnnualKWhDelta", "batteryCapacityKWhDelta", "chargingCapacityKWDelta"].includes(k));
      if (Object.keys(e).length === 0 || energyOnly || e.accessNode || placementWarnings.some((w) => w.modifierId === m.id)) continue;
      if (affectedEdgeWeights(world, m).size === 0) placementWarnings.push({ modifierId: m.id, label: m.label, severity: "review", flags: [{ code: "outside_area", message: "This change is not on or near any route in the area, so it changes nothing.", fix: "Move it onto a street or path inside the area." }] });
    }
    return NextResponse.json({ ...result, placementWarnings });
  } catch (e) {
    return failure(e);
  }
}
