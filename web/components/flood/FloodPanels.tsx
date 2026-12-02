"use client";

// The panels under the flood map: what-if table, how good the simulation is, assumptions and
// sources, and the live "now" panel. Every figure is read from the stored simulation files or the
// live feeds; nothing is worked out here beyond differences between two stored figures.

import { useMemo, useState, type ReactNode } from "react";
import type { LiveFlood } from "@/lib/flood/live";
import {
  MAIN_METRICS, MORE_METRICS, designRows, fmtNumber, fmtOffset, fmtStamp, gaugeErrorSummary, gaugeErrorWords, labelKinds, scenarioDeltas, skillComparison, skillVerdict, stampMs,
  type Contingency, type ExtentScored, type FloodGauges, type FloodMeta, type FloodScenarios, type FloodScores, type GaugeSeries, type LabelKind,
} from "./simShared";

const KIND_STYLE: Record<LabelKind, string> = {
  measured: "border-emerald-400/40 text-emerald-300",
  modelled: "border-sky-400/40 text-sky-300",
  assumed: "border-amber-400/40 text-amber-300",
  calibrated: "border-violet-400/40 text-violet-300",
  "not represented": "border-rose-400/40 text-rose-300",
};

/** A small tag saying where a figure comes from. The colour follows the first kind named in the text. */
export function KindTag({ label }: { label: string }) {
  const kind = labelKinds(label)[0];
  return <span className={`inline-block rounded-[3px] border px-1 py-[1px] align-middle text-[9px] uppercase leading-tight tracking-wide ${kind ? KIND_STYLE[kind] : "border-white/25 text-white/60"}`}>{label}</span>;
}

export function Card({ id, title, sub, children }: { id: string; title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3 md:p-4">
      <h2 id={`${id}-h`} className="text-[14px] font-semibold">{title}</h2>
      {sub && <p className="mt-1 max-w-4xl text-[11.5px] leading-snug text-white/60">{sub}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

const Missing = ({ children }: { children: ReactNode }) => <div role="status" className="rounded-[4px] border border-amber-400/30 bg-amber-400/5 p-2.5 text-[12px] leading-snug text-amber-100/90">{children}</div>;
const score = (x: number | null | undefined) => (typeof x === "number" ? x.toFixed(3) : "no cells");
const safeUrl = (u: unknown): string | null => (typeof u === "string" && /^https?:\/\//.test(u) ? u : null);

// ---- what-if table ---------------------------------------------------------------------------------

export function WhatIfTable({ scenarios, selected, onSelect }: { scenarios: FloodScenarios | null; selected: string | null; onSelect: (id: string) => void }) {
  if (!scenarios || scenarios.scenarios.length === 0) return <Missing>The what-if runs for this case have not been written, so there is nothing to compare.</Missing>;
  const base = scenarios.scenarios.find((s) => s.id === scenarios.baseline_key) ?? null;
  const shown = MAIN_METRICS.filter((m) => scenarios.scenarios.some((s) => typeof s.results?.[m.key] === "number"));
  const absent = MAIN_METRICS.filter((m) => !shown.includes(m));
  return (
    <div>
      <p className="mb-2 max-w-4xl text-[11.5px] leading-snug text-white/60">
        {scenarios.metrics_note} A minus sign means fewer or less than with no change; a plus sign means more. <KindTag label="modelled" /> All figures in this table are model output. People are rounded to the nearest hundred by the simulation.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-[11.5px]">
          <caption className="sr-only">One row per what-if run: flooded area, buildings, people and road length, each with the change from the run with no intervention.</caption>
          <thead className="text-white/45">
            <tr>
              <th scope="col" className="pb-1 text-left font-normal">What is changed</th>
              {shown.map((m) => (
                <th key={m.key} scope="col" className="pb-1 pl-3 text-right font-normal">{m.name}<span className="block text-[10px] text-white/35">change from no change</span></th>
              ))}
              <th scope="col" className="pb-1 pl-3 text-left font-normal">Map</th>
            </tr>
          </thead>
          <tbody>
            {scenarios.scenarios.map((row) => {
              const isBase = row.id === scenarios.baseline_key;
              const deltas = scenarioDeltas(row, base, shown);
              const more = scenarioDeltas(row, base, MORE_METRICS).filter((d) => d.value !== null);
              const design = designRows(row.design);
              return (
                <tr key={row.id} className="border-t border-white/5 align-top">
                  <th scope="row" className="max-w-[340px] py-2 pr-2 text-left font-normal">
                    <div className="text-[12px] text-white/90">{row.label}</div>
                    {isBase ? (
                      <div className="mt-1 text-[10.5px] text-white/45">Nothing is changed. Every other row is compared with this one.</div>
                    ) : (
                      <details className="mt-1 text-[10.5px] text-white/55">
                        <summary className="cursor-pointer text-white/55 hover:text-white">Design of this intervention <KindTag label="assumed" /></summary>
                        {design.length ? (
                          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
                            {design.map((d) => (
                              <div key={d.label} className="contents"><dt className="text-white/45">{d.label}</dt><dd className="mono text-white/75">{d.value}</dd></div>
                            ))}
                          </dl>
                        ) : (
                          <div className="mt-1">No design details were stored for this run.</div>
                        )}
                      </details>
                    )}
                    {more.length > 0 && (
                      <details className="mt-1 text-[10.5px] text-white/55">
                        <summary className="cursor-pointer hover:text-white">Deeper water and volume</summary>
                        <ul className="mt-1 space-y-0.5">
                          {more.map((d) => <li key={d.key}>{d.name}: <span className="mono text-white/75">{d.valueText}</span>{!isBase && <span className="mono text-white/50"> ({d.changeText})</span>}</li>)}
                        </ul>
                      </details>
                    )}
                    {typeof row.mass_balance_error_pct_of_input === "number" && <div className="mt-1 text-[10px] text-white/35">Water-balance error of this run: <span className="mono">{row.mass_balance_error_pct_of_input.toExponential(1)}%</span> of the water put in.</div>}
                  </th>
                  {deltas.map((d) => (
                    <td key={d.key} className="py-2 pl-3 text-right" title={d.words}>
                      <div className="mono text-[12.5px] text-white/90">{d.value === null ? <span className="text-white/40">not reported</span> : d.valueText}</div>
                      {!isBase && d.value !== null && (
                        <div className={`mono text-[11px] ${d.change === null || d.change === 0 ? "text-white/45" : d.change < 0 ? "text-emerald-300" : "text-rose-300"}`}>
                          {d.changeText}{d.changePct !== null && d.change !== 0 && <span className="text-white/45"> ({d.changePct > 0 ? "+" : "−"}{Math.abs(d.changePct).toFixed(1)}%)</span>}
                        </div>
                      )}
                      <span className="sr-only">{d.words}</span>
                    </td>
                  ))}
                  <td className="py-2 pl-3">
                    <button type="button" className="v2-btn !h-6" aria-pressed={selected === row.id} data-active={selected === row.id} onClick={() => onSelect(row.id)}>{selected === row.id ? "On the map" : "Show on map"}</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {absent.length > 0 && <p className="mt-2 text-[10.5px] leading-snug text-white/45">Not reported for this case: {absent.map((m) => m.name.toLowerCase()).join(", ")}. The input data for {absent.length === 1 ? "it" : "them"} could not be fetched, so no figure is shown.</p>}
      <p className="mt-2 text-[10.5px] leading-snug text-white/45">Flooded means water 0.3 m or deeper at the peak, outside permanent water. Buildings and people count as in water when the peak depth in their grid cell reaches 0.3 m; floor heights are not known. Roads count as cut on the same rule.</p>
    </div>
  );
}

// ---- how good is it --------------------------------------------------------------------------------

function SkillTable({ simulation, flatFill, caption }: { simulation: Contingency; flatFill: Contingency; caption: string }) {
  const rows = skillComparison(simulation, flatFill);
  return (
    <table className="w-full text-[11.5px]">
      <caption className="pb-1 text-left text-[11.5px] font-semibold text-white/80">{caption}</caption>
      <thead className="text-white/45">
        <tr>
          <th scope="col" className="text-left font-normal">Score</th>
          <th scope="col" className="pl-2 text-right font-normal">Simulation</th>
          <th scope="col" className="pl-2 text-right font-normal">Flat fill</th>
          <th scope="col" className="pl-3 text-left font-normal">Which is better</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.metric} className="border-t border-white/5 align-top">
            <th scope="row" className="py-1 text-left font-normal"><span className="text-white/90">{r.name}</span><span className="block max-w-[420px] text-[10.5px] leading-snug text-white/45">{r.meaning}</span></th>
            <td className={`mono pl-2 text-right ${r.better === "simulation" ? "text-emerald-300" : "text-white/85"}`}>{score(r.simulation)}</td>
            <td className={`mono pl-2 text-right ${r.better === "flat fill" ? "text-emerald-300" : "text-white/85"}`}>{score(r.flatFill)}</td>
            <td className="pl-3 text-white/75">{r.words}</td>
          </tr>
        ))}
        <tr className="border-t border-white/5 text-white/55">
          <th scope="row" className="py-1 text-left font-normal">Cells counted (hits / misses / false alarms)</th>
          <td className="mono pl-2 text-right">{fmtNumber(simulation.hits)} / {fmtNumber(simulation.misses)} / {fmtNumber(simulation.false_alarms)}</td>
          <td className="mono pl-2 text-right">{fmtNumber(flatFill.hits)} / {fmtNumber(flatFill.misses)} / {fmtNumber(flatFill.false_alarms)}</td>
          <td />
        </tr>
        <tr className="border-t border-white/5 text-white/55">
          <th scope="row" className="py-1 text-left font-normal">Flooded area predicted, against {fmtNumber(simulation.observed_km2, 2)} km² seen by the satellite</th>
          <td className="mono pl-2 text-right">{fmtNumber(simulation.predicted_km2, 2)} km²</td>
          <td className="mono pl-2 text-right">{fmtNumber(flatFill.predicted_km2, 2)} km²</td>
          <td className="pl-3">Scored over {fmtNumber(simulation.mask_km2, 2)} km².</td>
        </tr>
      </tbody>
    </table>
  );
}

function GaugeChart({ gauge }: { gauge: GaugeSeries }) {
  const W = 680, H = 210, L = 44, R = 10, T = 10, B = 24;
  const sim = gauge.simulated.filter((p) => Number.isFinite(stampMs(p[0])));
  const obs = gauge.observed.filter((p) => typeof p[1] === "number" && Number.isFinite(stampMs(p[0])));
  const times = [...sim, ...obs].map((p) => stampMs(p[0]));
  const values = [...sim, ...obs].map((p) => p[1]).filter((v): v is number => typeof v === "number");
  const bank = typeof gauge.bank_level_m === "number" ? gauge.bank_level_m : null;
  if (bank !== null) values.push(bank);
  if (!times.length || !values.length) return <p className="text-[11.5px] text-white/55">No levels were stored for this gauge.</p>;
  const t0 = Math.min(...times), t1 = Math.max(...times);
  const lo = Math.min(...values), hi = Math.max(...values);
  const pad = Math.max((hi - lo) * 0.08, 0.1);
  const y0 = lo - pad, y1 = hi + pad;
  const x = (t: number) => L + ((t - t0) / Math.max(t1 - t0, 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  let path = "", pen = false;
  for (const p of sim) {
    if (typeof p[1] !== "number") {
      pen = false;
      continue;
    }
    path += `${pen ? "L" : "M"}${x(stampMs(p[0])).toFixed(1)},${y(p[1]).toFixed(1)}`;
    pen = true;
  }
  const stride = Math.max(1, Math.ceil(obs.length / 400));
  const dots = obs.filter((_, i) => i % stride === 0);
  const DAY = 86_400_000;
  const days: number[] = [];
  const dayStep = Math.max(1, Math.ceil((t1 - t0) / DAY / 9));
  for (let d = Math.ceil(t0 / DAY) * DAY; d <= t1; d += DAY * dayStep) days.push(d);
  const yTicks = [0, 1, 2, 3, 4].map((i) => y0 + ((y1 - y0) * i) / 4);
  const dayLabel = (ms: number) => fmtStamp(new Date(ms).toISOString().slice(0, 16)).split(",")[0].replace(/ \d{4}$/, "");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`River level at gauge ${gauge.id}: simulated line and recorded points. The figures are given in the text below the chart.`}>
      {yTicks.map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,0.07)" />
          <text x={L - 5} y={y(v) + 3} textAnchor="end" fontSize="9.5" fill="rgba(255,255,255,0.5)">{v.toFixed(1)}</text>
        </g>
      ))}
      {days.map((d) => (
        <g key={d}>
          <line x1={x(d)} x2={x(d)} y1={T} y2={H - B} stroke="rgba(255,255,255,0.05)" />
          <text x={x(d)} y={H - 8} textAnchor="middle" fontSize="9.5" fill="rgba(255,255,255,0.5)">{dayLabel(d)}</text>
        </g>
      ))}
      <text x={4} y={T + 8} fontSize="9.5" fill="rgba(255,255,255,0.5)">m</text>
      {bank !== null && (
        <g>
          <line x1={L} x2={W - R} y1={y(bank)} y2={y(bank)} stroke="#f5b83d" strokeDasharray="5 4" strokeWidth="1.2" />
          <text x={W - R - 3} y={y(bank) - 4} textAnchor="end" fontSize="9.5" fill="#f5b83d">bank level {bank.toFixed(2)} m</text>
        </g>
      )}
      {path && <path d={path} fill="none" stroke="#5aa9f0" strokeWidth="1.8" />}
      {dots.map((p) => <circle key={p[0]} cx={x(stampMs(p[0]))} cy={y(p[1] as number)} r="1.9" fill="#f2f4f7" />)}
    </svg>
  );
}

function GaugePanel({ scores, gauges, offsetHours }: { scores: FloodScores | null; gauges: FloodGauges | null; offsetHours: number }) {
  const list = gauges?.gauges ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const withObs = list.find((g) => g.observed.length > 0);
  const gauge = list.find((g) => g.id === picked) ?? withObs ?? list[0] ?? null;
  const stored = gauge ? scores?.gauges?.[gauge.id] : undefined;
  const drawn = useMemo(() => (gauge ? gaugeErrorSummary(gauge.simulated, gauge.observed) : null), [gauge]);
  if (!gauge) return <Missing>The river-level series for this case have not been written.</Missing>;
  return (
    <div>
      {list.length > 1 && (
        <div role="group" aria-label="Gauge" className="mb-2 flex flex-wrap gap-1">
          {list.map((g) => (
            <button key={g.id} type="button" className="v2-btn !h-6" aria-pressed={g.id === gauge.id} data-active={g.id === gauge.id} onClick={() => setPicked(g.id)}>{g.id}{g.observed.length === 0 ? " (no record)" : ""}</button>
          ))}
        </div>
      )}
      <figure>
        <GaugeChart gauge={gauge} />
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[10.5px] text-white/60">
          <span><span aria-hidden="true" style={{ color: "#5aa9f0" }}>━</span> simulated level <KindTag label="modelled" /></span>
          <span><span aria-hidden="true" style={{ color: "#f2f4f7" }}>●</span> recorded level <KindTag label="measured" /></span>
          {typeof gauge.bank_level_m === "number" && <span><span aria-hidden="true" style={{ color: "#f5b83d" }}>┅</span> bank level: water above this line is out of the channel <KindTag label="measured" /></span>}
        </div>
        <figcaption className="mt-2 space-y-1 text-[11.5px] leading-snug text-white/75">
          <p>
            Gauge {gauge.id}{gauge.river ? ` on the ${gauge.river}` : ""}{gauge.role ? `; used for: ${gauge.role}` : ""}. Levels in {gauge.units}. Times are local ({fmtOffset(offsetHours)}).
            {typeof gauge.snap_distance_m === "number" && ` The model reads the level at the grid cell ${fmtNumber(gauge.snap_distance_m)} m from the gauge.`}
          </p>
          {stored ? (
            <>
              <p>
                Recorded peak <span className="mono">{stored.observed_peak_m.toFixed(2)} m</span> at {fmtStamp(stored.observed_peak_time)}. Simulated peak <span className="mono">{stored.simulated_peak_m.toFixed(2)} m</span> at {fmtStamp(stored.simulated_peak_time)}.{" "}
                <strong className="font-semibold text-white">{gaugeErrorWords(stored.peak_error_m, stored.peak_timing_error_h)}</strong>
              </p>
              <p className="text-white/60">
                Peak level error <span className="mono">{stored.peak_error_m > 0 ? "+" : stored.peak_error_m < 0 ? "−" : ""}{Math.abs(stored.peak_error_m).toFixed(2)} m</span>; peak timing error <span className="mono">{stored.peak_timing_error_h > 0 ? "+" : stored.peak_timing_error_h < 0 ? "−" : ""}{Math.abs(stored.peak_timing_error_h).toFixed(1)} h</span> (plus means the model is high or late).
                {typeof stored.rmse_m === "number" && <> Typical gap over {fmtNumber(stored.n_compared)} readings (root-mean-square error): <span className="mono">{stored.rmse_m.toFixed(2)} m</span>.</>}
                {typeof stored.mean_error_m === "number" && <> Average gap, keeping the sign: <span className="mono">{stored.mean_error_m > 0 ? "+" : stored.mean_error_m < 0 ? "−" : ""}{Math.abs(stored.mean_error_m).toFixed(2)} m</span>.</>}
                {typeof stored.observed_peak_over_bank_m === "number" && typeof stored.simulated_peak_over_bank_m === "number" && <> Peak against the bank: recorded <span className="mono">{stored.observed_peak_over_bank_m.toFixed(2)} m</span>, simulated <span className="mono">{stored.simulated_peak_over_bank_m.toFixed(2)} m</span> (minus means below the bank).</>}
              </p>
            </>
          ) : drawn ? (
            <p>
              From the points drawn here: recorded peak <span className="mono">{drawn.observedPeakM.toFixed(2)} m</span> at {fmtStamp(drawn.observedPeakAt)}, simulated peak <span className="mono">{drawn.simulatedPeakM.toFixed(2)} m</span> at {fmtStamp(drawn.simulatedPeakAt)}. <strong className="font-semibold text-white">{drawn.words}</strong>
            </p>
          ) : (
            <p className="text-white/60">There is no recorded level for this gauge in the simulated period, so the simulated line cannot be checked here.</p>
          )}
        </figcaption>
      </figure>
    </div>
  );
}

export function SkillPanel({ meta, scores, gauges, scenarioLabels }: { meta: FloodMeta; scores: FloodScores | null; gauges: FloodGauges | null; scenarioLabels: Record<string, string> }) {
  if (!scores) return <Missing>The scores for this case have not been written, so the simulation cannot be checked here yet.</Missing>;
  const extent = Object.entries(scores.extent ?? {});
  const cmp = scores.comparison_with_reported_impacts;
  const cal = scores.calibration;
  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-[12.5px] font-semibold">Against the satellite flood maps</h3>
        <p className="mt-1 max-w-4xl text-[11.5px] leading-snug text-white/60">
          {scores.summary} A hit is a cell both the method and the satellite call flooded; a miss is flooded only in the satellite map; a false alarm is flooded only in the method.
        </p>
        <p className="mt-1 max-w-4xl text-[11.5px] leading-snug text-white/60">
          <span className="text-white/80">Flat fill</span> is the simple method to beat. {meta.method.baseline_for_comparison} If it scores as well as the simulation, the simulation has added nothing for that map.
        </p>
        <div className="mt-3 space-y-4">
          {extent.length === 0 && <Missing>No satellite product was scored for this case.</Missing>}
          {extent.map(([id, e]) =>
            "simulation" in e ? (
              <ExtentBlock key={id} entry={e} />
            ) : (
              <div key={id} className="rounded-[4px] border border-white/10 bg-white/[0.03] p-2.5 text-[11.5px] text-white/65"><span className="text-white/85">{e.label}</span>: {e.status}. No score is shown.</div>
            ),
          )}
        </div>
      </div>

      <div>
        <h3 className="text-[12.5px] font-semibold">Against the river gauges</h3>
        <p className="mb-2 mt-1 max-w-4xl text-[11.5px] leading-snug text-white/60">The simulated water level at each gauge beside what the gauge recorded. Peak error is the simulated peak minus the recorded peak; timing error is how many hours the simulated peak comes after (plus) or before (minus) the recorded one.</p>
        <GaugePanel scores={scores} gauges={gauges} offsetHours={meta.time.utc_offset_hours} />
        {gauges && Object.keys(gauges.forcing?.rain_daily_mm ?? {}).length > 0 && (
          <p className="mt-2 text-[10.5px] leading-snug text-white/50">
            Rain put into the run, by day (mm): {Object.entries(gauges.forcing.rain_daily_mm).map(([d, mm]) => `${fmtStamp(`${d}T00:00`).split(",")[0].replace(/ \d{4}$/, "")} ${mm}`).join(" · ")}. Where it comes from is in the assumptions below, under Rain.
          </p>
        )}
      </div>

      <div>
        <h3 className="text-[12.5px] font-semibold">Reported depths and impacts</h3>
        <p className="mt-1 max-w-4xl text-[11.5px] leading-snug text-white/60">What gauges, agencies and the press reported for this flood, with the kind of evidence each is. These are not model output.</p>
        <ul className="mt-2 space-y-1.5">
          {(scores.reported_depths_and_impacts ?? []).map((r, i) => (
            <li key={i} className="rounded-[4px] border border-white/10 bg-white/[0.03] p-2 text-[11.5px] leading-snug text-white/80">
              <KindTag label={r.kind} /> <span className="ml-1">{r.statement}</span>{" "}
              {safeUrl(r.url) ? <a href={safeUrl(r.url)!} target="_blank" rel="noreferrer noopener" className="text-sky-300 underline decoration-sky-300/40 hover:text-sky-200">Source</a> : <span className="text-white/40">No source link.</span>}
            </li>
          ))}
        </ul>
        {cmp && (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full max-w-2xl text-[11.5px]">
              <caption className="pb-1 text-left text-[11.5px] font-semibold text-white/80">Simulated totals beside the reported totals</caption>
              <thead className="text-white/45"><tr><th scope="col" className="text-left font-normal">Figure</th><th scope="col" className="text-right font-normal">Simulated, inside the model area</th><th scope="col" className="text-right font-normal">Reported, whole event</th></tr></thead>
              <tbody>
                <tr className="border-t border-white/5"><th scope="row" className="py-1 text-left font-normal">Flooded area (km²)</th><td className="mono text-right">{fmtNumber(cmp.flooded_area_km2?.simulated_over_0p3m_in_domain, 2)}</td><td className="mono text-right">{fmtNumber(cmp.flooded_area_km2?.reported)}</td></tr>
                <tr className="border-t border-white/5"><th scope="row" className="py-1 text-left font-normal">People (in water 0.3 m or deeper / reported affected)</th><td className="mono text-right">{fmtNumber(cmp.people?.simulated_in_water_over_0p3m)}</td><td className="mono text-right">{fmtNumber(cmp.people?.reported_affected)}</td></tr>
                <tr className="border-t border-white/5"><th scope="row" className="py-1 text-left font-normal">Road (km cut / km reported affected)</th><td className="mono text-right">{fmtNumber(cmp.road_km?.simulated_cut, 1)}</td><td className="mono text-right">{fmtNumber(cmp.road_km?.reported_affected)}</td></tr>
              </tbody>
            </table>
            <p className="mt-1 max-w-3xl border-l-2 border-amber-400/50 pl-2 text-[11px] leading-snug text-white/65">{cmp.note}</p>
          </div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <h3 className="text-[12.5px] font-semibold">Water balance</h3>
          <p className="mt-1 text-[11.5px] leading-snug text-white/60">A check on the arithmetic, not on realism: water in (rain and river inflow) minus water out (soaked in, left at the edges) should equal the change in water held on the grid. The error is what is left over, as a share of the water put in. Close to zero means the run neither made nor lost water.</p>
          <table className="mt-2 w-full text-[11.5px]">
            <thead className="text-white/45"><tr><th scope="col" className="text-left font-normal">Run</th><th scope="col" className="text-right font-normal">Error (m³)</th><th scope="col" className="text-right font-normal">Error (% of water in)</th></tr></thead>
            <tbody>
              {Object.entries(scores.mass_balance ?? {}).map(([k, v]) => (
                <tr key={k} className="border-t border-white/5">
                  <th scope="row" className="py-1 text-left font-normal">{scenarioLabels[k] ?? k}</th>
                  <td className="mono text-right">{typeof v.error_m3 === "number" ? fmtNumber(v.error_m3, Math.abs(v.error_m3) >= 10 ? 0 : 3) : "not reported"}</td>
                  <td className="mono text-right">{typeof v.error_pct_of_input === "number" ? `${v.error_pct_of_input.toExponential(2)}%` : "not reported"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-[10px] text-white/40">Percentages are written in scientific form: 1.00e-9% is one billionth of a percent.</p>
        </div>
        {cal && (
          <div>
            <h3 className="text-[12.5px] font-semibold">What was tuned <KindTag label="calibrated" /></h3>
            <p className="mt-1 text-[11.5px] leading-snug text-white/60">
              {cal.what_was_tuned} Tuned against: {cal.tuned_against}, {fmtStamp(cal.window_local[0])} to {fmtStamp(cal.window_local[1])} ({fmtNumber(cal.n_observations)} readings). Not used for tuning: {cal.not_used_for_tuning}.
            </p>
            <table className="mt-2 w-full text-[11.5px]">
              <caption className="sr-only">Calibration trials</caption>
              <thead className="text-white/45"><tr><th scope="col" className="text-left font-normal">Channel depth (m)</th><th scope="col" className="text-right font-normal">Channel roughness (Manning n)</th><th scope="col" className="text-right font-normal">Typical gap (m)</th><th scope="col" className="text-right font-normal">Average gap (m)</th></tr></thead>
              <tbody>
                {(cal.trials ?? []).map((t, i) => {
                  const chosen = t.depth_m === cal.chosen?.depth_m && t.channel_n === cal.chosen?.channel_n;
                  return (
                    <tr key={i} className={`border-t border-white/5 ${chosen ? "text-emerald-300" : ""}`}>
                      <th scope="row" className="mono py-0.5 text-left font-normal">{t.depth_m}{chosen ? " (chosen)" : ""}</th>
                      <td className="mono text-right">{t.channel_n}</td>
                      <td className="mono text-right">{t.rmse_m}</td>
                      <td className="mono text-right">{t.mean_error_m > 0 ? "+" : ""}{String(t.mean_error_m).replace("-", "−")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-1 text-[10px] text-white/40">Manning n is a friction number: higher means a rougher channel and slower water. The typical gap is the root-mean-square error against the gauge in the tuning window.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function ExtentBlock({ entry }: { entry: ExtentScored }) {
  return (
    <div className="rounded-[4px] border border-white/10 bg-white/[0.03] p-2.5">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-[12px] font-semibold text-white/90">{entry.label}</span>
        <KindTag label={entry.primary ? "measured (satellite-derived), main check" : "measured (satellite-derived), second check"} />
        <span className="text-[10.5px] text-white/50">satellite pass {fmtStamp(entry.satellite_time_local)} local time</span>
      </div>
      <p className="mt-1 text-[12px] leading-snug text-white/85">{skillVerdict(entry)}</p>
      <div className="mt-2 overflow-x-auto"><SkillTable simulation={entry.simulation} flatFill={entry.flat_fill} caption="All scored cells" /></div>
      {entry.open_ground_only && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[11.5px] text-white/70 hover:text-white">Open ground only</summary>
          <p className="mt-1 text-[10.5px] leading-snug text-white/50">{entry.open_ground_only.note}.</p>
          <div className="mt-1 overflow-x-auto"><SkillTable simulation={entry.open_ground_only.simulation} flatFill={entry.open_ground_only.flat_fill} caption="Open ground only" /></div>
        </details>
      )}
      <p className="mt-2 text-[10.5px] leading-snug text-white/45">
        Flooded means {entry.flood_depth_threshold_m} m or deeper. Scored on: {entry.mask}. Flat-fill water level {entry.flat_fill_level_m} m, from {entry.flat_fill_level_source}.
      </p>
    </div>
  );
}

// ---- assumptions and sources -----------------------------------------------------------------------

export function AssumptionsPanel({ meta }: { meta: FloodMeta }) {
  const failures = meta.fetch_failures ?? [];
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-[12.5px] font-semibold">How the water is moved</h3>
        <ul className="mt-1 space-y-1 text-[11.5px] leading-snug text-white/70">
          <li><span className="text-white/45">Flow: </span>{meta.method.hydraulics}</li>
          <li><span className="text-white/45">Rain and losses: </span>{meta.method.rain_and_losses}</li>
          <li><span className="text-white/45">Edges: </span>{meta.method.boundaries}</li>
          <li><span className="text-white/45">Grid: </span>{fmtNumber(meta.grid.nx)} × {fmtNumber(meta.grid.ny)} cells of about {fmtNumber(meta.grid.cell_m[0], 1)} m × {fmtNumber(meta.grid.cell_m[1], 1)} m. Depths are {meta.depth_encoding.depth_reference}.</li>
        </ul>
      </div>
      <div>
        <h3 className="text-[12.5px] font-semibold">Every input and what it rests on</h3>
        <p className="mt-1 text-[11.5px] leading-snug text-white/60">
          <KindTag label="measured" /> read from an instrument or a survey. <KindTag label="modelled" /> worked out by a model. <KindTag label="assumed" /> a value chosen without local data. <KindTag label="calibrated" /> adjusted until the model matched a record. <KindTag label="not represented" /> left out of the model.
        </p>
        <dl className="mt-2 divide-y divide-white/5">
          {meta.assumptions.map((a, i) => (
            <div key={`${a.item}-${i}`} className="grid gap-x-3 gap-y-1 py-2 md:grid-cols-[220px_1fr]">
              <dt className="text-[12px] text-white/90">{a.item}<div className="mt-1"><KindTag label={a.label} /></div></dt>
              <dd className="text-[11.5px] leading-snug text-white/65">{a.detail}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div>
        <h3 className="text-[12.5px] font-semibold">Sources and licences</h3>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[640px] text-[11.5px]">
            <thead className="text-white/45"><tr><th scope="col" className="text-left font-normal">Source</th><th scope="col" className="pl-3 text-left font-normal">Used for</th><th scope="col" className="pl-3 text-left font-normal">Licence</th><th scope="col" className="pl-3 text-left font-normal">Fetched</th></tr></thead>
            <tbody>
              {meta.sources.map((s, i) => (
                <tr key={i} className="border-t border-white/5 align-top">
                  <th scope="row" className="max-w-[260px] py-1.5 text-left font-normal text-white/85">{safeUrl(s.url) ? <a href={safeUrl(s.url)!} target="_blank" rel="noreferrer noopener" className="underline decoration-white/25 hover:text-white">{s.name}</a> : s.name}</th>
                  <td className="max-w-[220px] py-1.5 pl-3 text-white/65">{s.use}</td>
                  <td className="max-w-[320px] py-1.5 pl-3 text-white/65">{s.licence}</td>
                  <td className={`py-1.5 pl-3 ${s.status === "ok" ? "text-white/55" : "text-amber-200"}`}>{s.status === "ok" ? (s.fetched_utc ? `${fmtStamp(s.fetched_utc)} UTC` : "yes") : s.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {failures.length > 0 && <p className="mt-2 text-[11px] leading-snug text-amber-100/80">Downloads that failed when the case was built: {failures.map((f) => `${f.key}${f.error ? ` (${f.error})` : ""}`).join("; ")}.</p>}
      </div>
      <p className="border-t border-white/10 pt-2 text-[10.5px] leading-snug text-white/50">{meta.attribution}{meta.generated_utc ? ` Results generated ${fmtStamp(meta.generated_utc)} UTC.` : ""}</p>
    </div>
  );
}

// ---- now: live conditions --------------------------------------------------------------------------

const when = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC` : iso;
};

export function LivePanel({ live }: { live: LiveFlood }) {
  const { river, rain, alerts, events } = live;
  const Unavailable = ({ reason, source }: { reason: string; source: string }) => <p className="mt-1 text-[11.5px] leading-snug text-white/50">Not available: {reason}. <span className="text-white/35">{source}</span></p>;
  return (
    <section aria-labelledby="flood-now-h" className="rounded-[6px] border border-teal-300/25 bg-teal-300/[0.04] p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="flood-now-h" className="text-[13px] font-semibold">Now: {live.place.name}, {live.place.country}</h2>
        <span className="text-[10.5px] text-white/50">read {when(live.fetchedAt)}</span>
      </div>
      <p className="mt-1 text-[11px] leading-snug text-white/55">Today&apos;s readings from public feeds. They are separate from the simulated past flood on the map and are not a warning: follow the official agencies.</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <div className="rounded-[4px] border border-white/10 bg-black/20 p-2.5">
          <div className="text-[10.5px] text-white/55">River level against the bank <KindTag label="measured" /></div>
          {"value" in river ? (
            <>
              <div className="mono mt-1 text-[17px] font-semibold leading-none">{river.value.levelM.toFixed(2)} m <span className={`text-[11px] font-normal ${river.value.state === "over bank" ? "text-rose-300" : river.value.state === "near bank" ? "text-amber-300" : "text-white/60"}`}>{river.value.state}</span></div>
              <div className="mt-1 text-[10.5px] leading-snug text-white/55">
                {river.value.station}, {when(river.value.at)}.
                {river.value.bankM !== null && river.value.overBankM !== null && ` Bank level ${river.value.bankM.toFixed(2)} m: the water is ${Math.abs(river.value.overBankM).toFixed(2)} m ${river.value.overBankM > 0 ? "above" : "below"} it.`}
                {river.value.change3hM !== null && ` Change over three hours: ${river.value.change3hM > 0 ? "+" : river.value.change3hM < 0 ? "−" : ""}${Math.abs(river.value.change3hM).toFixed(2)} m.`}
                <span className="text-white/35"> {river.source}</span>
              </div>
            </>
          ) : <Unavailable reason={river.reason} source={river.source} />}
        </div>
        <div className="rounded-[4px] border border-white/10 bg-black/20 p-2.5">
          <div className="text-[10.5px] text-white/55">Rain forecast, today and tomorrow <KindTag label="modelled" /></div>
          {"value" in rain ? (
            <>
              <div className="mono mt-1 text-[17px] font-semibold leading-none">{rain.value.next24hMm} mm <span className="text-[11px] font-normal text-white/60">today</span></div>
              <div className="mt-1 text-[10.5px] leading-snug text-white/55">
                {rain.value.next48hMm} mm over today and tomorrow.{rain.value.peakAt ? ` Wettest hour ${rain.value.peakHourMm} mm at ${fmtStamp(rain.value.peakAt)} local time.` : " No rain in the forecast."}
                <span className="text-white/35"> {rain.source}</span>
              </div>
            </>
          ) : <Unavailable reason={rain.reason} source={rain.source} />}
        </div>
        <div className="rounded-[4px] border border-white/10 bg-black/20 p-2.5">
          <div className="text-[10.5px] text-white/55">Official alerts in force near here</div>
          {"value" in alerts ? (
            alerts.value.length === 0 ? <p className="mt-1 text-[11.5px] text-white/70">None listed for this area. <span className="text-white/35">{alerts.source}</span></p> : (
              <ul className="mt-1 space-y-1 text-[11px] leading-snug text-white/75">
                {alerts.value.slice(0, 4).map((a) => <li key={a.id}><span className="text-white/90">{a.type || "Alert"}</span>{a.severity ? ` (${a.severity})` : ""}: {a.message} <span className="text-white/40">{a.area}</span></li>)}
                {alerts.value.length > 4 && <li className="text-white/45">and {alerts.value.length - 4} more.</li>}
                <li className="text-white/35">{alerts.source}</li>
              </ul>
            )
          ) : <Unavailable reason={alerts.reason} source={alerts.source} />}
        </div>
        <div className="rounded-[4px] border border-white/10 bg-black/20 p-2.5">
          <div className="text-[10.5px] text-white/55">Declared flood events in {live.place.country}, last 60 days</div>
          {"value" in events ? (
            events.value.length === 0 ? <p className="mt-1 text-[11.5px] text-white/70">None listed. <span className="text-white/35">{events.source}</span></p> : (
              <ul className="mt-1 space-y-1 text-[11px] leading-snug text-white/75">
                {events.value.slice(0, 3).map((e) => <li key={e.id}>{e.report ? <a href={e.report} target="_blank" rel="noreferrer noopener" className="underline decoration-white/25 hover:text-white">{e.name || `Event ${e.id}`}</a> : e.name || `Event ${e.id}`} <span className="text-white/45">{e.level} · {e.from.slice(0, 10)} to {e.to.slice(0, 10)}</span></li>)}
                <li className="text-white/35">{events.source}</li>
              </ul>
            )
          ) : <Unavailable reason={events.reason} source={events.source} />}
        </div>
      </div>
    </section>
  );
}
