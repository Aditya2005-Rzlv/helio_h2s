// Guard records: a plain account of what the number check did to one piece of model-written text.
// Pure: no network, no DOM. Routes build a record next to the check they already run and return it
// as `guard`; the browser collects the records (lib/next/guardLog.ts) and shows them
// (components/next/GuardrailLog.tsx).
//
// A record describes the check, it does not perform it. Whether the model's text is used is still
// decided by each feature's own check; the record only reports that decision and the figures behind it.

import { numberTokens } from "./numbers";

/** Where a fact's value comes from, as the feature's own fact list labels it. */
export type GuardBasis = "measured" | "modelled" | "assumed" | "estimate";

/** One entry of the fact list the model was allowed to use. */
export interface GuardFact {
  label: string;
  value: number;
  unit?: string;
  basis?: GuardBasis;
}

/**
 * Why code text was used, or why model text was flagged:
 * - numbers: the model's text contained a figure that is not in the facts
 * - rules: the text failed another rule of the feature (length, required wording, dropped figures)
 * - empty / format: the model answered with nothing, or with something that could not be read
 * - timeout / unavailable / error: no model text was produced (no answer in time, no model configured, request failed)
 */
export type GuardReason = "numbers" | "rules" | "empty" | "format" | "timeout" | "unavailable" | "error";

export interface GuardRecord {
  /** Stable id of the feature that ran the check (see GUARD_FEATURES). */
  feature: string;
  /** ISO time the check ran. */
  at: string;
  /** Whose text the user is shown. */
  source: "model" | "code";
  /** How many numbers were found in the model's text. 0 when the model produced no text. */
  figuresChecked: number;
  /** How many of them matched nothing in the facts. */
  figuresUnsupported: number;
  /** True when model-written text was discarded and code-written text put in its place. */
  replaced: boolean;
  /** The unsupported values, at most GUARD_MAX_VALUES of them. */
  unsupported: number[];
  reason?: GuardReason;
  /** Numbers the text was required to keep but did not (translations), capped the same way. */
  missing?: number[];
  /** Short qualifier shown next to the feature name, e.g. the language of a translation. */
  detail?: string;
  /** The fact list the text was checked against, where the feature has one. */
  facts?: GuardFact[];
  /**
   * Present when the model response that was checked is a recorded response served by replay
   * (lib/replay.ts) rather than a call made for this request. `at` is the ISO time it was recorded.
   */
  recorded?: { at: string };
}

/** The record with `recorded` set when the model response was a recorded one; otherwise the record unchanged. */
export function guardWithRecorded(record: GuardRecord, recorded: { at: string } | undefined): GuardRecord {
  return recorded ? { ...record, recorded: { at: recorded.at } } : record;
}

export const GUARD_MAX_VALUES = 12;
export const GUARD_MAX_FACTS = 80;

/** Feature ids used by the routes, with the name shown in the log. */
export const GUARD_FEATURES: Record<string, string> = {
  live: "Talk to the city",
  "challenge.objections": "Plan challenge",
  "news.why": "News watch",
  "food.briefing": "District briefing",
  "townhall.statement": "Town hall statement",
  "apply.proposal": "Concept proposal",
  "askBuilding.answer": "Ask a building",
  "tour.script": "Tour captions",
  translate: "Translation",
};
export const guardFeatureLabel = (feature: string): string => GUARD_FEATURES[feature] ?? feature;

const BASES: GuardBasis[] = ["measured", "modelled", "assumed", "estimate"];
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const count = (n: unknown): number => (finite(n) && n > 0 ? Math.floor(n) : 0);
const cap = (values: unknown): number[] => (Array.isArray(values) ? values.filter(finite).slice(0, GUARD_MAX_VALUES) : []);
const isoTime = (at: string | Date | undefined): string => {
  const d = at instanceof Date ? at : typeof at === "string" ? new Date(at) : new Date();
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
};

/** Keep only well-formed facts with numeric values, in the shape the log shows. Labels are copied, never written here. */
export function guardFacts(facts: readonly { label?: unknown; value?: unknown; unit?: unknown; basis?: unknown }[] | undefined): GuardFact[] | undefined {
  if (!Array.isArray(facts)) return undefined;
  const out: GuardFact[] = [];
  for (const f of facts) {
    if (out.length >= GUARD_MAX_FACTS) break;
    if (!f || typeof f.label !== "string" || !f.label.trim() || !finite(f.value)) continue;
    const fact: GuardFact = { label: f.label.trim().slice(0, 200), value: f.value };
    if (typeof f.unit === "string" && f.unit.trim()) fact.unit = f.unit.trim().slice(0, 40);
    if (BASES.includes(f.basis as GuardBasis)) fact.basis = f.basis as GuardBasis;
    out.push(fact);
  }
  return out.length ? out : undefined;
}

/** How many numbers the standard number check (lib/next/numbers.ts) reads in a text. */
export const countFigures = (text: string): number => numberTokens(String(text ?? "")).length;

interface GuardCommon {
  feature: string;
  /** When the check ran; now if omitted. */
  at?: string | Date;
  detail?: string;
  facts?: Parameters<typeof guardFacts>[0];
}

function finish(common: GuardCommon, core: Omit<GuardRecord, "feature" | "at" | "detail" | "facts">): GuardRecord {
  const record: GuardRecord = { feature: common.feature, at: isoTime(common.at), ...core };
  if (common.detail) record.detail = common.detail.slice(0, 60);
  const facts = guardFacts(common.facts);
  if (facts) record.facts = facts;
  return record;
}

export interface GuardFromCheck extends GuardCommon {
  /** The model's text, exactly as the number check read it. */
  text: string;
  /** Result of the number check on that text. */
  check: { ok: boolean; unsupported: readonly number[] };
  /**
   * Whether the feature used the model's text. Defaults to `check.ok`; pass it when the feature
   * has further rules, so text that passed the number check but failed another rule is reported
   * as replaced.
   */
  accepted?: boolean;
  /** Overrides the reason derived from the check ("numbers" when it failed, otherwise "rules"). */
  reason?: GuardReason;
  /** Number of figures in the text when the feature counts them with its own reader; otherwise counted here. */
  figuresChecked?: number;
}

/**
 * The record for a model text that was checked. `figuresChecked` is the count of numbers actually
 * found in the text; `unsupported` lists the ones that matched no fact.
 */
export function guardFromCheck(input: GuardFromCheck): GuardRecord {
  const all = (input.check.unsupported ?? []).filter(finite);
  const accepted = input.accepted ?? input.check.ok;
  const found = input.figuresChecked !== undefined ? count(input.figuresChecked) : countFigures(input.text);
  const core: Omit<GuardRecord, "feature" | "at" | "detail" | "facts"> = {
    source: accepted ? "model" : "code",
    // A figure can only be unsupported if it was found, whichever reader counted.
    figuresChecked: Math.max(found, all.length),
    figuresUnsupported: all.length,
    replaced: !accepted,
    unsupported: cap(all),
  };
  if (!accepted) core.reason = input.reason ?? (all.length ? "numbers" : "rules");
  else if (input.reason) core.reason = input.reason;
  return finish(input, core);
}

/** The record for a response where the model produced no text to check, so code text was used as written. */
export function guardWithoutModel(input: GuardCommon & { reason: GuardReason }): GuardRecord {
  return finish(input, { source: "code", figuresChecked: 0, figuresUnsupported: 0, replaced: false, unsupported: [], reason: input.reason });
}

export interface GuardShown extends GuardCommon {
  /** Number of figures found in the model's text. */
  figuresChecked: number;
  /** Figures in the text that the source does not contain. */
  unsupported: readonly number[];
  /** Figures of the source that the text lost. */
  missing?: readonly number[];
}

/**
 * The record for model text that is shown even when its numbers differ, with a visible warning
 * instead of a code-written replacement (a translation has no code-written version).
 */
export function guardShown(input: GuardShown): GuardRecord {
  const all = (input.unsupported ?? []).filter(finite);
  const lost = (input.missing ?? []).filter(finite);
  const core: Omit<GuardRecord, "feature" | "at" | "detail" | "facts"> = {
    source: "model",
    figuresChecked: Math.max(count(input.figuresChecked), all.length),
    figuresUnsupported: all.length,
    replaced: false,
    unsupported: cap(all),
  };
  if (all.length || lost.length) core.reason = "numbers";
  if (lost.length) core.missing = cap(lost);
  return finish(input, core);
}

/** "TimeoutError" / "AbortError" → timeout; a JSON syntax error → format; anything else → error. */
export function guardReasonForError(e: unknown): GuardReason {
  const name = (e as { name?: unknown } | null)?.name;
  if (name === "TimeoutError" || name === "AbortError") return "timeout";
  return e instanceof SyntaxError ? "format" : "error";
}

const REASONS: GuardReason[] = ["numbers", "rules", "empty", "format", "timeout", "unavailable", "error"];

/**
 * Read a record that arrived over the wire. Returns a clean copy, or null when it is not a guard
 * record. Counts and lists are re-derived so a malformed record cannot show impossible totals.
 */
export function parseGuardRecord(x: unknown): GuardRecord | null {
  if (!x || typeof x !== "object") return null;
  const r = x as Record<string, unknown>;
  if (typeof r.feature !== "string" || !r.feature.trim()) return null;
  if (r.source !== "model" && r.source !== "code") return null;
  if (typeof r.at !== "string" || Number.isNaN(new Date(r.at).getTime())) return null;
  const unsupported = cap(r.unsupported);
  const figuresUnsupported = Math.max(count(r.figuresUnsupported), unsupported.length);
  const record: GuardRecord = {
    feature: r.feature.trim().slice(0, 60),
    at: new Date(r.at).toISOString(),
    source: r.source,
    figuresChecked: Math.max(count(r.figuresChecked), figuresUnsupported),
    figuresUnsupported,
    replaced: r.replaced === true,
    unsupported,
  };
  if (REASONS.includes(r.reason as GuardReason)) record.reason = r.reason as GuardReason;
  const missing = cap(r.missing);
  if (missing.length) record.missing = missing;
  if (typeof r.detail === "string" && r.detail.trim()) record.detail = r.detail.trim().slice(0, 60);
  const facts = guardFacts(r.facts as Parameters<typeof guardFacts>[0]);
  if (facts) record.facts = facts;
  const recordedAt = (r.recorded as { at?: unknown } | null | undefined)?.at;
  if (typeof recordedAt === "string" && !Number.isNaN(new Date(recordedAt).getTime())) record.recorded = { at: new Date(recordedAt).toISOString() };
  return record;
}
