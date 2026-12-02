"use client";

// Instant estimate.
// Shows what the fast model expects the current plan to do, the moment the plan changes and
// without running a simulation. Each figure is worded as modelled and carries the model's typical
// error on plans it had not seen. "Confirm with full simulation" runs the engine through the
// callback and puts the simulated figure beside the estimate.

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Gauge, Loader2 } from "lucide-react";
import type { Shock, WorldModifier } from "@/lib/compass/world/types";
import { METRICS, readMetrics, type MetricId, type SimResult } from "@/lib/next/autopilot";
import { SURROGATE_INFO, SURROGATE_METRICS, estimate, explain, inScope, planFeatures, type ScopeRequest } from "@/lib/next/surrogate";

export interface SurrogatePanelProps {
  /** The current plan. */
  modifiers: WorldModifier[];
  /** Shocks active in the workspace. */
  shocks: Shock[];
  /** Runs the full simulation for a plan under a list of shocks and resolves with its result. */
  onConfirm: (modifiers: WorldModifier[], shocks: Shock[]) => Promise<SimResult>;
  /** The workspace's area and settings. When they differ from what the model was trained on, the panel says so. */
  context?: ScopeRequest;
  /** How many factors to list under each figure. */
  topFactors?: number;
}

const round = (x: number, digits = 0) => {
  const r = Number(x.toFixed(digits));
  return Object.is(r, -0) ? 0 : r;
};
const digitsFor = (x: number) => (Math.abs(x) < 10 ? 1 : 0);
const num = (x: number, digits = digitsFor(x)) => round(x, digits).toLocaleString("en-US", { maximumFractionDigits: digits });

/** A change against no plan in words. A positive change is a cut. */
function changeText(change: number, unit: string): string {
  const shown = round(change, digitsFor(change));
  if (shown === 0) return `no change in ${unit}`;
  return `${num(Math.abs(change))} ${unit} ${shown > 0 ? "lower" : "higher"}`;
}

const planKey = (mods: WorldModifier[], shocks: Shock[]) => JSON.stringify([mods.map((m) => [m.id, m.metadata?.builtYear, m.geometry, m.effects]), shocks]);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function SurrogatePanel({ modifiers, shocks, onConfirm, context, topFactors = 3 }: SurrogatePanelProps) {
  const key = useMemo(() => planKey(modifiers, shocks), [modifiers, shocks]);
  const scope = useMemo(() => inScope(context ?? { areaId: SURROGATE_INFO.scope.districtId }, modifiers, shocks), [context, modifiers, shocks]);

  const model = useMemo(() => {
    const t0 = performance.now();
    const features = planFeatures(modifiers, shocks);
    return { figures: estimate(modifiers, shocks), factors: explain(features, topFactors), ms: performance.now() - t0 };
  }, [modifiers, shocks, topFactors]);

  // The simulated figures belong to one plan: they are dropped as soon as the plan or shocks change.
  const [confirmed, setConfirmed] = useState<{ key: string; cut: Record<MetricId, number>; seconds: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(key);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    latest.current = key;
    setError(null);
    setBusy(false);
  }, [key]);

  const confirm = async () => {
    const asked = key;
    setBusy(true);
    setError(null);
    const t0 = performance.now();
    try {
      const reading = readMetrics(await onConfirm(modifiers, shocks));
      if (!alive.current || latest.current !== asked) return;
      const cut = {} as Record<MetricId, number>;
      for (const id of SURROGATE_METRICS) cut[id] = reading[id].baseline - reading[id].value;
      setConfirmed({ key: asked, cut, seconds: (performance.now() - t0) / 1000 });
    } catch (e) {
      if (alive.current && latest.current === asked) setError(`The full simulation did not finish: ${message(e)}`);
    } finally {
      if (alive.current && latest.current === asked) setBusy(false);
    }
  };

  const engine = confirmed && confirmed.key === key ? confirmed : null;

  return (
    <section className="v2-panel space-y-3 p-3" aria-label="Instant estimate">
      <div>
        <h3 className="flex items-center gap-1.5 text-[12.5px] text-white"><Gauge size={14} className="text-signal-300" aria-hidden /> Instant estimate</h3>
        <p className="mt-1 text-[11.5px] leading-snug text-white/60">
          Modelled by the fast model, not simulated. It learned from {SURROGATE_INFO.trainingPlans.toLocaleString("en-US")} plans the full simulation had already run, and its typical error below was measured on {SURROGATE_INFO.heldOutPlans.toLocaleString("en-US")} plans it had not seen.
        </p>
      </div>

      {!scope.ok && (
        <div className="flex items-start gap-1.5 rounded-[4px] border border-warn-400/30 bg-warn-400/[0.06] px-2 py-1.5 text-[11.5px] leading-snug text-warn-300" role="status">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
          <div>
            <div>The fast model has not been tested for this case, so treat its figures with caution and confirm with the full simulation.</div>
            <ul className="mt-0.5 text-white/60">{scope.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          </div>
        </div>
      )}

      {modifiers.length === 0 ? (
        <p className="rounded-[4px] border border-line px-2.5 py-2 text-[11.5px] text-white/60">Add a change to the plan to see an estimate.</p>
      ) : (
        <ul className="space-y-1.5">
          {SURROGATE_METRICS.map((id) => {
            const f = model.figures[id];
            const miss = engine ? f.change - engine.cut[id] : null;
            return (
              <li key={id} className="rounded-[4px] border border-line bg-white/[0.02] px-2.5 py-2">
                <div className="v2-label !text-[9px]">{METRICS[id].label}</div>
                <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                  <div className="mono text-[13px] text-white">
                    {changeText(f.change, f.unit)}
                    {f.changePct != null && round(f.change, digitsFor(f.change)) !== 0 && <span className="text-white/50"> ({num(Math.abs(f.changePct), 1)}%)</span>}
                  </div>
                  <div className="text-[10.5px] text-white/50">modelled, typical error ±{num(f.typicalError)} {f.unit}</div>
                </div>
                {engine && miss != null && (
                  <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-t border-line pt-1">
                    <div className="mono flex items-center gap-1 text-[13px] text-signal-300"><Check size={12} aria-hidden /> {changeText(engine.cut[id], f.unit)}</div>
                    <div className="text-[10.5px] text-white/50">full simulation; the estimate was {num(Math.abs(miss))} {f.unit} {miss > 0 ? "too high" : miss < 0 ? "too low" : "off"}</div>
                  </div>
                )}
                {model.factors[id].length > 0 && (
                  <div className="mt-1.5 text-[11px] leading-snug text-white/60">
                    <div className="text-white/45">What mattered most (modelled)</div>
                    <ul>
                      {model.factors[id].map((x) => (
                        <li key={x.id} className="flex justify-between gap-2">
                          <span className="min-w-0 truncate">{x.label}</span>
                          <span className="mono shrink-0 text-white/75">{round(x.effect, digitsFor(x.effect)) === 0 ? "about 0" : `${num(Math.abs(x.effect))} ${x.effect > 0 ? "lower" : "higher"}`}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="v2-btn" disabled={busy || modifiers.length === 0} onClick={() => void confirm()}>
          {busy ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Check size={12} aria-hidden />} Confirm with full simulation
        </button>
        <span className="text-[10.5px] text-white/45" aria-live="polite">
          {busy ? "Running the full simulation." : engine ? `Full simulation took ${num(engine.seconds, 1)} s; the estimate took ${num(model.ms, 1)} ms.` : modifiers.length ? `Estimated in ${num(model.ms, 1)} ms.` : ""}
        </span>
      </div>
      {error && <div className="rounded-[4px] border border-warn-400/30 bg-warn-400/[0.06] px-2 py-1.5 text-[11.5px] text-warn-300" role="alert">{error}</div>}

      <p className="text-[10.5px] leading-snug text-white/40">
        Each factor is the modelled figure with that factor taken out of the plan; factors overlap, so they need not add up. The fast model orders options; only the full simulation gives a result.
      </p>
    </section>
  );
}
