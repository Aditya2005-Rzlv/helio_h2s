"use client";

// Inline feasibility badge for one change: an icon and words for the status (never colour alone),
// and the reasons on demand. Props only; the result comes from lib/next/feasibility.ts.

import { useId, useState } from "react";
import { CheckCircle2, AlertTriangle, Ban, ChevronDown, MapPin, type LucideIcon } from "lucide-react";
import { STATUS_TEXT, type ChangeResult, type Issue, type Status } from "@/lib/next/feasibility";
import type { LngLat } from "@/lib/next/geo";

export const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-300";

export const STATUS_STYLE: Record<Status, { Icon: LucideIcon; text: string; border: string; bg: string }> = {
  ok: { Icon: CheckCircle2, text: "text-signal-300", border: "border-signal-400/40", bg: "bg-signal-400/[0.07]" },
  warning: { Icon: AlertTriangle, text: "text-warn-300", border: "border-warn-400/40", bg: "bg-warn-400/[0.07]" },
  blocked: { Icon: Ban, text: "text-risk-300", border: "border-risk-400/40", bg: "bg-risk-400/[0.07]" },
};

const SEVERITY_WORD = { warning: "Check", blocked: "Blocked" } as const;

/** "roadConnectToleranceM" → "road connect tolerance". */
const constantName = (key: string) => key.replace(/(M2|M|Deg|Share)$/, "").replace(/([A-Z])/g, " $1").toLowerCase().trim();

/** One reason: what is wrong, on what basis, how to resolve it, and a jump to the place. */
export function IssueRow({ issue, onShowOnMap }: { issue: Issue; onShowOnMap?: (location: LngLat, issue: Issue) => void }) {
  const s = STATUS_STYLE[issue.severity];
  return (
    <li className="flex items-start gap-1.5 text-[11px] leading-snug">
      <s.Icon size={12} className={`mt-0.5 shrink-0 ${s.text}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="text-white/85">
          <span className={`mono mr-1 text-[9.5px] uppercase tracking-wider ${s.text}`}>{SEVERITY_WORD[issue.severity]}</span>
          {issue.message}
        </div>
        {issue.fix && <div className="mt-0.5 text-white/55">{issue.fix}</div>}
        <div className="mt-0.5 text-[10px] text-white/40">
          {issue.basis === "measured" ? "From map data." : "Uses an assumed value: "}
          {issue.basis === "assumed" &&
            issue.assumed.map((a, i) => (
              <span key={a.name} title={a.note}>
                {i > 0 && ", "}
                {constantName(a.name)} {a.value} {a.unit}
              </span>
            ))}
          {issue.basis === "assumed" && "."}
        </div>
      </div>
      {issue.location && onShowOnMap && (
        <button type="button" onClick={() => onShowOnMap(issue.location as LngLat, issue)} className={`v2-btn !h-6 shrink-0 !px-1.5 !text-[10.5px] ${FOCUS}`} aria-label={`Show on map: ${issue.message}`}>
          <MapPin size={11} aria-hidden="true" />
          Show
        </button>
      )}
    </li>
  );
}

export interface FeasibilityBadgeProps {
  /** Result for the change; null or undefined while it has not been checked. */
  result: ChangeResult | null | undefined;
  /** Start with the reasons open. */
  defaultOpen?: boolean;
  /** Called with the conflict's [lng, lat] when the user asks to see it. */
  onShowOnMap?: (location: LngLat, issue: Issue) => void;
  className?: string;
}

export default function FeasibilityBadge({ result, defaultOpen = false, onShowOnMap, className = "" }: FeasibilityBadgeProps) {
  const [open, setOpen] = useState(defaultOpen);
  const listId = useId();
  if (!result) {
    return <span className={`mono inline-flex items-center rounded-[3px] border border-line px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider text-white/40 ${className}`}>Not checked</span>;
  }
  const s = STATUS_STYLE[result.status];
  const n = result.issues.length;
  const chip = `mono inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider whitespace-nowrap ${s.text} ${s.border} ${s.bg}`;
  const label = (
    <>
      <s.Icon size={10} aria-hidden="true" />
      {STATUS_TEXT[result.status]}
      {n > 0 && <span className="text-white/60">· {n} {n === 1 ? "reason" : "reasons"}</span>}
    </>
  );
  if (n === 0) return <span className={`${chip} ${className}`} title="Passed the placement screen. A screening check, not engineering approval.">{label}</span>;
  return (
    <span className={`inline-block max-w-full align-top ${className}`}>
      <button type="button" className={`${chip} ${FOCUS}`} aria-expanded={open} aria-controls={listId} title={result.issues[0].message} onClick={() => setOpen((o) => !o)}>
        {label}
        <ChevronDown size={10} aria-hidden="true" className={open ? "rotate-180" : ""} />
      </button>
      {open && (
        <ul id={listId} className="mt-1.5 space-y-1.5 rounded-[4px] border border-line bg-white/[0.03] p-2">
          {result.issues.map((i, k) => (
            <IssueRow key={`${i.code}-${k}`} issue={i} onShowOnMap={onShowOnMap} />
          ))}
          {result.reduction && <li className="text-[11px] leading-snug text-white/70">{result.reduction.text}.</li>}
        </ul>
      )}
    </span>
  );
}
