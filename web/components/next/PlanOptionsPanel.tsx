"use client";

// Three plans for one budget: Safe, Balanced and Stretch.
// The planner states a goal and a budget. The search starts from the greedy plan, builds variants
// of it within the budget, and runs the shortlisted ones under calm conditions and under each
// shock. Safe has the best worst case, Balanced the best median and Stretch the best best case of
// the metric the goal names. Every figure on a card comes from a simulation; the fast model, when
// it covers the request, only decides which variants are simulated.

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Layers, Loader2, Play, Square } from "lucide-react";
import type { ScenarioResult, Shock, WorldModifier } from "@/lib/compass/world/types";
import { formatMoney } from "@/lib/compass/finance/currency";
import { METRICS, candidateSites, goalText, levelText, parseGoal, targetOf, type AreaCorridor, type AreaRoof, type AutopilotOptions, type Candidate, type Goal } from "@/lib/next/autopilot";
import { DEFAULT_MAX_ENGINE_RUNS, PLAN_ROLES, ROLE_META, planOptions, type PlanOption, type PlanOptionsResult, type PlanOptionsStep } from "@/lib/next/planOptions";
import { makeFastModel } from "@/lib/next/planOptionsFast";
import type { ScopeRequest } from "@/lib/next/surrogate";
import type { AutopilotBuilding } from "./AutopilotPanel";

export interface PlanOptionsPanelProps {
  area: { id: string; name: string };
  /** The workspace clock. Candidate changes are built in this year, or the year after the start if the clock is later. */
  year?: number;
  startYear?: number;
  /** The current plan. It stays in every option and is not charged against the budget. */
  modifiers: WorldModifier[];
  /** The area's problem corridors and buildings, used to build the candidate changes. Not needed when `candidates` is given. */
  corridors?: AreaCorridor[];
  buildings?: AutopilotBuilding[];
  /** A ready list of candidate changes; takes the place of `corridors` and `buildings`. */
  candidates?: Candidate[];
  /** Runs the workspace simulation for a plan under a list of shocks. */
  simulate: (modifiers: WorldModifier[], shocks: Shock[]) => Promise<ScenarioResult>;
  /** Called with the whole plan when the planner picks one of the three. */
  onPlan: (modifiers: WorldModifier[]) => void;
  money?: (usd: number) => string;
  /** Optional pre-ranking of options for the greedy search. */
  preRank?: AutopilotOptions["preRank"];
  /** The workspace's area and settings. When given and inside what the fast model was trained on, it orders the variants. */
  scope?: ScopeRequest;
  /** Limit on simulations for one search. */
  maxEngineRuns?: number;
  /** Goal sentence to start with. */
  initialGoal?: string;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Worst to best as a bar on a shared scale, with the median marked and the goal as a line. */
function RangeBar({ option, lo, hi, target }: { option: PlanOption; lo: number; hi: number; target: number }) {
  const span = hi - lo || 1;
  const at = (x: number) => Math.max(0, Math.min(100, ((x - lo) / span) * 100));
  const left = at(option.worst), right = at(option.best);
  return (
    <div className="relative mt-1.5 h-3" aria-hidden>
      <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/15" />
      <div className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-signal-300/60" style={{ left: `${left}%`, width: `${Math.max(1.5, right - left)}%` }} />
      <div className="absolute top-0 h-3 w-[2px] -translate-x-1/2 rounded-sm bg-white" style={{ left: `${at(option.median)}%` }} />
      {target >= lo && target <= hi && <div className="absolute top-0 h-3 w-px -translate-x-1/2 bg-warn-300" style={{ left: `${at(target)}%` }} />}
    </div>
  );
}

export default function PlanOptionsPanel({ area, year, startYear = 2026, modifiers, corridors, buildings, candidates: candidatesProp, simulate, onPlan, money: moneyProp, preRank, scope, maxEngineRuns = DEFAULT_MAX_ENGINE_RUNS, initialGoal = "Cut CO2 by 600 tonnes for under S$1M" }: PlanOptionsPanelProps) {
  const money = useMemo(() => moneyProp ?? ((usd: number) => formatMoney(usd, "SGD")), [moneyProp]);
  const [text, setText] = useState(initialGoal);
  const [step, setStep] = useState<PlanOptionsStep | null>(null);
  const [result, setResult] = useState<PlanOptionsResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [used, setUsed] = useState<string | null>(null);

  const runId = useRef(0);
  const stopRequested = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopRequested.current = true;
      runId.current++;
    };
  }, []);

  const builtYear = Math.min(Math.max(year ?? startYear, startYear), startYear + 1);
  const candidates: Candidate[] = useMemo(() => {
    if (candidatesProp) return candidatesProp;
    const roofs: AreaRoof[] = (buildings ?? [])
      .filter((b) => typeof b.lat === "number" && typeof b.lng === "number")
      .map((b) => ({ name: b.name, pos: [b.lng as number, b.lat as number], kwp: b.rooftop_solar?.kwp, areaM2: b.gfa_m2 }));
    return candidateSites({ corridors: corridors ?? [], roofs, builtYear });
  }, [candidatesProp, corridors, buildings, builtYear]);

  const parsed = useMemo(() => parseGoal(text), [text]);

  const start = async () => {
    if (running) return;
    const goal: Goal | null = parseGoal(text);
    setError(null);
    if (!goal) return setError("That goal could not be read. Say what to cut, by how much, and the budget.");
    if (!candidates.length) return setError(`No candidate changes are available for ${area.name} yet. They are built from the area's baseline, which may still be loading.`);
    const id = ++runId.current;
    stopRequested.current = false;
    setResult(null);
    setStep(null);
    setUsed(null);
    setRunning(true);
    try {
      const fastModel = scope ? makeFastModel(scope, goal) : undefined;
      for await (const s of planOptions(goal, candidates, simulate, { startPlan: modifiers, maxEngineRuns, shouldStop: () => stopRequested.current || id !== runId.current, money, preRank, fastModel })) {
        if (id !== runId.current || !alive.current) return;
        setStep(s);
        if (s.result) setResult(s.result);
      }
    } catch (e) {
      if (id === runId.current && alive.current) setError(`The search stopped because a simulation failed: ${message(e)}`);
    } finally {
      if (id === runId.current && alive.current) setRunning(false);
    }
  };

  const options = result?.options ?? null;
  const goal = result?.goal ?? null;
  const scale = useMemo(() => {
    if (!options || !goal) return null;
    const all = PLAN_ROLES.flatMap((r) => [options[r].worst, options[r].best]);
    const target = targetOf(goal);
    const lo = Math.min(...all, target), hi = Math.max(...all, target);
    const pad = (hi - lo) * 0.06 || Math.abs(hi) * 0.05 || 1;
    return { lo: lo - pad, hi: hi + pad, target };
  }, [options, goal]);

  return (
    <div className="v2-panel space-y-3 p-3">
      <div className="flex items-center gap-1.5 text-[12.5px] text-white"><Layers size={14} className="text-signal-300" aria-hidden /> Three plans for one budget</div>
      <div className="text-[11.5px] leading-snug text-white/60">
        Starts from the best-value plan for the goal, tries variants of it within the budget, and simulates each one in calm conditions and under each shock. Safe has the best worst case, Balanced the best median, Stretch the best best case.
      </div>

      <div className="space-y-1.5">
        <label className="block text-[11px] text-white/55" htmlFor="plan-options-goal">Goal and budget</label>
        <input
          id="plan-options-goal"
          value={text}
          maxLength={200}
          disabled={running}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void start()}
          placeholder="e.g. cut CO2 by 600 tonnes for under S$1M"
          className="h-8 w-full rounded-[4px] border border-line bg-ink-1 px-2 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 placeholder:text-white/30 focus:border-signal-300/50 disabled:opacity-60"
        />
        <div className="text-[10.5px] leading-snug text-white/45" aria-live="polite">
          {parsed ? `Read as: ${goalText(parsed, money)}${parsed.budgetAssumed ? " (no budget given, so the district budget is used)" : ""}.` : "Name heat exposure or CO2, an amount (a percentage, or tonnes for CO2) and a budget."}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {running ? (
            <button type="button" className="v2-btn" onClick={() => { stopRequested.current = true; }}><Square size={11} aria-hidden /> Stop</button>
          ) : (
            <button type="button" className="v2-btn-primary" disabled={!parsed || !candidates.length} onClick={() => void start()}><Play size={12} aria-hidden /> Find three plans</button>
          )}
          {running && (
            <span className="flex min-w-0 items-center gap-1 text-[11px] text-white/55" aria-live="polite">
              <Loader2 size={11} className="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />
              <span className="truncate">
                {step
                  ? `${step.engineRuns} of at most ${step.maxEngineRuns} simulations${step.phase === "evaluate" || step.phase === "variants" ? ` · plan ${Math.min(step.plansEvaluated + 1, Math.max(1, step.plansPlanned))} of ${Math.max(1, step.plansPlanned)}` : " · finding the starting plan"}`
                  : "Starting…"}
              </span>
            </span>
          )}
          {!running && !result && <span className="text-[10.5px] text-white/45">Up to {maxEngineRuns} simulations.</span>}
        </div>
        {!candidates.length && <div className="text-[11px] leading-snug text-white/50">Candidate changes come from the area's baseline corridors and buildings. None are loaded for {area.name} yet.</div>}
        {error && <div className="text-[11px] leading-snug text-red-300">{error}</div>}
      </div>

      {result && !options && (
        <div className="flex items-start gap-1.5 rounded-[4px] border border-warn-400/30 bg-warn-400/[0.06] px-2 py-1.5 text-[11.5px] leading-snug text-warn-300">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
          <span>{result.stopped === "user" ? "The search was stopped before any plan had been simulated under every case." : `The limit of ${result.maxEngineRuns} simulations was reached before any plan had been simulated under every case.`}</span>
        </div>
      )}

      {result && options && goal && scale && (
        <div className="space-y-2">
          {result.identicalNote && (
            <div className="flex items-start gap-1.5 rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[11.5px] leading-snug text-white/80">
              <Check size={12} className="mt-0.5 shrink-0 text-signal-300" aria-hidden />
              <span>{result.identicalNote}</span>
            </div>
          )}
          <div className="grid grid-cols-1 gap-1.5 md:grid-cols-3">
            {PLAN_ROLES.filter((role) => !result.identical.some((g) => g.includes(role) && g[0] !== role)).map((role) => {
              const o = options[role];
              // Roles that picked the same plan share one card.
              const shared = result.identical.find((g) => g[0] === role) ?? [role];
              const title = shared.map((r) => ROLE_META[r].label).join(" · ");
              const count = modifiers.length + o.ids.length;
              return (
                <section key={role} aria-label={`${title} plan`} className="flex min-w-0 flex-col rounded-[4px] border border-line bg-white/[0.02] px-2 py-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="text-[12.5px] text-white">{title}</div>
                    <div className="mono shrink-0 text-[12px] text-white">{money(o.costUsd)}</div>
                  </div>
                  <div className="text-[10px] leading-snug text-white/45">{shared.map((r) => ROLE_META[r].rule).join("; ")}</div>

                  <RangeBar option={o} lo={scale.lo} hi={scale.hi} target={scale.target} />
                  <dl className="mt-1 grid grid-cols-3 gap-1 text-[10.5px]">
                    {([["Worst", o.worst, o.reachesGoal.worst], ["Median", o.median, o.reachesGoal.median], ["Best", o.best, true]] as [string, number, boolean][]).map(([label, value, ok]) => (
                      <div key={label} className="min-w-0">
                        <dt className="v2-label !text-[9px]">{label}</dt>
                        <dd className={`mono truncate text-[11.5px] ${label !== "Best" && !ok ? "text-warn-300" : "text-white"}`}>{levelText(goal, value)}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="mt-1 text-[10.5px] leading-snug text-white/60">
                    {o.worst === o.best
                      ? "The same in every case."
                      : <>Worst case: <span className="text-white/85">{o.worstCase.label}</span>. Best case: <span className="text-white/85">{o.bestCase.label}</span>.</>}
                    {" "}Calm conditions: {levelText(goal, o.calm)}.
                    {!o.reachesGoal.worst && o.reachesGoal.calm && <span className="text-warn-300"> Misses the goal of {levelText(goal, scale.target)} in its worst case.</span>}
                    {!o.reachesGoal.calm && <span className="text-warn-300"> Does not reach the goal of {levelText(goal, scale.target)} in calm conditions.</span>}
                  </div>

                  <div className="mt-1.5 text-[10.5px] leading-snug">
                    <div className="v2-label !text-[9px]">{o.sameAs.length === 2 ? "Changes" : "Only in this plan"}</div>
                    {o.sameAs.length === 2 ? (
                      <ul className="mt-0.5 space-y-0.5 text-white/70">{result.common.length ? result.common.map((c) => <li key={c.id}>{c.label}</li>) : <li className="text-white/45">No changes added.</li>}</ul>
                    ) : o.differing.length ? (
                      <ul className="mt-0.5 space-y-0.5 text-white/80">{o.differing.map((d) => <li key={d.id}>{d.label}</li>)}</ul>
                    ) : (
                      <div className="mt-0.5 text-white/45">Nothing beyond the changes all three share.</div>
                    )}
                    {o.sameAs.length === 1 && <div className="mt-0.5 text-white/45">Same plan as {ROLE_META[o.sameAs[0]].label}.</div>}
                  </div>

                  <div className="mt-auto pt-2">
                    <button type="button" className="v2-btn w-full justify-center" disabled={running} onClick={() => { setUsed(o.key); onPlan(o.plan); }}>
                      {used === o.key ? <><Check size={11} aria-hidden /> In use</> : "Use this plan"}
                    </button>
                    <div className="mt-0.5 text-center text-[10px] text-white/40">{count} {count === 1 ? "change" : "changes"} in the plan</div>
                  </div>
                </section>
              );
            })}
          </div>

          {result.common.length > 0 && result.identical.every((g) => g.length < 3) && (
            <div className="text-[10.5px] leading-snug text-white/50">In all three: {result.common.map((c) => c.label).join("; ")}.</div>
          )}
          <div className="text-[10.5px] leading-snug text-white/55">{result.caveat}</div>
          <div className="text-[10.5px] leading-snug text-white/40">
            {METRICS[goal.metric].plain} The bar runs from worst to best; the white mark is the median and the orange line is the goal.
            {" "}Compared {result.evaluated.length} of {result.variantsGenerated} plans that fit the budget in {result.engineRuns} simulations
            {result.stopped === "cap" ? ` (limit ${result.maxEngineRuns})` : result.stopped === "user" ? " (stopped early)" : ""}, in the order {result.shortlistBasis === "fast_model" ? "the fast model suggested" : "suggested by the gains seen in the starting search"}.
            {" "}A plan that was not simulated could still be better.
          </div>
        </div>
      )}
    </div>
  );
}
