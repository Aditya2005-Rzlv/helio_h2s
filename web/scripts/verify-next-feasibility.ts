// Feasibility screening checks, on the real Jurong East map data: roads, building outlines, rail,
// stations, bus stops and the area boundary. Every case is built from a real feature in the data
// files. Ends with a sweep of the autopilot's candidate sites and a timing report.
// Run: npx tsx scripts/verify-next-feasibility.ts
import {
  buildContext, checkChange, checkPlan, conflictHighlights, reduceToFeasible, feasibilityKind, ruleFor, feasibilityLine, routeChange, routePlan,
  ASSUMED, type ContextInput, type ChangeResult, type IssueCode, type RoadInput, type BuildingInput,
} from "../lib/next/feasibility";
import { loadFeasibilityInput } from "../lib/next/feasibilityData";
import { buildKindModifier, kindOf, KIND_META, NEW_ROAD_ASSUMED, type ModifierKind } from "../lib/next/kinds";
import { routedOf } from "../lib/next/roadRoute";
import { buildModifier } from "../lib/compass/flow/scenario";
import { candidateSites, areaDataFromWorld } from "../lib/next/autopilot";
import { applyCall, type ChatContext, type ChatState } from "../lib/next/chat";
import { loadBaselineWorld } from "../lib/compass/world/buildWorld";
import { distM, headingDeg, lineAt, offset, squareAt, pointInRing, centroid, ringAreaM2, measure, toXY, type LngLat } from "../lib/next/geo";
import type { WorldModifier, ModifierGeometry } from "../lib/compass/world/types";
import fs from "node:fs";
import path from "node:path";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
};
const section = (s: string) => console.log(`\n${s}`);
const codes = (r: ChangeResult) => r.issues.map((i) => `${i.code}:${i.severity}`).join(", ") || "none";
const has = (r: ChangeResult, code: IssueCode, severity?: "warning" | "blocked") => r.issues.some((i) => i.code === code && (!severity || i.severity === severity));
const show = (r: ChangeResult) => console.log(`    ${r.status.toUpperCase().padEnd(7)} ${r.label}: ${r.issues.map((i) => i.message).join(" | ") || "no issues"}`);

// ---- Building changes the way the product builds them -------------------------------------------
const CAPS: Partial<Record<ModifierKind, string[]>> = { trees: ["adds_shade"], cycle_lane: ["allows_cycling"], walk_link: ["walk_link"], covered_walkway: ["rain_protection", "walk_link"], solar: ["solar_canopy"], ev_charging: ["ev_charging"], bus_priority: ["better_bus"], link_bridge: ["faster_cycle", "walk_link"] };
let seq = 0;
function change(kind: ModifierKind | "new_road", geometry: ModifierGeometry, label: string): WorldModifier {
  const id = `t${++seq}`;
  const caps = CAPS[kind];
  const m = caps ? buildModifier({ geometry, capabilityIds: caps, costTier: "med", builtYear: 2028, label }) : buildKindModifier(kind, geometry, 2028, label);
  return { ...m, id, kind };
}
const pt = (p: LngLat): ModifierGeometry => ({ type: "Point", coordinates: p });
const line = (...p: LngLat[]): ModifierGeometry => ({ type: "LineString", coordinates: p });
/** A straight line of `len` metres across a road segment at its midpoint, at `angle` degrees to it. */
function across(seg: [LngLat, LngLat], len: number, angle = 90): ModifierGeometry {
  const m: LngLat = [(seg[0][0] + seg[1][0]) / 2, (seg[0][1] + seg[1][1]) / 2];
  return lineAt(m, len, headingDeg(seg[0], seg[1]) + angle);
}
const longestSeg = (r: RoadInput): [LngLat, LngLat] => {
  let best: [LngLat, LngLat] = [r.path[0], r.path[1]];
  for (let i = 1; i < r.path.length; i++) if (distM(r.path[i - 1], r.path[i]) > distM(best[0], best[1])) best = [r.path[i - 1], r.path[i]];
  return best;
};
const roadLen = (r: RoadInput) => r.path.slice(1).reduce((s, p, i) => s + distM(r.path[i], p), 0);

// ---- Independent brute-force geometry, used to cross-check the indexed results -------------------
const segHit = (a: LngLat, b: LngLat, c: LngLat, d: LngLat) => {
  const o: LngLat = a, A = toXY(a, o), B = toXY(b, o), C = toXY(c, o), D = toXY(d, o);
  const cr = (p: number[], q: number[], r: number[]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return cr(A, B, C) * cr(A, B, D) < 0 && cr(C, D, A) * cr(C, D, B) < 0;
};
const lineCrossesPath = (g: LngLat[], p: LngLat[]) => { for (let i = 1; i < g.length; i++) for (let j = 1; j < p.length; j++) if (segHit(g[i - 1], g[i], p[j - 1], p[j])) return true; return false; };
const densify = (g: LngLat[], step = 2) => { const out: LngLat[] = []; for (let i = 1; i < g.length; i++) { const n = Math.max(1, Math.ceil(distM(g[i - 1], g[i]) / step)); for (let k = 0; k <= n; k++) out.push([g[i - 1][0] + ((g[i][0] - g[i - 1][0]) * k) / n, g[i - 1][1] + ((g[i][1] - g[i - 1][1]) * k) / n]); } return out; };
const metresInside = (g: LngLat[], ring: LngLat[]) => densify(g, 1).filter((p) => pointInRing(p, ring)).length;

(async () => {
  const t0 = performance.now();
  const input: ContextInput = await loadFeasibilityInput("jurong_east");
  const loadMs = performance.now() - t0;
  const ctx = buildContext(input);
  const inArea = (p: LngLat) => (input.boundary ?? []).some((r) => pointInRing(p, r));

  section("Map data (Jurong East)");
  console.log(`  ${ctx.stats.roads} road lines (${ctx.stats.roadSegments} segments), ${ctx.stats.buildings} building outlines (${ctx.stats.namedBuildings} listed buildings attached, ${ctx.stats.buildingsWithHeight} with a height), ${ctx.stats.railSegments} rail segments, ${ctx.stats.stations} stations, ${ctx.stats.busStops} bus stops, ${ctx.stats.nature} nature polygons, ${ctx.stats.water} water polygons`);
  console.log(`  read from disk in ${loadMs.toFixed(0)} ms, indexed in ${ctx.stats.buildMs.toFixed(1)} ms`);
  ok("roads, buildings, rail, stations and stops are loaded", ctx.stats.roads > 300 && ctx.stats.buildings > 900 && ctx.stats.railSegments > 50 && ctx.stats.stations >= 2 && ctx.stats.busStops >= 147);
  ok("no road in the data has a name or a width (so width is reported as assumed)", input.roads.every((r) => !r.name && !r.widthM));
  ok("data gaps are reported", ctx.dataGaps.some((g) => /water/i.test(g)) && ctx.dataGaps.some((g) => /width/i.test(g)));
  for (const g of ctx.dataGaps) console.log(`  gap: ${g}`);

  const bld = (name: string): BuildingInput & { name: string; centre: LngLat } => {
    const b = ctx._.blds.find((x) => x.name === name);
    if (!b) throw new Error(`building "${name}" not found`);
    const raw = input.buildings.find((x) => x.id === b.id)!;
    const ring = raw.ring;
    // A point certainly inside the outline: the centroid if it is inside, else the middle of a chord.
    let centre = centroid(ring.slice(0, -1));
    if (!pointInRing(centre, ring)) centre = densify([ring[0], ring[Math.floor(ring.length / 2)]], 1).find((p) => pointInRing(p, ring)) ?? centre;
    return { ...raw, name, centre };
  };
  const westgate = bld("Westgate Tower"), summit = bld("The Jtc Summit"), townHall = bld("Jurong Town Hall");
  const station = input.stations.find((s) => s.name === "Jurong East")!;
  const core = (r: RoadInput) => r.path.every((p) => inArea(p) && distM(p, station.pos) < 2500);
  const byClass = (cls: string) => input.roads.filter((r) => r.cls === cls && core(r));
  const clear = (g: LngLat[], padM = 12) => !input.buildings.some((b) => distM(b.ring[0], g[0]) < 600 && (metresInside(g, b.ring) > 0 || b.ring.some((v) => densify(g, 4).some((p) => distM(p, v) < padM))));
  const crossesOnly = (g: LngLat[], target: RoadInput) => input.roads.every((r) => r === target || !lineCrossesPath(g, r.path)) && lineCrossesPath(g, target.path);
  const noRail = (g: LngLat[]) => !input.rail.some((r) => lineCrossesPath(g, r.path) || r.path.some((v) => densify(g, 4).some((p) => distM(p, v) < 25)));

  // ---- 1. New road ----------------------------------------------------------------------------
  section("1. New road");
  ok("a modifier with kind new_road is read as a new road", feasibilityKind({ kind: "new_road", effects: {} }) === "new_road" && ruleFor("new_road", "LineString") === "new_road");
  ok("new road is a kind in lib/next/kinds.ts, labelled \"New road\"", kindOf({ kind: "new_road", effects: {} }) === "new_road" && KIND_META.new_road.label === "New road");
  const built = buildKindModifier("new_road", lineAt(station.pos, 400, 20), 2028);
  ok("it is a drawn line with no simulated effect, costed at the assumed rate per metre and labelled speculative", built.kind === "new_road" && Object.keys(built.effects).length === 0 && built.economics.capexUsd === Math.round(NEW_ROAD_ASSUMED.capexUsdPerM * measure(built.geometry).lengthM) && built.metadata.confidence === "speculative", JSON.stringify(built.economics));
  ok("its note says the traffic is not modelled", /does not model the traffic/.test(built.metadata.notes?.[0] ?? ""));
  let refused = false;
  try { buildKindModifier("new_road", squareAt(station.pos, 50), 2028); } catch { refused = true; }
  ok("a new road drawn as a zone is refused", refused);

  const primary = byClass("primary").sort((a, b) => distM(a.path[0], station.pos) - distM(b.path[0], station.pos))[0];
  const pSeg = longestSeg(primary);
  const gMajor = across(pSeg, 120) as { type: "LineString"; coordinates: LngLat[] };
  ok("test line really crosses the primary road (brute force)", lineCrossesPath(gMajor.coordinates, primary.path));
  let r = checkChange(change("new_road", gMajor, "New road across a primary road"), ctx);
  show(r);
  ok("road across a primary road is blocked", r.status === "blocked" && has(r, "road_crosses_major_road", "blocked"), codes(r));
  const major = r.issues.find((i) => i.code === "road_crosses_major_road")!;
  ok("the issue names the road by class and a nearby place, with a location on the road", /major road \(primary class\) near /.test(major?.message ?? "") && major?.feature?.type === "road" && !!major.location && distM(major.location, [(pSeg[0][0] + pSeg[1][0]) / 2, (pSeg[0][1] + pSeg[1][1]) / 2]) < 40, major?.message);
  ok("a pure geometric crossing is reported as measured", major?.basis === "measured" && major.assumed.length === 0);

  const gBld = line(offset(westgate.centre, 250, 150), offset(westgate.centre, 70, 150)) as { type: "LineString"; coordinates: LngLat[] };
  ok("test line really passes through the Westgate Tower outline (brute force)", metresInside(gBld.coordinates, westgate.ring) > 20);
  r = checkChange(change("new_road", gBld, "New road through Westgate Tower"), ctx);
  show(r);
  const tb = r.issues.find((i) => i.code === "road_through_building" && i.feature?.name === "Westgate Tower");
  ok("road through a real building is blocked and names it", r.status === "blocked" && !!tb && tb.severity === "blocked", codes(r));
  ok("the through-building stretch is returned and lies inside the outline", !!tb?.segment && tb.segment.length >= 2 && !!tb.location && pointInRing(tb.location, westgate.ring));
  ok("stretch length matches brute force within 3 m", !!tb && Math.abs(Number(/for (\d+) m/.exec(tb.message)?.[1]) - metresInside(gBld.coordinates, westgate.ring)) <= 3, tb?.message);

  const both = line(offset(westgate.centre, headingDeg(westgate.centre, [(pSeg[0][0] + pSeg[1][0]) / 2, (pSeg[0][1] + pSeg[1][1]) / 2]) + 180, 60), offset([(pSeg[0][0] + pSeg[1][0]) / 2, (pSeg[0][1] + pSeg[1][1]) / 2], headingDeg(westgate.centre, [(pSeg[0][0] + pSeg[1][0]) / 2, (pSeg[0][1] + pSeg[1][1]) / 2]), 40));
  r = checkChange(change("new_road", both, "New road through Westgate and across the primary road"), ctx);
  show(r);
  ok("one road through a building AND across a major road carries both codes", has(r, "road_through_building", "blocked") && has(r, "road_crosses_major_road", "blocked"), codes(r));

  const motorway = byClass("motorway").sort((a, b) => roadLen(b) - roadLen(a))[0];
  r = checkChange(change("new_road", across(longestSeg(motorway), 160), "New road across the expressway"), ctx);
  show(r);
  ok("road across an expressway is blocked", has(r, "road_crosses_expressway", "blocked"), codes(r));
  ok("the fix says how an expressway can be passed", /flyover/.test(r.issues.find((i) => i.code === "road_crosses_expressway")?.fix ?? ""));

  // A minor road with open ground either side: crossing it is a junction, not a block.
  const minorPick = (angle: number) => {
    for (const road of [...byClass("tertiary"), ...byClass("residential"), ...byClass("secondary")]) {
      const seg = longestSeg(road);
      if (distM(seg[0], seg[1]) < 50) continue;
      const g = across(seg, 60, angle) as { type: "LineString"; coordinates: LngLat[] };
      if (crossesOnly(g.coordinates, road) && clear(g.coordinates) && noRail(g.coordinates) && g.coordinates.every(inArea)) return { road, seg, g };
    }
    throw new Error("no minor road with open ground found");
  };
  const minor = minorPick(90);
  r = checkChange(change("new_road", minor.g, "New road across a minor road"), ctx);
  show(r);
  ok("road across a minor road, near-perpendicular: allowed with a junction warning", r.status === "warning" && has(r, "road_needs_junction", "warning") && !has(r, "road_skewed_junction"), codes(r));
  ok("one crossing is not also reported as a count", !has(r, "road_meets_roads"), codes(r));
  ok("the junction warning carries a reason, the road and a fix", (() => { const j = r.issues.find((i) => i.code === "road_needs_junction")!; return /needs a new junction/.test(j.message) && j.feature?.type === "road" && !!j.location && /junction/.test(j.fix ?? ""); })());

  // A longer line that crosses several minor roads: each is a junction, and the count is reported once.
  const several = (() => {
    for (const road of [...byClass("residential"), ...byClass("tertiary")]) {
      const seg = longestSeg(road);
      for (const len of [300, 400]) {
        const g = across(seg, len) as { type: "LineString"; coordinates: LngLat[] };
        if (!g.coordinates.every(inArea)) continue;
        const res = checkChange(change("new_road", g, "New road across several minor roads"), ctx);
        if (has(res, "road_meets_roads")) return res;
      }
    }
    return null;
  })();
  if (several) show(several);
  const meets = several?.issues.find((i) => i.code === "road_meets_roads");
  const nMeets = Number(/meets (\d+) existing roads: each needs a junction/.exec(meets?.message ?? "")?.[1] ?? 0);
  const listed = (several?.issues ?? []).filter((i) => i.code === "road_needs_junction");
  const listedTotal = listed.length + Number(/\(and (\d+) more\)$/.exec(listed[0]?.message ?? "")?.[1] ?? 0);
  ok("a road across several minor roads reports \"meets N existing roads: each needs a junction\" as a warning, not a block", !!meets && meets.severity === "warning" && nMeets >= 2, meets?.message ?? "no such line found");
  ok("N is the number of junction warnings listed", nMeets === listedTotal, `${nMeets} vs ${listedTotal}`);
  ok("its loose ends are reported as not connected (assumed tolerance named)", r.issues.filter((i) => i.code === "road_endpoint_unconnected").length === 2 && r.issues.find((i) => i.code === "road_endpoint_unconnected")!.assumed.some((a) => a.name === "roadConnectToleranceM"), codes(r));
  const skew = minorPick(35);
  r = checkChange(change("new_road", skew.g, "New road across a minor road at 35°"), ctx);
  ok("the same crossing at 35° adds a skewed-junction warning", has(r, "road_needs_junction") && has(r, "road_skewed_junction", "warning"), codes(r));

  const longRoad = [...byClass("secondary"), ...byClass("tertiary")].filter((x) => x.path.length >= 3).sort((a, b) => roadLen(b) - roadLen(a))[0];
  r = checkChange(change("new_road", line(...longRoad.path), "New road drawn on top of an existing road"), ctx);
  show(r);
  ok("a new road drawn along an existing road is blocked as overlapping it", has(r, "road_overlaps_road", "blocked") && (r.alongRoadShare ?? 0) > 0.9, `${codes(r)} share ${r.alongRoadShare}`);
  ok("it says the new road duplicates an existing road", /duplicates an existing road/.test(r.issues.find((i) => i.code === "road_overlaps_road")!.message));
  ok("the overlap depends on assumed width and says so", r.issues.find((i) => i.code === "road_overlaps_road")!.basis === "assumed" && r.issues.find((i) => i.code === "road_overlaps_road")!.assumed.some((a) => a.name === "roadLanes"));

  const railLine = input.rail.filter((x) => x.path.every(inArea) && x.path.every((p) => distM(p, station.pos) > 300)).sort((a, b) => distM(a.path[0], station.pos) - distM(b.path[0], station.pos))[0];
  r = checkChange(change("new_road", across([railLine.path[0], railLine.path[1]], 80), "New road across the MRT track"), ctx);
  show(r);
  ok("road across rail track is blocked", has(r, "road_crosses_rail", "blocked"), codes(r));
  ok("its fix is a bridge or underpass", /needs a bridge or underpass/.test(r.issues.find((i) => i.code === "road_crosses_rail")?.fix ?? ""));

  // A mapped nature area: a line through a point certainly inside it.
  const natureZone = (input.nature ?? []).map((z) => ({ z, inside: densify([z.ring[0], z.ring[Math.floor(z.ring.length / 2)]], 5).find((p) => pointInRing(p, z.ring)) })).find((x) => x.inside && inArea(x.inside));
  if (natureZone) {
    const gNature = lineAt(natureZone.inside!, 80, 45) as { type: "LineString"; coordinates: LngLat[] };
    r = checkChange(change("new_road", gNature, "New road through a nature area"), ctx);
    show(r);
    const rn = r.issues.find((i) => i.code === "road_through_nature");
    ok("road through a mapped nature area is blocked, naming the area and the stretch", r.status === "blocked" && rn?.severity === "blocked" && rn.feature?.type === "nature" && rn.basis === "measured" && !!rn.segment && /Realign/.test(rn.fix ?? ""), codes(r));
    ok("stretch inside the nature area matches brute force within 3 m", !!rn && Math.abs(Number(/for (\d+) m/.exec(rn.message)?.[1]) - metresInside(gNature.coordinates, natureZone.z.ring)) <= 3, rn?.message);
    r = checkChange(change("walk_link", gNature, "Walking path through a nature area"), ctx);
    ok("a walking path through the same area is a warning, not a block (a road is the heavier intrusion)", has(r, "path_through_nature", "warning") && !has(r, "path_through_nature", "blocked"), codes(r));
  } else ok("a nature area inside the planning area is available to test against", false);

  // A new road is off the street graph by definition: the router must leave it as drawn.
  const drawnRoad = change("new_road", gBld, "New road through Westgate Tower");
  const routedRoad = routeChange(drawnRoad, ctx), routedIfBlocked = routeChange(drawnRoad, ctx, { when: "if_blocked" });
  ok("routeChange leaves a new road untouched, blocked or not", routedRoad.routing === "not_applicable" && routedOf(routedRoad.modifier) === null && JSON.stringify(routedRoad.modifier.geometry) === JSON.stringify(drawnRoad.geometry) && routedOf(routedIfBlocked.modifier) === null && checkChange(routedIfBlocked.modifier, ctx).status === "blocked", `${routedRoad.routing} / ${routedIfBlocked.routing}`);
  const mixedPlan = routePlan([drawnRoad, change("cycle_lane", gBld, "Cycle lane through Westgate Tower")], ctx, { when: "if_blocked" });
  ok("routePlan routes the blocked cycle lane beside it and still leaves the new road as drawn", routedOf(mixedPlan[0]) === null && !!routedOf(mixedPlan[1]) && checkChange(mixedPlan[0], ctx).checked === "drawn");
  r = checkChange(change("new_road", lineAt(station.pos, 100, 20), "New road through Jurong East station"), ctx);
  ok("road through a station is blocked", has(r, "road_through_station", "blocked"), codes(r));

  // A T-junction: starts on the minor road, ends in open ground.
  const mMid: LngLat = [(minor.seg[0][0] + minor.seg[1][0]) / 2, (minor.seg[0][1] + minor.seg[1][1]) / 2];
  r = checkChange(change("new_road", line(mMid, minor.g.coordinates[1]), "Side road off a minor road"), ctx);
  ok("an end that meets an existing road is connected; only the loose end warns", r.issues.filter((i) => i.code === "road_endpoint_unconnected").length === 1 && !has(r, "road_needs_junction"), codes(r));

  // ---- 2. Paths ---------------------------------------------------------------------------------
  section("2. Cycle lane and walking path");
  // Longest secondary/tertiary road that neither meets rail nor an expressway: a plain street.
  const street = [...byClass("secondary"), ...byClass("tertiary")].filter((x) => x.path.length >= 3 && noRail(x.path) && !input.roads.some((m) => m.cls === "motorway" && lineCrossesPath(x.path, m.path))).sort((a, b) => roadLen(b) - roadLen(a))[0];
  r = checkChange(change("cycle_lane", line(...street.path), "Cycle lane along a real street"), ctx);
  show(r);
  ok(`cycle lane along a real ${street.cls} road (${Math.round(roadLen(street))} m) is ok`, r.status === "ok" && (r.alongRoadShare ?? 0) > 0.95, `${codes(r)} share ${r.alongRoadShare}`);
  r = checkChange(change("walk_link", line(...street.path), "Walking link along the same street"), ctx);
  ok("walking link along the same street is ok", r.status === "ok", codes(r));

  r = checkChange(change("cycle_lane", gBld, "Cycle lane through Westgate Tower"), ctx);
  show(r);
  ok("cycle lane through a building is blocked and names it", r.issues.some((i) => i.code === "path_through_building" && i.severity === "blocked" && i.feature?.name === "Westgate Tower"), codes(r));
  r = checkChange(change("walk_link", line(offset(townHall.centre, 0, 120), offset(townHall.centre, 180, 120)), "Off-road path through Jurong Town Hall"), ctx);
  ok("off-road walking path through a building is blocked", has(r, "path_through_building", "blocked"), codes(r));

  r = checkChange(change("cycle_lane", across(longestSeg(motorway), 160), "Cycle lane across the expressway"), ctx);
  show(r);
  const px = r.issues.find((i) => i.code === "path_crosses_expressway");
  ok("path across an expressway carriageway is blocked: it needs a bridge or underpass", !!px && px.severity === "blocked" && /bridge or underpass/.test(px.message) && px.feature?.type === "road" && /link bridge/.test(px.fix ?? ""), codes(r));
  r = checkChange(change("walk_link", across(longestSeg(motorway), 160), "Walking path across the expressway"), ctx);
  ok("a walking path across the same expressway is blocked too", r.status === "blocked" && has(r, "path_crosses_expressway", "blocked"), codes(r));
  r = checkChange(change("link_bridge", across(longestSeg(motorway), 160), "Link bridge across the expressway"), ctx);
  ok("a link bridge across the same expressway is itself the crossing: not flagged", !has(r, "path_crosses_expressway") && !has(r, "path_crosses_road"), codes(r));
  r = checkChange(change("trees", across(longestSeg(motorway), 160), "Street trees across the expressway"), ctx);
  ok("street trees are not a through route: no crossing warning", !has(r, "path_crosses_expressway") && !has(r, "path_crosses_rail") && !has(r, "path_crosses_road"), codes(r));
  // An ordinary road that itself crosses the expressway (a flyover or underpass): a path along it uses that crossing.
  const flyover = input.roads.filter((x) => !["motorway", "trunk"].includes(x.cls) && x.path.every(inArea) && input.roads.some((m) => m.cls === "motorway" && lineCrossesPath(x.path, m.path))).sort((a, b) => roadLen(a) - roadLen(b))[0];
  if (flyover) {
    r = checkChange(change("walk_link", line(...flyover.path), "Walking path along a road that crosses the expressway"), ctx);
    show(r);
    ok(`a path along a real ${flyover.cls} road that crosses the expressway uses that crossing: not flagged`, !has(r, "path_crosses_expressway"), codes(r));
  } else ok("an ordinary road crossing the expressway is available to test against", false);
  r = checkChange(change("walk_link", line(station.pos, offset(station.pos, 200, 60)), "Walking link out of Jurong East station"), ctx);
  show(r);
  ok("a path may start inside the station building", !r.issues.some((i) => i.code === "path_through_building" && /station building/.test(i.message)), codes(r));
  r = checkChange(change("bus_stop", pt(station.pos), "Bus stop on the station"), ctx);
  ok("a point change on the station's mapped position is inside the station building", r.issues.some((i) => i.code === "point_in_building" && /Jurong East station building/.test(i.message)), codes(r));
  r = checkChange(change("cycle_lane", gMajor, "Cycle lane across a primary road"), ctx);
  const pc = r.issues.find((i) => i.code === "path_crosses_road");
  ok("a path cutting across a primary road is reported, not blocked: it needs a marked crossing (signalised on a major road)", !!pc && pc.severity === "warning" && /needs a marked crossing/.test(pc.message) && pc.feature?.type === "road" && !!pc.location && /signalised/.test(pc.fix ?? "") && !r.issues.some((i) => i.feature?.type === "road" && i.severity === "blocked"), codes(r));
  r = checkChange(change("walk_link", minor.g, "Walking path across a minor road"), ctx);
  show(r);
  ok("a walking path across a minor road on open ground: warning only, one marked crossing", r.status === "warning" && r.issues.filter((i) => i.code === "path_crosses_road").length === 1 && /marked crossing/.test(r.issues.find((i) => i.code === "path_crosses_road")!.fix ?? ""), codes(r));
  const sideStreets = input.roads.filter((o) => o !== street && lineCrossesPath(street.path, o.path)).length;
  r = checkChange(change("walk_link", line(...street.path), "Walking link along the same street"), ctx);
  ok(`a path along a street does not report the ${sideStreets} side road(s) it passes at junctions`, !has(r, "path_crosses_road"), codes(r));

  r = checkChange(change("cycle_lane", line(...railLine.path), "Cycle lane drawn on the MRT track"), ctx);
  show(r);
  ok("path along rail track is blocked", has(r, "path_on_rail", "blocked") || Math.round(measure(line(...railLine.path)).lengthM) < ASSUMED.railAlongMinM.value, codes(r));
  const railGap = input.rail.filter((x) => x.path.every(inArea)).map((x) => across([x.path[0], x.path[1]], 80) as { type: "LineString"; coordinates: LngLat[] }).find((g) => clear(g.coordinates) && g.coordinates.every((p) => distM(p, station.pos) > 200 && inArea(p)))!;
  r = checkChange(change("walk_link", railGap, "Walking link across the MRT track"), ctx);
  show(r);
  ok("path across rail track warns that it needs a bridge or underpass", has(r, "path_crosses_rail", "warning") && r.status !== "blocked", codes(r));

  r = checkChange(change("bus_priority", line(...street.path), "Bus priority along a real street"), ctx);
  ok("bus priority along a real street is ok", r.status === "ok", codes(r));
  r = checkChange(change("bus_priority", minor.g, "Bus priority across open ground"), ctx);
  show(r);
  ok("bus priority drawn where there is no road is flagged as off-road", has(r, "onroad_off_road"), codes(r));

  // ---- 3. Zones ---------------------------------------------------------------------------------
  section("3. Trees and green zones");
  const pMid: LngLat = [(pSeg[0][0] + pSeg[1][0]) / 2, (pSeg[0][1] + pSeg[1][1]) / 2];
  r = checkChange(change("trees", squareAt(pMid, 60), "Green zone over a primary road"), ctx);
  show(r);
  const ar = r.issues.find((i) => i.code === "area_overlaps_road");
  ok("green zone over a real road reports the overlap, the share and the road", !!ar && /\d+% of/.test(ar.message) && ar.feature?.type === "road" && ar.basis === "assumed" && ar.assumed.some((a) => a.name === "roadLanes"), codes(r));
  ok("it reports the unusable share and what remains", (r.unusableShare ?? 0) > 0.05 && (r.remainingAreaM2 ?? 0) > 0 && (r.remainingAreaM2 ?? 0) < 3600, `share ${r.unusableShare} remaining ${r.remainingAreaM2}`);
  ok("partial overlap with a useful remainder offers the usable area", r.status === "blocked" || (!!r.reduction && r.reduction.areaM2 === Math.round(r.remainingAreaM2!)), JSON.stringify(r.reduction));
  ok("a green zone that only partly overlaps a road is a warning with a fix", r.status !== "blocked" ? ar?.severity === "warning" && /Redraw the zone clear of the carriageway/.test(ar.fix ?? "") : true, codes(r));
  // A planting strip drawn on the carriageway itself: 6 m wide along the primary road's longest segment.
  const h = headingDeg(pSeg[0], pSeg[1]);
  const a0 = offset(pMid, h, -25), a1 = offset(pMid, h, 25);
  const onRoad: ModifierGeometry = { type: "Polygon", coordinates: [[offset(a0, h + 90, 3), offset(a1, h + 90, 3), offset(a1, h - 90, 3), offset(a0, h - 90, 3), offset(a0, h + 90, 3)]] };
  r = checkChange(change("trees", onRoad, "Tree planting on the carriageway"), ctx);
  show(r);
  ok("a tree-planting zone lying on a carriageway is blocked, naming the road", r.status === "blocked" && has(r, "area_overlaps_road", "blocked") && (has(r, "area_mostly_unusable", "blocked") || has(r, "area_too_small", "blocked")) && (r.unusableShare ?? 0) > 0.5 && r.issues.find((i) => i.code === "area_overlaps_road")!.feature?.type === "road", `${codes(r)} share ${r.unusableShare}`);

  r = checkChange(change("trees", squareAt(westgate.centre, 40), "Green zone on Westgate Tower"), ctx);
  show(r);
  ok("green zone on a building footprint is blocked and names the building", r.status === "blocked" && r.issues.some((i) => i.code === "area_overlaps_building" && i.feature?.name === "Westgate Tower") && (has(r, "area_mostly_unusable") || has(r, "area_too_small")), codes(r));

  // Open ground: the first 50 m square on a 150 m lattice with no building, road or rail near it.
  let open: LngLat | null = null;
  for (let dx = -1500; dx <= 1500 && !open; dx += 150)
    for (let dy = -1500; dy <= 1500 && !open; dy += 150) {
      const p = offset(offset(station.pos, 90, dx), 0, dy);
      const ring = (squareAt(p, 50) as any).coordinates[0] as LngLat[];
      if (!ring.every(inArea)) continue;
      const near = (q: LngLat) => distM(q, p) < 60;
      if (input.buildings.some((b) => b.ring.some(near) || pointInRing(p, b.ring)) || input.roads.some((x) => densify(x.path, 10).some(near)) || input.rail.some((x) => densify(x.path, 10).some(near)) || distM(p, station.pos) < 150) continue;
      open = p;
    }
  if (!open) throw new Error("no open ground found");
  r = checkChange(change("trees", squareAt(open, 50), "Green zone on open ground"), ctx);
  show(r);
  ok("green zone on open ground is ok", r.status === "ok" && r.unusableShare === 0, codes(r));
  r = checkChange(buildKindModifier("congestion_zone", squareAt(pMid, 400), 2028, "Pricing zone over the town centre"), ctx);
  ok("a pricing zone is meant to cover roads and buildings: ok", r.status === "ok" && r.rule === "policy_zone", codes(r));

  // ---- 4. Roofs ---------------------------------------------------------------------------------
  section("4. Solar roof and rooftop farm");
  const solar = (b: { centre: LngLat }, label: string, kwh?: number) => {
    const m = change("solar", pt(b.centre), label);
    return kwh ? { ...m, effects: { ...m.effects, solarAnnualKWhDelta: kwh } } : m;
  };
  r = checkChange(solar(westgate, "Solar on Westgate Tower"), ctx);
  show(r);
  ok("standard solar on a real large roof is ok", r.status !== "blocked" && !has(r, "roof_too_small") && r.roof?.buildingName === "Westgate Tower", codes(r));
  console.log(`    roof: outline ${r.roof!.footprintM2} m², usable ${r.roof!.usableM2} m² (${r.roof!.usableBasis}), asked ${r.roof!.requestedM2} m²`);
  ok("requested panel area follows from the change's kWh", Math.abs(r.roof!.requestedM2 - 120_000 / ASSUMED.solarYieldKWhPerKwp.value / ASSUMED.solarKwpPerM2.value) < 1);
  ok("what could not be checked is listed (roof type and load)", r.notChecked.some((n) => /load capacity/.test(n)));

  const huge = solar(summit, "Oversized solar on The JTC Summit", 5_000_000);
  r = checkChange(huge, ctx);
  show(r);
  ok("an oversized solar request is blocked with the maximum that fits", has(r, "roof_too_small", "blocked") && !!r.reduction?.applicable && (r.reduction.kwp ?? 0) > 0, `${codes(r)} ${JSON.stringify(r.reduction)}`);
  ok("the maximum is the usable roof × the kWp-per-m² factor", Math.abs((r.reduction?.kwp ?? 0) - Math.floor(r.roof!.usableM2 * ASSUMED.solarKwpPerM2.value * 10) / 10) <= ASSUMED.solarKwpPerM2.value + 0.1, JSON.stringify(r.reduction));
  ok("usable roof is at most the usable share of the outline, and the setback bites", r.roof!.usableM2 <= r.roof!.footprintM2 * ASSUMED.roofUsableShare.value + 1 && r.roof!.usableBasis === "assumed");
  const reduced = reduceToFeasible(huge, r)!;
  ok("reduceToFeasible returns a smaller change that passes", !!reduced && reduced.effects.solarAnnualKWhDelta! < 5_000_000 && reduced.economics.capexUsd < huge.economics.capexUsd && !has(checkChange(reduced, ctx), "roof_too_small"), reduced ? codes(checkChange(reduced, ctx)) : "null");

  // Two farms on one roof: each fits alone, together they do not.
  const side = Math.floor(Math.sqrt((checkChange(solar(summit, "probe"), ctx).roof!.usableM2 * 0.7) / ASSUMED.roofUsableShare.value));
  const farmA = change("rooftop_farm", squareAt(summit.centre, side), "Rooftop farm A on The JTC Summit");
  const farmB = change("rooftop_farm", squareAt(offset(summit.centre, 90, 3), side), "Rooftop farm B on The JTC Summit");
  const alone = checkChange(farmB, ctx);
  ok("one farm sized to 70% of the usable roof is not blocked for size", !has(alone, "roof_too_small") && !has(alone, "roof_overcommitted") && alone.roof?.buildingName === "The Jtc Summit", codes(alone));
  let plan = checkPlan([farmA, farmB], ctx);
  plan.results.forEach(show);
  const rb = plan.byId[farmB.id];
  ok("a second farm on the same roof is blocked as over-committed, naming the first", plan.byId[farmA.id].status !== "blocked" || !has(plan.byId[farmA.id], "roof_overcommitted") ? has(rb, "roof_overcommitted", "blocked") && rb.issues.find((i) => i.code === "roof_overcommitted")!.otherModifierId === farmA.id : false, codes(rb));
  ok("it reports the maximum feasible size (about 30% of the usable roof)", !!rb.reduction?.applicable && Math.abs(rb.reduction.usableRoofM2! / rb.roof!.usableM2 - 0.3) < 0.03, JSON.stringify(rb.reduction));
  const farmB2 = reduceToFeasible(farmB, rb)!;
  plan = checkPlan([farmA, farmB2], ctx);
  ok("after reducing the second farm the roof is no longer over-committed", !!farmB2 && measure(farmB2.geometry).areaM2 < measure(farmB.geometry).areaM2 && !has(plan.byId[farmB.id], "roof_overcommitted") && farmB2.economics.capexUsd < farmB.economics.capexUsd, codes(plan.byId[farmB.id]));
  plan = checkPlan([farmA, solar(summit, "Solar beside the farm", 600_000)], ctx);
  ok("a farm and solar compete for the same roof", has(plan.results[1], "roof_overcommitted", "blocked") && (plan.results[1].reduction?.kwp ?? 0) > 0, codes(plan.results[1]));
  ok("checkChange(change, ctx, plan) gives the same answer as checkPlan", JSON.stringify(checkChange(farmB, ctx, [farmA]).issues.map((i) => i.code)) === JSON.stringify(rb.issues.map((i) => i.code)));

  // Every outline in the area that the screen indexed (it drops degenerate outlines under 1 m²): solar placed
  // on it and sized within its usable roof is never blocked.
  const indexed = new Set(ctx._.blds.map((b) => b.id));
  const roofSweep = input.buildings.filter((b) => indexed.has(b.id!) && b.ring.every(inArea)).map((b) => {
    let at = centroid(b.ring.slice(0, -1));
    if (!pointInRing(at, b.ring)) at = densify([b.ring[0], b.ring[Math.floor(b.ring.length / 2)]], 1).find((p) => pointInRing(p, b.ring)) ?? at;
    if (!pointInRing(at, b.ring)) return null;
    const usable = checkChange(solar({ centre: at }, "probe"), ctx).roof?.usableM2 ?? 0;
    return checkChange(solar({ centre: at }, "Solar sized to its roof", Math.max(1, Math.floor(usable * 0.9 * ASSUMED.solarKwpPerM2.value * ASSUMED.solarYieldKWhPerKwp.value))), ctx);
  }).filter((x): x is ChangeResult => !!x);
  const roofBlocked = roofSweep.filter((x) => x.status === "blocked");
  console.log(`    solar on every outline, sized to fit: ${roofSweep.length} roofs → ok ${roofSweep.filter((x) => x.status === "ok").length}, warning ${roofSweep.filter((x) => x.status === "warning").length}, blocked ${roofBlocked.length}`);
  ok("solar placed on a building outline and sized within its usable roof is never blocked", roofSweep.length > 900 && roofBlocked.length === 0, roofBlocked.slice(0, 3).map(codes).join(" / "));
  ok("on an outline the roof is always found, and no ground rule (building, road, rail) is applied to it", roofSweep.every((x) => x.rule === "roof" && !!x.roof && !has(x, "roof_not_found") && !has(x, "roof_nearest_used") && x.issues.every((i) => i.code.startsWith("roof_"))), roofSweep.filter((x) => !(x.rule === "roof" && !!x.roof && !has(x, "roof_not_found") && !has(x, "roof_nearest_used") && x.issues.every((i) => i.code.startsWith("roof_")))).slice(0, 3).map(codes).join(" / "));

  const beside = offset(densify([summit.ring[0], summit.ring[1]], 1)[1], headingDeg(summit.centre, summit.ring[0]), 6);
  r = checkChange(solar({ centre: beside }, "Solar placed beside a roof"), ctx);
  ok("solar placed just off an outline is checked against the nearest roof, with a warning saying which", input.buildings.some((b) => pointInRing(beside, b.ring)) || has(r, "roof_nearest_used", "warning"), codes(r));
  const wrong = input.namedBuildings!.find((n) => n.name === "Genting Hotel Jurong" && distM(n.pos, station.pos) < 60);
  ok("a listed position that falls outside every outline does not lend its name to a neighbour", !!wrong && !ctx._.blds.some((b) => b.station && b.name === "Genting Hotel Jurong"));
  r = checkChange(solar({ centre: open }, "Solar on open ground"), ctx);
  ok("solar with no building under it is blocked", has(r, "roof_not_found", "blocked"), codes(r));
  const small = ctx._.blds.filter((b) => b.areaM2 > 40 && b.areaM2 < 120).map((b) => input.buildings.find((x) => x.id === b.id)!).find((b) => inArea(b.ring[0]))!;
  r = checkChange(solar({ centre: centroid(small.ring.slice(0, -1)) }, "Solar on a small roof"), ctx);
  show(r);
  ok(`standard solar on a real ${Math.round(ringAreaM2(small.ring))} m² roof is blocked as too small`, has(r, "roof_too_small", "blocked"), codes(r));
  const shaded = ctx._.blds.map((b) => ({ b, raw: input.buildings.find((x) => x.id === b.id)! })).filter((x) => x.b.heightM != null && x.b.areaM2 > 400 && inArea(x.raw.ring[0])).map((x) => checkChange(solar({ centre: centroid(x.raw.ring.slice(0, -1)) }, "probe"), ctx)).filter((x) => has(x, "roof_shaded"));
  console.log(`    shading screen: ${shaded.length} of the roofs over 400 m² with a height are flagged as heavily shaded by a taller neighbour`);
  if (shaded[0]) console.log(`    e.g. ${shaded[0].issues.find((i) => i.code === "roof_shaded")!.message}`);
  ok("the shading screen fires on real height data", shaded.length > 0 && shaded.every((x) => x.issues.find((i) => i.code === "roof_shaded")!.basis === "assumed"));

  // ---- 5. Points --------------------------------------------------------------------------------
  section("5. Bus stops, EV chargers and other point changes");
  r = checkChange(change("bus_stop", pt(westgate.centre), "Bus stop inside Westgate Tower"), ctx);
  show(r);
  ok("a point change inside a building is blocked and names it", r.issues.some((i) => i.code === "point_in_building" && i.severity === "blocked" && i.feature?.name === "Westgate Tower" && i.basis === "measured"), codes(r));
  r = checkChange(change("ev_charging", pt(westgate.centre), "EV chargers inside Westgate Tower"), ctx);
  ok("EV chargers inside a building outline are blocked", has(r, "point_in_building", "blocked"), codes(r));

  const stop = input.busStops.filter((s) => s.name && inArea(s.pos)).sort((a, b) => distM(a.pos, station.pos) - distM(b.pos, station.pos))[0];
  r = checkChange(change("bus_stop", pt(stop.pos), `New bus stop at ${stop.name}`), ctx);
  show(r);
  ok("a bus stop on top of an existing stop is blocked as a duplicate, naming the stop", r.issues.some((i) => i.code === "point_duplicate_stop" && i.severity === "blocked" && i.feature?.name === stop.name), codes(r));

  // Kerb of the plain street: beside its longest segment, clear of buildings and other stops.
  const sSeg = longestSeg(street);
  const kerb = offset([(sSeg[0][0] + sSeg[1][0]) / 2, (sSeg[0][1] + sSeg[1][1]) / 2], headingDeg(sSeg[0], sSeg[1]) + 90, 6);
  const nearestStop = Math.min(...input.busStops.map((s) => distM(s.pos, kerb)));
  r = checkChange(change("ev_charging", pt(kerb), "EV chargers at the kerb of a real street"), ctx);
  show(r);
  ok("EV chargers at the kerb of a real street are ok", r.status === "ok" || input.buildings.some((b) => pointInRing(kerb, b.ring)), codes(r));
  r = checkChange(change("bus_stop", pt(kerb), "Bus stop at the kerb of a real street"), ctx);
  ok(`a bus stop there (${Math.round(nearestStop)} m from the nearest stop) follows the spacing rule`, nearestStop >= ASSUMED.minStopSpacingM.value ? r.status === "ok" : has(r, nearestStop < ASSUMED.duplicateStopM.value ? "point_duplicate_stop" : "point_close_to_stop"), codes(r));
  r = checkChange(change("bus_stop", pt(open), "Bus stop on open ground"), ctx);
  show(r);
  ok("a bus stop away from any road is blocked", has(r, "point_far_from_road", "blocked"), codes(r));
  r = checkChange(change("ev_charging", pt(open), "EV chargers on open ground"), ctx);
  ok("EV chargers away from any mapped road get a warning, not a block", has(r, "point_far_from_road", "warning") && r.status === "warning", codes(r));

  // ---- 6. Boundary, plan-level, highlights --------------------------------------------------------
  section("6. Area boundary, changes against each other, map highlights");
  const clementi: LngLat = [103.7649, 1.3151];
  r = checkChange(change("bus_stop", pt(clementi), "Bus stop in Clementi"), ctx);
  ok("a change outside the area boundary is blocked", !inArea(clementi) && has(r, "outside_area", "blocked"), codes(r));
  r = checkChange(change("cycle_lane", line(station.pos, clementi), "Cycle lane running out of the area"), ctx);
  ok("a line that leaves the area is blocked with the share outside", /\d+% of/.test(r.issues.find((i) => i.code === "outside_area")?.message ?? ""), codes(r));
  r = checkChange({ ...change("bus_stop", pt(kerb), "Broken"), geometry: { type: "Point", coordinates: [NaN, 1] as LngLat } }, ctx);
  ok("a change with no usable position is blocked, not thrown", has(r, "invalid_geometry", "blocked"));

  const zoneA = change("trees", squareAt(open, 50), "Green zone A"), zoneB = change("trees", squareAt(offset(open, 90, 10), 50), "Green zone B");
  plan = checkPlan([zoneA, zoneB], ctx);
  ok("two zones on the same ground: the later one is blocked, naming the first", plan.byId[zoneA.id].status === "ok" && has(plan.byId[zoneB.id], "plan_overlaps_change", "blocked") && plan.byId[zoneB.id].issues[0].otherModifierId === zoneA.id, codes(plan.byId[zoneB.id]));
  plan = checkPlan([zoneA, change("new_road", lineAt(open, 120, 10), "New road through the new green zone")], ctx);
  ok("a new road through a planned green zone is blocked", has(plan.results[1], "plan_road_through_change", "blocked"), codes(plan.results[1]));
  plan = checkPlan([change("ev_charging", pt(kerb), "Chargers 1"), change("ev_charging", pt(offset(kerb, 0, 8)), "Chargers 2")], ctx);
  ok("two point changes of one kind in the same place: the later is a duplicate", has(plan.results[1], "plan_duplicate", "blocked"), codes(plan.results[1]));
  plan = checkPlan([change("cycle_lane", line(...street.path), "Lane 1"), change("cycle_lane", line(...street.path), "Lane 2"), change("trees", line(...street.path), "Street trees")], ctx);
  ok("the same line twice warns; a different kind on the same street does not", has(plan.results[1], "plan_duplicate", "warning") && !has(plan.results[2], "plan_duplicate"), plan.results.map(codes).join(" / "));
  ok("plan summary counts add up", plan.counts.ok + plan.counts.warning + plan.counts.blocked === 3 && /3 changes checked/.test(plan.summary), plan.summary);
  ok("an empty plan is ok", checkPlan([], ctx).status === "ok");

  plan = checkPlan([change("new_road", both, "Road"), change("trees", squareAt(pMid, 60), "Zone"), change("bus_stop", pt(westgate.centre), "Stop")], ctx);
  const hl = conflictHighlights(plan);
  ok("conflictHighlights returns GeoJSON points and lines tagged with the change and the code", hl.length >= 4 && hl.some((f) => f.geometry.type === "LineString" && f.properties.role === "stretch") && hl.some((f) => f.geometry.type === "Point") && hl.every((f) => f.type === "Feature" && !!f.properties.modifierId && !!f.properties.code && !!f.properties.message), String(hl.length));
  ok("every highlight coordinate is a finite [lng, lat] near Jurong East", hl.every((f) => (f.geometry.type === "Point" ? [f.geometry.coordinates] : f.geometry.coordinates).every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]) && distM(p, station.pos) < 8000)));
  ok("highlights for one change equal that change's share of the plan's", conflictHighlights(plan.results[0]).length === hl.filter((f) => f.properties.modifierId === plan.results[0].modifierId).length);
  ok("results are plain JSON", JSON.parse(JSON.stringify(plan)).results.length === 3);
  ok("every issue has a message, a basis, and assumed constants exactly when the basis is assumed-only", plan.results.flatMap((x) => x.issues).every((i) => i.message.length > 10 && (i.basis === "measured" || i.assumed.length > 0)));
  ok("feasibilityLine gives one sentence for chat", /^Not feasible as drawn: /.test(feasibilityLine(plan.results[2])) && feasibilityLine(checkChange(zoneA, ctx)) === "Passed the placement screen.");

  // The index must not lose anything: a context holding only the one conflicting feature gives the same issue.
  const only = buildContext({ ...input, roads: [primary], buildings: [input.buildings.find((b) => b.id === westgate.id)!], namedBuildings: input.namedBuildings!.filter((n) => n.name === "Westgate Tower"), rail: [], stations: [], busStops: [], nature: [] });
  const single = checkChange(change("new_road", both, "Road"), only), full = plan.results[0];
  ok("indexed full-area result contains the single-feature result", single.issues.filter((i) => i.severity === "blocked").every((i) => full.issues.some((j) => j.code === i.code && j.feature?.name === i.feature?.name)), `${codes(single)} vs ${codes(full)}`);

  // ---- 7. Changes as the chat editor builds them --------------------------------------------------
  section("7. Changes built by the chat editor");
  const world = await loadBaselineWorld("jurong_east", 2026);
  const chatCtx: ChatContext = { areaName: "Jurong East", areaCentre: station.pos, places: world.nodes.filter((n) => n.type !== "building").map((n) => ({ name: n.name, type: n.type === "mrt_station" ? "station" as const : "bus_stop" as const, pos: [n.lng, n.lat] as LngLat })), startYear: 2026, endYear: 2036, money: (u) => `US$${Math.round(u)}` };
  let state: ChatState = { modifiers: [], shocks: [], year: 2027, selectedId: null };
  for (const args of [{ kind: "cycle_lane", from: "Jurong East", to: "Chinese Garden" }, { kind: "bus_stop", where: "Jurong East" }, { kind: "solar", where: "centre" }, { kind: "rooftop_farm", where: "centre" }, { kind: "trees", where: "Chinese Garden" }]) {
    const out = applyCall({ name: "add_change", args }, state, chatCtx);
    if (out.type === "state") state = out.state;
    else ok(`chat add_change ${args.kind}`, false, out.type === "error" ? out.message : out.type);
  }
  plan = checkPlan(state.modifiers, ctx);
  plan.results.forEach(show);
  ok("every change the chat editor adds gets a result", plan.results.length === 5 && plan.results.every((x) => x.rule && x.status));
  const chatRoad = applyCall({ name: "add_change", args: { kind: "new_road", from: "Jurong East", to: "Chinese Garden" } }, state, chatCtx);
  const roadMod = chatRoad.type === "state" ? chatRoad.state.modifiers[chatRoad.state.modifiers.length - 1] : null;
  ok("chat add_change new_road builds a new-road line that the new-road rules screen", !!roadMod && roadMod.kind === "new_road" && roadMod.geometry.type === "LineString" && checkChange(roadMod, ctx).rule === "new_road", chatRoad.type === "error" ? chatRoad.message : "");
  if (roadMod) show(checkChange(roadMod, ctx));
  console.log(`    ${plan.summary}`);

  // ---- 8. Sweep of the autopilot's candidate sites --------------------------------------------------
  section("8. Candidate sites (lib/next/autopilot.ts candidateSites)");
  const areaData = areaDataFromWorld(world, 2027);
  const bca = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/sg/buildings.json"), "utf8")).buildings.filter((b: any) => b.area === "jurong_east" && typeof b.lat === "number" && typeof b.lng === "number");
  const sweeps: [string, WorldModifier[]][] = [
    ["roofs from the world file (measured solar capacity)", candidateSites(areaData).map((x) => x.modifier)],
    ["roofs from the BCA listing, as the workspace builds them", candidateSites({ ...areaData, roofs: bca.map((b: any) => ({ name: b.name, pos: [b.lng, b.lat] as LngLat, kwp: b.rooftop_solar?.kwp, areaM2: b.gfa_m2 })) }).map((x) => x.modifier)],
  ];
  for (const [name, mods] of sweeps) {
    const each = mods.map((m) => checkChange(m, ctx));
    const count = (s: string) => each.filter((x) => x.status === s).length;
    console.log(`  ${name}: ${mods.length} candidates, each checked alone → ok ${count("ok")}, warning ${count("warning")}, blocked ${count("blocked")}`);
    for (const x of each) {
      console.log(`    ${x.status.toUpperCase().padEnd(7)} ${x.label}${x.alongRoadShare != null ? ` [${Math.round(x.alongRoadShare * 100)}% along a road]` : ""}`);
      for (const i of x.issues) console.log(`            ${i.severity}: ${i.code} — ${i.message}`);
    }
    const together = checkPlan(mods, ctx);
    console.log(`  the same ${mods.length} as one plan → ok ${together.counts.ok}, warning ${together.counts.warning}, blocked ${together.counts.blocked} (${together.elapsedMs.toFixed(1)} ms)`);
    const extra = together.results.flatMap((x) => x.issues.filter((i) => i.code.startsWith("plan_") || i.code === "roof_overcommitted").map((i) => `${x.label}: ${i.code}`));
    for (const e of extra) console.log(`    plan-level: ${e}`);
    ok(`${name}: every candidate gets a result`, each.length === mods.length && mods.length >= 8 && each.every((x) => ["ok", "warning", "blocked"].includes(x.status)));
    ok(`${name}: alone and as a plan agree on each candidate's own issues`, each.every((x) => x.issues.every((i) => together.byId[x.modifierId].issues.some((j) => j.code === i.code))));
  }

  // ---- 9. Timing ------------------------------------------------------------------------------------
  section("9. Timing (full Jurong East data)");
  const twelve = sweeps[1][1];
  const time = (fn: () => void, n: number) => { const t = performance.now(); for (let i = 0; i < n; i++) fn(); return (performance.now() - t) / n; };
  checkPlan(twelve, ctx); // warm the roof cache and the JIT
  const planMs = time(() => checkPlan(twelve, ctx), 30);
  const forty = Array.from({ length: 40 }, (_, i) => ({ ...twelve[i % twelve.length], id: `x${i}` }));
  const fortyMs = time(() => checkPlan(forty, ctx), 10);
  const bigRoad = change("new_road", line(offset(station.pos, 250, 2400), offset(station.pos, 70, 2400)), "4.8 km road across the area");
  const roadMs = time(() => checkChange(bigRoad, ctx), 30);
  const bigZone = change("trees", squareAt(station.pos, 400), "16 ha zone over the town centre");
  const zoneMs = time(() => checkChange(bigZone, ctx), 30);
  const buildMs = time(() => buildContext(input), 5);
  console.log(`  index build: ${buildMs.toFixed(1)} ms (once per area)`);
  console.log(`  plan of ${twelve.length} candidates: ${planMs.toFixed(2)} ms    plan of 40 changes (the product's limit): ${fortyMs.toFixed(2)} ms`);
  console.log(`  one 4.8 km new road across the whole area: ${roadMs.toFixed(2)} ms    one 16 ha zone over the town centre: ${zoneMs.toFixed(2)} ms`);
  ok("a 12-change plan checks in under 25 ms", planMs < 25, `${planMs.toFixed(1)} ms`);
  ok("a 40-change plan checks in under 100 ms", fortyMs < 100, `${fortyMs.toFixed(1)} ms`);
  ok("the worst single change checks in under 25 ms", Math.max(roadMs, zoneMs) < 25, `${Math.max(roadMs, zoneMs).toFixed(1)} ms`);
  ok("the index builds in under 250 ms", buildMs < 250, `${buildMs.toFixed(0)} ms`);

  console.log(`\n${fail === 0 ? "PASS" : "FAIL"}: ${pass} checks passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
