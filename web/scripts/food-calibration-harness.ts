// food-calibration-harness.ts: run the food engine with a chosen household parameter set.
//
// lib/food/engine.ts reads lib/food/params.ts each time it is called. This helper puts a parameter
// set into FOOD_PARAMS for the length of one call and then restores the declared values, so a
// script can compare the engine's output under two sets without any change to the engine. It is
// for scripts only; the app never calls it.

import { FOOD_PARAMS } from "../lib/food/params";
import type { HouseholdParamSet } from "../lib/food/householdCalibration";

type Slot = { value: unknown };

function slots(): Record<keyof HouseholdParamSet, Slot> {
  const P = FOOD_PARAMS;
  return {
    householdSize: P.household.size,
    farmShareOfRural: P.population.farmShareOfRural,
    smallMarginalFallback: P.population.smallMarginalFallback,
    underweightFallbackPct: P.children.underweightFallbackPct,
    ownFoodShare: P.groups.ownFoodShare,
    incomeFallPerYieldFall: P.groups.incomeFallPerYieldFall,
    rationUptake: P.groups.rationUptake,
    stapleShareOfFoodBudget: P.groups.stapleShareOfFoodBudget,
    cushion: P.groups.cushion,
    monthlyFoodBudgetInr: P.groups.monthlyFoodBudgetInr,
    thresholds: P.ladder.thresholds,
  } as unknown as Record<keyof HouseholdParamSet, Slot>;
}

/** Run `fn` with FOOD_PARAMS holding `set`, then put the declared values back, even if `fn` throws. */
export function withHouseholdParams<T>(set: HouseholdParamSet, fn: () => T): T {
  const s = slots();
  const keys = Object.keys(s) as (keyof HouseholdParamSet)[];
  const before = keys.map((k) => s[k].value);
  try {
    for (const k of keys) s[k].value = set[k];
    return fn();
  } finally {
    keys.forEach((k, i) => (s[k].value = before[i]));
  }
}
