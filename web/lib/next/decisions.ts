// Google's Decisions API (model gemini-decision-1): typed questions about a shared input, answered
// with calibrated probabilities and no generated text. HELIOS uses it in two places, both as an
// independent second opinion that is shown, never as the only judge:
//   · chat: which tool an instruction calls for, beside the reader that fills in the arguments;
//   · site photos: the probability that the photo shows each expected item, beside the two readers.
// The request and answer shapes are the ones documented at aistudio.google.com/docs/decisions-api.
// The builders and parsers are pure; `decide` is the only network call. Server only.

export const DECISION_MODEL = "gemini-decision-1";
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/decisions";

/** A probability at or above this is stated as a firm reading; below it the answer is shown as unsure. */
export const DECISION_FIRM = 0.9;
/** Below this probability the decision model is taken to say the item is not in the photo. */
export const DECISION_LIKELY = 0.5;

export type DecisionInput = string | ({ type: "text"; text: string } | { type: "image"; data: string; mime_type: string; resolution?: "low" | "medium" | "high" })[];
export type DecisionQuestion =
  | { type: "noul"; instructions: string; criteria?: { true_description: string; false_description: string } }
  | { type: "choice"; instructions: string; criteria: Record<string, string> };
export type DecisionAnswer =
  | { type: "noul"; noul: number; confidence: number }
  | { type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number };

export type DecisionResult = { ok: true; answers: Record<string, DecisionAnswer>; ms: number; inputTokens: number } | { ok: false; error: string };

const prob = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);

/** Keep only answers that have the documented shape for the question that was asked. */
export function parseAnswers(raw: any, questions: Record<string, DecisionQuestion>): Record<string, DecisionAnswer> {
  const out: Record<string, DecisionAnswer> = {};
  for (const [key, q] of Object.entries(questions)) {
    const a = raw?.answers?.[key];
    const confidence = prob(a?.confidence);
    if (!a || a.type !== q.type || confidence === null) continue;
    if (q.type === "noul") {
      const noul = prob(a.noul);
      if (noul !== null) out[key] = { type: "noul", noul, confidence };
    } else if (typeof a.choice === "string" && a.choice in q.criteria) {
      const probabilities: Record<string, number> = {};
      for (const k of Object.keys(q.criteria)) {
        const p = prob(a.probabilities?.[k]);
        if (p !== null) probabilities[k] = p;
      }
      out[key] = { type: "choice", choice: a.choice, probabilities, confidence };
    }
  }
  return out;
}

export async function decide(input: DecisionInput, questions: Record<string, DecisionQuestion>, opts: { key?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {}): Promise<DecisionResult> {
  const key = opts.key ?? process.env.GEMINI_API_KEY ?? "";
  if (!key) return { ok: false, error: "The decision model is not configured here." };
  const t0 = Date.now();
  try {
    const res = await (opts.fetchImpl ?? fetch)(ENDPOINT, {
      method: "POST",
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ model: DECISION_MODEL, input, questions }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
    });
    if (!res.ok) return { ok: false, error: `The decision model answered HTTP ${res.status}.` };
    const data = await res.json().catch(() => null);
    const answers = parseAnswers(data, questions);
    if (!Object.keys(answers).length) return { ok: false, error: "The decision model gave no usable answer." };
    return { ok: true, answers, ms: Date.now() - t0, inputTokens: Number(data?.usage?.total_input_tokens) || 0 };
  } catch (e: any) {
    return { ok: false, error: e?.name === "TimeoutError" || e?.name === "AbortError" ? "The decision model took too long." : "The decision model could not be reached." };
  }
}

// ---- Chat: which tool ----------------------------------------------------------------------------

/** The option used when the instruction is not an edit. Sorted after the tool names by the API; the key is self-describing. */
export const NOT_AN_EDIT = "other";

/** One choice question over the chat tools, described the way the tools describe themselves. */
export function toolQuestion(tools: readonly { name: string; description: string }[]): DecisionQuestion {
  const criteria: Record<string, string> = {};
  for (const t of tools) criteria[t.name] = t.description;
  criteria[NOT_AN_EDIT] = "A question, a greeting, or anything that is not a request to change the plan.";
  return { type: "choice", instructions: "A planner is editing a city plan by chat. Which one action does this instruction ask for first?", criteria };
}

export interface ToolDecision {
  tool: string;
  probability: number;
  ms: number;
  model: typeof DECISION_MODEL;
}

export function toolDecisionFrom(r: DecisionResult): ToolDecision | null {
  const a = r.ok ? r.answers.tool : null;
  return r.ok && a?.type === "choice" ? { tool: a.choice, probability: a.confidence, ms: r.ms, model: DECISION_MODEL } : null;
}

/** A sentence for the planner when the decision model is firm and the reader chose a different tool. */
export function toolDisagreement(decision: ToolDecision | null, firstCall: string | null): string | null {
  if (!decision || decision.probability < DECISION_FIRM) return null;
  const read = firstCall ?? NOT_AN_EDIT;
  if (decision.tool === read) return null;
  const words = (t: string) => (t === NOT_AN_EDIT ? "not an edit" : `"${t.replace(/_/g, " ")}"`);
  return `Google's decision model read this as ${words(decision.tool)} (${Math.round(decision.probability * 100)}%), but the reader chose ${words(read)}. Check the result.`;
}

// ---- Site photos: is each expected item there ----------------------------------------------------

export function photoQuestions(items: readonly string[]): Record<string, DecisionQuestion> {
  const q: Record<string, DecisionQuestion> = {};
  items.slice(0, 12).forEach((item, i) => {
    q[`item_${i}`] = {
      type: "noul",
      instructions: `Does the photo clearly show this, finished and in place: ${item}?`,
      criteria: { true_description: "It is visible in the photo, built and in place.", false_description: "It is not visible, is only under construction, or the photo is of something else." },
    };
  });
  return q;
}

export interface PhotoDecision {
  model: typeof DECISION_MODEL;
  ms: number;
  /** One entry per expected item, in order; `pYes` is null where the model gave no answer. */
  items: { item: string; pYes: number | null }[];
}

export function photoDecisionFrom(items: readonly string[], r: DecisionResult): PhotoDecision | null {
  if (!r.ok) return null;
  return {
    model: DECISION_MODEL,
    ms: r.ms,
    items: items.slice(0, 12).map((item, i) => {
      const a = r.answers[`item_${i}`];
      return { item, pYes: a?.type === "noul" ? a.noul : null };
    }),
  };
}

/** Set when the two readers passed the main item and the decision model thinks it is probably not there. */
export function photoDisagreement(d: PhotoDecision | null, readersPassed: boolean): string | null {
  const main = d?.items[0];
  if (!readersPassed || !main || main.pYes === null || main.pYes >= DECISION_LIKELY) return null;
  return `Both readers saw "${main.item}", but Google's decision model puts it at ${Math.round(main.pYes * 100)}%. Look at the photo before approving.`;
}

export async function decidePhoto(items: readonly string[], bytes: Uint8Array, mimeType: string, opts: { key?: string; fetchImpl?: typeof fetch } = {}): Promise<PhotoDecision | null> {
  if (!items.length) return null;
  const input: DecisionInput = [
    { type: "text", text: "A photo taken on site to show whether a planned change has been built." },
    { type: "image", data: Buffer.from(bytes).toString("base64"), mime_type: mimeType, resolution: "medium" },
  ];
  return photoDecisionFrom(items, await decide(input, photoQuestions(items), { key: opts.key, timeoutMs: 20_000, fetchImpl: opts.fetchImpl }));
}
