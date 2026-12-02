// Plan versus reality: store what a phone needs to show a plan's changes at the site.
// POST { areaId, changes: [{ id, label, kind, builtYear, point: [lng, lat], checkId? }] }
//   -> { id, url: "/reality/<id>", expiresAt, changes: <how many were stored> }
// The phone page reads the share on the server, so there is no public read route.

import { NextRequest, NextResponse } from "next/server";
import { areaById } from "@/lib/compass/areas";
import { PLAN_REALITY_MAX_BODY_BYTES, validatePlanRealityRequest } from "@/lib/next/planReality";
import { saveShare } from "@/lib/next/planRealityStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > PLAN_REALITY_MAX_BODY_BYTES) return NextResponse.json({ error: "Plan is too large to send." }, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  const areaId = (body as { areaId?: unknown } | null)?.areaId;
  const area = typeof areaId === "string" ? areaById(areaId) : undefined;
  if (!area) return NextResponse.json({ error: "Unknown area." }, { status: 404 });

  const v = validatePlanRealityRequest(body, area.centroid);
  if (v.ok === false) return NextResponse.json({ error: v.error }, { status: 400 });

  try {
    // The area's name comes from the server's own list, never from the request.
    const share = await saveShare({ areaId: area.id, areaName: area.name, changes: v.value.changes });
    return NextResponse.json({ id: share.id, url: `/reality/${share.id}`, expiresAt: share.expiresAt, changes: share.changes.length });
  } catch (e) {
    console.error("[plan-reality] save failed", e);
    return NextResponse.json({ error: "Could not make the link." }, { status: 500 });
  }
}
