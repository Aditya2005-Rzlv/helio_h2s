// HELIOS Food — the decision engine. Pure code: no I/O, no randomness, no clock, no model.
//
// What it does: takes one district (measured statistics + the modelled yield shock from the
// pipeline), a set of shocks and a set of planner decisions, and returns MODELLED household
// reactions: how many people switch staples, lean on rations, borrow, cut meals or migrate, month
// by month after harvest; how many are protected by the decisions; and what that costs per person.
//
// What it is not: a prediction of hunger. A district is not a closed economy; a local shortfall is
// grain to be covered by trade, rations or stock. Every behavioural number comes from
// lib/food/params.ts, where each is declared as an assumption to be replaced with local data.
//
// How a household group is modelled, per month m after harvest:
//   stress  = season[m] × ( stapleShare × (bought × priceRise + ownGrainLost) + incomeFall × yieldLoss )
//   relief  = free grain (extra rations, pre-positioned grain) + cash + public-works wages,
//             each as a share of the group's food budget
//   Households in a group are spread evenly between (1 − spread) and (1 + spread) × stress.
//   A household is on rung k of the coping ladder when  its stress − cushion − relief  ≥ threshold k.
//   During a supply cut, the cut-off share loses reach to shops and rations: it gets an extra
//   shortfall and loses the extra ration allocation; pre-positioned grain and mobile shops undo this.
//   Community kitchens then feed people who would otherwise cut meals or migrate.

import type { Basis, FoodDistrict, FoodScenario, Range } from "./types";
import { SCENARIO_LABEL } from "./types";
import { FOOD_PARAMS as P, FOOD_STANDARDS, GROUP_IDS, GROUP_LABEL, RUNGS, RUNG_LABEL } from "./params";
import type { GroupId, Rung } from "./params";

export type { GroupId, Rung } from "./params";
export { GROUP_IDS, GROUP_LABEL, RUNGS, RUNG_LABEL } from "./params";

export const ENGINE_VERSION = "food-engine-2026-11-17";

// ---- Small helpers -----------------------------------------------------------------------------

const PCT = 100;
const KG_PER_T = 1000;
const MONTHS = P.calendar.monthsPerYear.value;
const WPM = P.calendar.weeksPerMonth.value;
const NEED_T = FOOD_STANDARDS.grainNeedTPerPersonYear.value;
const NEED_KG_MONTH = (NEED_T * KG_PER_T) / MONTHS;
const SEASON: readonly number[] = P.calendar.seasonalStress.value;
const LADDER: Exclude<Rung, "none">[] = ["cheaper_staples", "rations", "borrow_sell", "cut_meals", "migrate"];

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
/** A finite number ≥ 0, else 0. */
const pos = (x: unknown): number => (isNum(x) && x > 0 ? x : 0);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const share = (x: unknown): number => clamp(pos(x), 0, 1);
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const people = (x: number) => Math.max(0, Math.round(x));
const fmt = (x: number) => Math.round(x).toLocaleString("en-IN");
const fmt1 = (x: number) => (Math.round(x * 10) / 10).toString();
const zeroRungs = (): Record<Rung, number> => ({ none: 0, cheaper_staples: 0, rations: 0, borrow_sell: 0, cut_meals: 0, migrate: 0 });
const monthsArray = <T,>(f: (m: number) => T): T[] => Array.from({ length: MONTHS }, (_, i) => f(i + 1));

// ---- 1. Food balance ---------------------------------------------------------------------------

export interface FoodBalance {
  scenario: FoodScenario;
  basis: "modelled";
  /** Annual grain need (measured population × the standard need). */
  needT: number;
  /** Latest measured edible production; null when the district has none. */
  prodT: number | null;
  /** Latest measured ration offtake; null when the district has none. */
  rationT: number | null;
  /** Modelled yield change (%) for this scenario; null when the district could not be modelled. */
  yieldChangePct: Range | null;
  /** Expected harvest = prodT × (1 + yield change). Keys follow the yield range: p10 is the poor-harvest end. */
  harvestT: Range | null;
  /** Need not met by the local harvest: to be covered by trade, rations or stock. p10 = poor-harvest end (largest). */
  localShortfallT: Range | null;
  /** The same, after the district's usual ration supply. */
  shortfallAfterRationsT: Range | null;
  /** Local shortfall expressed as people-years of grain (tonnes ÷ 0.18). */
  shortfallPeopleYears: Range | null;
  /** Months of the district's need that the local harvest would cover. */
  monthsCovered: Range | null;
  /** Fields the district does not have, in plain words. */
  missing: string[];
  /** One plain sentence built from the numbers. */
  summary: string;
}

const mapRange = (r: Range, f: (x: number) => number): Range => ({ p10: f(r.p10), p50: f(r.p50), p90: f(r.p90) });

function scenarioShock(d: FoodDistrict, scenario: FoodScenario): Range | null {
  const r = d?.shock?.[scenario];
  if (!r || !isNum(r.p10) || !isNum(r.p50) || !isNum(r.p90)) return null;
  // Order defensively so p10 is always the poor-harvest end.
  const s = [r.p10, r.p50, r.p90].sort((a, b) => a - b);
  return { p10: s[0], p50: s[1], p90: s[2] };
}

export function foodBalance(district: FoodDistrict, scenario: FoodScenario): FoodBalance {
  const missing: string[] = [];
  const needT = isNum(district.needT) && district.needT > 0 ? district.needT : pos(district.pop) * NEED_T;
  const prodT = isNum(district.prodT) && district.prodT >= 0 ? district.prodT : null;
  const rationT = isNum(district.pdsT) && district.pdsT >= 0 ? district.pdsT : null;
  const yieldChangePct = scenarioShock(district, scenario);
  if (prodT == null) missing.push("No production figure for this district, so the harvest and the local shortfall cannot be worked out.");
  if (yieldChangePct == null) missing.push(`No modelled yield change for "${SCENARIO_LABEL[scenario]}" (too little crop history), so the harvest is shown at its latest measured level only.`);
  if (rationT == null) missing.push("No ration offtake figure for this district.");

  let harvestT: Range | null = null, localShortfallT: Range | null = null, shortfallAfterRationsT: Range | null = null;
  let shortfallPeopleYears: Range | null = null, monthsCovered: Range | null = null;
  if (prodT != null) {
    const change = yieldChangePct ?? { p10: 0, p50: 0, p90: 0 };
    harvestT = mapRange(change, (c) => Math.max(0, prodT * (1 + c / PCT)));
    localShortfallT = mapRange(harvestT, (h) => Math.max(0, needT - h));
    shortfallAfterRationsT = mapRange(harvestT, (h) => Math.max(0, needT - h - (rationT ?? 0)));
    shortfallPeopleYears = mapRange(localShortfallT, (t) => t / NEED_T);
    monthsCovered = mapRange(harvestT, (h) => (needT > 0 ? (MONTHS * h) / needT : 0));
  }

  let summary: string;
  if (harvestT == null || localShortfallT == null || monthsCovered == null || shortfallPeopleYears == null) {
    summary = `${district.name} needs about ${fmt(needT)} tonnes of grain a year. There is no production figure, so the local balance cannot be worked out.`;
  } else if (localShortfallT.p50 <= 0) {
    summary = `Modelled: in a ${SCENARIO_LABEL[scenario]} season the local harvest covers ${district.name}'s grain need (about ${fmt1(monthsCovered.p50)} months' worth). The surplus is available for trade.`;
  } else {
    summary = `Modelled: in a ${SCENARIO_LABEL[scenario]} season the local harvest covers about ${fmt1(monthsCovered.p50)} months of ${district.name}'s grain need. The local shortfall of about ${fmt(localShortfallT.p50)} tonnes (grain for ${fmt(shortfallPeopleYears.p50)} people for a year) is to be covered by trade, rations or stock.`;
  }
  return { scenario, basis: "modelled", needT, prodT, rationT, yieldChangePct, harvestT, localShortfallT, shortfallAfterRationsT, shortfallPeopleYears, monthsCovered, missing, summary };
}

// ---- 2. Household groups -----------------------------------------------------------------------

export interface GroupProfile {
  id: GroupId;
  label: string;
  people: number;
  households: number;
  shareOfPopulation: number;
  /** "measured" only when every split behind this share came from the district's own statistics. */
  shareBasis: Basis;
  /** Share of its grain need the group grows itself in a normal year (assumed). */
  ownFoodShare: number;
  /** Fall in the food budget per unit fall in yield (assumed). */
  incomeFallPerYieldFall: number;
  /** Share of the group that draws rations (assumed). */
  rationUptake: number;
  /** Share of the food budget spent on grain (assumed). */
  stapleShareOfFoodBudget: number;
  /** Shortfall absorbed before the household changes how it eats, as a share of the food budget (assumed). */
  cushion: number;
  /** Placeholder monthly food budget per household in INR (assumed). */
  monthlyFoodBudgetInr: number;
  /** Percent fall in grain bought per 1% price rise (published, by income class; the class of each group is assumed). */
  priceResponse: number;
  /** Percent change in grain eaten per 1% change in spending power (same source). */
  incomeElasticity: number;
}

export function householdGroups(district: FoodDistrict): { groups: GroupProfile[]; notes: string[] } {
  const notes: string[] = [];
  const pop = pos(district.pop);
  const ruralMeasured = isNum(district.rural);
  const smallMeasured = isNum(district.smallMarginal);
  const rural = ruralMeasured ? share(district.rural) : P.population.ruralShareFallback.value;
  const small = smallMeasured ? share(district.smallMarginal) : P.population.smallMarginalFallback.value;
  if (!ruralMeasured) notes.push(`No measured rural share: assumed ${Math.round(rural * PCT)}% of people are rural.`);
  if (!smallMeasured) notes.push(`No measured small/marginal farm share: assumed ${Math.round(small * PCT)}% of farm households are small or marginal.`);
  const farm = P.population.farmShareOfRural.value, urbanPoor = P.population.urbanPoorShare.value;
  notes.push(`Assumed splits: ${Math.round(farm * PCT)}% of rural people are in farm households, ${Math.round(urbanPoor * PCT)}% of urban people are poor. Group behaviour (own food, income, ration use, cushion) is assumed throughout.`);
  const shares: Record<GroupId, number> = {
    small_farm: rural * farm * small,
    large_farm: rural * farm * (1 - small),
    rural_labour: rural * (1 - farm),
    urban_poor: (1 - rural) * urbanPoor,
    urban_other: (1 - rural) * (1 - urbanPoor),
  };
  const size = P.household.size.value;
  const groups = GROUP_IDS.map((id): GroupProfile => ({
    id,
    label: GROUP_LABEL[id],
    people: pop * shares[id],
    households: (pop * shares[id]) / size,
    shareOfPopulation: shares[id],
    // Every group share uses at least one assumed split (farm share or urban-poor share).
    shareBasis: "assumed",
    ownFoodShare: P.groups.ownFoodShare.value[id],
    incomeFallPerYieldFall: P.groups.incomeFallPerYieldFall.value[id],
    rationUptake: P.groups.rationUptake.value[id],
    stapleShareOfFoodBudget: P.groups.stapleShareOfFoodBudget.value[id],
    cushion: P.groups.cushion.value[id],
    monthlyFoodBudgetInr: P.groups.monthlyFoodBudgetInr.value[id],
    priceResponse: P.groups.priceResponse.value[id],
    incomeElasticity: P.groups.incomeElasticity.value[id],
  }));
  return { groups, notes };
}

// ---- 3. Shocks ---------------------------------------------------------------------------------

export interface FoodShock {
  /** Climate scenario: drives the modelled yield shock. */
  scenario: FoodScenario;
  /** Market grain price rise in percent. Omit (or null) to derive it from the yield loss through the assumed pass-through. */
  priceRisePct?: number | null;
  /** Floods and the like: a share (0–1) of ration shops and markets unreachable for some weeks. */
  supplyCut?: { share: number; weeks: number; /** Month after harvest (1–12) when the cut starts. */ startMonth?: number } | null;
  /** Heat on the winter wheat crop: extra yield loss (percent) on the rabi share (0–1) of the district's grain. The data has no rabi share, so without one this is skipped and a note says so. */
  heat?: { extraLossPct: number; rabiShare?: number | null } | null;
}

// ---- 5. Decisions ------------------------------------------------------------------------------

export type DecisionKind = "preposition_grain" | "extra_ration" | "mobile_shops" | "community_kitchens" | "cash_transfer" | "public_works" | "seed_switch";
export const DECISION_KINDS: DecisionKind[] = ["preposition_grain", "extra_ration", "mobile_shops", "community_kitchens", "cash_transfer", "public_works", "seed_switch"];

/**
 * A decision the planner can test. `startMonth` (1–12, months after harvest) is optional everywhere:
 * left out, the engine times the decision to end with the worst month of the no-decision case,
 * and never earlier than the lead time allows.
 */
export type FoodDecision =
  | { kind: "preposition_grain"; tonnes: number }
  | { kind: "extra_ration"; kgPerPersonMonth: number; months: number; startMonth?: number }
  | { kind: "mobile_shops"; count: number }
  | { kind: "community_kitchens"; mealsPerDay: number; weeks: number; startMonth?: number }
  | { kind: "cash_transfer"; inrPerHousehold: number; groups: GroupId[]; startMonth?: number }
  | { kind: "public_works"; personDays: number; startMonth?: number }
  | { kind: "seed_switch"; shareOfRainfed: number; weeksBeforeSowing: number };

export interface DecisionSpec {
  kind: DecisionKind;
  label: string;
  /** What the main amount is, and its unit. */
  amountField: string;
  amountUnit: string;
  /** Unit cost in INR. An assumed placeholder, not a quoted price. */
  unitCostInr: number;
  unitCostUnit: string;
  costBasis: "assumed";
  costIsPlaceholder: true;
  leadWeeks: number;
  /** The capacity rule in words; decisionCapacity() gives the number for a district. */
  capacityRule: string;
  mechanism: string;
}

const D = P.decisions;

export const DECISION_SPECS: Record<DecisionKind, DecisionSpec> = {
  preposition_grain: {
    kind: "preposition_grain", label: "Pre-position grain", amountField: "tonnes", amountUnit: "tonnes",
    unitCostInr: D.grainCostInrPerTonne.value + D.preposition.handlingInrPerTonne.value, unitCostUnit: "INR per tonne (grain + handling)",
    costBasis: "assumed", costIsPlaceholder: true, leadWeeks: D.preposition.leadWeeks.value,
    capacityRule: `Up to ${D.preposition.maxShareOfAnnualNeed.value * PCT}% of the district's annual grain need (local storage).`,
    mechanism: "Grain is moved into local stores before the lean season and handed out through the ration system in the lean months and during any supply cut. Because it is already local, a supply cut does not block it.",
  },
  extra_ration: {
    kind: "extra_ration", label: "Extra ration allocation", amountField: "kgPerPersonMonth", amountUnit: "kg per ration user per month, for N months",
    unitCostInr: D.grainCostInrPerTonne.value + D.extraRation.distributionInrPerTonne.value, unitCostUnit: "INR per tonne (grain + distribution)",
    costBasis: "assumed", costIsPlaceholder: true, leadWeeks: D.extraRation.leadWeeks.value,
    capacityRule: `Up to ${D.extraRation.maxKgPerPersonMonth.value} kg per ration user per month, for up to ${D.extraRation.maxMonths.value} months.`,
    mechanism: "Free grain on top of the usual ration lowers what ration-using households must buy. It moves through ration shops, so households cut off by a supply cut do not receive it.",
  },
  mobile_shops: {
    kind: "mobile_shops", label: "Mobile ration shops", amountField: "count", amountUnit: "shops",
    unitCostInr: D.mobileShops.costInrPerShop.value, unitCostUnit: "INR per shop for the deployment",
    costBasis: "assumed", costIsPlaceholder: true, leadWeeks: D.mobileShops.leadWeeks.value,
    capacityRule: `Up to ${D.mobileShops.maxPer100kPeople.value} shops per 100,000 people.`,
    mechanism: `Each mobile shop restores reach to rations and food for about ${D.mobileShops.peoplePerShop.value} people who are cut off. It does nothing when there is no supply cut.`,
  },
  community_kitchens: {
    kind: "community_kitchens", label: "Community kitchens", amountField: "mealsPerDay", amountUnit: "meals per day, for N weeks",
    unitCostInr: D.kitchens.costInrPerMeal.value, unitCostUnit: "INR per meal",
    costBasis: "assumed", costIsPlaceholder: true, leadWeeks: D.kitchens.leadWeeks.value,
    capacityRule: `Enough meals for up to ${D.kitchens.maxShareOfPeopleServed.value * PCT}% of the district's people.`,
    mechanism: `Cooked meals (${D.kitchens.mealsPerPersonDay.value} per person per day) go to people who would otherwise cut meals or leave to find work. Kitchens are assumed to be sited inside settlements, so a supply cut does not block them.`,
  },
  cash_transfer: {
    kind: "cash_transfer", label: "Cash transfer", amountField: "inrPerHousehold", amountUnit: "INR per household, to chosen groups",
    unitCostInr: 1 + D.cash.overheadShare.value, unitCostUnit: "INR per INR transferred (transfer + delivery)",
    costBasis: "assumed", costIsPlaceholder: true, leadWeeks: D.cash.leadWeeks.value,
    capacityRule: `Up to INR ${D.cash.maxInrPerHousehold.value} per household.`,
    mechanism: `A one-off payment to every household in the chosen groups. ${D.cash.shareSpentOnFood.value * PCT}% is assumed to go on food, spread over ${D.cash.spendMonths.value} months.`,
  },
  public_works: {
    kind: "public_works", label: "Public-works days", amountField: "personDays", amountUnit: "person-days",
    unitCostInr: D.publicWorks.wageInrPerDay.value * (1 + D.publicWorks.overheadShare.value), unitCostUnit: "INR per person-day (wage + materials and administration)",
    costBasis: "assumed", costIsPlaceholder: true, leadWeeks: D.publicWorks.leadWeeks.value,
    capacityRule: `Up to ${D.publicWorks.maxDaysPerHousehold.value} days per rural labour or small-farm household.`,
    mechanism: `Paid work restores income for rural labour and small-farm households. Days are shared per household and worked over ${D.publicWorks.workMonths.value} months.`,
  },
  seed_switch: {
    kind: "seed_switch", label: "Seed switch to millets / drought-tolerant varieties", amountField: "shareOfRainfed", amountUnit: "share of rain-fed area (0–1)",
    unitCostInr: D.seedSwitch.costInrPerHa.value, unitCostUnit: "INR per hectare switched",
    costBasis: "assumed", costIsPlaceholder: true, leadWeeks: D.seedSwitch.leadWeeks.value,
    capacityRule: `Up to ${D.seedSwitch.maxShareOfRainfed.value * PCT}% of rain-fed area in one season.`,
    mechanism: `Reduces the yield loss itself: ${D.seedSwitch.lossAvoidedShare.value * PCT}% of the loss is assumed avoided on switched area. Works only if decided at least ${D.seedSwitch.leadWeeks.value} weeks before sowing.`,
  },
};

/** The largest amount of a decision this district can absorb (same unit as the decision's main amount). */
export function decisionCapacity(district: FoodDistrict, kind: DecisionKind): number {
  const pop = pos(district.pop);
  const { groups } = householdGroups(district);
  switch (kind) {
    case "preposition_grain": return pop * NEED_T * D.preposition.maxShareOfAnnualNeed.value;
    case "extra_ration": return D.extraRation.maxKgPerPersonMonth.value;
    case "mobile_shops": return Math.floor((pop / 100000) * D.mobileShops.maxPer100kPeople.value);
    case "community_kitchens": return pop * D.kitchens.maxShareOfPeopleServed.value * D.kitchens.mealsPerPersonDay.value;
    case "cash_transfer": return D.cash.maxInrPerHousehold.value;
    case "public_works": return sum(groups.filter((g) => D.publicWorks.eligibleGroups.value.includes(g.id)).map((g) => g.households)) * D.publicWorks.maxDaysPerHousehold.value;
    case "seed_switch": return D.seedSwitch.maxShareOfRainfed.value;
  }
}

export interface DecisionOutcome {
  kind: DecisionKind;
  label: string;
  /** The main amount as asked, and as applied after the capacity limit. */
  requested: number;
  applied: number;
  unit: string;
  costInr: number;
  leadWeeks: number;
  /** First and last month after harvest in which the decision acts; null when it never acts. */
  firstMonth: number | null;
  lastMonth: number | null;
  /** False when the decision had no way to act (too late, nothing to act on, zero amount). */
  active: boolean;
  /** Plain words on limits hit, timing, or why it did nothing. */
  note: string;
}

// ---- Result types ------------------------------------------------------------------------------

export interface GroupResult extends GroupProfile {
  /** Modelled share of the food budget under stress in worstMonth, before cushion and relief (group mean). */
  stressAtPeak: number;
  /** People on each rung in worstMonth, with the decisions in place. */
  atPeak: Record<Rung, number>;
  /** People cutting meals or migrating: with the decisions (in worstMonth) and without (in peakMonth). */
  cuttingMeals: number;
  cuttingMealsNoDecisions: number;
  /** cuttingMealsNoDecisions − cuttingMeals, floored at zero. */
  protected: number;
  /** Sum over the twelve months of people cutting meals or migrating. */
  personMonthsCuttingMeals: number;
  /** Grain the group goes without over the year, as a percent of its need: with the decisions and without. */
  grainEatenFallPct: number;
  grainEatenFallNoDecisionsPct: number;
}

export interface MonthResult {
  /** Months after harvest, 1–12. */
  month: number;
  seasonalStress: number;
  /** Share of people cut off from shops and rations this month, after mobile shops. */
  cutOffShare: number;
  byRung: Record<Rung, number>;
  /** People cutting meals or migrating, with and without the decisions. */
  cuttingMeals: number;
  cuttingMealsNoDecisions: number;
  childrenAtRisk: number;
  servedByKitchens: number;
}

export interface LedgerLine {
  label: string;
  inT: number;
  usedT: number;
  leftT: number;
  /** Where the tonnes that were not used went. */
  leftMeans: string;
}

export interface GrainLedger {
  lines: LedgerLine[];
  inT: number;
  usedT: number;
  leftT: number;
}

export interface FoodResult {
  basis: "modelled";
  engineVersion: string;
  district: { lgd: number; name: string; state: string; pop: number };
  shock: {
    scenario: FoodScenario;
    scenarioLabel: string;
    /** Yield change (%) used, after the heat hit and any seed switch. p10 = poor-harvest end. Zero when the district has no modelled shock. */
    yieldChangePct: Range;
    /** Yield change before the seed switch. */
    yieldChangeNoDecisionsPct: Range;
    priceRisePct: number;
    priceRiseSource: "override" | "derived";
    supplyCut: { share: number; weeks: number; startMonth: number } | null;
    heatApplied: boolean;
  };
  balance: FoodBalance;
  /** Worst month after harvest in the no-decision case (most people cutting meals). Decisions without a start month are timed to it. */
  peakMonth: number;
  /** Worst month after harvest once the decisions are in place. */
  worstMonth: number;
  /** People cutting meals or migrating in the worst month with the decisions in place (central yield case). */
  peopleCuttingMeals: number;
  /** The same under the good-harvest (p90) and poor-harvest (p10) ends of the yield range. */
  peopleCuttingMealsLow: number;
  peopleCuttingMealsHigh: number;
  /** The same shock with no decisions, in its own worst month (peakMonth). */
  peopleCuttingMealsNoDecisions: number;
  /** People affected (no decisions) minus people still cutting meals. Never negative, never more than affected. */
  peopleProtected: number;
  peopleProtectedLow: number;
  peopleProtectedHigh: number;
  personMonthsCuttingMeals: number;
  personMonthsProtected: number;
  /** Under-fives in households cutting meals or migrating in the worst month. */
  childrenInAffectedHouseholds: number;
  /** Of those, the number counted at risk (assumed base share plus the district's underweight rate). */
  childrenAtRisk: number;
  childrenAtRiskNoDecisions: number;
  childrenProtected: number;
  totalCostInr: number;
  /** Null when nobody is protected. Unit costs are assumed placeholders. */
  costPerPersonProtectedInr: number | null;
  /** Grain households go without over the year because they buy less at the higher price and have less to spend (tonnes): with the decisions and without. */
  grainNotEatenT: number;
  grainNotEatenNoDecisionsT: number;
  groups: GroupResult[];
  months: MonthResult[];
  decisions: DecisionOutcome[];
  /** Grain accounting for the central case: tonnes in = tonnes used + tonnes left. */
  ledger: GrainLedger;
  /** Inputs that were missing or assumed, and decisions that were limited. */
  notes: string[];
}

// ---- Internal: plan (decisions resolved against capacity and timing) -----------------------------

interface Plan {
  prepoT: number;
  prepoMonths: boolean[];
  extraKg: number[]; // kg per ration user in each month
  shops: number;
  shopsActive: boolean[];
  kitchenPeople: number[]; // people a day the kitchens can feed, month average
  cash: Record<GroupId, number[]>; // relief as share of food budget
  works: Record<GroupId, number[]>;
  seedMitigation: number; // share of the yield loss avoided
  outcomes: DecisionOutcome[];
  costInr: number;
}

/** Share of month m (1-based) inside the window [start, end], both in months after harvest. */
const cover = (m: number, start: number, end: number) => clamp(Math.min(end, m) - Math.max(start, m - 1), 0, 1);

/**
 * When a decision that lasts `length` months acts. With a start month it runs from there. Without
 * one it ends with the worst month and grows backwards; if the lead time stops it, it runs later.
 * Built so that a longer window always contains a shorter one.
 */
function windowFor(length: number, leadWeeks: number, peakMonth: number, startMonth?: number): { start: number; end: number } {
  const earliest = Math.min(MONTHS, Math.floor(leadWeeks / WPM));
  const start = isNum(startMonth) ? Math.max(earliest, clamp(Math.round(startMonth), 1, MONTHS) - 1) : Math.max(earliest, peakMonth - length);
  return { start, end: Math.min(MONTHS, start + length) };
}

const firstLast = (active: boolean[]): { firstMonth: number | null; lastMonth: number | null } => {
  const first = active.indexOf(true), last = active.lastIndexOf(true);
  return first < 0 ? { firstMonth: null, lastMonth: null } : { firstMonth: first + 1, lastMonth: last + 1 };
};

function cutCover(shock: FoodShock): { share: number; weeks: number; startMonth: number; byMonth: number[] } | null {
  const c = shock.supplyCut;
  if (!c || share(c.share) <= 0 || pos(c.weeks) <= 0) return null;
  const startMonth = isNum(c.startMonth) ? clamp(Math.round(c.startMonth), 1, MONTHS) : P.shocks.supplyCutDefaultStartMonth.value;
  const start = startMonth - 1, end = Math.min(MONTHS, start + pos(c.weeks) / WPM);
  return { share: share(c.share), weeks: pos(c.weeks), startMonth, byMonth: monthsArray((m) => cover(m, start, end)) };
}

function emptyPlan(): Plan {
  const zero = () => monthsArray(() => 0);
  const perGroup = () => Object.fromEntries(GROUP_IDS.map((g) => [g, zero()])) as Record<GroupId, number[]>;
  return { prepoT: 0, prepoMonths: monthsArray(() => false), extraKg: zero(), shops: 0, shopsActive: monthsArray(() => false), kitchenPeople: zero(), cash: perGroup(), works: perGroup(), seedMitigation: 0, outcomes: [], costInr: 0 };
}

function resolvePlan(d: FoodDistrict, groups: GroupProfile[], shock: FoodShock, decisions: FoodDecision[], peakMonth: number, notes: string[]): Plan {
  const plan = emptyPlan();
  const cut = cutCover(shock);
  const beneficiaries = sum(groups.map((g) => g.people * g.rationUptake));
  const seen = new Set<DecisionKind>();

  for (const dec of decisions ?? []) {
    if (!dec || !DECISION_KINDS.includes(dec.kind)) {
      notes.push("A decision of an unknown kind was ignored.");
      continue;
    }
    const spec = DECISION_SPECS[dec.kind];
    if (seen.has(dec.kind)) {
      notes.push(`More than one "${spec.label}" was given; only the first is used.`);
      continue;
    }
    seen.add(dec.kind);
    const cap = decisionCapacity(d, dec.kind);
    const out: DecisionOutcome = { kind: dec.kind, label: spec.label, requested: 0, applied: 0, unit: spec.amountUnit, costInr: 0, leadWeeks: spec.leadWeeks, firstMonth: null, lastMonth: null, active: false, note: "" };
    const limit = (asked: number): number => {
      out.requested = pos(asked);
      out.applied = Math.min(out.requested, cap);
      if (out.requested > cap) out.note = `Asked for ${fmt1(out.requested)}; limited to ${fmt1(cap)} (${spec.capacityRule}) `;
      return out.applied;
    };

    switch (dec.kind) {
      case "preposition_grain": {
        const t = limit(dec.tonnes);
        const earliest = Math.floor(D.preposition.leadWeeks.value / WPM);
        const months = monthsArray((m) => m > earliest && (SEASON[m - 1] >= 1 || (cut?.byMonth[m - 1] ?? 0) > 0));
        out.costInr = t * spec.unitCostInr;
        if (t > 0) {
          plan.prepoT = t;
          plan.prepoMonths = months;
          Object.assign(out, firstLast(months));
          out.active = months.includes(true) && beneficiaries > 0;
          out.note += out.active ? "Released evenly over the lean months and any supply-cut months." : "No month left in which to release the grain; it stays in store.";
        }
        break;
      }
      case "extra_ration": {
        const kg = limit(dec.kgPerPersonMonth);
        const askedMonths = pos(dec.months), months = Math.min(askedMonths, D.extraRation.maxMonths.value);
        if (askedMonths > months) out.note += `Limited to ${months} months. `;
        const w = windowFor(months, D.extraRation.leadWeeks.value, peakMonth, dec.startMonth);
        plan.extraKg = monthsArray((m) => kg * cover(m, w.start, w.end));
        const active = plan.extraKg.map((x) => x > 0);
        Object.assign(out, firstLast(active));
        out.active = active.includes(true) && beneficiaries > 0;
        out.costInr = (sum(plan.extraKg) * beneficiaries * spec.unitCostInr) / KG_PER_T;
        if (kg > 0 && months > 0 && !out.active) out.note += "No month left in which to issue it.";
        break;
      }
      case "mobile_shops": {
        const n = Math.floor(limit(dec.count));
        out.applied = n;
        const earliest = Math.floor(D.mobileShops.leadWeeks.value / WPM);
        plan.shops = n;
        plan.shopsActive = monthsArray((m) => n > 0 && m > earliest && (cut?.byMonth[m - 1] ?? 0) > 0);
        Object.assign(out, firstLast(plan.shopsActive));
        out.active = plan.shopsActive.includes(true);
        out.costInr = n * spec.unitCostInr;
        if (n > 0 && !cut) out.note += "There is no supply cut in this shock, so mobile shops have nothing to restore. The cost is still counted.";
        else if (n > 0 && !out.active) out.note += "The supply cut is over before the shops can be on the road. The cost is still counted.";
        break;
      }
      case "community_kitchens": {
        const meals = limit(dec.mealsPerDay);
        const w = windowFor(pos(dec.weeks) / WPM, D.kitchens.leadWeeks.value, peakMonth, dec.startMonth);
        const perDay = meals / D.kitchens.mealsPerPersonDay.value;
        plan.kitchenPeople = monthsArray((m) => perDay * cover(m, w.start, w.end));
        const active = plan.kitchenPeople.map((x) => x > 0);
        Object.assign(out, firstLast(active));
        out.active = active.includes(true);
        out.costInr = meals * Math.max(0, w.end - w.start) * WPM * P.calendar.daysPerWeek.value * spec.unitCostInr;
        if (meals > 0 && pos(dec.weeks) > 0 && !out.active) out.note += "No time left in the year to run them.";
        break;
      }
      case "cash_transfer": {
        const inr = limit(dec.inrPerHousehold);
        const chosen = GROUP_IDS.filter((g) => (dec.groups ?? []).includes(g));
        const w = windowFor(D.cash.spendMonths.value, D.cash.leadWeeks.value, peakMonth, dec.startMonth);
        const active = monthsArray((m) => inr > 0 && chosen.length > 0 && cover(m, w.start, w.end) > 0);
        for (const g of groups) {
          if (!chosen.includes(g.id)) continue;
          const perMonth = (inr * D.cash.shareSpentOnFood.value) / D.cash.spendMonths.value / g.monthlyFoodBudgetInr;
          plan.cash[g.id] = monthsArray((m) => perMonth * cover(m, w.start, w.end));
        }
        Object.assign(out, firstLast(active));
        out.active = active.includes(true);
        out.costInr = inr * sum(groups.filter((g) => chosen.includes(g.id)).map((g) => g.households)) * spec.unitCostInr;
        if (inr > 0 && chosen.length === 0) out.note += "No household group was chosen, so nobody is paid.";
        else if (inr > 0) out.note += `Paid to: ${chosen.map((g) => GROUP_LABEL[g]).join("; ")}.`;
        break;
      }
      case "public_works": {
        const days = limit(dec.personDays);
        const eligible = groups.filter((g) => D.publicWorks.eligibleGroups.value.includes(g.id));
        const households = sum(eligible.map((g) => g.households));
        const w = windowFor(D.publicWorks.workMonths.value, D.publicWorks.leadWeeks.value, peakMonth, dec.startMonth);
        const active = monthsArray((m) => days > 0 && households > 0 && cover(m, w.start, w.end) > 0);
        for (const g of eligible) {
          const perMonth = households > 0 ? ((days / households) * D.publicWorks.wageInrPerDay.value * D.publicWorks.shareSpentOnFood.value) / D.publicWorks.workMonths.value / g.monthlyFoodBudgetInr : 0;
          plan.works[g.id] = monthsArray((m) => perMonth * cover(m, w.start, w.end));
        }
        Object.assign(out, firstLast(active));
        out.active = active.includes(true);
        out.costInr = days * spec.unitCostInr;
        break;
      }
      case "seed_switch": {
        const s = limit(dec.shareOfRainfed);
        const weeks = pos(dec.weeksBeforeSowing);
        const rainfedMeasured = isNum(d.rainfed);
        const rainfed = rainfedMeasured ? share(d.rainfed) : D.seedSwitch.rainfedShareFallback.value;
        if (s <= 0) break;
        if (weeks < D.seedSwitch.leadWeeks.value) {
          out.applied = 0;
          out.note += `Decided ${fmt1(weeks)} weeks before sowing; seed needs ${D.seedSwitch.leadWeeks.value}. Too late: it has no effect and no cost is counted.`;
        } else if (!isNum(d.areaHa) || d.areaHa <= 0) {
          out.applied = 0;
          out.note += "The district has no crop area figure, so the switch cannot be sized or costed. It is left out.";
        } else {
          if (!rainfedMeasured) notes.push(`No measured rain-fed share: assumed ${Math.round(rainfed * PCT)}% of cropped area is rain-fed for the seed switch.`);
          plan.seedMitigation = clamp(s * rainfed * D.seedSwitch.lossAvoidedShare.value, 0, 1);
          out.costInr = d.areaHa * rainfed * s * spec.unitCostInr;
          out.active = plan.seedMitigation > 0;
          out.note += `Applies before the season: cuts the modelled yield loss by ${fmt1(plan.seedMitigation * PCT)}%.`;
        }
        break;
      }
    }
    out.costInr = Math.round(pos(out.costInr));
    out.note = out.note.trim();
    if (out.note && out.requested > 0 && (out.requested > out.applied || !out.active)) notes.push(`${spec.label}: ${out.note}`);
    plan.outcomes.push(out);
    plan.costInr += out.costInr;
  }
  return plan;
}

// ---- Internal: one case (one yield outcome, one plan) --------------------------------------------

interface CaseOut {
  yieldChangePct: number;
  priceRisePct: number;
  /** people[groupIndex][monthIndex][rung] */
  rungs: Record<Rung, number>[][];
  stress: number[][];
  /** Share of its grain need the group goes without, [groupIndex][monthIndex]. */
  intakeFall: number[][];
  cutting: number[]; // per month, all groups
  served: number[];
  cutOff: number[];
  ledger: GrainLedger;
}

/** Share of a group whose stress x (spread evenly around `mean`) exceeds `bar`. */
function shareAbove(mean: number, bar: number): number {
  if (mean <= 0) return bar <= 0 ? 1 : 0;
  const w = P.groups.spread.value;
  return clamp((mean * (1 + w) - bar) / (2 * mean * w), 0, 1);
}

function runCase(d: FoodDistrict, groups: GroupProfile[], shock: FoodShock, rawYieldChangePct: number, plan: Plan): CaseOut {
  // Yield: the seed switch avoids part of a loss; it does not touch a gain.
  const yieldChangePct = rawYieldChangePct < 0 ? rawYieldChangePct * (1 - plan.seedMitigation) : rawYieldChangePct;
  const loss = clamp(-yieldChangePct / PCT, 0, 1);
  const priceRisePct = isNum(shock.priceRisePct) ? Math.max(0, shock.priceRisePct) : P.shocks.pricePassThrough.value * loss * PCT;
  const price = priceRisePct / PCT;
  const cut = cutCover(shock);
  const pop = sum(groups.map((g) => g.people));

  // Rations: what a ration user gets in a normal month, as a share of need.
  const beneficiaries = sum(groups.map((g) => g.people * g.rationUptake));
  const hasPds = isNum(d.pdsT) && d.pdsT >= 0;
  const baseKg = beneficiaries > 0 ? (hasPds ? ((d.pdsT as number) * KG_PER_T) / MONTHS / beneficiaries : P.ration.fallbackKgPerPersonMonth.value) : 0;
  const baseShare = Math.min(1, baseKg / NEED_KG_MONTH);
  const room = Math.max(0, 1 - baseShare);

  // Own grain cannot exceed what the district grows.
  const hasProd = isNum(d.prodT) && d.prodT >= 0;
  const ownNeedT = sum(groups.map((g) => g.people * g.ownFoodShare * NEED_T));
  const ownScale = hasProd && ownNeedT > 0 ? Math.min(1, (d.prodT as number) / ownNeedT) : 1;

  const thresholds = LADDER.map((r) => P.ladder.thresholds.value[r]);
  const accessLoss = P.shocks.supplyCutAccessLoss.value;

  const rungs: Record<Rung, number>[][] = groups.map(() => []);
  const stress: number[][] = groups.map(() => []);
  const intakeFall: number[][] = groups.map(() => []);
  const cutting: number[] = [], served: number[] = [], cutOff: number[] = [];
  const led = { baseIn: 0, baseUsed: 0, baseLeft: 0, extraIn: 0, extraUsed: 0, extraLeft: 0, prepoUsed: 0, prepoLeft: 0, kitIn: 0, kitUsed: 0, kitLeft: 0 };
  const prepoMonthCount = plan.prepoMonths.filter(Boolean).length;

  for (let i = 0; i < MONTHS; i++) {
    // Reach: the share of people cut off this month, after mobile shops.
    const restored = plan.shopsActive[i] && pop > 0 ? (plan.shops * D.mobileShops.peoplePerShop.value) / pop : 0;
    const a = cut ? Math.max(0, cut.share - restored) * cut.byMonth[i] : 0;
    cutOff.push(a);

    // Free grain this month, per ration user, as a share of need.
    const extraShare = Math.min(plan.extraKg[i] / NEED_KG_MONTH, room);
    const prepoKg = plan.prepoMonths[i] && beneficiaries > 0 ? ((plan.prepoT / prepoMonthCount) * KG_PER_T) / beneficiaries : 0;
    const prepoShare = Math.min(prepoKg / NEED_KG_MONTH, room - extraShare);
    const prepoCover = Math.min(1, prepoKg / NEED_KG_MONTH);

    // Ledger for the month (tonnes).
    const baseT = (baseKg * beneficiaries) / KG_PER_T, usable = baseKg > 0 ? Math.min(1, NEED_KG_MONTH / baseKg) : 0;
    led.baseIn += baseT;
    led.baseUsed += baseT * usable * (1 - a);
    led.baseLeft += baseT * usable * a + baseT * (1 - usable);
    const extraT = (plan.extraKg[i] * beneficiaries) / KG_PER_T, extraGivenT = (extraShare * NEED_KG_MONTH * beneficiaries) / KG_PER_T;
    led.extraIn += extraT;
    led.extraUsed += extraGivenT * (1 - a);
    led.extraLeft += extraGivenT * a + Math.max(0, extraT - extraGivenT);
    led.prepoUsed += (prepoShare * NEED_KG_MONTH * beneficiaries) / KG_PER_T;
    led.prepoLeft += (Math.max(0, prepoKg - prepoShare * NEED_KG_MONTH) * beneficiaries) / KG_PER_T;

    let monthCutting = 0;
    groups.forEach((g, gi) => {
      const ownEff = g.ownFoodShare * ownScale * (1 - loss), ownLost = g.ownFoodShare * ownScale * loss;
      const bought = Math.max(0, 1 - ownEff - g.rationUptake * baseShare);
      const s = SEASON[i] * (g.stapleShareOfFoodBudget * (bought * price + ownLost) + g.incomeFallPerYieldFall * loss);
      const extraRelief = g.stapleShareOfFoodBudget * g.rationUptake * extraShare;
      const relief = extraRelief + g.stapleShareOfFoodBudget * g.rationUptake * prepoShare + plan.cash[g.id][i] + plan.works[g.id][i];
      // Cut-off households: no extra ration, and part of their off-farm food is out of reach.
      const cutShortfall = accessLoss * Math.max(0, 1 - ownEff - g.rationUptake * prepoCover);
      const above = thresholds.map((t) => (1 - a) * shareAbove(s, t + g.cushion + relief) + a * shareAbove(s, t + g.cushion + relief - extraRelief - cutShortfall));
      const r = zeroRungs();
      r.none = g.people * (1 - above[0]);
      LADDER.forEach((rung, k) => (r[rung] = g.people * Math.max(0, above[k] - (k + 1 < above.length ? above[k + 1] : 0))));
      rungs[gi].push(r);
      stress[gi].push(s);
      // Quantity reaction: the household buys less grain as its price rises and eats less as its
      // spending power falls; free grain and money put part of it back.
      const priceCut = bought * (1 - Math.pow(1 + price, -g.priceResponse));
      const incomeCut = g.incomeElasticity * g.incomeFallPerYieldFall * loss;
      const freeGrain = g.rationUptake * (extraShare + prepoShare) * (1 - a);
      const moneyBack = g.incomeElasticity * (plan.cash[g.id][i] + plan.works[g.id][i]);
      intakeFall[gi].push(clamp(priceCut + incomeCut - freeGrain - moneyBack, 0, 1));
      monthCutting += r.cut_meals + r.migrate;
    });

    // Community kitchens feed people who would otherwise cut meals or migrate.
    const fed = Math.min(plan.kitchenPeople[i], monthCutting);
    if (fed > 0) {
      const keep = 1 - fed / monthCutting;
      groups.forEach((_, gi) => {
        const r = rungs[gi][i];
        r.rations += (r.cut_meals + r.migrate) * (1 - keep);
        r.cut_meals *= keep;
        r.migrate *= keep;
      });
    }
    served.push(fed);
    cutting.push(Math.max(0, monthCutting - fed));
    const mealKg = D.kitchens.mealsPerPersonDay.value * WPM * P.calendar.daysPerWeek.value * D.kitchens.grainKgPerMeal.value;
    led.kitIn += (plan.kitchenPeople[i] * mealKg) / KG_PER_T;
    led.kitUsed += (fed * mealKg) / KG_PER_T;
    led.kitLeft += ((plan.kitchenPeople[i] - fed) * mealKg) / KG_PER_T;
  }

  const harvestT = hasProd ? Math.max(0, (d.prodT as number) * (1 + yieldChangePct / PCT)) : 0;
  const ownT = hasProd ? sum(groups.map((g) => g.people * g.ownFoodShare * ownScale * (1 - loss) * NEED_T)) : 0;
  const prepoUnreleased = prepoMonthCount === 0 || beneficiaries <= 0 ? plan.prepoT : 0;
  const lines: LedgerLine[] = [
    { label: "Local harvest", inT: harvestT, usedT: ownT, leftT: Math.max(0, harvestT - ownT), leftMeans: "Sold to the market or stored by farm households" },
    { label: hasPds ? "Usual rations" : "Usual rations (assumed amount)", inT: led.baseIn, usedT: led.baseUsed, leftT: led.baseLeft, leftMeans: "Not collected: shops out of reach, or more than users need" },
    { label: "Extra ration allocation", inT: led.extraIn, usedT: led.extraUsed, leftT: led.extraLeft, leftMeans: "Not collected: shops out of reach, or more than users need" },
    { label: "Pre-positioned grain", inT: plan.prepoT, usedT: led.prepoUsed, leftT: led.prepoLeft + prepoUnreleased, leftMeans: "Still in local stores" },
    { label: "Community kitchens (grain)", inT: led.kitIn, usedT: led.kitUsed, leftT: led.kitLeft, leftMeans: "Kitchen capacity nobody needed" },
  ];
  const ledger: GrainLedger = { lines, inT: sum(lines.map((l) => l.inT)), usedT: sum(lines.map((l) => l.usedT)), leftT: sum(lines.map((l) => l.leftT)) };
  return { yieldChangePct, priceRisePct, rungs, stress, intakeFall, cutting, served, cutOff, ledger };
}

// ---- 6. Simulation -----------------------------------------------------------------------------

const argMax = (xs: readonly number[]) => xs.reduce((best, x, i) => (x > xs[best] ? i : best), 0);

function childFactor(d: FoodDistrict, notes?: string[]): number {
  const measured = isNum(d.underweight);
  const uw = measured ? clamp(d.underweight as number, 0, PCT) : P.children.underweightFallbackPct.value;
  if (!measured && notes) notes.push(`No underweight rate for this district: assumed ${uw}% for the children-at-risk count.`);
  return Math.min(1, P.children.baseShareAtRisk.value + uw / PCT);
}

export function simulateFood(district: FoodDistrict, shock: FoodShock, decisions: FoodDecision[] = []): FoodResult {
  const notes: string[] = [];
  const balance = foodBalance(district, shock.scenario);
  notes.push(...balance.missing);
  const { groups, notes: groupNotes } = householdGroups(district);
  notes.push(...groupNotes);
  const pop = pos(district.pop);
  if (pop <= 0) notes.push("The district has no population figure, so every count of people is zero.");
  if (!isNum(district.u5)) notes.push("No under-five population figure: children counts are zero.");
  if (!(isNum(district.pdsT) && district.pdsT >= 0)) notes.push(`Ration supply assumed at ${P.ration.fallbackKgPerPersonMonth.value} kg per ration user per month.`);

  // Yield shock for the scenario, plus the heat hit where a rabi share is given.
  let base: Range = scenarioShock(district, shock.scenario) ?? { p10: 0, p50: 0, p90: 0 };
  if (balance.yieldChangePct == null) notes.push("With no modelled yield change, the yield shock is taken as zero: only a price rise you set, a supply cut or a heat hit can cause stress here.");
  let heatApplied = false;
  if (shock.heat && pos(shock.heat.extraLossPct) > 0) {
    if (isNum(shock.heat.rabiShare) && shock.heat.rabiShare > 0) {
      const hit = pos(shock.heat.extraLossPct) * share(shock.heat.rabiShare);
      base = mapRange(base, (c) => Math.max(-PCT, c - hit));
      heatApplied = true;
      notes.push(`Heat hit: ${fmt1(pos(shock.heat.extraLossPct))}% extra loss on a rabi share of ${Math.round(share(shock.heat.rabiShare) * PCT)}% you supplied, so ${fmt1(hit)} points off the district's yield.`);
    } else {
      notes.push("Heat hit skipped: the district data has no winter (rabi) crop share, and none was supplied with the shock.");
    }
  }
  const priceRiseSource: "override" | "derived" = isNum(shock.priceRisePct) ? "override" : "derived";
  if (priceRiseSource === "derived") notes.push(`Price rise derived from the yield loss: ${P.shocks.pricePassThrough.value}% per 1% of loss (assumed).`);
  const cut = cutCover(shock);

  // The same shock with no decisions.
  const none = emptyPlan();
  const b50 = runCase(district, groups, shock, base.p50, none);
  const b10 = runCase(district, groups, shock, base.p10, none);
  const b90 = runCase(district, groups, shock, base.p90, none);
  const peakIdx = sum(b50.cutting) > 0 ? argMax(b50.cutting) : cut ? cut.startMonth - 1 : argMax(SEASON);
  const peakMonth = peakIdx + 1;

  // With the decisions.
  const plan = resolvePlan(district, groups, shock, decisions, peakMonth, notes);
  const c50 = runCase(district, groups, shock, base.p50, plan);
  const c10 = runCase(district, groups, shock, base.p10, plan);
  const c90 = runCase(district, groups, shock, base.p90, plan);

  // Headline counts are taken in each case's own worst month, so a response that only moves the
  // worst month elsewhere is not credited with protecting anyone.
  const worst = (c: CaseOut) => people(Math.max(...c.cutting));
  const worstIdx = sum(c50.cutting) > 0 ? argMax(c50.cutting) : peakIdx;
  const affected = worst(b50), cuttingNow = Math.min(affected, worst(c50));
  const low = Math.min(worst(c90), cuttingNow), high = Math.max(worst(c10), cuttingNow);
  const protectedOf = (b: CaseOut, c: CaseOut) => Math.max(0, worst(b) - worst(c));

  const u5Share = pop > 0 ? clamp(pos(district.u5) / pop, 0, 1) : 0;
  const factor = childFactor(district, notes);
  const kidsIn = (n: number) => n * u5Share;

  const groupResults: GroupResult[] = groups.map((g, gi) => {
    const at = c50.rungs[gi][worstIdx], was = b50.rungs[gi][peakIdx];
    const cuttingMealsNoDecisions = people(was.cut_meals + was.migrate);
    const cuttingMeals = Math.min(cuttingMealsNoDecisions, people(at.cut_meals + at.migrate));
    const atPeak = zeroRungs();
    for (const r of RUNGS) atPeak[r] = people(at[r]);
    return {
      ...g,
      people: people(g.people),
      households: people(g.households),
      stressAtPeak: c50.stress[gi][worstIdx],
      atPeak,
      cuttingMeals,
      cuttingMealsNoDecisions,
      protected: cuttingMealsNoDecisions - cuttingMeals,
      personMonthsCuttingMeals: people(sum(c50.rungs[gi].map((r) => r.cut_meals + r.migrate))),
      grainEatenFallPct: Math.round((sum(c50.intakeFall[gi]) / MONTHS) * PCT * 10) / 10,
      grainEatenFallNoDecisionsPct: Math.round((sum(b50.intakeFall[gi]) / MONTHS) * PCT * 10) / 10,
    };
  });

  const months: MonthResult[] = monthsArray((m) => {
    const i = m - 1, byRung = zeroRungs();
    for (const r of RUNGS) byRung[r] = people(sum(c50.rungs.map((g) => g[i][r])));
    const cuttingMealsNoDecisions = people(b50.cutting[i]);
    return {
      month: m,
      seasonalStress: SEASON[i],
      cutOffShare: c50.cutOff[i],
      byRung,
      cuttingMeals: Math.min(cuttingMealsNoDecisions, people(c50.cutting[i])),
      cuttingMealsNoDecisions,
      childrenAtRisk: people(kidsIn(Math.min(b50.cutting[i], c50.cutting[i])) * factor),
      servedByKitchens: people(c50.served[i]),
    };
  });

  const personMonths = sum(months.map((x) => x.cuttingMeals)), personMonthsBase = sum(months.map((x) => x.cuttingMealsNoDecisions));
  const childrenAtRiskNoDecisions = people(kidsIn(affected) * factor), childrenAtRisk = Math.min(childrenAtRiskNoDecisions, people(kidsIn(cuttingNow) * factor));
  const peopleProtected = affected - cuttingNow;
  const totalCostInr = Math.round(plan.costInr);
  const notEatenT = (c: CaseOut) => Math.round(sum(groups.map((g, gi) => (g.people * sum(c.intakeFall[gi]) * NEED_KG_MONTH) / KG_PER_T)));

  notes.push("Unit costs are assumed placeholders in INR, not quoted prices. Replace them before using any cost figure.");
  notes.push("All household results are modelled from assumed behaviour (lib/food/params.ts). They show how a response changes the picture, not how many people will go hungry.");

  return {
    basis: "modelled",
    engineVersion: ENGINE_VERSION,
    district: { lgd: district.lgd, name: district.name, state: district.state, pop: people(pop) },
    shock: {
      scenario: shock.scenario,
      scenarioLabel: SCENARIO_LABEL[shock.scenario],
      yieldChangePct: { p10: c10.yieldChangePct, p50: c50.yieldChangePct, p90: c90.yieldChangePct },
      yieldChangeNoDecisionsPct: base,
      priceRisePct: c50.priceRisePct,
      priceRiseSource,
      supplyCut: cut ? { share: cut.share, weeks: cut.weeks, startMonth: cut.startMonth } : null,
      heatApplied,
    },
    balance,
    peakMonth,
    worstMonth: worstIdx + 1,
    peopleCuttingMeals: cuttingNow,
    peopleCuttingMealsLow: low,
    peopleCuttingMealsHigh: high,
    peopleCuttingMealsNoDecisions: affected,
    peopleProtected,
    peopleProtectedLow: Math.min(protectedOf(b90, c90), protectedOf(b10, c10), peopleProtected),
    peopleProtectedHigh: Math.max(protectedOf(b90, c90), protectedOf(b10, c10), peopleProtected),
    personMonthsCuttingMeals: personMonths,
    personMonthsProtected: Math.max(0, personMonthsBase - personMonths),
    childrenInAffectedHouseholds: people(kidsIn(cuttingNow)),
    childrenAtRisk,
    childrenAtRiskNoDecisions,
    childrenProtected: childrenAtRiskNoDecisions - childrenAtRisk,
    totalCostInr,
    costPerPersonProtectedInr: peopleProtected > 0 ? Math.round(totalCostInr / peopleProtected) : null,
    grainNotEatenT: notEatenT(c50),
    grainNotEatenNoDecisionsT: notEatenT(b50),
    groups: groupResults,
    months,
    decisions: plan.outcomes,
    ledger: c50.ledger,
    notes: Array.from(new Set(notes)),
  };
}

/** Short plain-English sentences built by code from the numbers. No model is involved. */
export function explain(result: FoodResult): string[] {
  const r = result, out: string[] = [];
  const y = r.shock.yieldChangePct.p50;
  out.push(
    `${r.shock.scenarioLabel} in ${r.district.name}: modelled grain yield ${y < 0 ? `falls ${fmt1(-y)}%` : y > 0 ? `rises ${fmt1(y)}%` : "is unchanged"} against trend, and grain prices rise ${fmt1(r.shock.priceRisePct)}% (${r.shock.priceRiseSource === "override" ? "set by you" : "derived, assumed pass-through"}).`,
  );
  if (r.shock.supplyCut) out.push(`A supply cut puts ${Math.round(r.shock.supplyCut.share * PCT)}% of ration shops and markets out of reach for ${fmt1(r.shock.supplyCut.weeks)} weeks from month ${r.shock.supplyCut.startMonth} after harvest.`);
  out.push(r.balance.summary);
  if (r.peopleCuttingMealsNoDecisions <= 0) {
    out.push("Modelled: no household group is pushed as far as cutting meals under this shock.");
  } else {
    out.push(`Modelled, with no response: about ${fmt(r.peopleCuttingMealsNoDecisions)} people cut meals or leave to find work in the worst month (month ${r.peakMonth} after harvest).`);
    const worst = [...r.groups].sort((a, b) => b.cuttingMealsNoDecisions - a.cuttingMealsNoDecisions)[0];
    if (worst && worst.cuttingMealsNoDecisions > 0) out.push(`The largest group among them is ${worst.label.toLowerCase()} (${fmt(worst.cuttingMealsNoDecisions)} people).`);
  }
  if (r.grainNotEatenNoDecisionsT > 0) {
    const hit = [...r.groups].sort((a, b) => b.grainEatenFallNoDecisionsPct - a.grainEatenFallNoDecisionsPct)[0];
    out.push(`Before anyone cuts meals, households buy less grain at the higher price: about ${fmt(r.grainNotEatenNoDecisionsT)} tonnes less eaten over the year with no response${hit ? `, most in ${hit.label.toLowerCase()} (${fmt1(hit.grainEatenFallNoDecisionsPct)}% of their need)` : ""}.${r.decisions.length > 0 ? ` With the decisions tested it is about ${fmt(r.grainNotEatenT)} tonnes.` : ""}`);
  }
  if (r.decisions.length > 0) {
    out.push(
      `With the decisions tested, about ${fmt(r.peopleCuttingMeals)} people still cut meals in the worst month (range ${fmt(r.peopleCuttingMealsLow)} to ${fmt(r.peopleCuttingMealsHigh)} across the modelled yield range), so ${fmt(r.peopleProtected)} are protected.`,
    );
    out.push(
      r.costPerPersonProtectedInr != null
        ? `The package costs INR ${fmt(r.totalCostInr)}, or INR ${fmt(r.costPerPersonProtectedInr)} per person protected (placeholder unit costs).`
        : `The package costs INR ${fmt(r.totalCostInr)} and protects nobody in the worst month${r.personMonthsProtected > 0 ? `, though it removes ${fmt(r.personMonthsProtected)} person-months of meal-cutting in other months` : ""} (placeholder unit costs).`,
    );
    for (const d of r.decisions) if (!d.active && d.requested > 0) out.push(`${d.label} had no effect. ${d.note}`.trim());
  } else if (r.peopleCuttingMealsNoDecisions > 0) {
    out.push(`Range across the modelled yield outcomes: ${fmt(r.peopleCuttingMealsLow)} to ${fmt(r.peopleCuttingMealsHigh)} people.`);
  }
  if (r.childrenAtRiskNoDecisions > 0) out.push(`Children under five at risk in those households: about ${fmt(r.childrenAtRisk)}${r.decisions.length > 0 ? ` (${fmt(r.childrenAtRiskNoDecisions)} with no response)` : ""}.`);
  out.push("These are modelled results from stated assumptions, to compare responses; they are not a count of people who will go hungry.");
  return out;
}

// ---- 7. Choosing -------------------------------------------------------------------------------

export interface RankedDecision {
  decision: FoodDecision;
  label: string;
  result: FoodResult;
  peopleProtected: number;
  personMonthsProtected: number;
  costInr: number;
  /** Null when the decision protects nobody in the worst month; those sort last. */
  costPerPersonProtectedInr: number | null;
}

/** Each candidate tested alone against the same shock, cheapest per person protected first. */
export function rankDecisions(district: FoodDistrict, shock: FoodShock, candidates: FoodDecision[]): RankedDecision[] {
  const rows = (candidates ?? []).map((decision, index) => {
    const result = simulateFood(district, shock, [decision]);
    return { index, row: { decision, label: DECISION_SPECS[decision.kind]?.label ?? String(decision.kind), result, peopleProtected: result.peopleProtected, personMonthsProtected: result.personMonthsProtected, costInr: result.totalCostInr, costPerPersonProtectedInr: result.costPerPersonProtectedInr } as RankedDecision };
  });
  rows.sort((a, b) => {
    const ca = a.row.costPerPersonProtectedInr, cb = b.row.costPerPersonProtectedInr;
    if (ca != null && cb != null) return ca - cb || b.row.peopleProtected - a.row.peopleProtected || a.index - b.index;
    if (ca != null) return -1;
    if (cb != null) return 1;
    return b.row.personMonthsProtected - a.row.personMonthsProtected || a.row.costInr - b.row.costInr || a.index - b.index;
  });
  return rows.map((x) => x.row);
}

export interface PackageStep {
  decision: FoodDecision;
  label: string;
  /** Extra people protected and extra cost when this decision joined the package (re-simulated together). */
  marginalPeopleProtected: number;
  marginalPersonMonthsProtected: number;
  marginalCostInr: number;
}

export interface FoodPackage {
  budgetInr: number;
  decisions: FoodDecision[];
  /** The whole package simulated together, so overlaps are counted once. */
  result: FoodResult;
  costInr: number;
  unspentInr: number;
  steps: PackageStep[];
  /** What you would get by adding up each chosen decision tested alone. */
  sumOfPartsPeopleProtected: number;
  /**
   * The figure to quote for the package: the re-simulated result, capped at the sum of its parts.
   * Overlaps are therefore counted once, and protection that appears only in combination
   * (complementPeople) is shown separately rather than credited.
   */
  peopleProtectedCredited: number;
  costPerPersonProtectedCreditedInr: number | null;
  /** Protection the parts would double-count: sum of parts minus the re-simulated package, floored at zero. */
  overlapPeople: number;
  /** Protection that only appears when the decisions act together (e.g. mobile shops making extra rations reachable): re-simulated package minus sum of parts, floored at zero. */
  complementPeople: number;
  /** Candidates left out, and why. */
  skipped: { decision: FoodDecision; label: string; reason: string }[];
}

/**
 * A package under the budget: at each step add the candidate that protects the most extra people
 * per rupee, re-simulating the package as a whole each time. At most one candidate of each kind.
 */
export function bestPackage(district: FoodDistrict, shock: FoodShock, budgetInr: number, candidates: FoodDecision[]): FoodPackage {
  const budget = pos(budgetInr);
  const pool = (candidates ?? []).map((decision, index) => ({ decision, index, alone: simulateFood(district, shock, [decision]) }));
  const chosen: typeof pool = [];
  const steps: PackageStep[] = [];
  let current = simulateFood(district, shock, []);

  for (;;) {
    let best: { item: (typeof pool)[number]; result: FoodResult; dPeople: number; dMonths: number; dCost: number; score: number } | null = null;
    for (const item of pool) {
      if (chosen.includes(item) || chosen.some((c) => c.decision.kind === item.decision.kind)) continue;
      const result = simulateFood(district, shock, [...chosen.map((c) => c.decision), item.decision]);
      const dCost = result.totalCostInr - current.totalCostInr;
      if (result.totalCostInr > budget || dCost <= 0) continue;
      const dPeople = result.peopleProtected - current.peopleProtected, dMonths = result.personMonthsProtected - current.personMonthsProtected;
      if (dPeople <= 0 && dMonths <= 0) continue;
      // People protected in the worst month come first; person-months only break the tie when no candidate helps the worst month.
      const score = dPeople > 0 ? MONTHS * (dPeople / dCost) + dMonths / dCost : dMonths / dCost / (MONTHS * MONTHS);
      if (!best || score > best.score) best = { item, result, dPeople, dMonths, dCost, score };
    }
    if (!best) break;
    chosen.push(best.item);
    steps.push({ decision: best.item.decision, label: DECISION_SPECS[best.item.decision.kind].label, marginalPeopleProtected: best.dPeople, marginalPersonMonthsProtected: best.dMonths, marginalCostInr: best.dCost });
    current = best.result;
  }

  const skipped = pool.filter((p) => !chosen.includes(p)).map((p) => {
    const label = DECISION_SPECS[p.decision.kind]?.label ?? String(p.decision.kind);
    let reason: string;
    if (chosen.some((c) => c.decision.kind === p.decision.kind)) reason = "Another option of the same kind is already in the package.";
    else if (p.alone.totalCostInr <= 0) reason = "It has no cost and no effect here.";
    else if (p.alone.totalCostInr + current.totalCostInr > budget) reason = "It does not fit in what is left of the budget.";
    else reason = "It protects nobody further once the rest of the package is in place.";
    return { decision: p.decision, label, reason };
  });
  const sumOfParts = sum(chosen.map((c) => c.alone.peopleProtected));
  const credited = Math.min(current.peopleProtected, sumOfParts);
  return {
    budgetInr: budget,
    decisions: chosen.map((c) => c.decision),
    result: current,
    costInr: current.totalCostInr,
    unspentInr: Math.max(0, budget - current.totalCostInr),
    steps,
    sumOfPartsPeopleProtected: sumOfParts,
    peopleProtectedCredited: credited,
    costPerPersonProtectedCreditedInr: credited > 0 ? Math.round(current.totalCostInr / credited) : null,
    overlapPeople: Math.max(0, sumOfParts - current.peopleProtected),
    complementPeople: Math.max(0, current.peopleProtected - sumOfParts),
    skipped,
  };
}
