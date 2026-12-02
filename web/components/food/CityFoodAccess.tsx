"use client";

// City food access under a warning: who loses reach to a food shop when a heat or heavy-rain
// warning covers part of an India city, and where mobile food vans would restore it.
//
// Self-contained. Give it a city id and it loads the early-warning cells itself from
// /api/next/india-warning (the same route the early-warning panel uses) and the saved
// OpenStreetMap shops from data/food/india_shops.json. If the parent already holds the warning
// cells, pass them as `warningCells` and no request is made.
//
// Every count is computed by lib/food/cityAccess.ts and tagged modelled. Shop positions are
// measured (OpenStreetMap, incomplete). Reach, bands and van rules are assumed and listed.

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2, MapPin, RotateCcw, Truck } from "lucide-react";
import { Label, Segmented } from "@/components/v2/ui";
import type { Scenario, WarningCell, WarningPayload } from "@/lib/next/india/warning";
import {
  ACCESS_PARAMS, HAZARD_LABEL, accessAssumptions, bandNameFor, cellsFromWarning, cityFoodAccess, defaultMinLevel, fmtAccess, maxLevelFor, shopsForCity, warningCellIds,
  type AccessCount, type CityAccessResult, type Hazard, type ShopsCity, type ShopsFile, type VanTarget,
} from "@/lib/food/cityAccess";

export interface CityFoodAccessProps {
  /** City slug from lib/india/cities.ts, for example "bengaluru". */
  cityId: string;
  /** Which warning to test first. Default "heat". */
  hazard?: Hazard;
  /** Forecast as received, or the early-warning layer's what-if (hotter, wetter). Default "forecast". */
  scenario?: Scenario;
  /** Warning cells already loaded by the parent (WarningPayload.cells). When given, nothing is fetched and the scenario switch is hidden. */
  warningCells?: WarningCell[];
  /** Vans on the slider at the start. Default 0. */
  initialVans?: number;
  /** Called when the van sites change, so a parent map can draw them. */
  onVans?: (sites: { cellId: string; lat: number; lng: number }[]) => void;
  className?: string;
}

type Tag = "measured" | "modelled" | "assumed";
function BasisTag({ kind }: { kind: Tag }) {
  const tone = kind === "modelled" ? "text-sky-300 border-sky-400/30" : kind === "assumed" ? "text-warn-300 border-warn-400/30" : "text-signal-300 border-signal-300/30";
  return <span className={`mono inline-flex shrink-0 items-center rounded-[3px] border px-1 py-[1px] text-[8.5px] uppercase tracking-wider ${tone}`}>{kind}</span>;
}

const pct = (s: number) => (s > 0 && s < 0.01 ? "<1%" : `${Math.round(s * 100)}%`);

function Figure({ c, r, tone = "default", sub }: { c: AccessCount; r: CityAccessResult; tone?: "default" | "bad" | "good" | "warn"; sub?: string }) {
  const color = tone === "bad" ? "text-red-300" : tone === "good" ? "text-signal-300" : tone === "warn" ? "text-warn-300" : "text-white";
  return (
    <div className="min-w-0 rounded-[4px] border border-line bg-ink-1/60 p-2">
      <div className="flex items-start justify-between gap-1.5">
        <span className="text-[10.5px] leading-snug text-white/55">{c.label}</span>
        <BasisTag kind={c.basis} />
      </div>
      <div className={`mono mt-1 text-[17px] leading-none ${color}`}>{fmtAccess(c.value, r)}</div>
      <div className="mt-1 text-[10.5px] leading-snug text-white/45">{pct(c.share)} of the city{sub ? ` · ${sub}` : ""}</div>
    </div>
  );
}

/** Small grid picture: warning cells shaded, mapped shops as faint dots, van sites numbered. The lists below say the same in words. */
function MiniMap({ cells, warn, shops, result, cityName }: { cells: WarningCell[]; warn: Set<string>; shops: ShopsCity; result: CityAccessResult; cityName: string }) {
  const rows = Math.max(...cells.map((c) => c.row)) + 1, cols = Math.max(...cells.map((c) => c.col)) + 1;
  const W = 300, s = W / cols, H = rows * s;
  const b = { south: Math.min(...cells.map((c) => c.bounds.south)), north: Math.max(...cells.map((c) => c.bounds.north)), west: Math.min(...cells.map((c) => c.bounds.west)), east: Math.max(...cells.map((c) => c.bounds.east)) };
  const X = (lng: number) => ((lng - b.west) / (b.east - b.west)) * W, Y = (lat: number) => H - ((lat - b.south) / (b.north - b.south)) * H;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none rounded-[4px] border border-line bg-black/40" role="img" aria-label={`${cityName}: ${warn.size} grid cells under the warning, ${shops.count} mapped food shops and ${result.vans.length} van sites. North is up.`}>
      <g shapeRendering="crispEdges">
        {cells.map((c) => (
          <rect key={c.id} x={c.col * s} y={(rows - 1 - c.row) * s} width={s} height={s} fill={c.likelyWater ? "#06080b" : warn.has(c.id) ? "rgba(248,113,113,.38)" : "rgba(255,255,255,.035)"} stroke="rgba(6,8,11,.9)" strokeWidth=".3" />
        ))}
      </g>
      <g fill="rgba(94,234,212,.75)">{(shops.shops as number[][]).map((p, i) => <circle key={i} cx={X(p[0])} cy={Y(p[1])} r=".9" />)}</g>
      {result.vans.map((v) => (
        <g key={v.order}>
          <circle cx={X(v.lng)} cy={Y(v.lat)} r="6.5" fill="rgba(6,8,11,.85)" stroke="#fcd34d" strokeWidth="1.1" />
          <text x={X(v.lng)} y={Y(v.lat) + 2.8} textAnchor="middle" fontSize="7.5" fontWeight="700" fill="#fcd34d">{v.order}</text>
        </g>
      ))}
    </svg>
  );
}

export default function CityFoodAccess({ cityId, hazard: hazard0 = "heat", scenario: scenario0 = "forecast", warningCells, initialVans = 0, onVans, className = "" }: CityFoodAccessProps) {
  const [hazard, setHazard] = useState<Hazard>(hazard0);
  const [scenario, setScenario] = useState<Scenario>(scenario0);
  const [minLevel, setMinLevel] = useState<number>(defaultMinLevel(hazard0));
  const [vans, setVans] = useState(Math.max(0, Math.min(ACCESS_PARAMS.maxVans.value, Math.round(initialVans))));
  const [target, setTarget] = useState<VanTarget>("lost");
  const [payload, setPayload] = useState<WarningPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [shopsFile, setShopsFile] = useState<ShopsFile | null>(null);
  const [shopsError, setShopsError] = useState<string | null>(null);

  // Shops: one saved file for all cities, loaded only when this panel is opened.
  useEffect(() => {
    let gone = false;
    import("@/data/food/india_shops.json")
      .then((m) => { if (!gone) setShopsFile(((m as { default?: unknown }).default ?? m) as unknown as ShopsFile); })
      .catch(() => { if (!gone) setShopsError("The saved shop file could not be loaded. Run: npx tsx scripts/fetch-food-india-shops.ts"); });
    return () => { gone = true; };
  }, []);

  // Warning cells: from the parent, or from the early-warning route.
  useEffect(() => {
    if (warningCells) return;
    const ctrl = new AbortController();
    setLoading(true); setLoadError(null);
    fetch(`/api/next/india-warning?city=${encodeURIComponent(cityId)}&scenario=${scenario}`, { signal: ctrl.signal })
      .then(async (r) => {
        const data = await r.json().catch(() => null);
        if (!r.ok) throw new Error(typeof data?.error === "string" ? data.error : `The early-warning service answered with an error (${r.status}).`);
        setPayload(data as WarningPayload);
      })
      .catch((e) => { if (!ctrl.signal.aborted) { setPayload(null); setLoadError(e instanceof Error ? e.message : "The early-warning data could not be loaded."); } })
      .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [cityId, scenario, warningCells, attempt]);

  useEffect(() => { setMinLevel(defaultMinLevel(hazard)); }, [hazard]);

  const cells = warningCells ?? payload?.cells ?? null;
  const shops = useMemo(() => (shopsFile ? shopsForCity(shopsFile, cityId) : null), [shopsFile, cityId]);
  const accessCells = useMemo(() => (cells ? cellsFromWarning(cells) : null), [cells]);
  const warnIds = useMemo(() => (cells ? warningCellIds(cells, hazard, minLevel) : []), [cells, hazard, minLevel]);
  const warnSet = useMemo(() => new Set(warnIds), [warnIds]);
  const result = useMemo(
    () => (accessCells && shops ? cityFoodAccess({ cells: accessCells, shops: shops.shops as number[][], warningCellIds: warnIds, vans, vanTarget: target }) : null),
    [accessCells, shops, warnIds, vans, target],
  );

  const vanKey = result ? result.vans.map((v) => v.cellId).join(",") : "";
  useEffect(() => {
    if (onVans && result) onVans(result.vans.map((v) => ({ cellId: v.cellId, lat: v.lat, lng: v.lng })));
    // Only when the set of sites changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vanKey]);

  const cityName = payload?.city.name ?? shops?.name ?? cityId;
  const levels = Array.from({ length: maxLevelFor(hazard) }, (_, i) => i + 1);
  const assumptions = useMemo(() => accessAssumptions(), []);

  return (
    <div className={`space-y-3 text-[12px] text-white/80 ${className}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <Label>Food shops under a warning</Label>
          <div className="mt-0.5 text-[11px] leading-snug text-white/50">Who loses reach to a food shop when part of {cityName} is under a warning, and where mobile food vans help most.</div>
        </div>
        <span className="mono shrink-0 rounded-[3px] border border-warn-400/30 px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider text-warn-300">screening estimate</span>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-16 text-[10px] text-white/45">Warning</span>
          <Segmented<Hazard> options={[{ id: "heat", label: "Heat" }, { id: "flood", label: "Heavy rain" }]} value={hazard} onChange={setHazard} />
        </div>
        {!warningCells && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-16 text-[10px] text-white/45">Weather</span>
            <Segmented<Scenario>
              options={[
                { id: "forecast", label: "Forecast", title: "Forecast model values as received" },
                { id: "hotter", label: "Hotter", title: "What-if: every day 2 °C hotter. Not a forecast." },
                { id: "wetter", label: "Wetter", title: "What-if: every day's rain multiplied by 1.5. Not a forecast." },
              ]}
              value={scenario} onChange={setScenario}
            />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-16 text-[10px] text-white/45">Counts from</span>
          <div className="inline-flex flex-wrap gap-1">
            {levels.map((l) => (
              <button key={l} type="button" className="v2-btn" data-active={minLevel === l} aria-pressed={minLevel === l} onClick={() => setMinLevel(l)} title={`Cells at band "${bandNameFor(hazard, l)}" or above count as under the warning`}>
                {bandNameFor(hazard, l)}{l < levels.length ? " and above" : ""}
              </button>
            ))}
          </div>
          <BasisTag kind="assumed" />
        </div>
      </div>

      {loading && <div role="status" className="flex items-center gap-2 text-[11px] text-white/55"><Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> Loading the warning cells for {cityName}</div>}
      {loadError && (
        <div role="alert" className="space-y-1.5 rounded-[4px] border border-red-400/30 bg-red-500/5 p-2 text-[11px] leading-snug text-red-200">
          <div className="flex items-start gap-1.5"><AlertTriangle size={13} className="mt-[1px] shrink-0" aria-hidden /> {loadError}</div>
          <button type="button" className="v2-btn" onClick={() => setAttempt((a) => a + 1)}><RotateCcw size={11} aria-hidden /> Try again</button>
        </div>
      )}
      {shopsError && <div className="rounded-[4px] border border-red-400/30 bg-red-500/5 p-2 text-[11px] leading-snug text-red-200">{shopsError}</div>}
      {shopsFile && !shops && <div className="rounded-[4px] border border-warn-400/30 bg-warn-400/5 p-2 text-[11px] leading-snug text-warn-300">No shops have been saved for this city yet. Run: npx tsx scripts/fetch-food-india-shops.ts {cityId}</div>}
      {payload?.stale && <div className="text-[10.5px] leading-snug text-warn-300">The forecast is {payload.ageMinutes} minutes old because the weather service did not answer.</div>}

      {result && cells && shops && (
        <>
          <div className="rounded-[4px] border border-warn-400/25 bg-warn-400/5 p-2 text-[11px] leading-snug text-white/75">
            <span className="text-warn-300">Read this first.</span> The shops are the ones volunteers have put on OpenStreetMap. In Indian cities many small shops and markets are missing and ration shops are almost never marked ({shops.byType?.ration ?? 0} found here). Use the numbers to compare areas and responses, not as a count of people going without food.
          </div>

          {result.unit === "km2" && (
            <div className="flex items-start gap-1.5 text-[10.5px] leading-snug text-white/50">
              <BasisTag kind="assumed" />
              <span>There is no population figure for each grid cell, so results count land area in km², not people. A crowded square kilometre counts the same as an empty one.</span>
            </div>
          )}

          <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
            <Figure c={result.lostReach} r={result} tone={result.lostReach.value > 0 ? "bad" : "default"} sub="nearest shop is in the warning area, no other in reach" />
            <Figure c={result.withAlternative} r={result} tone="warn" sub="a longer walk, but possible" />
            <Figure c={result.restoredByVans} r={result} tone={result.restoredByVans.value > 0 ? "good" : "default"} sub={`${result.vans.length} ${result.vans.length === 1 ? "van" : "vans"} placed`} />
            <Figure c={result.stillWithoutReach} r={result} tone={result.stillWithoutReach.value > 0 ? "bad" : "default"} />
            <Figure c={result.noShopInReach} r={result} sub="mostly unmapped shops, see the note above" />
            <Figure c={result.withReachDuringWarning} r={result} />
          </div>

          <div className="text-[10.5px] leading-snug text-white/45">
            {result.warningCells} of {result.cellsCounted} grid cells are under the {HAZARD_LABEL[hazard].toLowerCase()} warning at &quot;{bandNameFor(hazard, minLevel)}&quot; or above. {result.shopsInWarning} of {result.shopsUsed} mapped shops are inside them. Reach is {result.params.reachKm} km in a straight line.
          </div>

          <div className="space-y-1.5 rounded-[4px] border border-line bg-ink-1/60 p-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="cfa-vans" className="flex items-center gap-1.5 text-[11.5px] text-white/85"><Truck size={13} aria-hidden /> Mobile food vans or mobile ration shops</label>
              <span className="mono text-[13px] text-white">{vans}</span>
            </div>
            <input id="cfa-vans" type="range" min={0} max={ACCESS_PARAMS.maxVans.value} step={1} value={vans} onChange={(e) => setVans(Number(e.target.value))} className="w-full accent-[#5eead4]" aria-valuetext={`${vans} vans`} />
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] text-white/45">Place vans for</span>
              <Segmented<VanTarget>
                options={[
                  { id: "lost", label: "People who lose reach", title: "People whose only shops in reach are inside the warning area" },
                  { id: "lost_or_unmapped", label: "Also unmapped areas", title: "Also people inside the warning area with no mapped shop in reach. Many of these have shops that are simply not on the map." },
                ]}
                value={target} onChange={setTarget} size="xs"
              />
            </div>
            <div className="text-[10.5px] leading-snug text-white/45">Each van is parked at the centre of the grid cell where it brings food within {result.params.vanReachKm} km of the most people not yet served. Vans have no capacity limit here.</div>
          </div>

          <MiniMap cells={cells} warn={warnSet} shops={shops} result={result} cityName={cityName} />
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-white/50">
            <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-[1px] bg-red-400/40" aria-hidden /> under the warning</span>
            <span className="inline-flex items-center gap-1"><span className="inline-block h-1.5 w-1.5 rounded-full bg-signal-300" aria-hidden /> mapped food shop</span>
            <span className="inline-flex items-center gap-1"><span className="mono inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border border-warn-300 text-[8px] text-warn-300" aria-hidden>1</span> van site, in order placed</span>
          </div>

          <div>
            <Label>Where the vans go</Label>
            {result.vans.length === 0 ? (
              <div className="mt-1 text-[11px] leading-snug text-white/50">{vans === 0 ? "No vans placed. Move the slider." : "No van site would restore reach for anyone. Nobody the vans are meant for is left without reach."}</div>
            ) : (
              <ol className="mt-1 space-y-1">
                {result.vans.map((v) => (
                  <li key={v.order} className="flex items-start gap-2 rounded-[4px] border border-line bg-ink-1/40 px-2 py-1.5 text-[11px] leading-snug">
                    <span className="mono mt-[1px] inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-warn-300 text-[9px] text-warn-300">{v.order}</span>
                    <span className="min-w-0 flex-1">
                      <span className="text-white/85">Cell {v.cellId}</span>
                      <span className="mono text-white/45"> · {v.lat.toFixed(4)}, {v.lng.toFixed(4)}</span>
                      <span className="block text-white/55">Restores reach for {fmtAccess(v.restored, result)}{v.inWarningCell ? ". Parked inside the warning area." : ". Parked just outside the warning area."}</span>
                    </span>
                    <a className="shrink-0 text-white/45 hover:text-white" href={`https://www.openstreetmap.org/?mlat=${v.lat}&mlon=${v.lng}#map=15/${v.lat}/${v.lng}`} target="_blank" rel="noreferrer" title="Open this spot on OpenStreetMap" aria-label={`Open van site ${v.order} on OpenStreetMap`}><MapPin size={13} aria-hidden /></a>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div>
            <Label>In plain words</Label>
            <ul className="mt-1 space-y-1 text-[11px] leading-snug text-white/70">{result.explanation.map((t, i) => <li key={i}>{t}</li>)}</ul>
          </div>

          <div>
            <Label>Limits</Label>
            <ul className="mt-1 list-disc space-y-1 pl-4 text-[10.5px] leading-snug text-white/55">{result.caveats.map((t, i) => <li key={i}>{t}</li>)}</ul>
          </div>

          <details className="text-[10.5px] text-white/60">
            <summary className="cursor-pointer select-none text-white/70">Data ledger</summary>
            <div className="mt-1.5 space-y-1.5 leading-snug">
              <div className="flex items-start gap-1.5"><BasisTag kind="measured" /><span>Food shops: {shops.count.toLocaleString("en-IN")} points from OpenStreetMap for {shops.name}, fetched {shops.fetchedAt.slice(0, 10)}{shops.osmDataTimestamp ? ` (map data as of ${String(shops.osmDataTimestamp).slice(0, 10)})` : ""}. {Object.entries(shops.byType ?? {}).filter(([, n]) => n > 0).map(([t, n]) => `${t} ${n}`).join(", ")}. {shopsFile?.attribution}. Licence: {shopsFile?.licence}.</span></div>
              <div className="flex items-start gap-1.5"><BasisTag kind="modelled" /><span>Warning cells: HELIOS early-warning screening grid{payload ? `, ${payload.source.name}, generated ${payload.generatedAt.slice(0, 16).replace("T", " ")} UTC` : ", supplied by the page"}. Forecast model data, not an official warning.</span></div>
              <div className="flex items-start gap-1.5"><BasisTag kind={result.unitBasis} /><span>Counting unit: {result.unitLabel}. {result.unitNote}</span></div>
              <div className="flex items-start gap-1.5"><BasisTag kind="modelled" /><span>All counts on this panel are computed from the items above and the assumptions below.</span></div>
              {assumptions.map((a) => (
                <div key={a.key} className="flex items-start gap-1.5"><BasisTag kind="assumed" /><span><span className="mono text-white/75">{a.value} {a.unit}</span>. {a.note}</span></div>
              ))}
              {shopsFile?.caveats?.map((t, i) => <div key={i} className="flex items-start gap-1.5"><span className="mono shrink-0 text-white/35">note</span><span>{t}</span></div>)}
            </div>
          </details>
        </>
      )}
    </div>
  );
}
