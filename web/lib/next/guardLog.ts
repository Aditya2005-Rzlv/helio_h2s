// The guard log: the records of number checks seen by this browser tab, newest first.
// A module-level list with subscribers, so any component that calls a checked route can add a
// record with one line and the log component re-renders. Nothing is persisted; it holds what
// happened since the page loaded, capped at GUARD_LOG_MAX entries.

import { useSyncExternalStore } from "react";
import { parseGuardRecord, type GuardRecord } from "./guard";

export const GUARD_LOG_MAX = 100;

export interface GuardLogEntry extends GuardRecord {
  /** Position in the order records arrived (1 = first). Unique within the page; used as the list key. */
  seq: number;
}

const EMPTY: readonly GuardLogEntry[] = Object.freeze([]);
let entries: readonly GuardLogEntry[] = EMPTY;
let seq = 0;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((fn) => fn());

/**
 * Add the `guard` record of a route response. Accepts anything (`json.guard` may be absent or
 * malformed) and returns whether a record was added.
 */
export function recordGuard(record: unknown): boolean {
  const clean = parseGuardRecord(record);
  if (!clean) return false;
  // A new array each time: subscribers compare snapshots by identity.
  entries = [{ ...clean, seq: ++seq }, ...entries].slice(0, GUARD_LOG_MAX);
  emit();
  return true;
}

/** The current entries, newest first. The same array is returned until the log changes. */
export const getGuardLog = (): readonly GuardLogEntry[] => entries;

export function subscribeGuardLog(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function clearGuardLog(): void {
  if (entries.length === 0) return;
  entries = EMPTY;
  emit();
}

export interface GuardTotals {
  /** Checks in the log. */
  checks: number;
  /** Numbers found in model text across those checks. */
  figuresChecked: number;
  /** Numbers that matched no fact. */
  figuresUnsupported: number;
  /** Checks where model text was replaced with code text. */
  replaced: number;
  /** Checks where no model text was produced and code text was used as written. */
  withoutModel: number;
}

export function guardTotals(list: readonly GuardRecord[]): GuardTotals {
  const t: GuardTotals = { checks: list.length, figuresChecked: 0, figuresUnsupported: 0, replaced: 0, withoutModel: 0 };
  for (const r of list) {
    t.figuresChecked += r.figuresChecked;
    t.figuresUnsupported += r.figuresUnsupported;
    if (r.replaced) t.replaced++;
    else if (r.source === "code") t.withoutModel++;
  }
  return t;
}

const getServerSnapshot = (): readonly GuardLogEntry[] => EMPTY;

/** The log as React state: re-renders the caller whenever a record is added or the log is cleared. */
export function useGuardLog(): readonly GuardLogEntry[] {
  return useSyncExternalStore(subscribeGuardLog, getGuardLog, getServerSnapshot);
}
