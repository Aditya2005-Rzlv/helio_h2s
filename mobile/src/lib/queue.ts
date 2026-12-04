// The report outbox as plain data and a reducer. Nothing here touches storage, the network or
// files; the runner in services/outbox.tsx does that and dispatches these actions.

import { backoffMs, MAX_AUTO_ATTEMPTS, type BackoffOptions } from "./backoff";
import type { LangCode } from "./lang";
import type { ReportKind, ServerReport } from "./schemas";

export type QueueStatus = "queued" | "sending" | "sent" | "failed";

/** What the person entered. File paths point at copies inside the app's own folder. */
export interface ReportDraft {
  kind: ReportKind;
  text?: string;
  lang?: LangCode;
  lat: number;
  lng: number;
  accuracyM?: number;
  capturedAt: string;
  photoUri?: string;
  audioUri?: string;
  audioMimeType?: string;
}

export interface QueueItem {
  localId: string;
  createdAt: string;
  status: QueueStatus;
  /** Send attempts that have failed so far. */
  attempts: number;
  /** Earliest time of the next automatic attempt (ms since epoch). */
  nextAttemptAt: number;
  lastError?: string;
  /** False when the server refused the report itself, so sending it again cannot help. */
  canRetry?: boolean;
  /** Present until the report is sent. Removed afterwards, with its files. */
  draft?: ReportDraft;
  kind: ReportKind;
  hadPhoto: boolean;
  hadAudio: boolean;
  /** The server's reading, once sent. The position is not kept. */
  result?: SentReport;
  sentAt?: string;
}

/** A sent report as kept on the phone: everything the server answered except the position. */
export type SentReport = Omit<ServerReport, "lat" | "lng">;

export function withoutPosition(report: ServerReport): SentReport {
  const { lat: _lat, lng: _lng, ...rest } = report;
  return rest;
}

export interface QueueState {
  items: QueueItem[];
}

export const EMPTY_QUEUE: QueueState = { items: [] };
/** Sent reports kept on the phone so their readings can be looked at again. */
export const MAX_SENT_KEPT = 20;

export type QueueAction =
  | { type: "hydrate"; items: QueueItem[] }
  | { type: "enqueue"; localId: string; draft: ReportDraft; now: number }
  | { type: "start"; localId: string }
  | { type: "succeed"; localId: string; result: ServerReport; now: number }
  | { type: "fail"; localId: string; error: string; retryable: boolean; now: number; backoff?: BackoffOptions }
  | { type: "retry"; localId: string; now: number }
  | { type: "remove"; localId: string };

const update = (state: QueueState, localId: string, change: (item: QueueItem) => QueueItem): QueueState => ({
  items: state.items.map((it) => (it.localId === localId ? change(it) : it)),
});

/** Keeps every unsent report and only the newest sent ones. */
function prune(items: QueueItem[]): QueueItem[] {
  const sent = items.filter((it) => it.status === "sent").sort((a, b) => (b.sentAt ?? "").localeCompare(a.sentAt ?? ""));
  const keep = new Set(sent.slice(0, MAX_SENT_KEPT).map((it) => it.localId));
  return items.filter((it) => it.status !== "sent" || keep.has(it.localId));
}

export function queueReducer(state: QueueState, action: QueueAction): QueueState {
  switch (action.type) {
    case "hydrate":
      // A report that was mid-send when the app closed is not known to have arrived: queue it again.
      return { items: prune(action.items.map((it) => (it.status === "sending" ? { ...it, status: "queued", nextAttemptAt: 0 } : it))) };
    case "enqueue": {
      if (state.items.some((it) => it.localId === action.localId)) return state;
      const item: QueueItem = {
        localId: action.localId,
        createdAt: new Date(action.now).toISOString(),
        status: "queued",
        attempts: 0,
        nextAttemptAt: action.now,
        draft: action.draft,
        kind: action.draft.kind,
        hadPhoto: !!action.draft.photoUri,
        hadAudio: !!action.draft.audioUri,
      };
      return { items: [item, ...state.items] };
    }
    case "start":
      return update(state, action.localId, (it) => (it.status === "queued" || it.status === "failed" ? { ...it, status: "sending" } : it));
    case "succeed":
      return {
        items: prune(
          update(state, action.localId, (it) => ({
            localId: it.localId,
            createdAt: it.createdAt,
            status: "sent",
            attempts: it.attempts,
            nextAttemptAt: 0,
            kind: it.kind,
            hadPhoto: it.hadPhoto,
            hadAudio: it.hadAudio,
            result: withoutPosition(action.result),
            sentAt: new Date(action.now).toISOString(),
          })).items
        ),
      };
    case "fail":
      return update(state, action.localId, (it) => {
        const attempts = it.attempts + 1;
        const again = action.retryable && attempts < MAX_AUTO_ATTEMPTS;
        return {
          ...it,
          attempts,
          lastError: action.error,
          canRetry: action.retryable,
          status: again ? "queued" : "failed",
          nextAttemptAt: again ? action.now + backoffMs(attempts, action.backoff) : 0,
        };
      });
    case "retry":
      return update(state, action.localId, (it) => (it.status === "failed" || it.status === "queued" ? { ...it, status: "queued", nextAttemptAt: action.now, canRetry: undefined } : it));
    case "remove":
      return { items: state.items.filter((it) => it.localId !== action.localId) };
  }
}

/** Reports that should be sent now, oldest first. Nothing is due while offline. */
export function dueItems(state: QueueState, now: number, online: boolean): QueueItem[] {
  if (!online) return [];
  return state.items.filter((it) => it.status === "queued" && it.nextAttemptAt <= now && it.draft).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** When the next automatic attempt is due, or null when nothing is waiting. */
export function nextWakeAt(state: QueueState): number | null {
  const times = state.items.filter((it) => it.status === "queued").map((it) => it.nextAttemptAt);
  return times.length ? Math.min(...times) : null;
}

export function queueCounts(state: QueueState): Record<QueueStatus, number> {
  const out: Record<QueueStatus, number> = { queued: 0, sending: 0, sent: 0, failed: 0 };
  for (const it of state.items) out[it.status] += 1;
  return out;
}

/** Files that belong to reports no longer waiting to be sent, so the runner can delete them. */
export function filesOf(item: QueueItem): string[] {
  return [item.draft?.photoUri, item.draft?.audioUri].filter((u): u is string => !!u);
}

export const QUEUE_STATUS_WORDS: Record<QueueStatus, string> = {
  queued: "Queued",
  sending: "Sending",
  sent: "Sent",
  failed: "Failed",
};
