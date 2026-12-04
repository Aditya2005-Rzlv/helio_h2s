"use client";

// The decision passport: a strip that follows one change from idea to payment.
// It reads state the workspace already has, plus the paid site checks this browser ordered.

import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Check, ChevronDown } from "lucide-react";
import type { WorldModifier } from "@/lib/compass/world/types";
import { AUTOMATIC, STAGE_ACTION, nextStage, passport, stagesDone, type PassportInput, type StageId } from "@/lib/next/passport";

const PAY_KEYS = "helios-pay-keys";

interface PayState { pay: PassportInput["pay"]; check: PassportInput["check"] }

/** Latest paid site check this browser ordered for the change. */
export function usePayState(changeId: string | null): PayState {
  const [state, setState] = useState<PayState>({ pay: "none", check: null });
  useEffect(() => {
    if (!changeId) return setState({ pay: "none", check: null });
    let off = false;
    const load = async () => {
      let pairs: unknown = [];
      try { pairs = JSON.parse(localStorage.getItem(PAY_KEYS) ?? "[]"); } catch {}
      if (!Array.isArray(pairs) || pairs.length === 0) return !off && setState({ pay: "none", check: null });
      try {
        const res = await fetch("/api/next/pay/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "list", pairs }) });
        if (!res.ok) return;
        const data = await res.json();
        const mine = (data.tasks ?? []).filter((t: any) => t?.modifier?.id === changeId);
        if (off) return;
        if (!mine.length) return setState({ pay: "none", check: null });
        const t = mine.find((x: any) => x.state === "paid") ?? mine[0];
        const reading = [...(t.attempts ?? [])].reverse().find((a: any) => a?.reading?.verdict)?.reading ?? null;
        setState({ pay: t.state, check: reading ? { verdict: reading.verdict } : null });
      } catch {}
    };
    load();
    const timer = setInterval(load, 5000);
    return () => { off = true; clearInterval(timer); };
  }, [changeId]);
  return state;
}

export interface DecisionPassportProps {
  change: WorldModifier | null;
  inScene: boolean;
  simulated: boolean;
  votes: { support: number; oppose: number } | null;
  application?: PassportInput["application"];
  applyNeeded?: boolean;
  /** Leave out the row of stage chips; the panel that holds this already shows the steps. */
  compact?: boolean;
  screen?: PassportInput["screen"];
  supplier?: PassportInput["supplier"];
  onOpen?: (stage: StageId) => void;
  className?: string;
}

export default function DecisionPassport({ change, inScene, simulated, votes, application = "none", applyNeeded, compact = false, screen = null, supplier = null, onOpen, className = "" }: DecisionPassportProps) {
  const { pay, check } = usePayState(change?.id ?? null);
  const stages = useMemo(
    () => passport({ change: change ? { id: change.id, label: change.label, createdBy: change.metadata?.createdBy } : null, inScene, simulated, votes, application, applyNeeded, check, pay, screen, supplier }),
    [change, inScene, simulated, votes, application, check, pay, screen, supplier],
  );
  const [open, setOpen] = useState<StageId | null>(null);
  const shown = stages.find((s) => s.id === open);
  const [all, setAll] = useState(false);
  const next = nextStage(stages);

  return (
    <div className={`v2-panel px-2.5 py-1.5 ${className}`} role="group" aria-label="Decision passport">
      <div className="flex flex-col gap-1.5">
        <div className="min-w-0 text-[10.5px] leading-tight text-white/55">
          <div className="uppercase tracking-wide">Where this change stands</div>
          <div className="truncate text-white/85" title={change?.label}>{change ? change.label : "No change yet"} · {stagesDone(stages)} of {stages.length}</div>
        </div>
        {!compact && <ol className="flex flex-wrap items-center gap-1">
          {stages.map((s) => (
            <li key={s.id} className="flex items-center gap-1">
              <button
                type="button"
                onMouseEnter={() => setOpen(s.id)}
                onMouseLeave={() => setOpen(null)}
                onFocus={() => setOpen(s.id)}
                onBlur={() => setOpen(null)}
                onClick={() => onOpen?.(s.id)}
                aria-label={`${s.label}: ${s.done ? "done" : s.active ? "under way" : "not yet"}. ${s.detail}`}
                className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] transition-colors ${s.done ? "border-emerald-400/60 bg-emerald-400/15 text-emerald-100" : s.active ? "border-amber-300/60 bg-amber-300/10 text-amber-100" : "border-white/15 text-white/45"}`}
              >
                {s.done ? <Check size={10} aria-hidden /> : <span className={`h-1.5 w-1.5 rounded-full ${s.active ? "bg-amber-300" : "bg-white/25"}`} aria-hidden />}
                {s.label}
              </button>
            </li>
          ))}
        </ol>}
      </div>
      {shown && <div className="mt-1 text-[10.5px] leading-snug text-white/65">{shown.label}: {shown.detail}</div>}
      {change && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-white/10 pt-1.5">
          {next ? (
            <>
              <button type="button" onClick={() => onOpen?.(next.id)} className="inline-flex items-center gap-1 rounded-[4px] border border-signal-300/60 bg-signal-300/10 px-2 py-1 text-[11px] text-signal-300 hover:bg-signal-300/20">
                Next: {STAGE_ACTION[next.id]} <ArrowRight size={11} aria-hidden />
              </button>
              <span className="order-last basis-full text-[11px] leading-snug text-white/60">{next.detail}</span>
            </>
          ) : (
            <span className="flex-1 text-[11px] text-emerald-200">All steps are done for this change.</span>
          )}
          <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all} className="ml-auto inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[10.5px] text-white/55 hover:text-white">
            {all ? "Hide the steps" : `All ${stages.length} steps`} <ChevronDown size={11} aria-hidden className={all ? "rotate-180" : ""} />
          </button>
        </div>
      )}
      {change && all && (
        <ol className="mt-1.5 space-y-1">
          {stages.map((s, i) => (
            <li key={s.id} className="flex items-start gap-2 rounded-[4px] border border-white/10 px-2 py-1.5">
              <span aria-hidden className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] ${s.done ? "bg-emerald-400/25 text-emerald-100" : s.active ? "bg-amber-300/20 text-amber-100" : "bg-white/10 text-white/50"}`}>{s.done ? <Check size={10} /> : i + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] text-white/90">
                  {s.label} <span className="text-white/45">· {s.done ? "done" : s.active ? "under way" : "not yet"}{AUTOMATIC.includes(s.id) ? " · runs on its own" : s.done ? "" : " · needs a person"}</span>
                </div>
                <div className="text-[10.5px] leading-snug text-white/60">{s.detail}</div>
              </div>
              <button type="button" onClick={() => onOpen?.(s.id)} className="shrink-0 rounded-[4px] border border-white/15 px-1.5 py-0.5 text-[10.5px] text-white/75 hover:border-white/40 hover:text-white" aria-label={`${STAGE_ACTION[s.id]} (${s.label})`}>Open</button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
