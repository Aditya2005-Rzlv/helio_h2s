// Safety screening of free text with Google Cloud Model Armor.
//
// Text a member of the public types, and text fetched from outside (press reports, feedback), is
// screened against a Model Armor template before it reaches a model. The template decides which
// filters run (prompt injection and jailbreak, harmful content, sensitive data).
//
// Configuration (server only):
//   MODEL_ARMOR_TEMPLATE   template id; screening is off when this is unset
//   MODEL_ARMOR_LOCATION   template region (default asia-southeast1)
//   GOOGLE_CLOUD_PROJECT   project that owns the template
//
// Calls are made as the service account through the metadata server, the same way Vertex calls are
// (lib/gemini.ts), so there is no key to manage. Outside Google Cloud there is no metadata server
// and the screen reports "skipped".
//
// Failure policy is the caller's choice. `screenText` never throws: an outage, a timeout or a
// filter that did not run comes back as state "skipped" with the reason, and the caller decides
// whether to continue (most routes) or stop (routes that send messages to people).

import { vertexToken } from "@/lib/gemini";

export type ScreenState = "clear" | "blocked" | "skipped";

export type ScreenFilter = "prompt_injection" | "harmful_content" | "sensitive_data" | "malicious_link" | "other";

export interface ScreenResult {
  state: ScreenState;
  /** Filters that matched (state "blocked"), in a fixed order. */
  matched: ScreenFilter[];
  /** Filters the service reported as not run (too long, unsupported language, error). */
  notRun: ScreenFilter[];
  /** Why the screen was skipped, when it was. */
  reason?: "not_configured" | "timeout" | "unavailable" | "too_short";
  ms: number;
}

export type ScreenKind = "prompt" | "response";

const TIMEOUT_MS = 1_500;
/** Model Armor returns no match for prompts under three words; a call would add latency for nothing. */
const MIN_WORDS = 3;
/** Thai, Chinese and Japanese are written without spaces, so a long sentence can be one "word". */
const MIN_CHARS_UNSPACED = 12;

/** True when the text is too short for the screen to say anything about it. Exported for tests. */
export function tooShortToScreen(text: string): boolean {
  const clean = String(text ?? "").trim();
  return clean.split(/\s+/).filter(Boolean).length < MIN_WORDS && Array.from(clean).length < MIN_CHARS_UNSPACED;
}

const FILTER_NAMES: Record<string, ScreenFilter> = {
  pi_and_jailbreak: "prompt_injection",
  rai: "harmful_content",
  sdp: "sensitive_data",
  malicious_uris: "malicious_link",
  csam: "harmful_content",
};

const ORDER: ScreenFilter[] = ["prompt_injection", "harmful_content", "sensitive_data", "malicious_link", "other"];

export interface ScreenConfig {
  project: string;
  location: string;
  template: string;
}

export function screenConfig(env: Record<string, string | undefined> = process.env): ScreenConfig | null {
  const template = (env.MODEL_ARMOR_TEMPLATE ?? "").trim();
  const project = (env.GOOGLE_CLOUD_PROJECT ?? "").trim();
  if (!template || !project) return null;
  return { project, template, location: (env.MODEL_ARMOR_LOCATION ?? "asia-southeast1").trim() || "asia-southeast1" };
}

export const screenUrl = (c: ScreenConfig, kind: ScreenKind): string =>
  `https://modelarmor.${c.location}.rep.googleapis.com/v1/projects/${c.project}/locations/${c.location}/templates/${c.template}:${kind === "prompt" ? "sanitizeUserPrompt" : "sanitizeModelResponse"}`;

/** One filter's result object can be nested one level down under a key such as `raiFilterResult`. */
function filterStates(entry: unknown): { match?: string; execution?: string } {
  if (!entry || typeof entry !== "object") return {};
  const direct = entry as Record<string, unknown>;
  if (typeof direct.matchState === "string" || typeof direct.executionState === "string") return { match: direct.matchState as string, execution: direct.executionState as string };
  for (const v of Object.values(direct)) {
    if (v && typeof v === "object") {
      const inner = v as Record<string, unknown>;
      // Sensitive-data results nest once more (inspectResult / deidentifyResult).
      const leaf = typeof inner.matchState === "string" || typeof inner.executionState === "string" ? inner : (Object.values(inner).find((x) => x && typeof x === "object" && ("matchState" in (x as object) || "executionState" in (x as object))) as Record<string, unknown> | undefined);
      if (leaf) return { match: leaf.matchState as string | undefined, execution: leaf.executionState as string | undefined };
    }
  }
  return {};
}

/** Reads a Model Armor sanitize response. Exported for tests. */
export function readScreenResponse(body: unknown): Pick<ScreenResult, "state" | "matched" | "notRun"> {
  const result = (body as any)?.sanitizationResult;
  const filters: Record<string, unknown> = result?.filterResults && typeof result.filterResults === "object" ? result.filterResults : {};
  const matched = new Set<ScreenFilter>();
  const notRun = new Set<ScreenFilter>();
  for (const [key, entry] of Object.entries(filters)) {
    const name = FILTER_NAMES[key] ?? "other";
    const s = filterStates(entry);
    if (s.match === "MATCH_FOUND") matched.add(name);
    if (s.execution && s.execution !== "EXECUTION_SUCCESS") notRun.add(name);
  }
  // The top-level state can say "no match" while a filter was skipped, so each filter is read too.
  if (result?.filterMatchState === "MATCH_FOUND" && matched.size === 0) matched.add("other");
  const sort = (s: Set<ScreenFilter>) => ORDER.filter((f) => s.has(f));
  return { state: matched.size ? "blocked" : "clear", matched: sort(matched), notRun: sort(notRun) };
}

export interface ScreenOptions {
  kind?: ScreenKind;
  config?: ScreenConfig | null;
  fetchImpl?: typeof fetch;
  tokenImpl?: () => Promise<string>;
  timeoutMs?: number;
}

/** Screens one piece of text. Never throws. */
export async function screenText(text: string, o: ScreenOptions = {}): Promise<ScreenResult> {
  const started = Date.now();
  const done = (r: Omit<ScreenResult, "ms">): ScreenResult => ({ ...r, ms: Date.now() - started });
  const config = o.config === undefined ? screenConfig() : o.config;
  if (!config) return done({ state: "skipped", matched: [], notRun: [], reason: "not_configured" });
  const clean = String(text ?? "").trim();
  if (tooShortToScreen(clean)) return done({ state: "skipped", matched: [], notRun: [], reason: "too_short" });
  const kind = o.kind ?? "prompt";
  try {
    const token = await (o.tokenImpl ?? vertexToken)();
    const res = await (o.fetchImpl ?? fetch)(screenUrl(config, kind), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(kind === "prompt" ? { userPromptData: { text: clean } } : { modelResponseData: { text: clean } }),
      signal: AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) return done({ state: "skipped", matched: [], notRun: [], reason: "unavailable" });
    return done(readScreenResponse(await res.json()));
  } catch (e: any) {
    return done({ state: "skipped", matched: [], notRun: [], reason: e?.name === "TimeoutError" || e?.name === "AbortError" ? "timeout" : "unavailable" });
  }
}

const FILTER_WORDS: Record<ScreenFilter, string> = {
  prompt_injection: "an attempt to override the assistant's instructions",
  harmful_content: "harmful content",
  sensitive_data: "sensitive personal or financial data",
  malicious_link: "a link flagged as unsafe",
  other: "a safety rule",
};

/** One sentence for the person whose text was stopped. */
export function blockedMessage(r: Pick<ScreenResult, "matched">): string {
  const what = r.matched.map((f) => FILTER_WORDS[f]);
  const list = what.length <= 1 ? what[0] ?? FILTER_WORDS.other : `${what.slice(0, -1).join(", ")} and ${what[what.length - 1]}`;
  return `This text was not sent to the model: the safety screen found ${list}.`;
}

/** The compact record a route returns so the interface can show what the screen did. */
export interface ScreenNote {
  state: ScreenState;
  matched?: ScreenFilter[];
  notRun?: ScreenFilter[];
  reason?: ScreenResult["reason"];
}

export function screenNote(r: ScreenResult): ScreenNote {
  return { state: r.state, ...(r.matched.length ? { matched: r.matched } : {}), ...(r.notRun.length ? { notRun: r.notRun } : {}), ...(r.reason ? { reason: r.reason } : {}) };
}
