// Transplant this plan: score the same plan in an India city's urban sandbox.
//
// Pure. The Singapore engine scores how travel and energy change on real routes; the India urban
// sandbox (lib/india/urban.ts) is an area balance for one site of up to 10 hectares that knows six
// interventions: cool roofs, tree plots, shade structures, permeable paving, rain gardens and
// rainwater harvesting. Only changes with an honest counterpart are carried over. Everything else
// is reported with the reason, never dropped and never forced into a near match.

import type { AssumptionEntry, ScenarioResult, WorldModifier } from "@/lib/compass/world/types";
import type { IndiaCity } from "@/lib/india/cities";
import { roofPolygon, type RoofPoint } from "@/lib/india/geometry";
import { DEFAULT_URBAN_INPUTS, type UrbanInputs, type UrbanResult } from "@/lib/india/urban";
import fin from "@/data/assumptions/finance.json";
import { measure } from "./geo";
import { KIND_META, componentsOf, kindOf, type ModifierKind } from "./kinds";

// ---- Limits and assumptions --------------------------------------------------------------------

/** Largest study area the India sandbox accepts (lib/india/urban.ts and lib/india/geometry.ts). */
export const INDIA_SITE_LIMIT_M2 = 100_000;
const INDIA_SITE_MIN_M2 = 2.6;
/** The sandbox scores years 0 to 20 after the work is done. */
export const INDIA_MAX_YEAR = 20;

/** Strip width used to turn a drawn line into an area. Assumed; the Singapore engine prices lines per km. */
export const ASSUMED_STRIP_WIDTH_M: Partial<Record<ModifierKind, number>> = {
  trees: 4,
  covered_walkway: 2.8,
  road_to_green: 3.5,
  mixed: 4,
};

/** Solar yields the two code bases assume. Reported as a difference only; solar is not carried over. */
export const SG_SOLAR_YIELD_KWH_PER_KWP = 1200; // lib/compass/finance/intervention.ts
export const INDIA_SOLAR_DC_YIELD_KWH_PER_KWP = 1800; // lib/india/solar.ts, estimatedRoof
export const INDIA_SOLAR_AC_EFFICIENCY = 0.85; // lib/india/solar.ts, DEFAULT_SOLAR_ASSUMPTIONS

export type IndiaField = "treePct" | "shadePct";
const INDIA_TYPE: Record<IndiaField, { label: string; costKey: "treeCost" | "shadeCost" }> = {
  treePct: { label: "New tree plots", costKey: "treeCost" },
  shadePct: { label: "Shade structures", costKey: "shadeCost" },
};

/** Sandbox interventions that no Singapore change kind maps to. Shown so the gap runs both ways. */
export const INDIA_ONLY_TYPES = ["Cool roofs", "Permeable paving", "Rain gardens", "Rainwater harvesting"];

const NO_TRAVEL = "The India sandbox has no travel model, so it cannot score a change to how people move.";
const NO_ENERGY = "The India sandbox has no electricity generation, storage or charging in it.";

type Target = { field: IndiaField; lost?: string } | { reason: string };

/** The mapping, one entry per Singapore change kind. */
const KIND_TARGET: Record<Exclude<ModifierKind, "mixed">, Target> = {
  trees: { field: "treePct" },
  road_to_green: { field: "treePct", lost: "The slower car trips and safer cycling are not scored in India." },
  covered_walkway: { field: "shadePct", lost: "Its rain cover is not scored in India: a shade structure there adds shade only." },
  cycle_lane: { reason: NO_TRAVEL },
  walk_link: { reason: NO_TRAVEL },
  car_free: { reason: NO_TRAVEL },
  bus_priority: { reason: NO_TRAVEL },
  link_bridge: { reason: NO_TRAVEL },
  bus_stop: { reason: NO_TRAVEL },
  mobility_hub: { reason: NO_TRAVEL },
  congestion_zone: { reason: NO_TRAVEL },
  fare_change: { reason: NO_TRAVEL },
  mrt_station: { reason: NO_TRAVEL },
  solar: { reason: "The India sandbox has no solar panels. Its cool roofs reflect heat and make no electricity. Rooftop solar in India is sized on a real roof in the separate Rooftop Solar tool." },
  ev_charging: { reason: NO_ENERGY },
  battery: { reason: NO_ENERGY },
  rooftop_farm: { reason: "The India sandbox has no food growing in it." },
  new_road: { reason: NO_TRAVEL },
};

function targetFor(m: WorldModifier, kind: ModifierKind): Target {
  if (kind !== "mixed") return KIND_TARGET[kind];
  const c = componentsOf(m);
  if (c.includes("rain")) return { field: "shadePct", lost: "Only the cover's shade is scored in India. The other parts of this combined change are not." };
  if (c.includes("shade")) return { field: "treePct", lost: "Only the planting is scored in India. The other parts of this combined change are not." };
  return { reason: "None of the parts of this combined change has a counterpart in the India sandbox." };
}

// ---- Describe ------------------------------------------------------------------------------------

export interface ChangeSize {
  kind: ModifierKind;
  /** A drawn line: its length. */
  lengthM?: number;
  /** A drawn zone: its area. */
  areaM2?: number;
  /** A single spot. */
  count?: number;
}

/** What a change is and how big, read from its geometry. Exactly one of the three sizes is set. */
export function describeChange(modifier: WorldModifier): ChangeSize {
  const kind = kindOf(modifier), g = modifier.geometry, size = measure(g);
  if (g.type === "Point") return { kind, count: 1 };
  if (g.type === "LineString") return { kind, lengthM: size.lengthM };
  return { kind, areaM2: size.areaM2 };
}

const whole = (n: number) => Math.round(n).toLocaleString("en-IN");
export const sizeText = (s: ChangeSize) =>
  s.count != null ? "1 spot" : s.lengthM != null ? `${whole(s.lengthM)} m long` : `${whole(s.areaM2 ?? 0)} m²`;

// ---- Map -----------------------------------------------------------------------------------------

export type MappingOutcome = "carried" | "scaled" | "not_carried";

export interface MappingRow {
  id: string;
  label: string;
  kind: ModifierKind;
  kindLabel: string;
  size: ChangeSize;
  outcome: MappingOutcome;
  /** India intervention it becomes (carried and scaled only). */
  indiaField?: IndiaField;
  indiaType?: string;
  /** Area the change covers in Singapore. For a line: length times the assumed strip width. */
  sourceAreaM2?: number;
  /** Strip width assumed for a line, metres. */
  assumedWidthM?: number;
  /** Area entered in the India sandbox. */
  carriedAreaM2?: number;
  /** carriedAreaM2 / sourceAreaM2. Below 1 when the sandbox limit applies. */
  factor?: number;
  /** What the India side does not score for this change. */
  lost?: string;
  /** Why it cannot be carried over (not_carried only). */
  reason?: string;
  /** One plain sentence for the table. */
  text: string;
}

export type TransplantCity = Pick<IndiaCity, "slug" | "name" | "center" | "bounds">;

export interface IndiaScenarioBody {
  vertices: RoofPoint[];
  inputs: UrbanInputs;
  year: number;
}

export interface IndiaMapping {
  city: { slug: string; name: string };
  rows: MappingRow[];
  /** Request body for POST /api/india/<city>/urban. Null when nothing can be carried over. */
  body: IndiaScenarioBody | null;
  site: { areaM2: number; pavedM2: number; limitM2: number; roofPct: number; pavedPct: number } | null;
  /** 1 when everything fits; below 1 when the carried changes were shrunk to fit the sandbox limit. */
  factor: number;
  notes: string[];
}

/** A square study area centred on the city centre, corners in drawing order. */
function squareSite(center: { lat: number; lng: number }, areaM2: number): RoofPoint[] {
  const half = Math.sqrt(areaM2) / 2, dLat = half / 111_320, dLng = half / (111_320 * Math.cos((center.lat * Math.PI) / 180));
  return [
    { lat: center.lat - dLat, lng: center.lng - dLng },
    { lat: center.lat - dLat, lng: center.lng + dLng },
    { lat: center.lat + dLat, lng: center.lng + dLng },
    { lat: center.lat + dLat, lng: center.lng - dLng },
  ];
}

const floor6 = (n: number) => Math.floor(n * 1e6) / 1e6;
const pctText = (f: number) => `${(f * 100).toFixed(f < 0.1 ? 1 : 0)}%`;

/**
 * Turn the plan into one India sandbox scenario.
 * The sandbox takes a site and shares of its paving, so the carried areas are placed on a site
 * with the sandbox's default land cover whose paving just holds them. If that site would be
 * larger than the sandbox limit, every carried area is shrunk by the same stated factor.
 */
export function mapToIndia(changes: WorldModifier[], city: TransplantCity, opts: { year?: number } = {}): IndiaMapping {
  const year = Math.max(0, Math.min(INDIA_MAX_YEAR, Math.round(opts.year ?? DEFAULT_URBAN_INPUTS.maturityYears)));
  const pavedShare = DEFAULT_URBAN_INPUTS.pavedPct / 100;

  const rows: MappingRow[] = changes.map((m) => {
    const size = describeChange(m), kind = size.kind, kindLabel = KIND_META[kind].label;
    const base = { id: m.id, label: m.label, kind, kindLabel, size };
    const none = (reason: string): MappingRow => ({ ...base, outcome: "not_carried", reason, text: `Cannot be carried over. ${reason}` });
    const target = targetFor(m, kind);
    if ("reason" in target) return none(target.reason);
    if (size.count != null) return none("It is drawn as a single spot, so there is no length or area to size it from.");
    const assumedWidthM = size.lengthM != null ? ASSUMED_STRIP_WIDTH_M[kind] ?? 4 : undefined;
    const sourceAreaM2 = size.areaM2 != null ? size.areaM2 : (size.lengthM ?? 0) * (assumedWidthM ?? 0);
    if (!(sourceAreaM2 > 0)) return none("Its drawn size is zero.");
    return { ...base, outcome: "carried", indiaField: target.field, indiaType: INDIA_TYPE[target.field].label, sourceAreaM2, assumedWidthM, lost: target.lost, text: "" };
  });

  const carried = rows.filter((r) => r.outcome !== "not_carried");
  const total = carried.reduce((s, r) => s + (r.sourceAreaM2 ?? 0), 0);
  const notes: string[] = [];
  if (!carried.length) {
    notes.push("No change in this plan has a counterpart in the India sandbox, so there is nothing to score there.");
    return { city: { slug: city.slug, name: city.name }, rows, body: null, site: null, factor: 1, notes };
  }

  // Aim a little above the area needed so rounding in the site polygon never pushes shares past 100%.
  const needed = Math.max(INDIA_SITE_MIN_M2 * 1.05, (total / pavedShare) * 1.002);
  const cap = INDIA_SITE_LIMIT_M2 * 0.995;
  const vertices = squareSite(city.center, Math.min(needed, cap));
  const areaM2 = roofPolygon(vertices, city.bounds).areaM2;
  const pavedM2 = areaM2 * pavedShare;
  const factor = total <= pavedM2 ? 1 : pavedM2 / total;

  const inputs: UrbanInputs = { ...DEFAULT_URBAN_INPUTS };
  for (const field of ["treePct", "shadePct"] as IndiaField[]) {
    const area = carried.filter((r) => r.indiaField === field).reduce((s, r) => s + (r.sourceAreaM2 ?? 0), 0) * factor;
    inputs[field] = floor6((area / pavedM2) * 100);
  }
  for (const r of carried) {
    // Each row's share of the area actually entered for its intervention type.
    const typeSource = carried.filter((x) => x.indiaField === r.indiaField).reduce((s, x) => s + (x.sourceAreaM2 ?? 0), 0);
    const typeEntered = (inputs[r.indiaField!] / 100) * pavedM2;
    r.carriedAreaM2 = typeEntered * ((r.sourceAreaM2 ?? 0) / typeSource);
    r.factor = factor;
    r.outcome = factor < 1 ? "scaled" : "carried";
    const from = r.assumedWidthM != null ? `${sizeText(r.size)} at an assumed ${r.assumedWidthM} m wide` : sizeText(r.size);
    r.text = factor < 1
      ? `Scaled down to the sandbox limit: entered as ${r.indiaType}, ${whole(r.carriedAreaM2)} m², which is ${pctText(factor)} of the ${whole(r.sourceAreaM2 ?? 0)} m² drawn (${from}).`
      : `Carried over as ${r.indiaType}, ${whole(r.carriedAreaM2)} m² (${from}).`;
    if (r.lost) r.text += ` ${r.lost}`;
  }

  notes.push(`The India sandbox scores one site, not a planning area. The carried changes sit on a ${whole(areaM2)} m² site at the centre of ${city.name} with the sandbox's default land cover (${inputs.roofPct}% roof, ${inputs.pavedPct}% paving, assumed).`);
  if (factor < 1) notes.push(`The sandbox accepts a site of at most ${whole(INDIA_SITE_LIMIT_M2)} m², so every carried change was shrunk to ${pctText(factor)} of its drawn area (factor ${factor.toFixed(4)}).`);
  if (carried.some((r) => r.assumedWidthM != null)) notes.push("Lines were turned into areas with an assumed strip width. The Singapore engine itself prices them per km.");
  return {
    city: { slug: city.slug, name: city.name },
    rows,
    body: { vertices, inputs, year },
    site: { areaM2, pavedM2, limitM2: INDIA_SITE_LIMIT_M2, roofPct: inputs.roofPct, pavedPct: inputs.pavedPct },
    factor,
    notes,
  };
}

// ---- Compare -------------------------------------------------------------------------------------

export type Basis = "measured" | "modelled" | "assumed";

export interface SgSummary {
  areaName: string;
  /** Changes in the plan, and how many were carried over. */
  totalChanges: number;
  carriedChanges: number;
  /** Full Singapore cost of the carried changes, from each change's own economics. */
  carriedCapexUsd: number;
  /** Their area as drawn, before any scaling. */
  carriedAreaM2: number;
  /** True when any carried area came from a line and an assumed width. */
  usesAssumedWidth: boolean;
  /** Same factor the India side was entered at. */
  factor: number;
  hasSolar: boolean;
  /** Walkway rain cover in the carried changes (the engine's rainProtectionDelta), highest value. */
  rainProtection: number;
  carriedFields: IndiaField[];
  /** Null until the Singapore plan has been run. */
  result: Pick<ScenarioResult, "summary" | "assumptions" | "affectedEdges" | "startYear" | "endYear"> | null;
}

export function summariseSingapore(modifiers: WorldModifier[], result: ScenarioResult | null, mapping: IndiaMapping, areaName: string): SgSummary {
  const carriedIds = new Map(mapping.rows.filter((r) => r.outcome !== "not_carried").map((r) => [r.id, r]));
  const carried = modifiers.filter((m) => carriedIds.has(m.id));
  const rows = [...carriedIds.values()];
  return {
    areaName,
    totalChanges: modifiers.length,
    carriedChanges: carried.length,
    carriedCapexUsd: carried.reduce((s, m) => s + (m.economics?.capexUsd ?? 0), 0),
    carriedAreaM2: rows.reduce((s, r) => s + (r.sourceAreaM2 ?? 0), 0),
    usesAssumedWidth: rows.some((r) => r.assumedWidthM != null),
    factor: mapping.factor,
    hasSolar: modifiers.some((m) => (m.effects?.solarAnnualKWhDelta ?? 0) > 0),
    rainProtection: Math.max(0, ...carried.map((m) => m.effects?.rainProtectionDelta ?? 0)),
    carriedFields: [...new Set(rows.map((r) => r.indiaField!))],
    result: result ? { summary: result.summary, assumptions: result.assumptions, affectedEdges: result.affectedEdges, startYear: result.startYear, endYear: result.endYear } : null,
  };
}

export interface IndiaOutcome {
  cityName: string;
  inputs: UrbanInputs;
  result: UrbanResult;
}

export interface CompareSide {
  value: number;
  unit: string;
  basis: Basis;
  /** What the figure is, in a few words. */
  note: string;
}
export interface CompareRow {
  id: "cost" | "cost_per_m2" | "shade_area";
  measure: string;
  singapore: CompareSide;
  india: CompareSide;
}
export interface Difference {
  topic: string;
  singapore: string;
  india: string;
}
export interface Comparison {
  rows: CompareRow[];
  differences: Difference[];
  /** Measures one side has and the other does not, with the reason. Never shown as a row. */
  notCompared: { measure: string; reason: string }[];
}

const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const assumption = (list: AssumptionEntry[] | undefined, name: string) => list?.find((a) => a.name === name);
const UNIT = (fin as any).unit_costs_usd as Record<string, { value: number }>;

/**
 * Side-by-side rows, only where both engines hold the same kind of measure, plus the inputs that
 * differ between them. Every sentence in `differences` is built from a value one of the engines
 * exposes; when a value is missing the sentence is left out.
 */
export function compare(sg: SgSummary, india: IndiaOutcome): Comparison {
  const r = india.result, p = india.inputs, f = sg.factor;
  const scaled = f < 1, scaleNote = scaled ? `, scaled to ${pctText(f)} to match the India site` : "";
  const paved = (r.areaM2 * p.pavedPct) / 100;
  const indiaAreaM2 = (paved * (p.treePct + p.shadePct)) / 100;
  const rows: CompareRow[] = [];

  if (ok(sg.carriedCapexUsd) && ok(r.costInr)) {
    rows.push({
      id: "cost",
      measure: "Upfront cost of the carried-over changes",
      singapore: { value: sg.carriedCapexUsd * f, unit: "US$", basis: "assumed", note: `Singapore unit costs${scaleNote}` },
      india: { value: r.costInr, unit: "₹", basis: "assumed", note: "Sandbox default rates, build cost only, no upkeep" },
    });
    if (ok(sg.carriedAreaM2) && ok(indiaAreaM2)) {
      rows.push({
        id: "cost_per_m2",
        measure: "Upfront cost per m² of those changes",
        singapore: { value: sg.carriedCapexUsd / sg.carriedAreaM2, unit: "US$ per m²", basis: "assumed", note: sg.usesAssumedWidth ? "Cost over the drawn area, strip widths assumed" : "Cost over the drawn area" },
        india: { value: r.costInr / indiaAreaM2, unit: "₹ per m²", basis: "assumed", note: "Cost over the area entered" },
      });
    }
  }
  if (ok(sg.carriedAreaM2) && ok(r.delta.shadeM2)) {
    rows.push({
      id: "shade_area",
      measure: "Ground shaded by those changes",
      singapore: { value: sg.carriedAreaM2 * f, unit: "m²", basis: sg.usesAssumedWidth ? "assumed" : "measured", note: `Size as drawn, full cover${sg.usesAssumedWidth ? ", strip widths assumed" : ""}${scaleNote}` },
      india: { value: r.delta.shadeM2, unit: "m²", basis: "modelled", note: `Shade added by year ${r.year}, young trees counted in part` },
    });
  }

  // ---- Why the results differ ----
  const differences: Difference[] = [];
  if (sg.result) {
    differences.push({
      topic: "What is counted",
      singapore: `How people's travel changes on ${sg.result.affectedEdges.toLocaleString("en-SG")} affected routes in ${sg.areaName}, from ${sg.result.startYear} to ${sg.result.endYear}.`,
      india: `Areas of shade, roof heat and rain runoff on one ${whole(r.areaM2)} m² site in ${india.cityName}, in year ${r.year} after the work. It has no travel in it.`,
    });
  }
  if (scaled) {
    differences.push({
      topic: "Size",
      singapore: `The plan covers ${whole(sg.carriedAreaM2)} m² as drawn.`,
      india: `Only ${whole(indiaAreaM2)} m² fits: the sandbox site is capped at ${whole(INDIA_SITE_LIMIT_M2)} m², of which ${p.pavedPct}% is paving that can be changed.`,
    });
  }
  if (sg.carriedFields.includes("treePct")) {
    const maturity = 0.15 + 0.85 * Math.min(1, r.year / p.maturityYears);
    const ramp = assumption(sg.result?.assumptions, "Adoption ramp");
    differences.push({
      topic: "Tree growth",
      singapore: ramp ? `Applies the planting's shade score to routes, with people's response phased in (${ramp.value}).` : "Applies the planting's shade score to routes. It does not track canopy area.",
      india: `Counts ${Math.round(maturity * 100)}% of the planted area as canopy in year ${r.year} (full canopy after ${p.maturityYears} years). No tree losses.`,
    });
    if (ok(UNIT.shade_trees_per_km?.value)) {
      differences.push({
        topic: "Tree planting cost",
        singapore: `US$${UNIT.shade_trees_per_km.value.toLocaleString("en-US")} per km of route.`,
        india: `₹${p.treeCost.toLocaleString("en-IN")} per m² of tree plot (sandbox default, can be edited).`,
      });
    }
  }
  if (sg.carriedFields.includes("shadePct")) {
    if (ok(UNIT.covered_walkway_per_km?.value)) {
      differences.push({
        topic: "Cover cost",
        singapore: `US$${UNIT.covered_walkway_per_km.value.toLocaleString("en-US")} per km of covered walkway.`,
        india: `₹${p.shadeCost.toLocaleString("en-IN")} per m² of shade structure (sandbox default, can be edited).`,
      });
    }
    if (sg.rainProtection > 0) {
      differences.push({
        topic: "Rain cover",
        singapore: `Counts the walkway keeping walkers dry (rain protection ${sg.rainProtection} on a 0 to 1 scale).`,
        india: "Counts the cover's shade only. It does not change the rain figures.",
      });
    }
  }
  const heat = assumption(sg.result?.assumptions, "Baseline heat exposure");
  if (heat) {
    differences.push({
      topic: "Climate inputs",
      singapore: `Heat baseline: ${heat.value} (${heat.label}).`,
      india: `${p.sunKwhM2Day} kWh of sun per m² per day and a ${p.stormMm} mm rain event. These are the sandbox defaults for every India city until edited, not readings for ${india.cityName}.`,
    });
  }
  const grid = assumption(sg.result?.assumptions, "Grid carbon factor");
  if (grid) {
    differences.push({
      topic: "Grid electricity carbon",
      singapore: `${grid.value} (${grid.label}).`,
      india: `${p.gridKgKwh} kg CO₂ per kWh, one all-India average, used only for cool-roof cooling savings.`,
    });
  }
  if (sg.hasSolar) {
    differences.push({
      topic: "Solar yield (solar was not carried over)",
      singapore: `${SG_SOLAR_YIELD_KWH_PER_KWP.toLocaleString("en-US")} kWh a year per kWp installed (assumed).`,
      india: `The separate Rooftop Solar tool assumes ${INDIA_SOLAR_DC_YIELD_KWH_PER_KWP.toLocaleString("en-US")} kWh a year per kWp before conversion, then keeps ${Math.round(INDIA_SOLAR_AC_EFFICIENCY * 100)}% of it (assumed).`,
    });
  }

  // ---- Measures with no true counterpart ----
  const notCompared: Comparison["notCompared"] = [];
  const s = sg.result?.summary;
  if (s) {
    notCompared.push({ measure: "Carbon avoided", reason: "Singapore's figure comes from travel and solar. The India sandbox only estimates carbon from cool-roof cooling savings, and no change in this plan maps to cool roofs." });
    notCompared.push({ measure: "Heat exposure", reason: "Singapore reports the share of walking and cycling trips exposed to heat. The India sandbox reports shaded ground area. They are different quantities." });
    if (ok(s.solarKWhOverHorizon)) notCompared.push({ measure: "Solar electricity", reason: "The India sandbox has no solar panels in it." });
    if (s.tripsShiftedPerDay) notCompared.push({ measure: "Trips shifted", reason: "The India sandbox has no travel in it." });
  }
  if (ok(r.delta.runoffM3)) notCompared.push({ measure: "Rain runoff held back", reason: `The India sandbox reports ${Math.round(r.delta.runoffM3 * 10) / 10} m³ less runoff in one ${p.stormMm} mm rain event (modelled). The Singapore engine has no runoff figure.` });
  if (sg.carriedChanges < sg.totalChanges) notCompared.push({ measure: "Whole-plan totals", reason: `${sg.totalChanges - sg.carriedChanges} of ${sg.totalChanges} changes could not be carried over, so whole-plan results on the Singapore side are not set against the India result.` });

  return { rows: rows.slice(0, 4), differences, notCompared };
}
