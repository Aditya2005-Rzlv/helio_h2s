import { NextResponse } from "next/server";
import { MAX_PHOTO_BYTES, sniffImage } from "@/lib/next/builtCheckRun";
import { checkerView, isTaskId, listOwned, PayError, readPhoto, submitPhoto } from "@/lib/next/pay/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST multipart { image, nonce, source, gps (JSON), payeeEmail } → { task }
 * The checker's photo. Code gates run first; Gemini reads the photo only if none of them rejects it.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  if (!isTaskId(params.id)) return NextResponse.json({ error: "check not found" }, { status: 404 });
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "request must be multipart form data" }, { status: 400 });
  }
  const f = form.get("image");
  if (!f || typeof f === "string") return NextResponse.json({ error: "photo required" }, { status: 400 });
  if (f.size > MAX_PHOTO_BYTES) return NextResponse.json({ error: "photo is too large (the limit is 6 MB)" }, { status: 413 });
  let gps: unknown = null;
  try {
    const g = form.get("gps");
    gps = typeof g === "string" && g ? JSON.parse(g) : null;
  } catch {
    gps = null;
  }
  try {
    const t = await submitPhoto(params.id, { nonce: form.get("nonce"), bytes: new Uint8Array(await f.arrayBuffer()), mimeType: f.type, source: form.get("source"), gps, payeeEmail: form.get("payeeEmail") });
    return NextResponse.json({ task: checkerView(t) });
  } catch (e) {
    return e instanceof PayError ? NextResponse.json({ error: e.message }, { status: e.status }) : NextResponse.json({ error: "the photo could not be processed" }, { status: 500 });
  }
}

/** GET ?n=1 with header x-owner-key → the photo itself. Planner only. */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  const key = req.headers.get("x-owner-key") ?? "";
  const n = Number(new URL(req.url).searchParams.get("n"));
  if (!isTaskId(params.id) || !Number.isInteger(n) || n < 1) return NextResponse.json({ error: "not found" }, { status: 404 });
  if ((await listOwned([{ id: params.id, key }])).length !== 1) return NextResponse.json({ error: "not allowed" }, { status: 403 });
  const bytes = await readPhoto(params.id, n);
  if (!bytes) return NextResponse.json({ error: "not found" }, { status: 404 });
  return new NextResponse(Buffer.from(bytes), { headers: { "Content-Type": sniffImage(bytes) ?? "application/octet-stream", "Cache-Control": "private, no-store" } });
}
