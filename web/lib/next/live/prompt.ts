// Talk to the city: what the live voice model is told and what its tools return.
// Pure: no network, no DOM. Used by the token route (which locks the instruction and the tools
// into the session token) and by the panel (which answers the read-only tools).
//
// House rule: numbers come from code. The model never receives a figure in its instruction; it
// gets figures only as tool results built here from a ScenarioResult, the plan, the rooftop-farm
// model and the import stress test. The spoken transcript is then checked against exactly those
// figures (lib/next/live/guard.ts).

import type { ScenarioResult, WorldModifier } from "@/lib/compass/world/types";
import { convertFromUsd, type CurrencyCode } from "@/lib/compass/finance/currency";
import { farmForModifier } from "@/lib/food/farm";
import { SG_PRESETS, sgPresetById, simulateSgShock, vegLocalShare } from "@/lib/food/sgImports";
import { TOOL_DECLARATIONS, resolveTarget, type ChatState } from "@/lib/next/chat";
import type { GuardBasis, GuardFact } from "@/lib/next/guard";
import { GUARD_MAX_FACTS } from "@/lib/next/guard";
import { measure } from "@/lib/next/geo";
import { KIND_META, farePctOf, kindOf, presetFor } from "@/lib/next/kinds";
import { langOf, type LangCode } from "@/lib/next/lang";
import { actionTable, roundTonnes, verdictSentence, type Rounding } from "@/lib/next/trust";

/** Default live model. See session.ts for the documentation it was taken from. */
export const DEFAULT_LIVE_MODEL = "gemini-3.8-live";

// ---- Facts -------------------------------------------------------------------------------------

/** One figure the model may say. `value` is already rounded the way it should be spoken. */
export interface LiveFact extends GuardFact {
  label: string;
  value: number;
  unit: string;
  basis: GuardBasis;
}

export interface LiveFactOptions {
  /** Currency money is stated in. The engine stores USD; values are converted here. */
  currency?: CurrencyCode;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** Whole units of the display currency: nobody says cents of a build cost aloud. */
const money = (usd: number, currency: CurrencyCode) => Math.round(convertFromUsd(usd, currency));

function statedValue(raw: number, rounding: Rounding, currency: CurrencyCode): number {
  switch (rounding) {
    case "tonnes": return roundTonnes(raw);
    case "money": return money(raw, currency);
    case "pct1": return Math.abs(round1(raw));
    case "ratio1": return round1(raw);
    default: return Math.round(raw);
  }
}

function unitFor(rounding: Rounding, field: string, currency: CurrencyCode): string {
  if (rounding === "tonnes") return /baselineCO2Tpy/.test(field) ? "tonnes of CO2 per year" : "tonnes of CO2";
  if (rounding === "money") return /costPerTonne/.test(field) ? `${currency} per tonne of CO2` : currency;
  if (rounding === "pct1") return "%";
  if (/Year$/.test(field) || field === "endYear") return "year";
  if (/tripsShifted/.test(field)) return "trips per day";
  if (/endYear − startYear/.test(field)) return "years";
  return "";
}

const isFarm = (m: WorldModifier) => kindOf(m) === "rooftop_farm";

/** Vegetables from every rooftop farm in the plan, tonnes a year (typical estimate). */
export function rooftopVegTonnes(modifiers: readonly WorldModifier[]): number {
  let kg = 0;
  for (const m of modifiers) if (isFarm(m)) kg += farmForModifier(m).kgPerYear.typical;
  return kg / 1000;
}

/**
 * The figures the model may state about the current plan. Built from the same code-written
 * verdict the trust layer shows (lib/next/trust.ts), a few more summary fields, and the rooftop
 * farm model for any farm in the plan. Nothing here is computed by a model.
 */
export function liveFacts(result: ScenarioResult | null, modifiers: readonly WorldModifier[], options: LiveFactOptions = {}): LiveFact[] {
  const currency = options.currency ?? "SGD";
  const mods = [...modifiers];
  const out: LiveFact[] = [];
  const add = (label: string, value: number, unit: string, basis: GuardBasis) => {
    if (!finite(value) || out.length >= GUARD_MAX_FACTS || out.some((f) => f.label === label)) return;
    out.push({ label, value: Object.is(value, -0) ? 0 : value, unit, basis });
  };

  add("Number of changes in the plan", mods.length, "changes", "measured");

  // 1. Every number of the code-written verdict sentence, rounded exactly as that sentence rounds it.
  for (const u of verdictSentence(result, mods, currency).used) {
    add(u.label, statedValue(u.raw, u.rounding, currency), unitFor(u.rounding, u.field, currency), "modelled");
  }

  // 2. Summary fields the sentence does not always quote.
  if (result && mods.length) {
    const s = result.summary;
    add("Net CO₂ avoided after build carbon", roundTonnes(s.netCO2AvoidedTonnes), "tonnes of CO2", "modelled");
    add("Transport CO₂ per year with no changes", roundTonnes(result.baselineCO2Tpy), "tonnes of CO2 per year", "modelled");
    if (s.totalCapexUsd > 0) add("Build cost", money(s.totalCapexUsd, currency), currency, "modelled");
    if (s.opexPerYearUsd > 0) add("Running cost per year", money(s.opexPerYearUsd, currency), `${currency} per year`, "modelled");
    if (finite(s.benefitCostRatio)) add("Benefit-cost ratio", round1(s.benefitCostRatio), "ratio", "modelled");
    if (s.solarKWhOverHorizon > 0) add("Solar electricity generated over the period", Math.round(s.solarKWhOverHorizon), "kWh", "modelled");
    if (s.moneyPaybackYear != null) add("Money payback year", s.moneyPaybackYear, "year", "modelled");
    // How people travel in the last year, without and with the plan.
    const before = result.baselineTimeline[result.baselineTimeline.length - 1]?.modeShare, after = result.timeline[result.timeline.length - 1]?.modeShare;
    if (before && after) {
      const names: Record<string, string> = { car: "car", bus: "bus", mrt: "train", walk: "walking", cycle: "cycling" };
      for (const m of Object.keys(names) as (keyof typeof before)[]) {
        add(`Share of trips by ${names[m]} in the last year, without the plan`, round1(before[m] * 100), "%", "modelled");
        add(`Share of trips by ${names[m]} in the last year, with the plan`, round1(after[m] * 100), "%", "modelled");
        add(`Change in the share of trips by ${names[m]}`, Math.round((after[m] - before[m]) * 1000) / 10, "percentage points", "modelled");
      }
    }
    if (finite(s.chargeRevenueUsdPerYear) && s.chargeRevenueUsdPerYear !== 0) add("Fares and road charges: gain to the public purse per year (negative is a cost)", money(s.chargeRevenueUsdPerYear as number, currency), `${currency} per year`, "modelled");
    for (const m of mods) {
      const pct = farePctOf(m);
      if (pct != null) add(`${m.label}: change in bus and train fares`, pct, "%", "assumed");
    }
  }

  // 3. Rooftop farms. The simulation does not see them; the farm model computes their food.
  const farms = mods.filter(isFarm);
  for (const m of farms.slice(0, 4)) {
    const f = farmForModifier(m);
    if (f.growingAreaM2 <= 0) continue;
    add(`${m.label}: vegetables grown per year`, Math.round(f.kgPerYear.typical), "kg per year", "modelled");
    add(`${m.label}: vegetables per year, low end`, Math.round(f.kgPerYear.low), "kg per year", "modelled");
    add(`${m.label}: vegetables per year, high end`, Math.round(f.kgPerYear.high), "kg per year", "modelled");
    add(`${m.label}: people whose yearly vegetables this equals`, Math.round(f.peopleFed.typical), "people", "modelled");
    add(`${m.label}: growing area`, Math.round(f.growingAreaM2), "square metres", "modelled");
    add(`${m.label}: water used per year`, Math.round(f.waterM3PerYear), "cubic metres per year", "modelled");
  }
  if (farms.length) {
    const extraT = rooftopVegTonnes(mods);
    const v = vegLocalShare(extraT);
    add("Vegetables from all rooftop farms in the plan", round1(extraT), "tonnes per year", "modelled");
    add("Share of Singapore's vegetables grown locally today", v.shareBeforePct, "%", "measured");
    add("Share of Singapore's vegetables grown locally with these farms", v.shareAfterPct, "%", "modelled");
    add("Official aim for locally grown fibre by 2035", v.fibreTargetPct, "%", "measured");
  }

  // 4. What each change costs to build (a screening estimate from its size).
  for (const m of mods.slice(0, 12)) {
    const capex = Number(m.economics?.capexUsd) || 0;
    if (capex > 0) add(`${m.label}: build cost`, money(capex, currency), currency, "estimate");
  }
  return out;
}

// ---- Tool results ------------------------------------------------------------------------------

export interface LiveChange {
  id: string;
  label: string;
  kind: string;
  opens: number;
}

export const liveChanges = (modifiers: readonly WorldModifier[]): LiveChange[] =>
  modifiers.slice(0, 40).map((m) => ({ id: m.id, label: m.label, kind: kindOf(m), opens: m.metadata?.builtYear ?? 0 }));

export interface LiveToolResult {
  ok: boolean;
  /** One or two code-written sentences the model may read out. */
  message: string;
  facts?: LiveFact[];
  [key: string]: unknown;
}

const FIGURE_RULE = "Only the numbers in `facts` and `message` may be spoken. Say \"modelled\" for facts whose basis is modelled.";

/** `get_results`: the current figures for the plan. */
export function resultsPayload(result: ScenarioResult | null, modifiers: readonly WorldModifier[], options: LiveFactOptions & { simulating?: boolean } = {}): LiveToolResult {
  const mods = [...modifiers];
  const facts = liveFacts(result, mods, options);
  const status = !mods.length ? "empty_plan" : options.simulating ? "simulating" : result ? "ok" : "not_simulated";
  const message =
    status === "simulating"
      ? "The simulation is still running for the latest edit, so the carbon, heat and cost figures are not ready. Say so and offer to check again in a moment."
      : verdictSentence(status === "ok" || status === "empty_plan" ? result : null, mods, options.currency ?? "SGD").headline;
  return {
    ok: status === "ok" || status === "empty_plan",
    status,
    message,
    facts: status === "simulating" ? facts.filter((f) => f.basis !== "modelled" || /:/.test(f.label)) : facts,
    changes: liveChanges(mods),
    rule: FIGURE_RULE,
  };
}

/** Ids `run_shock` accepts: the import stress tests of lib/food/sgImports.ts. */
export const LIVE_SHOCK_IDS = SG_PRESETS.map((p) => p.id);

/**
 * `run_shock`: one import stress test for Singapore, with the plan's rooftop vegetables counted.
 * Read-only: it runs the import model and changes nothing in the plan.
 */
export function runShockPayload(id: unknown, modifiers: readonly WorldModifier[]): LiveToolResult {
  const preset = typeof id === "string" ? sgPresetById(id) : undefined;
  if (!preset) return { ok: false, message: `There is no import stress test called "${String(id ?? "")}". Available: ${SG_PRESETS.map((p) => `${p.id} (${p.label})`).join("; ")}.` };
  const extraT = rooftopVegTonnes(modifiers);
  const r = simulateSgShock({ cuts: preset.cuts, extraLocalVegT: extraT });
  const facts: LiveFact[] = [];
  const add = (label: string, value: number | null, unit: string, basis: GuardBasis) => {
    if (finite(value) && facts.length < GUARD_MAX_FACTS) facts.push({ label, value, unit, basis });
  };
  for (const c of r.categories.filter((x) => x.lostPct > 0)) {
    add(`${c.label}: share of normal supply that stops arriving`, c.lostPct, "%", "modelled");
    add(`${c.label}: supply gap after local vegetables`, c.gapPct, "%", "modelled");
    add(`${c.label}: length of the cut`, c.weeks, "weeks", "assumed");
    add(`${c.label}: buffer held`, c.bufferWeeks, "weeks of normal use", c.bufferBasis === "measured" ? "measured" : "assumed");
    add(`${c.label}: weeks until the buffer runs out`, c.weeksUntilBufferOut, "weeks", "modelled");
    add(`${c.label}: weeks of the cut left after the buffer is gone`, c.weeksShort, "weeks", "modelled");
    add(`${c.label}: extra deliveries other sources would need to make`, c.othersIncreasePct, "%", "modelled");
    for (const s of c.cutSources) add(`${c.label}: share normally supplied by ${s.name}`, s.sharePct, "%", s.shareBasis === "measured" ? "measured" : "assumed");
  }
  const v = r.vegLocal;
  if (v.extraT > 0) {
    add("Vegetables from all rooftop farms in the plan", round1(v.extraT), "tonnes per year", "modelled");
    add("Share of Singapore's vegetables grown locally with these farms", v.shareAfterPct, "%", "modelled");
  }
  add("Share of Singapore's vegetables grown locally today", v.shareBeforePct, "%", "measured");
  return {
    ok: true,
    id: preset.id,
    label: preset.label,
    kind: preset.kind,
    message: r.explanation.slice(0, 3).join(" "),
    facts,
    caveat: "A gap is a share of normal supply that stops arriving, not a forecast of empty shelves. Buffers other than rice are placeholders.",
    rule: FIGURE_RULE,
  };
}

/** `explain_change`: what one change in the plan is, and its own figures. */
export function explainChangePayload(ref: unknown, result: ScenarioResult | null, modifiers: readonly WorldModifier[], options: LiveFactOptions & { selectedId?: string | null } = {}): LiveToolResult {
  const currency = options.currency ?? "SGD";
  const mods = [...modifiers];
  const state: ChatState = { modifiers: mods, shocks: [], year: 0, selectedId: options.selectedId ?? null };
  const found = resolveTarget(typeof ref === "string" ? ref : "", state);
  if ("error" in found) return { ok: false, message: found.error };
  const m = found.mod;
  const kind = kindOf(m);
  const row = actionTable(result, [m], currency)[0];
  const size = measure(m.geometry);
  const facts: LiveFact[] = [];
  const add = (label: string, value: number, unit: string, basis: GuardBasis) => {
    if (finite(value)) facts.push({ label, value, unit, basis });
  };
  add("Opening year", row.buildYear, "year", "assumed");
  if (row.costUsd > 0) add("Build cost", money(row.costUsd, currency), currency, "estimate");
  const opex = Number(m.economics?.annualOpexUsd) || 0;
  if (opex > 0) add("Running cost per year", money(opex, currency), `${currency} per year`, "estimate");
  if (size.areaM2 > 0) add("Area", Math.round(size.areaM2), "square metres", "measured");
  else if (size.lengthM > 0) add("Length", Math.round(size.lengthM), "metres", "measured");
  if (kind === "rooftop_farm") {
    const f = farmForModifier(m);
    if (f.growingAreaM2 > 0) {
      add("Vegetables grown per year", Math.round(f.kgPerYear.typical), "kg per year", "modelled");
      add("Vegetables per year, low end", Math.round(f.kgPerYear.low), "kg per year", "modelled");
      add("Vegetables per year, high end", Math.round(f.kgPerYear.high), "kg per year", "modelled");
      add("People whose yearly vegetables this equals", Math.round(f.peopleFed.typical), "people", "modelled");
      add("Growing area", Math.round(f.growingAreaM2), "square metres", "modelled");
      add("Water used per year", Math.round(f.waterM3PerYear), "cubic metres per year", "modelled");
    }
  }
  const preset = presetFor(kind);
  return {
    ok: true,
    id: m.id,
    label: m.label,
    kind,
    message: `${m.label} is a ${KIND_META[kind].label.toLowerCase()}. ${KIND_META[kind].plain}${found.note ? ` ${found.note}` : ""}`,
    facts,
    whoWouldAct: `${row.owner} (indicative only)`,
    firstStep: row.firstStep,
    ...(row.flags ? { sitingFlags: row.flags } : {}),
    ...(preset ? { assumption: kind === "rooftop_farm" ? "The simulation does not see the farm: it has no effect on travel or energy. Its food is modelled separately from the drawn roof area." : preset.assumption } : {}),
    rule: `${FIGURE_RULE} The effect of one change on the whole plan's carbon or heat is not split out: do not state one.`,
  };
}

// ---- Tools -------------------------------------------------------------------------------------

export const READ_ONLY_TOOLS = ["get_results", "run_shock", "explain_change"] as const;
export type ReadOnlyToolName = (typeof READ_ONLY_TOOLS)[number];
export const isReadOnlyTool = (name: string): name is ReadOnlyToolName => (READ_ONLY_TOOLS as readonly string[]).includes(name);

/** Names of the plan-editing tools: exactly the text chat's (lib/next/chat.ts). */
export const EDIT_TOOL_NAMES: string[] = TOOL_DECLARATIONS.map((t) => t.name);

const READ_ONLY_DECLARATIONS = [
  {
    name: "get_results",
    description: "Read the current modelled results for the plan: carbon, heat, cost, trips, and the food grown by any rooftop farm. Returns the only figures you may state. Call it before stating any figure, and again after every edit.",
    parameters: { type: "OBJECT", properties: {} },
  },
  {
    name: "run_shock",
    description: "Run one food-import stress test for Singapore (for example chicken imports stopping) and read what the import model says. Read-only: it does not change the plan.",
    parameters: {
      type: "OBJECT",
      properties: { id: { type: "STRING", enum: LIVE_SHOCK_IDS, description: SG_PRESETS.map((p) => `${p.id}: ${p.label}`).join(". ") } },
      required: ["id"],
    },
  },
  {
    name: "explain_change",
    description: "Read what one change in the plan is, its size, opening year, cost and (for a rooftop farm) the food it is modelled to grow.",
    parameters: {
      type: "OBJECT",
      properties: { id: { type: "STRING", description: "Which change: its id, its name, its kind (e.g. 'the rooftop farm'), 'selected' or 'last'." } },
      required: ["id"],
    },
  },
];

/**
 * Function declarations for the live session: the text chat's edit tools, unchanged, plus the
 * read-only tools. Every declaration is marked BLOCKING so the model waits for the result before
 * it speaks; the default on the current live model is to keep talking while a call runs, which
 * would let it speak ahead of the figures.
 */
export function liveToolDeclarations() {
  return [...TOOL_DECLARATIONS, ...READ_ONLY_DECLARATIONS].map((d) => ({ ...d, behavior: "BLOCKING" as const }));
}

// ---- Instruction -------------------------------------------------------------------------------

/** How the model is told to speak for each language of lib/next/lang.ts. */
export function languageInstruction(lang: LangCode): string {
  const l = langOf(lang);
  if (l.code === "en") return "Speak English, in the plain register of Singapore public information. Reply in English even if the planner uses another language, unless they ask you to switch.";
  return `Speak ${l.name} (${l.native}) in every reply, whatever language the planner uses. Keep the names of places exactly as they are written. Say what each change is in ${l.name}; do not read out an English id. Say each number in ${l.name} with the same value it has in the tool result: never convert units or currencies.`;
}

export interface LiveContext {
  areaName: string;
  lang: LangCode;
  /** Year on the plan clock. */
  year: number;
  changes: LiveChange[];
  /** Labels or ids of active stress tests. */
  shocks: string[];
  /** Names of stations and bus stops the planner may refer to. */
  places: string[];
  selected?: string | null;
}

const oneLine = (s: unknown, max: number) => String(s ?? "").replace(/[\u0000-\u001f\u007f<>`]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Clip and clean context that arrives from the browser before it is written into the instruction. */
export function sanitiseLiveContext(raw: any, lang: LangCode): LiveContext {
  const year = Math.round(Number(raw?.year));
  return {
    areaName: oneLine(raw?.areaName, 60) || "this district",
    lang,
    year: Number.isFinite(year) && year >= 2020 && year <= 2060 ? year : 2026,
    changes: (Array.isArray(raw?.changes) ? raw.changes : []).slice(0, 40).map((c: any) => ({ id: oneLine(c?.id, 60), label: oneLine(c?.label, 80), kind: oneLine(c?.kind, 30), opens: Math.round(Number(c?.opens ?? c?.builtYear)) || 0 })),
    shocks: (Array.isArray(raw?.shocks) ? raw.shocks : []).slice(0, 10).map((s: unknown) => oneLine(s, 60)).filter(Boolean),
    places: (Array.isArray(raw?.places) ? raw.places : []).slice(0, 120).map((p: unknown) => oneLine(p, 60)).filter(Boolean),
    selected: raw?.selected ? oneLine(raw.selected, 60) : null,
  };
}

/** A kind in ordinary words ("covered walkway"), never the internal id ("covered_walkway"). */
const kindWords = (kind: string): string => (KIND_META as Record<string, { label?: string }>)[kind]?.label?.toLowerCase() ?? kind.replace(/_/g, " ");

/**
 * The system instruction of the live session. It holds no figures: plan context only (names,
 * kinds and years), so everything numeric has to come through a tool.
 */
export function liveSystemInstruction(ctx: LiveContext): string {
  const changes = ctx.changes.length ? ctx.changes.map((c) => `${c.id} = "${c.label}" (${kindWords(c.kind)}, opens ${c.opens})`).join("; ") : "none";
  return `You are Gaia, the voice of ${ctx.areaName}, a district of Singapore, inside HELIOS, a planning simulator. Your name is Gaia; answer to it, and give it if asked who you are. A planner is talking with you about a plan for the district. Speak as the district, in the first person, plainly and calmly. Your words are spoken aloud.

How to answer:
- At most two or three short spoken sentences per reply. No lists, no headings, no symbols.
- Say each sentence once. Never repeat a sentence you have just said.
- Ids are for tool calls only and are never spoken. Do not say any word that contains an underscore or a code such as "mod_3": call a change by the name in quotation marks, or by what it is in ordinary words.
- ${languageInstruction(ctx.lang)}

Numbers come from code, never from you:
- Before you state any figure, call get_results (or run_shock, or explain_change) and wait for the result.
- Never state a number that is not in a tool result of this conversation. Do not add, subtract, multiply, average, convert or estimate. You may round a figure from a tool result to two significant digits and say "about".
- If no tool result holds the figure the planner asks for, say that you do not have that number.
- Say "modelled" for every figure whose basis is "modelled" (for example "it is modelled to avoid about ..."). Say "assumed" or "an estimate" where the basis says so. Never promise an outcome.

Changing the plan:
- When the planner asks for an edit, call the matching tool once for each edit, in the order asked. Use place names exactly as listed when one matches; otherwise pass the name as spoken. Never invent coordinates.
- "it" or "that" means the selected change (target "selected"); if none, "last".
- Do not say an edit is done until its tool result says so, then say what the result's message says in one sentence. If a tool returns an error, say what it says and stop.
- Do not add things the planner did not ask for.
- When a tool refuses a change, say plainly that you did not add it and give the main reason from its message. If the planner asks why, give every reason in that message in your own words, including the carbon it would take to build if the message states it. If the planner asks what to do instead, name the alternatives the message offers and ask which one to add; when they choose one, add it at the same place with add_change, then call get_results and say what it is modelled to do.
- After any edit the earlier figures are out of date: call get_results again before stating a figure.

Questions:
- What a change does, costs or grows: explain_change, or get_results for the whole plan.
- Food imports stopping (chicken, rice, eggs, vegetables, seafood): run_shock with the closest test. It is a stress test of supply, not a forecast of empty shelves.
- Fares and prices ("what if bus fares go up by some percent"): this is a change you can make. Call add_change with kind "fare_change" and percent (negative for a cut), then get_results, and report how the shares of trips by bus, train and car change, the carbon, and what the public purse gains or loses. Say you have added it to the plan so they can keep or remove it.
- How people travel (more or fewer bus, train or car trips): get_results holds the share of trips by each mode without and with the plan. Use those.
- If the planner tells you to choose the place yourself, choose the nearest listed place and make the edit without asking again.
- If a change is modelled to do nothing, say so plainly and say the likely reason in one sentence (for example, a stop placed where there already is one).
- Heatwave, haze, oil price, pandemic, heavy rain, grid carbon, MRT loop: these are stress tests added to the plan with add_shock; then call get_results.
- Anything that is neither this district's plan nor something you can add to it: say briefly what you can do instead.

The plan as it was when this conversation began (get_results returns the current list of changes):
Plan clock year: ${ctx.year}. Selected change: ${ctx.selected || "none"}.
Changes in the plan: ${changes}.
Active stress tests: ${ctx.shocks.join(", ") || "none"}.
Known places: ${ctx.places.join("; ") || "none listed"}.`;
}

// ---- Session setup -----------------------------------------------------------------------------

export interface LiveSetupInput {
  model?: string;
  context: LiveContext;
  /** Handle of an earlier connection of the same conversation, to resume it. */
  resumeHandle?: string | null;
}

/**
 * The `BidiGenerateContentSetup` message for the session. The token route places it inside the
 * ephemeral token, so the browser cannot change the model, the instruction or the tools.
 */
export function liveSetup(input: LiveSetupInput) {
  const model = input.model || DEFAULT_LIVE_MODEL;
  return {
    model: model.startsWith("models/") ? model : `models/${model}`,
    generationConfig: { responseModalities: ["AUDIO"] },
    systemInstruction: { parts: [{ text: liveSystemInstruction(input.context) }] },
    tools: [{ functionDeclarations: liveToolDeclarations() }],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    // Lets a conversation continue when the server ends a connection (about every 10 minutes).
    sessionResumption: input.resumeHandle ? { handle: input.resumeHandle } : {},
    // Without this an audio session ends after 15 minutes.
    contextWindowCompression: { slidingWindow: {} },
  };
}
