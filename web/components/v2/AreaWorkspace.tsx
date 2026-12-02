"use client";

// HELIOS V2 — the area workspace ("control room"). One full-bleed living map of
// any Singapore planning area, a command bar, a left layer/draw rail and ONE
// tabbed inspector on the right: Plan → Impact → Context → Comply. Same engine
// and panels as V1 HELIO Flow, re-composed so the planner's decision path reads
// left-to-right: see the area → change it → read the impact → check the rules.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Eye, EyeOff, PersonStanding, Zap, Flame, MapPin, Spline, Hexagon, Check, X, Play, Loader2, Sparkles, FileText,
  Trash2, ShieldCheck, ClipboardList, Activity, Layers, Scale, AlertTriangle, Building2, Terminal, Globe2, Leaf, Unlock, Bot,
} from "lucide-react";
import FlowMap, { type DrawMode } from "@/components/flow/FlowMap";
import CapabilityPanel from "@/components/flow/CapabilityPanel";
import TimelinePanel from "@/components/flow/TimelinePanel";
import DiagnosisPanel, { type BaselineDiagnosis } from "@/components/flow/DiagnosisPanel";
import WorldTimeline from "@/components/flow/WorldTimeline";
import ShockPanel, { shocksFromActive, type ActiveShock } from "@/components/flow/ShockPanel";
import { SHOCK_PRESETS } from "@/lib/compass/flow/scenario";
import OptimizerPanel from "@/components/flow/OptimizerPanel";
import ReportView from "@/components/flow/ReportView";
import ActPanel from "@/components/flow/ActPanel";
import InterventionParser from "@/components/flow/InterventionParser";
import GlossaryPanel from "@/components/flow/GlossaryPanel";
import AgentsPanel from "@/components/flow/AgentsPanel";
import NewsAlert from "@/components/flow/NewsAlert";
import ScenarioCompare, { type CompareSlot } from "@/components/flow/ScenarioCompare";
import { ComplianceBody } from "@/components/flow/CompliancePanel";
import { Wordmark, AreaSwitcher, Tabs, Label, Stat, ConfChip, Segmented, SimStatus, fmtInt, fmtPct } from "@/components/v2/ui";
import { CURRENCIES, formatMoney, type CurrencyCode } from "@/lib/compass/finance/currency";
import { DISTRICT_BUDGET_USD } from "@/lib/compass/finance/intervention";
import { verdictFor } from "@/lib/compass/finance/verdict";
import { modifierToReportInput } from "@/lib/compass/report/modifierReport";
import type { ReportInput } from "@/lib/compass/report/buildReport";
import type { ModeSplit } from "@/lib/compass/agents";
import { AREAS, areaById, areaView, type Area } from "@/lib/compass/areas";
import type { PickedBuilding } from "@/lib/compass/flow/useIslandWorld";
import SiteInspector from "@/components/v2/SiteInspector";
import TravelResponse from "@/components/v2/TravelResponse";
import IslandPanel from "@/components/v2/IslandPanel";
import { GemmaStatus, AreaResidents } from "@/components/v2/Residents";
import { AreaNature } from "@/components/v2/NaturePanel";
import HazePanel, { AirChip } from "@/components/v2/HazePanel";
import AgentStudio from "@/components/v2/AgentStudio";
import DemoTour, { type DemoStep } from "@/components/v2/DemoTour";
import type { Shock } from "@/lib/compass/world/types";
import Badges from "@/components/v2/Badges";
import { ReplacesStrip } from "@/components/v2/OpenStack";
import { badgesForModifier, carbonValue } from "@/lib/compass/compliance/policy";
import { checkDistrictBuilding, type DistrictBuilding } from "@/lib/compass/compliance/facts";
import {
  simulateScenario, evSiteModifier, fetchSuggestions, PATHWAYS,
  type PathwayId, type WorldModifier, type ModifierGeometry, type ScenarioResult, type EvSite, type OptimizeResult, type EvDisplacementLevel,
} from "@/lib/compass/flow/scenario";
import { formatHeatChange } from "@/lib/compass/format";
// HELIOS: every piece below is behind a switch that defaults off.
import { useFlags } from "@/lib/next/flags";
import { usePlanHistory } from "@/components/next/usePlanHistory";
import ChatEditor from "@/components/next/ChatEditor";
import AskBuilding from "@/components/next/AskBuilding";
import { SceneLegend, ShockAtmosphere, KindPicker } from "@/components/next/SceneExtras";
import { buildFareChange, kindOf, KIND_META } from "@/lib/next/kinds";
import { measure, measureDraft, type LngLat } from "@/lib/next/geo";
import { buildModifier } from "@/lib/compass/flow/scenario";
import TrustPanel from "@/components/next/TrustPanel";
import GuardrailLog from "@/components/next/GuardrailLog";
import FeasibilityPanel from "@/components/next/FeasibilityPanel";
import TalkToCityPanel from "@/components/next/TalkToCityPanel";
import PlanOptionsPanel from "@/components/next/PlanOptionsPanel";
import ChallengerPanel from "@/components/next/ChallengerPanel";
import VendorCheckPanel from "@/components/next/VendorCheckPanel";
import type { VendorCheckRecord } from "@/lib/next/vendorCheck";
import { kindsForModifier } from "@/lib/compass/act/decisionBrief";
import { vendorsForKinds } from "@/lib/compass/act/vendors";
import { applyLiveEdit, fetchAreaPlaces } from "@/lib/next/live/apply";
import type { Place } from "@/lib/next/chat";
import { buildContext, checkChange, checkPlan, feasibilityLine, reduceToFeasible, routeChange, routePlan, type FeasibilityContext } from "@/lib/next/feasibility";
import { displayModifiers } from "@/lib/next/roadRoute";
import { makePreRank } from "@/lib/next/surrogate";
import HistoryStrip from "@/components/next/HistoryStrip";
import NextMenu from "@/components/next/NextMenu";
import type { Role } from "@/lib/next/trust";
import ArScanPanel from "@/components/next/ArScanPanel";
import TourPlayer from "@/components/next/TourPlayer";
import BuiltCheckPanel from "@/components/next/BuiltCheckPanel";
import PaidCheckPanel from "@/components/next/PaidCheckPanel";
import FarmSimulator from "@/components/food/FarmSimulator";
import SgFoodShock from "@/components/food/SgFoodShock";
import AlertPanel from "@/components/next/AlertPanel";
import TabletopPanel from "@/components/next/TabletopPanel";
import NewsWatchPanel from "@/components/next/NewsWatchPanel";
import PlanRealityPanel from "@/components/next/PlanRealityPanel";
import MapSummary from "@/components/next/MapSummary";
import { useFitBar } from "./useFitBar";
import SkipLinks, { SKIP_TARGETS } from "@/components/next/SkipLinks";
import { useTabList } from "@/lib/next/a11y";
import { SG_AREA_ID, sgPresetAlertTriggers } from "@/lib/next/alerts/draft";
import DecisionPassport from "@/components/next/DecisionPassport";
import ConsultPanel from "@/components/next/ConsultPanel";
import AutopilotPanel from "@/components/next/AutopilotPanel";
import TownHallPanel from "@/components/next/TownHallPanel";
import HeadlinePanel from "@/components/next/HeadlinePanel";
import ApplyAgentPanel from "@/components/next/ApplyAgentPanel";
import TransplantPanel from "@/components/next/TransplantPanel";
import OrbitPanel from "@/components/next/OrbitPanel";
import BlockCard from "@/components/next/BlockCard";
import OutcomeContractPanel from "@/components/next/OutcomeContractPanel";
import BudgetGamePanel from "@/components/next/BudgetGamePanel";
import { candidateSites } from "@/lib/next/autopilot";
import dynamic from "next/dynamic";
import { farmForModifier } from "@/lib/food/farm";
import LanguageBar from "@/components/next/LanguageBar";
import Translated from "@/components/next/Translated";
import type { LangCode } from "@/lib/next/lang";
import { residentNotice } from "@/lib/next/notice";

const FoodArcsMap = dynamic(() => import("@/components/food/FoodArcsMap"), { ssr: false });
const SurrogatePanel = dynamic(() => import("@/components/next/SurrogatePanel"), { ssr: false });

const START_YEAR = 2026;
const TODAY = new Date().toLocaleDateString("en-CA");
const END_YEAR = 2036;

type InspectorTab = "studio" | "island" | "site" | "plan" | "impact" | "context" | "nature" | "comply" | "more";
type MoreTab = "trust" | "tour" | "ar" | "built" | "paid" | "consult" | "auto" | "town" | "news" | "block" | "contract" | "budget" | "apply" | "transplant" | "orbit" | "talk" | "options" | "challenge" | "vendor" | "alerts" | "reality" | "watch" | "tabletop" | "instant" | "feasible" | "farm" | "food" | "lang";

// Opening shot: the whole island, tilted — the city is 3D from the first frame.
const ISLAND_VIEW = { longitude: 103.835, latitude: 1.318, zoom: 11.7, pitch: 58, bearing: -20 };

const PLAN_KEY = "helios-sg-plan";

export default function AreaWorkspace({ areaId: initialAreaId }: { areaId: string | null }) {
  const [areaId, setAreaId] = useState<string | null>(initialAreaId);
  const area = areaId ? areaById(areaId) : undefined;
  const ready = area?.simulation === "ready";
  // Camera: first frame from the route; afterwards the camera flies (no remount).
  const view = useMemo(() => (initialAreaId && areaById(initialAreaId) ? areaView(areaById(initialAreaId)!) : ISLAND_VIEW), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [flyTo, setFlyTo] = useState<any>(null);
  const [site, setSite] = useState<PickedBuilding | null>(null);
  const carShareByArea = useMemo(() => Object.fromEntries(AREAS.map((a) => [a.id, (a.car_share ?? 0.2) + (a.taxi_share ?? 0)])), []);

  const selectArea = (id: string | null, fly = true) => {
    setAreaId(id);
    try {
      window.history.replaceState(null, "", id ? `/sg/${id}` : "/sg?island=1");
    } catch {}
    const a = id ? areaById(id) : undefined;
    if (fly) setFlyTo({ ...(a ? areaView(a) : ISLAND_VIEW), key: `${id}-${Date.now()}` });
    if (!id) setTab("island");
  };

  const [boundary, setBoundary] = useState<[number, number][][] | undefined>();
  const [tab, setTab] = useState<InspectorTab>(initialAreaId ? "plan" : "island");
  // The side panel can be put away so the map has the whole window.
  const [panelOpen, setPanelOpen] = useState(true);
  const [drawMode, setDrawMode] = useState<DrawMode>(null);
  const [draft, setDraft] = useState<[number, number][]>([]);
  const [pendingGeometry, setPendingGeometry] = useState<ModifierGeometry | null>(null);
  const [modifiers, setModifiers] = useState<WorldModifier[]>([]);
  const [result, setResult] = useState<ScenarioResult | null>(null);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [diagnosis, setDiagnosis] = useState<BaselineDiagnosis | null>(null);
  const [showFlows, setShowFlows] = useState(true);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [pathway, setPathway] = useState<PathwayId>("target_achieved");
  const [year, setYear] = useState(START_YEAR);
  const [playing, setPlaying] = useState(false);
  const [agentsOn, setAgentsOn] = useState(true);
  const [pulse, setPulse] = useState(0);
  const [activeShocks, setActiveShocks] = useState<ActiveShock[]>([]);
  const [evSites, setEvSites] = useState<EvSite[]>([]);
  const [showEvSites, setShowEvSites] = useState(false);
  const [showHeat, setShowHeat] = useState(false);
  const [showNature, setShowNature] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [optResult, setOptResult] = useState<OptimizeResult | null>(null);
  const [reportTarget, setReportTarget] = useState<{ siteId?: string; intervention?: ReportInput } | null>(null);
  const [actOpen, setActOpen] = useState(false);
  const [slotA, setSlotA] = useState<CompareSlot | null>(null);
  const [slotB, setSlotB] = useState<CompareSlot | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [evDisplacement, setEvDisplacement] = useState<EvDisplacementLevel>("base");
  const [currency, setCurrency] = useState<CurrencyCode>("SGD");

  // ── HELIOS state (inert while every switch is off) ─────────────────────────────────
  const flags = useFlags();
  const [selectedModId, setSelectedModId] = useState<string | null>(null);
  const [colourBlind, setColourBlind] = useState(false);
  const [bar, setBar] = useState<HTMLElement | null>(null);
  useFitBar(bar);
  const [speculative, setSpeculative] = useState(false);
  const [mapZoom, setMapZoom] = useState(14.8);
  const [role, setRole] = useState<Role>("planner");
  const [moreTab, setMoreTab] = useState<MoreTab>("trust");
  const [lang, setLang] = useState<LangCode>("en");
  // Tools in the order a plan moves through them: build it, test it, ask people, deliver it, keep watch.
  const moreGroups = ([
    ["Build the plan", [["talk", "Talk to the city", flags.live], ["auto", "Find a plan", flags.autopilot], ["options", "Three plans", flags.planOptions], ["budget", "Budget game", flags.budget], ["news", "From a headline", flags.headline], ["tabletop", "Tabletop", flags.tabletop], ["instant", "Instant estimate", flags.instant]]],
    ["Test it", [["trust", "Is it any good?", flags.trust], ["challenge", "Challenge", flags.challenger], ["feasible", "Site and rules", flags.feasibility], ["orbit", "From orbit", flags.orbit], ["transplant", "Other city", flags.transplant], ["farm", "Rooftop farm", flags.farm], ["food", "Food", flags.food]]],
    ["Ask people", [["consult", "Residents", flags.consult], ["town", "Town hall", flags.townhall], ["block", "My block", flags.blockCard], ["lang", "Languages", flags.voice], ["tour", "Tour", flags.tour], ["ar", "AR Scan", flags.ar]]],
    ["Deliver it", [["vendor", "Suppliers", flags.vendorCheck], ["apply", "Apply for funds", flags.apply], ["contract", "Outcome contract", flags.contract], ["built", "Was it built?", flags.builtCheck], ["paid", "Paid check", flags.paidCheck], ["reality", "Plan vs reality", flags.planReality]]],
    ["Keep watch", [["alerts", "Alerts", flags.alerts], ["watch", "News watch", flags.newsWatch]]],
  ] as [string, [MoreTab, string, boolean][]][]).map(([name, tabs]) => [name, tabs.filter((t) => t[2])] as [string, [MoreTab, string, boolean][]]).filter(([, tabs]) => tabs.length > 0);
  const moreTabs = moreGroups.flatMap(([, tabs]) => tabs);
  const openMore = (t: MoreTab) => { setMoreTab(t); setTab("more"); };
  const curMore: MoreTab | null = moreTabs.length ? (moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) : null;
  const moreTabList = useTabList<MoreTab>({ idBase: "more", ids: moreTabs.map((t) => t[0]), value: curMore ?? "trust", onChange: setMoreTab, label: "More tools" });
  // Resident votes per change, reported by the consult panel while a plan is shared.
  const [applyStatus, setApplyStatus] = useState<"none" | "drafted">("none");
  const [consultTallies, setConsultTallies] = useState<{ changeId: string; support: number; oppose: number }[] | null>(null);
  const passportChange = modifiers.find((m) => m.id === selectedModId) ?? modifiers[modifiers.length - 1] ?? null;
  // Vegetables grown by rooftop farms drawn in this plan (tonnes a year, typical case).
  const planFarmT = useMemo(() => modifiers.filter((m) => m.kind === "rooftop_farm").reduce((sum, m) => sum + farmForModifier(m).kgPerYear.typical / 1000, 0), [modifiers]);
  const sgAlertTriggers = useMemo(() => sgPresetAlertTriggers(Math.round(planFarmT * 10) / 10), [planFarmT]);
  const history = usePlanHistory<ActiveShock>();
  const money = (usd: number) => formatMoney(usd, currency);

  // Deep link: /sg/<area>?tab=comply opens straight on a tab (demo + sharing).
  useEffect(() => {
    try {
      const t = new URLSearchParams(window.location.search).get("tab");
      if (t && ["studio", "island", "plan", "impact", "context", "nature", "comply"].includes(t)) setTab(t as InspectorTab);
    } catch {}
  }, []);

  // Agent Studio plans: if the agents chose another area, fly there and apply once it loads.
  const pendingPlan = useRef<{ area: string; mods: WorldModifier[]; shocks: Shock[]; active?: ActiveShock[] } | null>(null);

  // The plan survives leaving Singapore (e.g. touring Bangkok) and coming back, for this browser session.
  const restoringPlan = useRef(true);
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(PLAN_KEY) ?? "null");
      if (saved?.area && initialAreaId && Array.isArray(saved.mods) && (saved.mods.length || saved.active?.length)) {
        pendingPlan.current = { area: saved.area, mods: saved.mods, shocks: [], active: saved.active ?? [] };
        if (saved.pathway) setPathway(saved.pathway);
        if (saved.area !== initialAreaId) selectArea(saved.area);
        return;
      }
    } catch {}
    restoringPlan.current = false;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [studioPrefill, setStudioPrefill] = useState<{ text: string; key: number } | null>(null);
  // Studio's shocks land on the matching Shocks toggle (keeping the agent's exact parameters), so the
  // panel shows what the simulation actually ran.
  const shocksToActive = (shocks: Shock[]): ActiveShock[] =>
    shocks.map((s) => ({ presetId: SHOCK_PRESETS.find((p) => p.make(s.startYear).type === s.type)?.id ?? `agent_${s.type}`, startYear: s.startYear, custom: s }));
  const applyAgentPlan = (mods: WorldModifier[], shocks: Shock[]) => {
    const act = shocksToActive(shocks);
    setModifiers(mods);
    setActiveShocks(act);
    runSimulation(mods, pathway, act);
  };

  // BCA buildings in this area, graded against GM2021 for the map markers.
  const [areaBuildings, setAreaBuildings] = useState<DistrictBuilding[]>([]);
  // Map features the feasibility screen checks changes against, loaded once per area.
  const [feasibilityCtx, setFeasibilityCtx] = useState<FeasibilityContext | null>(null);
  const [namedBuildings, setNamedBuildings] = useState<Place[]>([]);
  useEffect(() => {
    if (!flags.feasibility || !areaId) return;
    let live = true;
    setFeasibilityCtx(null);
    fetch(`/api/next/feasibility?area=${encodeURIComponent(areaId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!live || !j) return;
        setFeasibilityCtx(buildContext(j));
        setNamedBuildings((j.namedBuildings ?? []).map((b: { name: string; pos: LngLat }) => ({ name: b.name, type: "building" as const, pos: b.pos })));
      })
      .catch(() => {});
    return () => { live = false; };
  }, [flags.feasibility, areaId]);
  // Places the voice assistant may name, and the latest plan state for its edits.
  const [livePlaces, setLivePlaces] = useState<Place[]>([]);
  useEffect(() => {
    if (!flags.live || !areaId) return;
    let on = true;
    void fetchAreaPlaces(areaId).then((p) => { if (on) setLivePlaces(p); });
    return () => { on = false; };
  }, [flags.live, areaId]);
  const livePlaceNames = useMemo(() => livePlaces.map((p) => p.name), [livePlaces]);
  const describedPlaces = useMemo(() => [...livePlaces, ...namedBuildings], [livePlaces, namedBuildings]);
  const liveState = useRef({ modifiers, activeShocks, year, selectedModId });
  liveState.current = { modifiers, activeShocks, year, selectedModId };
  // The officer's recorded decision on a screened vendor, carried into the outcome contract.
  const [vendorDecision, setVendorDecision] = useState<VendorCheckRecord | null>(null);
  const [watchFoodPreset, setWatchFoodPreset] = useState<string | undefined>(undefined);
  // Supplier decisions by change, so each change in the plan carries the supplier screened for it.
  const [vendorByChange, setVendorByChange] = useState<Record<string, VendorCheckRecord>>({});
  // The supplier screen follows the selected change; with none selected it covers the whole plan.
  const vendorAssetKinds = useMemo(() => {
    const own = passportChange ? kindsForModifier(passportChange) : [];
    return own.length ? own : [...new Set(modifiers.flatMap(kindsForModifier))];
  }, [modifiers, passportChange]);
  /** Suppliers for one change: how many the directory lists, whether anything is bought at all, and the recorded decision. */
  const supplierFor = useCallback((m: WorldModifier) => {
    const kinds = kindsForModifier(m);
    const vendors = vendorsForKinds(kinds, { city: "Singapore" });
    const listed = new Set(vendors.map((v) => v.name)).size;
    const circular = new Set(vendors.filter((v) => v.takeback || v.secondLife || v.recycledContent).map((v) => v.name)).size;
    const rec = vendorByChange[m.id];
    return { needed: kinds.length > 0 || m.economics.capexUsd > 0, listed, circular, record: rec ? { vendor: rec.vendor, decision: rec.decision } : null };
  }, [vendorByChange]);
  const scenarioShocks = useMemo(() => shocksFromActive(activeShocks), [activeShocks]);
  const surrogateScope = useMemo(() => (areaId ? { areaId, pathway, evDisplacement, startYear: START_YEAR, endYear: END_YEAR } : null), [areaId, pathway, evDisplacement]);
  // The fast model orders options so the engine is run on the most promising ones only.
  const preRank = useMemo(() => (flags.instant && surrogateScope ? makePreRank(surrogateScope, 5) : undefined), [flags.instant, surrogateScope]);
  // Lines that cannot be built as drawn are given a street path, and kerbside points a kerb position.
  // The engine keeps reading the drawn geometry; the placed copy is what the map draws and the screen checks.
  // New changes from the chat and the voice assistant are screened where they are placed.
  const placement = useMemo(() => {
    if (!feasibilityCtx) return undefined;
    return (mod: WorldModifier, plan: WorldModifier[]) => {
      const routedMod = routeChange(mod, feasibilityCtx, { when: "if_blocked" }).modifier;
      const res = checkChange(routedMod, feasibilityCtx, plan);
      return { modifier: routedMod, status: res.status, line: feasibilityLine(res) };
    };
  }, [feasibilityCtx]);
  const placed = useMemo(() => (feasibilityCtx ? routePlan(modifiers, feasibilityCtx, { when: "if_blocked" }) : modifiers), [modifiers, feasibilityCtx]);
  const mapModifiers = useMemo(() => displayModifiers(placed), [placed]);
  const feasibility = useMemo(() => (feasibilityCtx ? checkPlan(placed, feasibilityCtx) : null), [placed, feasibilityCtx]);
  const planCandidates = useMemo(
    () =>
      candidateSites({
        corridors: diagnosis?.detected ?? [],
        roofs: areaBuildings
          .filter((b) => typeof b.lat === "number" && typeof b.lng === "number")
          .map((b) => ({ name: b.name, pos: [b.lng as number, b.lat as number] as [number, number], kwp: b.rooftop_solar?.kwp, areaM2: b.gfa_m2 })),
        builtYear: START_YEAR + 1,
      }),
    [diagnosis, areaBuildings],
  );
  useEffect(() => {
    if (!areaId) {
      setAreaBuildings([]);
      return;
    }
    fetch(`/api/sg/buildings?area=${areaId}`)
      .then((r) => (r.ok ? r.json() : { buildings: [] }))
      .then((d) => setAreaBuildings(d.buildings ?? []))
      .catch(() => {});
  }, [areaId]);
  const markers = useMemo(() => {
    const today = new Date().toLocaleDateString("en-CA");
    return areaBuildings
      .filter((b) => b.lat && b.lng)
      .map((b) => {
        const f = checkDistrictBuilding(b, today).findings[0];
        const color: [number, number, number, number] = f.outcome === "fail" ? [248, 113, 113, 235] : f.outcome === "pass" ? [94, 234, 212, 230] : [148, 163, 184, 170];
        return { id: b.id, lng: b.lng!, lat: b.lat!, color, label: `${b.name}\nGM2021: ${f.outcome === "pass" ? f.tier : f.outcome === "fail" ? "below Gold" : "no EUI data"}${b.certificate ? ` · cert ${b.certificate.rating}` : ""}` };
      });
  }, [areaBuildings]);

  // Area boundary outline for the map.
  useEffect(() => {
    if (!areaId) {
      setBoundary(undefined);
      return;
    }
    fetch("/api/sg/areas/boundary?area=" + areaId)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.rings && setBoundary(d.rings))
      .catch(() => {});
  }, [areaId]);

  // Baseline diagnosis + policy-only run (only where the simulation has been built).
  useEffect(() => {
    setResult(null);
    setDiagnosis(null);
    setModifiers([]);
    setOptResult(null);
    if (!areaId) return;
    if (!ready) {
      setTab((t) => (t === "plan" || t === "impact" ? "context" : t));
      return;
    }
    fetch(`/api/compass/world/baseline?area=${areaId}`)
      .then((r) => r.json())
      .then((d) => !d.error && setDiagnosis(d))
      .catch(() => {});
    fetch(`/api/compass/ev/candidates?area=${areaId}`)
      .then((r) => r.json())
      .then((d) => !d.error && setEvSites(d.sites ?? []))
      .catch(() => {});
    const p = pendingPlan.current;
    if (p && p.area === areaId) {
      pendingPlan.current = null;
      restoringPlan.current = false;
      const act = p.active ?? shocksToActive(p.shocks);
      setModifiers(p.mods);
      setActiveShocks(act);
      setRunning(true);
      const seq = ++simSeq.current;
      simulateScenario(p.mods, START_YEAR, END_YEAR, pathway, shocksFromActive(act), evDisplacement, areaId)
        .then((r) => {
          if (seq !== simSeq.current) return;
          setResult(r);
          if (p.mods.length) setTab("impact");
        })
        .catch((e) => setErr(e?.message ?? String(e)))
        .finally(() => setRunning(false));
      return;
    }
    const seq = ++simSeq.current;
    simulateScenario([], START_YEAR, END_YEAR, pathway, [], evDisplacement, areaId)
      .then((r) => seq === simSeq.current && setResult(r))
      .catch(() => {});
  }, [areaId, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (restoringPlan.current || !areaId || !ready) return;
    try {
      sessionStorage.setItem(PLAN_KEY, JSON.stringify({ area: areaId, mods: modifiers, active: activeShocks, pathway }));
    } catch {}
  }, [areaId, ready, modifiers, activeShocks, pathway]);

  const yearIdx = Math.max(0, Math.min(year - START_YEAR, (result?.timeline.length ?? 1) - 1));
  const shareForYear: ModeSplit | null =
    (result?.timeline[yearIdx]?.modeShare as ModeSplit | undefined) ?? (diagnosis ? (diagnosis.modeShare as unknown as ModeSplit) : null);
  const verdictBad = result ? verdictFor(result.summary.costPerTonneUsd).tone === "bad" : false;

  // Only the newest simulation may update the screen: quick pathway or plan changes otherwise
  // let an older, slower response land last and show stale results.
  const simSeq = useRef(0);

  const runSimulation = async (
    mods: WorldModifier[],
    pw: PathwayId = pathway,
    shockList: ActiveShock[] = activeShocks,
    evd: EvDisplacementLevel = evDisplacement,
    keepTab = false
  ) => {
    if (!ready || !areaId) return;
    const seq = ++simSeq.current;
    setRunning(true);
    setErr(null);
    try {
      const r = await simulateScenario(mods, START_YEAR, END_YEAR, pw, shocksFromActive(shockList), evd, areaId!);
      if (seq !== simSeq.current) return;
      setResult(r);
      if (mods.length && !keepTab) setTab("impact");
      if (verdictFor(r.summary.costPerTonneUsd).tone !== "bad") setPulse((p) => p + 1);
    } catch (e: any) {
      if (seq === simSeq.current) setErr(e?.message ?? String(e));
    } finally {
      if (seq === simSeq.current) setRunning(false);
    }
  };

  const addModifiers = (mods: WorldModifier[]) => {
    const fresh = mods.filter((m) => !modifiers.some((x) => x.id === m.id));
    if (!fresh.length) return;
    const next = [...modifiers, ...fresh];
    setModifiers(next);
    runSimulation(next);
  };

  // Plan history (undo / redo / restore). Recording is passive: any way the plan changes is captured.
  const historyOn = flags.chat || flags.trust;
  useEffect(() => {
    if (!historyOn || !areaId || !ready || restoringPlan.current) return;
    history.record(modifiers, activeShocks);
  }, [historyOn, areaId, ready, modifiers, activeShocks]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    history.reset();
    setSelectedModId(null);
  }, [areaId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!historyOn || !result || running) return;
    history.attach(modifiers, activeShocks, modifiers.length ? result.summary.cumulativeCO2AvoidedTonnes : null, modifiers.length ? result.summary.costPerTonneUsd : null);
  }, [historyOn, result, running]); // eslint-disable-line react-hooks/exhaustive-deps
  const applyPlanState = (mods: WorldModifier[], shockList: ActiveShock[]) => {
    setModifiers(mods);
    setActiveShocks(shockList);
    runSimulation(mods, pathway, shockList, evDisplacement, true);
  };
  const stepHistory = (dir: -1 | 1): boolean => {
    const e = dir < 0 ? history.undo() : history.redo();
    if (!e) return false;
    applyPlanState(e.modifiers, e.shocks);
    return true;
  };
  const lookAt = (pos: LngLat, zoom = 16.4) => setFlyTo({ longitude: pos[0], latitude: pos[1], zoom, pitch: 55, bearing: 20, key: `look-${Date.now()}` });

  const runOptimizer = async () => {
    setOptimizing(true);
    setErr(null);
    try {
      setOptResult(
        await fetchSuggestions({ budgetUsd: DISTRICT_BUDGET_USD, policyPathway: pathway, shocks: shocksFromActive(activeShocks), existingModifierIds: modifiers.map((m) => m.id), districtId: areaId ?? undefined })
      );
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    } finally {
      setOptimizing(false);
    }
  };

  const canFinish = (drawMode === "line" && draft.length >= 2) || (drawMode === "polygon" && draft.length >= 3);
  const finishGeometry = (g: ModifierGeometry) => {
    setPendingGeometry(g);
    setDrawMode(null);
  };
  const finishNow = () => {
    if (!canFinish) return;
    if (drawMode === "line") finishGeometry({ type: "LineString", coordinates: draft });
    else finishGeometry({ type: "Polygon", coordinates: [[...draft, draft[0]]] });
    setDraft([]);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDrawMode(null);
        setDraft([]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // KPIs describe YOUR plan — blank until there is one (the policy-only run is the baseline).
  const s = modifiers.length ? result?.summary : undefined;
  const verdict = s ? verdictFor(s.costPerTonneUsd) : null;

  // The Singapore demo drives the real app: camera, tabs, layers and the haze injection.
  // Tour helpers: build and accept the optimiser's package so later steps have a real plan to show.
  const tourSuggest = async () => {
    if (areaId !== "jurong_east") selectArea("jurong_east", false);
    setTab("plan");
    setOptResult(
      await fetchSuggestions({ budgetUsd: DISTRICT_BUDGET_USD, policyPathway: pathway, shocks: shocksFromActive(activeShocks), existingModifierIds: modifiers.map((m) => m.id), districtId: "jurong_east" })
    );
  };
  const tourAccept = () => {
    if (optResult) addModifiers(optResult.suggestions.filter((x) => x.selected).map((x) => x.modifier));
    setOptResult(null);
    setTab("impact");
  };

  // Staged incidents for the tour: real shocks injected into the real simulation.
  const tourIncident = (presets: { id: string; year: number }[]) => {
    const next = [...activeShocks.filter((a) => !presets.some((p) => p.id === a.presetId)), ...presets.map((p) => ({ presetId: p.id, startYear: p.year }))];
    setActiveShocks(next);
    runSimulation(modifiers, pathway, next);
    setTab("impact");
  };

  const sgDemo: DemoStep[] = [
    {
      title: "Before you begin",
      criteria: [{ id: "ux", proof: "No manual needed: a guided tour drives the real app, then hands you the controls." }],
      body: "We poured our hearts and souls into HELIOS. It is huge, it is deep, and honestly it is complicated: there is a lot packed in here.<br><br>So please take <b>a few minutes</b> to let this guided tour drive the app for you. It will show you exactly what matters. Then the world is yours to break, bend and test.<br><br>Press <b>Next</b> (or →). <b>Back</b> (←) revisits a step.",
      before: () => {
        setSite(null);
        setActOpen(false);
      },
    },
    {
      title: "This is a world engine",
      criteria: [{ id: "tech", proof: "Real data, not mock-ups: <b>123,714 buildings</b>, LTA fare-card journeys, the 2025 census, NEA haze and Singapore law in a calibrated 2026–2036 simulation." }, { id: "innovation", proof: "Not a dashboard or a chatbot: a <b>world engine</b>. You change the city and it answers back in carbon, heat, money, nature, law and people." }],
      google: ["Gemini 3.8 Flash on Vertex AI", "Agent Development Kit", "Cloud Run", "Cloud Build", "Artifact Registry"],
      body: "Not a dashboard. Not a chart. A <b>world engine</b>.<br><br>HELIOS rebuilds a living Singapore from open government and science data (buildings, bus and MRT trips, census, weather, the law) and lets you <b>change the city and watch it answer back</b>: carbon, heat, money, nature, compliance and the people who live there, year by year from 2026 to 2036.<br><br>Heatwaves. Haze. Oil shocks. New laws. You can throw all of it at the city. We cover it head to toe.",
    },
    {
      title: "Stop 1 of 4 · Jurong East: where we went all in",
      criteria: [{ id: "impact", proof: "Theme: <b>Sustainability &amp; Social Impact</b>. Built for the people who decide where climate money goes (planners, councils, funders), with heat, haze and equity counted next to carbon." }],
      body: "This tour stays in <b>Jurong East</b>, the district we fine-tuned end to end for this submission. Shade from a sun-position ray-cast over real building heights, a heat model checked against NEA weather, screened EV sites, costed options prepared in advance. <b>Every result here has been checked.</b><br><br>The other 46 areas run the same engine with lighter calibration. They work, but they're not as finely tuned yet, and we're still pushing on them.",
      before: () => {
        if (areaId !== "jurong_east") selectArea("jurong_east");
      },
      wait: 1500,
    },
    {
      element: '[data-tour="decide"]',
      title: "The whole island, at once",
      criteria: [{ id: "impact", proof: "Answers the first real planning question, <i>where do we act first?</i>, by ranking 55 areas on car commuters, seniors, transit gaps and population." }],
      body: "Pull back and here is all of Singapore: <b>123,714 buildings</b>, every MRT line, 55 planning areas. Rank them by car commuters, seniors, transit gap or population and ask the first question any planner asks: <i>where do we act first?</i>",
      before: () => {
        setSite(null);
        selectArea(null);
      },
      wait: 2500,
    },
    {
      title: "One district today. Every district tomorrow.",
      criteria: [{ id: "tech", proof: "<b>Scalable</b> by design: <b>47 of 55 areas</b> built by one pipeline, served by stateless Cloud Run services that scale from zero on demand." }, { id: "impact", proof: "<b>Scalable</b> impact: the same answer for every resident of every simulated district, from one neighbourhood to a whole nation." }],
      google: ["Cloud Run", "Cloud Build", "Artifact Registry"],
      body: "Jurong East is where we tuned every number, but it is not hand-built. The same pipeline (one command) turns open data into a living world for <b>any</b> planning area: <b>47 of Singapore's 55 areas are already simulated</b> and a click away in the area menu (⌘K).<br><br>Nothing about the engine is Jurong-specific. A new district is new data, not new code. HELIOS is <b>scalable</b> by design: that is how this goes from one neighbourhood to a whole nation.",
    },
    {
      element: '[data-tour="layer-rail"]',
      title: "Now dive in. It's alive.",
      criteria: [{ id: "tech", proof: "Trips sized from real LTA fare-card journeys; residents re-choose how they travel with a calibrated model, on the real road and rail network." }],
      body: "Back into Jurong East. Those are cars, buses, MRT trains, walkers and cyclists moving on the real network, sized from <b>LTA fare-card journeys</b>, millions of real taps turned into a living district. These buttons switch flows, travellers, corridor heat, EV sites and nature/flood on and off.",
      before: () => {
        selectArea("jurong_east");
        setAgentsOn(true);
        setShowHeat(true);
      },
      wait: 2800,
    },
    {
      element: '[data-tour="clock"]',
      dim: false,
      title: "See that pulse? That's the city reacting.",
      criteria: [{ id: "innovation", proof: "A <b>living</b> city: the baseline itself evolves to 2036 (electric buses, cleaner cars, a cleaner grid, new cycle paths), so plans are judged against the future, not the past." }, { id: "impact", proof: "Honest credit: HELIOS only counts what your plan adds <i>beyond</i> what Singapore is already committed to." }],
      body: "Watch the map. Every pulse is <b>thousands of simulated Jurong East residents</b>, built to travel the way real residents do (from census and fare-card data), reacting to a change and re-deciding how to get to work, school and home. This is what a world engine feels like.<br><br><b>And the city never stands still.</b> Even if you do nothing, Singapore keeps changing in the background: under the Green Plan, half the bus fleet goes electric by 2030, every new car is cleaner-energy from 2030, the grid gets cleaner and about 1,300 km of cycling paths open. HELIOS simulates that moving city year by year, so your plan only gets credit for what it adds <i>on top</i>.",
      before: () => {
        setShowHeat(false);
        setAgentsOn(true);
        setPulse((x) => x + 1);
      },
      wait: 600,
    },
    {
      element: '[data-tour="diagnosis"]',
      title: "First, find the pain",
      criteria: [{ id: "impact", proof: "Starts where people suffer most: the hottest, most car-dependent corridors, measured from real trips, not guessed." }],
      body: "Before designing anything, HELIOS diagnoses the district: emissions, demand, mode split, solar-ready roofs, and the <b>problem corridors</b>, the busiest walks with the worst shade. Hover one and it lights up on the map.",
      before: () => setTab("context"),
      wait: 1200,
    },
    {
      element: '[data-tour="draw"]',
      title: "Then, reshape the city",
      criteria: [{ id: "ux", proof: "Draw a point, corridor or zone straight onto the 3D city: no forms, no GIS." }, { id: "innovation", proof: "Every drawing becomes a costed intervention that the simulation reacts to instantly." }],
      body: "Draw a <b>point</b>, a <b>corridor</b> or a <b>zone</b> right on the map. Stack capabilities: cycle and walking links, shade, rain cover, car restrictions, better buses, solar, EV charging, batteries. Choose the year, the cost tier, second-life batteries. And HELIOS checks you: run a path through a tower or put a canopy where nothing can hold it, and it stops you with a fix.",
      before: () => setTab("plan"),
      wait: 600,
    },
    {
      element: '[data-tour="parser"]',
      title: "Or just say it",
      criteria: [{ id: "innovation", proof: "Gemini turns plain English into a <b>costed, simulated</b> change on the map: language becomes testable city policy, not a chat reply." }, { id: "ux", proof: "No GIS or modelling skills needed. If you can describe it, you can test it." }],
      google: ["Gemini 3.8 Flash", "Vertex AI"],
      body: "Type it like you'd say it: <i>\"solar shelters with EV charging by the bus interchange\"</i>. Gemini turns your words into engine capabilities, shows its reasoning and confidence, and every pick is validated, so it can't invent things the engine can't model.",
    },
    {
      element: '[data-tour="optimizer"]',
      title: "Or let HELIOS design it for you",
      criteria: [{ id: "tech", proof: "A budget-constrained optimiser scores every candidate on the real corridors and picks the best package." }, { id: "impact", proof: "Stretches a fixed public budget: the most CO₂ and heat relief per dollar, not the flashiest project." }],
      body: "One click. HELIOS generates candidates from the district's measured problems, <b>simulates every single one</b>, builds the best package under the budget, throws out options that just shift the problem elsewhere, then simulates the package together. The Pareto chart shows the real trade-off between carbon, heat and cost.",
      before: tourSuggest,
      wait: 800,
    },
    {
      element: '[data-tour="timeline"]',
      title: "Accept it, and the decade unfolds",
      criteria: [{ id: "tech", proof: "Each change re-simulates 2026–2036 year by year, with an uncertainty band, embodied carbon and carbon payback." }],
      body: "The plan hits the map and the city responds. A <b>nested-logit choice model</b> re-decides every trip across car, bus, MRT, walking and cycling, year after year to 2036, against a baseline that also evolves with policy. Carbon avoided after embodied carbon, heat, trips off the road, solar, charging, capex, NPV, payback, cost per tonne: all of it, live.",
      before: tourAccept,
      wait: 7000,
    },
    {
      element: '[data-tour="kpis"]',
      title: "Three numbers. No hiding.",
      criteria: [{ id: "impact", proof: "CO₂ avoided, cost per tonne and heat relief: the three numbers a funder needs, always on screen." }, { id: "ux", proof: "Bad plans are flagged in amber, not buried in a report." }],
      body: "CO₂ avoided over ten years. Cost per tonne, judged against the carbon price. Heat on the routes people walk. If a plan makes heat <i>worse</i>, HELIOS says so, right here, in amber.",
    },
    {
      element: '[data-tour="timeline"]',
      title: "🚨 INCIDENT: a heatwave hits in 2028",
      criteria: [{ id: "innovation", proof: "Live <b>stress tests</b>: heatwaves, haze, oil shocks, pandemics, MRT closures. The same shock hits the baseline, so resilience is measured fairly." }, { id: "impact", proof: "Singapore's mean temperature has risen about 0.25 °C per decade since 1980 (Meteorological Service Singapore). Plans that fail in a heatwave fail the people they were built for." }],
      body: "We just slammed a <b>three-year heatwave</b> into the simulation. Walking and cycling get punishing, people retreat to cars and air-conditioned trains, and the timeline re-runs. The same shock hits the baseline too, so what you see is the plan's <i>real</i> resilience, not a rigged comparison.",
      before: () => tourIncident([{ id: "heatwave", year: 2028 }]),
      wait: 5000,
    },
    {
      element: '[data-tour="timeline"]',
      title: "🚨 INCIDENT: haze rolls in, oil spikes",
      criteria: [{ id: "impact", proof: "Transboundary haze and fuel-price spikes are real, recurring risks for the region. HELIOS shows which plans keep working when they hit." }],
      body: "And it gets worse. <b>Transboundary haze</b> from 2029 (PSI 200, 30 days a year) and an <b>oil-price spike</b> in 2030. Outdoor trips collapse on haze days, rooftop solar dims, driving gets expensive. Does the plan still hold? Look at the timeline. That's the question every funder will ask, and HELIOS answers it in seconds.",
      before: () => tourIncident([{ id: "haze", year: 2029 }, { id: "oil", year: 2030 }]),
      wait: 5000,
    },
    {
      element: '[data-tour="residents"]',
      title: "Now hear from the people",
      criteria: [{ id: "impact", proof: "Residents sampled from the district's <b>real census mix</b> (age, housing, commute), so seniors and low-income households are heard, not averaged away." }, { id: "innovation", proof: "A synthetic public consultation in seconds, and HELIOS compares what residents <i>say</i> with how the model says they'll actually behave." }],
      google: ["Gemini 3.8 Flash", "Vertex AI", "Gemma 4 (on-device)"],
      body: "Residents sampled from Jurong East's real census mix react to the plan in their own words, voiced by Gemini from the engine's numbers. Their stated intentions are compared with the modelled behaviour change, because people say one thing and do another. (It's synthetic feedback, not a real consultation.)<br><br><b>No cloud? No problem.</b> These voices also run fully offline on <b>Gemma 4</b>, Google's open model, on a single laptop (tested on an M4 MacBook Pro, 48 GB). A council could run HELIOS without sending resident data anywhere.",
      wait: 600,
    },
    {
      element: '[data-tour="layers"]',
      title: "Change the future itself",
      criteria: [{ id: "tech", proof: "Policy pathways anchored to EMA and LTA targets (grid factor 0.402 → 0.30 kg/kWh; half the bus fleet electric by 2030)." }, { id: "innovation", proof: "Tests your plan against Singapore's <i>own</i> plan succeeding, slipping or speeding up." }],
      body: "Singapore's 2030 goals arrive whether you get involved or not. But what if the Green Plan is delayed? Accelerated? Frozen? Switch the pathway and the grid, the vehicle fleet and transport policy all shift with it. The whole decade re-runs.",
    },
    {
      element: '[data-tour="haze"]',
      title: "And it's watching the real sky",
      criteria: [{ id: "impact", proof: "Wired to <b>live national data</b>: today's NEA haze readings feed the same plan you just built." }],
      body: "This is NEA's <b>live PSI, right now</b>. When the real air turns hazy, one click injects today's haze into the simulation. Heatwaves, monsoon rain, pandemics, grid spikes and the Circle Line closing its loop are all one click away too.",
      before: () => setTab("context"),
      wait: 900,
    },
    {
      element: '[data-tour="nature"]',
      title: "Nature and flood risk, every building",
      criteria: [{ id: "impact", proof: "Climate action that protects nature: reserves, habitats, heritage trees and PUB flood-prone spots are screened before anything gets built." }],
      body: "TNFD-style screening for every building: protected reserves, sensitive habitats, PUB flood-prone spots, ground level against PUB's 4 m rule, tree cover, heritage trees, and GBIF species records including threatened ones. An early screen, not a site survey, but nothing gets missed.",
      before: () => {
        setTab("nature");
        setShowNature(true);
      },
      wait: 1500,
    },
    {
      element: '[data-tour="comply"]',
      title: "The law, as code",
      criteria: [{ id: "innovation", proof: "Compliance as <b>executable rules with clause and page citations</b>. AI drafts new rules from policy PDFs, humans approve them." }, { id: "impact", proof: "Shows what a plan needs to clear Green Mark, the Singapore-Asia Taxonomy and the Carbon Pricing Act <i>before</i> money is spent." }],
      google: ["Gemini 3.8 Flash", "Vertex AI", "Gemma 4 (on-device)"],
      body: "A deterministic compliance engine. Rules are data, evaluated <b>as of any date</b>, with clause and page citations, and a missing input says \"needs information\", never a quiet pass. Green Mark, the Singapore-Asia Taxonomy, VES and EEAI rebates, the Carbon Pricing Act, the EV Charging Act and climate reporting. The <b>Carbon</b> tab drafts a Scope 1 &amp; 2 disclosure with a CSV; <b>What-if</b> reprices everything under a higher carbon price.",
      before: () => {
        setShowNature(false);
        setTab("comply");
      },
      wait: 1200,
    },
    {
      element: '[data-tour="compare"]',
      title: "Plan A or plan B?",
      criteria: [{ id: "ux", proof: "Save two plans and compare them side by side, the way a committee actually decides." }],
      body: "Save two plans and put them head to head: carbon, capex, cost per tonne, heat, NPV, budget share.",
      before: () => setTab("plan"),
      wait: 500,
    },
    {
      element: '[data-tour="act-panel"]',
      title: "From world engine to real-world action",
      criteria: [{ id: "impact", proof: "Ends in a <b>fund / study / defer decision</b> with grants, vendors, permits and a monitoring plan: analysis a committee can act on." }, { id: "ux", proof: "Exports to PDF and PowerPoint, ready for the meeting." }],
      google: ["Street View Static API", "Gemini 3.8 Flash", "Vertex AI"],
      body: "One click and the plan becomes a <b>decision brief</b> a committee can act on: a fund / conditional / study / defer verdict with reasons, rollout phasing, matched grants and net capex, vendors with take-back and second-life filters, grid and permit readiness, lifecycle carbon payback, SDG and GRI alignment and a monitoring plan. Export it to PDF or PowerPoint.",
      before: () => setActOpen(true),
      wait: 1200,
    },
    {
      element: '[data-tour="studio"]',
      title: "Agent Studio: six AI agents, one sentence",
      criteria: [{ id: "tech", proof: "<b>Six Google ADK agents</b> (designer, analyst, compliance officer, site analyst, red team, narrator) call deterministic tools; a guardrail traces <b>every number</b> to a tool result." }, { id: "innovation", proof: "Gen AI that reasons and argues with itself (a red team attacks every plan), not AI that decorates a UI." }],
      google: ["Agent Development Kit", "Gemini 3.8 Flash", "Vertex AI", "Cloud Run"],
      body: "Give six Google ADK agents a single idea and watch them work. The <b>designer</b> builds the plan, the <b>analyst</b> simulates it, the <b>compliance officer</b> checks the law, the <b>site analyst</b> screens nature and flood, the <b>red team</b> tries to tear it apart, and the <b>narrator</b> tells you the truth. Every number is checked against a tool result, and the plan reaches the map only when you apply it. Try an example after the tour; it takes about a minute.",
      before: () => {
        setActOpen(false);
        setTab("studio");
      },
      wait: 600,
    },
    {
      element: '[data-tour="agents-panel"]',
      title: "And there's more under the hood",
      criteria: [{ id: "tech", proof: "A second ADK team of five (portfolio planner, value-of-information red team, data librarian, news scout with <b>Google Search grounding</b>, shock parser): <b>11 specialist Google ADK agents</b> in total." }],
      google: ["Agent Development Kit", "Google Search grounding", "Gemini 3.8 Flash"],
      body: "A second agent team: a planner that optimises a portfolio for downside risk, a red team that prices the value of more information, a librarian searching <b>7,489 public datasets</b>, a <b>news scout grounded in Google Search</b>, and a parser that turns tomorrow's headline into a validated simulator shock. All on Gemini through Vertex AI.",
    },
    {
      element: '[data-tour="clock"]',
      dim: false,
      title: "Press play. Watch a decade happen.",
      criteria: [{ id: "ux", proof: "A guided tour that <b>drives the real app</b>, plain-English cards, four currencies and one map for every layer: built for planners, not data scientists." }],
      body: "Hit play and watch your plan come alive year by year, through every incident we just threw at it.",
      before: () => setPulse((x) => x + 1),
    },
    {
      element: '[data-tour="links"]',
      title: "Built to be challenged. And it's not just Singapore.",
      criteria: [{ id: "tech", proof: "Back-tested against real built projects, with Monte Carlo and Sobol uncertainty and value-of-information analysis." }, { id: "innovation", proof: "A gallery of deliberately terrible plans that the engine catches: built to be argued with." }],
      body: "<b>Evidence</b>: backtests against real interventions, a gallery of deliberately terrible plans the engine catches, calibration, Monte Carlo and Sobol uncertainty, value of information. <b>Rules</b>: law drafted by AI with page-verified quotes, signed off by humans. <b>Open stack</b>: every dataset, its licence, and the paid tools HELIOS replaces.<br><br>But a world engine can't stop at one island. <b>Same engine, three more countries.</b> Next stop: <b>Bangkok</b>, where we put solar on real rooftops. Press <b>Fly to Bangkok</b>.",
    },
  ];

  // Film mode (/sg?film=1): full-bleed 3D only, with hooks for the capture script.
  const [film, setFilm] = useState(false);
  useEffect(() => {
    try {
      setFilm(new URLSearchParams(window.location.search).has("film"));
    } catch {}
  }, []);
  useEffect(() => {
    if (!film) return;
    (window as any).__heliosFilm = {
      area: (id: string | null) => selectArea(id, false),
      plan: async (area: string, ids: string[]) => {
        const r = await fetch("/api/studio/tools", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tool: "get_modifiers", args: { area, change_ids: ids } }) });
        const d = await r.json();
        if (d.ok) setModifiers(d.result.modifiers);
      },
      heat: setShowHeat,
      nature: setShowNature,
      flows: setShowFlows,
      agents: setAgentsOn,
      evSites: setShowEvSites,
      pulse: () => setPulse((p) => p + 1),
      year: setYear,
    };
  });

  const layers = [
    { on: showFlows, set: () => setShowFlows(!showFlows), icon: showFlows ? Eye : EyeOff, title: "Baseline flows — real fare-card OD" },
    { on: agentsOn, set: () => setAgentsOn(!agentsOn), icon: PersonStanding, title: "Living agents on real corridors" },
    { on: showHeat, set: () => setShowHeat(!showHeat), icon: Flame, title: "Effective heat exposure per corridor" },
    { on: showEvSites, set: () => setShowEvSites(!showEvSites), icon: Zap, title: "HELIO-recommended EV charging zones (click to accept)" },
    { on: showNature, set: () => setShowNature(!showNature), icon: Leaf, title: "Nature & flood: reserves, nature areas, coastal habitat, PUB flood-prone spots, heritage trees" },
  ];
  const tools: { mode: DrawMode; icon: any; label: string }[] = [
    { mode: "point", icon: MapPin, label: "Point" },
    { mode: "line", icon: Spline, label: "Corridor" },
    { mode: "polygon", icon: Hexagon, label: "Zone" },
  ];


  if (film)
    return (
      <main className="v2 relative h-screen w-screen overflow-clip">
        <FlowMap
          areaId={areaId ?? "island"}
          initialView={view}
          island
          flyTo={null}
          carShareByArea={carShareByArea}
          simulationReady={ready}
          boundary={boundary}
          markers={[]}
          drawMode={null}
          draft={[]}
          onDraftChange={() => {}}
          onFinish={() => {}}
          modifiers={mapModifiers}
          showFlows={showFlows}
          detected={diagnosis?.detected ?? []}
          highlightId={null}
          year={year}
          modeShare={shareForYear}
          agentsOn={agentsOn && ready}
          demandFactor={1}
          pulse={pulse}
          evSites={showEvSites ? evSites : []}
          onEvSiteClick={() => {}}
          showHeat={showHeat}
          showNature={showNature}
          objects3d={flags.objects3d}
        />
      </main>
    );

  return (
    <main className="v2 v2-shell relative h-screen w-screen overflow-clip" data-panel={panelOpen ? "open" : "closed"}>
      <h1 className="sr-only">{area ? `${area.name} plan` : "Singapore"}</h1>
      <SkipLinks
        links={[
          ...(area ? [{ target: SKIP_TARGETS.plan, label: "Skip to the plan", before: () => setTab("plan") }, { target: SKIP_TARGETS.results, label: "Skip to the results", before: () => setTab("impact") }] : []),
          { target: SKIP_TARGETS.map, label: "Skip to the map description" },
        ]}
      />
      {/* ── Map (full bleed, under the command bar) ───────────────────── */}
      <div className="absolute inset-0 top-12">
        <FlowMap
          areaId={areaId ?? "island"}
          initialView={view}
          island
          flyTo={flyTo}
          carShareByArea={carShareByArea}
          simulationReady={ready}
          pickedBuilding={site}
          onPickBuilding={(b) => {
            if (drawMode) return;
            setSite(b);
            setTab("site");
            if (b.areaId !== areaId) selectArea(b.areaId, false);
          }}
          boundary={boundary}
          markers={tab === "comply" ? markers : []}
          drawMode={drawMode}
          draft={draft}
          onDraftChange={setDraft}
          onFinish={finishGeometry}
          modifiers={mapModifiers}
          showFlows={showFlows}
          detected={diagnosis?.detected ?? []}
          highlightId={highlightId}
          year={year}
          modeShare={shareForYear}
          agentsOn={agentsOn && ready}
          demandFactor={result?.timeline[yearIdx]?.demandFactor ?? 1}
          pulse={pulse}
          evSites={showEvSites ? evSites : []}
          onEvSiteClick={(site) => addModifiers([evSiteModifier(site, year)])}
          showHeat={showHeat}
          showNature={showNature}
          objects3d={flags.objects3d}
          colourBlind={colourBlind}
          selectedModifierId={selectedModId}
          showMeasure={flags.objects3d}
          showObjectLabels={flags.objects3d && modifiers.length > 0 && modifiers.length <= 12}
          onPickModifier={flags.objects3d ? (id) => { setSelectedModId(id); setTab("plan"); } : undefined}
          recordable={flags.tour}
          onViewChange={(v) => setMapZoom(v.zoom)}
        />
        {flags.objects3d && <ShockAtmosphere shocks={shocksFromActive(activeShocks)} year={year} />}
      </div>

      {/* ── Command bar ───────────────────────────────────────────────── */}
      <header ref={setBar} className="v2-hdr-compact absolute top-0 inset-x-0 h-12 z-50 flex items-center gap-2 px-2 border-b border-line bg-ink-0/90 backdrop-blur overflow-x-auto overflow-y-hidden v2-noscroll">
        <Wordmark />
        <span className="h-5 w-px bg-line" />
        <AreaSwitcher current={area} onPick={(a) => selectArea(a.id)} />
        {area ? <span className="v2-hdr-full inline-flex whitespace-nowrap"><SimStatus area={area} /></span> : <span className="mono text-[9.5px] uppercase tracking-wider text-white/40 whitespace-nowrap v2-hdr-full">island world · 124k buildings</span>}
        {area && (
          <span className="v2-hdr-full inline-flex">
            <button onClick={() => { setSite(null); selectArea(null); }} className="v2-btn !h-7 whitespace-nowrap" title="Back to the whole island">
              Whole island
            </button>
          </span>
        )}
        <div className="v2-hdr-spacer" />
        <span className="v2-hdr-wide inline-flex"><AirChip city="singapore" onClick={() => setTab(area ? "context" : "island")} /></span>
        <GemmaStatus />
        <div className="v2-hdr-xl flex items-center gap-2" data-tour="layers">
          <Label className="v2-hdr-full">Pathway</Label>
          <select
            value={pathway}
            onChange={(e) => {
              const pw = e.target.value as PathwayId;
              setPathway(pw);
              runSimulation(modifiers, pw);
            }}
            className="mono h-7 rounded-[4px] border border-line bg-ink-1 px-2 text-[11px] text-white/80"
            title={PATHWAYS.find((p) => p.id === pathway)?.hint}
          >
            {PATHWAYS.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </div>
        <select aria-label="Currency" value={currency} onChange={(e) => setCurrency(e.target.value as CurrencyCode)} className="v2-hdr-xl mono h-7 rounded-[4px] border border-line bg-ink-1 px-1.5 text-[11px] text-white/80">
          {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <span className="v2-hdr-xl h-5 w-px bg-line" />
        <div className="flex items-center gap-1.5" data-tour="links">
          <span className="v2-hdr-xl"><GlossaryPanel inline /></span>
          <span data-tour="agents-panel" className="v2-hdr-xl"><AgentsPanel inline /></span>
          {moreTabs.length > 0 && area && (
            <NextMenu
              label="Guide & trust"
              items={[
                ...(flags.trust ? [{ id: "trust", label: "Is this plan any good?", hint: "Plain-language verdict, what was caught and what HELIOS cannot see", onClick: () => openMore("trust") }, { id: "cb", label: "Colour-blind palette", hint: "Use colours that stay distinct for colour-blind readers", on: colourBlind, onClick: () => setColourBlind(!colourBlind) }] : []),
                ...(flags.tour ? [{ id: "tour", label: "Direct a tour", hint: "A fly-through of this plan with captions", onClick: () => openMore("tour") }] : []),
                ...(flags.ar ? [{ id: "ar", label: "AR Scan", hint: "Put this plan on a table through a phone", onClick: () => openMore("ar") }] : []),
                ...(flags.voice ? [{ id: "lang", label: "Languages & read-aloud", hint: "A resident notice in thirteen languages, read aloud", onClick: () => openMore("lang") }] : []),
                ...(flags.builtCheck ? [{ id: "built", label: "Was it built?", hint: "Check a site photo against the plan", onClick: () => openMore("built") }] : []),
                ...(flags.paidCheck ? [{ id: "paid", label: "Paid site check", hint: "Hold a fee on PayPal; pay when the photo passes", onClick: () => openMore("paid") }] : []),
                ...(flags.farm ? [{ id: "farm", label: "Rooftop farm", hint: "How many people a roof or a new building could feed", onClick: () => openMore("farm") }] : []),
                ...(flags.food ? [{ id: "food", label: "Food supply", hint: "What an import cut does, and how far local farms go", onClick: () => openMore("food") }] : []),
              ]}
            />
          )}
          <DemoTour label="Singapore demo" storageKey="helios-sg-demo" steps={sgDemo} autoStart required next={{ href: "/bangkok", label: "Bangkok", from: "SG", to: "TH" }} />
          {ready && (
            <span className="v2-hdr-wide"><NewsAlert
              inline
              onApply={(presetId, y) => {
                if (!activeShocks.some((a) => a.presetId === presetId)) {
                  const next = [...activeShocks, { presetId, startYear: y }];
                  setActiveShocks(next);
                  runSimulation(modifiers, pathway, next);
                }
              }}
            /></span>
          )}
        </div>
      </header>

      {/* ── Left rail: layers + draw ──────────────────────────────────── */}
      <div className="absolute top-16 left-3 z-40 flex flex-col gap-2">
        <div className="v2-panel flex flex-col p-1 gap-0.5" data-tour="layer-rail">
          {layers.map((l, i) => {
            const Icon = l.icon;
            return (
              <button key={i} onClick={l.set} title={l.title} className={`h-8 w-8 flex items-center justify-center rounded-[4px] transition-colors ${l.on ? "text-signal-300 bg-signal-300/10" : "text-white/40 hover:text-white"}`}>
                <Icon size={15} />
              </button>
            );
          })}
        </div>
        <div className="v2-panel flex flex-col p-1 gap-0.5" data-tour="draw">
          {tools.map(({ mode, icon: Icon, label }) => (
            <button
              key={label}
              disabled={!ready}
              title={ready ? `Draw a ${label.toLowerCase()}` : "Simulation not built for this area yet"}
              onClick={() => {
                setDraft([]);
                setDrawMode(drawMode === mode ? null : mode);
              }}
              className={`h-8 w-8 flex items-center justify-center rounded-[4px] transition-colors disabled:opacity-25 ${drawMode === mode ? "text-warn-400 bg-warn-400/10" : "text-white/40 hover:text-white"}`}
            >
              <Icon size={15} />
            </button>
          ))}
        </div>
      </div>

      {/* Draw hint */}
      {drawMode && (
        <div className="absolute top-16 left-16 z-40 v2-panel flex items-center gap-2 px-3 h-9 text-[11.5px] text-white/70">
          <span className="v2-led text-warn-400" />
          {drawMode === "point"
            ? "Click the map to place a point"
            : draft.length === 0
              ? `Click to start the ${drawMode === "line" ? "corridor" : "zone"}`
              : `${draft.length} pts · ${canFinish ? "double-click or Finish" : `need ${drawMode === "line" ? 2 : 3}+`} · Esc cancels`}
          {flags.objects3d && drawMode !== "point" && draft.length >= 2 && (() => {
            const mode = drawMode as "line" | "polygon";
            const m = measureDraft(draft, mode);
            if (!m) return null;
            const g: ModifierGeometry = mode === "line" || draft.length < 3 ? { type: "LineString", coordinates: draft } : { type: "Polygon", coordinates: [[...draft, draft[0]]] };
            const cost = (caps: string[]) => money(buildModifier({ geometry: g, capabilityIds: caps, costTier: "med", builtYear: year }).economics.capexUsd);
            return (
              <span className="mono text-[10.5px] text-warn-300 whitespace-nowrap" title="Size is measured from the shape. Costs use the same unit costs as the simulation; you choose what it is after finishing.">
                {m.text} · {g.type === "LineString" ? `cycle lane ≈ ${cost(["allows_cycling"])} · covered walkway ≈ ${cost(["rain_protection", "walk_link"])}` : `trees ≈ ${cost(["adds_shade"])} · solar ≈ ${cost(["solar_canopy"])}`}
              </span>
            );
          })()}
          {canFinish && (
            <button onClick={finishNow} className="v2-btn-primary !h-7">
              <Check size={12} /> Finish
            </button>
          )}
          <button onClick={() => { setDrawMode(null); setDraft([]); }} className="text-white/40 hover:text-white">
            <X size={13} />
          </button>
        </div>
      )}

      {area && (
        <div className="absolute top-14 left-16 z-30">
          <MapSummary areaName={area.name} areaCentre={[areaView(area).longitude, areaView(area).latitude]} modifiers={modifiers} year={year} selectedId={selectedModId} onSelect={setSelectedModId} places={describedPlaces} result={modifiers.length ? result : null} feasibility={feasibility} />
        </div>
      )}

      {flags.objects3d && area && !drawMode && modifiers.length > 0 && (
        <div className="absolute top-[100px] left-16 z-30 hidden md:block">
          <SceneLegend modifiers={modifiers} year={year} zoom={mapZoom} colourBlind={colourBlind} selectedId={selectedModId} onSelect={(id) => { setSelectedModId(id); const m = modifiers.find((x) => x.id === id); if (m) lookAt(m.geometry.type === "Point" ? m.geometry.coordinates : m.geometry.type === "LineString" ? m.geometry.coordinates[Math.floor(m.geometry.coordinates.length / 2)] : m.geometry.coordinates[0][0]); }} />
        </div>
      )}

      {/* ── Area card (bottom-left) ───────────────────────────────────── */}
      {area ? (
      <div className="absolute bottom-4 left-3 z-30 v2-panel v2-ticks w-[270px] p-3 hidden md:block">
        <div className="flex items-center justify-between">
          <Label>{area.region}</Label>
          <ConfChip conf="measured" />
        </div>
        <div className="text-[15px] text-white mt-1">{area.name}</div>
        <div className="grid grid-cols-3 gap-2 mt-2.5">
          <Stat label="Residents" value={area.population ? `${(area.population / 1000).toFixed(0)}k` : "—"} />
          <Stat label="Transit to work" value={fmtPct(area.pt_share)} tone="signal" />
          <Stat label="Car to work" value={fmtPct(area.car_share)} tone="warn" />
        </div>
        <div className="mt-2 text-[10px] text-white/35 leading-snug">
          65+ {fmtPct(area.share_65_plus)} · HDB {fmtPct(area.share_hdb)} · {area.bus_stops} bus stops · {area.stations} stations · Census GHS 2025
        </div>
      </div>
      ) : (
        <div className="absolute bottom-4 left-3 z-30 v2-panel v2-ticks w-[300px] p-3 hidden md:block">
          <Label>Singapore · living world</Label>
          <div className="text-[15px] text-white mt-1">124k buildings · 5,205 stops · 187 stations</div>
          <div className="mt-2 grid gap-1 text-[10.5px] text-white/50">
            <span className="flex items-center gap-2"><span className="v2-led" style={{ color: "#f87171", width: 5, height: 5 }} /> Cars &amp; <span className="v2-led" style={{ color: "#5eead4", width: 5, height: 5 }} /> buses on the real road network</span>
            <span className="flex items-center gap-2"><span className="v2-led" style={{ color: "#a7f3e4", width: 5, height: 5 }} /> People &amp; <span className="v2-led" style={{ color: "#c4b5fd", width: 5, height: 5 }} /> cyclists on footpaths (zoom in)</span>
            <span className="flex items-center gap-2"><span className="v2-led" style={{ color: "#f5b83d", width: 5, height: 5 }} /> Trains on every MRT / LRT line</span>
          </div>
          <div className="mt-2 text-[10px] text-white/35 leading-snug">Buildings: OSM footprints + HDB storeys. Ambient traffic density follows each area's census car share (visual, not a forecast). The calibrated agent simulation runs where an area's LTA world is built.</div>
        </div>
      )}

      {/* ── Inspector ─────────────────────────────────────────────────── */}
      <aside data-tour="decide" className="v2-readable v2-aside absolute top-12 right-0 bottom-0 z-40 flex flex-col border-l border-line bg-ink-1">
        <button type="button" onClick={() => setPanelOpen((o) => !o)} aria-expanded={panelOpen} className="v2-aside-toggle" title={panelOpen ? "Hide the panel" : "Show the panel"}>
          <span aria-hidden>{panelOpen ? "›" : "‹"}</span><span className="sr-only">{panelOpen ? "Hide the panel" : "Show the panel"}</span>
        </button>
        {/* KPI strip — the three impact metrics, always visible in an area */}
        <div data-tour="kpis" className={`grid grid-cols-3 gap-3 px-4 py-3 border-b border-line ${area ? "" : "hidden"}`}>
          <Stat label="CO₂ avoided · 10y" value={s ? fmtInt(s.cumulativeCO2AvoidedTonnes) : "—"} unit="t" tone="signal" />
          <Stat label="Cost / tonne" value={s?.costPerTonneUsd ? formatMoney(s.costPerTonneUsd, currency) : "—"} tone={verdict?.tone === "bad" ? "risk" : verdict?.tone === "warn" ? "warn" : "default"} />
          <Stat label="Heat exposure" value={s ? formatHeatChange(s.heatExposureReducedPct) : "—"} tone={s && s.heatExposureReducedPct < 0 ? "warn" : "default"} sub={s && s.heatExposureReducedPct < 0 ? "Worse: this plan adds heat" : undefined} />
        </div>
        {flags.passport && area && modifiers.length > 0 && (
          <DecisionPassport
            className="mx-3 mt-2"
            change={passportChange}
            inScene={flags.objects3d && !!passportChange}
            simulated={!!passportChange && !!result && !running}
            votes={passportChange && consultTallies ? (({ support, oppose }) => ({ support, oppose }))(consultTallies.find((t) => t.changeId === passportChange.id) ?? { support: 0, oppose: 0 }) : null}
            application={applyStatus}
            screen={passportChange && feasibility?.byId[passportChange.id] ? { status: feasibility.byId[passportChange.id].status, line: feasibilityLine(feasibility.byId[passportChange.id]) } : null}
            supplier={passportChange ? supplierFor(passportChange) : null}
            onOpen={(stage) => {
              if (stage === "cleared" && flags.feasibility) openMore("feasible");
              else if (stage === "sourced" && flags.vendorCheck) openMore("vendor");
              else if (stage === "applied" && flags.apply) openMore("apply");
              else if (stage === "said" || stage === "seen") setTab("plan");
              else if (stage === "tested") setTab("impact");
              else if (stage === "asked" && flags.consult) openMore("consult");
              else if (stage === "verified" && flags.builtCheck) openMore("built");
              else if (stage === "paid" && flags.paidCheck) openMore("paid");
            }}
          />
        )}
        <Tabs<InspectorTab>
          value={tab}
          onChange={setTab}
          tabs={[
            { id: "studio" as InspectorTab, label: "Agents", icon: Bot },
            ...(!area ? [{ id: "island" as InspectorTab, label: "Singapore", icon: Globe2 }] : []),
            ...(site ? [{ id: "site" as InspectorTab, label: "Building", icon: Building2 }] : []),
            ...(area
              ? [
                  { id: "plan" as InspectorTab, label: "Plan", icon: ClipboardList, badge: modifiers.length ? <span className="mono text-[9.5px] text-warn-400">{modifiers.length}</span> : null },
                  { id: "impact" as InspectorTab, label: "Impact", icon: Activity },
                  { id: "context" as InspectorTab, label: "Context", icon: Layers },
                  { id: "nature" as InspectorTab, label: "Nature", icon: Leaf },
                  { id: "comply" as InspectorTab, label: "Comply", icon: Scale },
                  ...(moreTabs.length ? [{ id: "more" as InspectorTab, label: "More", icon: Sparkles }] : []),
                ]
              : []),
          ]}
        />
        <div className="flex-1 overflow-y-auto v2-scroll px-4 py-3 v2-embed">
          <div className={tab === "studio" ? "" : "hidden"}>
            <AgentStudio
              areaName={area?.name}
              scenario={{ pathway, evDisplacement, shocks: shocksFromActive(activeShocks) }}
              prefill={studioPrefill}
              onPlan={(planArea, mods, shocks) => {
                if (planArea !== areaId) {
                  pendingPlan.current = { area: planArea, mods, shocks };
                  selectArea(planArea);
                } else applyAgentPlan(mods, shocks);
              }}
            />
          </div>
          {tab === "island" && !area && <IslandPanel onPick={(a) => selectArea(a.id)} />}
          {tab === "site" && site && (
            <SiteInspector
              site={site}
              areaName={areaById(site.areaId)?.name ?? "Singapore"}
              bcaBuildings={areaBuildings}
              currency={currency}
              canSimulate={ready}
              onAddToWorld={(m) => {
                if (ready) addModifiers([m]);
                else setModifiers((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
              }}
            />
          )}
          {flags.chat && tab === "site" && site && (() => {
            const kx = 111320 * Math.cos((site.lat * Math.PI) / 180);
            const near = areaBuildings.filter((b) => b.lat != null && b.lng != null).map((b) => ({ b, d: Math.hypot((b.lng! - site.lng) * kx, (b.lat! - site.lat) * 111320) })).filter((x) => x.d < 80).sort((x, y) => x.d - y.d)[0]?.b;
            const years = near ? Object.keys(near.eui).sort() : [];
            const yr = years[years.length - 1];
            return <AskBuilding building={{ lng: site.lng, lat: site.lat, height: site.height, footprintM2: site.footprintM2, hdb: site.hdb, areaName: areaById(site.areaId)?.name ?? "Singapore", bca: near ? { name: near.name, type: near.building_type, euiLatest: yr ? near.eui[yr] : undefined, euiYear: yr, certificate: near.certificate?.rating } : null }} />;
          })()}
          {flags.chat && area && ready && (
            <div id="workspace-plan" tabIndex={-1} className={tab === "plan" ? "mb-4" : "hidden"}>
                  <ChatEditor
                    areaId={area.id}
                    areaName={area.name}
                    areaCentre={[areaView(area).longitude, areaView(area).latitude]}
                    modifiers={modifiers}
                    shocks={activeShocks}
                    year={year}
                    selectedId={selectedModId}
                    selectedBuilding={site && site.areaId === area.id ? [site.lng, site.lat] : null}
                    startYear={START_YEAR}
                    endYear={END_YEAR}
                    money={money}
                    allowSpeculative={flags.newKinds && speculative}
                    buildings={namedBuildings}
                    placement={placement}
                    voiceInput={flags.voice}
                    onApply={(mods, sh) => applyPlanState(mods, sh as ActiveShock[])}
                    onUndo={() => stepHistory(-1)}
                    onRedo={() => stepHistory(1)}
                    canUndo={history.canUndo}
                    canRedo={history.canRedo}
                    onLookAt={(pos) => lookAt(pos)}
                    onYear={setYear}
                    onSelect={setSelectedModId}
                  />
                  </div>
          )}
          {area && tab === "plan" && (
            ready ? (
              <div className="space-y-4">
                {historyOn && history.entries.length > 1 && (
                  <div>
                    <Label className="mb-1.5">Plan history</Label>
                    <HistoryStrip
                      entries={history.entries.map((e) => ({ id: e.id, label: e.label, at: e.at, co2: e.co2, costPerTonne: e.costPerTonne }))}
                      currentId={history.current?.id ?? null}
                      currency={currency}
                      onRestore={(id) => {
                        const e = history.restore(id);
                        if (e) applyPlanState(e.modifiers, e.shocks);
                      }}
                    />
                  </div>
                )}
                <div data-tour="parser">
                  <Label className="mb-2">Describe a change</Label>
                  {/* New changes land in the area being viewed (they used to land in Jurong East whatever the area). */}
                  <InterventionParser placeIndex={modifiers.length} centre={area.id === "jurong_east" ? undefined : [areaView(area).longitude, areaView(area).latitude]} onAdd={(m) => addModifiers([m])} />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <Label>Changes in the world</Label>
                    <span className="flex items-center gap-2">
                      {(modifiers.length > 0 || activeShocks.length > 0) && (
                        <button
                          onClick={() => {
                            setModifiers([]);
                            setActiveShocks([]);
                            setOptResult(null);
                            runSimulation([], pathway, []);
                          }}
                          className="mono text-[10px] text-white/45 hover:text-white underline-offset-2 hover:underline"
                          title="Remove every change and incident and start again"
                        >
                          Clear plan
                        </button>
                      )}
                      <span className="mono text-[10px] text-white/35">{modifiers.length}</span>
                    </span>
                  </div>
                  {modifiers.length === 0 ? (
                    <div className="text-[11.5px] text-white/40 leading-snug border border-dashed border-line rounded-[4px] p-3">
                      Draw a point, corridor or zone from the left rail, describe one above, or let HELIOS suggest a package. Agents on real LTA corridors react to every change.
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {modifiers.map((m) => (
                        <div key={m.id} className={`flex items-center justify-between rounded-[4px] border px-2.5 py-1.5 ${flags.objects3d && selectedModId === m.id ? "border-warn-400/60 bg-warn-400/[0.05]" : "border-line"}`}>
                          <div className={`min-w-0 ${flags.objects3d ? "cursor-pointer" : ""}`} onClick={flags.objects3d ? () => setSelectedModId(selectedModId === m.id ? null : m.id) : undefined}>
                            <div className="text-[12px] text-white/85 truncate">{m.label}</div>
                            <div className="mono text-[10px] text-white/35">
                              {flags.objects3d ? `${KIND_META[kindOf(m)].label} · ${measure(m.geometry).text}` : m.geometry.type} · {m.metadata.builtYear} · {formatMoney(m.economics.capexUsd, currency)}
                            </div>
                            <Badges className="mt-1" badges={badgesForModifier(m, { asOf: TODAY, host: areaBuildings.find((b) => b.id === m.metadata.hostBuildingId) ?? null })} />
                            {(flags.feasibility || flags.vendorCheck) && (() => {
                              const fr = feasibility?.byId[m.id];
                              const sup = supplierFor(m);
                              const step = "rounded-full border px-1.5 py-px text-[10px] leading-tight hover:border-signal-300/60";
                              const tone = (state: "ok" | "todo" | "bad" | "none") => (state === "ok" ? "border-emerald-400/50 text-emerald-200" : state === "todo" ? "border-amber-300/50 text-amber-100" : state === "bad" ? "border-red-400/50 text-red-200" : "border-line text-white/45");
                              return (
                                <div className="mt-1 flex flex-wrap gap-1">
                                  {flags.feasibility && fr && (
                                    <button type="button" title={feasibilityLine(fr)} onClick={(e) => { e.stopPropagation(); setSelectedModId(m.id); openMore("feasible"); }} className={`${step} ${tone(fr.status === "ok" ? "ok" : fr.status === "warning" ? "todo" : "bad")}`}>
                                      {fr.status === "ok" ? "Site and rules: clear" : fr.status === "warning" ? "Site and rules: needs attention" : "Site and rules: cannot be built as drawn"}
                                    </button>
                                  )}
                                  {flags.vendorCheck && sup.needed && (
                                    <button type="button" disabled={sup.listed === 0 && !sup.record} onClick={(e) => { e.stopPropagation(); setSelectedModId(m.id); openMore("vendor"); }} className={`${step} ${tone(sup.record ? (sup.record.decision === "do not proceed" ? "bad" : "ok") : sup.listed ? "todo" : "none")}`}>
                                      {sup.record ? `Supplier: ${sup.record.vendor}, ${sup.record.decision}` : sup.listed ? `Supplier: ${sup.listed} listed, none screened` : "Supplier: none listed"}
                                    </button>
                                  )}
                                  {flags.vendorCheck && !sup.needed && <span className={`${step} ${tone("none")}`}>Nothing to buy</span>}
                                </div>
                              );
                            })()}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              title="Feasibility report"
                              onClick={() => setReportTarget(m.id.startsWith("mod_ev_") ? { siteId: m.id.replace("mod_ev_", "") } : { intervention: modifierToReportInput(m) })}
                              className="text-white/30 hover:text-signal-300"
                            >
                              <FileText size={13} />
                            </button>
                            <button
                              title="Remove"
                              onClick={() => {
                                const next = modifiers.filter((x) => x.id !== m.id);
                                setModifiers(next);
                                runSimulation(next);
                              }}
                              className="text-white/30 hover:text-risk-400"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="grid gap-2">
                  <button disabled={running} onClick={() => runSimulation(modifiers)} className="v2-btn-primary w-full">
                    {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
                    {running ? "Agents reacting…" : modifiers.length ? `Simulate ${START_YEAR}–${END_YEAR}` : "Watch the area evolve"}
                  </button>
                  <button disabled={optimizing} onClick={runOptimizer} className="v2-btn w-full justify-center">
                    {optimizing ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} className="text-signal-300" />}
                    {optimizing ? "Scoring candidates… (up to a minute)" : `Suggest a package (${formatMoney(DISTRICT_BUDGET_USD, currency)} budget)`}
                  </button>
                  {result && modifiers.length > 0 && (
                    <button onClick={() => setActOpen(true)} className="v2-btn w-full justify-center text-white" data-tour="act">
                      <FileText size={13} /> Turn into an action plan →
                    </button>
                  )}
                  {result && (
                    <div className="flex gap-2" data-tour="compare">
                      <button onClick={() => setSlotA({ label: modifiers.length ? `${modifiers.length} changes` : "Policy only", count: modifiers.length, result })} className="v2-btn flex-1 justify-center" data-active={!!slotA}>
                        {slotA ? `A ✓ (${slotA.count})` : "Save as A"}
                      </button>
                      <button onClick={() => setSlotB({ label: modifiers.length ? `${modifiers.length} changes` : "Policy only", count: modifiers.length, result })} className="v2-btn flex-1 justify-center" data-active={!!slotB}>
                        {slotB ? `B ✓ (${slotB.count})` : "Save as B"}
                      </button>
                      {slotA && slotB && (
                        <button onClick={() => setCompareOpen(true)} className="v2-btn">Compare</button>
                      )}
                    </div>
                  )}
                </div>
                {optResult && (
                  <div data-tour="optimizer">
                  <OptimizerPanel result={optResult} currency={currency} acceptedIds={new Set(modifiers.map((m) => m.id))} onAccept={addModifiers} onClose={() => setOptResult(null)} />
                  </div>
                )}
              </div>
            ) : (
              <NotBuilt area={area} />
            )
          )}

          {area && tab === "impact" &&
            (result ? (
              <>
                <ReplacesStrip id="mobility_model" className="mb-3" />
                <div id="workspace-results" tabIndex={-1} data-tour="timeline">
                  <TimelinePanel result={result} yearIdx={yearIdx} currency={currency} />
                </div>
                {modifiers.length > 0 && <TravelResponse result={result} currency={currency} className="mb-3" />}
                {modifiers.length > 0 && <CarbonValueStrip result={result} onOpen={() => setTab("comply")} />}
                {modifiers.length > 0 && (
                  <div data-tour="residents">
                  <AreaResidents
                    planKey={`${area.id}|${pathway}|${modifiers.map((m) => m.id).join(",")}`}
                    body={{
                      areaId: area.id,
                      areaName: area.name,
                      changes: modifiers.map((m) => m.label),
                      summary: result.summary,
                      carShareBaseline: result.baselineTimeline[result.baselineTimeline.length - 1]?.modeShare.car,
                    }}
                  />
                  </div>
                )}
                {modifiers.length > 0 && <ReplacesStrip id="resident_panels" className="mt-3" />}
              </>
            ) : ready ? (
              <Loading />
            ) : (
              <NotBuilt area={area} />
            ))}

          {area && tab === "context" && (
            <div className="space-y-4">
              <HazePanel
                city="singapore"
                startYear={START_YEAR}
                injected={activeShocks.some((a) => a.presetId === "haze_live")}
                onInject={
                  ready
                    ? (shock) => {
                        const next = [...activeShocks.filter((a) => a.presetId !== "haze_live"), { presetId: "haze_live", startYear: START_YEAR, custom: shock }];
                        setActiveShocks(next);
                        runSimulation(modifiers, pathway, next);
                      }
                    : undefined
                }
              />
              {ready && <div>
                <Label className="mb-2">Shocks · resilience test</Label>
                <ShockPanel
                  active={activeShocks}
                  onChange={(next) => {
                    setActiveShocks(next);
                    runSimulation(modifiers, pathway, next);
                  }}
                  startYear={START_YEAR}
                  endYear={END_YEAR}
                  planLabels={modifiers.map((m) => m.label)}
                  onFareChange={(percent, builtYear, label) => {
                    const v = areaView(area), d = 5 / 111 / 2;
                    const ring: [number, number][] = [[v.longitude - d, v.latitude - d], [v.longitude + d, v.latitude - d], [v.longitude + d, v.latitude + d], [v.longitude - d, v.latitude + d], [v.longitude - d, v.latitude - d]];
                    const next = [...modifiers, buildFareChange({ type: "Polygon" as const, coordinates: [ring] }, builtYear, percent, label)];
                    setModifiers(next);
                    runSimulation(next, pathway, activeShocks);
                  }}
                />
              </div>}
              {(showEvSites || modifiers.some((m) => m.effects.chargingCapacityKWDelta)) && (
                <div>
                  <Label className="mb-2">EV displacement · how much charging replaces ICE</Label>
                  <Segmented
                    options={[
                      { id: "conservative", label: "Cons. 20%" },
                      { id: "base", label: "Base 50%" },
                      { id: "aggressive", label: "Aggr. 80%" },
                    ]}
                    value={evDisplacement}
                    onChange={(v) => {
                      setEvDisplacement(v as EvDisplacementLevel);
                      runSimulation(modifiers, pathway, activeShocks, v as EvDisplacementLevel);
                    }}
                  />
                </div>
              )}
              {diagnosis ? (
                <div data-tour="diagnosis">
                  <Label className="mb-2">Baseline diagnosis</Label>
                  <DiagnosisPanel diagnosis={diagnosis} onHoverCorridor={setHighlightId} />
                </div>
              ) : !ready ? (
                <CensusDetail area={area} />
              ) : (
                <Loading />
              )}
            </div>
          )}

          {area && tab === "nature" && <AreaNature areaId={area.id} areaName={area.name} showLayer={showNature} onToggleLayer={() => setShowNature(!showNature)} />}

          {area && tab === "more" && moreTabs.length > 1 && (
            <div className="mb-3 space-y-1.5" {...moreTabList.list}>
              {moreGroups.map(([name, tabs]) => (
                <div key={name} role="presentation" className="flex items-start gap-2">
                  <span role="presentation" className="w-[74px] shrink-0 pt-1 text-[10px] uppercase tracking-wide text-white/40">{name}</span>
                  <div role="presentation" className="flex flex-1 flex-wrap gap-1">
                    {tabs.map(([id, label]) => (
                      <button
                        key={id}
                        {...moreTabList.tab(id)}
                        className={`rounded-[4px] border px-2 py-1 text-[11px] transition-colors ${curMore === id ? "border-signal-300/60 bg-signal-400/15 text-white" : "border-line text-white/60 hover:border-white/25 hover:text-white"}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
          {flags.tour && area && (
            <div className={tab === "more" && (moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) === "tour" ? "" : "hidden"}>
              <TourPlayer
                areaName={area.name}
                areaView={areaView(area)}
                modifiers={modifiers}
                result={modifiers.length ? result : null}
                shocks={shocksFromActive(activeShocks)}
                year={year}
                onYearChange={setYear}
                onSelectModifier={setSelectedModId}
                places={describedPlaces}
                colourBlind={colourBlind}
                captionClassName="fixed bottom-28 left-1/2 md:left-[calc(50%-var(--panel-w)/2)] -translate-x-1/2 z-[60] w-[min(720px,calc(100vw-2rem))] md:w-[min(720px,calc(100vw-var(--panel-w)-60px))]"
              />
            </div>
          )}
          {area && tab === "more" && moreTabs.length > 0 && (
            <div className="space-y-3" {...(curMore ? moreTabList.panel(curMore) : {})}>
              <GuardrailLog />
              {curMore === "talk" && area && ready && (
                <TalkToCityPanel
                  modifiers={modifiers}
                  result={modifiers.length ? result : null}
                  shocks={activeShocks}
                  lang={lang}
                  areaName={area.name}
                  currency={currency}
                  year={year}
                  selectedId={selectedModId}
                  places={livePlaceNames}
                  onToolCall={(name, args) => {
                    const c = liveState.current;
                    return applyLiveEdit(
                      name,
                      args,
                      { modifiers: c.modifiers, shocks: c.activeShocks, year: c.year, selectedId: c.selectedModId },
                      {
                        areaName: area.name,
                        areaCentre: [areaView(area).longitude, areaView(area).latitude],
                        places: livePlaces,
                        selectedBuilding: site && site.areaId === area.id ? [site.lng, site.lat] : null,
                        startYear: START_YEAR,
                        endYear: END_YEAR,
                        money,
                        allowSpeculative: flags.newKinds && speculative,
                        buildings: namedBuildings,
                        placement,
                      },
                      { onApply: (m, s) => applyPlanState(m, s as ActiveShock[]), onYear: setYear, onSelect: setSelectedModId, onLookAt: (p) => lookAt(p), onUndo: () => stepHistory(-1), onRedo: () => stepHistory(1) },
                    );
                  }}
                  onOpenChat={() => setTab("plan")}
                />
              )}
              {(moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) === "trust" && (
                <TrustPanel result={modifiers.length ? result : null} modifiers={modifiers} currency={currency} role={role} onRoleChange={setRole} colourBlind={colourBlind} onColourBlindChange={setColourBlind} />
              )}
              {(moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) === "ar" && area && <ArScanPanel areaId={area.id} areaName={area.name} modifiers={modifiers} year={year} />}
              {(moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) === "built" && <BuiltCheckPanel modifiers={modifiers} year={year} />}
              {(moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) === "paid" && area && <PaidCheckPanel modifiers={modifiers} year={year} areaId={area.id} areaName={area.name} />}
              {(moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) === "auto" && area && ready && (
                <AutopilotPanel
                  area={{ id: area.id, name: area.name }}
                  year={year}
                  startYear={START_YEAR}
                  modifiers={modifiers}
                  corridors={diagnosis?.detected ?? []}
                  buildings={areaBuildings}
                  simulate={(mods, shocks) => simulateScenario(mods, START_YEAR, END_YEAR, pathway, shocks, evDisplacement, area.id)}
                  shocks={shocksFromActive(activeShocks)}
                  preRank={preRank}
                  onPlan={(mods) => { setModifiers(mods); runSimulation(mods, pathway, activeShocks, evDisplacement, true); }}
                  onShocks={(ids) => {
                    const next = ids.map((id) => ({ presetId: id, startYear: SHOCK_PRESETS.find((p) => p.id === id)?.defaultYear ?? START_YEAR + 1 }));
                    setActiveShocks(next);
                    runSimulation(modifiers, pathway, next, evDisplacement, true);
                  }}
                  money={money}
                />
              )}
              {flags.apply && area && (
                <div className={curMore === "apply" ? "" : "hidden"}>
                  {(() => {
                    const farm = planCandidates.find((c) => c.kind === "rooftop_farm");
                    if (!farm || modifiers.some((m) => m.kind === "rooftop_farm")) return null;
                    return (
                      <button
                        type="button"
                        className="v2-btn mb-2 w-full justify-center"
                        onClick={() => { const next = [...modifiers, farm.modifier]; setModifiers(next); runSimulation(next, pathway, activeShocks, evDisplacement, true); }}
                      >
                        Add a rooftop farm {farm.where} to the plan
                      </button>
                    );
                  })()}
                  <ApplyAgentPanel modifiers={modifiers} areaName={area.name} building={site && site.areaId === area.id ? { footprintM2: site.footprintM2, height: site.height } : undefined} onStatus={setApplyStatus} />
                </div>
              )}
              {curMore === "transplant" && area && <TransplantPanel modifiers={modifiers} result={modifiers.length ? result : null} areaName={area.name} money={money} />}
              {curMore === "orbit" && <OrbitPanel />}
              {curMore === "reality" && area && <PlanRealityPanel modifiers={modifiers} areaId={area.id} areaName={area.name} />}
              {curMore === "watch" && area && (
                <NewsWatchPanel
                  areaName={area.name}
                  country="sg"
                  onTest={ready ? (m) => {
                    if (m.type === "city_shock") {
                      if (activeShocks.some((a) => a.presetId === m.presetId)) return;
                      const next = [...activeShocks, { presetId: m.presetId, startYear: SHOCK_PRESETS.find((p) => p.id === m.presetId)?.defaultYear ?? START_YEAR + 1 }];
                      setActiveShocks(next);
                      runSimulation(modifiers, pathway, next, evDisplacement, true);
                    } else if (m.type === "food_preset") {
                      setWatchFoodPreset(m.presetId);
                      openMore("food");
                    } else if (m.type === "change_kind") {
                      setTab("plan");
                    }
                  } : undefined}
                />
              )}
              {curMore === "tabletop" && area && <TabletopPanel areaId={area.id} areaName={area.name} modifiers={modifiers} year={Math.max(START_YEAR + 1, year)} onAddChanges={addModifiers} placement={placement} />}
              {curMore === "alerts" && <AlertPanel area={{ id: SG_AREA_ID, name: "Singapore" }} triggers={sgAlertTriggers} />}
              {curMore === "vendor" && (
                <>
                  {passportChange && kindsForModifier(passportChange).length > 0 && (
                    <div className="mb-2 rounded-[4px] border border-line px-2.5 py-1.5 text-[11.5px] leading-snug text-white/70">
                      Suppliers for <span className="text-white/90">{passportChange.label}</span>. The decision you record here is kept with this change and carried into its contract.
                    </div>
                  )}
                  <VendorCheckPanel
                    city="Singapore"
                    assetKinds={vendorAssetKinds}
                    onDecision={(d) => {
                      setVendorDecision(d.record);
                      if (passportChange) setVendorByChange((cur) => ({ ...cur, [passportChange.id]: d.record }));
                    }}
                  />
                </>
              )}
              {curMore === "options" && area && ready && (
                <PlanOptionsPanel
                  area={{ id: area.id, name: area.name }}
                  year={year}
                  startYear={START_YEAR}
                  modifiers={modifiers}
                  corridors={diagnosis?.detected ?? []}
                  buildings={areaBuildings}
                  simulate={(mods, shocks) => simulateScenario(mods, START_YEAR, END_YEAR, pathway, shocks, evDisplacement, area.id)}
                  onPlan={(mods) => { setModifiers(mods); runSimulation(mods, pathway, activeShocks, evDisplacement, true); }}
                  money={money}
                  preRank={preRank}
                  scope={flags.instant ? surrogateScope ?? undefined : undefined}
                />
              )}
              {curMore === "challenge" && area && ready && (
                <ChallengerPanel
                  area={{ id: area.id, name: area.name }}
                  modifiers={modifiers}
                  simulate={(mods, shocks) => simulateScenario(mods, START_YEAR, END_YEAR, pathway, shocks, evDisplacement, area.id)}
                  candidates={planCandidates}
                  feasibility={feasibility}
                  money={money}
                  currency={currency}
                />
              )}
              {curMore === "instant" && area && (
                <SurrogatePanel
                  modifiers={modifiers}
                  shocks={scenarioShocks}
                  onConfirm={(mods, shocks) => simulateScenario(mods, START_YEAR, END_YEAR, pathway, shocks, evDisplacement, area.id)}
                  context={surrogateScope ?? undefined}
                />
              )}
              {curMore === "feasible" && (
                feasibility ? (
                  <FeasibilityPanel
                    plan={feasibility}
                    selectedId={selectedModId}
                    onSelect={setSelectedModId}
                    onShowOnMap={(lngLat) => lookAt(lngLat as LngLat, 17.2)}
                    onReduce={(id, change) => {
                      const cur = modifiers.find((m) => m.id === id);
                      const next = cur ? reduceToFeasible(cur, change) : null;
                      if (!next) return;
                      const mods = modifiers.map((m) => (m.id === id ? next : m));
                      setModifiers(mods);
                      runSimulation(mods, pathway, activeShocks, evDisplacement, true);
                    }}
                    onRemove={(id) => {
                      const mods = modifiers.filter((m) => m.id !== id);
                      setModifiers(mods);
                      runSimulation(mods, pathway, activeShocks, evDisplacement, true);
                    }}
                  />
                ) : (
                  <p className="text-sm text-ink-300" role="status">Loading the map features for this area…</p>
                )
              )}
              {flags.contract && area && (
                <div className={curMore === "contract" ? "" : "hidden"}>
                  <OutcomeContractPanel modifiers={modifiers} year={year} areaId={area.id} areaName={area.name} vendorCheck={vendorDecision} />
                </div>
              )}
              {flags.budget && area && (
                <div className={curMore === "budget" ? "" : "hidden"}>
                  <BudgetGamePanel
                    area={{ id: area.id, name: area.name }}
                    candidates={planCandidates}
                    simulate={(mods, shocks) => simulateScenario(mods, START_YEAR, END_YEAR, pathway, shocks, evDisplacement, area.id)}
                    shocks={shocksFromActive(activeShocks)}
                    money={money}
                    preRank={preRank}
                  />
                </div>
              )}
              {curMore === "block" && area && <BlockCard buildings={areaBuildings} areaName={area.name} baseline={null} result={result} modifiers={modifiers} year={year} />}
              {curMore === "town" && area && <TownHallPanel modifiers={modifiers} result={modifiers.length ? result : null} baseline={null} areaName={area.name} />}
              {curMore === "news" && (
                <HeadlinePanel
                  onCityShocks={ready ? (ids) => {
                    const next = ids.map((id) => ({ presetId: id, startYear: SHOCK_PRESETS.find((p) => p.id === id)?.defaultYear ?? START_YEAR + 1 }));
                    setActiveShocks(next);
                    runSimulation(modifiers, pathway, next, evDisplacement, true);
                  } : undefined}
                />
              )}
              {flags.consult && area && (
                <div className={(moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) === "consult" ? "" : "hidden"}>
                  <ConsultPanel modifiers={modifiers} year={year} areaId={area.id} areaName={area.name} onTallies={(t) => setConsultTallies(t.length ? t : null)} />
                </div>
              )}
              {(moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) === "food" && (
                <>
                  <FoodArcsMap className="mb-4" height={340} extraLocalVegT={Math.round(planFarmT * 10) / 10} />
                  <SgFoodShock key={watchFoodPreset ?? "default"} initialPresetId={watchFoodPreset} extraLocalVegT={Math.round(planFarmT * 10) / 10} />
                </>
              )}
              {(moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) === "farm" && (
                <div className="space-y-2">
                  {planFarmT > 0 && <div className="rounded-[4px] border border-line px-2 py-1.5 text-[11px] leading-snug text-white/70">Rooftop farms in this plan grow about {planFarmT.toFixed(1)} tonnes of vegetables a year (modelled, assumed yields).</div>}
                  <FarmSimulator key={site && site.areaId === area.id ? `${site.lng},${site.lat}` : "none"} building={site && site.areaId === area.id ? { footprintM2: site.footprintM2, height: site.height } : undefined} />
                </div>
              )}
              {(moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) === "lang" && area && (
                <div className="space-y-2.5">
                  <Label>Notice for residents</Label>
                  <LanguageBar lang={lang} onChange={setLang} />
                  <Translated key={`${lang}|${modifiers.map((m) => m.id).join(",")}`} text={residentNotice(area.name, modifiers, modifiers.length ? result : null)} lang={lang} editable speak />
                  <p className="text-[10px] text-white/35 leading-snug">Written by code from the plan and its simulated result, then translated by Gemini with every number checked against the English. Edit the draft before sharing it.</p>
                </div>
              )}
              {/*NEXT_MORE_PANELS*/}
            </div>
          )}

          {area && tab === "comply" && <ComplianceBody areaId={area.id} areaName={area.name} result={modifiers.length ? result : null} planCount={modifiers.length} />}
        </div>
      </aside>

      {/* ── Master clock ──────────────────────────────────────────────── */}
      {ready && (
        <div data-tour="clock" className="absolute bottom-4 z-40 left-1/2 -translate-x-1/2 md:left-[calc(50%-var(--panel-w)/2+135px)] max-w-[calc(100vw-var(--panel-w)-40px)]">
          <WorldTimeline
            startYear={START_YEAR}
            endYear={END_YEAR}
            year={year}
            onYearChange={setYear}
            playing={playing}
            onPlayingChange={(p) => {
              setPlaying(p);
              if (p && agentsOn && !verdictBad) setPulse((x) => x + 1);
            }}
            result={result}
            modifiers={modifiers}
            shocks={shocksFromActive(activeShocks)}
            currency={currency}
          />
        </div>
      )}

      {/* Placement check */}
      {feasibility && feasibility.counts.blocked + feasibility.counts.warning > 0 && (
        <button
          type="button"
          onClick={() => openMore("feasible")}
          className="absolute top-16 left-1/2 -translate-x-1/2 z-40 v2-panel px-3 py-2 max-w-[420px] border-warn-400/30 text-left"
        >
          <div className="flex items-center gap-1.5 text-[11px] text-warn-400 mb-1">
            <AlertTriangle size={12} /> Feasibility screen: {feasibility.summary}
          </div>
          {feasibility.results.filter((r) => r.status !== "ok").slice(0, 3).map((r) => (
            <div key={r.modifierId} className="text-[10.5px] text-white/70 leading-snug">
              <span className="text-white/85">{r.label}</span>: {r.status === "blocked" ? "cannot be built as drawn" : "needs attention"}. {r.issues[0]?.message}
            </div>
          ))}
          <div className="mt-1 text-[10px] text-white/45">Open the feasibility screen for reasons and fixes.</div>
        </button>
      )}
      {!feasibility && result?.placementWarnings && result.placementWarnings.length > 0 && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-40 v2-panel px-3 py-2 max-w-[420px] border-warn-400/30">
          <div className="flex items-center gap-1.5 text-[11px] text-warn-400 mb-1">
            <AlertTriangle size={12} /> Placement check — verify before committing
          </div>
          {result.placementWarnings.slice(0, 3).map((w) => (
            <div key={w.modifierId} className="text-[10.5px] text-white/70 leading-snug">
              <span className="text-white/85">{w.label}</span> — {w.flags[0].message} <span className="text-white/45">Fix: {w.flags[0].fix}</span>
            </div>
          ))}
        </div>
      )}

      {err && <div className="absolute bottom-24 left-1/2 -translate-x-1/2 z-50 v2-panel px-4 py-2 text-xs text-risk-300">{err}</div>}

      {reportTarget && <ReportView siteId={reportTarget.siteId} intervention={reportTarget.intervention} currency={currency} onClose={() => setReportTarget(null)} />}
      {actOpen && result && (
        <ActPanel result={result} modifiers={modifiers} currency={currency} shocks={shocksFromActive(activeShocks)} optResult={optResult} onClose={() => setActOpen(false)} />
      )}
      {compareOpen && slotA && slotB && <ScenarioCompare a={slotA} b={slotB} currency={currency} onClose={() => setCompareOpen(false)} />}
      {pendingGeometry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setPendingGeometry(null)}>
          <div className="max-h-[88vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            {flags.newKinds && (
              <KindPicker
                geometry={pendingGeometry}
                year={Math.max(START_YEAR + 1, year)}
                speculative={speculative}
                onSpeculativeChange={setSpeculative}
                money={money}
                onPick={(m) => {
                  setPendingGeometry(null);
                  addModifiers([m]);
                }}
              />
            )}
            <CapabilityPanel
              geometry={pendingGeometry}
              startYear={START_YEAR}
              endYear={END_YEAR}
              currency={currency}
              onConfirm={(m) => {
                setPendingGeometry(null);
                addModifiers([m]);
              }}
              onCancel={() => setPendingGeometry(null)}
            />
          </div>
        </div>
      )}
    </main>
  );
}

/** Cost per tonne net of carbon value, at the law vs the top of the 2030 range. */
function CarbonValueStrip({ result, onOpen }: { result: ScenarioResult; onOpen: () => void }) {
  const rows = carbonValue(result);
  const law = rows.find((r) => r.scenario === "law")!;
  const high = rows.find((r) => r.scenario === "high")!;
  const s = (n: number | null) => (n == null ? "—" : `S$${Math.round(n).toLocaleString("en-SG")}/t`);
  return (
    <div className="mt-3 rounded-[4px] border border-line p-2.5 text-[11px]">
      <div className="flex items-center justify-between">
        <Label>Net of carbon value</Label>
        <button onClick={onOpen} className="text-[10.5px] text-signal-300 hover:text-signal-200">What-if →</button>
      </div>
      <div className="grid grid-cols-2 gap-2 mt-1.5">
        <div>
          <div className="text-white/45">Law (S$45/t)</div>
          <div className={`mono ${law.flips ? "text-signal-300" : "text-white/85"}`}>{s(law.netCostPerTonneSgd)}</div>
        </div>
        <div>
          <div className="text-white/45">S$80/t by 2030 (proposed)</div>
          <div className={`mono ${high.flips ? "text-signal-300" : "text-warn-300"}`}>{s(high.netCostPerTonneSgd)}</div>
        </div>
      </div>
      <div className="text-[10px] text-white/35 mt-1">{high.flips ? "At S$80/t this plan pays for itself on carbon alone." : "No carbon price in the stated range makes this plan pay for itself on carbon alone."}</div>
    </div>
  );
}

function Loading() {
  return (
    <div className="flex items-center gap-2 py-8 justify-center text-[11.5px] text-white/40">
      <Loader2 size={13} className="animate-spin" /> Running the area…
    </div>
  );
}

function NotBuilt({ area }: { area: Area }) {
  return (
    <div className="space-y-3">
      <div className="rounded-[4px] border border-warn-400/30 bg-warn-400/[0.06] p-3">
        <div className="flex items-center gap-1.5 text-[12px] text-warn-300">
          <Terminal size={13} /> Simulation not built for {area.name} yet
        </div>
        <p className="text-[11.5px] text-white/60 mt-1.5 leading-snug">
          The 3D city, census profile and building compliance are live. The agent simulation needs one month of LTA fare-card data for this area. One command builds every area:
        </p>
        <pre className="mono mt-2 rounded-[3px] bg-ink-0 border border-line p-2 text-[10.5px] text-signal-200 whitespace-pre-wrap">python ingest/fetch_lta_national.py{"\n"}python ingest/build_area.py all</pre>
      </div>
      <div className="text-[11px] text-white/45 leading-snug flex items-start gap-1.5">
        <Building2 size={12} className="mt-0.5 shrink-0" /> Check the <b className="font-medium text-white/70">Comply</b> tab: BCA's measured energy data and Green Mark certificates already cover every listed building here.
      </div>
    </div>
  );
}

function CensusDetail({ area }: { area: Area }) {
  const rows: [string, string][] = [
    ["Residents", fmtInt(area.population)],
    ["Households", fmtInt(area.households)],
    ["Commuters (work)", fmtInt(area.commuters)],
    ["Transit to work", fmtPct(area.pt_share, 1)],
    ["Car to work", fmtPct(area.car_share, 1)],
    ["Taxi / private hire", fmtPct(area.taxi_share, 1)],
    ["Aged 65+", fmtPct(area.share_65_plus, 1)],
    ["Under 15", fmtPct(area.share_under_15, 1)],
    ["HDB · condo · landed", `${fmtPct(area.share_hdb)} · ${fmtPct(area.share_condo)} · ${fmtPct(area.share_landed)}`],
    ["Household income ≥ S$10k", fmtPct(area.share_hh_income_10k_plus)],
    ["Household income < S$3k", fmtPct(area.share_hh_income_below_3k)],
    ["Bus stops · stations", `${area.bus_stops} · ${area.stations}`],
    ["Land area", `${area.area_km2} km²`],
  ];
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <Label>Area profile</Label>
        <ConfChip conf="measured" />
      </div>
      <table className="w-full text-[11.5px]">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k} className="border-b border-line/60">
              <td className="py-1.5 text-white/50">{k}</td>
              <td className="py-1.5 text-right mono text-white/85">{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="text-[10px] text-white/35 mt-2">SingStat General Household Survey 2025 · URA MP2019 · LTA via data.gov.sg</div>
    </div>
  );
}
