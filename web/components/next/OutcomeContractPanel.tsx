"use client";

// Outcome contract: the planner's side.
// "Working" is proved over one or more separate visits (chosen when the contract is made). Its share
// is split equally between the visits. Every photo is read by two readers that must agree; the
// visits, both readings, the integrity checks and the amount released are listed on the contract.
//
// Hold the money for one plan change in tranches, then release each tranche only after its
// outcome is proved: built, working, accepted by residents. The planner points at the proof (a site
// check, a photo, a resident vote); the server reads it and decides. No money moves without the
// planner's click, and nothing here can reach PayPal's live system.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, FileCheck2, Loader2, RefreshCw, Upload } from "lucide-react";
import type { WorldModifier } from "@/lib/compass/world/types";
import { VERDICT_WORDS, type Verdict } from "@/lib/next/builtCheck";
import { usd } from "@/lib/next/pay/rules";
import type { VendorCheckRecord } from "@/lib/next/vendorCheck";
import { CONTRACT_AMOUNT, MILESTONE_STATE_WORDS, VISIT_RULES, proofNeeded, tranchePlan, validTotal, type ContractProgress, type MilestoneId, type MilestoneNumber, type MilestoneState } from "@/lib/next/pay/contractRules";
import type { VisitView } from "@/lib/next/pay/contractVisits";
import { CoverageNote, IntegrityList, ReadersTable, ReviewBanner } from "./EvidenceReadout";

type EvidenceView =
  | { type: "site_check"; at: string; taskId: string; attempt: number; verdict: Verdict; reason: string; readAgainst: "built" | "in_use"; visit?: number }
  | { type: "photo"; at: string; verdict: Verdict; reason: string; seen: string[]; readAgainst: "in_use"; visit?: number }
  | { type: "consult"; at: string; consultId: string; support: number; oppose: number; votes: number; supportShare: number };

interface MilestoneView {
  n: MilestoneNumber;
  id: MilestoneId;
  title: string;
  sharePct: number;
  cents: number;
  /** Which passing visit proves this tranche, on a contract with repeat visits. */
  pass?: number;
  state: MilestoneState;
  stateWords: string;
  proofNeeded: string;
  evidence: EvidenceView | null;
  paypal: Record<string, string | number | undefined>;
}
interface ContractView {
  id: string;
  createdAt: string;
  modifier: { id: string; label: string };
  totalCents: number;
  paidCents: number;
  payeeEmail: string;
  mode: "sandbox" | "simulated";
  funded: boolean;
  fundingError: string | null;
  inUse: { items: string[]; photoTip: string };
  milestones: MilestoneView[];
  events: { at: string; text: string }[];
  requiredPasses: number;
  minDaysBetween: number;
  progress: ContractProgress;
  visits: (VisitView & { trancheTitle: string; releasedCents: number; payoutConfirmed: boolean })[];
  vendorCheck?: VendorCheckRecord;
  vendorOverride?: { name: string; reason: string; at: string };
}

/** The vendor screening a contract carries: the result as reported and the decision a person recorded. */
function VendorCheckLine({ v, lead }: { v: VendorCheckRecord; lead: string }) {
  return (
    <div className="text-[11px] leading-snug text-white/65">
      <span className="text-white/40">{lead}</span> {v.vendor}: score {v.score} of 100, result "{v.band}", confidence {v.confidence}. Decision recorded by a person: <span className="text-white/90">{v.decision}</span>{v.note ? ` (${v.note})` : ""}.
    </div>
  );
}
/** One of this browser's paid site checks, as the paid check list returns it. */
interface SiteCheck {
  id: string;
  createdAt: string;
  modifier: { id: string; label: string };
  attempts: { n: number; reading: { verdict: Verdict } | null }[];
}

type Pair = { id: string; key: string };
const CONTRACT_KEYS = "helios-contract-keys";
/** The key the paid site check panel keeps its checks under. */
const SITE_CHECK_KEYS = "helios-pay-keys";
/** The key the resident vote panel keeps this area's vote under. */
const consultKey = (areaId: string) => `helios-consult:${areaId}`;

const readPairs = (key: string): Pair[] => {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((p) => p && typeof p.id === "string" && typeof p.key === "string") : [];
  } catch {
    return [];
  }
};
const writePairs = (p: Pair[]) => {
  try {
    localStorage.setItem(CONTRACT_KEYS, JSON.stringify(p.slice(0, 50)));
  } catch {}
};
const readConsultId = (areaId: string): string => {
  try {
    const v = JSON.parse(localStorage.getItem(consultKey(areaId)) ?? "null");
    return v && typeof v.id === "string" ? v.id : "";
  } catch {
    return "";
  }
};

const STATE_STYLE: Record<MilestoneState, { bar: string; text: string }> = {
  pending: { bar: "bg-white/10", text: "text-white/55" },
  proved: { bar: "bg-warn-300/60", text: "text-warn-300" },
  released: { bar: "bg-signal-300/45", text: "text-signal-300" },
  paid: { bar: "bg-signal-300", text: "text-signal-300" },
  payout_failed: { bar: "bg-red-400/70", text: "text-red-300" },
  voided: { bar: "bg-white/[0.04]", text: "text-white/35" },
};
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const day = (iso: string) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });
const fullDay = (iso: string) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
const VISIT_WORDS: Record<VisitView["result"], string> = { pass: "Passed", fail: "Failed", open: "Not finished" };
const VISIT_TONE: Record<VisitView["result"], string> = { pass: "text-signal-300", fail: "text-red-300", open: "text-warn-300" };
const PHOTO_TONE: Record<VisitView["photos"][number]["outcome"], string> = { accepted: "text-signal-300", needs_review: "text-warn-300", rejected: "text-red-300", not_shown: "text-red-300", unreadable: "text-white/60" };

/** Every visit made for "Working": date, result, both readers' verdicts, integrity checks, amount released. */
function VisitTimeline({ c }: { c: ContractView }) {
  const p = c.progress;
  return (
    <div className="space-y-1.5 rounded-[4px] border border-line bg-white/[0.02] p-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <div className="text-[12px] text-white">Visits</div>
        <div className={`text-[11px] ${p.stage === "closed" ? "text-signal-300" : p.blockedByFailedVisit ? "text-warn-300" : "text-white/65"}`}>{p.words}</div>
      </div>
      <div className="text-[11px] leading-snug text-white/55">
        {c.requiredPasses === 1
          ? "This contract needs one passing visit."
          : `This contract closes after ${c.requiredPasses} passing visits at least ${c.minDaysBetween} days apart. Each passing visit releases an equal part of the Working share, once you approve it. A failed visit takes back nothing already released.`}
      </div>
      {p.stage !== "closed" && (
        <div className="text-[11px] leading-snug text-white/75">
          <span className="text-white/45">Next visit:</span> {p.nextEligibleFrom ? `can be recorded from ${fullDay(p.nextEligibleFrom)}.` : "can be recorded now."}
        </div>
      )}
      {c.visits.length === 0 ? (
        <div className="text-[11px] text-white/40">No visit has been recorded yet.</div>
      ) : (
        <ol className="space-y-1.5">
          {c.visits.map((v) => (
            <li key={v.n} className="space-y-1 border-t border-line pt-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-[11.5px]">
                <span className="text-white/90">Visit {v.n} · {fullDay(v.concludedAt ?? v.startedAt)} · <span className={`font-semibold ${VISIT_TONE[v.result]}`}>{VISIT_WORDS[v.result]}</span></span>
                <span className="mono text-[10.5px] text-white/60">
                  {v.result === "pass" ? (v.releasedCents > 0 ? `${usd(v.releasedCents)} released${v.payoutConfirmed ? ", payout confirmed" : ", payout not confirmed yet"}` : "nothing released yet (waiting for your approval)") : "nothing released"}
                </span>
              </div>
              {v.note && <div className="text-[11px] leading-snug text-white/60">{v.note}</div>}
              {v.result === "open" && <CoverageNote coverage={v.coverage} photosCounted={v.photos.filter((ph) => ph.outcome === "accepted").length} />}
              <details className="text-[11px] text-white/60">
                <summary className="cursor-pointer select-none">{v.photos.length} {v.photos.length === 1 ? "photo" : "photos"}: {v.photos.map((ph) => ph.outcomeWords.toLowerCase()).join("; ")}</summary>
                <ol className="mt-1 space-y-2">
                  {v.photos.map((ph) => (
                    <li key={ph.n} className="space-y-1">
                      <div className="text-[11px] text-white/80">Photo {ph.n} · {time(ph.at)} · <span className={`font-semibold ${PHOTO_TONE[ph.outcome]}`}>{ph.outcomeWords}</span></div>
                      {ph.outcome === "needs_review" && <ReviewBanner triggers={ph.triggers} note="This photo does not count towards the visit. What triggered the review:" />}
                      {ph.outcome !== "needs_review" && ph.outcome !== "accepted" && ph.triggers.length > 0 && <div className="text-[11px] leading-snug text-white/65">{ph.triggers.join(" ")}</div>}
                      {ph.dual ? <ReadersTable dual={ph.dual} compact /> : <div className="text-[11px] text-white/45">No reader was asked about this photo.</div>}
                      <IntegrityList checks={ph.integrity} />
                    </li>
                  ))}
                </ol>
              </details>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** The three tranches as one bar: each segment as wide as its share, coloured by its state. */
function TrancheBar({ parts }: { parts: { n: number; title: string; sharePct: number; cents: number; state: MilestoneState; stateWords: string }[] }) {
  return (
    <div className="flex gap-1" role="list" aria-label="Tranches of this contract">
      {parts.map((p) => (
        <div key={p.n} role="listitem" className="min-w-0" style={{ width: `${p.sharePct}%` }}>
          <div className={`h-2 rounded-[2px] ${STATE_STYLE[p.state].bar}`} />
          <div className="mt-1 truncate text-[10.5px] text-white/85">{p.n}. {p.title}</div>
          <div className="mono text-[10.5px] text-white/60">{p.sharePct}% · {usd(p.cents)}</div>
          <div className={`text-[10px] leading-tight ${STATE_STYLE[p.state].text}`}>{p.stateWords}</div>
        </div>
      ))}
    </div>
  );
}

function evidenceLine(e: EvidenceView): string {
  if (e.type === "consult") return `Vote ${e.consultId.slice(0, 8)}: ${e.support} support, ${e.oppose} oppose (${Math.round(e.supportShare * 100)}% of ${e.votes} votes), read ${time(e.at)}.`;
  const against = e.readAgainst === "in_use" ? "read against the in-use list" : "read against the built list";
  const from = e.type === "site_check" ? `Site check ${e.taskId.slice(0, 8)}, photo ${e.attempt}` : "Uploaded photo";
  return `${from}, ${against}: ${e.readAgainst === "in_use" ? (e.verdict === "built" ? "in use" : VERDICT_WORDS[e.verdict].toLowerCase()) : VERDICT_WORDS[e.verdict].toLowerCase()}.${e.reason ? ` ${e.reason}` : ""}`;
}

function MilestoneRow({ c, m, checks, consultDefault, busy, act, upload }: {
  c: ContractView;
  m: MilestoneView;
  checks: SiteCheck[];
  consultDefault: string;
  busy: string | null;
  act: (tag: string, body: Record<string, unknown>) => Promise<void>;
  upload: (tag: string, file: File, milestone: number) => Promise<void>;
}) {
  const mine = checks.filter((t) => t.modifier.id === c.modifier.id && t.attempts.length > 0);
  const [checkId, setCheckId] = useState("");
  const [consultId, setConsultId] = useState(consultDefault);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!mine.some((t) => t.id === checkId)) setCheckId(mine[0]?.id ?? "");
  }, [mine, checkId]);
  useEffect(() => {
    setConsultId((v) => v || consultDefault);
  }, [consultDefault]);

  const tag = (what: string) => `${what}-${m.n}`;
  const spin = (what: string) => busy === tag(what);
  const failed = m.state === "payout_failed";
  // "Working" tranches are proved in order, one per visit, and not before the waiting period is over.
  const firstWorking = c.milestones.find((x) => x.id === "working" && x.state === "pending");
  const outOfOrder = m.id === "working" && m.state === "pending" && !!firstWorking && firstWorking.n !== m.n;
  const tooEarly = m.id === "working" && m.state === "pending" && !outOfOrder ? c.progress.nextEligibleFrom : null;
  const openVisit = m.id === "working" && m.state === "pending" && !outOfOrder ? c.visits.find((v) => v.result === "open" && v.tranche === m.n) : undefined;
  const blocked = outOfOrder || !!tooEarly;

  return (
    <div className="space-y-1.5 rounded-[4px] border border-line bg-white/[0.02] p-2">
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-[12px] text-white">{m.n}. {m.title}</div>
        <div className={`text-[11px] ${STATE_STYLE[m.state].text}`}>{m.stateWords}</div>
      </div>
      <div className="text-[11px] leading-snug text-white/60"><span className="text-white/40">Proof needed:</span> {m.proofNeeded}</div>
      {m.evidence && <div className="text-[11px] leading-snug text-white/75"><span className="text-white/40">Proof on record:</span> {evidenceLine(m.evidence)}</div>}

      {outOfOrder && firstWorking && <div className="text-[11px] leading-snug text-white/55">Waiting: &quot;{firstWorking.title}&quot; must be proved first.</div>}
      {tooEarly && <div role="status" className="text-[11px] leading-snug text-warn-300">Too early: passing visits must be at least {c.minDaysBetween} days apart. This visit can be recorded from {fullDay(tooEarly)}.</div>}
      {openVisit && openVisit.coverage.request && (
        <div className="space-y-1">
          <div className="text-[11px] text-white/45">Visit {openVisit.n} is under way:</div>
          <CoverageNote coverage={openVisit.coverage} photosCounted={openVisit.photos.filter((ph) => ph.outcome === "accepted").length} />
        </div>
      )}

      {m.state === "pending" && c.funded && m.id !== "accepted" && !blocked && (
        <div className="space-y-1.5">
          {mine.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <select value={checkId} onChange={(e) => setCheckId(e.target.value)} aria-label={`Site check to use as proof for ${m.title}`} className="min-w-0 flex-1 rounded-[4px] border border-line bg-ink-1 px-2 py-1.5 text-[11.5px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/25">
                {mine.map((t) => {
                  const last = t.attempts[t.attempts.length - 1];
                  return <option key={t.id} value={t.id}>{day(t.createdAt)} · {t.id.slice(0, 8)} · {last.reading ? VERDICT_WORDS[last.reading.verdict] : "no model reading"}</option>;
                })}
              </select>
              <button type="button" className="v2-btn" disabled={!!busy || !checkId} onClick={() => void act(tag("evidence"), { action: "evidence", milestone: m.n, taskId: checkId })}>
                {spin("evidence") ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <FileCheck2 size={11} aria-hidden />} Use this site check
              </button>
            </div>
          ) : (
            <div className="text-[11px] leading-snug text-white/45">This browser has no paid site check with a photo for this change. Order one in the Paid site check panel.</div>
          )}
          {m.id === "working" && (
            <div className="flex flex-wrap items-center gap-1.5">
              <input ref={fileRef} type="file" aria-label="Photo to use as proof" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(tag("upload"), f, m.n); }} />
              <button type="button" className="v2-btn" disabled={!!busy} onClick={() => fileRef.current?.click()}>
                {spin("upload") ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Upload size={11} aria-hidden />} Upload a photo of it in use
              </button>
              <span className="text-[10.5px] leading-snug text-white/45">{c.inUse.photoTip}</span>
            </div>
          )}
        </div>
      )}

      {m.state === "pending" && c.funded && m.id === "accepted" && (
        <div className="flex flex-wrap items-center gap-1.5">
          <input type="text" value={consultId} onChange={(e) => setConsultId(e.target.value.trim())} placeholder="Resident vote id" aria-label="Resident vote id" spellCheck={false} className="mono min-w-0 flex-1 rounded-[4px] border border-line bg-ink-1 px-2 py-1.5 text-[11px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 placeholder:text-white/35 focus:border-white/25" />
          <button type="button" className="v2-btn" disabled={!!busy || !consultId} onClick={() => void act(tag("evidence"), { action: "evidence", milestone: m.n, consultId })}>
            {spin("evidence") ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <FileCheck2 size={11} aria-hidden />} Read the vote
          </button>
        </div>
      )}

      {m.state === "proved" && (
        <div className="space-y-1.5">
          <div className="text-[11px] leading-snug text-white/60">Approving captures the held {usd(m.cents)} and sends it to {c.payeeEmail} through PayPal{c.mode === "sandbox" ? "'s sandbox" : " (simulated)"}. The other tranches are not touched.</div>
          <button type="button" className="v2-btn-primary" disabled={!!busy} onClick={() => void act(tag("approve"), { action: "approve", milestone: m.n })}>
            {spin("approve") ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Check size={12} aria-hidden />} Approve and release {usd(m.cents)}
          </button>
        </div>
      )}

      {(m.state === "released" || failed) && (
        <div className="space-y-1.5">
          <div className={`text-[11px] leading-snug ${failed ? "text-red-300" : "text-white/65"}`}>
            {failed
              ? `${m.paypal.payoutError ?? "PayPal did not pay the payee."} The hold of ${usd(m.cents)} was captured; the payee has not been paid.`
              : `The hold of ${usd(m.cents)} was captured. PayPal has not confirmed the payout yet (status: ${m.paypal.payoutItemStatus ?? m.paypal.payoutBatchStatus ?? "unknown"}). This updates by itself.`}
          </div>
          <button type="button" className="v2-btn" disabled={!!busy} onClick={() => void act(tag("approve"), { action: "approve", milestone: m.n })}>
            {spin("approve") ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <RefreshCw size={11} aria-hidden />} {failed ? "Send the payout again" : "Check the payout now"}
          </button>
        </div>
      )}

      {m.state === "pending" && (
        <button type="button" className="v2-btn" disabled={!!busy} onClick={() => void act(tag("void"), { action: "void", milestone: m.n })}>
          {spin("void") ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> : null} Cancel this tranche and release its hold
        </button>
      )}
    </div>
  );
}

function ContractCard({ c, ownerKey, checks, checkKeys, consultDefault, onChange }: { c: ContractView; ownerKey: string; checks: SiteCheck[]; checkKeys: Pair[]; consultDefault: string; onChange: (c: ContractView) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const finish = async (res: Response) => {
    const data = await res.json().catch(() => null);
    if (data?.contract) onChange(data.contract);
    if (!res.ok) throw new Error(data?.error ?? `the server answered HTTP ${res.status}`);
  };
  const run = async (tag: string, send: () => Promise<Response>) => {
    setBusy(tag);
    setError(null);
    try {
      await finish(await send());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      // A refused proof or a failed payout is written to the record: show the latest record.
      fetch(`/api/next/pay/contracts/${c.id}`, { headers: { "x-owner-key": ownerKey }, cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d?.contract && onChange(d.contract))
        .catch(() => {});
    } finally {
      setBusy(null);
    }
  };
  const act = (tag: string, body: Record<string, unknown>) => {
    const taskKey = typeof body.taskId === "string" ? checkKeys.find((p) => p.id === body.taskId)?.key : undefined;
    return run(tag, () => fetch(`/api/next/pay/contracts/${c.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, key: ownerKey, ...(taskKey ? { taskKey } : {}) }) }));
  };
  const upload = (tag: string, file: File, milestone: number) => {
    const form = new FormData();
    form.set("key", ownerKey);
    form.set("milestone", String(milestone));
    // The file's own date as the device reports it. The server also reads the photo's metadata itself.
    if (Number.isFinite(file.lastModified) && file.lastModified > 0) form.set("capture", JSON.stringify({ capturedAt: new Date(file.lastModified).toISOString(), capturedAtSource: "device" }));
    form.set("image", file);
    return run(tag, () => fetch(`/api/next/pay/contracts/${c.id}`, { method: "POST", body: form }));
  };

  return (
    <div className="space-y-2 rounded-[4px] border border-line bg-white/[0.02] p-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[12.5px] text-white">{c.modifier.label}</div>
          <div className="text-[11px] text-white/55">Pays {c.payeeEmail} · made {day(c.createdAt)}</div>
        </div>
        <div className="mono shrink-0 text-right text-[11px] text-white/70">
          {usd(c.totalCents)}
          <div className="text-[10px] text-white/40">{usd(c.paidCents)} paid so far</div>
        </div>
      </div>

      {c.fundingError && <div className="text-[11px] leading-snug text-red-300">The holds were not placed, so this contract is not active: {c.fundingError}</div>}

      {c.vendorCheck && <VendorCheckLine v={c.vendorCheck} lead="Vendor screening on record:" />}
      {c.vendorOverride && <div className="text-[11px] leading-snug text-risk-300">Made against a "do not proceed" screening. Override by {c.vendorOverride.name} (name as typed): {c.vendorOverride.reason}</div>}

      <TrancheBar parts={c.milestones} />

      <div className="space-y-1.5">
        {c.milestones.map((m) => <MilestoneRow key={m.n} c={c} m={m} checks={checks} consultDefault={consultDefault} busy={busy} act={act} upload={upload} />)}
      </div>

      <VisitTimeline c={c} />

      {error && <div role="alert" className="text-[11px] leading-snug text-red-300">{error}</div>}

      <details className="text-[10.5px] text-white/50">
        <summary className="cursor-pointer select-none">Record ({c.events.length})</summary>
        <ul className="mt-1 space-y-0.5 leading-snug">{c.events.map((e, i) => <li key={i}><span className="mono text-white/35">{time(e.at)}</span> {e.text}</li>)}</ul>
      </details>
    </div>
  );
}

export default function OutcomeContractPanel({ modifiers, year, areaId, areaName, vendorCheck }: {
  modifiers: WorldModifier[];
  year: number;
  areaId: string;
  areaName: string;
  /** Optional: the decision recorded in the vendor screening panel. When present it is stored with the next contract made here. */
  vendorCheck?: VendorCheckRecord | null;
}) {
  const [pickedId, setPickedId] = useState(modifiers[0]?.id ?? "");
  const [amountText, setAmountText] = useState((CONTRACT_AMOUNT.defaultCents / 100).toFixed(2));
  const [payee, setPayee] = useState("");
  const [passes, setPasses] = useState<number>(VISIT_RULES.requiredPasses.default);
  const [gapText, setGapText] = useState(String(VISIT_RULES.minDaysBetween.default));
  const [pairs, setPairs] = useState<Pair[]>([]);
  const [contracts, setContracts] = useState<ContractView[]>([]);
  const [checkKeys, setCheckKeys] = useState<Pair[]>([]);
  const [checks, setChecks] = useState<SiteCheck[]>([]);
  const [consultDefault, setConsultDefault] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pairsRef = useRef<Pair[]>([]);

  useEffect(() => {
    if (!modifiers.some((m) => m.id === pickedId)) setPickedId(modifiers[0]?.id ?? "");
  }, [modifiers, pickedId]);

  const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const refresh = useCallback(async () => {
    if (!pairsRef.current.length) return setContracts([]);
    try {
      const res = await post("/api/next/pay/contracts", { action: "list", pairs: pairsRef.current });
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.contracts)) setContracts(data.contracts);
    } catch {}
  }, []);

  /** This browser's paid site checks and this area's resident vote, read from where those panels keep them. */
  const refreshProofSources = useCallback(async () => {
    setConsultDefault(readConsultId(areaId));
    const keys = readPairs(SITE_CHECK_KEYS);
    setCheckKeys(keys);
    if (!keys.length) return setChecks([]);
    try {
      const res = await post("/api/next/pay/tasks", { action: "list", pairs: keys });
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.tasks)) setChecks(data.tasks);
    } catch {}
  }, [areaId]);

  useEffect(() => {
    const p = readPairs(CONTRACT_KEYS);
    pairsRef.current = p;
    setPairs(p);
    void refresh();
  }, [refresh]);

  useEffect(() => {
    void refreshProofSources();
  }, [refreshProofSources]);

  // While a payout is unconfirmed, look again every few seconds.
  const waiting = contracts.some((c) => c.milestones.some((m) => m.state === "released"));
  useEffect(() => {
    if (!waiting) return;
    const h = setInterval(() => void refresh(), 5000);
    return () => clearInterval(h);
  }, [waiting, refresh]);

  const picked = modifiers.find((m) => m.id === pickedId) ?? null;
  const totalCents = Math.round(Number(amountText) * 100);
  const amountOk = /^\d+(\.\d{1,2})?$/.test(amountText.trim()) && validTotal(totalCents);
  const payeeOk = /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(payee.trim());
  const gapDays = Number(gapText);
  const gapOk = /^\d{1,3}$/.test(gapText.trim()) && gapDays >= VISIT_RULES.minDaysBetween.min && gapDays <= VISIT_RULES.minDaysBetween.max;
  // The split the server will make, worked out by the same function, shown before the contract exists.
  const preview = useMemo(() => {
    if (!picked || !amountOk) return null;
    return tranchePlan(totalCents, passes).map((s) => ({ ...s, state: "pending" as MilestoneState, stateWords: MILESTONE_STATE_WORDS.pending, proof: proofNeeded(s.id, picked) }));
  }, [picked, amountOk, totalCents, passes]);
  const mode = contracts[0]?.mode ?? null;

  // A vendor screened "do not proceed" blocks the contract until a named person records a reason.
  const vendorBlocked = vendorCheck?.decision === "do not proceed";
  const [overrideName, setOverrideName] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const overrideOk = !vendorBlocked || (overrideName.trim().length > 0 && overrideReason.trim().length >= 10);

  const create = async () => {
    if (!picked || !amountOk || !payeeOk || !gapOk || !overrideOk) return;
    setBusy(true);
    setError(null);
    try {
      const res = await post("/api/next/pay/contracts", { action: "create", areaId, areaName, year, totalCents, payeeEmail: payee.trim(), requiredPasses: passes, minDaysBetween: gapDays, modifier: { id: picked.id, label: picked.label, kind: picked.kind, geometry: picked.geometry, effects: picked.effects, economics: picked.economics, metadata: picked.metadata }, ...(vendorCheck ? { vendorCheck } : {}), ...(vendorBlocked ? { vendorOverride: { name: overrideName.trim(), reason: overrideReason.trim() } } : {}) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.contract) throw new Error(data?.error ?? `the server answered HTTP ${res.status}`);
      const next = [{ id: data.contract.id, key: data.ownerKey }, ...pairsRef.current];
      pairsRef.current = next;
      setPairs(next);
      writePairs(next);
      setContracts((all) => [data.contract, ...all]);
      void refreshProofSources();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const keyOf = (id: string) => pairs.find((p) => p.id === id)?.key ?? "";
  const field = "mt-1 w-full rounded-[4px] border border-line bg-ink-1 px-2 py-1.5 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 placeholder:text-white/35 focus:border-white/25";

  return (
    <div className="v2-panel space-y-3 p-3">
      <div className="flex items-center gap-1.5 text-[12.5px] text-white"><FileCheck2 size={14} className="text-signal-300" aria-hidden /> Outcome contract</div>
      <div className="text-[11.5px] leading-snug text-white/60">
        Pay for a change in parts, each released only when its outcome is proved: it is built, it is working, and residents accept it. &quot;Working&quot; is proved on separate visits some time apart, not on one good day. All the money is held first. A part whose outcome is never proved is never paid.
      </div>

      <div className="flex items-start gap-1.5 rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[11px] leading-snug text-white/75">
        <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn-300" aria-hidden />
        <span>
          <strong className="font-semibold text-white">{mode === "simulated" ? "Simulated: no PayPal call is made." : "PayPal sandbox: no real money moves."}</strong> This feature cannot reach PayPal's live system. Amounts are placeholders, and a photo check is not an inspection.
        </span>
      </div>

      {modifiers.length === 0 ? (
        <div className="text-[11.5px] text-white/50">The plan has no changes yet. Add a change, then make a contract on it here.</div>
      ) : (
        <div className="space-y-2">
          <label className="block text-[11px] text-white/55">
            Change the contract is for
            <select value={pickedId} onChange={(e) => setPickedId(e.target.value)} className={field}>
              {modifiers.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-[11px] text-white/55">
              Amount, US$ ({(CONTRACT_AMOUNT.minCents / 100).toFixed(0)} to {(CONTRACT_AMOUNT.maxCents / 100).toFixed(0)})
              <input type="text" inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} aria-invalid={!amountOk} className={`mono ${field}`} />
            </label>
            <label className="block text-[11px] text-white/55">
              Payee's PayPal email
              <input type="email" value={payee} onChange={(e) => setPayee(e.target.value)} placeholder="builder@example.com" autoComplete="off" spellCheck={false} className={field} />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-[11px] text-white/55">
              Passing visits needed to close
              <select value={passes} onChange={(e) => setPasses(Number(e.target.value))} className={field}>
                {Array.from({ length: VISIT_RULES.requiredPasses.max - VISIT_RULES.requiredPasses.min + 1 }, (_, i) => VISIT_RULES.requiredPasses.min + i).map((n) => <option key={n} value={n}>{n}{n === VISIT_RULES.requiredPasses.default ? " (default)" : ""}</option>)}
              </select>
            </label>
            <label className="block text-[11px] text-white/55">
              Days between passing visits ({VISIT_RULES.minDaysBetween.min} to {VISIT_RULES.minDaysBetween.max})
              <input type="text" inputMode="numeric" value={gapText} onChange={(e) => setGapText(e.target.value)} aria-invalid={!gapOk} disabled={passes === 1} className={`mono ${field}`} />
            </label>
          </div>
          {!gapOk && <div className="text-[11px] leading-snug text-warn-300">Enter a whole number of days from {VISIT_RULES.minDaysBetween.min} to {VISIT_RULES.minDaysBetween.max}.</div>}
          {!amountOk && <div className="text-[11px] leading-snug text-warn-300">Enter an amount from {usd(CONTRACT_AMOUNT.minCents)} to {usd(CONTRACT_AMOUNT.maxCents)}. It is a test amount that stands in for the contract value.</div>}

          {preview && (
            <div className="space-y-2 rounded-[4px] border border-line px-2 py-2">
              <TrancheBar parts={preview} />
              <ul className="space-y-0.5 border-t border-line pt-1.5 text-[11px] leading-snug text-white/65">
                {preview.map((p) => <li key={p.n}><span className="text-white/90">{p.n}. {p.title}:</span> {p.proof}</li>)}
              </ul>
              <div className="text-[10.5px] leading-snug text-white/40">
                Shares are fixed in code at 25% Built, 50% Working and 25% Accepted, and always add up to the amount.
                {passes > 1 ? ` The Working share is split equally between the ${passes} visits (a spare cent goes to the earliest); each is released only after its own passing visit, and the visits must be at least ${gapOk ? gapDays : VISIT_RULES.minDaysBetween.default} days apart.` : " With one visit the whole Working share is released after a single passing visit."}
                {" "}The number of visits and the days between them are assumed defaults, not calibrated figures.
              </div>
            </div>
          )}

          {vendorCheck && <VendorCheckLine v={vendorCheck} lead="Will be stored with this contract:" />}
          {vendorBlocked && vendorCheck && (
            <div role="group" aria-label="Override the vendor screening" className="space-y-1.5 rounded-[4px] border border-risk-400/45 bg-risk-400/[0.07] px-2.5 py-2">
              <div className="text-[11.5px] leading-snug text-risk-300">The screening for {vendorCheck.vendor} was recorded as "do not proceed", so this contract is blocked. To make it anyway, give your name and the reason. Both are stored with the contract. The name is recorded as typed and is not verified.</div>
              <label className="block text-[11px] text-white/60">Your name
                <input className={field} value={overrideName} maxLength={80} onChange={(e) => setOverrideName(e.target.value)} />
              </label>
              <label className="block text-[11px] text-white/60">Reason for going ahead (at least 10 characters)
                <textarea className={field} rows={2} value={overrideReason} maxLength={280} onChange={(e) => setOverrideReason(e.target.value)} />
              </label>
            </div>
          )}

          <button type="button" className="v2-btn-primary" disabled={busy || !picked || !amountOk || !payeeOk || !gapOk || !overrideOk} onClick={() => void create()}>
            {busy ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <FileCheck2 size={13} aria-hidden />} {amountOk ? `Make contract and hold ${usd(totalCents)}` : "Make contract"}
          </button>
          {error && <div role="alert" className="text-[11px] leading-snug text-red-300">{error}</div>}
        </div>
      )}

      {contracts.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-[11px] uppercase tracking-wider text-white/40">Your contracts</div>
            <button type="button" className="v2-btn" onClick={() => { void refresh(); void refreshProofSources(); }}><RefreshCw size={11} aria-hidden /> Refresh</button>
          </div>
          {contracts.map((c) => (
            <ContractCard key={c.id} c={c} ownerKey={keyOf(c.id)} checks={checks} checkKeys={checkKeys} consultDefault={consultDefault} onChange={(n) => setContracts((all) => all.map((x) => (x.id === n.id ? n : x)))} />
          ))}
        </div>
      )}
    </div>
  );
}
