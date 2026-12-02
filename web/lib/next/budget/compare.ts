// Budget game: the room's plan against the search's plan.
//
// Pure and engine-agnostic, like the search itself: the caller injects `simulate`. Nothing here is
// random, so the same split, options and simulator always give the same comparison and verdict.

import type { Shock, WorldModifier } from "@/lib/compass/world/types";
import { defaultMoney, readMetrics, runAutopilot, type Candidate, type Goal, type Simulate, type StopReason, type AutopilotOptions } from "@/lib/next/autopilot";
import { roomPlan, type RoomPlan } from "./rules";

export interface PlanOutcome {
  /** Candidate ids in the plan, in plan order. */
  ids: string[];
  spendUsd: number;
  /** Heat exposure in the last simulated year, against no plan: index points cut and percent cut. */
  heatCut: number;
  heatCutPct: number;
  co2AvoidedTonnes: number;
}

export interface Comparison {
  budgetUsd: number;
  room: PlanOutcome;
  search: PlanOutcome;
  roomPlan: RoomPlan;
  /** Why the search stopped. */
  searchStop: StopReason | null;
  simulations: number;
  /** One plain sentence, written by code from the numbers above. */
  verdict: string;
}

/** The search is asked for the largest heat cut the budget can buy: a target it cannot pass, so it stops on budget or when nothing helps. */
export const searchGoal = (budgetUsd: number): Goal => ({ metric: "heat", direction: "decrease", targetChangePct: 100, budgetUsd });

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");
const pct = (x: number) => `${(Math.round(x * 10) / 10).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
const HEAT_EPS = 0.05;

/** The one-line verdict. Heat exposure decides it; money breaks a tie. */
export function verdictText(room: PlanOutcome, search: PlanOutcome, money: (usd: number) => string = defaultMoney): string {
  if (!room.ids.length && !search.ids.length) return "Neither the room nor the search funded any option, so there is nothing to compare.";
  if (!room.ids.length) return `The room's split does not fund any option in full yet. The search cuts heat exposure by ${pct(search.heatCutPct)} for ${money(search.spendUsd)}.`;
  if (sameSet(room.ids, search.ids)) return `The room and the search chose the same options: heat exposure down ${pct(room.heatCutPct)} for ${money(room.spendUsd)}.`;
  const gap = room.heatCutPct - search.heatCutPct;
  const spend = room.spendUsd === search.spendUsd ? "for the same money" : room.spendUsd < search.spendUsd ? `and spends ${money(search.spendUsd - room.spendUsd)} less` : `and spends ${money(room.spendUsd - search.spendUsd)} more`;
  if (Math.abs(gap) < HEAT_EPS) {
    if (room.spendUsd === search.spendUsd) return `The room's plan and the search's plan cut heat exposure by the same amount (${pct(room.heatCutPct)}) for the same money, with different options.`;
    return `Both plans cut heat exposure by ${pct(room.heatCutPct)}; ${room.spendUsd < search.spendUsd ? "the room's" : "the search's"} plan does it for ${money(Math.abs(room.spendUsd - search.spendUsd))} less.`;
  }
  if (gap > 0) return `The room's plan cuts more heat exposure than the search's plan (${pct(room.heatCutPct)} against ${pct(search.heatCutPct)}) ${spend}.`;
  return `The room's plan cuts less heat exposure than the search's plan (${pct(room.heatCutPct)} against ${pct(search.heatCutPct)}) ${spend}.`;
}

/**
 * Build the room's plan from the average split, run the search with the same budget on the same
 * options, simulate both, and compare. `means` is the average amount per option id, as the game's
 * summary reports it.
 */
export async function comparePlans(input: { budgetUsd: number; candidates: Candidate[]; means: Record<string, number>; simulate: Simulate; shocks?: Shock[]; money?: (usd: number) => string; preRank?: AutopilotOptions["preRank"] }): Promise<Comparison> {
  const { budgetUsd, candidates, simulate } = input;
  const shocks = input.shocks ?? [];
  const byId = new Map(candidates.map((c) => [c.id, c]));
  let simulations = 0;

  const outcome = async (ids: string[]): Promise<PlanOutcome> => {
    const picked = ids.map((id) => byId.get(id)!).filter(Boolean);
    const modifiers: WorldModifier[] = picked.map((c) => c.modifier);
    simulations++;
    const result = await simulate(modifiers, shocks);
    const heat = readMetrics(result).heat;
    const heatCut = heat.baseline - heat.value;
    return {
      ids: picked.map((c) => c.id),
      spendUsd: picked.reduce((s, c) => s + c.costUsd, 0),
      heatCut,
      heatCutPct: heat.baseline !== 0 ? (heatCut / Math.abs(heat.baseline)) * 100 : 0,
      co2AvoidedTonnes: result.summary.cumulativeCO2AvoidedTonnes,
    };
  };

  const plan = roomPlan(candidates.map((c) => ({ id: c.id, unitCostUsd: c.costUsd })), input.means, budgetUsd);
  const room = await outcome(plan.included);
  const final = await runAutopilot(searchGoal(budgetUsd), candidates, simulate, shocks, { money: input.money, preRank: input.preRank });
  simulations += final.simulations;
  const search = await outcome(final.added);
  return { budgetUsd, room, search, roomPlan: plan, searchStop: final.stop ?? null, simulations, verdict: verdictText(room, search, input.money) };
}
