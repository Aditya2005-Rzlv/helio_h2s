// Server side of the photo check: validate the upload, ask Gemini vision to fill the form,
// validate the form, let code set the importance. Used by the API route and by the labelled
// test-set script, so both exercise the same path. The photo is held in memory for the one
// request and never written anywhere.

import { geminiFetch } from "@/lib/gemini";
import type { WorldModifier } from "@/lib/compass/world/types";
import {
  BUILT_CHECK_DISCLAIMER, builtCheckPrompt, coerceBuiltCheck, expectedEvidence, importanceOf, importanceReason, summaryLine,
  type BuiltCheckResult, type ExpectedEvidence, type Importance,
} from "./builtCheck";
import { decidePhoto, photoDisagreement } from "./decisions";
import { combineReadings, coverageSummary, coerceReaderExtras, extraQuestions, readingFrom, walkthroughPrompt, READERS, type Coverage, type DualRead, type ReaderExtras, type ReaderReading, type ReaderSpec } from "./dualRead";
import type { IntegrityCheck } from "./evidence";
import { geminiText, stripFences } from "./translate";

export const BUILT_CHECK_MODEL = "gemini-3.8-flash";
export const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];

/** The parts of a modifier the check reads. Anything else the client sent is ignored. */
export type CheckModifier = Pick<WorldModifier, "id" | "label" | "effects" | "economics" | "metadata" | "kind">;

export interface BuiltCheckResponse {
  result: BuiltCheckResult;
  importance: Importance;
  importanceReason: string;
  summary: string;
  expected: ExpectedEvidence;
  disclaimer: string;
  /** One reader's answers to the extra dual-read questions, when it was asked them. */
  extras?: ReaderExtras;
  /** The model that answered, as the response reported it. */
  answeredBy?: string;
  /** Present when two readers were asked: both readings and what code made of them. */
  dual?: DualRead;
  /** Which expected items this photo evidences, and what another photo should show. Present with `dual`. */
  coverage?: Coverage;
  /** Integrity checks on the photo, when the caller ran them. */
  integrity?: IntegrityCheck[];
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; status: number; error: string };
const fail = (status: number, error: string): Outcome<never> => ({ ok: false, status, error });

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);

/** Keep only the fields the check uses, and refuse a modifier that lacks them. */
export function pickModifier(raw: unknown): CheckModifier | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const m = raw as Record<string, any>;
  const builtYear = num(m.metadata?.builtYear);
  const capexUsd = num(m.economics?.capexUsd);
  if (builtYear == null || capexUsd == null || capexUsd < 0) return null;
  if (!m.effects || typeof m.effects !== "object" || Array.isArray(m.effects)) return null;
  return {
    id: typeof m.id === "string" ? m.id.slice(0, 80) : "",
    label: typeof m.label === "string" ? m.label.slice(0, 200) : "",
    kind: typeof m.kind === "string" ? m.kind.slice(0, 40) : undefined,
    effects: m.effects,
    economics: { capexUsd, annualOpexUsd: num(m.economics?.annualOpexUsd) ?? 0, lifetimeYears: num(m.economics?.lifetimeYears) ?? 0 },
    metadata: { createdBy: "user", confidence: "calibrated proxy", builtYear },
  };
}

/** The image type the bytes actually are (not what the upload claims). */
export function sniffImage(b: Uint8Array): PhotoType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

export function validatePhoto(bytes: Uint8Array, claimedType: unknown): Outcome<{ bytes: Uint8Array; mimeType: PhotoType }> {
  const claimed = typeof claimedType === "string" ? claimedType.toLowerCase().split(";")[0].trim() : "";
  if (!(PHOTO_TYPES as readonly string[]).includes(claimed)) return fail(415, "photo must be a JPEG, PNG or WebP image");
  if (bytes.length === 0) return fail(400, "photo is empty");
  if (bytes.length > MAX_PHOTO_BYTES) return fail(413, `photo is too large (${(bytes.length / 1048576).toFixed(1)} MB; the limit is 6 MB)`);
  const actual = sniffImage(bytes);
  if (!actual) return fail(415, "the file is not a JPEG, PNG or WebP image");
  return { ok: true, value: { bytes, mimeType: actual } };
}

export function validateYear(raw: unknown): number | null {
  const y = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof y === "number" && Number.isInteger(y) && y >= 2000 && y <= 2100 ? y : null;
}

export function builtCheckRequestBody(modifier: CheckModifier, expected: ExpectedEvidence, bytes: Uint8Array, mimeType: PhotoType) {
  return {
    contents: [
      {
        role: "user",
        parts: [{ inlineData: { mimeType, data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString("base64") } }, { text: builtCheckPrompt(modifier, expected) }],
      },
    ],
    generationConfig: { temperature: 0.1, maxOutputTokens: 4096, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } },
  };
}

/** The model's reply text → validated form (null when it is not a form). */
export function parseBuiltCheck(text: string): BuiltCheckResult | null {
  try {
    const j = JSON.parse(stripFences(text));
    return coerceBuiltCheck(Array.isArray(j) ? j[0] : j);
  } catch {
    return null;
  }
}

/** Everything code decides once the form is validated. */
export function assemble(modifier: CheckModifier, year: number, result: BuiltCheckResult, expected = expectedEvidence(modifier)): BuiltCheckResponse {
  const importance = importanceOf(modifier, result, year);
  return { result, importance, importanceReason: importanceReason(modifier, result, year), summary: summaryLine(modifier, result, importance, year), expected, disclaimer: BUILT_CHECK_DISCLAIMER };
}

export async function runBuiltCheck(
  input: { modifier: CheckModifier; year: number; bytes: Uint8Array; mimeType: PhotoType },
  opts: { key?: string; model?: string; /** Feature name for record and replay (lib/replay.ts). Left unset for paid checks, which always read the photo live. */ replay?: string } = {}
): Promise<Outcome<BuiltCheckResponse & { recorded?: { at: string } }>> {
  const expected = expectedEvidence(input.modifier);
  let res: Response;
  try {
    res = await geminiFetch(opts.model ?? BUILT_CHECK_MODEL, "generateContent", builtCheckRequestBody(input.modifier, expected, input.bytes, input.mimeType), { key: opts.key, signal: AbortSignal.timeout(60_000), replay: opts.replay });
  } catch (e) {
    return fail(502, `the photo check could not reach Gemini: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) return fail(502, `Gemini answered HTTP ${res.status}`);
  const text = geminiText(await res.json().catch(() => null));
  const result = parseBuiltCheck(text);
  if (!result) return fail(502, "Gemini did not return a usable result form; nothing was assumed. Try again.");
  const value = assemble(input.modifier, input.year, result, expected);
  // Set only when the reply was a recorded response served by replay; absent for a live read.
  const at = /^recorded;\s*at=(\S+)$/.exec(res.headers.get("x-helios-replay") ?? "")?.[1];
  return { ok: true, value: at ? { ...value, recorded: { at } } : value };
}

// ---- Two readers -----------------------------------------------------------------------------------

export interface ReaderInput {
  modifier: CheckModifier;
  year: number;
  expected: ExpectedEvidence;
  bytes: Uint8Array;
  mimeType: PhotoType;
  reader: ReaderSpec;
}
/** One reader's reply: the validated single-read form plus the extra answers. */
export type PhotoReader = (input: ReaderInput, opts?: { key?: string; replay?: string }) => Promise<Outcome<BuiltCheckResponse & { recorded?: { at: string } }>>;

/** The prompt one reader gets. Reader A: the single-read prompt plus the extra keys. Reader B: its own wording. */
export function readerPrompt(modifier: CheckModifier, expected: ExpectedEvidence, reader: ReaderSpec): string {
  if (reader.wording === "walkthrough") return walkthroughPrompt(modifier.label, expected);
  return builtCheckPrompt(modifier, expected).replace(/\nReturn only the JSON object\.$/, "") + "\n" + extraQuestions(expected);
}

/** A reader's reply text → the validated form and the extra answers (null when it is not a form). */
export function parseReaderReply(text: string, itemCount: number): { result: BuiltCheckResult; extras: ReaderExtras } | null {
  try {
    const j = JSON.parse(stripFences(text));
    const raw = Array.isArray(j) ? j[0] : j;
    const result = coerceBuiltCheck(raw);
    return result ? { result, extras: coerceReaderExtras(raw, itemCount) } : null;
  } catch {
    return null;
  }
}

/** Ask one reader. Live unless `opts.replay` names a feature (never set for payment decisions). */
export const geminiReader: PhotoReader = async (input, opts = {}) => {
  const body = builtCheckRequestBody(input.modifier, input.expected, input.bytes, input.mimeType);
  body.contents[0].parts[1] = { text: readerPrompt(input.modifier, input.expected, input.reader) } as any;
  let res: Response;
  try {
    res = await geminiFetch(input.reader.model, "generateContent", body, { key: opts.key, signal: AbortSignal.timeout(60_000), replay: opts.replay ? `${opts.replay}.reader-${input.reader.id.toLowerCase()}` : undefined });
  } catch (e) {
    return fail(502, `could not reach the model: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) return fail(502, `the model answered HTTP ${res.status}`);
  const data = await res.json().catch(() => null);
  const parsed = parseReaderReply(geminiText(data), input.expected.items.length);
  if (!parsed) return fail(502, "the model did not return a usable form");
  const answeredBy = typeof (data as any)?.modelVersion === "string" ? ((data as any).modelVersion as string).slice(0, 80) : undefined;
  const at = /^recorded;\s*at=(\S+)$/.exec(res.headers.get("x-helios-replay") ?? "")?.[1];
  return { ok: true, value: { ...assemble(input.modifier, input.year, parsed.result, input.expected), extras: parsed.extras, ...(answeredBy ? { answeredBy } : {}), ...(at ? { recorded: { at } } : {}) } };
};

let photoReader: PhotoReader = geminiReader;
/** Tests swap the reader in, so no model is called. */
export const setPhotoReader = (r: PhotoReader | null) => {
  photoReader = r ?? geminiReader;
};

/** One reader's outcome as a reading. A reader that throws, times out or answers badly is a failed reading. */
export function toReading(reader: ReaderSpec, out: Outcome<BuiltCheckResponse> | null, itemCount: number, error?: string): ReaderReading {
  if (!out) return { ok: false, reader, error: error ?? "no answer" };
  if (out.ok === false) return { ok: false, reader, error: out.error };
  return readingFrom(reader, out.value.result, out.value.extras, itemCount, out.value.answeredBy);
}

export interface DualReadResult {
  dual: DualRead;
  /** The successful single-read responses, in reader order (null where a reader failed). */
  responses: [(BuiltCheckResponse & { recorded?: { at: string } }) | null, (BuiltCheckResponse & { recorded?: { at: string } }) | null];
}

/** Ask both readers at the same time and combine their readings in code. Never throws. */
export async function dualRead(input: Omit<ReaderInput, "reader">, opts: { key?: string; replay?: string; read?: PhotoReader } = {}): Promise<DualReadResult> {
  const read = opts.read ?? photoReader;
  const n = input.expected.items.length;
  const outs = await Promise.all(
    READERS.map(async (reader) => {
      try {
        return { reader, out: await read({ ...input, reader }, { key: opts.key, replay: opts.replay }), error: undefined as string | undefined };
      } catch (e) {
        return { reader, out: null, error: e instanceof Error ? e.message : String(e) };
      }
    })
  );
  const [a, b] = outs.map((o) => toReading(o.reader, o.out, n, o.error));
  return { dual: combineReadings(input.expected.items, a, b), responses: [outs[0].out?.ok ? outs[0].out.value : null, outs[1].out?.ok ? outs[1].out.value : null] };
}

/**
 * The built check with two readers. The response keeps the single-read shape and adds `dual` and
 * `coverage`. `result.verdict` is what BOTH readers agree on ("cannot_judge" when they do not agree
 * or one failed), and the importance and summary are worked out from that; each reader's own
 * verdict is in `dual.readers`. The boxes, the list of things seen and the note are reader A's
 * (reader B's when A failed). Fails only when neither reader gave a usable form.
 */
export async function runDualBuiltCheck(
  input: { modifier: CheckModifier; year: number; bytes: Uint8Array; mimeType: PhotoType; expected?: ExpectedEvidence },
  opts: { key?: string; replay?: string; read?: PhotoReader } = {}
): Promise<Outcome<BuiltCheckResponse & { dual: DualRead; coverage: Coverage; recorded?: { at: string } }>> {
  const expected = input.expected ?? expectedEvidence(input.modifier);
  // Google's decision model is asked about the same photo at the same time, where a key is set and
  // the readers are the real ones. Its probabilities are shown beside the readers and never decide.
  const decisionP = opts.key && !opts.read && photoReader === geminiReader ? decidePhoto(expected.items, input.bytes, input.mimeType, { key: opts.key }).catch(() => null) : Promise.resolve(null);
  const [{ dual, responses }, decision] = await Promise.all([dualRead({ modifier: input.modifier, year: input.year, expected, bytes: input.bytes, mimeType: input.mimeType }, opts), decisionP]);
  if (decision) {
    dual.decision = decision;
    const doubt = photoDisagreement(decision, dual.items[0]?.agreed === "present");
    if (doubt) dual.decisionNote = doubt;
  }
  const base = responses[0] ?? responses[1];
  if (!base) return fail(502, `Neither reader gave a usable reading; nothing was assumed. ${dual.triggers.join(" ")}`.trim());
  const value = assemble(input.modifier, input.year, { ...base.result, verdict: dual.verdict ?? "cannot_judge" }, expected);
  // Reported as recorded only when every reading shown came from a recording.
  const recorded = responses.every((r) => !r || r.recorded) ? base.recorded : undefined;
  const accepted = dual.outcome === "pass" || dual.outcome === "partial";
  return { ok: true, value: { ...value, dual, coverage: coverageSummary(expected.items, accepted ? [{ n: 1, items: dual.items }] : []), ...(recorded ? { recorded } : {}) } };
}
