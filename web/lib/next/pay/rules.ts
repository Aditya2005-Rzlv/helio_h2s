// Paid photo checks: the rules. Pure code, no network, no model.
//
// Flow (after the team's Groundtruth project): the planner orders a check on one plan change and
// the fee is HELD on PayPal → a checker photographs the site inside the app → code gates run →
// Gemini reads the photo → `decide` (code) recommends → a person approves → the hold is captured
// and the checker is paid. A photo that fails costs the planner nothing; an unused hold is voided.
//
// The model never sets an amount, a payee or a state. It returns a verdict; code does the rest.

import type { WorldModifier } from "@/lib/compass/world/types";
import type { Verdict } from "@/lib/next/builtCheck";

export const RULES_VERSION = "pay-rules-2026-11-16";

// ---- Price (code, fixed formula) -------------------------------------------------------------

export const PRICE = {
  baseCents: 600,
  /** A route or a zone takes longer to photograph than a single spot. */
  extendedCents: 200,
  /** Costly changes are worth a more careful visit. */
  highValueCents: 200,
  highValueCapexUsd: 1_000_000,
  capCents: 1200,
  /** Share of the fee that goes to the checker. The rest covers verification. */
  checkerShare: 0.6,
  minCheckerCents: 400,
} as const;

export interface Quote {
  feeCents: number;
  checkerCents: number;
  lines: { label: string; cents: number }[];
}

export function quoteCheck(m: Pick<WorldModifier, "geometry" | "economics">): Quote {
  const lines: { label: string; cents: number }[] = [{ label: "Site visit and photo", cents: PRICE.baseCents }];
  if (m.geometry.type !== "Point") lines.push({ label: "Route or zone (longer visit)", cents: PRICE.extendedCents });
  if ((m.economics?.capexUsd ?? 0) >= PRICE.highValueCapexUsd) lines.push({ label: "High-value change", cents: PRICE.highValueCents });
  const feeCents = Math.min(PRICE.capCents, lines.reduce((s, l) => s + l.cents, 0));
  const checkerCents = Math.min(feeCents, Math.max(PRICE.minCheckerCents, Math.round(feeCents * PRICE.checkerShare)));
  return { feeCents, checkerCents, lines };
}

/** The largest fee, in cents, that may be released without a person once every check has passed. */
export const AUTO_RELEASE_CAP_CENTS = 1200;

/**
 * Whether a check may be paid without a person's click. All of these must hold: the planner chose
 * automatic release when ordering, the fee is within the limit they accepted, every gate passed,
 * both photo readers agree the change is built, and nothing was flagged for a person.
 */
export function mayAutoRelease(opt: { capCents: number } | null | undefined, feeCents: number, decision: Pick<Decision, "recommendation">, verdict: Verdict | null): boolean {
  return !!opt && feeCents <= opt.capCents && opt.capCents <= AUTO_RELEASE_CAP_CENTS && decision.recommendation === "pay" && verdict === "built";
}

/**
 * Half now, half on proof. The first half is paid when the check is ordered; the rest is held until
 * the photo is accepted. Offered only for fees within the automatic limit, so the amount that can
 * leave before any proof is at most half that limit.
 */
export function advanceSplit(q: Pick<Quote, "feeCents" | "checkerCents">): { feeCents: number; payCents: number } | null {
  if (q.feeCents > AUTO_RELEASE_CAP_CENTS) return null;
  return { feeCents: Math.floor(q.feeCents / 2), payCents: Math.floor(q.checkerCents / 2) };
}

export const usd = (cents: number) => `US$${(cents / 100).toFixed(2)}`;

// ---- Geometry -----------------------------------------------------------------------------------

type LngLat = [number, number];

export function haversineM(a: LngLat, b: LngLat): number {
  const R = 6_371_000, rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function ringsOf(g: WorldModifier["geometry"]): LngLat[][] {
  if (g.type === "Point") return [[g.coordinates as LngLat]];
  if (g.type === "LineString") return [g.coordinates as LngLat[]];
  return (g.coordinates as LngLat[][]).map((r) => r);
}

/** Distance in metres from a point to the nearest part of a change (its point, line or zone edge). */
export function distanceToChangeM(p: LngLat, g: WorldModifier["geometry"]): number {
  let best = Infinity;
  const k = Math.cos((p[1] * Math.PI) / 180);
  for (const ring of ringsOf(g)) {
    if (ring.length === 1) best = Math.min(best, haversineM(p, ring[0]));
    for (let i = 0; i + 1 < ring.length; i++) {
      // Project onto the segment in a local flat frame (fine at these distances).
      const ax = (ring[i][0] - p[0]) * k, ay = ring[i][1] - p[1], bx = (ring[i + 1][0] - p[0]) * k, by = ring[i + 1][1] - p[1];
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
      best = Math.min(best, haversineM(p, [p[0] + (ax + t * dx) / k, p[1] + ay + t * dy]));
    }
  }
  return best;
}

// ---- Gates (code, before any model) ----------------------------------------------------------

export const GATE = {
  sessionSeconds: 120,
  radiusM: 150,
  maxAccuracyM: 100,
  minShortSidePx: 720,
  /** Difference-hash distance: at or under `reuseReject` is the same photo; up to `reuseReview` goes to a person. */
  reuseReject: 6,
  reuseReview: 10,
  maxAttempts: 3,
} as const;

export type GateResult = "pass" | "person" | "reject";
export interface Gate {
  id: "session" | "location" | "source" | "reuse";
  label: string;
  result: GateResult;
  detail: string;
}

export interface GateInput {
  /** Milliseconds between the server issuing the capture session and the upload arriving. Null: no session. */
  sessionAgeMs: number | null;
  sessionUsed: boolean;
  gps: { lng: number; lat: number; accuracyM: number } | null;
  geometry: WorldModifier["geometry"];
  /** "camera": the in-app camera path. "file": a picked file (desktop testing). */
  source: "camera" | "file";
  hasExif: boolean;
  widthPx: number;
  heightPx: number;
  /** Smallest hash distance to any earlier photo (Infinity when there are none). */
  nearestHashDistance: number;
  exactDuplicate: boolean;
}

export function runGates(i: GateInput): Gate[] {
  const out: Gate[] = [];

  if (i.sessionAgeMs == null) out.push({ id: "session", label: "Taken now", result: "reject", detail: "No capture session was started for this photo." });
  else if (i.sessionUsed) out.push({ id: "session", label: "Taken now", result: "reject", detail: "This capture session was already used." });
  else if (i.sessionAgeMs > GATE.sessionSeconds * 1000) out.push({ id: "session", label: "Taken now", result: "reject", detail: `Sent ${Math.round(i.sessionAgeMs / 1000)} s after the session started; the limit is ${GATE.sessionSeconds} s.` });
  else out.push({ id: "session", label: "Taken now", result: "pass", detail: `Sent ${Math.round(i.sessionAgeMs / 1000)} s after the session started.` });

  if (!i.gps) out.push({ id: "location", label: "At the site", result: "person", detail: "The device shared no location." });
  else if (i.gps.accuracyM > GATE.maxAccuracyM) out.push({ id: "location", label: "At the site", result: "person", detail: `Location is only accurate to ${Math.round(i.gps.accuracyM)} m.` });
  else {
    const d = distanceToChangeM([i.gps.lng, i.gps.lat], i.geometry);
    out.push(d <= GATE.radiusM
      ? { id: "location", label: "At the site", result: "pass", detail: `${Math.round(d)} m from the planned change.` }
      : { id: "location", label: "At the site", result: "reject", detail: `${d >= 10_000 ? `${Math.round(d / 1000)} km` : `${Math.round(d)} m`} from the planned change; the limit is ${GATE.radiusM} m.` });
  }

  const shortSide = Math.min(i.widthPx, i.heightPx);
  if (shortSide < GATE.minShortSidePx) out.push({ id: "source", label: "From the in-app camera", result: "reject", detail: `The photo is ${i.widthPx}×${i.heightPx}; the short side must be at least ${GATE.minShortSidePx} px.` });
  else if (i.source !== "camera") out.push({ id: "source", label: "From the in-app camera", result: "person", detail: "A picked file, not the in-app camera." });
  else if (i.hasExif) out.push({ id: "source", label: "From the in-app camera", result: "person", detail: "The photo carries camera-app metadata, which in-app captures never do." });
  else out.push({ id: "source", label: "From the in-app camera", result: "pass", detail: `In-app capture, ${i.widthPx}×${i.heightPx}.` });

  if (i.exactDuplicate || i.nearestHashDistance <= GATE.reuseReject) out.push({ id: "reuse", label: "Not a reused photo", result: "reject", detail: "This matches a photo sent before." });
  else if (i.nearestHashDistance <= GATE.reuseReview) out.push({ id: "reuse", label: "Not a reused photo", result: "person", detail: "This looks close to a photo sent before." });
  else out.push({ id: "reuse", label: "Not a reused photo", result: "pass", detail: "No earlier photo matches." });

  return out;
}

/** Hamming distance between two 64-bit difference hashes written as 16 hex characters. */
export function hashDistance(a: string, b: string): number {
  if (a.length !== 16 || b.length !== 16) return Infinity;
  let d = 0;
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

/** Difference hash from 9×8 greyscale pixels (72 bytes, row by row). */
export function dHashFromGrey(px: Uint8Array): string {
  if (px.length < 72) return "";
  let hex = "";
  for (let row = 0; row < 8; row++) {
    let byte = 0;
    for (let col = 0; col < 8; col++) byte = (byte << 1) | (px[row * 9 + col] < px[row * 9 + col + 1] ? 1 : 0);
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

// ---- Decision (code) ---------------------------------------------------------------------------

export type Recommendation = "pay" | "person" | "reject";
export interface Decision {
  recommendation: Recommendation;
  reasons: string[];
  rules: string;
}

/**
 * What code recommends. `verdict` is Gemini's reading, or null when no model answered.
 *   reject  → nothing is charged; the task stays open for another photo.
 *   pay     → every gate passed and the photo shows the change built. A person still approves.
 *   person  → a person must look before any money moves.
 * When two readers were asked, `verdict` is what both agree on, and null (with `extra.unsettled`)
 * when they disagree or one failed: that can only ever reach "person", never "pay".
 */
export function decide(gates: Gate[], verdict: Verdict | null, extra: { /** Further reasons a person must look (integrity flags, what another photo should show). */ doubts?: string[]; /** Why there is no verdict, when readers were asked but did not settle it. */ unsettled?: string } = {}): Decision {
  const failed = gates.filter((g) => g.result === "reject");
  if (failed.length) return { recommendation: "reject", reasons: failed.map((g) => `${g.label}: ${g.detail}`), rules: RULES_VERSION };
  if (verdict === "not_visible") return { recommendation: "reject", reasons: ["The photo does not show the planned change."], rules: RULES_VERSION };
  if (verdict === "cannot_judge") return { recommendation: "reject", reasons: ["The photo cannot be judged; a clearer one is needed."], rules: RULES_VERSION };
  const doubts = gates.filter((g) => g.result === "person").map((g) => `${g.label}: ${g.detail}`);
  if (verdict == null) doubts.push(extra.unsettled ?? "No model read the photo.");
  doubts.push(...(extra.doubts ?? []));
  if (verdict === "partly_built") doubts.push("The photo shows the change only partly built.");
  if (doubts.length) return { recommendation: "person", reasons: doubts, rules: RULES_VERSION };
  return { recommendation: "pay", reasons: ["Every check passed and the photo shows the change built."], rules: RULES_VERSION };
}

// ---- Task states --------------------------------------------------------------------------------

/**
 * unfunded → open → review → payout → paid.   open/review → voided.   review → open (photo rejected).
 * "payout": the hold is captured and PayPal is still sending (or has failed to send) the checker's pay.
 * A check becomes "paid" only when PayPal reports the payout item as SUCCESS.
 */
export type TaskState = "unfunded" | "open" | "review" | "payout" | "paid" | "voided";

const NEXT: Record<TaskState, TaskState[]> = {
  unfunded: ["open", "voided"],
  open: ["review", "voided"],
  review: ["payout", "open", "voided"],
  payout: ["paid"],
  paid: [],
  voided: [],
};

export const canMove = (from: TaskState, to: TaskState) => NEXT[from].includes(to);

export const STATE_WORDS: Record<TaskState, string> = {
  unfunded: "Not funded",
  open: "Money held, waiting for a photo",
  review: "Photo in, waiting for your approval",
  payout: "Approved and charged; payout to the checker not confirmed yet",
  paid: "Paid (PayPal confirmed the payout)",
  voided: "Hold released",
};

/** How PayPal's payout item status maps onto what happens next. */
export function payoutOutcome(itemStatus: string | undefined, batchStatus: string | undefined): "paid" | "waiting" | "failed" {
  const i = (itemStatus ?? "").toUpperCase(), b = (batchStatus ?? "").toUpperCase();
  if (i === "SUCCESS") return "paid";
  if (["FAILED", "RETURNED", "BLOCKED", "REFUNDED", "REVERSED", "DENIED"].includes(i) || b === "DENIED" || b === "CANCELED") return "failed";
  return "waiting"; // PENDING, UNCLAIMED, ONHOLD, or not reported yet
}

/** A basic email shape check for the payee. PayPal decides whether it can actually be paid. */
export const looksLikeEmail = (s: unknown): s is string => typeof s === "string" && s.length <= 120 && /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(s);
