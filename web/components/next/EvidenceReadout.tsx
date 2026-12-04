"use client";

// Shared read-outs for a checked photo: both readers' verdicts side by side, the integrity checks
// as a short list, what another photo should show, and the "needs review by a person" state.
// Every status is written out in words; colour and icons only repeat what the words say.

import { AlertTriangle, CheckCircle2, CircleDashed, HelpCircle, UserRoundSearch } from "lucide-react";
import { VERDICT_WORDS } from "@/lib/next/builtCheck";
import { ITEM_WORDS, SCREEN_WORDS, type Coverage, type DualItem, type DualView, type ItemVerdict } from "@/lib/next/dualRead";
import { CHECK_RESULT_WORDS, type CheckResult, type IntegrityCheck } from "@/lib/next/evidence";

const ITEM_TONE: Record<ItemVerdict, string> = { present: "text-signal-300", absent: "text-risk-300", unclear: "text-white/60" };
const AGREED_WORDS: Record<DualItem["agreed"], string> = { present: "Present (both agree)", absent: "Absent (both agree)", unclear: "Not settled", disagree: "Readers disagree" };
const AGREED_TONE: Record<DualItem["agreed"], string> = { present: "text-signal-300", absent: "text-risk-300", unclear: "text-white/60", disagree: "text-warn-300" };
const RESULT_TONE: Record<CheckResult, string> = { pass: "text-signal-300", flag: "text-warn-300", not_available: "text-white/50" };
const RESULT_ICON: Record<CheckResult, typeof CheckCircle2> = { pass: CheckCircle2, flag: AlertTriangle, not_available: HelpCircle };

/** The "needs review by a person" state, with what triggered it. Rendered only when there is something to review. */
export function ReviewBanner({ triggers, note }: { triggers: string[]; note?: string }) {
  if (!triggers.length) return null;
  return (
    <div role="status" className="rounded-[4px] border border-warn-400/40 bg-warn-400/[0.07] p-2 text-[11px] leading-snug text-warn-300">
      <div className="flex items-center gap-1.5 text-[12px] font-semibold"><UserRoundSearch size={13} aria-hidden /> Needs review by a person</div>
      <div className="mt-0.5 text-white/70">{note ?? "This photo is not counted as a pass. What triggered the review:"}</div>
      <ul className="mt-1 space-y-0.5">
        {triggers.map((t, i) => <li key={i} className="flex gap-1.5"><span aria-hidden>·</span><span>{t}</span></li>)}
      </ul>
    </div>
  );
}

/** Both readers' verdicts, item by item, side by side. */
export function ReadersTable({ dual, compact = false }: { dual: DualView; compact?: boolean }) {
  const [a, b] = dual.readers;
  const cell = "px-1.5 py-1 align-top";
  const said = (v: ItemVerdict | null) => (v ? <span className={ITEM_TONE[v]}>{ITEM_WORDS[v]}</span> : <span className="text-white/45">No reading</span>);
  return (
    <div className="space-y-1">
      <div className="overflow-x-auto rounded-[4px] border border-line">
        <table className="w-full border-collapse text-left text-[11px] leading-snug text-white/80">
          <caption className="sr-only">What each of the two photo readers said about each expected item</caption>
          <thead>
            <tr className="border-b border-line text-white/50">
              <th scope="col" className={`${cell} font-normal`}>Expected item</th>
              <th scope="col" className={`${cell} font-normal`}>{a.label}</th>
              <th scope="col" className={`${cell} font-normal`}>{b.label}</th>
              <th scope="col" className={`${cell} font-normal`}>Counted as</th>
            </tr>
          </thead>
          <tbody>
            {dual.items.map((it, i) => (
              <tr key={i} className="border-b border-line">
                <th scope="row" className={`${cell} font-normal text-white/85`}>{it.item}</th>
                <td className={cell}>{said(it.a)}</td>
                <td className={cell}>{said(it.b)}</td>
                <td className={`${cell} ${AGREED_TONE[it.agreed]}`}>{AGREED_WORDS[it.agreed]}</td>
              </tr>
            ))}
            <tr className="border-b border-line">
              <th scope="row" className={`${cell} font-normal text-white/60`}>Overall</th>
              {[a, b].map((r) => <td key={r.id} className={cell}>{r.ok && r.verdict ? VERDICT_WORDS[r.verdict] : <span className="text-warn-300">Failed: {r.reason}</span>}</td>)}
              <td className={`${cell} ${dual.outcome === "needs_review" ? "text-warn-300" : "text-white/85"}`}>{dual.outcomeWords}</td>
            </tr>
            <tr>
              <th scope="row" className={`${cell} font-normal text-white/60`}>Photo of a screen or print?</th>
              {[a, b].map((r) => <td key={r.id} className={`${cell} ${r.screenOrPrint === "yes" ? "text-warn-300" : ""}`}>{r.screenOrPrint ? SCREEN_WORDS[r.screenOrPrint] : "No reading"}</td>)}
              <td className={cell} />
            </tr>
          </tbody>
        </table>
      </div>
      {!compact && [a, b].map((r) => r.ok && r.reason ? <div key={r.id} className="text-[10.5px] italic leading-snug text-white/50"><span className="not-italic text-white/40">{r.label}&apos;s note:</span> {r.reason}</div> : null)}
      {dual.decision ? (
        <div className="text-[10.5px] leading-snug text-white/60">
          <span className="text-white/40">Gemini Decision 1, probability each item is in the photo:</span>{" "}
          {dual.decision.items.map((d, i) => (
            <span key={i}>{i ? " · " : ""}{d.item}: <strong className={`font-semibold ${d.pYes !== null && d.pYes < 0.5 ? "text-warn-300" : "text-white/85"}`}>{d.pYes === null ? "no answer" : `${Math.round(d.pYes * 100)}%`}</strong></span>
          ))}
          <span className="text-white/40"> ({dual.decision.ms} ms; shown for comparison, the two readers and the approver decide)</span>
        </div>
      ) : null}
      {dual.decisionNote ? <div className="text-[10.5px] leading-snug text-warn-300">{dual.decisionNote}</div> : null}
      <div className="text-[10.5px] leading-snug text-white/45">
        {a.label}: {a.answeredBy ?? a.model}. {b.label}: {b.answeredBy ?? b.model}. {dual.independenceNote} An item counts as present only when both readers say so.
      </div>
    </div>
  );
}

/** The integrity checks as a short list: pass / flag / not available, with the reason. */
export function IntegrityList({ checks }: { checks: IntegrityCheck[] }) {
  if (!checks.length) return null;
  return (
    <ul className="space-y-0.5" aria-label="Integrity checks on this photo">
      {checks.map((c, i) => {
        const Icon = RESULT_ICON[c.result];
        return (
          <li key={`${c.id}-${i}`} className="flex gap-1.5 text-[11px] leading-snug">
            <Icon size={12} className={`mt-0.5 shrink-0 ${RESULT_TONE[c.result]}`} aria-hidden />
            <span className="text-white/70">
              <span className={`font-semibold ${RESULT_TONE[c.result]}`}>{CHECK_RESULT_WORDS[c.result]}{c.blocks && c.result === "flag" ? " (photo not usable)" : ""}:</span>{" "}
              <span className="text-white/90">{c.label}.</span> {c.reason}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Which expected items the accepted photos have shown, and what the next photo should show. */
export function CoverageNote({ coverage, photosCounted }: { coverage: Coverage; photosCounted?: number }) {
  if (!coverage.items.length) return null;
  return (
    <div className="space-y-1">
      <ul className="space-y-0.5 text-[11px] leading-snug">
        {coverage.items.map((it, i) => {
          const Icon = it.evidenced ? CheckCircle2 : CircleDashed;
          return (
            <li key={i} className="flex gap-1.5">
              <Icon size={12} className={`mt-0.5 shrink-0 ${it.evidenced ? "text-signal-300" : "text-white/45"}`} aria-hidden />
              <span className="text-white/75"><span className={it.evidenced ? "text-signal-300" : "text-white/60"}>{it.evidenced ? "Shown" : "Not shown yet"}:</span> {it.item}{it.evidenced && it.photos.length ? ` (photo ${it.photos.join(", ")})` : ""}</span>
            </li>
          );
        })}
      </ul>
      {photosCounted != null && <div className="text-[10.5px] text-white/45">{photosCounted === 0 ? "No photo has been accepted for this yet." : `From ${photosCounted} accepted ${photosCounted === 1 ? "photo" : "photos"}. A photo counts only where both readers agree.`}</div>}
      {coverage.request ? (
        <div role="status" className="flex items-start gap-1.5 rounded-[4px] border border-sky-300/30 bg-sky-300/[0.06] p-2 text-[11.5px] leading-snug text-white/90">
          <span><strong className="font-semibold">Not complete.</strong> {coverage.request}</span>
        </div>
      ) : (
        <div className="text-[11px] text-signal-300">Complete: every expected item has been shown.</div>
      )}
    </div>
  );
}
