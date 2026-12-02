"use client";

// Singapore food import stress test: cut an import source and see, for five everyday foods, how
// much of normal supply stops arriving, how long a buffer would last, and how much other sources
// would have to raise deliveries. Also shows how far local farms are from the official aims for
// 2035 and what extra rooftop-farm vegetables would change.
//
// Self-contained: all numbers come from lib/food/sgImports.ts. Published figures are tagged
// measured and link to the page they were read from. Placeholders are tagged assumed.

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ExternalLink, Sprout } from "lucide-react";
import { Label } from "@/components/v2/ui";
import {
  SG_CATEGORIES, SG_CATEGORY_IDS, SG_PARAMS, SG_PRESETS, SG_SOURCES, SG_TARGETS, sgLedger, simulateSgShock,
  type SgCategoryId, type SgCategoryResult, type SgCut,
} from "@/lib/food/sgImports";

export interface SgFoodShockProps {
  /** Extra vegetables from rooftop farms, tonnes a year (for example the total from the farm simulator). Used as the starting value of the input. */
  extraLocalVegT?: number;
  /** Preset shown first. One of the ids in SG_PRESETS. Default: the 2022 Malaysia chicken export halt. */
  initialPresetId?: string;
  /** Called when the person edits the rooftop tonnes. */
  onExtraLocalVegT?: (tonnes: number) => void;
  className?: string;
}

type Tag = "measured" | "modelled" | "assumed";
function BasisTag({ kind }: { kind: Tag }) {
  const tone = kind === "modelled" ? "text-sky-300 border-sky-400/30" : kind === "assumed" ? "text-warn-300 border-warn-400/30" : "text-signal-300 border-signal-300/30";
  return <span className={`mono inline-flex shrink-0 items-center rounded-[3px] border px-1 py-[1px] text-[8.5px] uppercase tracking-wider ${tone}`}>{kind}</span>;
}

/** One editable cut per food. source "" means this food is not cut. */
type Row = { source: string; cutPct: number; weeks: number };
type Rows = Record<SgCategoryId, Row>;
const EMPTY: Row = { source: "", cutPct: 100, weeks: 4 };
const emptyRows = (): Rows => Object.fromEntries(SG_CATEGORY_IDS.map((id) => [id, { ...EMPTY }])) as Rows;
function rowsFromCuts(cuts: SgCut[]): Rows {
  const rows = emptyRows();
  for (const c of cuts) rows[c.category] = { source: c.source, cutPct: Math.round(c.cutShare * 100), weeks: c.weeks };
  return rows;
}
const cutsFromRows = (rows: Rows): SgCut[] => SG_CATEGORY_IDS.filter((id) => rows[id].source).map((id) => ({ category: id, source: rows[id].source, cutShare: rows[id].cutPct / 100, weeks: rows[id].weeks }));

const INPUT = "min-w-0 rounded-[4px] border border-line bg-ink-1 px-2 py-1 text-[11.5px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/25";
const n1 = (v: number) => (Math.round(v * 10) / 10).toLocaleString("en-SG");
const weeksWord = (v: number) => (v < 1 ? `${Math.max(1, Math.round(v * 7))} days` : `${n1(v)} ${n1(v) === "1" ? "week" : "weeks"}`);

function GapBar({ r }: { r: SgCategoryResult }) {
  const tone = r.gapPct === 0 ? "bg-white/15" : r.bufferCoversCut ? "bg-warn-400" : "bg-red-400";
  return (
    <div className="rounded-[4px] border border-line bg-ink-1/60 p-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11.5px] text-white/85">{r.label}</span>
        <span className="flex items-center gap-1.5"><span className={`mono text-[13px] ${r.gapPct === 0 ? "text-white/45" : r.bufferCoversCut ? "text-warn-300" : "text-red-300"}`}>{r.gapPct === 0 ? "no gap" : `${n1(r.gapPct)}% short`}</span><BasisTag kind="modelled" /></span>
      </div>
      <div className="mt-1.5 h-2 w-full overflow-hidden rounded-[2px] bg-white/[0.06]" role="img" aria-label={`${r.label}: ${n1(r.gapPct)} percent of normal supply missing`}>
        <div className={`h-full ${tone}`} style={{ width: `${Math.min(100, r.gapPct)}%` }} />
      </div>
      {r.gapPct > 0 && (
        <div className="mt-1.5 grid gap-x-3 gap-y-0.5 text-[10.5px] leading-snug text-white/55" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
          <span>Cut lasts <span className="mono text-white/80">{weeksWord(r.weeks)}</span></span>
          <span className="flex flex-wrap items-center gap-1">
            Buffer lasts <span className="mono text-white/80">{r.weeksUntilBufferOut == null ? "none" : weeksWord(r.weeksUntilBufferOut)}</span>
            <BasisTag kind={r.bufferBasis} />
          </span>
          <span>{r.bufferCoversCut ? "Buffer outlasts the cut" : <>Uncovered for <span className="mono text-red-300">{weeksWord(r.weeksShort)}</span></>}</span>
          <span>Other sources need <span className="mono text-white/80">{r.othersIncreasePct == null ? "no source left" : `+${n1(r.othersIncreasePct)}%`}</span></span>
        </div>
      )}
      {r.coveredByExtraLocalPct > 0 && <div className="mt-1 text-[10.5px] leading-snug text-signal-300">Extra local vegetables cover {n1(r.coveredByExtraLocalPct)} points of the loss.</div>}
      {r.gapPct > 0 && r.usesOldShares && <div className="mt-1 text-[10px] leading-snug text-white/40">Uses 2021 source shares, the last ones SFA printed.</div>}
    </div>
  );
}

function ShareBar({ label, now, after, target, nowTag, note }: { label: string; now: number; after?: number; target: number; nowTag: Tag; note?: string }) {
  const max = Math.max(target, after ?? now) * 1.15;
  const w = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  return (
    <div className="rounded-[4px] border border-line bg-ink-1/60 p-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] leading-snug text-white/75">{label}</span>
        <span className="mono shrink-0 text-[11.5px] text-white">{n1(now)}%{after != null && after !== now ? <span className="text-signal-300"> → {n1(after)}%</span> : null} <span className="text-white/40">of {target}%</span></span>
      </div>
      <div className="relative mt-1.5 h-2.5 w-full rounded-[2px] bg-white/[0.06]" role="img" aria-label={`${label}: ${n1(now)} percent today${after != null && after !== now ? `, ${n1(after)} percent with the extra vegetables` : ""}, aim ${target} percent`}>
        {after != null && after > now && <div className="absolute inset-y-0 left-0 rounded-[2px] bg-signal-300/45" style={{ width: w(after) }} />}
        <div className="absolute inset-y-0 left-0 rounded-[2px] bg-white/55" style={{ width: w(now) }} />
        <div className="absolute inset-y-[-2px] w-[2px] bg-warn-300" style={{ left: w(target) }} title={`Aim: ${target}%`} />
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] leading-snug text-white/45">
        <span className="inline-flex items-center gap-1">today <BasisTag kind={nowTag} /></span>
        {after != null && after !== now && <span className="inline-flex items-center gap-1">with extra <BasisTag kind="modelled" /></span>}
        <span className="inline-flex items-center gap-1">aim for 2035 <BasisTag kind="measured" /></span>
        {note && <span>{note}</span>}
      </div>
    </div>
  );
}

export default function SgFoodShock({ extraLocalVegT = 0, initialPresetId = SG_PRESETS[0].id, onExtraLocalVegT, className = "" }: SgFoodShockProps) {
  const first = SG_PRESETS.find((p) => p.id === initialPresetId) ?? SG_PRESETS[0];
  const [presetId, setPresetId] = useState<string | null>(first.id);
  const [rows, setRows] = useState<Rows>(() => rowsFromCuts(first.cuts));
  const [extraText, setExtraText] = useState(String(Math.max(0, Math.round(extraLocalVegT))));

  // Follow the parent when it sends a new tonnage (for example after the farm simulator changes).
  useEffect(() => { setExtraText(String(Math.max(0, Math.round(extraLocalVegT)))); }, [extraLocalVegT]);

  const extraT = useMemo(() => { const v = parseFloat(extraText); return Number.isFinite(v) && v > 0 ? v : 0; }, [extraText]);
  const result = useMemo(() => simulateSgShock({ cuts: cutsFromRows(rows), extraLocalVegT: extraT }), [rows, extraT]);
  const preset = presetId ? SG_PRESETS.find((p) => p.id === presetId) ?? null : null;
  const ledger = useMemo(() => sgLedger(), []);
  const maxWeeks = SG_PARAMS.maxWeeks.value;

  const pick = (id: string) => { const p = SG_PRESETS.find((x) => x.id === id); if (p) { setPresetId(id); setRows(rowsFromCuts(p.cuts)); } };
  const edit = (id: SgCategoryId, patch: Partial<Row>) => { setPresetId(null); setRows((r) => ({ ...r, [id]: { ...r[id], ...patch } })); };
  const clear = () => { setPresetId(null); setRows(emptyRows()); };
  const v = result.vegLocal;

  return (
    <div className={`space-y-3 text-[12px] text-white/80 ${className}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <Label>Singapore food import stress test</Label>
          <div className="mt-0.5 text-[11px] leading-snug text-white/50">Cut an import source and see what goes missing, how long buffers last, and how far local farms are from the 2035 aims.</div>
        </div>
        <span className="mono shrink-0 rounded-[3px] border border-warn-400/30 px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider text-warn-300">stress test, not a forecast</span>
      </div>

      <div>
        <Label>Pick a test</Label>
        <div className="mt-1 flex flex-wrap gap-1">
          {SG_PRESETS.map((p) => (
            <button key={p.id} type="button" className="v2-btn" data-active={presetId === p.id} aria-pressed={presetId === p.id} onClick={() => pick(p.id)} title={p.description}>{p.label}</button>
          ))}
          <button type="button" className="v2-btn" onClick={clear} title="Remove every cut">No cut</button>
        </div>
        {preset && (
          <div className="mt-1.5 rounded-[4px] border border-line bg-black/30 p-2 text-[11px] leading-snug text-white/65">
            <span className={`mono mr-1.5 rounded-[3px] border px-1 py-[1px] text-[8.5px] uppercase tracking-wider ${preset.kind === "past event" ? "border-signal-300/30 text-signal-300" : "border-warn-400/30 text-warn-300"}`}>{preset.kind}</span>
            {preset.description}
            <span className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5">
              {preset.sourceIds.map((id) => <a key={id} href={SG_SOURCES[id].url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-[10px] text-white/45 underline decoration-white/20 hover:text-white">{SG_SOURCES[id].name.split(",")[0]} <ExternalLink size={9} aria-hidden /></a>)}
            </span>
          </div>
        )}
        {!preset && <div className="mt-1.5 text-[10.5px] text-white/45">Your own test. Set each food below.</div>}
      </div>

      <div>
        <Label>Set the cut for each food</Label>
        <div className="mt-1 space-y-1.5">
          {SG_CATEGORY_IDS.map((id) => {
            const cat = SG_CATEGORIES[id], row = rows[id], on = !!row.source;
            return (
              <div key={id} className="rounded-[4px] border border-line bg-ink-1/40 p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-28 shrink-0 text-[11.5px] text-white/85">{cat.label}</span>
                  <select className={`${INPUT} flex-1`} value={row.source} onChange={(e) => edit(id, { source: e.target.value })} aria-label={`${cat.label}: which source is cut`}>
                    <option value="">Not cut</option>
                    {cat.imports.map((s) => <option key={s.id} value={s.id}>{s.name} ({n1(s.share.value)}% of supply{s.share.year ? `, ${s.share.year}` : ""})</option>)}
                    <option value="all_imports">All imports ({n1(100 - cat.localShare.value)}% of supply)</option>
                  </select>
                </div>
                {on && (
                  <div className="mt-1.5 grid gap-x-3 gap-y-1" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
                    <label className="block text-[10.5px] text-white/55">
                      <span className="flex justify-between"><span>How much of it stops</span><span className="mono text-white/85">{row.cutPct}%</span></span>
                      <input type="range" min={0} max={100} step={5} value={row.cutPct} onChange={(e) => edit(id, { cutPct: Number(e.target.value) })} className="w-full accent-[#5eead4]" aria-label={`${cat.label}: share of the source that stops, percent`} />
                    </label>
                    <label className="block text-[10.5px] text-white/55">
                      <span className="flex justify-between"><span>For how long</span><span className="mono text-white/85">{row.weeks} {row.weeks === 1 ? "week" : "weeks"}</span></span>
                      <input type="range" min={1} max={maxWeeks} step={1} value={Math.min(maxWeeks, row.weeks)} onChange={(e) => edit(id, { weeks: Number(e.target.value) })} className="w-full accent-[#5eead4]" aria-label={`${cat.label}: length of the cut in weeks`} />
                    </label>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div>
        <Label>What goes missing</Label>
        <div className="mt-1 space-y-1.5">{result.categories.map((r) => <GapBar key={r.id} r={r} />)}</div>
        <div className="mt-1 text-[10.5px] leading-snug text-white/45">&quot;Short&quot; is the share of normal supply that stops arriving while the cut lasts, before buffers or other sources fill in. Amber: the buffer outlasts the cut. Red: it does not.</div>
      </div>

      <div className="space-y-1.5">
        <Label>Local farms today and the aims for 2035</Label>
        <label className="flex flex-wrap items-center gap-2 rounded-[4px] border border-line bg-ink-1/60 p-2">
          <Sprout size={13} className="shrink-0 text-signal-300" aria-hidden />
          <span className="min-w-0 flex-1 text-[11.5px] text-white/85">Extra rooftop farm vegetables (tonnes a year)</span>
          <input
            type="number" min={0} step={100} inputMode="decimal" className={`${INPUT} w-28 text-right`} value={extraText}
            onChange={(e) => { setExtraText(e.target.value); const t = parseFloat(e.target.value); onExtraLocalVegT?.(Number.isFinite(t) && t > 0 ? t : 0); }}
            aria-label="Extra rooftop farm vegetables, tonnes a year"
          />
        </label>
        <ShareBar label="Fibre: leafy and fruited vegetables, beansprouts, mushrooms" now={v.fibreBeforePct} after={v.fibreAfterPct} target={v.fibreTargetPct} nowTag="measured"
          note={v.extraT > 0 ? `Could be between ${n1(v.fibreAfterLowPct)}% and ${n1(v.fibreAfterHighPct)}%, because the published 8% is a rounded number.` : undefined} />
        <ShareBar label="Protein: eggs and seafood" now={SG_TARGETS.protein.currentPct.value} target={SG_TARGETS.protein.targetPct.value} nowTag="measured" note="Rooftop vegetables do not change this." />
        <div className="rounded-[4px] border border-line bg-ink-1/60 p-2 text-[11px] leading-snug text-white/65">
          Local share of all vegetables: <span className="mono text-white">{v.shareBeforePct}%</span>{v.extraT > 0 && <> → <span className="mono text-signal-300">{v.shareAfterPct}%</span> (+{v.changePp} points)</>} <BasisTag kind="modelled" />
          <span className="mt-0.5 block text-white/50">About <span className="mono text-white/80">{v.tonnesStillNeededForTarget.toLocaleString("en-SG")}</span> more tonnes a year would {v.extraT > 0 ? "still " : ""}be needed to reach the fibre aim. This rests on an estimate of fibre consumption, see the ledger.</span>
        </div>
        <div className="text-[10.5px] leading-snug text-white/45">{SG_TARGETS.note}</div>
      </div>

      <div>
        <Label>In plain words</Label>
        <ul className="mt-1 space-y-1 text-[11px] leading-snug text-white/70">{result.explanation.map((t, i) => <li key={i}>{t}</li>)}</ul>
      </div>

      <div>
        <Label>Limits</Label>
        <ul className="mt-1 space-y-1 text-[10.5px] leading-snug text-white/55">
          {result.caveats.map((t, i) => <li key={i} className="flex items-start gap-1.5"><AlertTriangle size={11} className="mt-[2px] shrink-0 text-warn-300" aria-hidden /><span>{t}</span></li>)}
        </ul>
      </div>

      <details className="text-[10.5px] text-white/60">
        <summary className="cursor-pointer select-none text-white/70">Data ledger ({ledger.length} figures)</summary>
        <div className="mt-1.5 space-y-1 leading-snug">
          {ledger.map((row) => (
            <div key={row.key} className="flex items-start gap-1.5">
              <BasisTag kind={row.basis} />
              <span className="min-w-0">
                <span className="text-white/80">{row.label}:</span> <span className="mono text-white/85">{row.value.toLocaleString("en-SG")} {row.unit}</span>{row.year ? ` (${row.year})` : ""}. {row.note}
                {row.url && <> <a href={row.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 underline decoration-white/20 hover:text-white">{row.source?.split(",").slice(0, 2).join(",")} <ExternalLink size={9} aria-hidden /></a> <span className="text-white/35">read {row.accessed}</span></>}
              </span>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
