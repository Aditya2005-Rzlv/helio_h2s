// HELIOS Food — things a local person can be paid to photograph, so a food decision is checked on the
// ground and not only in the model. Used by the paid site check (lib/next/pay) through
// expectedEvidence() in lib/next/builtCheck.ts: a change whose kind is "food:<id>" gets this evidence.

export type FoodCheckId = "ration_shop_open" | "grain_delivered" | "community_kitchen_serving";

export interface FoodSiteCheck {
  id: FoodCheckId;
  label: string;
  /** The question the photo has to answer. */
  question: string;
  /** What the photo should show. First item is the main one. */
  items: string[];
  photoTip: string;
}

export const FOOD_SITE_CHECKS: Record<FoodCheckId, FoodSiteCheck> = {
  ration_shop_open: {
    id: "ration_shop_open",
    label: "Ration shop open and stocked",
    question: "is this ration shop (fair price shop) visibly open and holding grain in this photo?",
    items: ["an open shop front or counter, with the shutter up", "sacks or bins of grain inside or at the counter", "a signboard, stock board or price board for the ration shop", "people being served or a weighing scale in use"],
    photoTip: "Stand at the shop entrance in daylight so the open counter and the grain sacks are both in view.",
  },
  grain_delivered: {
    id: "grain_delivered",
    label: "Grain delivered to the store",
    question: "does this photo show grain that has been delivered to this store or shop?",
    items: ["stacked sacks of grain inside a store room or at the shop", "a truck or cart being unloaded, or sacks at the door", "printed markings on the sacks"],
    photoTip: "Photograph the stack of sacks from a few steps back so its size can be judged. Include the doorway if you can.",
  },
  community_kitchen_serving: {
    id: "community_kitchen_serving",
    label: "Community kitchen serving meals",
    question: "is a community kitchen visibly cooking or serving meals in this photo?",
    items: ["large cooking pots or a cooking area in use", "people queuing or being served plates of food", "a serving counter, tables or a sign for the kitchen"],
    photoTip: "Photograph the serving line or the cooking area from the side. Do not take close-ups of people's faces.",
  },
};

export const FOOD_CHECK_IDS = Object.keys(FOOD_SITE_CHECKS) as FoodCheckId[];
export const FOOD_KIND_PREFIX = "food:";

/** The food site check a change stands for, if its kind is "food:<id>". */
export function foodCheckOf(kind: string | undefined | null): FoodSiteCheck | null {
  if (!kind || !kind.startsWith(FOOD_KIND_PREFIX)) return null;
  return FOOD_SITE_CHECKS[kind.slice(FOOD_KIND_PREFIX.length) as FoodCheckId] ?? null;
}

/** A change record the paid site check accepts: one place, one thing to photograph. No cost, no plan effect. */
export function foodCheckChange(id: FoodCheckId, placeName: string, lon: number, lat: number, year: number) {
  const c = FOOD_SITE_CHECKS[id];
  return {
    id: `food-${id}-${lon.toFixed(5)}-${lat.toFixed(5)}`,
    label: `${c.label}: ${placeName.trim().slice(0, 80) || "unnamed place"}`,
    kind: `${FOOD_KIND_PREFIX}${id}`,
    geometry: { type: "Point" as const, coordinates: [lon, lat] as [number, number] },
    effects: {},
    economics: { capexUsd: 0, annualOpexUsd: 0, lifetimeYears: 0 },
    metadata: { createdBy: "user" as const, confidence: "calibrated proxy" as const, builtYear: year, notes: [] as string[] },
  };
}
