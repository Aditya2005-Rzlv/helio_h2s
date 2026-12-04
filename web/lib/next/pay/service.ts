// Paid photo checks: the server side. Stores tasks, talks to PayPal, runs the gates and the model.
//
// Rules that hold everywhere in this file:
//   • Every PayPal write has a deterministic request id and is followed by a read-back; only the
//     read-back changes the task. A retry of any step is therefore safe.
//   • Task states change only through `move`, which checks the transition table in rules.ts.
//   • Planner actions (approve, reject, void) need the task's owner key. The checker link does not carry it.
//
// Storage is in store.ts: Firestore where it is configured, so every instance shares the records,
// otherwise one JSON file per task plus the photos under .data/pay (or PAY_DATA_DIR).

import path from "path";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import type { WorldModifier } from "@/lib/compass/world/types";
import { geminiConfigured } from "@/lib/gemini";
import { expectedEvidence, type BuiltCheckResult } from "@/lib/next/builtCheck";
import { pickModifier, runDualBuiltCheck, validatePhoto, type CheckModifier } from "@/lib/next/builtCheckRun";
import type { Coverage } from "@/lib/next/dualRead";
import { captureContext, contextChecks, flaggedChecks, hashHamming, parseCaptureMeta, recaptureCheck, recaptureSignals, type IntegrityCheck } from "@/lib/next/evidence";
import { analysePhoto, hashRecords, recordHash, submitterTag, type AnalysedPhoto } from "@/lib/next/evidenceServer";
import { dualView, type DualView } from "./contractVisits";
import { authFrom, payApi, PayPalError, toCents } from "./paypal";
import { blobStore, recordStore, StoreConflict } from "./store";
import { AUTO_RELEASE_CAP_CENTS, advanceSplit, canMove, mayAutoRelease, payoutOutcome, decide, dHashFromGrey, GATE, hashDistance, looksLikeEmail, quoteCheck, runGates, usd, type Decision, type Gate, type Quote, type TaskState } from "./rules";

export const TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface Attempt {
  n: number;
  at: string;
  photo: string; // file name
  sha256: string;
  dhash: string;
  widthPx: number;
  heightPx: number;
  source: "camera" | "file";
  gps: { lng: number; lat: number; accuracyM: number } | null;
  gates: Gate[];
  /** Gemini's reading, or null when a gate rejected the photo first or no model answered. */
  reading: Pick<BuiltCheckResult, "verdict" | "reason" | "seen" | "photoProblems"> | null;
  modelNote: string | null;
  decision: Decision;
  payeeEmail: string;
  /** What the person decided, when they did. */
  person?: { action: "approved" | "rejected"; at: string };
  /** Set when the rules released the payment without a person, with the limit that applied. */
  auto?: { at: string; capCents: number };
  /** Both readers' verdicts and what code made of them. Absent on attempts stored before two readers were asked; null when no reader was asked. */
  dual?: DualView | null;
  /** Capture-context and recapture checks (reuse is covered by the "reuse" gate). */
  integrity?: IntegrityCheck[];
  /** Which expected items this photo evidences, and what another photo should show. */
  coverage?: Coverage | null;
}

export interface PayTask {
  id: string;
  ownerKey: string;
  createdAt: string;
  deadline: string;
  areaId: string;
  areaName: string;
  year: number;
  modifier: CheckModifier & { geometry: WorldModifier["geometry"] };
  quote: Quote;
  state: TaskState;
  /** "sandbox": PayPal's sandbox. "simulated": no PayPal call was made at all. */
  mode: "sandbox" | "simulated";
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
    /** Why PayPal did not pay the checker, when it did not. */
    payoutError?: string;
    /** How many payout batches have been tried (a failed batch is never reused). */
    payoutTry?: number;
  };
  /** Present when the planner chose automatic release at ordering: the fee limit they accepted. */
  autoRelease?: { capCents: number } | null;
  /**
   * Present when the planner chose "half now, half on proof": the first half, paid to this payee when
   * the check was ordered. The hold and the final payout then cover the remainder only.
   */
  advance?: Advance | null;
  session: { nonce: string; issuedAt: number; used: boolean } | null;
  attempts: Attempt[];
  events: { at: string; text: string }[];
}

export interface Advance {
  payeeEmail: string;
  feeCents: number;
  payCents: number;
  orderId?: string;
  authorizationId?: string;
  captureId?: string;
  captureStatus?: string;
  payoutBatchId?: string;
  payoutItemStatus?: string;
  /** "paid" once PayPal confirms the payout; "waiting" while it has not; "failed" when a step failed. */
  status: "pending" | "waiting" | "paid" | "failed";
  error?: string;
}

/** What is held for the final payment, and what the final payout sends: the whole fee, less any first half. */
export const heldFeeCents = (t: Pick<PayTask, "quote" | "advance">) => t.quote.feeCents - (t.advance?.feeCents ?? 0);
export const finalPayCents = (t: Pick<PayTask, "quote" | "advance">) => t.quote.checkerCents - (t.advance?.payCents ?? 0);

export class PayError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

// ---- Store ---------------------------------------------------------------------------------------

const ID_RE = /^[a-f0-9]{20,40}$/;
export const isTaskId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);
const dir = () => process.env.PAY_DATA_DIR || path.join(process.cwd(), ".data", "pay");
const tasks = recordStore<PayTask>("pay_tasks", dir);
const photos = blobStore("pay_photos", dir);
/** "firestore" when every instance shares the records, "files" when they live on this machine. */
export const payStoreKind = () => tasks.kind();

async function save(t: PayTask) {
  try {
    await tasks.save(t);
  } catch (e) {
    if (e instanceof StoreConflict) throw new PayError("This check was changed by another request. Refresh and try again.", 409);
    throw e;
  }
}

export async function load(id: string): Promise<PayTask | null> {
  return isTaskId(id) ? tasks.load(id) : null;
}

/** Every task that can still be open: tasks expire after TASK_TTL_MS. */
async function loadAll(): Promise<PayTask[]> {
  return tasks.since(new Date(Date.now() - TASK_TTL_MS).toISOString());
}

export async function readPhoto(id: string, n: number): Promise<Uint8Array | null> {
  const t = await load(id);
  const a = t?.attempts.find((x) => x.n === n);
  return a ? photos.load(a.photo) : null;
}

// One writer per task at a time, so two requests cannot both capture or both use a session.
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const next = prev.then(fn);
  // The stored tail never rejects, so one failed request cannot poison the queue or go unhandled.
  const tail: Promise<unknown> = next.catch(() => undefined).then(() => {
    if (locks.get(id) === tail) locks.delete(id);
  });
  locks.set(id, tail);
  return next;
}

const now = () => new Date().toISOString();
const note = (t: PayTask, text: string) => t.events.push({ at: now(), text });
function move(t: PayTask, to: TaskState, why: string) {
  if (!canMove(t.state, to)) throw new PayError(`This check is "${t.state}" and cannot become "${to}".`, 409);
  t.state = to;
  note(t, why);
}

function sameKey(a: string, b: unknown): boolean {
  if (typeof b !== "string" || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
function requireOwner(t: PayTask, key: unknown) {
  if (!sameKey(t.ownerKey, key)) throw new PayError("Only the planner who ordered this check can do that.", 403);
}

const ppMessage = (e: unknown) => (e instanceof PayPalError ? `PayPal: ${e.message}` : e instanceof Error ? e.message : String(e));

// ---- Geometry check ----------------------------------------------------------------------------

const lngLat = (p: any) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
export function cleanGeometry(g: any): WorldModifier["geometry"] | null {
  if (!g || typeof g !== "object") return null;
  if (g.type === "Point" && lngLat(g.coordinates)) return { type: "Point", coordinates: [g.coordinates[0], g.coordinates[1]] } as WorldModifier["geometry"];
  if (g.type === "LineString" && Array.isArray(g.coordinates) && g.coordinates.length >= 2 && g.coordinates.length <= 500 && g.coordinates.every(lngLat))
    return { type: "LineString", coordinates: g.coordinates.map((p: number[]) => [p[0], p[1]]) } as WorldModifier["geometry"];
  if (g.type === "Polygon" && Array.isArray(g.coordinates) && g.coordinates.length >= 1 && g.coordinates.length <= 10 && g.coordinates.every((r: any) => Array.isArray(r) && r.length >= 4 && r.length <= 500 && r.every(lngLat)))
    return { type: "Polygon", coordinates: g.coordinates.map((r: number[][]) => r.map((p) => [p[0], p[1]])) } as WorldModifier["geometry"];
  return null;
}

// ---- Create and fund -----------------------------------------------------------------------------

export async function createTask(input: { areaId: unknown; areaName: unknown; year: unknown; modifier: unknown; autoRelease?: unknown; advanceEmail?: unknown }): Promise<PayTask> {
  const base = pickModifier(input.modifier);
  const geometry = cleanGeometry((input.modifier as any)?.geometry);
  if (!base || !geometry) throw new PayError("A plan change with a valid location is required.");
  const year = Number(input.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new PayError("year must be a whole number, 2000 to 2100");
  const api = payApi();
  const modifier = { ...base, geometry };
  const t: PayTask = {
    id: randomBytes(12).toString("hex"),
    ownerKey: randomBytes(18).toString("hex"),
    createdAt: now(),
    deadline: new Date(Date.now() + TASK_TTL_MS).toISOString(),
    areaId: String(input.areaId ?? "").slice(0, 60),
    areaName: String(input.areaName ?? "").slice(0, 80),
    year,
    modifier,
    quote: quoteCheck(modifier),
    state: "unfunded",
    mode: api.mode,
    fundingError: null,
    paypal: {},
    session: null,
    attempts: [],
    events: [],
  };
  if (input.autoRelease === true && t.quote.feeCents <= AUTO_RELEASE_CAP_CENTS) t.autoRelease = { capCents: AUTO_RELEASE_CAP_CENTS };
  if (input.advanceEmail !== undefined && input.advanceEmail !== null && input.advanceEmail !== "") {
    if (!looksLikeEmail(input.advanceEmail)) throw new PayError("Enter the PayPal email that should receive the first half.");
    const half = advanceSplit(t.quote);
    if (!half) throw new PayError(`Half now, half on proof is offered for fees up to ${usd(AUTO_RELEASE_CAP_CENTS)}.`);
    t.advance = { payeeEmail: String(input.advanceEmail).trim(), ...half, status: "pending" };
  }
  note(t, `Check ordered for "${t.modifier.label}" at ${usd(t.quote.feeCents)}.${t.advance ? ` ${usd(t.advance.payCents)} is paid now and ${usd(finalPayCents(t))} on proof.` : ""}${t.autoRelease ? ` Automatic release is on, up to ${usd(t.autoRelease.capCents)}.` : ""}`);
  await save(t);
  return withLock(t.id, async () => payAdvance(await fund(t)));
}

/**
 * Pay the first half: its own order, captured at once, then a payout, each read back. Runs only once
 * the hold for the remainder is in place. Safe to call again: the request ids are fixed per task.
 */
async function payAdvance(t: PayTask): Promise<PayTask> {
  const a = t.advance;
  if (!a || a.status === "paid" || t.state !== "open") return t;
  const api = payApi();
  try {
    if (!a.captureId) {
      if (!a.authorizationId) {
        let order = await api.createHoldOrder({ amountCents: a.feeCents, customId: `helios:${t.id}:first`, description: `HELIOS site check, first half: ${t.modifier.label}` }, `hl-adv-order-${t.id}`);
        a.orderId = order.id;
        let auth = authFrom(order);
        if (!auth && ["APPROVED", "CREATED", "SAVED"].includes(order.status)) {
          order = await api.authorizeOrder(order.id, `hl-adv-auth-${t.id}`);
          auth = authFrom(order);
        }
        if (!auth) throw new PayError(`PayPal order ${order.id} is ${order.status} with no hold.`, 502);
        a.authorizationId = auth.id;
        await save(t);
      }
      const cap = await api.captureAuthorization(a.authorizationId, `hl-adv-cap-${t.id}`);
      a.captureId = cap.id;
      await save(t);
    }
    const cap = await api.getCapture(a.captureId);
    a.captureStatus = cap.status;
    if (cap.status !== "COMPLETED" || toCents(cap.amount) !== a.feeCents) throw new PayError(`PayPal reports the first-half capture as ${cap.status}; nothing was sent.`, 502);
    if (!a.payoutBatchId) {
      const p = await api.createPayout({ senderBatchId: `hl_${t.id}_first`, senderItemId: `hl_${t.id}_first`, receiverEmail: a.payeeEmail, amountCents: a.payCents, note: `HELIOS site check, first half: ${t.modifier.label}`.slice(0, 200) });
      a.payoutBatchId = p.batchId;
      await save(t);
    }
    const p = await api.getPayout(a.payoutBatchId);
    const item = p.items[0];
    a.payoutItemStatus = item?.transaction_status;
    const outcome = payoutOutcome(item?.transaction_status, p.batchStatus);
    if (outcome === "failed") throw new PayError(`PayPal did not pay the first half (batch ${p.batchStatus}, item ${item?.transaction_status ?? "none"}).`, 502);
    a.error = undefined;
    const was = a.status;
    a.status = outcome === "paid" ? "paid" : "waiting";
    if (was !== a.status) note(t, outcome === "paid" ? `First half paid: PayPal confirmed ${usd(a.payCents)} (batch ${p.batchId}). ${usd(finalPayCents(t))} is held until the photo is accepted.` : `First half of ${usd(a.payCents)} requested (batch ${p.batchId}); PayPal has not confirmed it yet.`);
  } catch (e) {
    a.status = "failed";
    a.error = ppMessage(e);
    note(t, `First half not paid: ${a.error}`);
  }
  await save(t);
  return t;
}

/** Place the hold and read it back. Safe to call again: the request ids are fixed per task. */
async function fund(t: PayTask): Promise<PayTask> {
  if (t.state !== "unfunded") return t;
  const api = payApi();
  try {
    let auth = null;
    if (!t.paypal.authorizationId) {
      let order = await api.createHoldOrder({ amountCents: heldFeeCents(t), customId: `helios:${t.id}`, description: `HELIOS site check: ${t.modifier.label}` }, `hl-order-${t.id}`);
      t.paypal.orderId = order.id;
      auth = authFrom(order);
      if (!auth && ["APPROVED", "CREATED", "SAVED"].includes(order.status)) {
        order = await api.authorizeOrder(order.id, `hl-auth-${t.id}`);
        auth = authFrom(order);
      }
      if (!auth) throw new PayError(`PayPal order ${order.id} is ${order.status} with no hold.`, 502);
      t.paypal.authorizationId = auth.id;
    }
    const read = await api.getAuthorization(t.paypal.authorizationId!);
    t.paypal.authorizationStatus = read.status;
    t.paypal.heldCents = toCents(read.amount);
    t.paypal.holdExpires = read.expiration_time;
    if (read.status !== "CREATED") throw new PayError(`PayPal reports the hold as ${read.status}.`, 502);
    if (t.paypal.heldCents !== heldFeeCents(t) || read.amount.currency_code !== "USD") {
      // A hold for the wrong amount does not fund this check: release it and stay closed.
      await api.voidAuthorization(read.id, `hl-void-mismatch-${t.id}`);
      throw new PayError(`PayPal held ${read.amount.value} ${read.amount.currency_code}, not ${usd(heldFeeCents(t))}; the hold was released.`, 502);
    }
    t.fundingError = null;
    move(t, "open", `PayPal holds ${usd(t.paypal.heldCents)} (authorization ${read.id}, read back as ${read.status}).`);
  } catch (e) {
    t.fundingError = ppMessage(e);
    note(t, `Funding failed: ${t.fundingError}`);
  }
  await save(t);
  return t;
}

export const retryFunding = (id: string, key: unknown) =>
  withLock(id, async () => {
    const t = await mustLoad(id);
    requireOwner(t, key);
    return payAdvance(await fund(t));
  });

async function mustLoad(id: string): Promise<PayTask> {
  const t = await load(id);
  if (!t) throw new PayError("Check not found.", 404);
  return t;
}

// ---- Checker: session and photo ------------------------------------------------------------------

export const startSession = (id: string) =>
  withLock(id, async () => {
    const t = await mustLoad(id);
    await expireIfDue(t);
    if (t.state !== "open") throw new PayError(t.state === "review" ? "A photo is already waiting for the planner." : "This check is not open for photos.", 409);
    if (t.attempts.length >= GATE.maxAttempts) throw new PayError(`This check has used its ${GATE.maxAttempts} photo attempts.`, 409);
    t.session = { nonce: randomBytes(16).toString("hex"), issuedAt: Date.now(), used: false };
    await save(t);
    return { nonce: t.session.nonce, seconds: GATE.sessionSeconds };
  });

async function describePhoto(bytes: Uint8Array) {
  const sharp = (await import("sharp")).default;
  const img = sharp(bytes, { failOn: "none" });
  const meta = await img.metadata();
  const grey = await sharp(bytes, { failOn: "none" }).rotate().greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
  return { widthPx: meta.width ?? 0, heightPx: meta.height ?? 0, hasExif: Boolean(meta.exif && meta.exif.length > 0), dhash: dHashFromGrey(new Uint8Array(grey)) };
}

export interface SubmitInput {
  nonce: unknown;
  bytes: Uint8Array;
  mimeType: unknown;
  source: unknown;
  gps: unknown;
  payeeEmail: unknown;
}

export const submitPhoto = (id: string, input: SubmitInput) =>
  withLock(id, async () => {
    const t = await mustLoad(id);
    await expireIfDue(t);
    if (t.state !== "open") throw new PayError("This check is not open for photos.", 409);
    if (t.attempts.length >= GATE.maxAttempts) throw new PayError(`This check has used its ${GATE.maxAttempts} photo attempts.`, 409);
    // The payee of the first half is the payee of the rest: the email given with the photo cannot redirect it.
    if (t.advance) input = { ...input, payeeEmail: t.advance.payeeEmail };
    if (!looksLikeEmail(input.payeeEmail)) throw new PayError("Enter the PayPal email that should be paid.");
    const photo = validatePhoto(input.bytes, input.mimeType);
    if (photo.ok === false) throw new PayError(photo.error, photo.status);

    const s = t.session;
    const sessionOk = !!s && sameKey(s.nonce, input.nonce);
    const g = input.gps as any;
    const gps = g && Number.isFinite(g.lng) && Number.isFinite(g.lat) && Math.abs(g.lng) <= 180 && Math.abs(g.lat) <= 90 ? { lng: Number(g.lng), lat: Number(g.lat), accuracyM: Number.isFinite(g.accuracyM) ? Math.max(0, Number(g.accuracyM)) : 9999 } : null;
    const source = input.source === "camera" ? "camera" : "file";

    let d: Awaited<ReturnType<typeof describePhoto>>;
    try {
      d = await describePhoto(photo.value.bytes);
    } catch {
      throw new PayError("The photo could not be read.");
    }
    const sha256 = createHash("sha256").update(photo.value.bytes).digest("hex");
    const earlier = (await loadAll()).flatMap((x) => x.attempts);
    // Photos sent for outcome contracts and for other checks are in the shared hash record.
    let analysed: AnalysedPhoto | null = null;
    try {
      analysed = await analysePhoto(photo.value.bytes);
    } catch {
      analysed = null;
    }
    const recorded = await hashRecords();
    const recordedNearest = analysed ? recorded.reduce((m, r) => Math.min(m, hashHamming(r.dhash, analysed!.dhash)), Infinity) : Infinity;
    const gates = runGates({
      sessionAgeMs: sessionOk ? Date.now() - s!.issuedAt : null,
      sessionUsed: sessionOk ? s!.used : false,
      gps,
      geometry: t.modifier.geometry,
      source,
      hasExif: d.hasExif,
      widthPx: d.widthPx,
      heightPx: d.heightPx,
      nearestHashDistance: Math.min(recordedNearest, earlier.reduce((m, a) => Math.min(m, hashDistance(a.dhash, d.dhash)), Infinity)),
      exactDuplicate: earlier.some((a) => a.sha256 === sha256) || recorded.some((r) => r.sha256 === sha256),
    });
    if (sessionOk) s!.used = true;

    // The readers are asked only when no gate has already rejected the photo. Always a live read:
    // no replay name is passed, so a recorded answer can never decide a payment.
    let reading: Attempt["reading"] = null, modelNote: string | null = null, dual: DualView | null = null, coverage: Coverage | null = null, unsettled: string | undefined;
    if (!gates.some((x) => x.result === "reject")) {
      const key = process.env.GEMINI_API_KEY ?? "";
      if (!geminiConfigured(key)) modelNote = "Gemini is not configured, so no model read this photo.";
      else {
        const out = await runDualBuiltCheck({ modifier: t.modifier, year: t.year, bytes: photo.value.bytes, mimeType: photo.value.mimeType }, { key });
        if (out.ok === false) modelNote = `Gemini did not read the photo (${out.error}).`;
        else {
          dual = dualView(out.value.dual);
          coverage = out.value.coverage;
          // The reading used by the rules is what BOTH readers agree on; with no agreement there is none.
          if (out.value.dual.verdict) reading = { verdict: out.value.dual.verdict, reason: out.value.result.reason, seen: out.value.result.seen, photoProblems: out.value.result.photoProblems };
          else {
            unsettled = `Needs review by a person: ${out.value.dual.triggers.join(" ")}`;
            modelNote = `The two readers did not settle it. ${out.value.dual.triggers.join(" ")}`;
          }
        }
      }
    } else modelNote = "A check in code rejected the photo, so no model was asked.";

    const at = now();
    const integrity: IntegrityCheck[] = [
      ...contextChecks(captureContext({ submittedAt: at, meta: parseCaptureMeta({ gps }), exif: analysed?.exif, exifPresent: d.hasExif, geometry: t.modifier.geometry })),
      recaptureCheck(analysed ? recaptureSignals(analysed.pixels, analysed.detail) : null, dual ? dual.readers.map((r) => r.screenOrPrint) : []),
    ];
    // Position and reuse already have gates of their own; the remaining flags go to a person.
    const doubts = flaggedChecks(integrity).filter((c) => c.id !== "location").map((c) => `${c.label}: ${c.reason}`);
    if (reading?.verdict === "partly_built" && coverage?.request) doubts.push(coverage.request);

    const decision = decide(gates, reading?.verdict ?? null, { doubts, unsettled });
    const n = t.attempts.length + 1;
    const name = `${t.id}-${n}.${photo.value.mimeType === "image/png" ? "png" : photo.value.mimeType === "image/webp" ? "webp" : "jpg"}`;
    await photos.save(name, photo.value.bytes);
    t.attempts.push({ n, at, photo: name, sha256, dhash: d.dhash, widthPx: d.widthPx, heightPx: d.heightPx, source, gps, gates, reading, modelNote, decision, payeeEmail: String(input.payeeEmail).trim(), dual, integrity, coverage });
    if (analysed) await recordHash({ sha256, dhash: analysed.dhash, scope: `check:${t.id}`, by: submitterTag(String(input.payeeEmail)), at, ref: `attempt:${n}` });

    if (decision.recommendation === "reject") note(t, `Photo ${n} rejected by the rules: ${decision.reasons[0]} Nothing was charged.`);
    else move(t, "review", `Photo ${n} is in. Rules recommend: ${decision.recommendation === "pay" ? "pay" : "a person decides"}.`);
    await save(t);
    // Automatic release: only when the planner chose it, the fee is within their limit and every check passed.
    if ((t.state as TaskState) === "review" && mayAutoRelease(t.autoRelease, t.quote.feeCents, decision, reading?.verdict ?? null)) {
      note(t, `Both readers agree the change is built and every check passed. Releasing ${usd(finalPayCents(t))} automatically, within the ${usd(t.autoRelease!.capCents)} limit.`);
      try {
        await payOut(t, "rules");
      } catch {
        // The failed step is already written to the task; it stays with the planner to continue.
      }
      await save(t);
    }
    return t;
  });

// ---- Planner: approve, reject, void --------------------------------------------------------------

/** Read the payout back from PayPal and move the task if PayPal has settled it. */
async function settlePayout(t: PayTask): Promise<void> {
  if (t.state !== "payout" || !t.paypal.payoutBatchId) return;
  const p = await payApi().getPayout(t.paypal.payoutBatchId);
  const item = p.items[0];
  const before = `${t.paypal.payoutBatchStatus}/${t.paypal.payoutItemStatus}`;
  t.paypal.payoutBatchStatus = p.batchStatus;
  t.paypal.payoutItemStatus = item?.transaction_status;
  const outcome = payoutOutcome(item?.transaction_status, p.batchStatus);
  if (outcome === "paid") {
    t.paypal.payoutError = undefined;
    move(t, "paid", `PayPal confirmed the payout of ${usd(finalPayCents(t))} (batch ${p.batchId}, item ${item?.transaction_status}).`);
  } else if (outcome === "failed") {
    const why = `PayPal did not pay the checker (batch ${p.batchStatus}, item ${item?.transaction_status ?? "none"}${item?.error ? `: ${item.error}` : ""}).`;
    if (t.paypal.payoutError !== why) note(t, `${why} The planner was charged; the payout can be tried again.`);
    t.paypal.payoutError = why;
  } else if (before !== `${p.batchStatus}/${item?.transaction_status}`) {
    note(t, `PayPal payout ${p.batchId} is ${p.batchStatus}${item ? `, item ${item.transaction_status}` : ""}${item?.transaction_status === "UNCLAIMED" ? " (that email has no PayPal account yet; the money waits for them to claim it)" : ""}.`);
  }
}

/**
 * Approve: capture the hold, read it back, send the payout, read that back. Each step is safe to repeat.
 * Calling it again while the payout is unconfirmed re-reads it, and sends a fresh payout if PayPal failed the last one.
 */
/** Capture the hold, read it back, send the payout, read that back. The caller holds the task's lock. */
async function payOut(t: PayTask, by: "person" | "rules"): Promise<void> {
    const a = t.attempts[t.attempts.length - 1];
    const api = payApi();
    try {
      if (t.state === "review") {
        if (!t.paypal.captureId) {
          const cap = await api.captureAuthorization(t.paypal.authorizationId!, `hl-cap-${t.id}`);
          t.paypal.captureId = cap.id;
          await save(t);
        }
        const cap = await api.getCapture(t.paypal.captureId!);
        t.paypal.captureStatus = cap.status;
        t.paypal.capturedCents = toCents(cap.amount);
        if (cap.status !== "COMPLETED") throw new PayError(`PayPal reports the capture as ${cap.status}; the checker has not been paid.`, 502);
        t.paypal.authorizationStatus = "CAPTURED";
        if (by === "person") a.person = { action: "approved", at: now() };
        else a.auto = { at: now(), capCents: t.autoRelease?.capCents ?? 0 };
        move(t, "payout", `PayPal captured ${usd(t.paypal.capturedCents)} (capture ${cap.id}, read back as ${cap.status}).`);
        await save(t);
      }
      // A batch PayPal failed is finished: the next try needs a new batch id.
      if (t.paypal.payoutBatchId && t.paypal.payoutError) {
        t.paypal.payoutBatchId = undefined;
        t.paypal.payoutError = undefined;
        t.paypal.payoutTry = (t.paypal.payoutTry ?? 1) + 1;
      }
      if (!t.paypal.payoutBatchId) {
        const n = t.paypal.payoutTry ?? 1;
        t.paypal.payoutTry = n;
        const p = await api.createPayout({ senderBatchId: `hl_${t.id}_${n}`, senderItemId: `hl_${t.id}_${n}`, receiverEmail: a.payeeEmail, amountCents: finalPayCents(t), note: `HELIOS site check: ${t.modifier.label}`.slice(0, 200) });
        t.paypal.payoutBatchId = p.batchId;
        note(t, `Payout of ${usd(finalPayCents(t))} requested (batch ${p.batchId}).`);
        await save(t);
      }
      await settlePayout(t);
    } catch (e) {
      note(t, `Payment step failed: ${ppMessage(e)} Nothing was repeated; approve to continue.`);
      await save(t);
      throw new PayError(ppMessage(e), e instanceof PayError ? e.status : 502);
    }
}

export const approve = (id: string, key: unknown) =>
  withLock(id, async () => {
    const t = await mustLoad(id);
    requireOwner(t, key);
    if (t.state === "paid") return t;
    if (t.state !== "review" && t.state !== "payout") throw new PayError("There is no photo waiting for approval.", 409);
    await payOut(t, "person");
    await save(t);
    return t;
  });

export const rejectPhoto = (id: string, key: unknown) =>
  withLock(id, async () => {
    const t = await mustLoad(id);
    requireOwner(t, key);
    if (t.state !== "review") throw new PayError("There is no photo waiting for a decision.", 409);
    if (t.paypal.captureId) throw new PayError("The hold was already captured; this photo can no longer be rejected.", 409);
    t.attempts[t.attempts.length - 1].person = { action: "rejected", at: now() };
    move(t, "open", "The planner rejected the photo. Nothing was charged; the hold stays in place.");
    await save(t);
    return t;
  });

async function release(t: PayTask, why: string) {
  if (t.paypal.captureId) throw new PayError("The hold was already captured and cannot be released.", 409);
  const api = payApi();
  if (t.paypal.authorizationId && t.paypal.authorizationStatus === "CREATED") {
    await api.voidAuthorization(t.paypal.authorizationId, `hl-void-${t.id}`);
    const read = await api.getAuthorization(t.paypal.authorizationId);
    t.paypal.authorizationStatus = read.status;
    if (read.status !== "VOIDED") throw new PayError(`PayPal reports the hold as ${read.status}, not released.`, 502);
    move(t, "voided", `${why} PayPal released the hold (read back as ${read.status}).`);
  } else move(t, "voided", `${why} No money was held.`);
  await save(t);
}

export const voidTask = (id: string, key: unknown) =>
  withLock(id, async () => {
    const t = await mustLoad(id);
    requireOwner(t, key);
    if (t.state === "voided") return t;
    try {
      await release(t, "The planner cancelled the check.");
    } catch (e) {
      throw new PayError(ppMessage(e), e instanceof PayError ? e.status : 502);
    }
    return t;
  });

/** While a payout is unconfirmed, any read of the task asks PayPal again. */
async function refreshPayout(t: PayTask) {
  if (t.state !== "payout" || !t.paypal.payoutBatchId || t.paypal.payoutError) return;
  try {
    const before = JSON.stringify([t.state, t.paypal]);
    await settlePayout(t);
    if (JSON.stringify([t.state, t.paypal]) !== before) await save(t);
  } catch {
    /* PayPal unreachable: keep what we have */
  }
}

/** A check past its deadline with no accepted photo releases its hold the next time anyone touches it. */
async function expireIfDue(t: PayTask) {
  if ((t.state === "open" || t.state === "unfunded") && Date.now() > Date.parse(t.deadline)) {
    try {
      await release(t, "The deadline passed with no accepted photo.");
    } catch {
      /* try again on the next touch */
    }
  }
}

// ---- Reads ---------------------------------------------------------------------------------------

/** Ask PayPal now: the hold, the capture and the payout by id, straight from PayPal. */
export async function askPayPal(id: string) {
  const t = await mustLoad(id);
  const api = payApi();
  const out: { mode: string; askedAt: string; authorization?: unknown; capture?: unknown; payout?: unknown; error?: string } = { mode: api.mode, askedAt: now() };
  try {
    if (t.paypal.authorizationId) {
      const a = await api.getAuthorization(t.paypal.authorizationId);
      out.authorization = { id: a.id, status: a.status, amount: `${a.amount.value} ${a.amount.currency_code}`, expires: a.expiration_time ?? null };
    }
    if (t.paypal.captureId) {
      const c = await api.getCapture(t.paypal.captureId);
      out.capture = { id: c.id, status: c.status, amount: `${c.amount.value} ${c.amount.currency_code}` };
    }
    if (t.paypal.payoutBatchId) {
      const p = await api.getPayout(t.paypal.payoutBatchId);
      out.payout = { batch: p.batchId, status: p.batchStatus, items: p.items.map((i) => ({ id: i.payout_item_id, status: i.transaction_status, amount: i.amount ?? null, error: i.error ?? null })) };
    }
  } catch (e) {
    out.error = ppMessage(e);
  }
  return out;
}

const maskEmail = (e: string) => e.replace(/^(.).*(@.*)$/, "$1•••$2");

/** What the planner sees (needs the owner key to act, not to look at their own list). */
export function plannerView(t: PayTask) {
  const { ownerKey: _k, session: _s, ...rest } = t;
  return { ...rest, advance: t.advance ? { ...t.advance, payeeEmail: maskEmail(t.advance.payeeEmail) } : null, attempts: t.attempts.map(({ sha256: _h, dhash: _d, ...a }) => ({ ...a, payeeEmail: maskEmail(a.payeeEmail) })) };
}

/** What the checker's page sees: the job, the pay, and the outcome of their photos. No keys, no emails, no ids. */
export function checkerView(t: PayTask) {
  return {
    id: t.id,
    state: t.state,
    mode: t.mode,
    areaName: t.areaName,
    label: t.modifier.label,
    kind: t.modifier.kind ?? null,
    geometry: t.modifier.geometry,
    expected: (({ items, photoTip }) => ({ items, photoTip }))(expectedEvidence(t.modifier)),
    payCents: finalPayCents(t),
    firstHalf: t.advance ? { cents: t.advance.payCents, status: t.advance.status } : null,
    payeeFixed: !!t.advance,
    deadline: t.deadline,
    attemptsLeft: Math.max(0, GATE.maxAttempts - t.attempts.length),
    attempts: t.attempts.map((a) => ({ n: a.n, at: a.at, gates: a.gates, verdict: a.reading?.verdict ?? null, reason: a.reading?.reason ?? null, modelNote: a.modelNote, decision: a.decision, person: a.person ?? null, coverageRequest: a.coverage?.request ?? null })),
    paid: t.state === "paid" ? { cents: finalPayCents(t), status: t.paypal.payoutItemStatus ?? null } : null,
    payout: t.state === "payout" ? { cents: finalPayCents(t), status: t.paypal.payoutItemStatus ?? t.paypal.payoutBatchStatus ?? null, failed: !!t.paypal.payoutError } : null,
  };
}

export async function getTask(id: string): Promise<PayTask> {
  return withLock(id, async () => {
    const t = await mustLoad(id);
    await expireIfDue(t);
    await refreshPayout(t);
    return t;
  });
}

/** The planner's own checks: only those whose owner key they hold. */
export async function listOwned(pairs: { id: string; key: string }[]): Promise<PayTask[]> {
  const out: PayTask[] = [];
  for (const p of pairs.slice(0, 50)) {
    if (!isTaskId(p?.id)) continue;
    const found = await load(p.id);
    if (!found || !sameKey(found.ownerKey, p.key)) continue;
    out.push(found.state === "payout" ? await getTask(found.id) : found);
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
