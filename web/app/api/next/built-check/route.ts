import { NextResponse } from "next/server";
import { geminiConfigured } from "@/lib/gemini";
import { MAX_PHOTO_BYTES, pickModifier, runBuiltCheck, runDualBuiltCheck, validatePhoto, validateYear } from "@/lib/next/builtCheckRun";
import { dualView } from "@/lib/next/dualRead";
import { captureContext, integrityChecks, parseCaptureMeta, sha256Hex } from "@/lib/next/evidence";
import { analysePhoto } from "@/lib/next/evidenceServer";
import { cleanGeometry } from "@/lib/next/pay/service";

export const runtime = "nodejs";
export const maxDuration = 90;

/**
 * "Was it built?" POST, as JSON { modifier, year, imageBase64, mimeType } or multipart
 * (fields: modifier (JSON text), year, image (file)).
 * → { result, importance, importanceReason, summary, expected, disclaimer, recorded? }.
 * `recorded: { at }` is present when the reading was a recorded response served by replay (lib/replay.ts).
 * The photo is passed to Gemini for this one request and is never stored or logged.
 *
 * With `dual: true` (JSON) or a `dual` field of "1" (multipart) the photo is read by two readers
 * that must agree, and the response also carries:
 *   dual       both readings, the per-item comparison, the outcome and what triggered a review
 *   coverage   which expected items this photo evidences and what another photo should show
 *   integrity  capture-time, position, EXIF and recapture checks, each pass / flag / not_available
 * Optional `capture` (JSON; a JSON string in multipart): { capturedAt, gps: { lng, lat, accuracyM } }
 * as the device reported them, and `modifier.geometry` to compare the position against.
 * Without `dual` the response is the single read, exactly as before. No hash of the photo is kept
 * by this route; reuse across photos is checked in the browser for the session only.
 */
export async function POST(req: Request) {
  let rawModifier: unknown, rawYear: unknown, mimeType: unknown, bytes: Uint8Array | null = null;
  let wantDual = false, rawCapture: unknown = null;

  const type = req.headers.get("content-type") ?? "";
  try {
    if (type.includes("multipart/form-data")) {
      const form = await req.formData();
      const m = form.get("modifier");
      rawModifier = typeof m === "string" ? JSON.parse(m) : null;
      rawYear = form.get("year");
      wantDual = form.get("dual") === "1" || form.get("dual") === "true";
      const cap = form.get("capture");
      try {
        rawCapture = typeof cap === "string" && cap && cap.length <= 2000 ? JSON.parse(cap) : null;
      } catch {
        rawCapture = null;
      }
      const f = form.get("image");
      if (f && typeof f !== "string") {
        if (f.size > MAX_PHOTO_BYTES) return NextResponse.json({ error: `photo is too large (${(f.size / 1048576).toFixed(1)} MB; the limit is 6 MB)` }, { status: 413 });
        mimeType = f.type;
        bytes = new Uint8Array(await f.arrayBuffer());
      }
    } else {
      const body = await req.json();
      rawModifier = body?.modifier;
      rawYear = body?.year;
      mimeType = body?.mimeType;
      wantDual = body?.dual === true;
      rawCapture = body?.capture ?? null;
      if (typeof body?.imageBase64 === "string") {
        // Accept a bare base64 string or a data: URL.
        const b64 = body.imageBase64.replace(/^data:[^;,]+;base64,/, "");
        // 4 base64 characters carry 3 bytes: refuse oversize uploads before decoding them.
        if (b64.length > Math.ceil(MAX_PHOTO_BYTES / 3) * 4 + 4) return NextResponse.json({ error: "photo is too large (the limit is 6 MB)" }, { status: 413 });
        if (!/^[A-Za-z0-9+/=\s]*$/.test(b64)) return NextResponse.json({ error: "imageBase64 is not valid base64" }, { status: 400 });
        bytes = new Uint8Array(Buffer.from(b64, "base64"));
      }
    }
  } catch {
    return NextResponse.json({ error: "request must be JSON or multipart form data" }, { status: 400 });
  }

  const modifier = pickModifier(rawModifier);
  if (!modifier) return NextResponse.json({ error: "modifier required (with effects, economics.capexUsd and metadata.builtYear)" }, { status: 400 });
  const year = validateYear(rawYear);
  if (year == null) return NextResponse.json({ error: "year required (a whole number, 2000 to 2100)" }, { status: 400 });
  if (!bytes) return NextResponse.json({ error: "photo required" }, { status: 400 });
  const photo = validatePhoto(bytes, mimeType);
  if (photo.ok === false) return NextResponse.json({ error: photo.error }, { status: photo.status });

  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return NextResponse.json({ error: "the photo check needs Gemini, which is not configured" }, { status: 503 });

  if (wantDual) {
    const dual = await runDualBuiltCheck({ modifier, year, bytes: photo.value.bytes, mimeType: photo.value.mimeType }, { key, replay: "next.built-check" });
    if (dual.ok === false) return NextResponse.json({ error: dual.error }, { status: dual.status });
    // Pixel and context checks. A photo that cannot be decoded still gets the context checks.
    const analysed = await analysePhoto(photo.value.bytes).catch(() => null);
    const integrity = integrityChecks({
      fingerprint: analysed ?? { sha256: await sha256Hex(photo.value.bytes), dhash: "" },
      pixels: analysed?.pixels ?? null,
      detail: analysed?.detail ?? null,
      context: captureContext({ submittedAt: new Date(), meta: parseCaptureMeta(rawCapture), exif: analysed?.exif, exifPresent: analysed ? analysed.hasExif : null, geometry: cleanGeometry((rawModifier as { geometry?: unknown } | null)?.geometry) }),
      screenAnswers: dual.value.dual.readers.map((r) => (r.ok ? r.screenOrPrint : null)),
    });
    return NextResponse.json({ ...dual.value, dual: dualView(dual.value.dual), integrity });
  }

  const out = await runBuiltCheck({ modifier, year, bytes: photo.value.bytes, mimeType: photo.value.mimeType }, { key, replay: "next.built-check" });
  if (out.ok === false) return NextResponse.json({ error: out.error }, { status: out.status });
  return NextResponse.json(out.value);
}
