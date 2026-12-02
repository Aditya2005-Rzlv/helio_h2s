// HELIOS Food: decisions in households and tonnes. Pure code: no I/O beyond the bundled JSON.
//
// Two things:
//   1. People protected turned into households protected (people ÷ people per household).
//   2. A pre-positioning plan: for each district given, how many tonnes of grain to move into local
//      stores, how long that takes, what it costs, and whom it protects. Each row is one run of the
//      food engine (lib/food/engine.ts) with the single decision "pre-position grain".
//
// Household size. data/food/household_calibration.json holds one survey figure, for all of India:
// the mean household size from the National Family Health Survey (NFHS-5, 2019-21, India report,
// Table 2.14). It holds no figure per State or per district. So one national figure is applied to
// every district, and that step is labelled "assumed". If a later file carries a State figure, it
// is used and labelled "measured". If the file is unusable, the value in lib/food/params.ts is used.
// The engine itself still splits people into households with its own assumed size (params.ts).
//
// Unit costs are placeholders (DECISION_SPECS[...].costIsPlaceholder), so every cost here is "assumed".

import { DECISION_SPECS, decisionCapacity, simulateFood, type FoodShock } from "./engine";
import { householdParams, HOUSEHOLD_CALIBRATION, type HouseholdCalibrationArtefact } from "./householdCalibration";
import { FOOD_PARAMS } from "./params";
import type { Basis, FoodDistrict } from "./types";

export interface HouseholdSize {
  /** People per household. */
  value: number;
  basis: Basis;
  /** "state": the State's own survey figure. "national": one all-India figure. "assumed": the placeholder in params.ts. */
  scope: "state" | "national" | "assumed";
  /** Where the figure comes from, in words. */
  source: string;
  /** One sentence for the screen and the export. */
  label: string;
}

/** People per household for a State: its own survey figure if the calibration file has one, else the national one. */
export function householdSizeFor(state?: string | null, artefact: HouseholdCalibrationArtefact | null = HOUSEHOLD_CALIBRATION): HouseholdSize {
  const r = householdParams(state, { include: "all", artefact });
  const value = r.values.householdSize;
  const scope = r.origin.householdSize;
  const p = (artefact?.parameters ?? []).find((x) => x && x.id === "household.size");
  const ref = p?.sources?.[0];
  const survey = ref ? `${ref.title}, ${ref.table}` : "the household survey in the calibration file";
  if (scope === "state") return { value, basis: "measured", scope, source: survey, label: `${value} people per household in ${state} (measured: ${survey}).` };
  if (scope === "national")
    return { value, basis: "assumed", scope, source: survey, label: `${value} people per household, assumed for every district: the all-India average from ${survey}. No State or district figure is in the data.` };
  return { value, basis: "assumed", scope: "assumed", source: "lib/food/params.ts", label: `${value} people per household, assumed (a placeholder; no survey figure could be read).` };
}

/** People ÷ people per household, as a whole number of households. Zero for anything unusable. */
export function householdsProtected(people: number, size: number): number {
  if (!Number.isFinite(people) || !Number.isFinite(size) || people <= 0 || size <= 0) return 0;
  return Math.round(people / size);
}

export interface PrepositionRow {
  lgd: number;
  district: string;
  state: string;
  /** Tonnes to move into local stores, after the storage limit. */
  tonnes: number;
  /** Weeks needed before the grain is in place. */
  leadWeeks: number;
  costInr: number;
  peopleProtected: number;
  householdsProtected: number;
  /** People per household used for this row, and what it rests on. */
  householdSize: number;
  /** Which figures in the row are assumed, in words. */
  assumed: string;
  /** Why a row is empty, or how the grain is released. */
  note: string;
}

export interface PrepositionPlan {
  rows: PrepositionRow[];
  totals: { districts: number; tonnes: number; costInr: number; peopleProtected: number; householdsProtected: number };
  /** Share of each district's storage limit that is filled (0 to 1). */
  shareOfLimit: number;
  household: HouseholdSize[];
  /** What every figure rests on, for the screen. */
  notes: string[];
}

const SPEC = DECISION_SPECS.preposition_grain;
const P = FOOD_PARAMS.decisions;

/**
 * One row per district. `districts` are passed as the caller wants them modelled (for example with
 * the poor-harvest end as the case to plan for). `shareOfLimit` is the share of each district's
 * local storage limit to fill, 0 to 1.
 */
export function prepositionPlan(districts: FoodDistrict[], shock: FoodShock, shareOfLimit: number, artefact: HouseholdCalibrationArtefact | null = HOUSEHOLD_CALIBRATION): PrepositionPlan {
  const share = Number.isFinite(shareOfLimit) ? Math.min(1, Math.max(0, shareOfLimit)) : 0;
  const sizes = new Map<string, HouseholdSize>();
  const rows = [...districts].sort((a, b) => a.state.localeCompare(b.state) || a.name.localeCompare(b.name)).map((d): PrepositionRow => {
    const size = sizes.get(d.state) ?? householdSizeFor(d.state, artefact);
    sizes.set(d.state, size);
    const base = { lgd: d.lgd, district: d.name, state: d.state, leadWeeks: SPEC.leadWeeks, householdSize: size.value };
    const empty = (note: string): PrepositionRow => ({ ...base, tonnes: 0, costInr: 0, peopleProtected: 0, householdsProtected: 0, assumed: "lead weeks", note });
    if (!(d.pop > 0)) return empty("No population figure for this district, so nothing can be planned.");
    const tonnes = Math.round(decisionCapacity(d, "preposition_grain") * share);
    if (!(tonnes > 0)) return empty("No tonnes asked for.");
    let r;
    try {
      r = simulateFood(d, shock, [{ kind: "preposition_grain", tonnes }]);
    } catch {
      return empty("The food model could not be run for this district.");
    }
    const out = r.decisions[0];
    const noForecast = !d.shock[shock.scenario];
    return {
      ...base,
      tonnes: Math.round(out.applied),
      leadWeeks: out.leadWeeks,
      costInr: Math.round(out.costInr),
      peopleProtected: r.peopleProtected,
      householdsProtected: householdsProtected(r.peopleProtected, size.value),
      assumed: [
        "tonnes (a chosen share of an assumed storage limit)",
        "lead weeks",
        "cost (placeholder unit cost)",
        "people protected (modelled on assumed household behaviour)",
        size.basis === "assumed" ? `households (${size.value} people per household, ${size.scope === "national" ? "all-India average applied to this district" : "placeholder"})` : "",
      ].filter(Boolean).join("; "),
      note: [noForecast ? "Too little crop history to model this district: no yield change was used." : "", r.peopleCuttingMealsNoDecisions === 0 ? "The model expects nobody here to be cutting meals in this case, so the grain protects nobody." : "", out.note].filter(Boolean).join(" "),
    };
  });
  const sum = (f: (r: PrepositionRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  const household = [...new Map([...sizes.values()].map((s) => [s.label, s])).values()];
  return {
    rows,
    totals: { districts: rows.length, tonnes: sum((r) => r.tonnes), costInr: sum((r) => r.costInr), peopleProtected: sum((r) => r.peopleProtected), householdsProtected: sum((r) => r.householdsProtected) },
    shareOfLimit: share,
    household,
    notes: [
      `Tonnes: ${Math.round(share * 100)}% of each district's local storage limit. The limit is assumed to be ${P.preposition.maxShareOfAnnualNeed.value * 100}% of the district's yearly grain need.`,
      `Lead time: ${SPEC.leadWeeks} weeks, assumed.`,
      `Cost: ₹${SPEC.unitCostInr.toLocaleString("en-IN")} per tonne (grain plus handling). This is a placeholder, assumed, not a quoted price.`,
      "People protected: modelled by the food engine for each district on its own. Household behaviour in the engine is assumed.",
      ...household.map((h) => `Households: people protected ÷ ${h.label}`),
    ],
  };
}

export const PREPOSITION_CSV_HEADER = ["District", "State", "Tonnes to pre-position", "Lead weeks", "Cost (INR, assumed placeholder unit cost)", "People protected (modelled)", "Households protected", "People per household used", "Which figures are assumed", "Notes"];

/** A cell that starts like a formula is given a leading quote mark so a spreadsheet shows it as text. */
function cell(v: string | number): string {
  let s = String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The plan as CSV text: a header line, then one line per district. Lines end with CRLF. */
export function prepositionCsv(plan: PrepositionPlan): string {
  const lines = [PREPOSITION_CSV_HEADER, ...plan.rows.map((r) => [r.district, r.state, r.tonnes, r.leadWeeks, r.costInr, r.peopleProtected, r.householdsProtected, r.householdSize, r.assumed, r.note])];
  return lines.map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
}
