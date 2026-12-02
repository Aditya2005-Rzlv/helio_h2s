"use client";

// HELIOS Food: trigger tuning for one district.
// Recommends a threshold from the district's past forecasts (or its state's, pooled, when the
// district has too few bad years) and shows how that way of choosing did on years it had not seen,
// next to the officer's threshold and the default. Every figure carries a label: measured,
// modelled or assumed.

import { useEffect, useId, useMemo, useState } from "react";
import type { Basis, FoodDistrict } from "@/lib/food/types";
import { TRIGGER_LIMITS, type TriggerRange, type TriggerSeriesRow } from "@/lib/food/triggers";
import {
  COST_RATIO_LIMITS,
  DEFAULT_COST_RATIO,
  TUNING_BASIS,
  costWords,
  tuneTrigger,
  type PoolMember,
  type TuningCandidate,
  type TuningCounts,
} from "@/lib/food/triggerTuning";

const pct = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Number(Math.abs(x).toFixed(1))}%`;
const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300";

function Tag({ basis }: { basis: Basis }) {
  const c = basis === "measured" ? "border-emerald-400/40 text-emerald-300" : basis === "modelled" ? "border-sky-400/40 text-sky-300" : "border-amber-400/40 text-amber-300";
  return <span className={`ml-1 inline-block rounded-[3px] border px-1 py-[1px] align-middle text-[9px] font-normal uppercase tracking-wide ${c}`}>{basis}</span>;
}

function RangeInput(p: { id: string; label: string; basis: Basis; value: number; set: (v: number) => void; min: number; max: number; step: number; show: string; valueText: string; hint: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-[12px]">
        <label htmlFor={p.id}>
          {p.label}
          <Tag basis={p.basis} />
        </label>
        <span aria-hidden="true" className="mono text-[11px] text-white/70">{p.show}</span>
      </div>
      <input id={p.id} type="range" min={p.min} max={p.max} step={p.step} value={p.value} onChange={(e) => p.set(Number(e.target.value))} aria-valuetext={p.valueText} aria-describedby={`${p.id}-hint`} className={`w-full accent-sky-400 ${FOCUS}`} />
      <div id={`${p.id}-hint`} className="text-[10.5px] leading-snug text-white/50">{p.hint}</div>
    </div>
  );
}

function thresholdCell(c: TuningCandidate): string {
  if (c.thresholdPct !== null) return pct(c.thresholdPct);
  if (c.thresholdSpan) return c.thresholdSpan[0] === c.thresholdSpan[1] ? `${pct(c.thresholdSpan[0])} at every split` : `${pct(c.thresholdSpan[0])} to ${pct(c.thresholdSpan[1])}, chosen at each split`;
  return "none: a model";
}
const comparedWith = (c: TuningCandidate) => (c.useRange === null ? "forecast and both ends of its range" : c.useRange === "low" ? "low end of the range" : "likely forecast");
const aloneCell = (k: TuningCounts) => (k.cases === 0 ? "no forecast" : `${k.hits} of ${k.bad} caught, ${k.falseFires} false`);

export interface TriggerTuningProps {
  district: FoodDistrict;
  /** The district's past forecasts, as the trigger tab already loads them. Null while loading. */
  series: TriggerSeriesRow[] | null;
  /** The officer's rule as set now. */
  thresholdPct: number;
  useRange: TriggerRange;
  /** The officer's bad-year definition: a yield change (%) at or below this. */
  lossPct: number;
  /** Called with the recommended threshold when the officer accepts it. */
  onUse: (threshold: number) => void;
  /** Called when the officer changes the bad-year definition here. Without it the definition is kept inside this section. */
  onLossPct?: (lossPct: number) => void;
  /** Called before `onUse` when the officer accepts the threshold tuned on the other forecast figure. Without it that option is described but not offered as a button. */
  onUseRange?: (useRange: TriggerRange) => void;
}

export default function TriggerTuning({ district, series, thresholdPct, useRange, lossPct, onUse, onLossPct, onUseRange }: TriggerTuningProps) {
  const uid = useId();
  const [ownBadPct, setOwnBadPct] = useState(lossPct);
  const [costRatio, setCostRatio] = useState<number>(DEFAULT_COST_RATIO);
  const [pool, setPool] = useState<{ lgd: number; members: PoolMember[] } | null>(null);
  const [poolError, setPoolError] = useState("");
  const [used, setUsed] = useState("");

  const badPct = onLossPct ? lossPct : ownBadPct;
  const setBadPct = (v: number) => (onLossPct ? onLossPct(v) : setOwnBadPct(v));
  useEffect(() => {
    if (!onLossPct) setOwnBadPct(lossPct);
  }, [lossPct, onLossPct]);

  const members = pool && pool.lgd === district.lgd ? pool.members : undefined;
  const result = useMemo(
    () =>
      series
        ? tuneTrigger({ target: { lgd: district.lgd, name: district.name, state: district.state, series }, pool: members, badPct, costRatio, current: { thresholdPct, useRange } })
        : null,
    [district.lgd, district.name, district.state, series, members, badPct, costRatio, thresholdPct, useRange]
  );

  // The state's other districts are loaded only when this district alone has too few bad years.
  const needsPool = !!result?.needsPool;
  useEffect(() => {
    if (!needsPool) return;
    let live = true;
    setPoolError("");
    fetch(`/api/food/backtest/state?lgd=${district.lgd}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("The state's past forecasts could not be loaded."))))
      .then((d) => {
        if (live) setPool({ lgd: district.lgd, members: Array.isArray(d?.districts) ? d.districts : [] });
      })
      .catch((e) => {
        if (live) setPoolError(e instanceof Error ? e.message : "The state's past forecasts could not be loaded.");
      });
    return () => {
      live = false;
    };
  }, [needsPool, district.lgd]);

  useEffect(() => setUsed(""), [district.lgd, badPct, costRatio, useRange]);

  const rec = result?.recommended ?? null;
  const other = result?.otherRange ?? null;
  const pooled = result?.scope === "state_pool";
  const record = result ? result.poolRecord ?? result.districtRecord : null;
  const loadingPool = needsPool && !poolError;
  const alreadySet = rec !== null && rec.thresholdPct === thresholdPct;
  const otherBetter = result?.rangeVerdict?.otherIs === "better";
  const rangeName = (r: TriggerRange) => (r === "low" ? "the low end of the range" : "the likely forecast");

  const use = () => {
    if (!rec) return;
    onUse(rec.thresholdPct);
    setUsed(`Threshold set to ${pct(rec.thresholdPct)} on ${rangeName(rec.useRange)}.`);
  };
  const useOther = () => {
    if (!other || !onUseRange) return;
    onUseRange(other.useRange);
    onUse(other.thresholdPct);
    setUsed(`Rule set to ${rangeName(other.useRange)} at or below ${pct(other.thresholdPct)}.`);
  };

  return (
    <section aria-labelledby={`${uid}-title`} className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3 text-white">
      <h2 id={`${uid}-title`} className="text-[12.5px] font-semibold">Recommend a threshold from the record <Tag basis="modelled" /></h2>
      <p className="mt-1 text-[11.5px] leading-snug text-white/60">
        Say what counts as a bad year and how much worse a missed one is than a false fire. The threshold is then chosen on earlier years and tested on later years it did not see.
      </p>

      <div className="mt-2 grid gap-x-5 gap-y-2 md:grid-cols-2">
        <RangeInput
          id={`${uid}-bad`}
          label="A bad year is a yield change at or below"
          basis={TUNING_BASIS.badPct}
          value={badPct}
          set={setBadPct}
          min={TRIGGER_LIMITS.lossMin}
          max={TRIGGER_LIMITS.lossMax}
          step={1}
          show={pct(badPct)}
          valueText={`${badPct} percent against trend`}
          hint={onLossPct ? "The same definition as “a real loss” in the rule above." : "The outcome the rule is meant to catch."}
        />
        <RangeInput
          id={`${uid}-ratio`}
          label="One missed bad year is as costly as this many false fires"
          basis={TUNING_BASIS.costRatio}
          value={costRatio}
          set={setCostRatio}
          min={COST_RATIO_LIMITS.min}
          max={COST_RATIO_LIMITS.max}
          step={COST_RATIO_LIMITS.step}
          show={`${costWords(costRatio)} to 1`}
          valueText={`${costWords(costRatio)} false fires for one missed bad year`}
          hint="Your judgement, not a measured cost. A higher number moves the threshold towards paying more often."
        />
      </div>

      {!series && <div className="mt-2 text-[12px] text-white/55">Loading this district's past forecasts…</div>}

      <div role="status" aria-live="polite" className="mt-3">
        {result && loadingPool && <div className="text-[12px] text-white/60">{result.headline} Loading the other districts of {district.state}…</div>}
        {result && poolError && <div className="rounded-[4px] border border-amber-400/30 bg-amber-400/5 p-2.5 text-[12px] leading-snug text-amber-100/90">{result.headline} {poolError}</div>}

        {result && !loadingPool && !poolError && result.status === "not_enough" && (
          <div className="rounded-[4px] border border-amber-400/30 bg-amber-400/5 p-2.5 text-[12px] leading-snug text-amber-100/90">
            <div className="font-semibold">Not enough bad years to recommend a threshold</div>
            <ul className="mt-1 space-y-1">
              {result.sentences.map((line, i) => <li key={i}>{line}</li>)}
            </ul>
          </div>
        )}

        {result && result.status === "recommended" && rec && result.heldOut && (
          <div className="rounded-[4px] border border-sky-400/30 bg-sky-400/[0.05] p-2.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div>
                <div className="text-[10.5px] leading-snug text-white/55">
                  Recommended: pay when {rangeName(rec.useRange)} is at or below
                  <Tag basis={TUNING_BASIS.threshold} />
                </div>
                <div className="mt-1 text-[22px] font-semibold leading-none">{pct(rec.thresholdPct)}</div>
              </div>
              <button type="button" onClick={use} disabled={alreadySet} className={`rounded-[4px] border border-emerald-400/50 bg-emerald-400/10 px-2.5 py-1 text-[12px] hover:bg-emerald-400/20 disabled:opacity-50 ${FOCUS}`}>
                {alreadySet ? "This is your threshold now" : "Use this threshold"}
              </button>
              {otherBetter && other && onUseRange && (
                <button type="button" onClick={useOther} className={`rounded-[4px] border border-white/20 px-2.5 py-1 text-[12px] text-white/80 hover:text-white ${FOCUS}`}>
                  Switch to {rangeName(other.useRange)} at {pct(other.thresholdPct)}
                </button>
              )}
            </div>
            <p className="mt-2 text-[12.5px] leading-relaxed text-white/85">{result.headline}</p>
            <p className="mt-1 text-[11px] leading-snug text-white/55">
              {pooled && record
                ? `Learned from ${record.districts} districts of ${district.state} pooled, because ${district.name} alone has ${result.districtRecord.bad} bad ${result.districtRecord.bad === 1 ? "year" : "years"} with a forecast (minimum ${result.minimums.minBadYears}).`
                : `Learned from ${district.name} alone: ${result.districtRecord.bad} bad years in ${result.districtRecord.years} forecast years (minimum ${result.minimums.minBadYears}).`}
              <Tag basis={TUNING_BASIS.badYears} />
            </p>
          </div>
        )}
        {used && <div className="mt-1 text-[11.5px] text-emerald-200/90">{used}</div>}
      </div>

      {result && result.status === "recommended" && result.heldOut && (
        <>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[520px] border-collapse text-left text-[11.5px]">
              <caption className="pb-1 text-left text-[11px] leading-snug text-white/60">
                Held-out years only, {result.heldOut.from}–{result.heldOut.to}: {result.heldOut.cases} {pooled ? "district-years" : "years"}, of which {result.heldOut.bad} bad
                <Tag basis={TUNING_BASIS.badYears} />. Hits, misses and false fires
                <Tag basis={TUNING_BASIS.heldOutCounts} />. Cost = false fires + {costWords(result.costRatio)} × misses
                <Tag basis={TUNING_BASIS.costRatio} />.
              </caption>
              <thead>
                <tr className="border-b border-white/15 text-white/60">
                  <th scope="col" className="py-1 pr-2 font-medium">Rule</th>
                  <th scope="col" className="py-1 pr-2 font-medium">Threshold</th>
                  <th scope="col" className="py-1 pr-2 text-right font-medium">Bad years caught</th>
                  <th scope="col" className="py-1 pr-2 text-right font-medium">Missed</th>
                  <th scope="col" className="py-1 pr-2 text-right font-medium">False fires</th>
                  <th scope="col" className="py-1 pr-2 text-right font-medium">Cost</th>
                  {pooled && <th scope="col" className="py-1 font-medium">{district.name} alone</th>}
                </tr>
              </thead>
              <tbody>
                {result.candidates.map((c) => (
                  <tr key={c.id} className={`border-b border-white/5 align-top ${c.id === "recommended" ? "bg-sky-400/[0.06]" : ""}`}>
                    <th scope="row" className="py-1 pr-2 font-normal text-white/85">
                      {c.label}
                      <div className="text-[10px] text-white/45">compares the {comparedWith(c)}</div>
                    </th>
                    <td className="py-1 pr-2 text-white/80">{thresholdCell(c)}</td>
                    <td className="mono py-1 pr-2 text-right">{c.heldOut.hits} of {c.heldOut.bad}</td>
                    <td className="mono py-1 pr-2 text-right">{c.heldOut.misses}</td>
                    <td className="mono py-1 pr-2 text-right">{c.heldOut.falseFires}</td>
                    <td className="mono py-1 pr-2 text-right">{costWords(c.heldOut.cost)}</td>
                    {pooled && <td className="py-1 text-white/70">{aloneCell(c.district)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="mt-2 space-y-1 text-[12px] leading-relaxed text-white/80">
            {result.sentences.filter((line) => line !== result.headline).map((line, i) => <li key={i}>{line}</li>)}
          </ul>

          <details className="mt-2 text-[11px] leading-snug text-white/55">
            <summary className={`cursor-pointer text-white/65 ${FOCUS}`}>How the threshold was chosen and tested</summary>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {result.notes.map((n, i) => <li key={i}>{n}</li>)}
            </ul>
            <table className="mt-2 border-collapse text-left">
              <caption className="pb-1 text-left text-white/60">The threshold chosen at each split <Tag basis={TUNING_BASIS.threshold} /></caption>
              <thead>
                <tr className="border-b border-white/15">
                  <th scope="col" className="pr-3 font-medium">Chosen on</th>
                  <th scope="col" className="pr-3 font-medium">Bad {pooled ? "district-years" : "years"} in those</th>
                  <th scope="col" className="pr-3 font-medium">Threshold</th>
                  <th scope="col" className="font-medium">Tested on</th>
                </tr>
              </thead>
              <tbody>
                {result.splits.map((sp) => (
                  <tr key={sp.testYear}>
                    <td className="pr-3">{sp.trainFrom}–{sp.trainTo}</td>
                    <td className="mono pr-3">{sp.trainBad} of {sp.trainCases}</td>
                    <td className="mono pr-3">{pct(sp.chosenPct)}</td>
                    <th scope="row" className="font-normal">{sp.testYear}</th>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
