"use client";

// "Guide & trust" header menu: one always-reachable button that opens a short list of the
// plain-language and trust tools. Esc or a click outside closes it; arrow keys move between items.

import { useEffect, useId, useRef, useState } from "react";
import { LifeBuoy, ChevronDown, Check } from "lucide-react";

export interface NextMenuItem {
  id: string;
  label: string;
  hint: string;
  onClick: () => void;
  /** For items that are switches: whether it is currently on. */
  on?: boolean;
}

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-300";

export default function NextMenu({ items, label = "Guide & trust" }: { items: NextMenuItem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) btnRef.current?.focus();
  };

  // Focus the first item when the menu opens.
  useEffect(() => {
    if (open) itemRefs.current[0]?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close(true);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const move = (from: number, by: number) => {
    const n = items.length;
    if (!n) return;
    itemRefs.current[(from + by + n) % n]?.focus();
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={btnRef}
        type="button"
        className={`v2-btn ${FOCUS}`}
        data-active={open}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <LifeBuoy size={13} aria-hidden="true" />
        {label}
        <ChevronDown size={12} aria-hidden="true" className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          className="v2-panel absolute right-0 top-[calc(100%+6px)] z-[80] w-[280px] p-1 shadow-xl"
          onBlur={(e) => {
            // Tabbing out of the menu closes it.
            if (rootRef.current && !rootRef.current.contains(e.relatedTarget as Node | null)) setOpen(false);
          }}
        >
          {items.length === 0 && <div className="px-2.5 py-2 text-[11.5px] text-white/60">Nothing here yet.</div>}
          {items.map((it, i) => {
            const isSwitch = it.on !== undefined;
            return (
              <button
                key={it.id}
                ref={(el) => {
                  itemRefs.current[i] = el;
                }}
                type="button"
                role={isSwitch ? "menuitemcheckbox" : "menuitem"}
                aria-checked={isSwitch ? !!it.on : undefined}
                className={`w-full rounded-[4px] px-2.5 py-2 text-left hover:bg-white/[0.05] focus-visible:bg-white/[0.05] ${FOCUS}`}
                onClick={() => {
                  it.onClick();
                  // Switches stay open so the new state can be seen; actions close the menu.
                  if (!isSwitch) close(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    move(i, 1);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    move(i, -1);
                  } else if (e.key === "Home") {
                    e.preventDefault();
                    itemRefs.current[0]?.focus();
                  } else if (e.key === "End") {
                    e.preventDefault();
                    itemRefs.current[items.length - 1]?.focus();
                  }
                }}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] text-white">{it.label}</span>
                  {isSwitch && (
                    <span className={`mono inline-flex items-center gap-1 text-[9.5px] uppercase tracking-wider ${it.on ? "text-signal-300" : "text-white/55"}`}>
                      {it.on && <Check size={10} aria-hidden="true" />}
                      {it.on ? "On" : "Off"}
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block text-[10.5px] leading-snug text-white/60">{it.hint}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
