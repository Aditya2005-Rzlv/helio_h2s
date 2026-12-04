// What a change IS, for people and for the 3D scene. The simulation is untouched by this file:
// it still reads only `effects`. `kind` is optional on a modifier; older plans get one derived
// from their effects, so nothing saved before this feature breaks.

import type { WorldModifier, ModifierGeometry, ConfidenceLabel } from "@/lib/compass/world/types";
import { measure } from "./geo";
import { farmForGeometry, FARM_DEFAULTS, FARM_SYSTEMS, CROP_MIXES, FARM_PARAMS } from "@/lib/food/farm";
import embodied from "@/data/assumptions/embodied.json";

export type ModifierKind =
  | "trees" | "cycle_lane" | "covered_walkway" | "walk_link" | "car_free" | "bus_priority" | "link_bridge"
  | "solar" | "ev_charging" | "battery"
  | "bus_stop" | "mobility_hub" | "road_to_green" | "congestion_zone" | "mrt_station" | "fare_change"
  | "rooftop_farm"
  | "new_road"
  | "mixed";

export type Component = "shade" | "rain" | "cycle" | "walk" | "restrict" | "bus" | "bridge" | "solar" | "ev" | "battery" | "pricing" | "rail" | "fares";

type RGB = [number, number, number];

export interface KindMeta {
  label: string;
  /** One plain sentence: what it is and what it does. */
  plain: string;
  color: RGB;
  /** Colour-blind-safe alternative (Okabe–Ito palette). */
  cbColor: RGB;
}

export const KIND_META: Record<ModifierKind, KindMeta> = {
  trees: { label: "Tree planting", plain: "Rows of shade trees that cool the routes people walk.", color: [74, 170, 96], cbColor: [0, 158, 115] },
  cycle_lane: { label: "Cycle lane", plain: "A protected lane that makes cycling safer and reachable for longer trips.", color: [34, 160, 94], cbColor: [0, 158, 115] },
  covered_walkway: { label: "Covered walkway", plain: "A roofed footpath that keeps walkers dry and shaded.", color: [226, 232, 240], cbColor: [240, 228, 66] },
  walk_link: { label: "Walking link", plain: "A new or improved footpath that makes walking more direct.", color: [203, 190, 160], cbColor: [230, 159, 0] },
  car_free: { label: "Car-light street", plain: "Road space given back to people; driving through takes longer.", color: [148, 163, 184], cbColor: [204, 121, 167] },
  bus_priority: { label: "Bus priority", plain: "Bus lanes or more frequent buses, so the wait is shorter.", color: [200, 62, 52], cbColor: [213, 94, 0] },
  link_bridge: { label: "Link bridge", plain: "A bridge or shortcut that cuts cycling and walking time.", color: [125, 135, 150], cbColor: [86, 180, 233] },
  solar: { label: "Solar panels", plain: "Solar panels that generate clean electricity on site.", color: [37, 78, 140], cbColor: [0, 114, 178] },
  ev_charging: { label: "EV charging hub", plain: "Charging points that let drivers switch to electric cars.", color: [56, 189, 248], cbColor: [86, 180, 233] },
  battery: { label: "Battery storage", plain: "A battery that stores solar power for later.", color: [226, 232, 240], cbColor: [240, 228, 66] },
  bus_stop: { label: "New bus stop", plain: "A new sheltered stop, so the bus is closer for nearby homes.", color: [245, 184, 61], cbColor: [230, 159, 0] },
  mobility_hub: { label: "Mobility hub", plain: "Shared bikes, parking and a waiting area next to transit.", color: [94, 234, 212], cbColor: [0, 158, 115] },
  road_to_green: { label: "Road to green street", plain: "A road lane turned into trees, paths and cycle space.", color: [74, 160, 90], cbColor: [0, 158, 115] },
  congestion_zone: { label: "Congestion pricing zone", plain: "Drivers pay to enter the zone, so some switch to transit.", color: [168, 85, 247], cbColor: [204, 121, 167] },
  fare_change: { label: "Bus and rail fare change", plain: "Bus and train fares go up or down, so some people change how they travel.", color: [250, 204, 21], cbColor: [240, 228, 66] },
  mrt_station: { label: "New MRT station", plain: "A new rail station; trains become quicker to reach nearby.", color: [220, 38, 38], cbColor: [213, 94, 0] },
  rooftop_farm: { label: "Rooftop farm", plain: "Vegetable beds and a greenhouse on a roof, growing food where people live.", color: [132, 204, 22], cbColor: [0, 158, 115] },
  new_road: { label: "New road", plain: "A new two-lane road where none exists today. Only its building cost and construction carbon are counted.", color: [96, 104, 120], cbColor: [153, 153, 153] },
  mixed: { label: "Combined change", plain: "Several kinds of change in one place.", color: [217, 119, 6], cbColor: [230, 159, 0] },
};

/** What the change does, read from its effects (the only thing the simulation sees). */
export function componentsOf(m: Pick<WorldModifier, "effects">): Component[] {
  const e = m.effects ?? {};
  const out: Component[] = [];
  if ((e.shadeDelta ?? 0) > 0) out.push("shade");
  if ((e.rainProtectionDelta ?? 0) > 0) out.push("rain");
  if ((e.cycleMaxKmExtension ?? 0) > 0 || (e.safetyDelta?.cycle ?? 0) > 0) out.push("cycle");
  if ((e.comfortDelta?.walk ?? 0) > 0) out.push("walk");
  if ((e.carTimePenaltyMin ?? 0) > 0) out.push("restrict");
  if ((e.busWaitDeltaMin ?? 0) < 0 || (e.travelTimeMultiplier?.bus ?? 1) < 1) out.push("bus");
  if ((e.travelTimeMultiplier?.cycle ?? 1) < 1 || (e.travelTimeMultiplier?.walk ?? 1) < 1) out.push("bridge");
  if ((e.solarAnnualKWhDelta ?? 0) > 0) out.push("solar");
  if ((e.chargingCapacityKWDelta ?? 0) > 0) out.push("ev");
  if ((e.batteryCapacityKWhDelta ?? 0) > 0) out.push("battery");
  if ((e.costMultiplier?.car ?? 1) > 1) out.push("pricing");
  if ((e.travelTimeMultiplier?.mrt ?? 1) < 1) out.push("rail");
  if ((e.costMultiplier?.bus ?? 1) !== 1 || (e.costMultiplier?.mrt ?? 1) !== 1) out.push("fares");
  return out;
}

const SINGLE: Record<Component, ModifierKind> = {
  shade: "trees", rain: "covered_walkway", cycle: "cycle_lane", walk: "walk_link", restrict: "car_free", bus: "bus_priority",
  bridge: "link_bridge", solar: "solar", ev: "ev_charging", battery: "battery", pricing: "congestion_zone", rail: "mrt_station", fares: "fare_change",
};

/** The modifier's kind: the saved one if valid, otherwise derived from effects. */
export function kindOf(m: Pick<WorldModifier, "effects" | "kind">): ModifierKind {
  if (m.kind && m.kind in KIND_META) return m.kind as ModifierKind;
  const c = componentsOf(m);
  if (c.length === 0) return "mixed";
  if (c.length === 1) return SINGLE[c[0]];
  const has = (x: Component) => c.includes(x);
  // Common stacks that read as one thing.
  if (has("rain") && !has("solar") && c.every((x) => ["rain", "walk", "shade"].includes(x))) return "covered_walkway";
  if (has("cycle") && c.every((x) => ["cycle", "walk", "shade"].includes(x))) return "cycle_lane";
  if (has("bridge") && c.every((x) => ["bridge", "cycle", "walk"].includes(x))) return "link_bridge";
  if (has("ev") && c.every((x) => ["ev", "solar", "battery"].includes(x))) return "ev_charging";
  if (has("solar") && c.every((x) => ["solar", "battery"].includes(x))) return "solar";
  if (has("restrict") && has("shade")) return "road_to_green";
  return "mixed";
}

// ---- New change types (feature 3) ------------------------------------------------------------
// These reuse effect primitives the engine already applies, so no simulation code changes and
// every existing result stays identical. Values come from the earlier HELIOS mobility prototype
// (lib/compass/mobility.ts) where it had one; all are labelled, none is measured.

export interface KindPreset {
  kind: ModifierKind;
  geometry: ModifierGeometry["type"][];
  confidence: ConfidenceLabel;
  /** Shown next to the option so the planner knows what is assumed. */
  assumption: string;
  /** Behind its own extra switch (not offered by default). */
  speculative?: boolean;
  effects: WorldModifier["effects"];
  capexUsd: (g: ModifierGeometry) => number;
  lifetimeYears: number;
}

const lengthKm = (g: ModifierGeometry) => Math.max(0.05, measure(g).lengthM / 1000);

/**
 * Assumed figures for a new road. None is measured or taken from a tender: they are round
 * placeholders so that a new road is never free in a plan. Replace with a project estimate.
 * The construction carbon is held with the other embodied-carbon factors
 * (data/assumptions/embodied.json, new_road_kgco2e_per_km) and applied by the lifecycle engine.
 */
export const NEW_ROAD_ASSUMED = {
  /** Two-lane carriageway, kerbs, drainage and lighting. Excludes land, junctions, utility diversions and structures. */
  capexUsdPerM: 8_000,
  /** Lanes the cost and carbon figures stand for (the placement screen assumes the same 7 m carriageway). */
  lanes: 2,
  lifetimeYears: 40,
  /** Construction carbon, tCO2e per km. */
  embodiedTPerKm: embodied.new_road_kgco2e_per_km.value / 1000,
};

/**
 * Construction carbon, in tonnes of CO2e, of a change for which the model counts no saving at all
 * (today: a new road). Null for every other change.
 */
export function costOnlyBuildTonnes(m: Pick<WorldModifier, "kind" | "geometry">): number | null {
  return m.kind === "new_road" ? lengthKm(m.geometry) * NEW_ROAD_ASSUMED.embodiedTPerKm : null;
}

/** Charging points around a pricing zone: one per 500 m of boundary, at least four (assumed). */
export function zoneChargingPoints(g: ModifierGeometry): number {
  return Math.max(4, Math.round(measure(g).lengthM / 500));
}

export const KIND_PRESETS: KindPreset[] = [
  {
    kind: "bus_stop",
    geometry: ["Point"],
    confidence: "calibrated proxy",
    assumption: "Modelled as a shorter walk to the nearest bus stop for the residents around it; a stop beside an existing one changes little. Cost US$80k per sheltered stop (prototype assumption).",
    effects: { accessNode: "bus" },
    capexUsd: () => 80_000,
    lifetimeYears: 20,
  },
  {
    kind: "mobility_hub",
    geometry: ["Point"],
    confidence: "calibrated proxy",
    assumption: "Modelled as easier cycling (+0.4 comfort, +0.5 km reach) and a 1-minute shorter bus wait nearby. Cost US$150k (prototype assumption).",
    effects: { comfortDelta: { cycle: 0.4 }, cycleMaxKmExtension: 0.5, busWaitDeltaMin: -1 },
    capexUsd: () => 150_000,
    lifetimeYears: 15,
  },
  {
    kind: "road_to_green",
    geometry: ["LineString", "Polygon"],
    confidence: "calibrated proxy",
    assumption: "One traffic lane becomes trees and paths: +4 min for cars passing through, more shade, safer cycling. Cost US$180k per km (prototype assumption).",
    effects: { carTimePenaltyMin: 4, shadeDelta: 0.45, comfortDelta: { walk: 0.25, cycle: 0.2 }, safetyDelta: { cycle: 0.3 } },
    capexUsd: (g) => Math.round(180_000 * (g.type === "Polygon" ? lengthKm(g) / 2 : lengthKm(g))),
    lifetimeYears: 25,
  },
  {
    kind: "congestion_zone",
    geometry: ["Polygon"],
    confidence: "calibrated proxy",
    assumption: "Driving through the zone costs 25% more (a cordon charge). One charging point is assumed for every 500 m of the zone's boundary, at least four, at US$40k each. What drivers pay is counted as a loss to them and as revenue to the public purse.",
    effects: { costMultiplier: { car: 1.25 } },
    capexUsd: (g) => 40_000 * zoneChargingPoints(g),
    lifetimeYears: 15,
  },
  {
    kind: "fare_change",
    geometry: ["Polygon"],
    confidence: "calibrated proxy",
    assumption: "Bus and rail fares change by the stated percentage for trips through the area (10% dearer unless a figure is given). Travellers weigh the fare against time at the Singapore value of travel time. What riders pay or save is counted as their loss or gain, and the same sum as a gain or cost to the public purse. Nothing is built, so there is no building cost.",
    effects: { costMultiplier: { bus: 1.1, mrt: 1.1 } },
    capexUsd: () => 0,
    lifetimeYears: 15,
  },
  {
    kind: "mrt_station",
    geometry: ["Point"],
    confidence: "speculative",
    speculative: true,
    assumption: "Modelled as a shorter trip to the nearest rail station for the residents around it, on foot or by feeder bus. Where the line goes, and construction disruption, are not modelled. Cost is a placeholder of US$300M; real stations vary widely. Rail ridership forecasts have a record of running high: in a study of 210 transport projects, nine in ten rail forecasts were too high, by 106% on average (Flyvbjerg, Holm and Buhl 2005).",
    effects: { accessNode: "rail" },
    capexUsd: () => 300_000_000,
    lifetimeYears: 60,
  },
  {
    // No travel or energy effect: `effects` is empty, so the simulation result is unchanged. The
    // food, water, cost and carbon figures are computed in lib/food/farm.ts from the drawn area.
    kind: "rooftop_farm",
    geometry: ["Polygon"],
    confidence: "calibrated proxy",
    assumption: `No effect on travel or energy: the simulation is unchanged. Food is modelled separately from the drawn roof area: ${FARM_DEFAULTS.usableShare * 100}% usable, ${FARM_SYSTEMS[FARM_DEFAULTS.system].label.toLowerCase()}, ${CROP_MIXES[FARM_DEFAULTS.cropMix].label.toLowerCase()}, US$${FARM_SYSTEMS[FARM_DEFAULTS.system].capexUsdM2.value} per m² of growing area (assumed ranges; replace with supplier data). Whether the roof can carry it is not checked.`,
    effects: {},
    capexUsd: (g) => Math.round(farmForGeometry(g).cost.capexUsd),
    lifetimeYears: FARM_PARAMS.farmLifetimeYears.value,
  },
  {
    // No travel effect: `effects` is empty. The engine has no road-capacity or traffic-assignment
    // model that a new link could feed, so the road gets no travel-time gain and no induced
    // traffic. It carries a construction cost here and construction carbon in the lifecycle engine
    // (lib/compass/lifecycle/embodied.ts); both are assumed.
    kind: "new_road",
    geometry: ["LineString"],
    confidence: "speculative",
    assumption: `Assumed, not measured. HELIOS does not model the traffic a new road carries or induces: it changes no trip, travel time or tailpipe emission in the simulation. Counted: construction at an assumed US$${NEW_ROAD_ASSUMED.capexUsdPerM.toLocaleString("en-US")} per metre for ${NEW_ROAD_ASSUMED.lanes} lanes (no land, junctions or structures), and an assumed ${NEW_ROAD_ASSUMED.embodiedTPerKm} tCO2e of construction carbon per km, which lowers the plan's net CO2.`,
    effects: {},
    capexUsd: (g) => Math.round(NEW_ROAD_ASSUMED.capexUsdPerM * measure(g).lengthM),
    lifetimeYears: NEW_ROAD_ASSUMED.lifetimeYears,
  },
];

export const presetFor = (kind: string) => KIND_PRESETS.find((p) => p.kind === kind);

let seq = 0;

/** Build a modifier of one of the new kinds. Same shape the engine already accepts. */
export function buildKindModifier(kind: ModifierKind, geometry: ModifierGeometry, builtYear: number, label?: string): WorldModifier {
  const p = presetFor(kind);
  if (!p) throw new Error(`no preset for kind ${kind}`);
  if (!p.geometry.includes(geometry.type)) throw new Error(`${KIND_META[kind].label} needs a ${p.geometry.join(" or ")}`);
  const capex = p.capexUsd(geometry);
  return {
    id: `mod_k${++seq}_${Date.now().toString(36)}`,
    label: label || KIND_META[kind].label,
    kind,
    geometry,
    effects: JSON.parse(JSON.stringify(p.effects)),
    economics: { capexUsd: capex, annualOpexUsd: Math.round(capex * 0.02), lifetimeYears: p.lifetimeYears },
    metadata: { createdBy: "user", confidence: p.confidence, builtYear, notes: [p.assumption] },
  };
}

/** Plain name for a change in lists and captions. */
export const kindLabel = (m: Pick<WorldModifier, "effects" | "kind">) => KIND_META[kindOf(m)].label;

/** Fare change limits, percent. */
export const FARE_PCT_LIMITS = [-70, 100] as const;

/** A fare change of `pct` percent on bus and rail over `geometry`. */
export function buildFareChange(geometry: ModifierGeometry, builtYear: number, pct: number, label?: string): WorldModifier {
  const p = Math.max(FARE_PCT_LIMITS[0], Math.min(FARE_PCT_LIMITS[1], Math.round(pct)));
  const mod = buildKindModifier("fare_change", geometry, builtYear, label ?? `Bus and rail fares ${p > 0 ? "+" : "−"}${Math.abs(p)}%`);
  mod.effects = { costMultiplier: { bus: 1 + p / 100, mrt: 1 + p / 100 } };
  return mod;
}

/** The fare change a modifier carries, percent, or null. */
export const farePctOf = (m: Pick<WorldModifier, "effects">): number | null => {
  const v = m.effects.costMultiplier?.bus ?? m.effects.costMultiplier?.mrt;
  return v === undefined || v === 1 ? null : Math.round((v - 1) * 100);
};
