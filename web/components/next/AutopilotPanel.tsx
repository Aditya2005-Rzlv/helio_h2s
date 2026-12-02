"use client";

// Autopilot mayor and Break my plan.
// The planner states a goal and a budget; a greedy search simulates candidate changes for the area
// and adds the best value one each round, so the plan grows on the map step by step. Break my plan
// then runs the plan under every shock and pair of shocks, shows the three worst cases and looks
// for the cheapest fix. Every number comes from the same simulation the workspace runs.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, Hammer, Loader2, MapPin, Play, ShieldAlert, Square, Target, Wrench, X } from "lucide-react";
import type { ScenarioResult, Shock, WorldModifier } from "@/lib/compass/world/types";
import { DISTRICT_BUDGET_USD } from "@/lib/compass/finance/intervention";
import { formatMoney } from "@/lib/compass/finance/currency";
import {
  METRICS, amountText, autopilot, candidateSites, goalText, levelText, parseGoal,
  type AreaCorridor, type AreaRoof, type AutopilotOptions, type AutopilotStep, type Candidate, type Goal,
} from "@/lib/next/autopilot";
import { attack, outcomeText, patch, presetShockCases, type AttackReport, type PatchResult } from "@/lib/next/redteam";

/** A building of the area, as the workspace already holds them (BCA listing). */
export interface AutopilotBuilding {
  name: string;
  lat?: number | null;
  lng?: number | null;
  gfa_m2?: number;
  rooftop_solar?: { kwp: number };
}

export interface AutopilotPanelProps {
  area: { id: string; name: string };
  /** The workspace clock. Candidate changes are built in this year, or the year after the start if the clock is later. */
  year: number;
  startYear?: number;
  /** The current plan. The search builds on it and the attack tests it. */
  modifiers: WorldModifier[];
  /** The area's problem corridors from the baseline diagnosis. */
  corridors: AreaCorridor[];
  /** The area's buildings, used to site solar panels and a rooftop farm. */
  buildings: AutopilotBuilding[];
  /** Runs the workspace simulation for a plan under a list of shocks. */
  simulate: (modifiers: WorldModifier[], shocks: Shock[]) => Promise<ScenarioResult>;
  /** Shocks active in the workspace; the search runs under them. */
  shocks: Shock[];
  /** Called with the whole plan each time the search or a patch changes it. */
  onPlan: (modifiers: WorldModifier[]) => void;
  /** Called with shock preset ids to show a case on the map. */
  onShocks?: (ids: string[]) => void;
  /** Money formatter for the workspace currency. Defaults to Singapore dollars. */
  money?: (usd: number) => string;
  /** Optional pre-ranking of options before the engine is run. */
  preRank?: AutopilotOptions["preRank"];
}

const STEP_MS = 800;
const EXAMPLES = ["Cut heat exposure 10% for under S$500k", "Cut CO2 by 600 tonnes for under S$1M", "Cut heat exposure 20% for under S$5M"];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const idsKey = (mods: WorldModifier[]) => mods.map((m) => m.id).join("|");
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Bar({ value, max, tone }: { value: number; max: number; tone: "signal" | "warn" }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-white/10" aria-hidden>
      <div className={`h-full rounded-full transition-[width] duration-500 ${tone === "signal" ? "bg-signal-300" : "bg-warn-300"}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

function Cell({ label, value, sub, children }: { label: string; value: string; sub: string; children?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-[4px] border border-line bg-white/[0.02] px-2 py-1.5">
      <div className="v2-label !text-[9px]">{label}</div>
      <div className="mono truncate text-[13px] text-white">{value}</div>
      <div className="truncate text-[10px] text-white/45">{sub}</div>
      {children}
    </div>
  );
}

export default function AutopilotPanel({ area, year, startYear = 2026, modifiers, corridors, buildings, simulate, shocks, onPlan, onShocks, money: moneyProp, preRank }: AutopilotPanelProps) {
  const money = useMemo(() => moneyProp ?? ((usd: number) => formatMoney(usd, "SGD")), [moneyProp]);
  const [text, setText] = useState(EXAMPLES[0]);
  const [goal, setGoal] = useState<Goal | null>(null);
  const [steps, setSteps] = useState<AutopilotStep[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [attacking, setAttacking] = useState(false);
  const [attackProgress, setAttackProgress] = useState<[number, number] | null>(null);
  const [report, setReport] = useState<{ key: string; report: AttackReport } | null>(null);
  const [patching, setPatching] = useState(false);
  const [fix, setFix] = useState<PatchResult | null>(null);
  const [attackError, setAttackError] = useState<string | null>(null);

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

  const builtYear = Math.min(Math.max(year, startYear), startYear + 1);
  const candidates: Candidate[] = useMemo(() => {
    const roofs: AreaRoof[] = buildings
      .filter((b) => typeof b.lat === "number" && typeof b.lng === "number")
      .map((b) => ({ name: b.name, pos: [b.lng as number, b.lat as number], kwp: b.rooftop_solar?.kwp, areaM2: b.gfa_m2 }));
    return candidateSites({ corridors, roofs, builtYear });
  }, [corridors, buildings, builtYear]);
  const labelOf = useMemo(() => new Map(candidates.map((c) => [c.id, c.label])), [candidates]);

  const parsed = useMemo(() => parseGoal(text), [text]);
  const busy = running || attacking || patching;
  const lastStep = steps[steps.length - 1];
  const final = lastStep?.done ? lastStep : null;
  const rounds = steps.filter((s) => s.phase === "search").length;

  const start = async () => {
    if (busy) return;
    const g = parseGoal(text);
    setError(null);
    if (!g) return setError("That goal could not be read. Say what to cut, by how much, and the budget, like one of the examples.");
    if (!candidates.length) return setError(`No candidate changes are available for ${area.name} yet. They are built from the area's baseline, which may still be loading.`);
    const id = ++runId.current;
    stopRequested.current = false;
    setGoal(g);
    setSteps([]);
    setRunning(true);
    let sentKey = idsKey(modifiers);
    let shownAt = 0;
    try {
      for await (const s of autopilot(g, candidates, simulate, shocks, { startPlan: modifiers, shouldStop: () => stopRequested.current, money, preRank })) {
        const wait = shownAt ? STEP_MS - (Date.now() - shownAt) : 0;
        if (wait > 0) await sleep(wait);
        if (id !== runId.current || !alive.current) return;
        shownAt = Date.now();
        setSteps((prev) => [...prev, s]);
        const key = idsKey(s.plan);
        if (key !== sentKey) {
          sentKey = key;
          onPlan(s.plan);
        }
      }
    } catch (e) {
      if (id === runId.current && alive.current) setError(`The search stopped because a simulation failed: ${message(e)}`);
    } finally {
      if (id === runId.current && alive.current) setRunning(false);
    }
  };

  const stop = () => {
    stopRequested.current = true;
  };

  const planKey = idsKey(modifiers);
  const stale = !!report && report.key !== planKey;

  const breakPlan = async () => {
    if (busy || !modifiers.length) return;
    const id = ++runId.current;
    stopRequested.current = false;
    setAttacking(true);
    setAttackError(null);
    setReport(null);
    setFix(null);
    setAttackProgress(null);
    try {
      const r = await attack(modifiers, simulate, presetShockCases(), undefined, {
        onProgress: (done, total) => id === runId.current && alive.current && setAttackProgress([done, total]),
        shouldStop: () => stopRequested.current || id !== runId.current,
      });
      if (id === runId.current && alive.current) setReport({ key: planKey, report: r });
    } catch (e) {
      if (id === runId.current && alive.current) setAttackError(`The test stopped because a simulation failed: ${message(e)}`);
    } finally {
      if (id === runId.current && alive.current) setAttacking(false);
    }
  };

  const findPatch = async () => {
    const worst = report?.report.cases[0];
    if (busy || !worst || stale) return;
    const id = ++runId.current;
    stopRequested.current = false;
    setPatching(true);
    setAttackError(null);
    setFix(null);
    try {
      const r = await patch(modifiers, worst, candidates, simulate, { budgetUsd: goal?.budgetUsd ?? DISTRICT_BUDGET_USD, money, shouldStop: () => stopRequested.current || id !== runId.current });
      if (id !== runId.current || !alive.current) return;
      setFix(r);
      if (r.ok && r.added.length) onPlan(r.plan);
    } catch (e) {
      if (id === runId.current && alive.current) setAttackError(`The patch search stopped because a simulation failed: ${message(e)}`);
    } finally {
      if (id === runId.current && alive.current) setPatching(false);
    }
  };

  const worst = report?.report.cases[0];
  const patchBudget = goal?.budgetUsd ?? DISTRICT_BUDGET_USD;

  return (
    <div className="v2-panel space-y-3 p-3">
      <div className="flex items-center gap-1.5 text-[12.5px] text-white"><Target size={14} className="text-signal-300" aria-hidden /> Autopilot mayor</div>
      <div className="text-[11.5px] leading-snug text-white/60">
        Give a goal and a budget. Autopilot tries {candidates.length || "a set of"} candidate changes for {area.name}, simulates each one, and adds the one that gives the most for the money, round by round, until the goal is reached or the budget runs out.
      </div>

      <div className="space-y-1.5">
        <label className="block text-[11px] text-white/55" htmlFor="autopilot-goal">Goal</label>
        <input
          id="autopilot-goal"
          value={text}
          maxLength={200}
          disabled={running}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void start()}
          placeholder="e.g. cut heat exposure 10% for under S$500k"
          className="h-8 w-full rounded-[4px] border border-line bg-ink-1 px-2 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 placeholder:text-white/30 focus:border-signal-300/50 disabled:opacity-60"
        />
        <div className="flex flex-wrap gap-1">
          {EXAMPLES.map((ex) => (
            <button key={ex} type="button" disabled={running} onClick={() => setText(ex)} className="rounded-[4px] border border-line px-1.5 py-0.5 text-[10.5px] text-white/60 hover:border-white/25 hover:text-white disabled:opacity-50">
              {ex}
            </button>
          ))}
        </div>
        <div className="text-[10.5px] leading-snug text-white/45" aria-live="polite">
          {parsed
            ? `Read as: ${goalText(parsed, money)}${parsed.budgetAssumed ? " (no budget given, so the district budget is used)" : ""}.`
            : text.trim().length > 2
              ? "Not understood yet. Name heat exposure or CO2, an amount (a percentage, or tonnes for CO2) and a budget."
              : "Type a goal or pick an example."}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {running ? (
            <button type="button" className="v2-btn" onClick={stop}><Square size={11} aria-hidden /> Stop</button>
          ) : (
            <button type="button" className="v2-btn-primary" disabled={!parsed || busy || !candidates.length} onClick={() => void start()}><Play size={12} aria-hidden /> Start</button>
          )}
          {running && <span className="flex items-center gap-1 text-[11px] text-white/55"><Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> Simulating candidates…</span>}
          {!running && modifiers.length > 0 && !steps.length && <span className="text-[10.5px] text-white/45">Builds on the {modifiers.length} {modifiers.length === 1 ? "change" : "changes"} already in the plan.</span>}
        </div>
        {!candidates.length && <div className="text-[11px] leading-snug text-white/50">Candidate changes come from the area's baseline corridors and buildings. None are loaded for {area.name} yet.</div>}
        {error && <div className="text-[11px] leading-snug text-red-300">{error}</div>}
      </div>

      {goal && lastStep && (
        <div className="space-y-2">
          <div className="grid grid-cols-3 gap-1.5" aria-live="polite">
            <Cell label={METRICS[goal.metric].label} value={levelText(goal, lastStep.metricValue)} sub={`target ${levelText(goal, lastStep.targetValue)}`}>
              <Bar value={lastStep.metricValue} max={lastStep.targetValue} tone="signal" />
            </Cell>
            <Cell label="Spent" value={money(lastStep.spentUsd)} sub={`of ${money(goal.budgetUsd)}`}>
              <Bar value={lastStep.spentUsd} max={goal.budgetUsd} tone="warn" />
            </Cell>
            <Cell label="Rounds" value={String(rounds)} sub={`${lastStep.simulations} simulations`} />
          </div>
          <div className="text-[10.5px] leading-snug text-white/40">{METRICS[goal.metric].plain}{shocks.length ? ` Run under the ${shocks.length === 1 ? "shock" : `${shocks.length} shocks`} switched on in the workspace.` : ""} New changes are built in {builtYear}.</div>

          <ol className="space-y-1" aria-live="polite">
            {steps.filter((s) => !s.done).map((s) => (
              <li key={`${s.step}-${s.phase}`} className="rounded-[4px] border border-line bg-white/[0.02] px-2 py-1.5 text-[11.5px] leading-snug text-white/80">
                <div className="flex items-start gap-1.5">
                  {s.phase === "search" && s.chosen ? <Check size={12} className="mt-0.5 shrink-0 text-signal-300" aria-hidden /> : s.phase === "search" ? <X size={12} className="mt-0.5 shrink-0 text-warn-300" aria-hidden /> : <span className="mono mt-px shrink-0 text-[10px] text-white/35">{s.phase === "swap" ? "check" : "start"}</span>}
                  <span>{s.note}</span>
                </div>
                {s.tried.length > 0 && (
                  <details className="mt-1 text-[10.5px] text-white/55">
                    <summary className="cursor-pointer select-none">Tried {s.tried.length}{s.unaffordable.length ? `, ${s.unaffordable.length} over budget` : ""}</summary>
                    <ul className="mt-1 space-y-0.5">
                      {s.tried.map((t) => (
                        <li key={t.candidateId} className={`flex justify-between gap-2 ${t.candidateId === s.chosen ? "text-signal-300" : ""}`}>
                          <span className="min-w-0 truncate">{labelOf.get(t.candidateId) ?? t.candidateId}</span>
                          <span className="mono shrink-0">{amountText(goal, t.gain)} · {money(t.costUsd)}</span>
                        </li>
                      ))}
                      {s.unaffordable.map((id) => (
                        <li key={id} className="flex justify-between gap-2 text-white/35">
                          <span className="min-w-0 truncate">{labelOf.get(id) ?? id}</span>
                          <span className="shrink-0">over budget</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ol>

          {final && (
            <div className={`space-y-1.5 rounded-[4px] border px-2 py-2 text-[11.5px] leading-snug ${final.reached ? "border-signal-300/40 bg-signal-300/[0.06]" : "border-warn-400/30 bg-warn-400/[0.06]"}`}>
              <div className="flex items-start gap-1.5 text-white">
                {final.reached ? <Check size={13} className="mt-0.5 shrink-0 text-signal-300" aria-hidden /> : <AlertTriangle size={13} className="mt-0.5 shrink-0 text-warn-300" aria-hidden />}
                <span>{final.note}</span>
              </div>
              {!!final.reasons?.length && (
                <div>
                  <div className="v2-label !text-[9px]">Why these changes</div>
                  <ul className="mt-0.5 space-y-0.5 text-white/75">{final.reasons.map((r) => <li key={r.candidateId}><span className="text-white">{r.label}.</span> {r.text}</li>)}</ul>
                </div>
              )}
              {!!final.rejected?.length && (
                <div>
                  <div className="v2-label !text-[9px]">Left out</div>
                  <ul className="mt-0.5 space-y-0.5 text-white/60">{final.rejected.map((r) => <li key={r.candidateId}><span className="text-white/80">{r.label}.</span> {r.text}</li>)}</ul>
                </div>
              )}
              <div className="text-[10.5px] text-white/40">Greedy search over a fixed list of candidates: a good plan for the money, not a proven best one. Costs are the engine's unit costs.</div>
            </div>
          )}
        </div>
      )}

      <div className="space-y-2 border-t border-line pt-3">
        <div className="flex items-center gap-1.5 text-[12.5px] text-white"><ShieldAlert size={14} className="text-warn-300" aria-hidden /> Break my plan</div>
        <div className="text-[11.5px] leading-snug text-white/60">
          Runs the current plan under every shock and every pair of shocks, and ranks them by how far the plan falls short of what it delivers in calm conditions: the CO2 it avoids and its cut in heat exposure across all years.
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className="v2-btn" disabled={busy || !modifiers.length} onClick={() => void breakPlan()}>
            {attacking ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Hammer size={11} aria-hidden />} Break my plan
          </button>
          {attacking && (
            <>
              <span className="text-[11px] text-white/55">{attackProgress ? `Tested ${attackProgress[0]} of ${attackProgress[1]}` : "Starting…"}</span>
              <button type="button" className="v2-btn" onClick={stop}><Square size={11} aria-hidden /> Stop</button>
            </>
          )}
        </div>
        {!modifiers.length && <div className="text-[11px] text-white/50">The plan has no changes yet. Run Autopilot or add a change first.</div>}
        {attackError && <div className="text-[11px] leading-snug text-red-300">{attackError}</div>}

        {report && (
          <div className="space-y-1.5">
            <div className="text-[11px] leading-snug text-white/70">
              {report.report.targets.length === 0
                ? "The plan does not avoid CO2 or cut heat exposure in calm conditions, so there is nothing for a shock to take away."
                : report.report.holds
                  ? `Tested ${report.report.tested} cases. The plan holds in all of them. The three closest calls are below.`
                  : `Tested ${report.report.tested} cases. These three hurt the plan most.`}
            </div>
            {report.report.targets.length > 0 && report.report.cases.map((c, i) => (
              <div key={c.ids.join("+")} className="space-y-1 rounded-[4px] border border-line bg-white/[0.02] px-2 py-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 text-[12px] text-white"><span className="mono mr-1 text-[10px] text-white/35">{i + 1}</span>{c.label}</div>
                  <div className={`mono shrink-0 text-[11px] ${c.failed.length ? "text-red-300" : "text-signal-300"}`}>{c.failed.length ? `${Math.round(c.lossPct)}% short` : "holds"}</div>
                </div>
                <ul className="space-y-0.5 text-[11px] leading-snug">
                  {c.outcomes.map((o) => <li key={o.aim.metric} className={o.failed ? "text-warn-300" : "text-white/55"}>{outcomeText(o)}.</li>)}
                </ul>
                {onShocks && !stale && (
                  <button type="button" className="v2-btn !h-6 !px-1.5 !text-[11px]" disabled={busy} onClick={() => onShocks(c.ids)}>
                    <MapPin size={10} aria-hidden /> {i === 0 ? "Play the worst case on the map" : "Play on the map"}
                  </button>
                )}
              </div>
            ))}

            {stale && !fix && <div className="text-[11px] leading-snug text-white/50">The plan has changed since this test. Run it again to see how the new plan holds up.</div>}

            {worst && worst.failed.length > 0 && !stale && (
              <div className="space-y-1">
                <button type="button" className="v2-btn" disabled={busy} onClick={() => void findPatch()}>
                  {patching ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Wrench size={11} aria-hidden />} Find a patch
                </button>
                <div className="text-[10.5px] leading-snug text-white/40">Looks for the cheapest extra changes, up to {money(patchBudget)}, that bring the worst-hit figure back under {worst.label}, and adds them to the plan.</div>
              </div>
            )}

            {fix && (
              <div className={`rounded-[4px] border px-2 py-1.5 text-[11.5px] leading-snug ${fix.ok ? "border-signal-300/40 bg-signal-300/[0.06] text-white/85" : "border-warn-400/30 bg-warn-400/[0.06] text-warn-300"}`}>
                {fix.text}
                {fix.ok && fix.added.length > 0 && <span className="text-white/60"> Added to the plan. Run the test again to check the patched plan against every case.</span>}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
