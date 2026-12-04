"use client";

// Paid photo check — the planner's side.
// Order a check on one plan change (the fee is held on PayPal's sandbox), share the checker link,
// then look at the photo, the code gates, the integrity checks and what the two photo readers said,
// and approve or reject. A photo the two readers do not agree on is marked as needing review by a person.
// No money moves without the planner's click, and nothing here can reach PayPal's live system.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { AlertTriangle, BadgeDollarSign, Check, Copy, Loader2, RefreshCw, ShieldCheck, X } from "lucide-react";
import type { WorldModifier } from "@/lib/compass/world/types";
import { VERDICT_WORDS, type Verdict } from "@/lib/next/builtCheck";
import type { Coverage } from "@/lib/next/dualRead";
import type { DualView } from "@/lib/next/pay/contractVisits";
import type { IntegrityCheck } from "@/lib/next/evidence";
import { CoverageNote, IntegrityList, ReadersTable, ReviewBanner } from "./EvidenceReadout";
import { quoteCheck, STATE_WORDS, usd, type Decision, type Gate, type Quote, type TaskState } from "@/lib/next/pay/rules";

interface AttemptView {
  n: number;
  at: string;
  source: "camera" | "file";
  gates: Gate[];
  reading: { verdict: Verdict; reason: string; seen: string[] } | null;
  modelNote: string | null;
  decision: Decision;
  payeeEmail: string;
  person?: { action: "approved" | "rejected"; at: string };
  /** Both readers' readings. Absent on checks made before two readers were used. */
  dual?: DualView | null;
  integrity?: IntegrityCheck[];
  coverage?: Coverage | null;
}
interface TaskView {
  id: string;
  createdAt: string;
  deadline: string;
  modifier: { id: string; label: string };
  quote: Quote;
  state: TaskState;
  mode: "sandbox" | "simulated";
  fundingError: string | null;
  advance?: { payeeEmail: string; feeCents: number; payCents: number; status: "pending" | "waiting" | "paid" | "failed"; error?: string } | null;
  autoRelease?: { capCents: number } | null;
  paypal: Record<string, string | number | undefined>;
  attempts: AttemptView[];
  events: { at: string; text: string }[];
}

const KEYS = "helios-pay-keys";
type Pair = { id: string; key: string };
const readPairs = (): Pair[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEYS) ?? "[]");
    return Array.isArray(v) ? v.filter((p) => p && typeof p.id === "string" && typeof p.key === "string") : [];
  } catch {
    return [];
  }
};
const writePairs = (p: Pair[]) => {
  try {
    localStorage.setItem(KEYS, JSON.stringify(p.slice(0, 50)));
  } catch {}
};

const GATE_TONE: Record<Gate["result"], string> = { pass: "text-signal-300", person: "text-warn-300", reject: "text-red-300" };
const GATE_WORD: Record<Gate["result"], string> = { pass: "Pass", person: "Needs a person", reject: "Rejected" };
const REC_WORD: Record<Decision["recommendation"], string> = { pay: "Rules recommend: pay", person: "Rules say: a person must decide", reject: "Rules rejected this photo" };
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function Photo({ id, n, ownerKey }: { id: string; n: number; ownerKey: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null, gone = false;
    fetch(`/api/next/pay/tasks/${id}/photo?n=${n}`, { headers: { "x-owner-key": ownerKey } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (!b || gone) return;
        made = URL.createObjectURL(b);
        setUrl(made);
      })
      .catch(() => {});
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [id, n, ownerKey]);
  if (!url) return <div className="flex h-24 items-center justify-center rounded-[4px] border border-line text-[11px] text-white/40">Loading photo…</div>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt={`Checker's view of the site, ${n}`} className="block w-full rounded-[4px] border border-line" />;
}

function TaskCard({ t, ownerKey, origin, onChange }: { t: TaskView; ownerKey: string; origin: string; onChange: (t: TaskView) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState<any>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const link = `${origin}/check/${t.id}`;
  const last = t.attempts[t.attempts.length - 1];
  const live = t.state === "open" || t.state === "unfunded";

  useEffect(() => {
    if (!live) return setQr(null);
    let on = true;
    QRCode.toDataURL(link, { errorCorrectionLevel: "M", margin: 2, width: 300 }).then((d) => on && setQr(d)).catch(() => {});
    return () => {
      on = false;
    };
  }, [link, live]);

  const act = async (action: string) => {
    setBusy(action);
    setError(null);
    try {
      const res = await fetch(`/api/next/pay/tasks/${t.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, key: ownerKey }) });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? `the server answered HTTP ${res.status}`);
      if (action === "ask") setAsked(data);
      else if (data?.task) onChange(data.task);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2 rounded-[4px] border border-line bg-white/[0.02] p-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[12.5px] text-white">{t.modifier.label}</div>
          <div className="text-[11px] text-white/55">{STATE_WORDS[t.state]}</div>
        </div>
        <div className="mono shrink-0 text-right text-[11px] text-white/70">
          {usd(t.quote.feeCents)}
          <div className="text-[10px] text-white/40">checker gets {usd(t.quote.checkerCents)}</div>
        </div>
      </div>

      {t.fundingError && <div className="text-[11px] leading-snug text-red-300">The hold was not placed: {t.fundingError}</div>}

      {(t.advance || t.autoRelease) && (
        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
          {t.advance && (
            <div className="rounded-[4px] border border-line px-2 py-1.5">
              <div className="text-white/50">First half · at ordering</div>
              <div className={t.advance.status === "failed" ? "text-red-300" : "text-white"}>
                <span className="mono">{usd(t.advance.payCents)}</span> {t.advance.status === "paid" ? "paid" : t.advance.status === "failed" ? "not paid" : "on its way"}
              </div>
              <div className="truncate text-[10px] text-white/40">to {t.advance.payeeEmail}</div>
            </div>
          )}
          <div className={`rounded-[4px] border border-line px-2 py-1.5 ${t.advance ? "" : "col-span-2"}`}>
            <div className="text-white/50">{t.advance ? "Second half · on proof" : "Payment · on proof"}</div>
            <div className="text-white">
              <span className="mono">{usd(t.quote.checkerCents - (t.advance?.payCents ?? 0))}</span> {t.state === "paid" ? "paid" : t.state === "payout" ? "on its way" : "held"}
            </div>
            <div className="text-[10px] text-white/40">{t.autoRelease ? "Released by the rules when both readers agree" : "Released when you approve"}</div>
          </div>
        </div>
      )}
      {t.advance?.status === "failed" && t.advance.error && <div className="text-[11px] leading-snug text-red-300">{t.advance.error}</div>}

      {live && t.state === "open" && (
        <div className="flex gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {qr && <img src={qr} alt="QR code for the checker link" className="h-[88px] w-[88px] shrink-0 rounded-[3px] bg-white" />}
          <div className="min-w-0 space-y-1">
            <div className="text-[11px] leading-snug text-white/60">Send this link to the person who will photograph the site. It carries no key: they can only send a photo.</div>
            <div className="mono truncate text-[10.5px] text-white/80">{link}</div>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" className="v2-btn" onClick={() => navigator.clipboard?.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {})}>
                <Copy size={11} aria-hidden /> {copied ? "Copied" : "Copy link"}
              </button>
              <a className="v2-btn" href={link} target="_blank" rel="noreferrer">Open checker page</a>
            </div>
          </div>
        </div>
      )}

      {last && (
        <div className="space-y-1.5 border-t border-line pt-2">
          <div className="flex items-center justify-between text-[11px] text-white/55">
            <span>Photo {last.n} of 3 · {time(last.at)} · {last.source === "camera" ? "in-app camera" : "picked file"}</span>
            <span className="mono">pays {last.payeeEmail}</span>
          </div>
          <Photo id={t.id} n={last.n} ownerKey={ownerKey} />
          <ul className="space-y-0.5">
            {last.gates.map((g) => (
              <li key={g.id} className="flex gap-1.5 text-[11px] leading-snug">
                <span className={`shrink-0 font-semibold ${GATE_TONE[g.result]}`}>{GATE_WORD[g.result]}</span>
                <span className="text-white/70"><span className="text-white/90">{g.label}.</span> {g.detail}</span>
              </li>
            ))}
          </ul>
          {last.dual?.outcome === "needs_review" && <ReviewBanner triggers={last.dual.triggers} note="The two readers did not settle this photo, so the rules cannot recommend paying. What triggered the review:" />}
          <div className="space-y-1.5 rounded-[4px] border border-line px-2 py-1.5 text-[11px] leading-snug text-white/75">
            <div className="text-white/45">{last.dual ? "What the two photo readers said (they set no amount and move no money)" : "The photo reading (it sets no amount and moves no money)"}</div>
            {last.reading ? <div><span className="text-white">{VERDICT_WORDS[last.reading.verdict]}.</span> {last.reading.reason}</div> : <div>{last.modelNote ?? "No model read this photo."}</div>}
            {last.dual && <ReadersTable dual={last.dual} />}
          </div>
          {last.integrity && last.integrity.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] text-white/45">Integrity checks on the photo</div>
              <IntegrityList checks={last.integrity} />
            </div>
          )}
          {last.coverage && last.coverage.items.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] text-white/45">Expected items shown in this photo</div>
              <CoverageNote coverage={last.coverage} />
            </div>
          )}
          <div className={`text-[11.5px] font-semibold ${last.decision.recommendation === "pay" ? "text-signal-300" : last.decision.recommendation === "person" ? "text-warn-300" : "text-red-300"}`}>{REC_WORD[last.decision.recommendation]}</div>
          <ul className="space-y-0.5 text-[11px] leading-snug text-white/65">{last.decision.reasons.map((r, i) => <li key={i}>· {r}</li>)}</ul>
        </div>
      )}

      {t.state === "payout" && (
        <div className="space-y-1.5">
          <div className={`text-[11px] leading-snug ${t.paypal.payoutError ? "text-red-300" : "text-white/65"}`}>
            {t.paypal.payoutError
              ? `${t.paypal.payoutError} You were charged ${usd(t.quote.feeCents)}; the checker has not been paid.`
              : `You were charged ${usd(t.quote.feeCents)}. PayPal has not confirmed the ${usd(t.quote.checkerCents)} payout yet (status: ${t.paypal.payoutItemStatus ?? t.paypal.payoutBatchStatus ?? "unknown"}). This updates by itself.`}
          </div>
          <button type="button" className="v2-btn" disabled={!!busy} onClick={() => void act("approve")}>
            {busy === "approve" ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <RefreshCw size={11} aria-hidden />} {t.paypal.payoutError ? "Send the payout again" : "Check the payout now"}
          </button>
        </div>
      )}

      {t.state === "review" && (
        <div className="space-y-1.5">
          <div className="text-[11px] leading-snug text-white/60">Approving captures the held {usd(t.quote.feeCents)} and sends {usd(t.quote.checkerCents)} to the checker through PayPal{t.mode === "sandbox" ? "'s sandbox" : " (simulated)"}. Rejecting charges nothing and reopens the check.</div>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className="v2-btn-primary" disabled={!!busy} onClick={() => void act("approve")}>
              {busy === "approve" ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Check size={12} aria-hidden />} Approve and pay
            </button>
            <button type="button" className="v2-btn" disabled={!!busy} onClick={() => void act("reject")}><X size={12} aria-hidden /> Reject photo</button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {(t.paypal.authorizationId || t.paypal.captureId) && (
          <button type="button" className="v2-btn" disabled={!!busy} onClick={() => void act("ask")}>
            {busy === "ask" ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <RefreshCw size={11} aria-hidden />} Ask PayPal now
          </button>
        )}
        {t.state === "unfunded" && <button type="button" className="v2-btn" disabled={!!busy} onClick={() => void act("fund")}>Try the hold again</button>}
        {(t.state === "open" || t.state === "unfunded" || (t.state === "review" && !t.paypal.captureId)) && (
          <button type="button" className="v2-btn" disabled={!!busy} onClick={() => void act("void")}>Cancel and release hold</button>
        )}
      </div>

      {error && <div className="text-[11px] leading-snug text-red-300">{error}</div>}

      {asked && (
        <div className="mono space-y-0.5 rounded-[4px] border border-line bg-black/40 px-2 py-1.5 text-[10.5px] leading-snug text-white/80">
          <div className="text-white/45">{asked.mode === "sandbox" ? "PayPal sandbox answered" : "Simulated record (no PayPal call)"} at {time(asked.askedAt)}</div>
          {asked.authorization && <div>hold {asked.authorization.id}: {asked.authorization.status}, {asked.authorization.amount}{asked.authorization.expires ? `, expires ${String(asked.authorization.expires).slice(0, 10)}` : ""}</div>}
          {asked.capture && <div>capture {asked.capture.id}: {asked.capture.status}, {asked.capture.amount}</div>}
          {asked.payout && <div>payout {asked.payout.batch}: {asked.payout.status}{asked.payout.items?.[0] ? `, item ${asked.payout.items[0].status}` : ""}{asked.payout.items?.[0]?.error ? ` (${asked.payout.items[0].error})` : ""}</div>}
          {asked.error && <div className="text-red-300">{asked.error}</div>}
        </div>
      )}

      <details className="text-[10.5px] text-white/50">
        <summary className="cursor-pointer select-none">Record ({t.events.length})</summary>
        <ul className="mt-1 space-y-0.5 leading-snug">{t.events.map((e, i) => <li key={i}><span className="mono text-white/35">{time(e.at)}</span> {e.text}</li>)}</ul>
      </details>
    </div>
  );
}

export default function PaidCheckPanel({ modifiers, year, areaId, areaName }: { modifiers: WorldModifier[]; year: number; areaId: string; areaName: string }) {
  const [pickedId, setPickedId] = useState(modifiers[0]?.id ?? "");
  const [pairs, setPairs] = useState<Pair[]>([]);
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(true);
  const [half, setHalf] = useState(false);
  const [halfEmail, setHalfEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");
  const pairsRef = useRef<Pair[]>([]);

  useEffect(() => {
    if (!modifiers.some((m) => m.id === pickedId)) setPickedId(modifiers[0]?.id ?? "");
  }, [modifiers, pickedId]);

  const refresh = useCallback(async () => {
    if (!pairsRef.current.length) return setTasks([]);
    try {
      const res = await fetch("/api/next/pay/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "list", pairs: pairsRef.current }) });
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.tasks)) setTasks(data.tasks);
    } catch {}
  }, []);

  useEffect(() => {
    setOrigin(window.location.origin);
    const p = readPairs();
    pairsRef.current = p;
    setPairs(p);
    void refresh();
  }, [refresh]);

  // While a check is waiting on a photo or on PayPal's payout, look again every few seconds.
  const waiting = tasks.some((t) => t.state === "open" || (t.state === "payout" && !t.paypal.payoutError));
  useEffect(() => {
    if (!waiting) return;
    const h = setInterval(() => void refresh(), 5000);
    return () => clearInterval(h);
  }, [waiting, refresh]);

  const picked = modifiers.find((m) => m.id === pickedId) ?? null;
  const quote = useMemo(() => (picked ? quoteCheck(picked) : null), [picked]);
  const mode = tasks[0]?.mode ?? null;

  const order = async () => {
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/next/pay/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", areaId, areaName, year, autoRelease: auto, ...(half ? { advanceEmail: halfEmail.trim() } : {}), modifier: { id: picked.id, label: picked.label, kind: picked.kind, geometry: picked.geometry, effects: picked.effects, economics: picked.economics, metadata: picked.metadata } }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.task) throw new Error(data?.error ?? `the server answered HTTP ${res.status}`);
      const next = [{ id: data.task.id, key: data.ownerKey }, ...pairsRef.current];
      pairsRef.current = next;
      setPairs(next);
      writePairs(next);
      setTasks((t) => [data.task, ...t]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const keyOf = (id: string) => pairs.find((p) => p.id === id)?.key ?? "";
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(origin ? new URL(origin).hostname : "");

  return (
    <div className="v2-panel space-y-3 p-3">
      <div className="flex items-center gap-1.5 text-[12.5px] text-white"><BadgeDollarSign size={14} className="text-signal-300" aria-hidden /> Paid site check</div>
      <div className="text-[11.5px] leading-snug text-white/60">
        Pay someone a small fee to photograph a change on site. The fee is held first and released only after the photo passes the checks and you approve it. A photo that fails costs nothing.
      </div>

      <div className="flex items-start gap-1.5 rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[11px] leading-snug text-white/75">
        <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn-300" aria-hidden />
        <span>
          <strong className="font-semibold text-white">{mode === "simulated" ? "Simulated: no PayPal call is made." : "PayPal sandbox: no real money moves."}</strong> This feature cannot reach PayPal's live system. Fees are placeholders, and a photo check is not an inspection.
        </span>
      </div>

      {modifiers.length === 0 ? (
        <div className="text-[11.5px] text-white/50">The plan has no changes yet. Add a change, then order a check on it here.</div>
      ) : (
        <div className="space-y-2">
          <label className="block text-[11px] text-white/55">
            Change to check
            <select value={pickedId} onChange={(e) => setPickedId(e.target.value)} className="mt-1 w-full rounded-[4px] border border-line bg-ink-1 px-2 py-1.5 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/25">
              {modifiers.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
          {quote && (
            <div className="rounded-[4px] border border-line px-2 py-1.5 text-[11px] text-white/70">
              {quote.lines.map((l) => <div key={l.label} className="flex justify-between"><span>{l.label}</span><span className="mono">{usd(l.cents)}</span></div>)}
              <div className="mt-1 flex justify-between border-t border-line pt-1 text-white"><span>Held on PayPal</span><span className="mono">{usd(quote.feeCents)}</span></div>
              <div className="flex justify-between text-white/50"><span>Of which the checker is paid</span><span className="mono">{usd(quote.checkerCents)}</span></div>
              <div className="mt-1 text-[10.5px] text-white/40">Priced by a fixed formula in code, not by a model.</div>
            </div>
          )}
          <label className="flex cursor-pointer items-start gap-2 rounded-[4px] border border-line px-2.5 py-2 text-[11.5px] leading-snug text-white/80">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="mt-[2px] h-3.5 w-3.5 accent-current" />
            <span><strong className="font-semibold text-white">Release the payment automatically</strong> when both photo readers agree the change is built and every check passes. Limit: US$12.00 a check. Anything else waits for you.</span>
          </label>
          {quote && quote.feeCents <= 1200 && (
            <div className="rounded-[4px] border border-line px-2.5 py-2 text-[11.5px] leading-snug text-white/80">
              <label className="flex cursor-pointer items-start gap-2">
                <input type="checkbox" checked={half} onChange={(e) => setHalf(e.target.checked)} className="mt-[2px] h-3.5 w-3.5 accent-current" />
                <span><strong className="font-semibold text-white">Half now, half on proof.</strong> {usd(Math.floor(quote.checkerCents / 2))} is paid when you order. The remaining {usd(quote.checkerCents - Math.floor(quote.checkerCents / 2))} is held until the site photo is accepted.</span>
              </label>
              {half && (
                <input type="email" inputMode="email" value={halfEmail} onChange={(e) => setHalfEmail(e.target.value)} placeholder="PayPal email of who is paid" aria-label="PayPal email of who is paid" className="mt-2 w-full rounded-[4px] border border-line bg-ink-1 px-2 py-1.5 text-[12px] text-white outline-none focus:border-white/25 focus-visible:ring-1 focus-visible:ring-signal-300" />
              )}
            </div>
          )}
          <button type="button" className="v2-btn-primary" disabled={busy || !picked || (half && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(halfEmail.trim()))} onClick={() => void order()}>
            {busy ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <ShieldCheck size={13} aria-hidden />} {quote ? `Order check and hold ${usd(quote.feeCents)}` : "Order check"}
          </button>
          {error && <div className="text-[11px] leading-snug text-red-300">{error}</div>}
        </div>
      )}

      {tasks.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] uppercase tracking-wider text-white/40">Your checks</div>
          {local && tasks.some((t) => t.state === "open") && <div className="text-[10.5px] leading-snug text-white/45">This app is on localhost, so the link only opens on this computer. A phone needs the app on an HTTPS address for its camera to work.</div>}
          {tasks.map((t) => (
            <TaskCard key={t.id} t={t} ownerKey={keyOf(t.id)} origin={origin} onChange={(n) => setTasks((all) => all.map((x) => (x.id === n.id ? n : x)))} />
          ))}
        </div>
      )}
    </div>
  );
}
