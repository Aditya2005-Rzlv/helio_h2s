"use client";

// The Result step's centrepiece: the three headline numbers, the likely range of carbon
// avoided, and the year-by-year graph of the district's transport CO₂ with and without the
// plan. The graph follows the map's year; pressing a year moves the map there, and Play
// runs the decade on the map and the graph together.

import { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import type { ScenarioResult } from "@/lib/compass/flow/scenario";
import { formatMoney, type CurrencyCode } from "@/lib/compass/finance/currency";
import { formatHeatChange } from "@/lib/compass/format";
import VerdictBadge from "@/components/flow/VerdictBadge";

const BASE = "#38bdf8";
const PLAN = "#f5b83d";
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

export default function ImpactHero({
  result,
  year,
  onYear,
  playing,
  onPlaying,
  currency,
}: {
  result: ScenarioResult;
  year: number;
  onYear: (y: number) => void;
  playing: boolean;
  onPlaying: (p: boolean) => void;
  currency: CurrencyCode;
}) {
  const s = result.summary;
  const heatWorse = s.heatExposureReducedPct < 0;
  return (
    <section className="v2-cq" aria-label="Result">
      <div data-tour="kpis" className="v2-kpis">
        <Kpi label="CO₂ avoided over 10 years" value={fmt(s.cumulativeCO2AvoidedTonnes)} unit="t" tone="signal" />
        <Kpi label="Cost per tonne" value={s.costPerTonneUsd !== null ? formatMoney(s.costPerTonneUsd, currency) : "—"} sub={`Build cost ${formatMoney(s.capexUsd, currency)}`} />
        <Kpi label="Heat exposure" value={formatHeatChange(s.heatExposureReducedPct, 0)} sub={heatWorse ? "Worse: the plan adds heat" : `${fmt(s.tripsShiftedPerDay)} trips a day change mode`} tone={heatWorse ? "warn" : "default"} />
      </div>
      <Range low={s.cumulativeCO2AvoidedLow} mid={s.cumulativeCO2AvoidedTonnes} high={s.cumulativeCO2AvoidedHigh} />
      <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-line bg-white/[0.02] px-3.5 py-2.5">
        <span className="text-[12.5px] text-white/55">Carbon value of this plan</span>
        <VerdictBadge costPerTonneUsd={s.costPerTonneUsd} />
      </div>
      <Graph result={result} year={year} onYear={onYear} playing={playing} onPlaying={onPlaying} />
    </section>
  );
}

function Kpi({ label, value, unit, sub, tone = "default" }: { label: string; value: string; unit?: string; sub?: string; tone?: "default" | "signal" | "warn" }) {
  const color = tone === "signal" ? "text-signal-300" : tone === "warn" ? "text-warn-300" : "text-white";
  return (
    <div className="v2-kpi">
      <div className="text-[11.5px] leading-snug text-white/50">{label}</div>
      <div className={`v2-kpi-value mono ${color}`}>
        {value}
        {unit && <span className="ml-1 text-[13px] text-white/45">{unit}</span>}
      </div>
      {sub && <div className="text-[11.5px] leading-snug text-white/45">{sub}</div>}
    </div>
  );
}

/** Where the carbon avoided is likely to land: the low and high runs, with the central figure marked. */
function Range({ low, mid, high }: { low: number; mid: number; high: number }) {
  const lo = Math.min(0, low);
  const hi = Math.max(high, mid, 1);
  const pos = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  return (
    <div className="mt-3 rounded-xl border border-line bg-white/[0.02] px-3.5 pb-3 pt-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="text-[12.5px] text-white/55">Likely range of CO₂ avoided</span>
        <span className="mono text-[12.5px] text-white/85">{fmt(low)} – {fmt(high)} t</span>
      </div>
      <div className="relative mt-3 h-2 rounded-full bg-white/[0.07]" aria-hidden>
        <span className="absolute inset-y-0 rounded-full bg-signal-300/35" style={{ left: pos(low), width: `calc(${pos(high)} - ${pos(low)})` }} />
        <span className="absolute top-1/2 h-4 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-signal-300 shadow-[0_0_10px_rgba(94,234,212,0.7)]" style={{ left: pos(mid) }} />
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] text-white/40">
        <span>Low run</span>
        <span>Central {fmt(mid)} t</span>
        <span>High run</span>
      </div>
    </div>
  );
}

/** District transport CO₂ a year, with and without the plan. The gap between the lines is what the plan avoids. */
function Graph({ result, year, onYear, playing, onPlaying }: { result: ScenarioResult; year: number; onYear: (y: number) => void; playing: boolean; onPlaying: (p: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(400);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = Math.round(Math.min(340, Math.max(210, w * 0.52)));
  const PAD = { l: 52, r: 14, t: 16, b: 28 };
  const g = useMemo(() => {
    const years = result.timeline.map((t) => t.year);
    const plan = result.timeline.map((t) => t.transportCO2Tonnes);
    const base = result.baselineTimeline.map((t) => t.transportCO2Tonnes);
    const all = [...plan, ...base];
    const lo0 = Math.min(...all), hi0 = Math.max(...all);
    const span = Math.max(hi0 - lo0, 1);
    const yLo = lo0 - span * 0.12, yHi = hi0 + span * 0.12;
    const x = (i: number) => PAD.l + (i / Math.max(years.length - 1, 1)) * (w - PAD.l - PAD.r);
    const y = (v: number) => PAD.t + (1 - (v - yLo) / (yHi - yLo)) * (H - PAD.t - PAD.b);
    const line = (vals: number[]) => vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    const gap = `${line(base)}${plan.map((v, i) => `L${x(plan.length - 1 - i).toFixed(1)},${y(plan[plan.length - 1 - i]).toFixed(1)}`).join("")}Z`;
    const ticks = [0, 0.5, 1].map((f) => yLo + (yHi - yLo) * f);
    return { years, plan, base, x, y, line, gap, ticks };
  }, [result, w, H]); // eslint-disable-line react-hooks/exhaustive-deps
  const n = g.years.length;
  const cur = Math.max(0, Math.min(n - 1, g.years.indexOf(year) >= 0 ? g.years.indexOf(year) : year - g.years[0]));
  const idx = hover ?? cur;
  const at = (clientX: number, el: SVGSVGElement) => {
    const r = el.getBoundingClientRect();
    const i = Math.round(((clientX - r.left - PAD.l) / (r.width - PAD.l - PAD.r)) * (n - 1));
    return i >= 0 && i < n ? i : null;
  };
  const saved = g.base[idx] - g.plan[idx];
  const labelEvery = w < 380 ? 3 : w < 520 ? 2 : 1;

  return (
    <div className="mt-5" data-tour="timeline">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[14px] font-medium leading-tight text-white">Year by year</div>
          <div className="mt-0.5 text-[12px] leading-snug text-white/50">District transport CO₂, tonnes a year</div>
        </div>
        <button type="button" onClick={() => onPlaying(!playing)} className="v2-steps-nav shrink-0" aria-pressed={playing} title={playing ? "Pause the decade" : "Play the decade on the map"}>
          {playing ? <Pause size={13} aria-hidden /> : <Play size={13} aria-hidden />} {playing ? "Pause" : "Play"}
        </button>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-white/60">
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: BASE }} /> Without the plan</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: PLAN }} /> With the plan</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-4 rounded-sm bg-signal-300/25" /> Avoided</span>
      </div>
      <div ref={box} className="mt-2 rounded-xl border border-line bg-[#080b10] p-1">
        <svg
          width="100%"
          height={H}
          viewBox={`0 0 ${w} ${H}`}
          role="img"
          aria-label={`Transport CO₂ by year. In ${g.years[idx]}: ${fmt(g.base[idx])} t without the plan, ${fmt(g.plan[idx])} t with it.`}
          className="block cursor-crosshair select-none"
          onMouseMove={(e) => setHover(at(e.clientX, e.currentTarget))}
          onMouseLeave={() => setHover(null)}
          onClick={(e) => {
            const i = at(e.clientX, e.currentTarget);
            if (i !== null) onYear(g.years[i]);
          }}
        >
          <defs>
            <linearGradient id="v2-gap" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="#5eead4" stopOpacity="0.28" />
              <stop offset="1" stopColor="#5eead4" stopOpacity="0.06" />
            </linearGradient>
          </defs>
          {g.ticks.map((v, i) => (
            <g key={i}>
              <line x1={PAD.l} x2={w - PAD.r} y1={g.y(v)} y2={g.y(v)} stroke="rgba(255,255,255,0.07)" />
              <text x={PAD.l - 8} y={g.y(v) + 4} textAnchor="end" fontSize="11" fill="rgba(255,255,255,0.42)" className="mono">{fmt(v)}</text>
            </g>
          ))}
          {/* the decade up to the map's year is lit; the rest is still to come */}
          <rect x={PAD.l} y={PAD.t} width={Math.max(0, g.x(cur) - PAD.l)} height={H - PAD.t - PAD.b} fill="rgba(255,255,255,0.025)" />
          <path d={g.gap} fill="url(#v2-gap)" />
          <path d={g.line(g.base)} fill="none" stroke={BASE} strokeWidth={2.25} strokeLinejoin="round" />
          <path d={g.line(g.plan)} fill="none" stroke={PLAN} strokeWidth={2.75} strokeLinejoin="round" />
          {g.years.map((yr, i) =>
            i % labelEvery === 0 || i === n - 1 ? (
              <text key={yr} x={g.x(i)} y={H - 8} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} fontSize="11" fill={i === cur ? "#5eead4" : "rgba(255,255,255,0.42)"} className="mono">
                {yr}
              </text>
            ) : null,
          )}
          <line x1={g.x(idx)} x2={g.x(idx)} y1={PAD.t} y2={H - PAD.b} stroke={hover !== null ? "rgba(255,255,255,0.35)" : "#5eead4"} strokeDasharray={hover !== null ? "3 3" : undefined} strokeWidth={1.25} />
          <circle cx={g.x(idx)} cy={g.y(g.base[idx])} r={4.5} fill={BASE} stroke="#080b10" strokeWidth={2} />
          <circle cx={g.x(idx)} cy={g.y(g.plan[idx])} r={5} fill={PLAN} stroke="#080b10" strokeWidth={2} />
        </svg>
      </div>
      <div className="v2-readouts mt-2.5" aria-live="polite">
        <Readout label={String(g.years[idx])} value={hover !== null ? "Pointing" : "On the map"} />
        <Readout label="Without → with" value={`${fmt(g.base[idx])} → ${fmt(g.plan[idx])} t`} />
        <Readout label="Avoided that year" value={`${saved >= 0 ? "" : "+"}${fmt(Math.abs(saved))} t`} tone={saved >= 0 ? "text-signal-300" : "text-warn-300"} />
      </div>
      <p className="mt-2 text-[11.5px] leading-snug text-white/40">Press any year to move the map there.</p>
    </div>
  );
}

function Readout({ label, value, tone = "text-white/90" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="v2-readout">
      <div className="text-[11.5px] leading-tight text-white/45">{label}</div>
      <div className={`mono text-[13px] leading-tight ${tone}`}>{value}</div>
    </div>
  );
}
