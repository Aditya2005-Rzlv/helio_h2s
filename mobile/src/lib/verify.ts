// Planned changes an officer can check on site, and the request the "was it built?" route needs.
// The kinds are the server's own (web/lib/next/kinds.ts and web/lib/food/siteChecks.ts);
// the server decides from the kind what a photo should show.

export interface ChangeKind {
  kind: string;
  label: string;
}

export const CHANGE_KINDS: readonly ChangeKind[] = [
  { kind: "trees", label: "Tree planting" },
  { kind: "covered_walkway", label: "Covered walkway" },
  { kind: "walk_link", label: "Walking link" },
  { kind: "cycle_lane", label: "Cycle lane" },
  { kind: "car_free", label: "Car-light street" },
  { kind: "road_to_green", label: "Road to green street" },
  { kind: "bus_priority", label: "Bus priority" },
  { kind: "bus_stop", label: "New bus stop" },
  { kind: "mobility_hub", label: "Mobility hub" },
  { kind: "link_bridge", label: "Link bridge" },
  { kind: "solar", label: "Solar panels" },
  { kind: "battery", label: "Battery storage" },
  { kind: "ev_charging", label: "EV charging hub" },
  { kind: "rooftop_farm", label: "Rooftop farm" },
  { kind: "new_road", label: "New road" },
  { kind: "food:ration_shop_open", label: "Ration shop open and stocked" },
  { kind: "food:grain_delivered", label: "Grain delivered to the store" },
  { kind: "food:community_kitchen_serving", label: "Community kitchen serving meals" },
];

export const kindLabel = (kind: string): string => CHANGE_KINDS.find((k) => k.kind === kind)?.label ?? kind;

/** A planned change as the officer saved it on the phone. */
export interface PlannedChange {
  id: string;
  kind: string;
  label: string;
  /** The year the plan says it is built. */
  builtYear: number;
  /** Cost in US dollars; the server uses it to say how much a missing build matters. */
  capexUsd: number;
  /** Planned position of the site, when the officer has it. Compared with the photo's position. */
  site?: { lat: number; lng: number };
}

export interface PlannedChangeInput {
  kind: string;
  label: string;
  builtYear: string;
  capexUsd: string;
  siteLat: string;
  siteLng: string;
}

export type PlanCheck = { ok: true; value: Omit<PlannedChange, "id"> } | { ok: false; errors: string[] };

/** Reads the add-a-change form. Every problem is listed, in words. */
export function parsePlannedChange(input: PlannedChangeInput): PlanCheck {
  const errors: string[] = [];
  if (!CHANGE_KINDS.some((k) => k.kind === input.kind)) errors.push("Choose what kind of change this is.");
  const label = input.label.replace(/\s+/g, " ").trim().slice(0, 80);
  if (label.length < 2) errors.push("Give the change a name, such as the street or block.");
  const year = Number(input.builtYear.trim());
  if (!Number.isInteger(year) || year < 2000 || year > 2100) errors.push("The planned year must be a whole year from 2000 to 2100.");
  const costText = input.capexUsd.replace(/[,\s]/g, "");
  const cost = costText === "" ? NaN : Number(costText);
  if (!Number.isFinite(cost) || cost < 0) errors.push("Enter the planned cost in US dollars (0 or more).");
  const latText = input.siteLat.trim(), lngText = input.siteLng.trim();
  let site: PlannedChange["site"];
  if (latText || lngText) {
    const lat = Number(latText), lng = Number(lngText);
    if (!latText || !lngText || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) errors.push("The site position needs both a latitude (-90 to 90) and a longitude (-180 to 180), or leave both empty.");
    else site = { lat, lng };
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { kind: input.kind, label, builtYear: year, capexUsd: cost, ...(site ? { site } : {}) } };
}

/** The `modifier` the built-check route reads (pickModifier in web/lib/next/builtCheckRun.ts). */
export function modifierFor(change: PlannedChange) {
  return {
    id: change.id,
    label: change.label,
    kind: change.kind,
    effects: {},
    economics: { capexUsd: change.capexUsd },
    metadata: { builtYear: change.builtYear },
    ...(change.site ? { geometry: { type: "Point" as const, coordinates: [change.site.lng, change.site.lat] } } : {}),
  };
}

export const VERDICT_WORDS: Record<string, string> = {
  built: "Built: visible in the photo",
  partly_built: "Partly built",
  not_visible: "Not visible in the photo",
  cannot_judge: "Cannot tell from this photo",
};

export const CHECK_RESULT_WORDS: Record<string, string> = { pass: "Pass", flag: "Flag", not_available: "Not available" };

export const PHOTO_PROBLEM_ADVICE: Record<string, string> = {
  too_dark: "Too dark. Retake in daylight.",
  blurry: "Blurry. Hold the phone still and retake.",
  indoor: "Taken indoors. Retake outdoors, at the site.",
  not_a_site_photo: "Not a site photo. Photograph the actual location.",
  obstructed: "View blocked. Retake from a spot with a clear view of the site.",
};
