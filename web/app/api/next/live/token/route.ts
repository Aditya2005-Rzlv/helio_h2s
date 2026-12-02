import { NextResponse } from "next/server";
import { isLangCode, LANG_CODES_TEXT } from "@/lib/next/lang";
import { DEFAULT_LIVE_MODEL, liveSetup, sanitiseLiveContext } from "@/lib/next/live/prompt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

/**
 * POST { lang, context, resumeHandle? } → { token, model, expiresAt, newSessionExpiresAt }
 *
 * Mints a short-lived, single-use token the browser uses to open a Gemini Live WebSocket
 * directly. The long-lived API key stays on the server: it is sent only to Google, in a header,
 * and is never written into a response or an error message.
 *
 * The whole session setup (model, system instruction, tools, audio output, transcription) is
 * placed inside the token as `bidiGenerateContentSetup` with no field mask. The API reference
 * states that the effective setup is then taken entirely from the token and the setup message
 * of the connection is ignored, so a browser holding the token cannot swap the instruction or
 * the tools. The instruction is built here from clipped plan context (names, kinds, years); the
 * browser never supplies instruction text.
 *
 * 503: no Gemini API key configured.   501: only Vertex AI is configured (see below).
 * 429: too many tokens for this address.   502: Google refused or could not be reached.
 */

const AUTH_TOKENS_URL = "https://generativelanguage.googleapis.com/v1beta/auth_tokens";
/** How long the token can open a new connection. */
const NEW_SESSION_MS = 60_000;
/** How long messages are accepted on a connection opened with it. A connection lasts about 10 minutes. */
const EXPIRE_MS = 15 * 60_000;

// ---- Rate limit (per address, in memory) -------------------------------------------------------
// One instance, one map: enough to stop a page from minting tokens in a loop. It is not a
// substitute for authentication, and it resets when the server restarts.
const WINDOW_MS = 5 * 60_000;
const MAX_PER_WINDOW = 12;
const MAX_TRACKED = 5_000;
const hits = new Map<string, number[]>();

function clientAddress(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0] : req.headers.get("x-real-ip") ?? "local").trim().slice(0, 64) || "local";
}

/** Returns 0 when the request may proceed, otherwise the seconds to wait. */
function rateLimited(address: string, now: number): number {
  const recent = (hits.get(address) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) {
    hits.set(address, recent);
    return Math.max(1, Math.ceil((recent[0] + WINDOW_MS - now) / 1000));
  }
  recent.push(now);
  hits.delete(address); // re-insert so the map stays ordered by last use
  hits.set(address, recent);
  if (hits.size > MAX_TRACKED) {
    for (const [k, v] of hits) {
      if (hits.size <= MAX_TRACKED) break;
      if (k !== address && v.every((t) => now - t >= WINDOW_MS)) hits.delete(k);
    }
    while (hits.size > MAX_TRACKED) hits.delete(hits.keys().next().value as string);
  }
  return 0;
}

const plain = (status: number, error: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  NextResponse.json({ error, ...extra }, { status, headers: { "Cache-Control": "no-store", ...headers } });

export async function POST(req: Request) {
  const key = process.env.GEMINI_API_KEY ?? "";
  if (!key) {
    // lib/gemini.ts uses Vertex AI when GOOGLE_CLOUD_PROJECT is set. Ephemeral tokens are a
    // Gemini Developer API feature (the official SDK refuses to create them on Vertex), so a
    // Vertex-only server cannot hand the browser a token.
    if (process.env.GOOGLE_CLOUD_PROJECT) {
      return plain(501, "Live voice is not available on this server. It is set up for Vertex AI, and the short-lived browser tokens that live voice needs are only issued by the Gemini API. Add a GEMINI_API_KEY to enable it. The text chat still works.", { fallback: "chat" });
    }
    return plain(503, "Live voice needs a Gemini API key, and none is configured on this server. The text chat still works.", { fallback: "chat" });
  }

  const wait = rateLimited(clientAddress(req), Date.now());
  if (wait) return plain(429, `Too many voice sessions were started from this address. Try again in about ${wait} seconds.`, { retryAfterSeconds: wait }, { "Retry-After": String(wait) });

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return plain(400, "A JSON body is required.");
  const lang = body.lang ?? "en";
  if (!isLangCode(lang)) return plain(400, `lang must be one of ${LANG_CODES_TEXT}.`);
  // The handle comes from the Live API through the browser. It is passed back as an opaque string.
  const handle = body.resumeHandle;
  if (handle != null && (typeof handle !== "string" || handle.length > 4096 || /[\u0000-\u001f\s]/.test(handle))) return plain(400, "resumeHandle is not valid.");

  const model = process.env.GEMINI_LIVE_MODEL || DEFAULT_LIVE_MODEL;
  const now = Date.now();
  const expiresAt = new Date(now + EXPIRE_MS).toISOString();
  const newSessionExpiresAt = new Date(now + NEW_SESSION_MS).toISOString();

  let res: Response;
  try {
    res = await fetch(AUTH_TOKENS_URL, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        uses: 1,
        expireTime: expiresAt,
        newSessionExpireTime: newSessionExpiresAt,
        bidiGenerateContentSetup: liveSetup({ model, context: sanitiseLiveContext(body.context, lang), resumeHandle: handle || null }),
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    const name = e instanceof Error ? e.name : "error";
    return plain(502, `The voice service could not be reached (${name === "TimeoutError" ? "no answer in time" : "network error"}). The text chat still works.`, { fallback: "chat" });
  }

  if (!res.ok) {
    // Google's error text can describe the request; it never contains the key, but the key is
    // removed anyway in case a proxy echoes headers back.
    const detail = await res.text().then((t) => { try { return String(JSON.parse(t)?.error?.message ?? ""); } catch { return ""; } }).catch(() => "");
    const safe = detail.split(key).join("[key]").slice(0, 240);
    return plain(502, `The voice service answered HTTP ${res.status}${safe ? `: ${safe}` : ""}. The text chat still works.`, { upstreamStatus: res.status, fallback: "chat" });
  }

  const data = await res.json().catch(() => null);
  const token = typeof data?.name === "string" ? data.name : "";
  if (!token) return plain(502, "The voice service answered without a token. The text chat still works.", { fallback: "chat" });
  return NextResponse.json({ token, model, lang, expiresAt, newSessionExpiresAt }, { headers: { "Cache-Control": "no-store" } });
}
