// HELIOS alerts: the real services behind send.ts and inbound.ts. SERVER ONLY, and imported by
// the alert routes only (it pulls in the translation and speech route handlers).
//
// Translation and speech go through the app's existing routes, called in-process: the same
// handler functions that serve /api/next/translate and /api/next/tts. That keeps one path with one
// set of rules: the translation number check and its retry, the speech clip cache under .data/tts,
// record and replay. Nothing here talks to a model directly.

import { POST as translateRoute } from "@/app/api/next/translate/route";
import { POST as speechRoute } from "@/app/api/next/tts/route";
import type { LangCode } from "@/lib/next/lang";
import type { AlertDeps, TranslateOutcome } from "./send";
import { telegram } from "./telegram";
import { sha256, wavToOggOpus } from "./voice";

const post = (path: string, body: unknown) => new Request(`http://helios.internal${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function translate(text: string, lang: LangCode): Promise<TranslateOutcome> {
  const res = await translateRoute(post("/api/next/translate", { text, lang }));
  const data = await res.json().catch(() => null);
  if (!res.ok || typeof data?.translation !== "string") return { error: typeof data?.error === "string" ? data.error : `translation answered HTTP ${res.status}` };
  return { translation: data.translation, check: data.check };
}

// Speech clips by text hash, so one send asks for each clip once even if the route's own cache is off.
const MAX_CLIPS = 24;
const clips = new Map<string, Buffer>();

async function speak(text: string, lang: LangCode): Promise<Buffer | null> {
  const key = sha256(`${lang}\n${text}`);
  const hit = clips.get(key);
  if (hit) return hit;
  const res = await speechRoute(post("/api/next/tts", { text, lang }));
  if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("audio/")) return null;
  const wav = Buffer.from(await res.arrayBuffer());
  if (wav.length <= 44) return null;
  clips.set(key, wav);
  while (clips.size > MAX_CLIPS) clips.delete(clips.keys().next().value as string);
  return wav;
}

export function alertDeps(): AlertDeps {
  return {
    telegram: telegram(),
    translate,
    speak,
    toVoice: wavToOggOpus,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    // About 12 chats a second, two messages each: under the bulk limit of about 30 messages a second.
    paceMs: 80,
  };
}
