// Ask a building: answer a question about ONE clicked building from a fixed list of facts.
// The model may only use these facts; it must say which fields it used, and every number in its
// answer is checked against them. Without a model, code answers from the same facts.

import { checkNumbers, clockOrCount, type NumberCheck } from "./numbers";
import { simulateFarm, FARM_DEFAULTS, FARM_SYSTEMS, CROP_MIXES, FARM_PARAMS } from "@/lib/food/farm";

export interface BuildingFact {
  field: string;
  label: string;
  value: number | string | boolean;
  unit?: string;
  /** measured | estimate | assumed */
  basis: "measured" | "estimate" | "assumed";
  source: string;
}

// Same screening constants as the building inspector (components/v2/SiteInspector.tsx).
const USABLE_ROOF = 0.6, KWP_PER_M2 = 0.17, YIELD = 1200, GRID_EF = 0.402;
/** The same constants, exported so the farm model (lib/food/farm.ts) can be checked against them. */
export const ROOF_SCREENING = { usableRoof: USABLE_ROOF, kwpPerM2: KWP_PER_M2, yieldKWhPerKwp: YIELD, gridKgCo2PerKWh: GRID_EF } as const;

/** Rooftop-farm facts: the default farm (open hydroponics, leafy greens) on the same usable roof share as the solar facts. */
function farmFacts(footprintM2: number): BuildingFact[] {
  const farm = simulateFarm({ roofAreaM2: footprintM2, usableShare: USABLE_ROOF, system: FARM_DEFAULTS.system, cropMix: FARM_DEFAULTS.cropMix, solarShare: 0 });
  const sys = FARM_SYSTEMS[FARM_DEFAULTS.system], mix = CROP_MIXES[FARM_DEFAULTS.cropMix], y = sys.yieldKgM2Year;
  const s = farm.structure;
  const how = `${sys.label.toLowerCase()}, ${mix.label.toLowerCase()}`;
  return [
    { field: "roof_farm_area_m2", label: "Rooftop farm growing area that fits (instead of the solar, not as well as)", value: Math.round(farm.growingAreaM2), unit: "m²", basis: "estimate", source: `${USABLE_ROOF * 100}% of roof usable, the same share as for solar` },
    { field: "roof_farm_kg_year", label: "Vegetables a rooftop farm could grow per year", value: Math.round(farm.kgPerYear.typical), unit: "kg", basis: "assumed", source: `${how}: ${y.value} kg per m² per year (assumed; replace with supplier data)` },
    { field: "roof_farm_kg_year_low", label: "Vegetables per year, low end of the range", value: Math.round(farm.kgPerYear.low), unit: "kg", basis: "assumed", source: `${y.low} kg per m² per year (assumed low)` },
    { field: "roof_farm_kg_year_high", label: "Vegetables per year, high end of the range", value: Math.round(farm.kgPerYear.high), unit: "kg", basis: "assumed", source: `${y.high} kg per m² per year (assumed high)` },
    { field: "roof_farm_people_fed", label: `People whose vegetables that rooftop farm would cover, at ${FARM_PARAMS.vegNeedGPerDay.value} g a day each`, value: Math.round(farm.peopleFed.typical), unit: "people", basis: "assumed", source: `${FARM_PARAMS.vegNeedGPerDay.value} g per person per day (WHO recommendation for fruit and vegetables), ${Math.round(farm.needKgPerPersonYear)} kg a year` },
    {
      field: "roof_farm_structural",
      label: "Can the roof carry a farm",
      value: `Not checked. On paper: ${s.status}. The farm weighs about ${Math.round(s.wetWeightKgM2)} kg per m² when wet, against an assumed typical roof allowance of ${Math.round(s.allowanceKgM2)} kg per m². A structural engineer must confirm for this building.`,
      basis: "assumed",
      source: "screening comparison of assumed figures, not a structural check",
    },
  ];
}

export interface BuildingInput {
  lng: number;
  lat: number;
  height: number;
  footprintM2: number;
  hdb?: boolean;
  areaName: string;
  bca?: { name?: string; type?: string; euiLatest?: number; euiYear?: string; certificate?: string } | null;
}

export function buildingFacts(b: BuildingInput): BuildingFact[] {
  const floors = Math.max(1, Math.round(b.hdb ? (b.height - 2) / 2.8 : b.height / 3.6));
  const kwp = b.footprintM2 * USABLE_ROOF * KWP_PER_M2;
  const kwh = kwp * YIELD;
  const f: BuildingFact[] = [
    { field: "area", label: "Planning area", value: b.areaName, basis: "measured", source: "URA Master Plan 2019" },
    { field: "height_m", label: "Height", value: Math.round(b.height), unit: "m", basis: b.hdb ? "measured" : "estimate", source: b.hdb ? "HDB storeys × 2.8 m" : "OpenStreetMap height or default" },
    { field: "floors", label: "Floors (estimated from height)", value: floors, basis: "estimate", source: "height ÷ storey height" },
    { field: "footprint_m2", label: "Footprint", value: Math.round(b.footprintM2), unit: "m²", basis: "measured", source: "OpenStreetMap footprint" },
    { field: "floor_area_m2", label: "Gross floor area (estimated)", value: Math.round(b.footprintM2 * floors), unit: "m²", basis: "estimate", source: "footprint × floors" },
    { field: "is_hdb", label: "Public housing (HDB) block", value: !!b.hdb, basis: "measured", source: "HDB property information" },
    { field: "roof_solar_kwp", label: "Rooftop solar that fits", value: Math.round(kwp), unit: "kWp", basis: "estimate", source: `${USABLE_ROOF * 100}% of roof usable, ${KWP_PER_M2} kWp per m²` },
    { field: "roof_solar_kwh_year", label: "Solar electricity per year", value: Math.round(kwh), unit: "kWh", basis: "estimate", source: `${YIELD} kWh per kWp per year (SERIS typical)` },
    { field: "roof_solar_co2_t_year", label: "CO₂ avoided by that solar per year", value: Math.round((kwh * GRID_EF) / 1000), unit: "t", basis: "estimate", source: `grid factor ${GRID_EF} kg/kWh (EMA 2024)` },
    ...farmFacts(b.footprintM2),
  ];
  if (b.bca?.name) f.push({ field: "bca_name", label: "Name in BCA's listing", value: b.bca.name, basis: "measured", source: "BCA building energy benchmarking" });
  if (b.bca?.type) f.push({ field: "bca_type", label: "Building type", value: b.bca.type, basis: "measured", source: "BCA" });
  if (b.bca?.euiLatest != null) f.push({ field: "eui_kwh_m2", label: `Energy use intensity${b.bca.euiYear ? ` (${b.bca.euiYear})` : ""}`, value: Math.round(b.bca.euiLatest), unit: "kWh/m²/yr", basis: "measured", source: "BCA measured EUI" });
  if (b.bca?.certificate) f.push({ field: "green_mark", label: "Green Mark certificate", value: b.bca.certificate, basis: "measured", source: "BCA Green Mark" });
  return f;
}

const show = (f: BuildingFact) => `${typeof f.value === "boolean" ? (f.value ? "yes" : "no") : typeof f.value === "number" ? f.value.toLocaleString("en-SG") : f.value}${f.unit ? ` ${f.unit}` : ""}`;

const TOPICS: [RegExp, string[]][] = [
  [/tall|height|high|storey|stories|floor|level/, ["height_m", "floors"]],
  [/solar|panel|pv|roof|sun/, ["roof_solar_kwp", "roof_solar_kwh_year", "roof_solar_co2_t_year"]],
  [/farm|food|vegetable|veg\b|grow|crop|garden|harvest|feed|hydroponic/, ["roof_farm_area_m2", "roof_farm_kg_year", "roof_farm_kg_year_low", "roof_farm_kg_year_high", "roof_farm_people_fed", "roof_farm_structural"]],
  [/carbon|co2|emission/, ["roof_solar_co2_t_year", "eui_kwh_m2"]],
  [/energy|eui|electric|efficien|consum/, ["eui_kwh_m2", "green_mark"]],
  [/green mark|certif|rating|complian/, ["green_mark", "eui_kwh_m2"]],
  [/big|size|area|footprint|large|gfa|space/, ["footprint_m2", "floor_area_m2"]],
  [/hdb|public housing|flat|who lives|residential|type|what is (this|it)|name|called/, ["bca_name", "bca_type", "is_hdb", "area"]],
  [/where|located|location/, ["area"]],
];

/** Code-written answer from the facts (used with no model, and when a model's answer fails its check). */
export function answerFromFacts(question: string, facts: BuildingFact[]): { answer: string; fieldsUsed: string[]; matched: boolean } {
  const q = question.toLowerCase();
  const by = new Map(facts.map((f) => [f.field, f]));
  const fields = [...new Set(TOPICS.filter(([re]) => re.test(q)).flatMap(([, f]) => f))].filter((f) => by.has(f));
  if (!fields.length) {
    return { answer: `I can only answer from what HELIOS holds on this building: ${facts.map((f) => f.label.toLowerCase()).join(", ")}. Ask about one of those.`, fieldsUsed: [], matched: false };
  }
  const lines = fields.map((id) => {
    const f = by.get(id)!;
    return `${f.label}: ${show(f)}${f.basis === "measured" ? "" : ` (${f.basis})`}`;
  });
  return { answer: `${lines.join(". ")}.`, fieldsUsed: fields, matched: true };
}

export function askBuildingPrompt(question: string, facts: BuildingFact[]): string {
  return `You answer a planner's question about one building using ONLY the facts below. Return ONLY JSON.

Facts (field: label = value [basis; source]):
${facts.map((f) => `- ${f.field}: ${f.label} = ${show(f)} [${f.basis}; ${f.source}]`).join("\n")}

Rules:
- Use only these facts. If they do not answer the question, say plainly what is not known and what is. Do not use outside knowledge about this building or address.
- Quote numbers exactly as given (you may round). Do not calculate new numbers.
- Say "estimated" for facts whose basis is estimate or assumed.
- Two sentences at most, plain language.
- fieldsUsed: the field ids you relied on.

Question: "${question.replace(/"/g, "'").slice(0, 300)}"

Return JSON: {"answer": string, "fieldsUsed": string[]}`;
}

export interface CheckedAnswer {
  answer: string;
  fieldsUsed: string[];
  source: "gemini" | "facts";
  check: { ok: boolean; problems: string[] };
}

/** The number check on an answer: every figure must be a fact's value or a number written inside a fact. */
export function checkAnswerNumbers(answer: string, facts: BuildingFact[]): NumberCheck {
  const nums = facts.filter((f) => typeof f.value === "number").map((f) => f.value as number);
  // Numbers inside fact text (e.g. an EUI year or a block number in a name) are also fine.
  const textNums = facts.flatMap((f) => `${f.value} ${f.label}`.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  return checkNumbers(answer, [...nums, ...textNums], clockOrCount);
}

/** Validate a model answer: known fields only, and every number traceable to a fact. */
export function checkBuildingAnswer(raw: any, facts: BuildingFact[]): CheckedAnswer | null {
  if (!raw || typeof raw.answer !== "string" || !raw.answer.trim()) return null;
  const known = new Set(facts.map((f) => f.field));
  const listed: string[] = Array.isArray(raw.fieldsUsed) ? raw.fieldsUsed.map(String) : [];
  const fieldsUsed = listed.filter((f) => known.has(f));
  const problems: string[] = [];
  if (listed.length !== fieldsUsed.length) problems.push(`It cited fields that do not exist: ${listed.filter((f) => !known.has(f)).join(", ")}`);
  const c = checkAnswerNumbers(raw.answer, facts);
  if (!c.ok) problems.push(`It stated numbers that are not in the facts: ${c.unsupported.join(", ")}`);
  return { answer: raw.answer.trim().slice(0, 600), fieldsUsed, source: "gemini", check: { ok: problems.length === 0, problems } };
}
