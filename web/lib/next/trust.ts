// Plain-language and trust layer (feature: trust).
//
// Every sentence here is assembled by CODE from a ScenarioResult. No model is called, so each
// number can be traced back to the result field it came from (`used`). Nothing in this file
// changes the simulation; it only reads results.
//
// Wording rule: these are modelled screening estimates. The text says "modelled" and never
// promises an outcome.

import type { ConfidenceLabel, ScenarioResult, WorldModifier, AssumptionEntry } from "@/lib/compass/world/types";
import type { RedTeamReport } from "@/lib/compass/redteam/scenarios";
import type { BacktestReport } from "@/lib/compass/backtest/runBacktest";
import { verdictFor, type VerdictInfo } from "@/lib/compass/finance/verdict";
import { formatMoney, type CurrencyCode } from "@/lib/compass/finance/currency";
import { substitutionRisk } from "@/lib/compass/lifecycle/substitution";
import { kindOf, KIND_META, type ModifierKind } from "./kinds";
import { measure } from "./geo";
import backtestCases from "@/data/backtest_cases.json";

export type Tone = "good" | "warn" | "bad";

// ---- Number formatting (the "stated rounding") -------------------------------------------------

/** Tonnes rounding used in sentences: nearest 10 from 1,000 up, nearest 1 from 10 up, else 1 decimal. */
export function roundTonnes(t: number): number {
  const a = Math.abs(t);
  if (a >= 1000) return Math.round(t / 10) * 10;
  if (a >= 10) return Math.round(t);
  return Math.round(t * 10) / 10;
}
export const fmtNum = (n: number) => (Object.is(n, -0) ? 0 : n).toLocaleString("en-SG", { maximumFractionDigits: 1 });
export const fmtTonnes = (t: number) => fmtNum(roundTonnes(t));
/** One decimal place, sign dropped (the sentence says "down" / "worse"). */
export const fmtPct1 = (p: number) => `${Math.abs(Math.round(p * 10) / 10).toFixed(1)}%`;
export const fmtInt = (n: number) => fmtNum(Math.round(n));

export type Rounding = "tonnes" | "money" | "pct1" | "int" | "ratio1";

/** One number that appears in a sentence, with where it came from. */
export interface UsedNumber {
  /** Plain name, e.g. "CO₂ avoided over the period". */
  label: string;
  /** Exactly as written in the sentence. */
  value: string;
  /** Path of the source field in the ScenarioResult (or a simple expression of fields). */
  field: string;
  /** The unrounded source value (money in USD, as the engine stores it). */
  raw: number;
  rounding: Rounding;
}

export const ROUNDING_TEXT: Record<Rounding, string> = {
  tonnes: "rounded to the nearest 10 t from 1,000 t, else nearest 1 t (0.1 t under 10 t)",
  money: "converted from USD and shortened (k / M / B)",
  pct1: "rounded to 1 decimal place",
  int: "rounded to a whole number",
  ratio1: "rounded to 1 decimal place",
};

// ---- 1. Verdict sentence -----------------------------------------------------------------------

export interface VerdictSentence {
  headline: string;
  reasons: string[];
  tone: Tone;
  used: UsedNumber[];
}

const TONE_RANK: Record<Tone, number> = { good: 0, warn: 1, bad: 2 };
const worst = (a: Tone, b: Tone): Tone => (TONE_RANK[b] > TONE_RANK[a] ? b : a);

/** verdict.ts has four tones; the sentence has three ("ok" reads as good). */
export function toneOfVerdict(v: VerdictInfo): Tone {
  return v.tone === "good" || v.tone === "ok" ? "good" : v.tone === "warn" ? "warn" : "bad";
}

// Plain wording for each cost-per-tonne band in lib/compass/finance/verdict.ts. The bands compare
// against published urban-transport abatement costs, not against the carbon price (see that file).
const VERDICT_PLAIN: Record<VerdictInfo["verdict"], string> = {
  HIGH_LEVERAGE: "good value on carbon alone",
  VIABLE: "typical for a good walking, cycling or transit project",
  MARGINAL: "costly for carbon alone, so its case rests mainly on heat and comfort",
  POOR_VALUE: "poor value on carbon, so it needs another reason to go ahead",
};

/** Heat change smaller than this (in % points) is described as "no change". */
export const HEAT_NOISE_PCT = 0.05;

export function verdictSentence(result: ScenarioResult | null, modifiers: WorldModifier[], currency: CurrencyCode): VerdictSentence {
  const used: UsedNumber[] = [];
  const use = (label: string, value: string, field: string, raw: number, rounding: Rounding) => {
    if (!used.some((u) => u.field === field && u.value === value)) used.push({ label, value, field, raw, rounding });
    return value;
  };

  if (!result) {
    return {
      headline: modifiers.length
        ? "This plan has not been simulated yet, so there is no modelled result to describe."
        : "There are no changes in this plan yet, so there is nothing modelled to describe. Add a change to see what it does.",
      reasons: [],
      tone: "warn",
      used,
    };
  }

  const s = result.summary;
  const years = result.endYear - result.startYear;
  const yearsTxt = () => `${use("Length of the modelled period (years)", fmtInt(years), "endYear − startYear", years, "int")} ${years === 1 ? "year" : "years"}`;

  if (modifiers.length === 0) {
    const base = use("Transport CO₂ per year with no changes", fmtTonnes(result.baselineCO2Tpy), "baselineCO2Tpy", result.baselineCO2Tpy, "tonnes");
    return {
      headline: `There are no changes in this plan yet. With nothing added, transport in this area is modelled to emit about ${base} tonnes of CO₂ a year; add a change to see what it does.`,
      reasons: [`The comparison baseline is the "${result.policyPathway.label}" pathway: only effects beyond that planned transition are counted.`],
      tone: "warn",
      used,
    };
  }

  const co2 = s.cumulativeCO2AvoidedTonnes;
  const co2R = roundTonnes(co2);
  const cpt = s.costPerTonneUsd;
  const v = verdictFor(cpt);
  const heat = s.heatExposureReducedPct;
  const sub = substitutionRisk(s);
  let tone: Tone;
  let head: string;

  if (co2R > 0) {
    head = `This plan is modelled to avoid about ${use("CO₂ avoided over the period", fmtTonnes(co2), "summary.cumulativeCO2AvoidedTonnes", co2, "tonnes")} tonnes of CO₂ over ${yearsTxt()}`;
    if (cpt !== null && Number.isFinite(cpt) && cpt > 0) {
      head += ` at ${use("Cost per tonne of CO₂ avoided", formatMoney(cpt, currency), "summary.costPerTonneUsd", cpt, "money")} per tonne, which is ${VERDICT_PLAIN[v.verdict]}`;
      tone = toneOfVerdict(v);
    } else {
      head += ", but a cost per tonne could not be worked out for it";
      tone = "warn";
    }
  } else if (co2R < 0) {
    head = `This plan is modelled to add about ${use("CO₂ added over the period", fmtTonnes(-co2), "−summary.cumulativeCO2AvoidedTonnes", -co2, "tonnes")} tonnes of CO₂ over ${yearsTxt()} instead of avoiding any`;
    tone = "bad";
  } else {
    head = `This plan is modelled to avoid no measurable CO₂ over ${yearsTxt()}`;
    tone = "warn";
  }

  if (heat > HEAT_NOISE_PCT) {
    head += `, ${tone === "good" ? "and" : "but"} it is modelled to make walking and cycling routes cooler (heat exposure down ${use("Heat exposure reduced", fmtPct1(heat), "summary.heatExposureReducedPct", heat, "pct1")})`;
  } else if (heat < -HEAT_NOISE_PCT) {
    head += `, ${tone === "good" ? "but" : "and"} it is modelled to make heat exposure on walking and cycling routes ${use("Heat exposure increase", fmtPct1(heat), "−summary.heatExposureReducedPct", -heat, "pct1")} worse`;
    tone = worst(tone, "warn");
  }

  if (s.netNegativeOnCarbon && s.embodiedCO2Tonnes > 0) {
    head += `; building it is modelled to emit about ${use("CO₂ emitted to build it", fmtTonnes(s.embodiedCO2Tonnes), "summary.embodiedCO2Tonnes", s.embodiedCO2Tonnes, "tonnes")} tonnes, more than it avoids in that time`;
    tone = worst(tone, sub.regrettable ? "bad" : "warn");
  }
  head += ".";

  // ---- reasons: short supporting facts, each from the result ----
  const reasons: string[] = [];
  const lo = s.cumulativeCO2AvoidedLow, hi = s.cumulativeCO2AvoidedHigh;
  if (Number.isFinite(lo) && Number.isFinite(hi) && (lo !== 0 || hi !== 0)) {
    reasons.push(
      `The modelled range is ${use("CO₂ avoided, low end", fmtTonnes(lo), "summary.cumulativeCO2AvoidedLow", lo, "tonnes")} to ${use("CO₂ avoided, high end", fmtTonnes(hi), "summary.cumulativeCO2AvoidedHigh", hi, "tonnes")} tonnes; the sentence quotes the middle estimate.`
    );
  }
  if (cpt !== null && Number.isFinite(cpt) && cpt > 0) reasons.push(`Cost-per-tonne band: ${v.label} (${v.blurb.toLowerCase()}). The bands are a calibrated estimate from transport abatement-cost studies.`);
  else reasons.push("No cost per tonne: the plan has no net CO₂ avoided to divide the cost by.");
  if (s.totalCapexUsd > 0) reasons.push(`Modelled build cost is about ${use("Build cost", formatMoney(s.totalCapexUsd, currency), "summary.totalCapexUsd", s.totalCapexUsd, "money")}.`);
  if (s.embodiedCO2Tonnes > 0) {
    const emb = use("CO₂ emitted to build it", fmtTonnes(s.embodiedCO2Tonnes), "summary.embodiedCO2Tonnes", s.embodiedCO2Tonnes, "tonnes");
    reasons.push(
      s.carbonPaybackYear !== null
        ? `Building it is modelled to emit about ${emb} tonnes of CO₂, repaid by ${use("Carbon payback year", String(s.carbonPaybackYear), "summary.carbonPaybackYear", s.carbonPaybackYear, "int")}.`
        : `Building it is modelled to emit about ${emb} tonnes of CO₂, which is not repaid by ${use("End of the modelled period", String(result.endYear), "endYear", result.endYear, "int")}, the end of the modelled period.`
    );
  }
  if (Math.round(s.tripsShiftedPerDay) !== 0) {
    reasons.push(`About ${use("Trips changing mode per day", fmtInt(s.tripsShiftedPerDay), "summary.tripsShiftedPerDay", s.tripsShiftedPerDay, "int")} trips a day are modelled to change how they travel.`);
  }
  if (sub.regrettable) reasons.push("HELIOS flags this as a problem-shift: more carbon to build than it saves, with no heat or travel benefit to make up for it.");
  const pw = result.placementWarnings?.length ?? 0;
  if (pw > 0) reasons.push(`${use("Changes flagged by the placement screen", fmtInt(pw), "placementWarnings.length", pw, "int")} of the changes ${pw === 1 ? "has" : "have"} a siting problem flagged by the placement screen.`);
  reasons.push("Backtests suggest the engine under-predicts effect sizes, so read these as conservative screening estimates.");

  return { headline: head, reasons, tone, used };
}

// ---- 2. Scorecard: what HELIOS caught vs what it cannot see ------------------------------------

export type CaughtStatus = "block" | "flag" | "clear";

export interface CaughtRow {
  id: string;
  status: CaughtStatus;
  title: string;
  detail: string;
  /** Which check produced it. */
  source: string;
}

export interface Scorecard {
  caught: CaughtRow[];
  cannotSee: { id: string; title: string; detail: string }[];
}

/** Fixed list. HELIOS has no data for these, whatever the plan is. */
export const CANNOT_SEE: Scorecard["cannotSee"] = [
  { id: "utilities", title: "Underground utilities", detail: "Pipes, cables and drains under the site are not in the model." },
  { id: "land", title: "Land ownership and leases", detail: "Who owns or leases each plot, and whether they agree, is not checked." },
  { id: "construction", title: "Construction disruption", detail: "Road closures, noise and delays while building are not modelled." },
  { id: "traffic", title: "Detailed traffic engineering", detail: "Junction design, signal timing and queues need a traffic study; the model works on whole corridors." },
  { id: "residents", title: "What residents really think", detail: "The resident voices in HELIOS are synthetic. Real consultation is still needed." },
  { id: "flood", title: "Flood depths", detail: "Flood depth and drainage capacity are not modelled." },
  { id: "structure", title: "Structural and site surveys", detail: "Whether a roof, deck or slope can carry the load is not checked; ground levels are approximate." },
  { id: "approvals", title: "Approvals and legal compliance", detail: "The compliance view is a policy-alignment indicator, not legal advice or an approval." },
];

/** Band wider than this share of the middle estimate is called out (a screening heuristic). */
export const WIDE_BAND_RATIO = 1;

export function scorecard(result: ScenarioResult | null, modifiers: WorldModifier[]): Scorecard {
  const caught: CaughtRow[] = [];
  if (!result || modifiers.length === 0) return { caught, cannotSee: CANNOT_SEE };
  const s = result.summary;

  // Placement screen (present only when the result came through the simulate API).
  if (result.placementWarnings) {
    for (const w of result.placementWarnings) {
      const f = w.flags[0];
      caught.push({
        id: `place_${w.modifierId}`,
        status: w.severity === "block" ? "block" : "flag",
        title: `${w.severity === "block" ? "Cannot be built here" : "Siting needs review"}: ${w.label}`,
        detail: f ? `${f.message} ${f.fix}`.trim() : "The placement screen flagged this change.",
        source: "placement screen",
      });
    }
    if (result.placementWarnings.length === 0) {
      caught.push({ id: "place_clear", status: "clear", title: "No siting problems flagged", detail: "The placement screen compares each change with nearby buildings, stations and rail lines. It is a proximity screen, not a site survey.", source: "placement screen" });
    }
  }

  const sub = substitutionRisk(s);
  if (sub.regrettable) caught.push({ id: "substitution", status: "block", title: "Problem-shift", detail: sub.reasons[0] ?? "More carbon to build than it saves, with no compensating benefit.", source: "substitution check" });
  else if (sub.tradeoffNote) caught.push({ id: "tradeoff", status: "flag", title: "Carbon trade-off", detail: sub.tradeoffNote, source: "substitution check" });

  if (s.heatExposureReducedPct < -HEAT_NOISE_PCT) {
    caught.push({ id: "heat_worse", status: "flag", title: "Heat exposure gets worse", detail: `Modelled heat exposure on walking and cycling routes rises by ${fmtPct1(s.heatExposureReducedPct)}. More people outdoors without added shade can cause this.`, source: "heat model" });
  }

  if (s.embodiedCO2Tonnes > 0) {
    const repaid = s.carbonPaybackYear !== null;
    caught.push({
      id: "embodied",
      status: repaid ? "clear" : "flag",
      title: repaid ? "Build carbon is repaid" : "Build carbon is not repaid",
      detail: repaid
        ? `About ${fmtTonnes(s.embodiedCO2Tonnes)} t of CO₂ to build, modelled as repaid by ${s.carbonPaybackYear}.`
        : `About ${fmtTonnes(s.embodiedCO2Tonnes)} t of CO₂ to build is not repaid by ${result.endYear}; net result ${fmtTonnes(s.netCO2AvoidedTonnes)} t.`,
      source: "lifecycle accounting",
    });
  }

  const lo = s.cumulativeCO2AvoidedLow, hi = s.cumulativeCO2AvoidedHigh, mid = s.cumulativeCO2AvoidedTonnes;
  if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
    const crossesZero = lo < 0 && hi > 0;
    const ratio = mid !== 0 ? (hi - lo) / Math.abs(mid) : Infinity;
    const wide = crossesZero || ratio > WIDE_BAND_RATIO;
    caught.push({
      id: "band",
      status: wide ? "flag" : "clear",
      title: crossesZero ? "The range includes zero" : wide ? "Wide uncertainty range" : "Uncertainty range shown",
      detail: `Modelled CO₂ avoided ranges from ${fmtTonnes(lo)} to ${fmtTonnes(hi)} t around a middle estimate of ${fmtTonnes(mid)} t.${crossesZero ? " The plan could end up avoiding nothing." : ""}`,
      source: "uncertainty band",
    });
  }

  const v = verdictFor(s.costPerTonneUsd);
  if (v.verdict === "POOR_VALUE") caught.push({ id: "poor_value", status: "flag", title: "Poor value on carbon", detail: `${v.blurb}. This is the cost-per-tonne guardrail.`, source: "cost-per-tonne bands" });

  const spec = modifiers.filter((m) => m.metadata?.confidence === "speculative");
  if (spec.length) caught.push({ id: "speculative", status: "flag", title: "Speculative inputs", detail: `${spec.map((m) => m.label).join(", ")}: built on assumptions with no measured or published basis.`, source: "confidence labels" });

  return { caught, cannotSee: CANNOT_SEE };
}

// ---- Engine scorecard: red-team gallery + backtests, counted from their data --------------------

export interface EngineScorecard {
  /** Deliberately bad plans in the red-team gallery (present only when the report was supplied). */
  redteam?: { caught: number; total: number; criticalMissed: number; missed: { id: string; label: string }[] };
  /** Backtest cases defined in data/backtest_cases.json (always known: counted from the file). */
  backtestCases: number;
  /** Results of running the backtests (present only when the report was supplied). */
  backtest?: { total: number; directionMatches: number; underPredicts: number; inRange: number; overshoots: number; wrongDirection: number };
  /** Plain statements, each built only from the counts above. */
  lines: string[];
  /** From README.md, always shown. */
  sizeCaveat: string;
  href: string;
}

export const BACKTEST_SIZE_CAVEAT = "Backtests match the direction of measured effects but under-predict their size: treat effect sizes as conservative.";

/** Number of backtest cases, counted from data/backtest_cases.json. */
export const backtestCaseCount = (): number => ((backtestCases as { cases?: unknown[] }).cases ?? []).length;

/**
 * Summarise how the engine does on its own checks. Counts are computed from the rows of the
 * reports the app already produces (GET /api/compass/redteam and /api/compass/backtest); a count
 * that cannot be computed (report not loaded) is left out, never guessed.
 */
export function engineScorecard(input: { redteam?: Pick<RedTeamReport, "rows"> | null; backtest?: Pick<BacktestReport, "rows"> | null } = {}): EngineScorecard {
  const out: EngineScorecard = { backtestCases: backtestCaseCount(), lines: [], sizeCaveat: BACKTEST_SIZE_CAVEAT, href: "/helio-flow/evidence" };

  const rt = input.redteam?.rows;
  if (rt && rt.length) {
    const missedRows = rt.filter((r) => r.status !== "caught");
    out.redteam = {
      caught: rt.filter((r) => r.status === "caught").length,
      total: rt.length,
      criticalMissed: rt.filter((r) => r.critical && r.status !== "caught").length,
      missed: missedRows.map((r) => ({ id: r.id, label: r.label })),
    };
    out.lines.push(`${out.redteam.caught} of ${out.redteam.total} deliberately bad plans were caught by the engine's checks.`);
    if (missedRows.length) out.lines.push(`Not caught: ${missedRows.map((r) => r.label).join("; ")}.`);
  }

  const bt = input.backtest?.rows;
  if (bt && bt.length) {
    out.backtest = {
      total: bt.length,
      directionMatches: bt.filter((r) => r.direction === "match").length,
      underPredicts: bt.filter((r) => r.verdict === "conservative").length,
      inRange: bt.filter((r) => r.verdict === "in-range").length,
      overshoots: bt.filter((r) => r.verdict === "overshoots").length,
      wrongDirection: bt.filter((r) => r.verdict === "wrong-direction").length,
    };
    const b = out.backtest;
    out.lines.push(`${b.directionMatches} of ${b.total} backtests against real projects move in the same direction as the measured result.`);
    out.lines.push(`${b.underPredicts} of ${b.total} come out smaller than the measured range, ${b.inRange} inside it and ${b.overshoots} above it.`);
  } else {
    out.lines.push(`${out.backtestCases} backtest ${out.backtestCases === 1 ? "case is" : "cases are"} defined against real built projects.`);
  }
  return out;
}

// ---- Data tags ---------------------------------------------------------------------------------

export type TagKind = "measured" | "research" | "estimate" | "speculative" | "policy";

export const TAG_META: Record<TagKind, { word: string; explain: string; conf: ConfidenceLabel }> = {
  measured: { word: "Measured", explain: "Counted or recorded by an agency or instrument.", conf: "measured" },
  research: { word: "From research", explain: "Taken from published studies, applied here.", conf: "literature-derived" },
  estimate: { word: "Calibrated estimate", explain: "Our own estimate, tuned to match known data.", conf: "calibrated proxy" },
  speculative: { word: "Speculative", explain: "An assumption with no measured or published basis.", conf: "speculative" },
  policy: { word: "Policy pathway", explain: "A government target or plan, not yet an outcome.", conf: "policy pathway" },
};

export const TAG_ORDER: TagKind[] = ["measured", "research", "estimate", "speculative", "policy"];

export function tagKindOf(label: ConfidenceLabel | string): TagKind {
  switch (label) {
    case "measured": return "measured";
    case "literature-derived": return "research";
    case "calibrated proxy": return "estimate";
    case "policy pathway": return "policy";
    default: return "speculative"; // unknown labels are treated as the weakest, never upgraded
  }
}

export interface DataTagGroup {
  kind: TagKind;
  word: string;
  explain: string;
  count: number;
  items: AssumptionEntry[];
}

/** Group the result's assumptions by confidence label (all five groups, in a fixed order). */
export function dataTags(result: ScenarioResult | null): DataTagGroup[] {
  const items = result?.assumptions ?? [];
  return TAG_ORDER.map((kind) => {
    const mine = items.filter((a) => tagKindOf(a.label) === kind);
    return { kind, word: TAG_META[kind].word, explain: TAG_META[kind].explain, count: mine.length, items: mine };
  });
}

// ---- Action table ------------------------------------------------------------------------------

/**
 * INDICATIVE ONLY. A starting guess at which agency would lead each kind of change in Singapore.
 * It is a fixed lookup by kind, not a statement of responsibility for any real site.
 */
export const INDICATIVE_OWNER: Record<ModifierKind, string> = {
  trees: "NParks",
  cycle_lane: "LTA",
  covered_walkway: "HDB / town council (LTA on public roads)",
  walk_link: "LTA / town council",
  car_free: "LTA with URA",
  bus_priority: "LTA",
  link_bridge: "LTA",
  solar: "Building owner",
  ev_charging: "LTA with the site owner",
  battery: "SP Group / EMA",
  bus_stop: "LTA",
  mobility_hub: "LTA / town council",
  road_to_green: "LTA with NParks and URA",
  congestion_zone: "LTA",
  fare_change: "Public Transport Council",
  mrt_station: "LTA",
  rooftop_farm: "Building owner (with SFA for a farm licence)",
  new_road: "LTA with URA",
  mixed: "Several agencies, split by part",
};

const FIRST_STEP: Record<ModifierKind, string> = {
  trees: "Walk the route to check planting space and what is underground.",
  cycle_lane: "Survey the road width and junctions along the route.",
  covered_walkway: "Check the route against existing shelters and who maintains the path.",
  walk_link: "Confirm the land along the link is open to the public.",
  car_free: "Count traffic and talk to businesses and residents on the street.",
  bus_priority: "Review bus timings and road space on the corridor.",
  link_bridge: "Commission a structural and land feasibility check.",
  solar: "Ask the building owner for a roof condition and load check.",
  ev_charging: "Check electrical capacity at the site with the grid operator.",
  battery: "Check grid connection and fire-safety siting rules.",
  bus_stop: "Check walking distances and kerb space at the site.",
  mobility_hub: "Confirm space next to the transit stop and who would run it.",
  road_to_green: "Run a traffic study for the lane to be removed.",
  congestion_zone: "Study who drives through the zone and their alternatives.",
  fare_change: "Check who pays more by income group, and what concessions cover them.",
  mrt_station: "This is a speculative placeholder; it would need a full rail study.",
  rooftop_farm: "Ask a structural engineer what load the roof can carry, and check roof access and water supply.",
  new_road: "Commission a traffic study and an alignment survey: this tool does not model the traffic the road would carry or induce.",
  mixed: "Split the change into its parts and assign each one.",
};

export interface ActionRow {
  id: string;
  change: string;
  kind: ModifierKind;
  kindLabel: string;
  size: string;
  buildYear: number;
  costUsd: number;
  cost: string;
  /** Indicative lead agency (see INDICATIVE_OWNER). */
  owner: string;
  firstStep: string;
  confidence: ConfidenceLabel;
  confidenceWord: string;
  tag: TagKind;
  /** Siting flags from the placement screen, if the result carries them. */
  flags: string;
}

export function actionTable(result: ScenarioResult | null, modifiers: WorldModifier[], currency: CurrencyCode): ActionRow[] {
  return modifiers.map((m) => {
    const kind = kindOf(m);
    const conf = m.metadata?.confidence ?? "calibrated proxy";
    const w = result?.placementWarnings?.find((p) => p.modifierId === m.id);
    const cost = Number(m.economics?.capexUsd) || 0;
    return {
      id: m.id,
      change: m.label,
      kind,
      kindLabel: KIND_META[kind].label,
      size: measure(m.geometry).text,
      buildYear: m.metadata?.builtYear ?? result?.startYear ?? 0,
      costUsd: cost,
      cost: formatMoney(cost, currency),
      owner: INDICATIVE_OWNER[kind],
      firstStep: FIRST_STEP[kind],
      confidence: conf,
      confidenceWord: TAG_META[tagKindOf(conf)].word,
      tag: tagKindOf(conf),
      flags: w ? `${w.severity === "block" ? "Cannot be built here" : "Needs review"}: ${w.flags.map((f) => f.message).join(" ")}`.trim() : "",
    };
  });
}

export const ACTION_CSV_HEADER = ["Change", "Type", "Size", "Build year", "Modelled cost", "Modelled cost (USD)", "Who would act (indicative)", "First step", "Confidence", "Siting flags"] as const;

/** RFC 4180 field: quoted when it holds a comma, quote, CR or LF (or edge spaces); quotes doubled. */
export function csvField(v: string | number): string {
  const s = String(v);
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV: CRLF line ends (including the last record), no byte-order mark. */
export function toCsv(rows: (string | number)[][]): string {
  return rows.map((r) => r.map(csvField).join(",") + "\r\n").join("");
}

export function actionTableCsv(rows: ActionRow[]): string {
  return toCsv([
    [...ACTION_CSV_HEADER],
    ...rows.map((r) => [r.change, r.kindLabel, r.size, r.buildYear, r.cost, Math.round(r.costUsd), r.owner, r.firstStep, r.confidenceWord, r.flags]),
  ]);
}

// ---- Reading roles -----------------------------------------------------------------------------

export type Role = "resident" | "planner" | "funder";

export const ROLES: { id: Role; label: string; blurb: string }[] = [
  { id: "resident", label: "Resident", blurb: "Plain words. Heat and travel first." },
  { id: "planner", label: "Planner", blurb: "All the numbers." },
  { id: "funder", label: "Funder", blurb: "Cost, payback and risk first." },
];

export interface RoleCard {
  id: string;
  label: string;
  value: string;
  explain: string;
}

const ROLE_ORDER: Record<Role, string[]> = {
  resident: ["heat", "trips", "co2", "who", "cost"],
  planner: ["co2", "costPerTonne", "heat", "trips", "netCo2", "carbonPayback", "capex", "bcr", "who"],
  funder: ["costPerTonne", "capex", "opex", "moneyPayback", "bcr", "risk", "carbonPayback", "co2"],
};

/** The cards for one reading role, in that role's order. Same numbers, different order and words. */
export function roleView(role: Role, result: ScenarioResult | null, modifiers: WorldModifier[], currency: CurrencyCode): RoleCard[] {
  if (!result || modifiers.length === 0) return [];
  const s = result.summary;
  const plain = role === "resident";
  const money = (usd: number) => formatMoney(usd, currency);
  const years = result.endYear - result.startYear;
  const heat = s.heatExposureReducedPct;
  const v = verdictFor(s.costPerTonneUsd);
  const flags = result.placementWarnings?.length ?? 0;
  const spec = modifiers.filter((m) => m.metadata?.confidence === "speculative").length;

  const all: Record<string, RoleCard | null> = {
    heat: {
      id: "heat",
      label: plain ? "Heat on your walk" : "Heat exposure",
      value: Math.abs(heat) <= HEAT_NOISE_PCT ? "No change" : heat > 0 ? `${fmtPct1(heat)} less` : `${fmtPct1(heat)} more`,
      explain: plain
        ? heat > HEAT_NOISE_PCT ? "Walking and cycling routes are modelled to be a little cooler." : heat < -HEAT_NOISE_PCT ? "Routes are modelled to feel hotter, because more people are outdoors without extra shade." : "The model shows no change in how hot routes feel."
        : "Change in person-km-weighted heat exposure of walking and cycling, final year against baseline.",
    },
    trips: {
      id: "trips",
      label: plain ? "How people travel" : "Trips shifted",
      value: `${fmtInt(s.tripsShiftedPerDay)} a day`,
      explain: plain ? "Trips each day that are modelled to switch to a different way of getting around." : "Daily trips modelled to change mode by the final year.",
    },
    co2: {
      id: "co2",
      label: plain ? "Carbon avoided" : `CO₂ avoided (${years} yr)`,
      value: `${fmtTonnes(s.cumulativeCO2AvoidedTonnes)} t`,
      explain: plain
        ? `Modelled over ${years} years. It could be as low as ${fmtTonnes(s.cumulativeCO2AvoidedLow)} or as high as ${fmtTonnes(s.cumulativeCO2AvoidedHigh)} tonnes.`
        : `Modelled range ${fmtTonnes(s.cumulativeCO2AvoidedLow)} to ${fmtTonnes(s.cumulativeCO2AvoidedHigh)} t, against the ${result.policyPathway.label} pathway.`,
    },
    netCo2: { id: "netCo2", label: "Net CO₂ after build carbon", value: `${fmtTonnes(s.netCO2AvoidedTonnes)} t`, explain: s.embodiedCO2Tonnes >= 0 ? `Avoided CO₂ minus about ${fmtTonnes(s.embodiedCO2Tonnes)} t emitted to build.` : `Avoided CO₂ plus about ${fmtTonnes(-s.embodiedCO2Tonnes)} t taken up by what is built or planted.` },
    costPerTonne: {
      id: "costPerTonne",
      label: "Cost per tonne",
      value: s.costPerTonneUsd !== null ? money(s.costPerTonneUsd) : "n/a",
      explain: s.costPerTonneUsd !== null ? `${v.label}: ${v.blurb.toLowerCase()}.` : "No net CO₂ avoided, so there is nothing to divide the cost by.",
    },
    capex: { id: "capex", label: "Build cost", value: money(s.totalCapexUsd), explain: "Modelled capital cost of all changes. A screening estimate, not a quote." },
    cost: { id: "cost", label: "What it costs to build", value: money(s.totalCapexUsd), explain: "A rough modelled estimate, not a quote." },
    opex: { id: "opex", label: "Running cost per year", value: money(s.opexPerYearUsd), explain: "Modelled yearly upkeep." },
    moneyPayback: {
      id: "moneyPayback",
      label: "Money payback",
      value: s.moneyPaybackYear !== null ? String(s.moneyPaybackYear) : `Not by ${result.endYear}`,
      explain: s.cashPaybackYear !== null ? `Counting priced carbon and energy value. On cash alone: ${s.cashPaybackYear}.` : `Counting priced carbon and energy value. On cash alone it does not pay back by ${result.endYear}.`,
    },
    carbonPayback: {
      id: "carbonPayback",
      label: "Carbon payback",
      value: s.embodiedCO2Tonnes <= 0 ? "No build carbon" : s.carbonPaybackYear !== null ? String(s.carbonPaybackYear) : `Not by ${result.endYear}`,
      explain: s.embodiedCO2Tonnes > 0 ? `Year the modelled savings outweigh about ${fmtTonnes(s.embodiedCO2Tonnes)} t emitted to build.` : "The model counts no net carbon emitted to build this plan.",
    },
    bcr: s.benefitCostRatio != null && Number.isFinite(s.benefitCostRatio)
      ? { id: "bcr", label: "Benefit-cost ratio", value: s.benefitCostRatio.toFixed(1), explain: "Above 1 means modelled benefits (carbon, energy, traveller time and comfort) exceed costs." }
      : null,
    who: s.equity
      ? {
          id: "who",
          label: "Who benefits",
          value: s.equity.label,
          explain: plain
            ? "Whether areas with more seniors and lower-income households get a fair share of the modelled benefit."
            : `Senior-heavy areas: ${fmtInt(s.equity.seniorBenefitShare * 100)}% of benefit for ${fmtInt(s.equity.seniorTripShare * 100)}% of trips. Lower-income areas: ${fmtInt(s.equity.lowIncomeBenefitShare * 100)}% for ${fmtInt(s.equity.lowIncomeTripShare * 100)}%.`,
        }
      : null,
    risk: {
      id: "risk",
      label: "Risk flags",
      value: `${flags + spec + (s.netNegativeOnCarbon ? 1 : 0)}`,
      explain: `${flags} siting ${flags === 1 ? "flag" : "flags"}, ${spec} speculative ${spec === 1 ? "input" : "inputs"}${s.netNegativeOnCarbon ? ", and build carbon is not repaid in the period" : ""}. CO₂ range ${fmtTonnes(s.cumulativeCO2AvoidedLow)} to ${fmtTonnes(s.cumulativeCO2AvoidedHigh)} t.`,
    },
  };
  return ROLE_ORDER[role].map((id) => all[id]).filter((c): c is RoleCard => !!c);
}

// ---- Limits ------------------------------------------------------------------------------------

/** "What this tool is not". Each line restates a limit already written in README.md or docs/JUDGE_PREP.md. */
export const LIMITS: { id: string; text: string; source: "README.md" | "docs/JUDGE_PREP.md" }[] = [
  { id: "not_forecast", text: "Not a forecast. Numbers are pre-feasibility estimates and calibrated illustrations, not bankable forecasts.", source: "README.md" },
  { id: "areas", text: "47 of Singapore's 55 planning areas can be simulated.", source: "docs/JUDGE_PREP.md" },
  { id: "jurong", text: "Jurong East is the area tuned and checked end to end. The other 46 run the same engine with lighter calibration.", source: "README.md" },
  { id: "conservative", text: BACKTEST_SIZE_CAVEAT, source: "README.md" },
  { id: "logit", text: "How people switch travel mode comes from a choice model: illustrative, not a forecast.", source: "README.md" },
  { id: "traceable", text: "Every number is traced to a calculation. That shows traceability, not truth: a wrong input would be traced faithfully.", source: "README.md" },
  { id: "compliance", text: "The compliance view is a policy-alignment indicator, not legal advice. Its rules are not yet signed off by a person.", source: "docs/JUDGE_PREP.md" },
  { id: "residents", text: "Resident voices are synthetic personas sampled from census data, and labelled as such.", source: "docs/JUDGE_PREP.md" },
  { id: "ground", text: "Ground level is accurate to about ±2–4 m.", source: "docs/JUDGE_PREP.md" },
  { id: "scope", text: "It does not cover Scope 3 emissions, flood depths or legal advice.", source: "docs/JUDGE_PREP.md" },
];

// ---- Colour-blind-safe palette -----------------------------------------------------------------

/** Okabe–Ito palette (Okabe & Ito 2008), safe for the common forms of colour blindness. */
export const CB_PALETTE = {
  black: "#000000",
  orange: "#E69F00",
  skyBlue: "#56B4E9",
  bluishGreen: "#009E73",
  yellow: "#F0E442",
  blue: "#0072B2",
  vermillion: "#D55E00",
  reddishPurple: "#CC79A7",
} as const;

export interface ToneStyle {
  /** Foreground colour, readable on the app's dark panels. */
  color: string;
  /** Shape drawn next to the text, so meaning never rests on colour. */
  shape: "check" | "triangle" | "cross";
  symbol: "✓" | "▲" | "✕";
  /** Word always shown with the shape. */
  word: string;
}

const TONE_SHAPE: Record<Tone, Pick<ToneStyle, "shape" | "symbol" | "word">> = {
  good: { shape: "check", symbol: "✓", word: "Looks sound" },
  warn: { shape: "triangle", symbol: "▲", word: "Check this" },
  bad: { shape: "cross", symbol: "✕", word: "Problem" },
};
const TONE_COLOR: Record<Tone, string> = { good: "#5eead4", warn: "#fcd34d", bad: "#fca5a5" };
const TONE_COLOR_CB: Record<Tone, string> = { good: CB_PALETTE.skyBlue, warn: CB_PALETTE.yellow, bad: CB_PALETTE.vermillion };

/** Colour + shape + word for a tone. The shape and word are the same in both palettes. */
export function toneStyle(tone: Tone, colourBlind = false): ToneStyle {
  return { color: (colourBlind ? TONE_COLOR_CB : TONE_COLOR)[tone], ...TONE_SHAPE[tone] };
}

export const caughtTone = (s: CaughtStatus): Tone => (s === "block" ? "bad" : s === "flag" ? "warn" : "good");

/** Colour for a data tag; colour-blind mode uses Okabe–Ito hues (the icon and word carry the meaning). */
export function tagColor(kind: TagKind, colourBlind = false): string {
  const normal: Record<TagKind, string> = { measured: "#5eead4", research: "#7dd3fc", estimate: "#fcd34d", speculative: "#fca5a5", policy: "#c4b5fd" };
  const cb: Record<TagKind, string> = { measured: CB_PALETTE.bluishGreen, research: CB_PALETTE.skyBlue, estimate: CB_PALETTE.yellow, speculative: CB_PALETTE.vermillion, policy: CB_PALETTE.reddishPurple };
  return (colourBlind ? cb : normal)[kind];
}
