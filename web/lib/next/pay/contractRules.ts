// Outcome contract: the rules. Pure code, no network, no file system, no model.
//
// A contract pays for one plan change in tranches. Each tranche is released only when its
// outcome has been proved from evidence the server reads itself:
//   1. Built                 a site photo check on the change reads "built"
//   2. Working               later photos show the change in use, on one or more separate visits
//                            (see "Repeat visits" below; one tranche per required passing visit)
//   3. Accepted by residents the change's support in a resident vote is high enough
// A person still approves every release. The model never sets an amount, a payee or a state.

import type { WorldModifier } from "@/lib/compass/world/types";
import type { ExpectedEvidence, Verdict } from "@/lib/next/builtCheck";
import { KIND_META, kindOf, type ModifierKind } from "@/lib/next/kinds";
import type { Gate } from "./rules";

export const CONTRACT_RULES_VERSION = "contract-rules-2026-11-29";

/** The whole contract, in US cents. A small test amount that stands in for the real contract value. */
export const CONTRACT_AMOUNT = { minCents: 300, maxCents: 5000, defaultCents: 2000 } as const;
export const CONTRACT_AMOUNT_NOTE = "A small PayPal test amount in US cents. It stands in for the contract value and is not the modelled cost of the change.";

export type MilestoneId = "built" | "working" | "accepted";
/**
 * 1-based tranche number. A contract that needs one passing visit has tranches 1 to 3, as before.
 * A contract that needs N passing visits has 2 + N: Built, one "Working" tranche per visit, Accepted.
 */
export type MilestoneNumber = number;

export interface MilestoneSpec {
  n: MilestoneNumber;
  id: MilestoneId;
  title: string;
  sharePct: number;
}

export const MILESTONES: readonly MilestoneSpec[] = [
  { n: 1, id: "built", title: "Built", sharePct: 25 },
  { n: 2, id: "working", title: "Working", sharePct: 50 },
  { n: 3, id: "accepted", title: "Accepted by residents", sharePct: 25 },
];

export const milestoneNumber = (x: unknown): MilestoneNumber | null => (x === 1 || x === 2 || x === 3 ? x : x === "1" || x === "2" || x === "3" ? (Number(x) as MilestoneNumber) : null);

/** A tranche number from 1 to `count`, given as a number or a string of digits; null otherwise. */
export function trancheNumber(x: unknown, count: number): MilestoneNumber | null {
  const n = typeof x === "number" ? x : typeof x === "string" && /^\d{1,2}$/.test(x) ? Number(x) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= count ? n : null;
}

// ---- Amounts -----------------------------------------------------------------------------------

export const validTotal = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= CONTRACT_AMOUNT.minCents && x <= CONTRACT_AMOUNT.maxCents;

/**
 * Split a total into whole cents by percentage shares, so the parts always add up to the total.
 * Each part is rounded down; the cents left over go to the parts that lost the largest fraction,
 * earliest first on a tie.
 */
export function splitCents(totalCents: number, sharesPct: readonly number[] = MILESTONES.map((m) => m.sharePct)): number[] {
  const whole = sharesPct.reduce((s, p) => s + p, 0);
  const exact = sharesPct.map((p) => (totalCents * p) / whole);
  const parts = exact.map(Math.floor);
  let left = totalCents - parts.reduce((s, c) => s + c, 0);
  const order = exact.map((e, i) => ({ i, lost: e - parts[i] })).sort((a, b) => b.lost - a.lost || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    parts[o.i]++;
    left--;
  }
  return parts;
}

// ---- Milestone states --------------------------------------------------------------------------

/**
 * pending → proved → released → paid.   released → payout_failed → released (payout sent again).
 * pending → voided (its hold is released).   proved → pending (the vote fell below the bar before approval).
 * "released": the tranche's hold is captured and PayPal has not confirmed the payout yet.
 * A tranche becomes "paid" only when PayPal reports the payout item as SUCCESS.
 */
export type MilestoneState = "pending" | "proved" | "released" | "paid" | "payout_failed" | "voided";

const NEXT: Record<MilestoneState, MilestoneState[]> = {
  pending: ["proved", "voided"],
  proved: ["released", "pending"],
  released: ["paid", "payout_failed"],
  payout_failed: ["released", "paid"],
  paid: [],
  voided: [],
};

export const canMoveMilestone = (from: MilestoneState, to: MilestoneState) => NEXT[from].includes(to);

export const MILESTONE_STATE_WORDS: Record<MilestoneState, string> = {
  pending: "Waiting for proof",
  proved: "Proved, waiting for your approval",
  released: "Released; payout not confirmed yet",
  paid: "Paid (PayPal confirmed the payout)",
  payout_failed: "Payout failed; the payee was not paid",
  voided: "Cancelled; the hold was released",
};

// ---- What "in use" looks like --------------------------------------------------------------------

const IN_USE_TIP = "Photograph it in daylight while it is being used, from far enough back to show the people or activity.";

/** What a photo should show when the change is not just built but being used. First item is the main one. */
const IN_USE: Partial<Record<ModifierKind, { items: string[]; photoTip?: string }>> = {
  rooftop_farm: { items: ["crops growing in the beds", "people tending or harvesting the crops", "crates or trays of harvested produce"], photoTip: "Photograph the beds from the roof access door while someone is working on them, so the crops and the crates are in view." },
  trees: { items: ["trees in leaf with a canopy that casts shade on the path", "people walking in the shade under the trees", "no dead, missing or fallen trees along the row"] },
  cycle_lane: { items: ["people cycling in the lane", "the lane clear of parked vehicles and obstructions"] },
  covered_walkway: { items: ["people walking under the roof", "the path open and clear from end to end"] },
  walk_link: { items: ["people walking on the path", "the path open, with no barriers or hoarding across it"] },
  car_free: { items: ["people walking, sitting or cycling in the street space", "no through traffic on the closed section"] },
  bus_priority: { items: ["a bus travelling in the bus lane", "the bus lane clear of other vehicles"] },
  link_bridge: { items: ["people crossing the bridge on foot or by bicycle", "both approaches open, with no barriers"] },
  solar: { items: ["clean, unshaded panels with cabling connected", "an inverter or meter display that is switched on"] },
  ev_charging: { items: ["a vehicle plugged in and charging", "charger screens or status lights switched on"] },
  battery: { items: ["status lights or a display that is switched on", "the enclosure closed and intact, with cables connected"] },
  bus_stop: { items: ["people waiting at the stop", "a bus stopped at the bay or route information on display"] },
  mobility_hub: { items: ["bicycles docked or being taken from the racks", "people waiting in the sheltered area"] },
  road_to_green: { items: ["established planting where the road lane used to be", "people walking or cycling on the new path"] },
  congestion_zone: { items: ["gantry equipment and signs switched on", "vehicles passing under the gantry"] },
  new_road: { items: ["vehicles travelling on the road", "both ends open to traffic, with no barriers or hoarding across them"] },
  mrt_station: { items: ["the station entrance open, with people entering or leaving", "signs and lights at the entrance switched on"] },
};

const IN_USE_DEFAULT: { items: string[]; photoTip?: string } = { items: ["people using it for its purpose", "no hoarding, barriers or construction equipment around it", "signs of regular use, such as wear, equipment or stock in place"] };

/**
 * The evidence list for the "Working" milestone: what a photo should show when this change is in
 * use. Shaped like the built check's own list, so the same prompt and form can read the photo;
 * the verdict "built" then means a clear yes to the in-use question.
 */
export function inUseEvidence(modifier: Pick<WorldModifier, "effects" | "kind">): ExpectedEvidence {
  const kind = kindOf(modifier);
  const row = IN_USE[kind] ?? IN_USE_DEFAULT;
  const label = KIND_META[kind].label;
  return {
    kind,
    kindLabel: `${label}, in use`,
    items: row.items,
    photoTip: row.photoTip ?? IN_USE_TIP,
    question: `is this ${label.toLowerCase()} visibly in use and working in this photo, not just built?`,
  };
}

// ---- Proof (code decides; the caller supplies readings, never a result) --------------------------

export interface ProofResult {
  met: boolean;
  reason: string;
}

/**
 * Whether a photo reading proves a milestone. `verdict` is the model's reading against the
 * milestone's own evidence list, or null when no model read the photo.
 */
export function photoProof(milestone: "built" | "working", input: { verdict: Verdict | null; gates?: Pick<Gate, "label" | "detail" | "result">[]; rejectedByPlanner?: boolean }): ProofResult {
  const failed = (input.gates ?? []).filter((g) => g.result === "reject");
  if (failed.length) return { met: false, reason: `The photo failed a check in code: ${failed[0].label}. ${failed[0].detail}` };
  if (input.rejectedByPlanner) return { met: false, reason: "The planner rejected that photo." };
  if (input.verdict == null) return { met: false, reason: "No model read the photo, so it proves nothing yet." };
  if (input.verdict === "built") return { met: true, reason: milestone === "built" ? "The site photo reads as built." : "The photo shows the change in use." };
  const what = milestone === "built" ? "built" : "in use";
  const words: Record<Exclude<Verdict, "built">, string> = {
    partly_built: `The photo shows the change only partly ${what}.`,
    not_visible: `The photo does not show the change ${what}.`,
    cannot_judge: "The photo cannot be judged; a clearer one is needed.",
  };
  return { met: false, reason: words[input.verdict] };
}

/** The bar for "Accepted by residents": at least half of the votes on the change support it, with at least five votes. */
export const ACCEPTANCE = { minSupportShare: 0.5, minVotes: 5 } as const;

export interface AcceptanceResult extends ProofResult {
  support: number;
  oppose: number;
  votes: number;
  supportShare: number;
}

export function acceptanceProof(tally: { support: number; oppose: number }): AcceptanceResult {
  const support = Math.max(0, Math.floor(tally.support)), oppose = Math.max(0, Math.floor(tally.oppose));
  const votes = support + oppose;
  const supportShare = votes ? support / votes : 0;
  const base = { support, oppose, votes, supportShare };
  const pct = Math.round(supportShare * 100);
  if (votes < ACCEPTANCE.minVotes) return { ...base, met: false, reason: `Only ${votes} ${votes === 1 ? "resident has" : "residents have"} voted on this change; at least ${ACCEPTANCE.minVotes} votes are needed.` };
  if (supportShare < ACCEPTANCE.minSupportShare) return { ...base, met: false, reason: `${pct}% of ${votes} votes support this change; at least ${Math.round(ACCEPTANCE.minSupportShare * 100)}% is needed.` };
  return { ...base, met: true, reason: `${pct}% of ${votes} votes support this change.` };
}

/** What each milestone needs, in one plain sentence for the planner. */
export function proofNeeded(id: MilestoneId, modifier: Pick<WorldModifier, "effects" | "kind">): string {
  if (id === "built") return "A paid site check on this change whose photo reads as built.";
  if (id === "working") return `A second photo that shows it in use: ${inUseEvidence(modifier).items.join("; ")}.`;
  return `A resident vote where at least ${Math.round(ACCEPTANCE.minSupportShare * 100)}% of votes on this change support it, with at least ${ACCEPTANCE.minVotes} votes.`;
}

// ---- PayPal request ids ----------------------------------------------------------------------------

/** Fixed per contract and tranche, so a retry of any write can never apply twice. */
export const contractRequestIds = (contractId: string, n: MilestoneNumber) => ({
  order: `oc-order-${contractId}-${n}`,
  authorize: `oc-auth-${contractId}-${n}`,
  capture: `oc-cap-${contractId}-${n}`,
  void: `oc-void-${contractId}-${n}`,
  voidMismatch: `oc-void-mismatch-${contractId}-${n}`,
  payout: (attempt: number) => `oc_${contractId}_${n}_${attempt}`,
});

// ---- Repeat visits ---------------------------------------------------------------------------------
//
// "Working" is not proved by one good day. A contract names how many passing visits it needs and
// how far apart they must be. The "Working" share is split into one tranche per visit, and each
// passing visit proves exactly one of them, in order. The contract closes only after the last one.
//
// Every figure in VISIT_RULES is an ASSUMPTION chosen as a starting point, not derived from data.

export const VISIT_RULES = {
  /** Passing visits a new contract needs. 1 reproduces the single-visit contract. */
  requiredPasses: { min: 1, max: 4, default: 2 },
  /** Least number of whole days between one passing visit and the next. */
  minDaysBetween: { min: 7, max: 180, default: 30 },
  /** Photos sent within this many hours of a visit's first photo belong to that visit. */
  visitWindowHours: 24,
  /** Most photos one visit may hold. */
  maxPhotosPerVisit: 6,
} as const;

export interface VisitTerms {
  requiredPasses: number;
  minDaysBetween: number;
}

/**
 * The terms of a stored contract. A contract saved before repeat visits existed has neither field
 * and behaves as it always did: one passing visit, no waiting period.
 */
export function visitTerms(c: { requiredPasses?: unknown; minDaysBetween?: unknown }): VisitTerms {
  const p = c.requiredPasses, d = c.minDaysBetween;
  const requiredPasses = typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= VISIT_RULES.requiredPasses.max ? p : 1;
  const minDaysBetween = requiredPasses > 1 && typeof d === "number" && Number.isInteger(d) && d >= 0 ? d : 0;
  return { requiredPasses, minDaysBetween };
}

/** The terms asked for at creation: defaults where nothing was given, null when a value is outside its bounds. */
export function parseVisitTerms(input: { requiredPasses?: unknown; minDaysBetween?: unknown }): VisitTerms | null {
  const whole = (x: unknown, fallback: number) => (x === undefined || x === null || x === "" ? fallback : typeof x === "string" && /^\d{1,4}$/.test(x.trim()) ? Number(x) : x);
  const p = whole(input.requiredPasses, VISIT_RULES.requiredPasses.default), d = whole(input.minDaysBetween, VISIT_RULES.minDaysBetween.default);
  if (typeof p !== "number" || !Number.isInteger(p) || p < VISIT_RULES.requiredPasses.min || p > VISIT_RULES.requiredPasses.max) return null;
  if (typeof d !== "number" || !Number.isInteger(d) || d < VISIT_RULES.minDaysBetween.min || d > VISIT_RULES.minDaysBetween.max) return null;
  return { requiredPasses: p, minDaysBetween: d };
}

/** Split whole cents into `parts` equal tranches; cents left over go to the earliest tranches, one each. */
export function splitEqual(cents: number, parts: number): number[] {
  const base = Math.floor(cents / parts), left = cents - base * parts;
  return Array.from({ length: parts }, (_, i) => base + (i < left ? 1 : 0));
}

export interface TrancheSpec extends MilestoneSpec {
  cents: number;
  /** Which passing visit proves this tranche (1-based). Set on "Working" tranches of a repeat-visit contract. */
  pass?: number;
}

/**
 * Every tranche of a contract, in order, adding up to the total to the cent.
 *
 * The split rule: the total is first divided 25 / 50 / 25 between Built, Working and Accepted
 * (splitCents). The Working amount is then divided into EQUAL tranches, one per required passing
 * visit (splitEqual). So with two visits a US$20.00 contract releases 5.00 on Built, 5.00 on each
 * passing visit and 5.00 on Accepted. Built and Accepted are the same whatever the number of visits.
 * With one required visit the result is exactly the three tranches of a single-visit contract.
 */
export function tranchePlan(totalCents: number, requiredPasses: number): TrancheSpec[] {
  const [built, working, accepted] = splitCents(totalCents);
  const [b, w, a] = MILESTONES;
  if (requiredPasses <= 1) return [{ ...b, cents: built }, { ...w, cents: working }, { ...a, cents: accepted }];
  const each = splitEqual(working, requiredPasses);
  return [
    { ...b, n: 1, cents: built },
    ...each.map((cents, i): TrancheSpec => ({ n: 2 + i, id: "working", title: `Working, visit ${i + 1} of ${requiredPasses}`, sharePct: w.sharePct / requiredPasses, cents, pass: i + 1 })),
    { ...a, n: 2 + requiredPasses, cents: accepted },
  ];
}

const DAY_MS = 86_400_000;

/**
 * When the next visit may be recorded. The waiting period runs from the last PASSING visit; a
 * failed visit does not start or restart it. Before the first pass a visit may come at any time.
 */
export function nextEligibleVisit(passTimes: readonly string[], terms: VisitTerms, now: string | Date): { eligible: boolean; from: string | null; reason: string } {
  const last = passTimes.map((t) => Date.parse(t)).filter(Number.isFinite).sort((x, y) => x - y).pop();
  if (last == null || terms.minDaysBetween <= 0) return { eligible: true, from: null, reason: "A visit can be recorded now." };
  const from = last + terms.minDaysBetween * DAY_MS;
  const t = now instanceof Date ? now.getTime() : Date.parse(now);
  const iso = new Date(from).toISOString();
  return t >= from
    ? { eligible: true, from: iso, reason: `At least ${terms.minDaysBetween} days have passed since the last passing visit.` }
    : { eligible: false, from: iso, reason: `Passing visits must be at least ${terms.minDaysBetween} days apart. The next visit can be recorded from ${iso.slice(0, 10)}.` };
}

export type VisitResult = "open" | "pass" | "fail";
export type ContractStage = "open" | "passes_recorded" | "closed";

export interface ContractProgress {
  stage: ContractStage;
  words: string;
  passes: number;
  required: number;
  failedVisits: number;
  /** True while the most recent finished visit is a failed one: the contract cannot close until a later visit passes. */
  blockedByFailedVisit: boolean;
  /** ISO time from which the next visit may be recorded; null when one may be recorded now or none is needed. */
  nextEligibleFrom: string | null;
}

/**
 * Where a contract stands: open → 1 of N passing visits recorded → … → closed.
 * It closes only when N passing visits are on record. A failed visit is recorded, takes back
 * nothing that was released, does not count, and leaves the contract unable to close until a later
 * visit passes.
 */
export function contractProgress(visits: readonly { result: VisitResult; concludedAt?: string | null }[], terms: VisitTerms, now: string | Date = new Date()): ContractProgress {
  const done = visits.filter((v) => v.result !== "open");
  const passTimes = done.filter((v) => v.result === "pass").map((v) => v.concludedAt ?? "");
  const passes = passTimes.length, failedVisits = done.length - passes;
  const required = terms.requiredPasses;
  const closed = passes >= required;
  const blockedByFailedVisit = !closed && done.length > 0 && done[done.length - 1].result === "fail";
  const next = closed ? null : nextEligibleVisit(passTimes, terms, now);
  const stage: ContractStage = closed ? "closed" : passes > 0 ? "passes_recorded" : "open";
  const words = closed
    ? `Closed: ${passes} of ${required} passing ${required === 1 ? "visit" : "visits"} recorded`
    : `${passes > 0 ? `${passes} of ${required} passing visits recorded` : `Open: no passing visit yet (${required} needed)`}${blockedByFailedVisit ? "; the last visit failed, so it cannot close until a later visit passes" : ""}`;
  return { stage, words, passes, required, failedVisits, blockedByFailedVisit, nextEligibleFrom: next && !next.eligible ? next.from : null };
}

// ---- Quantity ------------------------------------------------------------------------------------
//
// NOT WIRED TO ANY PAYMENT. Neither a contract nor a plan change carries a contracted quantity
// today, and a checker declares none. This is the rule to apply once they do.

export interface QuantityInput {
  /** Units the contract pays for (planters, panels, trees). */
  contracted: number;
  /** Units the checker says are on site. */
  declared: number | null;
  /** Units counted in the photos: the smaller of the two readers' counts. Null when either did not count. */
  counted: number | null;
}

export interface QuantityResult {
  contracted: number;
  declared: number | null;
  counted: number | null;
  /** Units paid for: the smaller of declared and counted, never more than contracted. 0 when either is missing. */
  payable: number;
  basis: "declared" | "counted" | "contracted" | "none";
  reason: string;
}

const units = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.floor(x) : null);

/** Pay on the SMALLER of the declared and the counted figure, capped at the contracted one. Both figures are kept. */
export function payableQuantity(input: QuantityInput): QuantityResult {
  const contracted = units(input.contracted) ?? 0, declared = units(input.declared), counted = units(input.counted);
  const base = { contracted, declared, counted };
  if (contracted <= 0) return { ...base, payable: 0, basis: "none", reason: "The contract names no quantity." };
  if (declared == null || counted == null) return { ...base, payable: 0, basis: "none", reason: `${declared == null ? "No quantity was declared" : "The readers gave no count"}, so nothing can be paid on quantity until a person has looked.` };
  const smaller = Math.min(declared, counted);
  if (smaller >= contracted) return { ...base, payable: contracted, basis: "contracted", reason: `Declared ${declared}, counted ${counted}; capped at the ${contracted} contracted.` };
  return { ...base, payable: smaller, basis: declared <= counted ? "declared" : "counted", reason: `Declared ${declared}, counted ${counted}; the smaller figure, ${smaller} of ${contracted}, is paid.` };
}

/** The part of a tranche that a payable quantity earns, in whole cents rounded down. Never more than the tranche. */
export function quantityPayoutCents(trancheCents: number, q: Pick<QuantityResult, "payable" | "contracted">): number {
  if (q.contracted <= 0 || q.payable <= 0) return 0;
  return Math.min(trancheCents, Math.floor((trancheCents * Math.min(q.payable, q.contracted)) / q.contracted));
}
