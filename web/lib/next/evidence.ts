// Evidence integrity checks for site photos. Pure code: no network, no file system, no model, no DOM.
// Image bytes or decoded pixels in, findings out. Runs in Node and in the browser (it imports only
// other pure modules), so the same checks can run before an upload and again on the server.
//
// What is here:
//   • fingerprints: SHA-256 of the bytes (exact copies) and a 64-bit difference hash (near copies)
//   • reuse checks against fingerprints recorded earlier
//   • capture-context checks: capture time, position, EXIF presence
//   • recapture signals ("a photograph of a screen"): pixel heuristics, weak, for a person to look at
//
// Every check answers "pass", "flag" or "not_available" with a plain reason. Only the two reuse
// checks can block a photo. Everything else is a flag for a person and never fails a photo by itself.
//
// Decoding is not done here. On the server, lib/next/evidenceServer.ts decodes with sharp; in the
// browser, pass a canvas ImageData (RGBA) straight in as `Pixels`.

import type { ModifierGeometry } from "@/lib/compass/world/types";
import { pointInRing, toXY, type LngLat } from "./geo";
import { dHashFromGrey, hashDistance } from "./pay/rules";

// ---- Assumed constants ---------------------------------------------------------------------------
// Every value in this block is an ASSUMPTION, not a calibrated figure. None has been tuned against
// a labelled set of real site photos. They are kept together so they can be reviewed and changed.

export const EVIDENCE = {
  /** Photos are analysed at no more than this many pixels on the long side. */
  analysisMaxSidePx: 512,
  /**
   * Two difference hashes at or under this Hamming distance (of 64 bits) are treated as the same
   * photo. Chosen from the distances printed by scripts/verify-next-evidence.ts on generated test
   * images: re-encoded and resized copies measured 0 to 1 bits and copies cropped by 2% up to 5 bits,
   * while different images measured 20 bits or more. 8 sits between the two groups, nearer the
   * copies. No real site photos were available to measure, so this needs re-measuring on real ones.
   */
  nearDuplicateMaxDistance: 8,
  /** A capture time more than this long before the submission is flagged. */
  captureWindowHours: 24,
  /** A capture time later than the submission by more than this is flagged (clock drift allowance). */
  captureFutureToleranceMinutes: 10,
  /** EXIF times usually carry no time zone; this much is allowed either way when none is given. */
  exifTimezoneSlackHours: 14,
  /** A position further than this from the planned change is flagged. Same figure as the paid check's site radius. */
  gpsToleranceM: 150,
  /** A position reported with a worse accuracy than this cannot be checked. */
  gpsMaxAccuracyM: 100,
  recapture: {
    /** Width of the strip inspected along each edge, as a share of that side. */
    borderShare: 0.04,
    /** A strip whose grey levels vary by no more than this (standard deviation, 0 to 255) is "uniform". */
    borderMaxStd: 6,
    /** Uniform strips are only meaningful when the rest of the picture has at least this much variation. */
    contentMinStd: 14,
    /** How many of the four edges must be uniform for the border signal. */
    bordersNeeded: 3,
    /** Pixel offsets searched for a repeating fine pattern. 8 is skipped: JPEG blocks repeat every 8 pixels. */
    periodLags: [3, 4, 5, 6, 7, 9, 10, 11, 12],
    /** How far the share of fine detail repeating at one offset must stand above the typical offset for the pattern signal to fire. */
    periodMinCorrelation: 0.3,
    /** Fine detail weaker than this (mean square, grey levels) is too little to judge a pattern. */
    periodMinEnergy: 4,
    /** Mean colour difference between pixels two apart, under which a picture has "very low colour noise". */
    chromaMaxNoise: 0.9,
    /** Weights of the three signals. The score is their sum for the signals that fired. */
    weights: { pattern: 0.5, border: 0.35, chroma: 0.15 },
    /** From this score the photo is flagged for a person. */
    flagScore: 0.5,
  },
} as const;

// ---- Findings ------------------------------------------------------------------------------------

export type CheckResult = "pass" | "flag" | "not_available";
export type IntegrityCheckId = "exact_duplicate" | "near_duplicate" | "capture_time" | "location" | "exif" | "recapture";

export interface IntegrityCheck {
  id: IntegrityCheckId;
  label: string;
  result: CheckResult;
  reason: string;
  /** True when a flag from this check means the photo cannot be used (reuse checks only). */
  blocks: boolean;
  /** True for checks that are rough pixel heuristics. Shown as such; never more than a flag. */
  heuristic?: boolean;
}

export const CHECK_RESULT_WORDS: Record<CheckResult, string> = { pass: "Pass", flag: "Flag", not_available: "Not available" };

const check = (id: IntegrityCheckId, label: string, result: CheckResult, reason: string, extra: Partial<IntegrityCheck> = {}): IntegrityCheck => ({ id, label, result, reason, blocks: false, ...extra });

/** Checks that stop the photo being used at all. */
export const blockingChecks = (checks: readonly IntegrityCheck[]) => checks.filter((c) => c.blocks && c.result === "flag");
/** Checks a person should look at before the photo is relied on. */
export const flaggedChecks = (checks: readonly IntegrityCheck[]) => checks.filter((c) => !c.blocks && c.result === "flag");

// ---- Pixels --------------------------------------------------------------------------------------

/** Decoded pixels, row by row. 3 channels (RGB), 4 (RGBA, as a canvas ImageData) or 1 (grey). */
export interface Pixels {
  width: number;
  height: number;
  channels: 1 | 3 | 4;
  data: Uint8Array | Uint8ClampedArray;
}

export interface Grey {
  width: number;
  height: number;
  data: Uint8Array;
}

const validPixels = (p: Pixels) => Number.isInteger(p.width) && Number.isInteger(p.height) && p.width > 0 && p.height > 0 && p.data.length >= p.width * p.height * p.channels;

/** Luma (Rec. 601) of each pixel. */
export function toGrey(p: Pixels): Grey {
  if (!validPixels(p)) return { width: 0, height: 0, data: new Uint8Array(0) };
  const n = p.width * p.height, out = new Uint8Array(n);
  if (p.channels === 1) out.set(p.data.subarray(0, n));
  else for (let i = 0, o = 0; i < n; i++, o += p.channels) out[i] = Math.round(0.299 * p.data[o] + 0.587 * p.data[o + 1] + 0.114 * p.data[o + 2]);
  return { width: p.width, height: p.height, data: out };
}

/** Shrink a grey image to w×h by averaging the pixels that fall in each cell. */
export function resizeGrey(g: Grey, w: number, h: number): Grey {
  const out = new Uint8Array(w * h);
  if (!g.width || !g.height) return { width: w, height: h, data: out };
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * g.height) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * g.height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * g.width) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * g.width) / w));
      let sum = 0, count = 0;
      for (let yy = y0; yy < y1 && yy < g.height; yy++) for (let xx = x0; xx < x1 && xx < g.width; xx++) {
        sum += g.data[yy * g.width + xx];
        count++;
      }
      out[y * w + x] = count ? Math.round(sum / count) : 0;
    }
  }
  return { width: w, height: h, data: out };
}

// ---- Fingerprints --------------------------------------------------------------------------------

/**
 * Difference hash: the picture is reduced to 9×8 grey cells and each of the 64 bits says whether a
 * cell is darker than the one to its right. Survives resizing and re-encoding; "" when there are no pixels.
 */
export function differenceHash(p: Pixels): string {
  const g = toGrey(p);
  if (!g.width) return "";
  return dHashFromGrey(resizeGrey(g, 9, 8).data);
}

/** Hamming distance between two difference hashes (0 to 64; Infinity when either is missing). */
export const hashHamming = (a: string, b: string): number => hashDistance(a, b);

/** SHA-256 of the bytes as lower-case hex. Uses the platform's Web Crypto (Node 18+ and browsers). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (!subtle) throw new Error("SHA-256 is not available in this environment");
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const digest = new Uint8Array(await subtle.digest("SHA-256", copy.buffer));
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export interface Fingerprint {
  sha256: string;
  dhash: string;
}

export async function fingerprint(bytes: Uint8Array, pixels: Pixels | null): Promise<Fingerprint> {
  return { sha256: await sha256Hex(bytes), dhash: pixels ? differenceHash(pixels) : "" };
}

// ---- Reuse ---------------------------------------------------------------------------------------

/** One photo seen before, as the hash record keeps it. No image and no personal detail is kept. */
export interface HashRecord extends Fingerprint {
  /** What the photo was submitted for, e.g. "contract:<id>" or "check:<id>". */
  scope: string;
  /** Visit number within that scope, when it has visits. */
  visit?: number;
  /** A stable, non-reversible tag for who submitted it (never an email address). */
  by?: string;
  at: string;
  /** Where in the scope the photo sits (e.g. "attempt:2"), so a record can recognise itself. */
  ref?: string;
}

export interface ReuseContext {
  scope: string;
  visit?: number;
  by?: string;
  /** Records to leave out: the photo's own earlier record, when it is being referred to again. */
  ignore?: (r: HashRecord) => boolean;
}

function whereUsed(r: HashRecord, ctx: ReuseContext): string {
  const who = ctx.by && r.by && ctx.by !== r.by ? " by a different submitter" : "";
  if (r.scope !== ctx.scope) return `for a different contract or check${who}`;
  if (r.visit != null && ctx.visit != null && r.visit !== ctx.visit) return `for visit ${r.visit} of this one${who}`;
  return `earlier for this one${who}`;
}

/**
 * Has this photo, or one that looks the same, been used before? Two checks, both blocking:
 * an exact copy (same SHA-256) and a near copy (difference hash within EVIDENCE.nearDuplicateMaxDistance).
 */
export function reuseChecks(candidate: Fingerprint, earlier: readonly HashRecord[], ctx: ReuseContext): IntegrityCheck[] {
  const pool = ctx.ignore ? earlier.filter((r) => !ctx.ignore!(r)) : earlier;
  const exact = pool.find((r) => r.sha256 === candidate.sha256);
  const out: IntegrityCheck[] = [
    exact
      ? check("exact_duplicate", "Not an exact copy", "flag", `These exact bytes were submitted ${whereUsed(exact, ctx)}.`, { blocks: true })
      : check("exact_duplicate", "Not an exact copy", "pass", pool.length ? `No earlier photo has the same bytes (${pool.length} compared).` : "No earlier photo to compare with."),
  ];
  if (!candidate.dhash) {
    out.push(check("near_duplicate", "Not a near copy", "not_available", "The picture could not be decoded, so it could not be compared by appearance."));
    return out;
  }
  let nearest: HashRecord | null = null, best = Infinity;
  for (const r of pool) {
    if (r === exact) continue;
    const d = hashHamming(r.dhash, candidate.dhash);
    if (d < best) {
      best = d;
      nearest = r;
    }
  }
  if (nearest && best <= EVIDENCE.nearDuplicateMaxDistance) out.push(check("near_duplicate", "Not a near copy", "flag", `This looks the same as a photo submitted ${whereUsed(nearest, ctx)} (${best} of 64 hash bits differ; the limit is ${EVIDENCE.nearDuplicateMaxDistance}).`, { blocks: true }));
  else out.push(check("near_duplicate", "Not a near copy", "pass", Number.isFinite(best) ? `The closest earlier photo differs in ${best} of 64 hash bits (more than ${EVIDENCE.nearDuplicateMaxDistance}).` : "No earlier photo to compare with."));
  return out;
}

// ---- EXIF (JPEG only, read-only, minimal) ----------------------------------------------------------

export interface ExifInfo {
  present: boolean;
  /** "YYYY-MM-DDTHH:MM:SS", local to wherever the camera was, unless `offset` is set. */
  capturedAt?: string;
  /** "+08:00" style offset, when the file states one. */
  offset?: string;
  gps?: { lng: number; lat: number };
}

/**
 * Reads the capture time and position from a JPEG's EXIF block, if it has one. Only the three
 * fields the context checks use are read. Anything malformed is treated as absent.
 */
export function readExif(bytes: Uint8Array): ExifInfo {
  try {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return { present: false };
    let p = 2;
    while (p + 4 <= bytes.length && bytes[p] === 0xff) {
      const marker = bytes[p + 1], len = (bytes[p + 2] << 8) | bytes[p + 3];
      if (marker === 0xda || marker === 0xd9 || len < 2) break;
      if (marker === 0xe1 && len >= 8 && bytes[p + 4] === 0x45 && bytes[p + 5] === 0x78 && bytes[p + 6] === 0x69 && bytes[p + 7] === 0x66) return parseTiff(bytes.subarray(p + 10, p + 2 + len));
      p += 2 + len;
    }
  } catch {
    /* malformed: treat as absent */
  }
  return { present: false };
}

function parseTiff(t: Uint8Array): ExifInfo {
  if (t.length < 8) return { present: false };
  const le = t[0] === 0x49 && t[1] === 0x49;
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return { present: false };
  const u16 = (o: number) => (o + 2 > t.length ? 0 : le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
  const u32 = (o: number) => (o + 4 > t.length ? 0 : (le ? t[o] | (t[o + 1] << 8) | (t[o + 2] << 16) | (t[o + 3] << 24) : (t[o] << 24) | (t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]) >>> 0);
  type Entry = { type: number; count: number; valueAt: number };
  const dir = (at: number): Map<number, Entry> => {
    const m = new Map<number, Entry>();
    if (!at || at + 2 > t.length) return m;
    const n = Math.min(u16(at), 200);
    for (let i = 0; i < n; i++) {
      const e = at + 2 + i * 12;
      if (e + 12 > t.length) break;
      const type = u16(e + 2), count = u32(e + 4);
      const size = ([0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8][type] ?? 1) * count;
      m.set(u16(e), { type, count, valueAt: size <= 4 ? e + 8 : u32(e + 8) });
    }
    return m;
  };
  const ascii = (e: Entry | undefined) => {
    if (!e || e.type !== 2 || e.valueAt + e.count > t.length) return "";
    let s = "";
    for (let i = 0; i < e.count && t[e.valueAt + i] !== 0; i++) s += String.fromCharCode(t[e.valueAt + i]);
    return s.trim();
  };
  const rationals = (e: Entry | undefined, n: number): number[] | null => {
    if (!e || e.type !== 5 || e.count < n || e.valueAt + n * 8 > t.length) return null;
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const den = u32(e.valueAt + i * 8 + 4);
      if (!den) return null;
      out.push(u32(e.valueAt + i * 8) / den);
    }
    return out;
  };

  const ifd0 = dir(u32(4));
  const info: ExifInfo = { present: ifd0.size > 0 };
  const exifAt = ifd0.get(0x8769), gpsAt = ifd0.get(0x8825);
  const sub = exifAt ? dir(u32(exifAt.valueAt)) : new Map<number, Entry>();
  const when = ascii(sub.get(0x9003)) || ascii(sub.get(0x9004)) || ascii(ifd0.get(0x0132));
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(when);
  if (m && m[1] !== "0000") info.capturedAt = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  const off = ascii(sub.get(0x9011)) || ascii(sub.get(0x9010));
  if (/^[+-]\d{2}:\d{2}$/.test(off)) info.offset = off;
  if (gpsAt) {
    const g = dir(u32(gpsAt.valueAt));
    const lat = rationals(g.get(2), 3), lng = rationals(g.get(4), 3);
    const latRef = ascii(g.get(1)).toUpperCase(), lngRef = ascii(g.get(3)).toUpperCase();
    if (lat && lng) {
      const la = (lat[0] + lat[1] / 60 + lat[2] / 3600) * (latRef === "S" ? -1 : 1);
      const lo = (lng[0] + lng[1] / 60 + lng[2] / 3600) * (lngRef === "W" ? -1 : 1);
      if (Math.abs(la) <= 90 && Math.abs(lo) <= 180 && !(la === 0 && lo === 0)) info.gps = { lng: lo, lat: la };
    }
  }
  return info;
}

// ---- Capture context -----------------------------------------------------------------------------

export interface CaptureContext {
  /** When the server received the photo. */
  submittedAt: string | Date;
  /** When the photo says it was taken: an ISO time, or an EXIF-style local time without a zone. */
  capturedAt?: string | null;
  /** True when `capturedAt` carries its own offset or is a UTC instant; false for a bare local time. */
  capturedAtHasZone?: boolean;
  /** Where the time came from, for the reason text. */
  capturedAtSource?: "exif" | "device";
  /** Position of the device at capture, when one was supplied. */
  gps?: { lng: number; lat: number; accuracyM?: number | null } | null;
  gpsSource?: "device" | "exif";
  /** Geometry of the planned change, when the caller has it. */
  geometry?: ModifierGeometry | null;
  /** Whether the uploaded bytes carry EXIF. Null when it could not be determined. */
  exifPresent?: boolean | null;
}

const fmtDist = (m: number) => (m >= 10_000 ? `${Math.round(m / 1000)} km` : `${Math.round(m)} m`);
const fmtHours = (h: number) => (h >= 48 ? `${Math.round(h / 24)} days` : h >= 1 ? `${Math.round(h)} h` : `${Math.max(1, Math.round(h * 60))} min`);

/** Distance in metres from a position to the nearest part of a planned change; 0 inside a zone. */
export function distanceToGeometryM(p: LngLat, g: ModifierGeometry): number {
  const seg = (a: LngLat, b: LngLat) => {
    const A = toXY(a, p), B = toXY(b, p);
    const dx = B[0] - A[0], dy = B[1] - A[1], len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(A[0] * dx + A[1] * dy) / len2));
    return Math.hypot(A[0] + t * dx, A[1] + t * dy);
  };
  const along = (line: LngLat[]) => {
    let best = Infinity;
    if (line.length === 1) best = seg(line[0], line[0]);
    for (let i = 0; i + 1 < line.length; i++) best = Math.min(best, seg(line[i], line[i + 1]));
    return best;
  };
  if (g.type === "Point") return seg(g.coordinates, g.coordinates);
  if (g.type === "LineString") return along(g.coordinates);
  const outer = g.coordinates[0] ?? [];
  if (outer.length >= 3 && pointInRing(p, outer)) return 0;
  return g.coordinates.reduce((best, ring) => Math.min(best, along(ring)), Infinity);
}

/**
 * Capture time, position and EXIF presence. None of these can block a photo: a missing value is
 * "not available", and a value outside its window is a flag for a person.
 */
export function contextChecks(ctx: CaptureContext): IntegrityCheck[] {
  const out: IntegrityCheck[] = [];
  const submitted = ctx.submittedAt instanceof Date ? ctx.submittedAt.getTime() : Date.parse(ctx.submittedAt);

  // Capture time
  const raw = typeof ctx.capturedAt === "string" ? ctx.capturedAt.trim() : "";
  const zoned = ctx.capturedAtHasZone ?? /(Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const captured = raw ? Date.parse(zoned ? raw : `${raw}Z`) : NaN;
  const source = ctx.capturedAtSource === "exif" ? "the photo's own metadata" : "the device";
  if (!raw) out.push(check("capture_time", "Taken recently", "not_available", "No capture time came with the photo."));
  else if (!Number.isFinite(captured) || !Number.isFinite(submitted)) out.push(check("capture_time", "Taken recently", "not_available", "The capture time could not be read."));
  else {
    const slackH = zoned ? 0 : EVIDENCE.exifTimezoneSlackHours;
    const ageH = (submitted - captured) / 3_600_000;
    const zoneNote = zoned ? "" : ` (no time zone was given, so ${EVIDENCE.exifTimezoneSlackHours} h either way is allowed)`;
    if (ageH > EVIDENCE.captureWindowHours + slackH) out.push(check("capture_time", "Taken recently", "flag", `According to ${source} it was taken about ${fmtHours(ageH)} before it was sent; the window is ${EVIDENCE.captureWindowHours} h${zoneNote}.`));
    else if (-ageH > EVIDENCE.captureFutureToleranceMinutes / 60 + slackH) out.push(check("capture_time", "Taken recently", "flag", `According to ${source} it was taken about ${fmtHours(-ageH)} after it was sent, which a correct clock cannot produce${zoneNote}.`));
    else out.push(check("capture_time", "Taken recently", "pass", `According to ${source} it was taken within the ${EVIDENCE.captureWindowHours} h window before it was sent${zoneNote}.`));
  }

  // Position
  const g = ctx.gps;
  const gpsOk = !!g && Number.isFinite(g.lng) && Number.isFinite(g.lat) && Math.abs(g.lng) <= 180 && Math.abs(g.lat) <= 90;
  const from = ctx.gpsSource === "exif" ? "The position in the photo's metadata" : "The device's position";
  if (!gpsOk) out.push(check("location", "Taken at the site", "not_available", "No position came with the photo."));
  else if (!ctx.geometry) out.push(check("location", "Taken at the site", "not_available", "The location of the planned change was not supplied, so the position could not be compared."));
  else if (g!.accuracyM != null && Number.isFinite(g!.accuracyM) && g!.accuracyM > EVIDENCE.gpsMaxAccuracyM) out.push(check("location", "Taken at the site", "not_available", `${from} is only accurate to ${Math.round(g!.accuracyM)} m, too coarse to compare.`));
  else {
    const d = distanceToGeometryM([g!.lng, g!.lat], ctx.geometry);
    out.push(d <= EVIDENCE.gpsToleranceM
      ? check("location", "Taken at the site", "pass", `${from} is ${fmtDist(d)} from the planned change (within ${EVIDENCE.gpsToleranceM} m).`)
      : check("location", "Taken at the site", "flag", `${from} is ${fmtDist(d)} from the planned change; the tolerance is ${EVIDENCE.gpsToleranceM} m.`));
  }

  // EXIF presence: a weak signal. Many genuine uploads have none, so absence is never a flag.
  if (ctx.exifPresent == null) out.push(check("exif", "Camera metadata", "not_available", "Whether the file carries camera metadata could not be determined."));
  else if (ctx.exifPresent) out.push(check("exif", "Camera metadata", "pass", "The file carries camera metadata. This is a weak signal: metadata can be edited."));
  else out.push(check("exif", "Camera metadata", "not_available", "The file carries no camera metadata. That is common for photos resized or sent through an app, and is not held against it."));
  return out;
}

/** Capture details sent along with an upload. Supplied by the uploader's device, so they are claims, not facts. */
export interface CaptureMeta {
  capturedAt: string | null;
  capturedAtSource: "exif" | "device";
  gps: { lng: number; lat: number; accuracyM: number | null } | null;
  gpsSource: "device" | "exif";
}

/** Read capture details from a request. Anything malformed is dropped. */
export function parseCaptureMeta(raw: unknown): CaptureMeta {
  const r = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, any>;
  const t = typeof r.capturedAt === "string" && r.capturedAt.length <= 40 && Number.isFinite(Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(r.capturedAt) ? r.capturedAt : `${r.capturedAt}Z`)) ? r.capturedAt : null;
  const g = r.gps;
  const gps = g && typeof g === "object" && Number.isFinite(g.lng) && Number.isFinite(g.lat) && Math.abs(g.lng) <= 180 && Math.abs(g.lat) <= 90 ? { lng: Number(g.lng), lat: Number(g.lat), accuracyM: Number.isFinite(g.accuracyM) ? Math.max(0, Number(g.accuracyM)) : null } : null;
  return { capturedAt: t, capturedAtSource: r.capturedAtSource === "exif" ? "exif" : "device", gps, gpsSource: r.gpsSource === "exif" ? "exif" : "device" };
}

/**
 * The context for the checks, from what came with the upload and what the bytes themselves say.
 * The file's own EXIF time is preferred over a time the device reported; a position the device
 * reported is preferred over one written in the file.
 */
export function captureContext(input: { submittedAt: string | Date; meta?: CaptureMeta | null; exif?: ExifInfo | null; exifPresent?: boolean | null; geometry?: ModifierGeometry | null }): CaptureContext {
  const { meta, exif } = input;
  const fromExif = exif?.capturedAt ? { capturedAt: exif.offset ? `${exif.capturedAt}${exif.offset}` : exif.capturedAt, capturedAtHasZone: !!exif.offset, capturedAtSource: "exif" as const } : null;
  const time = fromExif ?? (meta?.capturedAt ? { capturedAt: meta.capturedAt, capturedAtSource: meta.capturedAtSource } : {});
  const gps = meta?.gps ? { gps: meta.gps, gpsSource: meta.gpsSource } : exif?.gps ? { gps: { ...exif.gps, accuracyM: null }, gpsSource: "exif" as const } : { gps: null };
  return { submittedAt: input.submittedAt, ...time, ...gps, geometry: input.geometry ?? null, exifPresent: input.exifPresent ?? exif?.present ?? null };
}

// ---- Recapture signals ---------------------------------------------------------------------------

export interface RecaptureSignal {
  id: "pattern" | "border" | "chroma";
  label: string;
  /** The measured value, in the unit of its threshold. */
  value: number;
  threshold: number;
  fired: boolean;
}

export interface RecaptureSignals {
  /** 0 to 1: the summed weights of the signals that fired. A heuristic, not a probability. */
  score: number;
  signals: RecaptureSignal[];
}

function std(values: number[] | Uint8Array, mean?: number): { mean: number; std: number } {
  const n = values.length;
  if (!n) return { mean: 0, std: 0 };
  let s = 0;
  for (let i = 0; i < n; i++) s += values[i];
  const m = mean ?? s / n;
  let v = 0;
  for (let i = 0; i < n; i++) v += (values[i] - m) ** 2;
  return { mean: m, std: Math.sqrt(v / n) };
}

/** How far the most repeated pixel offset stands out from the typical one, across or down (0 = no repeating pattern). */
function repeatingPattern(g: Grey): { correlation: number; energy: number } {
  const { width: w, height: h, data } = g;
  const R = EVIDENCE.recapture;
  if (w < 48 || h < 48) return { correlation: 0, energy: 0 };
  // Fine detail: each pixel minus the mean of its four neighbours.
  const hp = new Float32Array(w * h);
  let energy = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const v = data[i] - (data[i - 1] + data[i + 1] + data[i - w] + data[i + w]) / 4;
    hp[i] = v;
    energy += v * v;
  }
  const meanEnergy = energy / ((w - 2) * (h - 2));
  if (meanEnergy < R.periodMinEnergy) return { correlation: 0, energy: meanEnergy };
  // How much of the fine detail repeats at each offset. Long edges and compression make every
  // offset correlate a little, so what counts is how far one offset stands out from the typical one.
  const lags: number[] = [];
  for (let lag = 2; lag <= Math.max(...R.periodLags) + 1; lag++) lags.push(lag);
  const across: number[] = [], down: number[] = [];
  for (const lag of lags) {
    let a = 0, d = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1 - lag; x++) a += hp[y * w + x] * hp[y * w + x + lag];
    for (let y = 1; y < h - 1 - lag; y++) for (let x = 1; x < w - 1; x++) d += hp[y * w + x] * hp[(y + lag) * w + x];
    across.push(a / energy);
    down.push(d / energy);
  }
  let best = 0;
  for (const series of [across, down]) {
    const typical = [...series].sort((x, y) => x - y)[Math.floor(series.length / 2)];
    for (let i = 0; i < lags.length; i++) if ((R.periodLags as readonly number[]).includes(lags[i])) best = Math.max(best, series[i] - typical);
  }
  return { correlation: best, energy: meanEnergy };
}

/** How many of the four edge strips are flat while the middle of the picture is not. */
function uniformBorders(g: Grey): number {
  const { width: w, height: h, data } = g;
  const R = EVIDENCE.recapture;
  const bx = Math.max(3, Math.round(w * R.borderShare)), by = Math.max(3, Math.round(h * R.borderShare));
  if (w < 6 * bx || h < 6 * by) return 0;
  const strip = (x0: number, y0: number, x1: number, y1: number) => {
    const v: number[] = [];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) v.push(data[y * w + x]);
    return std(v);
  };
  const middle = strip(2 * bx, 2 * by, w - 2 * bx, h - 2 * by);
  if (middle.std < R.contentMinStd) return 0;
  const edges = [strip(0, 0, w, by), strip(0, h - by, w, h), strip(0, 0, bx, h), strip(w - bx, 0, w, h)];
  return edges.filter((e) => e.std <= R.borderMaxStd).length;
}

/** Mean difference of the colour channels (red minus green, blue minus green) between pixels two apart. */
function chromaNoise(p: Pixels): number | null {
  if (p.channels === 1 || !validPixels(p) || p.width < 3) return null;
  const c = p.channels;
  let sum = 0, n = 0;
  // Two pixels apart, because JPEG commonly stores colour at half resolution and adjacent pixels then share it.
  for (let y = 0; y < p.height; y++) for (let x = 0; x + 2 < p.width; x++) {
    const o = (y * p.width + x) * c, q = o + 2 * c;
    sum += Math.abs(p.data[o] - p.data[o + 1] - (p.data[q] - p.data[q + 1])) + Math.abs(p.data[o + 2] - p.data[o + 1] - (p.data[q + 2] - p.data[q + 1]));
    n += 2;
  }
  return n ? sum / n : null;
}

/**
 * Cheap pixel signals that a picture may be a photograph of a screen or a print rather than of a
 * place: a fine repeating pattern (pixel grid, moiré), flat borders on most sides (a bezel or page
 * edge), and very little colour noise. HEURISTIC: these fire on some genuine photos (fences,
 * louvres, tiles, a picture framed by a dark doorway) and miss many recaptures. They exist to
 * bring a photo to a person's attention and for nothing else.
 *
 * `p` is the whole picture (it may be resized); `detail`, when given, is a patch of the picture at
 * its original resolution, used for the pattern and colour-noise signals.
 */
export function recaptureSignals(p: Pixels, detail?: Pixels | null): RecaptureSignals {
  const R = EVIDENCE.recapture;
  const g = toGrey(p);
  // Fine patterns and colour noise are read from unresized pixels when the caller has them: resizing
  // both destroys a real pixel grid and can leave a regular pattern of its own in noisy pictures.
  const fine = detail && validPixels(detail) ? detail : p;
  const pattern = repeatingPattern(fine === p ? g : toGrey(fine));
  const borders = uniformBorders(g);
  const chroma = chromaNoise(fine);
  const signals: RecaptureSignal[] = [
    { id: "pattern", label: "Fine repeating pattern", value: Math.round(pattern.correlation * 100) / 100, threshold: R.periodMinCorrelation, fired: pattern.correlation >= R.periodMinCorrelation },
    { id: "border", label: "Flat borders", value: borders, threshold: R.bordersNeeded, fired: borders >= R.bordersNeeded },
    { id: "chroma", label: "Very low colour noise", value: chroma == null ? -1 : Math.round(chroma * 100) / 100, threshold: R.chromaMaxNoise, fired: chroma != null && chroma <= R.chromaMaxNoise },
  ];
  const score = signals.reduce((s, x) => s + (x.fired ? R.weights[x.id] : 0), 0);
  return { score: Math.round(score * 100) / 100, signals };
}

export type ScreenAnswer = "yes" | "no" | "unsure";

/**
 * The recapture finding: the pixel score together with what the photo readers answered to "is this
 * a photograph of a screen or a printed image?". Never blocks; a flag means a person should look.
 */
export function recaptureCheck(signals: RecaptureSignals | null, readers: readonly (ScreenAnswer | null)[] = []): IntegrityCheck {
  const label = "Not a photo of a screen or print";
  const saidYes = readers.filter((r) => r === "yes").length;
  const answered = readers.filter((r) => r != null).length;
  const fired = signals ? signals.signals.filter((s) => s.fired).map((s) => s.label.toLowerCase()) : [];
  const pixelFlag = !!signals && signals.score >= EVIDENCE.recapture.flagScore;
  const pixelText = !signals ? "the picture could not be decoded for the pixel signals" : fired.length ? `pixel signals: ${fired.join(", ")} (score ${signals.score}; flagged from ${EVIDENCE.recapture.flagScore})` : "no pixel signal fired";
  const readerText = answered ? `${saidYes} of ${answered} photo readers said it looks like a screen or print` : "no photo reader was asked";
  if (saidYes > 0 || pixelFlag) return check("recapture", label, "flag", `Heuristic. A person should look: ${readerText}; ${pixelText}.`, { heuristic: true });
  if (!signals && !answered) return check("recapture", label, "not_available", "Heuristic. The picture could not be decoded and no photo reader was asked.", { heuristic: true });
  return check("recapture", label, "pass", `Heuristic. ${readerText[0].toUpperCase()}${readerText.slice(1)}; ${pixelText}. A pass here does not prove the photo is original.`, { heuristic: true });
}

// ---- One call --------------------------------------------------------------------------------------

export interface EvidenceInput {
  fingerprint: Fingerprint;
  pixels: Pixels | null;
  /** A patch of the picture at its original resolution, when the caller has one. */
  detail?: Pixels | null;
  context: CaptureContext;
  earlier?: readonly HashRecord[];
  reuse?: ReuseContext;
  /** What each photo reader answered to the screen-or-print question, when readers ran. */
  screenAnswers?: readonly (ScreenAnswer | null)[];
}

/** Every integrity check for one photo, in display order. */
export function integrityChecks(input: EvidenceInput): IntegrityCheck[] {
  const reuse = input.reuse ? reuseChecks(input.fingerprint, input.earlier ?? [], input.reuse) : [];
  return [...reuse, ...contextChecks(input.context), recaptureCheck(input.pixels ? recaptureSignals(input.pixels, input.detail) : null, input.screenAnswers ?? [])];
}
