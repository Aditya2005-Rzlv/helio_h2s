// HELIOS alerts: the server-side store and the alert state machine.
//
// Files under .data/alerts (or ALERTS_DATA_DIR), like the other small stores in this repo:
//   alerts/<id>.json   one alert: draft → approved → sent, or cancelled
//   state.json         subscribers, invite codes, field reports, the last Telegram update seen
// With Firestore configured (lib/next/firestore.ts) and no folder passed in, the same two kinds of
// record are kept there instead, so every instance of the service shares subscribers and alerts and
// a restart loses none: `alerts_state/main` holds the state, `alerts/<id>` one alert each. A state
// write carries the version that was read and is retried on the new state if another instance
// wrote first.
//
// Rules that hold everywhere in this file:
//   • There are no accounts. "Approved by" is the name and office the officer typed; it is recorded
//     as typed and is not a verified identity. Acting on an alert needs the owner key returned once
//     when it was drafted.
//   • A Telegram chat id is personal data. It lives only in state.json. No view built here contains
//     one: the screen shows a short tag derived from the chat id and a salt that never leaves this store.
//   • Approving and sending are separate steps, and only an approved alert can be sent.
//   • Everything a subscriber typed is stored as plain text with control characters removed. It is
//     shown escaped (React does that) and is never run, parsed as markup or given to a model.

import { promises as fs } from "fs";
import path from "path";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { FirestoreConflict, firestoreConfig, getDoc, listDocsFrom, putDoc } from "@/lib/next/firestore";
import { isLangCode, numberCheck, type LangCode } from "@/lib/next/lang";
import {
  AlertError, alertTextProblems, checkAlert, cleanBody, cleanIssuer, cleanLine, composeAlert, isAlertRole, isAreaId,
  type AlertContext, type AlertFact, type AlertIssuer, type AlertRole, type AlertSource,
} from "./draft";

export { AlertError } from "./draft";

// ---- Types ---------------------------------------------------------------------------------------

export type AlertState = "draft" | "approved" | "sent" | "cancelled";
export const ALERT_STATE_WORDS: Record<AlertState, string> = {
  draft: "Draft: not approved, nothing sent",
  approved: "Approved: ready to send, nothing sent yet",
  sent: "Sent",
  cancelled: "Cancelled: nothing more will be sent",
};

/** The text of an alert in one language, with the result of its number check. */
export interface LangText {
  text: string;
  /** True when every number of the English text is in this text and no other number is. Always true for English that passed its own check. */
  ok: boolean;
  missing: string[];
  extra: string[];
  origin: "english" | "translated";
  /** Why there is no usable text, when there is none (translation unavailable, for example). */
  note?: string;
  /** sha256 of the voice note that was sent for this text. Set when the alert is sent. */
  audioHash?: string | null;
  /** Why no voice note went out with this text, when none did. */
  voiceNote?: string;
}

export interface Delivery {
  /** Internal subscriber id. Never shown. */
  sub: string;
  /** Short tag shown instead of a chat id. */
  tag: string;
  lang: LangCode;
  /** The language the text actually went out in. */
  sentLang: LangCode;
  /** True when the subscriber's language was not usable and English was sent with a note. */
  fallback: boolean;
  text: "sent" | "failed";
  voice: "sent" | "none" | "failed";
  /** What went wrong, in words. Never contains a chat id or a token. */
  error?: string;
  /** True when Telegram refused because the subscriber blocked the bot; the subscriber is then marked inactive. */
  blocked?: boolean;
  at: string;
}

export interface SendCounts {
  subscribers: number;
  textSent: number;
  voiceSent: number;
  noVoice: number;
  failed: number;
  blocked: number;
  sentInEnglishInstead: number;
  byLang: Partial<Record<LangCode, number>>;
}

export interface AlertRecord {
  id: string;
  ownerKey: string;
  createdAt: string;
  updatedAt: string;
  state: AlertState;
  areaId: string;
  areaName: string;
  role: AlertRole;
  /** True when the officer chose to draft it although the rule had not fired. */
  manual: boolean;
  fired: boolean;
  source: AlertSource;
  context: AlertContext;
  facts: AlertFact[];
  issuer: AlertIssuer;
  /** The English body as code wrote it, kept so an edit can be undone. */
  codeBody: string;
  /** The English body as it stands (edited or not). */
  body: string;
  /** Body plus the issuer line: the exact English text that is checked, translated and sent. */
  english: string;
  problems: string[];
  texts: Partial<Record<LangCode, LangText>>;
  /** Languages the officer chose to leave out at approval; their subscribers get English with a note. */
  excluded: LangCode[];
  approval: { by: string; office: string; at: string } | null;
  cancelledAt: string | null;
  /** Set while a send is running, so two sends cannot overlap. */
  sendingAt: string | null;
  sent: { at: string; counts: SendCounts; deliveries: Delivery[] } | null;
  events: { at: string; text: string }[];
}

export interface Subscriber {
  id: string;
  chatId: number;
  tag: string;
  lang: LangCode;
  langChosen: boolean;
  role: AlertRole;
  areaId: string;
  areaName: string;
  invite: string;
  joinedAt: string;
  optedOut: boolean;
  /** False once Telegram reported that the subscriber blocked the bot. */
  active: boolean;
  inactiveReason?: string;
  /** Recent messages sent to this chat, so a reply can be linked to its alert. */
  sentMessages: { messageId: number; alertId: string }[];
  /** Times of recent field reports, for the per-subscriber limit. */
  reportTimes: number[];
}

export interface Invite {
  code: string;
  areaId: string;
  areaName: string;
  role: AlertRole;
  createdAt: string;
  expiresAt: string;
  uses: number;
  maxUses: number;
}

export interface FieldReport {
  id: string;
  at: string;
  subTag: string;
  areaId: string;
  role: AlertRole;
  alertId: string | null;
  text: string;
  hasPhoto: boolean;
  /** Telegram's reference to the largest photo size. Kept for a later download step; never shown. */
  photoFileId?: string;
}

interface State {
  salt: string;
  subscribers: Subscriber[];
  invites: Invite[];
  reports: FieldReport[];
  /** Highest Telegram update id handled, so an update delivered twice is handled once. */
  lastUpdateId: number;
}

export interface StoreOptions {
  /** Where the files live. Defaults to ALERTS_DATA_DIR, then .data/alerts. */
  dir?: string;
  /** The current time in milliseconds. Defaults to the clock. */
  now?: number;
}

export const ALERT_STORE_LIMITS = {
  inviteTtlMs: 30 * 24 * 3600_000,
  inviteMaxUses: 500,
  maxInvites: 200,
  maxSubscribers: 5000,
  maxReports: 2000,
  reportChars: 1000,
  reportsPerHour: 10,
  maxRecipientsPerSend: 1000,
  sendLockMs: 15 * 60_000,
} as const;

// ---- Files ---------------------------------------------------------------------------------------

const ID_RE = /^[a-f0-9]{20,40}$/;
export const isAlertId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);
const INVITE_RE = /^[A-Za-z0-9_-]{12,64}$/;
export const isInviteCode = (x: unknown): x is string => typeof x === "string" && INVITE_RE.test(x);

const root = (o: StoreOptions = {}) => o.dir || process.env.ALERTS_DATA_DIR || path.join(process.cwd(), ".data", "alerts");
const alertFile = (id: string, o?: StoreOptions) => path.join(root(o), "alerts", `${id}.json`);
const stateFile = (o?: StoreOptions) => path.join(root(o), "state.json");
const nowMs = (o: StoreOptions = {}) => o.now ?? Date.now();
const iso = (o?: StoreOptions) => new Date(nowMs(o)).toISOString();

/** True when records go to the shared store. A folder passed in (the checks do this) always means files. */
const shared = (o?: StoreOptions) => !o?.dir && firestoreConfig() !== null;
export const alertStoreKind = (o?: StoreOptions): "firestore" | "files" => (shared(o) ? "firestore" : "files");
const STATE_COLLECTION = "alerts_state";
const ALERT_COLLECTION = "alerts";
const LIST_WINDOW_MS = 120 * 24 * 3600_000;

async function writeJson(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value));
  await fs.rename(tmp, file);
}

// One writer per file at a time, so two requests arriving together cannot overwrite each other.
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(fn);
  const tail: Promise<unknown> = next.catch(() => undefined).then(() => {
    if (locks.get(key) === tail) locks.delete(key);
  });
  locks.set(key, tail);
  return next;
}

const sameKey = (a: string, b: unknown) => typeof b === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ---- State (subscribers, invites, reports) -------------------------------------------------------

const fullState = (s: Partial<State>): State => ({ salt: typeof s.salt === "string" && s.salt ? s.salt : randomBytes(16).toString("hex"), subscribers: s.subscribers ?? [], invites: s.invites ?? [], reports: s.reports ?? [], lastUpdateId: Number(s.lastUpdateId) || 0 });

async function readSharedState(): Promise<{ state: State; version: string | null }> {
  const got = await getDoc<{ json: string }>(STATE_COLLECTION, "main");
  if (!got || typeof got.data.json !== "string") return { state: fullState({}), version: null };
  return { state: fullState(JSON.parse(got.data.json) as Partial<State>), version: got.version };
}

async function readState(o?: StoreOptions): Promise<State> {
  if (shared(o)) return (await readSharedState()).state;
  try {
    return fullState(JSON.parse(await fs.readFile(stateFile(o), "utf8")) as Partial<State>);
  } catch {
    return fullState({});
  }
}

/** Read, change and save the state under one lock. `fn` returns what the caller needs. */
function mutateState<T>(o: StoreOptions | undefined, fn: (s: State) => T | Promise<T>): Promise<T> {
  return withLock(`state:${shared(o) ? "shared" : root(o)}`, async () => {
    if (shared(o)) {
      // Another instance may write between the read and the write; then the change is made again on the new state.
      for (let attempt = 0; ; attempt++) {
        const { state, version } = await readSharedState();
        const out = await fn(state);
        try {
          await putDoc(STATE_COLLECTION, "main", { json: JSON.stringify(state), updatedAt: new Date().toISOString() }, { ifVersion: version });
          return out;
        } catch (e) {
          if (!(e instanceof FirestoreConflict) || attempt >= 5) throw e;
        }
      }
    }
    const s = await readState(o);
    const out = await fn(s);
    await writeJson(stateFile(o), s);
    return out;
  });
}

/** The short tag shown instead of a chat id. It cannot be turned back into the id without the store's salt. */
const chatTag = (salt: string, chatId: number) => createHash("sha256").update(`${salt}:${chatId}`).digest("hex").slice(0, 6);

// Invites

export async function createInvite(input: { areaId: unknown; areaName: unknown; role: unknown }, o: StoreOptions = {}): Promise<Invite> {
  if (!isAreaId(input.areaId)) throw new AlertError("unknown area");
  if (!isAlertRole(input.role)) throw new AlertError("role must be resident or officer");
  const areaName = cleanLine(input.areaName, 80);
  if (!areaName) throw new AlertError("the area needs a name");
  const areaId = input.areaId, role = input.role;
  return mutateState(o, (s) => {
    const t = nowMs(o);
    s.invites = s.invites.filter((i) => Date.parse(i.expiresAt) > t).slice(-(ALERT_STORE_LIMITS.maxInvites - 1));
    // Deep-link payloads may use A-Z, a-z, 0-9, _ and - only, up to 64 characters; base64url fits.
    const invite: Invite = { code: randomBytes(15).toString("base64url"), areaId, areaName, role, createdAt: iso(o), expiresAt: new Date(t + ALERT_STORE_LIMITS.inviteTtlMs).toISOString(), uses: 0, maxUses: ALERT_STORE_LIMITS.inviteMaxUses };
    s.invites.push(invite);
    return invite;
  });
}

export type SubscribeResult = { ok: true; subscriber: Subscriber; rejoined: boolean } | { ok: false; reason: "invalid" | "expired" | "full" };

/** `/start <code>`: subscribe the chat to the invite's area. A chat has one subscription; a new invite replaces it. */
export function subscribe(chatId: number, code: unknown, o: StoreOptions = {}): Promise<SubscribeResult> {
  return mutateState<SubscribeResult>(o, (s) => {
    if (!isInviteCode(code)) return { ok: false, reason: "invalid" };
    const invite = s.invites.find((i) => i.code.length === code.length && sameKey(i.code, code));
    if (!invite) return { ok: false, reason: "invalid" };
    if (Date.parse(invite.expiresAt) <= nowMs(o)) return { ok: false, reason: "expired" };
    const existing = s.subscribers.find((x) => x.chatId === chatId);
    if (!existing && (invite.uses >= invite.maxUses || s.subscribers.length >= ALERT_STORE_LIMITS.maxSubscribers)) return { ok: false, reason: "full" };
    if (existing) {
      const moved = existing.invite !== invite.code;
      Object.assign(existing, { role: invite.role, areaId: invite.areaId, areaName: invite.areaName, invite: invite.code, optedOut: false, active: true });
      delete existing.inactiveReason;
      if (moved) invite.uses++;
      return { ok: true, subscriber: existing, rejoined: true };
    }
    const subscriber: Subscriber = {
      id: randomBytes(10).toString("hex"), chatId, tag: chatTag(s.salt, chatId), lang: "en", langChosen: false, role: invite.role,
      areaId: invite.areaId, areaName: invite.areaName, invite: invite.code, joinedAt: iso(o), optedOut: false, active: true, sentMessages: [], reportTimes: [],
    };
    s.subscribers.push(subscriber);
    invite.uses++;
    return { ok: true, subscriber, rejoined: false };
  });
}

export async function subscriberByChat(chatId: number, o: StoreOptions = {}): Promise<Subscriber | null> {
  return (await readState(o)).subscribers.find((x) => x.chatId === chatId) ?? null;
}

export function setLanguage(chatId: number, lang: unknown, o: StoreOptions = {}): Promise<Subscriber | null> {
  return mutateState(o, (s) => {
    const sub = s.subscribers.find((x) => x.chatId === chatId);
    if (!sub || !isLangCode(lang)) return null;
    sub.lang = lang;
    sub.langChosen = true;
    return sub;
  });
}

export function optOut(chatId: number, o: StoreOptions = {}): Promise<Subscriber | null> {
  return mutateState(o, (s) => {
    const sub = s.subscribers.find((x) => x.chatId === chatId);
    if (!sub) return null;
    sub.optedOut = true;
    return sub;
  });
}

/** Telegram said the bot is blocked in this chat (a 403 on send, or a my_chat_member update). */
export function markInactive(match: { chatId?: number; subId?: string }, reason: string, o: StoreOptions = {}): Promise<boolean> {
  return mutateState(o, (s) => {
    const sub = s.subscribers.find((x) => (match.subId ? x.id === match.subId : x.chatId === match.chatId));
    if (!sub) return false;
    sub.active = false;
    sub.inactiveReason = cleanLine(reason, 80);
    return true;
  });
}

/** Subscribers an alert for this area and role would go to. Server-side only: the records hold chat ids. */
export async function recipientsFor(areaId: string, role: AlertRole, o: StoreOptions = {}): Promise<Subscriber[]> {
  return (await readState(o)).subscribers.filter((x) => x.areaId === areaId && x.role === role && x.active && !x.optedOut);
}

/** Remember which messages carried which alert, so a reply can be linked to it. */
export function rememberSent(entries: { subId: string; messageIds: number[]; alertId: string }[], o: StoreOptions = {}): Promise<void> {
  return mutateState(o, (s) => {
    for (const e of entries) {
      const sub = s.subscribers.find((x) => x.id === e.subId);
      if (!sub) continue;
      sub.sentMessages = [...sub.sentMessages, ...e.messageIds.map((messageId) => ({ messageId, alertId: e.alertId }))].slice(-20);
    }
  });
}

/** Plain text a subscriber typed: control and direction-override characters removed, bounded. Nothing in it is ever acted on. */
export function cleanReportText(x: unknown): string {
  return String(typeof x === "string" ? x : "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, ALERT_STORE_LIMITS.reportChars);
}

export type ReportResult = { ok: true; report: FieldReport } | { ok: false; reason: "not_subscribed" | "empty" | "too_many" };

export function addReport(chatId: number, input: { text: unknown; replyToMessageId?: number | null; photoFileId?: string | null }, o: StoreOptions = {}): Promise<ReportResult> {
  return mutateState<ReportResult>(o, async (s) => {
    const sub = s.subscribers.find((x) => x.chatId === chatId);
    if (!sub || sub.optedOut) return { ok: false, reason: "not_subscribed" };
    const text = cleanReportText(input.text);
    const photoFileId = typeof input.photoFileId === "string" && /^[A-Za-z0-9_-]{10,200}$/.test(input.photoFileId) ? input.photoFileId : undefined;
    if (!text && !photoFileId) return { ok: false, reason: "empty" };
    const t = nowMs(o);
    sub.reportTimes = (sub.reportTimes ?? []).filter((x) => t - x < 3600_000);
    if (sub.reportTimes.length >= ALERT_STORE_LIMITS.reportsPerHour) return { ok: false, reason: "too_many" };
    sub.reportTimes.push(t);
    const linked = input.replyToMessageId != null ? sub.sentMessages.find((m) => m.messageId === input.replyToMessageId)?.alertId ?? null : null;
    // A report that is not a reply is linked to the last alert this chat received, when there is one.
    const alertId = linked ?? sub.sentMessages[sub.sentMessages.length - 1]?.alertId ?? null;
    const report: FieldReport = { id: randomBytes(8).toString("hex"), at: iso(o), subTag: sub.tag, areaId: sub.areaId, role: sub.role, alertId, text, hasPhoto: !!photoFileId, ...(photoFileId ? { photoFileId } : {}) };
    s.reports = [...s.reports, report].slice(-ALERT_STORE_LIMITS.maxReports);
    return { ok: true, report };
  });
}

/** True the first time an update id is seen; later deliveries of the same or an older update return false. */
export function claimUpdate(updateId: unknown, o: StoreOptions = {}): Promise<boolean> {
  return mutateState(o, (s) => {
    if (typeof updateId !== "number" || !Number.isSafeInteger(updateId)) return false;
    // Telegram's ids increase by one. A large jump back means the bot was idle for a week and the sequence restarted.
    if (updateId <= s.lastUpdateId && s.lastUpdateId - updateId < 100_000) return false;
    s.lastUpdateId = updateId;
    return true;
  });
}

export async function lastUpdateId(o: StoreOptions = {}): Promise<number> {
  return (await readState(o)).lastUpdateId;
}

// ---- Alerts --------------------------------------------------------------------------------------

async function saveAlert(a: AlertRecord, o?: StoreOptions) {
  a.updatedAt = iso(o);
  if (shared(o)) return putDoc(ALERT_COLLECTION, a.id, { id: a.id, areaId: a.areaId, createdAt: a.createdAt, json: JSON.stringify(a) });
  await writeJson(alertFile(a.id, o), a);
}

export async function loadAlert(id: unknown, o: StoreOptions = {}): Promise<AlertRecord | null> {
  if (!isAlertId(id)) return null;
  if (shared(o)) {
    const got = await getDoc<{ json: string }>(ALERT_COLLECTION, id);
    return got && typeof got.data.json === "string" ? (JSON.parse(got.data.json) as AlertRecord) : null;
  }
  try {
    return JSON.parse(await fs.readFile(alertFile(id, o), "utf8")) as AlertRecord;
  } catch {
    return null;
  }
}

/** The alert, for a caller that holds its owner key. Throws 404 or 403 otherwise. */
export async function mustOwn(id: unknown, ownerKey: unknown, o?: StoreOptions): Promise<AlertRecord> {
  const a = await loadAlert(id, o);
  if (!a) throw new AlertError("This alert does not exist or has been removed.", 404);
  if (!sameKey(a.ownerKey, ownerKey)) throw new AlertError("This alert was drafted in another session. Only the session that drafted it can change it.", 403);
  return a;
}

const event = (a: AlertRecord, text: string, o?: StoreOptions) => {
  a.events = [...a.events, { at: iso(o), text }].slice(-40);
};

/** The English entry of `texts`, rebuilt from the body and the issuer. Other languages are dropped: they translated the old text. */
function restamp(a: AlertRecord) {
  a.english = composeAlert(a.body, a.issuer);
  a.problems = alertTextProblems(a.body, a.facts, a.issuer);
  a.texts = { en: { text: a.english, ok: a.problems.length === 0, missing: [], extra: [], origin: "english" } };
  a.excluded = [];
}

export interface DraftInput {
  source: AlertSource;
  context: AlertContext;
  facts: AlertFact[];
  role: AlertRole;
  manual: boolean;
  issuer: unknown;
  body: string;
}

export async function createAlert(input: DraftInput, o: StoreOptions = {}): Promise<AlertRecord> {
  if (!input.context.fired && !input.manual) throw new AlertError("The rule did not fire here. To send a warning anyway, draft it by hand: the text will say that it is sent at the officer's discretion.", 409);
  const body = cleanBody(input.body);
  const a: AlertRecord = {
    id: randomBytes(12).toString("hex"),
    ownerKey: randomBytes(18).toString("hex"),
    createdAt: iso(o),
    updatedAt: iso(o),
    state: "draft",
    areaId: input.context.areaId,
    areaName: input.context.areaName,
    role: input.role,
    manual: !input.context.fired,
    fired: input.context.fired,
    source: input.source,
    context: input.context,
    facts: input.facts,
    issuer: cleanIssuer(input.issuer),
    codeBody: body,
    body,
    english: "",
    problems: [],
    texts: {},
    excluded: [],
    approval: null,
    cancelledAt: null,
    sendingAt: null,
    sent: null,
    events: [],
  };
  restamp(a);
  event(a, a.manual ? "Drafted by hand: the rule had not fired." : "Drafted from a fired rule.", o);
  await saveAlert(a, o);
  return a;
}

const change = <T>(id: unknown, ownerKey: unknown, o: StoreOptions, fn: (a: AlertRecord) => T | Promise<T>): Promise<T> =>
  withLock(`alert:${String(id)}`, async () => {
    const a = await mustOwn(id, ownerKey, o);
    const out = await fn(a);
    await saveAlert(a, o);
    return out;
  });

const mustBeDraft = (a: AlertRecord) => {
  if (a.state !== "draft") throw new AlertError(`This alert is ${a.state}. Only a draft can be changed.`, 409);
};

/** Change the English body or the issuer. Saved even when the text has a problem; the problem then blocks approval. */
export const editAlert = (id: unknown, ownerKey: unknown, patch: { body?: unknown; issuer?: unknown }, o: StoreOptions = {}): Promise<AlertRecord> =>
  change(id, ownerKey, o, (a) => {
    mustBeDraft(a);
    const body = patch.body === undefined ? a.body : cleanBody(patch.body);
    const issuer = patch.issuer === undefined ? a.issuer : cleanIssuer(patch.issuer);
    if (body !== a.body || JSON.stringify(issuer) !== JSON.stringify(a.issuer)) {
      a.body = body;
      a.issuer = issuer;
      restamp(a);
      event(a, "Text or issuer edited. Translations were cleared.", o);
    }
    return a;
  });

/** Store a translation with the result of its number check, which is re-run here against the English text. */
export const setTranslation = (id: unknown, ownerKey: unknown, lang: LangCode, input: { text: string } | { note: string }, forEnglish: string, o: StoreOptions = {}): Promise<AlertRecord> =>
  change(id, ownerKey, o, (a) => {
    mustBeDraft(a);
    if (lang === "en") return a;
    // The English text changed while the translation was being made: the translation is of the old text.
    if (a.english !== forEnglish) return a;
    if ("note" in input) a.texts[lang] = { text: "", ok: false, missing: [], extra: [], origin: "translated", note: cleanLine(input.note, 200) };
    else {
      const text = String(input.text ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, 4000);
      const check = numberCheck(a.english, text, lang);
      a.texts[lang] = { text, ok: !!text && check.ok, missing: check.missing, extra: check.extra, origin: "translated" };
    }
    return a;
  });

export interface ApprovalResult {
  alert: AlertRecord;
  /** Languages whose subscribers will get English with a note: left out by the officer, or with no translation. */
  englishInstead: LangCode[];
}

/**
 * Approve a draft. Needs the officer's name and an explicit confirmation. Every text is checked again
 * here: the English text against the fact list, each translation against the English text. A
 * translation that fails blocks approval until it is prepared again or explicitly left out.
 * Approving sends nothing.
 */
export const approveAlert = (id: unknown, ownerKey: unknown, input: { officerName: unknown; confirm: unknown; excludeLangs?: unknown }, o: StoreOptions = {}): Promise<ApprovalResult> =>
  change(id, ownerKey, o, (a) => {
    mustBeDraft(a);
    if (input.confirm !== true) throw new AlertError("Approval needs an explicit confirmation.", 400);
    const name = cleanLine(input.officerName, 60);
    if (!name) throw new AlertError("Approval needs the name of the officer who approves.", 400);
    if (name !== a.issuer.name) throw new AlertError("The approving name differs from the name in the alert text. Update the text so it names who is issuing it, then approve.", 409);
    if (!a.issuer.office) throw new AlertError("The alert must say which office issues it.", 400);
    if (!a.issuer.contact) throw new AlertError("The alert must say who to contact.", 400);

    const problems = alertTextProblems(a.body, a.facts, a.issuer);
    const english = composeAlert(a.body, a.issuer);
    if (problems.length || !checkAlert(english, a.facts, a.issuer).ok) {
      a.problems = problems;
      throw new AlertError(`The English text cannot be approved. ${problems.join(" ")}`, 409);
    }
    const excluded = Array.isArray(input.excludeLangs) ? [...new Set(input.excludeLangs.filter(isLangCode).filter((l) => l !== "en"))] : [];
    const failing: LangCode[] = [];
    for (const [lang, t] of Object.entries(a.texts) as [LangCode, LangText][]) {
      if (lang === "en" || !t.text) continue;
      const check = numberCheck(english, t.text, lang);
      Object.assign(t, { ok: check.ok, missing: check.missing, extra: check.extra });
      if (!check.ok && !excluded.includes(lang)) failing.push(lang);
    }
    if (failing.length) throw new AlertError(`The numbers in these translations do not match the English text: ${failing.join(", ")}. Prepare them again, or leave those languages out: their subscribers then get the English text with a note.`, 409);

    a.english = english;
    a.problems = [];
    a.texts.en = { text: english, ok: true, missing: [], extra: [], origin: "english" };
    a.excluded = excluded;
    a.state = "approved";
    a.approval = { by: name, office: a.issuer.office, at: iso(o) };
    event(a, `Approved by ${name}, ${a.issuer.office} (name and office as typed; HELIOS has no accounts). Nothing has been sent.`, o);
    const englishInstead = (Object.keys(a.texts) as LangCode[]).filter((l) => l !== "en" && !usableLang(a, l));
    return { alert: a, englishInstead };
  });

/** True when the alert can go out in this language as approved. */
export const usableLang = (a: AlertRecord, lang: LangCode): boolean => lang === "en" || (!!a.texts[lang]?.text && a.texts[lang]!.ok && !a.excluded.includes(lang));

export const cancelAlert = (id: unknown, ownerKey: unknown, o: StoreOptions = {}): Promise<AlertRecord> =>
  change(id, ownerKey, o, (a) => {
    if (a.state === "sent") throw new AlertError("This alert has been sent. A sent message cannot be recalled from here.", 409);
    if (a.state === "cancelled") return a;
    if (a.sendingAt && nowMs(o) - Date.parse(a.sendingAt) < ALERT_STORE_LIMITS.sendLockMs) throw new AlertError("This alert is being sent right now.", 409);
    a.state = "cancelled";
    a.cancelledAt = iso(o);
    event(a, "Cancelled. Nothing more will be sent.", o);
    return a;
  });

/** Mark an approved alert as being sent. Refuses a draft, a cancelled or sent alert, and a second send while one runs. */
export const beginSend = (id: unknown, ownerKey: unknown, o: StoreOptions = {}): Promise<AlertRecord> =>
  change(id, ownerKey, o, (a) => {
    if (a.state !== "approved") throw new AlertError(a.state === "draft" ? "This alert is a draft. It must be approved before it can be sent." : `This alert is ${a.state} and cannot be sent.`, 409);
    if (a.sendingAt && nowMs(o) - Date.parse(a.sendingAt) < ALERT_STORE_LIMITS.sendLockMs) throw new AlertError("This alert is already being sent.", 409);
    a.sendingAt = iso(o);
    return a;
  });

/** Release the send mark without sending (no subscribers, or the send could not start). The alert stays approved. */
export const abortSend = (id: unknown, ownerKey: unknown, why: string, o: StoreOptions = {}): Promise<AlertRecord> =>
  change(id, ownerKey, o, (a) => {
    a.sendingAt = null;
    event(a, `Not sent: ${cleanLine(why, 160)}`, o);
    return a;
  });

export const finishSend = (id: unknown, ownerKey: unknown, result: { counts: SendCounts; deliveries: Delivery[]; voice: Partial<Record<LangCode, { audioHash: string | null; note?: string }>> }, o: StoreOptions = {}): Promise<AlertRecord> =>
  change(id, ownerKey, o, (a) => {
    a.sendingAt = null;
    a.state = "sent";
    a.sent = { at: iso(o), counts: result.counts, deliveries: result.deliveries };
    for (const [lang, v] of Object.entries(result.voice) as [LangCode, { audioHash: string | null; note?: string }][]) {
      const t = a.texts[lang];
      if (!t) continue;
      t.audioHash = v.audioHash;
      if (v.note) t.voiceNote = cleanLine(v.note, 160);
    }
    const c = result.counts;
    event(a, `Sent to ${c.textSent} of ${c.subscribers} subscribers; ${c.voiceSent} voice notes; ${c.failed} failed${c.blocked ? `, ${c.blocked} had blocked the bot` : ""}${c.sentInEnglishInstead ? `; ${c.sentInEnglishInstead} got English instead of their language` : ""}.`, o);
    return a;
  });

/** Alerts for one area, newest first. */
export async function listAlerts(areaId: string, o: StoreOptions = {}, limit = 20): Promise<AlertRecord[]> {
  if (shared(o)) {
    const rows = await listDocsFrom<{ areaId: string; json: string }>(ALERT_COLLECTION, "createdAt", new Date(nowMs(o) - LIST_WINDOW_MS).toISOString(), 500);
    return rows.filter((r) => r.areaId === areaId && typeof r.json === "string").map((r) => JSON.parse(r.json) as AlertRecord).slice(0, limit);
  }
  let names: string[] = [];
  try {
    names = await fs.readdir(path.join(root(o), "alerts"));
  } catch {
    return [];
  }
  const out: AlertRecord[] = [];
  for (const n of names.slice(-2000)) {
    if (!n.endsWith(".json")) continue;
    const a = await loadAlert(n.slice(0, -5), o);
    if (a && a.areaId === areaId) out.push(a);
  }
  return out.sort((x, y) => y.createdAt.localeCompare(x.createdAt)).slice(0, limit);
}

/** The newest alert for an area and role that was approved or sent, for /status. */
export async function latestApproved(areaId: string, role: AlertRole, o: StoreOptions = {}): Promise<AlertRecord | null> {
  return (await listAlerts(areaId, o, 200)).find((a) => a.role === role && (a.state === "approved" || a.state === "sent")) ?? null;
}

// ---- Views (what a route may return) --------------------------------------------------------------

/** An alert as the workspace sees it. Built field by field: no owner key, no subscriber ids, no chat ids. */
export function alertView(a: AlertRecord) {
  return {
    id: a.id,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    state: a.state,
    stateWords: ALERT_STATE_WORDS[a.state],
    areaId: a.areaId,
    areaName: a.areaName,
    role: a.role,
    kind: a.context.kind,
    manual: a.manual,
    fired: a.fired,
    facts: a.facts,
    issuer: { ...a.issuer },
    codeBody: a.codeBody,
    body: a.body,
    english: a.english,
    problems: [...a.problems],
    texts: Object.fromEntries((Object.entries(a.texts) as [LangCode, LangText][]).map(([l, t]) => [l, { text: t.text, ok: t.ok, missing: [...t.missing], extra: [...t.extra], origin: t.origin, note: t.note ?? null, audioHash: t.audioHash ?? null, voiceNote: t.voiceNote ?? null }])) as Partial<Record<LangCode, Omit<Required<LangText>, "note" | "voiceNote" | "audioHash"> & { note: string | null; audioHash: string | null; voiceNote: string | null }>>,
    excluded: [...a.excluded],
    approval: a.approval ? { ...a.approval } : null,
    cancelledAt: a.cancelledAt,
    sending: !!a.sendingAt,
    sent: a.sent
      ? { at: a.sent.at, counts: a.sent.counts, deliveries: a.sent.deliveries.map((d) => ({ tag: d.tag, lang: d.lang, sentLang: d.sentLang, fallback: d.fallback, text: d.text, voice: d.voice, error: d.error ?? null, blocked: !!d.blocked, at: d.at })) }
      : null,
    events: a.events.map((e) => ({ ...e })),
  };
}
export type AlertView = ReturnType<typeof alertView>;

export interface AudienceView {
  /** Subscribers an alert for this area and role would reach now. */
  recipients: number;
  byLang: Partial<Record<LangCode, number>>;
  optedOut: number;
  inactive: number;
}

export async function audienceView(areaId: string, role: AlertRole, o: StoreOptions = {}): Promise<AudienceView> {
  const all = (await readState(o)).subscribers.filter((x) => x.areaId === areaId && x.role === role);
  const live = all.filter((x) => x.active && !x.optedOut);
  const byLang: Partial<Record<LangCode, number>> = {};
  for (const s of live) byLang[s.lang] = (byLang[s.lang] ?? 0) + 1;
  return { recipients: live.length, byLang, optedOut: all.filter((x) => x.optedOut).length, inactive: all.filter((x) => !x.active).length };
}

export interface ReportView {
  id: string;
  at: string;
  from: string;
  role: AlertRole;
  alertId: string | null;
  text: string;
  hasPhoto: boolean;
}

/** Field reports for an area, newest first. `from` is the short tag, never a chat id. */
export async function reportsView(areaId: string, o: StoreOptions = {}, limit = 50): Promise<ReportView[]> {
  return (await readState(o)).reports
    .filter((r) => r.areaId === areaId)
    .slice(-limit)
    .reverse()
    .map((r) => ({ id: r.id, at: r.at, from: r.subTag, role: r.role, alertId: r.alertId, text: r.text, hasPhoto: r.hasPhoto }));
}

export const inviteView = (i: Invite) => ({ code: i.code, areaId: i.areaId, areaName: i.areaName, role: i.role, createdAt: i.createdAt, expiresAt: i.expiresAt });
export type InviteView = ReturnType<typeof inviteView>;
