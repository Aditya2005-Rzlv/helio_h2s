import { NextRequest, NextResponse } from "next/server";
import { LIVE_PLACES, liveFlood, livePlace, type LiveFlood } from "@/lib/flood/live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET ?place=hat_yai|periyar → live river level, rain outlook, official alerts and declared events.
// Each feed is reported on its own: { ok, value, source } or { ok: false, reason, source }.
// Answers are kept for five minutes so the public feeds are not called on every page view.
const KEEP_MS = 5 * 60_000;
const kept = new Map<string, { at: number; value: LiveFlood }>();

export async function GET(req: NextRequest) {
  const place = livePlace(req.nextUrl.searchParams.get("place") ?? "");
  if (!place) return NextResponse.json({ error: `place must be one of ${LIVE_PLACES.map((p) => p.id).join(", ")}` }, { status: 400 });
  const hit = kept.get(place.id);
  if (hit && Date.now() - hit.at < KEEP_MS) return NextResponse.json({ ...hit.value, cachedSeconds: Math.round((Date.now() - hit.at) / 1000) });
  const value = await liveFlood(place);
  kept.set(place.id, { at: Date.now(), value });
  return NextResponse.json(value);
}
