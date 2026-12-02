// Outcome contract: the visit record. A visit is one trip to the site to show the change in use.
// It holds every photo sent for it, what the two readers said about each, the integrity checks, and
// which expected items the accepted photos have shown so far. Pure except for nothing: no network,
// no file system. lib/next/pay/contract.ts calls these and does the storing.

import { coverageSummary, dualView, type Coverage, type DualRead, type DualView, type ReaderView } from "@/lib/next/dualRead";
import { blockingChecks, flaggedChecks, type IntegrityCheck } from "@/lib/next/evidence";

export { dualView };
export type { DualView, ReaderView };
import { VISIT_RULES, type VisitResult } from "./contractRules";

/**
 * accepted      the readers agree and the photo counts towards the visit's coverage
 * needs_review  a person must look (readers disagree, a reader failed, or an integrity check raised a flag); it does not count
 * rejected      the photo was used before (exact or near copy); it was not read and does not count
 * not_shown     the readers agree the expected items are not there; the visit fails
 * unreadable    the readers agree the photo cannot be judged; it does not count
 */
export type VisitPhotoOutcome = "accepted" | "needs_review" | "rejected" | "not_shown" | "unreadable";

export const VISIT_PHOTO_WORDS: Record<VisitPhotoOutcome, string> = {
  accepted: "Accepted",
  needs_review: "Needs review by a person",
  rejected: "Rejected: used before",
  not_shown: "Not shown: the readers agree it is not there",
  unreadable: "Cannot be judged: retake",
};

export interface VisitPhoto {
  n: number;
  at: string;
  sha256: string;
  dhash: string;
  source: "upload" | "site_check";
  integrity: IntegrityCheck[];
  /** Null when the photo was rejected before any reader was asked. */
  dual: DualView | null;
  outcome: VisitPhotoOutcome;
  /** Why a person must look, or why the photo did not count. */
  triggers: string[];
}

export interface Visit {
  n: number;
  startedAt: string;
  concludedAt: string | null;
  result: VisitResult;
  /** The tranche this visit is for; on a passing visit, the tranche it proved. */
  tranche: number;
  photos: VisitPhoto[];
  coverage: Coverage;
  /** Why the visit ended as it did, in one sentence. */
  note: string;
}

/**
 * What one photo amounts to, from its integrity checks and the two readings.
 * A reuse flag rejects it outright. Any other flag, or anything short of the two readers agreeing,
 * sends it to a person: it is never counted as a pass on its own.
 */
export function photoOutcome(integrity: readonly IntegrityCheck[], dual: Pick<DualRead, "outcome" | "triggers"> | null): { outcome: VisitPhotoOutcome; triggers: string[] } {
  const blocked = blockingChecks(integrity);
  if (blocked.length) return { outcome: "rejected", triggers: blocked.map((c) => `${c.label}: ${c.reason}`) };
  const flags = flaggedChecks(integrity).map((c) => `${c.label}: ${c.reason}`);
  if (!dual) return { outcome: "needs_review", triggers: ["No reader read the photo.", ...flags] };
  if (dual.outcome === "needs_review") return { outcome: "needs_review", triggers: [...dual.triggers, ...flags] };
  if (flags.length) return { outcome: "needs_review", triggers: flags };
  if (dual.outcome === "fail") return { outcome: "not_shown", triggers: ["Both readers say the photo shows the place and the expected items are not there."] };
  if (dual.outcome === "unreadable") return { outcome: "unreadable", triggers: ["Both readers say the photo cannot be judged. A clearer one is needed."] };
  return { outcome: "accepted", triggers: [] };
}

const HOUR_MS = 3_600_000;

/**
 * The visit a new photo belongs to: the open visit for this tranche if its window is still
 * running, otherwise a new one. An open visit whose window has run out is closed as failed first,
 * so an unfinished visit is never left open and never silently counted.
 */
export function visitFor(visits: Visit[], tranche: number, expectedItems: readonly string[], now: string): Visit {
  const open = visits.find((v) => v.result === "open");
  if (open) {
    const fresh = Date.parse(now) - Date.parse(open.startedAt) <= VISIT_RULES.visitWindowHours * HOUR_MS;
    if (fresh && open.tranche === tranche && open.photos.length < VISIT_RULES.maxPhotosPerVisit) return open;
    open.result = "fail";
    open.concludedAt = now;
    open.note = fresh
      ? `The visit used its ${VISIT_RULES.maxPhotosPerVisit} photos without showing every expected item.`
      : `The visit was not completed within ${VISIT_RULES.visitWindowHours} hours of its first photo.${open.coverage.missing.length ? ` Never shown: ${open.coverage.missing.join("; ")}.` : ""}`;
  }
  const v: Visit = { n: visits.length + 1, startedAt: now, concludedAt: null, result: "open", tranche, photos: [], coverage: coverageSummary(expectedItems, []), note: "" };
  visits.push(v);
  return v;
}

/** Add a photo to its visit and bring the visit's coverage and result up to date. */
export function addPhoto(visit: Visit, photo: VisitPhoto, expectedItems: readonly string[], now: string): void {
  visit.photos.push(photo);
  visit.coverage = coverageSummary(expectedItems, visit.photos.filter((p) => p.outcome === "accepted" && p.dual).map((p) => ({ n: p.n, items: p.dual!.items })));
  if (photo.outcome === "not_shown") {
    visit.result = "fail";
    visit.concludedAt = now;
    visit.note = "Both readers agree the change is not shown in use.";
  } else if (visit.coverage.complete) {
    visit.result = "pass";
    visit.concludedAt = now;
    visit.note = `Every expected item was shown across ${visit.photos.filter((p) => p.outcome === "accepted").length === 1 ? "one accepted photo" : "the accepted photos"}, with both readers agreeing.`;
  }
}

/** A visit as the browser gets it: no photo hashes. */
export function visitView(v: Visit) {
  return { ...v, photos: v.photos.map(({ sha256: _s, dhash: _d, ...p }) => ({ ...p, outcomeWords: VISIT_PHOTO_WORDS[p.outcome] })) };
}
export type VisitView = ReturnType<typeof visitView>;
