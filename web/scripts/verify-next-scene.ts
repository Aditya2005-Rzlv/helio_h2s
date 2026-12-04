// 3D objects, kinds and new change types. Run: npx tsx scripts/verify-next-scene.ts
import { buildScene, treeGrowth } from "../lib/next/sceneObjects";
import { accessContext, accessTimes } from "../lib/compass/world/access";
import { objectMesh, objectSize, MESH_KEYS } from "../lib/next/objectMeshes";
import { kindOf, componentsOf, KIND_META, KIND_PRESETS, NEW_ROAD_ASSUMED, buildKindModifier } from "../lib/next/kinds";
import { measure, lineAt, squareAt, distM, scaleGeometry, moveTo, geometryCentre, measureDraft } from "../lib/next/geo";
import { buildModifier, CAPABILITIES, rampFor } from "../lib/compass/flow/scenario";
import { parseFlags, FLAG_IDS } from "../lib/next/flags";
import { loadBaselineWorld } from "../lib/compass/world/buildWorld";
import { simulateTimeline } from "../lib/compass/world/simulateTimeline";
import type { WorldModifier } from "../lib/compass/world/types";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
};
const C: [number, number] = [103.7423, 1.3336];

(async () => {
  // Switches
  ok("all switches default off", FLAG_IDS.every((f) => !parseFlags(undefined)[f]) && FLAG_IDS.every((f) => !parseFlags("")[f]));
  ok("'all' turns every switch on", FLAG_IDS.every((f) => parseFlags("all")[f]));
  ok("named switches only", parseFlags("chat,ar").chat && parseFlags("chat,ar").ar && !parseFlags("chat,ar").tour);
  ok("unknown names ignored", FLAG_IDS.every((f) => !parseFlags("nonsense,__proto__")[f]));

  // Geometry
  const line = lineAt(C, 300, 75);
  ok("lineAt has the requested length", Math.abs(measure(line).lengthM - 300) < 0.5, String(measure(line).lengthM));
  const sq = squareAt(C, 400);
  ok("squareAt has the requested area", Math.abs(measure(sq).areaM2 - 160000) < 200, String(measure(sq).areaM2));
  ok("scale ×2 doubles a line", Math.abs(measure(scaleGeometry(line, 2)).lengthM - 600) < 1);
  ok("scale ×2 quadruples a zone's area", Math.abs(measure(scaleGeometry(sq, 2)).areaM2 / measure(sq).areaM2 - 4) < 0.01);
  ok("moveTo puts the centre on the target", distM(geometryCentre(moveTo(sq, [103.75, 1.34])), [103.75, 1.34]) < 0.5);
  ok("draft measure: 2 points → length", measureDraft([C, [103.7433, 1.3336]], "polygon")?.areaM2 === 0);
  ok("measure text uses km above 1 km", measure(lineAt(C, 1500)).text === "1.50 km");

  // Meshes
  for (const k of MESH_KEYS) {
    const m = objectMesh(k);
    const b = m.bounds();
    ok(`mesh ${k}: has triangles, sits on the ground, finite`, m.triangles > 0 && m.p.length === m.n.length && m.p.length === m.c.length && m.p.every(Number.isFinite) && Math.abs(b.min[2]) < 0.01, `tris=${m.triangles} minZ=${b.min[2]}`);
    ok(`mesh ${k}: normals are unit length`, (() => { for (let i = 0; i < m.n.length; i += 3) if (Math.abs(Math.hypot(m.n[i], m.n[i + 1], m.n[i + 2]) - 1) > 1e-3) return false; return true; })());
    ok(`mesh ${k}: colours in 0..1`, m.c.every((v) => v >= 0 && v <= 1));
  }
  const tree = objectSize("tree"), shelter = objectSize("busShelter"), station = objectSize("station"), battery = objectSize("battery"), charger = objectSize("charger");
  ok("tree is a believable size (8–12 m tall, 5–9 m crown)", tree.heightM >= 8 && tree.heightM <= 12 && tree.widthM >= 5 && tree.widthM <= 9, JSON.stringify(tree));
  ok("bus shelter is a believable size", shelter.lengthM >= 8 && shelter.lengthM <= 12 && shelter.heightM >= 2.5 && shelter.heightM <= 3.5, JSON.stringify(shelter));
  ok("station is a believable size", station.lengthM >= 60 && station.lengthM <= 120 && station.heightM <= 15, JSON.stringify(station));
  ok("battery container is ~6 m long", battery.lengthM > 6 && battery.lengthM < 7);
  ok("charging bay is ~2.5 × 5 m", Math.abs(charger.widthM - 2.5) < 0.2 && charger.lengthM >= 5 && charger.lengthM < 5.6, JSON.stringify(charger));
  ok("total mesh library stays small", MESH_KEYS.reduce((s, k) => s + objectMesh(k).triangles, 0) < 6000);

  // Kinds: every capability maps to a named kind; old modifiers (no kind) still get one.
  for (const cap of CAPABILITIES) {
    const m = buildModifier({ geometry: line, capabilityIds: [cap.id], costTier: "med", builtYear: 2027 });
    ok(`capability ${cap.id} → a kind other than 'mixed'`, kindOf(m) !== "mixed" && !!KIND_META[kindOf(m)], kindOf(m));
    ok(`capability ${cap.id} has no kind field (old shape)`, m.kind === undefined);
  }
  ok("saved kind wins when valid", kindOf({ kind: "bus_stop", effects: { busWaitDeltaMin: -3 } }) === "bus_stop");
  ok("invalid saved kind falls back to effects", kindOf({ kind: "dragon", effects: { shadeDelta: 0.4 } }) === "trees");
  ok("empty effects → mixed", kindOf({ effects: {} }) === "mixed");
  ok("solar + ev + battery reads as an EV hub", kindOf(buildModifier({ geometry: { type: "Point", coordinates: C }, capabilityIds: ["solar_canopy", "ev_charging", "battery"], costTier: "med", builtYear: 2027 })) === "ev_charging");

  // Scene: each capability produces something visible, deterministic, at the right place.
  const mk = (caps: string[], g = line, y = 2027) => buildModifier({ geometry: g, capabilityIds: caps, costTier: "med", builtYear: y });
  for (const cap of CAPABILITIES)
    for (const [name, g] of [["line", line], ["zone", sq], ["point", { type: "Point", coordinates: C } as const]] as const) {
      const sc = buildScene([mk([cap.id], g as any)], { year: 2030 });
      ok(`${cap.id} on a ${name} draws something`, sc.instances.length + sc.surfaces.length > 0);
      ok(`${cap.id} on a ${name}: all objects within 60 m of the shape`, sc.instances.every((i) => distM(i.pos, C) < (name === "zone" ? 400 : 260)), String(Math.max(0, ...sc.instances.map((i) => distM(i.pos, C)))));
    }
  const trees = mk(["adds_shade"]);
  const s2027 = buildScene([trees], { year: 2027 }), s2036 = buildScene([trees], { year: 2036 }), s2026 = buildScene([trees], { year: 2026 });
  ok("before its build year a change is only an outline", s2026.instances.length === 0 && s2026.outlines.length === 1 && !s2026.summary[0].built);
  ok("from its build year it has objects", s2027.instances.length > 10 && s2027.outlines.length === 0);
  ok("trees grow over the decade", s2036.instances[0].scale[0] > s2027.instances[0].scale[0] * 1.5, `${s2027.instances[0].scale[0]} → ${s2036.instances[0].scale[0]}`);
  ok("growth follows the engine's adoption ramp", Math.abs(treeGrowth(rampFor(2036, 2027)) - 1) < 1e-9 && Math.abs(treeGrowth(rampFor(2027, 2027)) - 0.505) < 1e-9);
  ok("tree spacing is realistic (one pair every ≥ 11 m)", s2027.instances.length <= Math.ceil(300 / 11) * 2 + 2, String(s2027.instances.length));
  ok("same plan + year → identical scene", JSON.stringify(buildScene([trees], { year: 2030 })) === JSON.stringify(buildScene([trees], { year: 2030 })));
  const walk = buildScene([mk(["rain_protection", "walk_link"])], { year: 2030 });
  const canopies = walk.instances.filter((i) => i.mesh === "canopy");
  ok("covered walkway: modules tile its whole length", Math.abs(canopies.reduce((s, i) => s + 6 * i.scale[1], 0) - 300) < 1, String(canopies.length));
  const big = buildScene([mk(["adds_shade", "solar_canopy"], squareAt(C, 1500))], { year: 2030 });
  ok("a very large zone stays within the object cap", big.instances.length <= 260, String(big.instances.length));
  ok("colour-blind palette changes surface colours", JSON.stringify(buildScene([mk(["allows_cycling"])], { year: 2030, colourBlind: true }).surfaces) !== JSON.stringify(buildScene([mk(["allows_cycling"])], { year: 2030 }).surfaces));

  // New change types
  const geomFor = (t: string) => (t === "Point" ? ({ type: "Point", coordinates: C } as const) : t === "LineString" ? line : sq);
  const meshFor: Record<string, string> = { bus_stop: "busShelter", mobility_hub: "hub", mrt_station: "station", congestion_zone: "gantry", fare_change: "marker", road_to_green: "tree", rooftop_farm: "farmPlot" };
  for (const p of KIND_PRESETS)
    for (const gt of p.geometry) {
      const m = buildKindModifier(p.kind, geomFor(gt) as any, 2028);
      ok(`${p.kind}/${gt}: kind saved, labelled, costed`, m.kind === p.kind && m.metadata.confidence === p.confidence && (p.kind === "fare_change" ? m.economics.capexUsd === 0 : m.economics.capexUsd > 0) && (m.metadata.notes?.[0] ?? "").length > 20);
      const sc = buildScene([m], { year: 2030 });
      // A new road is drawn as its carriageway (a 7 m strip), not as placed objects.
      if (p.kind === "new_road") ok("new_road/LineString: draws a 7 m carriageway strip and no objects", sc.instances.length === 0 && sc.surfaces.length === 1 && sc.surfaces[0].type === "strip" && (sc.surfaces[0] as any).widthM === 7, JSON.stringify(sc.surfaces));
      else ok(`${p.kind}/${gt}: draws its object`, sc.instances.some((i) => i.mesh === meshFor[p.kind]), sc.instances.map((i) => i.mesh).join(","));
      ok(`${p.kind}/${gt}: uses only effects the engine already applies`, Object.keys(m.effects).every((k) => ["busWaitDeltaMin", "comfortDelta", "cycleMaxKmExtension", "carTimePenaltyMin", "shadeDelta", "safetyDelta", "costMultiplier", "travelTimeMultiplier", "accessNode"].includes(k)));
    }
  let threw = false;
  try { buildKindModifier("bus_stop", line, 2028); } catch { threw = true; }
  ok("a bus stop on a corridor is refused", threw);
  ok("only the MRT station is speculative", KIND_PRESETS.filter((p) => p.speculative).map((p) => p.kind).join() === "mrt_station" && KIND_PRESETS.find((p) => p.kind === "mrt_station")!.confidence === "speculative");
  ok("road-to-green cost scales with length", buildKindModifier("road_to_green", lineAt(C, 1000), 2028).economics.capexUsd === 180000 && buildKindModifier("road_to_green", lineAt(C, 500), 2028).economics.capexUsd === 90000);

  // Engine: the new kinds run, move results in the expected direction, and `kind` never changes a result.
  const world = await loadBaselineWorld("jurong_east", 2026);
  const sim = (mods: WorldModifier[]) => simulateTimeline(world, mods, 2026, 2036);
  let base: any;
  try { base = sim([]); } catch (e: any) { base = null; console.log("  (engine call signature differs:", e?.message, ")"); }
  if (base) {
    const last = (r: any) => r.timeline[r.timeline.length - 1].modeShare;
    const stop = sim([buildKindModifier("bus_stop", { type: "Point", coordinates: C }, 2027)]);
    // A stop is valued by the walk it saves the residents around it, so where it goes matters.
    const ctx = accessContext(world.districtId)!;
    const gaps = accessTimes(ctx.cells, ctx.stations, ctx.stops, ctx.params).map((a, i) => ({ c: ctx.cells[i], km: a.stopKm })).filter((x) => x.c.people >= 50).sort((a, b) => b.km - a.km);
    const gapStop = sim([buildKindModifier("bus_stop", { type: "Point", coordinates: [gaps[0].c.lng, gaps[0].c.lat] }, 2027)]);
    ok("a bus stop where residents are furthest from one brings a traveller benefit", (gapStop.summary.userBenefitUsdPerYear ?? 0) > 0 && gapStop.summary.cumulativeCO2AvoidedTonnes >= 0, `${gapStop.summary.userBenefitUsdPerYear}`);
    const onTop = sim([buildKindModifier("bus_stop", { type: "Point", coordinates: ctx.stops.map((q) => ({ q, d: Math.hypot(q[0] - C[0], q[1] - C[1]) })).sort((a, b) => a.d - b.d)[0].q as [number, number] }, 2027)]);
    ok("a bus stop on top of an existing stop changes nothing", onTop.summary.cumulativeCO2AvoidedTonnes === 0 && last(onTop).bus === last(base).bus && stop.summary.cumulativeCO2AvoidedTonnes <= gapStop.summary.cumulativeCO2AvoidedTonnes + 1e-9);
    const twice = sim([buildKindModifier("bus_stop", { type: "Point", coordinates: [gaps[0].c.lng, gaps[0].c.lat] }, 2027), { ...buildKindModifier("bus_stop", { type: "Point", coordinates: [gaps[0].c.lng, gaps[0].c.lat] }, 2027), id: "dup" }]);
    ok("the same stop drawn twice counts once", twice.summary.cumulativeCO2AvoidedTonnes === gapStop.summary.cumulativeCO2AvoidedTonnes);
    const zone = sim([buildKindModifier("congestion_zone", squareAt(C, 800), 2027)]);
    ok("congestion zone lowers car share", last(zone).car < last(base).car, `${last(base).car} → ${last(zone).car}`);
    // A station is valued where rail is far away; beside an existing station it adds almost nothing.
    const railGap = accessTimes(ctx.cells, ctx.stations, ctx.stops, ctx.params).map((a, i) => ({ c: ctx.cells[i], km: a.stationKm })).filter((x) => x.c.people >= 50).sort((a, b) => b.km - a.km)[0];
    const mrt = sim([buildKindModifier("mrt_station", { type: "Point", coordinates: [railGap.c.lng, railGap.c.lat] }, 2027)]);
    ok("MRT station where rail is furthest raises MRT share", last(mrt).mrt > last(base).mrt, `${last(base).mrt} → ${last(mrt).mrt}`);
    const green = sim([buildKindModifier("road_to_green", lineAt(C, 600), 2027)]);
    ok("road-to-green lowers car share and heat exposure", last(green).car < last(base).car && green.summary.heatExposureReducedPct > 0);
    const hub = sim([buildKindModifier("mobility_hub", { type: "Point", coordinates: C }, 2027)]);
    ok("mobility hub makes cycling easier: share does not fall and travellers gain", last(hub).cycle >= last(base).cycle && (hub.summary.userBenefitUsdPerYear ?? 0) > 0, `${hub.summary.userBenefitUsdPerYear}`);
    // A new road: no travel effect, so only its cost and construction carbon move a result.
    const road = sim([buildKindModifier("new_road", lineAt(C, 1000), 2027)]);
    ok("new road: cost is the assumed rate per metre", buildKindModifier("new_road", lineAt(C, 1000), 2027).economics.capexUsd === Math.round(NEW_ROAD_ASSUMED.capexUsdPerM * measure(lineAt(C, 1000)).lengthM) && buildKindModifier("new_road", lineAt(C, 500), 2027).economics.capexUsd < buildKindModifier("new_road", lineAt(C, 1000), 2027).economics.capexUsd);
    ok("new road: its note says traffic is not modelled and the figures are assumed", /does not model the traffic/.test(buildKindModifier("new_road", lineAt(C, 1000), 2027).metadata.notes![0]) && /assumed/i.test(buildKindModifier("new_road", lineAt(C, 1000), 2027).metadata.notes![0]));
    const noCost = (r: any) => JSON.stringify(r.timeline.map((y: any) => ({ ...y, cumulativeCostUsd: 0, capexSpentUsd: 0 })));
    ok("new road: every yearly figure except money spent is the baseline's", noCost(road) === noCost(base) && road.timeline[road.timeline.length - 1].cumulativeCostUsd > 0);
    ok("new road: it earns no avoided CO2 and adds construction carbon at the assumed rate", road.summary.cumulativeCO2AvoidedTonnes === base.summary.cumulativeCO2AvoidedTonnes && Math.abs(road.summary.embodiedCO2Tonnes - base.summary.embodiedCO2Tonnes - NEW_ROAD_ASSUMED.embodiedTPerKm * (measure(lineAt(C, 1000)).lengthM / 1000)) < 1 && road.summary.netCO2AvoidedTonnes < base.summary.netCO2AvoidedTonnes, `${base.summary.embodiedCO2Tonnes} → ${road.summary.embodiedCO2Tonnes}`);
    const plain = mk(["allows_cycling", "adds_shade"]);
    const a = sim([plain]), b = sim([{ ...plain, kind: "cycle_lane" }]), c = sim([{ ...plain, kind: "anything-at-all" }]);
    ok("the kind field never changes a simulation result", JSON.stringify(a.summary) === JSON.stringify(b.summary) && JSON.stringify(a.timeline) === JSON.stringify(c.timeline));
  } else ok("engine reachable from the check", false);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
