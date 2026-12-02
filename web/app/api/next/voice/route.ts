import { NextResponse } from "next/server";
import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import { blockedMessage, screenNote, screenText } from "@/lib/next/modelArmor";
import { isLangCode, type LangCode } from "@/lib/next/lang";
import { earthFacts, earthPlace } from "@/lib/earth/layers";
import { VOICE_LIMITS, checkVoiceAnswer, plainAnswer, voicePrompt } from "@/lib/next/voiceAnswer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POST { audioBase64, audioMimeType, lang?, place? } or { text, lang?, place? }
//   → { transcript?, answer, source: "model" | "code", sources: [{ title }], note?, screen }
// A spoken question is transcribed, screened, and answered from the stored facts for the place
// (lib/earth/layers.ts). A model answer is used only when every number in it is one of those
// facts; otherwise the facts are read out as they are. The recording is not stored.

const MODEL = "gemini-3.8-flash";
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 12;
const hits = new Map<string, number[]>();
function limited(key: string): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(key, recent);
  return recent.length > MAX_PER_WINDOW;
}
const textOf = (data: any): string => (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p?.text ?? "").join("").trim();

export async function POST(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  if (limited(ip)) return NextResponse.json({ error: "Too many questions in a short time. Try again in a minute." }, { status: 429, headers: { "Retry-After": "60" } });
  const raw = await req.text();
  if (raw.length > 3_000_000) return NextResponse.json({ error: "request too large" }, { status: 413 });
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const lang: LangCode = isLangCode(body?.lang) ? body.lang : "en";
  const place = typeof body?.place === "string" ? earthPlace(body.place) : null;
  const key = process.env.GEMINI_API_KEY ?? "";
  const ready = geminiConfigured(key);

  let question = typeof body?.text === "string" ? body.text.replace(/\s+/g, " ").trim() : "";
  let transcript: string | undefined;
  if (!question && typeof body?.audioBase64 === "string") {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body.audioBase64) || body.audioBase64.length * 0.75 > VOICE_LIMITS.maxAudioBytes) return NextResponse.json({ error: "audio must be base64 and under 2 MB" }, { status: 400 });
    if (typeof body.audioMimeType !== "string" || !/^audio\/[a-z0-9.+-]{2,20}$/.test(body.audioMimeType)) return NextResponse.json({ error: "audioMimeType must be an audio type" }, { status: 400 });
    if (!ready) return NextResponse.json({ error: "Spoken questions cannot be read on this server. Type the question instead." }, { status: 503 });
    try {
      const res = await geminiFetch(
        MODEL,
        "generateContent",
        { contents: [{ parts: [{ inlineData: { mimeType: body.audioMimeType, data: body.audioBase64 } }, { text: "Write down exactly what is said in this recording, in the language spoken. Output the words only." }] }], generationConfig: { temperature: 0, thinkingConfig: { thinkingLevel: "low" } } },
        { key, signal: AbortSignal.timeout(25_000) },
      );
      if (res.ok) question = textOf(await res.json()).replace(/\s+/g, " ");
    } catch {
      /* handled below */
    }
    if (!question) return NextResponse.json({ error: "The recording could not be understood. Try again or type the question." }, { status: 422 });
    transcript = question;
  }
  if (!question) return NextResponse.json({ error: "a question is required, as text or as a recording" }, { status: 400 });
  question = question.slice(0, VOICE_LIMITS.maxQuestionChars);

  const screen = await screenText(question);
  if (screen.state === "blocked") return NextResponse.json({ error: blockedMessage(screen), screen: screenNote(screen) }, { status: 422 });

  const facts = place ? earthFacts(place) : [];
  const sources = [...new Set(facts.map((f) => f.source))].map((title) => ({ title }));
  const code = (note: string) => NextResponse.json({ ...(transcript ? { transcript } : {}), answer: plainAnswer(place?.name ?? null, facts), source: "code", sources, note, screen: screenNote(screen) });
  if (!ready) return code("no model is configured on the server, so the stored facts are listed");
  try {
    const res = await geminiFetch(MODEL, "generateContent", { contents: [{ parts: [{ text: voicePrompt(question, place?.name ?? null, facts, lang) }] }], generationConfig: { temperature: 0.2, thinkingConfig: { thinkingLevel: "low" } } }, { key, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return code(`the model answered HTTP ${res.status}, so the stored facts are listed`);
    const answer = textOf(await res.json());
    const check = checkVoiceAnswer(answer, facts);
    if (!check.ok) return code(check.unsupported.length ? `the model's answer used ${check.unsupported.length} number(s) that are not in the facts, so the stored facts are listed` : "the model's answer was empty or too long, so the stored facts are listed");
    return NextResponse.json({ ...(transcript ? { transcript } : {}), answer, source: "model", sources, screen: screenNote(screen) });
  } catch {
    return code("the model did not answer in time, so the stored facts are listed");
  }
}
