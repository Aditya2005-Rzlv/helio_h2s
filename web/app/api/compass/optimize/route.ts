import { areaIdError, failure, geometryError, readJson } from "@/lib/compass/apiErrors";
import { areaRoofs } from "@/lib/compass/energy/roofData";
import { NextRequest, NextResponse } from "next/server";
import { loadFeasibilityGeo } from "@/lib/compass/feasibility/geoData";
import { promises as fs } from "fs";
import path from "path";
import { loadBaselineWorld } from "@/lib/compass/world/buildWorld";
import { suggestModifiers } from "@/lib/compass/optimizer/suggestModifiers";
import { DISTRICT_BUDGET_USD } from "@/lib/compass/finance/intervention";
import { PATHWAY_IDS, type PathwayId } from "@/lib/compass/policy/applyPolicy";
import type { Shock } from "@/lib/compass/world/types";
import { shockError } from "@/lib/compass/world/shockLimits";
import { frozenStudioCandidates, STUDIO_END, STUDIO_START } from "@/lib/compass/optimizer/studioCandidates";
import type { OptimizeResult } from "@/lib/compass/optimizer/suggestModifiers";

const cache = new Map<string, OptimizeResult>();

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * HELIOS Suggest-Changes: engine-scored recommendations under a budget.
 * Frozen JSON only; every candidate goes through the real simulation.
 */
export async function POST(req: NextRequest) {
  const parsed = await readJson(req);
  if ("refusal" in parsed) return parsed.refusal;
  const body = parsed.body;
  const {
    districtId = "jurong_east",
    budgetUsd = DISTRICT_BUDGET_USD, // same envelope the timeline's "% of budget" uses
    startYear = 2026,
    endYear = 2036,
    policyPathway = "target_achieved",
    shocks = [],
    existingModifierIds = [],
  } = body;

  if (!PATHWAY_IDS.includes(policyPathway as PathwayId)) {
    return NextResponse.json({ error: "invalid policyPathway" }, { status: 400 });
  }
  if (!Number.isFinite(budgetUsd) || budgetUsd < 100_000 || budgetUsd > 50_000_000) {
    return NextResponse.json({ error: "budgetUsd must be between 100k and 50M" }, { status: 400 });
  }
  if (!Array.isArray(shocks) || shocks.length > 10) {
    return NextResponse.json({ error: "shocks must be an array of ≤10" }, { status: 400 });
  }
  for (const s of shocks) {
    const err = shockError(s);
    if (err) return NextResponse.json({ error: err }, { status: 400 });
  }

  // Deterministic over frozen data, so identical requests reuse a result. The default request
  // (no shocks or existing changes) is the Agent Studio candidate set, frozen per area on disk.
  if (areaIdError(districtId)) return NextResponse.json({ error: "Unknown area." }, { status: 404 });
  const key = JSON.stringify([districtId, budgetUsd, startYear, endYear, policyPathway, shocks, existingModifierIds]);
  const hit = cache.get(key);
  if (hit) return NextResponse.json(hit);
  const isDefault =
    budgetUsd === DISTRICT_BUDGET_USD && startYear === STUDIO_START && endYear === STUDIO_END &&
    policyPathway === "target_achieved" && !shocks.length && !existingModifierIds.length;
  if (isDefault) {
    const frozen = await frozenStudioCandidates(districtId);
    if (frozen) {
      cache.set(key, frozen);
      return NextResponse.json(frozen);
    }
  }

  try {
    const world = await loadBaselineWorld(districtId, startYear);
    let evSites: any[] = [];
    // The EV site shortlist has only been screened for Jurong East; elsewhere the optimizer skips that family.
    if (districtId === "jurong_east") try {
      const raw = await fs.readFile(
        path.join(process.cwd(), "data", "ev_candidate_sites.json"),
        "utf-8"
      );
      evSites = JSON.parse(raw).sites ?? [];
    } catch {
      /* no EV shortlist — optimizer just skips that family */
    }

    const result = suggestModifiers(world, {
      budgetUsd,
      startYear,
      endYear,
      pathway: policyPathway as PathwayId,
      shocks: shocks as Shock[],
      evSites,
      existingModifierIds,
      geo: await loadFeasibilityGeo(),
      roofs: await areaRoofs(districtId, 5000),
    });
    if (cache.size > 200) cache.clear();
    cache.set(key, result);
    return NextResponse.json(result);
  } catch (e) {
    return failure(e);
  }
}
