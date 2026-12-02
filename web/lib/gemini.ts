// Server-only Gemini transport. With GOOGLE_CLOUD_PROJECT set (Cloud Run), calls go to Vertex AI in
// that project as the service account — billed, with image-model quota. Otherwise they go to the
// Gemini API with GEMINI_API_KEY (local dev). Request and response bodies are the same either way.
//
// This file is reachable from browser bundles (through lib/vision.ts), so it imports nothing that
// needs Node. The record and replay layer (lib/replay.ts, which reads and writes files) is loaded
// on the server only, at the moment a call asks for it.

const VERTEX_PROJECT = process.env.GOOGLE_CLOUD_PROJECT ?? "";
const VERTEX_LOCATION = process.env.GOOGLE_CLOUD_LOCATION ?? "global";

/**
 * True when some Gemini credential is configured (key or Vertex project). Also true when
 * HELIOS_REPLAY=replay-only, where recorded responses are served and Gemini is never called.
 */
export const geminiConfigured = (key = process.env.GEMINI_API_KEY) => Boolean(VERTEX_PROJECT || key || replaySetting() === "replay-only");

/** HELIOS_REPLAY as written; lib/replay.ts validates it. Empty or "off" means record and replay are not in use. */
const replaySetting = () => (process.env.HELIOS_REPLAY ?? "").trim().toLowerCase();

let token: { value: string; expires: number } | null = null;

export async function vertexToken(): Promise<string> {
  if (token && token.expires > Date.now() + 60_000) return token.value;
  const r = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", {
    headers: { "Metadata-Flavor": "Google" },
    cache: "no-store",
  });
  if (!r.ok) throw new Error(`metadata token: HTTP ${r.status}`);
  const j = await r.json();
  token = { value: j.access_token, expires: Date.now() + j.expires_in * 1000 };
  return token.value;
}

/**
 * POST a Gemini request. `method` is "generateContent" or "streamGenerateContent?alt=sse".
 * `key` is used only in API-key mode.
 *
 * `replay` names the feature for record and replay (lib/replay.ts). Only one-shot calls that pass
 * it are ever recorded or served from a recording, and only when HELIOS_REPLAY is set; a caller that
 * passes it must report `recordedFrom(response)` to the user. Streams are always live.
 */
export async function geminiFetch(
  model: string,
  method: string,
  body: any,
  init: { key?: string; signal?: AbortSignal; replay?: string } = {}
): Promise<Response> {
  // Streams reach the user as they arrive; only one-shot calls are raced.
  if (method !== "generateContent") return send(model, method, body, init);
  const setting = replaySetting();
  if (init.replay && setting && setting !== "off") {
    if (typeof window === "undefined") {
      const { replayFetch } = await import("@/lib/replay");
      return replayFetch({ feature: init.replay, provider: "gemini", model, method, body }, () => generate(model, method, body, init));
    }
  }
  return generate(model, method, body, init);
}

/** The live one-shot call: hedged across attempts and, for gemini-3.8-flash, a second model. */
function generate(model: string, method: string, body: any, init: { key?: string; signal?: AbortSignal }): Promise<Response> {
  const image = /image/.test(model);
  // Callers without their own deadline still get one, so nothing waits on Gemini forever.
  const outer = init.signal ?? AbortSignal.timeout(image ? 180_000 : 120_000);
  // Every second attempt goes to a second model in a second region (a separate capacity pool), so a
  // congested gemini-3.8-flash queue on the global endpoint can't stall the call.
  // In API-key mode the location is ignored, but the second model is still a separate pool.
  const fallback = model === "gemini-3.8-flash" ?{ model: "gemini-3.5-flash", location: "asia-southeast1" } : null;
  return hedged(
    (signal, n) => (fallback && n % 2 === 1 ? send(fallback.model, method, body, { ...init, signal }, fallback.location) : send(model, method, body, { ...init, signal })),
    image ? 30_000 : 8_000,
    outer
  );
}

/**
 * Most Gemini calls answer in seconds, but now and then one sits in Vertex's queue for minutes.
 * Rather than cancel and resend into the same queue, leave it running and race fresh copies
 * against it (at hedgeMs, 2×, 4×); the first usable answer wins and the rest are aborted.
 */
async function hedged(run: (signal: AbortSignal, attempt: number) => Promise<Response>, hedgeMs: number, outer?: AbortSignal): Promise<Response> {
  const starts = [0, 1, 2, 4].map((k) => k * hedgeMs);
  const ctrls: AbortController[] = [];
  return new Promise<Response>((resolve, reject) => {
    let done = false, running = 0, launched = 0, last: Response | unknown = new Error("no attempt");
    const timers: ReturnType<typeof setTimeout>[] = [];
    const settle = (r: Response | null, err?: unknown) => {
      if (done) return;
      done = true;
      timers.forEach(clearTimeout);
      ctrls.forEach((c) => c.abort());
      r ? resolve(r) : reject(err);
    };
    const launch = () => {
      if (done || launched >= starts.length) return;
      const n = launched++;
      running++;
      const c = new AbortController();
      ctrls.push(c);
      run(AbortSignal.any([c.signal, ...(outer ? [outer] : [])]), n)
        // Read the body inside the race, so a stall mid-body counts as a stall.
        .then(async (r) => new Response(await r.text(), { status: r.status, headers: { "Content-Type": r.headers.get("Content-Type") ?? "application/json" } }))
        .then((r) => {
          running--;
          // 429 and 5xx are worth another attempt; anything else is the answer.
          if (r.ok || (r.status !== 429 && r.status < 500)) return settle(r);
          last = r;
          if (!running) launched < starts.length ? launch() : settle(r);
        })
        .catch((e) => {
          running--;
          last = e;
          if (outer?.aborted) return settle(null, e);
          if (!running) launched < starts.length ? launch() : last instanceof Response ? settle(last) : settle(null, e);
        });
    };
    starts.forEach((ms, i) => timers.push(setTimeout(() => (i < launched ? undefined : launch()), ms)));
    outer?.addEventListener("abort", () => settle(null, outer.reason), { once: true });
  });
}

async function send(model: string, method: string, body: any, init: { key?: string; signal?: AbortSignal }, location = VERTEX_LOCATION): Promise<Response> {
  const common = { method: "POST", cache: "no-store" as const, signal: init.signal };
  if (VERTEX_PROJECT) {
    // Vertex requires a role on every turn; the Gemini API defaults it to "user".
    const contents = (body.contents ?? []).map((c: any) => ({ role: "user", ...c }));
    const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
    const url = `https://${host}/v1/projects/${VERTEX_PROJECT}/locations/${location}/publishers/google/models/${encodeURIComponent(model)}:${method}`;
    return fetch(url, {
      ...common,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await vertexToken()}` },
      body: JSON.stringify({ ...body, contents }),
    });
  }
  return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:${method}`, {
    ...common,
    headers: { "Content-Type": "application/json", "x-goog-api-key": init.key ?? process.env.GEMINI_API_KEY ?? "" },
    body: JSON.stringify(body),
  });
}
