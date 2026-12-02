// HELIOS alerts: the fact list and the code-written alert. Pure: no I/O, no clock, no randomness,
// and safe to bundle into client components.
//
// An alert is a short model-based early warning that an officer reviews, approves and sends. It is
// not an official government warning and its text says so, together with who issued it.
//
// Same pattern as lib/food/briefing.ts: every number in an alert comes from a fact list built by
// code. A person may edit the words; the text is then checked number by number against the fact
// list (plus the digits the officer typed into the contact line), and an alert whose text holds a
// number from nowhere cannot be approved.
//
// Two kinds of context:
//   india_trigger  one district, one pay-before-the-shock rule, one season of the replay
//                  (lib/food/triggers.ts). The season is a replay of a past forecast and the text says so.
//   sg_import      one food in the Singapore import stress test (lib/food/sgImports.ts). It is a
//                  scenario, not a forecast, and the text says so.

import { checkNumbers, numbersIn, type NumberCheck } from "@/lib/next/numbers";
import { briefingPlain, type BriefingFact } from "@/lib/food/briefing";
import { DECISION_SPECS, type FoodDecision } from "@/lib/food/engine";
import type { TriggerReplay, TriggerRule } from "@/lib/food/triggers";
import { SG_PRESETS, simulateSgShock, type SgCategoryId, type SgCut, type SgShockResult } from "@/lib/food/sgImports";

export const ALERTS_VERSION = "alerts-2026-11-29";

/** Who the alert is written for. Subscribers carry the same role, taken from their invite. */
export type AlertRole = "resident" | "officer";
export const ALERT_ROLES: AlertRole[] = ["resident", "officer"];
export const ALERT_ROLE_LABEL: Record<AlertRole, string> = { resident: "Residents and farmers", officer: "Officers and field staff" };
export const isAlertRole = (x: unknown): x is AlertRole => x === "resident" || x === "officer";

export type AlertFact = BriefingFact;

/** Typed by the officer. There are no accounts in HELIOS, so this is a statement, not a verified identity. */
export interface AlertIssuer {
  name: string;
  office: string;
  contact: string;
}

export const ALERT_LIMITS = { words: 60, bodyChars: 600, name: 60, office: 80, contact: 80 } as const;

/** What the server needs to rebuild the facts itself. Numbers are never taken from the browser. */
export type AlertSource =
  | { kind: "india_trigger"; lgd: number; rule: TriggerRule; year: number }
  | { kind: "sg_import"; cuts: SgCut[]; extraLocalVegT?: number; category?: SgCategoryId };

export interface IndiaAlertContext {
  kind: "india_trigger";
  areaId: string;
  areaName: string;
  district: string;
  state: string;
  /** The season of the replay this alert is about. */
  year: number;
  /** The forecast figure the rule compared with its threshold (%, against normal). */
  signalPct: number;
  lowPct: number | null;
  highPct: number | null;
  thresholdPct: number;
  useRange: "likely" | "low";
  fired: boolean;
  action: { kind: FoodDecision["kind"]; label: string; amount: number; amountText: string; leadWeeks: number };
  record: { yearsTested: number; lossYears: number; hits: number; falseAlarms: number; timesFired: number };
}

export interface SgAlertContext {
  kind: "sg_import";
  areaId: string;
  areaName: string;
  foodId: SgCategoryId;
  food: string;
  /** The sources that are cut, in words. */
  who: string;
  partial: boolean;
  /** True when the buffer would run out before the cut ends. */
  fired: boolean;
  gapPct: number;
  weeks: number;
  bufferWeeks: number;
  weeksUntilBufferOut: number | null;
  weeksShort: number;
  othersIncreasePct: number | null;
  shares: { id: string; name: string; sharePct: number }[];
}

export type AlertContext = IndiaAlertContext | SgAlertContext;

export class AlertError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "AlertError";
    this.status = status;
  }
}

// ---- Area ids ------------------------------------------------------------------------------------

export const SG_AREA_ID = "sg";
export const indiaAreaId = (lgd: number) => `in-${lgd}`;
const AREA_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const isAreaId = (x: unknown): x is string => typeof x === "string" && AREA_RE.test(x);

// ---- Context builders ----------------------------------------------------------------------------

const r1 = (x: number) => Math.round(x * 10) / 10;
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const nIn = (x: number) => x.toLocaleString("en-IN", { maximumFractionDigits: 1 });

/** The headline amount of a rule's action and how to say it. */
function actionWords(d: FoodDecision): { amount: number; amountText: string } {
  switch (d.kind) {
    case "cash_transfer": return { amount: d.inrPerHousehold, amountText: `₹${nIn(d.inrPerHousehold)} per household` };
    case "preposition_grain": return { amount: d.tonnes, amountText: `${nIn(d.tonnes)} tonnes of grain` };
    case "extra_ration": return { amount: d.kgPerPersonMonth, amountText: `${nIn(d.kgPerPersonMonth)} kg per ration user a month` };
    case "mobile_shops": return { amount: d.count, amountText: `${nIn(d.count)} mobile shops` };
    case "community_kitchens": return { amount: d.mealsPerDay, amountText: `${nIn(d.mealsPerDay)} meals a day` };
    case "public_works": return { amount: d.personDays, amountText: `${nIn(d.personDays)} person-days of work` };
    case "seed_switch": return { amount: r1(d.shareOfRainfed * 100), amountText: `${nIn(r1(d.shareOfRainfed * 100))}% of rainfed land` };
  }
}

/** One season of a replay as an alert context. Null when that season has no forecast. */
export function indiaAlertContext(replay: TriggerReplay, year: number): IndiaAlertContext | null {
  const y = replay.years.find((v) => v.year === year);
  if (!y || !isNum(y.signal)) return null;
  const spec = DECISION_SPECS[replay.rule.decision.kind];
  const s = replay.summary;
  return {
    kind: "india_trigger",
    areaId: indiaAreaId(replay.district.lgd),
    areaName: `${replay.district.name}, ${replay.district.state}`,
    district: replay.district.name,
    state: replay.district.state,
    year: y.year,
    signalPct: r1(y.signal),
    lowPct: isNum(y.lo) ? r1(y.lo) : null,
    highPct: isNum(y.hi) ? r1(y.hi) : null,
    thresholdPct: replay.rule.thresholdPct,
    useRange: replay.rule.useRange ?? "likely",
    fired: y.fired,
    action: { kind: replay.rule.decision.kind, label: spec.label, leadWeeks: spec.leadWeeks, ...actionWords(replay.rule.decision) },
    record: { yearsTested: s.yearsTested, lossYears: s.lossYears, hits: s.hits, falseAlarms: s.falseAlarms, timesFired: s.timesFired },
  };
}

/** One food of a stress-test result as an alert context: the named food, or the one with the largest gap. Null when nothing is short. */
export function sgAlertContext(result: SgShockResult, category?: SgCategoryId): SgAlertContext | null {
  const c = category ? result.categories.find((x) => x.id === category) ?? null : result.worst;
  if (!c || c.gapPct <= 0) return null;
  const names = c.cutSources.map((s) => s.name);
  const who = names.length === 0 ? "imports" : names.length <= 2 ? names.join(" and ") : "several import sources";
  return {
    kind: "sg_import",
    areaId: SG_AREA_ID,
    areaName: "Singapore",
    foodId: c.id,
    food: c.label.toLowerCase(),
    who,
    partial: c.cutSources.some((s) => s.cutShare < 1),
    fired: !c.bufferCoversCut,
    gapPct: r1(c.gapPct),
    weeks: r1(c.weeks),
    bufferWeeks: r1(c.bufferWeeks),
    weeksUntilBufferOut: c.weeksUntilBufferOut === null ? null : r1(c.weeksUntilBufferOut),
    weeksShort: r1(c.weeksShort),
    othersIncreasePct: c.othersIncreasePct === null ? null : r1(c.othersIncreasePct),
    shares: c.cutSources.map((s) => ({ id: s.id, name: s.name, sharePct: r1(s.sharePct) })),
  };
}

// ---- Facts ---------------------------------------------------------------------------------------

/** Every number an alert about this context is allowed to use. */
export function alertFacts(ctx: AlertContext): AlertFact[] {
  const f: AlertFact[] = [];
  const add = (id: string, label: string, value: number | null | undefined, unit: string, basis: AlertFact["basis"]) => {
    if (value === null || value === undefined || !Number.isFinite(value)) return;
    f.push({ id, label, value, unit, basis });
  };
  if (ctx.kind === "india_trigger") {
    add("forecast_pct", ctx.useRange === "low" ? "Low end of the forecast change in grain yield against normal" : "Forecast change in grain yield against normal", ctx.signalPct, "%", "modelled");
    add("forecast_low_pct", "Poor-harvest end of the forecast range", ctx.lowPct, "%", "modelled");
    add("forecast_high_pct", "Good-harvest end of the forecast range", ctx.highPct, "%", "modelled");
    add("threshold_pct", "The rule's trigger level", ctx.thresholdPct, "%", "assumed");
    add("season_year", "Season replayed", ctx.year, "year", "measured");
    add("action_amount", `${ctx.action.label}: amount in the rule`, ctx.action.amount, ctx.action.amountText.replace(/^[₹\d.,\s%]+/, "").trim() || "units", "assumed");
    add("action_lead_weeks", `${ctx.action.label}: weeks needed to start`, ctx.action.leadWeeks, "weeks", "assumed");
    add("years_tested", "Past seasons the rule was tested on", ctx.record.yearsTested, "seasons", "measured");
    add("loss_years", "Tested seasons with a real loss", ctx.record.lossYears, "seasons", "measured");
    add("times_fired", "Seasons in which the rule fired", ctx.record.timesFired, "seasons", "modelled");
    add("hits", "Losses the rule fired ahead of", ctx.record.hits, "seasons", "modelled");
    add("false_alarms", "Times the rule fired and no loss followed", ctx.record.falseAlarms, "seasons", "modelled");
    return f;
  }
  add("gap_pct", `Share of normal ${ctx.food} supply that stops arriving`, ctx.gapPct, "%", "modelled");
  add("cut_weeks", "Length of the cut", ctx.weeks, "weeks", "assumed");
  add("buffer_weeks", "Buffer, in weeks of normal use", ctx.bufferWeeks, "weeks", "assumed");
  add("buffer_out_weeks", "Weeks until the buffer is used up", ctx.weeksUntilBufferOut, "weeks", "modelled");
  add("weeks_short", "Weeks of the cut left after the buffer is gone", ctx.weeksShort, "weeks", "modelled");
  add("others_increase_pct", "Rise in deliveries needed from every other source", ctx.othersIncreasePct, "%", "modelled");
  for (const s of ctx.shares) add(`share_${s.id}`, `${s.name}: share of normal supply`, s.sharePct, "%", "measured");
  return f;
}

// ---- Text ----------------------------------------------------------------------------------------

/** Free text typed by a person, as one tidy line: no control characters, no angle brackets, bounded. */
export function cleanLine(x: unknown, max: number): string {
  return String(typeof x === "string" ? x : "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function cleanIssuer(x: unknown): AlertIssuer {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  return { name: cleanLine(o.name, ALERT_LIMITS.name), office: cleanLine(o.office, ALERT_LIMITS.office), contact: cleanLine(o.contact, ALERT_LIMITS.contact) };
}

/** The alert body as a person may edit it: plain text, one paragraph. */
export const cleanBody = (x: unknown): string => cleanLine(x, ALERT_LIMITS.bodyChars + 200);

export const wordCount = (text: string): number => (text.trim() ? text.trim().split(/\s+/).length : 0);

/** "Issued by …" and the contact, exactly as typed. Empty parts are left out. */
export function issuerLine(issuer: AlertIssuer): string {
  const who = [issuer.name, issuer.office].filter(Boolean).join(", ");
  const parts: string[] = [];
  if (who) parts.push(`Issued by ${who}.`);
  if (issuer.contact) parts.push(`Contact: ${issuer.contact}${/[.!?]$/.test(issuer.contact) ? "" : "."}`);
  return parts.join(" ");
}

/** The full English text that is approved, translated and sent: the body, then who issued it. */
export const composeAlert = (body: string, issuer: AlertIssuer): string => [body.trim(), issuerLine(issuer)].filter(Boolean).join(" ");

const weeksText = (n: number) => `${nIn(n)} ${n === 1 ? "week" : "weeks"}`;
const against = (pct: number) => (pct < 0 ? `${nIn(-pct)}% below` : `${nIn(pct)}% above`);

/** Sentences of the code-written body. `optional` ones are dropped first when the text runs long. */
function bodySentences(ctx: AlertContext, role: AlertRole, facts: AlertFact[]): { text: string; optional?: boolean }[] {
  // Every figure in the text is read back out of the fact list, so text and facts cannot drift apart.
  const v = (id: string): number => {
    const fact = facts.find((x) => x.id === id);
    if (!fact) throw new AlertError(`the fact list has no "${id}"`, 500);
    return fact.value;
  };
  const has = (id: string) => facts.some((x) => x.id === id);
  const closing = "Model-based early warning, not an official government warning.";

  if (ctx.kind === "india_trigger") {
    const forecast = against(v("forecast_pct"));
    const trigger = `${nIn(Math.abs(v("threshold_pct")))}% trigger`;
    const action = `${ctx.action.label}, ${ctx.action.amountText}`;
    if (role === "resident") {
      return [
        { text: `Early warning for ${ctx.district}, ${v("season_year")} season replay: the model expects grain yield about ${forecast} normal (modelled).` },
        { text: ctx.fired ? `Planned help under the rule: ${action}.` : `The rule for help (${action}) has not been reached; sent at the officer's discretion.` },
        { text: "Ask your ration shop or block office about help.", optional: true },
        { text: closing },
      ];
    }
    return [
      { text: `Early warning, ${ctx.district} (${ctx.state}), ${v("season_year")} season replay: forecast grain yield ${forecast} normal (modelled), ${ctx.fired ? `reaching the ${trigger}` : `short of the ${trigger}; sent at the officer's discretion`}.` },
      { text: `Rule's action: ${action}; allow ${weeksText(v("action_lead_weeks"))}.` },
      { text: "Verify locally before acting.", optional: true },
      { text: closing },
    ];
  }

  const sgClosing = "Model-based scenario, not an official government warning.";
  const cut = ctx.partial ? `a partial cut to ${ctx.who}` : `a cut to ${ctx.who}`;
  if (role === "resident") {
    return [
      { text: `Scenario notice, Singapore ${ctx.food}: with ${cut} for ${weeksText(v("cut_weeks"))}, about ${nIn(v("gap_pct"))}% of normal supply would be missing (modelled).` },
      { text: "Shops may carry less for a time; other sources and foods usually fill part of the gap.", optional: true },
      { text: sgClosing },
    ];
  }
  const buffer = !has("buffer_out_weeks")
    ? "No buffer is assumed."
    : ctx.fired
      ? `Buffer runs out after about ${weeksText(v("buffer_out_weeks"))}; ${weeksText(v("weeks_short"))} uncovered.`
      : `The buffer lasts about ${weeksText(v("buffer_out_weeks"))}, longer than the cut.`;
  return [
    { text: `Stress-test warning, Singapore ${ctx.food}: ${cut} for ${weeksText(v("cut_weeks"))} removes ${nIn(v("gap_pct"))}% of normal supply (modelled).` },
    { text: buffer, optional: true },
    { text: has("others_increase_pct") ? `Suggested action: seek about ${nIn(v("others_increase_pct"))}% more from other sources.` : "Suggested action: no other source is left to raise; plan for substitutes." },
    { text: sgClosing },
  ];
}

/** The code-written body, without the issuer line. Kept within the word limit once the issuer line is added. */
export function codeAlertBody(facts: AlertFact[], role: AlertRole, ctx: AlertContext, issuer?: AlertIssuer): string {
  const sentences = bodySentences(ctx, role, facts);
  const tail = issuer ? wordCount(issuerLine(issuer)) : 0;
  const join = () => sentences.map((s) => s.text).join(" ");
  while (wordCount(join()) + tail > ALERT_LIMITS.words) {
    const i = sentences.findIndex((s) => s.optional);
    if (i < 0) break;
    sentences.splice(i, 1);
  }
  return join();
}

/**
 * The alert written by code alone, always available: what was detected, the key figure marked
 * "modelled", the action from the rule, who issued it and how to reach them, and that it is a
 * model-based early warning. Every number is read from `facts`.
 */
export function codeAlert(facts: AlertFact[], role: AlertRole, ctx: AlertContext, issuer: AlertIssuer): string {
  return composeAlert(codeAlertBody(facts, role, ctx, issuer), issuer);
}

// ---- Number check --------------------------------------------------------------------------------

/**
 * Does every number in the text appear in the fact list? The digits the officer typed into the
 * name, office and contact fields (a phone number, a room number) are allowed as typed; nothing else is.
 */
export function checkAlert(text: string, facts: AlertFact[], issuer?: AlertIssuer): NumberCheck {
  const values = facts.flatMap((f) => (f.value < 0 ? [f.value, -f.value] : [f.value]));
  const typed = issuer ? numbersIn(briefingPlain(`${issuer.name} | ${issuer.office} | ${issuer.contact}`)) : [];
  const typedSet = new Set(typed.flatMap((n) => [n, Math.abs(n)]));
  return checkNumbers(briefingPlain(text), values, (n) => typedSet.has(n) || typedSet.has(Math.abs(n)));
}

/** Everything that stops an English alert text from being approved, in words. Empty when it may go ahead. */
export function alertTextProblems(body: string, facts: AlertFact[], issuer: AlertIssuer): string[] {
  const out: string[] = [];
  const text = composeAlert(body, issuer);
  if (!body.trim()) out.push("The alert text is empty.");
  if (body.length > ALERT_LIMITS.bodyChars) out.push(`The alert text is longer than ${ALERT_LIMITS.bodyChars} characters.`);
  const check = checkAlert(text, facts, issuer);
  if (!check.ok) out.push(`${check.unsupported.length === 1 ? "A number" : "Numbers"} in the text ${check.unsupported.length === 1 ? "is" : "are"} not in the fact list: ${check.unsupported.slice(0, 6).join(", ")}.`);
  if (!/modelled|model-based/i.test(body)) out.push('The text must say that the figures are modelled ("modelled" or "model-based").');
  if (!/not an official/i.test(body)) out.push('The text must keep the words "not an official government warning".');
  return out;
}

// ---- Triggers handed to the alert panel -----------------------------------------------------------

/** One thing an alert can be drafted about, as the alert panel receives it. */
export interface AlertTrigger {
  id: string;
  /** One line for a picker. */
  label: string;
  /** False when the rule did not fire: an alert can still be drafted by hand, and its text says so. */
  fired: boolean;
  source: AlertSource;
  context: AlertContext;
  facts: AlertFact[];
}

/** Every season of a replay that has a forecast, newest first. */
export function indiaAlertTriggers(replay: TriggerReplay): AlertTrigger[] {
  const out: AlertTrigger[] = [];
  for (const y of [...replay.years].sort((a, b) => b.year - a.year)) {
    const context = indiaAlertContext(replay, y.year);
    if (!context) continue;
    out.push({
      id: `${context.areaId}-${y.year}`,
      label: `${y.year}: forecast ${against(context.signalPct)} normal, ${context.fired ? "rule fired" : "rule did not fire"}`,
      fired: context.fired,
      source: { kind: "india_trigger", lgd: replay.district.lgd, rule: replay.rule, year: y.year },
      context,
      facts: alertFacts(context),
    });
  }
  return out;
}

/** The foods left short by a set of import cuts, largest gap first. */
export function sgAlertTriggers(cuts: SgCut[], extraLocalVegT = 0, name = "Import cut"): AlertTrigger[] {
  const result = simulateSgShock({ cuts, extraLocalVegT });
  const out: AlertTrigger[] = [];
  for (const c of [...result.categories].sort((a, b) => b.gapPct - a.gapPct)) {
    const context = sgAlertContext(result, c.id);
    if (!context) continue;
    out.push({
      id: `sg-${c.id}-${cuts.map((x) => `${x.category}.${x.source}.${x.cutShare}.${x.weeks}`).join("_")}`.slice(0, 120),
      label: `${name}: ${context.food} ${nIn(context.gapPct)}% short, ${context.fired ? "buffer runs out" : "buffer outlasts the cut"}`,
      fired: context.fired,
      source: { kind: "sg_import", cuts, extraLocalVegT, category: c.id },
      context,
      facts: alertFacts(context),
    });
  }
  return out;
}

/** The stress test's own presets as triggers, for a workspace that does not hold the panel's live cuts. */
export function sgPresetAlertTriggers(extraLocalVegT = 0): AlertTrigger[] {
  return SG_PRESETS.flatMap((p) => sgAlertTriggers(p.cuts, extraLocalVegT, p.label));
}
