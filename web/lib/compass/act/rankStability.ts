// Does the optimiser's order survive a different reading of how people weigh time and money?
//
// The best few candidates of each list are re-simulated under several other settings of the
// model's time and cost sensitivity, and ranked again. The result says how often each kept its
// place. A top pick that only wins under the central setting is not a safe recommendation.

import type { WorldState, Shock } from "../world/types";
import { simulateTimeline, clearBaselineCache } from "../world/simulateTimeline";
import { setParamOverrides } from "../world/agentChoice";
import type { PathwayId } from "../policy/applyPolicy";
import type { OptimizeResult } from "../optimizer/suggestModifiers";
import { normal, seedFrom } from "./seeded";

const SETS = 4;
const SD = 0.1; // relative standard deviation of each sensitivity (assumed), as in monteCarloFull
const TOP = { travel: 5, energy: 3 };

export interface RankStability {
  /** Other settings tried. */
  sets: number;
  /** In how many of them the best candidate of each list stayed best (null when the list is empty). */
  topTravelHeld: number | null;
  topEnergyHeld: number | null;
  /** Per candidate: in how many settings it kept the same place among those re-ranked. */
  held: Record<string, number>;
}

export function rankStability(
  world: WorldState,
  result: OptimizeResult,
  opts: { startYear: number; endYear: number; pathway: PathwayId; shocks: Shock[] },
): RankStability {
  const byId = new Map(result.suggestions.map((s) => [s.modifier.id, s]));
  const lists = {
    travel: result.lists.travel.slice(0, TOP.travel),
    energy: result.lists.energy.slice(0, TOP.energy),
  };
  const held: Record<string, number> = {};
  for (const id of [...lists.travel, ...lists.energy]) held[id] = 0;
  const top = { travel: 0, energy: 0 };
  const randn = normal(seedFrom(`${world.districtId}|rank|${lists.travel.join()}|${lists.energy.join()}`));
  const clamp = (x: number) => Math.max(0.7, Math.min(1.3, x));

  try {
    for (let set = 0; set < SETS; set++) {
      setParamOverrides({ betaTimeMult: clamp(1 + randn() * SD), betaCostMult: clamp(1 + randn() * SD) });
      clearBaselineCache();
      for (const list of ["travel", "energy"] as const) {
        const scored = lists[list].map((id) => {
          const r = simulateTimeline(world, [byId.get(id)!.modifier], opts.startYear, opts.endYear, opts.pathway, opts.shocks).summary;
          // Travel: higher benefit-cost ratio first. Energy: lower cost per tonne first.
          return { id, value: list === "travel" ? -(r.benefitCostRatio ?? -Infinity) : r.costPerTonneUsd ?? Infinity };
        });
        const order = [...scored].sort((a, b) => a.value - b.value).map((x) => x.id);
        order.forEach((id, i) => {
          if (lists[list][i] === id) held[id]++;
        });
        if (order.length && order[0] === lists[list][0]) top[list]++;
      }
    }
  } finally {
    setParamOverrides({});
    clearBaselineCache();
  }
  return {
    sets: SETS,
    topTravelHeld: lists.travel.length ? top.travel : null,
    topEnergyHeld: lists.energy.length ? top.energy : null,
    held,
  };
}
