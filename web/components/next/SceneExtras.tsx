"use client";

// Small on-map pieces for the 3D scene: the legend (what each object is, at what scale), the
// stress-test atmosphere (a tinted sky when a heatwave / haze / monsoon is active in the shown
// year) and the new-change picker.

import { Flame, CloudRain, Wind, Fuel, Activity, Zap, TrainFront, Box } from "lucide-react";
import type { WorldModifier, Shock, ModifierGeometry } from "@/lib/compass/world/types";
import { KIND_META, KIND_PRESETS, kindOf, buildKindModifier, type ModifierKind } from "@/lib/next/kinds";
import { measure } from "@/lib/next/geo";
import { objectBoost } from "@/components/next/useModifierObjects";

const rgb = (c: [number, number, number]) => `rgb(${c[0]},${c[1]},${c[2]})`;

export function SceneLegend({ modifiers, year, zoom, colourBlind, selectedId, onSelect }: { modifiers: WorldModifier[]; year: number; zoom: number; colourBlind: boolean; selectedId: string | null; onSelect: (id: string | null) => void }) {
  if (!modifiers.length) return null;
  const boost = objectBoost(zoom);
  return (
    <div className="v2-panel p-2.5 w-[250px] max-h-[40vh] overflow-y-auto v2-scroll" role="region" aria-label="Plan legend">
      <div className="mono text-[9.5px] uppercase tracking-wider text-white/40 mb-1.5 flex items-center justify-between">
        <span className="flex items-center gap-1"><Box size={10} /> Plan in {year}</span>
        <span title="Objects are drawn at true size when zoomed in and enlarged when zoomed out so they stay visible.">{boost === 1 ? "true scale" : `objects ×${boost}`}</span>
      </div>
      <ul className="space-y-1">
        {modifiers.map((m) => {
          const k = kindOf(m), meta = KIND_META[k], built = year >= m.metadata.builtYear;
          const size = measure(m.geometry).text;
          return (
            <li key={m.id}>
              <button type="button" onClick={() => onSelect(selectedId === m.id ? null : m.id)} aria-pressed={selectedId === m.id} className={`w-full text-left flex items-start gap-2 rounded-[3px] px-1.5 py-1 ${selectedId === m.id ? "bg-white/[0.07]" : "hover:bg-white/[0.04]"}`}>
                <span className="mt-0.5 h-2.5 w-2.5 shrink-0 rounded-[2px]" style={built ? { background: rgb(colourBlind ? meta.cbColor : meta.color) } : { border: `1.5px dashed ${rgb(colourBlind ? meta.cbColor : meta.color)}` }} />
                <span className="min-w-0">
                  <span className="block text-[11px] text-white/85 truncate">{m.label}</span>
                  <span className="block mono text-[9.5px] text-white/40">{meta.label} · {size} · {built ? `built ${m.metadata.builtYear}` : `planned ${m.metadata.builtYear}`}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-1.5 text-[9.5px] text-white/30 leading-snug">Block models to show what and where, not designs. Sizes are measured from the drawn shape. Trees are drawn young at first and grow over the decade.</div>
    </div>
  );
}

const ATMOS: Record<string, { label: string; icon: any; css: string; tone: string }> = {
  heatwave: { label: "Heatwave", icon: Flame, css: "linear-gradient(180deg, rgba(251,146,60,0.20), rgba(239,68,68,0.06) 55%, transparent)", tone: "text-orange-300" },
  haze: { label: "Haze", icon: Wind, css: "linear-gradient(180deg, rgba(180,170,150,0.34), rgba(180,170,150,0.20))", tone: "text-stone-200" },
  heavy_rain: { label: "Monsoon rain", icon: CloudRain, css: "linear-gradient(180deg, rgba(56,100,160,0.26), rgba(30,58,100,0.10))", tone: "text-sky-300" },
  oil_price_spike: { label: "Oil price spike", icon: Fuel, css: "", tone: "text-amber-300" },
  pandemic: { label: "Pandemic", icon: Activity, css: "linear-gradient(180deg, rgba(10,12,16,0.30), rgba(10,12,16,0.12))", tone: "text-white/70" },
  grid_carbon_spike: { label: "Grid carbon spike", icon: Zap, css: "", tone: "text-amber-300" },
  mrt_loop_closure: { label: "Circle Line loop closed", icon: TrainFront, css: "", tone: "text-signal-300" },
};

export const shockActive = (s: Shock, year: number) => year >= s.startYear && year < s.startYear + s.durationYears;

/** Sky tint + label chips for the stress tests active in the shown year. Purely visual. */
export function ShockAtmosphere({ shocks, year }: { shocks: Shock[]; year: number }) {
  const active = shocks.filter((s) => shockActive(s, year));
  if (!active.length) return null;
  return (
    <>
      {active.map((s, i) => (ATMOS[s.type]?.css ? <div key={i} aria-hidden className="absolute inset-0 pointer-events-none z-[5] transition-opacity duration-700" style={{ background: ATMOS[s.type].css }} /> : null))}
      <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex gap-1.5 pointer-events-none" role="status">
        {active.map((s, i) => {
          const a = ATMOS[s.type];
          const Icon = a?.icon ?? Activity;
          return (
            <span key={i} className={`v2-panel flex items-center gap-1.5 px-2 h-7 text-[11px] ${a?.tone ?? "text-white/70"}`}>
              <Icon size={12} /> {a?.label ?? s.type} · {s.startYear}–{s.startYear + s.durationYears - 1}
            </span>
          );
        })}
      </div>
    </>
  );
}

/** New change types: one click turns the drawn shape into a bus stop, hub, green street, pricing zone or (speculative) MRT station. */
export function KindPicker({ geometry, year, speculative, onSpeculativeChange, money, onPick }: { geometry: ModifierGeometry; year: number; speculative: boolean; onSpeculativeChange: (b: boolean) => void; money: (usd: number) => string; onPick: (m: WorldModifier) => void }) {
  const fits = KIND_PRESETS.filter((p) => p.geometry.includes(geometry.type));
  const shape = geometry.type === "Point" ? "point" : geometry.type === "LineString" ? "corridor" : "zone";
  return (
    <div className="v2-panel p-4 w-[min(92vw,380px)] shrink-0">
      <div className="mono text-[9.5px] uppercase tracking-wider text-white/40 mb-1">Or make this {shape} a…</div>
      {fits.filter((p) => !p.speculative || speculative).length === 0 && <div className="text-[11px] text-white/40">No ready-made type fits a {shape}. Use the options below.</div>}
      <div className="grid gap-1.5">
        {fits.filter((p) => !p.speculative || speculative).map((p) => {
          const meta = KIND_META[p.kind as ModifierKind];
          return (
            <button type="button" key={p.kind} onClick={() => onPick(buildKindModifier(p.kind, geometry, year))} className="text-left rounded-[4px] border border-line hover:border-white/30 px-2.5 py-1.5">
              <span className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-white/90">{meta.label}</span>
                <span className="mono text-[10px] text-white/50">{money(p.capexUsd(geometry))} · {p.confidence}</span>
              </span>
              <span className="block text-[10.5px] text-white/50 leading-snug mt-0.5">{meta.plain}</span>
              <span className="block text-[10px] text-white/35 leading-snug mt-0.5">{p.assumption}</span>
            </button>
          );
        })}
      </div>
      {fits.some((p) => p.speculative) && (
        <label className="mt-2 flex items-start gap-2 text-[10.5px] text-white/55 cursor-pointer">
          <input type="checkbox" checked={speculative} onChange={(e) => onSpeculativeChange(e.target.checked)} className="mt-0.5" />
          <span>Speculative options (new MRT station). Results are a rough what-if, not an estimate.</span>
        </label>
      )}
    </div>
  );
}
