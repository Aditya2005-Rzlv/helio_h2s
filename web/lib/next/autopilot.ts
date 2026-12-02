// Autopilot: a budgeted search for the changes that reach a goal.
//
// Pure and engine-agnostic. The caller injects `simulate(modifiers, shocks)`; in the workspace that
// is the same request the Run button sends, in a check it is the engine called directly. Nothing
// here is random: the same goal, candidates and simulator always give the same steps.

import type { WorldModifier, WorldState, Shock } from "@/lib/compass/world/types";
import { buildModifier } from "@/lib/compass/flow/scenario";
import { DISTRICT_BUDGET_USD } from "@/lib/compass/finance/intervention";
import { convertFromUsd, formatMoney } from "@/lib/compass/finance/currency";
import { buildKindModifier, componentsOf, KIND_META, type ModifierKind } from "./kinds";
import { distM, squareAt, type LngLat } from "./geo";

// ---- Metrics ---------------------------------------------------------------------------------

/** The part of a simulation result the search reads. A full ScenarioResult satisfies it. */
export interface SimYear {
  heatExposureIndex: number;
  transportCO2Tonnes: number;
}
export interface SimResult {
  summary: { cumulativeCO2AvoidedTonnes: number };
  timeline: SimYear[];
  baselineTimeline: SimYear[];
}
export type Simulate<R extends SimResult = SimResult> = (modifiers: WorldModifier[], shocks: Shock[]) => Promise<R>;

export type MetricId = "heat" | "heat_decade" | "co2";

/** One metric read from one result: the level with the plan and the level with no plan. */
export interface Reading {
  baseline: number;
  value: number;
}

export interface MetricInfo {
  label: string;
  /** Used inside a sentence: "cut heat exposure". */
  noun: string;
  /** Unit of an absolute change in this metric. */
  unit: string;
  plain: string;
  read: (r: SimResult) => Reading;
}

const last = <T,>(xs: T[]): T | undefined => xs[xs.length - 1];
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export const METRICS: Record<MetricId, MetricInfo> = {
  heat: {
    label: "Heat exposure",
    noun: "heat exposure",
    unit: "index points",
    plain: "Heat felt by people walking and cycling in the last simulated year, against the same year with no plan. This is the Heat exposure figure in the header.",
    read: (r) => ({ baseline: last(r.baselineTimeline)?.heatExposureIndex ?? 0, value: last(r.timeline)?.heatExposureIndex ?? 0 }),
  },
  heat_decade: {
    label: "Heat exposure, all years",
    noun: "heat exposure across all years",
    unit: "index points",
    plain: "Heat felt by people walking and cycling, added up over every simulated year, against the same years with no plan.",
    read: (r) => ({ baseline: sum(r.baselineTimeline.map((y) => y.heatExposureIndex)), value: sum(r.timeline.map((y) => y.heatExposureIndex)) }),
  },
  co2: {
    label: "CO2",
    noun: "CO2",
    unit: "tonnes",
    plain: "Transport CO2 over all simulated years with no plan, less the CO2 the plan avoids (travel, solar and EV charging). The amount cut is the CO2 avoided figure in the header.",
    read: (r) => {
      const baseline = sum(r.baselineTimeline.map((y) => y.transportCO2Tonnes));
      return { baseline, value: baseline - r.summary.cumulativeCO2AvoidedTonnes };
    },
  },
};

export const METRIC_IDS = Object.keys(METRICS) as MetricId[];

export const readMetrics = (r: SimResult): Record<MetricId, Reading> =>
  Object.fromEntries(METRIC_IDS.map((id) => [id, METRICS[id].read(r)])) as Record<MetricId, Reading>;

// ---- Goals -----------------------------------------------------------------------------------

/** What to move and how far. Exactly one of `targetChangePct` and `target` is set. */
export interface Aim {
  metric: MetricId;
  direction: "decrease" | "increase";
  /** Change wanted, as a percentage of the level with no plan. */
  targetChangePct?: number;
  /** Change wanted in the metric's own unit (tonnes of CO2, heat index points). */
  target?: number;
}

export interface Goal extends Aim {
  budgetUsd: number;
  /** Set by parseGoal when the sentence named no budget and the district budget was used. */
  budgetAssumed?: boolean;
}

const usesPct = (aim: Aim) => aim.targetChangePct != null;

/** The level the aim asks for, in the unit `progress` reports. */
export const targetOf = (aim: Aim): number => (usesPct(aim) ? aim.targetChangePct! : aim.target ?? 0);

/** How far a reading has moved toward the aim: percent of the no-plan level, or the metric's unit. */
export function progress(aim: Aim, reading: Reading): number {
  const moved = aim.direction === "decrease" ? reading.baseline - reading.value : reading.value - reading.baseline;
  if (!usesPct(aim)) return moved;
  return reading.baseline !== 0 ? (moved / Math.abs(reading.baseline)) * 100 : 0;
}

export const progressOf = (aim: Aim, result: SimResult): number => progress(aim, METRICS[aim.metric].read(result));

const REACH_EPS = 1e-9;
export const reaches = (aim: Aim, value: number): boolean => value >= targetOf(aim) - REACH_EPS;

const num = (x: number, digits = 1) => {
  const r = Number(x.toFixed(digits));
  return (Object.is(r, -0) ? 0 : r).toLocaleString("en-US", { maximumFractionDigits: digits });
};

/** A change in the aim's unit as words: "2.3 points" or "140 tonnes". */
export function amountText(aim: Aim, x: number): string {
  if (usesPct(aim)) return `${num(x)} ${Math.abs(Number(x.toFixed(1))) === 1 ? "point" : "points"}`;
  return aim.metric === "co2" ? `${num(x, Math.abs(x) < 10 ? 1 : 0)} tonnes` : `${num(x, 0)} index points`;
}

/** A level in the aim's unit as words: "12.4%" or "140 tonnes". */
export function levelText(aim: Aim, x: number): string {
  if (usesPct(aim)) return `${num(x)}%`;
  return aim.metric === "co2" ? `${num(x, Math.abs(x) < 10 ? 1 : 0)} tonnes` : `${num(x, 0)} index points`;
}

/** The goal as one plain sentence. */
export function goalText(goal: Goal, money: (usd: number) => string = defaultMoney): string {
  const verb = goal.direction === "decrease" ? "Cut" : "Raise";
  return `${verb} ${METRICS[goal.metric].noun} by ${levelText(goal, targetOf(goal))} for at most ${money(goal.budgetUsd)}`;
}

/** US dollars with a compact suffix, used when the caller gives no formatter. */
export function defaultMoney(usd: number): string {
  return formatMoney(usd, "USD").replace(/^\$/, "US$");
}

const METRIC_WORDS: [MetricId, RegExp][] = [
  ["co2", /\b(co2|carbon|emissions?|greenhouse)\b/],
  ["heat", /\b(heat|hot|hotter|cool|cooler|cooling|shade|shaded)\b/],
];
const ALL_YEARS = /\b(all years|every year|each year|whole decade|over the decade|across the decade|ten years|10 years)\b/;
const INCREASE = /\b(raise|increase|grow|boost|add to|more)\b/;
const AVOID = /\b(avoid|avoided|save|saved|saving|cut|reduce|lower|less|drop|trim|shrink)\b/;
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mil: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };
const CURRENCY = "(s\\$|sg\\$|us\\$|sgd|usd|\\$)";
const AMOUNT = "(\\d[\\d,]*(?:\\.\\d+)?)\\s*(k|thousand|million|mil|mn|m|billion|bn|b)?\\b";
const MONEY_BEFORE = new RegExp(`${CURRENCY}\\s*${AMOUNT}`);
const MONEY_AFTER = new RegExp(`${AMOUNT}\\s*(sgd|usd|dollars)\\b`);
/** "under 5m" with no currency: only read as money when it carries a k / m / million suffix. */
const MONEY_BARE = /\b(?:under|below|within|at most|up to|less than|budget(?: of)?)\s+(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|million|mil|mn|m|billion|bn|b)\b/;

const toNumber = (digits: string, scale?: string) => Number(digits.replace(/,/g, "")) * (scale ? SCALE[scale] ?? 1 : 1);

/**
 * Read a goal from one sentence, for example "cut heat exposure 20% for under S$5M".
 * A fixed set of patterns, no model. Returns null when no metric or no amount can be read.
 * A bare "$" is read as Singapore dollars; with no budget the district budget is used.
 */
export function parseGoal(text: string): Goal | null {
  let t = ` ${String(text ?? "").toLowerCase().replace(/₂/g, "2").replace(/\s+/g, " ").trim()} `;
  if (t.trim().length < 3) return null;

  let budgetUsd: number | null = null;
  const before = t.match(MONEY_BEFORE);
  const after = before ? null : t.match(MONEY_AFTER);
  const bare = before || after ? null : t.match(MONEY_BARE);
  if (before) {
    const amount = toNumber(before[2], before[3]);
    budgetUsd = /us|usd/.test(before[1]) ? amount : amount / convertFromUsd(1, "SGD");
    t = t.replace(before[0], " ");
  } else if (after) {
    const amount = toNumber(after[1], after[2]);
    budgetUsd = after[3] === "usd" ? amount : amount / convertFromUsd(1, "SGD");
    t = t.replace(after[0], " ");
  } else if (bare) {
    budgetUsd = toNumber(bare[1], bare[2]) / convertFromUsd(1, "SGD");
    t = t.replace(bare[0], " ");
  }
  if (budgetUsd != null && !(budgetUsd > 0 && Number.isFinite(budgetUsd))) return null;

  const found = METRIC_WORDS.find(([, re]) => re.test(t));
  if (!found) return null;
  const metric: MetricId = found[0] === "heat" && ALL_YEARS.test(t) ? "heat_decade" : found[0];

  const direction: Goal["direction"] = INCREASE.test(t) && !AVOID.test(t) ? "increase" : "decrease";

  const pct = t.match(/(\d+(?:\.\d+)?)\s*(%|percent|per cent)/);
  const tonnes = metric === "co2" ? t.match(/(\d[\d,]*(?:\.\d+)?)\s*(k|thousand)?\s*(t|tonnes?|tons?)\b/) : null;
  const aim: Aim = { metric, direction };
  if (pct) {
    const v = Number(pct[1]);
    if (!(v > 0 && v <= 100)) return null;
    aim.targetChangePct = v;
  } else if (tonnes) {
    const v = toNumber(tonnes[1], tonnes[2]);
    if (!(v > 0)) return null;
    aim.target = v;
  } else return null;

  return budgetUsd != null ? { ...aim, budgetUsd: Math.round(budgetUsd) } : { ...aim, budgetUsd: DISTRICT_BUDGET_USD, budgetAssumed: true };
}

// ---- Candidate sites -------------------------------------------------------------------------

/** A travel corridor of the area, as the baseline diagnosis lists them. */
export interface AreaCorridor {
  id: string;
  from: string;
  to: string;
  fromPos: LngLat;
  toPos: LngLat;
  tripsPerDay: number;
  distKm: number;
  /** Trips x distance x unshaded heat: how much walking in the sun the corridor carries. */
  shadeDeficit?: number;
}

export interface AreaRoof {
  name: string;
  pos: LngLat;
  /** Measured solar capacity the roof can hold, when known. */
  kwp?: number;
  areaM2?: number;
}

export interface AreaData {
  corridors: AreaCorridor[];
  roofs: AreaRoof[];
  /** First year the candidate changes exist. */
  builtYear: number;
}

export interface Candidate {
  id: string;
  kind: ModifierKind;
  label: string;
  /** Where it goes, in words. */
  where: string;
  modifier: WorldModifier;
  costUsd: number;
  /** True when the change has no effect the simulation models (a rooftop farm). */
  inert: boolean;
}

/** Kinds built from the engine's capability presets, as the chat editor builds them. */
const KIND_CAPS: Partial<Record<ModifierKind, string[]>> = {
  trees: ["adds_shade"],
  covered_walkway: ["rain_protection", "walk_link"],
  solar: ["solar_canopy"],
};

const TREES_MAX_M = 1200;
const WALKWAY_M = 300;
const GREEN_STREET_M = 600;
const FARM_SIDE_M = 30;
const SITES = { trees: 4, covered_walkway: 3, road_to_green: 2, solar: 2, rooftop_farm: 1 };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
const lerp = (a: LngLat, b: LngLat, t: number): LngLat => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const validPos = (p: unknown): p is LngLat => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** A stretch of the straight line between a corridor's two stops: `lengthM` long, centred at `at` (0..1). */
function stretch(c: AreaCorridor, lengthM: number, at: number): { type: "LineString"; coordinates: LngLat[] } {
  const total = Math.max(1, distM(c.fromPos, c.toPos));
  const half = Math.min(1, lengthM / total) / 2;
  const mid = Math.min(1 - half, Math.max(half, at));
  return { type: "LineString", coordinates: [lerp(c.fromPos, c.toPos, mid - half), lerp(c.fromPos, c.toPos, mid + half)] };
}

function make(kind: ModifierKind, geometry: WorldModifier["geometry"], builtYear: number, id: string, where: string): Candidate {
  const label = `${KIND_META[kind].label} ${where}`;
  const caps = KIND_CAPS[kind];
  const built = caps ? buildModifier({ geometry, capabilityIds: caps, costTier: "med", builtYear, label }) : buildKindModifier(kind, geometry, builtYear, label);
  const modifier: WorldModifier = { ...built, id, kind, metadata: { ...built.metadata, createdBy: "optimizer" } };
  return { id, kind, label, where, modifier, costUsd: modifier.economics.capexUsd, inert: componentsOf(modifier).length === 0 };
}

/**
 * About twelve candidate changes for an area, placed from the area's own data: shade trees,
 * covered walkways and green streets on the corridors that carry the most walking in the sun,
 * solar panels and a rooftop farm on its largest roofs. The list and every id are fixed by the
 * input, so the same area always gives the same candidates in the same order.
 */
export function candidateSites(area: AreaData): Candidate[] {
  const seen = new Set<string>();
  const corridors = area.corridors
    .filter((c) => validPos(c.fromPos) && validPos(c.toPos) && distM(c.fromPos, c.toPos) > 50)
    .map((c, i) => ({ c, i, weight: c.shadeDeficit ?? c.tripsPerDay * c.distKm }))
    .sort((a, b) => b.weight - a.weight || a.i - b.i)
    .map((x) => x.c)
    // The same pair of stops in the other direction is the same street.
    .filter((c) => {
      const key = [c.from, c.to].sort().join("|");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const roofs = area.roofs
    .filter((r) => validPos(r.pos))
    .map((r, i) => ({ r, i }))
    // Roofs with measured solar capacity first, then by floor area.
    .sort((a, b) => (b.r.kwp ?? -1) - (a.r.kwp ?? -1) || (b.r.areaM2 ?? 0) - (a.r.areaM2 ?? 0) || a.i - b.i)
    .map((x) => x.r);

  const year = area.builtYear;
  const out: Candidate[] = [];
  const street = (c: AreaCorridor) => `between ${c.from} and ${c.to}`;
  const key = (c: AreaCorridor) => slug(c.id);

  for (const c of corridors.slice(0, SITES.trees)) out.push(make("trees", stretch(c, TREES_MAX_M, 0.5), year, `auto_trees_${key(c)}`, street(c)));
  for (const c of corridors.slice(0, SITES.covered_walkway)) out.push(make("covered_walkway", stretch(c, WALKWAY_M, 0), year, `auto_walkway_${key(c)}`, `from ${c.from} toward ${c.to}`));
  for (const c of corridors.slice(0, SITES.road_to_green)) out.push(make("road_to_green", stretch(c, GREEN_STREET_M, 0.5), year, `auto_green_${key(c)}`, street(c)));
  for (const r of roofs.slice(0, SITES.solar)) out.push(make("solar", { type: "Point", coordinates: r.pos }, year, `auto_solar_${slug(r.name)}`, `on ${r.name}`));
  for (const r of roofs.slice(0, SITES.rooftop_farm)) out.push(make("rooftop_farm", squareAt(r.pos, FARM_SIDE_M), year, `auto_farm_${slug(r.name)}`, `on ${r.name}`));

  const ids = new Set<string>();
  return out.filter((c) => (ids.has(c.id) ? false : (ids.add(c.id), true)));
}

/**
 * Area data read straight from a world: its corridors ranked by walking in the sun (the ranking
 * the baseline diagnosis shows) and its roofs with measured solar capacity.
 */
export function areaDataFromWorld(world: WorldState, builtYear: number, corridorCount = 8): AreaData {
  const nodes = new Map(world.nodes.map((n) => [n.id, n]));
  const corridors: AreaCorridor[] = [];
  for (const e of world.edges) {
    const from = nodes.get(e.from), to = nodes.get(e.to);
    if (!from || !to) continue;
    corridors.push({
      id: e.id,
      from: from.name,
      to: to.name,
      fromPos: [from.lng, from.lat],
      toPos: [to.lng, to.lat],
      tripsPerDay: Math.round(e.totalTripsDaily),
      distKm: e.distKm,
      shadeDeficit: Math.round(e.totalTripsDaily * e.distKm * e.attrs.heatExposure * (1 - e.attrs.shadeScore)),
    });
  }
  corridors.sort((a, b) => (b.shadeDeficit ?? 0) - (a.shadeDeficit ?? 0));
  const roofs: AreaRoof[] = world.nodes
    .filter((n) => n.type === "building" && (n.attrs.solarKwp ?? 0) > 0)
    .map((n) => ({ name: n.name, pos: [n.lng, n.lat] as LngLat, kwp: n.attrs.solarKwp }));
  return { corridors: corridors.slice(0, corridorCount), roofs, builtYear };
}

// ---- Search ----------------------------------------------------------------------------------

export interface Trial {
  candidateId: string;
  /** Movement toward the goal from adding this change to the plan so far (goal's unit). */
  gain: number;
  costUsd: number;
  gainPerDollar: number;
}

export interface Swap {
  /** Candidate taken out of the plan. */
  out: string;
  /** Candidate put in its place, or null when the plan reaches the goal without a replacement. */
  in: string | null;
  savedUsd: number;
}

export interface Reason {
  candidateId: string;
  label: string;
  text: string;
}

export type StopReason = "reached" | "budget" | "no_gain" | "no_candidates" | "stopped";

export interface AutopilotStep {
  /** 0 is the starting plan; each later step is one round of trials. */
  step: number;
  phase: "start" | "search" | "swap" | "done";
  tried: Trial[];
  /** Candidates left out of this round because they cost more than the budget left. */
  unaffordable: string[];
  chosen: string | null;
  /** The whole plan so far: the starting plan followed by the chosen changes. */
  plan: WorldModifier[];
  /** Ids of the candidates in the plan, in the order they sit in it. */
  added: string[];
  /** Movement toward the goal with the plan so far (goal's unit: percent, or tonnes / index points). */
  metricValue: number;
  targetValue: number;
  reading: Reading;
  spentUsd: number;
  reached: boolean;
  /** Simulations run so far. */
  simulations: number;
  /** One sentence describing this step. */
  note: string;
  swaps?: Swap[];
  done?: true;
  stop?: StopReason;
  /** Final step only: why each chosen change is in the plan. */
  reasons?: Reason[];
  /** Final step only: why the first two changes left out were left out. */
  rejected?: Reason[];
}

export interface AutopilotOptions {
  /** Changes already in the plan. They stay, and their cost is not counted against the budget. */
  startPlan?: WorldModifier[];
  /** Asked before every simulation; return true to end the search early. */
  shouldStop?: () => boolean;
  /** Formats US dollars for the sentences in notes and reasons. */
  money?: (usd: number) => string;
  /** Optional: order a round's affordable options and return the ones worth simulating. */
  preRank?: (candidates: Candidate[], plan: WorldModifier[], shocks: Shock[], aim: Aim) => Candidate[];
}

const GAIN_EPS = 1e-9;
const perDollar = (gain: number, costUsd: number) => gain / Math.max(1, costUsd);

/** Best value first: gain per dollar, then the cheaper change, then the candidate list's order. */
function rank(trials: Trial[], order: Map<string, number>): Trial[] {
  return [...trials].sort((a, b) => b.gainPerDollar - a.gainPerDollar || a.costUsd - b.costUsd || (order.get(a.candidateId) ?? 0) - (order.get(b.candidateId) ?? 0));
}

/**
 * Greedy search toward a goal within a budget.
 *
 * Each round simulates every remaining affordable candidate added to the plan so far and keeps the
 * one with the most gain per dollar. It stops when the goal is reached, when nothing affordable is
 * left, or when nothing helps. If the goal was reached, one swap pass then tries to drop each
 * chosen change, or replace it with a cheaper unused one, wherever the plan still reaches the goal.
 * A step is yielded after the starting simulation, after every round, after the swap pass, and at
 * the end with the reasons.
 */
export async function* autopilot(
  goal: Goal,
  candidates: Candidate[],
  simulate: Simulate,
  shocks: Shock[] = [],
  options: AutopilotOptions = {}
): AsyncGenerator<AutopilotStep, void, void> {
  const money = options.money ?? defaultMoney;
  const startPlan = options.startPlan ?? [];
  const stopNow = () => options.shouldStop?.() === true;
  const metric = METRICS[goal.metric];
  const target = targetOf(goal);
  const order = new Map(candidates.map((c, i) => [c.id, i]));
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const startIds = new Set(startPlan.map((m) => m.id));

  let remaining = candidates.filter((c) => !startIds.has(c.id));
  let added: Candidate[] = [];
  let simulations = 0;
  let spent = 0;
  const planOf = (list: Candidate[]) => [...startPlan, ...list.map((c) => c.modifier)];
  const run = async (list: Candidate[]) => {
    simulations++;
    const reading = metric.read(await simulate(planOf(list), shocks));
    return { reading, value: progress(goal, reading) };
  };

  const chosenIn = new Map<string, { round: number; trial: Trial }>();
  const firstTrial = new Map<string, Trial>();
  const swappedIn = new Map<string, Swap>();
  const droppedBySwap = new Map<string, Swap>();

  let current = await run(added);
  let step = 0;
  let stop: StopReason | null = null;

  const snapshot = (phase: AutopilotStep["phase"], extra: Partial<AutopilotStep> & { note: string }): AutopilotStep => ({
    step,
    phase,
    tried: [],
    unaffordable: [],
    chosen: null,
    plan: planOf(added),
    added: added.map((c) => c.id),
    metricValue: current.value,
    targetValue: target,
    reading: current.reading,
    spentUsd: spent,
    reached: reaches(goal, current.value),
    simulations,
    ...extra,
  });

  const verb = goal.direction === "decrease" ? "cut" : "rise";
  const nowText = () => `${metric.label}: ${levelText(goal, current.value)} ${verb} against a target of ${levelText(goal, target)}`;

  yield snapshot("start", {
    note: startPlan.length ? `Starting from the ${startPlan.length} ${startPlan.length === 1 ? "change" : "changes"} already in the plan. ${nowText()}.` : `Starting from an empty plan. ${nowText()}.`,
  });

  if (reaches(goal, current.value)) stop = "reached";
  else if (!remaining.length) stop = "no_candidates";

  while (!stop) {
    if (stopNow()) {
      stop = "stopped";
      break;
    }
    const affordable = remaining.filter((c) => spent + c.costUsd <= goal.budgetUsd);
    const unaffordable = remaining.filter((c) => spent + c.costUsd > goal.budgetUsd).map((c) => c.id);
    if (!affordable.length) {
      stop = remaining.length ? "budget" : "no_candidates";
      break;
    }

    step++;
    const trials: Trial[] = [];
    const outcome = new Map<string, { reading: Reading; value: number }>();
    const toTry = options.preRank ? options.preRank(affordable, planOf(added), shocks, goal) : affordable;
    for (const c of toTry) {
      if (stopNow()) break;
      const res = c.inert ? current : await run([...added, c]);
      outcome.set(c.id, res);
      const gain = res.value - current.value;
      const trial: Trial = { candidateId: c.id, gain, costUsd: c.costUsd, gainPerDollar: perDollar(gain, c.costUsd) };
      trials.push(trial);
      if (!firstTrial.has(c.id)) firstTrial.set(c.id, trial);
    }
    if (trials.length < toTry.length) {
      step--;
      stop = "stopped";
      break;
    }

    const ranked = rank(trials, order);
    const best = ranked.find((t) => t.gain > GAIN_EPS);
    if (!best) {
      stop = "no_gain";
      yield snapshot("search", { tried: ranked, unaffordable, note: `Round ${step}: tried ${trials.length} ${trials.length === 1 ? "change" : "changes"}. None of them moves ${metric.noun} toward the goal.` });
      break;
    }

    const pick = byId.get(best.candidateId)!;
    added = [...added, pick];
    remaining = remaining.filter((c) => c.id !== pick.id);
    spent += pick.costUsd;
    current = outcome.get(pick.id)!;
    chosenIn.set(pick.id, { round: step, trial: best });
    const runnerUp = ranked.find((t) => t.candidateId !== best.candidateId && t.gain > GAIN_EPS);
    yield snapshot("search", {
      tried: ranked,
      unaffordable,
      chosen: pick.id,
      note:
        `Round ${step}: tried ${trials.length} ${trials.length === 1 ? "change" : "changes"}, chose ${pick.label} because it gives the most for the money: ${amountText(goal, best.gain)} for ${money(pick.costUsd)}` +
        (runnerUp ? `, ahead of ${byId.get(runnerUp.candidateId)!.label}.` : "."),
    });
    if (reaches(goal, current.value)) stop = "reached";
  }

  // Swap pass: only when the goal is reached, and only moves that keep it reached for less money.
  if (stop === "reached" && added.length) {
    const swaps: Swap[] = [];
    let interrupted = false;
    for (const original of [...added]) {
      if (interrupted) break;
      const slot = added.findIndex((c) => c.id === original.id);
      if (slot < 0) continue;
      const cheaper = remaining
        .filter((c) => !c.inert && c.costUsd < original.costUsd)
        .sort((a, b) => a.costUsd - b.costUsd || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
      const options: (Candidate | null)[] = [null, ...cheaper];
      for (const replacement of options) {
        if (stopNow()) {
          interrupted = true;
          break;
        }
        const trial = replacement ? added.map((c, i) => (i === slot ? replacement : c)) : added.filter((_, i) => i !== slot);
        const res = await run(trial);
        if (!reaches(goal, res.value)) continue;
        const swap: Swap = { out: original.id, in: replacement?.id ?? null, savedUsd: original.costUsd - (replacement?.costUsd ?? 0) };
        swaps.push(swap);
        droppedBySwap.set(original.id, swap);
        if (replacement) swappedIn.set(replacement.id, swap);
        added = trial;
        remaining = [...remaining.filter((c) => c.id !== replacement?.id), original];
        spent -= swap.savedUsd;
        current = res;
        break;
      }
    }
    step++;
    const saved = swaps.reduce((s, x) => s + x.savedUsd, 0);
    yield snapshot("swap", {
      swaps,
      note: swaps.length
        ? `Checked for a cheaper way to reach the goal: ${swaps.map((s) => (s.in ? `replaced ${byId.get(s.out)!.label} with ${byId.get(s.in)!.label}` : `removed ${byId.get(s.out)!.label}, which the goal does not need`)).join("; ")}. Saved ${money(saved)}.`
        : "Checked for a cheaper way to reach the goal by removing or replacing each chosen change. None was found.",
    });
    if (interrupted) stop = "stopped";
  }

  const reasons: Reason[] = added.map((c) => {
    const pick = chosenIn.get(c.id);
    const swap = swappedIn.get(c.id);
    const text = swap
      ? `Put in during the cheaper-plan check in place of ${byId.get(swap.out)!.label}: the plan still reaches the goal and costs ${money(swap.savedUsd)} less.`
      : pick
        ? `Best value in round ${pick.round}: ${amountText(goal, pick.trial.gain)} ${goal.direction === "decrease" ? "off" : "added to"} ${metric.noun} for ${money(c.costUsd)}.`
        : "Part of the plan.";
    return { candidateId: c.id, label: c.label, text };
  });

  const inPlan = new Set(added.map((c) => c.id));
  const leftOut = candidates.filter((c) => !inPlan.has(c.id) && !startIds.has(c.id));
  const weakestPick = Math.min(...[...chosenIn.values()].map((p) => p.trial.gainPerDollar));
  const per100k = (t: Trial) => amountText(goal, t.gainPerDollar * 100_000);
  const rejectedOrder = [
    ...rank(leftOut.filter((c) => firstTrial.has(c.id)).map((c) => firstTrial.get(c.id)!), order).map((t) => byId.get(t.candidateId)!),
    ...leftOut.filter((c) => !firstTrial.has(c.id)),
  ];
  const rejected: Reason[] = rejectedOrder.slice(0, 2).map((c) => {
    const t = firstTrial.get(c.id);
    const swap = droppedBySwap.get(c.id);
    let text: string;
    if (swap) text = swap.in ? `Chosen at first, then replaced by ${byId.get(swap.in)!.label}, which reaches the goal for ${money(swap.savedUsd)} less.` : `Chosen at first, then removed: the plan reaches the goal without it, saving ${money(swap.savedUsd)}.`;
    else if (c.inert) text = `The simulation models no effect of this change on travel or energy, so it cannot move ${metric.noun}.`;
    else if (!t) text = `Never tried: at ${money(c.costUsd)} it cost more than the budget left.`;
    else if (t.gain < -GAIN_EPS) text = `It moved ${metric.noun} the wrong way by ${amountText(goal, -t.gain)} when tried.`;
    else if (t.gain <= GAIN_EPS) text = `It did not move ${metric.noun} when tried.`;
    else if (stop === "reached") text = `It helps (${per100k(t)} per ${money(100_000)}), but the goal was reached before it was needed${Number.isFinite(weakestPick) && t.gainPerDollar < weakestPick ? " and the chosen changes gave more for the money" : ""}.`;
    else if (spent + c.costUsd > goal.budgetUsd) text = `It helps (${per100k(t)} per ${money(100_000)}), but at ${money(c.costUsd)} it does not fit in the budget left.`;
    else text = `It helped when first tried (${per100k(t)} per ${money(100_000)}), but not once the chosen changes were in place.`;
    return { candidateId: c.id, label: c.label, text };
  });

  const reached = reaches(goal, current.value);
  const end: Record<StopReason, string> = {
    reached: `Goal reached with ${added.length} ${added.length === 1 ? "change" : "changes"} for ${money(spent)}. ${nowText()}.`,
    budget: `Stopped: none of the remaining changes fits in the ${money(Math.max(0, goal.budgetUsd - spent))} left. ${nowText()}.`,
    no_gain: `Stopped: none of the remaining changes moves ${metric.noun} any further. ${nowText()}.`,
    no_candidates: `Stopped: every candidate change has been used. ${nowText()}.`,
    stopped: `Stopped before the search finished. ${nowText()}.`,
  };
  const finalStop: StopReason = reached ? "reached" : stop ?? "no_candidates";
  step++;
  yield snapshot("done", { done: true, stop: finalStop, reasons, rejected, note: startPlan.length && !added.length && reached ? `The plan already reaches the goal. ${nowText()}.` : end[finalStop] });
}

/** Run the search to its end and return the final step. */
export async function runAutopilot(goal: Goal, candidates: Candidate[], simulate: Simulate, shocks: Shock[] = [], options: AutopilotOptions = {}): Promise<AutopilotStep> {
  let final: AutopilotStep | null = null;
  for await (const s of autopilot(goal, candidates, simulate, shocks, options)) final = s;
  return final!;
}
