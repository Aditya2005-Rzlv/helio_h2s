// Outcome contract: the server side. Holds the money for one plan change in tranches and
// releases each tranche only after its outcome is proved and the planner approves it.
// "Working" has one tranche per required passing visit (contractRules.ts, "Repeat visits"); every
// photo for it is read by two readers that must agree and passes the integrity checks in
// lib/next/evidence.ts before it counts.
//
// SANDBOX ONLY. Every PayPal call goes through payApi() in ./paypal, which refuses any environment
// other than the PayPal sandbox and falls back to a simulated client without credentials.
//
// One hold per tranche is placed when the contract is made. The PayPal client in ./paypal
// captures an authorization in full and as its final capture, so one hold cannot be drawn down in
// parts; a hold per tranche gives the same result and lets an unmet tranche be released on its own.
//
// Rules that hold everywhere in this file:
//   • Whether an outcome is proved is decided here, from data the server reads itself: a site check's
//     stored reading, a photo read against the in-use evidence list, a vote's stored tallies. The
//     caller supplies references (a check id, a vote id, a photo), never a result.
//   • Every PayPal write has a deterministic request id and is followed by a read-back; only the
//     read-back changes a tranche. A retry of any step is therefore safe.
//   • A tranche changes state only through `move`, which checks the table in contractRules.ts.
//   • Acting on a contract needs its owner key.
//
// Storage is one JSON file per contract under .data/contracts (or CONTRACT_DATA_DIR). That is right
// for a single server; a deployment with several instances needs a shared store.

import { promises as fs } from "fs";
import path from "path";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import type { ExpectedEvidence, Verdict } from "@/lib/next/builtCheck";
import { assemble, BUILT_CHECK_MODEL, builtCheckRequestBody, parseBuiltCheck, pickModifier, sniffImage, validatePhoto, type BuiltCheckResponse, type CheckModifier, type Outcome, type PhotoType } from "@/lib/next/builtCheckRun";
import { geminiText } from "@/lib/next/translate";
import { load as loadConsult } from "@/lib/next/consult/store";
import { tally } from "@/lib/next/consult/rules";
import { authFrom, payApi, PayPalError, toCents } from "./paypal";
import { looksLikeEmail, payoutOutcome, usd } from "./rules";
import { getTask, PayError, readPhoto, type PayTask } from "./service";
import { parseVendorCheckRecord, type VendorCheckRecord } from "@/lib/next/vendorCheck";
import {
  acceptanceProof, canMoveMilestone, CONTRACT_AMOUNT, CONTRACT_AMOUNT_NOTE, CONTRACT_RULES_VERSION, contractRequestIds, inUseEvidence, MILESTONE_STATE_WORDS, MILESTONES, milestoneNumber,
  photoProof, proofNeeded, splitCents, validTotal, ACCEPTANCE, type MilestoneId, type MilestoneNumber, type MilestoneState,
} from "./contractRules";
import { trancheNumber, contractProgress, nextEligibleVisit, parseVisitTerms, tranchePlan, VISIT_RULES, visitTerms } from "./contractRules";
import { addPhoto, dualView, photoOutcome, visitFor, visitView, type Visit } from "./contractVisits";
import { cleanGeometry } from "./service";
import { geminiReader, toReading } from "@/lib/next/builtCheckRun";
import { combineReadings, READERS, type ReaderSpec } from "@/lib/next/dualRead";
import { blockingChecks, captureContext, integrityChecks, parseCaptureMeta, type HashRecord } from "@/lib/next/evidence";
import { analysePhoto, hashRecords, recordHash, submitterTag, type AnalysedPhoto } from "@/lib/next/evidenceServer";
import type { ModifierGeometry } from "@/lib/compass/world/types";

export type Evidence =
  | { type: "site_check"; at: string; taskId: string; attempt: number; photoSha256: string; verdict: Verdict; reason: string; readAgainst: "built" | "in_use"; /** The visit that proved it, on a "Working" tranche. */ visit?: number }
  | { type: "photo"; at: string; photoSha256: string; verdict: Verdict; reason: string; seen: string[]; readAgainst: "in_use"; visit?: number }
  | { type: "consult"; at: string; consultId: string; support: number; oppose: number; votes: number; supportShare: number };

export interface Milestone {
  n: MilestoneNumber;
  id: MilestoneId;
  title: string;
  sharePct: number;
  cents: number;
  /** Which passing visit proves this tranche (1-based). Only on "Working" tranches of a repeat-visit contract. */
  pass?: number;
  state: MilestoneState;
  /** The proof on record, as the server read it. Null until the outcome is proved. */
  evidence: Evidence | null;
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
}

export interface Contract {
  id: string;
  ownerKey: string;
  createdAt: string;
  areaId: string;
  areaName: string;
  year: number;
  modifier: CheckModifier;
  totalCents: number;
  currency: "USD";
  amountNote: string;
  payeeEmail: string;
  /** "sandbox": PayPal's sandbox. "simulated": no PayPal call was made at all. */
  mode: "sandbox" | "simulated";
  /** True once every tranche's hold was placed and read back. Nothing can be approved before that. */
  funded: boolean;
  fundingError: string | null;
  rules: string;
  milestones: Milestone[];
  events: { at: string; text: string }[];
  /**
   * Passing visits "Working" needs before the contract closes, and the least days between them.
   * Absent on contracts stored before repeat visits existed; those need one visit (see visitTerms).
   */
  requiredPasses?: number;
  minDaysBetween?: number;
  /** Every visit made to show the change in use: its photos, both readers' verdicts, the integrity checks. */
  visits?: Visit[];
  /** Where the change is, when the browser sent it at creation. Used only to compare a photo's position. */
  site?: ModifierGeometry;
  /**
   * Optional: the vendor screening result and the decision a person recorded on it, as the planner's
   * browser sent it. Checked for shape only; the server did not re-run the screening. No contract
   * rule reads it.
   */
  vendorCheck?: VendorCheckRecord;
  /**
   * Present only when the attached screening says "do not proceed" and a named person chose to
   * go ahead anyway. Recorded as typed: HELIOS has no accounts, so the name is not verified.
   */
  vendorOverride?: VendorOverride;
}

/** A named person's reason for contracting a vendor screened "do not proceed". */
export interface VendorOverride {
  name: string;
  reason: string;
  at: string;
}
export const VENDOR_OVERRIDE_LIMITS = { nameMax: 80, reasonMin: 10, reasonMax: 280 } as const;

/** Shape check for an override: a name and a reason of sensible length, control characters removed. */
export function parseVendorOverride(x: unknown): { name: string; reason: string } | null {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const clean = (v: unknown) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim() : "");
  const name = clean((x as Record<string, unknown>).name);
  const reason = clean((x as Record<string, unknown>).reason);
  if (!name || name.length > VENDOR_OVERRIDE_LIMITS.nameMax) return null;
  if (reason.length < VENDOR_OVERRIDE_LIMITS.reasonMin || reason.length > VENDOR_OVERRIDE_LIMITS.reasonMax) return null;
  return { name, reason };
}

export class ContractError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

// ---- Store ---------------------------------------------------------------------------------------

const ID_RE = /^[a-f0-9]{20,40}$/;
export const isContractId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);
const dir = () => process.env.CONTRACT_DATA_DIR || path.join(process.cwd(), ".data", "contracts");
const file = (id: string) => path.join(dir(), `${id}.json`);

async function save(c: Contract) {
  await fs.mkdir(dir(), { recursive: true });
  const tmp = `${file(c.id)}.${randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(c));
  await fs.rename(tmp, file(c.id));
}

async function load(id: string): Promise<Contract | null> {
  if (!isContractId(id)) return null;
  try {
    return JSON.parse(await fs.readFile(file(id), "utf8")) as Contract;
  } catch {
    return null;
  }
}

async function mustLoad(id: string): Promise<Contract> {
  const c = await load(id);
  if (!c) throw new ContractError("Contract not found.", 404);
  return c;
}

// One writer per contract at a time, so two requests cannot both capture or both pay a tranche.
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
const note = (c: Contract, text: string) => c.events.push({ at: now(), text });
function move(c: Contract, m: Milestone, to: MilestoneState, why: string) {
  if (!canMoveMilestone(m.state, to)) throw new ContractError(`"${m.title}" is "${m.state}" and cannot become "${to}".`, 409);
  m.state = to;
  note(c, `${m.title}: ${why}`);
}

function sameKey(a: string, b: unknown): boolean {
  if (typeof b !== "string" || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
function requireOwner(c: Contract, key: unknown) {
  if (!sameKey(c.ownerKey, key)) throw new ContractError("Only the planner who made this contract can do that.", 403);
}
function milestoneOf(c: Contract, n: unknown): Milestone {
  const num = c.milestones.length > 3 ? trancheNumber(n, c.milestones.length) : milestoneNumber(n);
  const m = num ? c.milestones.find((x) => x.n === num) : undefined;
  if (!m) throw new ContractError(c.milestones.length > 3 ? `milestone must be a whole number, 1 to ${c.milestones.length}` : "milestone must be 1, 2 or 3");
  return m;
}

const ppMessage = (e: unknown) => (e instanceof PayPalError ? `PayPal: ${e.message}` : e instanceof Error ? e.message : String(e));
const asContractError = (e: unknown) => new ContractError(ppMessage(e), e instanceof ContractError ? e.status : 502);

// ---- Create and hold -----------------------------------------------------------------------------

/** Place one tranche's hold and read it back. */
async function hold(c: Contract, m: Milestone): Promise<void> {
  const api = payApi();
  const ids = contractRequestIds(c.id, m.n);
  if (!m.paypal.authorizationId) {
    let order = await api.createHoldOrder({ amountCents: m.cents, customId: `helios-contract:${c.id}:${m.n}`, description: `HELIOS outcome contract, ${m.title}: ${c.modifier.label}` }, ids.order);
    m.paypal.orderId = order.id;
    let auth = authFrom(order);
    if (!auth && ["APPROVED", "CREATED", "SAVED"].includes(order.status)) {
      order = await api.authorizeOrder(order.id, ids.authorize);
      auth = authFrom(order);
    }
    if (!auth) throw new ContractError(`PayPal order ${order.id} is ${order.status} with no hold.`, 502);
    m.paypal.authorizationId = auth.id;
  }
  const read = await api.getAuthorization(m.paypal.authorizationId);
  m.paypal.authorizationStatus = read.status;
  m.paypal.heldCents = toCents(read.amount);
  m.paypal.holdExpires = read.expiration_time;
  if (read.status !== "CREATED") throw new ContractError(`PayPal reports the hold for "${m.title}" as ${read.status}.`, 502);
  if (m.paypal.heldCents !== m.cents || read.amount.currency_code !== "USD") {
    await api.voidAuthorization(read.id, ids.voidMismatch);
    m.paypal.authorizationStatus = "VOIDED";
    throw new ContractError(`PayPal held ${read.amount.value} ${read.amount.currency_code} for "${m.title}", not ${usd(m.cents)}; the hold was released.`, 502);
  }
}

/** Release one tranche's hold and read it back. Only the read-back marks it released. */
async function releaseHold(c: Contract, m: Milestone, why: string): Promise<void> {
  if (m.paypal.captureId) throw new ContractError(`The hold for "${m.title}" was already captured and cannot be released.`, 409);
  if (m.paypal.authorizationId && m.paypal.authorizationStatus === "CREATED") {
    const api = payApi();
    await api.voidAuthorization(m.paypal.authorizationId, contractRequestIds(c.id, m.n).void);
    const read = await api.getAuthorization(m.paypal.authorizationId);
    m.paypal.authorizationStatus = read.status;
    if (read.status !== "VOIDED") throw new ContractError(`PayPal reports the hold for "${m.title}" as ${read.status}, not released.`, 502);
    move(c, m, "voided", `${why} PayPal released the hold of ${usd(m.cents)} (read back as ${read.status}).`);
  } else move(c, m, "voided", `${why} No money was held.`);
}

export async function createContract(input: { areaId: unknown; areaName: unknown; year: unknown; modifier: unknown; totalCents: unknown; payeeEmail: unknown; vendorCheck?: unknown; vendorOverride?: unknown; requiredPasses?: unknown; minDaysBetween?: unknown }): Promise<Contract> {
  const modifier = pickModifier(input.modifier);
  if (!modifier || !modifier.id) throw new ContractError("A plan change is required.");
  const year = Number(input.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new ContractError("year must be a whole number, 2000 to 2100");
  const totalCents = typeof input.totalCents === "string" && input.totalCents.trim() !== "" ? Number(input.totalCents) : input.totalCents;
  if (!validTotal(totalCents)) throw new ContractError(`The contract amount must be a whole number of US cents, ${CONTRACT_AMOUNT.minCents} to ${CONTRACT_AMOUNT.maxCents}.`);
  if (!looksLikeEmail(input.payeeEmail)) throw new ContractError("Enter the PayPal email that should be paid.");
  const vendorCheck = input.vendorCheck == null ? null : parseVendorCheckRecord(input.vendorCheck);
  if (input.vendorCheck != null && !vendorCheck) throw new ContractError("The vendor screening record is not in the expected form.");
  // A vendor screened "do not proceed" cannot be contracted unless a named person records why.
  const override = vendorCheck?.decision === "do not proceed" ? parseVendorOverride(input.vendorOverride) : null;
  if (vendorCheck?.decision === "do not proceed" && !override) {
    throw new ContractError(`The vendor screening for ${vendorCheck.vendor} was recorded as "do not proceed". To make this contract anyway, give your name and a reason of at least ${VENDOR_OVERRIDE_LIMITS.reasonMin} characters.`);
  }
  const api = payApi();
  const terms = parseVisitTerms({ requiredPasses: input.requiredPasses, minDaysBetween: input.minDaysBetween });
  if (!terms) throw new ContractError(`A contract needs ${VISIT_RULES.requiredPasses.min} to ${VISIT_RULES.requiredPasses.max} passing visits, ${VISIT_RULES.minDaysBetween.min} to ${VISIT_RULES.minDaysBetween.max} days apart.`);
  const site = cleanGeometry((input.modifier as { geometry?: unknown } | null)?.geometry);
  const plan = tranchePlan(totalCents, terms.requiredPasses);
  const c: Contract = {
    id: randomBytes(12).toString("hex"),
    ownerKey: randomBytes(18).toString("hex"),
    createdAt: now(),
    areaId: String(input.areaId ?? "").slice(0, 60),
    areaName: String(input.areaName ?? "").slice(0, 80),
    year,
    modifier,
    totalCents,
    currency: "USD",
    amountNote: CONTRACT_AMOUNT_NOTE,
    payeeEmail: input.payeeEmail.trim(),
    mode: api.mode,
    funded: false,
    fundingError: null,
    rules: CONTRACT_RULES_VERSION,
    milestones: plan.map((s) => ({ n: s.n, id: s.id, title: s.title, sharePct: s.sharePct, cents: s.cents, ...(s.pass ? { pass: s.pass } : {}), state: "pending", evidence: null, paypal: {} })),
    events: [],
    requiredPasses: terms.requiredPasses,
    minDaysBetween: terms.minDaysBetween,
    visits: [],
    ...(site ? { site } : {}),
    ...(vendorCheck ? { vendorCheck } : {}),
    ...(override ? { vendorOverride: { ...override, at: new Date().toISOString() } } : {}),
  };
  if (override) note(c, `Contract made although the vendor screening said "do not proceed". Override recorded by ${override.name} (name as typed, not verified): ${override.reason}`);
  if (vendorCheck) note(c, `Vendor screening attached as reported by the planner: ${vendorCheck.vendor}, score ${vendorCheck.score}, result "${vendorCheck.band}", confidence ${vendorCheck.confidence}. Decision recorded by a person: ${vendorCheck.decision}.`);
  note(c, `Contract made for "${c.modifier.label}" at ${usd(c.totalCents)}, in ${c.milestones.length} tranches: ${c.milestones.map((m) => `${m.title} ${usd(m.cents)}`).join(", ")}.${terms.requiredPasses > 1 ? ` "Working" needs ${terms.requiredPasses} passing visits at least ${terms.minDaysBetween} days apart; its share is split equally between them.` : ""}`);
  return withLock(c.id, async () => {
    try {
      for (const m of c.milestones) {
        await hold(c, m);
        note(c, `${m.title}: PayPal holds ${usd(m.paypal.heldCents ?? 0)} (authorization ${m.paypal.authorizationId}, read back as ${m.paypal.authorizationStatus}).`);
      }
      c.funded = true;
      await save(c);
      return c;
    } catch (e) {
      c.fundingError = ppMessage(e);
      note(c, `The holds could not all be placed: ${c.fundingError} The contract is not active.`);
      // A contract with part of its money held is not a contract: release whatever was placed.
      for (const m of c.milestones) {
        try {
          await releaseHold(c, m, "The contract did not start.");
        } catch (inner) {
          note(c, `${m.title}: the hold could not be released (${ppMessage(inner)}). Cancel this tranche to try again.`);
        }
      }
      await save(c);
      throw asContractError(e);
    }
  });
}

// ---- Evidence ------------------------------------------------------------------------------------

export interface InUseReadInput {
  modifier: CheckModifier;
  year: number;
  expected: ExpectedEvidence;
  bytes: Uint8Array;
  mimeType: PhotoType;
  /** Which of the two readers is being asked. Each photo is read by both. */
  reader?: ReaderSpec;
}
export type InUseReader = (input: InUseReadInput) => Promise<Outcome<BuiltCheckResponse>>;

/**
 * Read one photo against the in-use evidence list. The same request, form and validation as the
 * built check (lib/next/builtCheckRun.ts), with the expected list swapped for the in-use one.
 */
const readWithGemini: InUseReader = async ({ modifier, year, expected, bytes, mimeType, reader }) => {
  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return { ok: false, status: 503, error: "No model is configured to read the photo, so it cannot prove this milestone." };
  // Always a live read: no replay name is passed, so a recorded answer can never decide a payment.
  return geminiReader({ modifier, year, expected, bytes, mimeType, reader: reader ?? READERS[0] }, { key });
};

let inUseReader: InUseReader = readWithGemini;
/** Tests swap the photo reader in, so no model is called. */
export const setInUseReader = (r: InUseReader | null) => {
  inUseReader = r ?? readWithGemini;
};

export interface EvidenceInput {
  milestone: unknown;
  /** A paid site check this browser ordered, with its owner key. */
  taskId?: unknown;
  taskKey?: unknown;
  /** A resident vote that includes this change. */
  consultId?: unknown;
  /** An uploaded photo ("Working" only). */
  photo?: { bytes: Uint8Array; mimeType: unknown; /** Capture time and position as the uploading device reported them. */ capture?: unknown };
}

/** A site check the caller owns, whose change is this contract's change, with its latest photo. */
async function ownedCheck(c: Contract, input: EvidenceInput): Promise<{ task: PayTask; attempt: PayTask["attempts"][number] }> {
  let task: PayTask;
  try {
    task = await getTask(String(input.taskId ?? ""));
  } catch (e) {
    if (e instanceof PayError && e.status === 404) throw new ContractError("That site check was not found.", 404);
    throw e;
  }
  if (!sameKey(task.ownerKey, input.taskKey)) throw new ContractError("That site check was not ordered from this browser.", 403);
  if (task.modifier.id !== c.modifier.id) throw new ContractError("That site check is for a different change.", 409);
  const attempt = task.attempts[task.attempts.length - 1];
  if (!attempt) throw new ContractError("That site check has no photo yet.", 409);
  return { task, attempt };
}

const refuse = async (c: Contract, m: Milestone, reason: string, status = 409): Promise<never> => {
  note(c, `${m.title}: proof not accepted. ${reason}`);
  await save(c);
  throw new ContractError(reason, status);
};

/**
 * Record proof for one milestone. The proof is read here, from the referenced check, vote or photo;
 * nothing the caller says about the outcome is used. Proof that does not meet the bar is refused and
 * the milestone stays as it was.
 */
export const attachEvidence = (id: string, ownerKey: unknown, input: EvidenceInput): Promise<Contract> =>
  withLock(id, async () => {
    const c = await mustLoad(id);
    requireOwner(c, ownerKey);
    const m = milestoneOf(c, input?.milestone);
    if (!c.funded) throw new ContractError("This contract is not active: its holds were not placed.", 409);
    if (m.state !== "pending") throw new ContractError(m.state === "voided" ? `"${m.title}" was cancelled.` : `"${m.title}" already has its proof.`, 409);

    if (m.id === "accepted") {
      const consult = await loadConsult(String(input.consultId ?? ""));
      if (!consult) throw new ContractError("That resident vote was not found.", 404);
      if (c.areaId && consult.areaId && consult.areaId !== c.areaId) throw new ContractError("That resident vote is for a different area.", 409);
      const row = tally(consult.changes, consult.votes).changes.find((t) => t.changeId === c.modifier.id);
      if (!row) throw new ContractError("That resident vote does not include this change.", 409);
      const proof = acceptanceProof(row);
      if (!proof.met) return refuse(c, m, proof.reason);
      m.evidence = { type: "consult", at: now(), consultId: consult.id, support: proof.support, oppose: proof.oppose, votes: proof.votes, supportShare: proof.supportShare };
      move(c, m, "proved", `${proof.reason} Read from vote ${consult.id}.`);
      await save(c);
      return c;
    }

    if (m.id === "built") {
      if (input.photo) throw new ContractError('"Built" is proved by a paid site check, not an uploaded photo.');
      const { task, attempt } = await ownedCheck(c, input);
      const proof = photoProof("built", { verdict: attempt.reading?.verdict ?? null, gates: attempt.gates, rejectedByPlanner: attempt.person?.action === "rejected" });
      if (!proof.met) return refuse(c, m, proof.reason);
      m.evidence = { type: "site_check", at: now(), taskId: task.id, attempt: attempt.n, photoSha256: attempt.sha256, verdict: "built", reason: attempt.reading?.reason ?? "", readAgainst: "built" };
      move(c, m, "proved", `${proof.reason} Read from site check ${task.id}, photo ${attempt.n}.`);
      await save(c);
      return c;
    }

    // "Working": photos from a later visit, read against the in-use evidence list by two readers.
    const built = c.milestones.find((x) => x.id === "built")!;
    if (built.state === "pending" || built.state === "voided") throw new ContractError('"Working" can be proved only after "Built" is proved.', 409);
    const before = c.milestones.find((x) => x.id === "working" && x.state === "pending");
    if (before && before.n !== m.n) throw new ContractError(`"${before.title}" must be proved first.`, 409);
    const visits = (c.visits ??= []);
    // The waiting period between passing visits is checked before anything is read.
    const gap = nextEligibleVisit(visits.filter((v) => v.result === "pass").map((v) => v.concludedAt ?? ""), visitTerms(c), now());
    if (!gap.eligible) return refuse(c, m, gap.reason);

    const expected = inUseEvidence(c.modifier);
    let bytes: Uint8Array, mimeType: PhotoType, source: { taskId: string; attempt: number } | null = null, gates: PayTask["attempts"][number]["gates"] = [], rejectedByPlanner = false;
    let submittedAt = now(), meta = parseCaptureMeta(null), geometry: ModifierGeometry | null = c.site ?? null;
    if (input.photo) {
      const photo = validatePhoto(input.photo.bytes, input.photo.mimeType);
      if (photo.ok === false) throw new ContractError(photo.error, photo.status);
      bytes = photo.value.bytes;
      mimeType = photo.value.mimeType;
      meta = parseCaptureMeta(input.photo.capture);
    } else {
      const { task, attempt } = await ownedCheck(c, input);
      const stored = await readPhoto(task.id, attempt.n);
      const kind = stored ? sniffImage(stored) : null;
      if (!stored || !kind) throw new ContractError("The photo of that site check could not be read.", 409);
      bytes = stored;
      mimeType = kind;
      source = { taskId: task.id, attempt: attempt.n };
      gates = attempt.gates;
      rejectedByPlanner = attempt.person?.action === "rejected";
      // The site check recorded when the photo arrived and where the device was.
      submittedAt = attempt.at;
      meta = parseCaptureMeta({ capturedAt: attempt.at, gps: attempt.gps });
      geometry = task.modifier.geometry ?? geometry;
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const builtPhoto = built.evidence && built.evidence.type === "site_check" ? built.evidence.photoSha256 : null;
    if (builtPhoto && builtPhoto === sha256) return refuse(c, m, 'This is the photo that proved "Built". "Working" needs a second, later photo.');
    const early = photoProof("working", { verdict: "built", gates, rejectedByPlanner });
    if (!early.met) return refuse(c, m, early.reason);

    let analysed: AnalysedPhoto;
    try {
      analysed = await analysePhoto(bytes);
    } catch {
      throw new ContractError("The photo could not be read.", 415);
    }
    const at = now();
    const visit = visitFor(visits, m.n, expected.items, at);
    const photoN = visit.photos.length + 1;
    const scope = `contract:${c.id}`, by = submitterTag(c.payeeEmail);
    // A site check's photo is already on record under that check; that one record is the photo itself, not a reuse.
    const ignore = source ? (r: HashRecord) => r.scope === `check:${source!.taskId}` && r.ref === `attempt:${source!.attempt}` : undefined;
    const checkInput = { fingerprint: analysed, pixels: analysed.pixels, detail: analysed.detail, context: captureContext({ submittedAt, meta, exif: analysed.exif, exifPresent: analysed.hasExif, geometry }), earlier: await hashRecords(), reuse: { scope, visit: visit.n, by, ignore } };
    const record = { n: photoN, at, sha256: analysed.sha256, dhash: analysed.dhash, source: source ? ("site_check" as const) : ("upload" as const) };

    // A photo used before is turned away without asking any reader.
    const pre = integrityChecks(checkInput);
    if (blockingChecks(pre).length) {
      const o = photoOutcome(pre, null);
      addPhoto(visit, { ...record, integrity: pre, dual: null, ...o }, expected.items, at);
      return refuse(c, m, `The photo was not accepted. ${o.triggers[0]}`);
    }
    await recordHash({ sha256: analysed.sha256, dhash: analysed.dhash, scope, visit: visit.n, by, at, ref: `visit:${visit.n}:photo:${photoN}` });

    // Two readers, asked at the same time. A reader that throws or fails is a failed reading, never a pass.
    const readings = await Promise.all(
      READERS.map(async (reader) => {
        try {
          return toReading(reader, await inUseReader({ modifier: c.modifier, year: c.year, expected, bytes, mimeType, reader }), expected.items.length);
        } catch (e) {
          return toReading(reader, null, expected.items.length, e instanceof Error ? e.message : String(e));
        }
      })
    );
    const dual = combineReadings(expected.items, readings[0], readings[1]);
    const integrity = integrityChecks({ ...checkInput, screenAnswers: readings.map((r) => (r.ok ? r.screenOrPrint : null)) });
    const o = photoOutcome(integrity, dual);
    addPhoto(visit, { ...record, integrity, dual: dualView(dual), ...o }, expected.items, at);

    if (o.outcome === "needs_review") return refuse(c, m, `Needs review by a person; this photo does not count towards the visit. ${o.triggers.join(" ")}`);
    if (o.outcome === "not_shown") return refuse(c, m, `${photoProof("working", { verdict: "not_visible" }).reason} Visit ${visit.n} is recorded as failed; nothing already released is affected.`);
    if (o.outcome === "unreadable") return refuse(c, m, photoProof("working", { verdict: "cannot_judge" }).reason);
    if (visit.result !== "pass") {
      // Accepted, but the visit has not shown everything yet: say what is still needed instead of passing in part.
      note(c, `${m.title}: photo ${photoN} of visit ${visit.n} accepted. ${visit.coverage.request ?? ""}`);
      await save(c);
      return c;
    }
    const read = readings.find((r) => r.ok);
    const reason = read && read.ok ? read.reason : "", seen = read && read.ok ? read.seen : [];
    m.evidence = source
      ? { type: "site_check", at, taskId: source.taskId, attempt: source.attempt, photoSha256: sha256, verdict: "built", reason, readAgainst: "in_use", visit: visit.n }
      : { type: "photo", at, photoSha256: sha256, verdict: "built", reason, seen, readAgainst: "in_use", visit: visit.n };
    move(c, m, "proved", `${photoProof("working", { verdict: "built" }).reason} Visit ${visit.n} passed: every expected item was shown and both readers agree. ${source ? `Read from site check ${source.taskId}, photo ${source.attempt}` : "Read from an uploaded photo"}, against the in-use list.`);
    await save(c);
    return c;
  });

// ---- Approve: capture, pay out, read back ----------------------------------------------------------

/** Read one tranche's payout back from PayPal; only this moves it to "paid" or "payout_failed". */
async function settlePayout(c: Contract, m: Milestone): Promise<void> {
  if (!m.paypal.payoutBatchId || (m.state !== "released" && m.state !== "payout_failed")) return;
  const p = await payApi().getPayout(m.paypal.payoutBatchId);
  const item = p.items[0];
  m.paypal.payoutBatchStatus = p.batchStatus;
  m.paypal.payoutItemStatus = item?.transaction_status;
  const outcome = payoutOutcome(item?.transaction_status, p.batchStatus);
  if (outcome === "paid") {
    m.paypal.payoutError = undefined;
    move(c, m, "paid", `PayPal confirmed the payout of ${usd(m.cents)} (batch ${p.batchId}, item ${item?.transaction_status}).`);
  } else if (outcome === "failed") {
    const why = `PayPal did not pay the payee (batch ${p.batchStatus}, item ${item?.transaction_status ?? "none"}${item?.error ? `: ${item.error}` : ""}).`;
    m.paypal.payoutError = why;
    if (m.state !== "payout_failed") move(c, m, "payout_failed", `${why} The hold was captured; the payout can be sent again.`);
  }
}

/** The vote can move after the proof was recorded. Before any money is captured, read it again. */
async function recheckAcceptance(c: Contract, m: Milestone): Promise<void> {
  if (m.id !== "accepted" || m.state !== "proved" || m.paypal.captureId || m.evidence?.type !== "consult") return;
  const consult = await loadConsult(m.evidence.consultId);
  // A vote that has ended and been removed can no longer change; the recorded reading stands.
  if (!consult) return;
  const row = tally(consult.changes, consult.votes).changes.find((t) => t.changeId === c.modifier.id);
  const proof = acceptanceProof(row ?? { support: 0, oppose: 0 });
  if (proof.met) {
    m.evidence = { ...m.evidence, at: now(), support: proof.support, oppose: proof.oppose, votes: proof.votes, supportShare: proof.supportShare };
    return;
  }
  m.evidence = null;
  move(c, m, "pending", `the vote no longer meets the bar. ${proof.reason} Nothing was released.`);
  await save(c);
  throw new ContractError(`The vote no longer meets the bar. ${proof.reason}`, 409);
}

/**
 * Approve one proved tranche: capture its hold, read the capture back, send the payout, read that
 * back. Each step is safe to repeat. Calling it again while the payout is unconfirmed re-reads it,
 * and after a failed payout sends a fresh one. Other tranches are never touched.
 */
export const approveMilestone = (id: string, ownerKey: unknown, milestone: unknown): Promise<Contract> =>
  withLock(id, async () => {
    const c = await mustLoad(id);
    requireOwner(c, ownerKey);
    const m = milestoneOf(c, milestone);
    if (m.state === "paid") return c;
    if (m.state === "pending") throw new ContractError(`"${m.title}" has no proof yet, so it cannot be approved.`, 409);
    if (m.state === "voided") throw new ContractError(`"${m.title}" was cancelled and its hold released.`, 409);
    if (!m.evidence) throw new ContractError(`"${m.title}" has no proof on record.`, 409);
    await recheckAcceptance(c, m);

    const api = payApi();
    const ids = contractRequestIds(c.id, m.n);
    try {
      if (m.state === "proved") {
        if (!m.paypal.captureId) {
          const cap = await api.captureAuthorization(m.paypal.authorizationId!, ids.capture);
          m.paypal.captureId = cap.id;
          await save(c);
        }
        const cap = await api.getCapture(m.paypal.captureId!);
        m.paypal.captureStatus = cap.status;
        m.paypal.capturedCents = toCents(cap.amount);
        if (cap.status !== "COMPLETED") throw new ContractError(`PayPal reports the capture as ${cap.status}; the payee has not been paid.`, 502);
        if (m.paypal.capturedCents !== m.cents) throw new ContractError(`PayPal captured ${cap.amount.value} ${cap.amount.currency_code}, not ${usd(m.cents)}; the payout was not sent.`, 502);
        m.paypal.authorizationStatus = "CAPTURED";
        move(c, m, "released", `approved. PayPal captured ${usd(m.paypal.capturedCents)} (capture ${cap.id}, read back as ${cap.status}).`);
        await save(c);
      }
      // A batch PayPal failed is finished: the next try needs a new batch id.
      if (m.state === "payout_failed" && m.paypal.payoutBatchId) {
        m.paypal.payoutBatchId = undefined;
        m.paypal.payoutError = undefined;
        m.paypal.payoutTry = (m.paypal.payoutTry ?? 1) + 1;
      }
      if (!m.paypal.payoutBatchId) {
        const n = m.paypal.payoutTry ?? 1;
        m.paypal.payoutTry = n;
        const batch = ids.payout(n);
        const p = await api.createPayout({ senderBatchId: batch, senderItemId: batch, receiverEmail: c.payeeEmail, amountCents: m.cents, note: `HELIOS outcome contract, ${m.title}: ${c.modifier.label}`.slice(0, 200) });
        m.paypal.payoutBatchId = p.batchId;
        m.paypal.payoutBatchStatus = p.batchStatus;
        if (m.state === "payout_failed") move(c, m, "released", `payout sent again (try ${n}, batch ${p.batchId}).`);
        else note(c, `${m.title}: payout of ${usd(m.cents)} requested (batch ${p.batchId}).`);
        await save(c);
      }
      await settlePayout(c, m);
    } catch (e) {
      note(c, `${m.title}: payment step failed: ${ppMessage(e)} Nothing was repeated; approve again to continue.`);
      await save(c);
      throw asContractError(e);
    }
    await save(c);
    return c;
  });

// ---- Void ----------------------------------------------------------------------------------------

/**
 * Cancel tranches whose outcome has not been proved, releasing their holds. With a milestone number,
 * only that tranche; without one, every tranche still waiting for proof. A proved, released or paid
 * tranche is never cancelled here.
 */
export const voidMilestones = (id: string, ownerKey: unknown, milestone?: unknown): Promise<Contract> =>
  withLock(id, async () => {
    const c = await mustLoad(id);
    requireOwner(c, ownerKey);
    const one = milestone === undefined || milestone === null || milestone === "" ? null : milestoneOf(c, milestone);
    if (one && one.state === "voided") return c;
    if (one && one.state !== "pending") throw new ContractError(`"${one.title}" already has its proof and cannot be cancelled.`, 409);
    const targets = one ? [one] : c.milestones.filter((m) => m.state === "pending");
    try {
      for (const m of targets) await releaseHold(c, m, "The planner cancelled this tranche.");
    } catch (e) {
      await save(c);
      throw asContractError(e);
    }
    await save(c);
    return c;
  });

// ---- Reads ---------------------------------------------------------------------------------------

/** While a payout is unconfirmed, any read of the contract asks PayPal again. */
async function refreshPayouts(c: Contract): Promise<void> {
  const waiting = c.milestones.filter((m) => m.state === "released" && m.paypal.payoutBatchId);
  if (!waiting.length) return;
  const before = JSON.stringify(c.milestones);
  for (const m of waiting) {
    try {
      await settlePayout(c, m);
    } catch {
      /* PayPal unreachable: keep what we have */
    }
  }
  if (JSON.stringify(c.milestones) !== before) await save(c);
}

export const getContract = (id: string, ownerKey: unknown): Promise<Contract> =>
  withLock(id, async () => {
    const c = await mustLoad(id);
    requireOwner(c, ownerKey);
    await refreshPayouts(c);
    return c;
  });

/** The planner's own contracts: only those whose owner key they hold. Newest first. */
export async function listOwnedContracts(pairs: { id: string; key: string }[]): Promise<Contract[]> {
  const out: Contract[] = [];
  for (const p of pairs.slice(0, 50)) {
    if (!isContractId(p?.id)) continue;
    const found = await load(p.id);
    if (!found || !sameKey(found.ownerKey, p.key)) continue;
    out.push(found.milestones.some((m) => m.state === "released") ? await getContract(found.id, p.key) : found);
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const maskEmail = (e: string) => e.replace(/^(.).*(@.*)$/, "$1•••$2");

/** What the browser gets: no owner key, no photo hashes, the payee email masked. */
export function contractView(c: Contract) {
  const { ownerKey: _k, ...rest } = c;
  const expected = inUseEvidence(c.modifier);
  const terms = visitTerms(c), visits = c.visits ?? [];
  // A "Working" tranche proved before visits were recorded still counts as its one passing visit.
  const unrecorded = c.milestones.filter((m) => m.id === "working" && m.state !== "pending" && m.state !== "voided" && !visits.some((v) => v.result === "pass" && v.tranche === m.n)).map((m) => ({ result: "pass" as const, concludedAt: m.evidence?.at ?? null }));
  return {
    ...rest,
    requiredPasses: terms.requiredPasses,
    minDaysBetween: terms.minDaysBetween,
    progress: contractProgress([...unrecorded, ...visits], terms),
    visits: visits.map((v) => {
      const t = c.milestones.find((m) => m.n === v.tranche);
      const released = v.result === "pass" && !!t && (t.state === "released" || t.state === "paid" || t.state === "payout_failed");
      return { ...visitView(v), trancheTitle: t?.title ?? "", releasedCents: released ? t!.paypal.capturedCents ?? 0 : 0, payoutConfirmed: v.result === "pass" && t?.state === "paid" };
    }),
    modifier: { id: c.modifier.id, label: c.modifier.label, kind: c.modifier.kind ?? null },
    payeeEmail: maskEmail(c.payeeEmail),
    paidCents: c.milestones.filter((m) => m.state === "paid").reduce((s, m) => s + m.cents, 0),
    inUse: { items: expected.items, photoTip: expected.photoTip },
    acceptance: ACCEPTANCE,
    milestones: c.milestones.map((m) => {
      const evidence = m.evidence && m.evidence.type !== "consult" ? (({ photoSha256: _h, ...e }) => e)(m.evidence) : m.evidence;
      return { ...m, evidence, stateWords: MILESTONE_STATE_WORDS[m.state], proofNeeded: proofNeeded(m.id, c.modifier) };
    }),
  };
}
export type ContractView = ReturnType<typeof contractView>;
