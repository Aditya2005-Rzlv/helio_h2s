// Street routing and kerb placement checks, on the real Jurong East road and building data.
// Covers the graph (size, connectivity, build time), routes between real stop pairs (cross-checked
// by brute force against the raw road lines and building outlines), the autopilot's candidate sites
// and the chat editor's examples before and after routing, changes that must stay blocked, and
// that the simulation's inputs and results are untouched.
// Run: npx tsx scripts/verify-next-roadroute.ts
import { buildContext, checkChange, checkPlan, roadGraphOf, routeChange, routePlan, ASSUMED, type ChangeResult, type ContextInput } from "../lib/next/feasibility";
import { loadFeasibilityInput } from "../lib/next/feasibilityData";
import { buildRoadGraph, findRoute, routeAlongRoads, kerbPoint, kerbPlacement, routedModifier, routeModifier, routedOf, displayGeometry, displayModifiers, profileFor, ROUTE_ASSUMED, type RoutedModifier, type RouteProfile } from "../lib/next/roadRoute";
import { buildKindModifier, type ModifierKind } from "../lib/next/kinds";
import { buildModifier } from "../lib/compass/flow/scenario";
import { candidateSites, areaDataFromWorld } from "../lib/next/autopilot";
import { applyCall, type ChatContext, type ChatState } from "../lib/next/chat";
import { loadBaselineWorld } from "../lib/compass/world/buildWorld";
import { simulateTimeline } from "../lib/compass/world/simulateTimeline";
import { distM, offset, squareAt, pointInRing, centroid, translate, lineLengthM, toXY, type LngLat } from "../lib/next/geo";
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
const pctS = (x: number) => `${(x * 100).toFixed(1)}%`;

const CAPS: Partial<Record<ModifierKind, string[]>> = { trees: ["adds_shade"], cycle_lane: ["allows_cycling"], walk_link: ["walk_link"], covered_walkway: ["rain_protection", "walk_link"], solar: ["solar_canopy"], ev_charging: ["ev_charging"], bus_priority: ["better_bus"] };
let seq = 0;
function change(kind: ModifierKind, geometry: ModifierGeometry, label: string): WorldModifier {
  const caps = CAPS[kind];
  const m = caps ? buildModifier({ geometry, capabilityIds: caps, costTier: "med", builtYear: 2028, label }) : buildKindModifier(kind, geometry, 2028, label);
  return { ...m, id: `r${++seq}`, kind };
}

(async () => {
  const input: ContextInput = await loadFeasibilityInput("jurong_east");
  const ctx = buildContext(input);
  const world = await loadBaselineWorld("jurong_east", 2026);

  // ---- Independent brute force on the raw input (no shared code with the router) ------------------
  const o: LngLat = input.roads[0].path[0];
  const roadSegs: [number, number, number, number][] = [];
  for (const r of input.roads) for (let i = 1; i < r.path.length; i++) { const a = toXY(r.path[i - 1], o), b = toXY(r.path[i], o); roadSegs.push([a[0], a[1], b[0], b[1]]); }
  const cell = 100, bins = new Map<string, number[]>();
  roadSegs.forEach((s, i) => {
    for (let ix = Math.floor(Math.min(s[0], s[2]) / cell); ix <= Math.floor(Math.max(s[0], s[2]) / cell); ix++)
      for (let iy = Math.floor(Math.min(s[1], s[3]) / cell); iy <= Math.floor(Math.max(s[1], s[3]) / cell); iy++) {
        const k = `${ix},${iy}`;
        (bins.get(k) ?? bins.set(k, []).get(k)!).push(i);
      }
  });
  const distToRoads = (p: LngLat) => {
    const q = toXY(p, o);
    let d = Infinity;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const i of bins.get(`${Math.floor(q[0] / cell) + dx},${Math.floor(q[1] / cell) + dy}`) ?? []) {
          const [ax, ay, bx, by] = roadSegs[i];
          const l2 = (bx - ax) ** 2 + (by - ay) ** 2;
          const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((q[0] - ax) * (bx - ax) + (q[1] - ay) * (by - ay)) / l2));
          d = Math.min(d, Math.hypot(q[0] - ax - t * (bx - ax), q[1] - ay - t * (by - ay)));
        }
    return d;
  };
  const densify = (g: LngLat[], step = 1) => { const out: LngLat[] = []; for (let i = 1; i < g.length; i++) { const n = Math.max(1, Math.ceil(distM(g[i - 1], g[i]) / step)); for (let k = i === 1 ? 0 : 1; k <= n; k++) out.push([g[i - 1][0] + ((g[i][0] - g[i - 1][0]) * k) / n, g[i - 1][1] + ((g[i][1] - g[i - 1][1]) * k) / n]); } return out; };
  const stationBuildings = new Set(input.buildings.filter((b) => input.stations.some((s) => pointInRing(s.pos, b.ring))).map((b) => b.id));
  const bldBox = input.buildings.map((b) => ({ b, x0: Math.min(...b.ring.map((p) => p[0])), x1: Math.max(...b.ring.map((p) => p[0])), y0: Math.min(...b.ring.map((p) => p[1])), y1: Math.max(...b.ring.map((p) => p[1])) }));
  /** Most metres a line spends inside any one building outline (1 m samples), stations excluded on request. */
  const worstBuildingM = (g: LngLat[], skipStations: boolean) => {
    const pts = densify(g, 1);
    const x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0])), y0 = Math.min(...pts.map((p) => p[1])), y1 = Math.max(...pts.map((p) => p[1]));
    let worst = 0;
    for (const c of bldBox) {
      if (c.x1 < x0 || c.x0 > x1 || c.y1 < y0 || c.y0 > y1) continue;
      if (skipStations && stationBuildings.has(c.b.id)) continue;
      const m = pts.filter((p) => p[0] >= c.x0 && p[0] <= c.x1 && p[1] >= c.y0 && p[1] <= c.y1 && pointInRing(p, c.b.ring)).length;
      if (m > worst) worst = m;
    }
    return worst;
  };
  /** Share of a line (1 m samples) within `tolM` of a raw road centre line. */
  const alongShare = (g: LngLat[], tolM = 1.5) => { const pts = densify(g, 1); return pts.filter((p) => distToRoads(p) <= tolM).length / pts.length; };

  // ---- 1. Graph -----------------------------------------------------------------------------------
  section("1. Street graph (full Jurong East road data)");
  const graph = roadGraphOf(ctx);
  const st = graph.stats;
  console.log(`  ${st.roads} road lines → ${st.nodes} junction nodes, ${st.edges} edges, ${(st.totalLengthM / 1000).toFixed(1)} km`);
  console.log(`  by class (km): ${Object.entries(st.lengthByClassM).map(([c, m]) => `${c} ${(m / 1000).toFixed(1)}`).join(", ")}`);
  console.log(`  junctions added: ${st.endSplits} where a road end met the middle of another road, ${st.crossingSplits} where two roads crossed with no shared vertex; ${st.crossingsNotJoined} crossings of expressway-class lines left unjoined (assumed grade separation)`);
  console.log(`  ${st.components} connected components; the largest holds ${pctS(st.largestComponentShare)} of road length (node snap ${st.nodeSnapM} m)`);
  console.log(`  ${st.edgesThroughBuildings} edges (${(st.lengthThroughBuildingsM / 1000).toFixed(2)} km, ${pctS(st.lengthThroughBuildingsM / st.totalLengthM)}) are mapped through a building outline for more than ${ROUTE_ASSUMED.buildingToleranceM} m and are not routed over`);
  ok("the graph holds every road line", st.roads === input.roads.filter((r) => r.path.length >= 2).length);
  console.log(`  leaving motorways out (only the plain shortest-path profile uses them): the largest component holds ${pctS(st.largestComponentShareExMotorway)} of the remaining road length`);
  ok("at least 85% of all road length, and 90% of non-motorway length, is in the largest connected component", st.largestComponentShare >= 0.85 && st.largestComponentShareExMotorway >= 0.9, `${pctS(st.largestComponentShare)} / ${pctS(st.largestComponentShareExMotorway)}`);
  for (const tol of [1, 2, 8]) {
    const g2 = buildRoadGraph({ roads: input.roads, origin: ctx.origin, nodeSnapM: tol });
    console.log(`    for comparison, node snap ${tol} m: ${g2.stats.nodes} nodes, ${g2.stats.components} components, largest ${pctS(g2.stats.largestComponentShare)}`);
  }
  const buildTimes = [0, 1, 2].map(() => { const t = performance.now(); buildRoadGraph({ roads: input.roads, buildings: input.buildings, origin: ctx.origin }); return performance.now() - t; });
  console.log(`  graph build: ${buildTimes.map((t) => t.toFixed(0)).join(", ")} ms over three runs (once per area)`);
  ok("the graph builds in under 500 ms", Math.min(...buildTimes) < 500, `${Math.min(...buildTimes).toFixed(0)} ms`);

  // A small hand-made network: the junction rules, checked on known geometry.
  const m = (x: number, y: number): LngLat => offset(offset([103.74, 1.33], 90, x), 0, y);
  const toy = buildRoadGraph({
    origin: [103.74, 1.33],
    roads: [
      { cls: "tertiary", path: [m(0, 0), m(400, 0)] },             // through street, no vertex at x=200 or x=300
      { cls: "residential", path: [m(200, 0), m(200, 200)] },      // ends on the middle of it (T)
      { cls: "residential", path: [m(300, -100), m(300, 100)] },   // crosses it with no shared vertex (X)
      { cls: "motorway", path: [m(100, -100), m(100, 100)] },      // crosses it with no shared vertex: not joined
      { cls: "residential", path: [m(100, 100), m(100, 300)] },    // reachable only through the motorway
      { cls: "residential", path: [m(1000, 0), m(1200, 0)] },      // an island
    ],
  });
  ok("toy network: a T and an X without shared vertices become junctions; the expressway crossing does not", toy.stats.endSplits === 1 && toy.stats.crossingSplits === 1 && toy.stats.crossingsNotJoined === 1, JSON.stringify(toy.stats));
  let rt = findRoute(m(200, 190), m(300, 90), toy, { profile: "active" });
  ok("toy network: a route turns at the T and the X (190 + 100 + 90 = 380 m)", rt.ok && Math.abs(rt.lengthM - 380) < 1.5 && rt.path.length === 4, rt.ok ? `${rt.lengthM.toFixed(1)} m, ${rt.path.length} points` : rt.message);
  rt = findRoute(m(0, 5), m(100, 290), toy, { profile: "active", maxSnapM: 20 });
  ok("toy network: a street reachable only along an expressway is not connected for a walking route, and says so", !rt.ok && rt.reason === "not_connected", JSON.stringify(rt).slice(0, 120));
  rt = findRoute(m(0, 5), m(100, 290), toy, { profile: "any", maxSnapM: 20 });
  ok("toy network: the expressway crossing is not a junction for any profile", !rt.ok && rt.reason === "not_connected");
  rt = findRoute(m(0, 5), m(1100, 5), toy, { profile: "active", maxSnapM: 20 });
  ok("toy network: ends on separate parts of the network return no path (not a wrong one)", !rt.ok && rt.reason === "not_connected" && routeAlongRoads(m(0, 5), m(1100, 5), toy, { profile: "active", maxSnapM: 20 }) === null);
  rt = findRoute(m(0, 5), m(600, 500), toy, { profile: "active" });
  ok("toy network: an end too far from any road returns no path and names the end", !rt.ok && rt.reason === "to_too_far", JSON.stringify(rt).slice(0, 120));
  rt = findRoute(m(50, 3), m(350, -3), toy, { profile: "active" });
  ok("toy network: two points on one street give the run between them", rt.ok && Math.abs(rt.lengthM - 300) < 1 && Math.abs(rt.snappedFromM - 3) < 0.1, rt.ok ? `${rt.lengthM}` : rt.message);

  // ---- 2. Routes between real stop pairs ------------------------------------------------------------
  section("2. Routes between real stop pairs (the district's busiest corridors)");
  const nodes = new Map(world.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const pairs: { from: string; to: string; a: LngLat; b: LngLat }[] = [];
  for (const e of [...world.edges].sort((p, q) => q.totalTripsDaily - p.totalTripsDaily)) {
    const f = nodes.get(e.from), t = nodes.get(e.to);
    if (!f || !t) continue;
    const key = [e.from, e.to].sort().join("|");
    if (seen.has(key) || distM([f.lng, f.lat], [t.lng, t.lat]) < 100) continue;
    seen.add(key);
    pairs.push({ from: f.name, to: t.name, a: [f.lng, f.lat], b: [t.lng, t.lat] });
    if (pairs.length >= 300) break;
  }
  const profiles: RouteProfile[] = ["active", "street", "bus"];
  for (const profile of profiles) {
    let found = 0, minShare = 1, worstBld = 0, zeroBld = 0, totalMs = 0, maxMs = 0, sumDetour = 0, maxSnap = 0, onExpressway = 0;
    const fails: Record<string, number> = {};
    const failed: string[] = [];
    let worstName = "";
    for (const p of pairs) {
      const t = performance.now();
      const r = findRoute(p.a, p.b, graph, { profile });
      const ms = performance.now() - t;
      totalMs += ms;
      maxMs = Math.max(maxMs, ms);
      if (!r.ok) { fails[r.reason] = (fails[r.reason] ?? 0) + 1; failed.push(`${p.from} → ${p.to}`); continue; }
      found++;
      const share = alongShare(r.path);
      if (share < minShare) [minShare, worstName] = [share, `${p.from} → ${p.to}`];
      const inB = worstBuildingM(r.path, profile === "active");
      worstBld = Math.max(worstBld, inB);
      if (inB === 0) zeroBld++;
      sumDetour += r.lengthM / r.straightM;
      maxSnap = Math.max(maxSnap, r.snappedFromM, r.snappedToM);
      if ((r.classes.motorway ?? 0) > 0) onExpressway++;
    }
    console.log(`  ${profile}: ${found} of ${pairs.length} pairs routed${Object.keys(fails).length ? ` (no path: ${Object.entries(fails).map(([k, v]) => `${v} ${k}`).join(", ")})` : ""}; least share on a road line ${pctS(minShare)}${minShare < 1 ? ` (${worstName})` : ""}; most metres inside one building ${worstBld} (${zeroBld} routes touch none); mean route ÷ straight ${(sumDetour / Math.max(1, found)).toFixed(2)}; furthest end snap ${maxSnap.toFixed(0)} m; ${(totalMs / pairs.length).toFixed(2)} ms per route, slowest ${maxMs.toFixed(1)} ms`);
    if (failed.length && profile === "active") console.log(`    no path: ${failed.join("; ")}`);
    ok(`${profile}: at least 95% of the stop pairs get a route`, found / pairs.length >= 0.95, `${found}/${pairs.length}`);
    ok(`${profile}: every route follows a mapped road for at least 95% of its length (brute force, 1.5 m)`, minShare >= 0.95, `${pctS(minShare)} ${worstName}`);
    ok(`${profile}: no route runs through a building beyond the ${ROUTE_ASSUMED.buildingToleranceM} m outline tolerance (brute force)`, worstBld <= ROUTE_ASSUMED.buildingToleranceM + 1, `${worstBld} m`);
    ok(`${profile}: no route uses a motorway`, onExpressway === 0, String(onExpressway));
    ok(`${profile}: a route takes under 10 ms on average and under 50 ms at worst`, totalMs / pairs.length < 10 && maxMs < 50, `${(totalMs / pairs.length).toFixed(2)} / ${maxMs.toFixed(1)} ms`);
  }
  // Symmetry and determinism.
  const p0 = pairs[0];
  const ab = routeAlongRoads(p0.a, p0.b, graph, { profile: "active" })!, ba = routeAlongRoads(p0.b, p0.a, graph, { profile: "active" })!;
  ok("a route and its reverse have the same length; the same call twice gives the same path", Math.abs(ab.lengthM - ba.lengthM) < 0.5 && JSON.stringify(routeAlongRoads(p0.a, p0.b, graph, { profile: "active" })) === JSON.stringify(ab));
  ok("a point in the sea returns null", routeAlongRoads([103.60, 1.20], p0.b, graph, { profile: "active" }) === null && findRoute([NaN, 1], p0.b, graph).ok === false);

  // ---- 3. Autopilot candidates before and after routing ---------------------------------------------
  section("3. Autopilot candidate sites (candidateSites), as drawn and after routing");
  const areaData = areaDataFromWorld(world, 2027);
  const bca = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/sg/buildings.json"), "utf8")).buildings.filter((b: any) => b.area === "jurong_east" && typeof b.lat === "number" && typeof b.lng === "number");
  const sweeps: [string, WorldModifier[]][] = [
    ["roofs from the BCA listing, as the workspace builds them", candidateSites({ ...areaData, roofs: bca.map((b: any) => ({ name: b.name, pos: [b.lng, b.lat] as LngLat, kwp: b.rooftop_solar?.kwp, areaM2: b.gfa_m2 })) }).map((x) => x.modifier)],
    ["roofs from the world file (measured solar capacity)", candidateSites(areaData).map((x) => x.modifier)],
  ];
  const tally = (rs: ChangeResult[]) => `ok ${rs.filter((x) => x.status === "ok").length}, warning ${rs.filter((x) => x.status === "warning").length}, blocked ${rs.filter((x) => x.status === "blocked").length}`;
  let routedTwelve: RoutedModifier[] = [];
  for (const [name, mods] of sweeps) {
    const before = mods.map((x) => checkChange(x, ctx));
    const routed = mods.map((x) => routeChange(x, ctx));
    const after = routed.map((x) => checkChange(x.modifier, ctx));
    if (!routedTwelve.length) routedTwelve = routed.map((x) => x.modifier);
    console.log(`  ${name}: ${mods.length} candidates`);
    console.log(`    as drawn      → ${tally(before)}`);
    console.log(`    after routing → ${tally(after)}`);
    routed.forEach((x, i) => {
      const r = routedOf(x.modifier), b = before[i], a = after[i];
      const how = r?.how === "street_path" ? `street path ${r.lengthM} m (drawn ${r.drawnLengthM} m; ends ${r.snappedFromM} m and ${r.snappedToM} m from the network; ${Object.entries(r.classes ?? {}).map(([c, v]) => `${c} ${v} m`).join(", ")})` : r?.how === "kerb" ? `kerb, moved ${r.movedM} m` : x.routing === "failed" ? `not routed: ${x.message}` : "not a street-following change";
      console.log(`    ${b.status.toUpperCase().padEnd(7)} → ${a.status.toUpperCase().padEnd(7)} ${a.label}  [${how}]`);
      for (const i2 of a.issues) console.log(`              ${i2.severity}: ${i2.code} — ${i2.message}`);
    });
    const lines = routed.filter((x) => x.modifier.geometry.type === "LineString");
    ok(`${name}: every line candidate gets a street path`, lines.every((x) => x.routing === "street_path"), lines.filter((x) => x.routing !== "street_path").map((x) => `${x.modifier.label}: ${x.message}`).join("; "));
    ok(`${name}: routing never makes a candidate's status worse`, after.every((a, i) => ({ ok: 0, warning: 1, blocked: 2 })[a.status] <= ({ ok: 0, warning: 1, blocked: 2 })[before[i].status]), after.map((a, i) => `${before[i].status}→${a.status}`).join(" "));
    ok(`${name}: no routed line is blocked for running through a building or for having no road`, after.every((a) => a.checked === "drawn" || !a.issues.some((i) => i.severity === "blocked" && (i.code === "path_through_building" || i.code === "onroad_off_road"))), after.filter((a) => a.status === "blocked").map((a) => `${a.label}: ${codes(a)}`).join("; "));
    ok(`${name}: each routed line follows a road for at least 95% of its length (screen's own measure and brute force)`, lines.every((x, i) => { const a = checkChange(x.modifier, ctx); const g = routedOf(x.modifier)!.geometry as { coordinates: LngLat[] }; return (a.alongRoadShare ?? 0) >= 0.95 && alongShare(g.coordinates) >= 0.95; }));
    const still = after.filter((a) => a.status === "blocked");
    console.log(`    still blocked after routing: ${still.length ? still.map((a) => `${a.label} (${a.issues.filter((i) => i.severity === "blocked").map((i) => i.code).join(", ")})`).join("; ") : "none"}`);
    const asPlan = checkPlan(routed.map((x) => x.modifier), ctx);
    console.log(`    the routed ${mods.length} as one plan → ok ${asPlan.counts.ok}, warning ${asPlan.counts.warning}, blocked ${asPlan.counts.blocked}`);
    for (const x of asPlan.results) for (const i of x.issues.filter((i) => i.code.startsWith("plan_") || i.code === "roof_overcommitted")) console.log(`      plan-level: ${x.label}: ${i.severity} ${i.code} — ${i.message}`);
  }

  // ---- 4. Chat editor examples ----------------------------------------------------------------------
  section("4. Chat editor examples, as drawn and after routing");
  const station = input.stations.find((s) => s.name === "Jurong East")!;
  const chatCtx: ChatContext = { areaName: "Jurong East", areaCentre: station.pos, places: world.nodes.filter((n) => n.type !== "building").map((n) => ({ name: n.name, type: n.type === "mrt_station" ? "station" as const : "bus_stop" as const, pos: [n.lng, n.lat] as LngLat })), startYear: 2026, endYear: 2036, money: (u) => `US$${Math.round(u)}` };
  let state: ChatState = { modifiers: [], shocks: [], year: 2027, selectedId: null };
  for (const args of [{ kind: "cycle_lane", from: "Jurong East", to: "Chinese Garden" }, { kind: "bus_stop", where: "Jurong East" }, { kind: "covered_walkway", from: "Jurong East", to: "Chinese Garden" }, { kind: "bus_priority", from: "Jurong East", to: "Chinese Garden" }, { kind: "ev_charging", where: "Jurong East" }]) {
    const out = applyCall({ name: "add_change", args }, state, chatCtx);
    if (out.type === "state") state = out.state;
    else ok(`chat add_change ${args.kind}`, false, out.type === "error" ? out.message : out.type);
  }
  const chatBefore = state.modifiers.map((x) => checkChange(x, ctx));
  // A line the chat editor builds between two named places must join them, so it is routed whole.
  const chatRouted = state.modifiers.map((x) => routeChange(x, ctx, { length: "connect" }));
  const keptLane = routedOf(routeChange(state.modifiers[0], ctx).modifier)!;
  console.log(`  cycle lane with the default (keep the drawn length): ${keptLane.lengthM} m of a ${keptLane.fullPathM} m street path; with length "connect" (used below) the whole path`);
  const chatAfter = chatRouted.map((x) => checkChange(x.modifier, ctx));
  chatRouted.forEach((x, i) => {
    const r = routedOf(x.modifier);
    console.log(`  ${chatBefore[i].status.toUpperCase().padEnd(7)} → ${chatAfter[i].status.toUpperCase().padEnd(7)} ${x.modifier.label}  [${r?.how === "street_path" ? `street path ${r.lengthM} m, drawn ${r.drawnLengthM} m, ends ${r.snappedFromM} m and ${r.snappedToM} m from the network, ${Object.entries(r.classes ?? {}).map(([c, v]) => `${c} ${v} m`).join(", ")}` : r?.how === "kerb" ? `kerb, moved ${r.movedM} m` : x.routing}${x.message ? `: ${x.message}` : ""}]`);
    console.log(`            as drawn: ${chatBefore[i].issues.map((i2) => `${i2.severity} ${i2.code}`).join(", ") || "no issues"}`);
    for (const i2 of chatAfter[i].issues) console.log(`            after:    ${i2.severity}: ${i2.code} — ${i2.message}`);
  });
  ok("the straight cycle lane Jurong East → Chinese Garden is blocked as drawn (through buildings)", chatBefore[0].status === "blocked" && chatBefore[0].issues.some((i) => i.code === "path_through_building"), codes(chatBefore[0]));
  ok("routed along streets, it no longer runs through any building and is not blocked", chatAfter[0].checked === "routed" && !chatAfter[0].issues.some((i) => i.code === "path_through_building") && chatAfter[0].status !== "blocked", codes(chatAfter[0]));
  ok("the bus stop at Jurong East sits inside the station building as drawn", chatBefore[1].issues.some((i) => i.code === "point_in_building"), codes(chatBefore[1]));
  ok("at the kerb it is outside every building and beside a road", chatRouted[1].routing === "kerb" && !chatAfter[1].issues.some((i) => i.code === "point_in_building" || i.code === "point_far_from_road"), codes(chatAfter[1]));
  const kerbGeom = displayGeometry(chatRouted[1].modifier) as { coordinates: LngLat };
  ok("the kerb position is outside every building outline (brute force) and within reach of the requested place", !input.buildings.some((b) => pointInRing(kerbGeom.coordinates, b.ring)) && distM(kerbGeom.coordinates, station.pos) <= ROUTE_ASSUMED.kerbSearchM, `${distM(kerbGeom.coordinates, station.pos).toFixed(0)} m`);
  ok("it stands between the carriageway edge and the kerbside tolerance of a road (brute force on the raw lines)", distToRoads(kerbGeom.coordinates) > 3 && distToRoads(kerbGeom.coordinates) < ASSUMED.kerbsideToleranceM.value + 12, `${distToRoads(kerbGeom.coordinates).toFixed(1)} m from a centre line`);

  // ---- 5. Kerb placement ----------------------------------------------------------------------------
  section("5. Kerb placement");
  const westgateB = ctx._.blds.find((b) => b.name === "Westgate Tower")!;
  const westgate = input.buildings.find((b) => b.id === westgateB.id)!;
  let wCentre = centroid(westgate.ring.slice(0, -1));
  if (!pointInRing(wCentre, westgate.ring)) wCentre = densify([westgate.ring[0], westgate.ring[Math.floor(westgate.ring.length / 2)]], 1).find((p) => pointInRing(p, westgate.ring)) ?? wCentre;
  const kp = kerbPlacement(wCentre, graph)!;
  console.log(`  a point inside Westgate Tower moves ${kp.movedM.toFixed(0)} m to the kerb of a ${kp.roadClass} road, ${kp.centreLineM.toFixed(1)} m from its centre line`);
  ok("a point inside a building moves to a kerb outside every outline", !!kp && kp.movedM > 0 && !input.buildings.some((b) => pointInRing(kp.point, b.ring)) && Math.abs(distToRoads(kp.point) - kp.centreLineM) < 6, JSON.stringify(kp));
  ok("kerbPoint returns the same position", JSON.stringify(kerbPoint(wCentre, graph)) === JSON.stringify(kp.point));
  const again = kerbPlacement(kp.point, graph)!;
  ok("a point already at a kerb stays where it is", again.movedM === 0 && again.point[0] === kp.point[0] && again.point[1] === kp.point[1]);
  ok("a point with no road within reach returns null", kerbPoint([103.60, 1.20], graph) === null && kerbPoint(wCentre, graph, { searchM: 1 }) === null);
  const evIn = change("ev_charging", { type: "Point", coordinates: wCentre }, "EV chargers inside Westgate Tower");
  const evOut = routedModifier(evIn, graph);
  ok("EV chargers inside a building are blocked as drawn and pass the building and kerb rules at the kerb", checkChange(evIn, ctx).status === "blocked" && !checkChange(evOut, ctx).issues.some((i) => i.code === "point_in_building" || i.code === "point_far_from_road"), codes(checkChange(evOut, ctx)));
  ok("a kind that does not belong at a kerb is left alone (battery, solar, rail station)", (["battery", "solar"] as ModifierKind[]).every((k) => routeModifier(change(k === "battery" ? "ev_charging" : k, { type: "Point", coordinates: wCentre }, "x"), graph).status !== "failed") && routeModifier({ ...evIn, kind: "solar" }, graph).status === "not_applicable" && routeModifier(buildKindModifier("mrt_station", { type: "Point", coordinates: wCentre }, 2028), graph).status === "not_applicable");

  // ---- 6. Changes that must stay blocked --------------------------------------------------------------
  section("6. Changes that must stay blocked");
  const gBld: ModifierGeometry = { type: "LineString", coordinates: [offset(wCentre, 250, 150), offset(wCentre, 70, 150)] };
  const through = change("cycle_lane", gBld, "Cycle lane forced straight through Westgate Tower");
  let r = checkChange(through, ctx);
  ok("a straight line through Westgate Tower, not routed, is blocked and names the building", r.checked === "drawn" && r.status === "blocked" && r.issues.some((i) => i.code === "path_through_building" && i.feature?.name === "Westgate Tower"), codes(r));
  const stale = { ...routedModifier(through, graph), geometry: translate(gBld, 0, 1) } as RoutedModifier;
  ok("a routed change that is then moved loses its street path and is checked as drawn again", !!routedOf(routedModifier(through, graph)) && routedOf(stale) === null && checkChange(stale, ctx).checked === "drawn");
  const forged = { ...through, routed: { ...routedOf(routedModifier(through, graph))!, geometry: gBld } } as RoutedModifier;
  ok("a routed placement that itself runs through the building is still blocked", checkChange(forged, ctx).status === "blocked" && checkChange(forged, ctx).checked === "routed", codes(checkChange(forged, ctx)));
  r = checkChange({ ...through, kind: "new_road", id: "nr" }, ctx);
  ok("a new road through the building is not routed and stays blocked", routeModifier({ ...through, kind: "new_road" }, graph).status === "not_applicable" && r.status === "blocked", codes(r));
  const summitB = ctx._.blds.find((b) => b.name === "The Jtc Summit")!;
  const solarBase = change("solar", { type: "Point", coordinates: [0, 0] }, "Oversized solar on The JTC Summit");
  const summitRing = input.buildings.find((b) => b.id === summitB.id)!.ring;
  let sCentre = centroid(summitRing.slice(0, -1));
  if (!pointInRing(sCentre, summitRing)) sCentre = densify([summitRing[0], summitRing[Math.floor(summitRing.length / 2)]], 1).find((p) => pointInRing(p, summitRing)) ?? sCentre;
  const huge = { ...solarBase, geometry: { type: "Point" as const, coordinates: sCentre }, effects: { ...solarBase.effects, solarAnnualKWhDelta: 5_000_000 } };
  r = checkChange(routeChange(huge, ctx).modifier, ctx);
  ok("an oversized solar array is still blocked (routing does not apply to roofs)", r.status === "blocked" && r.issues.some((i) => i.code === "roof_too_small") && routeChange(huge, ctx).routing === "not_applicable", codes(r));
  const primary = input.roads.filter((x) => x.cls === "primary" && x.path.every((p) => distM(p, station.pos) < 2000)).sort((a, b) => distM(a.path[0], station.pos) - distM(b.path[0], station.pos))[0];
  let seg: [LngLat, LngLat] = [primary.path[0], primary.path[1]];
  for (let i = 1; i < primary.path.length; i++) if (distM(primary.path[i - 1], primary.path[i]) > distM(seg[0], seg[1])) seg = [primary.path[i - 1], primary.path[i]];
  const zone = change("trees", squareAt([(seg[0][0] + seg[1][0]) / 2, (seg[0][1] + seg[1][1]) / 2], 60), "Green zone over a primary road");
  r = checkChange(routeChange(zone, ctx).modifier, ctx);
  ok("a green zone over a road still reports the carriageway overlap (routing does not apply to zones)", r.issues.some((i) => i.code === "area_overlaps_road") && routeChange(zone, ctx).routing === "not_applicable", codes(r));
  const farLine = change("cycle_lane", { type: "LineString", coordinates: [[103.60, 1.20], [103.61, 1.20]] }, "Cycle lane far outside the district");
  const farRouted = routeChange(farLine, ctx);
  ok("a line with no road near it is not routed, says why, and stays blocked", farRouted.routing === "failed" && !!farRouted.message && checkChange(farRouted.modifier, ctx).status === "blocked", `${farRouted.routing} ${farRouted.message}`);

  // Boundary: the simulated district is the limit; the planning-area boundary is a warning.
  const inDistrict = (p: LngLat) => (input.district ?? []).some((ring) => pointInRing(p, ring));
  const inPlanningArea = (p: LngLat) => (input.boundary ?? []).some((ring) => pointInRing(p, ring));
  const edgeStops = input.busStops.filter((s) => inDistrict(s.pos) && !inPlanningArea(s.pos) && (input.boundary ?? []).every((ring) => ring.every((v) => distM(v, s.pos) > 60)));
  console.log(`  ${edgeStops.length} of ${input.busStops.length} bus stops held are inside the simulated district but outside the planning-area polygon`);
  ok("the context holds the simulated district", !!input.district?.length && edgeStops.length > 0);
  if (edgeStops.length) {
    const kerbAt = kerbPoint(edgeStops[0].pos, graph) ?? edgeStops[0].pos;
    r = checkChange(change("ev_charging", { type: "Point", coordinates: kerbAt }, "EV chargers in the district, outside the planning area"), ctx);
    ok("inside the district but outside the planning area: a warning, not a block", r.issues.some((i) => i.code === "outside_planning_area" && i.severity === "warning") && !r.issues.some((i) => i.code === "outside_area"), codes(r));
  }
  r = checkChange(change("ev_charging", { type: "Point", coordinates: [103.7649, 1.3151] }, "EV chargers in Clementi"), ctx);
  ok("outside the simulated district: blocked", r.issues.some((i) => i.code === "outside_area" && i.severity === "blocked"), codes(r));
  const noDistrict = buildContext({ ...input, district: undefined });
  r = checkChange(change("ev_charging", { type: "Point", coordinates: edgeStops[0]?.pos ?? [103.7649, 1.3151] }, "x"), noDistrict);
  ok("with no district supplied the planning-area boundary is the limit, as before", r.issues.some((i) => i.code === "outside_area" && i.severity === "blocked") && noDistrict.dataGaps.some((g) => /planning-area boundary is used/.test(g)), codes(r));

  // ---- 7. The simulation's inputs and results are unchanged ---------------------------------------------
  section("7. Simulation inputs and results");
  const twelve = sweeps[0][1];
  const strip = (x: WorldModifier) => { const { routed: _r, ...rest } = x as RoutedModifier; return rest; };
  ok("routing adds only `routed`: geometry, effects, economics and every other field are byte-identical", JSON.stringify(routedTwelve.map(strip)) === JSON.stringify(twelve) && JSON.stringify(chatRouted.map((x) => strip(x.modifier))) === JSON.stringify(state.modifiers));
  ok("routedModifier does not mutate its input", twelve.every((x) => !("routed" in x)));
  const run = (mods: WorldModifier[]) => simulateTimeline(world, mods, 2026, 2036, "target_achieved", []);
  const simA = run(twelve), simB = run(routedTwelve);
  ok("the simulation gives the same result for the routed plan as for the plan as drawn (twelve candidates)", JSON.stringify(simA) === JSON.stringify(simB));
  const simC = run(state.modifiers), simD = run(chatRouted.map((x) => x.modifier));
  ok("and for the chat editor's changes", JSON.stringify(simC) === JSON.stringify(simD));
  console.log(`  twelve candidates: cumulative CO2 avoided ${simA.summary.cumulativeCO2AvoidedTonnes} t as drawn, ${simB.summary.cumulativeCO2AvoidedTonnes} t with routed placements attached; capex US$${simA.summary.totalCapexUsd} and US$${simB.summary.totalCapexUsd}`);
  // What would move if the street path replaced the drawn geometry (not done): reported, not asserted.
  const swapped = displayModifiers(routedTwelve);
  const simE = run(swapped.map(strip));
  const drawnM = twelve.filter((x) => x.geometry.type === "LineString").reduce((s2, x) => s2 + lineLengthM((x.geometry as { coordinates: LngLat[] }).coordinates), 0);
  const routedM = swapped.filter((x) => x.geometry.type === "LineString").reduce((s2, x) => s2 + lineLengthM((x.geometry as { coordinates: LngLat[] }).coordinates), 0);
  console.log(`  for reference only, if the street path replaced the drawn geometry as the simulation input: line length ${Math.round(drawnM)} m → ${Math.round(routedM)} m, cumulative CO2 avoided ${simA.summary.cumulativeCO2AvoidedTonnes} → ${simE.summary.cumulativeCO2AvoidedTonnes} t, engine capex US$${simA.summary.totalCapexUsd} → US$${simE.summary.totalCapexUsd}`);
  ok("displayModifiers swaps in the street path for drawing and leaves unrouted changes as they are", swapped.every((x, i) => (routedOf(routedTwelve[i]) ? x.geometry === routedOf(routedTwelve[i])!.geometry : x === routedTwelve[i])));
  ok("profiles: walking and cycling kinds, street kinds, bus priority; a link bridge is not routed", profileFor({ kind: "cycle_lane", effects: {} }) === "active" && profileFor({ kind: "trees", effects: {} }) === "active" && profileFor({ kind: "road_to_green", effects: {} }) === "street" && profileFor({ kind: "bus_priority", effects: {} }) === "bus" && profileFor({ kind: "link_bridge", effects: {} }) === null && profileFor({ kind: "new_road", effects: {} }) === null);

  const hinted = routeChange({ ...through, routeLength: "connect" } as RoutedModifier, ctx).modifier;
  ok("a change marked routeLength: \"connect\" is routed whole without the caller asking; unmarked, it keeps the drawn length", !routedOf(hinted)!.fullPathM && hinted.routeLength === "connect" && routedOf(routeChange(through, ctx).modifier)!.lengthM! <= routedOf(routeChange(through, ctx).modifier)!.drawnLengthM! + 1, JSON.stringify(routedOf(hinted)).slice(0, 200));
  // The workspace's single call: route only what is blocked as drawn, across the whole plan.
  const viaWorkspace = checkPlan(routePlan(twelve, ctx, { when: "if_blocked" }), ctx);
  console.log(`  routePlan(plan, ctx, { when: "if_blocked" }) on the twelve candidates → ok ${viaWorkspace.counts.ok}, warning ${viaWorkspace.counts.warning}, blocked ${viaWorkspace.counts.blocked}`);
  ok("routing only what is blocked gives the same counts as routing every line", viaWorkspace.counts.blocked === checkPlan(routedTwelve, ctx).counts.blocked && viaWorkspace.counts.ok === checkPlan(routedTwelve, ctx).counts.ok);

  // "if_blocked": a hand-drawn path that already passes is kept as drawn.
  const streetPath = routedOf(routedTwelve.find((x) => routedOf(x)?.how === "street_path")!)!.geometry;
  const drawnOk = change("walk_link", streetPath, "Walking link drawn along a street");
  ok("with when: \"if_blocked\" a drawn line that passes is left as drawn, and a blocked one is routed", routeChange(drawnOk, ctx, { when: "if_blocked" }).routing === "unchanged" && routeChange(through, ctx, { when: "if_blocked" }).routing === "street_path", `${checkChange(drawnOk, ctx).status} ${routeChange(through, ctx, { when: "if_blocked" }).routing}`);

  // ---- 8. Timing ----------------------------------------------------------------------------------------
  section("8. Timing");
  const time = (fn: () => void, n: number) => { const t = performance.now(); for (let i = 0; i < n; i++) fn(); return (performance.now() - t) / n; };
  const routeMs = time(() => routePlan(twelve, ctx), 20);
  const checkMs = time(() => checkPlan(routedTwelve, ctx), 20);
  const kerbMs = time(() => kerbPlacement(wCentre, graph), 50);
  const fresh = buildContext(input);
  const t1 = performance.now();
  roadGraphOf(fresh);
  console.log(`  first roadGraphOf(context) ${(performance.now() - t1).toFixed(0)} ms; routing a 12-change plan ${routeMs.toFixed(2)} ms; checking the routed plan ${checkMs.toFixed(2)} ms; one kerb placement ${kerbMs.toFixed(2)} ms`);
  ok("routing a 12-change plan takes under 50 ms", routeMs < 50, `${routeMs.toFixed(1)} ms`);
  ok("checking the routed 12-change plan takes under 50 ms", checkMs < 50, `${checkMs.toFixed(1)} ms`);

  console.log(`\n${fail === 0 ? "PASS" : "FAIL"}: ${pass} checks passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
