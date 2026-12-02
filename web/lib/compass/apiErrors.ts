// Shared request checks and error answers for the engine routes, so a bad request gets a clear
// refusal and a failure never sends a file path or a stack back to the caller.

import { NextResponse, type NextRequest } from "next/server";

/** The request body as JSON. An empty body is an empty object; text that is not JSON is refused. */
export async function readJson(req: NextRequest): Promise<{ body: any } | { refusal: NextResponse }> {
  const text = await req.text().catch(() => "");
  if (!text.trim()) return { body: {} };
  try {
    const body = JSON.parse(text);
    if (body === null || typeof body !== "object" || Array.isArray(body)) return { refusal: NextResponse.json({ error: "The request body must be a JSON object." }, { status: 400 }) };
    return { body };
  } catch {
    return { refusal: NextResponse.json({ error: "The request body is not valid JSON." }, { status: 400 }) };
  }
}

const AREA_ID = /^[a-z0-9_]{1,64}$/;

/** An error message for an area id that cannot be a planning area, or null. */
export const areaIdError = (id: unknown): string | null => (typeof id === "string" && AREA_ID.test(id) ? null : "Unknown area.");

const isLngLat = (p: unknown): boolean => Array.isArray(p) && p.length >= 2 && typeof p[0] === "number" && typeof p[1] === "number" && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;

/** An error message for a geometry that is not a point, line or zone of real coordinates, or null. */
export function geometryError(g: unknown, label = "a change"): string | null {
  const geo = g as { type?: unknown; coordinates?: unknown };
  const name = typeof label === "string" && label ? label.slice(0, 60) : "a change";
  if (!geo || typeof geo !== "object") return `${name}: geometry is missing.`;
  const c = geo.coordinates;
  if (geo.type === "Point") return isLngLat(c) ? null : `${name}: a point needs [longitude, latitude] as numbers.`;
  if (geo.type === "LineString") return Array.isArray(c) && c.length <= 2000 && c.every(isLngLat) ? null : `${name}: a line needs a list of [longitude, latitude] points.`;
  if (geo.type === "Polygon") return Array.isArray(c) && c.length <= 20 && c.every((ring) => Array.isArray(ring) && ring.length <= 2000 && ring.every(isLngLat)) ? null : `${name}: a zone needs rings of [longitude, latitude] points.`;
  return `${name}: geometry must be a Point, a LineString or a Polygon.`;
}

/** The answer for a failure inside a route: an unknown area is a 404, anything else a 500 with no path in it. */
export function failure(e: unknown): NextResponse {
  const message = e instanceof Error ? e.message : String(e);
  if (/ENOENT|no such file|bad area id|not found/i.test(message)) return NextResponse.json({ error: "Unknown area." }, { status: 404 });
  console.error("[api]", message);
  return NextResponse.json({ error: "The calculation failed." }, { status: 500 });
}
