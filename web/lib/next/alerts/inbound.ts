// HELIOS alerts: what the bot does with a message from Telegram. SERVER ONLY.
//
// The same handler serves the webhook route and the long-polling script. It knows these commands
// and nothing else:
//   /start <invite>   subscribe this chat to the invite's area, then ask for a language
//   /language         show the language buttons again
//   /status           the latest approved alert for the chat's area
//   /report <text>    store a field report (so does a text or photo sent as a reply to an alert)
//   /stop             stop receiving alerts
//   /help
//
// Everything a subscriber sends is untrusted text. It is stored (cleaned of control characters)
// and shown escaped on the officer's screen. It is never given to a language model, never used to
// build a command, a file path or markup, and never echoed back: every reply below is a fixed
// sentence plus values from this server's own store. The bot sends plain text only (no parse_mode).
//
// Bot replies are in English, with each language named in its own script on the buttons. The
// alerts themselves go out in the subscriber's language.

import { LANGS, isLangCode, langOf, type LangCode } from "@/lib/next/lang";
import { addReport, claimUpdate, latestApproved, markInactive, optOut, setLanguage, subscribe, subscriberByChat, usableLang, type StoreOptions } from "./store";
import { redact, type TelegramClient, type TgInlineButton } from "./telegram";

export interface InboundDeps {
  telegram: TelegramClient;
  store?: StoreOptions;
  /** Milliseconds now, for the per-chat limit. Defaults to the clock. */
  now?: () => number;
  /** One line per failed reply. Receives text that has already had any token removed. */
  log?: (line: string) => void;
}

export type InboundKind =
  | "duplicate" | "ignored" | "not_private" | "limited"
  | "subscribed" | "invite_refused" | "language_asked" | "language_set"
  | "stopped" | "status" | "report_stored" | "report_refused" | "help" | "not_subscribed" | "blocked_marked";

export interface InboundResult {
  kind: InboundKind;
  /** How many messages the bot sent in answer. */
  replies: number;
}

export const NOT_OFFICIAL = "These are model-based early warnings from HELIOS, sent by the office that gave you the link. They are not official government warnings.";
const HELP = `Commands: /status shows the latest alert for your area. /report followed by your message sends a field report to the office (you can also reply to an alert with text or a photo). /language changes the language. /stop ends the alerts. ${NOT_OFFICIAL}`;

/** Language buttons, four to a row. callback_data is "lang:<code>", well under the 64-byte limit. */
export const languageKeyboard = (): TgInlineButton[][] => {
  const buttons = LANGS.map((l) => ({ text: l.native, callback_data: `lang:${l.code}` }));
  return Array.from({ length: Math.ceil(buttons.length / 4) }, (_, i) => buttons.slice(i * 4, i * 4 + 4));
};

// A chat that sends faster than this is ignored for the rest of the minute: no reply, nothing stored.
const PER_MINUTE = 20;
const seen = new Map<number, number[]>();
function limited(chatId: number, now: number): boolean {
  const recent = (seen.get(chatId) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  seen.delete(chatId);
  seen.set(chatId, recent.slice(-PER_MINUTE - 1));
  while (seen.size > 5000) seen.delete(seen.keys().next().value as number);
  return recent.length > PER_MINUTE;
}

/** "/Report@some_bot rest of line" → { command: "report", rest: "rest of line" }. Null when the text is not a command. */
export function parseCommand(text: string): { command: string; rest: string } | null {
  const m = /^\/([A-Za-z]{1,20})(?:@[A-Za-z0-9_]{1,40})?(?:\s+([\s\S]*))?$/.exec(text.trim());
  return m ? { command: m[1].toLowerCase(), rest: (m[2] ?? "").trim() } : null;
}

export async function handleUpdate(update: unknown, deps: InboundDeps): Promise<InboundResult> {
  const u = (update && typeof update === "object" ? update : {}) as Record<string, any>;
  if (!(await claimUpdate(u.update_id, deps.store))) return { kind: "duplicate", replies: 0 };

  let replies = 0;
  const say = async (chatId: number, text: string, keyboard?: TgInlineButton[][]) => {
    try {
      await deps.telegram.sendMessage(chatId, text, keyboard ? { keyboard } : undefined);
      replies++;
    } catch (e) {
      deps.log?.(`reply failed: ${redact(e instanceof Error ? e.message : e)}`);
    }
  };
  const done = (kind: InboundKind): InboundResult => ({ kind, replies });
  const now = deps.now?.() ?? Date.now();

  // The bot was blocked or unblocked in a private chat.
  const member = u.my_chat_member;
  if (member && typeof member?.chat?.id === "number") {
    if (member.chat.type === "private" && member?.new_chat_member?.status === "kicked") {
      await markInactive({ chatId: member.chat.id }, "blocked the bot", deps.store);
      return done("blocked_marked");
    }
    return done("ignored");
  }

  // A language button was pressed.
  const cb = u.callback_query;
  if (cb && typeof cb?.id === "string") {
    const chatId = cb?.message?.chat?.id;
    const data = typeof cb.data === "string" ? cb.data : "";
    const code = data.startsWith("lang:") ? data.slice(5) : "";
    if (typeof chatId !== "number" || !isLangCode(code) || limited(chatId, now)) {
      await deps.telegram.answerCallbackQuery(cb.id).catch(() => {});
      return done("ignored");
    }
    const sub = await setLanguage(chatId, code, deps.store);
    await deps.telegram.answerCallbackQuery(cb.id, sub ? `Language: ${langOf(code).native}` : undefined).catch(() => {});
    if (!sub) {
      await say(chatId, "This chat is not subscribed. Open the invite link from your local office to subscribe.");
      return done("not_subscribed");
    }
    await say(chatId, `Alerts for ${sub.areaName} will come in ${langOf(code).name} (${langOf(code).native}), as text and as a voice note. ${HELP}`);
    return done("language_set");
  }

  const msg = u.message;
  const chatId = msg?.chat?.id;
  if (!msg || typeof chatId !== "number") return done("ignored");
  if (msg.chat.type !== "private") return done("not_private");
  if (limited(chatId, now)) return done("limited");

  const text: string = typeof msg.text === "string" ? msg.text : typeof msg.caption === "string" ? msg.caption : "";
  const photos: any[] = Array.isArray(msg.photo) ? msg.photo : [];
  const photoFileId: string | null = photos.length && typeof photos[photos.length - 1]?.file_id === "string" ? photos[photos.length - 1].file_id : null;
  const replyTo: number | null = typeof msg.reply_to_message?.message_id === "number" ? msg.reply_to_message.message_id : null;
  const cmd = parseCommand(text);

  if (cmd?.command === "start") {
    const r = await subscribe(chatId, cmd.rest, deps.store);
    if (r.ok === false) {
      await say(chatId, r.reason === "expired" ? "This invite link has expired. Ask your local office for a new one." : r.reason === "full" ? "This invite link has reached its limit. Ask your local office for a new one." : "To subscribe, open the invite link or scan the code from your local office. This chat is not subscribed yet.");
      return done("invite_refused");
    }
    await say(chatId, `You are subscribed to alerts for ${r.subscriber.areaName}. ${NOT_OFFICIAL} Send /stop at any time to end them. Choose a language:`, languageKeyboard());
    return done("subscribed");
  }

  const sub = await subscriberByChat(chatId, deps.store);
  if (!sub) {
    await say(chatId, "This chat is not subscribed. Open the invite link or scan the code from your local office to subscribe.");
    return done("not_subscribed");
  }

  if (cmd?.command === "stop") {
    await optOut(chatId, deps.store);
    await say(chatId, "You will get no more alerts in this chat. To subscribe again, open the invite link from your local office.");
    return done("stopped");
  }
  if (sub.optedOut) {
    await say(chatId, "Alerts are stopped for this chat. To subscribe again, open the invite link from your local office.");
    return done("not_subscribed");
  }
  if (cmd?.command === "language" || cmd?.command === "lang") {
    await say(chatId, "Choose a language:", languageKeyboard());
    return done("language_asked");
  }
  if (cmd?.command === "status") {
    const a = await latestApproved(sub.areaId, sub.role, deps.store);
    if (!a) await say(chatId, `No alert has been issued for ${sub.areaName}.`);
    else {
      const lang: LangCode = usableLang(a, sub.lang) ? sub.lang : "en";
      const body = lang === "en" ? a.english : a.texts[lang]!.text;
      const when = (a.sent?.at ?? a.approval?.at ?? a.createdAt).slice(0, 10);
      await say(chatId, `${a.state === "sent" ? "Latest alert" : "Latest alert (approved, not yet sent out)"} for ${a.areaName}, ${when}:\n\n${body}`);
    }
    return done("status");
  }

  const isReport = cmd?.command === "report";
  // A plain text or photo counts as a field report only when it is a reply to one of the bot's alerts.
  if (isReport || (!cmd && replyTo !== null && (text || photoFileId))) {
    const r = await addReport(chatId, { text: isReport ? cmd!.rest : text, replyToMessageId: replyTo, photoFileId }, deps.store);
    if (r.ok === false) {
      await say(chatId, r.reason === "too_many" ? "You have sent several reports in the last hour. Please try again later." : "To send a field report, write /report followed by your message, or reply to an alert with text or a photo.");
      return done("report_refused");
    }
    await say(chatId, "Thank you. Your report has been passed to the office that sends these alerts. It is read by a person; this chat cannot answer questions.");
    return done("report_stored");
  }

  await say(chatId, HELP);
  return done("help");
}

/** Handle a batch from getUpdates in order. Returns the offset to ask for next (highest update id + 1), or null for an empty batch. */
export async function handleUpdates(updates: unknown[], deps: InboundDeps): Promise<{ next: number | null; results: InboundResult[] }> {
  let highest: number | null = null;
  const results: InboundResult[] = [];
  for (const u of updates) {
    const id = (u as any)?.update_id;
    try {
      results.push(await handleUpdate(u, deps));
    } catch (e) {
      deps.log?.(`update failed: ${redact(e instanceof Error ? e.message : e)}`);
    }
    if (typeof id === "number" && (highest === null || id > highest)) highest = id;
  }
  return { next: highest === null ? null : highest + 1, results };
}
