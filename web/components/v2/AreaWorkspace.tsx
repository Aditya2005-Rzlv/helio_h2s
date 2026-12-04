"use client";

// HELIOS V2 — the area workspace ("control room"). One full-bleed living map of
// any Singapore planning area, a command bar, a left layer/draw rail and ONE
// tabbed inspector on the right: Plan → Impact → Context → Comply. Same engine
// and panels as V1 HELIOS Flow, re-composed so the planner's decision path reads
// left-to-right: see the area → change it → read the impact → check the rules.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Eye, EyeOff, PersonStanding, Zap, Flame, MapPin, Spline, Hexagon, Check, X, Play, Loader2, Sparkles, FileText,
  Trash2, ShieldCheck, ClipboardList, Activity, Layers, Scale, AlertTriangle, Building2, Terminal, Globe2, Leaf, Unlock, Bot,
  MessageSquare,
} from "lucide-react";
import FlowMap, { RING_MS, type DrawMode, type MapRing } from "@/components/flow/FlowMap";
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
// HELIOS Next (feature/helios-next): every piece below is behind a switch that defaults off.
import { useFlags } from "@/lib/next/flags";
import { usePlanHistory } from "@/components/next/usePlanHistory";
import ChatEditor from "@/components/next/ChatEditor";
import AskBuilding from "@/components/next/AskBuilding";
import { SceneLegend, ShockAtmosphere, KindPicker } from "@/components/next/SceneExtras";
import { buildFareChange, kindOf, KIND_META, componentsOf } from "@/lib/next/kinds";
import { distM, measure, measureDraft, type LngLat, geometryCentre } from "@/lib/next/geo";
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
import LivePulsePanel from "@/components/next/LivePulsePanel";
import PlanRealityPanel from "@/components/next/PlanRealityPanel";
import MapSummary from "@/components/next/MapSummary";
import { useFitBar } from "./useFitBar";
import SkipLinks, { SKIP_TARGETS } from "@/components/next/SkipLinks";
import { SG_AREA_ID, sgPresetAlertTriggers } from "@/lib/next/alerts/draft";
import { usePayState } from "@/components/next/DecisionPassport";
import { passport, type StageId } from "@/lib/next/passport";
import { StepHeader, PartSwitch, AlsoHere, ToolBar, type StepDef, type StepMark, type StepTool, type SideMode } from "@/components/v2/StepPanel";
import ImpactHero from "@/components/v2/ImpactHero";
import PlanTargets from "@/components/v2/PlanTargets";
import ConsultPanel from "@/components/next/ConsultPanel";
import AutopilotPanel from "@/components/next/AutopilotPanel";
import TownHallPanel from "@/components/next/TownHallPanel";
import HeadlinePanel from "@/components/next/HeadlinePanel";
import ApplyAgentPanel from "@/components/next/ApplyAgentPanel";
import FundFormAgent from "@/components/next/FundFormAgent";
import TransplantPanel from "@/components/next/TransplantPanel";
import OrbitPanel from "@/components/next/OrbitPanel";
import BlockCard from "@/components/next/BlockCard";
import OutcomeContractPanel from "@/components/next/OutcomeContractPanel";
import BudgetGamePanel from "@/components/next/BudgetGamePanel";
import { candidateSites } from "@/lib/next/autopilot";
import { pushback } from "@/lib/next/pushback";
import { parseWalkState, WALK_KEY } from "@/lib/next/walkthrough";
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
/** How far a drawn corridor end may sit from a stop and still be placed on it (guided run only). */
const SNAP_REACH_M = 250;
const END_YEAR = 2036;

type InspectorTab = "studio" | "island" | "site" | "plan" | "impact" | "context" | "nature" | "comply" | "report" | "more";
type MoreTab = "trust" | "tour" | "ar" | "built" | "paid" | "consult" | "auto" | "town" | "news" | "block" | "contract" | "budget" | "apply" | "transplant" | "orbit" | "talk" | "options" | "challenge" | "vendor" | "alerts" | "reality" | "watch" | "pulse" | "tabletop" | "instant" | "feasible" | "farm" | "food" | "lang";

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
  const [tab, setTab] = useState<InspectorTab>(initialAreaId ? "context" : "island");
  // The side panel can be put away so the map has the whole window.
  const [panelOpen, setPanelOpen] = useState(true);
  /** Width of the side panel in pixels once the planner has dragged its edge; null keeps the default. */
  const [panelPx, setPanelPx] = useState<number | null>(null);
  useEffect(() => {
    try {
      const saved = Number(window.localStorage.getItem("helios-panel-px"));
      if (saved >= 340) setPanelPx(saved);
    } catch {}
  }, []);
  const dragPanel = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    let last = 0;
    const move = (ev: PointerEvent) => {
      last = Math.round(Math.max(340, Math.min(window.innerWidth - ev.clientX, window.innerWidth * 0.72, 1100)));
      setPanelPx(last);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      try {
        if (last) window.localStorage.setItem("helios-panel-px", String(last));
      } catch {}
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  const resetPanel = () => {
    setPanelPx(null);
    try {
      window.localStorage.removeItem("helios-panel-px");
    } catch {}
  };
  const [drawMode, setDrawMode] = useState<DrawMode>(null);
  const [gaiaDock, setGaiaDock] = useState(false);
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

  // ── HELIOS Next state (inert while every switch is off) ─────────────────────────────────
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
    ["Build the plan", [["talk", "Talk to the city", flags.live], ["auto", "Find a plan", flags.autopilot], ["options", "Three plans", flags.planOptions], ["budget", "Budget game", flags.budget], ["news", "Herald: from a headline", flags.headline], ["tabletop", "Tabletop", flags.tabletop], ["instant", "Instant estimate", flags.instant]]],
    ["Test it", [["trust", "Is it any good?", flags.trust], ["challenge", "Challenge", flags.challenger], ["feasible", "Site and rules", flags.feasibility], ["orbit", "From orbit", flags.orbit], ["transplant", "Other city", flags.transplant], ["farm", "Rooftop farm", flags.farm], ["food", "Food", flags.food]]],
    ["Ask people", [["consult", "Residents", flags.consult], ["town", "Town hall", flags.townhall], ["block", "My block", flags.blockCard], ["lang", "Languages", flags.voice], ["tour", "Tour", flags.tour], ["ar", "AR Scan", flags.ar]]],
    ["Deliver it", [["vendor", "Suppliers", flags.vendorCheck], ["apply", "Apply for funds", flags.apply], ["contract", "Outcome contract", flags.contract], ["built", "Was it built?", flags.builtCheck], ["paid", "Paid check", flags.paidCheck], ["reality", "Plan vs reality", flags.planReality]]],
    ["Keep watch", [["alerts", "Alerts", flags.alerts], ["watch", "News watch", flags.newsWatch], ["pulse", "Public opinion, live", flags.newsWatch]]],
  ] as [string, [MoreTab, string, boolean][]][]).map(([name, tabs]) => [name, tabs.filter((t) => t[2])] as [string, [MoreTab, string, boolean][]]).filter(([, tabs]) => tabs.length > 0);
  const moreTabs = moreGroups.flatMap(([, tabs]) => tabs);
  const openMore = (t: MoreTab) => { setMoreTab(t); setTab("more"); };
  /** Which half of the area screen is open: what the area is like today, or the events that can be injected into it. */
  const [ctxPart, setCtxPart] = useState<"area" | "events">("area");
  /** What people are saying, on the overview: live public opinion or the press. */
  const [saying, setSaying] = useState<"pulse" | "watch">("pulse");
  const hasMore = (t: MoreTab) => moreTabs.some((m) => m[0] === t);
  const curMore: MoreTab | null = moreTabs.length ? (moreTabs.some((t) => t[0] === moreTab) ? moreTab : moreTabs[0][0]) : null;

  // ── The side panel is one ordered line of steps ─────────────────────────────────────────
  // Every tool sits in exactly one step: as a part of the step's main screen, or under "Also here".
  /** Where each tool lives in the panel's screens, its name and one line on what it does. */
  const TOOLS: Record<string, { label: string; hint: string; tab: InspectorTab; more?: MoreTab; part?: "area" | "events"; on: boolean; title?: string }> = {
    area: { label: "This area", hint: "The area today, what people say, and the plan so far", tab: "context", part: "area", on: true },
    alerts: { label: "Alerts", hint: "Draft and send alerts over Telegram", tab: "more", more: "alerts", on: hasMore("alerts") },
    tour: { label: "Tour", hint: "A guided flight through the plan", tab: "more", more: "tour", on: hasMore("tour") },
    plan: { label: "Add a change", hint: "Type it, say it, or draw it on the map", tab: "plan", on: true },
    talk: { label: "Talk to Gaia", hint: "A live spoken conversation about the plan", tab: "more", more: "talk", on: hasMore("talk") },
    auto: { label: "Find a plan", hint: "Set a goal and budget; it builds a plan", tab: "more", more: "auto", on: hasMore("auto") },
    options: { label: "Three plans", hint: "Safe, balanced and stretch for one budget", tab: "more", more: "options", on: hasMore("options") },
    budget: { label: "Budget game", hint: "Let the room split a budget by QR code", tab: "more", more: "budget", on: hasMore("budget") },
    ar: { label: "AR scan", hint: "The plan as a 3D model on a table", tab: "more", more: "ar", on: hasMore("ar") },
    tabletop: { label: "Tabletop", hint: "Read tokens placed on a printed map", tab: "more", more: "tabletop", on: hasMore("tabletop") },
    instant: { label: "Instant estimate", hint: "A fast estimate before the full run", tab: "more", more: "instant", on: hasMore("instant") },
    impact: { label: "Impact", hint: "Carbon, cost and heat, year by year", tab: "impact", on: true },
    nature: { label: "Nature and heat", hint: "Reserves, habitats, trees and flood spots", tab: "nature", on: true },
    trust: { label: "Is it any good?", hint: "The result in plain words, and how sure it is", tab: "more", more: "trust", on: hasMore("trust") },
    orbit: { label: "From orbit", hint: "A built site seen in satellite images", tab: "more", more: "orbit", on: hasMore("orbit") },
    transplant: { label: "Other city", hint: "Score the same plan in an Indian city", tab: "more", more: "transplant", on: hasMore("transplant") },
    farm: { label: "Rooftop farm", hint: "How many people a roof could feed", tab: "more", more: "farm", on: hasMore("farm") },
    food: { label: "Food", hint: "What an import cut does to supply", tab: "more", more: "food", on: hasMore("food") },
    events: { label: "Inject an event", hint: "Heatwave, haze, fuel prices and more, run through the plan", tab: "context", part: "events", on: true },
    news: { label: "From a headline", hint: "An agent turns a real news story into an event", tab: "more", more: "news", on: hasMore("news") },
    challenge: { label: "Challenge the plan", hint: "A second model argues against it, figures checked", tab: "more", more: "challenge", on: hasMore("challenge"), title: "Challenge" },
    comply: { label: "Laws and targets", hint: "Each target the plan answers to, and the clause", tab: "comply", on: true },
    feasible: { label: "Site check", hint: "Buildings, rail reserves, the boundary and the grid", tab: "more", more: "feasible", on: hasMore("feasible") },
    consult: { label: "Share with residents", hint: "A QR code to vote, and the tally as it moves", tab: "more", more: "consult", on: hasMore("consult") },
    town: { label: "Town hall", hint: "Five simulated residents react to the plan", tab: "more", more: "town", on: hasMore("town") },
    block: { label: "My block", hint: "What the plan means for one building", tab: "more", more: "block", on: hasMore("block") },
    lang: { label: "Languages", hint: "A notice for residents in their language", tab: "more", more: "lang", on: hasMore("lang") },
    vendor: { label: "Suppliers", hint: "Screen sellers, second-life first", tab: "more", more: "vendor", on: hasMore("vendor") },
    apply: { label: "Apply for funding", hint: "An agent reads the grant form and fills it from the plan", tab: "more", more: "apply", on: hasMore("apply") },
    paid: { label: "Paid check", hint: "A site photo, paid for only if it passes", tab: "more", more: "paid", on: hasMore("paid") },
    contract: { label: "Outcome contract", hint: "Pay for proof that it works, over visits", tab: "more", more: "contract", on: hasMore("contract") },
    report: { label: "Decision brief", hint: "The verdict and the PowerPoint deck", tab: "report", on: true },
    built: { label: "Was it built?", hint: "Check a site photo against the plan", tab: "more", more: "built", on: hasMore("built") },
    reality: { label: "Plan vs reality", hint: "Open the plan on a phone at the site", tab: "more", more: "reality", on: hasMore("reality") },
  };
  const tool = (k: string): StepTool | null => (TOOLS[k]?.on ? { key: k, label: TOOLS[k].label, hint: TOOLS[k].hint, title: TOOLS[k].title } : null);
  const toolList = (ks: string[]) => ks.map(tool).filter((t): t is StepTool => !!t);
  const steps: StepDef[] = useMemo(() => {
    const def = (id: string, label: string, hint: string, parts: string[], also: string[], extra?: StepTool[], optional?: boolean): StepDef => {
      const p = toolList(parts), a = toolList(also);
      // A step whose main tool is switched off opens on its first other tool.
      return p.length ? { id, label, hint, parts: p, also: a, extra, optional } : { id, label, hint, parts: a.slice(0, 1), also: a.slice(1), extra, optional };
    };
    return [
      def("overview", "Overview", "The area as it is today and what people say about it, then what you want to change.", ["area"], ["alerts", "tour"], [
        ...(hasMore("pulse") ? [{ key: "pulse", label: "Public opinion", hint: "What people are saying online about these changes" }] : []),
        ...(hasMore("watch") ? [{ key: "watch", label: "News", hint: "Today's press for the area, ready to test" }] : []),
      ]),
      def("decide", "Decide", "Add changes by typing, speaking, or drawing on the map.", ["plan"], ["talk", "auto", "options", "budget", "instant", "tabletop", "ar"]),
      def("result", "Result", "What the plan does for carbon, cost and heat, year by year.", ["impact"], ["nature", "trust", "orbit", "transplant", "farm", "food"]),
      def("stress", "Stress test", "Hit the plan with events, real headlines, and a model that argues against it.", ["events", "news", "challenge"], []),
      def("rules", "Rules", "Does the plan move the area closer to each target, and can it be built?", ["comply", "feasible"], []),
      def("residents", "Residents", "Put the plan to the people who live here. You can skip this step.", ["consult"], ["town", "block", "lang"], undefined, true),
      def("suppliers", "Suppliers", "Who can supply each change, second-life first, and are they sound?", ["vendor"], []),
      def("fund", "Fund and pay", "Apply for funding, then order a site check that is paid only if it passes.", ["apply", "paid"], ["contract"]),
      def("report", "Report", "The decision brief and deck, then whether it was built as planned.", ["report", "built", "reality"], []),
    ];
  }, [moreTabs.map((t) => t[0]).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The screen open now, as a tool key (or a screen outside the steps). */
  const viewKey: string = tab === "more" ? (curMore === "pulse" || curMore === "watch" ? "area" : curMore ?? "area") : tab === "context" ? (ctxPart === "events" ? "events" : "area") : tab;
  const stepOfKey = (k: string) => steps.findIndex((st) => st.parts.some((t) => t.key === k) || st.also.some((t) => t.key === k));
  const [lastStep, setLastStep] = useState(0);
  const keyStep = stepOfKey(viewKey);
  useEffect(() => {
    if (keyStep >= 0) setLastStep(keyStep);
  }, [keyStep]);
  const curStep = keyStep >= 0 ? keyStep : lastStep;
  const sideMode: SideMode | null =
    tab === "studio" ? { kicker: "Agent studio", label: "Agents", hint: "Describe a whole project and the agents plan it, place it and run it." }
    : tab === "site" && site ? { kicker: "Picked on the map", label: "Building", hint: "What this building is, who lives in it, and what it could carry." }
    : null;
  const goTool = (k: string) => {
    if (k === "pulse" || k === "watch") {
      setSaying(k);
      k = "area";
    }
    const t = TOOLS[k];
    if (!t) return;
    if (t.more) setMoreTab(t.more);
    if (t.part) setCtxPart(t.part);
    setTab(t.tab);
  };
  const goStep = (i: number) => {
    const st = steps[i];
    if (st?.parts[0]) goTool(st.parts[0].key);
  };
  const stepNow = steps[curStep];
  const openAlso = !sideMode && stepNow ? stepNow.also.find((t) => t.key === viewKey) ?? null : null;
  const bodyRef = useRef<HTMLDivElement>(null);
  const [flip, setFlip] = useState(0);
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
    setFlip((f) => 1 - f);
  }, [viewKey]);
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
      if (!t) return;
      const i = steps.findIndex((st) => st.id === t);
      if (i >= 0) goStep(i);
      else if (t === "context") { setCtxPart("area"); setTab("context"); }
      else if (TOOLS[t]) goTool(t);
      else if (["studio", "island", "plan", "impact", "nature", "comply", "report"].includes(t)) setTab(t as InspectorTab);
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
  /** A change typed in the overview's box, handed to Gaia on the Decide step. */
  const [chatIncoming, setChatIncoming] = useState<{ text: string; key: number } | null>(null);
  const [askText, setAskText] = useState("");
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

  // The map answers every change: a ring spreads from each change that joins the plan and the
  // camera flies to it; a change that is refused sends a red ring from where it was asked for.
  const [rings, setRings] = useState<MapRing[]>([]);
  const ring = (pos: LngLat, tone: MapRing["tone"]) => {
    const at = performance.now();
    setRings((r) => [...r.filter((x) => at - x.at < RING_MS), { id: `${tone}-${at}-${pos[0]}`, pos: [pos[0], pos[1]], tone, at }]);
  };
  const seenMods = useRef<{ area: string | null; ids: Set<string> } | null>(null);
  useEffect(() => {
    const ids = new Set(modifiers.map((m) => m.id));
    const before = seenMods.current;
    seenMods.current = { area: areaId, ids };
    // A plan that was loaded (first render, another area, a saved plan) is not an edit.
    if (!before || before.area !== areaId) return;
    const fresh = modifiers.filter((m) => !before.ids.has(m.id));
    if (!fresh.length || fresh.length === modifiers.length && modifiers.length > 1) return;
    fresh.forEach((m) => ring(geometryCentre(m.geometry), "landed"));
    lookAt(geometryCentre(fresh[fresh.length - 1].geometry));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modifiers, areaId]);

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
  // On the guided run a drawn corridor starts and ends on the nearest station or bus stop within
  // reach, so the same two stops give the same change, and so the same result, every time.
  const snapEnds = (g: ModifierGeometry): ModifierGeometry => {
    if (g.type !== "LineString" || g.coordinates.length < 2) return g;
    let guided = false;
    try {
      guided = parseWalkState(window.sessionStorage.getItem(WALK_KEY)).on;
    } catch {}
    const stops = livePlaces.filter((p) => p.type === "station" || p.type === "bus_stop");
    if (!guided || !stops.length) return g;
    const near = (pt: LngLat): LngLat => {
      const best = stops.reduce((b, p) => (distM(p.pos, pt) < distM(b.pos, pt) ? p : b));
      return distM(best.pos, pt) <= SNAP_REACH_M ? [best.pos[0], best.pos[1]] : pt;
    };
    const c = g.coordinates as LngLat[];
    const [a, z] = [near(c[0]), near(c[c.length - 1])];
    return a[0] === z[0] && a[1] === z[1] ? g : { type: "LineString", coordinates: [a, ...c.slice(1, -1), z] };
  };
  const finishGeometry = (g: ModifierGeometry) => {
    setPendingGeometry(snapEnds(g));
    setDrawMode(null);
  };
  // A ready point offered while a point is being placed: the best-ranked site from the EV charging
  // screen that the site check passes where it stands.
  const readyEvSite = useMemo(() => {
    const passes = (site: EvSite) => !placement || placement(buildModifier({ geometry: { type: "Point", coordinates: [site.lng, site.lat] }, capabilityIds: ["ev_charging"], costTier: "med", builtYear: START_YEAR }), modifiers).status === "ok";
    return evSites.find(passes) ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [evSites, placement]);
  // A ready line offered while a corridor is being drawn: from a station to the hospital stop within
  // walking distance of it, or, where there is none, between the area's two nearest stations.
  const readyLine = useMemo<{ label: string; geometry: ModifierGeometry } | null>(() => {
    const stations = livePlaces.filter((p) => p.type === "station");
    const line = (x: Place, y: Place): ModifierGeometry => ({ type: "LineString", coordinates: [[x.pos[0], x.pos[1]], [y.pos[0], y.pos[1]]] });
    for (const st of stations) {
      const hosp = livePlaces.filter((p) => p.type === "bus_stop" && /^(?!opp\b).*\bhosp/i.test(p.name) && distM(p.pos, st.pos) <= 800).sort((x, y) => distM(x.pos, st.pos) - distM(y.pos, st.pos))[0];
      if (hosp) return { label: "Station to hospital", geometry: line(st, hosp) };
    }
    const pair = stations.flatMap((x, i) => stations.slice(i + 1).map((y) => [x, y] as const)).filter(([x, y]) => distM(x.pos, y.pos) > 50).sort((p, q) => distM(p[0].pos, p[1].pos) - distM(q[0].pos, q[1].pos))[0];
    return pair ? { label: "Station to station", geometry: line(pair[0], pair[1]) } : null;
  }, [livePlaces]);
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

  // The dots carry where the followed change stands: the same stages the decision passport reads.
  const payState = usePayState(flags.passport ? passportChange?.id ?? null : null);
  const stages = useMemo(
    () =>
      passport({
        change: passportChange ? { id: passportChange.id, label: passportChange.label, createdBy: passportChange.metadata?.createdBy } : null,
        inScene: flags.objects3d && !!passportChange,
        simulated: !!passportChange && !!result && !running,
        votes: passportChange && consultTallies ? (({ support, oppose }) => ({ support, oppose }))(consultTallies.find((t) => t.changeId === passportChange.id) ?? { support: 0, oppose: 0 }) : null,
        application: applyStatus,
        applyNeeded: passportChange?.kind === "rooftop_farm",
        check: payState.check,
        pay: payState.pay,
        screen: passportChange && feasibility?.byId[passportChange.id] ? { status: feasibility.byId[passportChange.id].status, line: feasibilityLine(feasibility.byId[passportChange.id]) } : null,
        supplier: passportChange ? supplierFor(passportChange) : null,
      }),
    [passportChange, flags.objects3d, result, running, consultTallies, applyStatus, payState, feasibility, supplierFor],
  );
  const stageMark = (id: StageId): StepMark => {
    const st = stages.find((x) => x.id === id);
    return st ? { done: st.done, active: st.active, detail: st.detail } : { done: false, active: false };
  };
  const followed = passportChange ? ` (${passportChange.label})` : "";
  const marks: StepMark[] = steps.map((st) => {
    switch (st.id) {
      case "overview": return { done: modifiers.length > 0, active: false };
      case "decide": { const m = stageMark("said"); return { ...m, detail: m.detail && m.detail + followed }; }
      case "result": return stageMark("tested");
      case "stress": return { done: activeShocks.length > 0, active: false, detail: activeShocks.length ? `${activeShocks.length} ${activeShocks.length === 1 ? "event" : "events"} in the run.` : undefined };
      case "rules": return stageMark("cleared");
      case "residents": return stageMark("asked");
      case "suppliers": return stageMark("sourced");
      case "fund": { const ap = stageMark("applied"), pd = stageMark("paid"); return { done: pd.done, active: ap.done || ap.active || pd.active, detail: [ap.detail, pd.detail].filter(Boolean).join(" ") }; }
      case "report": return stageMark("verified");
      default: return { done: false, active: false };
    }
  });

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
      before: () => { setCtxPart("area"); setTab("context"); },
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
      before: () => { setCtxPart("events"); setTab("context"); },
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
    { on: showEvSites, set: () => setShowEvSites(!showEvSites), icon: Zap, title: "HELIOS-recommended EV charging zones (click to accept)" },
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
    <main className="v2 v2-shell relative h-screen w-screen overflow-clip" data-panel={panelOpen ? "open" : "closed"} style={panelPx ? ({ "--panel-size": `min(${panelPx}px, 72vw)` } as React.CSSProperties) : undefined}>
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
          rings={rings}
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
      {flags.chat && area && ready && !gaiaDock && (
        <button type="button" onClick={() => setGaiaDock(true)} className="fixed bottom-[206px] left-3 z-[46] flex items-center gap-2 rounded-full border border-signal-300/40 bg-[#0b0d12]/90 px-3.5 py-2 text-[12.5px] text-white shadow-xl backdrop-blur hover:border-signal-300">
          <MessageSquare size={14} className="text-signal-300" aria-hidden /> Ask Gaia
        </button>
      )}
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
          {drawMode === "point" && readyEvSite && (
            <button onClick={() => finishGeometry({ type: "Point", coordinates: [readyEvSite.lng, readyEvSite.lat] })} className="v2-btn !h-7 whitespace-nowrap" title={`Use the best-ranked site from the EV charging screen that passes the site check: ${readyEvSite.name}`}>
              Recommended EV site
            </button>
          )}
          {drawMode === "line" && readyLine && draft.length === 0 && (
            <button onClick={() => finishGeometry(readyLine.geometry)} className="v2-btn !h-7 whitespace-nowrap" title="Use this ready line instead of drawing one">
              {readyLine.label}
            </button>
          )}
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
        <div role="separator" aria-orientation="vertical" aria-label="Drag to resize the panel. Double-click to reset." title="Drag to resize. Double-click to reset." onPointerDown={dragPanel} onDoubleClick={resetPanel} className="v2-aside-grip" />
        <button type="button" onClick={() => setPanelOpen((o) => !o)} aria-expanded={panelOpen} className="v2-aside-toggle" title={panelOpen ? "Hide the panel" : "Show the panel"}>
          <span aria-hidden>{panelOpen ? "›" : "‹"}</span><span className="sr-only">{panelOpen ? "Hide the panel" : "Show the panel"}</span>
        </button>
        {area ? (
          <StepHeader
            steps={steps}
            current={curStep}
            marks={marks}
            mode={sideMode}
            onGo={goStep}
            onLeaveMode={() => goStep(lastStep)}
            onAgents={() => (tab === "studio" ? goStep(lastStep) : setTab("studio"))}
            agentsOn={tab === "studio"}
            onPickTool={(_, k) => goTool(k)}
          />
        ) : (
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
        )}
        <div ref={bodyRef} className="flex-1 overflow-y-auto overflow-x-hidden v2-scroll v2-embed px-5 pb-8 pt-5">
          <div className="v2-stepbody" data-flip={flip}>
          {area && !sideMode && stepNow && (openAlso ? (
            <ToolBar label={openAlso.label} hint={openAlso.hint} backTo={stepNow.parts[0].label} onBack={() => goStep(curStep)} />
          ) : (
            <PartSwitch
              parts={stepNow.parts}
              value={viewKey}
              onChange={goTool}
              variant={stepNow.id === "stress" ? "cards" : "tabs"}
              icons={stepNow.id === "stress" ? { events: <Zap size={13} />, news: <FileText size={13} />, challenge: <ShieldCheck size={13} /> } : undefined}
            />
          ))}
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
            <div
              id="workspace-plan"
              tabIndex={-1}
              // Gaia can be lifted out of the Plan tab and kept open over the bottom of the map.
              className={gaiaDock ? "fixed bottom-[206px] left-3 z-[46] w-[min(92vw,400px)] rounded-xl border border-white/15 bg-[#0b0d12]/95 p-2 shadow-2xl backdrop-blur" : tab === "plan" ? "mb-6" : "hidden"}
            >
                  {gaiaDock && (
                    <div className="mb-1 flex items-center justify-between px-1 text-[11px] text-white/55">
                      <span>Gaia · ask for a change, or ask why</span>
                      <button type="button" onClick={() => setGaiaDock(false)} aria-label="Put Gaia back in the Plan tab" className="rounded p-1 hover:bg-white/10 hover:text-white"><X size={12} aria-hidden /></button>
                    </div>
                  )}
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
                    challenge={(plan, added) =>
                      pushback(
                        {
                          plan,
                          added,
                          candidates: planCandidates,
                          simulate: (mods) => simulateScenario(mods, START_YEAR, END_YEAR, pathway, shocksFromActive(activeShocks), evDisplacement, area.id),
                          money,
                          inert: componentsOf(added).length === 0,
                        },
                        kindOf(added),
                      )
                    }
                    onRefused={(pos) => {
                      ring(pos, "refused");
                      lookAt(pos);
                    }}
                    onApply={(mods, sh) => applyPlanState(mods, sh as ActiveShock[])}
                    onUndo={() => stepHistory(-1)}
                    onRedo={() => stepHistory(1)}
                    canUndo={history.canUndo}
                    canRedo={history.canRedo}
                    onLookAt={(pos) => lookAt(pos)}
                    onYear={setYear}
                    onSelect={setSelectedModId}
                    incoming={chatIncoming}
                    large={!gaiaDock}
                  />
                  </div>
          )}
          {area && tab === "plan" && (
            ready ? (
              <div>
                {!flags.chat && <p className="mb-6 text-[13px] leading-snug text-white/60">Draw a change on the map, or describe one below.</p>}
                <section className="v2-sec">
                  <div className="v2-sec-head"><span className="v2-sec-title">Or draw it on the map</span></div>
                  <div className="grid grid-cols-3 gap-2">
                    {tools.map(({ mode, icon: Icon, label }) => (
                      <button key={label} type="button" onClick={() => { setDraft([]); setDrawMode(drawMode === mode ? null : mode); }} aria-pressed={drawMode === mode} className="v2-btn !h-11 justify-center !text-[12.5px]" data-active={drawMode === mode}>
                        <Icon size={15} aria-hidden /> {label}
                      </button>
                    ))}
                  </div>
                </section>
                <section className="v2-sec">
                  <div className="v2-sec-head">
                    <span className="v2-sec-title">Changes in the plan{modifiers.length ? ` · ${modifiers.length}` : ""}</span>
                    {(modifiers.length > 0 || activeShocks.length > 0) && (
                      <button
                        onClick={() => {
                          setModifiers([]);
                          setActiveShocks([]);
                          setOptResult(null);
                          runSimulation([], pathway, []);
                        }}
                        className="text-[12px] text-white/50 hover:text-white"
                        title="Remove every change and incident and start again"
                      >
                        Clear plan
                      </button>
                    )}
                  </div>
                  {modifiers.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-line px-4 py-4 text-[12.5px] leading-snug text-white/50">
                      Nothing yet. Each change you add is simulated with real trips in this area.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {modifiers.map((m) => (
                        <div key={m.id} className={`flex items-start justify-between gap-3 rounded-xl border px-3.5 py-3 ${flags.objects3d && selectedModId === m.id ? "border-warn-400/60 bg-warn-400/[0.05]" : "border-line bg-white/[0.02]"}`}>
                          <div className={`min-w-0 flex-1 ${flags.objects3d ? "cursor-pointer" : ""}`} onClick={flags.objects3d ? () => setSelectedModId(selectedModId === m.id ? null : m.id) : undefined}>
                            <div className="text-[13px] leading-snug text-white/90">{m.label}</div>
                            <div className="mono mt-0.5 text-[11px] leading-snug text-white/45">
                              {flags.objects3d ? `${KIND_META[kindOf(m)].label} · ${measure(m.geometry).text}` : m.geometry.type} · {m.metadata.builtYear} · {formatMoney(m.economics.capexUsd, currency)}
                            </div>
                            <Badges className="mt-1" badges={badgesForModifier(m, { asOf: TODAY, host: areaBuildings.find((b) => b.id === m.metadata.hostBuildingId) ?? null })} />
                            {(flags.feasibility || flags.vendorCheck) && (() => {
                              const fr = feasibility?.byId[m.id];
                              const sup = supplierFor(m);
                              const step = "rounded-full border px-2 py-0.5 text-[11px] leading-snug text-left hover:border-signal-300/60";
                              const tone = (state: "ok" | "todo" | "bad" | "none") => (state === "ok" ? "border-emerald-400/50 text-emerald-200" : state === "todo" ? "border-amber-300/50 text-amber-100" : state === "bad" ? "border-red-400/50 text-red-200" : "border-line text-white/45");
                              return (
                                <div className="mt-2 flex flex-wrap gap-1.5">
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
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              title="Feasibility report"
                              onClick={() => setReportTarget(m.id.startsWith("mod_ev_") ? { siteId: m.id.replace("mod_ev_", "") } : { intervention: modifierToReportInput(m) })}
                              className="flex h-7 w-7 items-center justify-center rounded-md text-white/40 hover:bg-white/5 hover:text-signal-300"
                            >
                              <FileText size={14} />
                            </button>
                            <button
                              title="Remove"
                              onClick={() => {
                                const next = modifiers.filter((x) => x.id !== m.id);
                                setModifiers(next);
                                runSimulation(next);
                              }}
                              className="flex h-7 w-7 items-center justify-center rounded-md text-white/40 hover:bg-white/5 hover:text-risk-400"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="mt-3 grid gap-2">
                    <button disabled={running} onClick={() => runSimulation(modifiers)} className="v2-btn-primary w-full !h-11 !text-[13.5px]">
                      {running ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
                      {running ? "Agents reacting…" : modifiers.length ? `Simulate ${START_YEAR}–${END_YEAR}` : "Watch the area evolve"}
                    </button>
                    <button disabled={optimizing} onClick={runOptimizer} className="v2-btn w-full justify-center !h-10 !text-[12.5px]">
                      {optimizing ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} className="text-signal-300" />}
                      {optimizing ? "Scoring candidates, up to a minute" : `Suggest a package (${formatMoney(DISTRICT_BUDGET_USD, currency)} budget)`}
                    </button>
                  </div>
                  {optResult && (
                    <div data-tour="optimizer" className="mt-4">
                    <OptimizerPanel result={optResult} currency={currency} acceptedIds={new Set(modifiers.map((m) => m.id))} onAccept={addModifiers} onClose={() => setOptResult(null)} />
                    </div>
                  )}
                </section>
                {historyOn && history.entries.length > 1 && (
                  <section className="v2-sec">
                    <div className="v2-sec-head"><span className="v2-sec-title">Plan history</span></div>
                    <HistoryStrip
                      entries={history.entries.map((e) => ({ id: e.id, label: e.label, at: e.at, co2: e.co2, costPerTonne: e.costPerTonne }))}
                      currentId={history.current?.id ?? null}
                      currency={currency}
                      onRestore={(id) => {
                        const e = history.restore(id);
                        if (e) applyPlanState(e.modifiers, e.shocks);
                      }}
                    />
                  </section>
                )}
                <details data-tour="parser" className="v2-sec group rounded-xl border border-line bg-white/[0.015]">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
                    <span className="min-w-0">
                      <span className="block text-[13px] text-white/85">A new kind of change?</span>
                      <span className="mt-0.5 block text-[12px] leading-snug text-white/45">Describe any intervention in detail and it is costed and placed.</span>
                    </span>
                    <span className="shrink-0 text-[12px] text-signal-300 group-open:hidden">Describe</span>
                    <span className="hidden shrink-0 text-[12px] text-white/50 group-open:inline">Close</span>
                  </summary>
                  <div className="border-t border-line px-4 pb-4 pt-3">
                  {/* New changes land in the area being viewed (they used to land in Jurong East whatever the area). */}
                  <InterventionParser placeIndex={modifiers.length} centre={area.id === "jurong_east" ? undefined : [areaView(area).longitude, areaView(area).latitude]} onAdd={(m) => addModifiers([m])} />
                  </div>
                </details>
              </div>
            ) : (
              <NotBuilt area={area} />
            )
          )}

          {area && tab === "impact" &&
            (result ? (
              <>
                {modifiers.length === 0 && <p className="mb-4 rounded-xl border border-dashed border-line px-4 py-3 text-[12.5px] leading-snug text-white/55">No changes yet: this is the area on its own. Add a change in Decide to see what it does.</p>}
                <div id="workspace-results" tabIndex={-1}>
                  <ImpactHero
                    result={result}
                    year={year}
                    onYear={setYear}
                    playing={playing}
                    onPlaying={(p) => {
                      setPlaying(p);
                      if (p && agentsOn && !verdictBad) setPulse((x) => x + 1);
                    }}
                    currency={currency}
                  />
                </div>
                <div className="v2-sec">
                  <div className="v2-sec-head"><span className="v2-sec-title">Behind the numbers</span></div>
                  <TimelinePanel result={result} yearIdx={yearIdx} currency={currency} hideHead />
                </div>
                <ReplacesStrip id="mobility_model" className="mt-3" />
                {modifiers.length > 0 && <TravelResponse result={result} currency={currency} className="mt-6 mb-3" />}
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
              {ctxPart === "events" && <HazePanel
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
              />}
              {ready && ctxPart === "events" && <div>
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
              {ctxPart === "events" && (showEvSites || modifiers.some((m) => m.effects.chargingCapacityKWDelta)) && (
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
              {ctxPart === "area" && (
                <div>
                  <section className="v2-sec">
                    <div className="v2-sec-head"><span className="v2-sec-title">{area.name} today</span><ConfChip conf="measured" /></div>
                    <div className="grid grid-cols-3 gap-2">
                      {([["Residents", area.population ? `${(area.population / 1000).toFixed(0)}k` : "—", "text-white"], ["Transit to work", fmtPct(area.pt_share), "text-signal-300"], ["Car to work", fmtPct(area.car_share), "text-warn-300"]] as const).map(([k, v, c]) => (
                        <div key={k} className="rounded-xl border border-line bg-white/[0.02] px-3 py-3">
                          <div className={`mono text-[20px] leading-none ${c}`}>{v}</div>
                          <div className="mt-2 text-[11.5px] leading-tight text-white/50">{k}</div>
                        </div>
                      ))}
                    </div>
                  </section>
                  <section className="v2-sec rounded-2xl border border-signal-300/25 bg-gradient-to-b from-signal-300/[0.07] to-transparent p-4">
                    <label htmlFor="overview-ask" className="block text-[15px] font-medium text-white">What do you want to change?</label>
                    <form
                      className="mt-3 flex h-12 items-center gap-1 rounded-lg border border-line bg-ink-1 pl-3 pr-1 focus-within:border-signal-300/60"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const t = askText.trim();
                        if (t.length >= 2 && flags.chat && ready) setChatIncoming({ text: t, key: Date.now() });
                        setAskText("");
                        goTool("plan");
                      }}
                    >
                      <input id="overview-ask" value={askText} onChange={(e) => setAskText(e.target.value)} maxLength={400} placeholder="e.g. shade the walk to the station" className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-white placeholder:text-white/30 outline-none" />
                      <button type="submit" className="v2-btn-primary !h-9 shrink-0 !rounded-md !px-3">Go</button>
                    </form>
                    <button
                      type="button"
                      onClick={() => {
                        const t = askText.trim();
                        if (t.length >= 2) setStudioPrefill({ text: t, key: Date.now() });
                        setTab("studio");
                      }}
                      className="mt-3 inline-flex items-center gap-1.5 text-left text-[12.5px] leading-snug text-signal-300 hover:text-signal-200"
                    >
                      <Bot size={14} className="shrink-0" aria-hidden /> Or describe a whole project and let the agents plan it
                    </button>
                  </section>
                  {(hasMore("pulse") || hasMore("watch")) && (
                    <section className="v2-sec">
                      <div className="v2-sec-head"><span className="v2-sec-title">What people are saying</span></div>
                      {hasMore("pulse") && hasMore("watch") && (
                        <PartSwitch parts={[{ key: "pulse", label: "Public opinion", hint: "" }, { key: "watch", label: "News", hint: "" }]} value={saying} onChange={(k) => setSaying(k as "pulse" | "watch")} />
                      )}
                      {saying === "pulse" && <LivePulsePanel areaName={area.name} country="sg" kinds={modifiers.map((m) => kindOf(m))} />}
              {saying === "watch" && (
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
                      goTool("plan");
                    }
                  } : undefined}
                />
              )}
                    </section>
                  )}
                  <section className="v2-sec">
                    <div className="v2-sec-head">
                      <span className="v2-sec-title">Changes in the plan{modifiers.length ? ` · ${modifiers.length}` : ""}</span>
                      {modifiers.length > 0 && <button type="button" onClick={() => goTool("plan")} className="v2-sec-link">Open in Decide</button>}
                    </div>
                    {modifiers.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-line px-4 py-4 text-[12.5px] leading-snug text-white/50">No changes yet.</p>
                    ) : (
                      <ul className="space-y-2">
                        {modifiers.map((m) => (
                          <li key={m.id}>
                            <button type="button" onClick={() => { setSelectedModId(m.id); goTool("plan"); }} className="flex w-full items-start justify-between gap-3 rounded-xl border border-line bg-white/[0.02] px-3.5 py-3 text-left hover:border-white/20">
                              <span className="min-w-0 text-[13px] leading-snug text-white/90">{m.label}</span>
                              <span className="mono shrink-0 text-[12px] text-white/50">{formatMoney(m.economics.capexUsd, currency)}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                  <section className="v2-sec">
                    <div className="v2-sec-head"><span className="v2-sec-title">Where the area struggles</span></div>
                    {diagnosis ? (
                      <div data-tour="diagnosis">
                        <DiagnosisPanel diagnosis={diagnosis} onHoverCorridor={setHighlightId} />
                      </div>
                    ) : !ready ? (
                      <CensusDetail area={area} />
                    ) : (
                      <Loading />
                    )}
                  </section>
                </div>
              )}
            </div>
          )}

          {area && tab === "nature" && <AreaNature areaId={area.id} areaName={area.name} showLayer={showNature} onToggleLayer={() => setShowNature(!showNature)} />}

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
            <div className="space-y-4">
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
                      { onApply: (m, s) => applyPlanState(m, s as ActiveShock[]), onYear: setYear, onSelect: setSelectedModId, onLookAt: (p) => lookAt(p), onUndo: () => stepHistory(-1), onRedo: () => stepHistory(1), onRefused: (p) => { ring(p, "refused"); lookAt(p); } },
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
                  <FundFormAgent modifiers={modifiers} areaName={area.name} year={year} summary={modifiers.length && result ? result.summary : null} horizonYears={END_YEAR - START_YEAR} />
                  <details className="mt-3 rounded-[4px] border border-line p-2.5">
                  <summary className="cursor-pointer text-[12px] text-white/70">Rooftop farm tender</summary>
                  <div className="mt-2">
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
                  </details>
                </div>
              )}
              {curMore === "transplant" && area && <TransplantPanel modifiers={modifiers} result={modifiers.length ? result : null} areaName={area.name} money={money} />}
              {curMore === "orbit" && <OrbitPanel />}
              {curMore === "reality" && area && <PlanRealityPanel modifiers={modifiers} areaId={area.id} areaName={area.name} />}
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

          {area && tab === "comply" && (
            <>
              <PlanTargets modifiers={modifiers} result={modifiers.length ? result : null} buildings={areaBuildings} asOf={TODAY} />
              <div className="v2-sec">
                <div className="v2-sec-head"><span className="v2-sec-title">Laws and rules in detail</span></div>
                <ComplianceBody areaId={area.id} areaName={area.name} result={modifiers.length ? result : null} planCount={modifiers.length} />
              </div>
            </>
          )}

          {area && tab === "report" && (
            <div>
              <section className="v2-sec rounded-2xl border border-line bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5">
                <div className="flex items-center gap-2 text-[15px] font-medium text-white"><FileText size={16} className="text-signal-300" aria-hidden /> Decision brief</div>
                <p className="mt-2 text-[13px] leading-relaxed text-white/60">A verdict a committee can act on (fund, study or defer), the figures behind it, the risks, and a PowerPoint deck in your organisation's name.</p>
                <button type="button" disabled={!(result && modifiers.length > 0)} onClick={() => setActOpen(true)} className="v2-btn-primary mt-4 w-full !h-11 !text-[13.5px]" data-tour="act">
                  <FileText size={15} aria-hidden /> Open the decision brief
                </button>
                {!(result && modifiers.length > 0) && <p className="mt-2.5 text-[12px] leading-snug text-white/45">Add a change in Decide and let it run first.</p>}
              </section>
              {result && (
                <section className="v2-sec">
                  <div className="v2-sec-head"><span className="v2-sec-title">Compare two versions</span></div>
                  <p className="mb-3 text-[12.5px] leading-snug text-white/55">Save the plan as it is now, change it, save again, then compare the two.</p>
                  <div className="grid grid-cols-3 gap-2" data-tour="compare">
                    <button onClick={() => setSlotA({ label: modifiers.length ? `${modifiers.length} changes` : "Policy only", count: modifiers.length, result })} className="v2-btn justify-center !h-10" data-active={!!slotA}>
                      {slotA ? `A saved (${slotA.count})` : "Save as A"}
                    </button>
                    <button onClick={() => setSlotB({ label: modifiers.length ? `${modifiers.length} changes` : "Policy only", count: modifiers.length, result })} className="v2-btn justify-center !h-10" data-active={!!slotB}>
                      {slotB ? `B saved (${slotB.count})` : "Save as B"}
                    </button>
                    <button onClick={() => setCompareOpen(true)} disabled={!(slotA && slotB)} className="v2-btn justify-center !h-10 disabled:opacity-35">Compare</button>
                  </div>
                </section>
              )}
            </div>
          )}
          </div>
        </div>
        {area && !sideMode && stepNow && <AlsoHere tools={stepNow.also} value={openAlso?.key ?? null} onPick={goTool} />}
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
          <div className="flex max-h-[92vh] max-w-[96vw] flex-col items-center gap-3 overflow-y-auto lg:flex-row-reverse lg:items-start" onClick={(e) => e.stopPropagation()}>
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
