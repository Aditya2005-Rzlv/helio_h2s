"use client";

// Resident's side of a budget game: move a slider for each option, watch what is left, send the split.
// The server remembers this phone by a cookie, so a reload shows the split it sent, and sending again replaces it.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { optionCap, settleAmount, sliderStep, spentOf, usdText, type Allocation, type BudgetOption, type BudgetSummary } from "@/lib/next/budget/rules";

interface View {
  id: string;
  areaName: string;
  budgetUsd: number;
  options: BudgetOption[];
  summary: BudgetSummary;
  mine: Allocation | null;
}

const POLL_MS = 4000;
const BAR = "#2dd4bf";
const players = (n: number) => `${n} ${n === 1 ? "player" : "players"}`;

function RoomSplit({ view }: { view: View }) {
  const { summary, options, budgetUsd } = view;
  return (
    <section className="v2-panel space-y-3 p-4" aria-live="polite">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-[17px] leading-tight text-white">How the room split it</h2>
        <span className="mono text-[12px] text-white/60">{players(summary.players)}</span>
      </div>
      {options.map((o) => {
        const s = summary.options.find((x) => x.optionId === o.id);
        const mean = s?.meanUsd ?? 0;
        const width = budgetUsd > 0 ? Math.min(100, (mean / budgetUsd) * 100) : 0;
        return (
          <div key={o.id} className="space-y-1">
            <div className="flex items-baseline justify-between gap-2 text-[13px]">
              <span className="min-w-0 truncate text-white/85">{o.label}</span>
              <span className="mono shrink-0 text-white/70">{usdText(mean)}</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-white/10" role="img" aria-label={`Average ${usdText(mean)} of the ${usdText(budgetUsd)} budget`}>
              <div style={{ width: `${width}%`, background: BAR }} className="h-full" />
            </div>
            <div className="text-[11.5px] text-white/45">{Math.round((s?.fundedShare ?? 0) * 100)}% of players gave it something</div>
          </div>
        );
      })}
      <div className="border-t border-line pt-2 text-[12px] text-white/50">Bars show the average amount each player gave. Left unspent on average: {usdText(summary.meanUnspentUsd)}.</div>
    </section>
  );
}

export default function BudgetPlay({ id }: { id: string }) {
  const [view, setView] = useState<View | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [draft, setDraft] = useState<Allocation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState(0);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/next/budget/${id}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.game) {
        setView(data.game);
        setProblem(null);
      } else if (res.status === 404 || res.status === 410) setProblem(data?.error ?? "This game does not exist or has ended.");
      else setProblem((p) => p ?? "The game could not be loaded. Check your connection and reload the page.");
    } catch {
      setProblem((p) => p ?? "The game could not be loaded. Check your connection and reload the page.");
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // The sliders start from the split this phone already sent, or from zero.
  useEffect(() => {
    if (!view || draft) return;
    setDraft(Object.fromEntries(view.options.map((o) => [o.id, view.mine?.[o.id] ?? 0])));
  }, [view, draft]);

  // Once this phone has sent a split, keep the room's figures fresh.
  const submitted = !!view?.mine;
  useEffect(() => {
    if (!submitted) return;
    const tick = () => {
      if (document.visibilityState !== "hidden") void load();
    };
    const timer = setInterval(tick, POLL_MS);
    return () => clearInterval(timer);
  }, [submitted, load]);

  const step = useMemo(() => (view ? sliderStep(view.budgetUsd) : 1), [view]);

  if (!view && problem) return <div className="v2-panel p-5 text-center text-[14px] text-white/70">{problem}</div>;
  if (!view || !draft) return <div className="v2-panel flex items-center justify-center gap-2 p-5 text-[14px] text-white/60"><Loader2 size={14} className="animate-spin" aria-hidden /> Loading…</div>;

  const spent = spentOf(draft);
  const left = Math.max(0, view.budgetUsd - spent);
  const changed = !view.mine || view.options.some((o) => (view.mine?.[o.id] ?? 0) !== (draft[o.id] ?? 0));

  const setAmount = (o: BudgetOption, raw: number) => {
    setDraft((d) => {
      if (!d) return d;
      const current = d[o.id] ?? 0;
      const leftForThis = view.budgetUsd - (spentOf(d) - current);
      return { ...d, [o.id]: settleAmount(raw, optionCap(o, view.budgetUsd), leftForThis, step) };
    });
    setError(null);
  };

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/next/budget/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "submit", allocation: draft }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.game) throw new Error(data?.error ?? "Your split was not saved. Try again.");
      setView(data.game);
      setSentAt(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Your split was not saved. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 pb-28">
      <header className="v2-panel space-y-1.5 p-4">
        <div className="mono text-[10px] uppercase tracking-widest text-white/40">HELIOS{view.areaName ? ` · ${view.areaName}` : ""}</div>
        <h1 className="text-[22px] leading-tight text-white">Split the budget</h1>
        <p className="text-[14px] leading-snug text-white/70">
          You have <span className="mono text-white">{usdText(view.budgetUsd)}</span> to spend{view.areaName ? ` on ${view.areaName}` : ""}. Move each slider to give an option money. You cannot spend more than the budget, and you do not have to spend it all.
        </p>
        {submitted && <div className="text-[13px] text-signal-300">Your split is saved. You can change it and send it again.</div>}
      </header>

      {view.options.map((o) => {
        const value = draft[o.id] ?? 0;
        const cap = optionCap(o, view.budgetUsd);
        const inputId = `budget-${o.id}`;
        return (
          <section key={o.id} className="v2-panel space-y-2.5 p-4">
            <div>
              {o.kindLabel && <div className="mono text-[10px] uppercase tracking-widest text-white/40">{o.kindLabel}</div>}
              <label htmlFor={inputId} className="mt-0.5 block text-[17px] leading-tight text-white">{o.label}</label>
              {o.plainLine && <p className="mt-1 text-[14px] leading-snug text-white/70">{o.plainLine}</p>}
              <div className="mt-1 text-[13px] text-white/55">Costs <span className="mono text-white/85">{usdText(o.unitCostUsd)}</span>{o.unitCostUsd > view.budgetUsd ? ", which is more than the whole budget" : ""}</div>
            </div>
            <input
              id={inputId}
              type="range"
              min={0}
              max={cap}
              step={1}
              value={value}
              onChange={(e) => setAmount(o, Number(e.target.value))}
              aria-valuetext={`${usdText(value)} of ${usdText(cap)}`}
              className="h-11 w-full accent-teal-300"
            />
            <div className="flex items-baseline justify-between text-[13px]">
              <span className="mono text-[16px] text-white">{usdText(value)}</span>
              <span className="text-white/50">{value >= o.unitCostUsd ? "Paid for in full" : value > 0 ? `${Math.round((value / o.unitCostUsd) * 100)}% of its cost` : "Nothing yet"}</span>
            </div>
          </section>
        );
      })}

      {error && <div role="alert" className="px-1 text-[13px] leading-snug text-red-300">{error}</div>}

      {submitted && <RoomSplit view={view} />}

      <footer className="px-1 text-center text-[12px] leading-snug text-white/45">Splits are anonymous. One split per phone; sending again replaces the earlier one.</footer>

      <div className="fixed inset-x-0 bottom-0 border-t border-line bg-[#06080b]/95 px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 backdrop-blur">
        <div className="mx-auto flex max-w-md items-center gap-3">
          <div className="min-w-0 flex-1" aria-live="polite">
            <div className="text-[11px] uppercase tracking-wider text-white/45">Left to spend</div>
            <div className={`mono text-[20px] leading-tight ${left === 0 ? "text-warn-300" : "text-white"}`}>{usdText(left)}</div>
          </div>
          <button type="button" className="v2-btn-primary min-h-[48px] px-5 text-[15px]" disabled={busy || !changed} onClick={() => void send()}>
            {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : submitted && !changed ? <Check size={16} aria-hidden /> : null}
            {submitted ? (changed ? "Send again" : Date.now() - sentAt < 4000 ? "Sent" : "Saved") : "Submit"}
          </button>
        </div>
      </div>
    </div>
  );
}
