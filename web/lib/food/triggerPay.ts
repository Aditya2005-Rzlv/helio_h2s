// Pay-on-trigger: the server side. Arms a trigger rule with a PayPal hold. When the rule fires in a
// replayed year the trigger waits for a person: only an explicit approval captures the hold and pays
// the payee. A refusal is recorded and leaves the hold where it is.
//
// SANDBOX ONLY. Every PayPal call goes through payApi() in lib/next/pay/paypal.ts, which refuses any
// environment other than the PayPal sandbox and falls back to a simulated client without credentials.
//
// Rules that hold everywhere in this file:
//   • Whether a rule fired is decided here, by re-running the replay on the server's own data. The
//     caller supplies a year, never a verdict.
//   • Every PayPal write has a deterministic request id and is followed by a read-back; only the
//     read-back changes the record. A retry of any step is therefore safe.
//   • Acting on a record needs its owner key.
//   • A rule firing never moves money by itself. fireTrigger() only records the evidence and moves
//     the record to "awaiting_approval". approveTrigger() is the one place that captures the hold or
//     sends a payout, and it refuses unless a fired rule is waiting.
//   • Each approval and refusal is written to the record with the role the person gave and the
//     time. The role is what the person said; identity is not checked here. The owner key is.
//
// The amount held is a small fixed test amount in US cents. It stands in for the programme budget;
// it is not the modelled cost of the payment, which is in rupees and far larger.
//
// Storage is the shared record store (Firestore when configured), else one JSON file per record
// under .data/food-triggers (or FOOD_TRIGGER_DATA_DIR). The file store is
// right for a single server and for development.

import path from "path";
import { randomBytes, timingSafeEqual } from "crypto";
import districtsJson from "@/data/food/districts.json";
import backtestJson from "@/data/food/backtest.json";
import type { BacktestYear, FoodDistrict } from "@/lib/food/types";
import { districtSeries, normaliseRule, replayTrigger, type TriggerOutcome, type TriggerRule, type TriggerSeriesRow, type TriggerYear } from "@/lib/food/triggers";
import { authFrom, payApi, PayPalError, toCents } from "@/lib/next/pay/paypal";
import { recordStore, StoreConflict } from "@/lib/next/pay/store";
import { looksLikeEmail, payoutOutcome, usd } from "@/lib/next/pay/rules";
import { APPROVER_ROLES, APPROVER_ROLE_LABEL, isApproverRole, type ApproverRole } from "@/lib/food/triggerApproval";

export type TriggerPayState = "armed" | "awaiting_approval" | "declined" | "released" | "paid" | "payout_failed" | "voided";
export const TRIGGER_STATE_WORDS: Record<TriggerPayState, string> = {
  armed: "Armed: money is held, nothing has been paid",
  awaiting_approval: "Waiting for approval: the rule fired, the money is still held, nothing has been paid",
  declined: "Declined: the payout was refused, the money is still held, nothing has been paid",
  released: "Released: the hold was captured and the payout is on its way",
  paid: "Paid: PayPal confirmed the payout",
  payout_failed: "Payout failed: the hold was captured but the payee was not paid",
  voided: "Cancelled: the hold was released, nothing was paid",
};

export const TRIGGER_AMOUNT = { defaultCents: 500, minCents: 100, maxCents: 2000 } as const;
export const AMOUNT_NOTE = "A fixed PayPal test amount in US cents (assumed). It stands in for the programme budget and is not the modelled cost of the payment.";

export interface TriggerReplayLog {
  at: string;
  year: number;
  fired: boolean;
  outcome: TriggerOutcome;
  /** True when this replay captured the hold or sent a payout. */
  movedMoney: boolean;
}

// Roles that may approve or refuse a payout. Self-declared: recorded, not verified.
export { APPROVER_ROLES, APPROVER_ROLE_LABEL, isApproverRole, type ApproverRole };

/** What the approver is shown: the year replayed, the forecast, the threshold and the replay result. */
export interface TriggerEvidence {
  /** When the rule fired in the replay. */
  at: string;
  year: number;
  /** The forecast figure compared with the threshold (%), and which figure it was. */
  forecastPct: number;
  comparedWith: "likely" | "low";
  /** The likely forecast and its range that year (%). */
  pred: number | null;
  lo: number | null;
  hi: number | null;
  thresholdPct: number;
  /** What happened that year (%), and what counts as a real loss. */
  actualPct: number;
  lossPct: number;
  /** The replay result: a loss followed ("hit") or it did not ("false_alarm"). */
  outcome: TriggerOutcome;
}

/** One human decision on a fired rule. */
export interface TriggerDecisionLog {
  at: string;
  action: "approved" | "declined";
  role: ApproverRole;
  /** Roles are given by the person acting and are not checked. */
  roleBasis: "self-declared";
  year: number;
  /** The refusal reason, when one was given. */
  reason?: string;
}

export interface TriggerRecord {
  id: string;
  ownerKey: string;
  createdAt: string;
  lgd: number;
  districtName: string;
  rule: TriggerRule;
  amountCents: number;
  currency: "USD";
  amountBasis: "assumed";
  amountNote: string;
  payeeEmail: string;
  state: TriggerPayState;
  /** "sandbox": PayPal's sandbox. "simulated": no PayPal call was made at all. */
  mode: "sandbox" | "simulated";
  /** The replayed year whose forecast released the money. Set when the hold is captured, never before. */
  firedYear: number | null;
  /** The fired rule waiting for a decision. Null when nothing is waiting. */
  pending: TriggerEvidence | null;
  /** Every approval and refusal, oldest first. */
  decisions: TriggerDecisionLog[];
  /** Why the hold could not be placed, when it could not. */
  fundingError: string | null;
  paypal: {
    orderId?: string;
    authorizationId?: string;
    authorizationStatus?: string;
    heldCents?: number;
    holdExpires?: string;
    captureId?: string;
    captureStatus?: string;
    capturedCents?: number;
    payoutBatchId?: string;
    payoutBatchStatus?: string;
    payoutItemStatus?: string;
    payoutError?: string;
    /** How many payout batches have been tried (a failed batch is never reused). */
    payoutTry?: number;
  };
  replays: TriggerReplayLog[];
  events: { at: string; text: string }[];
}

export class TriggerPayError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

// ---- Data ----------------------------------------------------------------------------------------

const DISTRICTS = districtsJson as unknown as FoodDistrict[];
const BACKTEST = backtestJson as unknown as BacktestYear[];

export function findDistrict(lgd: unknown): FoodDistrict | null {
  const id = Number(lgd);
  return Number.isInteger(id) ? DISTRICTS.find((d) => d.lgd === id) ?? null : null;
}
export const seriesFor = (lgd: number): TriggerSeriesRow[] => districtSeries(BACKTEST, lgd);

// ---- Store ---------------------------------------------------------------------------------------

const ID_RE = /^[a-f0-9]{20,40}$/;
export const isTriggerId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);
const dir = () => process.env.FOOD_TRIGGER_DATA_DIR || path.join(process.cwd(), ".data", "food-triggers");
// Shared store when Firestore is configured, files otherwise (lib/next/pay/store.ts).
const triggers = recordStore<TriggerRecord>("food_triggers", dir);
export const triggerStoreKind = () => triggers.kind();

async function save(t: TriggerRecord) {
  try {
    await triggers.save(t);
  } catch (e) {
    if (e instanceof StoreConflict) throw new TriggerPayError("This trigger was changed by another request. Refresh and try again.", 409);
    throw e;
  }
}

async function load(id: string): Promise<TriggerRecord | null> {
  if (!isTriggerId(id)) return null;
  const t = await triggers.load(id);
  if (!t) return null;
  // Records written before the approval step have neither field.
  if (!Array.isArray(t.decisions)) t.decisions = [];
  if (t.pending === undefined) t.pending = null;
  return t;
}

async function mustLoad(id: string): Promise<TriggerRecord> {
  const t = await load(id);
  if (!t) throw new TriggerPayError("Trigger not found.", 404);
  return t;
}

// One writer per record at a time, so two requests cannot both capture or both pay.
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const next = prev.then(fn);
  const tail: Promise<unknown> = next.catch(() => undefined).then(() => {
    if (locks.get(id) === tail) locks.delete(id);
  });
  locks.set(id, tail);
  return next;
}

const now = () => new Date().toISOString();
const note = (t: TriggerRecord, text: string) => t.events.push({ at: now(), text });

const NEXT: Record<TriggerPayState, TriggerPayState[]> = {
  armed: ["awaiting_approval", "voided"],
  awaiting_approval: ["released", "declined"],
  declined: ["awaiting_approval", "voided"],
  released: ["paid", "payout_failed"],
  payout_failed: ["released", "paid"],
  paid: [],
  voided: [],
};
function move(t: TriggerRecord, to: TriggerPayState, why: string) {
  if (!NEXT[t.state].includes(to)) throw new TriggerPayError(`This trigger is "${t.state}" and cannot become "${to}".`, 409);
  t.state = to;
  note(t, why);
}

function sameKey(a: string, b: unknown): boolean {
  if (typeof b !== "string" || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
function requireOwner(t: TriggerRecord, key: unknown) {
  if (!sameKey(t.ownerKey, key)) throw new TriggerPayError("Only the person who armed this rule can do that.", 403);
}

const ppMessage = (e: unknown) => (e instanceof PayPalError ? `PayPal: ${e.message}` : e instanceof Error ? e.message : String(e));
const asPayError = (e: unknown) => new TriggerPayError(ppMessage(e), e instanceof TriggerPayError ? e.status : 502);

// ---- Arm -----------------------------------------------------------------------------------------

/** Place the hold and read it back. On any failure the record ends "voided" with the reason, and no money stays held. */
async function hold(t: TriggerRecord): Promise<void> {
  const api = payApi();
  let order = await api.createHoldOrder({ amountCents: t.amountCents, customId: `helios-trigger:${t.id}`, description: `HELIOS pay-on-trigger: ${t.districtName}` }, `ft-order-${t.id}`);
  t.paypal.orderId = order.id;
  let auth = authFrom(order);
  if (!auth && ["APPROVED", "CREATED", "SAVED"].includes(order.status)) {
    order = await api.authorizeOrder(order.id, `ft-auth-${t.id}`);
    auth = authFrom(order);
  }
  if (!auth) throw new TriggerPayError(`PayPal order ${order.id} is ${order.status} with no hold.`, 502);
  t.paypal.authorizationId = auth.id;
  const read = await api.getAuthorization(auth.id);
  t.paypal.authorizationStatus = read.status;
  t.paypal.heldCents = toCents(read.amount);
  t.paypal.holdExpires = read.expiration_time;
  if (read.status !== "CREATED") throw new TriggerPayError(`PayPal reports the hold as ${read.status}.`, 502);
  if (t.paypal.heldCents !== t.amountCents || read.amount.currency_code !== "USD") {
    await api.voidAuthorization(read.id, `ft-void-mismatch-${t.id}`);
    t.paypal.authorizationStatus = "VOIDED";
    throw new TriggerPayError(`PayPal held ${read.amount.value} ${read.amount.currency_code}, not ${usd(t.amountCents)}; the hold was released.`, 502);
  }
}

export async function armTrigger(input: { lgd: unknown; rule: unknown; amountCents?: unknown; payeeEmail: unknown }): Promise<TriggerRecord> {
  const district = findDistrict(input.lgd);
  if (!district) throw new TriggerPayError("No such district.", 404);
  if (!looksLikeEmail(input.payeeEmail)) throw new TriggerPayError("Enter the PayPal email that should be paid.");
  const amountCents = input.amountCents === undefined || input.amountCents === null ? TRIGGER_AMOUNT.defaultCents : Number(input.amountCents);
  if (!Number.isInteger(amountCents) || amountCents < TRIGGER_AMOUNT.minCents || amountCents > TRIGGER_AMOUNT.maxCents)
    throw new TriggerPayError(`The test amount must be a whole number of US cents, ${TRIGGER_AMOUNT.minCents} to ${TRIGGER_AMOUNT.maxCents}.`);
  const rule = normaliseRule(input.rule);
  const api = payApi();
  const t: TriggerRecord = {
    id: randomBytes(12).toString("hex"),
    ownerKey: randomBytes(18).toString("hex"),
    createdAt: now(),
    lgd: district.lgd,
    districtName: `${district.name}, ${district.state}`,
    rule,
    amountCents,
    currency: "USD",
    amountBasis: "assumed",
    amountNote: AMOUNT_NOTE,
    payeeEmail: input.payeeEmail.trim(),
    state: "armed",
    mode: api.mode,
    firedYear: null,
    pending: null,
    decisions: [],
    fundingError: null,
    paypal: {},
    replays: [],
    events: [],
  };
  return withLock(t.id, async () => {
    try {
      await hold(t);
      note(t, `Rule armed for ${t.districtName}. PayPal holds ${usd(t.paypal.heldCents ?? 0)} (authorization ${t.paypal.authorizationId}, read back as ${t.paypal.authorizationStatus}).`);
      await save(t);
      return t;
    } catch (e) {
      t.fundingError = ppMessage(e);
      t.state = "voided";
      note(t, `The hold could not be placed: ${t.fundingError} The rule is not armed.`);
      await save(t);
      throw asPayError(e);
    }
  });
}

// ---- Fire ----------------------------------------------------------------------------------------

/** Read the payout back from PayPal; only this moves a record to "paid" or "payout_failed". */
async function settlePayout(t: TriggerRecord): Promise<void> {
  if (!t.paypal.payoutBatchId || (t.state !== "released" && t.state !== "payout_failed")) return;
  const p = await payApi().getPayout(t.paypal.payoutBatchId);
  const item = p.items[0];
  t.paypal.payoutBatchStatus = p.batchStatus;
  t.paypal.payoutItemStatus = item?.transaction_status;
  const outcome = payoutOutcome(item?.transaction_status, p.batchStatus);
  if (outcome === "paid") {
    t.paypal.payoutError = undefined;
    move(t, "paid", `PayPal confirmed the payout of ${usd(t.amountCents)} (batch ${p.batchId}, item ${item?.transaction_status}).`);
  } else if (outcome === "failed") {
    const why = `PayPal did not pay the payee (batch ${p.batchStatus}, item ${item?.transaction_status ?? "none"}${item?.error ? `: ${item.error}` : ""}).`;
    t.paypal.payoutError = why;
    if (t.state !== "payout_failed") move(t, "payout_failed", `${why} The hold was captured; the payout can be tried again.`);
  }
}

export interface FireResult {
  record: TriggerRecord;
  year: TriggerYear;
  /** True when this call captured the hold or sent a payout. A replay never does. */
  movedMoney: boolean;
  message: string;
}

const replayRow = (t: TriggerRecord, y: number): TriggerYear | null => {
  const district = findDistrict(t.lgd);
  if (!district) throw new TriggerPayError("The district for this trigger is no longer in the data.", 409);
  return Number.isInteger(y) ? replayTrigger(district, seriesFor(t.lgd), t.rule).years.find((r) => r.year === y) ?? null : null;
};

/**
 * Replay one year for an armed rule. The replay is re-run here. If the rule fired in that year the
 * record moves to "awaiting_approval" with the evidence; the hold is not touched and nothing is
 * paid. Only approveTrigger() moves money. Calling this again for the same year changes nothing.
 */
export const fireTrigger = (id: string, ownerKey: unknown, year: unknown): Promise<FireResult> =>
  withLock(id, async () => {
    const t = await mustLoad(id);
    requireOwner(t, ownerKey);
    const y = Number(year);
    const row = replayRow(t, y);
    if (!row) throw new TriggerPayError("There is no record for that year in this district.");

    if (t.state === "voided") throw new TriggerPayError("This rule was cancelled; its hold has been released.", 409);
    if (t.firedYear !== null && t.firedYear !== y) throw new TriggerPayError(`This rule already released its money for ${t.firedYear}. Arm a new rule to replay another year.`, 409);
    if (t.state === "paid") return { record: t, year: row, movedMoney: false, message: `Already paid for ${y}. Nothing was sent again.` };
    if (t.state === "released" || t.state === "payout_failed") return { record: t, year: row, movedMoney: false, message: `The payout for ${y} was already approved. Replaying the year again sends nothing.` };
    if (t.state === "awaiting_approval") {
      if (t.pending && t.pending.year !== y) throw new TriggerPayError(`This rule fired for ${t.pending.year} and is waiting for approval. Approve or decline that first.`, 409);
      return { record: t, year: row, movedMoney: false, message: `The rule fired in ${y} and is waiting for approval. No money has moved.` };
    }

    if (!row.fired || row.signal === null) {
      t.replays.push({ at: now(), year: y, fired: false, outcome: row.outcome, movedMoney: false });
      note(t, `Replayed ${y}: the rule did not fire${row.outcome === "no_forecast" ? " (no forecast that year)" : ""}. No money moved; the hold stays in place.`);
      await save(t);
      return { record: t, year: row, movedMoney: false, message: row.outcome === "no_forecast" ? `There was no forecast for ${y}, so the rule could not fire. No money moved.` : `The rule did not fire in ${y}. No money moved.` };
    }

    t.pending = {
      at: now(), year: y, forecastPct: row.signal, comparedWith: t.rule.useRange === "low" ? "low" : "likely",
      pred: row.pred, lo: row.lo, hi: row.hi, thresholdPct: t.rule.thresholdPct, actualPct: row.actual, lossPct: t.rule.lossPct, outcome: row.outcome,
    };
    t.replays.push({ at: now(), year: y, fired: true, outcome: row.outcome, movedMoney: false });
    move(t, "awaiting_approval", `Replayed ${y}: the rule fired (forecast ${row.signal}% against a threshold of ${t.rule.thresholdPct}%). Waiting for a person to approve the payout. No money moved; the hold stays in place.`);
    await save(t);
    return { record: t, year: row, movedMoney: false, message: `The rule fired in ${y}. The payout now waits for approval. No money has moved.` };
  });

// ---- Approve and decline -------------------------------------------------------------------------

export interface ApproveResult {
  record: TriggerRecord;
  /** True when this call captured the hold or sent a payout. */
  movedMoney: boolean;
  message: string;
}

/**
 * Approve the payout for a fired rule. This is the only function that captures the hold or sends a
 * payout: capture, read it back, send the payout, read that back. It refuses unless the rule fired
 * and is waiting, and it re-runs the replay first. The approval is written to the record with the
 * role given and the time. After a failed capture or payout, calling it again continues without
 * repeating anything; after a failed payout it sends a fresh batch.
 */
export const approveTrigger = (id: string, ownerKey: unknown, role: unknown): Promise<ApproveResult> =>
  withLock(id, async () => {
    const t = await mustLoad(id);
    requireOwner(t, ownerKey);
    if (!isApproverRole(role)) throw new TriggerPayError(`Say who is approving: ${APPROVER_ROLES.join(" or ")}.`);
    if (t.state === "paid") return { record: t, movedMoney: false, message: `Already paid for ${t.firedYear}. Nothing was sent again.` };
    if (t.state === "armed") throw new TriggerPayError("No rule has fired, so there is no payout to approve. Replay a year first.", 409);
    if (t.state === "declined") throw new TriggerPayError("The payout was declined. Replay the year again before it can be approved.", 409);
    if (t.state === "voided") throw new TriggerPayError("This rule was cancelled; its hold has been released.", 409);

    const ev = t.pending;
    if (!ev) throw new TriggerPayError("No rule has fired, so there is no payout to approve.", 409);
    const y = ev.year;
    if (t.state === "awaiting_approval") {
      // The server checks again that the rule fired; the stored evidence alone is not enough.
      const row = replayRow(t, y);
      if (!row || !row.fired) throw new TriggerPayError(`The rule no longer fires for ${y} on the server's data. Nothing was paid.`, 409);
      const last = t.decisions[t.decisions.length - 1];
      if (!(last && last.action === "approved" && last.year === y)) {
        t.decisions.push({ at: now(), action: "approved", role, roleBasis: "self-declared", year: y });
        note(t, `Payout for ${y} approved by a ${APPROVER_ROLE_LABEL[role].toLowerCase()} (role as stated, not checked).`);
        await save(t);
      }
    }

    const api = payApi();
    let movedMoney = false;
    try {
      if (t.state === "awaiting_approval") {
        if (!t.paypal.captureId) {
          const cap = await api.captureAuthorization(t.paypal.authorizationId!, `ft-cap-${t.id}`);
          t.paypal.captureId = cap.id;
          t.firedYear = y;
          await save(t);
        }
        const cap = await api.getCapture(t.paypal.captureId!);
        t.paypal.captureStatus = cap.status;
        t.paypal.capturedCents = toCents(cap.amount);
        if (cap.status !== "COMPLETED") throw new TriggerPayError(`PayPal reports the capture as ${cap.status}; the payee has not been paid.`, 502);
        t.paypal.authorizationStatus = "CAPTURED";
        t.firedYear = y;
        move(t, "released", `PayPal captured ${usd(t.paypal.capturedCents)} for ${y} (capture ${cap.id}, read back as ${cap.status}).`);
        movedMoney = true;
        await save(t);
      }
      // A batch PayPal failed is finished: the next try needs a new batch id.
      if (t.state === "payout_failed" && t.paypal.payoutBatchId) {
        t.paypal.payoutBatchId = undefined;
        t.paypal.payoutError = undefined;
        t.paypal.payoutTry = (t.paypal.payoutTry ?? 1) + 1;
      }
      if (!t.paypal.payoutBatchId) {
        const n = t.paypal.payoutTry ?? 1;
        t.paypal.payoutTry = n;
        const p = await api.createPayout({ senderBatchId: `ft_${t.id}_${n}`, senderItemId: `ft_${t.id}_${n}`, receiverEmail: t.payeeEmail, amountCents: t.amountCents, note: `HELIOS pay-on-trigger: ${t.districtName}, replayed year ${y}`.slice(0, 200) });
        t.paypal.payoutBatchId = p.batchId;
        t.paypal.payoutBatchStatus = p.batchStatus;
        if (t.state === "payout_failed") move(t, "released", `Payout tried again (try ${n}, batch ${p.batchId}).`);
        else note(t, `Payout of ${usd(t.amountCents)} requested (batch ${p.batchId}).`);
        movedMoney = true;
        await save(t);
      }
      await settlePayout(t);
    } catch (e) {
      note(t, `Payment step failed: ${ppMessage(e)} Nothing was repeated; approve again to continue.`);
      await save(t);
      throw asPayError(e);
    }
    const last = t.replays[t.replays.length - 1];
    if (movedMoney && last && last.year === y && last.fired) last.movedMoney = true;
    await save(t);
    const state = t.state as TriggerPayState;
    const message =
      state === "paid" ? `Approved. PayPal confirmed the payout of ${usd(t.amountCents)} for ${y}.`
      : state === "payout_failed" ? `Approved, and the hold was captured, but PayPal did not pay the payee. Not paid.`
      : `Approved. The hold was captured and the payout is waiting for PayPal to confirm it. Not yet paid.`;
    return { record: t, movedMoney, message };
  });

const MAX_REASON = 280;

/**
 * Refuse the payout for a fired rule. Nothing is sent to PayPal: the hold stays in place and is not
 * released. The refusal is written to the record with the role given, the time and any reason.
 * To release the hold afterwards, cancel the rule (voidTrigger).
 */
export const declineTrigger = (id: string, ownerKey: unknown, role: unknown, reason?: unknown): Promise<TriggerRecord> =>
  withLock(id, async () => {
    const t = await mustLoad(id);
    requireOwner(t, ownerKey);
    if (!isApproverRole(role)) throw new TriggerPayError(`Say who is declining: ${APPROVER_ROLES.join(" or ")}.`);
    if (t.state !== "awaiting_approval" || !t.pending) throw new TriggerPayError("No fired rule is waiting for a decision, so there is nothing to decline.", 409);
    if (t.paypal.captureId) throw new TriggerPayError("The payout was already approved and the capture has started. It cannot be declined now.", 409);
    const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim().slice(0, MAX_REASON) : "";
    const y = t.pending.year;
    t.decisions.push({ at: now(), action: "declined", role, roleBasis: "self-declared", year: y, ...(why ? { reason: why } : {}) });
    t.pending = null;
    move(t, "declined", `Payout for ${y} declined by a ${APPROVER_ROLE_LABEL[role].toLowerCase()} (role as stated, not checked)${why ? `: ${why}` : ""}. Nothing was paid and the hold was not released.`);
    await save(t);
    return t;
  });

// ---- Void and read -------------------------------------------------------------------------------

export const voidTrigger = (id: string, ownerKey: unknown): Promise<TriggerRecord> =>
  withLock(id, async () => {
    const t = await mustLoad(id);
    requireOwner(t, ownerKey);
    if (t.state === "voided") return t;
    if (t.state === "awaiting_approval") throw new TriggerPayError("The rule fired and is waiting for a decision. Approve or decline the payout first.", 409);
    if ((t.state !== "armed" && t.state !== "declined") || t.paypal.captureId) throw new TriggerPayError("The hold was already captured and cannot be released.", 409);
    try {
      const api = payApi();
      await api.voidAuthorization(t.paypal.authorizationId!, `ft-void-${t.id}`);
      const read = await api.getAuthorization(t.paypal.authorizationId!);
      t.paypal.authorizationStatus = read.status;
      if (read.status !== "VOIDED") throw new TriggerPayError(`PayPal reports the hold as ${read.status}, not released.`, 502);
      move(t, "voided", `The rule was cancelled. PayPal released the hold (read back as ${read.status}).`);
      await save(t);
      return t;
    } catch (e) {
      throw asPayError(e);
    }
  });

/** Read a record. While a payout is unconfirmed, this asks PayPal again. */
export const getTrigger = (id: string, ownerKey: unknown): Promise<TriggerRecord> =>
  withLock(id, async () => {
    const t = await mustLoad(id);
    requireOwner(t, ownerKey);
    if (t.state === "released" && t.paypal.payoutBatchId) {
      try {
        const before = JSON.stringify([t.state, t.paypal]);
        await settlePayout(t);
        if (JSON.stringify([t.state, t.paypal]) !== before) await save(t);
      } catch {
        /* PayPal unreachable: keep what we have */
      }
    }
    return t;
  });

const maskEmail = (e: string) => e.replace(/^(.).*(@.*)$/, "$1•••$2");

/** What the browser gets: no owner key, the payee email masked. */
export function triggerView(t: TriggerRecord) {
  const { ownerKey: _k, ...rest } = t;
  return { ...rest, payeeEmail: maskEmail(t.payeeEmail), stateWords: TRIGGER_STATE_WORDS[t.state] };
}
export type TriggerView = ReturnType<typeof triggerView>;
