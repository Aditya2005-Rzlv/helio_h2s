"use client";

// Budget game: the planner's side.
// Choose a budget and up to six candidate changes, share the game as a QR code, and watch the room
// split the money. "Compare" turns the room's average split into a plan, runs the search with the
// same budget on the same options, simulates both and puts the results side by side.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { Coins, Copy, Loader2, Scale, Share2 } from "lucide-react";
import type { Shock } from "@/lib/compass/world/types";
import { defaultMoney, type AutopilotOptions, type Candidate, type Simulate } from "@/lib/next/autopilot";
import { KIND_META } from "@/lib/next/kinds";
import { comparePlans, type Comparison, type PlanOutcome } from "@/lib/next/budget/compare";
import { INCLUSION_RULE, MAX_OPTIONS, meansOf, type BudgetOption, type BudgetSummary } from "@/lib/next/budget/rules";

export interface BudgetGamePanelProps {
  area: { id: string; name: string };
  candidates: Candidate[];
  simulate: Simulate;
  shocks: Shock[];
  money?: (usd: number) => string;
  /** Optional pre-ranking of options before the engine is run. */
  preRank?: AutopilotOptions["preRank"];
}

interface View {
  id: string;
  budgetUsd: number;
  expiresAt: string;
  options: BudgetOption[];
  summary: BudgetSummary;
}
type Session = { id: string; ownerKey: string };

const POLL_MS = 2000;
const DEFAULT_PICKS = 5;
const ROOM = "#2dd4bf";

const storeKey = (areaId: string) => `helios-budget:${areaId}`;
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

/** A starting budget that forces a choice: about 60% of what the picked options cost together, as a round figure. */
function suggestBudget(costs: number[]): number {
  const target = costs.reduce((s, c) => s + c, 0) * 0.6;
  if (!(target > 0)) return 0;
  const pow = 10 ** Math.max(0, Math.floor(Math.log10(target)) - 1);
  return Math.max(1, Math.round(target / pow) * pow);
}

const num = (x: number, digits = 1) => (Math.round(x * 10 ** digits) / 10 ** digits).toLocaleString("en-US", { maximumFractionDigits: digits });

function OutcomeColumn({ title, outcome, labels, money, tone }: { title: string; outcome: PlanOutcome; labels: Map<string, string>; money: (usd: number) => string; tone: string }) {
  return (
    <div className="min-w-0 space-y-1.5 rounded-[4px] border border-line bg-white/[0.02] p-2.5">
      <div className={`text-[11px] uppercase tracking-wider ${tone}`}>{title}</div>
      <dl className="space-y-1 text-[11.5px]">
        <div className="flex items-baseline justify-between gap-2"><dt className="text-white/55">Heat exposure cut</dt><dd className="mono text-white">{num(outcome.heatCutPct)}%</dd></div>
        <div className="flex items-baseline justify-between gap-2"><dt className="text-white/55">CO2 avoided</dt><dd className="mono text-white">{num(outcome.co2AvoidedTonnes, Math.abs(outcome.co2AvoidedTonnes) < 10 ? 1 : 0)} t</dd></div>
        <div className="flex items-baseline justify-between gap-2"><dt className="text-white/55">Spend</dt><dd className="mono text-white">{money(outcome.spendUsd)}</dd></div>
      </dl>
      {outcome.ids.length ? (
        <ul className="space-y-0.5 border-t border-line pt-1.5 text-[11px] leading-snug text-white/70">{outcome.ids.map((id) => <li key={id}>· {labels.get(id) ?? id}</li>)}</ul>
      ) : (
        <div className="border-t border-line pt-1.5 text-[11px] text-white/45">No option funded.</div>
      )}
    </div>
  );
}

export default function BudgetGamePanel({ area, candidates, simulate, shocks, money = defaultMoney, preRank }: BudgetGamePanelProps) {
  const [session, setSession] = useState<Session | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [budgetText, setBudgetText] = useState("");
  const [busy, setBusy] = useState<"start" | "compare" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ comparison: Comparison; players: number } | null>(null);
  const [origin, setOrigin] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [onScreen, setOnScreen] = useState(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const budgetTouched = useRef(false);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  // A reload, or a switch to another area, picks up that area's game.
  useEffect(() => {
    setSession(readSession(area.id));
    setView(null);
    setResult(null);
    setError(null);
  }, [area.id]);

  // Default choice: the first five candidates. Picks that no longer exist are dropped.
  const candidateKey = candidates.map((c) => c.id).join("|");
  useEffect(() => {
    setPicked((p) => {
      const kept = p.filter((id) => candidates.some((c) => c.id === id));
      return kept.length ? kept : candidates.slice(0, DEFAULT_PICKS).map((c) => c.id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateKey]);

  const pickedCandidates = useMemo(() => candidates.filter((c) => picked.includes(c.id)), [candidates, picked]);
  useEffect(() => {
    if (budgetTouched.current) return;
    const suggested = suggestBudget(pickedCandidates.map((c) => c.costUsd));
    setBudgetText(suggested ? String(suggested) : "");
  }, [pickedCandidates]);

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
      const res = await fetch(`/api/next/budget/${sessionId}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.game) setView(data.game);
      else if (res.status === 404 || res.status === 410) {
        writeSession(area.id, null);
        setSession(null);
        setView(null);
        setError(res.status === 410 ? "The last game ended after 14 days. Start a new one." : null);
      }
    } catch {}
  }, [sessionId, area.id]);

  // Poll every two seconds while the panel can be seen: on screen, in a visible tab.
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

  const link = sessionId && origin ? `${origin}/budget/${sessionId}` : "";
  useEffect(() => {
    if (!link) return setQr(null);
    let on = true;
    QRCode.toDataURL(link, { errorCorrectionLevel: "M", margin: 2, width: 300 }).then((d) => on && setQr(d)).catch(() => {});
    return () => {
      on = false;
    };
  }, [link]);

  const budgetUsd = Number(budgetText);
  const budgetOk = Number.isFinite(budgetUsd) && budgetUsd >= 1;
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= MAX_OPTIONS ? p : [...p, id]));

  const start = async () => {
    if (!budgetOk || !pickedCandidates.length) return;
    setBusy("start");
    setError(null);
    try {
      const options = pickedCandidates.map((c) => ({ id: c.id, label: c.label, kindLabel: KIND_META[c.kind].label, plainLine: KIND_META[c.kind].plain, unitCostUsd: c.costUsd }));
      const res = await fetch("/api/next/budget", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ areaId: area.id, areaName: area.name, budgetUsd: Math.round(budgetUsd), options }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.id !== "string" || typeof data?.ownerKey !== "string") throw new Error(data?.error ?? `the server answered HTTP ${res.status}`);
      const next = { id: data.id, ownerKey: data.ownerKey };
      writeSession(area.id, next);
      setView(null);
      setResult(null);
      setSession(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const newGame = () => {
    writeSession(area.id, null);
    setSession(null);
    setView(null);
    setResult(null);
    setError(null);
  };

  // The game's options, matched to the candidates on screen. The game keeps the cost each option had when it started.
  const gameCandidates = useMemo(() => {
    if (!view) return [];
    const byId = new Map(candidates.map((c) => [c.id, c]));
    return view.options.map((o) => byId.get(o.id)).filter((c): c is Candidate => !!c).map((c) => ({ ...c, costUsd: view.options.find((o) => o.id === c.id)!.unitCostUsd }));
  }, [view, candidates]);
  const missing = view ? view.options.length - gameCandidates.length : 0;

  const compare = async () => {
    if (!view || !gameCandidates.length) return;
    setBusy("compare");
    setError(null);
    try {
      // Read the split once more, so the comparison uses the latest figures.
      let latest = view;
      const res = await fetch(`/api/next/budget/${view.id}`, { cache: "no-store" }).catch(() => null);
      const data = res && res.ok ? await res.json().catch(() => null) : null;
      if (data?.game) {
        latest = data.game;
        setView(data.game);
      }
      const comparison = await comparePlans({ budgetUsd: latest.budgetUsd, candidates: gameCandidates, means: meansOf(latest.summary), simulate, shocks, money, preRank });
      setResult({ comparison, players: latest.summary.players });
    } catch (e) {
      setError(`The comparison could not be run: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(origin ? new URL(origin).hostname : "");
  const labels = useMemo(() => new Map((view?.options ?? []).map((o) => [o.id, o.label])), [view]);
  const pickedCost = pickedCandidates.reduce((s, c) => s + c.costUsd, 0);

  return (
    <div ref={rootRef} className="v2-panel space-y-3 p-3">
      <div className="flex items-center gap-1.5 text-[12.5px] text-white"><Coins size={14} className="text-signal-300" aria-hidden /> Budget game</div>
      <div className="text-[11.5px] leading-snug text-white/60">
        Give the room one budget and a short list of changes. Each person splits the money on their phone. Then compare the plan the room paid for with the plan the search finds for the same money.
      </div>

      {!session && (
        candidates.length === 0 ? (
          <div className="text-[11.5px] text-white/50">There are no candidate changes for this area yet, so there is nothing to split a budget across.</div>
        ) : (
          <div className="space-y-2.5">
            <fieldset className="space-y-1">
              <legend className="text-[11px] text-white/55">Options for the room (up to {MAX_OPTIONS})</legend>
              {candidates.map((c) => {
                const on = picked.includes(c.id);
                const full = !on && picked.length >= MAX_OPTIONS;
                return (
                  <label key={c.id} className={`flex cursor-pointer items-start gap-2 rounded-[4px] border border-line px-2 py-1.5 text-[11.5px] ${full ? "opacity-45" : ""} ${on ? "bg-white/[0.04]" : ""}`}>
                    <input type="checkbox" checked={on} disabled={full} onChange={() => toggle(c.id)} className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-teal-300" />
                    <span className="min-w-0 flex-1 leading-snug text-white/85">{c.label}</span>
                    <span className="mono shrink-0 text-white/60">{money(c.costUsd)}</span>
                  </label>
                );
              })}
            </fieldset>

            <label className="block text-[11px] text-white/55">
              Budget, in US dollars
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1000}
                  value={budgetText}
                  onChange={(e) => {
                    budgetTouched.current = true;
                    setBudgetText(e.target.value);
                  }}
                  className="mono w-full min-w-0 rounded-[4px] border border-line bg-ink-1 px-2 py-1.5 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/25"
                />
                {budgetOk && <span className="mono shrink-0 text-[11.5px] text-white/70">{money(budgetUsd)}</span>}
              </div>
            </label>
            <div className="text-[10.5px] leading-snug text-white/45">
              The {pickedCandidates.length} chosen {pickedCandidates.length === 1 ? "option costs" : "options cost"} {money(pickedCost)} together.{budgetOk && budgetUsd >= pickedCost && pickedCost > 0 ? " The budget pays for all of them, so the room has no choice to make. A smaller budget makes a better game." : ""}
            </div>

            <button type="button" className="v2-btn-primary" disabled={busy !== null || !budgetOk || pickedCandidates.length === 0} onClick={() => void start()}>
              {busy === "start" ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Share2 size={13} aria-hidden />} Start the game
            </button>
          </div>
        )
      )}

      {error && <div role="alert" className="text-[11px] leading-snug text-red-300">{error}</div>}

      {session && !view && <div className="flex items-center gap-1.5 text-[11.5px] text-white/55"><Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> Loading the game…</div>}

      {session && view && (
        <>
          <div className="flex gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {qr && <img src={qr} alt="QR code for the budget game" className="h-[132px] w-[132px] shrink-0 rounded-[3px] bg-white" />}
            <div className="min-w-0 space-y-1.5">
              <div className="text-[11px] leading-snug text-white/60">Players scan this code or open the link. Anyone with it can send one split; nobody with it can change the options or the budget.</div>
              <div className="mono truncate text-[10.5px] text-white/80">{link}</div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className="v2-btn" onClick={() => navigator.clipboard?.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {})}>
                  <Copy size={11} aria-hidden /> {copied ? "Copied" : "Copy link"}
                </button>
                <a className="v2-btn" href={link} target="_blank" rel="noreferrer">Open player page</a>
              </div>
            </div>
          </div>
          {local && <div className="text-[10.5px] leading-snug text-white/45">This app is on localhost, so the link only opens on this computer. For phones to reach it, open the app by this computer's network address and start the game again from there.</div>}

          <div className="flex items-baseline justify-between border-t border-line pt-2.5">
            <div className="text-[11px] uppercase tracking-wider text-white/40">The room's split</div>
            <div className="text-[11.5px] text-white/75" aria-live="polite"><span className="mono text-white">{view.summary.players}</span> {view.summary.players === 1 ? "player" : "players"} · budget <span className="mono text-white">{money(view.budgetUsd)}</span></div>
          </div>

          <div className="space-y-2">
            {view.options.map((o) => {
              const s = view.summary.options.find((x) => x.optionId === o.id);
              const mean = s?.meanUsd ?? 0;
              const coverage = o.unitCostUsd > 0 ? mean / o.unitCostUsd : 0;
              return (
                <div key={o.id} className="space-y-1">
                  <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                    <span className="min-w-0 truncate text-white/85">{o.label}</span>
                    <span className="mono shrink-0 text-white/70">{money(mean)} of {money(o.unitCostUsd)}</span>
                  </div>
                  <div className="relative h-1.5 overflow-hidden rounded-full bg-white/10" role="img" aria-label={`Average ${money(mean)}, which is ${Math.round(coverage * 100)}% of its cost`}>
                    <div className="h-full" style={{ width: `${Math.min(100, coverage * 100)}%`, background: ROOM }} />
                    <div aria-hidden className="absolute inset-y-0 left-1/2 w-px bg-white/60" />
                  </div>
                  <div className="mono flex justify-between text-[10.5px] text-white/45">
                    <span>middle player gave {money(s?.medianUsd ?? 0)}</span>
                    <span>{Math.round((s?.fundedShare ?? 0) * 100)}% gave something</span>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="text-[10.5px] leading-snug text-white/45">Each bar is the average amount given, as a share of what the option costs. The mark is half the cost. {INCLUSION_RULE}</div>

          {missing > 0 && <div className="text-[11px] leading-snug text-warn-300">{missing === 1 ? "One option in this game is" : `${missing} options in this game are`} no longer among this area's candidates, so the comparison leaves {missing === 1 ? "it" : "them"} out.</div>}

          <div className="flex flex-wrap gap-1.5">
            <button type="button" className="v2-btn-primary" disabled={busy !== null || gameCandidates.length === 0} onClick={() => void compare()}>
              {busy === "compare" ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Scale size={13} aria-hidden />} {busy === "compare" ? "Running the search…" : "Compare"}
            </button>
            <button type="button" className="v2-btn" disabled={busy !== null} onClick={newGame}>Start a new game</button>
          </div>

          {result && (
            <div className="space-y-2 border-t border-line pt-2.5">
              <div className="text-[12px] leading-snug text-white">{result.comparison.verdict}</div>
              <div className="grid grid-cols-2 gap-2">
                <OutcomeColumn title="The room's plan" outcome={result.comparison.room} labels={labels} money={money} tone="text-signal-300" />
                <OutcomeColumn title="The search's plan" outcome={result.comparison.search} labels={labels} money={money} tone="text-white/60" />
              </div>
              {result.comparison.roomPlan.rows.some((r) => r.why === "over_budget") && (
                <div className="text-[11px] leading-snug text-white/55">
                  Left out of the room's plan because the full cost no longer fit in the budget: {result.comparison.roomPlan.rows.filter((r) => r.why === "over_budget").map((r) => labels.get(r.optionId) ?? r.optionId).join("; ")}.
                </div>
              )}
              <div className="text-[10.5px] leading-snug text-white/45">
                Compared with {result.players} {result.players === 1 ? "player" : "players"} in, on a budget of {money(result.comparison.budgetUsd)}, using {result.comparison.simulations} simulations. Heat exposure is for the last simulated year against no plan; CO2 avoided is over all simulated years. The search looks for the largest heat cut the budget can buy. Both plans are simulated the same way, and the sentence above is written by code from these figures.
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
