// verify-next-ar.ts — checks for the AR Scan export (GLB writer, table model, storage, validation).
//
// Run: npx tsx scripts/verify-next-ar.ts
// No server, no browser. Exits non-zero on any failure.

import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { MeshData } from "@/lib/next/mesh";
import { objectMesh } from "@/lib/next/objectMeshes";
import { buildScene } from "@/lib/next/sceneObjects";
import { offset, lineAt, squareAt, type LngLat } from "@/lib/next/geo";
import { writeGlb } from "@/lib/next/ar/glb";
import { buildArModel, ArBudgetError, AR_MAX_BYTES, AR_MAX_TRIANGLES, AR_MAX_TABLE_M, type ArBuilding, type ArRoad } from "@/lib/next/ar/exportScene";
import { validateArRequest } from "@/lib/next/ar/validate";
import type { ModifierGeometry, WorldModifier } from "@/lib/compass/world/types";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

// ---- an independent GLB reader ---------------------------------------------------------------

interface Parsed {
  json: any;
  bin: Uint8Array;
  problems: string[];
}

function parseGlb(glb: Uint8Array): Parsed {
  const problems: string[] = [];
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) problems.push("magic is not glTF");
  if (dv.getUint32(4, true) !== 2) problems.push("version is not 2");
  if (dv.getUint32(8, true) !== glb.byteLength) problems.push("header length differs from file length");
  if (glb.byteLength % 4 !== 0) problems.push("file length is not a multiple of 4");
  const jsonLen = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== 0x4e4f534a) problems.push("first chunk is not JSON");
  if (jsonLen % 4 !== 0) problems.push("JSON chunk is not padded to 4 bytes");
  let json: any = {};
  try {
    json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)));
  } catch {
    problems.push("JSON chunk does not parse");
  }
  let bin: Uint8Array = new Uint8Array(0);
  const b0 = 20 + jsonLen;
  if (b0 < glb.byteLength) {
    const binLen = dv.getUint32(b0, true);
    if (dv.getUint32(b0 + 4, true) !== 0x004e4942) problems.push("second chunk is not BIN");
    if (binLen % 4 !== 0) problems.push("BIN chunk is not padded to 4 bytes");
    if (b0 + 8 + binLen !== glb.byteLength) problems.push("chunks do not add up to the file length");
    bin = glb.subarray(b0 + 8, b0 + 8 + binLen);
    if (json.buffers?.[0]?.byteLength !== binLen) problems.push("buffers[0].byteLength differs from the BIN chunk");
  }
  return { json, bin, problems };
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC3: 3 };
const SIZES: Record<number, number> = { 5126: 4, 5123: 2, 5125: 4 };

interface Geometry {
  problems: string[];
  triangles: number;
  trianglesByNode: Record<string, number>;
  min: number[];
  max: number[];
}

/** Walks every accessor and primitive: sizes, alignment, bounds, index range, unit normals. */
function inspect({ json, bin }: Parsed): Geometry {
  const problems: string[] = [];
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const trianglesByNode: Record<string, number> = {};
  let triangles = 0;
  const data = (i: number) => {
    const a = json.accessors[i], bv = json.bufferViews[a.bufferView];
    const size = SIZES[a.componentType], comps = COMPONENTS[a.type];
    if (!size || !comps) problems.push(`accessor ${i}: unexpected type`);
    if (a.count * size * comps !== bv.byteLength) problems.push(`accessor ${i}: count ${a.count} does not match bufferView length ${bv.byteLength}`);
    if (bv.byteOffset % 4 !== 0) problems.push(`bufferView ${a.bufferView}: not 4-byte aligned`);
    if (bv.byteOffset + bv.byteLength > bin.byteLength) problems.push(`bufferView ${a.bufferView}: runs past the buffer`);
    const raw = bin.slice(bv.byteOffset, bv.byteOffset + bv.byteLength).buffer;
    return { a, arr: a.componentType === 5126 ? new Float32Array(raw) : a.componentType === 5123 ? new Uint16Array(raw) : new Uint32Array(raw) };
  };
  for (const node of json.nodes ?? []) {
    const mesh = json.meshes[node.mesh];
    let t = 0;
    for (const prim of mesh.primitives) {
      if ("COLOR_0" in prim.attributes) problems.push(`${node.name}: has COLOR_0 (colours must be baked into materials)`);
      if (prim.material === undefined || !json.materials[prim.material]) problems.push(`${node.name}: primitive without a material`);
      const pos = data(prim.attributes.POSITION), nrm = data(prim.attributes.NORMAL), idx = data(prim.indices);
      if (pos.a.count !== nrm.a.count) problems.push(`${node.name}: POSITION and NORMAL counts differ`);
      if (idx.a.count % 3 !== 0) problems.push(`${node.name}: index count is not a multiple of 3`);
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < pos.arr.length; i++) {
        const v = pos.arr[i];
        if (!Number.isFinite(v)) problems.push(`${node.name}: non-finite position`);
        lo[i % 3] = Math.min(lo[i % 3], v);
        hi[i % 3] = Math.max(hi[i % 3], v);
      }
      for (let k = 0; k < 3; k++) {
        if (pos.a.min?.[k] !== lo[k] || pos.a.max?.[k] !== hi[k]) problems.push(`${node.name}: POSITION min/max do not match the data`);
        min[k] = Math.min(min[k], lo[k]);
        max[k] = Math.max(max[k], hi[k]);
      }
      for (let i = 0; i < nrm.arr.length; i += 3) {
        const l = Math.hypot(nrm.arr[i], nrm.arr[i + 1], nrm.arr[i + 2]);
        if (Math.abs(l - 1) > 1e-3) { problems.push(`${node.name}: normal is not unit length`); break; }
      }
      let top = 0;
      for (let i = 0; i < idx.arr.length; i++) top = Math.max(top, idx.arr[i]);
      if (top >= pos.a.count) problems.push(`${node.name}: index out of range`);
      t += idx.a.count / 3;
    }
    trianglesByNode[node.name] = t;
    triangles += t;
  }
  return { problems: [...new Set(problems)].slice(0, 8), triangles, trianglesByNode, min, max };
}

const same = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

// ---- test plans ------------------------------------------------------------------------------

const JE: LngLat = [103.7427, 1.3331]; // around Jurong East MRT

function mod(id: string, geometry: ModifierGeometry, effects: WorldModifier["effects"], builtYear = 2027, kind?: string): WorldModifier {
  return { id, label: `Test ${id}`, geometry, effects, economics: { capexUsd: 0, annualOpexUsd: 0, lifetimeYears: 20 }, metadata: { createdBy: "user", confidence: "speculative", builtYear }, ...(kind ? { kind } : {}) };
}

/** 30 mixed changes within about 450 m of the station. */
function heavyPlan(): WorldModifier[] {
  const recipes: ((c: LngLat, i: number) => WorldModifier)[] = [
    (c, i) => mod(`trees_${i}`, lineAt(c, 160, 30 + i * 17), { shadeDelta: 0.4 }),
    (c, i) => mod(`walkway_${i}`, lineAt(c, 120, 100 + i * 11), { rainProtectionDelta: 0.6, comfortDelta: { walk: 0.3 } }),
    (c, i) => mod(`cycle_${i}`, lineAt(c, 300, 60 + i * 23), { safetyDelta: { cycle: 0.4 }, cycleMaxKmExtension: 0.5 }),
    (c, i) => mod(`solar_${i}`, squareAt(c, 40), { solarAnnualKWhDelta: 90_000 }),
    (c, i) => mod(`ev_${i}`, { type: "Point", coordinates: c }, { chargingCapacityKWDelta: 132 }),
    (c, i) => mod(`busstop_${i}`, { type: "Point", coordinates: c }, { busWaitDeltaMin: -3 }, 2027, "bus_stop"),
    (c, i) => mod(`green_${i}`, squareAt(c, 70), { carTimePenaltyMin: 4, shadeDelta: 0.45 }, 2027, "road_to_green"),
    (c, i) => mod(`bridge_${i}`, lineAt(c, 60, 140 + i * 9), { travelTimeMultiplier: { walk: 0.8 } }),
    (c, i) => mod(`battery_${i}`, { type: "Point", coordinates: c }, { batteryCapacityKWhDelta: 500 }),
    (c, i) => mod(`later_${i}`, lineAt(c, 200, 10 + i * 31), { shadeDelta: 0.4 }, 2040),
  ];
  return Array.from({ length: 30 }, (_, i) => recipes[i % recipes.length](offset(JE, i * 47, 60 + (i * 53) % 390), i));
}

async function main() {
  // ---- 1. GLB writer on a small known mesh ----
  console.log("GLB writer");
  const m = new MeshData();
  m.box(0, 10, 2, 4, 6, 3, [0.8, 0.2, 0.2]); // centred 10 m north, base 2 m up, 4 wide (E-W), 6 long (N-S), 3 high
  m.box(20, 0, 0, 2, 2, 2, [0.2, 0.2, 0.9]);
  const small = writeGlb([{ name: "boxes", mesh: m, extras: { hello: 1 } }]);
  const sp = parseGlb(small.glb);
  check("header and chunks parse", sp.problems.length === 0, sp.problems.join("; "));
  check("JSON chunk is glTF 2.0 with a scene", sp.json.asset?.version === "2.0" && sp.json.scenes?.[sp.json.scene]?.nodes?.length === 1);
  const sg = inspect(sp);
  check("accessors match buffer lengths, bounds and index ranges", sg.problems.length === 0, sg.problems.join("; "));
  check("triangle count preserved", sg.triangles === m.triangles && small.triangles === m.triangles, `${sg.triangles} vs ${m.triangles}`);
  check("vertices are welded per face (24 per box, not 36)", small.vertices === 48, `${small.vertices}`);
  // Z-up -> Y-up: x stays, up becomes y, north becomes -z.
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-5;
  check(
    "axes: (east, north, up) -> (x, up, -north)",
    near(sg.min[0], -2) && near(sg.max[0], 21) && near(sg.min[1], 0) && near(sg.max[1], 5) && near(sg.min[2], -13) && near(sg.max[2], 1),
    `min ${sg.min.map((v) => v.toFixed(2))} max ${sg.max.map((v) => v.toFixed(2))}`,
  );
  const mats: any[] = sp.json.materials ?? [];
  check(
    "materials: one per colour, double-sided, non-metallic, rough, no vertex colours",
    mats.length === 2 && mats.every((x) => x.doubleSided === true && x.pbrMetallicRoughness.metallicFactor === 0 && x.pbrMetallicRoughness.roughnessFactor === 0.9 && x.pbrMetallicRoughness.baseColorFactor.length === 4),
    `${mats.length} materials`,
  );
  check("node keeps its name and extras", sp.json.nodes[0].name === "boxes" && sp.json.nodes[0].extras?.hello === 1);
  const rainbow = new MeshData();
  for (let i = 0; i < 40; i++) rainbow.box(i * 3, 0, 0, 2, 2, 2, [(i * 37 % 100) / 100, (i * 61 % 100) / 100, (i * 83 % 100) / 100]);
  const rb = parseGlb(writeGlb([{ name: "rainbow", mesh: rainbow }]).glb);
  check("40 colours are merged into at most 12 materials", (rb.json.materials?.length ?? 99) <= 12 && inspect(rb).triangles === rainbow.triangles, `${rb.json.materials?.length}`);
  const scaled = inspect(parseGlb(writeGlb([{ name: "boxes", mesh: m }], { scale: 1 / 500 }).glb));
  check("scale option shrinks the model", near(scaled.max[0] * 500, 21) && near(scaled.max[1] * 500, 5));
  const big = new MeshData();
  for (let i = 0; i < 3000; i++) big.box((i % 60) * 3, Math.floor(i / 60) * 3, 0, 2, 2, 1 + (i % 7), [0.5, 0.5, 0.5]);
  const bigGlb = parseGlb(writeGlb([{ name: "big", mesh: big }]).glb);
  const bigGeo = inspect(bigGlb);
  check("more than 65,535 vertices split into valid uint16 primitives", bigGlb.problems.length === 0 && bigGeo.problems.length === 0 && bigGlb.json.meshes[0].primitives.length >= 2 && bigGeo.triangles === big.triangles, `${bigGlb.json.meshes[0].primitives.length} primitives`);
  check("empty input still gives a valid GLB", parseGlb(writeGlb([]).glb).problems.length === 0);

  // ---- 2. The table model on real Jurong East data ----
  console.log("Table model (Jurong East, real OpenStreetMap context)");
  const vector = JSON.parse(await fs.readFile(path.join(process.cwd(), "data", "district_vector.json"), "utf-8")) as { buildings: ArBuilding[]; roads: ArRoad[] };
  const plan = heavyPlan();
  const year = 2032;
  const scene = buildScene(plan, { year });
  const input = { areaId: "jurong_east", modifiers: plan, year, buildings: vector.buildings, roads: vector.roads, areaCentre: JE };
  const t0 = Date.now();
  const model = buildArModel(input);
  const ms = Date.now() - t0;
  const mp = parseGlb(model.glb), mg = inspect(mp);
  const st = model.stats;
  console.log(`      ${plan.length} changes, ${st.objects} objects, ${st.triangles.toLocaleString()} triangles, ${(st.bytes / 1e6).toFixed(2)} MB, 1:${st.scale}, ${st.widthM} m wide -> ${st.tableWidthM} m, buildings ${st.buildings.included}/${st.buildings.available}, roads ${st.roads.included}/${st.roads.available}, ${st.materials} materials, ${ms} ms`);
  check("heavy plan: GLB structure valid", mp.problems.length === 0 && mg.problems.length === 0, [...mp.problems, ...mg.problems].join("; "));
  check("heavy plan: 30 changes, with real context", plan.length === 30 && st.buildings.included > 50 && st.roads.included > 0, `${st.buildings.included} buildings`);
  check("heavy plan: within 4 MB", model.glb.byteLength <= AR_MAX_BYTES && st.bytes === model.glb.byteLength, `${st.bytes}`);
  check("heavy plan: within 150,000 triangles", mg.triangles <= AR_MAX_TRIANGLES && st.triangles === mg.triangles, `${mg.triangles}`);
  check("at most 12 materials", (mp.json.materials?.length ?? 99) <= 12);
  const w = mg.max[0] - mg.min[0], d = mg.max[2] - mg.min[2], h = mg.max[1] - mg.min[1];
  check("fits a table: at most 1.6 m wide and deep", w <= AR_MAX_TABLE_M + 1e-6 && d <= AR_MAX_TABLE_M + 1e-6 && w > 0.5, `${w.toFixed(3)} x ${d.toFixed(3)} x ${h.toFixed(3)} m`);
  check("model size equals real size divided by the scale", Math.abs(w * st.scale - st.widthM) < 0.01 && Math.abs(d * st.scale - st.depthM) < 0.01);
  check("crop radius is plan extent + 150 m, between 300 and 800 m", st.cropRadiusM >= 300 && st.cropRadiusM <= 800 && st.widthM >= 2 * st.cropRadiusM);
  check("model rests on the floor plane (slab below, city above)", mg.min[1] < 0 && mg.min[1] > -0.02 && mg.max[1] > 0.005);
  const objNode = mp.json.nodes.find((n: any) => n.name === "plan_objects");
  const expectTris = scene.instances.reduce((s, i) => s + objectMesh(i.mesh).triangles, 0);
  check("every plan object instance is in the model", scene.instances.length > 200 && st.objects === scene.instances.length && objNode?.extras?.instances === scene.instances.length, `${st.objects} of ${scene.instances.length}`);
  check("plan objects keep every triangle", mg.trianglesByNode.plan_objects === expectTris, `${mg.trianglesByNode.plan_objects} vs ${expectTris}`);
  check("changes not built yet are counted as outlines", st.planned === scene.outlines.length && st.planned === 3 && model.summary.filter((s) => !s.built).length === 3);
  check("deterministic: same input gives identical bytes", same(model.glb, buildArModel(input).glb));

  // Forced simplification: a tight budget drops buildings before roads, never plan objects.
  const planOnlyBytes = buildArModel({ ...input, buildings: [], roads: [] }).stats.bytes;
  const tight = buildArModel({ ...input, maxBytes: planOnlyBytes + 150_000 });
  const tg = inspect(parseGlb(tight.glb));
  check("tight budget: respected", tight.stats.bytes <= planOnlyBytes + 150_000, `${tight.stats.bytes} <= ${planOnlyBytes + 150_000}`);
  check("tight budget: buildings dropped first, roads kept", tight.stats.simplified && tight.stats.buildings.included < st.buildings.included && tight.stats.buildings.included > 0 && tight.stats.roads.included === st.roads.included, `buildings ${tight.stats.buildings.included}/${tight.stats.buildings.available}, roads ${tight.stats.roads.included}/${tight.stats.roads.available}`);
  check("tight budget: plan objects untouched", tg.trianglesByNode.plan_objects === expectTris && tight.stats.objects === scene.instances.length);
  const tighter = buildArModel({ ...input, maxBytes: planOnlyBytes + 9_000 });
  check("very tight budget: plan alone, still valid", tighter.stats.bytes <= planOnlyBytes + 9_000 && inspect(parseGlb(tighter.glb)).trianglesByNode.plan_objects === expectTris, `buildings ${tighter.stats.buildings.included}, roads ${tighter.stats.roads.included}`);

  // A plan that cannot fit must be refused, not truncated.
  const forest = Array.from({ length: 40 }, (_, i) => mod(`forest_${i}`, squareAt(offset(JE, i * 9, 20 + i * 9), 220), { shadeDelta: 0.5 }));
  let refused: unknown = null;
  try {
    buildArModel({ ...input, modifiers: forest });
  } catch (e) {
    refused = e;
  }
  check("plan objects over budget: refused with a clear error, not truncated", refused instanceof ArBudgetError && /too detailed/.test((refused as Error).message) && /Nothing was left out/.test((refused as Error).message), refused instanceof Error ? refused.message.slice(0, 90) : "no error thrown");

  // Empty plan: the area only.
  const empty = buildArModel({ ...input, modifiers: [] });
  const eg = inspect(parseGlb(empty.glb));
  check("empty plan: area only at 1:500, 600 m -> 1.2 m", eg.problems.length === 0 && empty.stats.objects === 0 && empty.stats.scale === 500 && empty.stats.cropRadiusM === 300 && Math.abs(eg.max[0] - eg.min[0] - 1.2) < 1e-4 && empty.stats.buildings.included > 0);
  // A plan wider than the context crop: smaller scale, still table-sized, nothing dropped.
  const wide = [mod("far_a", { type: "Point", coordinates: offset(JE, 90, 1200) }, { chargingCapacityKWDelta: 88 }), mod("far_b", { type: "Point", coordinates: offset(JE, 270, 1200) }, { shadeDelta: 0.4 })];
  const wm = buildArModel({ ...input, modifiers: wide });
  const wg = inspect(parseGlb(wm.glb));
  check("wide plan: scale steps down, still fits a table, objects kept", wm.stats.scale > 500 && wm.stats.cropRadiusM === 800 && wg.max[0] - wg.min[0] <= AR_MAX_TABLE_M + 1e-6 && wm.stats.objects === buildScene(wide, { year }).instances.length, `1:${wm.stats.scale}, ${(wg.max[0] - wg.min[0]).toFixed(2)} m`);

  // ---- 3. Request validation ----
  console.log("Request validation");
  const okReq = validateArRequest({ areaId: "jurong_east", year, modifiers: plan }, JE);
  check("valid request accepted and cleaned", okReq.ok && okReq.value.modifiers.length === 30 && same(buildArModel({ ...input, modifiers: okReq.value.modifiers }).glb, model.glb));
  check("more than 40 changes rejected", !validateArRequest({ areaId: "jurong_east", year, modifiers: Array.from({ length: 41 }, (_, i) => mod(`x${i}`, { type: "Point", coordinates: JE }, {})) }, JE).ok);
  const bad = (g: unknown) => !validateArRequest({ areaId: "jurong_east", year, modifiers: [{ ...mod("b", { type: "Point", coordinates: JE }, {}), geometry: g }] }, JE).ok;
  check(
    "bad geometry rejected (NaN, null, far away, too few points, unknown type)",
    bad({ type: "Point", coordinates: [NaN, 1.3] }) && bad({ type: "Point", coordinates: [null, null] }) && bad({ type: "Point", coordinates: [-0.12, 51.5] }) && bad({ type: "LineString", coordinates: [JE] }) && bad({ type: "Polygon", coordinates: [[JE, JE, JE, JE]] }) && bad({ type: "Circle", coordinates: JE }) && bad(undefined),
  );
  check("bad year or area id rejected", !validateArRequest({ areaId: "jurong_east", year: 1e9, modifiers: [] }, JE).ok && !validateArRequest({ areaId: "../etc", year, modifiers: [] }, JE).ok && !validateArRequest("nope", JE).ok);
  const hostile = validateArRequest({ areaId: "jurong_east", year, modifiers: [{ id: "../../x", label: 7, geometry: { type: "Point", coordinates: JE }, effects: { comfortDelta: "x", allowedModesAdd: 5, shadeDelta: "1" }, metadata: null }] }, JE);
  check("hostile fields are neutralised, not passed through", hostile.ok && hostile.value.modifiers[0].id === "change_1" && Object.keys(hostile.value.modifiers[0].effects).length === 0 && hostile.value.modifiers[0].metadata.builtYear === year);

  // ---- 4. Storage ----
  console.log("Storage");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helios-ar-verify-"));
  process.env.AR_DATA_DIR = dir;
  delete process.env.AR_BUCKET;
  const store = await import("@/lib/next/ar/store");
  try {
    const metaIn = { areaId: "jurong_east", areaName: "Jurong East", year, changes: [], stats: model.stats };
    const id = await store.saveSnapshot(model.glb, metaIn);
    const id2 = await store.saveSnapshot(model.glb, metaIn);
    check("ids are 16+ hex characters and differ each time", /^[a-f0-9]{16,}$/.test(id) && id !== id2 && id.length >= 16, id);
    const back = await store.loadSnapshot(id);
    check("round trip returns the same bytes and description", !!back && same(back.glb, model.glb) && back.meta.areaName === "Jurong East" && back.meta.id === id && back.meta.stats.triangles === st.triangles);
    await fs.writeFile(path.join(dir, "..", "helios-ar-secret.json"), JSON.stringify({ id: "x", createdAt: new Date().toISOString() }));
    const evil = ["../helios-ar-secret", "..%2Fhelios-ar-secret", `${id}/../${id}`, `${id}.json`, `../${id}`, id.toUpperCase(), "abc", "", "g".repeat(24), `${id}\u0000`, ` ${id}`, "a".repeat(65), "0123456789abcde/"];
    const results = await Promise.all(evil.map((e) => store.loadSnapshot(e)));
    check("ids are validated strictly: traversal and odd ids rejected", evil.every((e) => !store.isValidId(e)) && results.every((r) => r === null) && !store.isValidId(123 as unknown) && store.isValidId(id));
    await fs.rm(path.join(dir, "..", "helios-ar-secret.json"), { force: true });
    check("unknown id gives nothing", (await store.loadSnapshot("0123456789abcdef0123")) === null);
    const day = 24 * 60 * 60 * 1000;
    const fresh = await store.saveSnapshot(model.glb, metaIn, { now: Date.now() - 6 * day });
    const old = await store.saveSnapshot(model.glb, metaIn, { now: Date.now() - 8 * day });
    check("a 6-day-old snapshot still loads", (await store.loadSnapshot(fresh)) !== null);
    const expired = await store.loadSnapshot(old);
    const left = await fs.readdir(dir);
    check("an 8-day-old snapshot is expired and deleted on read", expired === null && !left.some((f) => f.startsWith(old)), left.filter((f) => f.startsWith(old)).join(","));
    check("time passing expires a snapshot", (await store.loadSnapshot(id, { now: Date.now() + 8 * day })) === null && (await store.loadSnapshot(id)) === null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  console.log(`\n${passed} passed, ${failed + 1} failed`);
  process.exit(1);
});
