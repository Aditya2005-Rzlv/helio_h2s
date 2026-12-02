import { createHash } from "crypto";
import { NextResponse } from "next/server";
import { geminiFetch, geminiConfigured } from "@/lib/gemini";
import { guardShown, guardWithRecorded, type GuardRecord } from "@/lib/next/guard";
import { recordedFrom, type RecordedMark } from "@/lib/replay";
import { extractNumbers, isLangCode, langOf, LANG_CODES_TEXT, MAX_TRANSLATE_CHARS, type LangCode } from "@/lib/next/lang";
import { geminiText, translateWithCheck, type TranslateResult } from "@/lib/next/translate";

export const runtime = "nodejs";
export const maxDuration = 60;

const MODEL = "gemini-3.8-flash";

// Small in-memory LRU: the same sentence in the same language is translated once per server process.
const CACHE_MAX = 300;
// `recorded` stays with the entry, so a translation that came from a recorded response is still labelled when served from here.
type Cached = { out: TranslateResult; recorded?: RecordedMark };
const cache = new Map<string, Cached>();
const cacheKey = (text: string, lang: LangCode) => createHash("sha256").update(`${lang}\n${text}`).digest("hex");

function cacheGet(k: string) {
  const v = cache.get(k);
  if (v) {
    cache.delete(k);
    cache.set(k, v); // most recently used last
  }
  return v;
}
function cacheSet(k: string, v: Cached) {
  cache.set(k, v);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
}

/**
 * POST { text, lang } → { translation, lang, check: { ok, missing, extra }, retried, cached, guard }.
 * English is returned unchanged (no model text, so no `guard`). Without Gemini this is a 503:
 * there is no fallback translation. `guard` reports the number check on the translation; a
 * translation whose numbers differ is still returned, flagged, because code cannot write one.
 * `guard.recorded` is set when the translation was a recorded response served by replay (lib/replay.ts).
 */
const guardFor = (out: TranslateResult, lang: LangCode): GuardRecord =>
  guardShown({
    feature: "translate",
    detail: langOf(lang).name,
    figuresChecked: extractNumbers(out.translation, lang).length,
    unsupported: out.check.extra.map(Number),
    missing: out.check.missing.map(Number),
  });

import { blockedMessage, screenNote, screenText } from "@/lib/next/modelArmor";
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  const lang = body?.lang;
  if (!text) return NextResponse.json({ error: "text required" }, { status: 400 });
  if (text.length > MAX_TRANSLATE_CHARS) return NextResponse.json({ error: `text too long (max ${MAX_TRANSLATE_CHARS} chars)` }, { status: 400 });
  if (!isLangCode(lang)) return NextResponse.json({ error: `lang must be one of ${LANG_CODES_TEXT}` }, { status: 400 });

  // Text for translation is free text from a member of the public and goes straight into a prompt.
  const screen = await screenText(text);
  if (screen.state === "blocked") return NextResponse.json({ error: blockedMessage(screen), screen: screenNote(screen) }, { status: 422 });

  const note = screenNote(screen);
  if (lang === "en") return NextResponse.json({ translation: text, lang, check: { ok: true, missing: [], extra: [] }, retried: false, cached: false, screen: note });

  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return NextResponse.json({ error: "translation needs Gemini, which is not configured" }, { status: 503 });

  const k = cacheKey(text, lang);
  const hit = cacheGet(k);
  if (hit) return NextResponse.json({ ...hit.out, lang, cached: true, screen: note, guard: guardWithRecorded(guardFor(hit.out, lang), hit.recorded) });

  let recorded: RecordedMark | undefined;
  const ask = async (prompt: string) => {
    const res = await geminiFetch(MODEL, "generateContent", {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } },
    }, { key, signal: AbortSignal.timeout(40_000), replay: "next.translate" });
    // The answer that is used is the last one asked for (a retry replaces the first attempt).
    recorded = recordedFrom(res);
    if (!res.ok) throw new Error(`Gemini answered HTTP ${res.status}`);
    return geminiText(await res.json());
  };

  try {
    const out = await translateWithCheck(text, lang, ask);
    // Only translations that passed the check are kept; a failed one gets a fresh try next time.
    if (out.check.ok) cacheSet(k, { out, recorded });
    return NextResponse.json({ ...out, lang, cached: false, screen: note, guard: guardWithRecorded(guardFor(out, lang), recorded) });
  } catch (e) {
    return NextResponse.json({ error: `translation failed: ${e instanceof Error ? e.message : String(e)}` }, { status: 502 });
  }
}
