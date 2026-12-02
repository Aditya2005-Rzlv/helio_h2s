"use client";

// HELIOS Food: how one district's forecast changes when a mid-season greenness reading is added.
// The reading is entered by hand; nothing is fetched. The panel shows the forecast and range before
// and after, and what the back-test measured about whether the reading helps. Every figure carries a
// label: measured, modelled or assumed.

import { useId, useState } from "react";
import type { Basis, FoodDistrict, Range } from "@/lib/food/types";
import { SEASON_UPDATE, gainStatement, rangeStatement, seasonUpdate, seasonUpdateLevels, seasonUpdateMonths } from "@/lib/food/seasonUpdate";
import { levelWords } from "@/lib/food/yieldRange";

const nf = (x: number, d = 0) => (Number.isFinite(x) ? x.toLocaleString("en-IN", { maximumFractionDigits: d }) : "n/a");
const pct = (x: number, d = 1) => `${x > 0 ? "+" : ""}${x.toFixed(d)}%`;
const signed = (x: number, d = 1) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(d)}`;

function Tag({ basis }: { basis: Basis }) {
  const c = basis === "measured" ? "border-emerald-400/40 text-emerald-300" : basis === "modelled" ? "border-sky-400/40 text-sky-300" : "border-amber-400/40 text-amber-300";
  return <span className={`ml-1 inline-block rounded-[3px] border px-1 py-[1px] align-middle text-[9px] uppercase tracking-wide ${c}`}>{basis}</span>;
}

export interface SeasonUpdateProps {
  district: Pick<FoodDistrict, "lgd" | "name" | "state" | "prodT">;
  /** The district's forecast for the season being tested (district.shock[scenario]); null when there is none. */
  forecast: Range | null | undefined;
  /** Name of the season being tested, for example "El Niño (drier)". */
  scenarioLabel?: string;
  /** Level shown first. Defaults to 0.8. */
  defaultLevel?: number;
}

export default function SeasonUpdate({ district, forecast, scenarioLabel, defaultLevel = 0.8 }: SeasonUpdateProps) {
  const months = seasonUpdateMonths();
  const [month, setMonth] = useState(months[0]?.month ?? 1);
  const levels = seasonUpdateLevels(month);
  const [level, setLevel] = useState(defaultLevel);
  const [anomaly, setAnomaly] = useState(0);
  const sliderId = useId();
  const helpId = useId();
  const clip = SEASON_UPDATE.signal.clipPct;
  const activeLevel = levels.includes(level) ? level : levels[0];
  const r = seasonUpdate({ lgd: district.lgd, baselinePct: forecast?.p50, month, anomalyPct: anomaly, level: activeLevel, prodT: district.prodT });
  const heading = <h2 className="text-[12.5px] font-semibold">Does satellite greenness tighten the forecast mid-season? <Tag basis="modelled" /></h2>;

  if (r.ok === false) {
    return (
      <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
        {heading}
        <p className="mt-1 text-[12px] leading-relaxed text-white/70" role="status">No update shown. {r.message}</p>
      </section>
    );
  }

  const gain = gainStatement(month);
  const range = rangeStatement(month, activeLevel);
  const words = levelWords(activeLevel);
  const greener = anomaly === 0 ? "as green as usual" : `${Math.abs(anomaly)}% ${anomaly > 0 ? "greener" : "less green"} than usual`;
  const moved = Math.abs(r.correctionPp) < 0.05 ? "leaves the forecast where it was" : `moves the forecast by ${signed(r.correctionPp)} points`;
  const summary =
    `${district.name}, end of ${r.monthName}, ${greener}. Before: likely harvest change ${pct(r.baselinePct)} against trend, ${words} range ${pct(r.before.lowPct)} to ${pct(r.before.highPct)}. ` +
    `After: ${pct(r.updatedPct)}, range ${pct(r.after.lowPct)} to ${pct(r.after.highPct)}` +
    (r.updatedT !== null ? `, about ${nf(r.updatedT)} tonnes of grain` : "") + `. The reading ${moved}.`;

  const axisLo = Math.min(-20, r.before.lowPct, r.after.lowPct), axisHi = Math.max(20, r.before.highPct, r.after.highPct);
  const x = (v: number) => 62 + ((v - axisLo) / (axisHi - axisLo)) * 350;
  const bar = (y: number, lo: number, hi: number, mid: number, colour: string, label: string) => (
    <g>
      <text x="4" y={y + 9} fontSize="8" fill="#ffffffa0">{label}</text>
      <rect x={x(lo)} y={y} width={Math.max(1, x(hi) - x(lo))} height="10" fill={colour} opacity="0.35" />
      <rect x={x(mid) - 1} y={y - 3} width="2" height="16" fill={colour} />
    </g>
  );

  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {heading}
        <div className="flex flex-wrap gap-2 text-[11px]">
          <div className="flex gap-1" role="group" aria-label="How far into the kharif season">
            {months.map((m) => (
              <button type="button" key={m.month} onClick={() => setMonth(m.month)} aria-pressed={month === m.month} className={`rounded-[4px] border px-1.5 py-0.5 ${month === m.month ? "border-white/50" : "border-white/15 text-white/60 hover:text-white"}`}>
                Month {m.month} <span className="text-white/50">(end of {m.name})</span>
              </button>
            ))}
          </div>
          <div className="flex gap-1" role="group" aria-label="How sure the range should be">
            {levels.map((l) => (
              <button type="button" key={l} onClick={() => setLevel(l)} aria-pressed={activeLevel === l} className={`rounded-[4px] border px-1.5 py-0.5 ${activeLevel === l ? "border-white/50" : "border-white/15 text-white/60 hover:text-white"}`}>{levelWords(l)}</button>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-2">
        <label htmlFor={sliderId} className="block text-[11.5px] text-white/80">
          Greenness so far this season, against {district.name}&apos;s usual: <span className="font-semibold">{signed(anomaly, 0)}%</span>
          <Tag basis="assumed" />
        </label>
        <input
          id={sliderId} type="range" min={-clip} max={clip} step={1} value={anomaly} onChange={(e) => setAnomaly(Number(e.target.value))}
          aria-describedby={helpId} aria-valuetext={greener} className="mt-1 block w-full"
        />
        <p id={helpId} className="mt-1 text-[11px] leading-relaxed text-white/55">
          Enter this season&apos;s greenness anomaly; HELIOS does not fetch it live. It is the satellite greenness index (NDVI) averaged over the season&apos;s months so far,
          as a percentage above or below the district&apos;s average for the same months in earlier years. Zero means a normal season so far.
        </p>
      </div>

      <svg viewBox="0 0 440 58" className="mt-2 block w-full" role="img" aria-label={`Two bars: the range before and after the reading. ${summary}`}>
        <line x1={x(0)} x2={x(0)} y1="2" y2="44" stroke="#ffffff50" strokeDasharray="3 3" />
        <text x={x(0)} y="55" textAnchor="middle" fontSize="8" fill="#ffffff80">trend</text>
        {bar(6, r.before.lowPct, r.before.highPct, r.baselinePct, "#94a3b8", "Before")}
        {bar(28, r.after.lowPct, r.after.highPct, r.updatedPct, "#7dd3fc", "After")}
        <text x={x(r.after.lowPct)} y="55" textAnchor="middle" fontSize="8" fill="#ffffffa0">{pct(r.after.lowPct, 0)}</text>
        <text x={x(r.after.highPct)} y="55" textAnchor="middle" fontSize="8" fill="#ffffffa0">{pct(r.after.highPct, 0)}</text>
      </svg>

      <table className="mt-1 w-full text-left text-[11.5px] text-white/85">
        <caption className="sr-only">Forecast and range before and after the greenness reading</caption>
        <thead className="text-white/55">
          <tr><th scope="col" className="font-normal" /><th scope="col" className="font-normal">Likely change</th><th scope="col" className="font-normal">{words} range</th><th scope="col" className="font-normal">Width</th></tr>
        </thead>
        <tbody>
          <tr><th scope="row" className="font-normal text-white/60">Before</th><td>{pct(r.baselinePct)}</td><td>{pct(r.before.lowPct)} to {pct(r.before.highPct)}</td><td>{(r.before.highPct - r.before.lowPct).toFixed(1)} points</td></tr>
          <tr><th scope="row" className="font-normal text-white/60">After</th><td>{pct(r.updatedPct)}</td><td>{pct(r.after.lowPct)} to {pct(r.after.highPct)}</td><td>{(r.after.highPct - r.after.lowPct).toFixed(1)} points</td></tr>
        </tbody>
      </table>

      <p className="mt-2 text-[12.5px] leading-relaxed text-white/85" aria-live="polite">
        The reading {moved}{r.updatedT !== null ? `, to about ${nf(r.updatedT)} tonnes of grain` : ""}.
        <Tag basis="modelled" />
      </p>
      {r.clipped && <p className="mt-1 text-[11px] leading-relaxed text-white/55">Readings beyond ±{clip}% are treated as ±{clip}%: the correction was not fitted further out.</p>}

      <ul className="mt-2 space-y-1 text-[11.5px] leading-relaxed text-white/75">
        {gain && <li>{gain.text}<Tag basis={gain.basis} /></li>}
        {range && <li>{range.text}<Tag basis={range.basis} /></li>}
        <li>
          Those tests gave the forecast the whole season&apos;s rain as it turned out, so they show what greenness adds on top of rain already known.
          {scenarioLabel ? ` Here the season (${scenarioLabel}) is a scenario you chose` : " Before a season the weather is a scenario"}; how much a reading helps then was not measured.
          <Tag basis="assumed" />
        </li>
        <li>
          Greenness is read from a box around the district centre, forest and towns included, and the harvest figure covers the winter crop too, which a {SEASON_UPDATE.months[String(month)]?.name ?? "kharif"} reading cannot see.
          <Tag basis="assumed" />
        </li>
      </ul>
      {!gain && <p className="mt-1 text-[11px] text-white/55" role="status">No back-test result is available for this month.</p>}
      <div className="mt-1 text-[10.5px] text-white/45">
        Fitted {SEASON_UPDATE.builtAt} on {nf(SEASON_UPDATE.months[String(month)]?.fitRows ?? 0)} past forecasts. Greenness: {SEASON_UPDATE.signal.product}. Both ranges here are calibrated on {SEASON_UPDATE.correctedYears[0]} to {SEASON_UPDATE.correctedYears[1]}, so the &quot;before&quot; width can differ slightly from the range shown elsewhere.
      </div>
    </section>
  );
}
