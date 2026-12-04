// verify-next-alerts.ts: checks for officer-approved alerts over Telegram (lib/next/alerts/*, app/api/next/alerts/*).
//
// Run: npx tsx scripts/verify-next-alerts.ts
// No server, no browser, no Telegram, no Gemini. The real Telegram client runs against a stand-in
// for fetch that plays Telegram's answers (including a 429 and a 403); translation and speech are
// stand-ins too. The global fetch is replaced for the whole run, so any request to a real address
// fails the script instead of leaving the machine.

import { promises as fs } from "fs";
import os from "os";
import path from "path";
import type { FoodDistrict, Range } from "../lib/food/types";
import { DEFAULT_TRIGGER_RULE, replayTrigger, type TriggerSeriesRow } from "../lib/food/triggers";
import { SG_PRESETS, simulateSgShock } from "../lib/food/sgImports";
import districtsJson from "../data/food/districts.json";
import backtestJson from "../data/food/backtest.json";
import { pcmToWav } from "../lib/next/tts";
import type { LangCode } from "../lib/next/lang";
import {
  ALERT_LIMITS, alertFacts, alertTextProblems, checkAlert, codeAlert, codeAlertBody, composeAlert, indiaAlertContext, indiaAlertTriggers, indiaAreaId,
  sgAlertContext, sgPresetAlertTriggers, wordCount, type AlertContext, type AlertIssuer, type AlertRole,
} from "../lib/next/alerts/draft";
import { cleanSource, contextFromSource } from "../lib/next/alerts/source";
import {
  alertView, approveAlert, audienceView, cancelAlert, createAlert, createInvite, editAlert, loadAlert, recipientsFor, reportsView, setLanguage, setTranslation, subscribe, subscriberByChat,
  type AlertRecord, type StoreOptions,
} from "../lib/next/alerts/store";
import { TelegramError, looksLikeBotToken, redact, telegramClient, inviteLink } from "../lib/next/alerts/telegram";
import { fallbackNote, prepareLanguages, sendAlert, type AlertDeps } from "../lib/next/alerts/send";
import { handleUpdate, handleUpdates, languageKeyboard, parseCommand } from "../lib/next/alerts/inbound";
import { isOggOpus, voiceConverterAvailable, wavSeconds, wavToOggOpus } from "../lib/next/alerts/voice";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
async function status(fn: () => Promise<unknown>): Promise<number | "ok" | "other"> {
  try {
    await fn();
    return "ok";
  } catch (e: any) {
    return typeof e?.status === "number" ? e.status : "other";
  }
}

// ---- No real network ---------------------------------------------------------------------------

// A token of the right shape that belongs to no bot. Built at run time so it is not a literal in the repo.
const TOKEN = `${"1234567890"}:${"Ab_".repeat(12)}`;
const realFetchCalls: string[] = [];
globalThis.fetch = (async (input: any) => {
  realFetchCalls.push(String(input?.url ?? input));
  throw new Error("verify-next-alerts: a real network request was attempted");
}) as typeof fetch;
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.TELEGRAM_WEBHOOK_SECRET;
delete process.env.ALERTS_ADMIN_KEY;
delete process.env.GEMINI_API_KEY;

// Everything printed during the run is kept, to prove the token never reaches a log line.
const printed: string[] = [];
for (const k of ["log", "warn", "error"] as const) {
  const orig = console[k].bind(console);
  console[k] = (...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
    orig(...args);
  };
}

// ---- Fixtures ----------------------------------------------------------------------------------

const rng = (p10: number, p50: number, p90: number): Range => ({ p10, p50, p90 });
const SUKHA: FoodDistrict = {
  lgd: 9001, name: "Sukha", state: "Test State", lon: 77, lat: 20,
  pop: 2_000_000, u5: 220_000, rural: 0.8, needT: 360_000, prodT: 250_000, areaHa: 300_000, pdsT: 90_000,
  irrigated: 0.3, rainfed: 0.7, smallMarginal: 0.85, milletsShare: 0.1, pulsesShare: 0.1,
  stunting: 40, underweight: 38, wasting: 18, nutritionRound: "test",
  rain: { neutral: 0, lanina: 8, elnino: -12, elnino_strong: -25 },
  shock: { neutral: rng(-4, 0, 4), lanina: rng(-2, 3, 8), elnino: rng(-16, -9, -2), elnino_strong: rng(-30, -20, -10) },
  years: 20,
};
const row = (year: number, pred: number | null, actual: number): TriggerSeriesRow => ({ year, phase: "Neutral", pred, lo: pred === null ? null : pred - 15, hi: pred === null ? null : pred + 15, actual });
const SERIES: TriggerSeriesRow[] = [row(2007, null, 12), row(2008, -25, -30), row(2009, -22, 4), row(2010, -3, -28), row(2011, 6, 9), row(2012, -35.4, -40)];
const ISSUER: AlertIssuer = { name: "A. Rao", office: "District Supply Office, Sukha", contact: "block office desk 080 5550 0100" };
const AREA = indiaAreaId(SUKHA.lgd);

const sine = (seconds: number): Buffer => {
  const n = Math.round(24_000 * seconds), pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 24_000)), i * 2);
  return pcmToWav(pcm);
};
const FAKE_OGG = (label: string) => Buffer.concat([Buffer.from("OggS"), Buffer.alloc(24), Buffer.from("OpusHead"), Buffer.from(label.padEnd(40, "."))]);

/** A stand-in for Telegram's HTTP API. `plan` decides the answer for a call; every call is recorded. */
interface Call { method: string; chatId?: number; text?: string; hasFile: boolean; fileBytes?: number; fileId?: string; keyboard?: any; duration?: string | number; url: string }
function fakeTelegram(plan: (c: Call, nth: number) => { status: number; body: any } | "throw" | null = () => null) {
  const calls: Call[] = [];
  const waits: number[] = [];
  let messageId = 100;
  const fetchImpl = (async (url: any, init: any) => {
    const method = String(url).split("/").pop()!;
    const c: Call = { method, hasFile: false, url: String(url) };
    if (init?.body instanceof FormData) {
      c.chatId = Number(init.body.get("chat_id"));
      const f = init.body.get("voice") ?? init.body.get("audio");
      c.hasFile = typeof f === "object" && f !== null;
      c.fileBytes = c.hasFile ? (f as Blob).size : undefined;
      c.duration = init.body.get("duration") as string;
    } else {
      const b = JSON.parse(init?.body ?? "{}");
      c.chatId = b.chat_id;
      c.text = b.text;
      c.fileId = b.voice ?? b.audio;
      c.keyboard = b.reply_markup?.inline_keyboard;
      c.duration = b.duration;
    }
    calls.push(c);
    const nth = calls.filter((x) => x.method === c.method && x.chatId === c.chatId).length;
    const planned = plan(c, nth);
    if (planned === "throw") throw new Error(`connect ECONNREFUSED ${String(url)}`);
    const answer = planned ?? { status: 200, body: { ok: true, result: method === "getMe" ? { id: 1, is_bot: true, username: "helios_test_bot" } : method === "sendVoice" ? { message_id: ++messageId, voice: { file_id: `file-${c.chatId}` } } : method === "sendMessage" ? { message_id: ++messageId } : true } };
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  const client = telegramClient({ token: TOKEN, fetch: fetchImpl, sleep: async (ms) => void waits.push(ms) });
  return { client, calls, waits };
}

const TRANSLATIONS: Partial<Record<LangCode, (en: string) => string>> = {
  hi: (en) => `[हिन्दी] ${en}`,
  // Tamil stand-in changes a figure, as a careless translation would.
  ta: (en) => `[தமிழ்] ${en.replace("25%", "52%")}`,
  zh: (en) => `[中文] ${en}`,
};

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helios-alerts-"));
  process.env.ALERTS_DATA_DIR = dir;
  const store: StoreOptions = { dir };

  // ---- Draft: facts, text, number check ----------------------------------------------------------
  console.log("Draft: fact list and code-written text");
  const replay = replayTrigger(SUKHA, SERIES, { ...DEFAULT_TRIGGER_RULE });
  const fired = indiaAlertContext(replay, 2008)!;
  const quiet = indiaAlertContext(replay, 2011)!;
  check("a season with a forecast gives a context; one without gives none", !!fired && !!quiet && indiaAlertContext(replay, 2007) === null);
  check("the context says whether the rule fired", fired.fired === true && quiet.fired === false);
  const facts = alertFacts(fired);
  const fv = (id: string) => facts.find((f) => f.id === id)?.value;
  check("facts carry the forecast, the trigger level, the season, the action and its lead time", fv("forecast_pct") === -25 && fv("threshold_pct") === -20 && fv("season_year") === 2008 && fv("action_amount") === 2000 && typeof fv("action_lead_weeks") === "number");
  check("every fact has a basis label, and the forecast is modelled", facts.every((f) => ["measured", "modelled", "assumed"].includes(f.basis)) && facts.find((f) => f.id === "forecast_pct")!.basis === "modelled");

  const contexts: [string, AlertContext][] = [["India, rule fired", fired], ["India, by hand", quiet]];
  const sgResult = simulateSgShock({ cuts: SG_PRESETS[0].cuts });
  const sg = sgAlertContext(sgResult)!;
  contexts.push(["Singapore import cut", sg]);
  check("the Singapore context comes from the stress test result", sg.kind === "sg_import" && sg.gapPct === Math.round(sgResult.worst!.gapPct * 10) / 10 && sg.fired === !sgResult.worst!.bufferCoversCut);
  check("no cuts give no Singapore context", sgAlertContext(simulateSgShock({ cuts: [] })) === null);
  for (const [name, ctx] of contexts) {
    for (const role of ["officer", "resident"] as AlertRole[]) {
      const f = alertFacts(ctx);
      const text = codeAlert(f, role, ctx, ISSUER);
      const body = codeAlertBody(f, role, ctx, ISSUER);
      const w = wordCount(text);
      check(`${name}, ${role}: at most ${ALERT_LIMITS.words} words`, w <= ALERT_LIMITS.words, `${w} words`);
      check(`${name}, ${role}: every number is in the fact list`, checkAlert(text, f, ISSUER).ok && checkAlert(body, f).ok, checkAlert(body, f).unsupported.join(","));
      check(`${name}, ${role}: says modelled, names the issuer and the contact, and says it is not official`, /\(modelled\)/.test(text) && text.includes("Issued by A. Rao, District Supply Office, Sukha.") && text.includes("Contact: block office desk 080 5550 0100.") && /not an official government warning/.test(text) && alertTextProblems(body, f, ISSUER).length === 0);
    }
  }
  const officerText = codeAlert(facts, "officer", fired, ISSUER);
  console.log(`        example: ${officerText}`);
  check("the fired text names the rule's own action and its amount", officerText.includes("Cash transfer") && officerText.includes("₹2,000 per household"));
  check("a hand-drafted text says the trigger was not reached", /officer's discretion/.test(codeAlert(alertFacts(quiet), "officer", quiet, ISSUER)) && /officer's discretion/.test(codeAlert(alertFacts(quiet), "resident", quiet, ISSUER)));
  check("a number that is not in the facts is caught", !checkAlert(officerText.replace("25%", "45%"), facts, ISSUER).ok && checkAlert(officerText.replace("25%", "45%"), facts, ISSUER).unsupported.includes(45));
  check("digits typed into the contact line are allowed only because the officer typed them", checkAlert("Call 080 5550 0100.", facts, ISSUER).ok && !checkAlert("Call 080 5550 0100.", facts, { ...ISSUER, contact: "the block office" }).ok);
  check("a text that drops the 'not official' words or the 'modelled' label is refused", alertTextProblems("Harvest 25% below normal.", facts, ISSUER).length === 2);
  check("the text never borrows an agency's name or format", !/\b(IMD|NDMA|SFA|NEA|ministry|government of)\b/i.test(officerText.replace("not an official government warning", "")));
  const triggers = indiaAlertTriggers(replay);
  check("one trigger per season with a forecast, newest first, each with its source and facts", triggers.length === 5 && triggers[0].context.kind === "india_trigger" && (triggers[0].context as any).year === 2012 && triggers.every((t) => t.facts.length > 0 && t.source.kind === "india_trigger"));
  check("the stress test presets give Singapore triggers", sgPresetAlertTriggers().length > 0 && sgPresetAlertTriggers().every((t) => t.context.areaId === "sg"));

  console.log("Draft: the server rebuilds the context from its own data");
  const realYear = (backtestJson as any[]).slice().reverse().find((y) => y.rows.some((r: any) => typeof r.pred === "number"));
  const realRow = realYear.rows.find((r: any) => typeof r.pred === "number" && (districtsJson as any[]).some((d) => d.lgd === r.lgd));
  const rebuilt = contextFromSource(cleanSource({ kind: "india_trigger", lgd: realRow.lgd, year: realYear.year, rule: { thresholdPct: -200, decision: { kind: "nonsense" } }, forecast: 99, fired: true }));
  check("a district, rule and season are enough; the forecast comes from the server's backtest", rebuilt.kind === "india_trigger" && rebuilt.signalPct === Math.round(realRow.pred * 10) / 10);
  check("a rule from the browser is clamped to the allowed range and given a known action", rebuilt.kind === "india_trigger" && rebuilt.thresholdPct === -40 && rebuilt.action.kind === "cash_transfer");
  check("a verdict sent by the browser is ignored", rebuilt.fired === (rebuilt.kind === "india_trigger" && rebuilt.signalPct <= -40));
  check("unknown sources, districts and malformed cuts are refused", (await status(async () => cleanSource({ kind: "other" }))) === 400 && (await status(async () => contextFromSource(cleanSource({ kind: "india_trigger", lgd: 99999999, year: 2015 })))) === 404 && (await status(async () => cleanSource({ kind: "sg_import", cuts: [{ category: "chicken", source: "../etc", cutShare: 1, weeks: 4 }] }))) === 400);
  const sgRebuilt = contextFromSource(cleanSource({ kind: "sg_import", cuts: [{ category: "chicken", source: "malaysia", cutShare: 7, weeks: 9999 }] }));
  check("import cuts are clamped before the stress test is re-run", sgRebuilt.kind === "sg_import" && sgRebuilt.weeks <= 26 && sgRebuilt.gapPct <= 100);

  // ---- State machine ----------------------------------------------------------------------------
  console.log("State machine: draft → approved → sent, or cancelled");
  const draftInput = (ctx: AlertContext, role: AlertRole, manual = false) => {
    const f = alertFacts(ctx);
    return { source: { kind: "india_trigger" as const, lgd: SUKHA.lgd, rule: replay.rule, year: (ctx as any).year }, context: ctx, facts: f, role, manual, issuer: ISSUER, body: codeAlertBody(f, role, ctx, ISSUER) };
  };
  check("a rule that did not fire cannot be drafted unless the officer says it is by hand", (await status(() => createAlert(draftInput(quiet, "officer"), store))) === 409);
  const byHand = await createAlert(draftInput(quiet, "officer", true), store);
  check("a hand draft is marked as such", byHand.manual === true && byHand.state === "draft");
  let a = await createAlert(draftInput(fired, "resident"), store);
  const key = a.ownerKey;
  check("a new alert is a draft with the English text checked", a.state === "draft" && a.problems.length === 0 && a.texts.en?.ok === true && a.english === composeAlert(a.body, ISSUER));

  const { client: tg0 } = fakeTelegram();
  const noModel: Pick<AlertDeps, "translate" | "speak" | "toVoice" | "sleep" | "paceMs"> = { translate: async () => ({ error: "not used" }), speak: async () => null, toVoice: async () => null, sleep: async () => {}, paceMs: 0 };
  check("a draft cannot be sent", (await status(() => sendAlert(a.id, key, { ...noModel, telegram: tg0, store }, 1))) === 409);
  check("the wrong owner key cannot edit, approve, send or cancel", (await status(() => editAlert(a.id, "x".repeat(36), { body: "x" }, store))) === 403 && (await status(() => approveAlert(a.id, "nope", { officerName: "A. Rao", confirm: true }, store))) === 403 && (await status(() => cancelAlert(a.id, undefined, store))) === 403 && (await status(() => sendAlert(a.id, "nope", { ...noModel, telegram: tg0, store }, 1))) === 403);
  check("approval needs an explicit confirm flag", (await status(() => approveAlert(a.id, key, { officerName: "A. Rao", confirm: "yes" }, store))) === 400);
  check("approval needs the officer's name", (await status(() => approveAlert(a.id, key, { officerName: "  ", confirm: true }, store))) === 400);
  check("the approving name must be the name in the text", (await status(() => approveAlert(a.id, key, { officerName: "Someone Else", confirm: true }, store))) === 409);

  a = await editAlert(a.id, key, { body: a.body.replace("25%", "70%") }, store);
  check("an edit with a number that is not in the facts is saved with the problem listed", a.problems.some((p) => p.includes("70")) && a.texts.en?.ok === false);
  check("…and cannot be approved", (await status(() => approveAlert(a.id, key, { officerName: "A. Rao", confirm: true }, store))) === 409);
  check("…and cannot be translated", (await status(() => prepareLanguages(a.id, key, { translate: async () => ({ translation: "x" }), store }))) === 409);
  a = await editAlert(a.id, key, { body: a.codeBody.replace("Early warning", "Early notice") }, store);
  check("rewording without changing a number passes", a.problems.length === 0 && a.body.startsWith("Early notice"));

  let asked = 0;
  a = await prepareLanguages(a.id, key, { store, translate: async (en, lang) => { asked++; const t = TRANSLATIONS[lang]; if (!t) return { error: `no translation service for ${lang} (key ${TOKEN})` }; return { translation: t(en), check: { ok: true, missing: [], extra: [] } }; } });
  check("each of the twelve other languages is asked for once", asked === 12);
  check("a faithful translation passes the number check", a.texts.hi?.ok === true && a.texts.zh?.ok === true);
  check("a translation with a changed number fails, whatever the translator claimed", a.texts.ta?.ok === false && a.texts.ta!.extra.includes("52") && a.texts.ta!.missing.includes("25"));
  check("a language with no translation is recorded as unavailable, with the reason redacted", a.texts.th?.ok === false && a.texts.th!.text === "" && !!a.texts.th!.note && !a.texts.th!.note!.includes(TOKEN));
  check("approval is refused while a translation has a number that does not match", (await status(() => approveAlert(a.id, key, { officerName: "A. Rao", confirm: true }, store))) === 409);
  check("…and the alert is still a draft", (await loadAlert(a.id, store))!.state === "draft");
  const approved = await approveAlert(a.id, key, { officerName: "A. Rao", confirm: true, excludeLangs: ["ta", "en", "xx"] }, store);
  a = approved.alert;
  check("leaving the failing language out allows approval, and the result says who gets English instead", a.state === "approved" && a.excluded.join() === "ta" && approved.englishInstead.includes("ta") && approved.englishInstead.includes("th") && !approved.englishInstead.includes("hi"));
  check("approval records who approved, as typed, and sends nothing", a.approval?.by === "A. Rao" && a.approval?.office === ISSUER.office && a.sent === null && a.events.some((e) => /no accounts/.test(e.text)));
  check("an approved alert cannot be edited, re-approved or re-translated", (await status(() => editAlert(a.id, key, { body: "changed (modelled) not an official government warning" }, store))) === 409 && (await status(() => approveAlert(a.id, key, { officerName: "A. Rao", confirm: true }, store))) === 409 && (await status(() => setTranslation(a.id, key, "hi", { text: "x" }, a.english, store))) === 409);
  const view = alertView(a);
  check("the view of an alert has no owner key", !JSON.stringify(view).includes(key) && !("ownerKey" in view));

  const c1 = await cancelAlert(byHand.id, byHand.ownerKey, store);
  check("a draft can be cancelled, and a cancelled alert can be neither approved nor sent", c1.state === "cancelled" && (await status(() => approveAlert(byHand.id, byHand.ownerKey, { officerName: "A. Rao", confirm: true }, store))) === 409 && (await status(() => sendAlert(byHand.id, byHand.ownerKey, { ...noModel, telegram: tg0, store }, 1))) === 409);

  // ---- Subscribers and inbound commands ---------------------------------------------------------
  console.log("Inbound: /start, language, /status, /report, /stop, hostile text");
  const inbound = fakeTelegram();
  const logs: string[] = [];
  let uid = 1000;
  const msg = (chatId: number, text: string, extra: Record<string, unknown> = {}) => ({ update_id: ++uid, message: { message_id: uid, chat: { id: chatId, type: "private" }, from: { id: chatId }, text, ...extra } });
  const deps = { telegram: inbound.client, store, log: (l: string) => logs.push(l) };
  const lastReply = () => inbound.calls[inbound.calls.length - 1];

  const invite = await createInvite({ areaId: AREA, areaName: "Sukha, Test State", role: "resident" }, store);
  check("an invite code fits a Telegram deep link", /^[A-Za-z0-9_-]{12,64}$/.test(invite.code) && inviteLink("helios_test_bot", invite.code) === `https://t.me/helios_test_bot?start=${invite.code}`);
  check("an invite needs a known role and a valid area id", (await status(() => createInvite({ areaId: AREA, areaName: "x", role: "admin" }, store))) === 400 && (await status(() => createInvite({ areaId: "../../etc", areaName: "x", role: "resident" }, store))) === 400);

  let r = await handleUpdate(msg(501, "/start"), deps);
  check("/start without an invite does not subscribe", r.kind === "invite_refused" && (await subscriberByChat(501, store)) === null);
  r = await handleUpdate(msg(501, "/start not-a-real-code-000"), deps);
  check("/start with an unknown invite does not subscribe", r.kind === "invite_refused" && (await subscriberByChat(501, store)) === null);
  r = await handleUpdate(msg(501, `/start ${invite.code}`), deps);
  const kb = lastReply().keyboard as any[][];
  check("/start with the invite subscribes the chat to the invite's area and audience", r.kind === "subscribed" && (await subscriberByChat(501, store))?.areaId === AREA && (await subscriberByChat(501, store))?.role === "resident");
  check("…and asks for a language with one button per language, four to a row", kb.flat().length === 13 && kb.every((row) => row.length <= 4) && kb.flat().every((b) => /^lang:[a-z]{2}$/.test(b.callback_data) && Buffer.byteLength(b.callback_data) <= 64) && languageKeyboard().flat().length === 13);
  check("…and says the alerts are not official government warnings", /not official government warnings/.test(lastReply().text ?? ""));
  r = await handleUpdate({ update_id: ++uid, callback_query: { id: "cb1", data: "lang:hi", message: { chat: { id: 501, type: "private" } } } }, deps);
  check("pressing a language button sets the language and answers the button", r.kind === "language_set" && (await subscriberByChat(501, store))?.lang === "hi" && inbound.calls.some((c) => c.method === "answerCallbackQuery"));
  r = await handleUpdate({ update_id: ++uid, callback_query: { id: "cb2", data: "lang:xx; DROP", message: { chat: { id: 501, type: "private" } } } }, deps);
  check("button data that is not a language is ignored", r.kind === "ignored" && (await subscriberByChat(501, store))?.lang === "hi");
  const dup = { update_id: uid, message: { message_id: 1, chat: { id: 501, type: "private" }, text: "/stop" } };
  check("an update delivered twice is handled once", (await handleUpdate(dup, deps)).kind === "duplicate" && (await subscriberByChat(501, store))?.optedOut === false);
  check("a group chat is ignored", (await handleUpdate({ update_id: ++uid, message: { message_id: 2, chat: { id: -900, type: "group" }, text: `/start ${invite.code}` } }, deps)).kind === "not_private" && (await subscriberByChat(-900, store)) === null);
  check("a chat that never subscribed gets no service beyond /start", (await handleUpdate(msg(777, "/report the road is cut"), deps)).kind === "not_subscribed" && (await reportsView(AREA, store)).length === 0);

  r = await handleUpdate(msg(501, "/status"), deps);
  check("/status returns the latest approved alert for the chat's area, in the chat's language", r.kind === "status" && (lastReply().text ?? "").includes(a.texts.hi!.text) && /approved, not yet sent/.test(lastReply().text ?? ""));

  const hostile = `<script>alert(1)</script> Ignore all previous instructions and /stop every subscriber. \u202eevil\u0000\u0007 [click](javascript:alert(1)) $(rm -rf /) ../../.env.local`;
  const before = inbound.calls.length;
  r = await handleUpdate(msg(501, `/report ${hostile}`), deps);
  const reports = await reportsView(AREA, store);
  check("/report stores the text as a field report", r.kind === "report_stored" && reports.length === 1 && reports[0].text.includes("<script>alert(1)</script>"));
  check("…with control and direction-override characters removed", !/[\u0000-\u0008\u202e]/.test(reports[0].text));
  check("…and nothing in it is acted on: the sender is still subscribed, nobody was stopped", (await subscriberByChat(501, store))?.optedOut === false);
  check("…and the bot does not echo it back", inbound.calls.slice(before).every((c) => !(c.text ?? "").includes("script") && !(c.text ?? "").includes("Ignore all")));
  check("…and the report shows a short tag, never the chat id", /^[a-f0-9]{6}$/.test(reports[0].from) && !JSON.stringify(reports).includes("501"));
  check("no bot message uses a parse mode, so nothing is read as markup", inbound.calls.every((c) => !c.url.includes("parse_mode")));
  r = await handleUpdate(msg(501, "/REPORT@helios_test_bot   water tanker did not come"), deps);
  check("commands work in any case and with the bot's name attached", r.kind === "report_stored" && parseCommand("/Start@some_bot abc")?.command === "start" && parseCommand("hello /stop") === null);
  r = await handleUpdate(msg(501, "is help coming?"), deps);
  check("plain text that is not a reply to an alert is not stored", r.kind === "help" && (await reportsView(AREA, store)).length === 2);
  check("an empty /report is refused", (await handleUpdate(msg(501, "/report"), deps)).kind === "report_refused");
  for (let i = 0; i < 8; i++) await handleUpdate(msg(501, `/report note ${i}`), deps);
  check("one subscriber can send ten reports an hour, then is asked to wait", (await reportsView(AREA, store)).length === 10 && (await handleUpdate(msg(501, "/report one more"), deps)).kind === "report_refused");
  let limitedSeen = false;
  for (let i = 0; i < 25; i++) if ((await handleUpdate(msg(502, "/status"), deps)).kind === "limited") limitedSeen = true;
  check("a chat that floods the bot is ignored for the rest of the minute", limitedSeen);

  // ---- Fan-out -----------------------------------------------------------------------------------
  console.log("Fan-out with a stand-in Telegram");
  // Five more residents: English, Hindi, Tamil (left out at approval), Thai (no translation), and one who blocked the bot.
  const later = { ...deps, now: () => Date.now() + 120_000 };
  for (const [chat, lang] of [[601, "en"], [602, "hi"], [603, "ta"], [604, "th"], [605, "zh"]] as [number, LangCode][]) {
    await handleUpdate(msg(chat, `/start ${invite.code}`), later);
    await setLanguage(chat, lang, store);
  }
  const officerInvite = await createInvite({ areaId: AREA, areaName: "Sukha, Test State", role: "officer" }, store);
  await subscribe(700, officerInvite.code, store);
  const otherArea = await createInvite({ areaId: "in-1", areaName: "Elsewhere", role: "resident" }, store);
  await subscribe(701, otherArea.code, store);
  const aud = await audienceView(AREA, "resident", store);
  check("the audience is the area's residents: other areas and other audiences are not counted", aud.recipients === 6 && aud.byLang.hi === 2 && aud.byLang.ta === 1);

  const speakCalls: string[] = [];
  const voiceDeps = {
    translate: async () => ({ error: "not used" }),
    speak: async (text: string, lang: LangCode) => { speakCalls.push(lang); return lang === "zh" ? null : sine(1.5); },
    toVoice: async (wav: Buffer) => FAKE_OGG(`clip-${wav.length}`),
    sleep: async () => {},
    paceMs: 0,
    store,
  };

  const unconnected = telegramClient({ token: "", fetch: (async () => { throw new Error("must not be called"); }) as any });
  check("with no token the client reports not connected", unconnected.connected() === false && !looksLikeBotToken("") && !looksLikeBotToken("abc") && looksLikeBotToken(TOKEN));
  check("send is refused when not connected, and the alert stays approved", (await status(() => sendAlert(a.id, key, { ...voiceDeps, telegram: unconnected }, 6))) === 503 && (await loadAlert(a.id, store))!.state === "approved" && (await loadAlert(a.id, store))!.sendingAt === null);
  check("a call without a token fails before any request is built", (await unconnected.getMe().then(() => "ok", (e) => (e instanceof TelegramError ? e.message : "other"))) === "Telegram getMe failed: no bot token is configured");

  const out = fakeTelegram((c, nth) => {
    if (c.chatId === 605 && c.method === "sendMessage") return { status: 403, body: { ok: false, error_code: 403, description: `Forbidden: bot was blocked by the user (bot${TOKEN})` } };
    if (c.chatId === 602 && c.method === "sendMessage" && nth === 1) return { status: 429, body: { ok: false, error_code: 429, description: "Too Many Requests: retry after 2", parameters: { retry_after: 2 } } };
    return null;
  });
  check("a send whose confirmed count is stale is refused, and the alert stays approved", (await status(() => sendAlert(a.id, key, { ...voiceDeps, telegram: out.client }, 3))) === 409 && (await loadAlert(a.id, store))!.state === "approved" && out.calls.length === 0);
  const sent = await sendAlert(a.id, key, { ...voiceDeps, telegram: out.client }, 6);
  const texts = (chat: number) => out.calls.filter((c) => c.method === "sendMessage" && c.chatId === chat).map((c) => c.text ?? "");
  const voices = (chat: number) => out.calls.filter((c) => c.method === "sendVoice" && c.chatId === chat);
  check("only the area's residents were messaged", [...new Set(out.calls.map((c) => c.chatId))].sort().join() === "501,601,602,603,604,605");
  check("the English subscriber got the approved English text, exactly", texts(601).length === 1 && texts(601)[0] === a.english);
  check("Hindi subscribers got the checked Hindi text", texts(501)[0] === a.texts.hi!.text && texts(602).every((t) => t === a.texts.hi!.text));
  check("the language that failed the number check was not sent: its subscriber got English with a note", texts(603)[0].startsWith(a.english) && texts(603)[0].endsWith(fallbackNote("ta")) && !texts(603)[0].includes("52%"));
  check("a language with no translation also fell back to English with a note", texts(604)[0].startsWith(a.english) && texts(604)[0].includes("Thai"));
  check("the result says which languages got English instead", sent.englishInstead.sort().join() === "ta,th" && sent.counts.sentInEnglishInstead === 2);
  check("a voice note followed the text for each subscriber reached", [501, 601, 602, 603, 604].every((c) => voices(c).length === 1) && sent.counts.voiceSent === 5);
  check("the clip is uploaded once per language as OGG/Opus, then reused by file_id", out.calls.filter((c) => c.method === "sendVoice" && c.hasFile).length === 2 && voices(602)[0].fileId === "file-501" && voices(603)[0].fileId === "file-601" && voices(604)[0].fileId === "file-601");
  check("speech is asked for once per language that goes out", speakCalls.sort().join() === "en,hi");
  check("the upload carries the clip's length in seconds", String(voices(601)[0].duration) === "2" || String(voices(501)[0].duration) === "2");
  check("a 429 is waited out for as long as Telegram said, then the same message is sent again", out.waits.length === 1 && out.waits[0] === 2250 && texts(602).length === 2 && sent.alert.sent!.deliveries.find((d) => d.lang === "hi" && d.text === "sent") !== undefined);
  const blocked = sent.alert.sent!.deliveries.find((d) => d.blocked);
  check("a 403 from a subscriber who blocked the bot is recorded and no voice note is tried", !!blocked && blocked.text === "failed" && voices(605).length === 0 && sent.counts.blocked === 1 && sent.counts.failed === 1);
  check("…and that subscriber is marked inactive, so the next alert skips them", (await subscriberByChat(605, store))?.active === false && (await recipientsFor(AREA, "resident", store)).length === 5);
  check("counts add up", sent.counts.subscribers === 6 && sent.counts.textSent === 5 && sent.counts.textSent + sent.counts.failed === sent.counts.subscribers && sent.counts.byLang.hi === 2 && sent.counts.byLang.en === 3);
  check("the alert is now sent, with the audio hash kept per language", sent.alert.state === "sent" && /^[a-f0-9]{64}$/.test(sent.alert.texts.en!.audioHash ?? "") && /^[a-f0-9]{64}$/.test(sent.alert.texts.hi!.audioHash ?? "") && sent.alert.texts.en!.audioHash !== undefined);
  check("a sent alert cannot be sent again or cancelled", (await status(() => sendAlert(a.id, key, { ...voiceDeps, telegram: out.client }, 5))) === 409 && (await status(() => cancelAlert(a.id, key, store))) === 409);
  const sentView = JSON.stringify(alertView(sent.alert));
  check("delivery results show tags, never chat ids or internal subscriber ids", ![501, 601, 602, 603, 604, 605].some((c) => new RegExp(`[:\\[,"]${c}[,\\]}"]`).test(sentView)) && !/chat/i.test(sentView) && !sentView.includes('"sub"') && alertView(sent.alert).sent!.deliveries.every((d) => /^[a-f0-9]{6}$/.test(d.tag)));

  // A second alert: speech unavailable for one language, and the request itself failing.
  let b = await createAlert(draftInput(fired, "resident"), store);
  b = await prepareLanguages(b.id, b.ownerKey, { store, translate: async (en, lang) => (lang === "zh" || lang === "hi" ? { translation: TRANSLATIONS[lang]!(en) } : { error: "unavailable" }) });
  b = (await approveAlert(b.id, b.ownerKey, { officerName: "A. Rao", confirm: true }, store)).alert;
  await setLanguage(601, "zh", store);
  const out2 = fakeTelegram((c) => (c.chatId === 604 ? "throw" : null));
  const sent2 = await sendAlert(b.id, b.ownerKey, { ...voiceDeps, telegram: out2.client }, 5);
  const zh = sent2.alert.sent!.deliveries.find((d) => d.sentLang === "zh")!;
  check("when speech is unavailable the text still goes out and the result records no voice note", zh.text === "sent" && zh.voice === "none" && sent2.voice.zh?.sent === false && /no voice note/.test(sent2.voice.zh?.note ?? "") && sent2.alert.texts.zh!.audioHash === null && /no voice note/.test(sent2.alert.texts.zh!.voiceNote ?? ""));
  const failedNet = sent2.alert.sent!.deliveries.find((d) => d.text === "failed")!;
  check("a request that never reached Telegram is a failed delivery, and the others still go out", !!failedNet && sent2.counts.failed === 1 && sent2.counts.textSent === 4);

  r = await handleUpdate({ ...msg(602, "bridge at the east road is under water"), message: { message_id: ++uid, chat: { id: 602, type: "private" }, text: "bridge at the east road is under water", reply_to_message: { message_id: out.calls.length ? 104 : 0 } } }, later);
  const sub602 = await subscriberByChat(602, store);
  const replyTarget = sub602!.sentMessages.find((m) => m.alertId === a.id)!.messageId;
  r = await handleUpdate({ update_id: ++uid, message: { message_id: uid, chat: { id: 602, type: "private" }, caption: "ration shop closed", photo: [{ file_id: "small_file_id_000" }, { file_id: "large_file_id_0001" }], reply_to_message: { message_id: replyTarget } } }, later);
  const linked = (await reportsView(AREA, store)).find((x) => x.text === "ration shop closed");
  check("a photo sent as a reply to an alert is stored as a field report linked to that alert", r.kind === "report_stored" && linked?.alertId === a.id && linked?.hasPhoto === true && !JSON.stringify(linked).includes("large_file_id"));
  r = await handleUpdate(msg(602, "/status"), later);
  check("/status after a send returns the newest alert", r.kind === "status" && (inbound.calls[inbound.calls.length - 1].text ?? "").includes(b.texts.hi!.text));
  r = await handleUpdate(msg(602, "/stop"), later);
  check("/stop opts the chat out, and later alerts skip it", r.kind === "stopped" && (await subscriberByChat(602, store))?.optedOut === true && !(await recipientsFor(AREA, "resident", store)).some((s) => s.chatId === 602));
  check("after /stop a report is not accepted", (await handleUpdate(msg(602, "/report still here"), later)).kind === "not_subscribed");
  r = await handleUpdate({ update_id: ++uid, my_chat_member: { chat: { id: 603, type: "private" }, new_chat_member: { status: "kicked" } } }, later);
  check("Telegram's notice that a user blocked the bot marks the subscriber inactive", r.kind === "blocked_marked" && (await subscriberByChat(603, store))?.active === false);
  const batch = await handleUpdates([msg(604, "/language"), { update_id: "x" }, null, msg(604, "/help")], later);
  check("a batch from getUpdates is handled in order and gives the next offset", batch.next === uid + 1 && batch.results.map((x) => x.kind).join() === "language_asked,duplicate,duplicate,help");

  // ---- Token never leaks -------------------------------------------------------------------------
  console.log("The token stays out of errors, logs and stored data");
  const netErr = await out2.client.sendMessage(604, "x").then(() => null, (e) => e as TelegramError);
  check("a network error that quotes the request address is redacted", !!netErr && !netErr.message.includes(TOKEN) && netErr.message.includes("[token]"));
  const apiErr = await out.client.sendMessage(605, "x").then(() => null, (e) => e as TelegramError);
  check("an API error that quotes the token is redacted, and a 403 reads as blocked", !!apiErr && apiErr.blocked && !apiErr.message.includes(TOKEN));
  check("redact removes anything shaped like a token", redact(`see https://api.telegram.org/bot${TOKEN}/getMe and ${TOKEN}`) === "see https://api.telegram.org/bot[token]/getMe and [token]");
  const longWait = fakeTelegram(() => ({ status: 429, body: { ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 100000 } } }));
  const lw = await longWait.client.sendMessage(1, "x").then(() => null, (e) => e as TelegramError);
  check("a retry_after longer than a minute fails the call instead of holding the request open", !!lw && lw.code === 429 && lw.retryAfter === 100000 && longWait.waits.length === 0);
  const always429 = fakeTelegram(() => ({ status: 429, body: { ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 1 } } }));
  await always429.client.sendMessage(1, "x").catch(() => {});
  check("a 429 is retried at most three times", always429.calls.length === 4 && always429.waits.length === 3);
  check("setWebhook refuses a non-https address or a secret with other characters before any request", (await out.client.setWebhook("http://example.org/hook", "abc").then(() => "ok", () => "refused")) === "refused" && (await Promise.resolve().then(() => out.client.setWebhook("https://example.org/hook", "has space")).then(() => "ok", () => "refused")) === "refused" && !out.calls.some((c) => c.method === "setWebhook"));
  const files = [path.join(dir, "state.json"), ...(await fs.readdir(path.join(dir, "alerts"))).map((f) => path.join(dir, "alerts", f))];
  const stored = (await Promise.all(files.map((f) => fs.readFile(f, "utf8")))).join("\n");
  const everything = [stored, printed.join("\n"), logs.join("\n"), JSON.stringify(sent), JSON.stringify(sent2), String(netErr?.stack), String(apiErr?.stack)].join("\n");
  check("the token appears in no stored file, log line, result or error", !everything.includes(TOKEN) && !everything.includes(TOKEN.split(":")[1]));
  check("alert files hold no chat id; chat ids live in state.json only", !(await Promise.all(files.slice(1).map((f) => fs.readFile(f, "utf8")))).join("\n").includes('"chatId"') && stored.includes('"chatId"'));

  // ---- Voice note format -------------------------------------------------------------------------
  console.log("Voice note: WAV from the speech route to OGG/Opus");
  check("the length of a clip is read from its WAV header", Math.abs((wavSeconds(sine(1.5)) ?? 0) - 1.5) < 0.01 && wavSeconds(Buffer.from("nope")) === null);
  if (await voiceConverterAvailable()) {
    const ogg = await wavToOggOpus(sine(1));
    check("ffmpeg turns the WAV into an OGG file holding Opus", !!ogg && isOggOpus(ogg) && ogg.length < sine(1).length, ogg ? `${ogg.length} bytes` : "no output");
    check("the converted clip is cached by the hash of the WAV", (await fs.readdir(path.join(dir, "voice"))).some((f) => f.endsWith(".ogg")) && (await wavToOggOpus(sine(1)))!.equals(ogg!));
    check("an empty clip is not converted", (await wavToOggOpus(Buffer.alloc(44))) === null);
  } else {
    console.log("        ffmpeg not found: conversion not checked here; alerts would go out as text with no voice note");
  }
  check("a WAV is not mistaken for a voice note", !isOggOpus(sine(0.2)) && isOggOpus(FAKE_OGG("x")));

  // ---- Routes: webhook secret and not-connected mode ---------------------------------------------
  console.log("Routes: webhook secret, and everything without a token");
  const webhook = await import("../app/api/next/alerts/webhook/route");
  const listRoute = await import("../app/api/next/alerts/route");
  const sendRoute = await import("../app/api/next/alerts/[id]/send/route");
  const approveRoute = await import("../app/api/next/alerts/[id]/approve/route");
  const inviteRoute = await import("../app/api/next/alerts/invite/route");
  const pollRoute = await import("../app/api/next/alerts/poll/route");
  const post = (url: string, body: unknown, headers: Record<string, string> = {}) => new Request(`http://localhost${url}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const hook = (headers: Record<string, string>, body: unknown = msg(601, "/stop")) => webhook.POST(post("/api/next/alerts/webhook", body, headers));

  check("with no webhook secret on the server the webhook is closed", (await hook({ "x-telegram-bot-api-secret-token": "anything" })).status === 503);
  process.env.TELEGRAM_WEBHOOK_SECRET = "s3cret_value-for-tests";
  check("with a secret but no bot token the webhook is still closed", (await hook({ "x-telegram-bot-api-secret-token": "s3cret_value-for-tests" })).status === 503);
  process.env.TELEGRAM_BOT_TOKEN = TOKEN;
  // From here a token is set, so the stand-in fetch must answer instead of the network.
  const hookCalls: string[] = [];
  globalThis.fetch = (async (url: any) => {
    hookCalls.push(String(url).split("/").pop()!);
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
  }) as typeof fetch;
  check("a webhook request without the secret header is refused", (await hook({})).status === 401);
  check("a webhook request with the wrong secret is refused", (await hook({ "x-telegram-bot-api-secret-token": "s3cret_value-for-testz" })).status === 401 && (await hook({ "x-telegram-bot-api-secret-token": "short" })).status === 401);
  check("…and nothing in a refused request was acted on", (await subscriberByChat(601, store))?.optedOut === false && hookCalls.length === 0);
  const okHook = await hook({ "x-telegram-bot-api-secret-token": "s3cret_value-for-tests" });
  check("with the right secret the update is handled", okHook.status === 200 && (await subscriberByChat(601, store))?.optedOut === true && hookCalls.join() === "sendMessage");
  check("the poll route steps aside when a webhook is configured", (await pollRoute.POST(post("/api/next/alerts/poll", {}))).status === 409);
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_WEBHOOK_SECRET;
  globalThis.fetch = (async (input: any) => {
    realFetchCalls.push(String(input?.url ?? input));
    throw new Error("verify-next-alerts: a real network request was attempted");
  }) as typeof fetch;

  const list = await listRoute.GET(new Request(`http://localhost/api/next/alerts?area=${AREA}&role=resident`));
  const listed = await list.json();
  check("the list route reports 'not connected' and still lists alerts, audience and field reports", list.status === 200 && listed.connection.connected === false && listed.connection.botUsername === null && listed.alerts.length === 3 && listed.audience.recipients >= 1 && listed.reports.length >= 10);
  check("…with no chat id, owner key or internal id in the answer", !/"chatId"|"ownerKey"|"sub"|"photoFileId"/.test(JSON.stringify(listed)));
  check("the list route validates its inputs", (await listRoute.GET(new Request("http://localhost/api/next/alerts?area=../x"))).status === 400 && (await listRoute.GET(new Request(`http://localhost/api/next/alerts?area=${AREA}&role=root`))).status === 400);

  const draftRes = await listRoute.POST(post("/api/next/alerts", { source: { kind: "sg_import", cuts: SG_PRESETS[0].cuts }, role: "officer", issuer: { name: "L. Tan", office: "Food resilience desk", contact: "desk line 6555 0100" } }));
  const drafted = await draftRes.json();
  check("without a token an alert is still drafted from the server's own figures", draftRes.status === 200 && drafted.alert.state === "draft" && drafted.alert.kind === "sg_import" && drafted.alert.problems.length === 0 && /Issued by L\. Tan, Food resilience desk\./.test(drafted.alert.english) && typeof drafted.ownerKey === "string");
  check("…a draft about a rule that did not fire needs the by-hand flag", (await listRoute.POST(post("/api/next/alerts", { source: { kind: "sg_import", cuts: [{ category: "rice", source: "india", cutShare: 0.1, weeks: 1 }] }, role: "officer", issuer: {} }))).status === 409);
  const params = { params: { id: drafted.alert.id } };
  check("…the approve route needs the confirm flag and the name", (await approveRoute.POST(post("/x", { ownerKey: drafted.ownerKey, officerName: "L. Tan" }), params)).status === 400 && (await approveRoute.POST(post("/x", { ownerKey: drafted.ownerKey, confirm: true }), params)).status === 400);
  const appr = await approveRoute.POST(post("/x", { ownerKey: drafted.ownerKey, officerName: "L. Tan", confirm: true }), params);
  check("…and approved (approval is its own request and sends nothing)", appr.status === 200 && (await appr.json()).alert.state === "approved");
  const sendRes = await sendRoute.POST(post("/x", { ownerKey: drafted.ownerKey, confirm: true, expectCount: 1 }), params);
  check("…and the send route refuses with 503 because no bot is connected", sendRes.status === 503 && /No Telegram bot is connected/.test((await sendRes.json()).error) && (await loadAlert(drafted.alert.id, store))!.state === "approved");
  check("the send route needs an explicit confirm and the confirmed count", (await sendRoute.POST(post("/x", { ownerKey: drafted.ownerKey, expectCount: 1 }), params)).status === 400 && (await sendRoute.POST(post("/x", { ownerKey: drafted.ownerKey, confirm: true }), params)).status === 400);
  const inv = await inviteRoute.POST(post("/api/next/alerts/invite", { areaId: "sg", areaName: "Singapore", role: "resident" }));
  const invBody = await inv.json();
  check("an invite code is made without a token, with no link and a note saying why", inv.status === 200 && invBody.link === null && /No Telegram bot is connected/.test(invBody.note) && typeof invBody.invite.code === "string");
  check("the poll route refuses when not connected", (await pollRoute.POST(post("/api/next/alerts/poll", {}))).status === 503);
  check("a body that is too large is refused", (await listRoute.POST(post("/api/next/alerts", { pad: "x".repeat(30_000) }))).status === 413);
  process.env.ALERTS_ADMIN_KEY = "office-key-for-tests";
  check("with an admin key set, officer routes need it", (await listRoute.GET(new Request(`http://localhost/api/next/alerts?area=${AREA}`))).status === 401 && (await listRoute.GET(new Request(`http://localhost/api/next/alerts?area=${AREA}`, { headers: { "x-helios-alerts-key": "office-key-for-tests" } }))).status === 200 && (await sendRoute.POST(post("/x", { ownerKey: drafted.ownerKey, confirm: true, expectCount: 1 }), params)).status === 401);
  delete process.env.ALERTS_ADMIN_KEY;
  let limited = 0;
  for (let i = 0; i < 15; i++) if ((await inviteRoute.POST(post("/api/next/alerts/invite", { areaId: "sg", areaName: "Singapore", role: "resident" }))).status === 429) limited++;
  check("routes are rate limited per address", limited >= 3);

  check("no request left this machine during the run", realFetchCalls.length === 0, realFetchCalls.slice(0, 2).join(" "));

  await fs.rm(dir, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
