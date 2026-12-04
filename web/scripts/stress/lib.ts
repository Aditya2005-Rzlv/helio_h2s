// Shared helpers for the HELIOS decision-engine stress test (TEST ONLY — reads the engine, never edits it).
// Every script in this folder is run from web:  npx tsx scripts/stress/<file>.ts
// Parameter perturbation works by mutating the IN-MEMORY copies of the imported assumption JSON
// (the engine holds references to those objects). No file on disk is changed.

import { promises as fs } from "fs";
import path from "path";
import { loadBaselineWorld } from "@/lib/compass/world/buildWorld";
import { simulateTimeline, evaluateWorld, clearBaselineCache } from "@/lib/compass/world/simulateTimeline";
import { cloneWorld, applyModifier, affectedEdgeWeights } from "@/lib/compass/world/modifiers";
import { modeShares, MODES, setParamOverrides } from "@/lib/compass/world/agentChoice";
import { policyYear, applyPolicyToWorld, type PathwayId } from "@/lib/compass/policy/applyPolicy";
import { buildModifier } from "@/lib/compass/flow/scenario";
import { buildKindModifier, type ModifierKind } from "@/lib/next/kinds";
import type { WorldState, WorldModifier, ModifierGeometry, Mode, Shock, CorridorEdge } from "@/lib/compass/world/types";
import mc from "@/data/assumptions/mode_choice.json";
import cal from "@/data/assumptions/calibrated/mode_choice_calibrated.json";
import wd from "@/data/assumptions/world_defaults.json";
import pathways from "@/data/policy/singapore_green_plan_pathways.json";
import fin from "@/data/assumptions/finance.json";

export { MODES, simulateTimeline, evaluateWorld, clearBaselineCache, cloneWorld, applyModifier, affectedEdgeWeights, modeShares, loadBaselineWorld, policyYear, applyPolicyToWorld };
export type { WorldState, WorldModifier, ModifierGeometry, Mode, Shock, CorridorEdge, PathwayId };

export const START = 2026;
export const END = 2036;
export const OUT_DIR = path.join(process.cwd(), "scripts", "stress", "out");

// ---------- seeded randomness ----------
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- output ----------
export function mdTable(headers: string[], rows: (string | number | null)[][]): string {
  const f = (v: string | number | null) => (v === null || v === undefined ? "—" : String(v));
  return [`| ${headers.join(" | ")} |`, `| ${headers.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(f).join(" | ")} |`)].join("\n");
}
export async function writeOut(name: string, text: string, json?: unknown) {
  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(path.join(OUT_DIR, `${name}.md`), text);
  if (json !== undefined) await fs.writeFile(path.join(OUT_DIR, `${name}.json`), JSON.stringify(json, null, 1));
  console.log(text);
}
export const r = (x: number, d = 2) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : x);
export const pct = (x: number, d = 1) => (Number.isFinite(x) ? `${r(x * 100, d)}%` : String(x));

// ---------- geometry ----------
const KM_LAT = 111.32;
const kmLng = (lat: number) => KM_LAT * Math.cos((lat * Math.PI) / 180);
export type LL = [number, number]; // [lng, lat]
export function pointGeom(p: LL): ModifierGeometry { return { type: "Point", coordinates: p }; }
/** A straight line of `lengthKm`, centred on the midpoint of a→b, pointing along a→b. */
export function lineAlong(a: LL, b: LL, lengthKm?: number): ModifierGeometry {
  if (lengthKm === undefined) return { type: "LineString", coordinates: [a, b] };
  const mid: LL = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const dx = (b[0] - a[0]) * kmLng(mid[1]);
  const dy = (b[1] - a[1]) * KM_LAT;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const h = lengthKm / 2;
  return { type: "LineString", coordinates: [[mid[0] - (ux * h) / kmLng(mid[1]), mid[1] - (uy * h) / KM_LAT], [mid[0] + (ux * h) / kmLng(mid[1]), mid[1] + (uy * h) / KM_LAT]] };
}
/** Axis-aligned square of side `sideKm` centred on c. */
export function squareAt(c: LL, sideKm: number): ModifierGeometry {
  const hx = sideKm / 2 / kmLng(c[1]), hy = sideKm / 2 / KM_LAT;
  const ring: LL[] = [[c[0] - hx, c[1] - hy], [c[0] + hx, c[1] - hy], [c[0] + hx, c[1] + hy], [c[0] - hx, c[1] + hy], [c[0] - hx, c[1] - hy]];
  return { type: "Polygon", coordinates: [ring] };
}
export function edgeEnds(world: WorldState, e: CorridorEdge): [LL, LL] {
  const nb = nodeIndex(world);
  const f = nb.get(e.from)!, t = nb.get(e.to)!;
  return [[f.lng, f.lat], [t.lng, t.lat]];
}
const nodeIdxCache = new WeakMap<object, Map<string, WorldState["nodes"][number]>>();
export function nodeIndex(world: WorldState) {
  let m = nodeIdxCache.get(world.nodes);
  if (!m) { m = new Map(world.nodes.map((n) => [n.id, n])); nodeIdxCache.set(world.nodes, m); }
  return m;
}

// ---------- change kinds, built exactly as the app builds them ----------
export const KIND_CAPS: Record<string, string[]> = {
  trees: ["adds_shade"], cycle_lane: ["allows_cycling"], covered_walkway: ["rain_protection", "walk_link"], walk_link: ["walk_link"],
  car_free: ["restricts_cars"], bus_priority: ["better_bus"], link_bridge: ["faster_cycle", "walk_link"], solar: ["solar_canopy"],
  ev_charging: ["ev_charging"], battery: ["battery"],
}; // copied from lib/next/chat.ts KIND_CAPS (not exported there)
export const PRESET_KINDS = ["bus_stop", "mobility_hub", "road_to_green", "congestion_zone", "mrt_station", "rooftop_farm", "new_road"];
let idSeq = 0;
export function make(kind: string, geometry: ModifierGeometry, builtYear = START, id?: string): WorldModifier {
  const caps = KIND_CAPS[kind];
  const m = caps
    ? { ...buildModifier({ geometry, capabilityIds: caps, costTier: "med", builtYear }), kind }
    : buildKindModifier(kind as ModifierKind, geometry, builtYear);
  m.id = id ?? `st_${kind}_${++idSeq}`; // deterministic ids (the app's ids carry Date.now())
  return m;
}
/** Scale every effect of a modifier by k (multipliers scale their deviation from 1). Capex untouched. */
export function scaleEffects(mod: WorldModifier, k: number): WorldModifier {
  const e = mod.effects;
  const rec = (x: Partial<Record<Mode, number>> | undefined, dev: boolean) => {
    if (!x) return x;
    const o: Partial<Record<Mode, number>> = {};
    for (const [m, v] of Object.entries(x) as [Mode, number][]) o[m] = dev ? 1 + (v - 1) * k : v * k;
    return o;
  };
  const s = (v: number | undefined) => (v === undefined ? undefined : v * k);
  return { ...mod, effects: { ...e, shadeDelta: s(e.shadeDelta), rainProtectionDelta: s(e.rainProtectionDelta), carTimePenaltyMin: s(e.carTimePenaltyMin), busWaitDeltaMin: s(e.busWaitDeltaMin), cycleMaxKmExtension: s(e.cycleMaxKmExtension), comfortDelta: rec(e.comfortDelta, false), safetyDelta: rec(e.safetyDelta, false), travelTimeMultiplier: rec(e.travelTimeMultiplier, true), costMultiplier: rec(e.costMultiplier, true), solarAnnualKWhDelta: s(e.solarAnnualKWhDelta), batteryCapacityKWhDelta: s(e.batteryCapacityKWhDelta), chargingCapacityKWDelta: s(e.chargingCapacityKWDelta) } };
}

// ---------- measured landmarks in a world ----------
export function landmarks(world: WorldState) {
  const stops = world.nodes.filter((n) => n.type === "mrt_station" || n.type === "bus_stop");
  const byFoot = [...stops].sort((a, b) => (b.attrs.footfallDaily ?? 0) - (a.attrs.footfallDaily ?? 0));
  const byTrips = [...world.edges].sort((a, b) => b.totalTripsDaily - a.totalTripsDaily);
  const busStops = byFoot.filter((n) => n.type === "bus_stop");
  const cycleRange = world.edges.filter((e) => e.distKm >= 1 && e.distKm <= 5).map((e) => ({ e, car: modeShares(e).car * e.totalTripsDaily })).sort((a, b) => b.car - a.car);
  const heat = [...world.edges].sort((a, b) => b.totalTripsDaily * b.distKm * b.attrs.heatExposure * (1 - b.attrs.shadeScore) - a.totalTripsDaily * a.distKm * a.attrs.heatExposure * (1 - a.attrs.shadeScore));
  return { byFoot, busStops, byTrips, cycleRange: cycleRange.map((x) => x.e), heat };
}

// ---------- evaluation ----------
export interface Totals { trips: Record<Mode, number>; total: number; pkm: Record<Mode, number> }
function totals(edges: CorridorEdge[], filter?: Set<string>): Totals {
  const trips: any = { car: 0, bus: 0, mrt: 0, walk: 0, cycle: 0 }, pkm: any = { car: 0, bus: 0, mrt: 0, walk: 0, cycle: 0 };
  let total = 0;
  for (const e of edges) {
    if (filter && !filter.has(e.id)) continue;
    const s = modeShares(e);
    for (const m of MODES) { trips[m] += s[m] * e.totalTripsDaily; pkm[m] += s[m] * e.totalTripsDaily * e.distKm; }
    total += e.totalTripsDaily;
  }
  return { trips, total, pkm };
}
/**
 * Long-run ("everyone has adapted") comparison at one year: the same world with and without the
 * modifiers, adoption ramp forced to 100%. Unrounded. `affected` = corridors with weight ≥ minW.
 */
export function staticEval(world: WorldState, mods: WorldModifier[], opts: { pathway?: PathwayId; year?: number; minW?: number } = {}) {
  const pathway = opts.pathway ?? "frozen";
  const year = opts.year ?? START;
  const py = policyYear(pathway, year);
  const base = cloneWorld(world, year); applyPolicyToWorld(base, py);
  const scen = cloneWorld(world, year); applyPolicyToWorld(scen, py);
  const affected = new Set<string>();
  for (const m of mods) {
    const full = { ...m, metadata: { ...m.metadata, builtYear: year - 50 } }; // ramp → 1.0
    applyModifier(scen, full, year);
    for (const [id, w] of affectedEdgeWeights(world, m)) if (w >= (opts.minW ?? 0.05)) affected.add(id);
  }
  return { base: totals(base.edges), scen: totals(scen.edges), baseAff: totals(base.edges, affected), scenAff: totals(scen.edges, affected), affectedEdges: affected.size, baseWorld: base, scenWorld: scen };
}
export interface Headline { co2: number; netCo2: number; heatPct: number; tripsShifted: number; dCar: number; dBus: number; dMrt: number; dWalk: number; dCycle: number; capex: number; costPerT: number | null; bcr: number | null; welfarePv: number; socialNpv: number; affected: number; density: number }
export function headline(world: WorldState, mods: WorldModifier[], o: { start?: number; end?: number; pathway?: PathwayId; shocks?: Shock[]; ev?: number } = {}): Headline {
  const res = simulateTimeline(world, mods, o.start ?? START, o.end ?? END, o.pathway ?? "target_achieved", o.shocks ?? [], "base", o.ev);
  const s = res.summary;
  const capex = mods.reduce((a, m) => a + m.economics.capexUsd, 0);
  return { co2: s.cumulativeCO2AvoidedTonnes, netCo2: s.netCO2AvoidedTonnes, heatPct: s.heatExposureReducedPct, tripsShifted: s.tripsShiftedPerDay, dCar: s.modeShareChange.car ?? 0, dBus: s.modeShareChange.bus ?? 0, dMrt: s.modeShareChange.mrt ?? 0, dWalk: s.modeShareChange.walk ?? 0, dCycle: s.modeShareChange.cycle ?? 0, capex, costPerT: s.costPerTonneUsd, bcr: s.benefitCostRatio ?? null, welfarePv: s.userBenefitPvUsd ?? 0, socialNpv: s.socialNpvUsd, affected: res.affectedEdges,
    // the optimiser's own objective (suggestModifiers.ts): (CO2 + 15·heat%) per US$M of capex
    density: capex > 0 ? (s.cumulativeCO2AvoidedTonnes + 15 * s.heatExposureReducedPct) / (capex / 1e6) : 0 };
}

// ---------- parameter perturbation (in-memory only) ----------
const M: any = mc, RT: any = (cal as any).runtime, WD: any = wd, PW: any = pathways, FIN: any = fin;
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const ORIG = { mc: clone(M), asc: clone(RT.asc_nested), pa: clone(RT.pa_delta_relative), paAll: clone(RT.pa_delta_relative_all ?? {}), ramp: clone(WD.economics.adoption_ramp.value), pw: clone(PW.pathways), carbon: clone(FIN.carbon_price_usd_per_t.trajectory), lam: { ...RT.lambda } };
type Setter = (f: number) => void;
const scaleObj = (target: any, orig: any, f: number, keys?: string[]) => { for (const k of keys ?? Object.keys(orig)) target[k] = orig[k] * f; };
const scalePa = (f: number) => {
  for (const [pa, o] of Object.entries(ORIG.pa) as [string, any][]) for (const m of MODES) RT.pa_delta_relative[pa][m] = o[m] * f;
  for (const [pa, o] of Object.entries(ORIG.paAll) as [string, any][]) for (const m of MODES) RT.pa_delta_relative_all[pa][m] = o[m] * f;
};
let lamOverride: { lambdaPt?: number; lambdaActive?: number } = {};
/** Engine-side parameters (what the model "knows"). `kind` = fitted | literature | assumed. */
export const ENGINE_PARAMS: { name: string; kind: string; set: Setter }[] = [
  ...["time_per_min", "cost_per_usd", "heat", "rain", "comfort", "safety"].map((b) => ({ name: `beta.${b}`, kind: b === "time_per_min" || b === "cost_per_usd" ? "literature" : "assumed", set: (f: number) => { M.betas[b].value = ORIG.mc.betas[b].value * f; } })),
  ...(["car", "bus", "mrt", "walk", "cycle"] as Mode[]).map((m) => ({ name: `asc.${m}`, kind: "fitted", set: (f: number) => { RT.asc_nested[m] = ORIG.asc[m] * f; } })),
  { name: "pa_constants(all)", kind: "fitted", set: scalePa },
  { name: "lambda.pt", kind: "literature", set: (f) => { lamOverride.lambdaPt = Math.min(1, ORIG.lam.pt * f); } },
  { name: "lambda.active", kind: "literature", set: (f) => { lamOverride.lambdaActive = Math.min(1, ORIG.lam.active * f); } },
  ...(["car", "bus", "mrt", "walk", "cycle"] as Mode[]).map((m) => ({ name: `speed.${m}`, kind: "assumed", set: (f: number) => { M.speed_kmh[m] = ORIG.mc.speed_kmh[m] * f; } })),
  { name: "car_cost_per_km", kind: "assumed", set: (f) => { M.cost_per_km_usd.car = ORIG.mc.cost_per_km_usd.car * f; } },
  { name: "car_fixed_cost", kind: "assumed", set: (f) => { M.fixed_cost_usd.car = ORIG.mc.fixed_cost_usd.car * f; } },
  { name: "pt_fares", kind: "assumed", set: (f) => { for (const m of ["bus", "mrt"]) { M.cost_per_km_usd[m] = ORIG.mc.cost_per_km_usd[m] * f; M.fixed_cost_usd[m] = ORIG.mc.fixed_cost_usd[m] * f; } } },
  { name: "walk_max_km", kind: "assumed", set: (f) => { M.walk_max_km = ORIG.mc.walk_max_km * f; } },
  { name: "cycle_max_km", kind: "assumed", set: (f) => { M.cycle_max_km = ORIG.mc.cycle_max_km * f; } },
  { name: "infeasible_penalty", kind: "assumed", set: (f) => { M.infeasible_penalty = ORIG.mc.infeasible_penalty * f; } },
  { name: "exposure_weights", kind: "assumed", set: (f) => scaleObj(M.exposure_weight_by_mode, ORIG.mc.exposure_weight_by_mode, f) },
  { name: "comfort_weights", kind: "assumed", set: (f) => scaleObj(M.comfort_weight_by_mode, ORIG.mc.comfort_weight_by_mode, f) },
  { name: "safety_weights", kind: "assumed", set: (f) => scaleObj(M.safety_weight_by_mode, ORIG.mc.safety_weight_by_mode, f) },
  { name: "adoption_ramp", kind: "assumed", set: (f) => { ORIG.ramp.forEach((v: number, i: number) => { WD.economics.adoption_ramp.value[i] = Math.min(1, v * f); }); } },
  { name: "car_EF_path", kind: "policy", set: (f) => { for (const id of Object.keys(ORIG.pw)) PW.pathways[id].car_ef_gpkm = ORIG.pw[id].car_ef_gpkm.map((v: number) => v * f); } },
  { name: "grid_factor_path", kind: "policy", set: (f) => { for (const id of Object.keys(ORIG.pw)) PW.pathways[id].grid_kgco2_per_kwh = ORIG.pw[id].grid_kgco2_per_kwh.map((v: number) => v * f); } },
  { name: "carbon_price", kind: "policy", set: (f) => { for (const k of Object.keys(ORIG.carbon)) FIN.carbon_price_usd_per_t.trajectory[k] = ORIG.carbon[k] * f; } },
];
/** World-side inputs (per-corridor attributes the engine reads from the frozen world). */
export const WORLD_PARAMS: { name: string; kind: string; apply: (e: CorridorEdge, f: number) => void }[] = [
  { name: "edge.heatExposure", kind: "measured-derived", apply: (e, f) => { e.attrs.heatExposure = Math.min(1, e.attrs.heatExposure * f); } },
  { name: "edge.shadeScore", kind: "proxy", apply: (e, f) => { e.attrs.shadeScore = Math.min(1, e.attrs.shadeScore * f); } },
  { name: "edge.rainExposure", kind: "assumed", apply: (e, f) => { e.attrs.rainExposure = Math.min(1, e.attrs.rainExposure * f); } },
  { name: "edge.comfortScore", kind: "assumed", apply: (e, f) => { e.attrs.comfortScore = Math.min(1, e.attrs.comfortScore * f); } },
  { name: "edge.safetyScore", kind: "assumed", apply: (e, f) => { e.attrs.safetyScore = Math.min(1, e.attrs.safetyScore * f); } },
  // WAIT (access/wait minutes) is copied into a private const inside agentChoice.ts and cannot be reached
  // from outside; the bus and car values are emulated exactly through the per-edge additive terms.
  { name: "bus_wait_min(5.8)", kind: "measured", apply: (e, f) => { e.attrs.busWaitDeltaMin += 5.8 * (f - 1); } },
  { name: "car_access_min(4)", kind: "assumed", apply: (e, f) => { e.attrs.carTimePenaltyMin += 4 * (f - 1); } },
  { name: "total_demand(pt_share 0.65)", kind: "proxy", apply: (e, f) => { e.totalTripsDaily *= f; } },
];
export const ALL_PARAM_NAMES = [...ENGINE_PARAMS.map((p) => p.name), ...WORLD_PARAMS.map((p) => p.name)];
export function resetParams() {
  for (const p of ENGINE_PARAMS) p.set(1);
  lamOverride = {};
  setParamOverrides({});
  clearBaselineCache();
}
/** Apply multiplicative factors (name → factor); returns the world to simulate with. Call resetParams() after. */
export function withParams(world: WorldState, factors: Record<string, number>): WorldState {
  resetParams();
  for (const p of ENGINE_PARAMS) if (factors[p.name] !== undefined) p.set(factors[p.name]);
  setParamOverrides(lamOverride);
  const wp = WORLD_PARAMS.filter((p) => factors[p.name] !== undefined);
  if (!wp.length) return world;
  const w = cloneWorld(world, world.year);
  for (const e of w.edges) for (const p of wp) p.apply(e, factors[p.name]);
  return w;
}

// ---------- rank statistics ----------
export function ranks(xs: number[]): number[] { // 1 = best (largest); average ranks for ties
  const idx = xs.map((x, i) => ({ x, i })).sort((a, b) => b.x - a.x);
  const out = new Array(xs.length).fill(0);
  let i = 0;
  while (i < idx.length) { let j = i; while (j + 1 < idx.length && idx[j + 1].x === idx[i].x) j++; const avg = (i + j) / 2 + 1; for (let k = i; k <= j; k++) out[idx[k].i] = avg; i = j + 1; }
  return out;
}
export function spearman(a: number[], b: number[]): number {
  const ra = ranks(a), rb = ranks(b);
  const n = a.length, ma = ra.reduce((s, x) => s + x, 0) / n, mb = rb.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (ra[i] - ma) * (rb[i] - mb); da += (ra[i] - ma) ** 2; db += (rb[i] - mb) ** 2; }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : NaN;
}
export const topK = (xs: number[], k: number) => xs.map((x, i) => ({ x, i })).sort((a, b) => b.x - a.x || a.i - b.i).slice(0, k).map((o) => o.i);
export const quantile = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]; };

/** The fixed candidate-plan set used for ranking tests (12 plans, sited on measured landmarks). */
export function candidatePlans(world: WorldState): { name: string; mods: WorldModifier[] }[] {
  const L = landmarks(world);
  const n1 = L.byFoot[0], bs = L.busStops[0] ?? n1;
  const e1 = L.byTrips[0], ec = L.cycleRange[0] ?? e1, eh = L.heat[0];
  const p = (n: { lng: number; lat: number }): LL => [n.lng, n.lat];
  const ln = (e: CorridorEdge) => lineAlong(...edgeEnds(world, e));
  const P = (name: string, kind: string, g: ModifierGeometry) => ({ name, mods: [make(kind, g, START, `plan_${name}`)] });
  return [
    P("bus_stop@busiest_stop", "bus_stop", pointGeom(p(bs))),
    P("bus_priority@busiest_corridor", "bus_priority", ln(e1)),
    P("cycle_lane@top_cycle_corridor", "cycle_lane", ln(ec)),
    P("covered_walkway@hottest_corridor", "covered_walkway", ln(eh)),
    P("trees@hottest_corridor", "trees", ln(eh)),
    P("car_light@busiest_corridor", "car_free", ln(e1)),
    P("congestion_zone_1km@busiest_node", "congestion_zone", squareAt(p(n1), 1)),
    P("mobility_hub@busiest_node", "mobility_hub", pointGeom(p(n1))),
    P("road_to_green@busiest_corridor", "road_to_green", ln(e1)),
    P("solar@busiest_node", "solar", pointGeom(p(n1))),
    P("ev_hub@busiest_node", "ev_charging", pointGeom(p(n1))),
    P("link_bridge@top_cycle_corridor", "link_bridge", ln(ec)),
  ];
}
