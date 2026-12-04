// Sizing rules for photos before upload. Pure arithmetic; the resizing itself is in services/photo.ts.

/** Longest side of an uploaded photo, in pixels. */
export const MAX_PHOTO_SIDE = 1280;
/** Largest photo the reports route accepts after downscaling. */
export const MAX_PHOTO_BYTES = 1_500_000;

export interface Size {
  width: number;
  height: number;
}

/** The size that fits inside `maxSide` on its longest side, keeping the shape. Never enlarges. */
export function fitWithin(size: Size, maxSide = MAX_PHOTO_SIDE): Size {
  const w = Math.max(1, Math.round(size.width));
  const h = Math.max(1, Math.round(size.height));
  const longest = Math.max(w, h);
  if (longest <= maxSide) return { width: w, height: h };
  const scale = maxSide / longest;
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** Bytes that a base64 string decodes to. Ignores a data: prefix and whitespace. */
export function base64Bytes(b64: string): number {
  const s = b64.replace(/^data:[^;,]+;base64,/, "").replace(/\s+/g, "");
  if (!s.length) return 0;
  const padding = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  return Math.floor((s.length * 3) / 4) - padding;
}

export interface CompressStep {
  maxSide: number;
  /** JPEG quality, 0 to 1. */
  quality: number;
}

/** Tried in order until the photo is small enough: first lower quality, then fewer pixels. */
export const COMPRESS_LADDER: readonly CompressStep[] = [
  { maxSide: 1280, quality: 0.72 },
  { maxSide: 1280, quality: 0.55 },
  { maxSide: 1024, quality: 0.55 },
  { maxSide: 800, quality: 0.5 },
  { maxSide: 640, quality: 0.45 },
];

/** The step to try after `attempt` steps were too large, or null when there is nothing smaller to try. */
export const compressStep = (attempt: number): CompressStep | null => COMPRESS_LADDER[attempt] ?? null;

export const fitsUpload = (b64: string, maxBytes = MAX_PHOTO_BYTES): boolean => base64Bytes(b64) <= maxBytes;
