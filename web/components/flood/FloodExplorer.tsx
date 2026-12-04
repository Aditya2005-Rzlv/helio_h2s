"use client";

// HELIOS flood page: two past floods re-run on a grid, for a city flood planner.
//
// Reads the stored simulation through /api/flood/sim (index, case, gauges) and its images through
// /api/flood/sim/file. Three further sources are optional overlays and are left out without a
// message when their request fails: Earth Engine layers (/api/earth), resident reports
// (/api/next/reports) and live feeds (/api/flood/live). Nothing on the page is computed in the
// browser except differences between stored figures and the 3D columns decoded from a depth image.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import MapInWords, { PageSkipLinks } from "@/components/next/MapInWords";
import { floodWords } from "@/lib/next/mapWords";
import Link from "next/link";
import type { LiveFlood } from "@/lib/flood/live";
import type { PublicReport } from "@/lib/next/reports/rules";
import FloodMap, { MAX_COLUMNS, type ColumnsInfo, type MapImage, type MapPoint } from "./FloodMap";
import FoodAccessCard from "./FoodAccessCard";
import PeopleCard, { warningFor } from "./PeopleCard";
import { blockStateAt, planBlocks, validPeopleFile, type ChannelId, type PeopleFile } from "@/lib/flood/people";
import { AssumptionsPanel, Card, KindTag, LivePanel, SkillPanel, WhatIfTable } from "./FloodPanels";
import { PLANNING_KIND, depthStepFrom, fmtNumber, fmtOffset, fmtStamp, placeIdFor, type Bounds, type FloodCase, type FloodGauges, type FloodIndex, type IndexCase } from "./simShared";
import WorldSwitcher from "@/components/v2/WorldSwitcher";
import ChainCard, { STATE_PAINT } from "@/components/flood/ChainCard";
import { blockCounts, buildChain, dominantState, PERSON_STATES } from "@/lib/cascade/chain";
import { landCoverFor } from "@/lib/cascade/inputs";
import cascadeSettings from "@/data/assumptions/cascade.json";
import floodPeopleSettings from "@/data/assumptions/flood_people.json";
import { countryName } from "@/lib/flood/people";

type View = "frames" | "max" | "whatif";
type Agreement = "off" | "simulation" | "flat_fill";
const REPORT_HOURS = 168;
const EXAGGERATIONS = [50, 150, 300];
const MAX_PEOPLE_BLOCKS = 300;
const FOOD_STOCK_DAYS = (cascadeSettings as unknown as { household_food_stock_days: { value: number } }).household_food_stock_days.value;
const SHELTER_SHARE = (country: string): number => {
  const t = (floodPeopleSettings as unknown as { share_of_evacuees_using_public_shelter: Record<string, number | string> }).share_of_evacuees_using_public_shelter;
  const v = t[countryName(country)] ?? t.DEFAULT;
  return typeof v === "number" ? v : 0.5;
};
const PEOPLE_PAINT: Record<"rescue" | "inWater" | "away" | "dry", [number, number, number]> = { rescue: [244, 63, 94], inWater: [251, 146, 60], away: [94, 234, 212], dry: [148, 163, 184] };

interface EarthAnswer {
  place?: { overlays?: { flood?: { image: string; bounds: number[] } }; layers?: { flood?: { event?: string; source?: string; flooded_km2?: number; limits?: string; scene_dates_during?: string[] } } };
  history?: { overlays?: { flood_events?: { image: string; bounds: number[] } }; facts?: { label: string; value: string; source: string }[]; limits?: string };
}

async function getJson<T>(url: string, signal: AbortSignal, allow404 = false): Promise<T | null> {
  try {
    const res = await fetch(url, { signal, cache: "no-store" });
    if (!res.ok && !(allow404 && res.status === 404)) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

const asBounds = (b: unknown): Bounds | null => (Array.isArray(b) && b.length === 4 && b.every((x) => typeof x === "number" && Number.isFinite(x)) ? (b as Bounds) : null);
const rgb = (c: number[]) => `rgb(${c[0]},${c[1]},${c[2]})`;

// Colours the simulation exporter paints into its images (export_app.py); used for the legends only.
const PAINT = { observed: [230, 60, 130], notScored: [120, 120, 120], hit: [40, 160, 90], miss: [235, 160, 30], falseAlarm: [200, 60, 60], shallower: [20, 160, 110], deeper: [215, 70, 40] };

const Swatch = ({ colour, children }: { colour: number[]; children: React.ReactNode }) => (
  <span className="inline-flex items-center gap-1"><span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-[2px]" style={{ background: rgb(colour) }} />{children}</span>
);

function Toggle({ on, onChange, children, disabled, title }: { on: boolean; onChange: (v: boolean) => void; children: React.ReactNode; disabled?: boolean; title?: string }) {
  return <button type="button" className="v2-btn !h-7 disabled:opacity-40" aria-pressed={on} data-active={on} disabled={disabled} title={title} onClick={() => onChange(!on)}>{children}</button>;
}

function CasePicker({ cases, picked, onPick }: { cases: IndexCase[]; picked: string | null; onPick: (id: string) => void }) {
  return (
    <div role="group" aria-label="Flood case" className="grid gap-2 sm:grid-cols-2">
      {cases.map((c) => {
        const ready = c.status === "ready";
        return (
          <button key={c.id} type="button" aria-pressed={picked === c.id} onClick={() => onPick(c.id)} className={`rounded-[6px] border p-3 text-left transition-colors ${picked === c.id ? "border-teal-300/60 bg-teal-300/[0.07]" : "border-white/10 bg-white/[0.02] hover:border-white/30"}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-[15px] font-semibold">{c.name}{c.country ? `, ${c.country}` : ""}</span>
              <span className={`rounded-[3px] border px-1.5 py-[1px] text-[10px] uppercase tracking-wide ${ready ? "border-emerald-400/40 text-emerald-300" : "border-amber-400/40 text-amber-300"}`}>{ready ? "simulated" : "not built"}</span>
            </div>
            {ready && c.time ? (
              <div className="mt-1 text-[11.5px] leading-snug text-white/60">
                Flood of {fmtStamp(c.time.start.local).split(",")[0]} to {fmtStamp(c.time.end.local).split(",")[0]}{typeof c.frame_count === "number" ? `, ${c.frame_count} time steps` : ""}.
                {c.headline && typeof c.headline.simulation_csi === "number" && typeof c.headline.flat_fill_csi === "number" && (
                  <span className="mt-0.5 block">Overlap with the satellite map ({c.headline.satellite}), 0 to 1: simulation <span className="mono text-white/85">{c.headline.simulation_csi.toFixed(3)}</span>, simple flat fill <span className="mono text-white/85">{c.headline.flat_fill_csi.toFixed(3)}</span>.</span>
                )}
              </div>
            ) : (
              <div className="mt-1 text-[11.5px] leading-snug text-white/55">Not built: the simulation for this case has not been run, so there is no map or score to show.</div>
            )}
          </button>
        );
      })}
    </div>
  );
}

export default function FloodExplorer({ initialCase, place }: { initialCase?: string; place?: string } = {}) {
  const [index, setIndex] = useState<FloodIndex | null | "failed">(null);
  const [caseId, setCaseId] = useState<string | null>(initialCase ?? null);
  const [found, setFound] = useState<FloodCase | null | "failed">(null);
  const [gauges, setGauges] = useState<FloodGauges | null>(null);

  const [view, setView] = useState<View>("frames");
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [scenario, setScenario] = useState<string | null>(null);
  const [whatIfMap, setWhatIfMap] = useState<"max" | "change">("change");
  const [threeD, setThreeD] = useState(true);
  const [exaggeration, setExaggeration] = useState(150);
  const [columns, setColumns] = useState<ColumnsInfo>({ state: "off", flooded: 0, drawn: 0, stride: 1 });
  const [product, setProduct] = useState<string | null>(null);
  const [observedOn, setObservedOn] = useState(false);
  const [agreement, setAgreement] = useState<Agreement>("off");

  const [earth, setEarth] = useState<EarthAnswer | null>(null);
  const [radarOn, setRadarOn] = useState(false);
  const [historyOn, setHistoryOn] = useState(false);
  const [reports, setReports] = useState<PublicReport[] | null>(null);
  const [reportsOn, setReportsOn] = useState(false);
  const [gaugesOn, setGaugesOn] = useState(true);
  const [people, setPeople] = useState<PeopleFile | null>(null);
  const [peopleOn, setPeopleOn] = useState(true);
  const [channel, setChannel] = useState<ChannelId>("phone");
  const [leadHours, setLeadHours] = useState(12);
  const [live, setLive] = useState<LiveFlood | null>(null);
  const [liveOn, setLiveOn] = useState(true);

  // The list of cases.
  useEffect(() => {
    const ac = new AbortController();
    getJson<FloodIndex>("/api/flood/sim", ac.signal).then((v) => {
      if (ac.signal.aborted) return;
      if (!v || !Array.isArray(v.cases)) return setIndex("failed");
      setIndex(v);
      setCaseId((cur) => cur ?? (v.cases.find((c) => c.status === "ready") ?? v.cases[0])?.id ?? null);
    });
    return () => ac.abort();
  }, []);

  // One case, its gauge series, and the optional sources for its place.
  useEffect(() => {
    if (!caseId) return;
    const ac = new AbortController();
    setFound(null);
    setGauges(null);
    setEarth(null);
    setLive(null);
    setReports(null);
    setPeople(null);
    setView("frames");
    setFrame(0);
    setPlaying(false);
    setScenario(null);
    setProduct(null);
    setObservedOn(false);
    setAgreement("off");
    setRadarOn(false);
    setHistoryOn(false);
    setReportsOn(false);
    getJson<FloodCase>(`/api/flood/sim?case=${caseId}`, ac.signal, true).then((v) => {
      if (ac.signal.aborted) return;
      if (!v || (v.status !== "ready" && v.status !== "not built")) return setFound("failed");
      setFound(v);
      if (v.status !== "ready") return;
      setProduct((v.meta.observed.find((o) => o.primary) ?? v.meta.observed[0])?.id ?? null);
      setScenario(v.scenarios?.scenarios.find((s) => s.id !== v.scenarios?.baseline_key)?.id ?? null);
      const b = v.meta.bounds;
      getJson<{ reports?: PublicReport[] }>(`/api/next/reports?bbox=${b.join(",")}&kind=flood&sinceHours=${REPORT_HOURS}`, ac.signal).then((r) => {
        if (!ac.signal.aborted && r && Array.isArray(r.reports)) setReports(r.reports);
      });
    });
    getJson<unknown>(`/api/flood/sim/file?case=${caseId}&path=people.json`, ac.signal).then((v) => {
      if (!ac.signal.aborted && validPeopleFile(v)) setPeople(v);
    });
    getJson<FloodGauges>(`/api/flood/sim?case=${caseId}&gauges=1`, ac.signal).then((v) => {
      if (!ac.signal.aborted && v && Array.isArray(v.gauges)) setGauges(v);
    });
    const place = placeIdFor(caseId);
    if (place) {
      getJson<EarthAnswer>(`/api/earth?place=${place}`, ac.signal).then((v) => {
        if (!ac.signal.aborted && v && (v.place || v.history)) setEarth(v);
      });
      getJson<LiveFlood>(`/api/flood/live?place=${place}`, ac.signal).then((v) => {
        if (!ac.signal.aborted && v && v.place && v.river && v.rain && v.alerts && v.events) setLive(v);
      });
    }
    return () => ac.abort();
  }, [caseId]);

  const ready = found && found !== "failed" && found.status === "ready" ? found : null;
  const meta = ready?.meta ?? null;
  const frames = meta?.frames ?? [];
  // What the flood sets off, from the same run and the same warning the people card uses.
  const chain = useMemo(() => {
    if (!meta || !people || !caseId) return null;
    const c = buildChain({ country: meta.country, grid: meta.grid as { nx: number; ny: number; cell_m: [number, number] }, frames, people, landCover: landCoverFor(caseId), warning: warningFor(people, channel, leadHours) });
    return "error" in c ? null : c;
  }, [meta, people, caseId, frames, channel, leadHours]);

  // A flood opens at its widest extent, so the first thing on the map is water, not the dry hour before it.
  const openedAtPeak = useRef<string | null>(null);
  useEffect(() => {
    if (!caseId || frames.length === 0 || openedAtPeak.current === caseId) return;
    openedAtPeak.current = caseId;
    let peak = 0;
    frames.forEach((f, i) => { if ((f.flooded_km2 ?? 0) > (frames[peak].flooded_km2 ?? 0)) peak = i; });
    setFrame(peak);
  }, [caseId, frames]);
  const frameNow = frames[Math.min(frame, Math.max(frames.length - 1, 0))] ?? null;
  const scenarioRows = ready?.scenarios?.scenarios ?? [];
  const scenarioNow = scenarioRows.find((s) => s.id === scenario) ?? null;
  const productNow = meta?.observed.find((o) => o.id === product) ?? null;
  const version = meta?.generated_utc ?? "";
  const fileUrl = useCallback((rel: string) => `/api/flood/sim/file?case=${caseId}&path=${encodeURIComponent(rel)}${version ? `&v=${encodeURIComponent(version)}` : ""}`, [caseId, version]);

  // Play: one time step a second, looping.
  useEffect(() => {
    if (!playing || view !== "frames" || frames.length < 2) return;
    const t = setInterval(() => setFrame((f) => (f + 1) % frames.length), 1000);
    return () => clearInterval(t);
  }, [playing, view, frames.length]);

  // Warm the browser cache so the slider does not wait on each image.
  useEffect(() => {
    if (!meta) return;
    const imgs = meta.frames.map((f) => {
      const im = new Image();
      im.src = fileUrl(f.image);
      return im;
    });
    return () => imgs.forEach((im) => (im.src = ""));
  }, [meta, fileUrl]);

  // The depth layer on show: its coloured image and, where there is one, its 8-bit depth image.
  const main = useMemo(() => {
    if (!meta) return null;
    if (view === "max") return { image: meta.max_depth.image, data: meta.max_depth.data, words: "the deepest water reached at any time in the run", isChange: false };
    if (view === "whatif" && scenarioNow) {
      if (whatIfMap === "change" && scenarioNow.change_map) return { image: scenarioNow.change_map.image, data: null, words: `the change in peak depth with: ${scenarioNow.label}`, isChange: true };
      return { image: scenarioNow.max_depth.image, data: scenarioNow.max_depth.data, words: `the deepest water reached with: ${scenarioNow.label}`, isChange: false };
    }
    if (frameNow) return { image: frameNow.image, data: frameNow.data, words: `water depth at ${fmtStamp(frameNow.local)} local time`, isChange: false };
    return null;
  }, [meta, view, scenarioNow, whatIfMap, frameNow]);

  const agreementOn = agreement !== "off" && !!productNow;
  const can3D = !!main && !main.isChange && !agreementOn;
  const earthFlood = earth?.place?.overlays?.flood;
  const earthHistory = earth?.history?.overlays?.flood_events;
  const radarBounds = asBounds(earthFlood?.bounds);
  const historyBounds = asBounds(earthHistory?.bounds);

  const images = useMemo(() => {
    const out: MapImage[] = [];
    if (!meta) return out;
    if (historyOn && earthHistory && historyBounds) out.push({ id: "earth-history", url: earthHistory.image, bounds: historyBounds, opacity: 0.75 });
    if (radarOn && earthFlood && radarBounds) out.push({ id: "earth-radar", url: earthFlood.image, bounds: radarBounds, opacity: 0.85 });
    if (main && !agreementOn && !(threeD && can3D && columns.state === "drawn")) out.push({ id: "depth", url: fileUrl(main.image), bounds: meta.bounds, opacity: 0.92, onGrid: true });
    if (productNow && agreementOn) {
      out.push({ id: "not-scored", url: fileUrl(productNow.not_scored_image), bounds: meta.bounds, onGrid: true });
      out.push({ id: "agreement", url: fileUrl(agreement === "simulation" ? productNow.simulation_at_that_time.agreement_image : productNow.flat_fill.agreement_image), bounds: meta.bounds, onGrid: true });
    }
    if (productNow && observedOn && !agreementOn) out.push({ id: "observed", url: fileUrl(productNow.image), bounds: meta.bounds, opacity: 0.8, onGrid: true });
    return out;
  }, [meta, main, agreementOn, agreement, threeD, can3D, columns.state, productNow, observedOn, radarOn, historyOn, earthFlood, earthHistory, radarBounds, historyBounds, fileUrl]);

  const points = useMemo(() => {
    const out: MapPoint[] = [];
    if (gaugesOn && gauges) {
      for (const g of gauges.gauges) {
        if (typeof g.lat !== "number" || typeof g.lon !== "number") continue;
        out.push({ id: `gauge-${g.id}`, lng: g.lon, lat: g.lat, colour: [245, 184, 61], ring: true, tooltip: `River gauge ${g.id}${g.river ? `, ${g.river}` : ""}${typeof g.bank_level_m === "number" ? `. Bank level ${g.bank_level_m.toFixed(2)} m` : ""}${g.observed.length ? "" : ". No recorded levels for this flood"}` });
      }
    }
    if (reportsOn && reports) {
      for (const r of reports) {
        out.push({ id: `report-${r.id}`, lng: r.lng, lat: r.lat, colour: r.status === "accepted" ? [94, 234, 212] : [200, 205, 215], tooltip: `Resident report, ${r.status === "accepted" ? "accepted" : "waiting for a person to check"}. ${r.summary}${typeof r.depthCm === "number" ? ` Water depth said to be ${r.depthCm} cm.` : ""} Sent ${new Date(r.at).toISOString().slice(0, 16).replace("T", " ")} UTC.` });
      }
    }
    if (peopleOn && people && meta) {
      // The largest flooded blocks, coloured by what most of their people are doing at this time step.
      const hour = view === "frames" ? people.frame_hours[Math.min(frame, people.frame_hours.length - 1)] ?? 0 : Infinity;
      const plan = planBlocks(people, warningFor(people, channel, leadHours), meta.country).sort((a, b) => b.people - a.people).slice(0, MAX_PEOPLE_BLOCKS);
      plan.forEach((b, i) => {
        // With no time step on the map, each block is shown at the hour its water is first at its deepest band.
        const at = hour === Infinity ? (b.t10 ?? b.t05 ?? b.t03) + 0.01 : hour;
        const c = blockCounts(b, at, SHELTER_SHARE(meta.country), FOOD_STOCK_DAYS);
        const top = dominantState(c);
        if (!top && view === "frames") return;
        const n = (x: number) => Math.round(x).toLocaleString("en-US");
        out.push({ id: `people-${i}`, lng: b.lng, lat: b.lat, colour: STATE_PAINT[top ?? "home_dry"], tooltip: `About ${n(b.people)} people in this block; peak depth ${b.peakDepthM.toFixed(1)} m. ${PERSON_STATES.filter((x) => c[x.id] >= 1).map((x) => `${x.label}: ${n(c[x.id])}`).join(". ")}.` });
      });
    }
    return out;
  }, [gaugesOn, gauges, reportsOn, reports, peopleOn, people, meta, view, frame, channel, leadHours]);

  const depthStep = depthStepFrom(meta?.depth_encoding.data);
  const depthDataUrl = threeD && can3D && main?.data && depthStep ? fileUrl(main.data) : null;
  const scenarioLabels = useMemo(() => Object.fromEntries(scenarioRows.map((s) => [s.id, s.label])), [scenarioRows]);
  const pickScenario = useCallback((id: string) => {
    setScenario(id);
    setView("whatif");
    setAgreement("off");
    document.getElementById("flood-map")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const kind = meta?.kind ?? (index && index !== "failed" ? index.kind : PLANNING_KIND);
  // Inside a country's page only that country's flood is offered.
  const allCases = index && index !== "failed" ? index.cases : [];
  const cases = place && initialCase ? allCases.filter((c) => c.id === initialCase) : allCases;
  const mapSummary = meta && main
    ? `Map of ${meta.name}, ${meta.country}, showing ${agreementOn ? "where the method and the satellite map agree and disagree" : main.words}.${view === "frames" && frameNow ? ` ${fmtNumber(frameNow.flooded_km2, 2)} square kilometres are flooded at this time step.` : ""} The same figures are in the tables below the map.`
    : "Flood map";

  return (
    <main className="v2 min-h-screen px-4 py-6 md:px-8">
      <PageSkipLinks links={[{ target: "flood-map", label: "Skip to the map" }]} />
      <div className="mx-auto max-w-6xl space-y-4">
        <header>
          <WorldSwitcher current={place ?? "Floods"} />
          <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="font-display text-[26px] leading-tight">Flood simulation</h1>
            <span className="rounded-[3px] border border-amber-400/50 px-1.5 py-[2px] text-[11px] text-amber-200">{kind}</span>
          </div>
          <p className="mt-2 max-w-4xl text-[13px] leading-relaxed text-white/65">
            Two past floods re-run on a grid from rain, river inflow and terrain. Use it to see where water went and how deep, to try what a basin, a wider channel or permeable ground would have changed, and to check the result against satellite maps and river gauges. It describes past events for planning. It does not forecast and must not be used to decide when to evacuate.
          </p>
        </header>

        {index === null && <p role="status" className="text-[12px] text-white/55">Loading the list of cases</p>}
        {index === "failed" && <div role="alert" className="rounded-[4px] border border-rose-400/30 bg-rose-400/5 p-3 text-[12px] text-rose-100/90">The list of flood cases could not be loaded from this server. Reload the page to try again.</div>}
        {index && index !== "failed" && (
          <>
            {!index.available && <div role="status" className="rounded-[4px] border border-amber-400/30 bg-amber-400/5 p-3 text-[12px] leading-snug text-amber-100/90">No simulation results are on this server yet. {index.reason} The cases below are the ones the simulation is set up for.</div>}
            {cases.length > 1 && <CasePicker cases={cases} picked={caseId} onPick={setCaseId} />}
          </>
        )}

        {caseId && found === null && <p role="status" className="text-[12px] text-white/55">Loading the case</p>}
        {found === "failed" && <div role="alert" className="rounded-[4px] border border-rose-400/30 bg-rose-400/5 p-3 text-[12px] text-rose-100/90">This case could not be loaded from the server.</div>}
        {found && found !== "failed" && found.status === "not built" && (
          <div role="status" className="rounded-[4px] border border-amber-400/30 bg-amber-400/5 p-3 text-[12.5px] leading-snug text-amber-100/90">
            <strong className="font-semibold">Not built.</strong> {found.reason} There is no map, what-if table or score for it. Nothing is shown in their place.
          </div>
        )}

        {ready && meta && (
          <>
            <section id="flood-map" aria-labelledby="flood-map-h" className="space-y-2">
              <MapInWords title="Map description: flood" words={floodWords({ summary: mapSummary, points, floodedKm2: view === "frames" && frameNow ? frameNow.flooded_km2 : null })} />
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="flood-map-h" className="text-[14px] font-semibold">{meta.name}, {meta.country}: {fmtStamp(meta.time.start.local).split(",")[0]} to {fmtStamp(meta.time.end.local).split(",")[0]}</h2>
                <span className="text-[11px] text-white/50">Simulated past event <KindTag label="modelled" /> · times are local ({fmtOffset(meta.time.utc_offset_hours)})</span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div role="group" aria-label="What the map shows" className="flex flex-wrap gap-1">
                  <button type="button" className="v2-btn !h-7" aria-pressed={view === "frames"} data-active={view === "frames"} onClick={() => setView("frames")}>Through time</button>
                  <button type="button" className="v2-btn !h-7" aria-pressed={view === "max"} data-active={view === "max"} onClick={() => { setView("max"); setPlaying(false); }}>Maximum depth</button>
                  <button type="button" className="v2-btn !h-7 disabled:opacity-40" aria-pressed={view === "whatif"} data-active={view === "whatif"} disabled={scenarioRows.length === 0} onClick={() => { setView("whatif"); setPlaying(false); }}>What-if</button>
                </div>
                <span aria-hidden="true" className="h-5 w-px bg-white/10" />
                <Toggle on={threeD && can3D} onChange={setThreeD} disabled={!can3D || !depthStep} title="Draw each flooded grid cell as a column whose height follows the modelled depth">3D water</Toggle>
                {threeD && can3D && (
                  <div role="group" aria-label="How much taller than real the 3D water is drawn" className="flex gap-1">
                    {EXAGGERATIONS.map((x) => <button key={x} type="button" className="v2-btn !h-7" aria-pressed={exaggeration === x} data-active={exaggeration === x} onClick={() => setExaggeration(x)}>{x}× height</button>)}
                  </div>
                )}
              </div>

              {view === "whatif" && (
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="flood-scenario" className="text-[11.5px] text-white/60">What-if run</label>
                  <select id="flood-scenario" value={scenario ?? ""} onChange={(e) => setScenario(e.target.value)} className="h-7 max-w-full rounded-[4px] border border-white/15 bg-[#0b0e13] px-2 text-[12px] text-white">
                    {scenarioRows.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </select>
                  <div role="group" aria-label="Which what-if map" className="flex gap-1">
                    <button type="button" className="v2-btn !h-7" aria-pressed={whatIfMap === "max" || !scenarioNow?.change_map} data-active={whatIfMap === "max" || !scenarioNow?.change_map} onClick={() => setWhatIfMap("max")}>Maximum depth</button>
                    <button type="button" className="v2-btn !h-7 disabled:opacity-40" aria-pressed={whatIfMap === "change" && !!scenarioNow?.change_map} data-active={whatIfMap === "change" && !!scenarioNow?.change_map} disabled={!scenarioNow?.change_map} onClick={() => setWhatIfMap("change")}>Change from no change</button>
                  </div>
                </div>
              )}

              {view === "frames" && frames.length > 0 && frameNow && (
                <div className="flex flex-wrap items-center gap-3 rounded-[4px] border border-white/10 bg-white/[0.02] px-3 py-2">
                  <button type="button" className="v2-btn !h-7" aria-pressed={playing} onClick={() => setPlaying((p) => !p)} disabled={frames.length < 2}>{playing ? "Pause" : "Play"}</button>
                  <label htmlFor="flood-time" className="text-[11.5px] text-white/60">Time step</label>
                  <input id="flood-time" type="range" min={0} max={frames.length - 1} step={1} value={Math.min(frame, frames.length - 1)} onChange={(e) => { setFrame(Number(e.target.value)); setPlaying(false); }} aria-valuetext={`${fmtStamp(frameNow.local)} local time, ${fmtNumber(frameNow.flooded_km2, 2)} square kilometres flooded`} className="min-w-[160px] flex-1 accent-teal-300" />
                  <div className="text-[12px]" aria-live={playing ? "off" : "polite"}>
                    <span className="mono text-white/90">{fmtStamp(frameNow.local)}</span> <span className="text-white/45">local time</span>
                    <span className="mx-2 text-white/20">|</span>
                    <span className="mono text-white/90">{fmtNumber(frameNow.flooded_km2, 2)} km²</span> <span className="text-white/45">flooded ({meta.method.flood_threshold_m} m or deeper)</span> <KindTag label="modelled" />
                  </div>
                </div>
              )}

              <FloodMap bounds={meta.bounds} images={images} depthDataUrl={depthDataUrl} depthStep={depthStep ?? 0} cellM={meta.grid.cell_m} ramp={meta.depth_encoding.colour_ramp} threeD={threeD && can3D} exaggeration={exaggeration} points={points} summary={mapSummary} onColumns={setColumns} />

              <div className="rounded-[4px] border border-white/10 bg-white/[0.02] px-3 py-2 text-[11px] leading-relaxed text-white/65">
                {agreementOn && productNow ? (
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    <span className="text-white/85">{agreement === "simulation" ? "Simulation" : "Flat fill"} against {productNow.label}, {fmtStamp(productNow.local)} local time:</span>
                    <Swatch colour={PAINT.hit}>hit: both show water</Swatch>
                    <Swatch colour={PAINT.miss}>miss: the satellite saw water, the {agreement === "simulation" ? "simulation" : "flat fill"} has none</Swatch>
                    <Swatch colour={PAINT.falseAlarm}>false alarm: water only in the {agreement === "simulation" ? "simulation" : "flat fill"}</Swatch>
                    <Swatch colour={PAINT.notScored}>not scored (outside the satellite map, masked by it, or permanent water)</Swatch>
                    <span className="text-white/45">The depth layer is hidden while this comparison is on.</span>
                  </div>
                ) : main?.isChange ? (
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    <span className="text-white/85">Change in peak depth against the run with no change:</span>
                    <Swatch colour={PAINT.shallower}>shallower by 0.05 m or more</Swatch>
                    <Swatch colour={PAINT.deeper}>deeper by 0.05 m or more</Swatch>
                    <span className="text-white/45">Stronger colour means a larger change, full strength at 1 m. Cells that change less are left clear.</span>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="text-white/85">Water depth, {meta.depth_encoding.depth_reference} <KindTag label="modelled" /></span>
                    {meta.depth_encoding.colour_ramp.map((s, i, a) => <Swatch key={s.depth_m} colour={s.rgba}>{s.depth_m} m{i === a.length - 1 ? " or more" : ""}</Swatch>)}
                    <span className="text-white/45">Below {meta.depth_encoding.colour_ramp[0]?.depth_m} m is left clear.</span>
                  </div>
                )}
                {threeD && can3D && (
                  <p className="mt-1 text-white/55">
                    3D water: column height is the modelled depth drawn {exaggeration} times taller than real, so 1 m of water stands {exaggeration} m high on the map.{" "}
                    {columns.state === "loading" && "Reading the depth image."}
                    {columns.state === "failed" && "The depth image could not be read, so the flat layer is shown."}
                    {columns.state === "drawn" && (columns.stride === 1
                      ? `All ${fmtNumber(columns.flooded)} wet cells are drawn.`
                      : `The image has ${fmtNumber(columns.flooded)} wet cells, more than the ${fmtNumber(MAX_COLUMNS)} this view draws, so cells are grouped ${columns.stride} × ${columns.stride}: ${fmtNumber(columns.drawn)} columns, each showing the deepest cell in its group.`)}
                  </p>
                )}
                {!can3D && threeD && <p className="mt-1 text-white/45">3D water is drawn for depth layers only, not for change maps or the satellite comparison.</p>}
              </div>

              <div className="grid gap-2 lg:grid-cols-2">
                <div className="rounded-[4px] border border-white/10 bg-white/[0.02] p-3">
                  <h3 className="text-[12px] font-semibold">Check against the satellite map</h3>
                  {meta.observed.length === 0 ? (
                    <p className="mt-1 text-[11.5px] text-white/55">No satellite flood map was available for this case.</p>
                  ) : (
                    <>
                      {meta.observed.length > 1 && (
                        <div role="group" aria-label="Satellite product" className="mt-2 flex flex-wrap gap-1">
                          {meta.observed.map((o) => <button key={o.id} type="button" className="v2-btn !h-auto min-h-[28px] whitespace-normal py-1 text-left" aria-pressed={o.id === product} data-active={o.id === product} onClick={() => setProduct(o.id)}>{o.label}</button>)}
                        </div>
                      )}
                      {productNow && <p className="mt-2 text-[11px] leading-snug text-white/55">{productNow.label}. Satellite pass {fmtStamp(productNow.local)} local time. <KindTag label="measured (satellite-derived)" /> Radar misses water under roofs and trees.</p>}
                      <div className="mt-2 flex flex-wrap gap-1">
                        <Toggle on={observedOn && !agreementOn} onChange={setObservedOn} disabled={agreementOn}><Swatch colour={PAINT.observed}>Flood seen by the satellite</Swatch></Toggle>
                        <Toggle on={agreement === "simulation"} onChange={(v) => { setAgreement(v ? "simulation" : "off"); setPlaying(false); }}>Agreement: simulation</Toggle>
                        <Toggle on={agreement === "flat_fill"} onChange={(v) => { setAgreement(v ? "flat_fill" : "off"); setPlaying(false); }}>Agreement: flat fill</Toggle>
                      </div>
                      <p className="mt-2 text-[10.5px] leading-snug text-white/45">Agreement compares each method with the satellite map at the time of the satellite pass, cell by cell. Flat fill is the simple method to beat: every cell lower than the gauge water level and connected to the gauge is called flooded.</p>
                    </>
                  )}
                </div>

                <div className="rounded-[4px] border border-white/10 bg-white/[0.02] p-3">
                  <h3 className="text-[12px] font-semibold">Other layers</h3>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {gauges && gauges.gauges.length > 0 && <Toggle on={gaugesOn} onChange={setGaugesOn}><Swatch colour={[245, 184, 61]}>River gauges</Swatch></Toggle>}
                    {earthFlood && radarBounds && <Toggle on={radarOn} onChange={setRadarOn}>Radar flood extent (Earth Engine)</Toggle>}
                    {earthHistory && historyBounds && <Toggle on={historyOn} onChange={setHistoryOn}>Past floods seen from space</Toggle>}
                    {reports && <Toggle on={reportsOn} onChange={setReportsOn}>Resident reports ({reports.length})</Toggle>}
                    {live && <Toggle on={liveOn} onChange={setLiveOn}>Conditions now</Toggle>}
                  </div>
                  {radarOn && earth?.place?.layers?.flood && (
                    <p className="mt-2 text-[10.5px] leading-snug text-white/55">
                      <span className="text-white/80">Radar flood extent{earth.place.layers.flood.event ? `, ${earth.place.layers.flood.event}` : ""}.</span> <KindTag label="measured (satellite-derived)" />{" "}
                      {typeof earth.place.layers.flood.flooded_km2 === "number" && `${earth.place.layers.flood.flooded_km2} km² mapped as flooded. `}
                      {earth.place.layers.flood.scene_dates_during?.length ? `Satellite passes: ${earth.place.layers.flood.scene_dates_during.join(", ")}. ` : ""}
                      {earth.place.layers.flood.limits} <span className="text-white/35">{earth.place.layers.flood.source}</span>
                    </p>
                  )}
                  {historyOn && earth?.history && (
                    <div className="mt-2 text-[10.5px] leading-snug text-white/55">
                      <span className="text-white/80">Past floods seen from space.</span> <KindTag label="measured (satellite-derived)" />
                      <ul className="mt-1 space-y-0.5">
                        {(earth.history.facts ?? []).map((f) => <li key={f.label}>{f.label}: <span className="text-white/85">{f.value}</span> <span className="text-white/35">{f.source}</span></li>)}
                      </ul>
                      {earth.history.limits && <p className="mt-1 border-l-2 border-amber-400/50 pl-2 text-white/60">{earth.history.limits}</p>}
                    </div>
                  )}
                  {reportsOn && reports && (
                    <p className="mt-2 text-[10.5px] leading-snug text-white/55">
                      <span className="text-white/80">Resident reports of flooding, last {REPORT_HOURS / 24} days: {reports.length}.</span>{" "}
                      {reports.length === 0 ? "None have been sent from inside this area." : <><Swatch colour={[94, 234, 212]}>accepted ({reports.filter((r) => r.status === "accepted").length})</Swatch> <Swatch colour={[200, 205, 215]}>waiting for a person to check ({reports.filter((r) => r.status !== "accepted").length})</Swatch>.</>}{" "}
                      These are from now, not from the simulated flood. Positions are rounded to about 110 m and no words from a reporter are shown.
                    </p>
                  )}
                  {!earthFlood && !earthHistory && !reports && !live && !(gauges && gauges.gauges.length > 0) && <p className="mt-2 text-[11px] text-white/45">No other layers are available for this case at the moment.</p>}
                </div>
              </div>
            </section>

            {live && liveOn && <LivePanel live={live} />}

            <nav aria-label="Sections" className="flex flex-wrap gap-2 text-[12px]">
              {[["whatif", "What-if table"], ...(people ? [["people", "People and warning"]] : []), ["food", "Food access"], ["skill", "How good is it"], ["assumptions", "Assumptions and sources"]].map(([id, label]) => (
                <a key={id} href={`#${id}`} className="rounded-full border border-white/15 px-3 py-1 text-white/70 hover:border-white/40 hover:text-white">{label}</a>
              ))}
            </nav>

            {chain && people && (
              <Card id="chain" title="What this flood sets off" sub="From the water to the fields, to food, to what people do. Each step is worked out from the step before it, and says what it rests on.">
                <ChainCard chain={chain} eventName={meta.name} hourNow={view === "frames" ? people.frame_hours[Math.min(frame, people.frame_hours.length - 1)] ?? null : null} />
              </Card>
            )}

            <Card id="whatif" title="What would have changed" sub="Each row re-runs the same flood with one thing changed on the ground. The first row is the flood as simulated, with nothing changed.">
              <WhatIfTable scenarios={ready.scenarios} selected={view === "whatif" ? scenario : null} onSelect={pickScenario} />
            </Card>

            {people && (
              <Card id="people" title="What a warning would have changed for people" sub="The people living where the water went, moved hour by hour: who is out before it arrives, who walks out through it, who waits upstairs and who needs a boat. Change when the warning goes out and how it is sent.">
                <PeopleCard file={people} country={meta.country} channel={channel} leadHours={leadHours} hourNow={view === "frames" ? people.frame_hours[Math.min(frame, people.frame_hours.length - 1)] ?? null : null} onChannel={setChannel} onLead={setLeadHours} showOnMap={peopleOn} onShowOnMap={setPeopleOn} />
                {peopleOn && (
                  <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-white/65">
                    {PERSON_STATES.filter((x) => x.id !== "home_dry" && x.id !== "left_elsewhere").map((x) => <Swatch key={x.id} colour={STATE_PAINT[x.id]}>{x.id === "left_shelter" ? "Most have left" : x.label}</Swatch>)}
                  </p>
                )}
              </Card>
            )}

            <Card id="food" title="What the flood does to food access" sub="People cut off from ration shops in each run, and the grain that would have to be in place before the water arrives.">
              <FoodAccessCard scenarios={ready.scenarios} country={meta.country} />
            </Card>

            <Card id="skill" title="How good is it" sub="The simulation is compared with what was observed, and with a much simpler method. Where the simpler method does better, that is shown.">
              <SkillPanel meta={meta} scores={ready.scores} gauges={gauges} scenarioLabels={scenarioLabels} />
            </Card>

            <Card id="assumptions" title="Assumptions and sources" sub="What the simulation is built from, which parts were measured and which were chosen, and what is left out.">
              <AssumptionsPanel meta={meta} />
            </Card>
          </>
        )}

        {!ready && live && liveOn && <LivePanel live={live} />}
      </div>
    </main>
  );
}
