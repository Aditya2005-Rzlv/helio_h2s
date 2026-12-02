"use client";

// Renders popups at <body> level. Anything inside a header with backdrop-filter (the v2 command
// bar) would otherwise be positioned against that 48px bar instead of the viewport.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export default function BodyPortal({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted ? createPortal(children, document.body) : null;
}

/** Close on Escape while `open`. The listener stays registered across re-renders: other Escape
 *  handlers re-render the page mid-event, and a listener swapped out during dispatch never fires. */
export function useEscape(open: boolean, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && latest.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
}
