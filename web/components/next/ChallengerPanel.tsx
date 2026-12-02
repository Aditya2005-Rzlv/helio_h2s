"use client";

// Challenge this plan.
// A second line of attack beside Break my plan, which only replays shocks. Two parts, kept apart:
//   1. Fixed checks in code on the plan's assumptions and internal consistency. Each finding shows
//      the figures it used, where each comes from, and a test that would overturn it.
//   2. Objections written by a language model that is sent only the plan and the engine's figures.
//      Each one is tied to a figure from the list it was given, and any objection with a figure
//      that is not in the list is dropped.
// The scorecard at the bottom is how the fixed checks did on a set of plans with known flaws.

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertOctagon, AlertTriangle, Check, Info, Loader2, Scale, Square } from "lucide-react";
import type { ScenarioResult, Shock, WorldModifier } from "@/lib/compass/world/types";
import { convertFromUsd, formatMoney, type CurrencyCode } from "@/lib/compass/finance/currency";
import { goalText, parseGoal, type Candidate } from "@/lib/next/autopilot";
import type { AttackReport } from "@/lib/next/redteam";
import type { PlanResult } from "@/lib/next/feasibility";
import { DEFAULT_CHALLENGE_RUNS, SEVERITIES, SEVERITY_LABEL, challenge, challengeRequest, type ChallengeFact, type ChallengeGoal, type ChallengeReport, type Figure, type Finding, type Severity } from "@/lib/next/challenger";
import { recordGuard } from "@/lib/next/guardLog";
import scorecard from "@/data/next/challenger_scorecard.json";

export interface ChallengerPanelProps {
  area: { id: string; name: string };
  /** The plan to challenge. */
  modifiers: WorldModifier[];
  /** Runs the workspace simulation for a plan under a list of shocks. */
  simulate: (modifiers: WorldModifier[], shocks: Shock[]) => Promise<ScenarioResult>;
  /** The goal the plan was built for, when there is one. The planner can also type one. */
  goal?: ChallengeGoal;
  /** Candidate changes for the area; those not in the plan are tried as alternatives. */
  candidates?: Candidate[];
  /** A Break my plan report for this exact plan. When given, no shock is simulated again. */
  redteam?: AttackReport;
  /** The feasibility screen's result for this plan. */
  feasibility?: PlanResult | null;
  money?: (usd: number) => string;
  /** Currency of the figures sent to the language model. */
  currency?: CurrencyCode;
  /** Limit on simulations for one challenge. */
  maxRuns?: number;
}

interface ModelObjection { claim: string; check: string; fact: ChallengeFact }
interface ModelPart { objections: ModelObjection[]; dropped: number; note: string; recorded?: string }

const idsKey = (mods: WorldModifier[]) => mods.map((m) => m.id).join("|");
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const BASIS_WORD: Record<Figure["basis"], string> = { measured: "measured", modelled: "modelled", assumed: "assumed" };
const TONE: Record<Severity, { box: string; icon: string }> = {
  serious: { box: "border-red-400/35 bg-red-400/[0.05]", icon: "text-red-300" },
  caution: { box: "border-warn-400/30 bg-warn-400/[0.05]", icon: "text-warn-300" },
  note: { box: "border-line bg-white/[0.02]", icon: "text-white/50" },
};
const ICON = { serious: AlertOctagon, caution: AlertTriangle, note: Info } as const;

function figureValue(f: { value: number; unit?: string }, money: (usd: number) => string): string {
  if (f.unit === "USD") return money(f.value);
  const digits = Number.isInteger(f.value) ? 0 : Math.abs(f.value) < 10 ? 2 : 1;
  const n = f.value.toLocaleString("en-US", { maximumFractionDigits: digits });
  return f.unit === "%" ? `${n}%` : f.unit ? `${n} ${f.unit}` : n;
}

function FindingCard({ finding, money }: { finding: Finding; money: (usd: number) => string }) {
  const Icon = ICON[finding.severity];
  return (
    <li className={`rounded-[4px] border px-2 py-1.5 ${TONE[finding.severity].box}`}>
      <div className="flex items-start gap-1.5">
        <Icon size={13} className={`mt-0.5 shrink-0 ${TONE[finding.severity].icon}`} aria-hidden />
        <div className="min-w-0">
          <div className="text-[12px] text-white">{finding.title}</div>
          <div className="mt-0.5 text-[11.5px] leading-snug text-white/75">{finding.message}</div>
        </div>
      </div>
      <dl className="mt-1.5 space-y-0.5 text-[10.5px]">
        {finding.figures.map((f, i) => (
          <div key={i} className="flex items-baseline justify-between gap-2">
            <dt className="min-w-0 truncate text-white/55" title={f.label}>{f.label}</dt>
            <dd className="mono shrink-0 text-white/85">
              {figureValue(f, money)} <span className="ml-1 rounded-[3px] border border-line px-1 text-[9px] uppercase tracking-wider text-white/45">{BASIS_WORD[f.basis]}</span>
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-1.5 border-t border-line pt-1 text-[10.5px] leading-snug text-white/60">
        <span className="v2-label !text-[9px]">What would change this</span>
        <div className="mt-0.5">{finding.test}</div>
      </div>
    </li>
  );
}

export default function ChallengerPanel({ area, modifiers, simulate, goal: goalProp, candidates, redteam, feasibility, money: moneyProp, currency = "SGD", maxRuns = DEFAULT_CHALLENGE_RUNS }: ChallengerPanelProps) {
  const money = useMemo(() => moneyProp ?? ((usd: number) => formatMoney(usd, currency)), [moneyProp, currency]);
  const [goalInput, setGoalInput] = useState("");
  const [report, setReport] = useState<{ key: string; report: ChallengeReport } | null>(null);
  const [model, setModel] = useState<ModelPart | null>(null);
  const [phase, setPhase] = useState<"idle" | "checks" | "model">("idle");
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runId = useRef(0);
  const stopRequested = useRef(false);
  const alive = useRef(true);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopRequested.current = true;
      runId.current++;
      abort.current?.abort();
    };
  }, []);

  const typedGoal = useMemo(() => (goalInput.trim() ? parseGoal(goalInput) : null), [goalInput]);
  const goal: ChallengeGoal | undefined = typedGoal ?? goalProp;
  const planKey = idsKey(modifiers);
  const stale = !!report && report.key !== planKey;
  const busy = phase !== "idle";

  const start = async () => {
    if (busy || !modifiers.length) return;
    const id = ++runId.current;
    const current = () => id === runId.current && alive.current;
    stopRequested.current = false;
    setError(null);
    setReport(null);
    setModel(null);
    setProgress(null);
    setPhase("checks");
    try {
      const r = await challenge({
        plan: modifiers,
        goal,
        simulate,
        redteam,
        feasibility: feasibility ?? undefined,
        alternatives: candidates,
        maxRuns,
        money,
        shouldStop: () => stopRequested.current || id !== runId.current,
        onProgress: (done, total) => current() && setProgress([done, total]),
      });
      if (!current()) return;
      setReport({ key: planKey, report: r });
      if (stopRequested.current) return;

      // The model is sent the plan and the engine's figures only. The findings above are not sent.
      setPhase("model");
      const request = challengeRequest({ area, plan: modifiers, calm: r.calm, aim: r.aim, budgetUsd: goal?.budgetUsd, cases: r.cases, currency, convert: (usd) => convertFromUsd(usd, currency) });
      abort.current = new AbortController();
      try {
        const res = await fetch("/api/next/challenge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request), signal: abort.current.signal });
        const d = await res.json().catch(() => null);
        if (!current()) return;
        if (!res.ok || !d) setModel({ objections: [], dropped: 0, note: "The language model could not be reached, so only the fixed checks are shown." });
        else {
          recordGuard(d.guard);
          setModel({ objections: Array.isArray(d.objections) ? d.objections : [], dropped: Number(d.dropped) || 0, note: String(d.note ?? ""), recorded: d.guard?.recorded?.at });
        }
      } catch {
        if (current()) setModel({ objections: [], dropped: 0, note: stopRequested.current ? "Stopped before the language model answered." : "The language model could not be reached, so only the fixed checks are shown." });
      }
    } catch (e) {
      if (current()) setError(`The challenge stopped because a simulation failed: ${message(e)}`);
    } finally {
      if (current()) setPhase("idle");
    }
  };

  const stop = () => {
    stopRequested.current = true;
    abort.current?.abort();
  };

  const r = report?.report;
  const scored = scorecard as { date: string; traps: number; caught: number; missed: { id: string; type: string; flaw: string }[]; cleanPlans: number; cleanWithFalseAlarm: number; rule: string };

  return (
    <div className="v2-panel space-y-3 p-3">
      <div className="flex items-center gap-1.5 text-[12.5px] text-white"><Scale size={14} className="text-warn-300" aria-hidden /> Challenge this plan</div>
      <div className="text-[11.5px] leading-snug text-white/60">
        Looks for weak points that replaying shocks does not show: a plan that rests on one change, benefit that arrives late, a goal met only in calm conditions, a better-value change left out, changes that cannot be built or that share a roof. Then a language model, shown only the plan and its figures, writes its own objections.
      </div>

      <div className="space-y-1.5">
        <label className="block text-[11px] text-white/55" htmlFor="challenger-goal">Goal to hold the plan to (optional)</label>
        <input
          id="challenger-goal"
          value={goalInput}
          maxLength={200}
          disabled={busy}
          onChange={(e) => setGoalInput(e.target.value)}
          placeholder={goalProp ? goalText({ ...goalProp, budgetUsd: goalProp.budgetUsd ?? 0 }, money).replace(/ for at most .*$/, goalProp.budgetUsd ? "$&" : "") : "e.g. cut CO2 by 600 tonnes for under S$1M"}
          className="h-8 w-full rounded-[4px] border border-line bg-ink-1 px-2 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 placeholder:text-white/30 focus:border-signal-300/50 disabled:opacity-60"
        />
        <div className="text-[10.5px] leading-snug text-white/45">
          {goalInput.trim() && !typedGoal
            ? "Not understood. Name heat exposure or CO2, an amount and a budget, or leave this empty."
            : goal
              ? "The plan is tested against this goal and budget."
              : "With no goal, the plan is measured on the CO2 it avoids."}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className="v2-btn-primary" disabled={busy || !modifiers.length || (!!goalInput.trim() && !typedGoal)} onClick={() => void start()}>
            {busy ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Scale size={12} aria-hidden />} Challenge this plan
          </button>
          {busy && (
            <>
              <span className="text-[11px] text-white/55" aria-live="polite">{phase === "model" ? "Asking the language model…" : progress ? `Simulation ${progress[0]} of at most ${progress[1]}` : "Starting…"}</span>
              <button type="button" className="v2-btn" onClick={stop}><Square size={11} aria-hidden /> Stop</button>
            </>
          )}
          {!busy && !report && modifiers.length > 0 && <span className="text-[10.5px] text-white/45">Up to {maxRuns} simulations.</span>}
        </div>
        {!modifiers.length && <div className="text-[11px] text-white/50">The plan has no changes yet.</div>}
        {error && <div className="text-[11px] leading-snug text-red-300">{error}</div>}
      </div>

      {r && (
        <div className="space-y-2.5">
          {stale && <div className="text-[11px] leading-snug text-white/50">The plan has changed since this challenge. Run it again for the new plan.</div>}

          <section aria-label="Fixed checks" className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <div className="text-[12px] text-white">Fixed checks</div>
              <div className="mono text-[10.5px] text-white/45">{r.engineRuns} simulations</div>
            </div>
            <div className="text-[10.5px] leading-snug text-white/45">Computed by code from simulations of this plan. No language model is involved.</div>
            {r.findings.length === 0 && (
              <div className="flex items-start gap-1.5 rounded-[4px] border border-line bg-white/[0.02] px-2 py-1.5 text-[11.5px] leading-snug text-white/75">
                <Check size={12} className="mt-0.5 shrink-0 text-signal-300" aria-hidden />
                <span>None of the fixed checks found a weak point. That is not proof there is none: see what was not checked, and the scorecard below.</span>
              </div>
            )}
            {SEVERITIES.filter((s) => r.counts[s] > 0).map((s) => (
              <div key={s} className="space-y-1">
                <div className="v2-label !text-[9px]">{SEVERITY_LABEL[s]} · {r.counts[s]}</div>
                <ul className="space-y-1">{r.findings.filter((f) => f.severity === s).map((f, i) => <FindingCard key={`${f.code}-${i}`} finding={f} money={money} />)}</ul>
              </div>
            ))}
            {r.notChecked.length > 0 && (
              <details className="text-[10.5px] text-white/50">
                <summary className="cursor-pointer select-none">Not checked ({r.notChecked.length})</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug">{r.notChecked.map((n, i) => <li key={i}>{n}</li>)}</ul>
              </details>
            )}
          </section>

          <section aria-label="Objections from the language model" className="space-y-1.5 border-t border-line pt-2.5">
            <div className="text-[12px] text-white">Objections from the language model</div>
            <div className="text-[10.5px] leading-snug text-white/45">Written by the model from the plan's figures; each figure checked. It is not shown the fixed checks above or any reason the plan was chosen.</div>
            {phase === "model" && <div className="flex items-center gap-1 text-[11px] text-white/55"><Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> Waiting for the model…</div>}
            {model && model.objections.length > 0 && (
              <ol className="space-y-1">
                {model.objections.map((o, i) => (
                  <li key={i} className="rounded-[4px] border border-line bg-white/[0.02] px-2 py-1.5 text-[11.5px] leading-snug">
                    <div className="text-white/85">{o.claim}</div>
                    <div className="mt-1 flex items-baseline justify-between gap-2 text-[10.5px]">
                      <span className="min-w-0 truncate text-white/55" title={o.fact.label}>Rests on: {o.fact.label}</span>
                      <span className="mono shrink-0 text-white/85">
                        {figureValue({ value: o.fact.value, unit: o.fact.unit === currency ? undefined : o.fact.unit }, money)}{o.fact.unit === currency ? ` ${currency}` : ""}
                        <span className="ml-1 rounded-[3px] border border-line px-1 text-[9px] uppercase tracking-wider text-white/45">{o.fact.basis}</span>
                      </span>
                    </div>
                    <div className="mt-1 text-[10.5px] text-white/60"><span className="v2-label !text-[9px]">Check that would settle it</span><div className="mt-0.5">{o.check}</div></div>
                  </li>
                ))}
              </ol>
            )}
            {model && (
              <div className="text-[10.5px] leading-snug text-white/50">
                {model.objections.length > 0 && `${model.objections.length} ${model.objections.length === 1 ? "objection" : "objections"} shown. `}
                {model.dropped > 0 ? `${model.dropped} dropped: a figure that is not in the list the model was given, no named figure, or no usable check. ` : model.objections.length > 0 ? "None dropped. " : ""}
                {model.objections.length === 0 && (model.note || "The model gave no objection that passed the checks.")}
                {model.recorded && ` Recorded answer from ${new Date(model.recorded).toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric" })}.`}
              </div>
            )}
          </section>
        </div>
      )}

      <section aria-label="How well the fixed checks do on known flaws" className="space-y-1 border-t border-line pt-2.5">
        <div className="text-[12px] text-white">How the fixed checks do on known flaws</div>
        <div className="grid grid-cols-3 gap-1.5">
          {([["Caught", `${scored.caught} of ${scored.traps}`, "plans with a planted flaw"], ["Missed", String(scored.missed.length), "planted flaws not found"], ["False alarms", `${scored.cleanWithFalseAlarm} of ${scored.cleanPlans}`, "plans with no planted flaw"]] as [string, string, string][]).map(([label, value, sub]) => (
            <div key={label} className="min-w-0 rounded-[4px] border border-line bg-white/[0.02] px-2 py-1.5">
              <div className="v2-label !text-[9px]">{label}</div>
              <div className="mono truncate text-[13px] text-white">{value}</div>
              <div className="truncate text-[10px] text-white/45" title={sub}>{sub}</div>
            </div>
          ))}
        </div>
        {scored.missed.length > 0 && (
          <details className="text-[10.5px] text-white/55">
            <summary className="cursor-pointer select-none">What it missed</summary>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug">{scored.missed.map((m) => <li key={m.id}>{m.flaw}</li>)}</ul>
          </details>
        )}
        <div className="text-[10.5px] leading-snug text-white/40">
          Measured on {new Date(scored.date).toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric" })} on a fixed set of constructed plans, each with one planted flaw or none. {scored.rule} The set covers the fixed checks only, not the model's objections.
        </div>
      </section>
    </div>
  );
}
