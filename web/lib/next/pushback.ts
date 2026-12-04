// The assistant argues back. After a change is added, it measures what that one change does over
// the plan's horizon (the plan with it, minus the plan without it) and tries a few other changes
// for the same money. If one of them does at least as well on both carbon and heat and twice as
// well on one, it says so with the figures and offers the swap. Every number is a simulation
// result; nothing is generated. Pure: the simulation is passed in.

import type { WorldModifier } from "@/lib/compass/world/types";
import type { Candidate } from "@/lib/next/autopilot";
import { fmtTonnes, roundTonnes } from "@/lib/next/trust";

export interface PushbackSim {
  endYear: number;
  summary: { cumulativeCO2AvoidedTonnes: number; heatExposureReducedPct: number };
}

/** How many times better an alternative must be, on carbon or heat, before it is offered. */
export const BETTER_FACTOR = 2;
/** Differences smaller than these are within what the model can tell apart. */
export const MIN_TONNES = 10;
export const MIN_HEAT_PTS = 0.1;
/** Alternatives simulated per added change. */
export const MAX_ALTERNATIVES = 3;
/** An alternative may cost this much more than the change it is compared with. */
export const BUDGET_SLACK = 1.1;

export interface Effect {
  tonnes: number;
  heatPts: number;
}

export interface Pushback {
  kind: "better_option" | "does_nothing";
  text: string;
  added: { id: string; label: string; costUsd: number; effect: Effect };
  better?: { candidate: Candidate; effect: Effect; times: number; on: "carbon" | "heat" };
}

export interface PushbackInput<R extends PushbackSim> {
  /** The plan after the edit. */
  plan: WorldModifier[];
  /** The change the edit added (a member of `plan`). */
  added: WorldModifier;
  candidates: Candidate[];
  simulate: (modifiers: WorldModifier[]) => Promise<R>;
  money: (usd: number) => string;
  /** True for a change the simulation models no effect of (a rooftop farm): never argued with. */
  inert?: boolean;
}

const effectOf = (a: PushbackSim, b: PushbackSim): Effect => ({
  tonnes: a.summary.cumulativeCO2AvoidedTonnes - b.summary.cumulativeCO2AvoidedTonnes,
  heatPts: a.summary.heatExposureReducedPct - b.summary.heatExposureReducedPct,
});

const sameSite = (a: WorldModifier, b: WorldModifier) => JSON.stringify(a.geometry) === JSON.stringify(b.geometry);

/** Up to MAX_ALTERNATIVES candidates within the budget, one per kind, other kinds first. */
export function alternativesFor(added: WorldModifier, addedKind: string, plan: WorldModifier[], candidates: Candidate[]): Candidate[] {
  const budget = (Number(added.economics?.capexUsd) || 0) * BUDGET_SLACK;
  const usable = candidates.filter((c) => !c.inert && c.costUsd > 0 && c.costUsd <= budget && !plan.some((m) => sameSite(m, c.modifier)));
  const byKind = new Map<string, Candidate>();
  for (const c of usable) if (!byKind.has(c.kind)) byKind.set(c.kind, c);
  const picked = [...byKind.values()].sort((a, b) => Number(a.kind === addedKind) - Number(b.kind === addedKind));
  return picked.slice(0, MAX_ALTERNATIVES);
}

/** True when `b` is at least as good as `a` on both measures and BETTER_FACTOR times as good on one. */
export function dominates(b: Effect, a: Effect): "carbon" | "heat" | null {
  if (b.tonnes < a.tonnes - MIN_TONNES || b.heatPts < a.heatPts - MIN_HEAT_PTS) return null;
  if (b.tonnes - a.tonnes >= MIN_TONNES && b.tonnes >= BETTER_FACTOR * Math.max(a.tonnes, 0)) return "carbon";
  if (b.heatPts - a.heatPts >= MIN_HEAT_PTS && b.heatPts >= BETTER_FACTOR * Math.max(a.heatPts, 0)) return "heat";
  return null;
}

/** A candidate in a sentence: its label, with the place added when the label does not already say it. */
export const nameOf = (c: Pick<Candidate, "label" | "where">) => {
  const label = c.label.charAt(0).toLowerCase() + c.label.slice(1);
  return c.where && !c.label.toLowerCase().includes(c.where.toLowerCase()) ? `${label} ${c.where}` : label;
};

const heatWords = (pts: number) => `${Math.abs(Math.round(pts * 10) / 10).toFixed(1)} percentage points`;

export async function pushback<R extends PushbackSim>(i: PushbackInput<R>, addedKind: string): Promise<Pushback | null> {
  if (i.inert) return null;
  const costUsd = Number(i.added.economics?.capexUsd) || 0;
  const rest = i.plan.filter((m) => m.id !== i.added.id);
  const [withIt, withoutIt] = await Promise.all([i.simulate(i.plan), i.simulate(rest)]);
  const effect = effectOf(withIt, withoutIt);
  const added = { id: i.added.id, label: i.added.label, costUsd, effect };
  const by = `by ${withIt.endYear}`;
  const did = `${i.added.label} is modelled to avoid ${effect.tonnes >= MIN_TONNES ? `about ${fmtTonnes(effect.tonnes)} tonnes of CO2` : "almost no CO2"} ${by}${costUsd > 0 ? ` for ${i.money(costUsd)}` : ""}`;

  let best: { candidate: Candidate; effect: Effect; on: "carbon" | "heat" } | null = null;
  for (const c of alternativesFor(i.added, addedKind, i.plan, i.candidates)) {
    const e = effectOf(await i.simulate([...rest, c.modifier]), withoutIt);
    const on = dominates(e, effect);
    if (!on) continue;
    // A carbon win is offered ahead of a heat win; within one measure, the larger.
    const beats = !best || (on === best.on ? (on === "carbon" ? e.tonnes > best.effect.tonnes : e.heatPts > best.effect.heatPts) : on === "carbon");
    if (beats) best = { candidate: c, effect: e, on };
  }
  if (best) {
    const base = best.on === "carbon" ? effect.tonnes : effect.heatPts;
    const now = best.on === "carbon" ? best.effect.tonnes : best.effect.heatPts;
    const times = base > 0 ? Math.round((now / base) * 10) / 10 : 0;
    const gain = best.on === "carbon"
      ? `is modelled to avoid about ${fmtTonnes(best.effect.tonnes)} tonnes${times >= BETTER_FACTOR ? `, ${times} times as much` : ""}`
      : `is modelled to cut heat exposure by ${heatWords(best.effect.heatPts)}${times >= BETTER_FACTOR ? `, ${times} times as much` : ""}, and avoids at least as much CO2`;
    return {
      kind: "better_option",
      text: `I would push back on that. ${did}. For ${i.money(best.candidate.costUsd)}, ${nameOf(best.candidate)} ${gain}. Say "swap it" and I will change it.`,
      added,
      better: { ...best, times },
    };
  }
  if (roundTonnes(effect.tonnes) < MIN_TONNES && effect.heatPts < MIN_HEAT_PTS) {
    return { kind: "does_nothing", text: `I would push back on that. ${did}, and it does not change heat exposure. On what this model measures it does very little; I found nothing better for the same money, so the case for it has to come from something the model does not count.`, added };
  }
  return null;
}

/** "swap it", "do that", "yes swap": accepting the offer made in the last pushback. */
export const isSwapReply = (text: string) => /^\s*(ok(ay)?[, ]+|yes[, ]+|sure[, ]+)?(swap( it| them)?|do (that|it)|switch( it)?)( then| please)?[.! ]*$/i.test(text);
