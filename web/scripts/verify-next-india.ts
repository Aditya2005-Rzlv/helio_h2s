// HELIOS Next — India early warning checks.   npx tsx scripts/verify-next-india.ts
// Offline checks use pure functions and a saved real Open-Meteo sample (data/next/india_warning_sample.json).
// The last block is LIVE: it calls Open-Meteo through the route and reports SKIPPED if the network is unavailable.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { INDIA_CITIES } from "../lib/india/cities";
import {
  CAVEATS, GRID_NOTE, HOTTER_DELTA_C, SAMPLE_BLOCK, THRESHOLDS, WETTER_FACTOR,
  applyScenario, buildGrid, buildWarningCells, cellReason, chunk, combinedScore, elevationUrl, floodRainRisk, fmtDay, forecastUrl, heatLevel, heatRisk, heatScore,
  historyCompare, lowLyingCutoff, parseArchiveResponse, parseElevationResponse, parseForecastResponse, rainLevel, rainScore, rankCells, shiftYear, topCells,
  type DayForecast, type WarningCell,
} from "../lib/next/india/warning";

let passed = 0, failed = 0, skipped = 0;
function check(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ok    ${name}`); }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e instanceof Error ? e.message : e}`); }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const day = (date: string, apparentMax: number | null, rainMm: number | null, tMax: number | null = apparentMax): DayForecast => ({ date, tMax, apparentMax, rainMm, rainProb: null });
const flat = (apparent: number, rain: number, n = 16) => Array.from({ length: n }, (_, i) => day(`2026-11-${String(16 + i > 30 ? i - 14 : 16 + i).padStart(2, "0")}`, apparent, rain));

console.log("Grid");
for (const city of INDIA_CITIES) {
  check(`${city.name}: grid tiles the bounds with no gaps or overlaps`, () => {
    const g = buildGrid(city.bounds), b = city.bounds;
    assert(g.cells.length === g.rows * g.cols, `cell count ${g.cells.length} != ${g.rows}x${g.cols}`);
    const midLat = (b.north + b.south) / 2;
    const expRows = Math.round((b.north - b.south) * 111.32 / 2), expCols = Math.round((b.east - b.west) * 111.32 * Math.cos(midLat * Math.PI / 180) / 2);
    assert(g.rows === expRows && g.cols === expCols, `expected ${expRows}x${expCols}, got ${g.rows}x${g.cols}`);
    assert(g.cellKm.ns >= 1.5 && g.cellKm.ns <= 2.2 && g.cellKm.ew >= 1.5 && g.cellKm.ew <= 2.2, `cell size ${g.cellKm.ns.toFixed(2)} x ${g.cellKm.ew.toFixed(2)} km outside 1.5–2.2`);
    assert(new Set(g.cells.map((c) => c.id)).size === g.cells.length, "duplicate cell ids");
    let area = 0;
    for (const c of g.cells) {
      area += (c.bounds.north - c.bounds.south) * (c.bounds.east - c.bounds.west);
      assert(c.bounds.north > c.bounds.south && c.bounds.east > c.bounds.west, `empty cell ${c.id}`);
      assert(c.lat > c.bounds.south && c.lat < c.bounds.north && c.lng > c.bounds.west && c.lng < c.bounds.east, `centre outside cell ${c.id}`);
      const up = g.cells[(c.row + 1) * g.cols + c.col], right = c.col + 1 < g.cols ? g.cells[c.row * g.cols + c.col + 1] : undefined;
      if (up) assert(up.bounds.south === c.bounds.north, `gap or overlap above ${c.id}`);
      if (right) assert(right.bounds.west === c.bounds.east, `gap or overlap right of ${c.id}`);
      if (c.row === 0) assert(c.bounds.south === b.south, "south edge not on bounds");
      if (c.row === g.rows - 1) assert(c.bounds.north === b.north, "north edge not on bounds");
      if (c.col === 0) assert(c.bounds.west === b.west, "west edge not on bounds");
      if (c.col === g.cols - 1) assert(c.bounds.east === b.east, "east edge not on bounds");
    }
    assert(near(area, (b.north - b.south) * (b.east - b.west), 1e-9), "cell areas do not sum to the bounds area");
    assert(g.samples.length === Math.ceil(g.rows / SAMPLE_BLOCK) * Math.ceil(g.cols / SAMPLE_BLOCK), "unexpected sample-point count");
    const ids = new Set(g.samples.map((s) => s.id));
    assert(g.cells.every((c) => ids.has(c.sampleId)), "cell points at a missing sample");
    for (const s of g.samples) assert(s.lat > b.south && s.lat < b.north && s.lng > b.west && s.lng < b.east, `sample ${s.id} outside bounds`);
  });
}
check("Bengaluru grid is 28 x 27 = 756 cells with 49 forecast sample points", () => {
  const g = buildGrid(INDIA_CITIES[0].bounds);
  assert(g.rows === 28 && g.cols === 27 && g.cells.length === 756 && g.samples.length === 49, `${g.rows}x${g.cols}, ${g.samples.length} samples`);
});
check("invalid bounds are rejected", () => {
  let threw = false; try { buildGrid({ north: 1, south: 2, east: 3, west: 2 }); } catch { threw = true; }
  assert(threw, "north < south accepted");
});
check("request URLs stay short after chunking (largest city)", () => {
  const g = INDIA_CITIES.map((c) => buildGrid(c.bounds)).sort((a, b) => b.cells.length - a.cells.length)[0];
  const longest = Math.max(...chunk(g.samples, 50).map((p) => forecastUrl(p).length), ...chunk(g.cells, 100).map((p) => elevationUrl(p).length));
  assert(longest < 2000, `longest URL is ${longest} characters`);
  assert(chunk(g.cells, 100).flat().length === g.cells.length, "chunking lost cells");
});

console.log("Risk bands");
check("heat band and score never fall as feels-like temperature rises", () => {
  let pl = -1, ps = -1;
  for (let t = 10; t <= 60; t += 0.1) { const l = heatLevel(t), s = heatScore(t); assert(l >= pl && s >= ps, `drops at ${t.toFixed(1)} °C`); pl = l; ps = s; }
  assert(heatLevel(34.9) === 0 && heatLevel(35) === 1 && heatLevel(39.9) === 1 && heatLevel(40) === 2 && heatLevel(45) === 3, "band edges are not 35 / 40 / 45 °C");
  assert(heatLevel(null) === 0 && heatScore(null) === 0, "missing value should be Low");
});
check("heatRisk picks the hottest day", () => {
  const days = flat(30, 0); days[3] = day(days[3].date, 44.2, 0);
  const h = heatRisk({ days });
  assert(h.band === "High" && h.peakValue === 44.2 && h.peakDate === days[3].date, JSON.stringify(h));
});
check("rain band and score never fall as rain rises (24 h and 72 h), low-lying never lower", () => {
  for (const low of [false, true]) {
    let pl = -1, ps = -1;
    for (let mm = 0; mm <= 500; mm += 0.5) { const l = rainLevel(mm, mm, low), s = rainScore(mm, mm, low); assert(l >= pl && s >= ps, `24 h drops at ${mm} mm`); pl = l; ps = s; }
    pl = -1;
    for (let mm = 0; mm <= 900; mm += 0.5) { const l = rainLevel(0, mm, low); assert(l >= pl, `72 h drops at ${mm} mm`); pl = l; }
  }
  for (let mm = 0; mm <= 500; mm += 0.5) assert(rainLevel(mm, mm, true) >= rainLevel(mm, mm, false) && rainScore(mm, mm, true) >= rainScore(mm, mm, false), `low-lying lower at ${mm} mm`);
  assert(rainLevel(15.5, 0, false) === 0 && rainLevel(15.6, 0, false) === 1 && rainLevel(64.5, 0, false) === 2 && rainLevel(115.6, 0, false) === 3 && rainLevel(204.5, 0, false) === 4, "24 h band edges are not 15.6 / 64.5 / 115.6 / 204.5 mm");
  assert(rainLevel(10, 129, false) === 2 && rainLevel(10, 128.9, false) === 1, "72 h edge is not twice the 24 h edge");
  assert(rainLevel(5, 5, true) === 0, "a dry low-lying cell must stay Low");
  assert(rainLevel(70, 70, true) === 3 && rainLevel(300, 300, true) === 4, "low-lying lift or cap wrong");
});
check("floodRainRisk finds the wettest day and wettest 3 days", () => {
  const days = flat(30, 0); days[4] = day(days[4].date, 30, 40); days[5] = day(days[5].date, 30, 70); days[6] = day(days[6].date, 30, 30);
  const r = floodRainRisk({ days, lowLying: false });
  assert(r.peak24hMm === 70 && r.peak72hMm === 140 && r.peakDate === days[5].date && r.band === "Heavy", JSON.stringify(r));
  assert(floodRainRisk({ days, lowLying: true }).band === "Very heavy", "low-lying did not lift the band");
});

console.log("Scenarios");
check("forecast scenario leaves values unchanged; hotter adds 2 °C; wetter multiplies rain by 1.5", () => {
  const days = [day("2026-11-16", 38.4, 10, 36), day("2026-11-17", null, null, null), day("2026-11-18", 41, 0, 39)];
  assert(JSON.stringify(applyScenario(days, "forecast")) === JSON.stringify(days), "forecast changed values");
  const hot = applyScenario(days, "hotter"), wet = applyScenario(days, "wetter");
  assert(near(hot[0].apparentMax! - days[0].apparentMax!, HOTTER_DELTA_C, 1e-6) && near(hot[0].tMax! - days[0].tMax!, HOTTER_DELTA_C, 1e-6) && hot[0].rainMm === 10, "hotter is not +2 °C on temperature only");
  assert(wet[0].rainMm === 10 * WETTER_FACTOR && wet[0].apparentMax === 38.4 && wet[2].rainMm === 0, "wetter is not x1.5 on rain only");
  assert(hot[1].apparentMax === null && wet[1].rainMm === null, "missing values must stay missing");
  assert(days[0].apparentMax === 38.4 && days[0].rainMm === 10, "input was mutated");
  assert(heatRisk({ days }).band === "High" && heatRisk({ days: hot }).band === "High" && heatRisk({ days: applyScenario([day("2026-11-16", 43.5, 0)], "hotter") }).band === "Extreme", "hotter did not move a 43.5 °C day to Extreme");
  assert(floodRainRisk({ days: [day("2026-11-16", 30, 50)] }).band === "Moderate" && floodRainRisk({ days: applyScenario([day("2026-11-16", 30, 50)], "wetter") }).band === "Heavy", "wetter did not move 50 mm to Heavy");
});

console.log("Ranking");
const tiny = buildGrid({ south: 12.9, north: 13.0, west: 77.5, east: 77.6 });
const tinyDays = (): Record<string, DayForecast[]> => Object.fromEntries(tiny.samples.map((s, i) => [s.id, flat(30 + i * 4, i === 1 ? 80 : 0)]));
const tinyElev = tiny.cells.map((c, i) => (i === 0 ? 0 : 900 - c.row * 3 + c.col));
check("ranking is deterministic and does not depend on input order", () => {
  const a = buildWarningCells(tiny, tinyDays(), tinyElev, "forecast").cells;
  const b = buildWarningCells(tiny, tinyDays(), tinyElev, "forecast").cells;
  assert(JSON.stringify(a) === JSON.stringify(b), "two runs differ");
  for (const mode of ["heat", "rain", "combined"] as const) {
    const fwd = rankCells([...a], mode).map((c) => c.id), rev = rankCells([...a].reverse(), mode).map((c) => c.id);
    assert(fwd.join() === rev.join(), `${mode} order depends on input order`);
    const scores = rankCells([...a], mode).map((c) => (mode === "heat" ? c.heat.score : mode === "rain" ? c.rain.score : c.combined.score));
    assert(scores.every((s, i) => i === 0 || s <= scores[i - 1]), `${mode} order is not by descending score`);
  }
  const ranked = a.filter((c) => c.rank != null).sort((x, y) => x.rank! - y.rank!);
  assert(ranked.map((c) => c.rank).join() === ranked.map((_, i) => i + 1).join(), "ranks are not 1..n without gaps");
  assert(a[0].likelyWater && a[0].rank === null && !a[0].lowLying, "0 m cell should be likely water and unranked");
});
check("ties go to the lower-lying cell; top list has one cell per forecast sample point", () => {
  const cells = buildWarningCells(tiny, tinyDays(), tinyElev, "forecast").cells;
  const top = topCells(cells, "combined", 5);
  assert(new Set(top.map((c) => c.sampleId)).size === top.length, "two top cells share a sample point");
  for (const t of top) {
    const block = cells.filter((c) => c.sampleId === t.sampleId && !c.likelyWater && c.combined.score === t.combined.score);
    assert(block.every((c) => (c.elevationM ?? Infinity) >= (t.elevationM ?? Infinity)), `cell ${t.id} is not the lowest of its tied block`);
  }
  assert(combinedScore(80, 0) > combinedScore(50, 50) === (80 * 0.7 > 50), "combined score formula changed");
  assert(combinedScore(60, 40) > combinedScore(60, 0), "facing both should outrank facing one");
});
check("low-lying cut-off is the 20th percentile of land cells", () => {
  assert(lowLyingCutoff([0, -2, null, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]) === 20, "expected 20 m");
  assert(lowLyingCutoff([0, null]) === null, "no land cells should give null");
  const cells = buildWarningCells(tiny, tinyDays(), tinyElev, "forecast").cells;
  const land = cells.filter((c) => !c.likelyWater), low = land.filter((c) => c.lowLying);
  assert(low.length >= Math.floor(land.length * 0.2) && low.length <= Math.ceil(land.length * 0.2) + 1, `${low.length} of ${land.length} low-lying`);
  assert(Math.max(...low.map((c) => c.elevationM!)) <= Math.min(...land.filter((c) => !c.lowLying).map((c) => c.elevationM!)), "a low-lying cell is higher than a non-low-lying one");
});
check("reasons are plain and never claim more than the data", () => {
  const cells = buildWarningCells(tiny, tinyDays(), tinyElev, "forecast").cells;
  const text = (["heat", "rain", "combined"] as const).flatMap((m) => topCells(cells, m, 5).map((c) => cellReason(c, m))).join(" ") + CAVEATS.join(" ") + JSON.stringify(THRESHOLDS);
  assert(!/flood prediction|official warning\b(?! )|flood depth of|will flood/i.test(text.replace(/not an official (IMD|India Meteorological Department) warning/gi, "")), "forbidden wording found");
  assert(/feels-like/.test(text) && /heavy-rain exposure/.test(text), "expected wording missing");
  assert(GRID_NOTE === "Grid cells, not official wards. Forecast model data (Open-Meteo), not station measurements or an official IMD warning.", "on-screen grid note changed");
  assert(fmtDay("2026-11-19") === "Thu 19 Nov", `fmtDay gave ${fmtDay("2026-11-19")}`);
});

console.log("History");
check("historyCompare: means, differences and counts are computed from the data", () => {
  const days = flat(32, 2).map((d, i) => ({ ...d, tMax: 30 + (i < 7 ? 1 : 10) }));
  const arch = [2025, 2024, 2023, 2022, 2021].map((year, k) => ({ year, days: Array.from({ length: 7 }, (_, i) => ({ date: `${year}-11-${16 + i}`, tMax: 28 + k, apparentMax: 30 + k, rainMm: k === 0 ? 5 : 0 })) }));
  const h = historyCompare({ days }, arch);
  assert(h.forecast.meanTMax === 31 && h.forecast.rainTotalMm === 14 && h.window.days === 7, JSON.stringify(h.forecast));
  assert(h.pastMeanTMax === 30 && h.diffTMaxC === 1 && h.yearsCompared === 5, `past mean ${h.pastMeanTMax}, diff ${h.diffTMaxC}`);
  assert(h.warmerThan === 3 && h.wetterThan === 4, `warmer than ${h.warmerThan}, wetter than ${h.wetterThan}`);
  assert(/1 °C warmer than/.test(h.wording) && /Warmer than 3 of 5/.test(h.wording) && !/percentile/i.test(h.wording), h.wording);
  assert(historyCompare({ days }, []).yearsCompared === 0, "empty archive should compare 0 years");
});
check("shiftYear keeps the calendar date and handles 29 February", () => {
  assert(shiftYear("2026-11-16", -3) === "2023-11-16" && shiftYear("2028-02-29", -1) === "2027-02-28" && shiftYear("2028-02-29", -4) === "2024-02-29", "wrong shifted date");
});

console.log("Saved real sample (data/next/india_warning_sample.json)");
const sample = JSON.parse(readFileSync(join(__dirname, "..", "data", "next", "india_warning_sample.json"), "utf8"));
console.log(`  captured ${sample.capturedAt} from ${new URL(sample.forecast.url).host}`);
check("forecast sample parses: 3 locations, 16 days, numeric values", () => {
  const f = parseForecastResponse(sample.forecast.response, 3);
  assert(f.length === 3 && f.every((d) => d.length === 16), "wrong shape");
  for (const d of f.flat()) {
    assert(/^\d{4}-\d{2}-\d{2}$/.test(d.date), `bad date ${d.date}`);
    assert(typeof d.apparentMax === "number" && d.apparentMax > -10 && d.apparentMax < 60, `implausible feels-like ${d.apparentMax}`);
    assert(typeof d.rainMm === "number" && d.rainMm >= 0, `bad rain ${d.rainMm}`);
  }
  assert(f[0][0].apparentMax === sample.forecast.response[0].daily.apparent_temperature_max[0], "value not carried through");
});
check("elevation and archive samples parse", () => {
  const e = parseElevationResponse(sample.elevation.response, 3);
  assert(e.length === 3 && e.every((v) => typeof v === "number"), "elevation shape");
  const a = parseArchiveResponse(sample.archive.response);
  assert(a.length === 7 && a.every((d) => typeof d.tMax === "number"), "archive shape");
});
check("parsers reject wrong counts, error bodies and missing series", () => {
  const throws = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };
  assert(throws(() => parseForecastResponse(sample.forecast.response, 4)), "wrong location count accepted");
  assert(throws(() => parseForecastResponse({ error: true, reason: "Too many requests" })), "error body accepted");
  assert(throws(() => parseForecastResponse([{ daily: { time: ["2026-11-16"] } }])), "missing series accepted");
  assert(throws(() => parseElevationResponse({ elevation: [1] }, 2)) && throws(() => parseElevationResponse({})), "bad elevation accepted");
  assert(throws(() => parseArchiveResponse({ daily: {} })), "bad archive accepted");
  assert(parseForecastResponse(sample.forecast.response[0]).length === 1, "single-location object not handled");
});
check("route-level assembly on the sample: cells, bands, ranks and history", () => {
  const f = parseForecastResponse(sample.forecast.response, 3);
  const g = buildGrid({ south: 12.9, north: 13.0, west: 77.5, east: 77.6 }, 2, 2);
  assert(g.samples.length >= 3, "test grid too small");
  const by = Object.fromEntries(g.samples.map((s, i) => [s.id, f[i % 3]]));
  const elev = g.cells.map((_, i) => 700 + i);
  const base = buildWarningCells(g, by, elev, "forecast"), hot = buildWarningCells(g, by, elev, "hotter"), wet = buildWarningCells(g, by, elev, "wetter");
  for (const c of base.cells as WarningCell[]) {
    assert(c.days.length === 16 && c.heat.peakValue === Math.max(...c.days.map((d) => d.apparentMax!)), `heat peak wrong in ${c.id}`);
    assert(c.rain.peak24hMm === Math.max(...c.days.map((d) => d.rainMm!)), `rain peak wrong in ${c.id}`);
    assert(c.bounds.north > c.bounds.south && typeof c.rank === "number", `cell ${c.id} incomplete`);
  }
  base.cells.forEach((c, i) => {
    assert(near(hot.cells[i].heat.peakValue! - c.heat.peakValue!, 2, 1e-6) && hot.cells[i].rain.peak24hMm === c.rain.peak24hMm, "hotter scenario wrong on sample");
    assert(near(wet.cells[i].rain.peak24hMm, Math.round(c.rain.peak24hMm * 1.5 * 10) / 10, 0.11) && wet.cells[i].heat.peakValue === c.heat.peakValue, "wetter scenario wrong on sample");
    assert(hot.cells[i].heat.level >= c.heat.level && wet.cells[i].rain.level >= c.rain.level, "scenario lowered a band");
  });
  const h = historyCompare({ days: f[0] }, [{ year: 2025, days: parseArchiveResponse(sample.archive.response) }]);
  assert(h.yearsCompared === 1 && typeof h.diffTMaxC === "number" && h.window.days === 7, "history on sample failed");
});

console.log("Saved terrain heights (data/next/india_warning_elevation.json)");
const saved = JSON.parse(readFileSync(join(__dirname, "..", "data", "next", "india_warning_elevation.json"), "utf8"));
for (const city of INDIA_CITIES) {
  check(`${city.name}: one saved height per grid cell, plausible values`, () => {
    const g = buildGrid(city.bounds), e = saved.cities?.[city.slug];
    assert(e, "not fetched yet: run npx tsx scripts/fetch-next-india-elevation.ts");
    assert(e.rows === g.rows && e.cols === g.cols && e.elevations.length === g.cells.length, `saved for ${e.rows}x${e.cols}, grid is ${g.rows}x${g.cols}`);
    assert(e.elevations.every((v: unknown) => typeof v === "number" && v >= -50 && v < 3000), "implausible height");
    assert(/^\d{4}-\d{2}-\d{2}T/.test(e.capturedAt), "no capture time");
  });
}

async function routeChecks() {
  const { GET } = await import("../app/api/next/india-warning/route");
  const call = (qs: string) => GET(new NextRequest(`http://localhost/api/next/india-warning?${qs}`));
  console.log("Route input checks (no network)");
  const original = globalThis.fetch; let calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error("no network in this block"); }) as typeof fetch;
  try {
    const codes = [await call("city=atlantis"), await call("city=bengaluru&scenario=apocalypse"), await call("city=bengaluru&history=1"), await call("city=bengaluru&cell=r999c999&history=1")].map((r) => r.status);
    check("unknown city, bad scenario, history without a cell and unknown cell are HTTP 400 without calling upstream", () => assert(codes.join() === "400,400,400,400" && calls === 0, `statuses ${codes.join()}, upstream calls ${calls}`));
    const r = await call("city=bengaluru"); const body = await r.json();
    check("upstream failure is HTTP 502 with the reason and no cells", () => assert(r.status === 502 && /unavailable/i.test(body.error) && /api\.open-meteo\.com/.test(body.error) && body.cells === undefined, `${r.status} ${JSON.stringify(body).slice(0, 200)}`));
  } finally { globalThis.fetch = original; }

  console.log("LIVE smoke test (Open-Meteo through the route; needs the network)");
  const skip = (why: string) => { skipped++; console.log(`  SKIPPED  LIVE ${why}`); };
  try {
    await fetch("https://api.open-meteo.com/v1/elevation?latitude=12.97&longitude=77.59", { signal: AbortSignal.timeout(8000) });
  } catch (e) { skip(`network unavailable (${e instanceof Error ? e.message : e})`); return; }
  const res = await call("city=bengaluru&scenario=forecast");
  const live = await res.json();
  if (res.status === 502 && /HTTP (429|5\d\d)|did not answer|could not be reached/.test(live.error ?? "")) { skip(`upstream not usable right now: ${live.error}`); return; }
  check("LIVE Bengaluru: 756 cells, 16 days, bands, ranks, thresholds and caveats present", () => {
    assert(res.status === 200, `HTTP ${res.status}: ${live.error}`);
    assert(live.city.id === "bengaluru" && live.cells.length === 756 && !live.stale, `cells ${live.cells?.length}`);
    const c = live.cells[0];
    assert(c.days.length === 16 && typeof c.elevationM === "number" && c.heat.band && c.rain.band && c.bounds.north > c.bounds.south, "cell shape");
    assert(live.cells.filter((x: WarningCell) => x.rank === 1).length === 1, "exactly one rank-1 cell expected");
    assert(live.caveats.includes(GRID_NOTE) && live.thresholds.heat.bands.length === 4 && /forecast model/.test(live.source.kind), "caveats or thresholds missing");
    const elevs = live.cells.map((x: WarningCell) => x.elevationM as number);
    assert(Math.min(...elevs) > 500 && Math.max(...elevs) < 1300, `Bengaluru elevations ${Math.min(...elevs)}–${Math.max(...elevs)} m look wrong`);
    console.log(`        generated ${live.generatedAt}; hottest cell ${live.cells.reduce((m: number, x: WarningCell) => Math.max(m, x.heat.peakValue ?? 0), 0)} °C feels-like; wettest day ${live.cells.reduce((m: number, x: WarningCell) => Math.max(m, x.rain.peak24hMm), 0)} mm; low-lying cut-off ${live.lowLyingCutoffM} m`);
  });
  const wet = await call("city=bengaluru&scenario=wetter"); const wetBody = await wet.json();
  check("LIVE wetter scenario is the forecast rain x1.5 (served from the 10-minute cache)", () => {
    assert(wet.status === 200 && wetBody.generatedAt === live.generatedAt, "second call was not served from cache");
    live.cells.slice(0, 50).forEach((c: WarningCell, i: number) => c.days.forEach((d, k) => assert(near(wetBody.cells[i].days[k].rainMm, Math.round((d.rainMm ?? 0) * 1.5 * 10) / 10, 0.051), `rain not x1.5 in ${c.id}`)));
  });
  const hist = await call(`city=bengaluru&cell=${live.cells[400].id}&history=1`); const hb = await hist.json();
  if (hist.status === 502) { skip(`archive not usable right now: ${hb.error}`); return; }
  check("LIVE history: same week in the previous 5 years from the archive", () => {
    assert(hist.status === 200 && hb.comparison.yearsCompared === 5, `HTTP ${hist.status}, years ${hb.comparison?.yearsCompared}`);
    assert(hb.comparison.years.every((y: { year: number; start: string }) => y.start.slice(5) === live.cells[0].days[0].date.slice(5)), "past weeks do not start on the same calendar date");
    console.log(`        ${hb.comparison.wording}`);
  });
}

routeChecks().catch((e) => { failed++; console.log(`  FAIL  route checks crashed: ${e instanceof Error ? e.stack : e}`); }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped (LIVE)` : ""}`);
  process.exit(failed ? 1 : 0);
});
