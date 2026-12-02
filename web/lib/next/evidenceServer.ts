// Server side of the evidence checks: decoding a photo for analysis (sharp) and the hash record.
// Node only. The checks themselves are pure and live in ./evidence.
//
// The hash record keeps one line per photo submitted for a paid check or an outcome contract:
// its two hashes, what it was submitted for, and when. It holds no image and no email address.
// It is one JSON file under .data/evidence (or EVIDENCE_DATA_DIR): right for a single server; a
// deployment with several instances needs a shared store.

import { promises as fs } from "fs";
import path from "path";
import { createHash, randomBytes } from "crypto";
import { EVIDENCE, differenceHash, readExif, type ExifInfo, type Fingerprint, type HashRecord, type Pixels } from "./evidence";

export interface AnalysedPhoto extends Fingerprint {
  /** Pixels at analysis size (long side at most EVIDENCE.analysisMaxSidePx), upright, RGB. */
  pixels: Pixels;
  /** The middle of the picture at its original resolution (at most analysisMaxSidePx on a side), RGB. */
  detail: Pixels;
  widthPx: number;
  heightPx: number;
  hasExif: boolean;
  exif: ExifInfo;
}

/** Decode a photo for the pixel checks and fingerprint it. Throws when the bytes are not a readable image. */
export async function analysePhoto(bytes: Uint8Array): Promise<AnalysedPhoto> {
  const sharp = (await import("sharp")).default;
  const meta = await sharp(bytes, { failOn: "none" }).metadata();
  const { data, info } = await sharp(bytes, { failOn: "none" })
    .rotate()
    .resize(EVIDENCE.analysisMaxSidePx, EVIDENCE.analysisMaxSidePx, { fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixels: Pixels = { width: info.width, height: info.height, channels: info.channels === 1 ? 1 : 3, data: new Uint8Array(data.buffer, data.byteOffset, data.length) };
  const W = meta.width ?? info.width, H = meta.height ?? info.height;
  const dw = Math.min(W, EVIDENCE.analysisMaxSidePx), dh = Math.min(H, EVIDENCE.analysisMaxSidePx);
  const crop = await sharp(bytes, { failOn: "none" })
    .extract({ left: Math.floor((W - dw) / 2), top: Math.floor((H - dh) / 2), width: dw, height: dh })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  const detail: Pixels = { width: crop.info.width, height: crop.info.height, channels: crop.info.channels === 1 ? 1 : 3, data: new Uint8Array(crop.data.buffer, crop.data.byteOffset, crop.data.length) };
  const exif = readExif(bytes);
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    dhash: differenceHash(pixels),
    pixels,
    detail,
    widthPx: meta.width ?? 0,
    heightPx: meta.height ?? 0,
    hasExif: Boolean(meta.exif && meta.exif.length > 0) || exif.present,
    exif,
  };
}

/** A stable tag for a submitter that cannot be turned back into the email address it came from. */
export const submitterTag = (email: string): string => createHash("sha256").update(`helios-evidence:${email.trim().toLowerCase()}`).digest("hex").slice(0, 16);

// ---- Hash record -----------------------------------------------------------------------------------

/** The record is trimmed to its newest entries beyond this many (assumed; a shared store would not need it). */
export const HASH_RECORD_MAX = 20_000;

const dir = () => process.env.EVIDENCE_DATA_DIR || path.join(process.cwd(), ".data", "evidence");
const file = () => path.join(dir(), "hashes.json");

let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn);
  queue = next.catch(() => undefined);
  return next;
}

async function readAll(): Promise<HashRecord[]> {
  try {
    const v = JSON.parse(await fs.readFile(file(), "utf8"));
    return Array.isArray(v) ? v.filter((r) => r && typeof r.sha256 === "string" && typeof r.dhash === "string" && typeof r.scope === "string") : [];
  } catch {
    return [];
  }
}

/** Every photo recorded so far, oldest first. */
export const hashRecords = (): Promise<HashRecord[]> => serial(readAll);

/** Add one photo to the record. A photo already recorded for the same place (scope and ref) is not added twice. */
export const recordHash = (r: HashRecord): Promise<void> =>
  serial(async () => {
    const all = await readAll();
    if (all.some((x) => x.sha256 === r.sha256 && x.scope === r.scope && (x.ref ?? "") === (r.ref ?? ""))) return;
    all.push(r);
    await fs.mkdir(dir(), { recursive: true });
    const tmp = `${file()}.${randomBytes(4).toString("hex")}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(all.slice(-HASH_RECORD_MAX)));
    await fs.rename(tmp, file());
  });
