"use client";
// HELIOS Next — India early warning panel (behind the indiaWarning switch).
// A screening view of forecast MODEL data on a regular grid. Not wards, not stations, not an IMD warning.
import { useEffect, useId, useMemo, useState } from "react";
import { AlertTriangle, Loader2, Play, RotateCcw } from "lucide-react";
import { Label, Segmented, ConfChip } from "@/components/v2/ui";
import {
  GRID_NOTE, HEAT_BANDS, RAIN_BANDS, RAIN_72H_FACTOR, cellReason, fmtDay, heatBandName, heatLevel, modeLevel, rain72At, rainBandName, rainLevel, topCells,
  type HistoryComparison, type Mode, type Scenario, type WarningCell, type WarningPayload,
} from "@/lib/next/india/warning";

export interface PlanSite { lat: number; lng: number; bounds: { north: number; south: number; east: number; west: number }; reason: string }
interface Props { cityId: string; onPlanHere?: (site: PlanSite) => void }

const PALETTE: Record<Mode, string[]> = {
  heat: ["#1b222c", "#facc15", "#fb923c", "#ef4444", "#ef4444"],
  rain: ["#1b222c", "#7dd3fc", "#38bdf8", "#3b82f6", "#a78bfa"],
  combined: ["#1b222c", "#fde68a", "#fdba74", "#f87171", "#e879f9"],
};
const PATTERN_WORD = ["plain", "dots", "stripes", "cross-hatch", "solid"];
const COMBINED_WORDS = ["Low", "Level 1", "Level 2", "Level 3", "Level 4"];
const bandWord = (mode: Mode, level: number) => (mode === "heat" ? heatBandName(level) : mode === "rain" ? rainBandName(level) : COMBINED_WORDS[level]);
const n1 = (v: number | null | undefined) => (v == null ? "—" : (Math.round(v * 10) / 10).toString());

/** Band level of a cell for the chosen view: one forecast day, or the peak over the whole period (day < 0). */
function levelFor(c: WarningCell, mode: Mode, day: number): number {
  if (day < 0 || !c.days[day]) return modeLevel(c, mode);
  const h = heatLevel(c.days[day].apparentMax), r = rainLevel(c.days[day].rainMm, rain72At(c.days, day), c.lowLying);
  return mode === "heat" ? h : mode === "rain" ? r : Math.max(h, r);
}

function Patterns({ uid, mode }: { uid: string; mode: Mode }) {
  const col = PALETTE[mode];
  return <defs>
    <pattern id={`${uid}-1`} width="4" height="4" patternUnits="userSpaceOnUse"><rect width="4" height="4" fill={col[1]} fillOpacity=".3"/><circle cx="2" cy="2" r=".9" fill={col[1]}/></pattern>
    <pattern id={`${uid}-2`} width="4" height="4" patternUnits="userSpaceOnUse"><rect width="4" height="4" fill={col[2]} fillOpacity=".55"/><path d="M-1 1 L1 -1 M0 4 L4 0 M3 5 L5 3" stroke="#06080b" strokeWidth=".9"/></pattern>
    <pattern id={`${uid}-3`} width="4" height="4" patternUnits="userSpaceOnUse"><rect width="4" height="4" fill={col[3]} fillOpacity=".85"/><path d="M0 0 L4 4 M4 0 L0 4" stroke="#06080b" strokeWidth=".8"/></pattern>
  </defs>;
}
const fillFor = (uid: string, mode: Mode, level: number) => (level <= 0 ? PALETTE[mode][0] : level >= 4 ? PALETTE[mode][4] : `url(#${uid}-${level})`);

function Swatch({ uid, mode, level }: { uid: string; mode: Mode; level: number }) {
  return <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden className="shrink-0"><rect x=".5" y=".5" width="13" height="13" fill={fillFor(uid, mode, level)} stroke="rgba(255,255,255,.35)" strokeWidth=".6"/></svg>;
}

function GridMap({ data, mode, day, selected, top, onSelect, uid }: { data: WarningPayload; mode: Mode; day: number; selected: string | null; top: WarningCell[]; onSelect: (id: string) => void; uid: string }) {
  const { rows, cols, cellKm } = data.grid;
  const W = 360, TOP = 24, BOTTOM = 18, s = W / cols, H = TOP + rows * s + BOTTOM;
  const x = (c: WarningCell) => c.col * s, y = (c: WarningCell) => TOP + (rows - 1 - c.row) * s;
  const km10 = (10 / cellKm.ew) * s;
  const sel = selected ? data.cells.find((c) => c.id === selected) : null;
  return <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto select-none" role="img" aria-label={`${data.city.name}: ${rows * cols} grid cells shaded by ${mode === "heat" ? "heat" : mode === "rain" ? "heavy-rain exposure" : "combined"} screening band. The ranked list below gives the same information as text.`}>
    <Patterns uid={uid} mode={mode}/>
    <text x="0" y="14" fill="rgba(255,255,255,.85)" fontSize="11" fontWeight="600">{data.city.name}</text>
    <text x="0" y="22" fill="rgba(255,255,255,.4)" fontSize="6.5">screening extent · grid cells, not wards</text>
    <g transform={`translate(${W - 12},4)`} aria-label="North is up"><path d="M0 0 L4.5 13 L0 10 L-4.5 13 Z" fill="rgba(255,255,255,.8)"/><text x="-13" y="11" fill="rgba(255,255,255,.8)" fontSize="9" fontWeight="600">N</text></g>
    <g shapeRendering="crispEdges">
      {data.cells.map((c) => c.likelyWater
        ? <rect key={c.id} x={x(c)} y={y(c)} width={s} height={s} fill="#06080b" stroke="rgba(255,255,255,.07)" strokeWidth=".3" strokeDasharray="1 1"><title>{`Cell ${c.id}: 0 m or below, likely water, not ranked`}</title></rect>
        : <rect key={c.id} x={x(c)} y={y(c)} width={s} height={s} fill={fillFor(uid, mode, levelFor(c, mode, day))} stroke="rgba(6,8,11,.9)" strokeWidth=".4" className="cursor-pointer" onClick={() => onSelect(c.id)}>
            <title>{`Cell ${c.id} · ${bandWord(mode, levelFor(c, mode, day))}${c.lowLying ? " · low-lying" : ""} · ${c.elevationM ?? "?"} m`}</title>
          </rect>)}
    </g>
    {mode !== "heat" && <g pointerEvents="none">{data.cells.map((c) => c.lowLying ? <circle key={c.id} cx={x(c) + s / 2} cy={y(c) + s / 2} r={Math.max(.8, s * .11)} fill="rgba(255,255,255,.75)"/> : null)}</g>}
    <g pointerEvents="none">{top.map((c, i) => <g key={c.id}>
      <circle cx={x(c) + s / 2} cy={y(c) + s / 2} r={Math.max(6, s * .75)} fill="rgba(6,8,11,.82)" stroke="#fff" strokeWidth="1"/>
      <text x={x(c) + s / 2} y={y(c) + s / 2 + 3} textAnchor="middle" fontSize="8.5" fontWeight="700" fill="#fff">{i + 1}</text>
    </g>)}</g>
    {sel && <rect x={x(sel) - .5} y={y(sel) - .5} width={s + 1} height={s + 1} fill="none" stroke="#5eead4" strokeWidth="1.6" pointerEvents="none"/>}
    <g transform={`translate(0,${H - 6})`}><path d={`M0 -4 V0 H${km10} V-4`} fill="none" stroke="rgba(255,255,255,.6)" strokeWidth=".8"/><text x={km10 + 4} y="0" fill="rgba(255,255,255,.55)" fontSize="7">10 km</text></g>
  </svg>;
}

function Bars({ cell, kind, day, onDay }: { cell: WarningCell; kind: "heat" | "rain"; day: number; onDay: (d: number) => void }) {
  const W = 360, H = kind === "heat" ? 96 : 78, base = H - 14, top = 12, n = cell.days.length, bw = W / n;
  const vals = cell.days.map((d) => (kind === "heat" ? d.apparentMax : d.rainMm));
  const real = vals.filter((v): v is number => v != null);
  const lo = kind === "heat" ? Math.min(20, ...real) - 1 : 0;
  const hi = kind === "heat" ? Math.max(46, ...real) : Math.max(20, ...real);
  const h = (v: number) => ((v - lo) / (hi - lo)) * (base - top);
  const edges = kind === "heat" ? HEAT_BANDS.slice(1).map((b) => ({ v: b.minC as number, label: `${b.band} ${b.minC} °C` })) : RAIN_BANDS.slice(1).map((b) => ({ v: b.min24 as number, label: `${b.band} ${b.min24} mm` }));
  return <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label={kind === "heat" ? `Daily maximum feels-like temperature for ${n} forecast days` : `Daily rain total for ${n} forecast days`}>
    {edges.filter((e) => e.v > lo && e.v <= hi).map((e) => <g key={e.label}><line x1="0" x2={W} y1={base - h(e.v)} y2={base - h(e.v)} stroke="rgba(255,255,255,.18)" strokeDasharray="2 3" strokeWidth=".6"/><text x={W} y={base - h(e.v) - 1.5} textAnchor="end" fontSize="6.5" fill="rgba(255,255,255,.4)">{e.label}</text></g>)}
    {cell.days.map((d, i) => {
      const v = vals[i], level = kind === "heat" ? heatLevel(d.apparentMax) : rainLevel(d.rainMm, rain72At(cell.days, i), cell.lowLying);
      const colour = level === 0 ? (kind === "heat" ? "#6b7280" : "#475569") : PALETTE[kind][level];
      const bh = v == null ? 0 : Math.max(kind === "rain" && v === 0 ? 0 : 1, h(v));
      return <g key={d.date} className="cursor-pointer" onClick={() => onDay(i)}>
        <rect x={i * bw} y={0} width={bw} height={H} fill={i === day ? "rgba(94,234,212,.10)" : "transparent"}/>
        <rect x={i * bw + 2} y={base - bh} width={bw - 4} height={bh} fill={colour} opacity={i >= 7 ? .7 : 1}/>
        {v != null && (kind === "heat" || v > 0) && <text x={i * bw + bw / 2} y={base - bh - 2} textAnchor="middle" fontSize="7" fill="rgba(255,255,255,.75)">{kind === "heat" ? Math.round(v) : v >= 10 ? Math.round(v) : n1(v)}</text>}
        <text x={i * bw + bw / 2} y={H - 3} textAnchor="middle" fontSize="7" fill={i === day ? "#5eead4" : "rgba(255,255,255,.45)"}>{Number(d.date.slice(8))}</text>
        <title>{`${fmtDay(d.date)}: ${kind === "heat" ? `${n1(d.apparentMax)} °C feels-like (air ${n1(d.tMax)} °C)` : `${n1(d.rainMm)} mm, chance of rain ${d.rainProb ?? "?"}%`}`}</title>
      </g>;
    })}
    <line x1="0" x2={W} y1={base} y2={base} stroke="rgba(255,255,255,.25)" strokeWidth=".6"/>
  </svg>;
}

type HistoryState = { loading: boolean; error: string; data: { comparison: HistoryComparison; source: { name: string; note: string } } | null };

export default function IndiaEarlyWarning({ cityId, onPlanHere }: Props) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const [scenario, setScenario] = useState<Scenario>("forecast");
  const [mode, setMode] = useState<Mode>("combined");
  const [day, setDay] = useState(-1);
  const [data, setData] = useState<WarningPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryState>({ loading: false, error: "", data: null });

  useEffect(() => { setData(null); setSelected(null); setDay(-1); }, [cityId]);
  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true); setError("");
    fetch(`/api/next/india-warning?city=${encodeURIComponent(cityId)}&scenario=${scenario}`, { signal: ctrl.signal })
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!r.ok) throw new Error(body?.error || `The early-warning service returned HTTP ${r.status}.`);
        if (!body || !Array.isArray(body.cells)) throw new Error("The early-warning service returned an unreadable response.");
        return body as WarningPayload;
      })
      .then((d) => { if (!ctrl.signal.aborted) { setData(d); setLoading(false); } })
      .catch((e) => { if (!ctrl.signal.aborted) { setData(null); setError(e instanceof Error ? e.message : "Forecast data is unavailable."); setLoading(false); } });
    return () => ctrl.abort();
  }, [cityId, scenario, attempt]);

  const cell = useMemo(() => (data && selected ? data.cells.find((c) => c.id === selected) ?? null : null), [data, selected]);
  const top = useMemo(() => (data ? topCells(data.cells, mode, 5) : []), [data, mode]);
  const sampleId = cell?.sampleId ?? null;
  useEffect(() => {
    if (!selected || !sampleId) { setHistory({ loading: false, error: "", data: null }); return; }
    const ctrl = new AbortController();
    setHistory({ loading: true, error: "", data: null });
    fetch(`/api/next/india-warning?city=${encodeURIComponent(cityId)}&cell=${encodeURIComponent(selected)}&history=1`, { signal: ctrl.signal })
      .then(async (r) => { const body = await r.json().catch(() => null); if (!r.ok || !body?.comparison) throw new Error(body?.error || `Past-years data returned HTTP ${r.status}.`); return body; })
      .then((d) => { if (!ctrl.signal.aborted) setHistory({ loading: false, error: "", data: d }); })
      .catch((e) => { if (!ctrl.signal.aborted) setHistory({ loading: false, error: e instanceof Error ? e.message : "Past-years data is unavailable.", data: null }); });
    return () => ctrl.abort();
    // Cells that share a forecast sample point share the same history, so only refetch when the sample changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cityId, sampleId]);

  const nDays = data?.cells[0]?.days.length ?? 0;
  const dayDate = data && day >= 0 ? data.cells[0]?.days[day]?.date ?? null : null;
  const calm = top.length > 0 && modeLevel(top[0], mode) === 0;
  const legendLevels = mode === "heat" ? [0, 1, 2, 3] : [0, 1, 2, 3, 4];
  const legendText = (level: number) => mode === "heat"
    ? (level === 0 ? `below ${HEAT_BANDS[1].minC} °C feels-like` : `${HEAT_BANDS[level].minC} °C feels-like or more`)
    : mode === "rain"
      ? (level === 0 ? `under ${RAIN_BANDS[1].min24} mm in a day` : `${RAIN_BANDS[level].min24} mm in a day or ${RAIN_BANDS[level].min24 * RAIN_72H_FACTOR} mm in 3 days`)
      : (level === 0 ? "both heat and rain bands Low" : "the higher of the heat and rain band levels");

  return <div className="space-y-4" data-testid="india-early-warning">
    <div className="flex items-center justify-between"><Label>Early warning / next {nDays || 16} days</Label><ConfChip conf="screening estimate"/></div>
    <div>
      <h2 className="text-lg text-white">Where heat and heavy rain look worst.</h2>
      <p className="mt-1 text-xs leading-relaxed text-white/50">A screening view of the weather forecast model across the city, to choose where to plan a response. Pick a cell, then send it to the sandbox.</p>
    </div>
    <p role="note" className="rounded border border-amber-300/20 p-2 text-[11px] leading-relaxed text-amber-200">{GRID_NOTE}</p>

    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2"><span className="text-[10px] text-white/45 w-14">Show</span><Segmented<Mode> options={[{ id: "heat", label: "Heat" }, { id: "rain", label: "Heavy rain" }, { id: "combined", label: "Combined" }]} value={mode} onChange={setMode}/></div>
      <div className="flex flex-wrap items-center gap-2"><span className="text-[10px] text-white/45 w-14">Scenario</span><Segmented<Scenario> options={[{ id: "forecast", label: "Forecast", title: "Forecast model values as received" }, { id: "hotter", label: "What if +2 °C", title: "Adds 2 °C to every daily maximum. Not a forecast." }, { id: "wetter", label: "What if rain ×1.5", title: "Multiplies every daily rain total by 1.5. Not a forecast." }]} value={scenario} onChange={setScenario}/></div>
      {scenario !== "forecast" && <p role="status" className="text-[10px] leading-relaxed text-amber-200">{data?.scenarioNote ?? "What-if adjustment, not a forecast."}</p>}
    </div>

    {loading && !data && <p role="status" className="flex items-center gap-2 text-xs text-white/55"><Loader2 size={13} className="animate-spin motion-reduce:animate-none"/>Fetching the forecast model and terrain heights for the grid…</p>}
    {error && <div role="alert" className="rounded border border-amber-300/25 p-3 space-y-2">
      <p className="flex items-start gap-2 text-xs text-amber-200"><AlertTriangle size={14} className="mt-0.5 shrink-0"/><span>{error}</span></p>
      <p className="text-[10px] text-white/45">No map is shown rather than made-up values. The sandbox still works without it.</p>
      <button type="button" className="v2-btn" onClick={() => setAttempt((a) => a + 1)}><RotateCcw size={12}/>Try again</button>
    </div>}

    {data && data.cells.length === 0 && <p role="status" className="text-xs text-white/55">The grid for this city has no cells. Nothing to rank.</p>}
    {data && data.cells.length > 0 && <>
      {data.stale && <p role="status" className="rounded border border-amber-300/20 p-2 text-[11px] text-amber-200">Showing an older copy fetched {data.ageMinutes} min ago because a refresh failed ({data.staleReason}).</p>}
      <div className={`v2-panel p-2 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
        <GridMap data={data} mode={mode} day={day} selected={selected} top={top} onSelect={setSelected} uid={uid}/>
        <div className="mt-2 flex items-center gap-3 text-[10px]">
          <span className="mono text-signal-300 shrink-0 w-[92px]">{day < 0 ? "Whole period" : fmtDay(dayDate)}</span>
          <label htmlFor={`${uid}-day`} className="sr-only">Forecast day shown on the map</label>
          <input id={`${uid}-day`} type="range" min={0} max={nDays} step={1} value={day + 1} onChange={(e) => setDay(Number(e.target.value) - 1)} className="min-w-0 flex-1 accent-[#5eead4]" aria-valuetext={day < 0 ? "Peak over the whole forecast period" : `${fmtDay(dayDate)}, forecast day ${day + 1} of ${nDays}`}/>
        </div>
        <div className="mt-2 flex items-center gap-2 text-[10px]">
          <label htmlFor={`${uid}-cell`} className="shrink-0 text-white/60">Choose a cell</label>
          <select id={`${uid}-cell`} value={selected ?? ""} onChange={(e) => { if (e.target.value) setSelected(e.target.value); }} className="min-w-0 flex-1 rounded border border-line bg-ink-1 px-1.5 py-1 text-[11px] text-white">
            <option value="">Any cell on the map</option>
            {data.cells.filter((c) => !c.likelyWater).map((c) => <option key={c.id} value={c.id}>{`Cell ${c.id}: ${bandWord(mode, levelFor(c, mode, day))}${c.lowLying ? ", low-lying" : ""}`}</option>)}
          </select>
        </div>
        <p className="mt-1 text-[9px] text-white/45">{day < 0 ? "Map shows each cell's highest band over all forecast days. Drag to step through single days." : `Forecast day ${day + 1} of ${nDays}.${day >= 7 ? " Beyond one week: indicative only." : ""}`}</p>
      </div>

      <section aria-label="Legend" className="space-y-1.5">
        <Label>{mode === "heat" ? "Heat screening bands" : mode === "rain" ? "Heavy-rain exposure bands" : "Combined level"}</Label>
        <ul className="space-y-1">{legendLevels.map((l) => <li key={l} className="flex items-center gap-2 text-[11px] text-white/70"><Swatch uid={uid} mode={mode} level={l}/><b className="font-medium text-white/85 w-[74px] shrink-0">{bandWord(mode, l)}</b><span className="text-white/45">{PATTERN_WORD[l]} · {legendText(l)}</span></li>)}
          {mode !== "heat" && <li className="flex items-center gap-2 text-[11px] text-white/70"><svg width="14" height="14" aria-hidden className="shrink-0"><circle cx="7" cy="7" r="2.2" fill="rgba(255,255,255,.75)"/></svg><b className="font-medium text-white/85 w-[74px] shrink-0">Low-lying</b><span className="text-white/45">white dot · at or below {n1(data.lowLyingCutoffM)} m, lowest fifth of cells; moves up one rain band from Moderate</span></li>}
          <li className="flex items-center gap-2 text-[11px] text-white/70"><svg width="14" height="14" aria-hidden className="shrink-0"><rect x=".5" y=".5" width="13" height="13" fill="#06080b" stroke="rgba(255,255,255,.3)" strokeDasharray="2 2" strokeWidth=".6"/></svg><b className="font-medium text-white/85 w-[74px] shrink-0">Likely water</b><span className="text-white/45">dashed outline · 0 m or below, not ranked</span></li>
        </ul>
        <p className="text-[10px] text-white/40">Screening thresholds chosen by HELIOS. {mode === "heat" ? "Not IMD heat-wave criteria, which use station air temperature and departure from normal." : mode === "rain" ? "Band edges reuse IMD's 24-hour rainfall category edges, applied here to model values rather than rain gauges." : "Combined level is the higher of the two band levels; order uses both scores."}</p>
      </section>

      <section className="space-y-2 border-t border-line pt-4" aria-label="Top 5 cells to act on">
        <Label>Top 5 cells to act on · {mode === "heat" ? "heat" : mode === "rain" ? "heavy rain" : "combined"}</Label>
        {calm && <p role="status" className="text-[11px] leading-relaxed text-white/60">No cell reaches an elevated band in this forecast period. These are simply the highest-scoring cells, not a call to act.</p>}
        <ol className="space-y-1.5">{top.map((c, i) => <li key={c.id}>
          <button type="button" onClick={() => setSelected(c.id)} aria-pressed={selected === c.id} data-active={selected === c.id} className="w-full text-left rounded border border-line p-2 hover:border-white/25 data-[active=true]:border-signal-300/50 data-[active=true]:bg-signal-300/5">
            <span className="flex items-center gap-2 text-[11px]"><span className="mono text-white/85 w-4">{i + 1}</span><Swatch uid={uid} mode={mode} level={modeLevel(c, mode)}/><b className="font-medium text-white/90">{bandWord(mode, modeLevel(c, mode))}</b><span className="mono text-white/40 ml-auto">cell {c.id}</span></span>
            <span className="mt-1 block text-[11px] leading-relaxed text-white/60">{cellReason(c, mode)}</span>
          </button>
        </li>)}</ol>
        <p className="text-[10px] text-white/40">Ranked over the whole forecast period. One cell per forecast sample point (about 8 km apart), because neighbouring cells share the same forecast; within a block the lowest-lying cell is listed.</p>
      </section>

      <section className="space-y-3 border-t border-line pt-4" aria-label="Selected cell" aria-live="polite">
        <Label>Selected cell</Label>
        {!cell ? <p className="text-xs text-white/50">Click a cell on the grid or in the list to see its forecast days and how this week compares with past years.</p> : <>
          <p className="text-xs text-white/70"><span className="mono text-white/90">Cell {cell.id}</span> · {cell.lat.toFixed(4)}, {cell.lng.toFixed(4)} · about {n1(data.grid.cellKm.ns)} × {n1(data.grid.cellKm.ew)} km<br/>
            <span className="text-white/50">Centre height {cell.elevationM == null ? "unknown" : `${Math.round(cell.elevationM)} m`}{cell.likelyWater ? " · likely water, not ranked" : cell.lowLying ? " · low-lying for this city" : ""}{cell.rank ? ` · combined rank ${cell.rank} of ${data.cells.filter((c) => c.rank != null).length}` : ""}</span></p>
          <div className="grid grid-cols-2 gap-3 text-[11px]">
            <div className="rounded border border-line p-2"><span className="block text-[9px] uppercase tracking-widest text-white/40">Heat</span><b className="text-white/90">{cell.heat.band}</b><span className="block text-white/55">{n1(cell.heat.peakValue)} °C feels-like, {fmtDay(cell.heat.peakDate)}</span></div>
            <div className="rounded border border-line p-2"><span className="block text-[9px] uppercase tracking-widest text-white/40">Heavy-rain exposure</span><b className="text-white/90">{cell.rain.band}</b><span className="block text-white/55">{cell.rain.peak24hMm > 0 ? `${cell.rain.peak24hMm} mm in a day, ${fmtDay(cell.rain.peakDate)} · ${cell.rain.peak72hMm} mm in 3 days` : "no rain forecast"}</span></div>
          </div>
          <div><p className="text-[10px] text-white/50 mb-1">Daily maximum feels-like temperature, °C (click a bar to show that day on the map)</p><Bars cell={cell} kind="heat" day={day} onDay={setDay}/></div>
          <div><p className="text-[10px] text-white/50 mb-1">Daily rain total, mm</p><Bars cell={cell} kind="rain" day={day} onDay={setDay}/></div>
          <p className="text-[10px] text-white/40">Numbers under the bars are the day of the month. Faded bars are beyond one week and indicative only.{scenario !== "forecast" ? " Bars include the what-if adjustment." : ""}</p>

          <div className="rounded border border-line p-2 space-y-2">
            <span className="block text-[9px] uppercase tracking-widest text-white/40">This week against past years</span>
            {history.loading && <p role="status" className="flex items-center gap-2 text-[11px] text-white/55"><Loader2 size={12} className="animate-spin motion-reduce:animate-none"/>Fetching the same week in past years…</p>}
            {history.error && <p role="alert" className="text-[11px] text-amber-200">{history.error}</p>}
            {history.data && <>
              <p className="text-[11px] leading-relaxed text-white/75">{history.data.comparison.wording}</p>
              {history.data.comparison.years.length > 0 && <table className="w-full text-[10px] text-white/60"><thead><tr className="text-white/40 text-left"><th className="font-normal py-0.5">Week of {fmtDay(history.data.comparison.window.start).slice(4)}</th><th className="font-normal text-right">Mean daily max</th><th className="font-normal text-right">Rain total</th></tr></thead><tbody>
                <tr className="text-signal-300"><td className="py-0.5">Forecast</td><td className="mono text-right">{n1(history.data.comparison.forecast.meanTMax)} °C</td><td className="mono text-right">{n1(history.data.comparison.forecast.rainTotalMm)} mm</td></tr>
                {history.data.comparison.years.map((y) => <tr key={y.year}><td className="py-0.5">{y.year}</td><td className="mono text-right">{n1(y.meanTMax)} °C</td><td className="mono text-right">{n1(y.rainTotalMm)} mm</td></tr>)}
              </tbody></table>}
              <p className="text-[10px] text-white/40">Air temperature, unadjusted forecast. {history.data.source.note}</p>
            </>}
          </div>

          {onPlanHere && <div className="space-y-1.5">
            <button type="button" disabled={cell.likelyWater} onClick={() => onPlanHere({ lat: cell.lat, lng: cell.lng, bounds: { north: cell.bounds.north, south: cell.bounds.south, east: cell.bounds.east, west: cell.bounds.west }, reason: `${cellReason(cell, mode)}${scenario !== "forecast" ? " (what-if adjustment, not a forecast)" : ""}` })} className="v2-btn-primary w-full disabled:opacity-35"><Play size={13}/>Plan a response here</button>
            <p className="text-[10px] text-white/40">Sends this cell to the sandbox so you can test shade, cool roofs and water storage there. The sandbox does not use the forecast in its sums.</p>
          </div>}
        </>}
      </section>

      <details className="border-t border-line pt-3"><summary className="cursor-pointer text-xs text-white/75">Screening thresholds and sources</summary>
        <div className="mt-2 space-y-2 text-[10px] leading-relaxed text-white/55">
          <p><b className="text-white/75 font-medium">Heat.</b> {data.thresholds.heat.basis} Bands: {data.thresholds.heat.bands.map((b) => `${b.band}${b.minC == null ? "" : ` from ${b.minC} °C`}`).join(", ")}. <a className="text-signal-300 underline" href={data.thresholds.heat.reference} target="_blank" rel="noreferrer">IMD heat-wave definition</a> (for reference; not applied).</p>
          <p><b className="text-white/75 font-medium">Heavy rain.</b> {data.thresholds.rain.basis} {data.thresholds.rain.lowLyingRule} <a className="text-signal-300 underline" href={data.thresholds.rain.reference} target="_blank" rel="noreferrer">IMD rainfall categories (Ministry of Earth Sciences)</a>.</p>
          <p><b className="text-white/75 font-medium">Data.</b> {data.source.name}: {data.source.note} {data.grid.rows} × {data.grid.cols} cells, {data.grid.samplePoints} forecast sample points. Fetched {new Date(data.generatedAt).toLocaleString()}. <a className="text-signal-300 underline" href="https://open-meteo.com/en/docs" target="_blank" rel="noreferrer">Open-Meteo documentation</a></p>
        </div>
      </details>
    </>}

    <section className="space-y-1.5 border-t border-line pt-3" aria-label="Limits">
      <Label>Limits</Label>
      <ul className="space-y-1 text-[10px] leading-relaxed text-white/50 list-disc pl-4">
        {(data?.caveats ?? ["Heavy-rain exposure is not a flood depth or inundation estimate.", "Bands are screening thresholds chosen by HELIOS. For action, check India Meteorological Department bulletins and the local disaster management authority."]).filter((c) => c !== GRID_NOTE).map((c) => <li key={c}>{c}</li>)}
      </ul>
    </section>
  </div>;
}
