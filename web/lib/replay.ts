// Server-only record and replay for language-model calls.
//
// The upstream model is sometimes overloaded. With HELIOS_REPLAY set, a real response can be
// recorded once and served again for an identical request. A recorded response is never passed off
// as a live call: the Response carries the header `x-helios-replay: recorded; at=<iso>`, routes copy
// that into their JSON as `recorded: { at }`, and the UI labels it "Recorded response".
//
// HELIOS_REPLAY
//   unset / off   the live call, nothing read or written (this module only forwards)
//   record        the live call; every successful response is saved (an existing file is replaced)
//   replay        a saved response is served when one exists for the request; otherwise the live
//                 call is made and nothing is saved
//   replay-only   a saved response is served, or a 503 "REPLAY_MISS" is returned without calling
//                 upstream (for running with no network)
//
// Only calls that name a feature go through here (see geminiFetch `replay`, gemmaChat `replay`), so
// every replayed path is one whose route and screen show the recorded label.
//
// Files: <root>/<feature>/<key>.json, root = HELIOS_REPLAY_DIR or <cwd>/data/replay.
// No request headers, keys or tokens are ever written; see `secretFindings`.

import { createHash } from "crypto";
import { promises as fs } from "fs";
import path from "path";

export type ReplayMode = "off" | "record" | "replay" | "replay-only";

export const REPLAY_HEADER = "x-helios-replay";
export const REPLAY_MISS_STATUS = 503;
export const REPLAY_MISS_CODE = "REPLAY_MISS";
export const REPLAY_FILE_VERSION = 1;

/** What a route puts in its JSON when the model response it used was a recorded one. */
export interface RecordedMark {
  /** ISO time the response was recorded. */
  at: string;
}

export interface ReplayRequest {
  /** Feature id; also the directory the file is stored in (e.g. "next.chat"). */
  feature: string;
  /** Wire format of the request: "gemini" (generateContent) or "openai-chat" (chat completions). */
  provider: string;
  model: string;
  /** API method, e.g. "generateContent" or "chat/completions". */
  method: string;
  /** The JSON request body exactly as the caller built it. */
  body: unknown;
}

export interface ReplayRecord {
  version: number;
  key: string;
  feature: string;
  provider: string;
  model: string;
  method: string;
  /** ISO time of the original call. */
  recordedAt: string;
  upstreamStatus: number;
  /** How long the original call took, in milliseconds. Informational; replay adds no delay. */
  latencyMs: number;
  /** First characters of the user prompt, so a file can be audited by eye. */
  requestSummary: string;
  contentType: string;
  /** "utf8" for JSON and text bodies, "base64" for anything else (audio, images). */
  encoding: "utf8" | "base64";
  body: string;
}

let warnedMode = "";

/** The mode in force, read from the environment on every call. An unknown value means off. */
export function replayMode(): ReplayMode {
  const raw = (process.env.HELIOS_REPLAY ?? "").trim().toLowerCase();
  if (!raw || raw === "off") return "off";
  if (raw === "record" || raw === "replay" || raw === "replay-only") return raw;
  if (warnedMode !== raw) {
    warnedMode = raw;
    console.warn(`[replay] HELIOS_REPLAY has an unknown value; expected off, record, replay or replay-only. Treating it as off.`);
  }
  return "off";
}

/** Where recorded responses live. HELIOS_REPLAY_DIR overrides the default (used by the checks). */
export const replayRoot = (): string => process.env.HELIOS_REPLAY_DIR || path.join(process.cwd(), "data", "replay");

// ── Key ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Top-level body fields that identify the caller or the moment of the call and do not change the
 * answer. Only the top level is examined: the same names deeper down (a tool parameter called
 * "user", a "timestamp" inside the prompt data) are part of what the model is asked and stay in the key.
 */
const VOLATILE_TOP_LEVEL = new Set(["authorization", "api_key", "apikey", "key", "access_token", "token", "request_id", "requestid", "timestamp", "user"]);

function stripVolatile(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) if (!VOLATILE_TOP_LEVEL.has(k.toLowerCase())) out[k] = v;
  return out;
}

/** JSON with object keys sorted at every depth; array order is kept. `undefined` is dropped as JSON.stringify does. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(",")}]`;
  const o = value as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined && typeof o[k] !== "function").sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

/**
 * SHA-256 of the canonical (provider, model, method, body). Headers, credentials and the transport
 * (API key or Vertex) are not part of it; every prompt character, tool, image byte and generation
 * setting is.
 */
export function replayKey(req: Pick<ReplayRequest, "provider" | "model" | "method" | "body">): string {
  const canonical = canonicalJson({ v: REPLAY_FILE_VERSION, provider: req.provider, model: req.model, method: req.method, body: stripVolatile(req.body) });
  return createHash("sha256").update(canonical).digest("hex");
}

const featureDir = (feature: string): string => feature.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[.-]+/, "").slice(0, 60) || "unnamed";

export const replayFile = (feature: string, key: string): string => path.join(replayRoot(), featureDir(feature), `${key}.json`);

// ── Secrets ────────────────────────────────────────────────────────────────────────────────────

const SECRET_ENV_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;
const MIN_SECRET_LENGTH = 16;

// The look-behind keeps a run of base64 (audio, images) from matching by chance.
const SECRET_PATTERNS: [name: string, pattern: RegExp][] = [
  ["bearer token", /Bearer\s+[A-Za-z0-9._~+\/-]{16,}/],
  ["key= parameter", /[?&]key=[A-Za-z0-9_-]{8,}/],
  ["authorization header", /"(?:authorization|x-goog-api-key)"\s*:/i],
  ["Google API key", /(?<![A-Za-z0-9+\/_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9+\/_-])/],
  ["OAuth access token", /(?<![A-Za-z0-9+\/_-])ya29\.[0-9A-Za-z_-]{20,}/],
];

/**
 * Names of the secrets found in a text: configured credential values (environment variables whose
 * name contains KEY, TOKEN, SECRET, PASSWORD or CREDENTIAL) and credential-shaped strings. Returns
 * names only, never the values.
 */
export function secretFindings(text: string, env: Record<string, string | undefined> = process.env): string[] {
  const found: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!value || value.length < MIN_SECRET_LENGTH || !SECRET_ENV_NAME.test(name)) continue;
    if (text.includes(value)) found.push(`value of ${name}`);
  }
  for (const [name, pattern] of SECRET_PATTERNS) if (pattern.test(text)) found.push(name);
  return found;
}

function redact(text: string): string {
  let out = text;
  for (const [, pattern] of SECRET_PATTERNS) out = out.replace(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`), "[removed]");
  for (const [name, value] of Object.entries(process.env)) if (value && value.length >= MIN_SECRET_LENGTH && SECRET_ENV_NAME.test(name)) out = out.split(value).join("[removed]");
  return out;
}

// ── Request summary ────────────────────────────────────────────────────────────────────────────

const SUMMARY_CHARS = 200;

/** The start of the last user turn (Gemini `contents` or chat `messages`), for auditing files by eye. */
export function requestSummary(body: unknown): string {
  const b = (body ?? {}) as { contents?: unknown; messages?: unknown };
  let text = "";
  if (Array.isArray(b.contents)) {
    const turns = b.contents as { role?: string; parts?: { text?: unknown }[] }[];
    const turn = [...turns].reverse().find((c) => !c?.role || c.role === "user") ?? turns[turns.length - 1];
    text = (Array.isArray(turn?.parts) ? turn.parts : []).map((p) => (typeof p?.text === "string" ? p.text : "")).filter(Boolean).join(" ");
  } else if (Array.isArray(b.messages)) {
    const turns = b.messages as { role?: string; content?: unknown }[];
    const turn = [...turns].reverse().find((m) => m?.role === "user") ?? turns[turns.length - 1];
    text = typeof turn?.content === "string" ? turn.content : "";
  }
  return redact(text.replace(/\s+/g, " ").trim().slice(0, SUMMARY_CHARS));
}

// ── Storage ────────────────────────────────────────────────────────────────────────────────────

const TEXT_TYPE = /^(?:application\/(?:[a-z0-9.+-]*json|xml)|text\/)/i;
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
const cache = new Map<string, ReplayRecord>();
let cacheBytes = 0;

function cacheSet(file: string, record: ReplayRecord) {
  const old = cache.get(file);
  if (old) {
    cacheBytes -= old.body.length;
    cache.delete(file);
  }
  if (record.body.length > CACHE_MAX_BYTES / 2) return;
  cache.set(file, record);
  cacheBytes += record.body.length;
  while (cacheBytes > CACHE_MAX_BYTES) {
    const oldest = cache.keys().next().value as string;
    cacheBytes -= cache.get(oldest)?.body.length ?? 0;
    cache.delete(oldest);
  }
}

/** Forget what was read from disk (the checks switch directories between cases). */
export function clearReplayCache(): void {
  cache.clear();
  cacheBytes = 0;
}

/** A file's contents as a record, or null when it is not a well-formed one. */
export function parseReplayRecord(text: string): ReplayRecord | null {
  let r: Partial<ReplayRecord>;
  try {
    r = JSON.parse(text);
  } catch {
    return null;
  }
  if (!r || typeof r !== "object" || r.version !== REPLAY_FILE_VERSION) return null;
  if (typeof r.key !== "string" || !/^[0-9a-f]{64}$/.test(r.key) || typeof r.feature !== "string" || typeof r.body !== "string") return null;
  if (typeof r.recordedAt !== "string" || Number.isNaN(new Date(r.recordedAt).getTime())) return null;
  if (typeof r.upstreamStatus !== "number" || (r.encoding !== "utf8" && r.encoding !== "base64") || typeof r.contentType !== "string") return null;
  return r as ReplayRecord;
}

async function readRecord(feature: string, key: string): Promise<ReplayRecord | null> {
  const file = replayFile(feature, key);
  const hit = cache.get(file);
  if (hit) return hit;
  const text = await fs.readFile(file, "utf8").catch(() => null);
  if (text === null) return null;
  const record = parseReplayRecord(text);
  if (!record || record.key !== key) return null;
  cacheSet(file, record);
  return record;
}

async function writeRecord(record: ReplayRecord): Promise<void> {
  const text = `${JSON.stringify(record, null, 1)}\n`;
  const secrets = secretFindings(text);
  if (secrets.length) throw new Error(`response not recorded: it contains ${secrets.join(", ")}`);
  const file = replayFile(record.feature, record.key);
  // Written under a temporary name first, so a half-written file is never served.
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.writeFile(tmp, text);
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
  cacheSet(file, record);
}

// ── Responses ──────────────────────────────────────────────────────────────────────────────────

function recordedResponse(record: ReplayRecord): Response {
  const body = record.encoding === "base64" ? new Uint8Array(Buffer.from(record.body, "base64")) : record.body;
  return new Response(body, { status: record.upstreamStatus, headers: { "Content-Type": record.contentType, [REPLAY_HEADER]: `recorded; at=${record.recordedAt}` } });
}

function missResponse(req: ReplayRequest): Response {
  const message = `No recorded response for this ${req.feature} request (HELIOS_REPLAY=replay-only). The model was not called.`;
  return new Response(JSON.stringify({ error: { code: REPLAY_MISS_STATUS, status: REPLAY_MISS_CODE, message } }), {
    status: REPLAY_MISS_STATUS,
    headers: { "Content-Type": "application/json", [REPLAY_HEADER]: "miss" },
  });
}

/** `{ at }` when the Response is a recorded one, otherwise undefined. */
export function recordedFrom(res: Pick<Response, "headers"> | null | undefined): RecordedMark | undefined {
  const m = /^recorded;\s*at=(\S+)$/.exec(res?.headers?.get(REPLAY_HEADER) ?? "");
  return m && !Number.isNaN(new Date(m[1]).getTime()) ? { at: m[1] } : undefined;
}

/** True for the 503 returned in replay-only mode when nothing is recorded for the request. */
export const isReplayMiss = (res: Pick<Response, "headers"> | null | undefined): boolean => res?.headers?.get(REPLAY_HEADER) === "miss";

/**
 * Run one model call under the mode in force. `live` makes the real call and is the only thing
 * invoked when the mode is off. A recorded response is returned as soon as it is read: whole, with
 * no added delay.
 */
export async function replayFetch(req: ReplayRequest, live: () => Promise<Response>): Promise<Response> {
  const mode = replayMode();
  if (mode === "off") return live();

  const key = replayKey(req);
  if (mode === "replay" || mode === "replay-only") {
    const record = await readRecord(req.feature, key);
    if (record) return recordedResponse(record);
    return mode === "replay-only" ? missResponse(req) : live();
  }

  // record
  const t0 = Date.now();
  const res = await live();
  if (!res.ok) return res;
  try {
    const bytes = Buffer.from(await res.clone().arrayBuffer());
    const contentType = res.headers.get("Content-Type") ?? "application/octet-stream";
    const asText = TEXT_TYPE.test(contentType);
    await writeRecord({
      version: REPLAY_FILE_VERSION,
      key,
      feature: req.feature,
      provider: req.provider,
      model: req.model,
      method: req.method,
      recordedAt: new Date().toISOString(),
      upstreamStatus: res.status,
      latencyMs: Date.now() - t0,
      requestSummary: requestSummary(req.body),
      contentType,
      encoding: asText ? "utf8" : "base64",
      body: asText ? bytes.toString("utf8") : bytes.toString("base64"),
    });
  } catch (e) {
    // Recording never changes the answer the caller gets.
    console.warn(`[replay] ${req.feature}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return res;
}
