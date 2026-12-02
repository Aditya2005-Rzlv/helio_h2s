// Agent Studio's candidate changes for one area: the optimizer over the frozen world at the district
// budget. Shared by /api/studio/tools and scripts/precompute-studio-candidates.ts.
import { promises as fs } from "fs";
import path from "path";
import { loadBaselineWorld } from "@/lib/compass/world/buildWorld";
import { suggestModifiers, type OptimizeResult } from "@/lib/compass/optimizer/suggestModifiers";
import { DISTRICT_BUDGET_USD } from "@/lib/compass/finance/intervention";
import { rankStability } from "@/lib/compass/act/rankStability";
import { areaRoofs } from "@/lib/compass/energy/roofData";
import { loadFeasibilityGeo } from "@/lib/compass/feasibility/geoData";

export const STUDIO_START = 2026;
export const STUDIO_END = 2036;

export async function studioCandidates(area: string, withRankStability = false): Promise<OptimizeResult> {
  const world = await loadBaselineWorld(area, STUDIO_START);
  let evSites: any[] = [];
  if (area === "jurong_east") {
    try {
      evSites = JSON.parse(await fs.readFile(path.join(process.cwd(), "data", "ev_candidate_sites.json"), "utf-8")).sites ?? [];
    } catch {}
  }
  const result = suggestModifiers(world, { budgetUsd: DISTRICT_BUDGET_USD, startYear: STUDIO_START, endYear: STUDIO_END, pathway: "target_achieved", shocks: [], evSites, existingModifierIds: [], geo: await loadFeasibilityGeo(), roofs: await areaRoofs(area, 5000) });
  // Costly (dozens of extra simulations), so only when freezing candidates to disk.
  if (withRankStability) result.rankStability = rankStability(world, result, { startYear: STUDIO_START, endYear: STUDIO_END, pathway: "target_achieved", shocks: [] });
  return result;
}

/** Precomputed result if one was frozen for this area, else null. */
export async function frozenStudioCandidates(area: string): Promise<OptimizeResult | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(process.cwd(), "data", "studio_candidates", `${area}.json`), "utf-8"));
  } catch {
    return null;
  }
}
