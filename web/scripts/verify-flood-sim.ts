// verify-flood-sim.ts: checks for the stored flood simulation readers, the two routes and the pure
// helpers the flood page uses.
//
// Run: npx tsx scripts/verify-flood-sim.ts
// No server, no browser and no network. A tiny synthetic case is written to a temporary folder in
// the format of heliosv2/ml/flood/export_app.py and the readers are pointed at that folder; nothing
// is written to data/flood. Every figure in the synthetic case is made up for the checks and is
// worked out by hand in the comments beside each expectation.

import { promises as fs } from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";
import { NextRequest } from "next/server";
import {
  PLANNING_KIND, depthCells, depthStepFrom, designRows, fitZoom, floodCase, floodDataDir, floodFilePath, floodGauges, floodIndex, fmtChange, fmtNumber, fmtOffset, fmtStamp,
  gaugeErrorSummary, gaugeErrorWords, labelKinds, parseExported, placeIdFor, rampColour, scenarioDeltas, skillComparison, skillVerdict, stampMs, validCaseId,
  type Contingency, type ExtentScored, type ScenarioRow, type StagePoint,
} from "../lib/flood/sim";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${!ok && detail ? `: ${detail}` : ""}`);
}
const show = (v: unknown) => JSON.stringify(v);
const eq = (name: string, got: unknown, want: unknown) => check(name, show(got) === show(want), `got ${show(got)}, want ${show(want)}`);

// ---- a small PNG writer (8-bit greyscale), so the synthetic layers are real images -----------------

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}
function greyPng(nx: number, ny: number, values: number[]): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(nx, 0);
  ihdr.writeUInt32BE(ny, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const raw = Buffer.alloc(ny * (nx + 1));
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) raw[j * (nx + 1) + 1 + i] = values[j * nx + i];
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// ---- the synthetic case ----------------------------------------------------------------------------

const NX = 4, NY = 3;
const BOUNDS: [number, number, number, number] = [100.0, 7.0, 100.4, 7.3];
// Row 0 is the north edge. Counts of 0.05 m: 20 = 1.0 m, 40 = 2.0 m, 6 = 0.3 m.
const DEPTH = [0, 20, 40, 0, 0, 6, 0, 0, 0, 0, 0, 10];
const READY = "testcase_2025";

const contingency = (hits: number, misses: number, fa: number): Contingency => ({
  hits, misses, false_alarms: fa,
  hit_rate: hits + misses ? Math.round((hits / (hits + misses)) * 1000) / 1000 : null,
  false_alarm_ratio: hits + fa ? Math.round((fa / (hits + fa)) * 1000) / 1000 : null,
  critical_success_index: hits + misses + fa ? Math.round((hits / (hits + misses + fa)) * 1000) / 1000 : null,
  bias_ratio: hits + misses ? Math.round(((hits + fa) / (hits + misses)) * 1000) / 1000 : null,
  observed_km2: hits + misses, predicted_km2: hits + fa, mask_km2: 1000,
});
// Simulation: 80 hits, 20 misses, 20 false alarms → hit rate 0.8, false-alarm ratio 0.2, CSI 80/120 = 0.667.
// Flat fill:  90 hits, 10 misses, 90 false alarms → hit rate 0.9, false-alarm ratio 0.5, CSI 90/190 = 0.474.
const SIM = contingency(80, 20, 20);
const FLAT = contingency(90, 10, 90);

const stamp = (local: string, utc: string) => ({ local, utc });
const SCENARIOS = {
  baseline_key: "baseline",
  metrics_note: "Synthetic rows for the checks.",
  scenarios: [
    { id: "baseline", label: "No change (the event as simulated)", design: {}, results: { flooded_area_km2: 40.0, flooded_area_over_1m_km2: 12.5, flood_volume_on_land_million_m3: 30.0, buildings_over_0p3m: 12000, buildings_over_1p0m: 3000, road_km_cut: 85.5, major_road_km_cut: 10.0 },
      change_from_baseline: { flooded_area_km2: 0.0, flooded_area_over_1m_km2: 0.0, flood_volume_on_land_million_m3: 0.0, buildings_over_0p3m: 0, buildings_over_1p0m: 0, road_km_cut: 0.0, major_road_km_cut: 0.0 },
      mass_balance_error_pct_of_input: 1.2e-9, max_depth: { image: "scenarios/baseline_max_depth.png", data: "scenarios/baseline_max_depth.data.png" } },
    { id: "detention", label: "Synthetic detention basin", design: { bbox: [100.1, 7.1, 100.2, 7.2], depth_m: 3.0, pond_cells: 6, pond_area_km2: 0.5, pond_volume_million_m3: 1.5, excavation_depth_m: 3.0, mean_ground_level_m: null },
      results: { flooded_area_km2: 38.75, flooded_area_over_1m_km2: 12.0, flood_volume_on_land_million_m3: 28.5, buildings_over_0p3m: 11600, buildings_over_1p0m: 3000, road_km_cut: 86.0, major_road_km_cut: 10.0 },
      change_from_baseline: { flooded_area_km2: -1.25, flooded_area_over_1m_km2: -0.5, flood_volume_on_land_million_m3: -1.5, buildings_over_0p3m: -400, buildings_over_1p0m: 0, road_km_cut: 0.5, major_road_km_cut: 0.0 },
      mass_balance_error_pct_of_input: -3.4e-9, max_depth: { image: "scenarios/detention_max_depth.png", data: "scenarios/detention_max_depth.data.png" }, change_map: { image: "scenarios/detention_change.png", data: "scenarios/detention_change.data.png" } },
  ],
};

const META = {
  id: READY, name: "Test valley", country: "Nowhere", kind: PLANNING_KIND, bounds: BOUNDS,
  grid: { crs: "EPSG:4326", nx: NX, ny: NY, cell_m: [11000.0, 11000.0], row_order: "row 0 is the north edge", pixel_is: "area" },
  time: { start: stamp("2025-11-19T00:00", "2025-11-18T17:00Z"), end: stamp("2025-11-27T00:00", "2025-11-26T17:00Z"), utc_offset_hours: 7 },
  depth_encoding: { image: "RGBA PNG, already coloured; transparent where depth < 0.05 m", data: "8-bit greyscale PNG, depth_m = value * 0.05; 0 = dry; 255 = 12.75 m or more", change_data: "8-bit greyscale PNG, depth_change_m = (value - 128) * 0.02", depth_reference: "metres above the original ground surface",
    colour_ramp: [{ depth_m: 0.05, rgba: [190, 225, 250, 150] }, { depth_m: 0.3, rgba: [120, 185, 240, 190] }, { depth_m: 1.0, rgba: [50, 120, 215, 215] }, { depth_m: 2.0, rgba: [25, 65, 170, 230] }, { depth_m: 4.0, rgba: [15, 25, 95, 240] }] },
  frames: [0, 1].map((k) => ({ index: k, ...stamp(`2025-11-${19 + k}T00:00`, `2025-11-${18 + k}T17:00Z`), image: `frames/depth_0${k}.png`, data: `frames/depth_0${k}.data.png`, flooded_km2: k * 363.0 })),
  max_depth: { image: "max_depth.png", data: "max_depth.data.png" },
  observed: [{ id: "sat_a", label: "Synthetic radar map", primary: true, ...stamp("2025-11-23T18:00", "2025-11-23T11:00Z"), image: "observed/sat_a.png", not_scored_image: "observed/sat_a_not_scored.png",
    simulation_at_that_time: { image: "compare/sat_a_simulation.png", data: "compare/sat_a_simulation.data.png", agreement_image: "compare/sat_a_simulation_agreement.png" },
    flat_fill: { image: "compare/sat_a_flat_fill.png", data: "compare/sat_a_flat_fill.data.png", agreement_image: "compare/sat_a_flat_fill_agreement.png" } }],
  files: { gauges: "gauges.json", scores: "scores.json", scenarios: "scenarios.json" },
  method: { hydraulics: "synthetic", rain_and_losses: "synthetic", boundaries: "synthetic", baseline_for_comparison: "Flat fill: synthetic.", flood_threshold_m: 0.3 },
  sources: [{ name: "Synthetic terrain", use: "terrain", licence: "none (synthetic)", url: "https://example.org/terrain", request_url: "https://example.org/terrain", fetched_utc: "2025-12-01T00:00Z", status: "ok" }],
  fetch_failures: [],
  assumptions: [{ item: "Terrain elevation", label: "measured, then adjusted (assumed)", detail: "synthetic" }, { item: "Drainage network", label: "not represented", detail: "synthetic" }],
  attribution: "Synthetic attribution line.",
  generated_utc: "2025-12-01T00:00Z",
};

const SCORES = {
  summary: "Synthetic scores.",
  extent: {
    sat_a: { label: "Synthetic radar map", primary: true, satellite_time_local: "2025-11-23 18:00", flood_depth_threshold_m: 0.3, mask: "synthetic mask", flat_fill_level_m: 9.1, flat_fill_level_source: "G1: interpolated from the recorded series", simulation: SIM, flat_fill: FLAT },
    sat_b: { status: "satellite product not available", label: "Synthetic second map" },
  },
  gauges: { G1: { role: "validation", observed_peak_m: 9.97, observed_peak_time: "2025-11-25 10:00", simulated_peak_m: 9.55, simulated_peak_time: "2025-11-25 13:00", peak_error_m: -0.42, peak_timing_error_h: 3.0, rmse_m: 0.3, mean_error_m: -0.1, n_compared: 2, bank_level_m: 7.15 } },
  reported_depths_and_impacts: [{ statement: "Synthetic statement.", kind: "gap", url: null }],
  mass_balance: { baseline: { rain: 1000000.0, inflow: 2000000.0, error_m3: 0.04, error_pct_of_input: 1.2e-9 } },
};

const SIM_SERIES: StagePoint[] = [["2025-11-24T00:00", null], ["2025-11-25T06:00", 9.4], ["2025-11-25T13:00", 9.55], ["2025-11-26T00:00", 8.0]];
const OBS_SERIES: StagePoint[] = [["2025-11-25T10:00", 9.97], ["2025-11-25T11:00", 9.9]];
const GAUGES = {
  timezone_offset_hours: 7,
  gauges: [{ id: "G1", lat: 7.1, lon: 100.2, role: "validation", river: "Test river", model_cell: [1, 2], snap_distance_m: 30, bank_level_m: 7.15, danger_level_m: null, warning_level_m: null, units: "m above mean sea level (model: above EGM2008)", simulated: SIM_SERIES, observed: OBS_SERIES }],
  forcing: { time_local: ["2025-11-19T00:00", "2025-11-19T01:00"], inflow_m3s: { "Test river": [10.0, 12.5] }, downstream_level_m: [0.5, 0.5], rain_daily_mm: { "2025-11-19": 80.5 } },
};

async function writeCase(root: string) {
  const dir = path.join(root, READY);
  for (const sub of ["frames", "observed", "compare", "scenarios"]) await fs.mkdir(path.join(dir, sub), { recursive: true });
  const png = greyPng(NX, NY, DEPTH);
  const images = ["max_depth.png", "max_depth.data.png", "frames/depth_00.png", "frames/depth_00.data.png", "frames/depth_01.png", "frames/depth_01.data.png", "observed/sat_a.png", "observed/sat_a_not_scored.png",
    "compare/sat_a_simulation.png", "compare/sat_a_simulation.data.png", "compare/sat_a_simulation_agreement.png", "compare/sat_a_flat_fill.png", "compare/sat_a_flat_fill.data.png", "compare/sat_a_flat_fill_agreement.png",
    "scenarios/baseline_max_depth.png", "scenarios/baseline_max_depth.data.png", "scenarios/detention_max_depth.png", "scenarios/detention_max_depth.data.png", "scenarios/detention_change.png", "scenarios/detention_change.data.png"];
  for (const f of images) await fs.writeFile(path.join(dir, f), png);
  await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify(META, null, 1));
  await fs.writeFile(path.join(dir, "scores.json"), JSON.stringify(SCORES, null, 1));
  // Python writes a missing float as a bare NaN; the reader has to cope with it.
  await fs.writeFile(path.join(dir, "scenarios.json"), JSON.stringify(SCENARIOS, null, 1).replace('"mean_ground_level_m": null', '"mean_ground_level_m": NaN'));
  await fs.writeFile(path.join(dir, "gauges.json"), JSON.stringify(GAUGES));
  await fs.writeFile(path.join(dir, "notes.txt"), "not served");
  await fs.writeFile(path.join(root, "outside.png"), png);
  await fs.symlink(path.join(root, "outside.png"), path.join(dir, "frames", "link.png")).catch(() => {});
  const index = {
    version: 1, kind: PLANNING_KIND, format_doc: "heliosv2/ml/flood/README.md",
    cases: [
      { id: READY, name: "Test valley", country: "Nowhere", status: "ready", path: `${READY}/`, meta: `${READY}/meta.json`, bounds: BOUNDS, centre: [100.2, 7.15], time: META.time, frame_count: 2, headline: { satellite: "Synthetic radar map", simulation_csi: 0.667, flat_fill_csi: 0.474 } },
      { id: "unbuilt_2018", name: "Unbuilt basin", country: "Nowhere", status: "not built" },
      { id: "../escape", name: "Bad id", country: "Nowhere", status: "ready", bounds: BOUNDS },
    ],
  };
  await fs.writeFile(path.join(root, "index.json"), JSON.stringify(index, null, 1));
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "flood-sim-"));
  const empty = await fs.mkdtemp(path.join(os.tmpdir(), "flood-sim-empty-"));
  try {
    await writeCase(root);
    const o = { dir: root };

    console.log("readers: no index file");
    const none = await floodIndex({ dir: empty });
    eq("missing index is reported as unavailable", none.available, false);
    eq("missing index lists the known cases", none.cases.map((c) => c.id), ["hatyai_2025", "periyar_2018"]);
    check("missing index marks every case not built", none.cases.every((c) => c.status === "not built"));
    check("missing index gives a reason", typeof none.reason === "string" && none.reason.length > 10);
    eq("missing index keeps the planning phrase", none.kind, PLANNING_KIND);
    await fs.writeFile(path.join(empty, "index.json"), "{ not json");
    eq("unreadable index is reported as unavailable", (await floodIndex({ dir: empty })).available, false);
    const noCase = await floodCase("hatyai_2025", { dir: empty });
    eq("case with no files is not built", noCase.status, "not built");
    check("not-built case carries a reason", "reason" in noCase && noCase.reason.length > 10);
    eq("gauges with no files are null", await floodGauges("hatyai_2025", { dir: empty }), null);

    console.log("readers: the synthetic case");
    const idx = await floodIndex(o);
    eq("index is available", idx.available, true);
    eq("index drops the entry with an unsafe id", idx.cases.map((c) => c.id), [READY, "unbuilt_2018"]);
    eq("index statuses", idx.cases.map((c) => c.status), ["ready", "not built"]);
    eq("index headline", idx.cases[0].headline, { satellite: "Synthetic radar map", simulation_csi: 0.667, flat_fill_csi: 0.474 });
    eq("index bounds", idx.cases[0].bounds, BOUNDS);
    const c = await floodCase(READY, o);
    eq("case is ready", c.status, "ready");
    if (c.status === "ready") {
      eq("meta kind phrase", c.meta.kind, "planning model output (not a warning service)");
      eq("meta frames", c.meta.frames.map((f) => f.image), ["frames/depth_00.png", "frames/depth_01.png"]);
      eq("meta frame flooded area", c.meta.frames[1].flooded_km2, 363);
      eq("meta observed products", c.meta.observed.map((x) => x.simulation_at_that_time.agreement_image), ["compare/sat_a_simulation_agreement.png"]);
      eq("meta assumptions", c.meta.assumptions.map((a) => a.label), ["measured, then adjusted (assumed)", "not represented"]);
      eq("scores extent keys", Object.keys(c.scores?.extent ?? {}), ["sat_a", "sat_b"]);
      const b = c.scores?.extent.sat_b;
      check("unavailable product keeps its status", !!b && "status" in b && b.status === "satellite product not available");
      eq("scenario ids", c.scenarios?.scenarios.map((s) => s.id), ["baseline", "detention"]);
      eq("a bare NaN in the export is read as null", c.scenarios?.scenarios[1].design.mean_ground_level_m, null);
      eq("scenario change map", c.scenarios?.scenarios[1].change_map?.image, "scenarios/detention_change.png");
      check("baseline has no change map", !("change_map" in (c.scenarios?.scenarios[0] ?? {})));
    }
    const nb = await floodCase("unbuilt_2018", o);
    eq("listed but unbuilt case is not built", nb.status, "not built");
    eq("unsafe case id is not built", (await floodCase("../escape", o)).status, "not built");
    const g = await floodGauges(READY, o);
    eq("gauge ids", g?.gauges.map((x) => x.id), ["G1"]);
    eq("gauge series keep dry steps as null", g?.gauges[0].simulated[0], ["2025-11-24T00:00", null]);
    eq("forcing rain", g?.forcing.rain_daily_mm, { "2025-11-19": 80.5 });
    eq("gauges for an unsafe id are null", await floodGauges("..", o), null);
    await fs.mkdir(path.join(root, "partial_2020"));
    await fs.writeFile(path.join(root, "partial_2020", "meta.json"), JSON.stringify({ ...META, id: "partial_2020" }));
    const partial = await floodCase("partial_2020", o);
    check("case with only meta.json is ready with scores and scenarios null", partial.status === "ready" && partial.scores === null && partial.scenarios === null);
    await fs.writeFile(path.join(root, "partial_2020", "meta.json"), JSON.stringify({ id: "partial_2020", name: "x" }));
    eq("case whose meta has no bounds or frames is not built", (await floodCase("partial_2020", o)).status, "not built");

    console.log("readers: helpers");
    eq("data folder from the option", floodDataDir({ dir: root }), path.resolve(root));
    const before = process.env.FLOOD_SIM_DATA_DIR;
    process.env.FLOOD_SIM_DATA_DIR = root;
    eq("data folder from FLOOD_SIM_DATA_DIR", floodDataDir(), path.resolve(root));
    delete process.env.FLOOD_SIM_DATA_DIR;
    eq("data folder default", floodDataDir(), path.join(process.cwd(), "data", "flood"));
    if (before !== undefined) process.env.FLOOD_SIM_DATA_DIR = before;
    eq("valid case ids", ["hatyai_2025", "periyar_2018", "fixtures", "Hatyai", "a/b", "..", "", "a.b"].map(validCaseId), [true, true, false, false, false, false, false, false]);
    eq("parseExported reads bare NaN and Infinity as null", parseExported('{"a": NaN, "b": [1, -Infinity, Infinity], "c": "NaN stays in text"}'), { a: null, b: [1, null, null], c: "NaN stays in text" });

    console.log("file paths");
    const ok = await floodFilePath(READY, "frames/depth_01.png", o);
    check("a frame image resolves inside the case folder", "path" in ok && ok.path === path.join(await fs.realpath(root), READY, "frames", "depth_01.png") && ok.contentType === "image/png", show(ok));
    const data = await floodFilePath(READY, "frames/depth_01.data.png", o);
    check("a data image resolves", "path" in data && data.contentType === "image/png", show(data));
    const js = await floodFilePath(READY, "gauges.json", o);
    check("a JSON file resolves", "path" in js && js.contentType === "application/json", show(js));
    const refusals: [string, string, string, number][] = [
      ["parent folder", READY, "../index.json", 400],
      ["parent folder in the middle", READY, "frames/../../outside.png", 400],
      ["absolute path", READY, path.join(root, READY, "max_depth.png"), 400],
      ["absolute path to a system file", READY, "/etc/passwd", 400],
      ["backslash path", READY, "frames\\depth_01.png", 400],
      ["encoded parent folder", READY, "%2e%2e/index.json", 400],
      ["empty path", READY, "", 400],
      ["empty segment", READY, "frames//depth_01.png", 400],
      ["hidden file", READY, ".env.json", 400],
      ["text file", READY, "notes.txt", 400],
      ["no extension", READY, "frames", 400],
      ["null byte", READY, "max_depth.png\0.txt", 400],
      ["unsafe case id", "..", "index.json", 400],
      ["case id with a slash", `${READY}/frames`, "depth_01.png", 400],
      ["the live-feed fixtures folder", "fixtures", "thaiwater.json", 400],
      ["missing file", READY, "frames/depth_99.png", 404],
      ["missing case", "hatyai_2025", "max_depth.png", 404],
    ];
    for (const [name, id, rel, status] of refusals) {
      const r = await floodFilePath(id, rel, o);
      check(`refused: ${name}`, "refused" in r && r.status === status, show(r));
    }
    const link = await floodFilePath(READY, "frames/link.png", o);
    check("refused: a link that leads outside the case folder", "refused" in link, show(link));

    console.log("routes");
    process.env.FLOOD_SIM_DATA_DIR = root;
    const sim = await import("../app/api/flood/sim/route");
    const file = await import("../app/api/flood/sim/file/route");
    const get = (u: string) => sim.GET(new NextRequest(`http://localhost${u}`));
    const getFile = (u: string) => file.GET(new NextRequest(`http://localhost${u}`));
    const r1 = await get("/api/flood/sim");
    eq("index route status", r1.status, 200);
    eq("index route cases", ((await r1.json()) as { cases: { id: string }[] }).cases.map((x) => x.id), [READY, "unbuilt_2018"]);
    const r2 = await get(`/api/flood/sim?case=${READY}`);
    const b2 = (await r2.json()) as { status: string; meta: { id: string }; scores: unknown; scenarios: unknown };
    check("case route returns meta, scores and scenarios", r2.status === 200 && b2.status === "ready" && b2.meta.id === READY && !!b2.scores && !!b2.scenarios);
    const r3 = await get("/api/flood/sim?case=unbuilt_2018");
    check("case route says not built with 404", r3.status === 404 && ((await r3.json()) as { status: string }).status === "not built");
    eq("case route refuses an unsafe id", (await get("/api/flood/sim?case=..%2Fx")).status, 400);
    const r4 = await get(`/api/flood/sim?case=${READY}&gauges=1`);
    check("gauges route", r4.status === 200 && ((await r4.json()) as { gauges: { id: string }[] }).gauges[0].id === "G1");
    eq("gauges route for an unbuilt case", (await get("/api/flood/sim?case=unbuilt_2018&gauges=1")).status, 404);
    const f1 = await getFile(`/api/flood/sim/file?case=${READY}&path=frames/depth_01.png`);
    const bytes = Buffer.from(await f1.arrayBuffer());
    check("file route serves the PNG", f1.status === 200 && f1.headers.get("content-type") === "image/png" && bytes.equals(greyPng(NX, NY, DEPTH)));
    check("file route sets a long cache time", /max-age=31536000/.test(f1.headers.get("cache-control") ?? ""));
    eq("file route: traversal is 400", (await getFile(`/api/flood/sim/file?case=${READY}&path=..%2Findex.json`)).status, 400);
    eq("file route: other type is 400", (await getFile(`/api/flood/sim/file?case=${READY}&path=notes.txt`)).status, 400);
    eq("file route: missing file is 404", (await getFile(`/api/flood/sim/file?case=${READY}&path=frames/depth_77.png`)).status, 404);
    eq("file route: no parameters is 400", (await getFile("/api/flood/sim/file")).status, 400);
    delete process.env.FLOOD_SIM_DATA_DIR;

    console.log("skill comparison");
    const rows = skillComparison(SIM, FLAT);
    eq("three scores, in order", rows.map((r) => r.metric), ["hit_rate", "false_alarm_ratio", "critical_success_index"]);
    // Hit rate 0.8 against 0.9: flat fill better by 0.1.
    eq("hit rate: flat fill wins", [rows[0].simulation, rows[0].flatFill, rows[0].better, rows[0].margin], [0.8, 0.9, "flat fill", 0.1]);
    eq("hit rate words", rows[0].words, "Flat fill is better by 0.100.");
    // False-alarm ratio 0.2 against 0.5, lower is better: simulation better by 0.3.
    eq("false-alarm ratio: simulation wins because lower is better", [rows[1].better, rows[1].margin, rows[1].higherIsBetter], ["simulation", 0.3, false]);
    // CSI 0.667 against 0.474: simulation better by 0.193.
    eq("critical success index: simulation wins", [rows[2].simulation, rows[2].flatFill, rows[2].better, rows[2].margin], [0.667, 0.474, "simulation", 0.193]);
    eq("critical success index words", rows[2].words, "Simulation is better by 0.193.");
    check("every score explains itself", rows.every((r) => r.meaning.includes("÷")));
    const same = skillComparison(SIM, SIM);
    check("equal scores are reported as equal", same.every((r) => r.better === "equal" && r.margin === 0 && r.words === "The two are equal."));
    const emptyC = contingency(0, 0, 0);
    const missing = skillComparison(SIM, emptyC);
    check("a method with no cells cannot be compared", missing.every((r) => r.better === null && r.margin === null && r.flatFill === null && r.simulation !== null));
    const entry = SCORES.extent.sat_a as ExtentScored;
    eq("verdict when the simulation wins", skillVerdict(entry), "On overlap with the satellite, the simulation scores 0.667 and the flat fill 0.474: the simulation is better by 0.193.");
    eq("verdict when flat fill wins", skillVerdict({ ...entry, simulation: FLAT, flat_fill: SIM }), "On overlap with the satellite, the flat fill scores 0.667 and the simulation 0.474: the simpler flat fill is better by 0.193.");

    console.log("gauge error");
    // Simulated peak 9.55 m at 13:00; observed peak 9.97 m at 10:00 the same day → −0.42 m, +3.0 h.
    const ge = gaugeErrorSummary(SIM_SERIES, OBS_SERIES);
    eq("peak values and times", ge && [ge.simulatedPeakM, ge.simulatedPeakAt, ge.observedPeakM, ge.observedPeakAt], [9.55, "2025-11-25T13:00", 9.97, "2025-11-25T10:00"]);
    eq("peak level error", ge?.peakErrorM, -0.42);
    eq("peak timing error in hours", ge?.peakTimingErrorH, 3);
    eq("gauge words: low and late", ge?.words, "The simulated peak is 0.42 m too low and comes 3.0 hours late.");
    eq("gauge words: high and early", gaugeErrorWords(0.3, -1), "The simulated peak is 0.30 m too high and comes 1.0 hour early.");
    eq("gauge words: exact", gaugeErrorWords(0, 0), "The simulated peak matches the recorded peak level and arrives at the recorded time.");
    // Across midnight and a month end: 30 Nov 22:30 to 1 Dec 04:00 is 5.5 hours; the model is early.
    eq("timing error across a month end", gaugeErrorSummary([["2025-11-30T22:30", 5]], [["2025-12-01T04:00", 5.1]])?.peakTimingErrorH, -5.5);
    eq("the first of two equal peaks is used", gaugeErrorSummary([["2025-11-25T01:00", 5], ["2025-11-25T09:00", 5]], [["2025-11-25T01:00", 5]])?.peakTimingErrorH, 0);
    eq("no observed readings gives null", gaugeErrorSummary(SIM_SERIES, []), null);
    eq("an all-dry simulated series gives null", gaugeErrorSummary([["2025-11-24T00:00", null]], OBS_SERIES), null);

    console.log("scenario changes");
    const [base, det] = SCENARIOS.scenarios as unknown as ScenarioRow[];
    const d = scenarioDeltas(det, base);
    eq("four leading figures", d.map((x) => x.key), ["flooded_area_km2", "buildings_over_0p3m", "people_in_water_over_0p3m", "road_km_cut"]);
    // 38.75 − 40.00 = −1.25 km²; −1.25 ÷ 40 = −3.125% → −3.1%.
    eq("flooded area change", [d[0].value, d[0].change, d[0].changeText, d[0].changePct], [38.75, -1.25, "−1.25 km²", -3.1]);
    eq("flooded area in words", d[0].words, "1.25 km² less flooded area than with no change (−3.1%).");
    // 11,600 − 12,000 = −400 buildings; −400 ÷ 12,000 = −3.33% → −3.3%.
    eq("buildings change", [d[1].change, d[1].changeText, d[1].changePct], [-400, "−400 buildings", -3.3]);
    eq("buildings in words", d[1].words, "400 fewer buildings in water than with no change (−3.3%).");
    eq("people not fetched: nothing is filled in", [d[2].value, d[2].change, d[2].valueText, d[2].changeText], [null, null, "not reported", "not reported"]);
    // 86.0 − 85.5 = +0.5 km; 0.5 ÷ 85.5 = 0.58% → +0.6%.
    eq("road change is an increase", [d[3].change, d[3].changeText, d[3].changePct], [0.5, "+0.5 km", 0.6]);
    eq("road in words", d[3].words, "0.5 km more road cut than with no change (+0.6%).");
    const b0 = scenarioDeltas(base, base);
    eq("the comparison run is marked as such", [b0[0].valueText, b0[0].changeText, b0[0].change], ["40.00 km²", "the comparison run", 0]);
    const noStored = scenarioDeltas({ ...det, change_from_baseline: {} }, base);
    eq("change is worked out from the two rows when it is not stored", [noStored[0].change, noStored[1].change, noStored[3].change], [-1.25, -400, 0.5]);
    eq("without a comparison run the change is not reported", scenarioDeltas({ ...det, change_from_baseline: {} }, null)[0].changeText, "not reported");
    eq("an unchanged figure says so", scenarioDeltas({ ...det, results: { ...det.results, flooded_area_km2: 40.0 }, change_from_baseline: { flooded_area_km2: 0 } }, base)[0].words, "Same flooded area as with no change.");
    eq("fmtChange", [fmtChange(-1.25, "km²", 2), fmtChange(300, "people"), fmtChange(0.004, "km²", 2), fmtChange(null, "km"), fmtChange(-12345, "people")], ["−1.25 km²", "+300 people", "no change", "not reported", "−12,345 people"]);
    eq("fmtNumber", [fmtNumber(12000), fmtNumber(38.75, 2), fmtNumber(undefined), fmtNumber(-2.5, 1)], ["12,000", "38.75", "not reported", "−2.5"]);
    const design = designRows(det.design);
    eq("design rows drop empty values and name the keys", design.map((r) => r.label), ["Area changed (west, south, east, north, degrees)", "Dug below present ground (m)", "Grid cells in the basin", "Basin area (km²)", "Basin volume (million m³)", "Excavation depth (m)"]);
    eq("design values", design.map((r) => r.value), ["100.1, 7.1, 100.2, 7.2", "3", "6", "0.5", "1.5", "3"]);
    eq("no design for the comparison run", designRows({}), []);
    eq("an unknown design key is shown in words", designRows({ gate_height_m: 2 }), [{ label: "gate height m", value: "2" }]);

    console.log("labels, times, depth images");
    eq("label kinds in order", labelKinds("measured, then adjusted (assumed)"), ["measured", "assumed"]);
    eq("label kinds: assumed and calibrated", labelKinds("assumed; two numbers calibrated"), ["assumed", "calibrated"]);
    eq("label kinds: modelled", labelKinds("modelled (gridded estimate)"), ["modelled"]);
    eq("label kinds: not represented", labelKinds("not represented"), ["not represented"]);
    eq("label kinds: none", labelKinds("unknown"), []);
    eq("fmtStamp", [fmtStamp("2025-11-25T10:00"), fmtStamp("2018-08-16 06:30"), fmtStamp("soon")], ["25 Nov 2025, 10:00", "16 Aug 2018, 06:30", "soon"]);
    eq("stampMs differences are exact hours", (stampMs("2025-11-25T13:00") - stampMs("2025-11-25 10:00")) / 3_600_000, 3);
    eq("fmtOffset", [fmtOffset(7), fmtOffset(5.5), fmtOffset(-3), fmtOffset(0)], ["UTC+7", "UTC+5:30", "UTC−3", "UTC+0"]);
    eq("place ids for the live feeds", [placeIdFor("hatyai_2025"), placeIdFor("periyar_2018"), placeIdFor("other")], ["hat_yai", "periyar", null]);
    eq("depth step from the encoding text", [depthStepFrom(META.depth_encoding.data), depthStepFrom("no formula"), depthStepFrom(undefined)], [0.05, null, null]);
    const ramp = META.depth_encoding.colour_ramp;
    eq("ramp colour at a stop", rampColour(ramp, 1.0), [50, 120, 215, 215]);
    // Halfway between the 1 m and 2 m stops: (50+25)/2 = 37.5 → 38, (120+65)/2 = 92.5 → 93, (215+170)/2 = 192.5 → 193, (215+230)/2 = 222.5 → 223.
    eq("ramp colour between stops", rampColour(ramp, 1.5), [38, 93, 193, 223]);
    eq("ramp colour is held at both ends", [rampColour(ramp, 0), rampColour(ramp, 9)], [[190, 225, 250, 150], [15, 25, 95, 240]]);

    // 4 × 3 cells over 0.4° × 0.3°: each cell is 0.1° square. Four cells are flooded.
    const all = depthCells(DEPTH, NX, NY, BOUNDS, { step: 0.05, maxCells: 100 });
    eq("every flooded cell is drawn when the count fits", [all.flooded, all.stride, all.cells.length], [4, 1, 4]);
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
    // Cell (row 0, column 1): west edge 100.1, south edge 7.3 − 0.1 = 7.2, depth 20 × 0.05 = 1.0 m.
    check("first cell: south-west corner and depth", near(all.cells[0].position[0], 100.1) && near(all.cells[0].position[1], 7.2) && all.cells[0].depth === 1, show(all.cells[0]));
    // Cell (row 2, column 3): west edge 100.3, south edge 7.0, depth 10 × 0.05 = 0.5 m.
    check("last cell: south-west corner and depth", near(all.cells[3].position[0], 100.3) && near(all.cells[3].position[1], 7.0) && all.cells[3].depth === 0.5, show(all.cells[3]));
    eq("depths", all.cells.map((x) => x.depth), [1, 2, 0.3, 0.5]);
    // Limit of 3: blocks of 2 × 2. Top-left block holds 20 and 6 → 1.0 m; top-right holds 40 → 2.0 m; bottom-right (one row) holds 10 → 0.5 m.
    const grouped = depthCells(DEPTH, NX, NY, BOUNDS, { step: 0.05, maxCells: 3 });
    eq("cells are grouped when there are too many", [grouped.flooded, grouped.stride, grouped.cells.map((x) => x.depth)], [4, 2, [1, 2, 0.5]]);
    check("a grouped block sits at its south-west corner", near(grouped.cells[0].position[0], 100.0) && near(grouped.cells[0].position[1], 7.1) && near(grouped.cells[2].position[0], 100.2) && near(grouped.cells[2].position[1], 7.0), show(grouped.cells));
    const rgba = DEPTH.flatMap((v) => [v, v, v, 255]);
    eq("canvas image data (four numbers a pixel) gives the same cells", depthCells(rgba, NX, NY, BOUNDS, { step: 0.05, maxCells: 100, channels: 4 }).cells.map((x) => x.depth), [1, 2, 0.3, 0.5]);
    eq("a dry image gives no cells", depthCells(new Array(12).fill(0), NX, NY, BOUNDS, { step: 0.05, maxCells: 100 }), { cells: [], flooded: 0, stride: 1 });
    eq("a limit of one still ends", depthCells(DEPTH, NX, NY, BOUNDS, { step: 0.05, maxCells: 1 }).cells.map((x) => x.depth), [2]);
    // 360° across 512 px is zoom 0; 0.3515625° (360 ÷ 1024) across 512 px is zoom 10.
    check("fitZoom: width sets the zoom", near(fitZoom([0, -0.01, 0.3515625, 0.01], 512, 2000), 10), String(fitZoom([0, -0.01, 0.3515625, 0.01], 512, 2000)));
    check("fitZoom: a tall box is limited by height", fitZoom([0, 0, 0.01, 1], 800, 400) < fitZoom([0, 0, 0.01, 0.1], 800, 400));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(empty, { recursive: true, force: true });
  }
}

main()
  .catch((e) => {
    failed++;
    console.log(`  FAIL the run stopped: ${e instanceof Error ? e.stack : String(e)}`);
  })
  .finally(() => {
    console.log(`flood-sim: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
