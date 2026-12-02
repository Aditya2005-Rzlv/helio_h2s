// HELIOS Food — every assumed parameter of the food decision engine, in one place.
//
// House rule: a number that is not a measured statistic is an assumption, and is declared here with
// its value, its unit and a plain note. lib/food/engine.ts contains no numbers of its own.
// None of these values is a citation. Each is a starting point chosen by us, to be replaced with
// local data (district supply office, household surveys, programme budgets) before any real use.

import type { Basis } from "./types";

export const FOOD_PARAMS_VERSION = "food-params-2026-11-17";

export interface Param<T = number> {
  value: T;
  unit: string;
  basis: "assumed";
  note: string;
}

function assumed<T>(value: T, unit: string, note: string): Param<T> {
  return { value, unit, basis: "assumed", note };
}

/** The five household groups the population is split into. */
export type GroupId = "small_farm" | "large_farm" | "rural_labour" | "urban_poor" | "urban_other";
export const GROUP_IDS: GroupId[] = ["small_farm", "large_farm", "rural_labour", "urban_poor", "urban_other"];
export const GROUP_LABEL: Record<GroupId, string> = {
  small_farm: "Small and marginal farm households",
  large_farm: "Larger farm households",
  rural_labour: "Rural labour households",
  urban_poor: "Urban poor households",
  urban_other: "Other urban households",
};

/** The coping ladder, mildest first. "none" means the household absorbs the shock. */
export type Rung = "none" | "cheaper_staples" | "rations" | "borrow_sell" | "cut_meals" | "migrate";
export const RUNGS: Rung[] = ["none", "cheaper_staples", "rations", "borrow_sell", "cut_meals", "migrate"];
export const RUNG_LABEL: Record<Rung, string> = {
  none: "Coping without change",
  cheaper_staples: "Switching to cheaper staples",
  rations: "Leaning harder on rations",
  borrow_sell: "Borrowing or selling assets",
  cut_meals: "Cutting meals",
  migrate: "Migrating for work",
};

// ---- Published standard (not an assumption) --------------------------------------------------

/** The one non-assumed constant: the grain need already used by the data contract (types.ts). */
export const FOOD_STANDARDS = {
  grainNeedTPerPersonYear: {
    value: 0.18,
    unit: "tonnes per person per year",
    basis: "measured" as Basis,
    note: "Cereals and pulses, about 180 kg per person per year (ICMR-NIN), the same figure the pipeline uses for needT.",
  },
} as const;

// ---- Assumptions -----------------------------------------------------------------------------

const R = "Assumed; replace with local data.";

export const FOOD_PARAMS = {
  calendar: {
    monthsPerYear: assumed(12, "months", "Length of the modelled timeline: twelve months after the main harvest."),
    weeksPerMonth: assumed(4.345, "weeks per month", "Average weeks in a month (52.14 / 12), used to turn weeks into months."),
    daysPerWeek: assumed(7, "days per week", "Community kitchens are assumed to serve every day of the week."),
    seasonalStress: assumed(
      [0.4, 0.4, 0.5, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.7, 1.4, 1.0],
      "multiplier per month after harvest (mean 1)",
      `Shape of the lean season: stress is lowest just after harvest and peaks around month 10. ${R}`,
    ),
  },

  household: {
    size: assumed(4.8, "people per household", `One household size for every group. ${R}`),
  },

  population: {
    ruralShareFallback: assumed(0.65, "share of people", `Used only when the district has no measured rural share. ${R}`),
    farmShareOfRural: assumed(0.55, "share of rural people", `Share of rural people living in households that cultivate land; the rest are counted as labour households. ${R}`),
    smallMarginalFallback: assumed(0.85, "share of farm households", `Used only when the district has no measured small/marginal share. Also assumes the share of holdings equals the share of farm people. ${R}`),
    urbanPoorShare: assumed(0.3, "share of urban people", `Share of urban people counted as poor. ${R}`),
  },

  groups: {
    ownFoodShare: assumed<Record<GroupId, number>>(
      { small_farm: 0.45, large_farm: 0.85, rural_labour: 0.05, urban_poor: 0, urban_other: 0 },
      "share of the household's grain need grown by itself in a normal year",
      `The rest is bought or comes from rations. ${R}`,
    ),
    incomeFallPerYieldFall: assumed<Record<GroupId, number>>(
      { small_farm: 0.3, large_farm: 0.35, rural_labour: 0.25, urban_poor: 0.05, urban_other: 0 },
      "fall in the food budget (share) per unit fall in yield (share)",
      `How strongly a poor harvest cuts what the household can spend on food: crop sales for farmers, farm wage work for labourers. ${R}`,
    ),
    rationUptake: assumed<Record<GroupId, number>>(
      { small_farm: 0.75, large_farm: 0.4, rural_labour: 0.85, urban_poor: 0.65, urban_other: 0.2 },
      "share of people in the group who draw rations",
      `Share holding a ration card and using it. ${R}`,
    ),
    stapleShareOfFoodBudget: assumed<Record<GroupId, number>>(
      { small_farm: 0.4, large_farm: 0.3, rural_labour: 0.4, urban_poor: 0.35, urban_other: 0.2 },
      "share of the food budget spent on grain",
      `Sets how hard a grain price rise hits the food budget. ${R}`,
    ),
    priceResponse: assumed<Record<GroupId, number>>(
      { small_farm: 0.29, large_farm: 0.16, rural_labour: 0.48, urban_poor: 0.48, urban_other: 0.16 },
      "percent fall in grain bought per 1% rise in its price (the own-price elasticity, sign dropped)",
      "Own-price elasticities of rice and wheat by income class from Kumar, Kumar, Parappurathu and Raju (2011), Agricultural Economics Research Review 24, Table 8: very poor households rice -0.487 and wheat -0.480 (mean used), all households rice -0.247 and wheat -0.340 (mean used), high-income households rice -0.161 (the printed wheat value for that class, -1.611, is not used). Which income class each group falls in is assumed: labour and urban poor households as very poor, small farms as the all-household average, larger farms and other urban households as high income.",
    ),
    incomeElasticity: assumed<Record<GroupId, number>>(
      { small_farm: 0.19, large_farm: 0.05, rural_labour: 0.51, urban_poor: 0.51, urban_other: 0.05 },
      "percent change in grain eaten per 1% change in what the household can spend",
      "Income elasticities of cereals from the same paper (Table 7): 0.514 for very poor households and 0.187 for all households. The high-income value (0.05) is assumed from the paper's all-household rice (0.024) and wheat (0.075) figures. The same assumed mapping of groups to income classes applies.",
    ),
    cushion: assumed<Record<GroupId, number>>(
      { small_farm: 0.05, large_farm: 0.2, rural_labour: 0.03, urban_poor: 0.04, urban_other: 0.3 },
      "share of the food budget",
      `Shortfall a household can absorb from savings or other spending before it changes how it eats. ${R}`,
    ),
    monthlyFoodBudgetInr: assumed<Record<GroupId, number>>(
      { small_farm: 6000, large_farm: 9000, rural_labour: 5000, urban_poor: 6000, urban_other: 12000 },
      "INR per household per month",
      `Placeholder food spending, used only to convert cash and wages into a share of the food budget. ${R}`,
    ),
    spread: assumed(0.6, "half-width as a share of the group mean", `Households in a group are not identical: stress is spread evenly between (1 - spread) and (1 + spread) times the group mean. ${R}`),
  },

  ladder: {
    thresholds: assumed<Record<Exclude<Rung, "none">, number>>(
      { cheaper_staples: 0.02, rations: 0.06, borrow_sell: 0.12, cut_meals: 0.25, migrate: 0.4 },
      "uncovered share of the food budget at which a household moves to this rung",
      `Order and spacing of the coping ladder. ${R}`,
    ),
  },

  shocks: {
    pricePassThrough: assumed(0.8, "percent price rise per percent yield loss", `Default market price rise when the planner gives none. Local prices also depend on trade and stocks, which this does not model. ${R}`),
    supplyCutDefaultStartMonth: assumed(10, "month after harvest", `When a flood-type supply cut starts if the planner gives no month: in the lean season. ${R}`),
    supplyCutAccessLoss: assumed(0.5, "share of off-farm food missed", `While cut off, a household misses this share of the food it would get from shops and rations; the rest comes from stores at home and neighbours. ${R}`),
  },

  ration: {
    fallbackKgPerPersonMonth: assumed(5, "kg per ration user per month", `Used only when the district has no ration offtake figure. ${R}`),
  },

  children: {
    baseShareAtRisk: assumed(0.5, "share of under-fives", `Of the under-fives living in households that cut meals or migrate, this share is counted as at risk before adding the share already underweight. ${R}`),
    underweightFallbackPct: assumed(32, "percent of under-fives", `Used only when the district has no underweight rate. ${R}`),
  },

  decisions: {
    grainCostInrPerTonne: assumed(30000, "INR per tonne", `PLACEHOLDER cost of the grain itself, for pre-positioning and extra rations. ${R}`),

    preposition: {
      handlingInrPerTonne: assumed(2500, "INR per tonne", `PLACEHOLDER transport, storage and handling on top of the grain. ${R}`),
      leadWeeks: assumed(4, "weeks", `Time to move grain into local stores. ${R}`),
      maxShareOfAnnualNeed: assumed(0.1, "share of the district's annual grain need", `Local storage limit. ${R}`),
    },
    extraRation: {
      distributionInrPerTonne: assumed(1500, "INR per tonne", `PLACEHOLDER cost of pushing extra grain through ration shops. ${R}`),
      leadWeeks: assumed(3, "weeks", `Time to issue an allocation order and stock the shops. ${R}`),
      maxKgPerPersonMonth: assumed(10, "kg per ration user per month", `Upper limit on an extra allocation. ${R}`),
      maxMonths: assumed(12, "months", "An allocation cannot run longer than the modelled year."),
    },
    mobileShops: {
      costInrPerShop: assumed(300000, "INR per mobile shop for the deployment", `PLACEHOLDER vehicle hire, crew and fuel. ${R}`),
      peoplePerShop: assumed(3000, "people reached per shop", `People one mobile shop can serve while fixed shops are unreachable. ${R}`),
      leadWeeks: assumed(2, "weeks", `Time to hire and route vehicles. ${R}`),
      maxPer100kPeople: assumed(10, "shops per 100,000 people", `Limit on vehicles and crews that can be found. ${R}`),
    },
    kitchens: {
      costInrPerMeal: assumed(30, "INR per meal", `PLACEHOLDER all-in cost of a cooked meal (grain, other food, fuel, staff). ${R}`),
      mealsPerPersonDay: assumed(2, "meals per person per day", `Meals a person takes at a kitchen each day. ${R}`),
      grainKgPerMeal: assumed(0.15, "kg of grain per meal", `Used for the grain ledger only. ${R}`),
      leadWeeks: assumed(2, "weeks", `Time to set up sites and staff. ${R}`),
      maxShareOfPeopleServed: assumed(0.1, "share of the district's people", `Limit on sites, cooks and supervision. ${R}`),
    },
    cash: {
      overheadShare: assumed(0.03, "share of the amount paid", `PLACEHOLDER delivery cost of a bank transfer. ${R}`),
      shareSpentOnFood: assumed(0.7, "share of the transfer", `Part of a cash transfer that goes on food. ${R}`),
      spendMonths: assumed(3, "months", `A one-off transfer is spent evenly over this many months. ${R}`),
      leadWeeks: assumed(3, "weeks", `Time to draw up lists and pay. ${R}`),
      maxInrPerHousehold: assumed(10000, "INR per household", `Upper limit on a one-off transfer. ${R}`),
    },
    publicWorks: {
      wageInrPerDay: assumed(250, "INR per person-day", `PLACEHOLDER daily wage on public works. ${R}`),
      overheadShare: assumed(0.4, "share of the wage bill", `PLACEHOLDER materials and administration on top of wages. ${R}`),
      shareSpentOnFood: assumed(0.7, "share of the wage", `Part of public-works wages that goes on food. ${R}`),
      workMonths: assumed(4, "months", `The days are worked, and the wages spent, evenly over this many months. ${R}`),
      eligibleGroups: assumed<GroupId[]>(["rural_labour", "small_farm"], "household groups", `Groups that take up public-works days, shared per household. ${R}`),
      leadWeeks: assumed(4, "weeks", `Time to open work sites. ${R}`),
      maxDaysPerHousehold: assumed(100, "person-days per eligible household", `Upper limit on days offered to one household in the year. ${R}`),
    },
    seedSwitch: {
      costInrPerHa: assumed(2500, "INR per hectare switched", `PLACEHOLDER seed and extension cost. ${R}`),
      lossAvoidedShare: assumed(0.4, "share of the yield loss avoided on switched area", `How much of a dry-year loss millets or drought-tolerant varieties avoid. Any yield given up in a good year is not modelled. ${R}`),
      rainfedShareFallback: assumed(0.5, "share of cropped area", `Used only when the district has no measured rain-fed share. Also assumes yield losses fall on rain-fed and irrigated land alike. ${R}`),
      leadWeeks: assumed(6, "weeks before sowing", `Seed must be decided and delivered this long before sowing; later than that it has no effect. ${R}`),
      maxShareOfRainfed: assumed(0.5, "share of rain-fed area", `Upper limit on area that can be switched in one season. ${R}`),
    },
  },
} as const;
