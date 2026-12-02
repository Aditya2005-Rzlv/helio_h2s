// What a flood does to food access: how many people cannot reach a ration shop, and how much grain
// would have to be in place before the water arrives.
//
// Inputs are the flood model's exposure for one run (people in water of 0.3 m or more, road length
// cut) and two things only a person can set: how many days the area stays cut off, and what share
// of residents hold a ration card. Nothing here is a forecast of hunger. It is arithmetic on the
// model's exposure, so it is as good as that exposure and no better.

/** National Food Security Act 2013, section 3(1): 5 kg of grain per person per month for priority households. */
export const NFSA_KG_PER_PERSON_MONTH = 5;
/** NFSA coverage ceiling for the whole country: 75% rural, 50% urban, about two-thirds overall (section 3(2)). */
export const NFSA_NATIONAL_COVERAGE = 0.67;
/** NFHS-5 (2019-21) India report, Table 2.14: mean household size. Applied to every place. */
export const HOUSEHOLD_SIZE = 4.4;

export interface FoodAccessInput {
  /** People in water of 0.3 m or more (modelled). */
  peopleInWater: number;
  /** Road length cut, km (modelled). Optional: only reported. */
  roadKmCut?: number | null;
  /** Days the area is cut off. Assumed; the person sets it. */
  daysCutOff: number;
  /** Share of affected residents who hold a ration card, 0 to 1. Assumed unless a local figure is given. */
  rationCardShare?: number;
  householdSize?: number;
}

export interface FoodAccessResult {
  peopleCutOff: number;
  householdsCutOff: number;
  cardHolders: number;
  /** Grain the card holders are entitled to over the days cut off, tonnes. */
  entitlementTonnes: number;
  /** Grain to feed everyone cut off at the same ration, tonnes. */
  everyoneTonnes: number;
  roadKmCut: number | null;
  daysCutOff: number;
  basis: { item: string; value: string; label: "modelled" | "assumed" | "measured" }[];
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round1 = (x: number) => Math.round(x * 10) / 10;

export function foodAccess(input: FoodAccessInput): FoodAccessResult | { error: string } {
  if (!Number.isFinite(input.peopleInWater) || input.peopleInWater < 0) return { error: "people in water must be a number of zero or more" };
  if (!Number.isFinite(input.daysCutOff) || input.daysCutOff < 0 || input.daysCutOff > 60) return { error: "days cut off must be between 0 and 60" };
  const share = clamp(input.rationCardShare ?? NFSA_NATIONAL_COVERAGE, 0, 1);
  const size = input.householdSize && input.householdSize > 0 ? input.householdSize : HOUSEHOLD_SIZE;
  const people = Math.round(input.peopleInWater);
  const holders = Math.round(people * share);
  const kgPerPersonDay = NFSA_KG_PER_PERSON_MONTH / 30;
  return {
    peopleCutOff: people,
    householdsCutOff: Math.round(people / size),
    cardHolders: holders,
    entitlementTonnes: round1((holders * kgPerPersonDay * input.daysCutOff) / 1000),
    everyoneTonnes: round1((people * kgPerPersonDay * input.daysCutOff) / 1000),
    roadKmCut: input.roadKmCut == null || !Number.isFinite(input.roadKmCut) ? null : round1(input.roadKmCut),
    daysCutOff: input.daysCutOff,
    basis: [
      { item: "People cut off", value: "people in water of 0.3 m or more in the flood model run", label: "modelled" },
      { item: "Days cut off", value: `${input.daysCutOff} days, set by the person using this`, label: "assumed" },
      { item: "Ration card holders", value: `${Math.round(share * 100)}% of those cut off${input.rationCardShare == null ? " (the national coverage ceiling; the local share is not known here)" : ""}`, label: "assumed" },
      { item: "Ration", value: `${NFSA_KG_PER_PERSON_MONTH} kg of grain per person per month (National Food Security Act 2013, section 3)`, label: "measured" },
      { item: "Household size", value: `${size} people (NFHS-5 national mean, applied everywhere)`, label: "assumed" },
    ],
  };
}

/** Difference a what-if makes to the grain that has to be in place, tonnes (negative = less needed). */
export function foodAccessChange(base: FoodAccessResult, scenario: FoodAccessResult): { people: number; entitlementTonnes: number } {
  return { people: scenario.peopleCutOff - base.peopleCutOff, entitlementTonnes: round1(scenario.entitlementTonnes - base.entitlementTonnes) };
}
