// Accessibility preferences a person sets once and keeps: text size, contrast and the head pointer.
// They are kept on the device (localStorage), never sent anywhere, and applied to <html> as
// data-text and data-contrast, which app/access.css reads. Client only.

import { useSyncExternalStore } from "react";
import { readStored, writeStored } from "./a11y";
import { cleanSettings, POINTER_DEFAULTS, type PointerSettings } from "./headPointer";

export const TEXT_SIZES = [
  { id: "0", label: "Standard", scale: 1 },
  { id: "1", label: "Large", scale: 1.15 },
  { id: "2", label: "Larger", scale: 1.3 },
  { id: "3", label: "Largest", scale: 1.5 },
] as const;
export type TextSizeId = (typeof TEXT_SIZES)[number]["id"];
export type Contrast = "standard" | "high";

export interface AccessPrefs {
  text: TextSizeId;
  contrast: Contrast;
  headPointer: boolean;
  pointer: PointerSettings;
}

export const ACCESS_DEFAULTS: AccessPrefs = { text: "0", contrast: "standard", headPointer: false, pointer: POINTER_DEFAULTS };
const KEY = "helios-access";

/** Anything stored is read through this, so a damaged or old value cannot break the page. */
export function cleanPrefs(raw: unknown): AccessPrefs {
  const o = (raw && typeof raw === "object" ? raw : {}) as Partial<AccessPrefs>;
  return {
    text: TEXT_SIZES.some((t) => t.id === o.text) ? (o.text as TextSizeId) : "0",
    contrast: o.contrast === "high" ? "high" : "standard",
    // The head pointer needs the camera, so it never starts by itself on a later visit.
    headPointer: false,
    pointer: cleanSettings(o.pointer),
  };
}

let current: AccessPrefs = ACCESS_DEFAULTS;
let loaded = false;
const listeners = new Set<() => void>();

function apply(p: AccessPrefs) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (p.text === "0") root.removeAttribute("data-text");
  else root.setAttribute("data-text", p.text);
  if (p.contrast === "high") root.setAttribute("data-contrast", "high");
  else root.removeAttribute("data-contrast");
}

/** Read what was stored and apply it. Safe to call more than once. */
export function loadAccessPrefs(): AccessPrefs {
  if (loaded || typeof window === "undefined") return current;
  loaded = true;
  try {
    current = cleanPrefs(JSON.parse(readStored(KEY, "{}")));
  } catch {
    current = ACCESS_DEFAULTS;
  }
  apply(current);
  listeners.forEach((l) => l());
  return current;
}

export function setAccessPrefs(change: Partial<AccessPrefs>) {
  current = { ...current, ...change, pointer: cleanSettings({ ...current.pointer, ...(change.pointer ?? {}) }) };
  apply(current);
  writeStored(KEY, JSON.stringify({ text: current.text, contrast: current.contrast, pointer: current.pointer }));
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useAccessPrefs(): AccessPrefs {
  return useSyncExternalStore(subscribe, () => current, () => ACCESS_DEFAULTS);
}
