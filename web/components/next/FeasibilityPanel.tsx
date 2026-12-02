"use client";

// Plan-level feasibility list: every change with its status and reasons, a jump to each conflict
// on the map, and the two ways out of a blocked change (reduce it to the size that fits, or remove
// it). Props only; the result comes from checkPlan in lib/next/feasibility.ts.

import { useMemo, useState } from "react";
import { Minimize2, Trash2, ShieldCheck } from "lucide-react";
import { STATUS_TEXT, type ChangeResult, type Issue, type PlanResult, type Status } from "@/lib/next/feasibility";
import type { LngLat } from "@/lib/next/geo";
import { FOCUS, IssueRow, STATUS_STYLE } from "./FeasibilityBadge";

export interface FeasibilityPanelProps {
  /** Result of checkPlan for the current plan; null while there is nothing to show. */
  plan: PlanResult | null;
  /** Called with the conflict's [lng, lat], the issue and the change it belongs to. */
  onShowOnMap?: (location: LngLat, issue: Issue, change: ChangeResult) => void;
  /** Called when the user accepts the reduced size. Apply reduceToFeasible(modifier, change) and replace the modifier. */
  onReduce?: (modifierId: string, change: ChangeResult) => void;
  /** Called when the user removes a change. */
  onRemove?: (modifierId: string) => void;
  /** Called when a change's row is clicked, to select it on the map. */
  onSelect?: (modifierId: string) => void;
  selectedId?: string | null;
  className?: string;
}

const ORDER: Record<Status, number> = { blocked: 0, warning: 1, ok: 2 };
const FILTERS: { id: "all" | "problems"; label: string }[] = [
  { id: "problems", label: "Needs action" },
  { id: "all", label: "All changes" },
];

export default function FeasibilityPanel({ plan, onShowOnMap, onReduce, onRemove, onSelect, selectedId = null, className = "" }: FeasibilityPanelProps) {
  const [filter, setFilter] = useState<"all" | "problems">("problems");
  const rows = useMemo(() => (plan ? plan.results.map((r, i) => ({ r, i })).sort((a, b) => ORDER[a.r.status] - ORDER[b.r.status] || a.i - b.i).map((x) => x.r) : []), [plan]);
  const problems = rows.filter((r) => r.status !== "ok");
  const shown = filter === "all" ? rows : problems;
  const overall = plan ? STATUS_STYLE[plan.status] : STATUS_STYLE.ok;

  return (
    <section className={`v2-panel space-y-2.5 p-3 ${className}`} aria-label="Feasibility of the plan">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[12.5px] text-white">
          <ShieldCheck size={13} aria-hidden="true" className="text-signal-300" />
          Can it be built here?
        </h3>
        {plan && plan.results.length > 0 && (
          <div className="flex gap-1" role="group" aria-label="Which changes to list">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" className={`v2-btn !h-6 !px-2 !text-[10.5px] ${FOCUS}`} data-active={filter === f.id} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                {f.label}
                <span className="mono text-white/45">{f.id === "all" ? rows.length : problems.length}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div role="status" aria-live="polite" className={`flex items-start gap-1.5 rounded-[4px] border p-2 text-[11.5px] leading-snug ${plan && plan.results.length ? `${overall.border} ${overall.bg} ${overall.text}` : "border-line text-white/55"}`}>
        {plan && plan.results.length > 0 && <overall.Icon size={13} className="mt-0.5 shrink-0" aria-hidden="true" />}
        <span>{!plan ? "The plan has not been checked yet." : plan.results.length === 0 ? "Add a change to see whether it can go where you put it." : plan.summary}</span>
      </div>

      {plan && plan.results.length > 0 && shown.length === 0 && <p className="text-[11.5px] text-white/60">Every change passed the placement screen.</p>}

      {shown.length > 0 && (
        <ul className="space-y-2">
          {shown.map((r) => {
            const s = STATUS_STYLE[r.status];
            const selected = r.modifierId === selectedId;
            return (
              <li key={r.modifierId} className={`rounded-[4px] border bg-white/[0.03] p-2 ${selected ? "border-signal-300/60" : "border-line"}`}>
                <div className="flex items-start justify-between gap-2">
                  {onSelect ? (
                    <button type="button" onClick={() => onSelect(r.modifierId)} aria-current={selected ? "true" : undefined} className={`min-w-0 text-left text-[12px] leading-snug text-white hover:text-signal-300 ${FOCUS}`}>
                      {r.label}
                    </button>
                  ) : (
                    <span className="min-w-0 text-[12px] leading-snug text-white">{r.label}</span>
                  )}
                  <span className={`mono inline-flex shrink-0 items-center gap-1 rounded-[3px] border px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider whitespace-nowrap ${s.text} ${s.border} ${s.bg}`}>
                    <s.Icon size={10} aria-hidden="true" />
                    {STATUS_TEXT[r.status]}
                  </span>
                </div>

                {r.roof && (
                  <div className="mt-1 text-[10.5px] text-white/45">
                    Roof: {r.roof.buildingName} · {r.roof.usableM2.toLocaleString("en-SG")} m² usable ({r.roof.usableBasis}) · asks for {r.roof.requestedM2.toLocaleString("en-SG")} m²
                    {r.roof.committedM2 > 0 && ` · ${r.roof.committedM2.toLocaleString("en-SG")} m² taken by earlier changes`}
                  </div>
                )}
                {r.unusableShare != null && r.unusableShare > 0 && (
                  <div className="mt-1 text-[10.5px] text-white/45">
                    {Math.round(r.unusableShare * 100)}% unusable · {Math.round(r.remainingAreaM2 ?? 0).toLocaleString("en-SG")} m² remains
                  </div>
                )}

                {r.issues.length > 0 && (
                  <ul className="mt-1.5 space-y-1.5">
                    {r.issues.map((i, k) => (
                      <IssueRow key={`${i.code}-${k}`} issue={i} onShowOnMap={onShowOnMap ? (loc, issue) => onShowOnMap(loc, issue, r) : undefined} />
                    ))}
                  </ul>
                )}

                {r.notChecked.length > 0 && (
                  <details className="mt-1.5 text-[10.5px] text-white/45">
                    <summary className={`cursor-pointer ${FOCUS}`}>Not checked for this change ({r.notChecked.length})</summary>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {r.notChecked.map((t) => (
                        <li key={t}>{t}</li>
                      ))}
                    </ul>
                  </details>
                )}

                {r.status !== "ok" && (onReduce || onRemove) && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {onReduce && r.reduction?.applicable && (
                      <button type="button" className={`v2-btn !h-7 ${FOCUS}`} onClick={() => onReduce(r.modifierId, r)}>
                        <Minimize2 size={12} aria-hidden="true" />
                        {r.reduction.text}
                      </button>
                    )}
                    {r.reduction && !r.reduction.applicable && <span className="text-[11px] text-white/60">{r.reduction.text}.</span>}
                    {onRemove && (
                      <button type="button" className={`v2-btn !h-7 ${FOCUS}`} onClick={() => onRemove(r.modifierId)} aria-label={`Remove ${r.label}`}>
                        <Trash2 size={12} aria-hidden="true" />
                        Remove
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {plan && plan.dataGaps.length > 0 && (
        <details className="text-[10.5px] text-white/45">
          <summary className={`cursor-pointer ${FOCUS}`}>What the map data does not hold ({plan.dataGaps.length})</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {plan.dataGaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </details>
      )}

      <p className="border-t border-line pt-2 text-[10.5px] leading-snug text-white/40">
        Screening checks on open map data, not engineering approval. A change that passes still needs a site survey{plan ? `; checked in ${plan.elapsedMs < 1 ? "under 1" : Math.round(plan.elapsedMs)} ms` : ""}.
      </p>
    </section>
  );
}
