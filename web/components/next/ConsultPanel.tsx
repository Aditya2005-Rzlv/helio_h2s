"use client";

// Residents scan and vote: the planner's side.
// Share the plan as a QR code and a link, then watch support and opposition arrive for each change.
// Residents see the plan as it was when it was shared; the owner key stays in this browser.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { Copy, Loader2, Share2, Users } from "lucide-react";
import type { WorldModifier } from "@/lib/compass/world/types";
import type { ChangeTally, ConsultChange, Tallies } from "@/lib/next/consult/rules";

export interface ConsultTallyRow {
  changeId: string;
  support: number;
  oppose: number;
}

export interface ConsultPanelProps {
  modifiers: WorldModifier[];
  year: number;
  areaId: string;
  areaName: string;
  onTallies?: (t: ConsultTallyRow[]) => void;
}

interface View {
  id: string;
  closed: boolean;
  expiresAt: string;
  changes: ConsultChange[];
  tallies: Tallies;
}
type Session = { id: string; ownerKey: string };

const POLL_MS = 2000;
const SUPPORT = "#2dd4bf";
const OPPOSE = "#f87171";
const ROOFTOP_FARM_CONTEXT = "Of 16 carpark rooftop farms tendered in Singapore in 2020 and 2021, 7 remain. Residents raised noise and smell.";
const ROOFTOP_FARM_SOURCE = "https://www.mse.gov.sg/latest-news/written-reply-to-parliamentary-question-on-rooftop-urban-farms-nov-2025/";

const storeKey = (areaId: string) => `helios-consult:${areaId}`;
const readSession = (areaId: string): Session | null => {
  try {
    const v = JSON.parse(localStorage.getItem(storeKey(areaId)) ?? "null");
    return v && typeof v.id === "string" && typeof v.ownerKey === "string" ? { id: v.id, ownerKey: v.ownerKey } : null;
  } catch {
    return null;
  }
};
const writeSession = (areaId: string, s: Session | null) => {
  try {
    if (s) localStorage.setItem(storeKey(areaId), JSON.stringify(s));
    else localStorage.removeItem(storeKey(areaId));
  } catch {}
};

function ChangeRow({ change, tally }: { change: ConsultChange; tally?: ChangeTally }) {
  const support = tally?.support ?? 0, oppose = tally?.oppose ?? 0, total = support + oppose;
  const pct = total ? Math.round((support / total) * 100) : 0;
  return (
    <div className="space-y-1.5 rounded-[4px] border border-line bg-white/[0.02] p-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[12.5px] text-white">{change.label}</div>
          <div className="text-[10.5px] text-white/45">{change.kindLabel}</div>
        </div>
        <div className="mono shrink-0 text-[11px] text-white/70">{total ? `${pct}% support` : "No votes yet"}</div>
      </div>

      <div className="flex h-1.5 overflow-hidden rounded-full bg-white/10" role="img" aria-label={`${support} support, ${oppose} oppose`}>
        <div style={{ width: `${pct}%`, background: SUPPORT }} />
        <div style={{ width: `${total ? 100 - pct : 0}%`, background: OPPOSE }} />
      </div>
      <div className="mono flex justify-between text-[10.5px] text-white/60">
        <span>{support} support</span>
        <span>{oppose} oppose</span>
      </div>

      {tally && tally.concerns.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
          <span className="text-white/45">Top concerns</span>
          {tally.concerns.slice(0, 4).map((c) => (
            <span key={c.id} className="rounded-[3px] border border-line px-1.5 py-0.5 text-white/80">{c.label} <span className="mono text-white/50">{c.count}</span></span>
          ))}
        </div>
      )}

      {tally && tally.comments.length > 0 && (
        <ul className="space-y-0.5 text-[11px] leading-snug text-white/70">
          {tally.comments.slice(0, 3).map((c, i) => (
            <li key={`${c.at}-${i}`} className="flex gap-1.5">
              <span aria-hidden className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: c.stance === "support" ? SUPPORT : OPPOSE }} />
              <span><span className="sr-only">{c.stance === "support" ? "Supports: " : "Opposes: "}</span>{c.text}</span>
            </li>
          ))}
          {tally.comments.length > 3 && (
            <li>
              <details>
                <summary className="cursor-pointer text-white/45">{tally.comments.length - 3} more</summary>
                <ul className="mt-0.5 space-y-0.5">
                  {tally.comments.slice(3).map((c, i) => (
                    <li key={`${c.at}-${i}`} className="flex gap-1.5">
                      <span aria-hidden className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: c.stance === "support" ? SUPPORT : OPPOSE }} />
                      <span><span className="sr-only">{c.stance === "support" ? "Supports: " : "Opposes: "}</span>{c.text}</span>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          )}
        </ul>
      )}

      {change.kind === "rooftop_farm" && (
        <div className="border-t border-line pt-1.5 text-[10.5px] leading-snug text-white/55">
          {ROOFTOP_FARM_CONTEXT}{" "}
          <a href={ROOFTOP_FARM_SOURCE} target="_blank" rel="noreferrer" className="text-white/75 underline underline-offset-2">Source</a>
        </div>
      )}
    </div>
  );
}

export default function ConsultPanel({ modifiers, year, areaId, areaName, onTallies }: ConsultPanelProps) {
  const [session, setSession] = useState<Session | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState<"share" | "close" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [onScreen, setOnScreen] = useState(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const onTalliesRef = useRef(onTallies);
  const lastSent = useRef("");
  onTalliesRef.current = onTallies;

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  // A reload, or a switch to another area, picks up that area's shared plan.
  useEffect(() => {
    setSession(readSession(areaId));
    setView(null);
    setError(null);
  }, [areaId]);

  // Poll only while the panel can be seen: on screen, in a visible tab.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => setOnScreen(entries.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const sessionId = session?.id ?? null;
  const refresh = useCallback(async () => {
    if (!sessionId) return;
    try {
      const res = await fetch(`/api/next/consult/${sessionId}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.consult) setView(data.consult);
      else if (res.status === 404 || res.status === 410) {
        writeSession(areaId, null);
        setSession(null);
        setView(null);
        setError(res.status === 410 ? "The last vote ended after 14 days. Share the plan again to start a new one." : null);
      }
    } catch {}
  }, [sessionId, areaId]);

  useEffect(() => {
    if (!sessionId || !onScreen) return;
    const tick = () => {
      if (document.visibilityState !== "hidden") void refresh();
    };
    tick();
    const timer = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [sessionId, onScreen, refresh]);

  // Tell the caller whenever a count changes, and once with an empty list when the vote goes away.
  useEffect(() => {
    const rows: ConsultTallyRow[] = view ? view.tallies.changes.map((t) => ({ changeId: t.changeId, support: t.support, oppose: t.oppose })) : [];
    const sig = JSON.stringify(rows);
    if (sig === lastSent.current || (!view && lastSent.current === "")) return;
    lastSent.current = sig;
    onTalliesRef.current?.(rows);
  }, [view]);

  const link = sessionId && origin ? `${origin}/consult/${sessionId}` : "";
  useEffect(() => {
    if (!link) return setQr(null);
    let on = true;
    QRCode.toDataURL(link, { errorCorrectionLevel: "M", margin: 2, width: 300 }).then((d) => on && setQr(d)).catch(() => {});
    return () => {
      on = false;
    };
  }, [link]);

  const share = async () => {
    setBusy("share");
    setError(null);
    try {
      // Only what the server needs to describe each change, so a large plan stays a small request.
      const slim = modifiers.map((m) => ({ id: m.id, label: m.label, kind: m.kind, effects: m.effects, geometry: m.geometry }));
      const res = await fetch("/api/next/consult", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ areaId, areaName, year, modifiers: slim }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.id !== "string" || typeof data?.ownerKey !== "string") throw new Error(data?.error ?? `the server answered HTTP ${res.status}`);
      const next = { id: data.id, ownerKey: data.ownerKey };
      writeSession(areaId, next);
      setView(null);
      setSession(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const close = async () => {
    if (!session) return;
    setBusy("close");
    setError(null);
    try {
      const res = await fetch(`/api/next/consult/${session.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "close", ownerKey: session.ownerKey }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.consult) throw new Error(data?.error ?? `the server answered HTTP ${res.status}`);
      setView(data.consult);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(origin ? new URL(origin).hostname : "");
  // The plan on screen no longer matches what residents were sent.
  const planChanged = useMemo(() => {
    if (!view) return false;
    const shared = view.changes.map((c) => c.id).sort().join("|");
    return shared !== modifiers.map((m) => m.id).sort().join("|");
  }, [view, modifiers]);
  const tallyOf = (id: string) => view?.tallies.changes.find((t) => t.changeId === id);

  return (
    <div ref={rootRef} className="v2-panel space-y-3 p-3">
      <div className="flex items-center gap-1.5 text-[12.5px] text-white"><Users size={14} className="text-signal-300" aria-hidden /> Residents scan and vote</div>
      <div className="text-[11.5px] leading-snug text-white/60">
        Share this plan as a QR code. Residents open it on their phone and vote to support or oppose each change. Their votes appear here as they arrive.
      </div>

      {!session && (
        modifiers.length === 0 ? (
          <div className="text-[11.5px] text-white/50">The plan has no changes yet. Add a change, then share it here.</div>
        ) : (
          <button type="button" className="v2-btn-primary" disabled={busy !== null} onClick={() => void share()}>
            {busy === "share" ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Share2 size={13} aria-hidden />} Share with residents
          </button>
        )
      )}

      {error && <div role="alert" className="text-[11px] leading-snug text-red-300">{error}</div>}

      {session && !view && <div className="flex items-center gap-1.5 text-[11.5px] text-white/55"><Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> Loading the vote…</div>}

      {session && view && (
        <>
          {!view.closed && (
            <div className="flex gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {qr && <img src={qr} alt="QR code for the residents' voting page" className="h-[132px] w-[132px] shrink-0 rounded-[3px] bg-white" />}
              <div className="min-w-0 space-y-1.5">
                <div className="text-[11px] leading-snug text-white/60">Residents scan this code or open the link. Anyone with it can vote; nobody with it can change the plan.</div>
                <div className="mono truncate text-[10.5px] text-white/80">{link}</div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className="v2-btn" onClick={() => navigator.clipboard?.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {})}>
                    <Copy size={11} aria-hidden /> {copied ? "Copied" : "Copy link"}
                  </button>
                  <a className="v2-btn" href={link} target="_blank" rel="noreferrer">Open voting page</a>
                </div>
              </div>
            </div>
          )}
          {!view.closed && local && <div className="text-[10.5px] leading-snug text-white/45">This app is on localhost, so the link only opens on this computer. For phones to reach it, open the app by this computer's network address and share again from there.</div>}
          {view.closed && <div className="text-[11.5px] leading-snug text-warn-300">This vote is closed. The results below are final.</div>}
          {planChanged && <div className="text-[11px] leading-snug text-white/55">The plan has changed since you shared it. Residents still see the earlier version. Share again to start a new vote on the current plan.</div>}

          <div className="flex items-baseline justify-between border-t border-line pt-2.5">
            <div className="text-[11px] uppercase tracking-wider text-white/40">Votes so far</div>
            <div className="text-[11.5px] text-white/75"><span className="mono text-white">{view.tallies.voters}</span> {view.tallies.voters === 1 ? "resident has" : "residents have"} voted</div>
          </div>

          <div className="space-y-2">
            {view.changes.map((c) => <ChangeRow key={c.id} change={c} tally={tallyOf(c.id)} />)}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {modifiers.length > 0 && (
              <button type="button" className="v2-btn" disabled={busy !== null} onClick={() => void share()}>
                {busy === "share" ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Share2 size={11} aria-hidden />} Start a new vote
              </button>
            )}
            {!view.closed && (
              <button type="button" className="v2-btn" disabled={busy !== null} onClick={() => void close()}>
                {busy === "close" ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> : null} Close this vote
              </button>
            )}
          </div>
          <div className="text-[10.5px] leading-snug text-white/40">Votes are anonymous, one per phone for each change. The vote ends by itself 14 days after sharing.</div>
        </>
      )}
    </div>
  );
}
