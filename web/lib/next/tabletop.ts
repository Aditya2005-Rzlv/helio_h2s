// Tabletop city: reads coloured tokens placed on a printed map from one camera frame.
//
// A sheet (app/tabletop/print/[area]) carries four solid registration marks in its corners. From
// the RGBA pixels of a frame this module finds the marks and the token blobs by colour, solves the
// perspective mapping from the four marks to sheet millimetres, and turns each token's centre into
// a longitude and latitude using the bounds the sheet was drawn with. A tracker then keeps only
// tokens that have stayed still for several frames, so a passing hand proposes nothing.
//
// No DOM, no network, no model: plain arithmetic on a pixel array, so it runs in the browser and
// in scripts/verify-next-tabletop.ts alike.
//
// What it cannot promise: colour seen by a camera shifts with the light, the camera's white
// balance and the printer's ink. The default colour ranges below are chosen starting values, not
// measurements; the panel's "Calibrate colours" step replaces them with ranges read from the
// actual tokens under the actual light (calibrateRange).

import type { LngLat, XY } from "./geo";
import type { ModifierKind } from "./kinds";

// ---- Token colours ---------------------------------------------------------------------------

export type TokenKind = Extract<ModifierKind, "solar" | "trees" | "ev_charging" | "rooftop_farm">;
export type ColourClass = "mark" | TokenKind;

/** A colour as a band of hue with floors on saturation and brightness. Hue is in degrees and may wrap (hMin > hMax). */
export interface HsvRange {
  hMin: number;
  hMax: number;
  /** 0..1 */
  sMin: number;
  /** 0..1 */
  vMin: number;
}

export interface TokenColour {
  kind: TokenKind;
  /** Colour name printed in the legend and read out, so the mapping never rests on colour alone. */
  colour: string;
  /** Short name for the live count ("2 solar, 1 trees"). */
  noun: string;
  /** Ink colour for the legend swatch. */
  print: string;
  /** Chosen starting range (see the note at the top of the file). */
  range: HsvRange;
}

export const TOKEN_COLOURS: TokenColour[] = [
  { kind: "solar", colour: "Yellow", noun: "solar", print: "#f5c400", range: { hMin: 42, hMax: 68, sMin: 0.45, vMin: 0.45 } },
  { kind: "trees", colour: "Green", noun: "trees", print: "#1f9d48", range: { hMin: 85, hMax: 165, sMin: 0.35, vMin: 0.22 } },
  { kind: "ev_charging", colour: "Blue", noun: "EV charging", print: "#1f6fd6", range: { hMin: 195, hMax: 255, sMin: 0.4, vMin: 0.22 } },
  { kind: "rooftop_farm", colour: "Orange", noun: "rooftop farm", print: "#f07a13", range: { hMin: 12, hMax: 36, sMin: 0.55, vMin: 0.45 } },
];

/** The registration marks: magenta, a hue no token uses. */
export const MARK_COLOUR = { colour: "Pink", print: "#e6007e", range: { hMin: 290, hMax: 345, sMin: 0.35, vMin: 0.3 } as HsvRange };

export const COLOUR_CLASSES: ColourClass[] = ["mark", ...TOKEN_COLOURS.map((t) => t.kind)];
export type ColourProfile = Record<ColourClass, HsvRange>;

export const DEFAULT_PROFILE: ColourProfile = Object.fromEntries([
  ["mark", MARK_COLOUR.range],
  ...TOKEN_COLOURS.map((t) => [t.kind, t.range]),
]) as ColourProfile;

export const tokenColour = (kind: TokenKind) => TOKEN_COLOURS.find((t) => t.kind === kind)!;

// ---- Chosen thresholds -----------------------------------------------------------------------
// Every value here is a choice made for a sheet that fills most of a frame about 640 pixels wide,
// with tokens 20 to 30 mm across. None is derived from measurement.

/** Smallest blob kept, as a share of the frame's pixels. Chosen: 0.025% (58 px at 640×360), about a 9 mm object on an A3 sheet filling the frame. */
export const MIN_BLOB_AREA_FRACTION = 0.00025;
/** Floor on the smallest blob in pixels, for small frames. Chosen. */
export const MIN_BLOB_AREA_PX = 24;
/** Largest blob kept, as a share of the frame. Chosen: 3%, so a sleeve or a sheet of coloured paper is not read as a token. */
export const MAX_BLOB_AREA_FRACTION = 0.03;
/** A blob must fill at least this share of its bounding box. Chosen: 0.4, which keeps discs, squares and tilted squares and drops thin streaks. */
export const MIN_BLOB_FILL = 0.4;
/** Longest allowed ratio between a blob's bounding-box sides. Chosen: 3.5. */
export const MAX_BLOB_ASPECT = 3.5;
/** The four marks must enclose at least this share of the frame. Chosen: 6%; below it a token is only a few pixels wide. */
export const MIN_SHEET_AREA_FRACTION = 0.06;
/** A pivot smaller than this while solving the perspective mapping means the four points are (nearly) in a line. Chosen. */
export const SINGULAR_PIVOT = 1e-9;

/** Frames in a row a token must be seen in the same place before it counts. Chosen: 6, about one second at the panel's analysis rate. */
export const PERSIST_FRAMES = 6;
/** A token further than this from where it first appeared is treated as moved, and starts again. Chosen: 6 mm on the sheet. */
export const STILL_MM = 6;
/** Frames a settled token may go unseen (a hand over it, a flicker) before it is dropped. Chosen: 5. */
export const MISS_FRAMES = 5;

/** Calibration: pixels duller than this are taken to be paper or shadow and left out of the sample. Chosen. */
export const CAL_MIN_SATURATION = 0.2;
export const CAL_MIN_VALUE = 0.15;
/** Calibration: at least this share of the box must be coloured. Chosen: half. */
export const CAL_MIN_COLOURED_SHARE = 0.5;
/** Calibration: the hue band is the sample's mean hue plus or minus this many of its standard deviations... Chosen: 2.5. */
export const CAL_HUE_SPREAD = 2.5;
/** ...but never narrower than this, nor wider than CAL_HUE_MAX_HALF_WIDTH_DEG. Chosen: 8° and 35°; yellow and orange inks sit only about 20° apart. */
export const CAL_HUE_MIN_HALF_WIDTH_DEG = 8;
export const CAL_HUE_MAX_HALF_WIDTH_DEG = 35;
/** Calibration: floors are set to these shares of the sample's mean saturation and brightness, to allow for shadow. Chosen. */
export const CAL_SATURATION_SHARE = 0.55;
export const CAL_VALUE_SHARE = 0.5;

// ---- Colour ----------------------------------------------------------------------------------

/** RGB (0..255) to hue in degrees, saturation and value in 0..1. */
export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max === 0 ? 0 : d / max, max / 255];
}

export const hueInRange = (h: number, r: HsvRange) => (r.hMin <= r.hMax ? h >= r.hMin && h <= r.hMax : h >= r.hMin || h <= r.hMax);
const hueWidth = (r: HsvRange) => (r.hMin <= r.hMax ? r.hMax - r.hMin : 360 - r.hMin + r.hMax);
const hueCentre = (r: HsvRange) => (r.hMin + hueWidth(r) / 2) % 360;
const hueDistance = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/** Pairs of colours whose hue bands overlap: under this light the camera cannot keep them apart. */
export function profileConflicts(profile: ColourProfile): [ColourClass, ColourClass][] {
  const out: [ColourClass, ColourClass][] = [];
  for (let i = 0; i < COLOUR_CLASSES.length; i++)
    for (let j = i + 1; j < COLOUR_CLASSES.length; j++) {
      const a = profile[COLOUR_CLASSES[i]], b = profile[COLOUR_CLASSES[j]];
      if (hueInRange(a.hMin, b) || hueInRange(a.hMax, b) || hueInRange(b.hMin, a) || hueInRange(b.hMax, a)) out.push([COLOUR_CLASSES[i], COLOUR_CLASSES[j]]);
    }
  return out;
}

/** Read a stored profile; anything malformed gives null so the defaults are used. */
export function parseProfile(raw: unknown): ColourProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const out = {} as ColourProfile;
  for (const c of COLOUR_CLASSES) {
    const r = (raw as Record<string, any>)[c];
    const ok = r && [r.hMin, r.hMax, r.sMin, r.vMin].every((n) => typeof n === "number" && Number.isFinite(n)) && r.hMin >= 0 && r.hMin <= 360 && r.hMax >= 0 && r.hMax <= 360 && r.sMin >= 0 && r.sMin <= 1 && r.vMin >= 0 && r.vMin <= 1;
    if (!ok) return null;
    out[c] = { hMin: r.hMin, hMax: r.hMax, sMin: r.sMin, vMin: r.vMin };
  }
  return out;
}

export interface Frame {
  /** RGBA, row by row, as ImageData.data holds it. */
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

export interface Box { x: number; y: number; w: number; h: number }

export type Calibration =
  | { ok: true; range: HsvRange; mean: { h: number; s: number; v: number }; colouredShare: number }
  | { ok: false; message: string };

/** A colour range from the pixels inside `box`: what this camera sees for this token under this light. */
export function calibrateRange(frame: Frame, box: Box): Calibration {
  const x0 = Math.max(0, Math.floor(box.x)), y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(frame.width, Math.ceil(box.x + box.w)), y1 = Math.min(frame.height, Math.ceil(box.y + box.h));
  const total = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  if (total < 16) return { ok: false, message: "The sampling box is outside the picture." };
  let n = 0, sx = 0, sy = 0, ss = 0, sv = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = (y * frame.width + x) * 4;
      const [h, s, v] = rgbToHsv(frame.data[i], frame.data[i + 1], frame.data[i + 2]);
      if (s < CAL_MIN_SATURATION || v < CAL_MIN_VALUE) continue;
      const a = (h * Math.PI) / 180;
      sx += Math.cos(a); sy += Math.sin(a); ss += s; sv += v; n++;
    }
  const share = n / total;
  if (share < CAL_MIN_COLOURED_SHARE) return { ok: false, message: "The box holds mostly grey, white or dark pixels. Fill the box with the token and try again, with more light if the picture is dim." };
  const resultant = Math.hypot(sx, sy) / n;
  const mean = ((Math.atan2(sy, sx) * 180) / Math.PI + 360) % 360;
  // Circular standard deviation, in degrees.
  const sd = (Math.sqrt(Math.max(0, -2 * Math.log(Math.max(resultant, 1e-9)))) * 180) / Math.PI;
  if (CAL_HUE_SPREAD * sd > CAL_HUE_MAX_HALF_WIDTH_DEG) return { ok: false, message: "The box holds more than one colour. Fill it with a single token and try again." };
  const half = Math.max(CAL_HUE_MIN_HALF_WIDTH_DEG, CAL_HUE_SPREAD * sd);
  const round = (v: number, p: number) => Math.round(v * p) / p;
  return {
    ok: true,
    range: {
      hMin: round((mean - half + 360) % 360, 10),
      hMax: round((mean + half) % 360, 10),
      sMin: round(Math.max(CAL_MIN_SATURATION, (ss / n) * CAL_SATURATION_SHARE), 100),
      vMin: round(Math.max(CAL_MIN_VALUE, (sv / n) * CAL_VALUE_SHARE), 100),
    },
    mean: { h: mean, s: ss / n, v: sv / n },
    colouredShare: share,
  };
}

// ---- Blobs -----------------------------------------------------------------------------------

/** One label per pixel: 0 for no colour, otherwise 1 + the index into COLOUR_CLASSES. */
export function labelPixels(frame: Frame, profile: ColourProfile): Uint8Array {
  const { data, width, height } = frame;
  const ranges = COLOUR_CLASSES.map((c) => profile[c]);
  const centres = ranges.map(hueCentre);
  const sFloor = Math.min(...ranges.map((r) => r.sMin)), vFloor = Math.min(...ranges.map((r) => r.vMin));
  const labels = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < labels.length; p++, i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const max = r > g ? (r > b ? r : b) : g > b ? g : b;
    if (max < vFloor * 255) continue;
    const min = r < g ? (r < b ? r : b) : g < b ? g : b;
    if (max - min < sFloor * max) continue;
    const [h, s, v] = rgbToHsv(r, g, b);
    let best = 0, bestD = Infinity;
    for (let k = 0; k < ranges.length; k++) {
      const q = ranges[k];
      if (s < q.sMin || v < q.vMin || !hueInRange(h, q)) continue;
      // Where calibrated bands overlap, the pixel goes to the colour whose band centre is nearer.
      const d = hueDistance(h, centres[k]);
      if (d < bestD) [best, bestD] = [k + 1, d];
    }
    labels[p] = best;
  }
  return labels;
}

export interface Blob {
  cls: ColourClass;
  /** Pixels in the blob. */
  area: number;
  /** Centre of mass, in pixels. */
  centre: XY;
  /** Bounding box: left, top, right, bottom (inclusive). */
  box: [number, number, number, number];
}

/** Groups of touching pixels (4-connected) of one colour, with the size and shape filters applied. */
export function findBlobs(labels: Uint8Array, width: number, height: number): Blob[] {
  const minArea = Math.max(MIN_BLOB_AREA_PX, MIN_BLOB_AREA_FRACTION * width * height);
  const maxArea = MAX_BLOB_AREA_FRACTION * width * height;
  const seen = new Uint8Array(labels.length);
  const stack = new Int32Array(labels.length);
  const out: Blob[] = [];
  for (let start = 0; start < labels.length; start++) {
    const cls = labels[start];
    if (!cls || seen[start]) continue;
    let top = 0, area = 0, sx = 0, sy = 0, x0 = width, y0 = height, x1 = 0, y1 = 0;
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const p = stack[--top];
      const x = p % width, y = (p - x) / width;
      area++; sx += x; sy += y;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && !seen[p - 1] && labels[p - 1] === cls) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < width - 1 && !seen[p + 1] && labels[p + 1] === cls) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (y > 0 && !seen[p - width] && labels[p - width] === cls) { seen[p - width] = 1; stack[top++] = p - width; }
      if (y < height - 1 && !seen[p + width] && labels[p + width] === cls) { seen[p + width] = 1; stack[top++] = p + width; }
    }
    if (area < minArea || area > maxArea) continue;
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (area / (bw * bh) < MIN_BLOB_FILL || Math.max(bw, bh) / Math.min(bw, bh) > MAX_BLOB_ASPECT) continue;
    out.push({ cls: COLOUR_CLASSES[cls - 1], area, centre: [sx / area, sy / area], box: [x0, y0, x1, y1] });
  }
  return out;
}

// ---- Perspective mapping ---------------------------------------------------------------------

/** A 3×3 perspective mapping, row by row, with the last entry fixed at 1. */
export type Homography = number[];

/**
 * The mapping that carries four points onto four others (an 8×8 linear system, solved by Gaussian
 * elimination with partial pivoting). Null when three of the points are in a line.
 */
export function solveHomography(from: XY[], to: XY[]): Homography | null {
  if (from.length !== 4 || to.length !== 4) return null;
  // For each pair: h0·x + h1·y + h2 − u·(h6·x + h7·y) = u, and the same with h3..h5 for v.
  const a: number[][] = [];
  for (let k = 0; k < 4; k++) {
    const [x, y] = from[k], [u, v] = to[k];
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  const scale = Math.max(1, ...a.map((row) => Math.max(...row.slice(0, 8).map(Math.abs))));
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < SINGULAR_PIVOT * scale) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    for (let r = col + 1; r < 8; r++) {
      const f = a[r][col] / a[col][col];
      if (f) for (let c = col; c < 9; c++) a[r][c] -= f * a[col][c];
    }
  }
  const h = new Array<number>(9).fill(0);
  for (let r = 7; r >= 0; r--) {
    let s = a[r][8];
    for (let c = r + 1; c < 8; c++) s -= a[r][c] * h[c];
    h[r] = s / a[r][r];
  }
  h[8] = 1;
  return h.every(Number.isFinite) ? h : null;
}

export function applyHomography(h: Homography, p: XY): XY {
  const w = h[6] * p[0] + h[7] * p[1] + h[8];
  return [(h[0] * p[0] + h[1] * p[1] + h[2]) / w, (h[3] * p[0] + h[4] * p[1] + h[5]) / w];
}

// ---- The sheet -------------------------------------------------------------------------------

export interface Bounds { west: number; south: number; east: number; north: number }

export type PaperId = "a3" | "a4";
/** Landscape paper sizes and the side of a registration mark, in millimetres. */
export const PAPERS: Record<PaperId, { label: string; widthMm: number; heightMm: number; markMm: number }> = {
  a3: { label: "A3", widthMm: 420, heightMm: 297, markMm: 16 },
  a4: { label: "A4", widthMm: 297, heightMm: 210, markMm: 12 },
};
export const isPaperId = (v: unknown): v is PaperId => v === "a3" || v === "a4";

export type SheetView = "district" | "centre";
export const SHEET_VIEWS: Record<SheetView, string> = { district: "Whole district", centre: "District centre, close up" };
export const isSheetView = (v: unknown): v is SheetView => v === "district" || v === "centre";
/** Width on the ground of the close-up sheet. Chosen: 1.6 km, so a 25 mm token covers roughly a street block on A3. */
export const CENTRE_VIEW_WIDTH_M = 1600;
/** Token width quoted on the sheet and in the panel when saying how far off a position may be. */
export const NOMINAL_TOKEN_MM = 25;

export const GRID_COLS = 8;
export const GRID_ROWS = 6;

const M_PER_DEG_LAT = 111_320;
const mPerDegLng = (lat: number) => M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

export interface SheetSpec {
  paper: PaperId;
  view: SheetView;
  widthMm: number;
  heightMm: number;
  markMm: number;
  /** Centres of the registration marks: top left, top right, bottom right, bottom left. */
  marks: [XY, XY, XY, XY];
  /** The rectangle the map is drawn in. */
  map: Box;
  /** The strip under the map that holds the title, legend and scale bar. */
  strip: Box;
  /** The ground the map rectangle shows. Its shape matches the rectangle, so the mapping is linear. */
  bounds: Bounds;
  metresPerMm: number;
}

/** The smallest box around rings of [lng, lat] points. */
export function boundsOfRings(rings: LngLat[][]): Bounds | null {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const ring of rings) for (const [x, y] of ring) {
    if (x < west) west = x;
    if (x > east) east = x;
    if (y < south) south = y;
    if (y > north) north = y;
  }
  return Number.isFinite(west) && east > west && north > south ? { west, south, east, north } : null;
}

/** Grow a box about its centre until its shape on the ground is `aspect` (width over height). */
export function fitBounds(b: Bounds, aspect: number): Bounds {
  const lat = (b.south + b.north) / 2, lng = (b.west + b.east) / 2;
  let w = (b.east - b.west) * mPerDegLng(lat), h = (b.north - b.south) * M_PER_DEG_LAT;
  if (w / h < aspect) w = h * aspect;
  else h = w / aspect;
  const dx = w / 2 / mPerDegLng(lat), dy = h / 2 / M_PER_DEG_LAT;
  return { west: lng - dx, east: lng + dx, south: lat - dy, north: lat + dy };
}

/**
 * The sheet for one area: where the marks and the map rectangle sit on the paper, and the ground
 * the rectangle shows. `extent` is the box the map should cover (the simulated district, or the
 * planning area when there is none); the close-up view shows CENTRE_VIEW_WIDTH_M around its centre.
 * The print page and the camera panel both call this, so they agree by construction.
 */
export function sheetSpec(extent: Bounds, paper: PaperId = "a3", view: SheetView = "district"): SheetSpec {
  const { widthMm: W, heightMm: H, markMm: m } = PAPERS[paper];
  const map: Box = { x: 2 * m, y: m / 2, w: W - 4 * m, h: H - 3.5 * m };
  const strip: Box = { x: map.x, y: map.y + map.h + m / 4, w: map.w, h: H - m / 2 - (map.y + map.h + m / 4) };
  let target = extent;
  if (view === "centre") {
    const lat = (extent.south + extent.north) / 2, lng = (extent.west + extent.east) / 2;
    const dx = CENTRE_VIEW_WIDTH_M / 2 / mPerDegLng(lat), dy = 0.5 / M_PER_DEG_LAT;
    target = { west: lng - dx, east: lng + dx, south: lat - dy, north: lat + dy };
  }
  const bounds = fitBounds(target, map.w / map.h);
  const widthM = (bounds.east - bounds.west) * mPerDegLng((bounds.south + bounds.north) / 2);
  return {
    paper, view, widthMm: W, heightMm: H, markMm: m,
    marks: [[m, m], [W - m, m], [W - m, H - m], [m, H - m]],
    map, strip, bounds, metresPerMm: widthM / map.w,
  };
}

/**
 * Sheet millimetres to [lng, lat]. Linear in both axes: across a district near the equator the
 * difference from a true projection is far below the width of a token.
 */
export function sheetToLngLat(s: SheetSpec, p: XY): LngLat {
  return [s.bounds.west + ((p[0] - s.map.x) / s.map.w) * (s.bounds.east - s.bounds.west), s.bounds.north - ((p[1] - s.map.y) / s.map.h) * (s.bounds.north - s.bounds.south)];
}

export function lngLatToSheet(s: SheetSpec, p: LngLat): XY {
  return [s.map.x + ((p[0] - s.bounds.west) / (s.bounds.east - s.bounds.west)) * s.map.w, s.map.y + ((s.bounds.north - p[1]) / (s.bounds.north - s.bounds.south)) * s.map.h];
}

export const onMap = (s: SheetSpec, p: XY) => p[0] >= s.map.x && p[0] <= s.map.x + s.map.w && p[1] >= s.map.y && p[1] <= s.map.y + s.map.h;

/** The printed grid square a sheet position falls in, such as "C4" (columns A to H from the left, rows 1 to 6 from the top). */
export function gridRef(s: SheetSpec, p: XY): string {
  const col = Math.min(GRID_COLS - 1, Math.max(0, Math.floor(((p[0] - s.map.x) / s.map.w) * GRID_COLS)));
  const row = Math.min(GRID_ROWS - 1, Math.max(0, Math.floor(((p[1] - s.map.y) / s.map.h) * GRID_ROWS)));
  return `${String.fromCharCode(65 + col)}${row + 1}`;
}

// ---- Reading a frame -------------------------------------------------------------------------

type Corners = [XY, XY, XY, XY];

const cross = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const polygonArea = (pts: XY[]) => Math.abs(pts.reduce((s, p, i) => s + p[0] * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * p[1], 0)) / 2;

/** Convex hull (Andrew's monotone chain). With y pointing down, as in an image, the points come out clockwise as seen on screen. */
function convexHull(points: XY[]): XY[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const half = (list: XY[]) => {
    const out: XY[] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half(pts.reverse())];
}

/**
 * Put four or more candidate mark centres in sheet order: top left, top right, bottom right,
 * bottom left. A stray blob of the mark colour inside the sheet is dropped (it is not on the
 * hull); with one outside, the four hull points enclosing the most area are kept.
 *
 * The four marks are identical, so which one is "top left" cannot be read from the picture. The
 * mark nearest the picture's top-left corner is taken as the sheet's top left, which holds when
 * the sheet's title faces the camera's lower edge; `quarterTurns` rotates that choice for a camera
 * on another side of the table.
 */
export function orderCorners(points: XY[], quarterTurns = 0): Corners | null {
  let hull = convexHull(points);
  if (hull.length < 4) return null;
  if (hull.length > 4) {
    let best: XY[] | null = null, bestArea = 0;
    const n = hull.length;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) {
      const quad = [hull[a], hull[b], hull[c], hull[d]];
      const area = polygonArea(quad);
      if (area > bestArea) [best, bestArea] = [quad, area];
    }
    if (!best) return null;
    hull = best;
  }
  let start = 0;
  for (let i = 1; i < 4; i++) if (hull[i][0] + hull[i][1] < hull[start][0] + hull[start][1]) start = i;
  start = (start + (((quarterTurns % 4) + 4) % 4)) % 4;
  return [hull[start], hull[(start + 1) % 4], hull[(start + 2) % 4], hull[(start + 3) % 4]];
}

export interface TokenReading {
  kind: TokenKind;
  /** Centre in the picture, in pixels. */
  image: XY;
  /** Centre on the sheet, in millimetres. */
  sheet: XY;
  lngLat: LngLat;
  areaPx: number;
  box: [number, number, number, number];
}

export type RefusalReason = "marks_missing" | "marks_in_a_line" | "sheet_too_small";

export type FrameReading =
  | {
      ok: true;
      corners: Corners;
      cornersFrom: "marks" | "manual";
      /** Picture pixels to sheet millimetres, and back. */
      toSheet: Homography;
      toImage: Homography;
      /** Tokens on the map rectangle. */
      tokens: TokenReading[];
      /** Token-coloured blobs off the map rectangle (the legend, something beside the sheet): not read. */
      offMap: number;
      markBlobs: Blob[];
    }
  | { ok: false; reason: RefusalReason; marksFound: number; markBlobs: Blob[]; message: string };

export interface ReadOptions {
  /** Four points clicked on the picture, in sheet order (top left, top right, bottom right, bottom left), used instead of the detected marks. */
  manualCorners?: XY[] | null;
  /** Quarter turns applied to the automatic choice of "top left" (see orderCorners). */
  quarterTurns?: number;
}

/**
 * Read one frame: the four marks, the mapping onto the sheet, and every token on the map
 * rectangle with its place on the ground. Refuses, with the reason, when the marks cannot be
 * found: a position worked out from three marks or from marks in a line would be a guess.
 */
export function readFrame(frame: Frame, sheet: SheetSpec, profile: ColourProfile = DEFAULT_PROFILE, opts: ReadOptions = {}): FrameReading {
  const blobs = findBlobs(labelPixels(frame, profile), frame.width, frame.height);
  const markBlobs = blobs.filter((b) => b.cls === "mark");
  const refuse = (reason: RefusalReason, message: string): FrameReading => ({ ok: false, reason, marksFound: markBlobs.length, markBlobs, message });

  let corners: Corners | null;
  const manual = opts.manualCorners?.length === 4 ? (opts.manualCorners as Corners) : null;
  if (manual) corners = manual;
  else {
    if (markBlobs.length < 4) return refuse("marks_missing", `${markBlobs.length} of the 4 corner marks found. All four must be in view and uncovered.`);
    corners = orderCorners(markBlobs.map((b) => b.centre), opts.quarterTurns);
    if (!corners) return refuse("marks_in_a_line", "The corner marks found do not form a four-sided shape.");
  }
  if (polygonArea(corners) < MIN_SHEET_AREA_FRACTION * frame.width * frame.height) return refuse("sheet_too_small", "The sheet is too small in the picture. Move the camera closer.");
  const toSheet = solveHomography(corners, sheet.marks);
  const toImage = solveHomography(sheet.marks, corners);
  if (!toSheet || !toImage) return refuse("marks_in_a_line", "The four corners are in a line, so positions cannot be worked out.");

  const tokens: TokenReading[] = [];
  let offMap = 0;
  for (const b of blobs) {
    if (b.cls === "mark") continue;
    const at = applyHomography(toSheet, b.centre);
    if (!onMap(sheet, at)) { offMap++; continue; }
    tokens.push({ kind: b.cls, image: b.centre, sheet: at, lngLat: sheetToLngLat(sheet, at), areaPx: b.area, box: b.box });
  }
  return { ok: true, corners, cornersFrom: manual ? "manual" : "marks", toSheet, toImage, tokens, offMap, markBlobs };
}

// ---- Keeping only tokens that stay put -------------------------------------------------------

export interface Track {
  id: number;
  kind: TokenKind;
  /** Where it first appeared; it must stay within STILL_MM of this. */
  anchor: XY;
  /** Mean position since it appeared, in sheet millimetres. */
  sheet: XY;
  lngLat: LngLat;
  /** Latest centre in the picture. */
  image: XY;
  /** Frames in a row it has been seen at this place. */
  seen: number;
  /** Frames since it was last seen. */
  missed: number;
  /** True once seen PERSIST_FRAMES times in a row without moving. */
  stable: boolean;
}

export interface TrackerState { tracks: Track[]; nextId: number }

export const emptyTracker = (nextId = 1): TrackerState => ({ tracks: [], nextId });

/**
 * Fold one successful frame reading into the tracker. A token counts only after it has been seen
 * in the same place PERSIST_FRAMES times in a row; one that moves starts again; one that has
 * settled survives MISS_FRAMES unseen frames, so a hand reaching across does not remove it.
 * Call only with frames that were read (FrameReading.ok); a refused frame carries no information.
 */
export function stepTracker(state: TrackerState, tokens: TokenReading[], sheet: SheetSpec): TrackerState {
  const free = tokens.map((_, i) => i);
  const tracks: Track[] = [];
  let nextId = state.nextId;
  // Settled tokens claim their detections first, so a new arrival beside one cannot take it.
  const order = [...state.tracks].sort((a, b) => Number(b.stable) - Number(a.stable));
  for (const t of order) {
    let pick = -1, best = STILL_MM;
    for (let k = 0; k < free.length; k++) {
      const d = tokens[free[k]];
      if (d.kind !== t.kind) continue;
      const dist = Math.hypot(d.sheet[0] - t.anchor[0], d.sheet[1] - t.anchor[1]);
      if (dist <= best) [pick, best] = [k, dist];
    }
    if (pick >= 0) {
      const d = tokens[free.splice(pick, 1)[0]];
      const seen = t.seen + 1;
      const at: XY = [t.sheet[0] + (d.sheet[0] - t.sheet[0]) / seen, t.sheet[1] + (d.sheet[1] - t.sheet[1]) / seen];
      tracks.push({ ...t, sheet: at, lngLat: sheetToLngLat(sheet, at), image: d.image, seen, missed: 0, stable: t.stable || seen >= PERSIST_FRAMES });
    } else if (t.stable && t.missed < MISS_FRAMES) tracks.push({ ...t, missed: t.missed + 1 });
    // A token that had not settled and is not seen again is forgotten at once.
  }
  for (const i of free) {
    const d = tokens[i];
    tracks.push({ id: nextId++, kind: d.kind, anchor: d.sheet, sheet: d.sheet, lngLat: d.lngLat, image: d.image, seen: 1, missed: 0, stable: PERSIST_FRAMES <= 1 });
  }
  tracks.sort((a, b) => a.id - b.id);
  return { tracks, nextId };
}

export const stableTracks = (state: TrackerState) => state.tracks.filter((t) => t.stable);

/** The live count as one sentence, which is also what a screen reader hears. */
export function tokenSummary(tracks: Pick<Track, "kind">[]): string {
  if (!tracks.length) return "No tokens seen on the map yet.";
  const parts = TOKEN_COLOURS.map((c) => [tracks.filter((t) => t.kind === c.kind).length, c.noun] as const).filter(([n]) => n > 0).map(([n, noun]) => `${n} ${noun}`);
  return `Tokens seen: ${parts.join(", ")}.`;
}
