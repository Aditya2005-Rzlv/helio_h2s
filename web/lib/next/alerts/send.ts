// HELIOS alerts: prepare the languages of a draft, and fan an approved alert out to its subscribers.
// SERVER ONLY. Everything that talks to the outside (Telegram, translation, speech, the audio
// converter, the clock) is passed in, so scripts/verify-next-alerts.ts runs the whole path with stand-ins.

import { LANGS, langOf, MAX_SPEAK_CHARS, numberCheck, type LangCode, type NumberCheck } from "@/lib/next/lang";
import { speechText } from "@/lib/next/tts";
import { AlertError } from "./draft";
import {
  ALERT_STORE_LIMITS, abortSend, beginSend, finishSend, markInactive, mustOwn, recipientsFor, rememberSent, setTranslation, usableLang,
  type AlertRecord, type Delivery, type SendCounts, type StoreOptions, type Subscriber,
} from "./store";
import { TelegramError, redact, type TelegramClient } from "./telegram";
import { sha256, wavSeconds } from "./voice";

export type TranslateOutcome = { translation: string; check?: NumberCheck } | { error: string };

export interface AlertDeps {
  telegram: TelegramClient;
  /** English → `lang` through the app's translation path. Returns the text; the number check is run again here. */
  translate(text: string, lang: LangCode): Promise<TranslateOutcome>;
  /** Speech for a text through the app's speech path: WAV bytes, or null when no voice is available. */
  speak(text: string, lang: LangCode): Promise<Buffer | null>;
  /** WAV → OGG/Opus for a Telegram voice note, or null when it cannot be converted. */
  toVoice(wav: Buffer): Promise<Buffer | null>;
  sleep(ms: number): Promise<void>;
  /** Pause between two chats. Telegram allows about 30 messages a second in bulk; each chat gets up to two. */
  paceMs: number;
  store?: StoreOptions;
}

export const TARGET_LANGS: LangCode[] = LANGS.map((l) => l.code).filter((c) => c !== "en");

/**
 * Translate a draft's English text into each language and store every translation with its number
 * check. A language whose numbers do not match is stored as failed, never as checked. Runs one
 * language at a time so a slow model does not get seven calls at once.
 */
export async function prepareLanguages(id: string, ownerKey: unknown, deps: Pick<AlertDeps, "translate" | "store">, langs: LangCode[] = TARGET_LANGS): Promise<AlertRecord> {
  const start = await mustOwn(id, ownerKey, deps.store);
  if (start.state !== "draft") throw new AlertError(`This alert is ${start.state}. Only a draft can be prepared.`, 409);
  if (start.problems.length) throw new AlertError(`Fix the English text first. ${start.problems.join(" ")}`, 409);
  const english = start.english;
  let latest: AlertRecord = start;
  for (const lang of langs) {
    if (lang === "en") continue;
    let outcome: TranslateOutcome;
    try {
      outcome = await deps.translate(english, lang);
    } catch (e) {
      outcome = { error: e instanceof Error ? e.message : "the translation failed" };
    }
    latest = await setTranslation(id, ownerKey, lang, "error" in outcome ? { note: redact(outcome.error) } : { text: outcome.translation }, english, deps.store);
  }
  return latest;
}

/** The note added when a subscriber's language could not be used. It holds no number. */
export const fallbackNote = (lang: LangCode): string =>
  `(This alert is not available in ${langOf(lang).name} (${langOf(lang).native}): its translation did not pass the number check or could not be made, so it is sent in English.)`;

export interface SendResult {
  alert: AlertRecord;
  counts: SendCounts;
  /** Languages whose subscribers got English with a note. */
  englishInstead: LangCode[];
  /** Per language that went out: whether a voice note was attached, and why not when it was not. */
  voice: Partial<Record<LangCode, { sent: boolean; note?: string }>>;
}

interface Clip { ogg: Buffer | null; fileId: string | null; hash: string | null; seconds: number | null; note?: string }

/**
 * Send an approved alert to the subscribers of its area and role, each in their own language: the
 * text first, then a voice note of the same text. A subscriber whose language has no checked
 * translation gets the English text with a note. Refuses when no bot is connected, when the alert
 * is not approved, and when a send is already running.
 */
export async function sendAlert(id: string, ownerKey: unknown, deps: AlertDeps, expectCount?: number): Promise<SendResult> {
  if (!deps.telegram.connected()) throw new AlertError("No Telegram bot is connected to this server, so nothing can be sent. The alert stays approved.", 503);
  const alert = await beginSend(id, ownerKey, deps.store);
  let subs: Subscriber[];
  try {
    subs = await recipientsFor(alert.areaId, alert.role, deps.store);
    if (subs.length === 0) throw new AlertError("Nobody is subscribed to this area for this audience, so there is nobody to send to. The alert stays approved.", 409);
    if (subs.length > ALERT_STORE_LIMITS.maxRecipientsPerSend) throw new AlertError(`This would go to ${subs.length} subscribers. One send is limited to ${ALERT_STORE_LIMITS.maxRecipientsPerSend}.`, 409);
    if (expectCount !== undefined && expectCount !== subs.length) throw new AlertError(`The number of subscribers changed from ${expectCount} to ${subs.length} since you confirmed. Check the count and confirm again.`, 409);
  } catch (e) {
    await abortSend(id, ownerKey, e instanceof Error ? e.message : "the send could not start", deps.store);
    throw e;
  }

  // What each subscriber language goes out as, and the text for it.
  const sentLangOf = (lang: LangCode): LangCode => (usableLang(alert, lang) ? lang : "en");
  const textFor = (lang: LangCode): string => {
    const out = sentLangOf(lang);
    const body = out === "en" ? alert.english : alert.texts[out]!.text;
    return out === lang ? body : `${body}\n\n${fallbackNote(lang)}`;
  };

  // One voice clip per language that goes out, made once and reused: uploaded for the first chat, by file_id after that.
  const clips = new Map<LangCode, Clip>();
  async function clipFor(lang: LangCode): Promise<Clip> {
    const have = clips.get(lang);
    if (have) return have;
    const clip: Clip = { ogg: null, fileId: null, hash: null, seconds: null };
    const text = speechText(lang === "en" ? alert.english : alert.texts[lang]!.text);
    try {
      if (text.length > MAX_SPEAK_CHARS) clip.note = "no voice note: the text is too long to be spoken in one clip";
      else {
        const wav = await deps.speak(text, lang);
        if (!wav) clip.note = "no voice note: speech is not available on this server";
        else {
          clip.seconds = wavSeconds(wav);
          clip.ogg = await deps.toVoice(wav);
          if (!clip.ogg) clip.note = "no voice note: the audio could not be converted to OGG/Opus (ffmpeg was not found or failed)";
          else clip.hash = sha256(clip.ogg);
        }
      }
    } catch (e) {
      clip.note = `no voice note: ${redact(e instanceof Error ? e.message : "speech failed")}`;
    }
    clips.set(lang, clip);
    return clip;
  }

  const deliveries: Delivery[] = [];
  const remembered: { subId: string; messageIds: number[]; alertId: string }[] = [];
  const at = () => new Date(deps.store?.now ?? Date.now()).toISOString();
  const words = (e: unknown) => (e instanceof TelegramError ? (e.blocked ? "the subscriber has blocked the bot" : redact(e.message)) : redact(e instanceof Error ? e.message : "the send failed"));

  for (let i = 0; i < subs.length; i++) {
    const sub = subs[i];
    if (i > 0 && deps.paceMs > 0) await deps.sleep(deps.paceMs);
    const sentLang = sentLangOf(sub.lang);
    const d: Delivery = { sub: sub.id, tag: sub.tag, lang: sub.lang, sentLang, fallback: sentLang !== sub.lang, text: "failed", voice: "none", at: at() };
    const messageIds: number[] = [];
    try {
      const m = await deps.telegram.sendMessage(sub.chatId, textFor(sub.lang));
      d.text = "sent";
      if (typeof m?.message_id === "number") messageIds.push(m.message_id);
    } catch (e) {
      d.error = words(e);
      if (e instanceof TelegramError && e.blocked) {
        d.blocked = true;
        await markInactive({ subId: sub.id }, "blocked the bot", deps.store);
      }
    }
    if (d.text === "sent") {
      const clip = await clipFor(sentLang);
      if (clip.ogg) {
        try {
          const m = await deps.telegram.sendVoice(sub.chatId, clip.fileId ? { fileId: clip.fileId } : { ogg: clip.ogg }, { duration: clip.seconds ?? undefined });
          d.voice = "sent";
          if (!clip.fileId && typeof m?.voice?.file_id === "string") clip.fileId = m.voice.file_id;
          if (typeof m?.message_id === "number") messageIds.push(m.message_id);
        } catch (e) {
          d.voice = "failed";
          d.error = `voice note: ${words(e)}`;
        }
      }
    }
    if (messageIds.length) remembered.push({ subId: sub.id, messageIds, alertId: alert.id });
    deliveries.push(d);
  }

  const counts: SendCounts = {
    subscribers: subs.length,
    textSent: deliveries.filter((d) => d.text === "sent").length,
    voiceSent: deliveries.filter((d) => d.voice === "sent").length,
    noVoice: deliveries.filter((d) => d.text === "sent" && d.voice !== "sent").length,
    failed: deliveries.filter((d) => d.text === "failed").length,
    blocked: deliveries.filter((d) => d.blocked).length,
    sentInEnglishInstead: deliveries.filter((d) => d.text === "sent" && d.fallback).length,
    byLang: {},
  };
  for (const d of deliveries) if (d.text === "sent") counts.byLang[d.sentLang] = (counts.byLang[d.sentLang] ?? 0) + 1;

  const voiceStore: Partial<Record<LangCode, { audioHash: string | null; note?: string }>> = {};
  const voice: SendResult["voice"] = {};
  for (const [lang, clip] of clips) {
    voiceStore[lang] = { audioHash: clip.hash, note: clip.note };
    voice[lang] = { sent: !!clip.ogg && deliveries.some((d) => d.sentLang === lang && d.voice === "sent"), ...(clip.note ? { note: clip.note } : {}) };
  }

  await rememberSent(remembered, deps.store);
  const saved = await finishSend(id, ownerKey, { counts, deliveries, voice: voiceStore }, deps.store);
  const englishInstead = [...new Set(deliveries.filter((d) => d.fallback).map((d) => d.lang))];
  return { alert: saved, counts, englishInstead, voice };
}

/** The check a translation must pass, for callers that want it without the store. */
export const translationOk = (english: string, translated: string, lang: LangCode): boolean => numberCheck(english, translated, lang).ok;
