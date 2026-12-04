import { NextRequest, NextResponse } from "next/server";
import { indiaCityBySlug, INDIA_CITIES } from "@/lib/india/cities";
import {
  ARCHIVE_URL, CAVEATS, ELEVATION_URL, FORECAST_CHUNK, FORECAST_URL, HISTORY_WINDOW_DAYS, HISTORY_YEARS, SAMPLE_BLOCK, THRESHOLDS,
  archiveUrl, buildGrid, buildWarningCells, chunk, forecastUrl, historyCompare, isScenario, parseArchiveResponse, parseForecastResponse, shiftYear,
  type ArchiveDay, type DayForecast, type Grid, type WarningPayload,
} from "@/lib/next/india/warning";
import savedElevation from "@/data/next/india_warning_elevation.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// India early warning (HELIOS Next, behind the indiaWarning switch on the client).
//   GET ?city=<slug>&scenario=forecast|hotter|wetter   grid of cells with heat and heavy-rain exposure screening
//   GET ?city=<slug>&cell=<id>&history=1               one cell's forecast week against the same week in past years
// Data: Open-Meteo forecast, elevation and archive APIs (keyless). Forecast MODEL data, not stations, not an IMD warning.
// Forecast and archive are fetched live. Terrain heights are real Open-Meteo Elevation API values fetched once by
// scripts/fetch-next-india-elevation.ts and read from data/next/india_warning_elevation.json: that API counts every
// coordinate as a call (600 a minute) and one city grid is 680–1,500 cells, so it cannot be fetched per page load.
// No invented data: an upstream failure is HTTP 502 with the reason. If an older copy exists it is served only
// with stale:true and its age, never silently.

const TTL = 10 * 60 * 1000;
const STALE_MAX = 6 * 60 * 60 * 1000;
const TIMEOUT = 15000;

type Forecast = { at: number; daysBySample: Record<string, DayForecast[]> };
const forecastCache = new Map<string, Forecast>();
const forecastInFlight = new Map<string, Promise<Forecast>>();
type SavedElevation = { cities: Record<string, { rows: number; cols: number; capturedAt: string; elevations: (number | null)[] } | undefined> };
class NotReady extends Error {}
const historyCache = new Map<string, { at: number; years: { year: number; days: ArchiveDay[] }[] }>();
const gridCache = new Map<string, Grid>();

async function getJson(url: string) {
  let r: Response;
  try {
    r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT), headers: { "User-Agent": "HELIOS/2 (sustainability planning)" } });
  } catch (e) {
    const host = new URL(url).host;
    const why = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? `did not answer within ${TIMEOUT / 1000} s` : `could not be reached (${e instanceof Error ? e.message : "network error"})`;
    throw new Error(`${host} ${why}`);
  }
  if (!r.ok) {
    let reason = "";
    try { reason = String((await r.json())?.reason ?? ""); } catch {}
    throw new Error(`${new URL(url).host} returned HTTP ${r.status}${reason ? `: ${reason}` : ""}`);
  }
  return r.json();
}

/** Run tasks a few at a time so a large city does not open a dozen upstream connections at once. */
async function pooled<T>(tasks: (() => Promise<T>)[], width: number): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, tasks.length) }, async () => {
    while (next < tasks.length) { const i = next++; out[i] = await tasks[i](); }
  }));
  return out;
}

function gridFor(slug: string): Grid {
  let g = gridCache.get(slug);
  if (!g) { g = buildGrid(indiaCityBySlug(slug)!.bounds); gridCache.set(slug, g); }
  return g;
}

function once<T>(map: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  let p = map.get(key);
  if (!p) { p = make().finally(() => map.delete(key)); map.set(key, p); }
  return p;
}

/** Saved terrain heights for a city, only if they were fetched for exactly this grid. */
function savedHeights(slug: string, grid: Grid) {
  const e = (savedElevation as unknown as SavedElevation).cities?.[slug];
  if (!e || e.rows !== grid.rows || e.cols !== grid.cols || e.elevations.length !== grid.cells.length)
    throw new NotReady(`Terrain heights for this city's grid (${grid.cells.length} cells) have not been fetched yet. Run: npx tsx scripts/fetch-next-india-elevation.ts ${slug}`);
  return e;
}

const loadForecast = (slug: string, grid: Grid) => once(forecastInFlight, slug, async () => {
  const parts = chunk(grid.samples, FORECAST_CHUNK);
  const res = await pooled(parts.map((p) => async () => parseForecastResponse(await getJson(forecastUrl(p)), p.length)), 2);
  const daysBySample: Record<string, DayForecast[]> = {};
  res.flat().forEach((days, i) => { daysBySample[grid.samples[i].id] = days; });
  const f = { at: Date.now(), daysBySample };
  forecastCache.set(slug, f);
  return f;
});

/** Fresh (<10 min) cache, else refetch; if the refetch fails and a copy under 6 h old exists, return it marked stale. */
async function cityData(slug: string) {
  const grid = gridFor(slug);
  const heights = savedHeights(slug, grid); // checked first so a missing file costs no upstream calls
  const cached = forecastCache.get(slug);
  let forecast: Forecast, staleReason: string | undefined;
  if (cached && Date.now() - cached.at < TTL) forecast = cached;
  else {
    try { forecast = await loadForecast(slug, grid); }
    catch (e) {
      if (!cached || Date.now() - cached.at > STALE_MAX) throw e;
      forecast = cached; staleReason = e instanceof Error ? e.message : "upstream error";
    }
  }
  return { grid, forecast, elevations: heights.elevations, elevationCapturedAt: heights.capturedAt, staleReason };
}

const bad = (status: number, error: string, extra: Record<string, unknown> = {}) => NextResponse.json({ error, ...extra }, { status });

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const slug = q.get("city") ?? "";
  const city = indiaCityBySlug(slug);
  if (!city) return bad(400, `Unknown city. Use one of: ${INDIA_CITIES.map((c) => c.slug).join(", ")}.`);
  const scenario = q.get("scenario") ?? "forecast";
  if (!isScenario(scenario)) return bad(400, "scenario must be forecast, hotter or wetter.");
  const cellId = q.get("cell");
  const wantHistory = q.get("history") === "1";
  if (wantHistory && !cellId) return bad(400, "history=1 needs cell=<id>.");
  if (cellId && !gridFor(slug).cells.some((c) => c.id === cellId)) return bad(400, `Unknown cell "${cellId}" for ${city.name}.`);

  let data: Awaited<ReturnType<typeof cityData>>;
  try { data = await cityData(slug); }
  catch (e) {
    if (e instanceof NotReady) return bad(503, e.message);
    return bad(502, `Forecast data is unavailable: ${e instanceof Error ? e.message : "upstream error"}. Nothing is shown rather than made-up values.`, { upstream: "Open-Meteo" });
  }
  const { grid, forecast, elevations, staleReason } = data;
  const ageMinutes = Math.round((Date.now() - forecast.at) / 60000);
  const stale = staleReason ? { stale: true as const, ageMinutes, staleReason } : {};

  if (wantHistory && cellId) {
    const cell = grid.cells.find((c) => c.id === cellId)!;
    const sample = grid.samples.find((s) => s.id === cell.sampleId)!;
    const days = forecast.daysBySample[sample.id]; // unadjusted forecast: history is compared with the model as received
    const week = days.slice(0, HISTORY_WINDOW_DAYS);
    const start = week[0].date, end = week[week.length - 1].date;
    const key = `${slug}:${sample.id}:${start}`;
    let hist = historyCache.get(key);
    if (!hist || Date.now() - hist.at > STALE_MAX) {
      try {
        const years = await pooled(Array.from({ length: HISTORY_YEARS }, (_, i) => async () => {
          const s = shiftYear(start, -(i + 1)), e = shiftYear(end, -(i + 1));
          return { year: Number(s.slice(0, 4)), days: parseArchiveResponse(await getJson(archiveUrl(sample, s, e))) };
        }), 3);
        hist = { at: Date.now(), years };
        historyCache.set(key, hist);
      } catch (e) {
        return bad(502, `Past-years data is unavailable: ${e instanceof Error ? e.message : "upstream error"}.`, { upstream: "Open-Meteo archive" });
      }
    }
    return NextResponse.json({
      city: { id: city.slug, name: city.name }, cell: { id: cell.id, lat: cell.lat, lng: cell.lng, sampleId: sample.id, sampleLat: sample.lat, sampleLng: sample.lng },
      generatedAt: new Date(forecast.at).toISOString(), ...stale,
      source: { name: "Open-Meteo Historical Weather API (reanalysis)", url: ARCHIVE_URL, note: "Past years come from a reanalysis model with a coarser grid than the forecast model, so differences under about 1 °C are not meaningful. Not station records." },
      comparison: historyCompare({ days }, hist.years),
    });
  }

  const { cells, lowLyingCutoffM } = buildWarningCells(grid, forecast.daysBySample, elevations, scenario);
  const payload: WarningPayload = {
    city: { id: city.slug, name: city.name, bounds: city.bounds },
    scenario, scenarioNote: THRESHOLDS.scenarios[scenario],
    generatedAt: new Date(forecast.at).toISOString(), ...stale,
    source: { name: "Open-Meteo Forecast API and Elevation API", kind: "forecast model", urls: [FORECAST_URL, ELEVATION_URL], note: `Weather-model output on a grid of roughly 8 km, 16 daily values, fetched live. Not station measurements. Not an official India Meteorological Department warning. Terrain heights were fetched from the Elevation API on ${data.elevationCapturedAt.slice(0, 10)} and saved.` },
    grid: { rows: grid.rows, cols: grid.cols, cellKm: grid.cellKm, sampleBlock: SAMPLE_BLOCK, samplePoints: grid.samples.length },
    lowLyingCutoffM, cells, thresholds: THRESHOLDS, caveats: CAVEATS,
  };
  return NextResponse.json(payload);
}
