"use client";

// HELIOS Food: the calibrated range around one district's yield forecast.
// Shows the range at a chosen level, and how often ranges built this way held the real harvest in
// back-testing on later years. Every figure carries a label: measured, modelled or assumed.

import { useState } from "react";
import type { Basis, FoodDistrict, Range } from "@/lib/food/types";
import {
  YIELD_RANGE,
  coverageStatement,
  droughtCoverageStatement,
  levelWords,
  stateCoverageStatement,
  yieldRange,
  yieldRangeLevels,
} from "@/lib/food/yieldRange";

const nf = (x: number, d = 0) => (Number.isFinite(x) ? x.toLocaleString("en-IN", { maximumFractionDigits: d }) : "n/a");
const pct = (x: number, d = 1) => `${x > 0 ? "+" : ""}${x.toFixed(d)}%`;

function Tag({ basis }: { basis: Basis }) {
  const c = basis === "measured" ? "border-emerald-400/40 text-emerald-300" : basis === "modelled" ? "border-sky-400/40 text-sky-300" : "border-amber-400/40 text-amber-300";
  return <span className={`ml-1 inline-block rounded-[3px] border px-1 py-[1px] align-middle text-[9px] uppercase tracking-wide ${c}`}>{basis}</span>;
}

export interface YieldRangeProps {
  district: Pick<FoodDistrict, "lgd" | "name" | "state" | "prodT">;
  /** The district's forecast for the season being tested (district.shock[scenario]); null when there is none. */
  forecast: Range | null | undefined;
  /** Name of the season being tested, for example "El Niño (drier)". */
  scenarioLabel?: string;
  /** Level shown first. Defaults to 0.8. */
  defaultLevel?: number;
}

/** Levels offered as buttons; the artefact may hold others. */
const OFFERED = [0.8, 0.9];

export default function YieldRange({ district, forecast, scenarioLabel, defaultLevel = 0.8 }: YieldRangeProps) {
  const levels = yieldRangeLevels().filter((l) => OFFERED.includes(l));
  const [level, setLevel] = useState(levels.includes(defaultLevel) ? defaultLevel : levels[0]);
  const r = yieldRange({ lgd: district.lgd, state: district.state, likelyPct: forecast?.p50, p10: forecast?.p10, p90: forecast?.p90, prodT: district.prodT, level });
  const heading = <h2 className="text-[12.5px] font-semibold">Harvest range and its track record <Tag basis="modelled" /></h2>;

  if (r.ok === false) {
    return (
      <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
        {heading}
        <p className="mt-1 text-[12px] leading-relaxed text-white/70" role="status">No range shown. {r.message}</p>
      </section>
    );
  }

  const overall = coverageStatement(level);
  const inState = stateCoverageStatement(district.state, level);
  const inDrought = droughtCoverageStatement(level);
  const words = levelWords(level);
  const season = scenarioLabel ? ` if the season is: ${scenarioLabel}` : "";
  const summary =
    `${district.name}${season}. Likely harvest change ${pct(r.likelyPct)} against trend; ${words} range ${pct(r.lowPct)} to ${pct(r.highPct)}` +
    (r.tonnes ? `, about ${nf(r.tonnes.low)} to ${nf(r.tonnes.high)} tonnes of grain (likely ${nf(r.tonnes.likely)})` : "") + ".";

  // One axis for every level, so the bar visibly widens when the level goes up.
  const widest = yieldRange({ lgd: district.lgd, state: district.state, likelyPct: forecast?.p50, p10: forecast?.p10, p90: forecast?.p90, level: levels[levels.length - 1] });
  const axisLo = Math.min(-20, widest.ok ? widest.lowPct : r.lowPct), axisHi = Math.max(20, widest.ok ? widest.highPct : r.highPct);
  const x = (v: number) => 30 + ((v - axisLo) / (axisHi - axisLo)) * 380;

  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {heading}
        <div className="flex gap-1 text-[11px]" role="group" aria-label="How sure the range should be">
          {levels.map((l) => (
            <button type="button" key={l} onClick={() => setLevel(l)} aria-pressed={level === l} className={`rounded-[4px] border px-1.5 py-0.5 ${level === l ? "border-white/50" : "border-white/15 text-white/60 hover:text-white"}`}>{levelWords(l)}</button>
          ))}
        </div>
      </div>

      <svg viewBox="0 0 440 46" className="mt-2 block w-full" role="img" aria-label={`Bar showing the range. ${summary}`}>
        <line x1={x(axisLo)} x2={x(axisHi)} y1="18" y2="18" stroke="#ffffff25" />
        <line x1={x(0)} x2={x(0)} y1="6" y2="30" stroke="#ffffff50" strokeDasharray="3 3" />
        <text x={x(0)} y="42" textAnchor="middle" fontSize="8" fill="#ffffff80">trend</text>
        <rect x={x(r.lowPct)} y="12" width={Math.max(1, x(r.highPct) - x(r.lowPct))} height="12" fill="#7dd3fc" opacity="0.35" />
        <rect x={x(r.likelyPct) - 1} y="9" width="2" height="18" fill="#7dd3fc" />
        <text x={x(r.lowPct)} y="42" textAnchor="middle" fontSize="8" fill="#ffffffa0">{pct(r.lowPct, 0)}</text>
        <text x={x(r.highPct)} y="42" textAnchor="middle" fontSize="8" fill="#ffffffa0">{pct(r.highPct, 0)}</text>
      </svg>

      <p className="mt-1 text-[12.5px] leading-relaxed text-white/85">{summary}</p>
      {r.floored && <p className="mt-1 text-[11px] leading-relaxed text-white/55">The low end stops at −100%: a harvest cannot fall by more than all of it.</p>}
      {r.scaleSource === "pooled" && <p className="mt-1 text-[11px] leading-relaxed text-white/55">This district has no yield history of its own in the calibration, so the width is the all-district figure.</p>}

      <ul className="mt-2 space-y-1 text-[11.5px] leading-relaxed text-white/75">
        {overall && <li>{overall.text}<Tag basis={overall.basis} /></li>}
        {inState && <li>{inState.text}<Tag basis={inState.basis} /></li>}
        {inDrought && <li>{inDrought.text}<Tag basis={inDrought.basis} /></li>}
        <li>
          The width comes from {r.scaleSource === "district" ? `how much ${district.name}'s harvest has swung around its trend before` : "past forecast errors"}, scaled so that the aim was met on {YIELD_RANGE.calibrationYears[0]} to {YIELD_RANGE.calibrationYears[1]}.
          <Tag basis="modelled" />
        </li>
        <li>
          Those tests used each season&apos;s weather as it turned out. {scenarioLabel ? `Here the season (${scenarioLabel}) is a scenario you chose, not a forecast` : "Before a season the weather is a scenario, not a forecast"}, so the range answers &quot;if the season turns out like this&quot;.
          <Tag basis="assumed" />
        </li>
      </ul>
      {!overall && <p className="mt-1 text-[11px] text-white/55" role="status">No back-test count is available for this level.</p>}
      <div className="mt-1 text-[10.5px] text-white/45">Calibrated {YIELD_RANGE.builtAt} on {nf(YIELD_RANGE.calibrationRows)} past forecasts.</div>
    </section>
  );
}
