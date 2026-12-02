import { NextRequest, NextResponse } from "next/server";
import { EARTH, earthFacts, earthPlace } from "@/lib/earth/layers";
import { FLOOD_HISTORY, floodHistory, historyFacts } from "@/lib/earth/history";

// GET             → every place with its Earth Engine layers and overlay images
// GET ?place=id   → one place, with plain-language facts and, for flood places, its flood history
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("place");
  const meta = { computedAt: EARTH.computedAt, method: EARTH.method };
  if (!id) return NextResponse.json({ ...meta, places: EARTH.places.map((p) => ({ id: p.id, name: p.name, country: p.country, bbox: p.bbox, layers: Object.keys(p.layers), overlays: p.overlays })) });
  const place = earthPlace(id);
  if (!place) return NextResponse.json({ error: `unknown place; one of ${EARTH.places.map((p) => p.id).join(", ")}` }, { status: 404 });
  const history = floodHistory(id);
  return NextResponse.json({ ...meta, place, facts: earthFacts(place), ...(history ? { history: { ...history, facts: historyFacts(history), limits: FLOOD_HISTORY.limits, computedAt: FLOOD_HISTORY.computedAt } } : {}) });
}
