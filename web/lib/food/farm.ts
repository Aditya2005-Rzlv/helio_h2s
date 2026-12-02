// HELIOS Food — rooftop and building farms. Pure: no I/O, no model calls, the same input always
// gives the same output.
//
// What this is: a screening model an architect or planner can use to see roughly what a roof, a
// podium deck or indoor floors could grow, what that costs in money, water, electricity and
// carbon, and how it compares with putting solar panels on the same roof.
//
// What this is not: an agronomic design, a structural check or a business plan. Every number
// below that is not a published statistic is an ASSUMED RANGE to be replaced with supplier or
// site data. Each one carries its value, a low/high range and a plain note, and
// `farmAssumptions()` lists them all so the screen can show them.
//
// Areas: every "per m²" figure is per m² of FARM FLOOR (beds or racks plus the paths between
// them), so growing area × the per-m² figure needs no further bed-share factor.
// Money is in US dollars, the same unit as a change's `economics.capexUsd`.

import type { ModifierGeometry, WorldModifier } from "@/lib/compass/world/types";
import { measure } from "@/lib/next/geo";

// ---- Types ------------------------------------------------------------------------------------

export type FarmSystemId = "soil_beds" | "hydroponic_open" | "greenhouse_hydroponic" | "indoor_vertical";
export type CropMixId = "leafy" | "fruiting" | "herbs" | "mixed";
export type Climate = "tropical" | "temperate";

/**
 * published — a widely published standard figure, named in the note.
 * mirrored  — the same constant HELIOS already uses elsewhere (named in the note), kept equal by a check.
 * assumed   — chosen by us; replace with supplier or site data.
 */
export type ParamBasis = "published" | "mirrored" | "assumed";

export interface Param {
  value: number;
  low?: number;
  high?: number;
  unit: string;
  basis: ParamBasis;
  note: string;
}

export interface Range3 {
  low: number;
  typical: number;
  high: number;
}

export interface FarmSystem {
  id: FarmSystemId;
  label: string;
  /** One plain sentence. */
  plain: string;
  /** Lit and cooled by electricity rather than the sun. */
  indoor: boolean;
  yieldKgM2Year: Param;
  waterLPerKg: Param;
  electricityKWhPerKg: Param;
  wetWeightKgM2: Param;
  capexUsdM2: Param;
  /** Seeds, nutrients, growing media, packaging and upkeep. Labour, electricity and water are counted separately. */
  runningUsdM2Year: Param;
  labourHoursM2Year: Param;
  /** Share of the tropical yield kept in a temperate climate (shorter outdoor season). */
  temperateYieldFactor: Param;
  typicalCrops: string[];
}

export interface CropMix {
  id: CropMixId;
  label: string;
  plain: string;
  /** Multiplies the system's leafy-greens yield. */
  yieldFactor: Param;
  farmGateUsdPerKg: Param;
}

const SUPPLIER = "Assumed range; replace with supplier or site data.";
const a = (value: number, low: number, high: number, unit: string, note: string): Param => ({ value, low, high, unit, basis: "assumed", note: `${note} ${SUPPLIER}` });

// ---- Growing systems --------------------------------------------------------------------------

export const FARM_SYSTEMS: Record<FarmSystemId, FarmSystem> = {
  soil_beds: {
    id: "soil_beds",
    label: "Soil raised beds",
    plain: "Lightweight soil mix in raised boxes, open to sun and rain. Cheapest to build, heaviest per harvest.",
    indoor: false,
    yieldKgM2Year: a(8, 4, 14, "kg per m² per year", "Leafy greens from raised beds with several harvests a year, paths included."),
    waterLPerKg: a(60, 30, 120, "litres per kg", "Irrigation on top of rain; soil loses water to drainage and evaporation."),
    electricityKWhPerKg: a(0.1, 0, 0.3, "kWh per kg", "A small irrigation pump only."),
    wetWeightKgM2: a(200, 120, 350, "kg per m²", "About 20 cm of lightweight mix, saturated, with boxes, averaged over beds and paths. Ordinary garden soil is heavier."),
    capexUsdM2: a(80, 40, 150, "US$ per m²", "Boxes, growing mix, drainage layer, irrigation and edge protection."),
    runningUsdM2Year: a(5, 3, 10, "US$ per m² per year", "Seeds, compost, fertiliser and repairs."),
    labourHoursM2Year: a(2.5, 1.5, 5, "hours per m² per year", "Sowing, weeding, harvesting by hand. Community gardens often use volunteers instead."),
    temperateYieldFactor: a(0.55, 0.4, 0.7, "share of tropical yield", "Outdoor growing stops in the cold months."),
    typicalCrops: ["kangkong", "amaranth (bayam)", "sweet potato leaves", "chillies", "eggplant", "herbs"],
  },
  hydroponic_open: {
    id: "hydroponic_open",
    label: "Hydroponic, open roof",
    plain: "Plants in nutrient channels or towers under the open sky or a light rain shelter. Light on the roof.",
    indoor: false,
    yieldKgM2Year: a(25, 15, 40, "kg per m² per year", "Leafy greens in channels or towers under sun, paths included."),
    waterLPerKg: a(20, 10, 35, "litres per kg", "Recirculating nutrient solution; losses are mostly what the plants take up and evaporation."),
    electricityKWhPerKg: a(0.5, 0.2, 1, "kWh per kg", "Circulation pumps and dosing only; the sun provides the light."),
    wetWeightKgM2: a(50, 30, 80, "kg per m²", "Channels or towers full of solution, frames and a share of the tanks, averaged over the farm floor."),
    capexUsdM2: a(250, 150, 400, "US$ per m²", "Channels or towers, tanks, pumps, dosing, rain shelter and edge protection."),
    runningUsdM2Year: a(15, 8, 25, "US$ per m² per year", "Seedlings, nutrients, growing plugs, packaging and upkeep."),
    labourHoursM2Year: a(4, 2.5, 6, "hours per m² per year", "Seeding, transplanting, harvesting and packing."),
    temperateYieldFactor: a(0.55, 0.4, 0.7, "share of tropical yield", "Outdoor growing stops in the cold months."),
    typicalCrops: ["lettuce", "kai lan", "xiao bai cai", "basil", "mint"],
  },
  greenhouse_hydroponic: {
    id: "greenhouse_hydroponic",
    label: "Greenhouse hydroponic",
    plain: "Hydroponics inside a glazed or netted house that keeps out rain and pests. Higher and steadier yields.",
    indoor: false,
    yieldKgM2Year: a(40, 25, 60, "kg per m² per year", "Leafy greens in a protected house using sunlight, paths included."),
    waterLPerKg: a(15, 8, 25, "litres per kg", "Recirculating solution with less evaporation than in the open."),
    electricityKWhPerKg: a(2, 1, 5, "kWh per kg", "Pumps, fans and cooling. In a hot climate cooling is the larger part."),
    wetWeightKgM2: a(80, 50, 120, "kg per m²", "Growing system full of solution plus the greenhouse frame and glazing, averaged over the farm floor. Wind uplift on the frame is a separate check."),
    capexUsdM2: a(600, 350, 1000, "US$ per m²", "Greenhouse structure, growing system, cooling and controls."),
    runningUsdM2Year: a(25, 15, 40, "US$ per m² per year", "Seedlings, nutrients, packaging, upkeep of the house and controls."),
    labourHoursM2Year: a(5, 3, 8, "hours per m² per year", "Seeding, transplanting, harvesting, packing and running the house."),
    temperateYieldFactor: a(0.85, 0.7, 1, "share of tropical yield", "A greenhouse extends the season but winter light is low unless lamps are added."),
    typicalCrops: ["lettuce", "pak choi", "tomatoes", "cucumbers", "herbs"],
  },
  indoor_vertical: {
    id: "indoor_vertical",
    label: "Indoor vertical racks",
    plain: "Stacked trays under LED lights in a closed, cooled room. Very high yield per floor area, paid for in electricity.",
    indoor: true,
    yieldKgM2Year: a(100, 60, 160, "kg per m² of floor per year", "Leafy greens on several stacked tiers; the figure is per m² of floor, not per m² of tray."),
    waterLPerKg: a(5, 2, 10, "litres per kg", "Closed room: most water is recaptured from the air handling."),
    electricityKWhPerKg: a(12, 8, 20, "kWh per kg", "LED lighting plus the cooling and dehumidifying needed to remove the lamps' heat."),
    wetWeightKgM2: a(400, 250, 600, "kg per m²", "Loaded multi-tier racks, solution and equipment over the farm floor."),
    capexUsdM2: a(2500, 1500, 4000, "US$ per m² of floor", "Racks, lighting, air handling, controls and fit-out."),
    runningUsdM2Year: a(60, 35, 100, "US$ per m² per year", "Seeds, nutrients, growing media, packaging, lamp replacement and upkeep."),
    labourHoursM2Year: a(12, 8, 20, "hours per m² per year", "Many tiers to seed, move, harvest and clean per m² of floor."),
    temperateYieldFactor: a(1, 1, 1, "share of tropical yield", "A closed room does not depend on the weather."),
    typicalCrops: ["lettuce", "kale", "microgreens", "herbs"],
  },
};

export const FARM_SYSTEM_IDS = Object.keys(FARM_SYSTEMS) as FarmSystemId[];

// ---- Crop mixes -------------------------------------------------------------------------------

export const CROP_MIXES: Record<CropMixId, CropMix> = {
  leafy: {
    id: "leafy",
    label: "Leafy greens",
    plain: "Fast crops harvested whole: lettuce, kai lan, kangkong.",
    yieldFactor: a(1, 1, 1, "× the leafy-greens yield", "The yields above are stated for leafy greens."),
    farmGateUsdPerKg: a(4, 2.5, 7, "US$ per kg", "Price the farm receives selling locally grown leafy greens direct or wholesale."),
  },
  fruiting: {
    id: "fruiting",
    label: "Fruiting vegetables",
    plain: "Tomatoes, cucumbers, chillies, eggplant: slower, need support and more light.",
    yieldFactor: a(0.7, 0.5, 0.9, "× the leafy-greens yield", "Longer crop cycles and wider spacing give fewer kg per m² of floor."),
    farmGateUsdPerKg: a(3.5, 2, 6, "US$ per kg", "Price the farm receives for locally grown fruiting vegetables."),
  },
  herbs: {
    id: "herbs",
    label: "Herbs",
    plain: "Basil, mint, coriander: light harvests, high price per kg.",
    yieldFactor: a(0.35, 0.25, 0.5, "× the leafy-greens yield", "Herbs are cut small and often; the weight per m² is low."),
    farmGateUsdPerKg: a(14, 8, 25, "US$ per kg", "Price the farm receives for fresh herbs."),
  },
  mixed: {
    id: "mixed",
    label: "Mixed",
    plain: "Mostly leafy greens with some fruiting vegetables and herbs.",
    yieldFactor: a(0.75, 0.6, 0.9, "× the leafy-greens yield", "A blend of the three mixes above."),
    farmGateUsdPerKg: a(5, 3, 8, "US$ per kg", "Blended price for a mixed harvest."),
  },
};

export const CROP_MIX_IDS = Object.keys(CROP_MIXES) as CropMixId[];

// ---- Shared parameters ------------------------------------------------------------------------

export const FARM_PARAMS = {
  vegNeedGPerDay: {
    value: 400, unit: "g per person per day", basis: "published",
    note: "WHO recommends at least 400 g of fruit and vegetables per person per day. A farm grows vegetables only, so 'people covered' counts the whole 400 g as if met by this harvest.",
  },
  roofAllowanceKgM2: a(150, 75, 400, "kg per m²", "Load a typical accessible flat roof was designed to carry on top of its own weight (about 1.5 kPa). Roofs not meant for access carry less; roofs designed for gardens or plant carry more. The building's structural drawings decide, not this figure."),
  indoorFloorAllowanceKgM2: a(500, 250, 750, "kg per m²", "Load a floor designed for storage or plant can carry (about 5 kPa). In a new building the floor is designed for the farm, so read this as the load to design for."),
  structureOkRatio: a(0.7, 0.5, 0.8, "wet weight ÷ allowance", "At or below this share of the allowance the screen says 'ok'. Above it and up to 100% it says 'check with an engineer'. Above 100% it says 'too heavy'. None of these is a structural check."),
  wageUsdPerHour: a(12, 8, 20, "US$ per hour", "Cost of farm labour including on-costs."),
  waterUsdPerM3: a(2.2, 1.5, 3, "US$ per m³", "Price of mains water."),
  transportKgCo2PerKg: a(0.25, 0.05, 1, "kg CO₂ per kg of vegetables", "Emissions of bringing the same vegetables in from outside the city. Low: trucked from nearby. High: air-freighted."),
  hoursPerFte: a(2000, 1800, 2200, "hours per year", "Working hours in one full-time job."),
  gfaPerResidentM2: a(30, 20, 45, "m² of floor area per resident", "Used only to guess the number of residents when none is given."),
  podiumUsableShare: a(0.5, 0.3, 0.7, "share of the deck", "Part of a podium deck left for growing after paths, play space and plant."),
  indoorUsableShare: a(0.7, 0.55, 0.8, "share of the floor", "Part of an indoor farm floor left for racks after cores, corridors and plant rooms."),
  farmLifetimeYears: a(15, 10, 20, "years", "Life of the growing equipment before major replacement."),
  // Mirrored from lib/next/askBuilding.ts and components/v2/SiteInspector.tsx — same roof, same factors.
  usableRoofShare: { value: 0.6, low: 0.5, high: 0.7, unit: "share of the roof", basis: "mirrored", note: "Share of a roof left after plant, setbacks and access. The same 60% HELIOS uses for rooftop solar (lib/next/askBuilding.ts)." },
  solarKwpPerM2: { value: 0.17, unit: "kWp per m²", basis: "mirrored", note: "Solar capacity per m² of usable roof. The same factor as the building inspector and Ask a building (lib/next/askBuilding.ts)." },
  solarYieldKWhPerKwp: { value: 1200, unit: "kWh per kWp per year", basis: "mirrored", note: "Typical Singapore rooftop yield, the same factor as lib/next/askBuilding.ts. It is not adjusted for a temperate climate." },
  gridKgCo2PerKWh: { value: 0.402, unit: "kg CO₂ per kWh", basis: "mirrored", note: "Singapore grid emission factor, the same factor as lib/next/askBuilding.ts." },
  solarUsdPerKwp: { value: 747, unit: "US$ per kWp", basis: "mirrored", note: "Rooftop solar build cost, the same figure the building inspector reads from data/assumptions/finance.json." },
  electricityUsdPerKWh: { value: 0.213, unit: "US$ per kWh", basis: "mirrored", note: "Electricity tariff, the same figure the building inspector reads from data/assumptions/finance.json. Used both for what the farm pays and for what solar saves. Solar upkeep is not subtracted, as in the building inspector." },
} satisfies Record<string, Param>;

/** Vegetables one person needs in a year at the stated daily amount: 400 g × 365 = 146 kg. */
export const VEG_NEED_KG_PER_PERSON_YEAR = (FARM_PARAMS.vegNeedGPerDay.value * 365) / 1000;

export const FARM_DEFAULTS = {
  usableShare: FARM_PARAMS.usableRoofShare.value,
  system: "hydroponic_open" as FarmSystemId,
  cropMix: "leafy" as CropMixId,
  solarShare: 0,
  climate: "tropical" as Climate,
};

export interface AssumptionRow extends Param {
  id: string;
  label: string;
}

const SYSTEM_PARAM_LABELS: [keyof FarmSystem, string][] = [
  ["yieldKgM2Year", "yield"],
  ["waterLPerKg", "water"],
  ["electricityKWhPerKg", "electricity"],
  ["wetWeightKgM2", "weight when wet"],
  ["capexUsdM2", "build cost"],
  ["runningUsdM2Year", "running cost (supplies)"],
  ["labourHoursM2Year", "labour"],
  ["temperateYieldFactor", "yield in a temperate climate"],
];

const PARAM_LABELS: Record<keyof typeof FARM_PARAMS, string> = {
  vegNeedGPerDay: "Vegetables one person needs",
  roofAllowanceKgM2: "Typical roof load allowance",
  indoorFloorAllowanceKgM2: "Floor load allowance for an indoor farm",
  structureOkRatio: "Structural 'ok' threshold",
  wageUsdPerHour: "Farm wage",
  waterUsdPerM3: "Water price",
  transportKgCo2PerKg: "Transport emissions avoided",
  hoursPerFte: "Hours in a full-time job",
  gfaPerResidentM2: "Floor area per resident",
  podiumUsableShare: "Usable share of a podium deck",
  indoorUsableShare: "Usable share of an indoor farm floor",
  farmLifetimeYears: "Life of the farm equipment",
  usableRoofShare: "Usable share of a roof",
  solarKwpPerM2: "Solar capacity per m²",
  solarYieldKWhPerKwp: "Solar yield",
  gridKgCo2PerKWh: "Grid emission factor",
  solarUsdPerKwp: "Solar build cost",
  electricityUsdPerKWh: "Electricity price",
};

/**
 * Every parameter the model uses, with value, range, unit, basis and note.
 * With no arguments: all systems and all crop mixes. With a system and/or crop mix: only those.
 */
export function farmAssumptions(system?: FarmSystemId, cropMix?: CropMixId): AssumptionRow[] {
  const rows: AssumptionRow[] = [];
  for (const id of system ? [system] : FARM_SYSTEM_IDS) {
    const s = FARM_SYSTEMS[id];
    for (const [key, label] of SYSTEM_PARAM_LABELS) rows.push({ id: `${id}.${key}`, label: `${s.label}: ${label}`, ...(s[key] as Param) });
  }
  for (const id of cropMix ? [cropMix] : CROP_MIX_IDS) {
    const c = CROP_MIXES[id];
    rows.push({ id: `${id}.yieldFactor`, label: `${c.label}: yield factor`, ...c.yieldFactor });
    rows.push({ id: `${id}.farmGateUsdPerKg`, label: `${c.label}: farm-gate price`, ...c.farmGateUsdPerKg });
  }
  for (const key of Object.keys(FARM_PARAMS) as (keyof typeof FARM_PARAMS)[]) rows.push({ id: key, label: PARAM_LABELS[key], ...(FARM_PARAMS[key] as Param) });
  return rows;
}

// ---- One farm ---------------------------------------------------------------------------------

export interface FarmInput {
  /** Whole roof (or deck, or floor) area in m². */
  roofAreaM2: number;
  /** Share of that area usable at all (0–1), shared by farm and solar. */
  usableShare: number;
  system: FarmSystemId;
  cropMix: CropMixId;
  /** Share of the usable area given to solar panels (0 = all farm, 1 = all solar). */
  solarShare: number;
  /** People living in the building, when known. */
  residents?: number;
  climate?: Climate;
  /** Load the roof can carry, kg per m², when known. Defaults to the assumed typical allowance. */
  roofAllowanceKgM2?: number;
}

export type StructuralStatus = "ok" | "check with an engineer" | "too heavy";

export interface StructuralCheck {
  status: StructuralStatus;
  wetWeightKgM2: number;
  allowanceKgM2: number;
  /** True when the allowance is the assumed typical figure rather than one supplied for this roof. */
  allowanceAssumed: boolean;
  /** Wet weight ÷ allowance. 0 when there is no farm. */
  ratio: number;
  totalWetTonnes: number;
  /** Plain sentence. Never a guarantee. */
  note: string;
}

export interface SolarPart {
  areaM2: number;
  kwp: number;
  kwhPerYear: number;
  capexUsd: number;
  savingUsdPerYear: number;
  co2AvoidedKgPerYear: number;
}

export interface FarmCost {
  farmCapexUsd: number;
  solarCapexUsd: number;
  capexUsd: number;
  opex: { suppliesUsd: number; labourUsd: number; electricityUsd: number; waterUsd: number; totalUsd: number };
  farmGateUsdPerKg: number;
  /** Farm sales at the typical yield. */
  revenueUsdPerYear: number;
  /** Farm sales minus farm running costs, typical yield. */
  farmNetUsdPerYear: number;
  solarSavingUsdPerYear: number;
  /** Farm net plus solar saving, at low / typical / high yield. */
  netUsdPerYear: Range3;
  /** Build cost ÷ yearly net at the typical yield. Null when the yearly net is zero or negative: it never pays back. */
  paybackYears: number | null;
  /** Same at the high yield. */
  paybackYearsBest: number | null;
}

export interface FarmCo2 {
  /** Transport emissions no longer needed because the food is grown on site. */
  transportSavedKgPerYear: number;
  /** Emissions of the electricity the farm uses. */
  farmElectricityKgPerYear: number;
  /** Transport saved minus farm electricity. Negative: the farm adds emissions. */
  farmNetSavedKgPerYear: number;
  solarAvoidedKgPerYear: number;
  /** Farm net plus solar. Positive: emissions avoided. Negative: emissions added. */
  netSavedKgPerYear: number;
}

export interface FarmResult {
  input: Required<Omit<FarmInput, "residents" | "roofAllowanceKgM2">> & { residents: number | null; roofAllowanceKgM2: number };
  roofAreaM2: number;
  usableAreaM2: number;
  /** Farm floor: beds or racks plus paths. */
  growingAreaM2: number;
  kgPerYear: Range3;
  /** kg per person per year used for "people covered" (146). */
  needKgPerPersonYear: number;
  /** People whose yearly vegetables the harvest equals. */
  peopleFed: Range3;
  /** Share of the residents' vegetables grown on site, 0–1, capped at 1. Null when residents are not given. */
  residentsShare: Range3 | null;
  /** True when the typical harvest exceeds what the residents need. */
  surplus: boolean;
  waterM3PerYear: number;
  electricityKWhPerYear: number;
  solar: SolarPart;
  /** Solar generated minus farm use. */
  netElectricityKWhPerYear: number;
  cost: FarmCost;
  labourHoursPerYear: number;
  jobsFte: number;
  co2: FarmCo2;
  structure: StructuralCheck;
  notes: string[];
}

const pos = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0);
const share = (x: unknown, fallback = 0): number => (typeof x === "number" && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : fallback);
const each = (r: Range3, f: (v: number) => number): Range3 => ({ low: f(r.low), typical: f(r.typical), high: f(r.high) });
const add3 = (x: Range3, y: Range3): Range3 => ({ low: x.low + y.low, typical: x.typical + y.typical, high: x.high + y.high });
const ZERO3: Range3 = { low: 0, typical: 0, high: 0 };

function structuralCheck(system: FarmSystem, growingAreaM2: number, allowanceKgM2: number, allowanceAssumed: boolean, surface: "roof" | "floor"): StructuralCheck {
  const wet = system.wetWeightKgM2.value;
  const basis = allowanceAssumed ? `an assumed typical ${surface} allowance of ${Math.round(allowanceKgM2)} kg per m²` : `the ${surface} allowance you entered, ${Math.round(allowanceKgM2)} kg per m²`;
  const never = "This is a screening comparison, not a structural check.";
  if (growingAreaM2 <= 0) return { status: "ok", wetWeightKgM2: wet, allowanceKgM2, allowanceAssumed, ratio: 0, totalWetTonnes: 0, note: `No farm area, so the farm adds no load. ${never}` };
  // No usable allowance: nothing can be said to fit.
  const ratio = allowanceKgM2 > 0 ? wet / allowanceKgM2 : Infinity;
  const okAt = FARM_PARAMS.structureOkRatio.value;
  const status: StructuralStatus = ratio <= okAt ? "ok" : ratio <= 1 ? "check with an engineer" : "too heavy";
  const pct = Number.isFinite(ratio) ? `${Math.round(ratio * 100)}%` : "more than 100%";
  const verdict =
    status === "ok"
      ? "On paper it fits, but an engineer must confirm it for this building before anything is placed."
      : status === "check with an engineer"
        ? "It is close to the allowance: ask a structural engineer before going further."
        : "On paper it is too heavy: it needs a lighter system, strengthening, or a structure designed for the load.";
  return {
    status,
    wetWeightKgM2: wet,
    allowanceKgM2,
    allowanceAssumed,
    ratio,
    totalWetTonnes: (wet * growingAreaM2) / 1000,
    note: `${system.label}: about ${Math.round(wet)} kg per m² when wet (assumed), ${pct} of ${basis}. ${verdict} ${never}`,
  };
}

function solarPart(areaM2: number): SolarPart {
  const kwp = areaM2 * FARM_PARAMS.solarKwpPerM2.value;
  const kwhPerYear = kwp * FARM_PARAMS.solarYieldKWhPerKwp.value;
  return {
    areaM2,
    kwp,
    kwhPerYear,
    capexUsd: kwp * FARM_PARAMS.solarUsdPerKwp.value,
    savingUsdPerYear: kwhPerYear * FARM_PARAMS.electricityUsdPerKWh.value,
    co2AvoidedKgPerYear: kwhPerYear * FARM_PARAMS.gridKgCo2PerKWh.value,
  };
}

function simulate(input: FarmInput, surface: "roof" | "floor"): FarmResult {
  const system = FARM_SYSTEMS[input.system] ?? FARM_SYSTEMS[FARM_DEFAULTS.system];
  const mix = CROP_MIXES[input.cropMix] ?? CROP_MIXES[FARM_DEFAULTS.cropMix];
  const climate: Climate = input.climate === "temperate" ? "temperate" : "tropical";
  const roofAreaM2 = pos(input.roofAreaM2);
  const usableShare = share(input.usableShare);
  const solarShare = share(input.solarShare);
  const residents = pos(input.residents);
  const allowanceAssumed = !(pos(input.roofAllowanceKgM2) > 0);
  const defaultAllowance = surface === "roof" ? FARM_PARAMS.roofAllowanceKgM2.value : FARM_PARAMS.indoorFloorAllowanceKgM2.value;
  const allowance = allowanceAssumed ? defaultAllowance : pos(input.roofAllowanceKgM2);

  const usableAreaM2 = roofAreaM2 * usableShare;
  const solarAreaM2 = usableAreaM2 * solarShare;
  const growingAreaM2 = usableAreaM2 - solarAreaM2;

  const climateFactor = climate === "temperate" ? system.temperateYieldFactor.value : 1;
  const perM2 = growingAreaM2 * mix.yieldFactor.value * climateFactor;
  const y = system.yieldKgM2Year;
  const kgPerYear: Range3 = { low: perM2 * (y.low ?? y.value), typical: perM2 * y.value, high: perM2 * (y.high ?? y.value) };

  const need = VEG_NEED_KG_PER_PERSON_YEAR;
  const peopleFed = each(kgPerYear, (kg) => kg / need);
  const residentsShare = residents > 0 ? each(peopleFed, (p) => Math.min(1, p / residents)) : null;

  const waterL = (kg: number) => kg * system.waterLPerKg.value;
  const kwh = (kg: number) => kg * system.electricityKWhPerKg.value;
  const labourHoursPerYear = growingAreaM2 * system.labourHoursM2Year.value;
  const suppliesUsd = growingAreaM2 * system.runningUsdM2Year.value;
  const labourUsd = labourHoursPerYear * FARM_PARAMS.wageUsdPerHour.value;
  const elecUsd = (kg: number) => kwh(kg) * FARM_PARAMS.electricityUsdPerKWh.value;
  const waterUsd = (kg: number) => (waterL(kg) / 1000) * FARM_PARAMS.waterUsdPerM3.value;
  const price = mix.farmGateUsdPerKg.value;
  const farmNet = (kg: number) => kg * price - (suppliesUsd + labourUsd + elecUsd(kg) + waterUsd(kg));

  const solar = solarPart(solarAreaM2);
  const farmCapexUsd = growingAreaM2 * system.capexUsdM2.value;
  const capexUsd = farmCapexUsd + solar.capexUsd;
  const netUsdPerYear = each(kgPerYear, (kg) => farmNet(kg) + solar.savingUsdPerYear);
  const payback = (net: number) => (capexUsd > 0 && net > 0 ? capexUsd / net : null);

  const kg = kgPerYear.typical;
  const transportSaved = kg * FARM_PARAMS.transportKgCo2PerKg.value;
  const farmElectricityCo2 = kwh(kg) * FARM_PARAMS.gridKgCo2PerKWh.value;

  const notes: string[] = [];
  if (system.indoor && input.cropMix === "fruiting") notes.push("Indoor racks are rarely used for fruiting vegetables: they need height and far more light. Treat this combination as optimistic.");
  if (system.id === "soil_beds" && growingAreaM2 > 0) notes.push("Soil beds seldom pay for themselves on produce sales alone; many are run by residents as community gardens.");
  if (climate === "temperate") notes.push("Temperate climate: outdoor yields are scaled down for the cold months; the solar yield is still Singapore's and will be too high.");
  if (solarShare > 0 && solarShare < 1 && roofAreaM2 > 0) notes.push("The split assumes the two parts sit side by side. Panels mounted above crops (shading them) are not modelled.");

  return {
    input: { roofAreaM2, usableShare, system: system.id, cropMix: mix.id, solarShare, climate, residents: residents > 0 ? residents : null, roofAllowanceKgM2: allowance },
    roofAreaM2,
    usableAreaM2,
    growingAreaM2,
    kgPerYear,
    needKgPerPersonYear: need,
    peopleFed,
    residentsShare,
    surplus: residents > 0 && peopleFed.typical > residents,
    waterM3PerYear: waterL(kg) / 1000,
    electricityKWhPerYear: kwh(kg),
    solar,
    netElectricityKWhPerYear: solar.kwhPerYear - kwh(kg),
    cost: {
      farmCapexUsd,
      solarCapexUsd: solar.capexUsd,
      capexUsd,
      opex: { suppliesUsd, labourUsd, electricityUsd: elecUsd(kg), waterUsd: waterUsd(kg), totalUsd: suppliesUsd + labourUsd + elecUsd(kg) + waterUsd(kg) },
      farmGateUsdPerKg: price,
      revenueUsdPerYear: kg * price,
      farmNetUsdPerYear: farmNet(kg),
      solarSavingUsdPerYear: solar.savingUsdPerYear,
      netUsdPerYear,
      paybackYears: payback(netUsdPerYear.typical),
      paybackYearsBest: payback(netUsdPerYear.high),
    },
    labourHoursPerYear,
    jobsFte: labourHoursPerYear / FARM_PARAMS.hoursPerFte.value,
    co2: {
      transportSavedKgPerYear: transportSaved,
      farmElectricityKgPerYear: farmElectricityCo2,
      farmNetSavedKgPerYear: transportSaved - farmElectricityCo2,
      solarAvoidedKgPerYear: solar.co2AvoidedKgPerYear,
      netSavedKgPerYear: transportSaved - farmElectricityCo2 + solar.co2AvoidedKgPerYear,
    },
    structure: structuralCheck(system, growingAreaM2, allowance, allowanceAssumed, surface),
    notes,
  };
}

/** A farm (and optionally solar) on one roof. Zero or invalid areas give zeros, never errors. */
export function simulateFarm(input: FarmInput): FarmResult {
  return simulate(input, "roof");
}

// ---- Solar versus farm on the same roof -------------------------------------------------------

export type RoofUse = "farm" | "solar" | "split";

export interface RoofOption {
  use: RoofUse;
  label: string;
  solarShare: number;
  growingAreaM2: number;
  solarAreaM2: number;
  /** Food. */
  kgPerYear: Range3;
  peopleFed: Range3;
  /** Energy. */
  solarKwp: number;
  solarKWhPerYear: number;
  farmKWhPerYear: number;
  netElectricityKWhPerYear: number;
  /** Cost. */
  capexUsd: number;
  netUsdPerYear: number;
  paybackYears: number | null;
  /** Carbon: positive = avoided, negative = added. */
  co2NetSavedKgPerYear: number;
  structure: StructuralStatus;
  result: FarmResult;
}

export interface RoofComparison {
  farmOnly: RoofOption;
  solarOnly: RoofOption;
  split: RoofOption;
  /** Solar share used for the split option. */
  splitSolarShare: number;
  options: [RoofOption, RoofOption, RoofOption];
}

const option = (use: RoofUse, label: string, r: FarmResult): RoofOption => ({
  use,
  label,
  solarShare: r.input.solarShare,
  growingAreaM2: r.growingAreaM2,
  solarAreaM2: r.solar.areaM2,
  kgPerYear: r.kgPerYear,
  peopleFed: r.peopleFed,
  solarKwp: r.solar.kwp,
  solarKWhPerYear: r.solar.kwhPerYear,
  farmKWhPerYear: r.electricityKWhPerYear,
  netElectricityKWhPerYear: r.netElectricityKWhPerYear,
  capexUsd: r.cost.capexUsd,
  netUsdPerYear: r.cost.netUsdPerYear.typical,
  paybackYears: r.cost.paybackYears,
  co2NetSavedKgPerYear: r.co2.netSavedKgPerYear,
  structure: r.structure.status,
  result: r,
});

/**
 * The same roof three ways: all farm, all solar, and a split. The split uses `solarShare` when it
 * is strictly between 0 and 1, otherwise half and half.
 */
export function compareRoofUses(input: Omit<FarmInput, "solarShare"> & { solarShare?: number }): RoofComparison {
  const s = share(input.solarShare, 0.5);
  const splitSolarShare = s > 0 && s < 1 ? s : 0.5;
  const farmOnly = option("farm", "Farm only", simulateFarm({ ...input, solarShare: 0 }));
  const solarOnly = option("solar", "Solar only", simulateFarm({ ...input, solarShare: 1 }));
  const pct = Math.round(splitSolarShare * 100);
  const split = option("split", `Split: ${100 - pct}% farm, ${pct}% solar`, simulateFarm({ ...input, solarShare: splitSolarShare }));
  return { farmOnly, solarOnly, split, splitSolarShare, options: [farmOnly, solarOnly, split] };
}

// ---- New development --------------------------------------------------------------------------

export interface DevelopmentInput {
  /** Area of one typical floor (and of the roof) in m². */
  footprintM2: number;
  floors: number;
  /** People living in the building. If absent, units × peoplePerUnit; if that is absent too, guessed from floor area. */
  residents?: number;
  units?: number;
  peoplePerUnit?: number;
  roofUsableShare: number;
  /** Growing system on the roof (and on the podium unless `podiumSystem` is given). */
  system: FarmSystemId;
  cropMix: CropMixId;
  /** Share of the usable roof given to solar. Default 0. */
  solarShare?: number;
  /** Open podium deck area in m², if any. */
  podiumAreaM2?: number;
  podiumUsableShare?: number;
  podiumSystem?: FarmSystemId;
  /** Whole floors given to indoor vertical racks. Capped at `floors`. */
  indoorFarmFloors?: number;
  indoorUsableShare?: number;
  climate?: Climate;
  /** Load the roof and podium are designed for, kg per m². */
  roofAllowanceKgM2?: number;
  /** Load the indoor farm floors are designed for, kg per m². */
  indoorFloorAllowanceKgM2?: number;
}

export type DevelopmentPartKey = "roof" | "podium" | "indoor";

export interface DevelopmentPart {
  key: DevelopmentPartKey;
  label: string;
  farm: FarmResult;
  /** This part's typical harvest ÷ what the residents need (not capped; parts add up). */
  shareOfResidentsNeed: number;
  /** This part's share of the building's typical harvest, 0–1. */
  shareOfHarvest: number;
}

export interface DevelopmentResult {
  residents: number;
  residentsBasis: "given" | "units × people per unit" | "guessed from floor area";
  floors: number;
  floorAreaM2: number;
  roofAreaM2: number;
  /** Only the parts that exist (area above zero), in the order roof, podium, indoor. */
  parts: DevelopmentPart[];
  growingAreaM2: number;
  kgPerYear: Range3;
  needKgPerPersonYear: number;
  peopleFed: Range3;
  /** Share of residents' vegetables grown in the building, 0–1, capped at 1. Null when there are no residents. */
  residentsShare: Range3 | null;
  /** Same at the typical yield, not capped (2 = twice what residents need). Null when there are no residents. */
  residentsShareUncapped: number | null;
  surplus: boolean;
  /** Growing area per resident needed to cover all their vegetables with the roof system, m². */
  growingAreaNeededPerResidentM2: number;
  /** Whole floors of indoor racks that would cover all residents' vegetables on their own. Null when there are no residents. */
  indoorFloorsForAllResidents: number | null;
  waterM3PerYear: number;
  electricityKWhPerYear: number;
  solar: SolarPart;
  netElectricityKWhPerYear: number;
  cost: FarmCost;
  labourHoursPerYear: number;
  jobsFte: number;
  co2: FarmCo2;
  /** The part with the highest load ratio. */
  structure: StructuralCheck;
  /** Which part grows the most (typical harvest). Null when nothing is grown. */
  dominant: DevelopmentPartKey | null;
  notes: string[];
}

const PART_LABEL: Record<DevelopmentPartKey, string> = { roof: "Roof", podium: "Podium deck", indoor: "Indoor farm floors" };
const RANK: Record<StructuralStatus, number> = { ok: 0, "check with an engineer": 1, "too heavy": 2 };

/** A guess at residents from floor area, for when none is given. */
export function estimateResidents(footprintM2: number, floors: number): number {
  return Math.round((pos(footprintM2) * Math.max(0, Math.floor(pos(floors)))) / FARM_PARAMS.gfaPerResidentM2.value);
}

export function simulateDevelopment(input: DevelopmentInput): DevelopmentResult {
  const footprint = pos(input.footprintM2);
  const floors = Math.floor(pos(input.floors));
  const floorAreaM2 = footprint * floors;
  const given = pos(input.residents), fromUnits = pos(input.units) * pos(input.peoplePerUnit);
  const residents = Math.round(given > 0 ? given : fromUnits > 0 ? fromUnits : estimateResidents(footprint, floors));
  const residentsBasis: DevelopmentResult["residentsBasis"] = given > 0 ? "given" : fromUnits > 0 ? "units × people per unit" : "guessed from floor area";
  const indoorFloors = Math.min(floors, Math.floor(pos(input.indoorFarmFloors)));
  const climate = input.climate;
  const base = { cropMix: input.cropMix, climate, residents: residents || undefined };

  const roof = simulate({ ...base, roofAreaM2: footprint, usableShare: input.roofUsableShare, system: input.system, solarShare: input.solarShare ?? 0, roofAllowanceKgM2: input.roofAllowanceKgM2 }, "roof");
  const podium = simulate(
    { ...base, roofAreaM2: pos(input.podiumAreaM2), usableShare: share(input.podiumUsableShare, FARM_PARAMS.podiumUsableShare.value), system: input.podiumSystem ?? input.system, solarShare: 0, roofAllowanceKgM2: input.roofAllowanceKgM2 },
    "roof",
  );
  const indoorShare = share(input.indoorUsableShare, FARM_PARAMS.indoorUsableShare.value);
  const indoor = simulate({ ...base, roofAreaM2: footprint * indoorFloors, usableShare: indoorShare, system: "indoor_vertical", solarShare: 0, roofAllowanceKgM2: input.indoorFloorAllowanceKgM2 }, "floor");

  const all: [DevelopmentPartKey, FarmResult][] = [["roof", roof], ["podium", podium], ["indoor", indoor]];
  const sum = (f: (r: FarmResult) => number) => all.reduce((s, [, r]) => s + f(r), 0);
  const kgPerYear = all.reduce((s, [, r]) => add3(s, r.kgPerYear), ZERO3);
  const need = VEG_NEED_KG_PER_PERSON_YEAR;
  const peopleFed = each(kgPerYear, (kg) => kg / need);
  const residentsNeedKg = residents * need;
  const parts: DevelopmentPart[] = all
    .filter(([key, r]) => (key === "roof" ? r.roofAreaM2 > 0 : r.growingAreaM2 > 0))
    .map(([key, r]) => ({
      key,
      label: PART_LABEL[key],
      farm: r,
      shareOfResidentsNeed: residentsNeedKg > 0 ? r.kgPerYear.typical / residentsNeedKg : 0,
      shareOfHarvest: kgPerYear.typical > 0 ? r.kgPerYear.typical / kgPerYear.typical : 0,
    }));

  const capexUsd = sum((r) => r.cost.capexUsd);
  const netUsdPerYear = all.reduce((s, [, r]) => add3(s, r.cost.netUsdPerYear), ZERO3);
  const payback = (net: number) => (capexUsd > 0 && net > 0 ? capexUsd / net : null);
  const revenue = sum((r) => r.cost.revenueUsdPerYear);
  const cost: FarmCost = {
    farmCapexUsd: sum((r) => r.cost.farmCapexUsd),
    solarCapexUsd: sum((r) => r.cost.solarCapexUsd),
    capexUsd,
    opex: {
      suppliesUsd: sum((r) => r.cost.opex.suppliesUsd),
      labourUsd: sum((r) => r.cost.opex.labourUsd),
      electricityUsd: sum((r) => r.cost.opex.electricityUsd),
      waterUsd: sum((r) => r.cost.opex.waterUsd),
      totalUsd: sum((r) => r.cost.opex.totalUsd),
    },
    farmGateUsdPerKg: kgPerYear.typical > 0 ? revenue / kgPerYear.typical : roof.cost.farmGateUsdPerKg,
    revenueUsdPerYear: revenue,
    farmNetUsdPerYear: sum((r) => r.cost.farmNetUsdPerYear),
    solarSavingUsdPerYear: sum((r) => r.cost.solarSavingUsdPerYear),
    netUsdPerYear,
    paybackYears: payback(netUsdPerYear.typical),
    paybackYearsBest: payback(netUsdPerYear.high),
  };
  const co2: FarmCo2 = {
    transportSavedKgPerYear: sum((r) => r.co2.transportSavedKgPerYear),
    farmElectricityKgPerYear: sum((r) => r.co2.farmElectricityKgPerYear),
    farmNetSavedKgPerYear: sum((r) => r.co2.farmNetSavedKgPerYear),
    solarAvoidedKgPerYear: sum((r) => r.co2.solarAvoidedKgPerYear),
    netSavedKgPerYear: sum((r) => r.co2.netSavedKgPerYear),
  };
  const structure = all.map(([, r]) => r.structure).reduce((worst, s) => (RANK[s.status] > RANK[worst.status] || (RANK[s.status] === RANK[worst.status] && s.ratio > worst.ratio) ? s : worst));
  const growing = parts.filter((p) => p.farm.kgPerYear.typical > 0).sort((x, y) => y.farm.kgPerYear.typical - x.farm.kgPerYear.typical);
  const dominant = growing.length ? growing[0].key : null;

  // Per-resident yardsticks, computed from the same factors.
  const roofSystem = FARM_SYSTEMS[roof.input.system], mix = CROP_MIXES[roof.input.cropMix];
  const roofKgPerM2 = roofSystem.yieldKgM2Year.value * mix.yieldFactor.value * (roof.input.climate === "temperate" ? roofSystem.temperateYieldFactor.value : 1);
  const growingAreaNeededPerResidentM2 = roofKgPerM2 > 0 ? need / roofKgPerM2 : 0;
  const indoorKgPerFloor = footprint * indoorShare * FARM_SYSTEMS.indoor_vertical.yieldKgM2Year.value * mix.yieldFactor.value;
  const indoorFloorsForAllResidents = residents > 0 && indoorKgPerFloor > 0 ? Math.ceil(residentsNeedKg / indoorKgPerFloor) : null;
  const uncapped = residentsNeedKg > 0 ? kgPerYear.typical / residentsNeedKg : null;

  const notes: string[] = [];
  const pc = (x: number) => `${fmt(x * 100, x < 0.1 ? 1 : 0)}%`;
  if (residentsBasis === "guessed from floor area") notes.push(`Residents were not given: ${fmt(residents)} is a guess at ${FARM_PARAMS.gfaPerResidentM2.value} m² of floor area per person (assumed). Enter the real figure.`);
  if (residents > 0 && roof.kgPerYear.typical > 0) {
    notes.push(`The roof alone covers about ${pc(roof.kgPerYear.typical / residentsNeedKg)} of residents' vegetables. Each resident needs about ${fmt(growingAreaNeededPerResidentM2, 1)} m² of ${roofSystem.label.toLowerCase()} growing area, and a ${floors}-floor building has ${fmt((roof.growingAreaM2 / residents) || 0, 2)} m² of roof growing area per resident.`);
    if (floors >= 8 && roof.kgPerYear.typical / residentsNeedKg < 0.25) notes.push("Height dominates: every extra floor adds residents but no roof, so a tall building cannot feed itself from its roof.");
  }
  if (dominant && parts.length > 1) notes.push(`${PART_LABEL[dominant]} ${dominant === "indoor" ? "grow" : "grows"} the most: ${pc(parts.find((p) => p.key === dominant)!.shareOfHarvest)} of the building's harvest.`);
  if (indoor.kgPerYear.typical > 0) {
    notes.push(`Indoor floors grow about ${fmt(FARM_SYSTEMS.indoor_vertical.yieldKgM2Year.value / Math.max(1e-9, roofSystem.yieldKgM2Year.value), 1)} times more per m² than the roof system, but electricity dominates their cost and carbon: ${fmt(indoor.electricityKWhPerYear)} kWh a year, adding about ${fmt(indoor.co2.farmElectricityKgPerYear / 1000, 1)} tonnes of CO₂ a year on today's grid.`);
    notes.push(`The ${indoorFloors} indoor farm floor${indoorFloors === 1 ? " takes" : "s take"} floor area that could otherwise be homes; the number of residents is not reduced for that here.`);
  }
  if (indoorFloorsForAllResidents != null && (uncapped ?? 0) < 1) notes.push(`Covering all residents' vegetables with indoor racks alone would take about ${indoorFloorsForAllResidents} whole floor${indoorFloorsForAllResidents === 1 ? "" : "s"} of this footprint.`);
  if (cost.capexUsd > 0 && cost.paybackYears == null) notes.push("At the assumed prices the farm does not pay back: yearly costs are higher than sales. Labour and (indoors) electricity are the largest costs.");
  if (co2.netSavedKgPerYear < 0) notes.push("Net carbon is negative: the electricity the farm uses emits more than the transport it saves.");
  for (const [, r] of all) for (const n of r.notes) if (!notes.includes(n)) notes.push(n);

  return {
    residents,
    residentsBasis,
    floors,
    floorAreaM2,
    roofAreaM2: footprint,
    parts,
    growingAreaM2: sum((r) => r.growingAreaM2),
    kgPerYear,
    needKgPerPersonYear: need,
    peopleFed,
    residentsShare: residents > 0 ? each(peopleFed, (p) => Math.min(1, p / residents)) : null,
    residentsShareUncapped: uncapped,
    surplus: residents > 0 && peopleFed.typical > residents,
    growingAreaNeededPerResidentM2,
    indoorFloorsForAllResidents,
    waterM3PerYear: sum((r) => r.waterM3PerYear),
    electricityKWhPerYear: sum((r) => r.electricityKWhPerYear),
    solar: roof.solar,
    netElectricityKWhPerYear: roof.solar.kwhPerYear - sum((r) => r.electricityKWhPerYear),
    cost,
    labourHoursPerYear: sum((r) => r.labourHoursPerYear),
    jobsFte: sum((r) => r.jobsFte),
    co2,
    structure,
    dominant,
    notes,
  };
}

// ---- Words ------------------------------------------------------------------------------------

/** 12345.6 → "12,346"; with digits: 1.25 → "1.3". Locale-free so server and browser agree. */
export function fmt(x: number, digits = 0): string {
  if (!Number.isFinite(x)) return "n/a";
  const s = Math.abs(x).toFixed(digits);
  const [i, d] = s.split(".");
  const body = i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (d ? `.${d}` : "");
  return (x < 0 && Number(s) !== 0 ? "-" : "") + body;
}

/** US$ with thousands or millions shortened: 1,250 → "US$1,250"; 2,400,000 → "US$2.4M". */
export function fmtUsd(x: number): string {
  if (!Number.isFinite(x)) return "n/a";
  const v = Math.abs(x), sign = x < 0 ? "-" : "";
  return `${sign}US$${v >= 1e6 ? `${fmt(v / 1e6, v >= 1e7 ? 1 : 2)}M` : v >= 1e4 ? `${fmt(v / 1e3, 0)}k` : fmt(v, 0)}`;
}

const isDevelopment = (r: FarmResult | DevelopmentResult): r is DevelopmentResult => "parts" in r;

/** Short plain sentences, built by code from the result. Every figure in them is in the result. */
export function explainFarm(r: FarmResult | DevelopmentResult): string[] {
  const out: string[] = [];
  const dev = isDevelopment(r);
  const where = dev ? "The building" : "This roof";
  if (r.growingAreaM2 <= 0 && r.solar.kwp <= 0) return [`${where} has no usable growing or solar area with these settings.`];

  if (r.growingAreaM2 > 0) {
    const sys = dev ? null : FARM_SYSTEMS[r.input.system];
    out.push(`${where} has about ${fmt(r.growingAreaM2)} m² of growing area${sys ? ` (${sys.label.toLowerCase()})` : dev ? ` across ${r.parts.filter((p) => p.farm.growingAreaM2 > 0).map((p) => p.label.toLowerCase()).join(", ")}` : ""} and could grow about ${fmt(r.kgPerYear.typical)} kg of vegetables a year (modelled; range ${fmt(r.kgPerYear.low)} to ${fmt(r.kgPerYear.high)}).`);
    out.push(`That equals the vegetables of about ${fmt(r.peopleFed.typical)} people at ${FARM_PARAMS.vegNeedGPerDay.value} g a day each (${fmt(r.needKgPerPersonYear)} kg a year, the WHO recommendation for fruit and vegetables).`);
    const residents = dev ? r.residents : r.input.residents;
    if (r.residentsShare && residents) {
      out.push(r.surplus
        ? `It would cover all the vegetables of the ${fmt(residents)} residents, with some to spare.`
        : `It would cover about ${fmt(r.residentsShare.typical * 100, r.residentsShare.typical < 0.1 ? 1 : 0)}% of the vegetables of the ${fmt(residents)} residents (range ${fmt(r.residentsShare.low * 100, r.residentsShare.low < 0.1 ? 1 : 0)}% to ${fmt(r.residentsShare.high * 100, r.residentsShare.high < 0.1 ? 1 : 0)}%).`);
    }
    out.push(`It would use about ${fmt(r.waterM3PerYear)} m³ of water and ${fmt(r.electricityKWhPerYear)} kWh of electricity a year, and about ${fmt(r.jobsFte, 1)} full-time job${Math.abs(r.jobsFte - 1) < 0.05 ? "" : "s"} of work.`);
  }
  if (r.solar.kwp > 0) out.push(`The solar part is about ${fmt(r.solar.kwp)} kWp and would generate about ${fmt(r.solar.kwhPerYear)} kWh a year${r.growingAreaM2 > 0 ? `, ${r.netElectricityKWhPerYear >= 0 ? "more" : "less"} than the farm uses` : ""}.`);

  out.push(r.cost.paybackYears != null
    ? `Build cost is about ${fmtUsd(r.cost.capexUsd)}; at the assumed prices it earns about ${fmtUsd(r.cost.netUsdPerYear.typical)} a year after running costs and pays back in about ${fmt(r.cost.paybackYears, 0)} years.`
    : `Build cost is about ${fmtUsd(r.cost.capexUsd)}; at the assumed prices it loses about ${fmtUsd(Math.abs(r.cost.netUsdPerYear.typical))} a year, so it does not pay back on sales alone.`);

  const t = (kg: number) => fmt(Math.abs(kg) / 1000, 1);
  if (r.growingAreaM2 > 0) {
    out.push(`Carbon: growing on site saves about ${t(r.co2.transportSavedKgPerYear)} tonnes of CO₂ a year in transport, which is small; the farm's electricity emits about ${t(r.co2.farmElectricityKgPerYear)} tonnes${r.solar.kwp > 0 ? `; the solar part avoids about ${t(r.co2.solarAvoidedKgPerYear)} tonnes` : ""}. Net: ${r.co2.netSavedKgPerYear >= 0 ? `about ${t(r.co2.netSavedKgPerYear)} tonnes avoided` : `about ${t(r.co2.netSavedKgPerYear)} tonnes added`} a year.`);
  } else out.push(`Carbon: the solar avoids about ${t(r.co2.solarAvoidedKgPerYear)} tonnes of CO₂ a year.`);
  if (r.growingAreaM2 > 0) out.push(`Structure: ${r.structure.note}`);
  return out;
}

// ---- The rooftop-farm change on the map -------------------------------------------------------
// A `rooftop_farm` change carries NO effects: the simulation never sees it. Its food, water, cost
// and carbon are computed here from the area of the shape that was drawn.

/** The farm on a drawn shape: its area is taken as the roof area. A point or a line has no area. */
export function farmForGeometry(geometry: ModifierGeometry, overrides: Partial<FarmInput> = {}): FarmResult {
  return simulateFarm({ roofAreaM2: measure(geometry).areaM2, usableShare: FARM_DEFAULTS.usableShare, system: FARM_DEFAULTS.system, cropMix: FARM_DEFAULTS.cropMix, solarShare: FARM_DEFAULTS.solarShare, ...overrides });
}

/** The farm figures of a rooftop-farm change, from its geometry. */
export const farmForModifier = (m: Pick<WorldModifier, "geometry">, overrides: Partial<FarmInput> = {}): FarmResult => farmForGeometry(m.geometry, overrides);
