// HELIOS alerts: a thin client for the Telegram Bot API. SERVER ONLY: it reads the bot token.
// Never import this file from a client component.
//
// Checked against the official pages on 2026-11-29 (Bot API 10.5):
//   https://core.telegram.org/bots/api#making-requests
//       HTTPS only, https://api.telegram.org/bot<token>/METHOD_NAME, GET or POST; parameters as JSON
//       ("application/json, except for uploading files") or multipart/form-data ("use to upload files").
//       The answer is JSON with a Boolean `ok`; the value is in `result`; on failure `description`
//       explains it and `error_code` is given ("its contents are subject to change in the future").
//       `parameters` (ResponseParameters) may carry `retry_after`: "the number of seconds left to wait
//       before the request can be repeated" after exceeding flood control.
//   https://core.telegram.org/bots/api#getme           no parameters; returns the bot, with its username
//   https://core.telegram.org/bots/api#sendmessage     `text` 1-4096 characters; `reply_markup` for an inline keyboard
//   https://core.telegram.org/bots/api#sendvoice       "your audio must be in an .OGG file encoded with OPUS, or in
//       .MP3 format, or in .M4A format (other formats may be sent as Audio or Document)"; up to 50 MB;
//       `voice` is a file_id (recommended for a file already on Telegram's servers), a URL or an upload;
//       `caption` 0-1024 characters; `duration` in seconds.
//   https://core.telegram.org/bots/api#sendaudio       ".MP3 or .M4A format", shown in the music player
//   https://core.telegram.org/bots/api#sending-files   upload with multipart/form-data: 50 MB for files other than photos
//   https://core.telegram.org/bots/api#setwebhook      `secret_token`, 1-256 characters of A-Z a-z 0-9 _ -, is sent
//       back in the header "X-Telegram-Bot-Api-Secret-Token" of every webhook request; `allowed_updates`.
//       "You will not be able to receive updates using getUpdates for as long as an outgoing webhook is set up."
//   https://core.telegram.org/bots/api#getupdates      long polling: `offset` "must be greater by one than the highest
//       among the identifiers of previously received updates", `limit` 1-100, `timeout` in seconds;
//       "will not work if an outgoing webhook is set up".
//   https://core.telegram.org/bots/api#inlinekeyboardbutton   `callback_data` 1-64 bytes
//   https://core.telegram.org/bots/api#answercallbackquery    `text` 0-200 characters
//   https://core.telegram.org/bots/features#deep-linking      https://t.me/<bot_username>?start=<parameter>; the
//       parameter is up to 64 characters of A-Z a-z 0-9 _ -; the bot receives "/start <parameter>".
//   https://core.telegram.org/bots/faq#my-bot-is-hitting-limits-how-do-i-avoid-this
//       no more than one message per second in a single chat; about 30 messages per second in bulk;
//       beyond that the API answers 429.
//
// Not stated on those pages, so treated as an assumption here: a send to a user who blocked the bot
// is answered with error_code 403. The docs only promise that `error_code` exists. A 403 on a send
// marks the subscriber inactive; the `my_chat_member` update, which the docs do describe for a
// private chat being blocked, does the same on the inbound side.
//
// The token is used to build the request URL and nowhere else. It is never logged and every error
// message passes through redact() before it leaves this file.

export const TELEGRAM_API = "https://api.telegram.org";
export const TG_LIMITS = { text: 4096, caption: 1024, callbackData: 64, callbackText: 200, deepLink: 64, secretMax: 256 } as const;

const TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{30,60}$/;
const TOKEN_ANYWHERE = /\d{5,15}:[A-Za-z0-9_-]{30,60}/g;
/** True when the value has the shape of a bot token. Says nothing about whether Telegram accepts it. */
export const looksLikeBotToken = (x: unknown): x is string => typeof x === "string" && TOKEN_RE.test(x);
const SECRET_RE = /^[A-Za-z0-9_-]{1,256}$/;
export const isWebhookSecret = (x: unknown): x is string => typeof x === "string" && SECRET_RE.test(x);

/** Remove the token (and anything shaped like one) from text that may be logged or returned. */
export function redact(text: unknown, token?: string): string {
  let s = String(text ?? "");
  if (token) s = s.split(token).join("[token]");
  return s.replace(TOKEN_ANYWHERE, "[token]").replace(/\/bot[^/\s]*\//g, "/bot[token]/").slice(0, 300);
}

export class TelegramError extends Error {
  method: string;
  /** Telegram's error_code, or 0 when the request never got an answer. */
  code: number;
  retryAfter: number | null;
  constructor(method: string, code: number, description: string, retryAfter: number | null = null) {
    super(`Telegram ${method} failed${code ? ` (${code})` : ""}: ${description}`);
    this.name = "TelegramError";
    this.method = method;
    this.code = code;
    this.retryAfter = retryAfter;
  }
  /** The chat refused the bot (see the assumption at the top of this file). */
  get blocked(): boolean {
    return this.code === 403;
  }
}

export interface TgUser { id: number; is_bot?: boolean; username?: string; first_name?: string }
export interface TgMessage { message_id: number; voice?: { file_id?: string }; audio?: { file_id?: string } }
export interface TgInlineButton { text: string; callback_data: string }

export interface TelegramClient {
  /** True when a token with the right shape is set. No request is made. */
  connected(): boolean;
  getMe(): Promise<TgUser>;
  sendMessage(chatId: number, text: string, opts?: { keyboard?: TgInlineButton[][] }): Promise<TgMessage>;
  /** `voice` is OGG/Opus bytes to upload, or the file_id of a voice note already uploaded. */
  sendVoice(chatId: number, voice: { ogg: Buffer } | { fileId: string }, opts?: { caption?: string; duration?: number }): Promise<TgMessage>;
  /** `audio` is MP3 or M4A bytes. Kept for servers that can make MP3 but not Opus. */
  sendAudio(chatId: number, audio: { bytes: Buffer; filename: string; mime: string } | { fileId: string }, opts?: { caption?: string; title?: string }): Promise<TgMessage>;
  answerCallbackQuery(id: string, text?: string): Promise<boolean>;
  setWebhook(url: string, secretToken: string): Promise<boolean>;
  deleteWebhook(): Promise<boolean>;
  getUpdates(offset: number, timeoutS: number): Promise<any[]>;
}

export interface TelegramOptions {
  /** Defaults to TELEGRAM_BOT_TOKEN, read at call time. */
  token?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Per-request timeout for ordinary calls. */
  timeoutMs?: number;
  /** How many times a 429 is waited out before giving up. */
  maxRetries?: number;
  /** Longest single wait honoured for retry_after, in seconds. A longer one fails the call instead of holding the request open. */
  maxWaitS?: number;
  baseUrl?: string;
}

export const ALLOWED_UPDATES = ["message", "callback_query", "my_chat_member"];

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function telegramClient(opts: TelegramOptions = {}): TelegramClient {
  const token = () => opts.token ?? process.env.TELEGRAM_BOT_TOKEN ?? "";
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const base = opts.baseUrl ?? TELEGRAM_API;
  const maxRetries = opts.maxRetries ?? 3;
  const maxWaitS = opts.maxWaitS ?? 60;

  async function call<T>(method: string, params: Record<string, unknown>, extra: { file?: { field: string; bytes: Buffer; filename: string; mime: string }; timeoutMs?: number } = {}): Promise<T> {
    const t = token();
    if (!looksLikeBotToken(t)) throw new TelegramError(method, 0, "no bot token is configured");
    for (let attempt = 0; ; attempt++) {
      let init: RequestInit;
      if (extra.file) {
        const form = new FormData();
        for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) form.append(k, typeof v === "string" ? v : JSON.stringify(v));
        form.append(extra.file.field, new Blob([new Uint8Array(extra.file.bytes)], { type: extra.file.mime }), extra.file.filename);
        init = { method: "POST", body: form };
      } else {
        init = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params) };
      }
      let res: Response;
      try {
        res = await doFetch(`${base}/bot${t}/${method}`, { ...init, signal: AbortSignal.timeout(extra.timeoutMs ?? opts.timeoutMs ?? 20_000) });
      } catch (e: any) {
        const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
        throw new TelegramError(method, 0, timedOut ? "no answer in time" : `the request did not reach Telegram (${redact(e?.message ?? e, t)})`);
      }
      let data: any = null;
      try {
        data = await res.json();
      } catch {}
      if (data?.ok === true) return data.result as T;
      const code = Number(data?.error_code) || res.status || 0;
      const retryAfter = Number(data?.parameters?.retry_after);
      if (code === 429 && Number.isFinite(retryAfter) && retryAfter >= 0 && retryAfter <= maxWaitS && attempt < maxRetries) {
        // Flood control: wait as long as Telegram says, plus a little, then repeat the same request.
        await sleep(retryAfter * 1000 + 250);
        continue;
      }
      throw new TelegramError(method, code, redact(data?.description ?? `HTTP ${res.status}`, t), Number.isFinite(retryAfter) ? retryAfter : null);
    }
  }

  return {
    connected: () => looksLikeBotToken(token()),
    getMe: () => call<TgUser>("getMe", {}),
    sendMessage: (chatId, text, o = {}) =>
      call<TgMessage>("sendMessage", {
        chat_id: chatId,
        // Plain text always: no parse_mode, so nothing in a message is read as markup.
        text: text.slice(0, TG_LIMITS.text),
        link_preview_options: { is_disabled: true },
        ...(o.keyboard ? { reply_markup: { inline_keyboard: o.keyboard } } : {}),
      }),
    sendVoice: (chatId, voice, o = {}) => {
      const params = { chat_id: chatId, ...(o.caption ? { caption: o.caption.slice(0, TG_LIMITS.caption) } : {}), ...(o.duration ? { duration: Math.max(1, Math.round(o.duration)) } : {}) };
      return "fileId" in voice
        ? call<TgMessage>("sendVoice", { ...params, voice: voice.fileId })
        : call<TgMessage>("sendVoice", params, { file: { field: "voice", bytes: voice.ogg, filename: "alert.ogg", mime: "audio/ogg" }, timeoutMs: 60_000 });
    },
    sendAudio: (chatId, audio, o = {}) => {
      const params = { chat_id: chatId, ...(o.caption ? { caption: o.caption.slice(0, TG_LIMITS.caption) } : {}), ...(o.title ? { title: o.title.slice(0, 64) } : {}) };
      return "fileId" in audio
        ? call<TgMessage>("sendAudio", { ...params, audio: audio.fileId })
        : call<TgMessage>("sendAudio", params, { file: { field: "audio", bytes: audio.bytes, filename: audio.filename, mime: audio.mime }, timeoutMs: 60_000 });
    },
    answerCallbackQuery: (id, text) => call<boolean>("answerCallbackQuery", { callback_query_id: id, ...(text ? { text: text.slice(0, TG_LIMITS.callbackText) } : {}) }),
    setWebhook: async (url, secretToken) => {
      if (!/^https:\/\//.test(url)) throw new TelegramError("setWebhook", 0, "the webhook address must start with https://");
      if (!isWebhookSecret(secretToken)) throw new TelegramError("setWebhook", 0, "the webhook secret must be 1-256 characters of A-Z, a-z, 0-9, _ and -");
      return call<boolean>("setWebhook", { url, secret_token: secretToken, allowed_updates: ALLOWED_UPDATES });
    },
    deleteWebhook: () => call<boolean>("deleteWebhook", {}),
    getUpdates: (offset, timeoutS) => call<any[]>("getUpdates", { offset, limit: 100, timeout: timeoutS, allowed_updates: ALLOWED_UPDATES }, { timeoutMs: (timeoutS + 15) * 1000 }),
  };
}

/** The client for the token in TELEGRAM_BOT_TOKEN. */
export const telegram = (): TelegramClient => telegramClient();
/** True when a bot token is set on this server. */
export const connected = (): boolean => looksLikeBotToken(process.env.TELEGRAM_BOT_TOKEN ?? "");

// The bot's username is public and does not change often; one getMe per server process is enough.
const g = globalThis as { __heliosAlertsBot?: { username: string; at: number } };
export async function botUsername(client: TelegramClient = telegram()): Promise<string | null> {
  if (!client.connected()) return null;
  const cached = g.__heliosAlertsBot;
  if (cached && Date.now() - cached.at < 3600_000) return cached.username;
  const me = await client.getMe();
  const username = typeof me?.username === "string" && /^[A-Za-z0-9_]{3,40}$/.test(me.username) ? me.username : null;
  if (username) g.__heliosAlertsBot = { username, at: Date.now() };
  return username;
}

/** The deep link a person opens to subscribe. */
export const inviteLink = (username: string, code: string): string => `https://t.me/${username}?start=${code}`;
