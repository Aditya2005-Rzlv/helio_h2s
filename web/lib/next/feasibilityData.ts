// Server-only: assembles the map data the feasibility checks read (lib/next/feasibility.ts) from
// the repo's data files, clipped to one planning area. Kept apart from the checks so they stay
// pure and the large files never reach the client bundle.
//
// What each layer comes from, and what it carries:
//   boundary   data/sg/planning_areas.geojson          URA planning-area polygons (a warning outside it).
//   district   the area's world file                   bounding box of the nodes its travel corridors join:
//                                                      the extent the simulation covers (blocked outside it).
//   roads      data/sg/roads.json                      class 0–4 (motorway…tertiary), geometry simplified
//                                                      to ~4 m. No name, no width, no lane count.
//              + the area's vector file                residential / unclassified streets (same gaps).
//   buildings  data/geo/building_footprints.json       OSM outlines (Jurong East). No name, no use.
//              data/geo/building_heights.json          height in metres for the outlines OSM tags.
//              or the area's vector file               outline + height for other areas.
//   names      data/sg/buildings.json                  BCA listing: name, position, solar_pv flag.
//              + the area's world file                 roofs with a measured solar capacity (kWp).
//   rail       data/sg/rail_lines.json                 OSM track centre lines; type only (no level).
//   stops      data/sg/transit.json (+ world names)    stations and bus stops as points.
//   nature     data/sg/nature/layer.json               nature areas, reserves, marine area, mapped habitat.
//   water      none in the repo                        reported as a data gap.

import { promises as fs } from "fs";
import path from "path";
import { readAreaFile } from "@/lib/compass/data";
import type { ContextInput, RoadClass, RoadInput, BuildingInput, NamedBuildingInput, ZoneInput, PlaceInput, RailInput } from "./feasibility";
import type { LngLat } from "./geo";

const DATA = path.join(process.cwd(), "data");
const readJson = async (...p: string[]) => JSON.parse(await fs.readFile(path.join(DATA, ...p), "utf-8"));
const tryJson = async (...p: string[]) => readJson(...p).catch(() => null);

/** Margin around the area's bounding box, so a change at the edge is still checked against what lies just outside. */
const MARGIN_DEG = 0.003; // about 330 m

const SG_ROAD_CLASS: RoadClass[] = ["motorway", "trunk", "primary", "secondary", "tertiary"];
const NATURE_KINDS = new Set(["nature_area", "protected", "marine", "habitat"]);

const cache = new Map<string, ContextInput>();

export async function loadFeasibilityInput(areaId = "jurong_east"): Promise<ContextInput> {
  const hit = cache.get(areaId);
  if (hit) return hit;
  if (!/^[a-z0-9_]+$/.test(areaId)) throw new Error(`bad area id '${areaId}'`);

  const areas = (await readJson("sg", "areas.json")).areas as { id: string; name: string; bbox: [number, number, number, number] }[];
  const area = areas.find((a) => a.id === areaId);
  if (!area) throw new Error(`unknown area '${areaId}'`);
  const [s, w, n, e] = area.bbox;
  const box = { w: w - MARGIN_DEG, e: e + MARGIN_DEG, s: s - MARGIN_DEG, n: n + MARGIN_DEG };
  const inBox = (p: LngLat) => p[0] >= box.w && p[0] <= box.e && p[1] >= box.s && p[1] <= box.n;
  const anyInBox = (pts: LngLat[]) => pts.some(inBox);
  const gaps: string[] = [];

  const pa = await readJson("sg", "planning_areas.geojson");
  const feature = pa.features.find((f: any) => f.properties.id === areaId);
  const boundary: LngLat[][] | undefined = feature ? (feature.geometry.type === "Polygon" ? [feature.geometry.coordinates[0]] : feature.geometry.coordinates.map((p: LngLat[][]) => p[0])) : undefined;

  const vector = await readAreaFile(areaId, "vector").then(JSON.parse).catch(() => null);

  // Roads.
  const sgRoads = await readJson("sg", "roads.json");
  const roads: RoadInput[] = [];
  (sgRoads.roads as { c: number; p: LngLat[] }[]).forEach((r, i) => {
    if (anyInBox(r.p)) roads.push({ id: `sg_road_${i}`, cls: SG_ROAD_CLASS[r.c] ?? "unclassified", path: r.p });
  });
  let minor = 0;
  ((vector?.roads ?? []) as { path: LngLat[]; kind: string }[]).forEach((r, i) => {
    if ((r.kind === "residential" || r.kind === "unclassified") && anyInBox(r.path)) {
      roads.push({ id: `osm_minor_${i}`, cls: r.kind, path: r.path });
      minor++;
    }
  });
  gaps.push("Roads carry a class but no name, width or lane count: unnamed roads are described by class and the nearest named place, and carriageway width is assumed from the class.");
  if (!minor) gaps.push("Residential streets are not in the data for this area: only motorway to tertiary roads are checked.");
  else if (vector?.bbox) gaps.push(`Residential streets are held only inside ${JSON.stringify(vector.bbox)} (south, west, north, east); outside it only motorway to tertiary roads are checked.`);

  // Buildings.
  const buildings: BuildingInput[] = [];
  const footprints = areaId === "jurong_east" ? await tryJson("geo", "building_footprints.json") : null;
  if (footprints?.rings) {
    const heights = await tryJson("geo", "building_heights.json");
    const key = (r: LngLat[]) => `${r[0][0]},${r[0][1]}|${r.length}`;
    const h = new Map<string, number>(((heights?.buildings ?? []) as { h: number; r: LngLat[] }[]).map((b) => [key(b.r), b.h]));
    (footprints.rings as LngLat[][]).forEach((ring, i) => {
      if (ring.length >= 4 && anyInBox(ring)) buildings.push({ id: `osm_bld_${i}`, ring, heightM: h.get(key(ring)) ?? null });
    });
  } else {
    ((vector?.buildings ?? []) as { polygon: LngLat[]; height?: number }[]).forEach((b, i) => {
      if (b.polygon?.length >= 3 && anyInBox(b.polygon)) buildings.push({ id: `osm_bld_${i}`, ring: b.polygon, heightM: null });
    });
    gaps.push("Building heights in this area's vector file include a default value, so they are not used: shading is not screened.");
  }
  gaps.push("Building outlines carry no roof type, slope, load capacity or use; only some carry a height.");

  // Listed buildings (names, existing solar) and roofs with a measured solar capacity.
  const named: NamedBuildingInput[] = [];
  const bca = await tryJson("sg", "buildings.json");
  for (const b of (bca?.buildings ?? []) as any[]) {
    if (typeof b.lat !== "number" || typeof b.lng !== "number" || !inBox([b.lng, b.lat])) continue;
    named.push({ id: b.id, name: b.name, pos: [b.lng, b.lat], existingSolar: b.solar_pv === true, measuredKwp: b.rooftop_solar?.kwp });
  }
  const world = await readAreaFile(areaId, "world").then(JSON.parse).catch(() => null);
  const worldNodes = (world?.nodes ?? []) as { id: string; type: string; name: string; lat: number; lng: number; attrs?: { solarKwp?: number } }[];
  for (const node of worldNodes) if (node.type === "building") named.push({ id: node.id, name: node.name, pos: [node.lng, node.lat], measuredKwp: node.attrs?.solarKwp });

  // Rail.
  const railJson = await tryJson("sg", "rail_lines.json");
  const rail: RailInput[] = [];
  ((railJson?.lines ?? []) as { t: string; c: LngLat[] }[]).forEach((l, i) => {
    if (anyInBox(l.c)) rail.push({ id: `rail_${i}`, type: l.t, path: l.c });
  });
  gaps.push("Rail track has no level: the data does not say where it runs on a viaduct or in a tunnel.");

  // Stations and bus stops.
  const transit = await tryJson("sg", "transit.json");
  const stopName = new Map(worldNodes.filter((x) => x.type === "bus_stop").map((x) => [x.id, x.name]));
  const stations: PlaceInput[] = ((transit?.stations ?? []) as any[]).filter((x) => inBox([x.lng, x.lat])).map((x) => ({ id: (x.codes ?? []).join("/") || x.name, name: x.name, pos: [x.lng, x.lat] as LngLat }));
  const busStops: PlaceInput[] = ((transit?.bus_stops ?? []) as any[]).filter((x) => inBox([x.lng, x.lat])).map((x) => ({ id: String(x.code), name: stopName.get(String(x.code)), pos: [x.lng, x.lat] as LngLat }));
  gaps.push("Stations are points, not outlines: a circle of assumed radius stands in for the station building.");

  // Nature.
  const layer = await tryJson("sg", "nature", "layer.json");
  const nature: ZoneInput[] = [];
  ((layer?.features ?? []) as any[]).forEach((f, i) => {
    if (!NATURE_KINDS.has(f.properties?.kind)) return;
    const rings: LngLat[][] = f.geometry.type === "Polygon" ? [f.geometry.coordinates[0]] : f.geometry.type === "MultiPolygon" ? f.geometry.coordinates.map((p: LngLat[][]) => p[0]) : [];
    rings.forEach((ring, k) => {
      if (ring?.length >= 4 && anyInBox(ring)) nature.push({ id: `nature_${i}_${k}`, kind: f.properties.kind, label: f.properties.label ?? f.properties.kind, ring });
    });
  });
  gaps.push("No water-body layer is held (canals, lakes, the sea): changes are not checked against water.");

  // The extent the simulation covers: the box around every node of the world file (its corridors
  // run between these). It does not coincide with the planning area, so it is held separately.
  const placed = worldNodes.filter((x) => Number.isFinite(x.lng) && Number.isFinite(x.lat));
  let district: LngLat[][] | undefined;
  if (placed.length >= 2) {
    const lng = placed.map((x) => x.lng), lat = placed.map((x) => x.lat);
    const [x0, x1, y0, y1] = [Math.min(...lng), Math.max(...lng), Math.min(...lat), Math.max(...lat)];
    district = [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]];
    gaps.push("The simulated district is taken as the bounding box of the world file's stops, stations and buildings; the world file holds no outline of its own.");
  } else gaps.push("No world file is held for this area, so the planning-area boundary is used as the limit.");

  const out: ContextInput = { areaId, areaName: area.name, boundary, district, roads, buildings, namedBuildings: named, rail, stations, busStops, nature, water: [], dataGaps: gaps };
  cache.set(areaId, out);
  return out;
}
