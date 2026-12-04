// Headline to simulation: turn a news headline into something HELIOS can run.
//
// Pure. There are only two allowed outcomes: a Singapore food import cut (a preset, or a custom
// cut built from the published categories and sources), or one of the city shock presets.
// A language model may suggest the reading, but validateParsed throws away anything outside the
// allowed lists and ranges, and parseHeadlineLocally gives a keyword reading with no model at all.

import { SHOCK_PRESETS } from "@/lib/compass/flow/scenario";
import { SG_CATEGORIES, SG_CATEGORY_IDS, SG_PARAMS, SG_PRESETS, type SgCategoryId, type SgCut } from "@/lib/food/sgImports";

export const MAX_HEADLINE_CHARS = 400;
export const MAX_CUTS = 8;
export const MAX_WEEKS = SG_PARAMS.maxWeeks.value;
export const ALL_IMPORTS = "all_imports";

export interface ParsedFood {
  kind: "food";
  /** A preset from SG_PRESETS when the cuts are exactly that preset, otherwise null (a custom cut). */
  presetId: string | null;
  cuts: SgCut[];
  /** 0 to 1: how sure the reader is. */
  confidence: number;
}
export interface ParsedCity {
  kind: "city";
  /** A preset from SHOCK_PRESETS. */
  presetId: string;
  confidence: number;
}
export type ParsedHeadline = ParsedFood | ParsedCity;

export const NOT_UNDERSTOOD = "This headline does not match a food import cut or a city shock that HELIOS can run.";

export const EXAMPLE_HEADLINES = [
  "Malaysia halts chicken exports as prices soar at home",
  "Major rice exporter bans exports to protect domestic supply",
  "Record heatwave grips Singapore as temperatures hit new highs",
  "Strait of Hormuz closed to tankers as oil prices surge",
];

// ---- The agent ---------------------------------------------------------------------------------

/** The news agent's name. It reads a headline, checks its own reading, asks, then runs the test. */
export const NEWS_AGENT = "Herald";

export type AgentStepState = "done" | "now" | "waiting" | "stopped";
export interface AgentStep {
  id: "read" | "check" | "confirm" | "run";
  label: string;
  state: AgentStepState;
  /** Who did the step: a model, code, or the person. */
  by: string;
  detail: string;
}

/**
 * The four things the agent does, as a trace. `reader` is null until a reading has come back;
 * `understood` says whether the checked reading is one HELIOS can run; `ran` is the test that ran.
 */
export function agentSteps(input: { loading: boolean; reader: "gemini" | "rules" | null; understood: boolean; readAs?: string; ran?: string | null }): AgentStep[] {
  const { loading, reader, understood } = input;
  const read: AgentStep = { id: "read", label: "Read the headline", by: reader === "gemini" ? "Gemini" : reader === "rules" ? "keyword reader" : "Gemini, or keywords without it", state: loading ? "now" : reader ? "done" : "waiting", detail: reader ? (input.readAs ?? "") : "Turns the headline into one food import cut or one city shock." };
  const check: AgentStep = { id: "check", label: "Check the reading", by: "code", state: !reader || loading ? "waiting" : understood ? "done" : "stopped", detail: !reader || loading ? "Throws away any food, source, preset or amount that is not on the allowed lists." : understood ? "Every part of the reading is on the allowed lists." : "Nothing HELIOS can run matched, so the agent stopped here." };
  const confirm: AgentStep = { id: "confirm", label: "Ask you", by: "you", state: !reader || loading || !understood ? "waiting" : input.ran ? "done" : "now", detail: input.ran ? "You agreed to the reading." : "Nothing runs until you agree. You can change the reading first." };
  const run: AgentStep = { id: "run", label: "Run the test", by: "simulation", state: input.ran ? "done" : "waiting", detail: input.ran ? input.ran : "Runs the event in the simulation and shows the result as a stress test." };
  return [read, check, confirm, run];
}

// ---- Allowed lists ---------------------------------------------------------------------------

export const sourcesFor = (category: SgCategoryId): { id: string; name: string }[] => [
  ...SG_CATEGORIES[category].imports.map((s) => ({ id: s.id, name: s.name })),
  { id: ALL_IMPORTS, name: "All import sources" },
];
const isCategory = (v: unknown): v is SgCategoryId => typeof v === "string" && (SG_CATEGORY_IDS as string[]).includes(v);
const cityPreset = (id: unknown) => SHOCK_PRESETS.find((p) => p.id === id);
const foodPreset = (id: unknown) => SG_PRESETS.find((p) => p.id === id);

const round2 = (v: number) => Math.round(v * 100) / 100;
const cutKey = (c: SgCut) => `${c.category}|${c.source}|${round2(c.cutShare)}|${round2(c.weeks)}`;
const sameCuts = (a: SgCut[], b: SgCut[]) => a.length === b.length && [...a.map(cutKey)].sort().join(";") === [...b.map(cutKey)].sort().join(";");
/** The preset whose cuts are exactly these, if any. */
export const presetMatching = (cuts: SgCut[]): string | null => SG_PRESETS.find((p) => sameCuts(p.cuts, cuts))?.id ?? null;

function cleanCut(raw: any): SgCut | null {
  if (!raw || typeof raw !== "object" || !isCategory(raw.category)) return null;
  if (typeof raw.source !== "string" || !sourcesFor(raw.category).some((s) => s.id === raw.source)) return null;
  const cutShare = raw.cutShare, weeks = raw.weeks;
  if (typeof cutShare !== "number" || !Number.isFinite(cutShare) || cutShare <= 0 || cutShare > 1) return null;
  if (typeof weeks !== "number" || !Number.isFinite(weeks) || weeks < 1 || weeks > MAX_WEEKS) return null;
  return { category: raw.category, source: raw.source, cutShare: round2(cutShare), weeks: Math.round(weeks) };
}

const cleanConfidence = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(1, round2(v))) : 0.5);

/**
 * Clean a reading (from a model, or from the edit form) against the allowed lists and ranges.
 * Returns null for an unknown kind, preset, food or source, for a share outside 0 to 1, for a
 * length outside 1 to 26 weeks, or when any one cut in a list is not allowed.
 */
export function validateParsed(raw: unknown): ParsedHeadline | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as any;
  const confidence = cleanConfidence(r.confidence);
  if (r.kind === "city") {
    const p = cityPreset(r.presetId);
    return p ? { kind: "city", presetId: p.id, confidence } : null;
  }
  if (r.kind !== "food") return null;
  const named = r.presetId === null || r.presetId === undefined || r.presetId === "" ? null : foodPreset(r.presetId);
  if (named === undefined) return null; // a preset id that is not on the list
  const rawCuts: unknown[] | null = Array.isArray(r.cuts) && r.cuts.length ? r.cuts : null;
  if (!rawCuts) return named ? { kind: "food", presetId: named.id, cuts: named.cuts.map((c) => ({ ...c })), confidence } : null;
  if (rawCuts.length > MAX_CUTS) return null;
  const cuts: SgCut[] = [];
  for (const c of rawCuts) {
    const ok = cleanCut(c);
    if (!ok) return null;
    cuts.push(ok);
  }
  return { kind: "food", presetId: presetMatching(cuts), cuts, confidence };
}

// ---- Keyword reader --------------------------------------------------------------------------

const FOOD_WORDS: [SgCategoryId, RegExp][] = [
  ["chicken", /\b(chickens?|poultry|broilers?)\b/],
  ["rice", /\brice\b/],
  ["eggs", /\beggs?\b/],
  ["vegetables", /\b(vegetables?|veg|veggies|greens|fresh produce)\b/],
  ["seafood", /\b(seafood|fish|prawns?|shrimps?)\b/],
];
const COUNTRY_WORDS: [string, RegExp][] = [
  ["malaysia", /\bmalaysian?\b/],
  ["brazil", /\bbrazil(ian)?\b/],
  ["india", /\bindian?\b/],
  ["thailand", /\b(thailand|thai)\b/],
  ["vietnam", /\bvietnam(ese)?\b/],
  ["china", /\b(china|chinese)\b/],
  ["indonesia", /\bindonesian?\b/],
  ["usa", /\b(united states|u\.s\.|usa|american?)\b/],
];
const SUPPLY_WORDS = /\b(halts?|halted|bans?|banned|stops?|stopped|suspends?|suspended|blocks?|blocked|curbs?|restricts?|restricted|limits?|cuts?|exports?|exporters?|imports?|shipments?|supply|supplies|shortages?|bird flu|avian flu)\b/;
const WIDE_DISRUPTION = /\b(shipping|ports?|supply chains?|blockade|strait|freight|container)\b/;
const FOOD_GENERAL = /\b(food|fresh food|groceries)\b/;

const CITY_WORDS: [string, RegExp][] = [
  ["heatwave", /\b(heat ?waves?|record heat|extreme heat|hottest|scorching|heat stress|temperatures? (soar|hit|reach|climb)\w*)\b/],
  ["haze", /\b(haze|smog|psi|forest fires?|peat fires?)\b/],
  ["rain", /\b(monsoon|floods?|flooding|flash floods?|heavy rain|downpours?|rainstorms?|record rainfall)\b/],
  // The Strait of Hormuz is an oil route, so its closure is read as an oil price event.
  ["oil", /\b(oil|petrol|fuel|crude|pump) prices?\b|\boil (shock|crisis|spike)\b|\bhormuz\b|\boil tankers?\b|\b(oil|crude|brent)\b[^.]{0,40}\b(jumps?|surges?|soars?|spikes?)\b/],
  ["pandemic", /\b(pandemic|lockdowns?|circuit breaker|covid|coronavirus|new virus)\b/],
  ["mrt_loop", /\bcircle line\b/],
  ["grid", /\b(power grid|grid carbon|coal power|gas supply to power|electricity (gets|turns) dirtier)\b/],
];

function numbersIn(text: string): { weeks: number | null; share: number | null } {
  const dur = text.match(/\b(\d{1,3})\s*-?\s*(weeks?|months?)\b/);
  const pct = text.match(/\b(\d{1,3})\s*(%|per ?cent)/);
  const rawWeeks = dur ? Number(dur[1]) * (dur[2].startsWith("month") ? 52 / 12 : 1) : null;
  const weeks = rawWeeks !== null && rawWeeks >= 1 ? Math.min(MAX_WEEKS, Math.round(rawWeeks)) : null;
  const pctShare = pct && Number(pct[1]) > 0 && Number(pct[1]) <= 100 ? Number(pct[1]) / 100 : null;
  const share = pctShare ?? (/\b(halve[sd]?|half)\b/.test(text) ? 0.5 : null);
  return { weeks, share };
}

const food = (cuts: SgCut[], confidence: number): ParsedFood => ({ kind: "food", presetId: presetMatching(cuts), cuts, confidence });
const withNumbers = (cuts: SgCut[], n: { weeks: number | null; share: number | null }): SgCut[] =>
  cuts.map((c) => ({ ...c, weeks: n.weeks ?? c.weeks, cutShare: n.share ?? c.cutShare }));
const presetCuts = (id: string): SgCut[] => (foodPreset(id)?.cuts ?? []).map((c) => ({ ...c }));

/** A keyword reading with no model. The same text always gives the same result. Null when nothing matches. */
export function parseHeadlineLocally(text: string): ParsedHeadline | null {
  const t = String(text ?? "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, MAX_HEADLINE_CHARS);
  if (!t) return null;
  const n = numbersIn(t);
  const category = FOOD_WORDS.find(([, re]) => re.test(t))?.[0] ?? null;
  const countries = COUNTRY_WORDS.filter(([, re]) => re.test(t)).map(([id]) => id);
  const supply = SUPPLY_WORDS.test(t);

  if (category && supply) {
    const sources = SG_CATEGORIES[category].imports.map((s) => s.id);
    const country = countries.find((c) => sources.includes(c)) ?? null;
    if (category === "chicken" && country === "malaysia") return food(withNumbers(presetCuts("malaysia_chicken_2022"), n), 0.9);
    if (category === "chicken" && country === "brazil") return food(withNumbers(presetCuts("brazil_chicken_halt"), n), 0.9);
    if (category === "rice" && (country === "india" || countries.length === 0)) return food(withNumbers(presetCuts("rice_largest_source"), n), country ? 0.9 : 0.7);
    if (country) return food([{ category, source: country, cutShare: n.share ?? 1, weeks: n.weeks ?? (category === "rice" ? 12 : 4) }], 0.7);
    // A country that does not sell this food to Singapore in the published figures is not a match.
    if (countries.length) return null;
    return food([{ category, source: ALL_IMPORTS, cutShare: n.share ?? 0.3, weeks: n.weeks ?? 8 }], 0.5);
  }

  for (const [id, re] of CITY_WORDS) if (re.test(t) && cityPreset(id)) return { kind: "city", presetId: id, confidence: 0.8 };

  if (!category && supply && FOOD_GENERAL.test(t)) {
    if (countries.includes("malaysia")) return food(withNumbers(presetCuts("malaysia_fresh_half"), n), 0.6);
    if (WIDE_DISRUPTION.test(t) || /\bimports?\b/.test(t)) return food(withNumbers(presetCuts("all_imports_30"), n), 0.6);
  }
  if (!category && WIDE_DISRUPTION.test(t) && /\b(disrupt\w*|closed?|closure|blocked|halts?|halted|crisis|delays?)\b/.test(t)) return food(withNumbers(presetCuts("all_imports_30"), n), 0.5);
  return null;
}

// ---- Plain wording ---------------------------------------------------------------------------

const weeksWord = (w: number) => `${w} ${w === 1 ? "week" : "weeks"}`;
const pctOf = (share: number) => Math.round(share * 100);

/** One cut as a plain clause: "all chicken from Malaysia stops for 19 weeks". */
export function describeCut(c: SgCut): string {
  const cat = SG_CATEGORIES[c.category];
  const what = cat.label.toLowerCase();
  const from = c.source === ALL_IMPORTS ? "every import source" : cat.imports.find((s) => s.id === c.source)?.name ?? c.source;
  const amount = c.cutShare >= 1 ? `all ${what}` : `${pctOf(c.cutShare)}% of ${what}`;
  return `${amount} from ${from} ${c.cutShare >= 1 && c.source !== ALL_IMPORTS ? "stops" : "stops arriving"} for ${weeksWord(c.weeks)}`;
}

/** What a city shock preset does, in plain words, read from the preset's own values. */
export function describeCityPreset(presetId: string): string {
  const p = cityPreset(presetId);
  if (!p) return "";
  const s = p.make(p.defaultYear);
  const years = `${s.durationYears} ${s.durationYears === 1 ? "year" : "years"}`;
  switch (s.type) {
    case "heatwave": return `${years} of severe heat from ${s.startYear}. Walking and cycling get harder, and shade helps.`;
    case "heavy_rain": return `${years} of heavier rain from ${s.startYear}. Covered walkways help.`;
    case "oil_price_spike": return `Driving costs ${s.carCostIncreasePct}% more for ${years} from ${s.startYear}.`;
    case "pandemic": return `Travel falls by ${s.demandDropPct}% for ${years} from ${s.startYear}, then recovers over ${s.recoveryYears} years.`;
    case "grid_carbon_spike": return `Electricity gets dirtier for ${years} from ${s.startYear}, which affects trains, electric buses and electric cars.`;
    case "mrt_loop_closure": return `Train trips get about ${s.mrtSpeedupPct}% quicker on nearby routes from ${s.startYear}.`;
    case "haze": return `About ${s.daysPerYear} smoky days a year for ${years} from ${s.startYear}. Fewer people walk or cycle on those days.`;
    default: return "";
  }
}

/** The plain sentence shown before anything runs. */
export function describeParsed(p: ParsedHeadline | null): string {
  if (!p) return NOT_UNDERSTOOD;
  if (p.kind === "city") {
    const preset = cityPreset(p.presetId);
    return preset ? `Read as: a city shock, ${preset.label}. ${describeCityPreset(preset.id)}` : NOT_UNDERSTOOD;
  }
  const preset = p.presetId ? foodPreset(p.presetId) : null;
  const cuts = p.cuts.map(describeCut);
  const detail = cuts.length ? `${cuts[0].charAt(0).toUpperCase()}${cuts[0].slice(1)}${cuts.length > 1 ? `; ${cuts.slice(1).join("; ")}` : ""}.` : "";
  return `Read as: a food import cut${preset ? `, ${preset.label}` : ""}. ${detail}`.trim();
}

// ---- Model prompt ----------------------------------------------------------------------------

/** Asks for JSON limited to the allowed lists. The answer still goes through validateParsed. */
export function headlinePrompt(text: string): string {
  return [
    `You turn a news headline into ONE test that a Singapore planning tool can run. Answer with JSON only.`,
    `Pick exactly one of three shapes:`,
    `1. A food import cut: {"kind":"food","presetId":<preset id or null>,"cuts":[{"category":<food id>,"source":<source id>,"cutShare":<0 to 1>,"weeks":<1 to ${MAX_WEEKS}>}],"confidence":<0 to 1>}`,
    `2. A city shock: {"kind":"city","presetId":<shock id>,"confidence":<0 to 1>}`,
    `3. Not related to food imports or to these city shocks: {"kind":"none"}`,
    `Food presets (use the id and leave "cuts" empty when the headline matches one):`,
    ...SG_PRESETS.map((p) => `- ${p.id}: ${p.label}`),
    `Foods and their allowed sources for a custom cut ("cutShare" is the part of that source's deliveries that stops, 1 means all; at most ${MAX_CUTS} cuts):`,
    ...SG_CATEGORY_IDS.map((id) => `- ${id}: ${sourcesFor(id).map((s) => s.id).join(", ")}`),
    `City shocks:`,
    ...SHOCK_PRESETS.map((p) => `- ${p.id}: ${p.label}`),
    `A closure or attack on an oil shipping route (for example the Strait of Hormuz) is the city shock "oil".`,
    `Rules: use only the ids listed above. If the headline names a country or food that is not listed, or is about something else, answer {"kind":"none"}. Do not add any other field.`,
    `Headline: ${JSON.stringify(text)}`,
  ].join("\n");
}
