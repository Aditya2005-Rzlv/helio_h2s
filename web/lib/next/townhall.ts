// Synthetic town hall: five simulated residents react to a plan.
//
// Pure. Every number a resident mentions is read by code from the simulation result or from the
// plan's own changes. The stance (support, oppose, unsure) is decided here by a fixed rule; a
// language model may only reword the statement, and its text is checked against the fact list.

import type { ScenarioResult, WorldModifier, YearResult } from "@/lib/compass/world/types";
import { componentsOf, kindLabel, type Component } from "./kinds";
import { checkNumbers } from "./numbers";

// ---- Measures --------------------------------------------------------------------------------

export type MeasureId =
  | "heat" | "walk_cycle_share" | "cycle_share" | "car_share" | "co2"
  | "car_delay" | "car_cost" | "bus_wait"
  | "shelter" | "shade" | "cycle_safe" | "car_limits" | "ev_charging";

/** The parts of a simulation result the town hall reads. A full ScenarioResult satisfies it. */
export type TownResult = Pick<ScenarioResult, "timeline" | "baselineTimeline"> & { summary: Pick<ScenarioResult["summary"], "cumulativeCO2AvoidedTonnes"> };

interface Ctx {
  /** Last simulated year with no plan and with the plan. */
  noPlan: YearResult | undefined;
  withPlan: YearResult | undefined;
  noPlanCO2: number;
  avoidedCO2: number;
  modifiers: WorldModifier[];
}

export interface MeasureInfo {
  label: string;
  /** Suffix used when a value is printed on its own: "%", " points", " min" or "". */
  unit: string;
  source: "simulation" | "plan";
  /** The size of change that counts as a full point for or against. */
  scale: number;
  read: (c: Ctx) => number;
  /** A plain clause with the number in it, for a value that is not zero. */
  phrase: (v: number) => string;
}

const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : 0);
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const count = (mods: WorldModifier[], ...parts: Component[]) => mods.filter((m) => componentsOf(m).some((c) => parts.includes(c))).length;
const sharePp = (c: Ctx, of: (y: YearResult) => number) => (c.noPlan && c.withPlan ? (of(c.withPlan) - of(c.noPlan)) * 100 : 0);
const upDown = (v: number, what: string, unit: string) => `${what} ${v > 0 ? "rises" : "falls"} by ${Math.abs(v)}${unit}`;

export const MEASURES: Record<MeasureId, MeasureInfo> = {
  heat: {
    label: "Heat on walking and cycling routes", unit: "%", source: "simulation", scale: 10,
    read: (c) => (c.noPlan && c.withPlan && c.noPlan.heatExposureIndex > 0 ? ((c.withPlan.heatExposureIndex - c.noPlan.heatExposureIndex) / c.noPlan.heatExposureIndex) * 100 : 0),
    phrase: (v) => upDown(v, "heat on walking and cycling routes", "%"),
  },
  walk_cycle_share: {
    label: "Share of trips on foot or by bike", unit: " points", source: "simulation", scale: 2,
    read: (c) => sharePp(c, (y) => y.modeShare.walk + y.modeShare.cycle),
    phrase: (v) => upDown(v, "the share of trips made on foot or by bike", " percentage points"),
  },
  cycle_share: {
    label: "Share of trips by bike", unit: " points", source: "simulation", scale: 2,
    read: (c) => sharePp(c, (y) => y.modeShare.cycle),
    phrase: (v) => upDown(v, "the share of trips made by bike", " percentage points"),
  },
  car_share: {
    label: "Share of trips by car", unit: " points", source: "simulation", scale: 2,
    read: (c) => sharePp(c, (y) => y.modeShare.car),
    phrase: (v) => upDown(v, "the share of trips made by car", " percentage points"),
  },
  co2: {
    label: "Transport CO2 cut over the plan years", unit: "%", source: "simulation", scale: 5,
    read: (c) => (c.noPlanCO2 > 0 ? (c.avoidedCO2 / c.noPlanCO2) * 100 : 0),
    phrase: (v) => `transport CO2 over the plan years ${v > 0 ? "falls" : "rises"} by ${Math.abs(v)}%`,
  },
  car_delay: {
    label: "Longest added drive time on one street", unit: " min", source: "plan", scale: 4,
    read: (c) => Math.max(0, ...c.modifiers.map((m) => m.effects?.carTimePenaltyMin ?? 0)),
    phrase: (v) => `driving through some streets takes up to ${v} ${plural(v, "minute", "minutes")} longer`,
  },
  car_cost: {
    label: "Rise in the cost of driving in a priced zone", unit: "%", source: "plan", scale: 20,
    read: (c) => Math.max(0, ...c.modifiers.map((m) => ((m.effects?.costMultiplier?.car ?? 1) - 1) * 100)),
    phrase: (v) => `driving in the priced zone costs ${v}% more`,
  },
  bus_wait: {
    label: "Shorter wait for a bus", unit: " min", source: "plan", scale: 3,
    read: (c) => Math.max(0, ...c.modifiers.map((m) => -(m.effects?.busWaitDeltaMin ?? 0))),
    phrase: (v) => `the wait for a bus is up to ${v} ${plural(v, "minute", "minutes")} shorter`,
  },
  shelter: {
    label: "Covered walkways in the plan", unit: "", source: "plan", scale: 2,
    read: (c) => count(c.modifiers, "rain"),
    phrase: (v) => `the plan adds ${v} covered ${plural(v, "walkway", "walkways")}`,
  },
  shade: {
    label: "Places with new trees or shade", unit: "", source: "plan", scale: 2,
    read: (c) => count(c.modifiers, "shade"),
    phrase: (v) => `the plan adds trees or shade in ${v} ${plural(v, "place", "places")}`,
  },
  cycle_safe: {
    label: "Safer cycling routes in the plan", unit: "", source: "plan", scale: 2,
    read: (c) => count(c.modifiers, "cycle"),
    phrase: (v) => `the plan adds ${v} safer cycling ${plural(v, "route", "routes")}`,
  },
  car_limits: {
    label: "Places where cars are limited or charged", unit: "", source: "plan", scale: 2,
    read: (c) => count(c.modifiers, "restrict", "pricing"),
    phrase: (v) => `the plan limits or charges cars in ${v} ${plural(v, "place", "places")}`,
  },
  ev_charging: {
    label: "EV charging hubs in the plan", unit: "", source: "plan", scale: 1,
    read: (c) => count(c.modifiers, "ev"),
    phrase: (v) => `the plan adds ${v} EV charging ${plural(v, "hub", "hubs")}`,
  },
};

// ---- Personas --------------------------------------------------------------------------------

export type PersonaId = "hawker" | "cyclist" | "elderly" | "driver" | "parent";

export interface Priority {
  measure: MeasureId;
  /** Share of this resident's attention, 0 to 1. A persona's weights add to 1. */
  weight: number;
  wants: "more" | "less";
}

export interface Persona {
  id: PersonaId;
  label: string;
  profile: string;
  priorities: Priority[];
  /** Voice name sent to the speech route. */
  voice: string;
}

export const PERSONAS: Persona[] = [
  {
    id: "hawker", label: "Hawker stall owner", voice: "Charon",
    profile: "Runs a cooked food stall. Needs people walking past, a cool place to queue, and road access for deliveries.",
    priorities: [
      { measure: "walk_cycle_share", weight: 0.35, wants: "more" },
      { measure: "heat", weight: 0.25, wants: "less" },
      { measure: "shelter", weight: 0.2, wants: "more" },
      { measure: "car_limits", weight: 0.2, wants: "less" },
    ],
  },
  {
    id: "cyclist", label: "Cyclist commuter", voice: "Puck",
    profile: "Rides to work every day. Wants safe lanes, shade on the route, and more people riding.",
    priorities: [
      { measure: "cycle_safe", weight: 0.35, wants: "more" },
      { measure: "cycle_share", weight: 0.2, wants: "more" },
      { measure: "heat", weight: 0.2, wants: "less" },
      { measure: "shade", weight: 0.15, wants: "more" },
      { measure: "co2", weight: 0.1, wants: "more" },
    ],
  },
  {
    id: "elderly", label: "Elderly resident", voice: "Leda",
    profile: "Walks to the market and the clinic and takes the bus. Heat and rain decide whether going out is possible.",
    priorities: [
      { measure: "heat", weight: 0.35, wants: "less" },
      { measure: "shelter", weight: 0.25, wants: "more" },
      { measure: "bus_wait", weight: 0.2, wants: "more" },
      { measure: "shade", weight: 0.1, wants: "more" },
      { measure: "walk_cycle_share", weight: 0.1, wants: "more" },
    ],
  },
  {
    id: "driver", label: "Driver", voice: "Fenrir",
    profile: "Drives to work and for errands. Watches journey time and the cost of driving.",
    priorities: [
      { measure: "car_delay", weight: 0.35, wants: "less" },
      { measure: "car_cost", weight: 0.35, wants: "less" },
      { measure: "ev_charging", weight: 0.15, wants: "more" },
      { measure: "bus_wait", weight: 0.1, wants: "more" },
      { measure: "co2", weight: 0.05, wants: "more" },
    ],
  },
  {
    id: "parent", label: "Parent with young children", voice: "Aoede",
    profile: "Walks young children to school and the playground. Wants quiet streets, cover from sun and rain, and cleaner air.",
    priorities: [
      { measure: "car_limits", weight: 0.25, wants: "more" },
      { measure: "heat", weight: 0.25, wants: "less" },
      { measure: "co2", weight: 0.2, wants: "more" },
      { measure: "shelter", weight: 0.15, wants: "more" },
      { measure: "car_share", weight: 0.15, wants: "less" },
    ],
  },
];

export const personaById = (id: string) => PERSONAS.find((p) => p.id === id);

// ---- Impact ----------------------------------------------------------------------------------

export interface ImpactLine {
  measure: MeasureId;
  label: string;
  unit: string;
  source: MeasureInfo["source"];
  /** The measured change, rounded to one decimal. This is the number shown and the number scored. */
  value: number;
  weight: number;
  wants: Priority["wants"];
  /** -1 (fully against what this resident wants) to 1 (fully for it). */
  score: number;
  /** weight × score. */
  contribution: number;
  /** A plain clause with the number in it. */
  text: string;
}

export interface PersonaImpact {
  personaId: PersonaId;
  lines: ImpactLine[];
  /** Sum of contributions, -1 to 1. */
  total: number;
}

const lastOf = <T,>(xs: T[] | undefined): T | undefined => (xs && xs.length ? xs[xs.length - 1] : undefined);

/**
 * One resident's numbers. Levels with no plan come from the plan run's own no-plan timeline
 * (same shocks), or from the separate baseline run when there is no plan run.
 */
export function personalImpact(persona: Persona, baseline: TownResult | null, plan: TownResult | null, modifiers: WorldModifier[]): PersonaImpact {
  const noPlanYears = plan?.baselineTimeline?.length ? plan.baselineTimeline : baseline?.timeline ?? [];
  const planYears = plan?.timeline?.length ? plan.timeline : noPlanYears;
  const ctx: Ctx = {
    noPlan: lastOf(noPlanYears),
    withPlan: lastOf(planYears),
    noPlanCO2: noPlanYears.reduce((s, y) => s + (y.transportCO2Tonnes ?? 0), 0),
    avoidedCO2: plan?.summary?.cumulativeCO2AvoidedTonnes ?? 0,
    modifiers: modifiers ?? [],
  };
  const lines = persona.priorities.map((p): ImpactLine => {
    const m = MEASURES[p.measure];
    const value = r1(m.read(ctx));
    const score = clamp(value / m.scale, -1, 1) * (p.wants === "more" ? 1 : -1) || 0;
    return {
      measure: p.measure, label: m.label, unit: m.unit, source: m.source, value, weight: p.weight, wants: p.wants,
      score, contribution: p.weight * score, text: value === 0 ? `${m.label.toLowerCase()}: no change` : m.phrase(value),
    };
  });
  return { personaId: persona.id, lines, total: lines.reduce((s, l) => s + l.contribution, 0) };
}

// ---- Stance ----------------------------------------------------------------------------------

export type Stance = "support" | "oppose" | "unsure";
export const STANCES: Stance[] = ["support", "oppose", "unsure"];
export const STANCE_LABEL: Record<Stance, string> = { support: "Supports", oppose: "Opposes", unsure: "Unsure" };

/** A weighted impact at or above this is support; at or below its negative is opposition. */
export const STANCE_THRESHOLD = 0.15;
export const STANCE_RULE =
  "Each measure is scored from -1 to 1 by how far it moves toward what this resident wants, then multiplied by its weight. A total of 0.15 or more is support, -0.15 or less is opposition, and anything between is unsure.";

export interface StanceResult {
  stance: Stance;
  total: number;
  /** The single biggest reason for the stance. Null when nothing this resident cares about moved. */
  reason: ImpactLine | null;
}

export function stanceOf(_persona: Persona, impact: PersonaImpact): StanceResult {
  const total = Math.round(impact.total * 1000) / 1000;
  const stance: Stance = total >= STANCE_THRESHOLD ? "support" : total <= -STANCE_THRESHOLD ? "oppose" : "unsure";
  const moved = impact.lines.filter((l) => l.contribution !== 0);
  const rank = (l: ImpactLine) => (stance === "support" ? l.contribution : stance === "oppose" ? -l.contribution : Math.abs(l.contribution));
  // Stable: ties keep the persona's own priority order.
  const reason = moved.reduce<ImpactLine | null>((best, l) => (best === null || rank(l) > rank(best) ? l : best), null);
  return { stance, total, reason };
}

// ---- Facts and statements --------------------------------------------------------------------

export interface TownFact {
  measure: MeasureId;
  /** The full plain clause, number included. */
  label: string;
  /** The number in the clause (never negative: the clause says which way it moved). */
  value: number;
  unit: string;
}

/** Every number this resident may mention: one per measure that moved. */
export function facts(_persona: Persona, impact: PersonaImpact): TownFact[] {
  return impact.lines.filter((l) => l.value !== 0).map((l) => ({ measure: l.measure, label: l.text, value: Math.abs(l.value), unit: l.unit.trim() }));
}
export const factNumbers = (fs: Pick<TownFact, "value">[]): number[] => fs.map((f) => f.value);

/** The fixed words each statement opens with. The model must keep them; the check enforces it. */
export const STANCE_OPENING: Record<Stance, string> = {
  support: "I support this plan",
  oppose: "I oppose this plan",
  unsure: "I am not sure about this plan",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Two plain sentences written by code alone. Always available. */
export function codeStatement(persona: Persona, impact: PersonaImpact, stance: Stance): string {
  const moved = impact.lines.filter((l) => l.contribution !== 0);
  const good = moved.filter((l) => l.contribution > 0).sort((a, b) => b.contribution - a.contribution);
  const bad = moved.filter((l) => l.contribution < 0).sort((a, b) => a.contribution - b.contribution);
  const open = STANCE_OPENING[stance];
  const nothingElse = `As a ${persona.label.toLowerCase()}, nothing else in it changes much for me.`;
  if (stance === "support" && good[0]) {
    const first = `${open} because ${good[0].text}.`;
    if (bad[0]) return `${first} I do worry that ${bad[0].text}.`;
    return good[1] ? `${first} It also helps that ${good[1].text}.` : `${first} ${nothingElse}`;
  }
  if (stance === "oppose" && bad[0]) {
    const first = `${open} because ${bad[0].text}.`;
    if (good[0]) return `${first} I do like that ${good[0].text}.`;
    return bad[1] ? `${first} It also hurts that ${bad[1].text}.` : `${first} ${nothingElse}`;
  }
  if (stance !== "unsure") return plainStatement(stance, "");
  if (good[0] && bad[0]) return `${open} yet. ${cap(good[0].text)}, but ${bad[0].text}.`;
  if (good[0]) return `${open} yet. ${cap(good[0].text)}, which helps, but it is not enough to decide.`;
  if (bad[0]) return `${open} yet. ${cap(bad[0].text)}, which worries me, but it is not enough to decide.`;
  return `${open} yet. As a ${persona.label.toLowerCase()}, I do not see it changing the things I care about most.`;
}

/** A statement for when only the stance and the main reason are known. */
export function plainStatement(stance: Stance, reason: string): string {
  const r = reason.trim().replace(/[.!?]+$/, "");
  if (!r) return `${STANCE_OPENING[stance]}${stance === "unsure" ? " yet" : ""}. It does not change the things I care about most.`;
  return stance === "unsure" ? `${STANCE_OPENING.unsure} yet. The main thing for me is that ${r}.` : `${STANCE_OPENING[stance]} because ${r}. That is the main thing for me.`;
}

/** The plan in words with no numbers in it, for the model's context. */
export function planSummary(modifiers: WorldModifier[], areaName: string): string {
  const kinds = Array.from(new Set((modifiers ?? []).map((m) => kindLabel(m).toLowerCase())));
  return kinds.length ? `Changes proposed in ${areaName}: ${kinds.join(", ")}.` : `No changes are proposed in ${areaName} yet.`;
}

export const MAX_STATEMENT_CHARS = 420;
const sentenceCount = (text: string) => (text.match(/[.!?]+(?=\s|$)/g) ?? []).length;

export function statementPrompt(input: { persona: Persona; stance: Stance; reason: string; facts: Pick<TownFact, "label">[]; planSummary: string }): string {
  const { persona, stance } = input;
  return [
    `Write what a simulated resident says at a town hall about a city plan. The resident is a ${persona.label.toLowerCase()}. ${persona.profile}`,
    `Their position is already decided and you must not change it: ${stance}. Start with exactly these words: "${STANCE_OPENING[stance]}".`,
    `Write exactly two short sentences in the first person, plain everyday English, no names, no lists, no quotation marks, no dashes.`,
    `Rules: use ONLY the numbers in the facts below, written exactly as given. Do not calculate or invent any number, date, price or count. Do not mention anything that is not in the facts or the plan.`,
    input.reason ? `Their main reason: ${input.reason}.` : `Nothing they care about most has changed.`,
    `Plan: ${input.planSummary || "not described"}`,
    input.facts.length ? `Facts:` : `Facts: none. Use no numbers at all.`,
    ...input.facts.map((f) => `- ${f.label}`),
  ].join("\n");
}

export interface StatementCheck { ok: boolean; why?: string }

/** Is a model-written statement usable: right opening, two sentences at most, and no number outside the facts? */
export function checkStatement(text: string, stance: Stance, factValues: number[]): StatementCheck {
  const t = text.trim();
  if (!t) return { ok: false, why: "it returned an empty answer" };
  if (t.length > MAX_STATEMENT_CHARS) return { ok: false, why: "its text was too long" };
  if (!t.toLowerCase().startsWith(STANCE_OPENING[stance].toLowerCase())) return { ok: false, why: "its text did not keep the position decided by code" };
  if (sentenceCount(t) > 2) return { ok: false, why: "its text was longer than two sentences" };
  const nums = checkNumbers(t, factValues);
  if (!nums.ok) return { ok: false, why: `its text used numbers that are not in the fact list (${nums.unsupported.slice(0, 4).join(", ")})` };
  return { ok: true };
}

// ---- The town hall ---------------------------------------------------------------------------

export interface PersonaView {
  persona: Persona;
  impact: PersonaImpact;
  stance: Stance;
  total: number;
  /** The biggest reason as a plain clause; empty when nothing moved. */
  reason: string;
  reasonMeasure: MeasureId | null;
  facts: TownFact[];
  statement: string;
}

/** All five residents for one plan. Same inputs always give the same output. */
export function townhall(baseline: TownResult | null, plan: TownResult | null, modifiers: WorldModifier[]): PersonaView[] {
  return PERSONAS.map((persona) => {
    const impact = personalImpact(persona, baseline, plan, modifiers);
    const s = stanceOf(persona, impact);
    return {
      persona, impact, stance: s.stance, total: s.total, reason: s.reason?.text ?? "", reasonMeasure: s.reason?.measure ?? null,
      facts: facts(persona, impact), statement: codeStatement(persona, impact, s.stance),
    };
  });
}

/** Changes when the stance or any number behind it changes. */
export const viewKey = (v: PersonaView) => `${v.persona.id}|${v.stance}|${v.impact.lines.map((l) => l.value).join(",")}`;

export interface StanceChange {
  personaId: PersonaId;
  label: string;
  from: Stance;
  to: Stance;
  /** The measure that moved this resident the most in the direction they went. */
  measure: MeasureId | null;
  why: string;
}

const ORDER: Record<Stance, number> = { oppose: 0, unsure: 1, support: 2 };
const STANCE_WORD: Record<Stance, string> = { support: "support", oppose: "oppose", unsure: "unsure" };
const shown = (l: ImpactLine) => `${l.value > 0 && l.unit ? "+" : ""}${l.value}${l.unit}`;

/** Who changed their mind between two versions of a plan, and the number that moved them. */
export function diff(before: PersonaView[], after: PersonaView[]): StanceChange[] {
  const out: StanceChange[] = [];
  for (const a of after) {
    const b = before.find((x) => x.persona.id === a.persona.id);
    if (!b || b.stance === a.stance) continue;
    const dir = Math.sign(ORDER[a.stance] - ORDER[b.stance]);
    let top: { was: ImpactLine; now: ImpactLine; delta: number } | null = null;
    for (const now of a.impact.lines) {
      const was = b.impact.lines.find((l) => l.measure === now.measure);
      if (!was) continue;
      const delta = (now.contribution - was.contribution) * dir;
      if (delta > 0 && (top === null || delta > top.delta)) top = { was, now, delta };
    }
    const move = `${a.persona.label} moved from ${STANCE_WORD[b.stance]} to ${STANCE_WORD[a.stance]}.`;
    out.push({
      personaId: a.persona.id, label: a.persona.label, from: b.stance, to: a.stance, measure: top?.now.measure ?? null,
      why: top ? `${move} ${top.now.label} went from ${shown(top.was)} to ${shown(top.now)}.` : move,
    });
  }
  return out;
}
