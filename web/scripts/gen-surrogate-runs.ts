// gen-surrogate-runs.ts: training runs for the fast model (lib/next/surrogate.ts).
//
// Run: npx tsx scripts/gen-surrogate-runs.ts [--n 1500] [--groups 30] [--seed 20261129]
// No server and no browser: the engine is called directly, as the simulate route calls it.
//
// For one area it samples plans (none to eight changes, drawn from the area's real candidate
// changes and from other kinds, sizes, places and build years, with none, one or two preset shocks),
// runs each through the engine, and writes one row per plan: the plan's features and the three
// figures the search reads. It also writes sets of "the same plan plus each candidate in turn",
// kept out of training, to score the model on the choice the search actually makes.
//
// Output (ml/surrogate/work/, not committed): runs.jsonl, meta.json, plans_sample.json.

import { promises as fs } from "fs";
import path from "path";
import { candidateSites, areaDataFromWorld, readMetrics, METRIC_IDS, type Candidate, type AreaCorridor, type MetricId } from "../lib/next/autopilot";
import { loadBaselineWorld } from "../lib/compass/world/buildWorld";
import { simulateTimeline } from "../lib/compass/world/simulateTimeline";
import { modeShares } from "../lib/compass/world/agentChoice";
import { buildModifier, SHOCK_PRESETS } from "../lib/compass/flow/scenario";
import { buildKindModifier, type ModifierKind } from "../lib/next/kinds";
import { squareAt, distM, type LngLat } from "../lib/next/geo";
import { makeFeaturizer, FEATURE_NAMES, FACTOR_GROUPS, EDGE_STRIDE, SHELTER_PROBE_M, type AreaTable, type AccessGrid } from "../lib/next/surrogateFeatures";
import { accessContext, accessEffect } from "../lib/compass/world/access";
import type { Shock, WorldModifier, WorldState } from "../lib/compass/world/types";
import wd from "../data/assumptions/world_defaults.json";

const AREA = "jurong_east";
const ACCESS_GRID_M = 250;
const START_YEAR = 2026, END_YEAR = 2036;
const PATHWAY = "target_achieved" as const;
const EV_DISPLACEMENT = "base" as const;
const CANDIDATE_YEAR = START_YEAR + 1;
const OUT_DIR = path.resolve(__dirname, "../../ml/surrogate/work");

const arg = (name: string, fallback: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && Number.isFinite(Number(process.argv[i + 1])) ? Number(process.argv[i + 1]) : fallback;
};
const N_PLANS = arg("n", 1500), N_GROUPS = arg("groups", 30), SEED = arg("seed", 20261129);

// ---- Seeded random numbers (mulberry32) --------------------------------------------------------
let state = SEED >>> 0;
function rand(): number {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (lo: number, hi: number) => lo + (hi - lo) * rand();
const int = (lo: number, hi: number) => Math.floor(between(lo, hi + 1));
const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
function weighted<T>(options: [T, number][]): T {
  let r = rand() * options.reduce((s, o) => s + o[1], 0);
  for (const [v, w] of options) if ((r -= w) <= 0) return v;
  return options[options.length - 1][0];
}

// ---- Area table --------------------------------------------------------------------------------

/**
 * What a station, a stop or a short covered walkway is worth at each grid point, from the access
 * model: the fall in the residents' car share with that one thing added and nothing else.
 */
function accessGrid(world: WorldState): AccessGrid | undefined {
  const ctx = accessContext(world.districtId);
  if (!ctx || !ctx.cells.length) return undefined;
  const lngs = ctx.cells.map((c) => c.lng), lats = ctx.cells.map((c) => c.lat);
  const pad = 0.004;
  const west = Math.min(...lngs) - pad, south = Math.min(...lats) - pad;
  const dLat = ACCESS_GRID_M / 110_574, dLng = ACCESS_GRID_M / (111_320 * Math.cos((south * Math.PI) / 180));
  const nx = Math.ceil((Math.max(...lngs) + pad - west) / dLng), ny = Math.ceil((Math.max(...lats) + pad - south) / dLat);
  const rail: number[] = [], stop: number[] = [], shelter: number[] = [];
  const drop = (added: Parameters<typeof accessEffect>[1]) => Math.max(0, Math.round(-accessEffect(ctx, added).changePp.car * 1000));
  const half = SHELTER_PROBE_M / 2 / (111_320 * Math.cos((south * Math.PI) / 180));
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const at: [number, number] = [Number((west + (i + 0.5) * dLng).toFixed(6)), Number((south + (j + 0.5) * dLat).toFixed(6))];
      rail.push(drop({ stations: [at], stops: [] }));
      stop.push(drop({ stations: [], stops: [at] }));
      shelter.push(drop({ stations: [], stops: [], shelters: [{ line: [[at[0] - half, at[1]], [at[0] + half, at[1]]], strength: 1 }] }));
    }
  return { west: Number(west.toFixed(6)), south: Number(south.toFixed(6)), dLng, dLat, nx, ny, rail, stop, shelter };
}

function areaTable(world: WorldState): AreaTable {
  const nodeById = new Map(world.nodes.map((n) => [n.id, n]));
  const index = new Map<string, number>();
  const nodes: [number, number][] = [];
  const nodeIndex = (id: string) => {
    let i = index.get(id);
    if (i == null) {
      const n = nodeById.get(id)!;
      i = nodes.length;
      index.set(id, i);
      nodes.push([Number(n.lng.toFixed(6)), Number(n.lat.toFixed(6))]);
    }
    return i;
  };
  const rows: { a: string; b: string; h: number; c: number; t: number; room: number }[] = [];
  for (const e of world.edges) {
    if (!nodeById.has(e.from) || !nodeById.has(e.to)) continue;
    const s = modeShares(e);
    rows.push({ a: e.from, b: e.to, h: (s.walk + s.cycle) * e.totalTripsDaily * e.distKm * e.attrs.heatExposure, c: s.car * e.totalTripsDaily * e.distKm, t: e.totalTripsDaily, room: Math.round((1 - e.attrs.shadeScore) * 1000) });
  }
  const total = (k: "h" | "c" | "t") => rows.reduce((s, r) => s + r[k], 0) || 1;
  const th = total("h"), tc = total("c"), tt = total("t");
  const edges: number[] = [];
  for (const r of rows) {
    const h = Math.round((r.h / th) * 1e7), c = Math.round((r.c / tc) * 1e7), t = Math.round((r.t / tt) * 1e7);
    if (h + c + t === 0) continue;
    edges.push(nodeIndex(r.a), nodeIndex(r.b), h, c, t, r.room);
  }
  const reach = (wd as any).modifier_reach;
  return {
    districtId: world.districtId,
    startYear: START_YEAR,
    endYear: END_YEAR,
    ramp: (wd as any).economics.adoption_ramp.value,
    pointKm: reach.point_radius_km.value,
    lineKm: reach.line_buffer_km.value,
    nodes,
    edges,
  };
}

// ---- Plan sampler ------------------------------------------------------------------------------

const CAPS: Partial<Record<ModifierKind, string[]>> = {
  trees: ["adds_shade"], covered_walkway: ["rain_protection", "walk_link"], cycle_lane: ["allows_cycling"], walk_link: ["walk_link"],
  car_free: ["restricts_cars"], bus_priority: ["better_bus"], link_bridge: ["faster_cycle"], solar: ["solar_canopy"], ev_charging: ["ev_charging"], battery: ["battery"],
};
const LINE_M: Partial<Record<ModifierKind, [number, number]>> = {
  trees: [200, 1200], covered_walkway: [150, 600], road_to_green: [300, 1000], cycle_lane: [400, 2000], walk_link: [150, 600],
  car_free: [200, 800], bus_priority: [500, 2500], link_bridge: [100, 400], new_road: [200, 1500],
};
const KIND_WEIGHTS: [ModifierKind | "ev_solar_hub", number][] = [
  ["trees", 5], ["covered_walkway", 3], ["road_to_green", 3], ["cycle_lane", 3], ["walk_link", 1.5], ["car_free", 1.5], ["bus_priority", 2], ["link_bridge", 1.5],
  ["solar", 3], ["ev_charging", 2.5], ["ev_solar_hub", 1.5], ["battery", 0.7], ["bus_stop", 2], ["mobility_hub", 1.5], ["congestion_zone", 1], ["rooftop_farm", 1], ["new_road", 2],
];

const lerp = (a: LngLat, b: LngLat, t: number): LngLat => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
function stretch(c: AreaCorridor, lengthM: number, at: number): WorldModifier["geometry"] {
  const total = Math.max(1, distM(c.fromPos, c.toPos));
  const half = Math.min(1, lengthM / total) / 2;
  const mid = Math.min(1 - half, Math.max(half, at));
  return { type: "LineString", coordinates: [lerp(c.fromPos, c.toPos, mid - half), lerp(c.fromPos, c.toPos, mid + half)] };
}

function scaleEnergy(m: WorldModifier, k: number): WorldModifier {
  const e = { ...m.effects };
  if (e.solarAnnualKWhDelta) e.solarAnnualKWhDelta = Math.round(e.solarAnnualKWhDelta * k);
  if (e.chargingCapacityKWDelta) e.chargingCapacityKWDelta = Math.round(e.chargingCapacityKWDelta * k);
  if (e.batteryCapacityKWhDelta) e.batteryCapacityKWhDelta = Math.round(e.batteryCapacityKWhDelta * k);
  return { ...m, effects: e, economics: { ...m.economics, capexUsd: Math.round(m.economics.capexUsd * k), annualOpexUsd: Math.round(m.economics.annualOpexUsd * k) } };
}

function variedChange(corridors: AreaCorridor[], roofs: { pos: LngLat }[]): WorldModifier {
  const kind = weighted(KIND_WEIGHTS);
  const year = int(START_YEAR, END_YEAR - 3);
  const c = pick(corridors);
  let m: WorldModifier;
  if (kind === "ev_solar_hub") {
    m = scaleEnergy(buildModifier({ geometry: { type: "Point", coordinates: lerp(c.fromPos, c.toPos, pick([0, 0.5, 1])) }, capabilityIds: ["ev_charging", "solar_canopy", "battery"], costTier: "med", builtYear: year }), pick([0.5, 1, 2]));
    return { ...m, kind: "ev_charging" };
  }
  const line = LINE_M[kind];
  if (line) {
    const geometry = stretch(c, between(line[0], line[1]), rand());
    m = CAPS[kind] ? buildModifier({ geometry, capabilityIds: CAPS[kind]!, costTier: "med", builtYear: year }) : buildKindModifier(kind, geometry, year);
  } else if (kind === "solar" || kind === "battery") {
    m = scaleEnergy(buildModifier({ geometry: { type: "Point", coordinates: pick(roofs).pos }, capabilityIds: CAPS[kind]!, costTier: "med", builtYear: year }), pick([0.5, 1, 2, 4]));
  } else if (kind === "ev_charging") {
    m = scaleEnergy(buildModifier({ geometry: { type: "Point", coordinates: lerp(c.fromPos, c.toPos, pick([0, 0.5, 1])) }, capabilityIds: CAPS[kind]!, costTier: "med", builtYear: year }), pick([0.5, 1, 2, 3]));
  } else if (kind === "congestion_zone") {
    m = buildKindModifier(kind, squareAt(lerp(c.fromPos, c.toPos, 0.5), between(400, 1200)), year);
  } else if (kind === "rooftop_farm") {
    m = buildKindModifier(kind, squareAt(pick(roofs).pos, between(15, 45)), year);
  } else {
    m = buildKindModifier(kind, { type: "Point", coordinates: lerp(c.fromPos, c.toPos, rand()) }, year);
  }
  return { ...m, kind };
}

interface Plan {
  mods: WorldModifier[];
  shockIds: string[];
}

function sampleShocks(): string[] {
  const k = weighted<number>([[0, 0.5], [1, 0.3], [2, 0.2]]);
  const ids = SHOCK_PRESETS.map((p) => p.id);
  const out: string[] = [];
  while (out.length < k) {
    const id = pick(ids);
    if (!out.includes(id)) out.push(id);
  }
  return out.sort();
}

function samplePlan(cands: Candidate[], corridors: AreaCorridor[], roofs: { pos: LngLat }[], maxChanges = 8): Plan {
  const n = rand() < 0.02 ? 0 : int(1, maxChanges);
  // Three mixes: the area's own candidates as the search uses them; candidates with other build
  // years plus a few other changes; mostly other changes.
  const mix = weighted<"candidates" | "half" | "varied">([["candidates", 0.35], ["half", 0.25], ["varied", 0.4]]);
  const pCand = mix === "candidates" ? 1 : mix === "half" ? 0.5 : 0.15;
  const left = [...cands];
  const mods: WorldModifier[] = [];
  for (let i = 0; i < n; i++) {
    if (left.length && rand() < pCand) {
      const c = left.splice(Math.floor(rand() * left.length), 1)[0];
      const year = mix === "candidates" || rand() < 0.6 ? CANDIDATE_YEAR : int(START_YEAR, END_YEAR - 3);
      mods.push({ ...c.modifier, metadata: { ...c.modifier.metadata, builtYear: year } });
    } else if (mix !== "candidates") {
      mods.push({ ...variedChange(corridors, roofs), id: `var_${i}` });
    }
  }
  return { mods, shockIds: sampleShocks() };
}

const shocksOf = (ids: string[]): Shock[] => ids.map((id) => SHOCK_PRESETS.find((p) => p.id === id)!).map((p) => p.make(p.defaultYear));
const signature = (p: Plan) =>
  JSON.stringify([p.mods.map((m) => JSON.stringify([m.geometry, m.effects, m.metadata.builtYear])).sort(), p.shockIds]);

// ---- Main --------------------------------------------------------------------------------------

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const world = await loadBaselineWorld(AREA, START_YEAR);
  const table: AreaTable = JSON.parse(JSON.stringify(areaTable(world)));
  table.access = accessGrid(world);
  if (table.access) console.log(`access grid: ${table.access.nx} x ${table.access.ny} cells, best station ${Math.max(...table.access.rail) / 1000} pp, best stop ${Math.max(...table.access.stop) / 1000} pp, best shelter ${Math.max(...table.access.shelter) / 1000} pp of car share`);
  const featurizer = makeFeaturizer(table);

  // The feature code places a corridor's midpoint halfway between its ends; confirm the world agrees.
  const nodeById = new Map(world.nodes.map((n) => [n.id, n]));
  let midGap = 0;
  for (const e of world.edges) {
    const a = nodeById.get(e.from), b = nodeById.get(e.to);
    if (a && b) midGap = Math.max(midGap, Math.abs(e.midLng - (a.lng + b.lng) / 2), Math.abs(e.midLat - (a.lat + b.lat) / 2));
  }
  const shadeValues = world.edges.map((e) => e.attrs.shadeScore);
  console.log(`area table: ${table.nodes.length} nodes, ${table.edges.length / EDGE_STRIDE} of ${world.edges.length} corridors, midpoint gap ${midGap.toExponential(1)} deg, shade ${Math.min(...shadeValues)}..${Math.max(...shadeValues)}`);

  const area = areaDataFromWorld(world, CANDIDATE_YEAR, 30);
  const cands = candidateSites(areaDataFromWorld(world, CANDIDATE_YEAR));
  const seen = new Set<string>();
  const corridors = area.corridors.filter((c) => {
    const k = [c.from, c.to].sort().join("|");
    return distM(c.fromPos, c.toPos) > 50 && !seen.has(k) && (seen.add(k), true);
  });
  const roofs = area.roofs;
  console.log(`${cands.length} candidates, ${corridors.length} corridors, ${roofs.length} roofs`);

  const baselines: Record<string, Record<MetricId, number>> = {};
  let engineMs = 0, runs = 0;
  const run = (p: Plan) => {
    const shocks = shocksOf(p.shockIds);
    const t0 = performance.now();
    const r = simulateTimeline(world, p.mods, START_YEAR, END_YEAR, PATHWAY, shocks, EV_DISPLACEMENT);
    const ms = performance.now() - t0;
    engineMs += ms;
    runs++;
    const read = readMetrics(r);
    const y = Object.fromEntries(METRIC_IDS.map((id) => [id, read[id].baseline - read[id].value])) as Record<MetricId, number>;
    const base = Object.fromEntries(METRIC_IDS.map((id) => [id, read[id].baseline])) as Record<MetricId, number>;
    baselines[p.shockIds.join("+")] ??= base;
    return { x: featurizer.features(p.mods, shocks), y, ms };
  };

  const out = await fs.open(path.join(OUT_DIR, "runs.jsonl"), "w");
  const sample: unknown[] = [];
  const started = Date.now();
  const sigs = new Set<string>();

  let made = 0, tries = 0;
  while (made < N_PLANS && tries < N_PLANS * 20) {
    tries++;
    const p = samplePlan(cands, corridors, roofs);
    const sig = signature(p);
    if (sigs.has(sig)) continue;
    sigs.add(sig);
    const r = run(p);
    const id = `p${made}`;
    await out.write(JSON.stringify({ id, set: "random", n: p.mods.length, shocks: p.shockIds, x: r.x, y: r.y }) + "\n");
    if (sample.length < 40 && made % Math.max(1, Math.floor(N_PLANS / 40)) === 0) sample.push({ id, modifiers: p.mods, shocks: shocksOf(p.shockIds), x: r.x, y: r.y });
    made++;
    if (made === 10) console.log(`first 10 runs: ${(engineMs / runs).toFixed(0)} ms per run`);
    if (made % 100 === 0) console.log(`  ${made}/${N_PLANS} plans, ${(engineMs / runs).toFixed(0)} ms per run, ${((Date.now() - started) / 1000).toFixed(0)} s, rss ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`);
  }

  // One preset shock at a time with no plan, so every single-shock baseline is in the table.
  for (const p of SHOCK_PRESETS) if (!baselines[p.id]) run({ mods: [], shockIds: [p.id] });
  if (!baselines[""]) run({ mods: [], shockIds: [] });

  // Search sets: a starting plan, then that plan with each usable candidate added.
  const usable = cands.filter((c) => !c.inert);
  for (let g = 0; g < N_GROUPS; g++) {
    const base = samplePlan(cands, corridors, roofs, 4);
    const inBase = new Set(base.mods.map((m) => m.id));
    const r0 = run(base);
    await out.write(JSON.stringify({ id: `g${g}_base`, set: "group", group: g, cand: null, cost: 0, n: base.mods.length, shocks: base.shockIds, x: r0.x, y: r0.y }) + "\n");
    for (const c of usable) {
      if (inBase.has(c.id)) continue;
      const r = run({ mods: [...base.mods, c.modifier], shockIds: base.shockIds });
      await out.write(JSON.stringify({ id: `g${g}_${c.id}`, set: "group", group: g, cand: c.id, cost: c.costUsd, n: base.mods.length + 1, shocks: base.shockIds, x: r.x, y: r.y }) + "\n");
    }
    if ((g + 1) % 10 === 0) console.log(`  ${g + 1}/${N_GROUPS} search sets`);
  }
  await out.close();

  const meta = {
    generatedAt: new Date().toISOString(),
    seed: SEED,
    scope: { districtId: AREA, startYear: START_YEAR, endYear: END_YEAR, pathway: PATHWAY, evDisplacement: EV_DISPLACEMENT },
    counts: { randomPlans: made, searchSets: N_GROUPS, engineRuns: runs },
    engineMsPerRun: Number((engineMs / runs).toFixed(1)),
    wallSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    featureNames: FEATURE_NAMES,
    factorGroups: FACTOR_GROUPS,
    metrics: METRIC_IDS,
    shockPresets: SHOCK_PRESETS.map((p) => ({ id: p.id, label: p.label, shock: p.make(p.defaultYear) })),
    baselines,
    candidates: cands.map((c) => ({ id: c.id, kind: c.kind, costUsd: c.costUsd, inert: c.inert })),
    areaTable: table,
  };
  await fs.writeFile(path.join(OUT_DIR, "meta.json"), JSON.stringify(meta));
  await fs.writeFile(path.join(OUT_DIR, "plans_sample.json"), JSON.stringify(sample));
  console.log(`done: ${made} plans and ${N_GROUPS} search sets, ${runs} engine runs, ${meta.engineMsPerRun} ms per run, ${meta.wallSeconds} s, peak rss ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
