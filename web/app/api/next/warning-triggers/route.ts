import { NextRequest, NextResponse } from "next/server";
import { indiaCityBySlug, INDIA_CITIES } from "@/lib/india/cities";
import { ARCHIVE_URL, archiveUrl, buildGrid, parseArchiveResponse, type Grid } from "@/lib/next/india/warning";
import { REPLAY_YEARS, packArchive, replayPeriod, type PackedArchive } from "@/lib/next/warningTriggers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Warning rule design (HELIOS Next, behind the warningTriggers switch on the client).
//   GET ?city=<slug>&sample=<id>    daily record for one forecast sample point of the early-warning grid
//   GET ?city=<slug>&cell=<id>      the same, for the sample point that cell belongs to
// Data: Open-Meteo Historical Weather API (reanalysis), the same archive the early-warning history
// comparison reads, asked for REPLAY_YEARS years of daily values instead of one week a year.
// The rule replay itself runs in the browser (lib/next/warningTriggers.ts) so moving a threshold needs no request.
// No invented data: an upstream failure is HTTP 502 with the reason and no record.

const TTL = 24 * 60 * 60 * 1000; // past days do not change; one fetch a day per sample point
const TIMEOUT = 20000;

interface RecordPayload {
  city: { id: string; name: string };
  sample: { id: string; lat: number; lng: number };
  /** Where the archive's own grid put the request, when it says so. */
  gridPoint: { lat: number; lng: number } | null;
  period: { start: string; end: string; years: number };
  source: { name: string; kind: string; url: string; note: string };
  fetchedAt: string;
  days: PackedArchive;
}

const cache = new Map<string, { at: number; payload: RecordPayload }>();
const inFlight = new Map<string, Promise<RecordPayload>>();
const gridCache = new Map<string, Grid>();

function gridFor(slug: string): Grid {
  let g = gridCache.get(slug);
  if (!g) { g = buildGrid(indiaCityBySlug(slug)!.bounds); gridCache.set(slug, g); }
  return g;
}

async function getJson(url: string) {
  const host = new URL(url).host;
  let r: Response;
  try {
    r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT), headers: { "User-Agent": "HELIOS/2 (sustainability planning)" } });
  } catch (e) {
    const why = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? `did not answer within ${TIMEOUT / 1000} s` : `could not be reached (${e instanceof Error ? e.message : "network error"})`;
    throw new Error(`${host} ${why}`);
  }
  if (!r.ok) {
    let reason = "";
    try { reason = String((await r.json())?.reason ?? ""); } catch {}
    throw new Error(`${host} returned HTTP ${r.status}${reason ? `: ${reason}` : ""}`);
  }
  return r.json();
}

const bad = (status: number, error: string, extra: Record<string, unknown> = {}) => NextResponse.json({ error, ...extra }, { status });
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const slug = q.get("city") ?? "";
  const city = indiaCityBySlug(slug);
  if (!city) return bad(400, `Unknown city. Use one of: ${INDIA_CITIES.map((c) => c.slug).join(", ")}.`);
  const grid = gridFor(slug);
  const cellId = q.get("cell"), sampleParam = q.get("sample");
  if (!cellId && !sampleParam) return bad(400, "Give sample=<id> or cell=<id>.");
  const cell = cellId ? grid.cells.find((c) => c.id === cellId) : null;
  if (cellId && !cell) return bad(400, `Unknown cell "${cellId}" for ${city.name}.`);
  const sampleId = cell ? cell.sampleId : sampleParam;
  const sample = grid.samples.find((s) => s.id === sampleId);
  if (!sample) return bad(400, `Unknown sample point "${sampleId}" for ${city.name}.`);

  const period = replayPeriod(new Date().toISOString().slice(0, 10));
  const key = `${slug}:${sample.id}:${period.end}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return NextResponse.json(hit.payload);

  let pending = inFlight.get(key);
  if (!pending) {
    pending = (async () => {
      const json = await getJson(archiveUrl(sample, period.start, period.end));
      const days = parseArchiveResponse(json);
      if (!days.length) throw new Error("the archive returned no days for this period");
      const lat = num((json as any)?.latitude), lng = num((json as any)?.longitude);
      const payload: RecordPayload = {
        city: { id: city.slug, name: city.name },
        sample: { id: sample.id, lat: sample.lat, lng: sample.lng },
        gridPoint: lat != null && lng != null ? { lat, lng } : null,
        period: { ...period, years: REPLAY_YEARS },
        source: {
          name: "Open-Meteo Historical Weather API (reanalysis)", kind: "reanalysis model", url: ARCHIVE_URL,
          note: "Daily values from a weather model re-run with past observations, at the archive grid point nearest the sample point. Not station records, not past forecasts and not a record of disasters or damage.",
        },
        fetchedAt: new Date().toISOString(),
        days: packArchive(days),
      };
      cache.set(key, { at: Date.now(), payload });
      return payload;
    })().finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }
  try { return NextResponse.json(await pending); }
  catch (e) {
    return bad(502, `The past daily record is unavailable: ${e instanceof Error ? e.message : "upstream error"}. Nothing is shown rather than made-up values.`, { upstream: "Open-Meteo archive" });
  }
}
