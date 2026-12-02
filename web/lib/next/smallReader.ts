// The fine-tuned small reader (ml/chat-intent/serve.py): turns a plan instruction into tool calls.
// It runs as its own service; this file is the web app's client for it. Nothing is assumed about
// where it runs: without SMALL_READER_URL the reader is simply not available.

import type { ToolCall } from "@/lib/next/chat";

const DEFAULT_TIMEOUT_MS = 6000;

/** Base URL of the reader service, or null when none is configured. */
export function smallReaderUrl(): string | null {
  const raw = (process.env.SMALL_READER_URL ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(raw) ? raw : null;
}

function timeoutMs(): number {
  const n = Number(process.env.SMALL_READER_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 500 && n <= 30_000 ? n : DEFAULT_TIMEOUT_MS;
}

export interface SmallReading {
  calls: ToolCall[];
  /** The service's own description of the model it loaded. */
  model: string;
  ms: number;
}

// When the reader is a private Cloud Run service (SMALL_READER_AUTH=google-id-token), each call
// carries an identity token for this service's own account, fetched from the metadata server.
const METADATA = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";
let token: { value: string; until: number } | null = null;

async function authHeader(base: string): Promise<Record<string, string>> {
  if ((process.env.SMALL_READER_AUTH ?? "") !== "google-id-token") return {};
  if (token && token.until > Date.now()) return { Authorization: `Bearer ${token.value}` };
  const res = await fetch(`${METADATA}?audience=${encodeURIComponent(base)}`, { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error("no identity token");
  // identity tokens last an hour; fetch a new one after 45 minutes
  token = { value: (await res.text()).trim(), until: Date.now() + 45 * 60_000 };
  return { Authorization: `Bearer ${token.value}` };
}

/** Wake the reader if it has scaled to zero. Waits only briefly; the answer is not needed. */
export async function wakeSmallReader(): Promise<void> {
  const base = smallReaderUrl();
  if (!base) return;
  try {
    await fetch(`${base}/health`, { headers: await authHeader(base), signal: AbortSignal.timeout(1500) });
  } catch {
    // still starting, or not reachable: the chat falls back to another reader
  }
}

/** Ask the reader. Null when it is not configured, does not answer, or answers with something that is not a list of calls. */
export async function readWithSmallModel(text: string, changes: { label: string; kind: string }[]): Promise<SmallReading | null> {
  const base = smallReaderUrl();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/read`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await authHeader(base)) },
      body: JSON.stringify({ text, changes: changes.map((c) => ({ label: c.label, kind: c.kind })) }),
      signal: AbortSignal.timeout(timeoutMs()),
    });
    if (!res.ok) return null;
    const d = await res.json();
    if (d?.valid !== true || !Array.isArray(d.calls)) return null;
    return { calls: d.calls as ToolCall[], model: typeof d.model === "string" ? d.model.slice(0, 80) : "fine-tuned model", ms: Number(d.ms) || 0 };
  } catch {
    return null;
  }
}
