"use client";

// Plan history: a compact strip of earlier versions of the plan, oldest on the left and the most
// recent on the right. Each version shows a tiny bar for its modelled CO₂ avoided; click (or
// Enter / Space) restores it. Left / Right arrow keys move along the strip.

import { useEffect, useMemo, useRef } from "react";
import { History } from "lucide-react";
import { formatMoney, type CurrencyCode } from "@/lib/compass/finance/currency";
import { fmtTonnes } from "@/lib/next/trust";

export interface HistoryEntry {
  id: string;
  label: string;
  /** Time saved, ms since epoch. */
  at: number;
  /** Modelled CO₂ avoided (tonnes); null when that version was never simulated. */
  co2: number | null;
  /** USD per tonne, as the engine reports it. */
  costPerTonne: number | null;
}

const BAR_H = 22;
const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-300";

const timeOf = (at: number) => new Date(at).toLocaleTimeString("en-SG", { hour: "2-digit", minute: "2-digit" });

export default function HistoryStrip({
  entries,
  currentId,
  onRestore,
  currency = "SGD",
}: {
  entries: HistoryEntry[];
  currentId: string | null;
  onRestore: (id: string) => void;
  currency?: CurrencyCode;
}) {
  const sorted = useMemo(() => [...entries].sort((a, b) => a.at - b.at), [entries]);
  const maxAbs = useMemo(() => Math.max(1, ...sorted.map((e) => Math.abs(e.co2 ?? 0))), [sorted]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Keep the newest version in view.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [sorted.length]);

  if (sorted.length === 0) return null;

  return (
    <div className="v2-panel flex items-center gap-2 px-2 py-1.5" role="group" aria-label="Plan history">
      <div className="flex shrink-0 items-center gap-1.5 text-white/60">
        <History size={12} aria-hidden="true" />
        <span className="v2-label">History</span>
      </div>
      <div ref={scrollRef} className="v2-scroll flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto p-0.5">
        {sorted.map((e, i) => {
          const current = e.id === currentId;
          const neg = (e.co2 ?? 0) < 0;
          const h = e.co2 == null ? 0 : Math.max(2, Math.round((Math.abs(e.co2) / maxAbs) * BAR_H));
          const co2Text = e.co2 == null ? "not simulated" : `${fmtTonnes(e.co2)} t CO₂ avoided (modelled)`;
          const costText = e.costPerTonne != null ? `, ${formatMoney(e.costPerTonne, currency)} per tonne` : "";
          return (
            <button
              key={e.id}
              ref={(el) => {
                btnRefs.current[i] = el;
              }}
              type="button"
              onClick={() => onRestore(e.id)}
              onKeyDown={(ev) => {
                if (ev.key === "ArrowRight") {
                  ev.preventDefault();
                  btnRefs.current[Math.min(sorted.length - 1, i + 1)]?.focus();
                } else if (ev.key === "ArrowLeft") {
                  ev.preventDefault();
                  btnRefs.current[Math.max(0, i - 1)]?.focus();
                }
              }}
              aria-current={current ? "true" : undefined}
              aria-label={`${current ? "Current version" : "Restore version"} ${i + 1} of ${sorted.length}: ${e.label}, saved ${timeOf(e.at)}, ${co2Text}${costText}`}
              title={`${e.label} · ${timeOf(e.at)} · ${co2Text}${costText}${current ? " · current" : " · click to restore"}`}
              className={`flex w-[74px] shrink-0 flex-col items-stretch rounded-[4px] border px-1.5 py-1 text-left transition-colors ${FOCUS} ${
                current ? "border-signal-300/60 bg-signal-300/[0.08]" : "border-line hover:border-white/25 hover:bg-white/[0.03]"
              }`}
            >
              <span className="flex items-end justify-between gap-1" style={{ height: BAR_H }}>
                {/* Bar: solid = CO₂ avoided, hatched outline = CO₂ added, dashed line = not simulated. */}
                <span
                  aria-hidden="true"
                  className="w-2.5 rounded-[1px]"
                  style={
                    e.co2 == null
                      ? { height: 0, borderTop: "1px dashed rgba(255,255,255,0.45)", width: 10 }
                      : neg
                        ? { height: h, border: "1px solid rgba(255,255,255,0.8)", background: "repeating-linear-gradient(45deg, rgba(255,255,255,0.75) 0 1px, transparent 1px 3px)" }
                        : { height: h, background: current ? "#5eead4" : "rgba(255,255,255,0.6)" }
                  }
                />
                <span className="mono text-[9.5px] leading-none text-white/85">
                  {e.co2 == null ? "—" : `${neg ? "+" : ""}${fmtTonnes(Math.abs(e.co2))}t`}
                </span>
              </span>
              <span className="mt-1 truncate text-[10px] leading-tight text-white/75">{e.label}</span>
              <span className="mono text-[9px] leading-tight text-white/55">{current ? "current" : timeOf(e.at)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
