"use client";

// Vendor screening: the officer's side.
// Pick a vendor from the directory, screen it, read why it scored as it did, then record a decision.
// The language model reads and summarises sources; fixed rules compute the score; a person decides.
// No source, no points. This is press and directory screening, not a sanctions or legal check.

import { useEffect, useId, useMemo, useState } from "react";
import { AlertTriangle, Check, CircleHelp, ExternalLink, Loader2, Search, ShieldQuestion, UserCheck, X } from "lucide-react";
import type { AssetKind } from "@/lib/compass/act/decisionBrief";
import { VERIFICATION_LABELS, vendorsForKinds, type Vendor, type VendorCity } from "@/lib/compass/act/vendors";
import {
  BAND_RULES, CONFIDENCE_RULES, OWN_CLAIM_FACTOR, VENDOR_CHECK_LIMITS, VENDOR_DECISIONS, VENDOR_NOTE_MAX, VENDOR_RULES,
  type ConfidenceBasis, type ScoreLine, type VendorBand, type VendorCheckRecord, type VendorConfidence, type VendorDecision, type VendorFinding,
} from "@/lib/next/vendorCheck";
import RecordedTag, { readRecorded, type RecordedMark } from "./RecordedTag";

/** What the person recorded. `decidedBy` is always "person": neither the model nor the score can set a decision. */
export interface VendorDecisionEvent {
  vendor: string;
  band: VendorBand;
  score: number;
  decidedBy: "person";
  note: string;
  decision: VendorDecision;
  confidence: VendorConfidence;
  decidedAt: string;
  /** The same decision in the shape an outcome contract carries (OutcomeContractPanel `vendorCheck`). */
  record: VendorCheckRecord;
}

export interface VendorCheckPanelProps {
  city?: VendorCity;
  /** Asset kinds of the planned change; the directory vendors for these kinds are offered. */
  assetKinds: AssetKind[];
  onDecision?: (decision: VendorDecisionEvent) => void;
  className?: string;
}

interface CheckResult {
  vendor: { name: string; city: string; website: string; verification: Vendor["verification"] };
  mode: "live" | "directory-only";
  reason?: string;
  score: number;
  band: VendorBand;
  bandReason: string;
  confidence: VendorConfidence;
  confidenceBasis: ConfidenceBasis;
  lines: ScoreLine[];
  conditions: string[];
  findings: VendorFinding[];
  unscored: VendorFinding[];
  searchQueries: string[];
  searchSuggestionsHtml?: string;
  guard: { statementsProduced: number; statementsKept: number; statementsDroppedNoSource: number };
  limits: string[];
  checkedAt: string;
  recorded?: RecordedMark | null;
}

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-signal-300";
const BAND_STYLE: Record<VendorBand, { box: string; text: string; Icon: typeof Check }> = {
  proceed: { box: "border-signal-400/40 bg-signal-300/[0.06]", text: "text-signal-300", Icon: Check },
  "proceed with conditions": { box: "border-warn-300/40 bg-warn-300/[0.06]", text: "text-warn-300", Icon: AlertTriangle },
  "refer to a person": { box: "border-red-400/40 bg-red-400/[0.06]", text: "text-red-300", Icon: UserCheck },
};
const DECISION_LABEL: Record<VendorDecision, string> = { proceed: "Proceed", "proceed with conditions": "Proceed with conditions", "do not proceed": "Do not proceed" };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const points = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");
const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

function SourceLink({ url, title, date }: { url: string; title?: string; date?: string }) {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {}
  return (
    <span className="block">
      <a href={url} target="_blank" rel="noopener noreferrer" className={`inline-flex items-baseline gap-1 text-signal-300 underline decoration-signal-300/40 underline-offset-2 hover:text-signal-200 ${FOCUS}`}>
        <span className="break-words">{title || host || "Source"}</span>
        <ExternalLink size={10} aria-hidden className="shrink-0 self-center" />
        <span className="sr-only">(opens in a new tab)</span>
      </a>
      <span className="mono block text-[10px] text-white/45">{date ? `dated ${date}` : "no date"}</span>
    </span>
  );
}

export default function VendorCheckPanel({ city = "Singapore", assetKinds, onDecision, className = "" }: VendorCheckPanelProps) {
  const uid = useId();
  // One row per vendor: a vendor listed under two asset kinds is the same company.
  const vendors = useMemo(() => {
    const seen = new Set<string>();
    return vendorsForKinds(assetKinds, { city }).filter((v) => (seen.has(v.name) ? false : (seen.add(v.name), true)));
  }, [assetKinds, city]);

  const [name, setName] = useState(vendors[0]?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [choice, setChoice] = useState<VendorDecision | null>(null);
  const [note, setNote] = useState("");
  const [decided, setDecided] = useState<VendorDecisionEvent | null>(null);

  useEffect(() => {
    if (!vendors.some((v) => v.name === name)) setName(vendors[0]?.name ?? "");
  }, [vendors, name]);
  // A result belongs to the vendor it was run for: changing the vendor clears it and any decision.
  useEffect(() => {
    setResult(null);
    setError(null);
    setChoice(null);
    setNote("");
    setDecided(null);
  }, [name, city]);

  const picked = vendors.find((v) => v.name === name) ?? null;

  const screen = async () => {
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    setChoice(null);
    setDecided(null);
    try {
      const res = await fetch("/api/next/vendor-check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vendorName: picked.name, city }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || typeof data.score !== "number") throw new Error(data?.error ?? `the server answered HTTP ${res.status}`);
      setResult({ ...data, recorded: readRecorded(data.recorded) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // Proceeding against a referral needs the person's reason on the record.
  const noteNeeded = !!result && !!choice && result.band === "refer to a person" && choice !== "do not proceed";
  const noteOk = note.trim().length <= VENDOR_NOTE_MAX && (!noteNeeded || note.trim().length >= 3);

  const record = () => {
    if (!result || !choice || !noteOk) return;
    const decidedAt = new Date().toISOString();
    const clean = note.replace(/\s+/g, " ").trim();
    const event: VendorDecisionEvent = {
      vendor: result.vendor.name, band: result.band, score: result.score, decidedBy: "person", note: clean, decision: choice, confidence: result.confidence, decidedAt,
      record: { vendor: result.vendor.name, score: result.score, band: result.band, confidence: result.confidence, decision: choice, decidedAt, note: clean },
    };
    setDecided(event);
    onDecision?.(event);
  };

  const findingOf = (id: string) => result?.findings.find((f) => f.id === id);
  const field = "mt-1 w-full rounded-[4px] border border-line bg-ink-1 px-2 py-1.5 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 placeholder:text-white/35 focus:border-white/25";
  const band = result ? BAND_STYLE[result.band] : null;

  return (
    <section className={`v2-panel space-y-3 p-3 ${className}`} aria-label="Vendor screening">
      <h3 className="flex items-center gap-1.5 text-[12.5px] text-white"><ShieldQuestion size={14} className="text-signal-300" aria-hidden /> Vendor screening</h3>
      <p className="text-[11.5px] leading-snug text-white/60">
        Screen a vendor before money is committed. The language model reads and summarises sources; fixed rules compute the score; a person decides. No source, no points: a finding without a source link adds nothing to the score.
      </p>
      <div className="flex items-start gap-1.5 rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[11px] leading-snug text-white/75">
        <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn-300" aria-hidden />
        <span><strong className="font-semibold text-white">Press and directory screening only.</strong> This is not a sanctions check, a legal check or a credit check, and it does not cover any official list.</span>
      </div>

      {vendors.length === 0 ? (
        <p className="text-[11.5px] text-white/50">The directory has no vendor in {city} for this kind of change.</p>
      ) : (
        <div className="space-y-2">
          <label className="block text-[11px] text-white/55">
            Vendor ({city})
            <select value={name} onChange={(e) => setName(e.target.value)} disabled={busy} className={field}>
              {vendors.map((v) => <option key={v.name} value={v.name}>{v.name} · directory tag: {v.verification}</option>)}
            </select>
          </label>
          {picked && (
            <p className="text-[11px] leading-snug text-white/55">
              {picked.offers} <span className="text-white/40">Directory tag {picked.verification}: {VERIFICATION_LABELS[picked.verification]}.</span>
            </p>
          )}
          <button type="button" className={`v2-btn-primary ${FOCUS}`} disabled={!picked || busy} onClick={() => void screen()}>
            {busy ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Search size={13} aria-hidden />} {busy ? "Screening…" : "Screen this vendor"}
          </button>
        </div>
      )}

      <div role="status" aria-live="polite" className="space-y-3">
        {busy && <p className="text-[11.5px] text-white/60">Reading the directory record and searching recent public reporting. This takes up to 15 seconds.</p>}
        {error && <p role="alert" className="text-[11.5px] leading-snug text-red-300">The screening did not run: {error}</p>}

        {result && band && (
          <>
            <div className={`space-y-1.5 rounded-[4px] border p-2.5 ${band.box}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-[12.5px] text-white">{result.vendor.name}</div>
                  <div className={`flex items-center gap-1 text-[12px] font-semibold ${band.text}`}><band.Icon size={13} aria-hidden /> Result: {cap(result.band)}</div>
                </div>
                <div className="text-right">
                  <div className="mono text-[20px] leading-none text-white">{result.score}<span className="text-[11px] text-white/45"> / 100</span></div>
                  <div className="text-[10px] text-white/45">score from the rules table</div>
                </div>
              </div>
              <p className="text-[11px] leading-snug text-white/70">{result.bandReason}</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-[3px] border border-dashed border-white/30 px-1.5 py-0.5 text-[10.5px] text-white/85">
                  <CircleHelp size={10} aria-hidden /> Confidence: {result.confidence}
                </span>
                <span className="rounded-[3px] border border-line px-1.5 py-0.5 text-[10.5px] text-white/70">{result.mode === "live" ? "Directory + live search" : "Directory only: no search ran"}</span>
                <RecordedTag recorded={result.recorded} />
              </div>
              <p className="text-[10.5px] leading-snug text-white/55">Confidence is worked out apart from the score. {result.confidenceBasis.reason}</p>
              {result.reason && <p className="text-[11px] leading-snug text-warn-300">{result.reason}</p>}
              <p className="mono text-[10px] text-white/40">Checked {when(result.checkedAt)}</p>
            </div>

            <div>
              <h4 className="text-[11px] uppercase tracking-wider text-white/45">Why this score?</h4>
              <div className="mt-1 overflow-x-auto rounded-[4px] border border-line">
                <table className="w-full min-w-[420px] border-collapse text-left text-[11px] leading-snug">
                  <caption className="sr-only">Each rule that applied to {result.vendor.name}, its points, the finding it read and the source of that finding.</caption>
                  <thead>
                    <tr className="border-b border-line text-[10px] uppercase tracking-wider text-white/45">
                      <th scope="col" className="px-2 py-1.5 font-normal">Rule</th>
                      <th scope="col" className="px-2 py-1.5 text-right font-normal">Points</th>
                      <th scope="col" className="px-2 py-1.5 font-normal">Finding</th>
                      <th scope="col" className="px-2 py-1.5 font-normal">Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.lines.map((l, i) => {
                      const f = l.findingIds.map(findingOf).find(Boolean);
                      return (
                        <tr key={i} className="border-b border-line align-top last:border-b-0">
                          <th scope="row" className="px-2 py-1.5 font-normal text-white/90">
                            {l.label}
                            {l.note && <span className="block text-[10px] text-white/45">{cap(l.note)}.</span>}
                          </th>
                          <td className={`mono whitespace-nowrap px-2 py-1.5 text-right ${l.points > 0 ? "text-signal-300" : l.points < 0 ? "text-red-300" : "text-white/55"}`}>{points(l.points)}</td>
                          <td className="px-2 py-1.5 text-white/75">
                            {f ? f.statement : l.ruleId === "base" ? "Assumed starting value for every directory vendor." : "—"}
                            {f && <span className="block text-[10px] text-white/40">{f.origin === "search" ? "From search, summarised by the model" : f.ownClaim ? "From the directory: vendor's own claim" : "From the directory"}</span>}
                          </td>
                          <td className="px-2 py-1.5">
                            {l.sources.length ? l.sources.map((s, k) => <SourceLink key={k} url={s.url} title={s.title} date={s.date} />) : <span className="text-white/40">{l.ruleId === "base" ? "None (assumed)" : "None"}</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line">
                      <th scope="row" className="px-2 py-1.5 font-normal text-white/90">Total, kept between 0 and 100</th>
                      <td className="mono px-2 py-1.5 text-right text-white">{result.score}</td>
                      <td colSpan={2} />
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="mt-1 text-[10.5px] leading-snug text-white/45">
                The model wrote {result.guard.statementsProduced} statement{result.guard.statementsProduced === 1 ? "" : "s"}; {result.guard.statementsKept} kept with a source the search service returned; {result.guard.statementsDroppedNoSource} dropped for having none. Source links come from the search service, never from the model's text.
              </p>
            </div>

            {result.unscored.length > 0 && (
              <div>
                <h4 className="text-[11px] uppercase tracking-wider text-white/45">Not scored: no source</h4>
                <ul className="mt-1 space-y-1 text-[11px] leading-snug text-white/65">
                  {result.unscored.map((f) => <li key={f.id} className="rounded-[4px] border border-dashed border-white/20 px-2 py-1"><span className="text-white/45">Unscored, 0 points:</span> {f.statement}</li>)}
                </ul>
              </div>
            )}

            <div>
              <h4 className="text-[11px] uppercase tracking-wider text-white/45">Conditions</h4>
              {result.conditions.length ? (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] leading-snug text-white/75">{result.conditions.map((c, i) => <li key={i}>{c}</li>)}</ul>
              ) : (
                <p className="mt-1 text-[11px] text-white/55">None from the rules.</p>
              )}
            </div>

            {result.searchSuggestionsHtml && (
              <div>
                <h4 className="text-[11px] uppercase tracking-wider text-white/45">Search suggestions from Google</h4>
                {/* Shown as the search service provides it. Sandboxed: no scripts, links open in a new tab. */}
                <iframe title="Google Search suggestions for this screening" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={result.searchSuggestionsHtml} className="mt-1 h-[64px] w-full rounded-[4px] border border-line bg-white" />
              </div>
            )}

            <div>
              <h4 className="text-[11px] uppercase tracking-wider text-white/45">Limits</h4>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10.5px] leading-snug text-white/55">{(result.limits.length ? result.limits : VENDOR_CHECK_LIMITS).map((l, i) => <li key={i}>{l}</li>)}</ul>
            </div>

            <fieldset className="space-y-2 rounded-[4px] border border-line p-2.5" disabled={!!decided}>
              <legend className="px-1 text-[11px] text-white/70">Your decision</legend>
              <p className="text-[11px] leading-snug text-white/55">The score and the result above are an aid. Only you can record a decision; nothing is recorded until you do.</p>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Decision">
                {VENDOR_DECISIONS.map((d) => (
                  <button key={d} type="button" role="radio" aria-checked={choice === d} data-active={choice === d} className={`v2-btn ${FOCUS}`} onClick={() => setChoice(d)}>
                    {d === "do not proceed" ? <X size={11} aria-hidden /> : <Check size={11} aria-hidden />} {DECISION_LABEL[d]}
                    {choice === d && <span className="sr-only">(selected)</span>}
                  </button>
                ))}
              </div>
              <label htmlFor={`${uid}-note`} className="block text-[11px] text-white/55">
                Short note{noteNeeded ? " (needed: the result was to refer this vendor to a person)" : " (optional)"}
                <input id={`${uid}-note`} type="text" value={note} maxLength={VENDOR_NOTE_MAX} onChange={(e) => setNote(e.target.value)} aria-invalid={!noteOk} className={field} placeholder="Why you decided this" />
              </label>
              {!decided && (
                <button type="button" className={`v2-btn-primary ${FOCUS}`} disabled={!choice || !noteOk} onClick={record}>
                  <UserCheck size={13} aria-hidden /> Record my decision
                </button>
              )}
            </fieldset>
            {decided && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[11px] leading-snug text-white/80">
                <span><strong className="font-semibold text-white">Decision recorded by a person: {DECISION_LABEL[decided.decision]}.</strong> {when(decided.decidedAt)}{decided.note ? `. Note: ${decided.note}` : ""}</span>
                <button type="button" className={`v2-btn !h-6 !px-2 !text-[10.5px] ${FOCUS}`} onClick={() => setDecided(null)}>Change</button>
              </div>
            )}
          </>
        )}
      </div>

      <details className="text-[11px] text-white/60">
        <summary className={`cursor-pointer select-none ${FOCUS}`}>Rules table (every weight is an assumed value)</summary>
        <div className="mt-1.5 space-y-2">
          <div className="overflow-x-auto rounded-[4px] border border-line">
            <table className="w-full min-w-[420px] border-collapse text-left text-[10.5px] leading-snug">
              <caption className="sr-only">The fixed scoring rules. All weights are assumed values.</caption>
              <thead>
                <tr className="border-b border-line text-[10px] uppercase tracking-wider text-white/45">
                  <th scope="col" className="px-2 py-1 font-normal">Rule</th>
                  <th scope="col" className="px-2 py-1 text-right font-normal">Points (assumed)</th>
                  <th scope="col" className="px-2 py-1 text-right font-normal">Cap</th>
                  <th scope="col" className="px-2 py-1 font-normal">Applies when</th>
                </tr>
              </thead>
              <tbody>
                {VENDOR_RULES.map((r) => (
                  <tr key={r.id} className="border-b border-line align-top last:border-b-0">
                    <th scope="row" className="px-2 py-1 font-normal text-white/85">{r.label}</th>
                    <td className="mono whitespace-nowrap px-2 py-1 text-right text-white/80">{points(r.points)}</td>
                    <td className="mono whitespace-nowrap px-2 py-1 text-right text-white/55">{r.cap != null ? points(r.cap) : "none"}</td>
                    <td className="px-2 py-1 text-white/60">{r.applies}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="leading-snug">Claims the directory has not verified count at {OWN_CLAIM_FACTOR * 100}% of a rule's points (assumed). A finding with no source link scores nothing.</p>
          <div>
            <div className="text-white/75">Result</div>
            <ul className="list-disc space-y-0.5 pl-4 leading-snug">{BAND_RULES.map((b, i) => <li key={i}>{b}</li>)}</ul>
          </div>
          <div>
            <div className="text-white/75">Confidence</div>
            <ul className="list-disc space-y-0.5 pl-4 leading-snug">{CONFIDENCE_RULES.map((b, i) => <li key={i}>{b}</li>)}</ul>
          </div>
        </div>
      </details>
    </section>
  );
}
