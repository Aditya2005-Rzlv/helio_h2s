// Flood simulation results: the file format as types, and pure helpers shared by the server
// readers (lib/flood/sim.ts) and the page (components/flood). Nothing here touches the disk or
// the network, so the browser bundle can import it.
//
// The format is written by heliosv2/ml/flood/export_app.py. Fields that the exporter leaves out
// when an input could not be fetched (people, roads, buildings) are optional here.

export const PLANNING_KIND = "planning model output (not a warning service)";

/** The cases the simulation pipeline defines, with the place id the live feeds and Earth Engine layers use. */
export const KNOWN_CASES = [
  { id: "hatyai_2025", name: "Hat Yai", country: "Thailand", placeId: "hat_yai" },
  { id: "periyar_2018", name: "Lower Periyar", country: "India", placeId: "periyar" },
] as const;

export const placeIdFor = (caseId: string): string | null => KNOWN_CASES.find((c) => c.id === caseId)?.placeId ?? null;

export type Bounds = [number, number, number, number];
export interface TimeStamp { local: string; utc: string }
export interface CaseTime { start: TimeStamp; end: TimeStamp; utc_offset_hours: number }

export interface IndexCase {
  id: string;
  name: string;
  country: string;
  status: "ready" | "not built";
  bounds?: Bounds;
  centre?: [number, number];
  time?: CaseTime;
  frame_count?: number;
  headline?: { satellite: string; simulation_csi: number | null; flat_fill_csi: number | null } | null;
}

export interface FloodIndex {
  /** False when index.json is missing or unreadable; the cases are then the known ones, all "not built". */
  available: boolean;
  kind: string;
  cases: IndexCase[];
  reason?: string;
}

export interface ImagePair { image: string; data: string }
export interface Frame extends TimeStamp { index: number; image: string; data: string; flooded_km2: number }
export interface ObservedProduct extends TimeStamp {
  id: string;
  label: string;
  primary: boolean;
  image: string;
  not_scored_image: string;
  simulation_at_that_time: ImagePair & { agreement_image: string };
  flat_fill: ImagePair & { agreement_image: string };
}
export interface Assumption { item: string; label: string; detail: string }
export interface Source { name: string; use: string; licence: string; url: string | null; request_url?: unknown; fetched_utc?: string | null; status: string }

export interface FloodMeta {
  id: string;
  name: string;
  country: string;
  kind: string;
  bounds: Bounds;
  grid: { crs: string; nx: number; ny: number; cell_m: [number, number]; row_order: string; pixel_is: string };
  time: CaseTime;
  depth_encoding: { image: string; data: string; change_data: string; depth_reference: string; colour_ramp: { depth_m: number; rgba: number[] }[] };
  frames: Frame[];
  max_depth: ImagePair;
  observed: ObservedProduct[];
  method: { hydraulics: string; rain_and_losses: string; boundaries: string; baseline_for_comparison: string; flood_threshold_m: number };
  sources: Source[];
  fetch_failures?: { key: string; error?: string | null }[];
  assumptions: Assumption[];
  attribution: string;
  generated_utc?: string;
}

export interface Contingency {
  hits: number;
  misses: number;
  false_alarms: number;
  hit_rate: number | null;
  false_alarm_ratio: number | null;
  critical_success_index: number | null;
  bias_ratio: number | null;
  observed_km2: number;
  predicted_km2: number;
  mask_km2: number;
}

export interface ExtentScored {
  label: string;
  primary: boolean;
  satellite_time_local: string;
  flood_depth_threshold_m: number;
  mask: string;
  flat_fill_level_m: number;
  flat_fill_level_source: string;
  simulation: Contingency;
  flat_fill: Contingency;
  flat_fill_any_depth?: Contingency;
  open_ground_only?: { note: string; simulation: Contingency; flat_fill: Contingency };
}
export type ExtentEntry = ExtentScored | { status: string; label: string };

export interface GaugeScore {
  role?: string | null;
  observed_peak_m: number;
  observed_peak_time: string;
  simulated_peak_m: number;
  simulated_peak_time: string;
  peak_error_m: number;
  peak_timing_error_h: number;
  rmse_m: number | null;
  mean_error_m: number | null;
  n_compared: number;
  model_bed_level_m?: number;
  model_ground_level_m?: number;
  bank_level_m?: number;
  observed_peak_over_bank_m?: number;
  simulated_peak_over_bank_m?: number;
}

export interface Reported { statement: string; kind: string; url: string | null }

export interface FloodScores {
  summary: string;
  extent: Record<string, ExtentEntry>;
  gauges: Record<string, GaugeScore>;
  reported_depths_and_impacts: Reported[];
  calibration?: {
    what_was_tuned: string;
    tuned_against: string;
    window_local: [string, string];
    n_observations: number;
    not_used_for_tuning: string;
    trials: { depth_m: number; channel_n: number; rmse_m: number; mean_error_m: number }[];
    chosen: { depth_m: number; channel_n: number; rmse_m: number; mean_error_m: number };
  };
  mass_balance: Record<string, Record<string, number>>;
  run_statistics?: Record<string, { time_steps: number; wall_seconds: number }>;
  comparison_with_reported_impacts?: {
    note: string;
    flooded_area_km2: { simulated_over_0p3m_in_domain: number; reported: number };
    people: { simulated_in_water_over_0p3m?: number | null; reported_affected: number };
    road_km: { simulated_cut?: number | null; reported_affected: number };
  };
}

export interface Exposure {
  flooded_area_km2: number;
  flooded_area_over_1m_km2?: number;
  flood_volume_on_land_million_m3?: number;
  buildings_over_0p3m?: number;
  buildings_over_1p0m?: number;
  road_km_cut?: number;
  major_road_km_cut?: number;
  people_in_water_over_0p3m?: number;
}

export interface ScenarioRow {
  id: string;
  label: string;
  design: Record<string, unknown>;
  results: Exposure;
  change_from_baseline: Partial<Record<keyof Exposure, number>>;
  mass_balance_error_pct_of_input?: number;
  max_depth: ImagePair;
  change_map?: ImagePair;
}
export interface FloodScenarios { baseline_key: string; metrics_note: string; scenarios: ScenarioRow[] }

/** [local time "YYYY-MM-DDTHH:MM", level in metres or null where the model cell is dry]. */
export type StagePoint = [string, number | null];
export interface GaugeSeries {
  id: string;
  lat: number;
  lon: number;
  role?: string | null;
  river?: string | null;
  model_cell?: number[] | null;
  snap_distance_m?: number;
  bank_level_m?: number | null;
  danger_level_m?: number | null;
  warning_level_m?: number | null;
  units: string;
  simulated: StagePoint[];
  observed: StagePoint[];
}
export interface FloodGauges {
  timezone_offset_hours: number;
  gauges: GaugeSeries[];
  forcing: { time_local: string[]; inflow_m3s: Record<string, number[]>; downstream_level_m: number[]; rain_daily_mm: Record<string, number> };
}

export type FloodCase =
  | { status: "ready"; id: string; meta: FloodMeta; scores: FloodScores | null; scenarios: FloodScenarios | null }
  | { status: "not built"; id: string; reason: string };

// ---- numbers and times in plain form ---------------------------------------------------------------

const MINUS = "−";
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** A plain number with thousands separators and a fixed number of decimals; "not reported" when missing. */
export function fmtNumber(x: number | null | undefined, decimals = 0): string {
  if (!isNum(x)) return "not reported";
  return x.toLocaleString("en-GB", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).replace("-", MINUS);
}

/** A change with its sign and unit: "−1.25 km²", "+300 people", "no change". */
export function fmtChange(x: number | null | undefined, unit: string, decimals = 0): string {
  if (!isNum(x)) return "not reported";
  const r = Number(x.toFixed(decimals));
  if (r === 0) return "no change";
  const body = Math.abs(r).toLocaleString("en-GB", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${r > 0 ? "+" : MINUS}${body}${unit ? ` ${unit}` : ""}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Milliseconds for a local stamp ("YYYY-MM-DDTHH:MM" or with a space), read as if it were UTC so differences are exact. */
export function stampMs(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(s ?? "");
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : NaN;
}

/** "2025-11-25T10:00" → "25 Nov 2025, 10:00". The input is returned unchanged when it is not a stamp. */
export function fmtStamp(s: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(s ?? "");
  if (!m || +m[2] < 1 || +m[2] > 12) return String(s ?? "");
  return `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}, ${m[4]}:${m[5]}`;
}

/** "UTC+7", "UTC+5:30", "UTC−3". */
export function fmtOffset(hours: number): string {
  if (!isNum(hours)) return "UTC";
  const a = Math.abs(hours);
  const h = Math.floor(a);
  const min = Math.round((a - h) * 60);
  return `UTC${hours < 0 ? MINUS : "+"}${h}${min ? `:${String(min).padStart(2, "0")}` : ""}`;
}

// ---- extent skill: simulation against flat fill ----------------------------------------------------

export type SkillMetric = "hit_rate" | "false_alarm_ratio" | "critical_success_index";
export interface SkillRow {
  metric: SkillMetric;
  name: string;
  /** What the score is, in words. */
  meaning: string;
  higherIsBetter: boolean;
  simulation: number | null;
  flatFill: number | null;
  better: "simulation" | "flat fill" | "equal" | null;
  /** Size of the gap between the two, always positive; null when either score is missing. */
  margin: number | null;
  words: string;
}

const SKILL: { metric: SkillMetric; name: string; meaning: string; higherIsBetter: boolean }[] = [
  { metric: "hit_rate", name: "Hit rate", meaning: "share of the satellite-seen flood that the method also floods: hits ÷ (hits + misses). Higher is better.", higherIsBetter: true },
  { metric: "false_alarm_ratio", name: "False-alarm ratio", meaning: "share of the method's flooded cells where the satellite saw no water: false alarms ÷ (hits + false alarms). Lower is better.", higherIsBetter: false },
  { metric: "critical_success_index", name: "Critical success index", meaning: "one score for overlap: hits ÷ (hits + misses + false alarms). 1 is a perfect match, 0 is no overlap. Higher is better.", higherIsBetter: true },
];

/** Compares the two methods on the three extent scores. Says which is better on each, including when flat fill wins. */
export function skillComparison(simulation: Contingency, flatFill: Contingency): SkillRow[] {
  return SKILL.map((s) => {
    const a = simulation?.[s.metric];
    const b = flatFill?.[s.metric];
    if (!isNum(a) || !isNum(b)) {
      return { ...s, simulation: isNum(a) ? a : null, flatFill: isNum(b) ? b : null, better: null, margin: null, words: "Cannot be compared: one of the two has no cells to score." };
    }
    const diff = Math.round((a - b) * 1000) / 1000;
    const margin = Math.abs(diff);
    const better = diff === 0 ? "equal" : diff > 0 === s.higherIsBetter ? "simulation" : "flat fill";
    const words = better === "equal" ? "The two are equal." : `${better === "simulation" ? "Simulation" : "Flat fill"} is better by ${margin.toFixed(3)}.`;
    return { ...s, simulation: a, flatFill: b, better, margin, words };
  });
}

/** One sentence on the overlap score for a satellite product. */
export function skillVerdict(e: ExtentScored): string {
  const row = skillComparison(e.simulation, e.flat_fill).find((r) => r.metric === "critical_success_index")!;
  if (row.better === null) return "The overlap score could not be worked out for one of the two methods.";
  const s = row.simulation!.toFixed(3), f = row.flatFill!.toFixed(3);
  if (row.better === "equal") return `On overlap with the satellite, the simulation and the flat fill score the same (${s}).`;
  return row.better === "simulation"
    ? `On overlap with the satellite, the simulation scores ${s} and the flat fill ${f}: the simulation is better by ${row.margin!.toFixed(3)}.`
    : `On overlap with the satellite, the flat fill scores ${f} and the simulation ${s}: the simpler flat fill is better by ${row.margin!.toFixed(3)}.`;
}

// ---- gauges ----------------------------------------------------------------------------------------

export interface GaugeErrorSummary {
  simulatedPeakM: number;
  simulatedPeakAt: string;
  observedPeakM: number;
  observedPeakAt: string;
  /** Simulated peak minus observed peak, metres. Positive: the model peaks too high. */
  peakErrorM: number;
  /** Simulated peak time minus observed peak time, hours. Positive: the model peaks late. */
  peakTimingErrorH: number;
  words: string;
}

function peakOf(series: StagePoint[]): { t: string; v: number } | null {
  let best: { t: string; v: number } | null = null;
  for (const p of series ?? []) {
    if (!Array.isArray(p) || !isNum(p[1]) || !Number.isFinite(stampMs(p[0]))) continue;
    if (!best || p[1] > best.v) best = { t: p[0], v: p[1] };
  }
  return best;
}

/** Peak level error and peak timing error from the two series. Null when either has no reading. */
export function gaugeErrorSummary(simulated: StagePoint[], observed: StagePoint[]): GaugeErrorSummary | null {
  const s = peakOf(simulated), o = peakOf(observed);
  if (!s || !o) return null;
  const peakErrorM = Math.round((s.v - o.v) * 100) / 100;
  const peakTimingErrorH = Math.round(((stampMs(s.t) - stampMs(o.t)) / 3_600_000) * 10) / 10;
  return { simulatedPeakM: s.v, simulatedPeakAt: s.t, observedPeakM: o.v, observedPeakAt: o.t, peakErrorM, peakTimingErrorH, words: gaugeErrorWords(peakErrorM, peakTimingErrorH) };
}

/** "The simulated peak is 0.42 m too low and 3.0 hours late." */
export function gaugeErrorWords(peakErrorM: number, peakTimingErrorH: number): string {
  const level = peakErrorM === 0 ? "matches the recorded peak level" : `is ${Math.abs(peakErrorM).toFixed(2)} m too ${peakErrorM > 0 ? "high" : "low"}`;
  const h = Math.abs(peakTimingErrorH);
  const timing = peakTimingErrorH === 0 ? "arrives at the recorded time" : `${h.toFixed(1)} ${h === 1 ? "hour" : "hours"} ${peakTimingErrorH > 0 ? "late" : "early"}`;
  return `The simulated peak ${level} and ${peakTimingErrorH === 0 ? timing : `comes ${timing}`}.`;
}

// ---- what-if scenarios -----------------------------------------------------------------------------

export interface ExposureMetric { key: keyof Exposure; name: string; unit: string; decimals: number; thing: string }

/** The four figures the what-if table leads with. */
export const MAIN_METRICS: ExposureMetric[] = [
  { key: "flooded_area_km2", name: "Flooded area", unit: "km²", decimals: 2, thing: "flooded area" },
  { key: "buildings_over_0p3m", name: "Buildings in water", unit: "buildings", decimals: 0, thing: "buildings in water" },
  { key: "people_in_water_over_0p3m", name: "People in water", unit: "people", decimals: 0, thing: "people in water" },
  { key: "road_km_cut", name: "Road length cut", unit: "km", decimals: 1, thing: "road cut" },
];

/** Deeper-water and volume figures, listed under each row. */
export const MORE_METRICS: ExposureMetric[] = [
  { key: "flooded_area_over_1m_km2", name: "Area under 1 m or more", unit: "km²", decimals: 2, thing: "area under 1 m or more" },
  { key: "buildings_over_1p0m", name: "Buildings in 1 m or more", unit: "buildings", decimals: 0, thing: "buildings in 1 m or more" },
  { key: "major_road_km_cut", name: "Major road cut", unit: "km", decimals: 1, thing: "major road cut" },
  { key: "flood_volume_on_land_million_m3", name: "Water on land", unit: "million m³", decimals: 2, thing: "water on land" },
];

export interface ScenarioDelta {
  key: keyof Exposure;
  name: string;
  unit: string;
  /** The scenario's own value; null when the exporter did not report it. */
  value: number | null;
  valueText: string;
  change: number | null;
  /** Signed, with unit: "−1.25 km²". */
  changeText: string;
  /** Change as a share of the "no change" value, signed; null when that value is zero or missing. */
  changePct: number | null;
  /** "1.25 km² less flooded area than with no change (−3.1%)". */
  words: string;
}

/** One scenario's figures against the "no change" run, in plain words. Negative change means fewer. */
export function scenarioDeltas(row: ScenarioRow, baseline: ScenarioRow | null, metrics: ExposureMetric[] = MAIN_METRICS): ScenarioDelta[] {
  return metrics.map((m) => {
    const value = isNum(row.results?.[m.key]) ? (row.results[m.key] as number) : null;
    const base = baseline && isNum(baseline.results?.[m.key]) ? (baseline.results[m.key] as number) : null;
    const stored = row.change_from_baseline?.[m.key];
    const change = value === null ? null : isNum(stored) ? stored : base !== null ? Number((value - base).toFixed(m.decimals)) : null;
    const changePct = change !== null && base !== null && base !== 0 ? Math.round((change / base) * 1000) / 10 : null;
    const valueText = value === null ? "not reported" : `${fmtNumber(value, m.decimals)} ${m.unit}`;
    const isBase = !!baseline && row.id === baseline.id;
    let words: string;
    if (value === null) words = `${m.name}: not reported (the input data could not be fetched).`;
    else if (isBase) words = `${valueText}: this is the run every other row is compared with.`;
    else if (change === null) words = `${valueText}; the change from no change is not reported.`;
    else if (Number(change.toFixed(m.decimals)) === 0) words = `Same ${m.thing} as with no change.`;
    else {
      const size = `${fmtNumber(Math.abs(change), m.decimals)} ${m.unit}`;
      const countable = m.unit === "buildings" || m.unit === "people";
      const dir = change < 0 ? (countable ? "fewer" : "less") : "more";
      const what = countable ? `${fmtNumber(Math.abs(change), m.decimals)} ${dir} ${m.thing}` : `${size} ${dir} ${m.thing}`;
      words = `${what} than with no change${changePct !== null ? ` (${fmtChange(changePct, "", 1)}%)` : ""}.`;
    }
    return { key: m.key, name: m.name, unit: m.unit, value, valueText, change: isBase ? 0 : change, changeText: isBase ? "the comparison run" : fmtChange(change, m.unit, m.decimals), changePct: isBase ? null : changePct, words };
  });
}

const DESIGN_NAMES: Record<string, string> = {
  bbox: "Area changed (west, south, east, north, degrees)",
  reach_bbox: "Reach limited to (west, south, east, north, degrees)",
  depth_m: "Dug below present ground (m)",
  excavation_depth_m: "Excavation depth (m)",
  river: "River",
  deepen_m: "Bed lowered by (m)",
  widen_cells: "Widened by (grid cells each side)",
  reach_cells: "Grid cells in the reach",
  reach_length_km: "Reach length (km)",
  cells_added_by_widening: "Grid cells added by widening",
  pond_cells: "Grid cells in the basin",
  pond_area_km2: "Basin area (km²)",
  pond_volume_million_m3: "Basin volume (million m³)",
  mean_ground_level_m: "Mean ground level in the basin (m)",
  infil_mm_h: "Infiltration capacity (mm per hour)",
  infiltration_mm_h: "Infiltration capacity (mm per hour)",
  storage_mm: "Soil store (mm)",
  cells_changed: "Grid cells changed",
  area_km2: "Area changed (km²)",
  added_storage_million_m3: "Storage added (million m³)",
};

/** The design of an intervention as label and value pairs. Duplicate facts the exporter writes twice are shown once. */
export function designRows(design: Record<string, unknown> | null | undefined): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  const seen = new Set<string>();
  for (const [k, v] of Object.entries(design ?? {})) {
    if (v === null || v === undefined) continue;
    const label = DESIGN_NAMES[k] ?? k.replace(/_/g, " ");
    const one = (x: unknown) => (isNum(x) ? String(Math.round(x * 10000) / 10000) : String(x));
    const value = Array.isArray(v) ? v.map(one).join(", ") : typeof v === "object" ? JSON.stringify(v) : one(v);
    const sig = `${label}|${value}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({ label, value });
  }
  return out;
}

// ---- assumption labels -----------------------------------------------------------------------------

export type LabelKind = "measured" | "modelled" | "assumed" | "calibrated" | "not represented";
const KIND_WORDS: [LabelKind, RegExp][] = [
  ["not represented", /not represented/i],
  ["measured", /measured|observed|recorded/i],
  ["modelled", /modell?ed/i],
  ["assumed", /assumed|assumption/i],
  ["calibrated", /calibrated|tuned/i],
];

/** The kinds named in an exporter label, in the order they appear: "measured, then adjusted (assumed)" → measured, assumed. */
export function labelKinds(label: string): LabelKind[] {
  const text = String(label ?? "");
  return KIND_WORDS.map(([kind, re]) => ({ kind, at: text.search(re) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((x) => x.kind);
}

// ---- depth images ----------------------------------------------------------------------------------

/** Metres per count in the 8-bit depth images, read from the text in meta.depth_encoding.data. */
export function depthStepFrom(encodingText: string | undefined): number | null {
  const m = /depth_m\s*=\s*value\s*\*\s*([0-9.]+)/.exec(encodingText ?? "");
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Colour for a depth from the exporter's ramp (linear between stops, held at the ends). */
export function rampColour(ramp: { depth_m: number; rgba: number[] }[], depth: number): [number, number, number, number] {
  if (!ramp?.length) return [80, 140, 220, 220];
  if (depth <= ramp[0].depth_m) return ramp[0].rgba.slice(0, 4) as [number, number, number, number];
  for (let i = 1; i < ramp.length; i++) {
    if (depth <= ramp[i].depth_m) {
      const a = ramp[i - 1], b = ramp[i];
      const f = (depth - a.depth_m) / (b.depth_m - a.depth_m);
      return [0, 1, 2, 3].map((c) => Math.round(a.rgba[c] + (b.rgba[c] - a.rgba[c]) * f)) as [number, number, number, number];
    }
  }
  return ramp[ramp.length - 1].rgba.slice(0, 4) as [number, number, number, number];
}

export interface DepthCell { position: [number, number]; depth: number }
export interface DepthCells {
  cells: DepthCell[];
  /** Flooded cells in the image at full resolution. */
  flooded: number;
  /** Each drawn column covers stride × stride grid cells and carries the deepest of them. 1 means every flooded cell is drawn. */
  stride: number;
}

/**
 * Turns an 8-bit depth image into columns for the map. `values` holds `channels` numbers per pixel
 * (4 for canvas image data; the first is read), row 0 at the north edge. When there are more
 * flooded cells than `maxCells`, cells are grouped into square blocks until the count fits.
 * `position` is the south-west corner of the cell or block.
 */
export function depthCells(values: ArrayLike<number>, nx: number, ny: number, bounds: Bounds, o: { step: number; maxCells: number; channels?: number }): DepthCells {
  const ch = o.channels ?? 1;
  const [w, , e, n] = bounds;
  const s = bounds[1];
  const dLon = (e - w) / nx, dLat = (n - s) / ny;
  let flooded = 0;
  for (let i = 0; i < nx * ny; i++) if (values[i * ch] > 0) flooded++;
  if (flooded === 0 || nx <= 0 || ny <= 0) return { cells: [], flooded: 0, stride: 1 };
  const maxCells = Math.max(1, Math.floor(o.maxCells));
  for (let stride = 1; ; stride++) {
    const bx = Math.ceil(nx / stride), by = Math.ceil(ny / stride);
    const block = new Uint8Array(bx * by);
    let count = 0;
    for (let j = 0; j < ny; j++) {
      const row = Math.floor(j / stride) * bx;
      for (let i = 0; i < nx; i++) {
        const v = values[(j * nx + i) * ch];
        if (v > 0) {
          const k = row + Math.floor(i / stride);
          if (block[k] === 0) count++;
          if (v > block[k]) block[k] = v;
        }
      }
    }
    if (count > maxCells && stride < Math.max(nx, ny)) continue;
    const cells: DepthCell[] = [];
    for (let j = 0; j < by; j++) {
      for (let i = 0; i < bx; i++) {
        const v = block[j * bx + i];
        if (v > 0) cells.push({ position: [w + i * stride * dLon, n - Math.min(ny, (j + 1) * stride) * dLat], depth: Math.round(v * o.step * 1000) / 1000 });
      }
    }
    return { cells, flooded, stride };
  }
}

/** A map zoom that fits the bounds in a view of the given size (512-pixel world tiles). */
export function fitZoom(bounds: Bounds, widthPx: number, heightPx: number): number {
  const [w, s, e, n] = bounds;
  const y = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
  const zx = Math.log2((widthPx * 360) / (512 * Math.max(e - w, 1e-6)));
  const zy = Math.log2(heightPx / (512 * Math.max(y(n) - y(s), 1e-9)));
  return Math.max(1, Math.min(16, Math.min(zx, zy)));
}
