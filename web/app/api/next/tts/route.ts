import { createHash } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { geminiFetch, geminiConfigured } from "@/lib/gemini";
import { isReplayMiss, recordedFrom, type RecordedMark } from "@/lib/replay";
import { isLangCode, LANG_CODES_TEXT, MAX_SPEAK_CHARS } from "@/lib/next/lang";
import { DEFAULT_TTS_MODEL, DEFAULT_TTS_VOICE, speechText, ttsRequestBody, voiceSchemaFor, wavFromTtsResponse, type VoiceSchema } from "@/lib/next/tts";

const NAMED_VOICES = ["Kore", "Charon", "Puck", "Leda", "Fenrir", "Aoede"];

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Where finished clips are kept so a sentence is synthesised once. On disk in dev
 * (.data/tts, git-ignored); TTS_CACHE_DIR overrides it; in production with no override
 * nothing is written to disk (Cloud Run's filesystem is memory) and only the small
 * in-process cache below is used.
 */
function cacheDir(): string | null {
  if (process.env.TTS_CACHE_DIR) return process.env.TTS_CACHE_DIR;
  return process.env.NODE_ENV === "production" ? null : path.join(process.cwd(), ".data", "tts");
}

const MEM_MAX_BYTES = 24 * 1024 * 1024;
const mem = new Map<string, Buffer>();
let memBytes = 0;
function memSet(k: string, v: Buffer) {
  if (v.length > MEM_MAX_BYTES / 2 || mem.has(k)) return;
  mem.set(k, v);
  memBytes += v.length;
  while (memBytes > MEM_MAX_BYTES) {
    const oldest = mem.keys().next().value as string;
    memBytes -= mem.get(oldest)?.length ?? 0;
    mem.delete(oldest);
  }
}

const unavailable = (reason: string) => NextResponse.json({ error: reason }, { status: 503 });
const audio = (wav: Buffer, cache: "hit" | "miss", model: string, recorded?: RecordedMark) =>
  new Response(new Uint8Array(wav), { status: 200, headers: { "Content-Type": "audio/wav", "Content-Length": String(wav.length), "Cache-Control": "no-store", "X-Helios-Voice": `gemini:${model}`, "X-Helios-Cache": cache, ...(recorded ? { "X-Helios-Recorded": recorded.at } : {}) } });

/**
 * POST { text, lang } → audio/wav (24 kHz mono 16-bit) spoken by Gemini TTS.
 * No Gemini, or any failure → 503 { error } so the client can fall back to the browser
 * voice and say that it did. The model detects the language from the text; `lang` only
 * separates cache entries.
 *
 * Two things can spare a call to Gemini. The clip cache above keeps audio this server synthesised
 * (header `X-Helios-Cache: hit`). Record and replay (lib/replay.ts, HELIOS_REPLAY) can serve the
 * Gemini response recorded for the same model, voice and text; that clip carries
 * `X-Helios-Recorded: <iso time>` and is not copied into the clip cache, so it keeps that header
 * every time it is served.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const text = speechText(typeof body?.text === "string" ? body.text : "");
  const lang = body?.lang;
  if (!text) return NextResponse.json({ error: "text required" }, { status: 400 });
  if (text.length > MAX_SPEAK_CHARS) return NextResponse.json({ error: `text too long (max ${MAX_SPEAK_CHARS} chars)` }, { status: 400 });
  if (!isLangCode(lang)) return NextResponse.json({ error: `lang must be one of ${LANG_CODES_TEXT}` }, { status: 400 });

  const model = process.env.GEMINI_TTS_MODEL || DEFAULT_TTS_MODEL;
  // A caller may ask for one of the named voices (used to tell speakers apart); anything else is ignored.
  const asked = typeof body?.voice === "string" && /^[A-Za-z]{3,20}$/.test(body.voice) && NAMED_VOICES.includes(body.voice) ? body.voice : null;
  const voice = asked || process.env.GEMINI_TTS_VOICE || DEFAULT_TTS_VOICE;
  const hash = createHash("sha256").update(`${model}\n${voice}\n${lang}\n${text}`).digest("hex");
  const dir = cacheDir();
  const file = dir ? path.join(dir, `${hash}.wav`) : null;

  // Cached clips are served even when Gemini is not configured: they are real Gemini audio.
  const inMem = mem.get(hash);
  if (inMem) return audio(inMem, "hit", model);
  if (file) {
    const onDisk = await fs.readFile(file).catch(() => null);
    if (onDisk && onDisk.length > 44) {
      memSet(hash, onDisk);
      return audio(onDisk, "hit", model);
    }
  }

  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return unavailable("voice needs Gemini, which is not configured");

  try {
    const call = (schema: VoiceSchema) => geminiFetch(model, "generateContent", ttsRequestBody(text, voice, schema), { key, signal: AbortSignal.timeout(90_000), replay: "next.tts" });
    const schema = voiceSchemaFor(model);
    let res = await call(schema);
    // The voice field was renamed between TTS model generations. If the API rejects the request
    // outright, try the other spelling once before giving up (same model, same voice, same text).
    // In replay-only mode a miss on the first spelling says nothing about the second, so that is looked up too.
    if (res.status === 400 || isReplayMiss(res)) res = await call(schema === "voice" ? "prebuilt" : "voice");
    const recorded = recordedFrom(res);
    if (!res.ok) {
      const detail = await res.text().then((t) => { try { return JSON.parse(t)?.error?.message ?? ""; } catch { return ""; } }).catch(() => "");
      return unavailable(`Gemini voice (${model}) answered HTTP ${res.status}${detail ? `: ${String(detail).slice(0, 200)}` : ""}`);
    }
    const parsed = wavFromTtsResponse(await res.json());
    if (parsed.ok === false) return unavailable(parsed.error);

    if (recorded) return audio(parsed.wav, "miss", model, recorded);

    memSet(hash, parsed.wav);
    if (dir && file) {
      // Write to a temp name first so a half-written clip is never served.
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      await fs.mkdir(dir, { recursive: true }).then(() => fs.writeFile(tmp, parsed.wav)).then(() => fs.rename(tmp, file)).catch(() => fs.unlink(tmp).catch(() => {}));
    }
    return audio(parsed.wav, "miss", model);
  } catch (e) {
    return unavailable(`Gemini voice failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}
