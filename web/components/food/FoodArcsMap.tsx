"use client";

// Where Singapore's food comes from, drawn as lines running into Singapore, and what a cut does
// to them. Line width is the source's share of that food's normal supply. Under a cut, the cut
// source thins and the others thicken by what the shock model says they would have to deliver.
//
// Self-contained: every share comes from lib/food/sgImports.ts through lib/food/foodArcs.ts.
// The basemap is the same keyless dark canvas tile set the Hanoi map uses. If the browser has no
// WebGL the same lines are drawn as an SVG.

import { useEffect, useMemo, useState } from "react";
import DeckGL from "@deck.gl/react";
import { MapView } from "@deck.gl/core";
import { BitmapLayer, PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import { TileLayer, TripsLayer } from "@deck.gl/geo-layers";
import { Label } from "@/components/v2/ui";
import { SG_CATEGORIES, SG_CATEGORY_IDS, SG_PRESETS, type SgCategoryId, type SgCut } from "@/lib/food/sgImports";
import {
  CATEGORY_COLOURS, FOOD_ARC_POSITIONS, SINGAPORE_POSITION, arcPath, arcsCaption, bowFor, buildArcSet, drawPosition, mercatorY,
  type FoodArc, type LonLat,
} from "@/lib/food/foodArcs";

export interface FoodArcsMapProps {
  /** Cuts to show. When given, the map follows them and the preset picker is hidden. */
  cuts?: SgCut[];
  /** Extra vegetables from rooftop farms, tonnes a year. */
  extraLocalVegT?: number;
  /** One of the ids in SG_PRESETS. Without `cuts` it is the test shown first; with `cuts` it names them. */
  presetId?: string;
  className?: string;
  /** Height of the map in pixels. */
  height?: number;
}

type Tag = "measured" | "modelled" | "assumed";
function BasisTag({ kind }: { kind: Tag }) {
  const tone = kind === "modelled" ? "text-sky-300 border-sky-400/30" : kind === "assumed" ? "text-warn-300 border-warn-400/30" : "text-signal-300 border-signal-300/30";
  return <span className={`mono inline-flex shrink-0 items-center rounded-[3px] border px-1 py-[1px] text-[8.5px] uppercase tracking-wider ${tone}`}>{kind}</span>;
}

type Pick = "all" | SgCategoryId;
type Rgb = [number, number, number];
const RED: Rgb = [248, 113, 113];
const n1 = (v: number) => (Math.round(v * 10) / 10).toLocaleString("en-SG");
const css = (c: Rgb, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

const VIEWS = {
  region: { longitude: 104, latitude: 13, zoom: 2.9, pitch: 0, bearing: 0 },
  all: { longitude: 104, latitude: 8, zoom: 0.9, pitch: 0, bearing: 0 },
};

interface Drawn { arc: FoodArc; path: LonLat[]; timestamps: number[]; colour: Rgb; tooltip: string }

const STEPS = 40, LOOP_MS = 1000, TRAIL_MS = 260;

function draw(arcs: FoodArc[]): Drawn[] {
  return arcs.filter((a) => a.shape === "arc" && a.from).map((a) => {
    const path = arcPath(a.from as LonLat, a.to, bowFor(a.category), STEPS);
    return { arc: a, path, timestamps: path.map((_, i) => (i / STEPS) * LOOP_MS), colour: CATEGORY_COLOURS[a.category], tooltip: a.tooltip };
  });
}

/** Radius in pixels of the ring that stands for "all other countries" of one food. */
const ringRadius = (category: SgCategoryId) => 15 + SG_CATEGORY_IDS.indexOf(category) * 7;
/** Radius in pixels of the dot that stands for local farms: its area follows the share. */
const dotRadius = (sharePct: number) => (sharePct > 0 ? 2.5 + Math.sqrt(sharePct) * 1.5 : 0);

function hasWebGL2(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

// ── SVG version ──────────────────────────────────────────────────────────────────────────────

const BOX = { west: 62, east: 150, south: -14, north: 44 };
const SVG_W = 800;
const PX = SVG_W / (BOX.east - BOX.west);
const SVG_H = Math.round((mercatorY(BOX.north) - mercatorY(BOX.south)) * PX);
const sx = (lon: number) => (lon - BOX.west) * PX;
const sy = (lat: number) => (mercatorY(BOX.north) - mercatorY(lat)) * PX;
const inBox = (p: LonLat) => p[0] >= BOX.west && p[0] <= BOX.east && p[1] >= BOX.south && p[1] <= BOX.north;

function SvgArcs({ drawn, rings, dots, height, still }: { drawn: Drawn[]; rings: FoodArc[]; dots: FoodArc[]; height: number; still: boolean }) {
  const [sgx, sgy] = [sx(SINGAPORE_POSITION[0]), sy(SINGAPORE_POSITION[1])];
  const d = (path: LonLat[]) => path.map((p, i) => `${i ? "L" : "M"}${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(" ");
  const labels = new Map<string, { x: number; y: number; text: string }>();
  for (const it of drawn) {
    if (labels.has(it.arc.sourceId)) continue;
    const start = it.path[0];
    if (inBox(start)) labels.set(it.arc.sourceId, { x: sx(start[0]), y: sy(start[1]) - 8, text: it.arc.sourceLabel });
    else {
      const first = it.path.find(inBox);
      if (first) labels.set(it.arc.sourceId, { x: Math.max(70, Math.min(SVG_W - 70, sx(first[0]))), y: Math.max(14, Math.min(SVG_H - 8, sy(first[1]) - 8)), text: `from ${it.arc.sourceLabel}, off this map` });
    }
  }
  const lons = [70, 80, 90, 100, 110, 120, 130, 140], lats = [-10, 0, 10, 20, 30, 40];
  return (
    <svg viewBox={`0 0 ${SVG_W} ${SVG_H}`} preserveAspectRatio="xMidYMid meet" style={{ height, width: "100%", background: "#0b0e13" }} role="img" aria-label="Lines from each source country to Singapore. Line width is the share of supply.">
      <defs><clipPath id="food-arcs-clip"><rect x={0} y={0} width={SVG_W} height={SVG_H} /></clipPath></defs>
      {lons.map((l) => <line key={`x${l}`} x1={sx(l)} x2={sx(l)} y1={0} y2={SVG_H} stroke="rgba(255,255,255,0.05)" />)}
      {lats.map((l) => <line key={`y${l}`} x1={0} x2={SVG_W} y1={sy(l)} y2={sy(l)} stroke={l === 0 ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.05)"} />)}
      <text x={6} y={sy(0) - 4} fontSize={9} fill="rgba(255,255,255,0.3)">equator</text>
      <g clipPath="url(#food-arcs-clip)" fill="none" strokeLinecap="round">
        {drawn.filter((it) => it.arc.status !== "same" && it.arc.widthBefore > 0).map((it) => (
          <path key={`g${it.arc.id}`} d={d(it.path)} stroke={it.arc.cutShare > 0 ? css(RED, 0.4) : "rgba(255,255,255,0.18)"} strokeWidth={it.arc.widthBefore} />
        ))}
        {drawn.filter((it) => it.arc.widthAfter > 0).map((it) => (
          <g key={it.arc.id}>
            <path d={d(it.path)} stroke={css(it.colour, 0.55)} strokeWidth={it.arc.widthAfter}><title>{it.tooltip}</title></path>
            {!still && (
              <path d={d(it.path)} stroke={css(it.colour, 0.95)} strokeWidth={Math.max(1.2, it.arc.widthAfter * 0.5)} strokeDasharray="5 22">
                <animate attributeName="stroke-dashoffset" from="27" to="0" dur="1.4s" repeatCount="indefinite" />
              </path>
            )}
          </g>
        ))}
      </g>
      {rings.filter((r) => r.widthAfter > 0).map((r) => (
        <circle key={r.id} cx={sgx} cy={sgy} r={ringRadius(r.category)} fill="none" stroke={css(r.kind === "shortfall" ? RED : CATEGORY_COLOURS[r.category], 0.75)} strokeWidth={Math.min(6, r.widthAfter)} strokeDasharray={r.kind === "shortfall" ? "3 3" : undefined}><title>{r.tooltip}</title></circle>
      ))}
      {dots.map((r) => <circle key={r.id} cx={sgx} cy={sgy} r={dotRadius(r.shareAfter)} fill={css(CATEGORY_COLOURS[r.category], 0.5)}><title>{r.tooltip}</title></circle>)}
      <circle cx={sgx} cy={sgy} r={2} fill="#fff" />
      <text x={sgx + 8} y={sgy + 16} fontSize={11} fill="rgba(255,255,255,0.85)">Singapore</text>
      {[...labels.entries()].map(([id, l]) => <text key={id} x={l.x} y={l.y} fontSize={11} textAnchor="middle" fill="rgba(255,255,255,0.7)">{l.text}</text>)}
    </svg>
  );
}

// ── Component ────────────────────────────────────────────────────────────────────────────────

export default function FoodArcsMap({ cuts, extraLocalVegT = 0, presetId, className = "", height = 420 }: FoodArcsMapProps) {
  const controlled = cuts !== undefined;
  const [ownPreset, setOwnPreset] = useState<string | null>(() => (presetId && SG_PRESETS.some((p) => p.id === presetId) ? presetId : null));
  useEffect(() => { if (presetId && SG_PRESETS.some((p) => p.id === presetId)) setOwnPreset(presetId); }, [presetId]);
  const preset = SG_PRESETS.find((p) => p.id === (controlled ? presetId : ownPreset)) ?? null;
  const activeCuts = useMemo(() => (controlled ? cuts ?? [] : preset?.cuts ?? []), [controlled, cuts, preset]);

  const [pick, setPick] = useState<Pick>("all");
  const [gl, setGl] = useState<boolean | null>(null);
  const [still, setStill] = useState(false);
  const [viewState, setViewState] = useState<any>(VIEWS.region);
  const [time, setTime] = useState(0);

  useEffect(() => {
    setGl(hasWebGL2());
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    setStill(!!mq?.matches);
  }, []);

  useEffect(() => {
    if (!gl || still) return;
    let raf = 0, last = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      if (now - last > 33) { last = now; setTime(((now - t0) * 0.45) % (LOOP_MS + TRAIL_MS)); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [gl, still]);

  const { arcs, result, changed } = useMemo(() => buildArcSet({ cuts: activeCuts, extraLocalVegT }), [activeCuts, extraLocalVegT]);
  const shown = useMemo(() => arcs.filter((a) => pick === "all" || a.category === pick), [arcs, pick]);
  const drawn = useMemo(() => draw(shown), [shown]);
  const rings = useMemo(() => shown.filter((a) => a.shape === "ring"), [shown]);
  const dots = useMemo(() => {
    // One dot per food: local farms plus any extra rooftop farms. Largest first so smaller ones stay visible.
    const by = new Map<SgCategoryId, FoodArc>();
    for (const a of shown) {
      if (a.shape !== "dot") continue;
      const prev = by.get(a.category);
      by.set(a.category, prev ? { ...prev, shareAfter: prev.shareAfter + a.shareAfter, tooltip: `${prev.tooltip} ${a.tooltip}` } : a);
    }
    return [...by.values()].filter((a) => a.shareAfter > 0).sort((a, b) => b.shareAfter - a.shareAfter);
  }, [shown]);

  const staticLayers = useMemo(() => {
    const basemap = new TileLayer({
      id: "food-arcs-basemap",
      data: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      minZoom: 0, maxZoom: 8, tileSize: 256,
      renderSubLayers: (props: any) => {
        const { boundingBox } = props.tile;
        return new (BitmapLayer as any)(props, { data: undefined, image: props.data, bounds: [boundingBox[0][0], boundingBox[0][1], boundingBox[1][0], boundingBox[1][1]], tintColor: [105, 112, 125] });
      },
    });
    const sources = new Map<string, { position: LonLat; label: string }>();
    for (const it of drawn) {
      const position = drawPosition(it.arc.sourceId);
      if (position && !sources.has(it.arc.sourceId)) sources.set(it.arc.sourceId, { position, label: FOOD_ARC_POSITIONS[it.arc.sourceId]?.label ?? it.arc.sourceLabel });
    }
    const places = [...sources.values(), { position: SINGAPORE_POSITION, label: "Singapore" }];
    return [
      basemap,
      new PathLayer({
        id: "food-arcs-before",
        data: drawn.filter((it) => it.arc.status !== "same" && it.arc.widthBefore > 0),
        getPath: (d: Drawn) => d.path,
        getColor: (d: Drawn) => (d.arc.cutShare > 0 ? [...RED, 105] : [255, 255, 255, 46]) as any,
        getWidth: (d: Drawn) => d.arc.widthBefore,
        widthUnits: "pixels", capRounded: true, jointRounded: true, pickable: true,
      }),
      new PathLayer({
        id: "food-arcs-now",
        data: drawn.filter((it) => it.arc.widthAfter > 0),
        getPath: (d: Drawn) => d.path,
        getColor: (d: Drawn) => [...d.colour, 120] as any,
        getWidth: (d: Drawn) => d.arc.widthAfter,
        widthUnits: "pixels", capRounded: true, jointRounded: true, pickable: true,
      }),
      new ScatterplotLayer({
        id: "food-arcs-rings",
        data: rings.filter((r) => r.widthAfter > 0),
        getPosition: () => SINGAPORE_POSITION,
        getRadius: (d: FoodArc) => ringRadius(d.category),
        radiusUnits: "pixels", stroked: true, filled: false,
        getLineColor: (d: FoodArc) => [...(d.kind === "shortfall" ? RED : CATEGORY_COLOURS[d.category]), 190] as any,
        getLineWidth: (d: FoodArc) => Math.min(6, d.widthAfter),
        lineWidthUnits: "pixels", pickable: true,
      }),
      new ScatterplotLayer({
        id: "food-arcs-local",
        data: dots,
        getPosition: () => SINGAPORE_POSITION,
        getRadius: (d: FoodArc) => dotRadius(d.shareAfter),
        radiusUnits: "pixels",
        getFillColor: (d: FoodArc) => [...CATEGORY_COLOURS[d.category], 130] as any,
        pickable: true,
      }),
      new ScatterplotLayer({
        id: "food-arcs-places",
        data: places,
        getPosition: (d: any) => d.position,
        getRadius: 2.5, radiusUnits: "pixels",
        getFillColor: [255, 255, 255, 220],
      }),
      new TextLayer({
        id: "food-arcs-labels",
        data: places,
        getPosition: (d: any) => d.position,
        getText: (d: any) => d.label,
        getSize: 11,
        getColor: [230, 235, 241, 220],
        getPixelOffset: [0, -12],
        fontFamily: "ui-sans-serif, system-ui, sans-serif",
        outlineWidth: 3, outlineColor: [11, 14, 19, 255], fontSettings: { sdf: true },
      }),
    ];
  }, [drawn, rings, dots]);

  const pulseLayers = useMemo(() => {
    if (still) return [];
    const data = drawn.filter((it) => it.arc.widthAfter > 0);
    const half = (LOOP_MS + TRAIL_MS) / 2;
    return [0, half].map((offset, i) => new TripsLayer({
      id: `food-arcs-pulse-${i}`,
      data,
      getPath: (d: Drawn) => d.path,
      getTimestamps: (d: Drawn) => d.timestamps,
      getColor: (d: Drawn) => d.colour as any,
      getWidth: (d: Drawn) => Math.max(1.5, d.arc.widthAfter * 0.6),
      widthUnits: "pixels", capRounded: true, jointRounded: true,
      opacity: 0.95, trailLength: TRAIL_MS, fadeTrail: true,
      currentTime: (time + offset) % (LOOP_MS + TRAIL_MS),
    }));
  }, [drawn, time, still]);

  const rows = result.categories.filter((c) => pick === "all" || c.id === pick);
  const listed = pick === "all" ? [] : arcs.filter((a) => a.category === pick && (a.shareBefore > 0 || a.shareAfter > 0));
  const offMap = drawn.some((it) => { const p = it.path[0]; return p[0] < BOX.west || p[0] > BOX.east; });

  return (
    <div className={`space-y-2 text-[12px] text-white/80 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <Label>Where Singapore&apos;s food comes from</Label>
          <div className="mt-0.5 text-[11px] leading-snug text-white/50">Each line runs from a source country to Singapore. The wider the line, the larger its share of that food.</div>
        </div>
        {changed && <span className="mono shrink-0 rounded-[3px] border border-warn-400/30 px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider text-warn-300">stress test, not a forecast</span>}
      </div>

      <div className="flex flex-wrap gap-1" role="group" aria-label="Food shown">
        <button type="button" className="v2-btn" data-active={pick === "all"} aria-pressed={pick === "all"} onClick={() => setPick("all")}>All foods</button>
        {SG_CATEGORY_IDS.map((id) => (
          <button key={id} type="button" className="v2-btn" data-active={pick === id} aria-pressed={pick === id} onClick={() => setPick(id)}>
            <span className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle" style={{ background: css(CATEGORY_COLOURS[id]) }} aria-hidden />
            {SG_CATEGORIES[id].label}
          </button>
        ))}
      </div>

      {!controlled && (
        <div className="flex flex-wrap gap-1" role="group" aria-label="Test shown">
          <button type="button" className="v2-btn" data-active={ownPreset === null} aria-pressed={ownPreset === null} onClick={() => setOwnPreset(null)} title="Normal supply, nothing cut">No cut</button>
          {SG_PRESETS.map((p) => (
            <button key={p.id} type="button" className="v2-btn" data-active={ownPreset === p.id} aria-pressed={ownPreset === p.id} onClick={() => setOwnPreset(p.id)} title={p.description}>{p.label}</button>
          ))}
        </div>
      )}
      {preset && (
        <div className="rounded-[4px] border border-line bg-black/30 p-2 text-[11px] leading-snug text-white/65">
          <span className={`mono mr-1.5 rounded-[3px] border px-1 py-[1px] text-[8.5px] uppercase tracking-wider ${preset.kind === "past event" ? "border-signal-300/30 text-signal-300" : "border-warn-400/30 text-warn-300"}`}>{preset.kind}</span>
          {controlled ? preset.label : preset.description}
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        <div role="group" aria-label="Map of supply lines from each source country to Singapore. The gap and source figures are given as text beside the map." className="relative min-w-[280px] flex-[3] overflow-hidden rounded-[4px] border border-line bg-[#0b0e13]" style={{ height }}>
          {gl ? (
            <>
              <DeckGL
                views={new MapView({ id: "food-arcs", repeat: true })}
                viewState={viewState}
                onViewStateChange={({ viewState: v }: any) => setViewState(v)}
                controller={{ dragRotate: false, touchRotate: false }}
                layers={[...staticLayers, ...pulseLayers]}
                onError={() => setGl(false)}
                getTooltip={({ object }: any) => (object?.tooltip ? { text: object.tooltip, style: { background: "#0b0e13", color: "#e6ebf1", fontSize: "11px", maxWidth: "260px", border: "1px solid rgba(255,255,255,0.12)", borderRadius: "4px", padding: "6px 8px" } } : null)}
                getCursor={({ isDragging }: any) => (isDragging ? "grabbing" : "grab")}
              />
              <div className="absolute left-2 top-2 flex gap-1">
                <button type="button" className="v2-btn !h-6 bg-black/60" onClick={() => setViewState({ ...VIEWS.region })}>South-East Asia</button>
                <button type="button" className="v2-btn !h-6 bg-black/60" onClick={() => setViewState({ ...VIEWS.all })}>All sources</button>
              </div>
            </>
          ) : (
            <SvgArcs drawn={drawn} rings={rings} dots={dots} height={height} still={still} />
          )}
          {gl === false && <div className="absolute bottom-1.5 left-2 text-[10px] text-white/40">Simple view: this browser cannot draw the full map.</div>}
        </div>

        <div className="min-w-[220px] flex-[2] space-y-2">
          <div>
            <Label>Gap while the cut lasts</Label>
            <div className="mt-1 space-y-1">
              {rows.map((r) => (
                <div key={r.id} className="rounded-[4px] border border-line bg-ink-1/60 px-2 py-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-[11.5px] text-white/85"><span className="inline-block h-2 w-2 rounded-full" style={{ background: css(CATEGORY_COLOURS[r.id]) }} aria-hidden />{r.label}</span>
                    <span className="flex items-center gap-1.5"><span className={`mono text-[12.5px] ${r.gapPct === 0 ? "text-white/45" : r.bufferCoversCut ? "text-warn-300" : "text-red-300"}`}>{r.gapPct === 0 ? "no gap" : `${n1(r.gapPct)}% short`}</span><BasisTag kind="modelled" /></span>
                  </div>
                  {r.gapPct > 0 && (
                    <div className="mt-0.5 text-[10.5px] leading-snug text-white/55">
                      Other sources would need <span className="mono text-white/80">{r.othersIncreasePct == null ? "no source left" : `+${n1(r.othersIncreasePct)}%`}</span>. {r.bufferCoversCut ? "The buffer outlasts the cut." : `The buffer runs out ${n1(r.weeksShort)} weeks before the cut ends.`} <BasisTag kind={r.bufferBasis} />
                    </div>
                  )}
                  {r.coveredByExtraLocalPct > 0 && <div className="mt-0.5 text-[10.5px] leading-snug text-signal-300">Extra local vegetables cover {n1(r.coveredByExtraLocalPct)} points of the loss.</div>}
                </div>
              ))}
            </div>
          </div>

          {listed.length > 0 && (
            <div>
              <Label>{SG_CATEGORIES[pick as SgCategoryId].label}: share by source</Label>
              <div className="mt-1 space-y-0.5">
                {listed.map((a) => (
                  <div key={a.id} className="flex items-baseline justify-between gap-2 text-[11px]" title={a.tooltip}>
                    <span className="min-w-0 truncate text-white/75">{a.sourceLabel}</span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      <span className="mono text-white/85">{n1(a.shareBefore)}%{a.status !== "same" && <span className={a.shareAfter < a.shareBefore ? "text-red-300" : "text-signal-300"}> → {n1(a.shareAfter)}%</span>}</span>
                      <BasisTag kind={a.basis} />
                    </span>
                  </div>
                ))}
              </div>
              <div className="mt-1 text-[10px] leading-snug text-white/40">Percent {listed.find((a) => a.kind === "import")?.unit ?? "of supply"}.{changed ? " The tag is for the figure after the change." : ""}</div>
            </div>
          )}

          <div>
            <Label>How to read it</Label>
            <ul className="mt-1 space-y-0.5 text-[10.5px] leading-snug text-white/55">
              <li>Line width: share of that food&apos;s normal supply. <BasisTag kind="measured" /></li>
              <li>Ring around Singapore: all other countries together. They are not named in the source, so no line is drawn to a place. <BasisTag kind="modelled" /></li>
              <li>Dot on Singapore: local farms.</li>
              {changed && <li>Faint outline: the width before the change. Red outline: a source that is cut.</li>}
              {changed && <li>Thicker lines after a cut show what the other sources would have to deliver to close the gap, not what is certain to arrive. <BasisTag kind="modelled" /></li>}
              {arcs.some((a) => a.kind === "shortfall") && <li>Red ring: supply no source is left to make up.</li>}
              {offMap && <li>{gl ? "Some sources are far from South-East Asia. Press All sources to see them." : "Sources outside this map are named where their line enters it."}</li>}
              <li>Country positions are approximate centre points, used only to place the lines.</li>
            </ul>
          </div>
        </div>
      </div>

      <div className="text-[10.5px] leading-snug text-white/50">{arcsCaption()} Shares may have moved since.</div>
    </div>
  );
}
