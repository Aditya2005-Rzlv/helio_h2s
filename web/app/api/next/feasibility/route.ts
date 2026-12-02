import { NextRequest, NextResponse } from "next/server";
import { loadFeasibilityInput } from "@/lib/next/feasibilityData";

export const runtime = "nodejs";

/**
 * The map data the feasibility checks read for one planning area (roads, building outlines, rail,
 * stations, bus stops, nature polygons, the planning-area boundary and the extent the simulation
 * covers), clipped to the area. The client passes the response to buildContext() in
 * lib/next/feasibility.ts once per area, then checks plans locally; the same context gives the
 * street graph used to route line changes (roadGraphOf, routePlan).
 */
export async function GET(req: NextRequest) {
  const area = req.nextUrl.searchParams.get("area") || "jurong_east";
  try {
    return NextResponse.json(await loadFeasibilityInput(area), { headers: { "Cache-Control": "public, max-age=3600" } });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? String(e) }, { status: 404 });
  }
}
