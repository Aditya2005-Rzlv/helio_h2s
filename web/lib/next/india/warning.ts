// HELIOS Next — India early warning (pure functions, no network, no React).
//
// What this is: a SCREENING layer over forecast MODEL data (Open-Meteo), on a regular grid of
// cells. It is not an official IMD warning, not station measurements and not a flood model.
// There are no verified ward boundaries in this repo, so nothing here is called a ward.
//
// Spatial honesty: the weather model behind Open-Meteo's forecast has a grid of roughly 8 km
// over India (two requests ~5 km apart snapped to the same model point when this was built,
// 16 Nov 2026). So the forecast is sampled once per block of SAMPLE_BLOCK x SAMPLE_BLOCK cells
// and every cell in the block shares those values. Elevation (90 m terrain model) is per cell.

export interface Bounds { north: number; south: number; east: number; west: number }
export type Scenario = "forecast" | "hotter" | "wetter";
export type Mode = "heat" | "rain" | "combined";

export const SCENARIOS: Scenario[] = ["forecast", "hotter", "wetter"];
export const isScenario = (s: unknown): s is Scenario => typeof s === "string" && (SCENARIOS as string[]).includes(s);

export const CELL_TARGET_KM = 2;
/** Forecast is sampled once per SAMPLE_BLOCK x SAMPLE_BLOCK cells (about 8 km). */
export const SAMPLE_BLOCK = 4;
export const HOTTER_DELTA_C = 2;
export const WETTER_FACTOR = 1.5;
export const HISTORY_YEARS = 5;
export const HISTORY_WINDOW_DAYS = 7;

// ── Screening thresholds ─────────────────────────────────────────────────────────────────────
// HEAT: HELIOS screening bands on the forecast daily maximum FEELS-LIKE (apparent) temperature.
// These are NOT IMD heat-wave criteria. IMD defines a heat wave on STATION maximum AIR
// temperature (plains: at least 40 °C with a departure from normal of 4.5–6.4 °C, or an actual
// maximum of 45 °C or more; severe at 47 °C or more), met at two stations for two days
// (IMD, mausam.imd.gov.in/pdfs/heatcolduser/Definition.pdf, checked 16 Nov 2026). We have no
// station normals and use a model feels-like value, so we only borrow the round 40/45 °C steps.
export const HEAT_BANDS = [
  { level: 0, band: "Low", minC: -Infinity },
  { level: 1, band: "Elevated", minC: 35 },
  { level: 2, band: "High", minC: 40 },
  { level: 3, band: "Extreme", minC: 45 },
] as const;

// RAIN: band edges reuse IMD's 24-hour rainfall categories (moderate 15.6–64.4 mm, heavy
// 64.5–115.5 mm, very heavy 115.6–204.4 mm, extremely heavy 204.5 mm or more; Ministry of Earth
// Sciences reply to the Rajya Sabha, 27 Jul 2023, and IMD press releases, checked 16 Nov 2026).
// IMD applies them to rain-gauge readings; here they are applied to model grid values for a
// calendar day, so they are screening bands only. The 72-hour edges (2x the 24-hour edges) and
// the "low-lying lifts the band by one" rule are HELIOS choices, not IMD's.
export const RAIN_BANDS = [
  { level: 0, band: "Low", min24: 0 },
  { level: 1, band: "Moderate", min24: 15.6 },
  { level: 2, band: "Heavy", min24: 64.5 },
  { level: 3, band: "Very heavy", min24: 115.6 },
  { level: 4, band: "Extreme", min24: 204.5 },
] as const;
export const RAIN_72H_FACTOR = 2;
export const LOW_LYING_QUANTILE = 0.2;
export const MAX_LEVEL = 4;

export const THRESHOLDS = {
  heat: {
    basis: "HELIOS screening bands on forecast daily maximum feels-like temperature (not IMD heat-wave criteria, which use station air temperature and departure from normal).",
    reference: "https://mausam.imd.gov.in/pdfs/heatcolduser/Definition.pdf",
    bands: HEAT_BANDS.map((b) => ({ level: b.level, band: b.band, minC: Number.isFinite(b.minC) ? b.minC : null })),
  },
  rain: {
    basis: "Screening bands that reuse the edges of IMD's 24-hour rainfall categories, applied to model values for a calendar day (IMD applies them to rain gauges). 72-hour edges are twice the 24-hour edges (HELIOS choice).",
    reference: "https://www.moes.gov.in/sites/default/files/RS-in-25-27-07-2023.pdf",
    bands: RAIN_BANDS.map((b) => ({ level: b.level, band: b.band, min24hMm: b.min24, min72hMm: b.min24 * RAIN_72H_FACTOR })),
    lowLyingRule: "Cells at or below the 20th percentile of the city's cell elevations move up one band when the rain band is Moderate or higher (HELIOS choice).",
  },
  scenarios: {
    forecast: "Forecast model values as received.",
    hotter: `What-if: +${HOTTER_DELTA_C} °C added to every daily feels-like and air temperature maximum. Not a forecast.`,
    wetter: `What-if: every daily rain total multiplied by ${WETTER_FACTOR}. Not a forecast.`,
  },
};

export const GRID_NOTE = "Grid cells, not official wards. Forecast model data (Open-Meteo), not station measurements or an official IMD warning.";
export const CAVEATS: string[] = [
  GRID_NOTE,
  "Forecast values are sampled about every 8 km (the weather model's own grid), so neighbouring cells share the same forecast. Only elevation differs cell by cell.",
  "Heavy-rain exposure combines forecast rain totals with relatively low elevation. It is not a flood depth, drain capacity or inundation estimate.",
  "Elevation is one point at each cell centre from a 90 m terrain model. Cells at 0 m or below are treated as likely water and left out of the ranking (a rule of thumb, not a verified land mask).",
  "Forecast skill falls with lead time. Days beyond about one week are indicative only.",
  "Bands are screening thresholds chosen by HELIOS (see thresholds). For action, check India Meteorological Department bulletins and the local disaster management authority.",
];

// ── Grid ─────────────────────────────────────────────────────────────────────────────────────
export interface GridCell { id: string; row: number; col: number; lat: number; lng: number; bounds: Bounds; sampleId: string }
export interface SamplePoint { id: string; lat: number; lng: number }
export interface Grid { rows: number; cols: number; cellKm: { ns: number; ew: number }; cells: GridCell[]; samples: SamplePoint[] }

const KM_PER_DEG = 111.32;
const r5 = (v: number) => Math.round(v * 1e5) / 1e5;

/** Regular rows x cols grid that tiles the bounds exactly. Row 0 is the southern edge, col 0 the western. */
export function buildGrid(bounds: Bounds, targetKm = CELL_TARGET_KM, block = SAMPLE_BLOCK): Grid {
  const { north, south, east, west } = bounds;
  if (![north, south, east, west].every(Number.isFinite) || north <= south || east <= west) throw new Error("Invalid bounds for the warning grid.");
  if (!(targetKm > 0) || !(block >= 1)) throw new Error("Invalid grid cell size.");
  const midLat = (north + south) / 2;
  const nsKm = (north - south) * KM_PER_DEG;
  const ewKm = (east - west) * KM_PER_DEG * Math.cos((midLat * Math.PI) / 180);
  const rows = Math.max(1, Math.round(nsKm / targetKm));
  const cols = Math.max(1, Math.round(ewKm / targetKm));
  // Edges come from one shared array so adjacent cells meet exactly (no gaps, no overlaps).
  const latEdge = Array.from({ length: rows + 1 }, (_, i) => (i === rows ? north : south + ((north - south) * i) / rows));
  const lngEdge = Array.from({ length: cols + 1 }, (_, i) => (i === cols ? east : west + ((east - west) * i) / cols));
  const cells: GridCell[] = [];
  const samples = new Map<string, SamplePoint>();
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const sr = Math.floor(row / block), sc = Math.floor(col / block);
      const sampleId = `s${sr}_${sc}`;
      if (!samples.has(sampleId)) {
        const r0 = sr * block, r1 = Math.min(rows, r0 + block), c0 = sc * block, c1 = Math.min(cols, c0 + block);
        samples.set(sampleId, { id: sampleId, lat: r5((latEdge[r0] + latEdge[r1]) / 2), lng: r5((lngEdge[c0] + lngEdge[c1]) / 2) });
      }
      cells.push({
        id: `r${row}c${col}`, row, col, sampleId,
        lat: r5((latEdge[row] + latEdge[row + 1]) / 2), lng: r5((lngEdge[col] + lngEdge[col + 1]) / 2),
        bounds: { south: latEdge[row], north: latEdge[row + 1], west: lngEdge[col], east: lngEdge[col + 1] },
      });
    }
  }
  return { rows, cols, cellKm: { ns: nsKm / rows, ew: ewKm / cols }, cells, samples: Array.from(samples.values()) };
}

// ── Forecast days, scenarios ─────────────────────────────────────────────────────────────────
export interface DayForecast { date: string; tMax: number | null; apparentMax: number | null; rainMm: number | null; rainProb: number | null }

const r1 = (v: number) => Math.round(v * 10) / 10;

/** What-if adjustments. `forecast` returns the days unchanged. */
export function applyScenario(days: DayForecast[], scenario: Scenario): DayForecast[] {
  if (scenario === "hotter") return days.map((d) => ({ ...d, tMax: d.tMax == null ? null : r1(d.tMax + HOTTER_DELTA_C), apparentMax: d.apparentMax == null ? null : r1(d.apparentMax + HOTTER_DELTA_C) }));
  if (scenario === "wetter") return days.map((d) => ({ ...d, rainMm: d.rainMm == null ? null : r1(d.rainMm * WETTER_FACTOR) }));
  return days.map((d) => ({ ...d }));
}

// ── Heat ─────────────────────────────────────────────────────────────────────────────────────
export function heatLevel(apparentC: number | null): number {
  if (apparentC == null || !Number.isFinite(apparentC)) return 0;
  let level = 0;
  for (const b of HEAT_BANDS) if (apparentC >= b.minC) level = b.level;
  return level;
}
export const heatBandName = (level: number) => HEAT_BANDS[Math.max(0, Math.min(HEAT_BANDS.length - 1, level))].band;
/** 0–100, linear from 25 °C to 50 °C feels-like. Used only to order cells. */
export const heatScore = (apparentC: number | null) => (apparentC == null || !Number.isFinite(apparentC) ? 0 : Math.round(Math.max(0, Math.min(1, (apparentC - 25) / 25)) * 1000) / 10);

export interface HeatRisk { band: string; level: number; score: number; peakDate: string | null; peakValue: number | null }
/** Heat screening for one cell: the hottest forecast feels-like day decides the band. */
export function heatRisk(cell: { days: DayForecast[] }): HeatRisk {
  let peak: DayForecast | null = null;
  for (const d of cell.days) if (d.apparentMax != null && Number.isFinite(d.apparentMax) && (peak == null || d.apparentMax > (peak.apparentMax as number))) peak = d;
  const v = peak ? peak.apparentMax : null;
  const level = heatLevel(v);
  return { band: heatBandName(level), level, score: heatScore(v), peakDate: peak ? peak.date : null, peakValue: v };
}

// ── Heavy-rain exposure ──────────────────────────────────────────────────────────────────────
export const rainBandName = (level: number) => RAIN_BANDS[Math.max(0, Math.min(RAIN_BANDS.length - 1, level))].band;
/** Band from a calendar-day total and a 3-day total; low-lying cells move up one band from Moderate upward. */
export function rainLevel(mm24: number | null, mm72: number | null, lowLying: boolean): number {
  const a = mm24 != null && Number.isFinite(mm24) ? mm24 : 0, b = mm72 != null && Number.isFinite(mm72) ? mm72 : 0;
  let level = 0;
  for (const band of RAIN_BANDS) if (a >= band.min24 || b >= band.min24 * RAIN_72H_FACTOR) level = Math.max(level, band.level);
  if (lowLying && level >= 1) level = Math.min(MAX_LEVEL, level + 1);
  return level;
}
/** 0–100. Rain total relative to the Extreme edge, x1.25 for low-lying cells. Used only to order cells. */
export function rainScore(mm24: number | null, mm72: number | null, lowLying: boolean): number {
  const top = RAIN_BANDS[RAIN_BANDS.length - 1].min24;
  const base = Math.max((mm24 ?? 0) / top, (mm72 ?? 0) / (top * RAIN_72H_FACTOR));
  return Math.round(Math.max(0, Math.min(1, base * (lowLying ? 1.25 : 1))) * 1000) / 10;
}
/** Rain over the 3 calendar days ending on day i (fewer at the start of the series). */
export function rain72At(days: DayForecast[], i: number): number {
  let s = 0;
  for (let k = Math.max(0, i - 2); k <= i; k++) s += days[k]?.rainMm ?? 0;
  return r1(s);
}

export interface RainRisk { band: string; level: number; score: number; peak24hMm: number; peak72hMm: number; peakDate: string | null; lowLying: boolean }
/** Heavy-rain exposure for one cell: wettest forecast day and wettest 3 days, plus relative low elevation. Not a flood depth. */
export function floodRainRisk(cell: { days: DayForecast[]; lowLying?: boolean }): RainRisk {
  const lowLying = !!cell.lowLying;
  let peak24 = 0, peak72 = 0, peakDate: string | null = null;
  cell.days.forEach((d, i) => {
    const mm = d.rainMm ?? 0;
    if (mm > peak24) { peak24 = mm; peakDate = d.date; }
    peak72 = Math.max(peak72, rain72At(cell.days, i));
  });
  const level = rainLevel(peak24, peak72, lowLying);
  return { band: rainBandName(level), level, score: rainScore(peak24, peak72, lowLying), peak24hMm: r1(peak24), peak72hMm: r1(peak72), peakDate, lowLying };
}

// ── Combined score and ranking ───────────────────────────────────────────────────────────────
/** The higher of the two scores dominates; the other adds a little so a cell facing both ranks above one facing one. */
export const combinedScore = (heat: number, rain: number) => Math.round((Math.max(heat, rain) * 0.7 + Math.min(heat, rain) * 0.3) * 10) / 10;

export interface WarningCell {
  id: string; row: number; col: number; lat: number; lng: number; bounds: Bounds; sampleId: string;
  elevationM: number | null; lowLying: boolean; likelyWater: boolean;
  days: DayForecast[]; heat: HeatRisk; rain: RainRisk; combined: { score: number; level: number };
  /** 1 = act here first (combined). null for cells treated as likely water. */
  rank: number | null;
}

export const modeScore = (c: Pick<WarningCell, "heat" | "rain" | "combined">, mode: Mode) => (mode === "heat" ? c.heat.score : mode === "rain" ? c.rain.score : c.combined.score);
export const modeLevel = (c: Pick<WarningCell, "heat" | "rain" | "combined">, mode: Mode) => (mode === "heat" ? c.heat.level : mode === "rain" ? c.rain.level : c.combined.level);

/** Deterministic order: score, then the other scores, then lower elevation, then row/col. Likely-water cells are left out. */
export function rankCells<T extends Pick<WarningCell, "id" | "row" | "col" | "elevationM" | "likelyWater" | "heat" | "rain" | "combined">>(cells: T[], mode: Mode = "combined"): T[] {
  const elev = (c: T) => (c.elevationM == null ? Infinity : c.elevationM);
  return cells.filter((c) => !c.likelyWater).sort((a, b) =>
    modeScore(b, mode) - modeScore(a, mode) || b.combined.score - a.combined.score || b.heat.score - a.heat.score || b.rain.score - a.rain.score ||
    elev(a) - elev(b) || a.row - b.row || a.col - b.col || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Top n cells, at most one per forecast sample point (cells in one ~8 km block share a forecast, so listing five of them says nothing). */
export function topCells<T extends WarningCell>(cells: T[], mode: Mode, n = 5): T[] {
  const seen = new Set<string>(), out: T[] = [];
  for (const c of rankCells(cells, mode)) {
    if (seen.has(c.sampleId)) continue;
    seen.add(c.sampleId); out.push(c);
    if (out.length >= n) break;
  }
  return out;
}

/** Elevation at or below which a cell counts as low-lying: the 20th percentile of land-cell elevations. null if unknown. */
export function lowLyingCutoff(elevations: (number | null)[]): number | null {
  const land = elevations.filter((e): e is number => e != null && Number.isFinite(e) && e > 0).sort((a, b) => a - b);
  if (!land.length) return null;
  return land[Math.max(0, Math.ceil(land.length * LOW_LYING_QUANTILE) - 1)];
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-19" → "Thu 19 Nov" (calendar date as given, no time-zone shift). */
export function fmtDay(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MO[d.getUTCMonth()]}`;
}

/** Plain-language reason for a ranked cell. Only states what the numbers say. */
export function cellReason(c: WarningCell, mode: Mode): string {
  const parts: string[] = [];
  const heat = c.heat.peakValue == null ? "" : `Peaks at ${Math.round(c.heat.peakValue)} °C feels-like on ${fmtDay(c.heat.peakDate)} (heat band: ${c.heat.band})`;
  const rain = c.rain.peak24hMm > 0
    ? `${c.rain.peak24hMm} mm of rain in one day on ${fmtDay(c.rain.peakDate)}, ${c.rain.peak72hMm} mm over the wettest 3 days (heavy-rain exposure band: ${c.rain.band})`
    : "no rain in the forecast period";
  if (mode !== "rain" && heat) parts.push(heat);
  if (mode !== "heat") parts.push(mode === "combined" && heat ? rain : rain.charAt(0).toUpperCase() + rain.slice(1));
  if (c.lowLying && mode !== "heat") parts.push("low-lying (lowest fifth of the city's cell elevations)");
  return parts.join("; ") + ".";
}

// ── Parsing Open-Meteo responses ─────────────────────────────────────────────────────────────
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Open-Meteo forecast → one DayForecast[] per requested location (an object for one location, an array for several). */
export function parseForecastResponse(json: unknown, expected?: number): DayForecast[][] {
  const o = json as any;
  if (o && !Array.isArray(o) && o.error) throw new Error(`Open-Meteo forecast error: ${String(o.reason ?? "unknown reason")}`);
  const list: any[] = Array.isArray(o) ? o : [o];
  if (expected != null && list.length !== expected) throw new Error(`Open-Meteo forecast returned ${list.length} locations, expected ${expected}.`);
  return list.map((loc, i) => {
    const d = loc?.daily;
    if (!d || !Array.isArray(d.time) || !Array.isArray(d.apparent_temperature_max) || !Array.isArray(d.precipitation_sum)) throw new Error(`Open-Meteo forecast location ${i} has no daily feels-like temperature or rain series.`);
    const days: DayForecast[] = d.time.map((date: unknown, k: number) => ({
      date: String(date), tMax: num(d.temperature_2m_max?.[k]), apparentMax: num(d.apparent_temperature_max[k]), rainMm: num(d.precipitation_sum[k]), rainProb: num(d.precipitation_probability_max?.[k]),
    }));
    if (!days.length || !days.some((x) => x.apparentMax != null)) throw new Error(`Open-Meteo forecast location ${i} has no usable days.`);
    return days;
  });
}

export function parseElevationResponse(json: unknown, expected?: number): (number | null)[] {
  const o = json as any;
  if (o?.error) throw new Error(`Open-Meteo elevation error: ${String(o.reason ?? "unknown reason")}`);
  if (!Array.isArray(o?.elevation)) throw new Error("Open-Meteo elevation response has no elevation list.");
  if (expected != null && o.elevation.length !== expected) throw new Error(`Open-Meteo elevation returned ${o.elevation.length} values, expected ${expected}.`);
  return o.elevation.map(num);
}

export interface ArchiveDay { date: string; tMax: number | null; apparentMax: number | null; rainMm: number | null }
export function parseArchiveResponse(json: unknown): ArchiveDay[] {
  const o = json as any;
  if (o?.error) throw new Error(`Open-Meteo archive error: ${String(o.reason ?? "unknown reason")}`);
  const d = o?.daily;
  if (!d || !Array.isArray(d.time) || !Array.isArray(d.temperature_2m_max)) throw new Error("Open-Meteo archive response has no daily temperature series.");
  return d.time.map((date: unknown, k: number) => ({ date: String(date), tMax: num(d.temperature_2m_max[k]), apparentMax: num(d.apparent_temperature_max?.[k]), rainMm: num(d.precipitation_sum?.[k]) }));
}

// ── Assembling the response (pure, so the check script can run it on a saved sample) ─────────
export interface WarningPayload {
  city: { id: string; name: string; bounds: Bounds };
  scenario: Scenario; scenarioNote: string;
  generatedAt: string; source: { name: string; kind: string; urls: string[]; note: string };
  grid: { rows: number; cols: number; cellKm: { ns: number; ew: number }; sampleBlock: number; samplePoints: number };
  lowLyingCutoffM: number | null;
  cells: WarningCell[];
  thresholds: typeof THRESHOLDS;
  caveats: string[];
  stale?: boolean; ageMinutes?: number; staleReason?: string;
}

/** Build every cell from sample-point forecasts and per-cell elevations. `daysBySample` holds unadjusted forecast days. */
export function buildWarningCells(grid: Grid, daysBySample: Record<string, DayForecast[]>, elevations: (number | null)[], scenario: Scenario): { cells: WarningCell[]; lowLyingCutoffM: number | null } {
  if (elevations.length !== grid.cells.length) throw new Error(`Got ${elevations.length} elevations for ${grid.cells.length} cells.`);
  const cutoff = lowLyingCutoff(elevations);
  const adjusted: Record<string, { days: DayForecast[]; heat: HeatRisk }> = {};
  for (const s of grid.samples) {
    const raw = daysBySample[s.id];
    if (!raw) throw new Error(`No forecast for sample point ${s.id}.`);
    const days = applyScenario(raw, scenario);
    adjusted[s.id] = { days, heat: heatRisk({ days }) };
  }
  const cells: WarningCell[] = grid.cells.map((g, i) => {
    const elevationM = elevations[i];
    const likelyWater = elevationM != null && elevationM <= 0;
    const lowLying = !likelyWater && elevationM != null && cutoff != null && elevationM <= cutoff;
    const { days, heat } = adjusted[g.sampleId];
    const rain = floodRainRisk({ days, lowLying });
    return { ...g, elevationM, lowLying, likelyWater, days, heat, rain, combined: { score: combinedScore(heat.score, rain.score), level: Math.max(heat.level, rain.level) }, rank: null };
  });
  rankCells(cells, "combined").forEach((c, i) => { c.rank = i + 1; });
  return { cells, lowLyingCutoffM: cutoff };
}

// ── History comparison ───────────────────────────────────────────────────────────────────────
/** Same calendar date `years` earlier; 29 Feb falls back to 28 Feb. */
export function shiftYear(iso: string, years: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const ty = y + years;
  const leap = (ty % 4 === 0 && ty % 100 !== 0) || ty % 400 === 0;
  const day = m === 2 && d === 29 && !leap ? 28 : d;
  return `${ty}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const meanOf = (xs: (number | null)[]) => { const m = mean(xs.filter((x): x is number => x != null)); return m == null ? null : r1(m); };
const sumOf = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x != null); return v.length ? r1(v.reduce((a, b) => a + b, 0)) : null; };

export interface HistoryYear { year: number; start: string; end: string; meanTMax: number | null; meanApparentMax: number | null; rainTotalMm: number | null }
export interface HistoryComparison {
  window: { start: string; end: string; days: number };
  forecast: { meanTMax: number | null; meanApparentMax: number | null; rainTotalMm: number | null };
  years: HistoryYear[];
  pastMeanTMax: number | null; diffTMaxC: number | null; pastMeanRainMm: number | null;
  warmerThan: number; wetterThan: number; yearsCompared: number;
  wording: string;
}

/** Compare the first forecast week of a cell with the same calendar week in earlier years (reanalysis archive). Counts, not percentiles. */
export function historyCompare(cell: { days: DayForecast[] }, archive: { year: number; days: ArchiveDay[] }[]): HistoryComparison {
  const week = cell.days.slice(0, HISTORY_WINDOW_DAYS);
  if (!week.length) throw new Error("No forecast days to compare.");
  const forecast = { meanTMax: meanOf(week.map((d) => d.tMax)), meanApparentMax: meanOf(week.map((d) => d.apparentMax)), rainTotalMm: sumOf(week.map((d) => d.rainMm)) };
  const years: HistoryYear[] = archive.map((a) => ({
    year: a.year, start: a.days[0]?.date ?? "", end: a.days[a.days.length - 1]?.date ?? "",
    meanTMax: meanOf(a.days.map((d) => d.tMax)), meanApparentMax: meanOf(a.days.map((d) => d.apparentMax)), rainTotalMm: sumOf(a.days.map((d) => d.rainMm)),
  })).filter((y) => y.meanTMax != null).sort((a, b) => b.year - a.year);
  const pastT = mean(years.map((y) => y.meanTMax as number));
  const pastR = mean(years.filter((y) => y.rainTotalMm != null).map((y) => y.rainTotalMm as number));
  const pastMeanTMax = pastT == null ? null : r1(pastT), pastMeanRainMm = pastR == null ? null : r1(pastR);
  const diffTMaxC = pastT == null || forecast.meanTMax == null ? null : r1(forecast.meanTMax - pastT);
  const warmerThan = forecast.meanTMax == null ? 0 : years.filter((y) => (forecast.meanTMax as number) > (y.meanTMax as number)).length;
  const wetterThan = forecast.rainTotalMm == null ? 0 : years.filter((y) => y.rainTotalMm != null && (forecast.rainTotalMm as number) > y.rainTotalMm).length;
  const n = years.length;
  let wording = "No past years available to compare.";
  if (n && diffTMaxC != null) {
    const dir = Math.abs(diffTMaxC) < 0.5 ? "about the same as" : diffTMaxC > 0 ? `${Math.abs(diffTMaxC)} °C warmer than` : `${Math.abs(diffTMaxC)} °C cooler than`;
    wording = `Forecast week averages ${forecast.meanTMax} °C daily maximum, ${dir} the same week in ${n === 1 ? "the previous year" : `the previous ${n} years`} (${pastMeanTMax} °C). Warmer than ${warmerThan} of ${n}; wetter than ${wetterThan} of ${n} (${forecast.rainTotalMm ?? 0} mm forecast against ${pastMeanRainMm ?? 0} mm on average).`;
  }
  return { window: { start: week[0].date, end: week[week.length - 1].date, days: week.length }, forecast, years, pastMeanTMax, diffTMaxC, pastMeanRainMm, warmerThan, wetterThan, yearsCompared: n, wording };
}

// ── Upstream URLs (kept here so the route and the check script build identical requests) ─────
export const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
export const ELEVATION_URL = "https://api.open-meteo.com/v1/elevation";
export const ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive";
export const FORECAST_DAILY = "temperature_2m_max,apparent_temperature_max,precipitation_sum,precipitation_probability_max";
export const FORECAST_DAYS = 16;
export const FORECAST_CHUNK = 50;
export const ELEVATION_CHUNK = 100;

const coords = (pts: { lat: number; lng: number }[]) => `latitude=${pts.map((p) => p.lat.toFixed(4)).join(",")}&longitude=${pts.map((p) => p.lng.toFixed(4)).join(",")}`;
export const forecastUrl = (pts: { lat: number; lng: number }[]) => `${FORECAST_URL}?${coords(pts)}&daily=${FORECAST_DAILY}&forecast_days=${FORECAST_DAYS}&timezone=Asia%2FKolkata`;
export const elevationUrl = (pts: { lat: number; lng: number }[]) => `${ELEVATION_URL}?${coords(pts)}`;
export const archiveUrl = (pt: { lat: number; lng: number }, start: string, end: string) => `${ARCHIVE_URL}?${coords([pt])}&start_date=${start}&end_date=${end}&daily=temperature_2m_max,apparent_temperature_max,precipitation_sum&timezone=Asia%2FKolkata`;
export function chunk<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}
