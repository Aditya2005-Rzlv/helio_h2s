// Small accessibility helpers shared by the panels: tab strips that follow the WAI-ARIA Authoring
// Practices tabs pattern (https://www.w3.org/WAI/ARIA/apg/patterns/tabs/ — roving tabindex,
// Left/Right or Up/Down to move, Home/End to jump), a polite live-region hook, a focus trap for
// dialogs, the reduced-motion preference and safe access to localStorage.
//
// Client-side only where it touches the DOM; nothing here imports Node modules.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";

// ---- Tab strips ----------------------------------------------------------------------------------

export type TabOrientation = "horizontal" | "vertical";

/**
 * The tab a key press moves to, or null when the key is not one of the pattern's keys.
 * Arrow keys wrap around; Home and End go to the first and last tab. Pure, so it is unit-testable.
 */
export function rovingTarget<T extends string>(key: string, ids: readonly T[], current: T, orientation: TabOrientation = "horizontal"): T | null {
  if (!ids.length) return null;
  const i = Math.max(0, ids.indexOf(current));
  const prev = orientation === "horizontal" ? "ArrowLeft" : "ArrowUp";
  const next = orientation === "horizontal" ? "ArrowRight" : "ArrowDown";
  if (key === next) return ids[(i + 1) % ids.length];
  if (key === prev) return ids[(i - 1 + ids.length) % ids.length];
  if (key === "Home") return ids[0];
  if (key === "End") return ids[ids.length - 1];
  return null;
}

export interface TabListOptions<T extends string> {
  /** Unique prefix for the ids of this strip's tabs and panels. */
  idBase: string;
  ids: readonly T[];
  value: T;
  onChange: (id: T) => void;
  /** Accessible name of the strip. */
  label: string;
  orientation?: TabOrientation;
}

/**
 * Props for a tab strip with automatic activation: moving focus with the arrow keys selects the tab,
 * and only the selected tab is in the page's Tab order.
 *
 *   const t = useTabList({ idBase: "more", ids, value, onChange, label: "More tools" });
 *   <div {...t.list}>{ids.map((id) => <button key={id} {...t.tab(id)}>…</button>)}</div>
 *   <div {...t.panel(value)}>…</div>
 */
export function useTabList<T extends string>({ idBase, ids, value, onChange, label, orientation = "horizontal" }: TabListOptions<T>) {
  const tabId = (id: T) => `${idBase}-tab-${id}`;
  const panelId = (id: T) => `${idBase}-panel-${id}`;
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    const to = rovingTarget(e.key, ids, value, orientation);
    if (to === null) return;
    e.preventDefault();
    if (to !== value) onChange(to);
    // The tab exists already (only its selected state changes), so it can take focus straight away.
    if (typeof document !== "undefined") document.getElementById(tabId(to))?.focus();
  };
  return {
    list: { role: "tablist" as const, "aria-label": label, "aria-orientation": orientation, onKeyDown },
    tab: (id: T) => ({
      role: "tab" as const,
      type: "button" as const,
      id: tabId(id),
      "aria-selected": id === value,
      "aria-controls": panelId(id),
      tabIndex: id === value ? 0 : -1,
      onClick: () => onChange(id),
    }),
    panel: (id: T) => ({ role: "tabpanel" as const, id: panelId(id), "aria-labelledby": tabId(id), tabIndex: 0 }),
  };
}

// ---- Announcements ---------------------------------------------------------------------------------

export const LIVE_REGION_PROPS = { role: "status" as const, "aria-live": "polite" as const, "aria-atomic": true as const };

/**
 * A polite live region. Render `<div {...liveProps} className="sr-only">{message}</div>` once, and
 * call `announce(text)` when a result arrives. The same text announced twice is announced twice.
 */
export function useAnnounce() {
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announce = useCallback((text: string) => {
    if (timer.current) clearTimeout(timer.current);
    // Clear first so a repeat of the same sentence is a change the screen reader is told about.
    setMessage("");
    timer.current = setTimeout(() => setMessage(String(text ?? "")), 60);
  }, []);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return { message, announce, liveProps: LIVE_REGION_PROPS };
}

// ---- Motion ----------------------------------------------------------------------------------------

/** True when the person has asked the system for less motion. False on the server. */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The reduced-motion preference as state; follows a change made while the page is open. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    if (!mq) return;
    setReduced(mq.matches);
    const on = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

// ---- Dialogs ---------------------------------------------------------------------------------------

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * Keep keyboard focus inside a dialog while it is open, close it on Escape, and put focus back
 * where it was when it closes. Give the container `role="dialog"`, `aria-modal="true"` and a name.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, open: boolean, onClose?: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const root = ref.current;
    if (!root) return;
    const before = document.activeElement as HTMLElement | null;
    const items = () => Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!root.contains(document.activeElement)) {
      const first = items()[0];
      if (first) first.focus();
      else {
        if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
        root.focus();
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && close.current) {
        e.stopPropagation();
        close.current();
        return;
      }
      if (e.key !== "Tab") return;
      const list = items();
      if (!list.length) return e.preventDefault();
      const first = list[0], last = list[list.length - 1];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || !root.contains(at))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (at === last || !root.contains(at))) {
        e.preventDefault();
        first.focus();
      }
    };
    root.addEventListener("keydown", onKey);
    return () => {
      root.removeEventListener("keydown", onKey);
      if (before && typeof before.focus === "function" && document.contains(before)) before.focus();
    };
  }, [ref, open]);
}

// ---- Stored preferences ----------------------------------------------------------------------------

/** Read a preference. Returns the fallback when storage is unavailable (private mode, blocked site data). */
export function readStored(key: string, fallback: string): string {
  try {
    const v = typeof window !== "undefined" ? window.localStorage.getItem(key) : null;
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

/** Save a preference. Does nothing when storage is unavailable. */
export function writeStored(key: string, value: string): void {
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(key, value);
  } catch {
    /* the preference then lasts for this visit only */
  }
}

/** Activate on Enter or Space: for an element that must act as a button and cannot be one. */
export function onActivateKey(fn: () => void) {
  return (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fn();
    }
  };
}
