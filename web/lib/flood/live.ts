// Live flood conditions for a place, from public feeds, each read on its own.
//
//   river     water level at a telemetry gauge against its bank level   ThaiWater (Thailand)
//   rain      hourly rain forecast for the next 48 hours                Open-Meteo (model data, not stations)
//   alerts    official alerts in force near the place                   NDMA SACHET (India)
//   events    declared flood events for the country in the last 60 days GDACS
//
// A feed that fails is reported as unavailable with the reason; nothing is filled in. Readers are
// pure functions over the feed's JSON so they can be tested on saved responses.

export interface LivePlace {
  id: string;
  name: string;
  country: "Thailand" | "India";
  lat: number;
  lng: number;
  /** [west, south, east, north] used to pick alerts near the place. */
  bbox: [number, number, number, number];
  timezone: string;
  /** ThaiWater telemetry gauge, where there is one. */
  gauge?: { stationId: number; name: string };
  /** Words that mark an alert's area as covering this place. */
  areaWords?: string[];
}

export const LIVE_PLACES: LivePlace[] = [
  { id: "hat_yai", name: "Hat Yai", country: "Thailand", lat: 7.0086, lng: 100.4747, bbox: [100.35, 6.915, 100.56, 7.2], timezone: "Asia/Bangkok", gauge: { stationId: 2591, name: "X.44 U-Tapao canal, Hat Yai" } },
  { id: "periyar", name: "Lower Periyar (Aluva, Kochi)", country: "India", lat: 10.108, lng: 76.357, bbox: [76.2, 10.02, 76.5, 10.25], timezone: "Asia/Kolkata", areaWords: ["ernakulam", "kerala", "aluva", "kochi", "thrissur", "idukki"] },
];

export const livePlace = (id: string) => LIVE_PLACES.find((p) => p.id === id) ?? null;

export interface RiverReading {
  station: string;
  at: string;
  levelM: number;
  bankM: number | null;
  /** Level minus bank level; positive means over the bank. */
  overBankM: number | null;
  /** Change over the last three hours of readings, metres. */
  change3hM: number | null;
  state: "over bank" | "near bank" | "below bank" | "no bank level";
}

/** Reads a ThaiWater `waterlevel_graph` response: the latest reading that has a value. */
export function readThaiWater(body: any, station: string): RiverReading | null {
  const rows: { datetime: string; value: number | null }[] = Array.isArray(body?.data?.graph_data) ? body.data.graph_data : [];
  const valid = rows.filter((r) => typeof r?.value === "number" && Number.isFinite(r.value) && typeof r.datetime === "string");
  if (!valid.length) return null;
  const last = valid[valid.length - 1];
  const t = (s: string) => Date.parse(`${s.replace(" ", "T")}:00+07:00`);
  const before = [...valid].reverse().find((r) => t(last.datetime) - t(r.datetime) >= 3 * 3_600_000 - 60_000);
  const bank = typeof body?.data?.min_bank === "number" ? body.data.min_bank : null;
  const over = bank == null ? null : Math.round((last.value! - bank) * 100) / 100;
  return {
    station,
    at: new Date(t(last.datetime)).toISOString(),
    levelM: last.value!,
    bankM: bank,
    overBankM: over,
    change3hM: before ? Math.round((last.value! - before.value!) * 100) / 100 : null,
    state: over == null ? "no bank level" : over > 0 ? "over bank" : over > -0.5 ? "near bank" : "below bank",
  };
}

/** Totals run from local midnight today: the first 24 hours are today, the 48 are today and tomorrow. */
export interface RainOutlook {
  next24hMm: number;
  next48hMm: number;
  peakHourMm: number;
  peakAt: string | null;
  hours: number;
}

/** Reads an Open-Meteo hourly precipitation forecast. */
export function readOpenMeteoRain(body: any): RainOutlook | null {
  const time: string[] = body?.hourly?.time;
  const rain: (number | null)[] = body?.hourly?.precipitation;
  if (!Array.isArray(time) || !Array.isArray(rain) || !time.length || time.length !== rain.length) return null;
  const v = rain.map((x) => (typeof x === "number" && x >= 0 ? x : 0));
  const sum = (n: number) => Math.round(v.slice(0, n).reduce((a, b) => a + b, 0) * 10) / 10;
  const peak = Math.max(...v.slice(0, 48));
  return { next24hMm: sum(24), next48hMm: sum(48), peakHourMm: Math.round(peak * 10) / 10, peakAt: peak > 0 ? time[v.indexOf(peak)] : null, hours: Math.min(time.length, 48) };
}

export interface OfficialAlert {
  id: string;
  type: string;
  severity: string;
  area: string;
  message: string;
  from: string;
  to: string;
  waterRelated: boolean;
}

const WATER = /flood|rain|cyclone|storm|thunder|water level|inundat|landslide|dam|surge/i;

/** Reads NDMA SACHET alerts and keeps those whose area names the place or whose centre is inside its box. */
export function readSachet(body: any, place: LivePlace): OfficialAlert[] {
  if (!Array.isArray(body)) return [];
  const [w, s, e, n] = place.bbox;
  const words = place.areaWords ?? [];
  const out: OfficialAlert[] = [];
  for (const a of body) {
    const area = String(a?.area_description ?? "");
    const [lng, lat] = String(a?.centroid ?? "").split(",").map(Number);
    const inside = Number.isFinite(lng) && Number.isFinite(lat) && lng >= w && lng <= e && lat >= s && lat <= n;
    const named = words.some((x) => area.toLowerCase().includes(x));
    if (!inside && !named) continue;
    const type = String(a?.disaster_type ?? "").slice(0, 60);
    const message = String(a?.warning_message ?? "").replace(/\s+/g, " ").slice(0, 400);
    out.push({ id: String(a?.identifier ?? ""), type, severity: String(a?.severity ?? "").slice(0, 30), area: area.slice(0, 200), message, from: String(a?.effective_start_time ?? ""), to: String(a?.effective_end_time ?? ""), waterRelated: WATER.test(`${type} ${message}`) });
  }
  return out.sort((a, b) => Number(b.waterRelated) - Number(a.waterRelated)).slice(0, 20);
}

export interface DeclaredEvent {
  id: number;
  name: string;
  level: string;
  from: string;
  to: string;
  report: string | null;
}

/** Reads a GDACS flood event list. */
export function readGdacs(body: any): DeclaredEvent[] {
  const feats: any[] = Array.isArray(body?.features) ? body.features : [];
  return feats
    .map((f) => f?.properties)
    .filter((p) => p && p.eventtype === "FL" && Number.isFinite(p.eventid))
    .map((p) => ({ id: p.eventid as number, name: String(p.name ?? "").slice(0, 120), level: String(p.alertlevel ?? "").slice(0, 12), from: String(p.fromdate ?? ""), to: String(p.todate ?? ""), report: typeof p.url?.report === "string" && p.url.report.startsWith("https://www.gdacs.org/") ? p.url.report : null }))
    .sort((a, b) => b.from.localeCompare(a.from));
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The feed URLs for a place at a given time. */
export function liveUrls(place: LivePlace, now = Date.now()) {
  return {
    river: place.gauge ? `https://api-v3.thaiwater.net/api/v1/thaiwater30/public/waterlevel_graph?station_type=tele_waterlevel&station_id=${place.gauge.stationId}&start_date=${day(now - 2 * 86_400_000)}&end_date=${day(now + 86_400_000)}` : null,
    rain: `https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lng}&hourly=precipitation&forecast_days=2&timezone=${encodeURIComponent(place.timezone)}`,
    alerts: place.country === "India" ? "https://sachet.ndma.gov.in/cap_public_website/FetchAllAlertDetails" : null,
    events: `https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=FL&country=${place.country}&fromDate=${day(now - 60 * 86_400_000)}&toDate=${day(now)}&alertlevel=Green;Orange;Red`,
  };
}

export type Feed<T> = { ok: true; value: T; source: string } | { ok: false; reason: string; source: string };

export interface LiveFlood {
  place: { id: string; name: string; country: string };
  fetchedAt: string;
  river: Feed<RiverReading>;
  rain: Feed<RainOutlook>;
  alerts: Feed<OfficialAlert[]>;
  events: Feed<DeclaredEvent[]>;
}

async function getJson(url: string, fetchImpl: typeof fetch): Promise<any> {
  const res = await fetchImpl(url, { cache: "no-store", signal: AbortSignal.timeout(12_000), headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const why = (e: unknown) => (e instanceof Error ? (e.name === "TimeoutError" ? "no answer within 12 seconds" : e.message.slice(0, 120)) : "request failed");

export async function liveFlood(place: LivePlace, o: { fetchImpl?: typeof fetch; now?: number } = {}): Promise<LiveFlood> {
  const f = o.fetchImpl ?? fetch;
  const now = o.now ?? Date.now();
  const u = liveUrls(place, now);
  const feed = async <T>(url: string | null, source: string, read: (body: any) => T | null): Promise<Feed<T>> => {
    if (!url) return { ok: false, reason: "not offered for this country", source };
    try {
      const value = read(await getJson(url, f));
      return value == null ? { ok: false, reason: "the feed held no usable reading", source } : { ok: true, value, source };
    } catch (e) {
      return { ok: false, reason: why(e), source };
    }
  };
  const [river, rain, alerts, events] = await Promise.all([
    feed(u.river, "ThaiWater (Hydro-Informatics Institute) telemetry", (b) => readThaiWater(b, place.gauge!.name)),
    feed(u.rain, "Open-Meteo forecast (model data, not a station)", readOpenMeteoRain),
    feed(u.alerts, "NDMA SACHET common alerting feed", (b) => (Array.isArray(b) ? readSachet(b, place) : null)),
    feed(u.events, "GDACS flood events", (b) => (Array.isArray(b?.features) ? readGdacs(b) : null)),
  ]);
  return { place: { id: place.id, name: place.name, country: place.country }, fetchedAt: new Date(now).toISOString(), river, rain, alerts, events };
}
