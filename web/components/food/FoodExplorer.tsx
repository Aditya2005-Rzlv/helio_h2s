"use client";

// HELIOS Food — India. One screen for three kinds of user:
//   resident or farmer  → what a season could mean here, in plain words
//   district officer    → test decisions and see how households respond
//   planner             → compare every district, see where help buys the most
// Every figure carries a label: measured, modelled or assumed.

import { useEffect, useMemo, useState } from "react";
import MapInWords, { PageSkipLinks } from "@/components/next/MapInWords";
import { foodWords } from "@/lib/next/mapWords";
import Link from "next/link";
import {
  DECISION_KINDS,
  DECISION_SPECS,
  bestPackage,
  decisionCapacity,
  simulateFood,
  type DecisionKind,
  type FoodDecision,
  type FoodPackage,
  type FoodResult,
  type FoodShock,
} from "@/lib/food/engine";
import { FOOD_PARAMS, GROUP_LABEL, RUNGS, RUNG_LABEL } from "@/lib/food/params";
import { FOOD_SCENARIOS, SCENARIO_LABEL, type BacktestYear, type Basis, type BufferStock, type FoodDistrict, type FoodScenario, type ModelCard } from "@/lib/food/types";
import TriggerPanel from "@/components/food/TriggerPanel";
import YieldRange from "@/components/food/YieldRange";
import HouseholdCalibrationTable from "@/components/food/HouseholdCalibrationTable";
import SeasonUpdate from "@/components/food/SeasonUpdate";
import PriceResponseNote from "@/components/food/PriceResponseNote";
import AlertPanel from "@/components/next/AlertPanel";
import { indiaAreaId, type AlertTrigger } from "@/lib/next/alerts/draft";
import { useFlags } from "@/lib/next/flags";
import { ROLE_LABEL, BRIEFING_ROLES, type BriefingRole } from "@/lib/food/briefing";
import { recordGuard } from "@/lib/next/guardLog";
import RecordedTag, { readRecorded } from "@/components/next/RecordedTag";
import ErrorMapPanel, { MissLegend } from "@/components/food/ErrorMapPanel";
import LeadTimeTable from "@/components/food/LeadTimeTable";
import BenchmarkNote from "@/components/food/BenchmarkNote";
import PrepositionPlan from "@/components/food/PrepositionPlan";
import { missColour, missWords, yearMisses } from "@/lib/food/errorMap";
import { householdSizeFor, householdsProtected } from "@/lib/food/prepositionPlan";
import WorldSwitcher from "@/components/v2/WorldSwitcher";
import PeopleField from "@/components/v2/PeopleField";

type Tab = "district" | "decide" | "trigger" | "compare" | "past" | "model" | "data";
const TAB_LABEL: Record<Tab, string> = {
  district: "This district",
  decide: "Test decisions",
  trigger: "Pay on a trigger",
  compare: "Compare districts",
  past: "Past years",
  model: "How good is the model",
  data: "Data and assumptions",
};
const ROLE_TABS: Record<BriefingRole, Tab[]> = {
  resident: ["district", "past", "model"],
  officer: ["decide", "trigger", "district", "past", "model", "data"],
  planner: ["compare", "decide", "trigger", "past", "model", "data"],
};
type PlanFor = "likely" | "poor";

const nf = (x: number, d = 0) => (Number.isFinite(x) ? x.toLocaleString("en-IN", { maximumFractionDigits: d }) : "–");
const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? "–" : `${x > 0 ? "+" : ""}${x.toFixed(d)}%`);
function inr(x: number): string {
  if (!Number.isFinite(x)) return "–";
  if (Math.abs(x) >= 1e7) return `₹${nf(x / 1e7, 1)} crore`;
  if (Math.abs(x) >= 1e5) return `₹${nf(x / 1e5, 1)} lakh`;
  return `₹${nf(x)}`;
}

function Tag({ basis }: { basis: Basis }) {
  const c = basis === "measured" ? "border-emerald-400/40 text-emerald-300" : basis === "modelled" ? "border-sky-400/40 text-sky-300" : "border-amber-400/40 text-amber-300";
  return <span className={`ml-1 inline-block rounded-[3px] border px-1 py-[1px] align-middle text-[9px] uppercase tracking-wide ${c}`}>{basis}</span>;
}

function Stat({ label, value, sub, basis }: { label: string; value: string; sub?: string; basis: Basis }) {
  return (
    <div className="rounded-[4px] border border-white/10 bg-white/[0.03] p-2.5">
      <div className="text-[10.5px] leading-snug text-white/55">
        {label}
        <Tag basis={basis} />
      </div>
      <div className="mt-1 text-[19px] font-semibold leading-none text-white">{value}</div>
      {sub && <div className="mt-1 text-[10.5px] leading-snug text-white/50">{sub}</div>}
    </div>
  );
}

/** Red for a loss, grey near zero, green for a gain. */
function shockColour(v: number | null | undefined): string {
  if (v === null || v === undefined) return "#3a4150";
  const t = Math.max(-1, Math.min(1, v / 40));
  if (t < 0) {
    const k = -t;
    return `rgb(${Math.round(120 + 135 * k)},${Math.round(125 - 60 * k)},${Math.round(130 - 80 * k)})`;
  }
  return `rgb(${Math.round(120 - 70 * t)},${Math.round(125 + 85 * t)},${Math.round(130 - 20 * t)})`;
}
const shareColour = (s: number) => (s <= 0 ? "#3f4857" : `rgb(${Math.round(150 + 105 * Math.min(1, s * 3))},${Math.round(120 - 70 * Math.min(1, s * 3))},70)`);

const W = 540, H = 600;
const px = (lon: number) => ((lon - 67.5) / 30.5) * W;
const py = (lat: number) => ((37.6 - lat) / 31.6) * H;

/** A copy of the district whose "likely" case is the poor-harvest end (1 year in 10) of the range. */
function planDistrict(d: FoodDistrict, sc: FoodScenario, planFor: PlanFor): FoodDistrict {
  const r = d.shock[sc];
  if (planFor === "likely" || !r) return d;
  return { ...d, shock: { ...d.shock, [sc]: { p10: r.p10, p50: r.p10, p90: r.p50 } } };
}

function makeDecision(kind: DecisionKind, amount: number): FoodDecision {
  switch (kind) {
    case "preposition_grain": return { kind, tonnes: amount };
    case "extra_ration": return { kind, kgPerPersonMonth: amount, months: 4 };
    case "mobile_shops": return { kind, count: Math.round(amount) };
    case "community_kitchens": return { kind, mealsPerDay: amount, weeks: 12 };
    case "cash_transfer": return { kind, inrPerHousehold: amount, groups: ["rural_labour", "urban_poor", "small_farm"] };
    case "public_works": return { kind, personDays: amount };
    case "seed_switch": return { kind, shareOfRainfed: amount, weeksBeforeSowing: 8 };
  }
}
const FIXED_NOTE: Partial<Record<DecisionKind, string>> = {
  extra_ration: "for 4 months",
  community_kitchens: "for 12 weeks",
  cash_transfer: "to rural labour, urban poor and small farm households",
  seed_switch: "decided 8 weeks before sowing",
};

function flattenParams(o: any, path: string[] = [], out: { id: string; value: string; unit: string; note: string }[] = []) {
  if (o && typeof o === "object" && "basis" in o && "value" in o) {
    out.push({ id: path.join(" · "), value: typeof o.value === "object" ? JSON.stringify(o.value) : String(o.value), unit: o.unit, note: o.note });
  } else if (o && typeof o === "object") for (const k of Object.keys(o)) flattenParams(o[k], [...path, k], out);
  return out;
}

export default function FoodExplorer({ place }: { place?: string } = {}) {
  const flags = useFlags();
  const [alertTriggers, setAlertTriggers] = useState<AlertTrigger[]>([]);
  const [districts, setDistricts] = useState<FoodDistrict[] | null>(null);
  const [buffer, setBuffer] = useState<BufferStock | null>(null);
  const [card, setCard] = useState<ModelCard | null>(null);
  const [error, setError] = useState("");
  const [role, setRole] = useState<BriefingRole>("officer");
  const [tab, setTab] = useState<Tab>("decide");
  const [scenario, setScenario] = useState<FoodScenario>("elnino");
  const [planFor, setPlanFor] = useState<PlanFor>("poor");
  const [lgd, setLgd] = useState<number | null>(null);
  const [search, setSearch] = useState("");

  // shocks
  const [priceOn, setPriceOn] = useState(false);
  const [price, setPrice] = useState(15);
  const [cutShare, setCutShare] = useState(0);
  const [cutWeeks, setCutWeeks] = useState(3);
  const [heat, setHeat] = useState(0);
  const [rabi, setRabi] = useState(0.5);
  // decisions: share of capacity, 0 = off
  const [amounts, setAmounts] = useState<Record<DecisionKind, number>>(() => Object.fromEntries(DECISION_KINDS.map((k) => [k, 0])) as Record<DecisionKind, number>);
  const [budget, setBudget] = useState(50);
  const [pack, setPack] = useState<FoodPackage | null>(null);
  const [brief, setBrief] = useState<{ text: string; source: string; note?: string; guard?: { recorded?: { at: string } } } | null>(null);
  const [briefBusy, setBriefBusy] = useState(false);

  // back-test
  const [years, setYears] = useState<(Omit<BacktestYear, "rows"> & { n: number })[]>([]);
  const [year, setYear] = useState(2015);
  const [yearData, setYearData] = useState<BacktestYear | null>(null);
  const [pastShow, setPastShow] = useState<"actual" | "pred" | "miss">("actual");
  const [series, setSeries] = useState<any[]>([]);

  useEffect(() => {
    fetch("/api/food/districts")
      .then((r) => r.json())
      .then((j) => {
        setDistricts(j.districts);
        setBuffer(j.buffer);
        setCard(j.card);
        const first = (j.districts as FoodDistrict[]).find((d) => d.name === "Solapur") ?? j.districts[0];
        setLgd(first.lgd);
      })
      .catch(() => setError("Could not load the district data."));
    fetch("/api/food/backtest").then((r) => r.json()).then((j) => setYears(j.years ?? [])).catch(() => {});
  }, []);
  useEffect(() => {
    if (tab !== "past") return;
    let off = false;
    fetch(`/api/food/backtest?year=${year}`).then((r) => r.json()).then((j) => !off && setYearData(j.rows ? j : null)).catch(() => {});
    return () => { off = true; };
  }, [year, tab]);
  useEffect(() => {
    if (lgd === null) return;
    fetch(`/api/food/backtest?lgd=${lgd}`).then((r) => r.json()).then((j) => setSeries(j.series ?? [])).catch(() => setSeries([]));
  }, [lgd]);
  useEffect(() => { setPack(null); setBrief(null); }, [lgd, scenario, planFor, priceOn, price, cutShare, cutWeeks, heat, rabi]);
  useEffect(() => { setBrief(null); }, [amounts, role]);

  const district = useMemo(() => districts?.find((d) => d.lgd === lgd) ?? null, [districts, lgd]);
  const shock: FoodShock = useMemo(
    () => ({
      scenario,
      priceRisePct: priceOn ? price : null,
      supplyCut: cutShare > 0 ? { share: cutShare, weeks: cutWeeks } : null,
      heat: heat > 0 ? { extraLossPct: heat, rabiShare: rabi } : null,
    }),
    [scenario, priceOn, price, cutShare, cutWeeks, heat, rabi],
  );
  const planned = useMemo(() => (district ? planDistrict(district, scenario, planFor) : null), [district, scenario, planFor]);
  const caps = useMemo(() => (planned ? (Object.fromEntries(DECISION_KINDS.map((k) => [k, decisionCapacity(planned, k)])) as Record<DecisionKind, number>) : null), [planned]);
  const decisions: FoodDecision[] = useMemo(
    () => (caps ? DECISION_KINDS.filter((k) => amounts[k] > 0).map((k) => makeDecision(k, amounts[k] * caps[k])) : []),
    [amounts, caps],
  );
  const result: FoodResult | null = useMemo(() => {
    if (!planned) return null;
    try { return simulateFood(planned, shock, decisions); } catch { return null; }
  }, [planned, shock, decisions]);

  // every district under the same scenario and shocks, no decisions (for the map and the comparison)
  const national = useMemo(() => {
    if (!districts) return null;
    const rows = districts.map((d) => {
      if (!d.shock[scenario] || !(d.pop > 0)) return { d, cutting: null as number | null, children: null as number | null };
      try {
        const r = simulateFood(planDistrict(d, scenario, planFor), shock, []);
        return { d, cutting: r.peopleCuttingMealsNoDecisions, children: r.childrenAtRiskNoDecisions };
      } catch { return { d, cutting: null, children: null }; }
    });
    const by = new Map(rows.map((r) => [r.d.lgd, r]));
    const total = rows.reduce((s, r) => s + (r.cutting ?? 0), 0);
    const children = rows.reduce((s, r) => s + (r.children ?? 0), 0);
    const top = rows.filter((r) => (r.cutting ?? 0) > 0).sort((a, b) => (b.cutting ?? 0) - (a.cutting ?? 0));
    return { rows, by, total, children, top };
  }, [districts, scenario, planFor, shock]);

  const [mapMode, setMapMode] = useState<"yield" | "people">("yield");
  const pastBy = useMemo(() => new Map((yearData?.rows ?? []).map((r) => [r.lgd, r])), [yearData]);
  // the chosen past year's misses: forecast minus what happened, per district (lib/food/errorMap.ts)
  const misses = useMemo(() => (yearData && districts && yearData.year === year ? yearMisses(yearData, districts) : null), [yearData, districts, year]);
  // every district of the chosen district's state, set to the case being planned for (pre-positioning plan)
  const stateDistricts = useMemo(
    () => (tab === "decide" && districts && district ? districts.filter((d) => d.state === district.state).map((d) => planDistrict(d, scenario, planFor)) : []),
    [tab, districts, district, scenario, planFor],
  );
  const hhSize = useMemo(() => householdSizeFor(district?.state), [district]);
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || !districts) return [];
    return districts.filter((d) => d.name.toLowerCase().includes(q) || d.state.toLowerCase().includes(q)).slice(0, 8);
  }, [search, districts]);

  function pickRole(r: BriefingRole) { setRole(r); setTab(ROLE_TABS[r][0]); }
  function runPackage() {
    if (!planned || !caps) return;
    const candidates = DECISION_KINDS.map((k) => makeDecision(k, (amounts[k] > 0 ? amounts[k] : 0.5) * caps[k]));
    try { setPack(bestPackage(planned, shock, budget * 1e7, candidates)); } catch { setPack(null); }
  }
  function applyPackage() {
    if (!pack || !caps) return;
    const next = Object.fromEntries(DECISION_KINDS.map((k) => [k, 0])) as Record<DecisionKind, number>;
    for (const s of pack.decisions) next[s.kind] = amounts[s.kind] > 0 ? amounts[s.kind] : 0.5;
    setAmounts(next);
  }
  async function getBrief() {
    if (!planned) return;
    setBriefBusy(true);
    try {
      // the server looks the district up itself, so "plan for a poor harvest" is sent as a flag only
      const res = await fetch("/api/food/briefing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lgd: planned.lgd, role, shock, decisions, planFor }) });
      const j = await res.json();
      if (res.ok) recordGuard(j.guard);
      setBrief(res.ok ? j : { text: j.error ?? "The briefing could not be written.", source: "code" });
    } catch { setBrief({ text: "The briefing could not be written.", source: "code" }); }
    setBriefBusy(false);
  }

  const dotColour = (d: FoodDistrict) => {
    if (tab === "past") {
      if (pastShow === "miss") return missColour(misses?.byLgd.get(d.lgd)?.missPp);
      const r = pastBy.get(d.lgd);
      return shockColour(r ? (pastShow === "actual" ? r.actual : r.pred) : null);
    }
    if (mapMode === "people") {
      const r = national?.by.get(d.lgd);
      return r?.cutting === null || r?.cutting === undefined ? "#2b303b" : shareColour(r.cutting / Math.max(1, d.pop));
    }
    return shockColour(planFor === "poor" ? d.shock[scenario]?.p10 : d.shock[scenario]?.p50);
  };

  const tabs = ROLE_TABS[role];
  const yr = years.find((y) => y.year === year);
  const params = useMemo(() => flattenParams(FOOD_PARAMS), []);

  return (
    <main className="min-h-screen bg-[#0b0f17] text-white">
      <PageSkipLinks />
      <header className="border-b border-white/10 px-4 py-3">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-4 gap-y-2">
          <WorldSwitcher current={place ?? "Food supply"} />
          <div>
            <h1 className="text-[15px] font-semibold">HELIOS Food</h1>
            <div className="text-[11px] text-white/50">Test food decisions for every district in India and see how households respond</div>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-white/50">I am a</span>
            {BRIEFING_ROLES.map((r) => (
              <button type="button" key={r} onClick={() => pickRole(r)} aria-pressed={role === r} className={`rounded-[4px] border px-2 py-1 text-[11.5px] ${role === r ? "border-emerald-400/60 bg-emerald-400/10 text-white" : "border-white/15 text-white/65 hover:text-white"}`}>{ROLE_LABEL[r]}</button>
            ))}
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1400px] gap-4 px-4 py-4 lg:grid-cols-[minmax(320px,520px)_1fr]">
        {/* map column */}
        <div className="space-y-3">
          <div className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
            <div className="text-[11px] text-white/55">Season to test</div>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {FOOD_SCENARIOS.map((s) => (
                <button type="button" key={s} onClick={() => setScenario(s)} aria-pressed={scenario === s} className={`rounded-[4px] border px-2 py-1 text-[11.5px] ${scenario === s ? "border-sky-400/60 bg-sky-400/10" : "border-white/15 text-white/65 hover:text-white"}`}>{SCENARIO_LABEL[s]}</button>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11.5px]">
              <span className="text-white/55">Plan for</span>
              {(["likely", "poor"] as PlanFor[]).map((p) => (
                <button type="button" key={p} onClick={() => setPlanFor(p)} aria-pressed={planFor === p} className={`rounded-[4px] border px-2 py-1 ${planFor === p ? "border-sky-400/60 bg-sky-400/10" : "border-white/15 text-white/65 hover:text-white"}`}>{p === "likely" ? "the likely harvest" : "a poor harvest (1 year in 10)"}</button>
              ))}
            </div>
            <div className="mt-2 text-[10.5px] leading-snug text-white/45">The season is a case you choose to test, not a weather forecast. The harvest range for each district comes from the HELIOS yield model.</div>
          </div>

          <div className="relative rounded-[6px] border border-white/10 bg-white/[0.02] p-2">
            <MapInWords
              className="px-1 pb-2"
              title="Map description: food by district"
              words={foodWords({
                districts: districts?.length ?? 0,
                colourBy: tab === "past" ? `${year}: ${pastShow === "actual" ? "what happened" : pastShow === "pred" ? "what was forecast" : "how far the forecast missed"}` : mapMode === "yield" ? "harvest change" : "share of people cutting meals",
                scenario: SCENARIO_LABEL[scenario],
                totalCutting: national?.total ?? null,
                top: (national?.top ?? []).slice(0, 10).map((r) => ({ lgd: r.d.lgd, name: r.d.name, state: r.d.state, cutting: r.cutting ?? 0 })),
                selectedLgd: lgd,
                selectedName: district ? `${district.name}, ${district.state}` : null,
              })}
              onSelect={(id) => setLgd(Number(id))}
            />
            <div className="flex flex-wrap items-center gap-1.5 px-1 pb-1 text-[11px]">
              {tab === "past" ? (
                <>
                  <span className="text-white/55">{year}: showing</span>
                  {(["actual", "pred", "miss"] as const).map((m) => (
                    <button type="button" key={m} onClick={() => setPastShow(m)} aria-pressed={pastShow === m} className={`rounded-[4px] border px-1.5 py-0.5 ${pastShow === m ? "border-white/50" : "border-white/15 text-white/60"}`}>{m === "actual" ? "what happened" : m === "pred" ? "what the model said beforehand" : "where we were wrong"}</button>
                  ))}
                  {pastShow === "miss" && misses && !misses.hasForecast && <span role="status" className="text-amber-200/90">No forecast for {year}, so there is no miss to show.</span>}
                </>
              ) : (
                <>
                  <span className="text-white/55">Colour by</span>
                  {(["yield", "people"] as const).map((m) => (
                    <button type="button" key={m} onClick={() => setMapMode(m)} aria-pressed={mapMode === m} className={`rounded-[4px] border px-1.5 py-0.5 ${mapMode === m ? "border-white/50" : "border-white/15 text-white/60"}`}>{m === "yield" ? "harvest change" : "share of people cutting meals"}</button>
                  ))}
                </>
              )}
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" role="img" aria-label="Map of Indian districts, one dot per district. To choose a district without the map, use the search box below it.">
              {(districts ?? []).map((d) => {
                const sel = d.lgd === lgd;
                // on the miss map, a thin white ring marks a district whose outcome fell outside the forecast range
                const miss = tab === "past" && pastShow === "miss" ? misses?.byLgd.get(d.lgd) : undefined;
                const ring = !!miss && miss.side !== "inside";
                return (
                  <circle key={d.lgd} cx={px(d.lon)} cy={py(d.lat)} r={sel ? 7 : Math.max(2.4, Math.min(6, Math.sqrt(d.pop / 1e6) * 2.6))} fill={dotColour(d)} stroke={sel || ring ? "#fff" : "none"} strokeWidth={sel ? 2 : ring ? 0.8 : 0} className="cursor-pointer" onClick={() => setLgd(d.lgd)}>
                    <title>{`${d.name}, ${d.state}${miss ? `: ${missWords(miss)}` : ""}`}</title>
                  </circle>
                );
              })}
              {/* people on the map: a ring pulses on the districts with the most people cutting meals */}
              {tab !== "past" && (national?.top ?? []).slice(0, 60).map(({ d, cutting }, i) => (
                <circle key={`pulse-${d.lgd}`} className="people-pulse pointer-events-none" cx={px(d.lon)} cy={py(d.lat)} r={Math.max(4, Math.min(11, Math.sqrt((cutting ?? 0) / 1e5) * 2.2))} fill="none" stroke="#fb923c" strokeWidth={1.2} style={{ animationDelay: `${(i % 10) * 0.16}s`, transformOrigin: `${px(d.lon)}px ${py(d.lat)}px` }} />
              ))}
            </svg>
            <div className="flex items-center justify-between px-1 text-[10px] text-white/50">
              {tab === "past" && pastShow === "miss" ? <MissLegend /> : tab !== "past" && mapMode === "people" ? <span>Grey: none. Orange to red: larger share. Rings: the 60 districts with the most people cutting meals.</span> : <span><span style={{ color: shockColour(-40) }}>■</span> 40% below trend <span className="ml-2" style={{ color: shockColour(0) }}>■</span> on trend <span className="ml-2" style={{ color: shockColour(40) }}>■</span> 40% above <span className="ml-2" style={{ color: "#fb923c" }}>◯</span> most people cutting meals</span>}
              <span>One dot per district. Dark dots: too little history to model.</span>
            </div>
            {!districts && <div role="status" className="absolute inset-0 flex items-center justify-center text-[12px] text-white/50">{error || "Loading 753 districts…"}</div>}
          </div>

          <div className="relative">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a district or state" aria-label="Find a district or state" className="w-full rounded-[4px] border border-white/15 bg-black/30 px-2.5 py-2 text-[12.5px] outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/35" />
            {matches.length > 0 && (
              <div className="absolute z-10 mt-1 w-full rounded-[4px] border border-white/15 bg-[#121826]">
                {matches.map((d) => (
                  <button type="button" key={d.lgd} onClick={() => { setLgd(d.lgd); setSearch(""); }} className="block w-full px-2.5 py-1.5 text-left text-[12px] hover:bg-white/5">{d.name} <span className="text-white/45">{d.state}</span></button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* detail column */}
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {tabs.map((t) => (
              <button type="button" key={t} onClick={() => setTab(t)} aria-pressed={tab === t} className={`rounded-[4px] border px-2.5 py-1.5 text-[12px] ${tab === t ? "border-white/50 bg-white/10" : "border-white/15 text-white/60 hover:text-white"}`}>{TAB_LABEL[t]}</button>
            ))}
          </div>

          {district && tab !== "compare" && tab !== "model" && (
            <div className="flex flex-wrap items-baseline gap-x-3">
              <h2 className="text-[20px] font-semibold">{district.name}</h2>
              <span className="text-[12.5px] text-white/55">{district.state} · {district.pop > 0 ? `${nf(district.pop)} people` : "no population figure"}</span>
              {!(district.pop > 0) && <span className="text-[11.5px] text-amber-300">This district was created after the 2011 census, so there are no household results for it.</span>}
              {!district.shock[scenario] && <span className="text-[11.5px] text-amber-300">Too little crop history to model this district. Results below use no yield change.</span>}
            </div>
          )}

          {/* ───────── this district ───────── */}
          {tab === "district" && district && result && (
            <div className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                <Stat label="Harvest change, likely" value={pct(district.shock[scenario]?.p50)} sub={district.shock[scenario] ? `range ${pct(district.shock[scenario]!.p10)} to ${pct(district.shock[scenario]!.p90)} (8 years in 10)` : undefined} basis="modelled" />
                <Stat label="Grain needed a year" value={`${nf(district.needT)} t`} sub="180 kg per person" basis="measured" />
                <Stat label="Grain grown, latest year" value={district.prodT === null ? "not published" : `${nf(district.prodT)} t`} sub={result.balance.monthsCovered ? `covers about ${result.balance.monthsCovered.p50.toFixed(1)} months of need in this case` : undefined} basis="measured" />
                <Stat label="Ration shop grain a year" value={district.pdsT === null ? "not published" : `${nf(district.pdsT)} t`} basis="measured" />
              </div>
              <YieldRange key={district.lgd} district={district} forecast={district.shock[scenario]} scenarioLabel={SCENARIO_LABEL[scenario]} />
              <SeasonUpdate key={`season-${district.lgd}`} district={district} forecast={district.shock[scenario]} scenarioLabel={SCENARIO_LABEL[scenario]} />
              <PriceResponseNote key={`price-${district.lgd}`} state={district.state} districtName={district.name} yieldChangePct={district.shock[scenario]?.p50 ?? null} />
              <div className="rounded-[4px] border border-white/10 bg-white/[0.02] p-3 text-[12.5px] leading-relaxed text-white/80">{result.balance.summary}</div>
              <Briefing brief={brief} busy={briefBusy} onGet={getBrief} role={role} />
              <GroupTable result={result} />
              <div className="grid gap-2 sm:grid-cols-3">
                <Stat label="Children under five, stunted" value={district.stunting === null ? "–" : `${district.stunting.toFixed(1)}%`} sub={district.nutritionRound ?? undefined} basis="measured" />
                <Stat label="Underweight" value={district.underweight === null ? "–" : `${district.underweight.toFixed(1)}%`} basis="measured" />
                <Stat label="Farm land that is rain-fed" value={district.rainfed === null ? "–" : `${Math.round(district.rainfed * 100)}%`} basis="measured" />
              </div>
              <SeriesChart series={series} />
            </div>
          )}

          {/* ───────── test decisions ───────── */}
          {tab === "decide" && district && result && caps && (
            <div className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                <Stat label="People cutting meals, no action" value={nf(result.peopleCuttingMealsNoDecisions)} sub={`worst month: month ${result.peakMonth} after harvest`} basis="modelled" />
                <Stat label="With your decisions" value={nf(result.peopleCuttingMeals)} sub={`${nf(result.peopleProtected)} people protected, about ${nf(householdsProtected(result.peopleProtected, hhSize.value))} households`} basis="modelled" />
                <Stat label="Children under five at risk" value={nf(result.childrenAtRisk)} sub={`${nf(result.childrenAtRiskNoDecisions)} with no action`} basis="modelled" />
                <Stat label="Cost" value={inr(result.totalCostInr)} sub={result.costPerPersonProtectedInr === null ? "nobody protected yet" : `${inr(result.costPerPersonProtectedInr)} per person protected`} basis="assumed" />
              </div>
              {district.pop > 0 && (
                <PeopleField
                  title={`People in ${district.name} in the worst month`}
                  unit="people"
                  basis="modelled"
                  groups={[
                    { id: "fine", label: "Eating as usual", colour: "#94a3b8", count: Math.max(0, district.pop - result.peopleCuttingMealsNoDecisions) },
                    { id: "protected", label: "Kept from cutting meals by your decisions", colour: "#5eead4", count: result.peopleProtected },
                    { id: "cutting", label: "Cutting meals", colour: "#fb923c", count: result.peopleCuttingMeals },
                  ]}
                  before={{ fine: Math.max(0, district.pop - result.peopleCuttingMealsNoDecisions), protected: 0, cutting: result.peopleCuttingMealsNoDecisions }}
                  note="The comparison is with taking no action."
                />
              )}
              {result.peopleCuttingMealsNoDecisions === 0 && (
                <div className="rounded-[4px] border border-amber-400/30 bg-amber-400/5 p-2.5 text-[12px] leading-snug text-amber-100/90">In this case the model does not expect households here to be cutting meals. Try a stronger season, plan for a poor harvest, or add a price rise or a flood cut below.</div>
              )}

              <div className="grid gap-3 xl:grid-cols-2">
                <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                  <h2 className="text-[12.5px] font-semibold">Add a stress</h2>
                  <Slider label="Grain price rise" on={priceOn} onToggle={setPriceOn} value={price} set={setPrice} min={0} max={60} step={1} show={priceOn ? `${price}%` : `from the harvest: ${result.shock.priceRisePct.toFixed(1)}%`} />
                  <Slider label="Flood cuts off shops and markets" value={cutShare} set={setCutShare} min={0} max={0.6} step={0.05} show={cutShare > 0 ? `${Math.round(cutShare * 100)}% of outlets` : "none"} />
                  {cutShare > 0 && <Slider label="for how long" value={cutWeeks} set={setCutWeeks} min={1} max={8} step={1} show={`${cutWeeks} weeks`} />}
                  <Slider label="Heat at wheat ripening: extra loss on the winter crop" value={heat} set={setHeat} min={0} max={30} step={1} show={heat > 0 ? `${heat}%` : "none"} />
                  {heat > 0 && <Slider label="winter crop share of the year's grain (you set this)" value={rabi} set={setRabi} min={0.1} max={0.9} step={0.05} show={`${Math.round(rabi * 100)}%`} />}
                </section>

                <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                  <h2 className="text-[12.5px] font-semibold">Decisions to test <Tag basis="assumed" /></h2>
                  {DECISION_KINDS.map((k) => {
                    const spec = DECISION_SPECS[k], cap = caps[k], amt = amounts[k] * cap;
                    const out = result.decisions.find((d) => d.kind === k);
                    return (
                      <div key={k} className="mt-2 border-t border-white/5 pt-2 first:border-0">
                        <div className="flex items-baseline justify-between gap-2 text-[12px]">
                          <span title={spec.mechanism}>{spec.label}</span>
                          <span className="mono text-[11px] text-white/70">{amounts[k] > 0 ? `${k === "seed_switch" ? `${Math.round(amt * 100)}%` : nf(amt, amt < 20 ? 1 : 0)} ${k === "seed_switch" ? "of rain-fed land" : spec.amountUnit}` : "off"}</span>
                        </div>
                        <input type="range" min={0} max={1} step={0.05} value={amounts[k]} onChange={(e) => setAmounts({ ...amounts, [k]: Number(e.target.value) })} className="w-full accent-emerald-400" aria-label={spec.label} />
                        <div className="text-[10.5px] leading-snug text-white/45">
                          {FIXED_NOTE[k] ? `${FIXED_NOTE[k]} · ` : ""}needs {spec.leadWeeks} weeks to start
                          {out && amounts[k] > 0 ? ` · ${inr(out.costInr)}${out.active ? "" : " · no effect in this case"}` : ""}
                        </div>
                        {out && amounts[k] > 0 && out.note && <div className="text-[10.5px] leading-snug text-white/55">{out.note}</div>}
                      </div>
                    );
                  })}
                </section>
              </div>

              <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[12.5px] font-semibold">Best package under a budget</h2>
                  <label className="text-[11.5px] text-white/60">₹ <input type="number" min={1} value={budget} onChange={(e) => setBudget(Math.max(1, Number(e.target.value) || 1))} className="w-20 rounded-[4px] border border-white/15 bg-black/30 px-1.5 py-1 text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300" /> crore</label>
                  <button type="button" onClick={runPackage} className="rounded-[4px] border border-emerald-400/50 bg-emerald-400/10 px-2.5 py-1 text-[12px] hover:bg-emerald-400/20">Find it</button>
                  {pack && pack.decisions.length > 0 && <button type="button" onClick={applyPackage} className="rounded-[4px] border border-white/20 px-2.5 py-1 text-[12px] text-white/75 hover:text-white">Load into the sliders</button>}
                </div>
                <div className="mt-1 text-[10.5px] text-white/45">Tries each decision at the level set above (or half its limit if off), adds whichever protects the most people per rupee, and repeats until the money runs out.</div>
                {pack && (
                  <div role="status" className="mt-2 text-[12px] leading-relaxed text-white/80">
                    {pack.steps.length === 0 ? (
                      <div>No decision protects anyone in this case within ₹{budget} crore.</div>
                    ) : (
                      <>
                        <ol className="list-decimal pl-5">
                          {pack.steps.map((s, i) => (
                            <li key={i}>{s.label}: protects {nf(s.marginalPeopleProtected)} more people for {inr(s.marginalCostInr)}</li>
                          ))}
                        </ol>
                        <div className="mt-1">Together: <b>{nf(pack.peopleProtectedCredited)}</b> people protected for <b>{inr(pack.costInr)}</b>{pack.costPerPersonProtectedCreditedInr !== null && <> ({inr(pack.costPerPersonProtectedCreditedInr)} each)</>}. {pack.overlapPeople > 0 && `The decisions overlap for ${nf(pack.overlapPeople)} people, who are counted once. `}{inr(pack.unspentInr)} unspent.</div>
                      </>
                    )}
                    {pack.skipped.length > 0 && <div className="mt-1 text-[11px] text-white/50">Left out: {pack.skipped.map((s) => `${s.label} (${s.reason})`).join("; ")}</div>}
                  </div>
                )}
              </section>

              <div className="rounded-[4px] border border-white/10 p-2.5 text-[11px] leading-snug text-white/55">
                Households protected = people protected ÷ {hhSize.label}
                {hhSize.basis === "assumed" && <Tag basis="assumed" />}
              </div>

              <PrepositionPlan
                state={district.state}
                districts={stateDistricts}
                shock={shock}
                shareOfLimit={amounts.preposition_grain > 0 ? amounts.preposition_grain : 0.5}
                shareFromSlider={amounts.preposition_grain > 0}
                caseLabel={`${SCENARIO_LABEL[scenario]}, ${planFor === "poor" ? "a poor harvest (1 year in 10)" : "the likely harvest"}, with any stress added above`}
              />

              <MonthChart result={result} />
              <GroupTable result={result} />
              <Briefing brief={brief} busy={briefBusy} onGet={getBrief} role={role} />

              <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                <h2 className="text-[12.5px] font-semibold">Where the grain goes <Tag basis="modelled" /></h2>
                <table className="mt-1 w-full text-[11.5px]">
                  <thead className="text-white/45"><tr><th className="text-left font-normal">Line</th><th className="text-right font-normal">In (t)</th><th className="text-right font-normal">Used (t)</th><th className="text-right font-normal">Left (t)</th></tr></thead>
                  <tbody>
                    {result.ledger.lines.map((l) => (
                      <tr key={l.label} className="border-t border-white/5"><td className="py-1" title={l.leftMeans}>{l.label}</td><td className="mono text-right">{nf(l.inT)}</td><td className="mono text-right">{nf(l.usedT)}</td><td className="mono text-right">{nf(l.leftT)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </section>

              <div className="rounded-[4px] border border-white/10 p-2.5 text-[11px] leading-snug text-white/55">
                {result.notes.map((n, i) => <div key={i}>• {n}</div>)}
                <div className="mt-1">Want proof on the ground? Use a <Link href="/india/food/check" className="underline hover:text-white">paid site check</Link> to have a local person photograph that a ration shop is open and stocked, or that grain was delivered.</div>
              </div>
            </div>
          )}

          {tab === "trigger" && district && <TriggerPanel key={district.lgd} district={district} onAlertTriggers={setAlertTriggers} />}
          {tab === "trigger" && district && flags.alerts && (
            <AlertPanel className="mt-4" area={{ id: indiaAreaId(district.lgd), name: `${district.name}, ${district.state}` }} triggers={alertTriggers} defaultRole="officer" />
          )}

          {/* ───────── compare districts ───────── */}
          {tab === "compare" && national && (
            <div className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                <Stat label="People cutting meals, all districts, no action" value={nf(national.total)} sub={`${SCENARIO_LABEL[scenario]}, ${planFor === "poor" ? "poor harvest everywhere at once" : "likely harvest"}`} basis="modelled" />
                <Stat label="Children under five at risk" value={nf(national.children)} basis="modelled" />
                <Stat label="Districts affected" value={`${national.top.length} of ${national.rows.filter((r) => r.cutting !== null).length}`} basis="modelled" />
                {buffer && <Stat label={`Central grain stock, ${buffer.asOf}`} value={`${buffer.totalMt ?? "–"} Mt`} sub={`rice ${buffer.riceMt} Mt, wheat ${buffer.wheatMt} Mt; required minimum ${buffer.normMt} Mt`} basis="measured" />}
              </div>
              {planFor === "poor" && <div className="rounded-[4px] border border-amber-400/30 bg-amber-400/5 p-2.5 text-[11.5px] leading-snug text-amber-100/90">A poor harvest in every district in the same year is rarer than 1 year in 10. Use this view to rank districts, not as a national total.</div>}
              <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                <h2 className="text-[12.5px] font-semibold">Districts with the most people cutting meals</h2>
                {national.top.length === 0 ? (
                  <div className="mt-1 text-[12px] text-white/60">None in this case. Try a stronger season or plan for a poor harvest.</div>
                ) : (
                  <table className="mt-1 w-full text-[11.5px]">
                    <thead className="text-white/45"><tr><th className="text-left font-normal">District</th><th className="text-right font-normal">Harvest</th><th className="text-right font-normal">People cutting meals</th><th className="text-right font-normal">Share</th><th className="text-right font-normal">Children at risk</th></tr></thead>
                    <tbody>
                      {national.top.slice(0, 25).map(({ d, cutting, children }) => (
                        <tr key={d.lgd} className="cursor-pointer border-t border-white/5 hover:bg-white/5" onClick={() => { setLgd(d.lgd); setTab("decide"); }}>
                          <td className="py-1"><button type="button" className="text-left hover:underline" onClick={(e) => { e.stopPropagation(); setLgd(d.lgd); setTab("decide"); }}>{d.name}</button> <span className="text-white/40">{d.state}</span></td>
                          <td className="mono text-right">{pct(planFor === "poor" ? d.shock[scenario]?.p10 : d.shock[scenario]?.p50)}</td>
                          <td className="mono text-right">{nf(cutting ?? 0)}</td>
                          <td className="mono text-right">{Math.round(((cutting ?? 0) / Math.max(1, d.pop)) * 100)}%</td>
                          <td className="mono text-right">{nf(children ?? 0)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <div className="mt-2 text-[10.5px] text-white/45">Click a district to test decisions there. Household behaviour uses assumed values; the Data tab compares them with a household survey, and they have not been replaced by it, so treat the ranking as a first sort.</div>
              </section>
            </div>
          )}

          {/* ───────── past years ───────── */}
          {tab === "past" && (
            <div className="space-y-3">
              <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-[12.5px] font-semibold">What would the model have said? {year}</h2>
                  {yr && <span className="text-[11.5px] text-white/60">{yr.phase} year (ocean index {yr.oni})</span>}
                </div>
                <input type="range" min={2003} max={2024} step={1} value={year} onChange={(e) => setYear(Number(e.target.value))} className="mt-1 w-full accent-sky-400" aria-label="Year" />
                {yr && yr.rho !== null ? (
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    <Stat label="Did it rank districts right?" value={yr.rho.toFixed(2)} sub="rank correlation: 0 is chance, 1 is perfect" basis="measured" />
                    <Stat label="Real losses it flagged" value={yr.lossesFlagged === null ? "–" : `${Math.round(yr.lossesFlagged * 100)}%`} sub="districts that lost over 10%, flagged beforehand" basis="measured" />
                    <Stat label="Flags that were right" value={yr.flagsCorrect === null ? "–" : `${Math.round(yr.flagsCorrect * 100)}%`} sub="flagged districts that did lose over 10%" basis="measured" />
                  </div>
                ) : (
                  <div className="mt-2 text-[12px] text-white/60">No forecast for this year: the model needs at least five earlier years to learn from. The map shows what happened.</div>
                )}
                <div className="mt-2 text-[10.5px] leading-snug text-white/45">Each forecast was made by a model trained only on earlier years, given that season's weather. It tests how well weather translates to harvest, not how well the weather itself can be predicted.</div>
              </section>
              {misses && <ErrorMapPanel misses={misses} targetShare={card ? card.rangeCoverage.target : null} onPick={setLgd} onShowMap={() => setPastShow("miss")} mapShowsMiss={pastShow === "miss"} />}
              {card && (
                <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                  <h2 className="text-[12.5px] font-semibold">Year by year</h2>
                  <svg viewBox="0 0 440 110" className="mt-1 block w-full" role="img" aria-label={`Rank correlation for each year tested, ${card.forward.perYear.map((p) => `${p.year}: ${p.rho.toFixed(2)}`).join(", ")}. Use the Year slider above to choose a year.`}>
                    <line x1="20" x2="430" y1="80" y2="80" stroke="#ffffff30" />
                    {card.forward.perYear.map((p, i) => {
                      const x = 24 + i * (400 / Math.max(1, card.forward.perYear.length - 1)), h = p.rho * 140;
                      return (
                        <g key={p.year} onClick={() => setYear(p.year)} className="cursor-pointer">
                          <rect x={x - 8} y={h >= 0 ? 80 - h : 80} width={16} height={Math.abs(h)} fill={p.year === year ? "#7dd3fc" : p.rho >= 0 ? "#34d39999" : "#f8717199"} />
                          <text x={x} y={104} textAnchor="middle" fontSize="8" fill="#ffffff80">{String(p.year).slice(2)}</text>
                        </g>
                      );
                    })}
                  </svg>
                  <div className="text-[10.5px] text-white/45">Bar height: rank correlation that year. Bars below the line are years the model got the order wrong.</div>
                </section>
              )}
              {district && <SeriesChart series={series} title={`${district.name}: forecast range and what happened`} />}
            </div>
          )}

          {/* ───────── model ───────── */}
          {tab === "model" && card && (
            <div className="space-y-3">
              <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                <h2 className="text-[12.5px] font-semibold">What it predicts</h2>
                <p className="mt-1 text-[12px] leading-relaxed text-white/75">{card.target} Trained on {nf(card.panel.districtYears)} district-years from {card.panel.districts} districts, {card.panel.firstYear} to {card.panel.lastYear}.</p>
              </section>
              <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                <h2 className="text-[12.5px] font-semibold">The honest test: train on the past, predict the next year</h2>
                <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                  <Stat label="Rank correlation" value={card.forward.helios.rho.toFixed(2)} sub="0 is chance, 1 is perfect" basis="measured" />
                  <Stat label="Typical miss" value={`${card.forward.helios.mae.toFixed(1)} points`} sub={`always guessing "normal" misses by ${card.forward.predictZeroMae.toFixed(1)}`} basis="measured" />
                  <Stat label="Outcomes inside the range" value={`${Math.round(card.rangeCoverage.forward * 100)}%`} sub={`aim is ${Math.round(card.rangeCoverage.target * 100)}%; before correction ${Math.round(card.rangeCoverage.beforeCalibration * 100)}%`} basis="measured" />
                  <Stat label="Forecasts tested" value={nf(card.forward.helios.n)} sub={`${card.forward.firstYear} to ${card.forward.lastYear}`} basis="measured" />
                </div>
              </section>
              <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                <h2 className="text-[12.5px] font-semibold">Against the published reference model, same {nf(card.leaveOneYearOut.helios.n)} rows, each year held out in turn</h2>
                <table className="mt-2 w-full text-[11.5px]">
                  <thead className="text-white/45"><tr><th className="text-left font-normal">Model</th><th className="text-right font-normal">Rank correlation</th><th className="text-right font-normal">Typical miss</th><th className="text-right font-normal">Worst third minus best third</th></tr></thead>
                  <tbody>
                    {([["HELIOS", card.leaveOneYearOut.helios], ["Reference (AnnaDrishti, as published)", card.leaveOneYearOut.reference], ["Our rebuild with the reference's inputs", card.leaveOneYearOut.sameFeaturesAsReference]] as const).map(([n, s]) => (
                      <tr key={n} className="border-t border-white/5"><td className="py-1">{n}</td><td className="mono text-right">{s.rho.toFixed(3)}</td><td className="mono text-right">{s.mae.toFixed(2)}</td><td className="mono text-right">{s.tercile_gap.toFixed(1)}</td></tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-[11.5px] leading-relaxed text-white/65">HELIOS was better in {card.leaveOneYearOut.yearsHeliosBetter} of {card.leaveOneYearOut.years} years. Resampling whole years, the gain in rank correlation is between {card.leaveOneYearOut.rhoGainCi90[0].toFixed(3)} and {card.leaveOneYearOut.rhoGainCi90[1].toFixed(3)} nine times in ten. This test lets every model learn from later years, so it flatters all of them; the forward test above is the one to trust.</p>
              </section>
              <LeadTimeTable />
              <BenchmarkNote />
              <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                <h2 className="text-[12.5px] font-semibold">Where the data comes from</h2>
                <table className="mt-1 w-full text-[11.5px]">
                  <tbody>{card.sources.map((s) => (<tr key={s.name} className="border-t border-white/5 align-top"><td className="py-1 pr-2 text-white/85">{s.name}</td><td className="py-1 pr-2 text-white/60">{s.what}</td><td className="py-1 text-white/45">{s.licence}</td></tr>))}</tbody>
                </table>
                <div className="mt-2 text-[10.5px] text-white/45">Built {card.builtAt}. Added by HELIOS: {card.features.addedByHelios.join(", ")}; learned afresh for each test year: {card.features.perFold.join(", ")}.</div>
              </section>
            </div>
          )}

          {/* ───────── data ───────── */}
          {tab === "data" && district && (
            <div className="space-y-3">
              <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                <h2 className="text-[12.5px] font-semibold">{district.name}: every figure and where it comes from</h2>
                <table className="mt-1 w-full text-[11.5px]">
                  <tbody>
                    {(
                      [
                        ["People", nf(district.pop), "measured", "Census 2011, projected to 2026"],
                        ["Children under five", nf(district.u5), "modelled", "Estimated from the population"],
                        ["Rural share", district.rural === null ? "–" : `${Math.round(district.rural * 100)}%`, "measured", "Census 2011"],
                        ["Grain needed a year", `${nf(district.needT)} t`, "measured", "People × 180 kg (national dietary guideline)"],
                        ["Grain grown", district.prodT === null ? "–" : `${nf(district.prodT)} t`, "measured", "Crop statistics, latest complete year, edible share 87.5%"],
                        ["Grain area", district.areaHa === null ? "–" : `${nf(district.areaHa)} ha`, "measured", "Crop statistics"],
                        ["Ration shop grain", district.pdsT === null ? "–" : `${nf(district.pdsT)} t`, "measured", "Ration offtake, latest 12 months"],
                        ["Rain-fed share", district.rainfed === null ? "–" : `${Math.round(district.rainfed * 100)}%`, "measured", "Agricultural statistics"],
                        ["Small and marginal holdings", district.smallMarginal === null ? "–" : `${Math.round(district.smallMarginal * 100)}%`, "measured", "Agricultural Census"],
                        ["Stunting / underweight / wasting", `${district.stunting ?? "–"} / ${district.underweight ?? "–"} / ${district.wasting ?? "–"} %`, "measured", district.nutritionRound ?? "National Family Health Survey"],
                        ...FOOD_SCENARIOS.map((s) => [`Harvest change: ${SCENARIO_LABEL[s]}`, district.shock[s] ? `${pct(district.shock[s]!.p50)} (${pct(district.shock[s]!.p10)} to ${pct(district.shock[s]!.p90)})` : "–", "modelled", `HELIOS yield model, ${district.years} years of history; rain ${pct(district.rain[s], 0)} against normal`]),
                      ] as [string, string, Basis, string][]
                    ).map(([l, v, b, src]) => (
                      <tr key={l} className="border-t border-white/5 align-top"><td className="py-1 pr-2 text-white/75">{l}</td><td className="mono py-1 pr-2 text-right">{v}</td><td className="py-1 pr-2"><Tag basis={b} /></td><td className="py-1 text-white/50">{src}</td></tr>
                    ))}
                  </tbody>
                </table>
              </section>
              {district && <HouseholdCalibrationTable state={district.state} />}
              <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                <h2 className="text-[12.5px] font-semibold">{params.length} assumed values behind the household model <Tag basis="assumed" /></h2>
                <p className="mt-1 text-[11.5px] leading-snug text-white/60">None of these is a measured statistic. Each is a starting value to be replaced with local data before any real use.</p>
                <div className="mt-2 max-h-[420px] overflow-auto">
                  <table className="w-full text-[11px]">
                    <tbody>{params.map((p) => (<tr key={p.id} className="border-t border-white/5 align-top"><td className="py-1 pr-2 text-white/70">{p.id}</td><td className="mono py-1 pr-2 text-right">{p.value.length > 28 ? "table" : p.value}</td><td className="py-1 pr-2 text-white/45">{p.unit}</td><td className="py-1 text-white/45">{p.note}</td></tr>))}</tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

function Slider(p: { label: string; value: number; set: (v: number) => void; min: number; max: number; step: number; show: string; on?: boolean; onToggle?: (v: boolean) => void }) {
  return (
    <div className="mt-2">
      <div className="flex items-baseline justify-between gap-2 text-[12px]">
        <label className="flex items-center gap-1.5">
          {p.onToggle && <input type="checkbox" checked={!!p.on} onChange={(e) => p.onToggle!(e.target.checked)} className="accent-sky-400" />}
          {p.label}
        </label>
        <span className="mono text-[11px] text-white/70">{p.show}</span>
      </div>
      <input type="range" min={p.min} max={p.max} step={p.step} value={p.value} disabled={p.onToggle ? !p.on : false} onChange={(e) => p.set(Number(e.target.value))} className="w-full accent-sky-400 disabled:opacity-30" aria-label={p.label} />
    </div>
  );
}

function Briefing({ brief, busy, onGet, role }: { brief: { text: string; source: string; note?: string; guard?: { recorded?: { at: string } } } | null; busy: boolean; onGet: () => void; role: BriefingRole }) {
  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[12.5px] font-semibold">Briefing for a {ROLE_LABEL[role].toLowerCase()}</h2>
        <button type="button" onClick={onGet} disabled={busy} className="rounded-[4px] border border-white/20 px-2.5 py-1 text-[12px] text-white/80 hover:text-white disabled:opacity-50">{busy ? "Writing…" : brief ? "Write again" : "Write it"}</button>
      </div>
      <div aria-live="polite" aria-busy={busy}>
      {brief && (
        <>
          <p className="mt-2 whitespace-pre-wrap text-[12.5px] leading-relaxed text-white/85">{brief.text}</p>
          <div className="mt-1 text-[10.5px] text-white/45">
            <RecordedTag recorded={readRecorded(brief.guard?.recorded)} className="mr-1.5" />
            {brief.source === "gemini" ? "Worded by Gemini. Every number in it was checked against the model's own figures." : `Written by code${brief.note ? `, because the AI wording was not used: ${brief.note}` : ""}.`}
          </div>
        </>
      )}
      </div>
    </section>
  );
}

function GroupTable({ result }: { result: FoodResult }) {
  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
      <h2 className="text-[12.5px] font-semibold">How households respond in the worst month <Tag basis="modelled" /></h2>
      <div className="mt-2 space-y-2">
        {result.groups.map((g) => (
          <div key={g.id}>
            <div className="flex items-baseline justify-between text-[11.5px]"><span>{GROUP_LABEL[g.id]}</span><span className="text-white/50">{nf(g.people)} people · {nf(g.cuttingMeals)} cutting meals{g.protected > 0 ? ` · ${nf(g.protected)} protected` : ""}{g.grainEatenFallPct > 0 ? ` · eats ${g.grainEatenFallPct}% less grain` : ""}</span></div>
            <div className="mt-0.5 flex h-2.5 overflow-hidden rounded-[2px] bg-white/5">
              {RUNGS.map((r, i) => {
                const w = (g.atPeak[r] / Math.max(1, g.people)) * 100;
                return w > 0 ? <div key={r} title={`${RUNG_LABEL[r]}: ${nf(g.atPeak[r])}`} style={{ width: `${w}%`, background: ["#3f4857", "#6b8f71", "#c8b458", "#d98c3f", "#d9534f", "#8e2f6b"][i] }} /> : null;
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-white/55">
        {RUNGS.map((r, i) => (<span key={r}><span style={{ color: ["#3f4857", "#6b8f71", "#c8b458", "#d98c3f", "#d9534f", "#8e2f6b"][i] }}>■</span> {RUNG_LABEL[r]}</span>))}
      </div>
    </section>
  );
}

function MonthChart({ result }: { result: FoodResult }) {
  const max = Math.max(1, ...result.months.map((m) => m.cuttingMealsNoDecisions));
  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
      <h2 className="text-[12.5px] font-semibold">People cutting meals, month by month after harvest <Tag basis="modelled" /></h2>
      <svg viewBox="0 0 440 120" className="mt-1 block w-full" role="img" aria-label="Bar chart of people cutting meals in each month after harvest, with no action and with your decisions. The figures follow as a table.">
        {result.months.map((m, i) => {
          const x = 14 + i * 35, a = (m.cuttingMealsNoDecisions / max) * 90, b = (m.cuttingMeals / max) * 90;
          return (
            <g key={m.month}>
              <rect x={x} y={100 - a} width={13} height={a} fill="#f8717170"><title>{`Month ${m.month}, no action: ${nf(m.cuttingMealsNoDecisions)}`}</title></rect>
              <rect x={x + 14} y={100 - b} width={13} height={b} fill="#34d399"><title>{`Month ${m.month}, with decisions: ${nf(m.cuttingMeals)}`}</title></rect>
              <text x={x + 13} y={113} textAnchor="middle" fontSize="8" fill="#ffffff80">{m.month}</text>
            </g>
          );
        })}
        <line x1="10" x2="436" y1="100" y2="100" stroke="#ffffff30" />
      </svg>
      <table className="sr-only">
        <caption>People cutting meals, month by month after harvest</caption>
        <thead><tr><th scope="col">Month</th><th scope="col">No action</th><th scope="col">With your decisions</th></tr></thead>
        <tbody>
          {result.months.map((m) => (<tr key={m.month}><th scope="row">{m.month}</th><td>{nf(m.cuttingMealsNoDecisions)}</td><td>{nf(m.cuttingMeals)}</td></tr>))}
        </tbody>
      </table>
      <div className="text-[10.5px] text-white/50"><span className="text-red-300">■</span> no action <span className="ml-2 text-emerald-300">■</span> with your decisions · tallest bar: {nf(max)} people</div>
    </section>
  );
}

function SeriesChart({ series, title }: { series: any[]; title?: string }) {
  if (!series.length) return null;
  const vals = series.flatMap((s) => [s.actual, s.lo ?? s.actual, s.hi ?? s.actual]);
  const lo = Math.min(-20, ...vals), hi = Math.max(20, ...vals);
  const y = (v: number) => 10 + ((hi - v) / (hi - lo)) * 100;
  const x = (yr: number) => 30 + ((yr - 2003) / 21) * 400;
  const scored = series.filter((s) => s.pred !== null && s.pred !== undefined);
  const inside = scored.filter((s) => s.actual >= s.lo && s.actual <= s.hi).length;
  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
      <h2 className="text-[12.5px] font-semibold">{title ?? "This district's record: forecast range and what happened"}</h2>
      <svg viewBox="0 0 440 130" className="mt-1 block w-full" role="img" aria-label="Chart of the forecast range and what happened in each year, as a change from trend. The figures follow as a table.">
        <line x1="26" x2="436" y1={y(0)} y2={y(0)} stroke="#ffffff40" strokeDasharray="3 3" />
        <text x="2" y={y(0) + 3} fontSize="8" fill="#ffffff80">trend</text>
        <text x="2" y={y(hi) + 6} fontSize="8" fill="#ffffff60">{pct(hi, 0)}</text>
        <text x="2" y={y(lo)} fontSize="8" fill="#ffffff60">{pct(lo, 0)}</text>
        {series.map((s) => (
          <g key={s.year}>
            {s.pred !== null && s.pred !== undefined && <line x1={x(s.year)} x2={x(s.year)} y1={y(s.hi)} y2={y(s.lo)} stroke="#7dd3fc" strokeWidth="5" opacity="0.35" />}
            {s.pred !== null && s.pred !== undefined && <rect x={x(s.year) - 4} y={y(s.pred) - 1} width="8" height="2" fill="#7dd3fc" />}
            <circle cx={x(s.year)} cy={y(s.actual)} r="2.6" fill={s.pred !== null && s.pred !== undefined && (s.actual < s.lo || s.actual > s.hi) ? "#f87171" : "#fff"}><title>{`${s.year} (${s.phase}): happened ${pct(s.actual)}${s.pred !== null && s.pred !== undefined ? `, forecast ${pct(s.pred)} (${pct(s.lo)} to ${pct(s.hi)})` : ""}`}</title></circle>
            <text x={x(s.year)} y="126" textAnchor="middle" fontSize="7" fill="#ffffff70">{String(s.year).slice(2)}</text>
          </g>
        ))}
      </svg>
      <table className="sr-only">
        <caption>Forecast and what happened, year by year, as a change from trend</caption>
        <thead><tr><th scope="col">Year</th><th scope="col">Forecast</th><th scope="col">Forecast range</th><th scope="col">Happened</th><th scope="col">Inside the range</th></tr></thead>
        <tbody>
          {series.map((s) => {
            const has = s.pred !== null && s.pred !== undefined;
            return (<tr key={s.year}><th scope="row">{s.year}</th><td>{has ? pct(s.pred) : "none"}</td><td>{has ? `${pct(s.lo)} to ${pct(s.hi)}` : "none"}</td><td>{pct(s.actual)}</td><td>{has ? (s.actual < s.lo || s.actual > s.hi ? "no" : "yes") : "not scored"}</td></tr>);
          })}
        </tbody>
      </table>
      <div className="text-[10.5px] text-white/50"><span className="text-sky-300">▮</span> forecast range, made with earlier years only · ● what happened (red: outside the range){scored.length > 0 && ` · inside the range in ${inside} of ${scored.length} years`}</div>
    </section>
  );
}
