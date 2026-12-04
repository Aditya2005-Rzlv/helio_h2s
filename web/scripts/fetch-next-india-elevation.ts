// HELIOS Next — fetch terrain heights for the India early-warning grid ONCE and save them.
//   npx tsx scripts/fetch-next-india-elevation.ts            (all cities still missing)
//   npx tsx scripts/fetch-next-india-elevation.ts pune       (one city, refetched)
// Why a saved file: Open-Meteo's keyless elevation API counts every coordinate as one call
// (600 a minute, 5,000 an hour, 10,000 a day; measured 16 Nov 2026: the 7th batch of 100 in one
// minute was refused). One city grid is 680–1,500 cells, so it cannot be fetched on a page load.
// Terrain does not change, so the heights are fetched slowly here and read from
// data/next/india_warning_elevation.json by the route. Values are stored exactly as returned.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INDIA_CITIES } from "../lib/india/cities";
import { ELEVATION_CHUNK, ELEVATION_URL, buildGrid, chunk, elevationUrl, parseElevationResponse } from "../lib/next/india/warning";

const FILE = join(__dirname, "..", "data", "next", "india_warning_elevation.json");
const GAP_MS = 13000; // one batch of 100 every 13 s, about 460 coordinates a minute
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function batch(url: string): Promise<unknown> {
  for (let attempt = 0; attempt < 12; attempt++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { "User-Agent": "HELIOS/2 (sustainability planning)" } }).catch((e) => e as Error);
    if (r instanceof Error) { console.log(`    network error (${r.message}); retrying in 30 s`); await sleep(30000); continue; }
    if (r.ok) return r.json();
    const reason = String((await r.json().catch(() => ({})))?.reason ?? "");
    if (r.status === 429 && /daily/i.test(reason)) throw new Error(`Daily limit reached: ${reason}`);
    const wait = r.status === 429 && /hour/i.test(reason) ? 10 * 60000 : 65000;
    console.log(`    HTTP ${r.status} ${reason}; waiting ${Math.round(wait / 1000)} s`);
    await sleep(wait);
  }
  throw new Error("Gave up after 12 attempts.");
}

(async () => {
  const only = process.argv[2];
  const file = JSON.parse(readFileSync(FILE, "utf8"));
  file.source = ELEVATION_URL;
  file.note = "Open-Meteo Elevation API (Copernicus DEM GLO-90, 90 m), one value at each grid-cell centre in buildGrid() order (row 0 = south, col 0 = west). Stored exactly as returned. Regenerate with scripts/fetch-next-india-elevation.ts if city bounds or the cell size change.";
  file.cities ??= {};
  for (const city of INDIA_CITIES) {
    if (only && city.slug !== only) continue;
    const g = buildGrid(city.bounds);
    const have = file.cities[city.slug];
    if (!only && have && have.rows === g.rows && have.cols === g.cols && have.elevations?.length === g.cells.length) { console.log(`${city.slug}: already saved (${have.capturedAt})`); continue; }
    console.log(`${city.slug}: ${g.cells.length} cells`);
    const out: (number | null)[] = [];
    const parts = chunk(g.cells, ELEVATION_CHUNK);
    for (let i = 0; i < parts.length; i++) {
      out.push(...parseElevationResponse(await batch(elevationUrl(parts[i])), parts[i].length));
      console.log(`    ${out.length}/${g.cells.length}`);
      await sleep(GAP_MS);
    }
    file.cities[city.slug] = { rows: g.rows, cols: g.cols, bounds: city.bounds, capturedAt: new Date().toISOString(), elevations: out };
    writeFileSync(FILE, JSON.stringify(file) + "\n");
    console.log(`${city.slug}: saved`);
  }
  console.log("done");
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
