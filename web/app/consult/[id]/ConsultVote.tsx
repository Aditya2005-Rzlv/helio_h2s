"use client";

// Resident's side of a shared plan: read each change, tap Support or Oppose, add a line if you like.
// The vote is saved on the tap. The server remembers this phone by a cookie, so a reload shows the same choices.

import { useCallback, useEffect, useState } from "react";
import { Loader2, ThumbsDown, ThumbsUp } from "lucide-react";
import { MAX_COMMENT, type ChangeTally, type ConsultChange, type Stance, type Tallies } from "@/lib/next/consult/rules";

interface View {
  id: string;
  areaName: string;
  closed: boolean;
  changes: ConsultChange[];
  tallies: Tallies;
  mine: Record<string, { stance: Stance; comment: string }>;
}

const SUPPORT = "#2dd4bf";
const OPPOSE = "#f87171";
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

function TallyBar({ t }: { t: ChangeTally }) {
  const total = t.support + t.oppose;
  const pct = total ? Math.round(t.supportShare * 100) : 0;
  return (
    <div className="space-y-1" aria-label={`${t.support} support, ${t.oppose} oppose`}>
      <div className="flex h-2 overflow-hidden rounded-full bg-white/10">
        <div style={{ width: `${pct}%`, background: SUPPORT }} />
        <div style={{ width: `${total ? 100 - pct : 0}%`, background: OPPOSE }} />
      </div>
      <div className="flex justify-between text-[12px] text-white/60">
        <span>{people(t.support)} support</span>
        <span>{people(t.oppose)} oppose</span>
      </div>
    </div>
  );
}

function ChangeCard({ change, mine, tally, closed, onVote }: { change: ConsultChange; mine?: { stance: Stance; comment: string }; tally?: ChangeTally; closed: boolean; onVote: (stance: Stance, comment: string) => Promise<string | null> }) {
  const [busy, setBusy] = useState<Stance | "comment" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState(mine?.comment ?? "");
  const [sent, setSent] = useState(false);

  const send = async (stance: Stance, what: Stance | "comment") => {
    setBusy(what);
    setError(null);
    const problem = await onVote(stance, draft);
    setBusy(null);
    setError(problem);
    if (!problem && what === "comment") setSent(true);
  };

  const button = (stance: Stance) => {
    const on = mine?.stance === stance;
    const colour = stance === "support" ? SUPPORT : OPPOSE;
    const Icon = stance === "support" ? ThumbsUp : ThumbsDown;
    return (
      <button
        type="button"
        aria-pressed={on}
        disabled={closed || busy !== null}
        onClick={() => void send(stance, stance)}
        className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-[6px] border text-[15px] transition-colors disabled:opacity-50"
        style={on ? { borderColor: colour, background: `${colour}26`, color: "#fff" } : { borderColor: "rgba(255,255,255,0.14)", color: "rgba(255,255,255,0.8)" }}
      >
        {busy === stance ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Icon size={16} aria-hidden style={{ color: colour }} />}
        {stance === "support" ? "Support" : "Oppose"}
      </button>
    );
  };

  return (
    <section className="v2-panel space-y-3 p-4">
      <div>
        <div className="mono text-[10px] uppercase tracking-widest text-white/40">{change.kindLabel}</div>
        <h2 className="mt-0.5 text-[17px] leading-tight text-white">{change.label}</h2>
        <p className="mt-1 text-[14px] leading-snug text-white/70">{change.line}</p>
      </div>

      <div className="flex gap-2">{button("support")}{button("oppose")}</div>

      {mine && !closed && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send(mine.stance, "comment");
          }}
        >
          <input
            type="text"
            value={draft}
            maxLength={MAX_COMMENT}
            onChange={(e) => {
              setDraft(e.target.value);
              setSent(false);
            }}
            placeholder={mine.stance === "oppose" ? "What worries you? (optional)" : "Anything to add? (optional)"}
            aria-label="Your comment (optional)"
            enterKeyHint="send"
            className="min-w-0 flex-1 rounded-[6px] border border-line bg-ink-1 px-3 py-2.5 text-[16px] text-white outline-none placeholder:text-white/35 focus:border-white/25"
          />
          <button type="submit" className="v2-btn shrink-0" disabled={busy !== null || draft.trim() === (mine.comment ?? "")}>
            {busy === "comment" ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} {sent ? "Sent" : "Send"}
          </button>
        </form>
      )}

      {error && <div role="alert" className="text-[13px] leading-snug text-red-300">{error}</div>}

      {mine && tally && (
        <div className="space-y-1.5 border-t border-line pt-3">
          <div className="text-[12px] text-white/50">Your vote is saved. You can change it at any time. So far:</div>
          <TallyBar t={tally} />
        </div>
      )}
    </section>
  );
}

export default function ConsultVote({ id }: { id: string }) {
  const [view, setView] = useState<View | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/next/consult/${id}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.consult) {
        setView(data.consult);
        setProblem(null);
      } else if (res.status === 404 || res.status === 410) setProblem(data?.error ?? "This vote does not exist or has ended.");
      else setProblem((p) => p ?? "The plan could not be loaded. Check your connection and reload the page.");
    } catch {
      setProblem((p) => p ?? "The plan could not be loaded. Check your connection and reload the page.");
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const cast = async (changeId: string, stance: Stance, comment: string): Promise<string | null> => {
    try {
      const res = await fetch(`/api/next/consult/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "vote", changeId, stance, comment }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.consult) return data?.error ?? "Your vote was not saved. Try again.";
      setView(data.consult);
      return null;
    } catch {
      return "Your vote was not saved. Check your connection and try again.";
    }
  };

  if (!view && problem) return <div className="v2-panel p-5 text-center text-[14px] text-white/70">{problem}</div>;
  if (!view) return <div className="v2-panel flex items-center justify-center gap-2 p-5 text-[14px] text-white/60"><Loader2 size={14} className="animate-spin" aria-hidden /> Loading…</div>;

  const voted = Object.keys(view.mine).length;
  return (
    <div className="space-y-3 pb-6">
      <header className="v2-panel space-y-1.5 p-4">
        <div className="mono text-[10px] uppercase tracking-widest text-white/40">HELIOS{view.areaName ? ` · ${view.areaName}` : ""}</div>
        <h1 className="text-[22px] leading-tight text-white">Your neighbourhood plan</h1>
        <p className="text-[14px] leading-snug text-white/70">
          {view.changes.length === 1 ? "One change is planned" : `${view.changes.length} changes are planned`}{view.areaName ? ` for ${view.areaName}` : ""}. Tell the planner what you think of each one.
        </p>
        {view.closed ? <div className="text-[13px] text-warn-300">The planner has closed this vote. Thank you to everyone who took part.</div> : voted > 0 && <div className="text-[13px] text-signal-300">You have voted on {voted} of {view.changes.length}.</div>}
      </header>

      {view.changes.map((c) => (
        <ChangeCard key={c.id} change={c} mine={view.mine[c.id]} tally={view.tallies.changes.find((t) => t.changeId === c.id)} closed={view.closed} onVote={(stance, comment) => cast(c.id, stance, comment)} />
      ))}

      <footer className="px-1 text-center text-[12px] leading-snug text-white/45">Votes are anonymous. One vote per phone for each change.</footer>
    </div>
  );
}
