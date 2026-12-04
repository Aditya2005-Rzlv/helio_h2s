"use client";
// HELIOS Next — warning rule design for heat and heavy rain (behind the warningTriggers switch).
// The officer writes a warning rule for one part of a city and sees how it would have done over the
// past daily record: warnings issued, events caught and missed, false alarms, lead time, and how those
// move as the warning threshold moves. The record is a reanalysis, not station data, and events are
// defined from the same record, not from recorded impacts. Every figure says modelled or assumed.
import { useEffect, useId, useMemo, useState } from "react";
import { AlertTriangle, Loader2, RotateCcw } from "lucide-react";
import { Label, Segmented } from "@/components/v2/ui";
import { indiaCityBySlug } from "@/lib/india/cities";
import type { Basis } from "@/lib/food/types";
import { HEAT_BANDS, RAIN_BANDS, buildGrid, fmtDay, type SamplePoint } from "@/lib/next/india/warning";
import {
  DEFAULT_RULES, EVENT_OUTCOME_LABEL, HAZARD_LABEL, RULE_LIMITS, SUMMARY_BASIS, UNIT,
  costLine, countsByYear, describeEvent, describeRule, explainWarningReplay, replayWarningRule, seriesFromArchive, sweepList, sweepWarningThresholds, unpackArchive,
  type Hazard, type PackedArchive, type WarningRule, type WarningSummary, type WarningVariable,
} from "@/lib/next/warningTriggers";

interface Props {
  cityId: string;
  /** A cell of the early-warning grid. When given, the panel opens on the part of the city that cell belongs to. */
  cellId?: string | null;
}

interface RecordPayload {
  city: { id: string; name: string };
  sample: { id: string; lat: number; lng: number };
  gridPoint: { lat: number; lng: number } | null;
  period: { start: string; end: string; years: number };
  source: { name: string; kind: string; url: string; note: string };
  fetchedAt: string;
  days: PackedArchive;
}

const pct = (x: number | null) => (x == null ? "n/a" : `${Math.round(x * 100)}%`);
const n1 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? "n/a" : String(Math.round(x * 10) / 10));
const nf = (x: number, d = 0) => (Number.isFinite(x) ? x.toLocaleString("en-IN", { maximumFractionDigits: d }) : "n/a");
function inr(x: number): string {
  if (!Number.isFinite(x)) return "n/a";
  if (Math.abs(x) >= 1e7) return `₹${nf(x / 1e7, 1)} crore`;
  if (Math.abs(x) >= 1e5) return `₹${nf(x / 1e5, 1)} lakh`;
  return `₹${nf(x)}`;
}
const longDate = (iso: string) => `${fmtDay(iso).slice(4)} ${iso.slice(0, 4)}`;

function BasisTag({ kind }: { kind: Basis }) {
  const tone = kind === "modelled" ? "text-sky-300 border-sky-400/30" : kind === "assumed" ? "text-warn-300 border-warn-400/30" : "text-signal-300 border-signal-300/30";
  return <span className={`mono inline-flex shrink-0 items-center rounded-[3px] border px-1 py-[1px] text-[8.5px] uppercase tracking-wider ${tone}`}>{kind}</span>;
}

function Stat({ label, value, sub, basis }: { label: string; value: string; sub?: string; basis: Basis }) {
  return (
    <div className="rounded border border-line p-2">
      <div className="flex items-start justify-between gap-1 text-[10px] leading-snug text-white/55"><span>{label}</span><BasisTag kind={basis} /></div>
      <div className="mt-1 text-[17px] font-semibold leading-none text-white">{value}</div>
      {sub && <div className="mt-1 text-[10px] leading-snug text-white/45">{sub}</div>}
    </div>
  );
}

function Slider(p: { label: string; show: string; value: number; set: (v: number) => void; min: number; max: number; step: number }) {
  const id = useId();
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <label htmlFor={id} className="text-white/70">{p.label}</label>
        <span className="mono text-[11px] text-signal-300">{p.show}</span>
      </div>
      <input id={id} type="range" min={p.min} max={p.max} step={p.step} value={p.value} onChange={(e) => p.set(Number(e.target.value))} aria-valuetext={p.show} className="w-full accent-[#5eead4]" />
    </div>
  );
}

/** Where a sample point sits relative to the city centre, in words. */
function placeWords(s: SamplePoint, centre: { lat: number; lng: number }): { km: number; words: string } {
  const north = (s.lat - centre.lat) * 111.32, east = (s.lng - centre.lng) * 111.32 * Math.cos((centre.lat * Math.PI) / 180);
  const km = Math.hypot(north, east);
  if (km < 3) return { km, words: "city centre" };
  const dirs = ["east", "north-east", "north", "north-west", "west", "south-west", "south", "south-east"];
  const dir = dirs[((Math.round(Math.atan2(north, east) / (Math.PI / 4)) % 8) + 8) % 8];
  return { km, words: `about ${Math.round(km)} km ${dir} of the centre` };
}

function SweepChart({ sweep, current, unit, set }: { sweep: WarningSummary[]; current: number; unit: string; set: (v: number) => void }) {
  if (sweep.length < 2) return null;
  const lo = sweep[0].threshold, hi = sweep[sweep.length - 1].threshold;
  const x = (t: number) => 34 + ((t - lo) / Math.max(1e-9, hi - lo)) * 396;
  const y = (p: number) => 10 + (1 - p) * 100;
  const path = (f: (s: WarningSummary) => number | null) => {
    let d = "", pen = false;
    for (const s of sweep) {
      const v = f(s);
      if (v == null) { pen = false; continue; }
      d += `${pen ? "L" : "M"}${x(s.threshold).toFixed(1)},${y(v).toFixed(1)} `;
      pen = true;
    }
    return d.trim();
  };
  const step = 396 / (sweep.length - 1);
  const every = Math.ceil(sweep.length / 9);
  return (
    <svg viewBox="0 0 440 140" className="block w-full" role="img" aria-label={`Share of events caught and share of warnings that were false alarms, at each warning threshold from ${lo} to ${hi} ${unit}. Your threshold is ${current} ${unit}. The table below gives the same figures.`}>
      {[0, 0.5, 1].map((p) => (
        <g key={p}>
          <line x1="34" x2="430" y1={y(p)} y2={y(p)} stroke="rgba(255,255,255,.1)" />
          <text x="29" y={y(p) + 3} fontSize="8" textAnchor="end" fill="rgba(255,255,255,.5)">{p * 100}%</text>
        </g>
      ))}
      <line x1={x(current)} x2={x(current)} y1="6" y2="110" stroke="#5eead4" strokeDasharray="3 3" />
      <text x={Math.min(404, Math.max(60, x(current)))} y="5" fontSize="7.5" textAnchor="middle" fill="#5eead4">your rule</text>
      <path d={path((s) => s.hitRate)} fill="none" stroke="#7dd3fc" strokeWidth="2" />
      <path d={path((s) => s.falseAlarmRate)} fill="none" stroke="#fbbf24" strokeWidth="2" strokeDasharray="5 3" />
      {sweep.map((s, i) => (
        <g key={s.threshold}>
          {s.hitRate != null && <circle cx={x(s.threshold)} cy={y(s.hitRate)} r="2.4" fill="#7dd3fc" />}
          {s.falseAlarmRate != null && <rect x={x(s.threshold) - 2.2} y={y(s.falseAlarmRate) - 2.2} width="4.4" height="4.4" fill="#fbbf24" />}
          <rect x={x(s.threshold) - step / 2} y="6" width={step} height="106" fill="transparent" className="cursor-pointer" onClick={() => set(s.threshold)}>
            <title>{`Warn at ${s.threshold} ${unit}: ${s.hits} of ${s.events} events caught, ${s.falseAlarms} of ${s.warnings} warnings were false alarms`}</title>
          </rect>
          {(i % every === 0 || i === sweep.length - 1) && <text x={x(s.threshold)} y="122" fontSize="8" textAnchor="middle" fill="rgba(255,255,255,.5)">{s.threshold}</text>}
        </g>
      ))}
      <text x="232" y="135" fontSize="7.5" textAnchor="middle" fill="rgba(255,255,255,.4)">warning threshold, {unit}: lower warns more often</text>
    </svg>
  );
}

export default function WarningTriggerPanel({ cityId, cellId = null }: Props) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const city = indiaCityBySlug(cityId);
  const grid = useMemo(() => (city ? buildGrid(city.bounds) : null), [city]);
  const places = useMemo(() => {
    if (!city || !grid) return [];
    return grid.samples.map((s) => ({ ...s, ...placeWords(s, city.center) })).sort((a, b) => a.km - b.km);
  }, [city, grid]);
  const startSample = useMemo(() => {
    if (!grid) return "";
    const fromCell = cellId ? grid.cells.find((c) => c.id === cellId)?.sampleId : undefined;
    return fromCell ?? places[0]?.id ?? "";
  }, [grid, cellId, places]);

  const [sampleId, setSampleId] = useState(startSample);
  useEffect(() => { setSampleId(startSample); }, [startSample]);

  const [hazard, setHazard] = useState<Hazard>("heat");
  const [rules, setRules] = useState<Record<Hazard, WarningRule>>(DEFAULT_RULES);
  const rule = rules[hazard];
  const patch = (p: Partial<WarningRule>) => setRules((r) => ({ ...r, [hazard]: { ...r[hazard], ...p } }));
  const [costText, setCostText] = useState("");

  const [record, setRecord] = useState<RecordPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!city || !sampleId) return;
    const ctrl = new AbortController();
    setLoading(true); setError(""); setRecord(null);
    fetch(`/api/next/warning-triggers?city=${encodeURIComponent(cityId)}&sample=${encodeURIComponent(sampleId)}`, { signal: ctrl.signal })
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!r.ok) throw new Error(body?.error || `The past daily record returned HTTP ${r.status}.`);
        if (!body?.days || !Array.isArray(body.days.tMax)) throw new Error("The past daily record came back unreadable.");
        return body as RecordPayload;
      })
      .then((d) => { if (!ctrl.signal.aborted) { setRecord(d); setLoading(false); } })
      .catch((e) => { if (!ctrl.signal.aborted) { setError(e instanceof Error ? e.message : "The past daily record is unavailable."); setLoading(false); } });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cityId, sampleId, attempt]);

  const result = useMemo(() => {
    if (!record) return null;
    try {
      const series = seriesFromArchive(unpackArchive(record.days), rule.variable);
      const replay = replayWarningRule(series, rule);
      return { replay, sweep: sweepWarningThresholds(series, rule, sweepList(rule)), years: countsByYear(replay), problem: "" };
    } catch (e) {
      return { replay: null, sweep: [], years: [], problem: e instanceof Error ? e.message : "This rule could not be tested." };
    }
  }, [record, rule]);

  if (!city || !grid) return <p role="alert" className="text-xs text-amber-200">Warning rules are available for the Indian cities with an early-warning grid.</p>;

  const lim = RULE_LIMITS[hazard], unit = UNIT[hazard];
  const place = places.find((p) => p.id === sampleId);
  const replay = result?.replay ?? null, s = replay?.summary ?? null;
  const cost = s ? costLine(s, costText.trim() === "" ? null : Number(costText)) : null;
  const recentEvents = replay ? [...replay.events].reverse().slice(0, 25) : [];

  return (
    <div className="space-y-4" data-testid="warning-trigger-panel">
      <div className="flex items-center justify-between gap-2"><Label>Warning rule / tested on past years</Label><BasisTag kind="modelled" /></div>
      <div>
        <h2 className="text-lg text-white">Would this warning rule have worked?</h2>
        <p className="mt-1 text-xs leading-relaxed text-white/50">Write a rule for one part of {city.name}. HELIOS runs it over the past daily record and counts the warnings it would have issued, the events it was ahead of, the ones it missed and the false alarms.</p>
      </div>
      <div role="note" className="space-y-1 rounded border border-amber-300/20 p-2 text-[11px] leading-relaxed text-amber-200">
        <p>The record is a weather reanalysis (a model re-run with past observations), not station readings and not a list of disasters. An event here is a run of days above a threshold you set. Hits and misses are measured against that definition, not against recorded deaths, illness, flooding or damage.</p>
        <p>HELIOS holds no archive of past forecasts. The rule therefore reads the days already recorded and warns about the days that follow. This does not show how a rule based on a weather forecast would have done.</p>
      </div>

      <section className="space-y-3" aria-label="Your rule">
        <div className="flex flex-wrap items-center gap-2"><span className="w-14 text-[10px] text-white/45">Hazard</span><Segmented<Hazard> options={[{ id: "heat", label: HAZARD_LABEL.heat }, { id: "rain", label: HAZARD_LABEL.rain }]} value={hazard} onChange={setHazard} /></div>
        <div className="flex items-center gap-2 text-[11px]">
          <label htmlFor={`${uid}-place`} className="w-14 shrink-0 text-[10px] text-white/45">Where</label>
          <select id={`${uid}-place`} value={sampleId} onChange={(e) => setSampleId(e.target.value)} className="min-w-0 flex-1 rounded border border-line bg-ink-1 px-1.5 py-1 text-[11px] text-white">
            {places.map((p) => <option key={p.id} value={p.id}>{`${p.words.charAt(0).toUpperCase()}${p.words.slice(1)} (${p.lat.toFixed(2)}, ${p.lng.toFixed(2)})`}</option>)}
          </select>
        </div>
        <p className="text-[10px] leading-relaxed text-white/40">Each choice is one sample point of the early-warning grid, about 8 km apart. Grid cells, not wards. The reanalysis grid is no finer than that, so neighbouring choices can show the same record.</p>

        {hazard === "heat" && <div className="flex flex-wrap items-center gap-2"><span className="w-14 text-[10px] text-white/45">Reads</span><Segmented<WarningVariable> options={[{ id: "apparentMax", label: "Feels-like", title: "Daily maximum feels-like temperature" }, { id: "tMax", label: "Air temperature", title: "Daily maximum air temperature" }]} value={rule.variable} onChange={(v) => patch({ variable: v })} /></div>}

        <div className="space-y-2 rounded border border-line p-2">
          <div className="flex items-center justify-between"><span className="text-[9px] uppercase tracking-widest text-white/40">The warning rule</span><BasisTag kind={SUMMARY_BASIS.rule} /></div>
          <Slider label={hazard === "heat" ? "Warn when the daily maximum is at or above" : "Warn when the rain total is at or above"} show={`${n1(rule.threshold)} ${unit}`} value={rule.threshold} set={(v) => patch({ threshold: v })} min={hazard === "heat" ? lim.thresholdMin : 5} max={hazard === "heat" ? lim.thresholdMax : 300} step={hazard === "heat" ? 0.5 : 5} />
          <Slider label={hazard === "heat" ? "for this many days running" : "added up over this many days"} show={`${rule.days} ${rule.days === 1 ? "day" : "days"}`} value={rule.days} set={(v) => patch({ days: v })} min={lim.daysMin} max={lim.daysMax} step={1} />
          <Slider label="The warning stays in force after the last such day for" show={`${rule.leadDays} ${rule.leadDays === 1 ? "day" : "days"}`} value={rule.leadDays} set={(v) => patch({ leadDays: v })} min={RULE_LIMITS.leadMin} max={RULE_LIMITS.leadMax} step={1} />
        </div>

        <div className="space-y-2 rounded border border-line p-2">
          <div className="flex items-center justify-between"><span className="text-[9px] uppercase tracking-widest text-white/40">What counts as an event</span><BasisTag kind={SUMMARY_BASIS.eventDefinition} /></div>
          {hazard === "heat"
            ? <Slider label="A day at or above" show={`${n1(rule.eventThreshold)} °C`} value={rule.eventThreshold} set={(v) => patch({ eventThreshold: v })} min={30} max={lim.thresholdMax} step={0.5} />
            : <div className="flex items-center gap-2 text-[11px]">
                <label htmlFor={`${uid}-event`} className="text-white/70">A day with at least</label>
                <select id={`${uid}-event`} value={rule.eventThreshold} onChange={(e) => patch({ eventThreshold: Number(e.target.value) })} className="min-w-0 flex-1 rounded border border-line bg-ink-1 px-1.5 py-1 text-[11px] text-white">
                  {RAIN_BANDS.slice(1).map((b) => <option key={b.band} value={b.min24}>{`${b.min24} mm (${b.band} band)`}</option>)}
                </select>
              </div>}
          <p className="text-[10px] leading-relaxed text-white/40">{hazard === "heat"
            ? `Days in a row above the line count as one event, scored on its first day. ${HEAT_BANDS[2].minC} °C and ${HEAT_BANDS[3].minC} °C are the High and Extreme screening bands of the early-warning grid (HELIOS choices, not IMD heat-wave criteria).`
            : "Days in a row above the line count as one event, scored on its first day. The choices are the screening band edges of the early-warning grid, which reuse IMD's 24-hour rainfall category edges on model values rather than rain gauges."}</p>
        </div>
        <p className="text-[11px] leading-relaxed text-white/70">{describeRule(rule)} {describeEvent(rule)}</p>
      </section>

      {loading && <p role="status" className="flex items-center gap-2 text-xs text-white/55"><Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden />Fetching the past daily record for this part of the city…</p>}
      {error && <div role="alert" className="space-y-2 rounded border border-amber-300/25 p-3">
        <p className="flex items-start gap-2 text-xs text-amber-200"><AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden /><span>{error}</span></p>
        <p className="text-[10px] text-white/45">No result is shown rather than made-up values.</p>
        <button type="button" className="v2-btn" onClick={() => setAttempt((a) => a + 1)}><RotateCcw size={12} aria-hidden />Try again</button>
      </div>}
      {result?.problem && <p role="alert" className="text-xs text-amber-200">{result.problem}</p>}

      {record && replay && s && <>
        <section className="space-y-2 border-t border-line pt-4" aria-label="What the rule would have done">
          <Label>{HAZARD_LABEL[hazard]} rule · {place ? place.words : "chosen point"} · {longDate(record.period.start)} to {longDate(record.period.end)}</Label>
          <div className="grid grid-cols-2 gap-2">
            <Stat label="Warnings issued" value={String(s.warnings)} sub={s.warningsPerYear == null ? undefined : `about ${n1(s.warningsPerYear)} a year`} basis={SUMMARY_BASIS.warnings} />
            <Stat label="Events in the record" value={String(s.events)} sub={s.eventsPerYear == null ? undefined : `about ${n1(s.eventsPerYear)} a year, by your definition`} basis={SUMMARY_BASIS.events} />
            <Stat label="Hits: a warning was in force when the event began" value={`${s.hits} of ${s.events}`} sub={replay.enoughHistory ? `hit rate ${pct(s.hitRate)}` : undefined} basis={SUMMARY_BASIS.hits} />
            <Stat label="Misses: the event began with no warning" value={String(s.misses)} basis={SUMMARY_BASIS.misses} />
            <Stat label="False alarms: no event day while in force" value={`${s.falseAlarms} of ${s.warnings}`} sub={replay.enoughHistory ? `${pct(s.falseAlarmRate)} of warnings` : undefined} basis={SUMMARY_BASIS.falseAlarms} />
            <Stat label="Late: issued after the event had begun" value={String(s.late)} sub="no head start" basis={SUMMARY_BASIS.late} />
            <Stat label="Lead time before a caught event" value={s.leadMedian == null ? "n/a" : `${n1(s.leadMedian)} ${s.leadMedian === 1 ? "day" : "days"}`} sub={s.leadMedian == null ? "no event was caught" : `middle value; shortest ${s.leadMin}, longest ${s.leadMax}`} basis={SUMMARY_BASIS.lead} />
            <Stat label="Days under warning" value={nf(s.daysInForce)} sub={`${pct(s.shareOfDaysInForce)} of the ${nf(s.daysInRecord)} days in the record`} basis={SUMMARY_BASIS.daysInForce} />
          </div>
          <ul aria-live="polite" className="space-y-1 text-[11px] leading-relaxed text-white/75">
            {explainWarningReplay(replay).map((t) => <li key={t}>{t}</li>)}
          </ul>
        </section>

        <section className="space-y-2 border-t border-line pt-4" aria-label="Trade-off across warning thresholds">
          <div className="flex items-center justify-between gap-2"><Label>Move the threshold: what you gain and lose</Label><BasisTag kind="modelled" /></div>
          {replay.enoughHistory ? <>
            <SweepChart sweep={result!.sweep} current={rule.threshold} unit={unit} set={(v) => patch({ threshold: v })} />
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-white/60">
              <span><span className="text-sky-300" aria-hidden>●━</span> hit rate: share of events with a warning already in force</span>
              <span><span className="text-amber-400" aria-hidden>■┅</span> share of warnings that were false alarms</span>
              <span><span className="text-signal-300" aria-hidden>┆</span> your rule. Click the chart or a row to move it.</span>
            </div>
          </> : <p role="status" className="text-[11px] leading-relaxed text-amber-200">The record is too short to read rates from, so no trade-off chart is drawn. Counts are in the table.</p>}
          <table className="w-full text-[10px] text-white/65">
            <caption className="sr-only">The same rule at each warning threshold. Everything else in the rule is kept as you set it.</caption>
            <thead><tr className="text-left text-white/40">
              <th scope="col" className="py-0.5 font-normal">Warn at</th><th scope="col" className="text-right font-normal">Events caught</th><th scope="col" className="text-right font-normal">Missed</th><th scope="col" className="text-right font-normal">False alarms</th><th scope="col" className="text-right font-normal">Days under warning</th>
            </tr></thead>
            <tbody>{result!.sweep.map((r) => {
              const mine = r.threshold === rule.threshold;
              return <tr key={r.threshold} className={mine ? "text-signal-300" : ""} aria-current={mine ? "true" : undefined}>
                <th scope="row" className="py-0.5 text-left font-normal"><button type="button" onClick={() => patch({ threshold: r.threshold })} aria-pressed={mine} className="mono underline decoration-white/20 underline-offset-2 hover:decoration-white/60">{r.threshold} {unit}</button>{mine ? " · your rule" : ""}</th>
                <td className="mono text-right">{r.hits} of {r.events}{replay.enoughHistory && r.hitRate != null ? ` (${pct(r.hitRate)})` : ""}</td>
                <td className="mono text-right">{r.misses}</td>
                <td className="mono text-right">{r.falseAlarms} of {r.warnings}{replay.enoughHistory && r.falseAlarmRate != null ? ` (${pct(r.falseAlarmRate)})` : ""}</td>
                <td className="mono text-right">{nf(r.daysInForce)}</td>
              </tr>;
            })}</tbody>
          </table>
          <p className="text-[10px] leading-relaxed text-white/40">A lower threshold never loses a hit, but it keeps the area under warning on more days. False alarms are counted per warning, and one long warning counts once, so read that column together with days under warning.</p>
        </section>

        <details className="border-t border-line pt-3">
          <summary className="cursor-pointer text-xs text-white/75">Year by year</summary>
          <table className="mt-2 w-full text-[10px] text-white/65">
            <caption className="sr-only">Warnings by the year they were issued and events by the year they began.</caption>
            <thead><tr className="text-left text-white/40"><th scope="col" className="py-0.5 font-normal">Year</th><th scope="col" className="text-right font-normal">Warnings</th><th scope="col" className="text-right font-normal">False alarms</th><th scope="col" className="text-right font-normal">Events</th><th scope="col" className="text-right font-normal">Hits</th><th scope="col" className="text-right font-normal">Misses</th></tr></thead>
            <tbody>{result!.years.map((y) => <tr key={y.year}><th scope="row" className="py-0.5 text-left font-normal">{y.year}</th><td className="mono text-right">{y.warnings}</td><td className="mono text-right">{y.falseAlarms}</td><td className="mono text-right">{y.events}</td><td className="mono text-right">{y.hits}</td><td className="mono text-right">{y.misses}</td></tr>)}</tbody>
          </table>
          <p className="mt-1 text-[10px] text-white/40">The first and last years of the record are part years. <BasisTag kind="modelled" /></p>
        </details>

        <details className="border-t border-line pt-3">
          <summary className="cursor-pointer text-xs text-white/75">Each event{replay.events.length > recentEvents.length ? ` (latest ${recentEvents.length} of ${replay.events.length})` : ` (${replay.events.length})`}</summary>
          {recentEvents.length === 0 ? <p className="mt-2 text-[11px] text-white/55">The record has no event at this threshold.</p> : <table className="mt-2 w-full text-[10px] text-white/65">
            <caption className="sr-only">Events in the record, latest first, and whether a warning was in force when each began.</caption>
            <thead><tr className="text-left text-white/40"><th scope="col" className="py-0.5 font-normal">Began</th><th scope="col" className="text-right font-normal">Days</th><th scope="col" className="text-right font-normal">Peak</th><th scope="col" className="pl-2 font-normal">Outcome</th></tr></thead>
            <tbody>{recentEvents.map((e) => <tr key={e.onset} className="align-top">
              <th scope="row" className="whitespace-nowrap py-0.5 text-left font-normal">{longDate(e.onset)}</th>
              <td className="mono text-right">{e.days}</td>
              <td className="mono whitespace-nowrap text-right">{n1(e.peak)} {unit}</td>
              <td className="pl-2">{e.outcome === "warned" ? `Hit: warning issued ${longDate(e.warnedOn as string)}, ${e.leadDays} ${e.leadDays === 1 ? "day" : "days"} ahead` : e.outcome === "missed" ? "Miss: no warning in force" : EVENT_OUTCOME_LABEL[e.outcome]}</td>
            </tr>)}</tbody>
          </table>}
        </details>

        <section className="space-y-2 border-t border-line pt-4" aria-label="Cost of acting on the warnings">
          <div className="flex items-center justify-between gap-2"><Label>Cost of acting on the warnings</Label><BasisTag kind={SUMMARY_BASIS.cost} /></div>
          <div className="flex items-center gap-2 text-[11px]">
            <label htmlFor={`${uid}-cost`} className="text-white/70">Cost of one day under warning, ₹</label>
            <input id={`${uid}-cost`} type="number" min={0} step={1000} inputMode="numeric" value={costText} onChange={(e) => setCostText(e.target.value)} placeholder="your own figure" className="w-32 rounded border border-line bg-ink-1 px-1.5 py-1 text-right text-[11px] text-white" />
          </div>
          {cost
            ? <p aria-live="polite" className="text-[11px] leading-relaxed text-white/75">{nf(s.daysInForce)} days under warning × {inr(cost.costPerWarningDayInr)} = {inr(cost.totalInr)} over the record{cost.perYearInr == null ? "" : `, about ${inr(cost.perYearInr)} a year`}. Of that, {inr(cost.falseAlarmInr)} was spent on the {nf(s.falseAlarmDays)} days of false alarms.</p>
            : <p className="text-[11px] leading-relaxed text-white/50">Enter what one day of acting on a warning costs your office (cooling centres, pumps on standby, staff) to see a total. Left empty, no cost is shown.</p>}
          <p className="text-[10px] leading-relaxed text-white/40">This is your figure multiplied by the days under warning, nothing more. HELIOS has no cost model for heat or flood response and no estimate of harm avoided, so it shows no benefit figure.</p>
        </section>

        <section className="space-y-1.5 border-t border-line pt-3" aria-label="Limits and source">
          <Label>Limits and source</Label>
          <ul className="list-disc space-y-1 pl-4 text-[10px] leading-relaxed text-white/50">
            {replay.notes.map((t) => <li key={t}>{t}</li>)}
            <li>For action, check India Meteorological Department bulletins and the local disaster management authority. This screen is for comparing rules.</li>
          </ul>
          <p className="text-[10px] leading-relaxed text-white/45">
            <b className="font-medium text-white/70">Data.</b> {record.source.name}: {record.source.note} Sample point {record.sample.lat.toFixed(4)}, {record.sample.lng.toFixed(4)}{record.gridPoint ? `; archive grid point ${record.gridPoint.lat.toFixed(3)}, ${record.gridPoint.lng.toFixed(3)}` : ""}. {nf(s.daysInRecord)} days, {nf(s.daysTested)} of them testable. Fetched {new Date(record.fetchedAt).toLocaleString()}. <a className="text-signal-300 underline" href="https://open-meteo.com/en/docs/historical-weather-api" target="_blank" rel="noreferrer">Open-Meteo Historical Weather API</a> <BasisTag kind={SUMMARY_BASIS.record} />
          </p>
        </section>
      </>}
    </div>
  );
}
