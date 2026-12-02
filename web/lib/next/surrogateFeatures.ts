// Plan features for the fast model (lib/next/surrogate.ts).
//
// Everything here is computed from a plan (its changes and the active shocks) plus one small static
// table for the area: where its travel corridors run and how much walking, driving and travel each
// one carries with no plan. No simulation is run. The same code builds the training rows
// (scripts/gen-surrogate-runs.ts) and the features at prediction time, so the two cannot drift.

import type { WorldModifier, Shock, ModifierGeometry } from "@/lib/compass/world/types";
import { distKm, pointToPolylineKm, pointInPolygon } from "@/lib/compass/world/geo";
import { kindOf, KIND_META, type ModifierKind } from "./kinds";
import { measure } from "./geo";
import accessAssumptions from "@/data/assumptions/access.json";

/** Cover at which a walkway counts as fully sheltered (the engine's value). */
const SHELTER_FULL_COVER = (accessAssumptions as { shelter_full_cover?: { value?: number } }).shelter_full_cover?.value ?? 0.5;

/** Static description of one area, written by the run generator and shipped inside the model file. */
export interface AreaTable {
  districtId: string;
  startYear: number;
  endYear: number;
  /** Share of a change's full effect in each year after it is built (the engine's adoption ramp). */
  ramp: number[];
  /** How far a point change and a line change reach, in km (the engine's values). */
  pointKm: number;
  lineKm: number;
  /** Corridor end points as [lng, lat]. */
  nodes: [number, number][];
  /**
   * Corridors, six numbers each: from-node, to-node, then the corridor's share (in 1e-7) of the
   * area's exposed walking and cycling, of its car travel, and of its trips, with no plan, and the
   * shade it can still gain before it is fully shaded (in 1e-3).
   */
  edges: number[];
  /**
   * What better access is worth at each point of a grid over the area: the fall in the residents'
   * car share (in 1e-3 percentage points) if a rail station, a bus stop or 200 m of covered walkway
   * were placed there, each on its own, from the access model. Absent for an area with no access data.
   */
  access?: AccessGrid;
}

export interface AccessGrid {
  west: number;
  south: number;
  dLng: number;
  dLat: number;
  nx: number;
  ny: number;
  rail: number[];
  stop: number[];
  shelter: number[];
}

/** Length of covered walkway each shelter grid value stands for, in metres. */
export const SHELTER_PROBE_M = 200;
const GAIN_UNIT = 1e-3;

const ENDPOINT_WEIGHT = 0.6;
const COVERAGE_SAMPLES = 12;
const AFFECT_THRESHOLD = 0.05;
const SHARE_UNIT = 1e-7;
const ROOM_UNIT = 1e-3;
/** Numbers per corridor in AreaTable.edges. */
export const EDGE_STRIDE = 6;

// ---- Feature list ----------------------------------------------------------------------------

/** Effects a change can have on travel, each reduced to one strength number. */
const FAMILIES = ["rain", "walk", "cyc", "cyc_reach", "car_pen", "car_cost", "bus_wait", "pt_time", "act_time"] as const;
type Family = (typeof FAMILIES)[number];

/**
 * Kinds added after the model in data/next/surrogate.json was trained. They get no count feature,
 * so the feature list still matches the trained model; a plan holding one is out of the model's
 * scope (see inScope in lib/next/surrogate.ts). Empty this list when the model is retrained.
 */
export const KINDS_AFTER_TRAINING: ModifierKind[] = ["fare_change"];
const KINDS = (Object.keys(KIND_META) as ModifierKind[]).filter((k) => !KINDS_AFTER_TRAINING.includes(k));

export const SHOCK_TYPES: Shock["type"][] = ["heatwave", "heavy_rain", "oil_price_spike", "pandemic", "grid_carbon_spike", "mrt_loop_closure", "haze"];

export const FEATURE_NAMES: string[] = [
  "n_changes", "n_inert", "length_m", "area_m2", "capex_usd", "years_active_max", "years_active_mean",
  ...KINDS.map((k) => `n_${k}`),
  "shade_h_fin", "shade_h_dec", "shade_cap_fin", "shade_cap_dec",
  ...FAMILIES.flatMap((f) => [`${f}_h_fin`, `${f}_c_dec`, `${f}_t_dec`]),
  "reach_h_fin", "reach_c_dec",
  "rail_gain_fin", "rail_gain_dec", "stop_gain_fin", "stop_gain_dec", "shelter_gain_fin", "shelter_gain_dec",
  "solar_mwh_fin", "solar_mwh_dec", "ev_kw_fin", "ev_kw_dec", "battery_kwh", "ev_solar_pair",
  ...SHOCK_TYPES.map((t) => `sh_${t}`),
  "shade_x_heatwave", "rain_x_heavy_rain", "solar_x_grid", "solar_x_haze", "ev_x_grid", "reach_x_pandemic", "reach_x_oil", "reach_x_mrt_loop",
];

const IDX: Record<string, number> = Object.fromEntries(FEATURE_NAMES.map((n, i) => [n, i]));

/** A plan as numbers, in FEATURE_NAMES order. */
export type PlanFeatures = number[];

/**
 * Features grouped into the factors an explanation names. A feature may sit in more than one
 * group: "shade under a heatwave" belongs to both the shade and the heatwave factor.
 */
export interface FactorGroup {
  id: string;
  label: string;
  features: string[];
}

const fam3 = (f: Family) => [`${f}_h_fin`, `${f}_c_dec`, `${f}_t_dec`];

export const FACTOR_GROUPS: FactorGroup[] = [
  { id: "shade", label: "Shade on the routes people walk", features: ["shade_h_fin", "shade_h_dec", "shade_cap_fin", "shade_cap_dec", "shade_x_heatwave", "n_trees"] },
  { id: "rain_cover", label: "Cover from rain", features: [...fam3("rain"), "rain_x_heavy_rain", "n_covered_walkway"] },
  { id: "walking", label: "Easier walking", features: [...fam3("walk"), "n_walk_link"] },
  { id: "cycling", label: "Easier and safer cycling", features: [...fam3("cyc"), ...fam3("cyc_reach"), ...fam3("act_time"), "n_cycle_lane", "n_link_bridge", "n_mobility_hub"] },
  { id: "car_restraint", label: "Slower or dearer driving", features: [...fam3("car_pen"), ...fam3("car_cost"), "n_car_free", "n_congestion_zone", "n_road_to_green"] },
  { id: "transit", label: "Better bus and rail", features: [...fam3("bus_wait"), ...fam3("pt_time"), "n_bus_priority", "n_bus_stop", "n_mrt_station", "rail_gain_fin", "rail_gain_dec", "stop_gain_fin", "stop_gain_dec"] },
  { id: "shelter", label: "Shelter on the walk to bus and rail", features: ["shelter_gain_fin", "shelter_gain_dec"] },
  { id: "solar", label: "Solar generation", features: ["solar_mwh_fin", "solar_mwh_dec", "solar_x_grid", "solar_x_haze", "ev_solar_pair", "n_solar"] },
  { id: "ev", label: "EV charging and storage", features: ["ev_kw_fin", "ev_kw_dec", "battery_kwh", "ev_solar_pair", "ev_x_grid", "n_ev_charging", "n_battery"] },
  { id: "scale", label: "Size, reach and timing of the plan", features: ["n_changes", "n_inert", "length_m", "area_m2", "capex_usd", "years_active_max", "years_active_mean", "reach_h_fin", "reach_c_dec", "reach_x_pandemic", "reach_x_oil", "reach_x_mrt_loop", "n_rooftop_farm", "n_new_road", "n_mixed"] },
  { id: "sh_heatwave", label: "Heatwave", features: ["sh_heatwave", "shade_x_heatwave"] },
  { id: "sh_heavy_rain", label: "Heavier monsoon", features: ["sh_heavy_rain", "rain_x_heavy_rain"] },
  { id: "sh_oil_price_spike", label: "Oil price spike", features: ["sh_oil_price_spike", "reach_x_oil"] },
  { id: "sh_pandemic", label: "Pandemic", features: ["sh_pandemic", "reach_x_pandemic"] },
  { id: "sh_grid_carbon_spike", label: "Grid carbon spike", features: ["sh_grid_carbon_spike", "solar_x_grid", "ev_x_grid"] },
  { id: "sh_mrt_loop_closure", label: "MRT loop closure", features: ["sh_mrt_loop_closure", "reach_x_mrt_loop"] },
  { id: "sh_haze", label: "Haze", features: ["sh_haze", "solar_x_haze"] },
];

// ---- Reach of one change ---------------------------------------------------------------------

interface Reach {
  /** Share of the area's exposed walking, car travel and trips the change touches (0..1 each). */
  h: number;
  c: number;
  t: number;
  /** Corridors touched and how strongly, kept only for changes that add shade. */
  idx: number[];
  w: number[];
}

type Pt = [number, number];

function boundsOf(g: ModifierGeometry): [number, number, number, number] {
  const pts: Pt[] = g.type === "Point" ? [g.coordinates] : g.type === "LineString" ? g.coordinates : g.coordinates[0] ?? [];
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  }
  return [x0, x1, y0, y1];
}

const families = (e: WorldModifier["effects"]): Record<Family, number> => ({
  rain: e.rainProtectionDelta ?? 0,
  walk: (e.comfortDelta?.walk ?? 0) + (e.safetyDelta?.walk ?? 0),
  cyc: (e.comfortDelta?.cycle ?? 0) + (e.safetyDelta?.cycle ?? 0),
  cyc_reach: e.cycleMaxKmExtension ?? 0,
  car_pen: e.carTimePenaltyMin ?? 0,
  car_cost: (e.costMultiplier?.car ?? 1) - 1,
  bus_wait: -(e.busWaitDeltaMin ?? 0),
  pt_time: 1 - (e.travelTimeMultiplier?.mrt ?? 1) + (1 - (e.travelTimeMultiplier?.bus ?? 1)) + (e.comfortDelta?.mrt ?? 0) + (e.comfortDelta?.bus ?? 0),
  act_time: 1 - (e.travelTimeMultiplier?.cycle ?? 1) + (1 - (e.travelTimeMultiplier?.walk ?? 1)),
});

export interface Featurizer {
  table: AreaTable;
  features: (modifiers: WorldModifier[], shocks?: Shock[]) => PlanFeatures;
}

/** Bind the feature code to one area. Reach of each change is remembered, so re-scoring a plan with one change added is cheap. */
export function makeFeaturizer(table: AreaTable): Featurizer {
  const n = Math.floor(table.edges.length / EDGE_STRIDE);
  const ax = new Float64Array(n), ay = new Float64Array(n), bx = new Float64Array(n), by = new Float64Array(n);
  const wh = new Float64Array(n), wc = new Float64Array(n), wt = new Float64Array(n), room = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * EDGE_STRIDE;
    const a = table.nodes[table.edges[o]], b = table.nodes[table.edges[o + 1]];
    ax[i] = a[0]; ay[i] = a[1]; bx[i] = b[0]; by[i] = b[1];
    wh[i] = table.edges[o + 2] * SHARE_UNIT;
    wc[i] = table.edges[o + 3] * SHARE_UNIT;
    wt[i] = table.edges[o + 4] * SHARE_UNIT;
    room[i] = table.edges[o + 5] * ROOM_UNIT;
  }
  const span = table.endYear - table.startYear + 1;
  const rampAt = (dy: number) => (dy < 0 ? 0 : table.ramp[Math.min(dy, table.ramp.length - 1)]);
  const accFin = new Float64Array(n), accDec = new Float64Array(n);
  const cache = new WeakMap<WorldModifier, Reach>();

  // The engine's own targeting rule: a point change acts on trips that start, end or pass near it;
  // a line or area change acts on the part of each corridor that runs alongside it.
  function reachOf(m: WorldModifier): Reach {
    const hit = cache.get(m);
    if (hit) return hit;
    const g = m.geometry;
    const keep = (m.effects?.shadeDelta ?? 0) !== 0;
    const out: Reach = { h: 0, c: 0, t: 0, idx: [], w: [] };
    const [x0, x1, y0, y1] = boundsOf(g);
    if (Number.isFinite(x0)) {
      const reachKm = g.type === "Point" ? table.pointKm : g.type === "LineString" ? table.lineKm : 0;
      const padLat = reachKm / 110 + 1e-6, padLng = reachKm / 80 + 1e-6;
      const ring = g.type === "Polygon" ? g.coordinates[0] ?? [] : [];
      const near = (p: Pt): number => {
        if (g.type === "Point") return Math.max(0, 1 - distKm(p, g.coordinates) / table.pointKm);
        if (g.type === "LineString") return Math.max(0, 1 - pointToPolylineKm(p, g.coordinates) / table.lineKm);
        return ring.length >= 3 && pointInPolygon(p, ring) ? 1 : 0;
      };
      for (let i = 0; i < n; i++) {
        if (Math.max(ax[i], bx[i]) < x0 - padLng || Math.min(ax[i], bx[i]) > x1 + padLng || Math.max(ay[i], by[i]) < y0 - padLat || Math.min(ay[i], by[i]) > y1 + padLat) continue;
        let w: number;
        if (g.type === "Point") {
          w = Math.max(near([(ax[i] + bx[i]) / 2, (ay[i] + by[i]) / 2]), ENDPOINT_WEIGHT * near([ax[i], ay[i]]), ENDPOINT_WEIGHT * near([bx[i], by[i]]));
        } else {
          let acc = 0;
          for (let s = 0; s < COVERAGE_SAMPLES; s++) {
            const t = (s + 0.5) / COVERAGE_SAMPLES;
            acc += near([ax[i] + (bx[i] - ax[i]) * t, ay[i] + (by[i] - ay[i]) * t]);
          }
          w = acc / COVERAGE_SAMPLES;
        }
        if (w <= AFFECT_THRESHOLD) continue;
        out.h += w * wh[i];
        out.c += w * wc[i];
        out.t += w * wt[i];
        if (keep) {
          out.idx.push(i);
          out.w.push(w);
        }
      }
    }
    cache.set(m, out);
    return out;
  }

  // Value of the access grid at a point (nearest cell; zero outside the grid or with no grid).
  const grid = table.access;
  const gridAt = (layer: number[] | undefined, p: Pt): number => {
    if (!grid || !layer) return 0;
    const i = Math.floor((p[0] - grid.west) / grid.dLng), j = Math.floor((p[1] - grid.south) / grid.dLat);
    if (i < 0 || j < 0 || i >= grid.nx || j >= grid.ny) return 0;
    return (layer[j * grid.nx + i] ?? 0) * GAIN_UNIT;
  };
  // Shelter along a line: the grid value at points spaced one probe length apart, each weighted by the length it stands for.
  const shelterAlong = (line: Pt[]): number => {
    let acc = 0;
    for (let k = 1; k < line.length; k++) {
      const a = line[k - 1], b = line[k];
      const m = distKm(a, b) * 1000;
      const steps = Math.max(1, Math.round(m / SHELTER_PROBE_M));
      for (let s2 = 0; s2 < steps; s2++) {
        const t = (s2 + 0.5) / steps;
        acc += gridAt(grid?.shelter, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]) * (m / steps / SHELTER_PROBE_M);
      }
    }
    return acc;
  };

  function features(modifiers: WorldModifier[], shocks: Shock[] = []): PlanFeatures {
    const x = new Array<number>(FEATURE_NAMES.length).fill(0);
    const add = (name: string, v: number) => {
      if (name in IDX) x[IDX[name]] += v;
    };
    const touched: number[] = [];
    let activeSum = 0, activeMax = 0;

    for (const m of modifiers) {
      const e = m.effects ?? {};
      const built = Number(m.metadata?.builtYear) || table.startYear;
      const fin = rampAt(table.endYear - built);
      let dec = 0;
      for (let y = table.startYear; y <= table.endYear; y++) dec += rampAt(y - built);
      dec /= span;
      const active = Math.max(0, Math.min(span, table.endYear - built + 1));
      activeSum += active;
      activeMax = Math.max(activeMax, active);

      const size = measure(m.geometry);
      add("n_changes", 1);
      add(`n_${kindOf(m)}`, 1);
      add("length_m", m.geometry.type === "LineString" ? size.lengthM : 0);
      add("area_m2", size.areaM2);
      add("capex_usd", Number(m.economics?.capexUsd) || 0);

      const r = reachOf(m);
      const fam = families(e);
      const shade = e.shadeDelta ?? 0;
      let travel = shade !== 0;
      if (shade) {
        add("shade_h_fin", shade * fin * r.h);
        add("shade_h_dec", shade * dec * r.h);
        for (let k = 0; k < r.idx.length; k++) {
          const i = r.idx[k];
          if (accFin[i] === 0 && accDec[i] === 0) touched.push(i);
          accFin[i] += shade * fin * r.w[k];
          accDec[i] += shade * dec * r.w[k];
        }
      }
      for (const f of FAMILIES) {
        const v = fam[f];
        if (!v) continue;
        travel = true;
        add(`${f}_h_fin`, v * fin * r.h);
        add(`${f}_c_dec`, v * dec * r.c);
        add(`${f}_t_dec`, v * dec * r.t);
      }
      // Access changes act through the residents around them, not through the corridors.
      if (e.accessNode && m.geometry.type === "Point") {
        const fam2 = e.accessNode === "rail" ? "rail" : "stop";
        const v = gridAt(e.accessNode === "rail" ? grid?.rail : grid?.stop, m.geometry.coordinates);
        add(`${fam2}_gain_fin`, v * fin);
        add(`${fam2}_gain_dec`, v * dec);
        travel = true;
      }
      if (m.geometry.type === "LineString" && ((e.rainProtectionDelta ?? 0) > 0 || shade > 0)) {
        const v = shelterAlong(m.geometry.coordinates) * Math.min(1, Math.max(e.rainProtectionDelta ?? 0, shade) / SHELTER_FULL_COVER);
        add("shelter_gain_fin", v * fin);
        add("shelter_gain_dec", v * dec);
      }
      if (travel) {
        add("reach_h_fin", fin * r.h);
        add("reach_c_dec", dec * r.c);
      }

      const solar = (e.solarAnnualKWhDelta ?? 0) / 1000, ev = e.chargingCapacityKWDelta ?? 0, battery = e.batteryCapacityKWhDelta ?? 0;
      add("solar_mwh_fin", solar * fin);
      add("solar_mwh_dec", solar * dec);
      add("ev_kw_fin", ev * fin);
      add("ev_kw_dec", ev * dec);
      add("battery_kwh", battery);
      if (!travel && !solar && !ev && !battery) add("n_inert", 1);
    }

    // Shade cannot pass full cover: two rows of trees on one street add less than their sum.
    for (const i of touched) {
      x[IDX.shade_cap_fin] += wh[i] * Math.min(room[i], accFin[i]);
      x[IDX.shade_cap_dec] += wh[i] * Math.min(room[i], accDec[i]);
      accFin[i] = 0;
      accDec[i] = 0;
    }

    x[IDX.years_active_max] = activeMax;
    x[IDX.years_active_mean] = modifiers.length ? activeSum / modifiers.length : 0;
    x[IDX.ev_solar_pair] = x[IDX.solar_mwh_dec] > 0 ? x[IDX.ev_kw_dec] : 0;

    for (const s of shocks) if (`sh_${s.type}` in IDX) x[IDX[`sh_${s.type}`]] = 1;
    x[IDX.shade_x_heatwave] = x[IDX.shade_cap_dec] * x[IDX.sh_heatwave];
    x[IDX.rain_x_heavy_rain] = x[IDX.rain_t_dec] * x[IDX.sh_heavy_rain];
    x[IDX.solar_x_grid] = x[IDX.solar_mwh_dec] * x[IDX.sh_grid_carbon_spike];
    x[IDX.solar_x_haze] = x[IDX.solar_mwh_dec] * x[IDX.sh_haze];
    x[IDX.ev_x_grid] = x[IDX.ev_kw_dec] * x[IDX.sh_grid_carbon_spike];
    x[IDX.reach_x_pandemic] = x[IDX.reach_c_dec] * x[IDX.sh_pandemic];
    x[IDX.reach_x_oil] = x[IDX.reach_c_dec] * x[IDX.sh_oil_price_spike];
    x[IDX.reach_x_mrt_loop] = x[IDX.reach_c_dec] * x[IDX.sh_mrt_loop_closure];
    return x;
  }

  return { table, features };
}
