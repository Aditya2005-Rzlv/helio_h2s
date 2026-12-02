// Server-side inputs for the access model (access.ts): residents on a grid, the island's stops and
// stations, an area's commute shares, and the model parameters.

import fs from "fs";
import path from "path";
import type { ModeSplit } from "../types";
import { readAreaFile } from "../data";
import { accessContext, buildCells, buildResidentCells, hasAccessContext, setAccessContext, type AccessCell, type AccessContext, type AccessParams, type LngLat, type Person } from "./access";
import { seedFrom, uniform } from "../act/seeded";
import ax from "@/data/assumptions/access.json";
import mc from "@/data/assumptions/mode_choice.json";
import freq from "@/data/lta_frequencies.json";
import cal from "@/data/assumptions/calibrated/mode_choice_calibrated.json";
import areasFile from "@/data/sg/areas.json";
import transit from "@/data/sg/transit.json";
import workplaces from "@/data/sg/workplaces.json";
import hdbBlocks from "@/data/sg/hdb_blocks.json";

export function accessParams(): AccessParams {
  const speed = mc.speed_kmh as Record<string, number>;
  const lambda = (cal as any).runtime?.lambda ?? { pt: 1, active: 1 };
  const wait = (freq as any)?.peak_wait_min;
  return {
    walkWeight: ax.walk_weight.value,
    walkWeightBus: ax.walk_weight_bus.value,
    waitWeight: ax.wait_weight.value,
    walkChoice: { constant: ax.walk_choice.constant, perMetre: ax.walk_choice.per_metre },
    detourFactor: ax.detour_factor.value,
    transferPenaltyMin: ax.transfer_penalty_min.value,
    shelterFactor: ax.shelter_factor.value,
    shelterReachKm: ax.shelter_reach_m.value / 1000,
    walkKmh: speed.walk,
    busKmh: speed.bus,
    busWaitMin: typeof wait === "number" ? wait : (mc.access_wait_min as any).bus,
    betaTime: (mc.betas as any).time_per_min.value,
    lambda: { pt: lambda.pt, active: lambda.active },
  };
}

export interface TransitPoint {
  name: string;
  at: LngLat;
}

/** Every rail station and bus stop on the island, so access does not stop at an area's edge. */
export function islandTransit(): { stations: TransitPoint[]; stops: LngLat[] } {
  const t = transit as { stations: { name: string; lat: number; lng: number }[]; bus_stops: { lat: number; lng: number }[] };
  return { stations: t.stations.map((s) => ({ name: s.name, at: [s.lng, s.lat] })), stops: t.bus_stops.map((s) => [s.lng, s.lat]) };
}

type Building = { polygon: LngLat[]; height?: number; hdb?: boolean };

function inRing(p: LngLat, ring: LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Marks public-housing blocks in building files that do not already mark them: a building is one
 * when a block from the housing board's list falls inside its footprint.
 */
function markHousingBlocks(buildings: Building[]): Building[] {
  if (!buildings.length || buildings.some((b) => b.hdb)) return buildings;
  const boxes = buildings.map((b) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of b.polygon ?? []) {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    return [x0, y0, x1, y1];
  });
  const all = boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])], [Infinity, Infinity, -Infinity, -Infinity]);
  const marked = new Set<number>();
  for (const p of (hdbBlocks as unknown as { points: LngLat[] }).points) {
    if (p[0] < all[0] || p[0] > all[2] || p[1] < all[1] || p[1] > all[3]) continue;
    for (let i = 0; i < buildings.length; i++) {
      const b = boxes[i];
      if (p[0] < b[0] || p[0] > b[2] || p[1] < b[1] || p[1] > b[3]) continue;
      if (inRing(p, buildings[i].polygon)) {
        marked.add(i);
        break;
      }
    }
  }
  return marked.size ? buildings.map((b, i) => (marked.has(i) ? { ...b, hdb: true } : b)) : buildings;
}

/** Residents of one area on the access grid. Empty when the area has no building file. */
export async function areaCells(areaId: string): Promise<AccessCell[]> {
  const area = (areasFile as any).areas.find((a: any) => a.id === areaId);
  if (!area) return [];
  let vector: { buildings?: { polygon: LngLat[]; height?: number; hdb?: boolean }[] };
  try {
    vector = JSON.parse(await readAreaFile(areaId, "vector"));
  } catch {
    return [];
  }
  return buildResidentCells(markHousingBlocks(vector.buildings ?? []), area.population ?? 0, area.share_hdb ?? 0, ax.cell_size_m.value);
}

const LOW_INCOME_SGD = 3000; // monthly household income from work, the census band used for "below $3,000"

const COMMUTE_MODE: Record<string, keyof ModeSplit | null> = {
  mrt: "mrt", "mrt+bus": "mrt", "transit+other": "mrt", bus: "bus", "chartered bus": "bus",
  car: "car", "taxi/PHV": "car", motorcycle: "car", lorry: "car",
  "works from home / walks": "walk", other: null,
};

/**
 * Usual mode to work of an area's commuters, from the synthetic residents (sampled from the
 * General Household Survey 2025 tables). A trip by train and bus counts as rail. The survey groups
 * walking with working from home, and has no cycling column, so cycling is zero here.
 */
export function areaCommuteShares(areaId: string): ModeSplit | null {
  const file = path.join(process.cwd(), "data", "sg", "population", `${areaId}.json`);
  if (!fs.existsSync(file)) return null;
  const commute = JSON.parse(fs.readFileSync(file, "utf-8")).commute as (string | null)[];
  const n = { car: 0, bus: 0, mrt: 0, walk: 0, cycle: 0 } as ModeSplit;
  let total = 0;
  for (const c of commute) {
    const m = c ? COMMUTE_MODE[c] : null;
    if (!m) continue;
    n[m] += 1;
    total += 1;
  }
  if (!total) return null;
  for (const m of Object.keys(n) as (keyof ModeSplit)[]) n[m] /= total;
  return n;
}

/**
 * People who work in an area, on the same grid. Jobs are spread over the area's buildings the way
 * residents are, because building use is not in the data. Workers who also live in the area are
 * left out of the trip count so their trips are not valued at both ends.
 */
export async function areaWorkers(areaId: string): Promise<{ cells: AccessCell[]; shares: ModeSplit; tripsDaily: number } | null> {
  const w = (workplaces as any).areas[areaId] as { workers: number; shares: ModeSplit; live_in_area_share: number } | undefined;
  if (!w || w.workers <= 0) return null;
  let vector: { buildings?: { polygon: LngLat[]; height?: number; hdb?: boolean }[] };
  try {
    vector = JSON.parse(await readAreaFile(areaId, "vector"));
  } catch {
    return null;
  }
  // Jobs go on buildings that are not public housing blocks, where the data tells them apart.
  const all = markHousingBlocks(vector.buildings ?? []);
  const notHousing = all.filter((b) => !b.hdb);
  const cells = buildCells(notHousing.length ? notHousing : all, w.workers, ax.cell_size_m.value);
  if (!cells.length) return null;
  return { cells, shares: w.shares, tripsDaily: w.workers * (1 - w.live_in_area_share) * ax.trips_per_commuter.value };
}

/** Upper bound of a household-income band such as "$2,000 - $2,999", or null when it has none. */
function bandTop(band: string | null): number | null {
  if (!band) return null;
  if (band.startsWith("Below")) return Number(band.replace(/[^0-9]/g, ""));
  const parts = band.split("-");
  if (parts.length < 2) return null;
  const top = Number(parts[1].replace(/[^0-9]/g, ""));
  return Number.isFinite(top) && top > 0 ? top : null;
}

/**
 * The area's sampled residents, each given a home cell. A public-housing resident is placed among
 * the public-housing cells and anyone else among the rest, in proportion to the people each cell
 * holds; the draw is seeded by the area so it is the same every time.
 */
export function areaPeople(areaId: string, cells: AccessCell[]): { list: Person[]; weight: number } | null {
  const file = path.join(process.cwd(), "data", "sg", "population", `${areaId}.json`);
  if (!fs.existsSync(file) || !cells.length) return null;
  const pop = JSON.parse(fs.readFileSync(file, "utf-8")) as { n: number; weight: number; age: number[]; dwelling: string[]; hh_income: (string | null)[]; commute: (string | null)[] };
  const marked = cells.some((c) => (c.hdbPeople ?? 0) > 0);
  const cumulative = (weightOf: (c: AccessCell) => number) => {
    let sum = 0;
    const acc = cells.map((c) => (sum += Math.max(0, weightOf(c))));
    return { acc, sum };
  };
  const pools = {
    hdb: cumulative((c) => (marked ? c.hdbPeople ?? 0 : c.people)),
    other: cumulative((c) => (marked ? c.people - (c.hdbPeople ?? 0) : c.people)),
  };
  const draw = uniform(seedFrom(`people|${areaId}`));
  const pick = (pool: { acc: number[]; sum: number }) => {
    const x = draw() * pool.sum;
    let lo = 0, hi = pool.acc.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pool.acc[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const list: Person[] = [];
  for (let i = 0; i < pop.n; i++) {
    const hdb = (pop.dwelling[i] ?? "").startsWith("HDB");
    const pool = hdb && pools.hdb.sum > 0 ? pools.hdb : pools.other.sum > 0 ? pools.other : pools.hdb;
    const top = bandTop(pop.hh_income[i]);
    const mode = pop.commute[i] ? COMMUTE_MODE[pop.commute[i] as string] : null;
    list.push({ age: pop.age[i], lowIncome: top !== null && top < LOW_INCOME_SGD, hdb, commutes: !!mode && pop.commute[i] !== "works from home / walks", cell: pick(pool) });
  }
  return { list, weight: pop.weight };
}

// ---- Context for the timeline simulation ---------------------------------------

/** Loads and remembers an area's access context. Safe to call repeatedly. */
export async function loadAccessContext(areaId: string): Promise<AccessContext | null> {
  if (hasAccessContext(areaId)) return accessContext(areaId);
  let ctx: AccessContext | null = null;
  try {
    const cells = await areaCells(areaId);
    const area = areaCommuteShares(areaId);
    const meta = (areasFile as any).areas.find((a: any) => a.id === areaId);
    if (cells.length && area && meta?.commuters > 0) {
      const t = islandTransit();
      const wp = workplaces as any;
      ctx = { cells, area, stations: t.stations.map((s) => s.at), stops: t.stops, tripsDaily: meta.commuters * ax.trips_per_commuter.value, tripKm: wp.commute?.[areaId]?.km, params: accessParams() };
      ctx.people = areaPeople(areaId, cells) ?? undefined;
      const work = await areaWorkers(areaId);
      // People who work here come from all over the island.
      if (work) ctx.work = { ...ctx, people: undefined, cells: work.cells, area: work.shares, tripsDaily: work.tripsDaily, tripKm: wp.commute_km_island, work: undefined };
    }
  } catch {
    ctx = null;
  }
  setAccessContext(areaId, ctx);
  return ctx;
}
