import { NextRequest, NextResponse } from "next/server";
import { floodCase, floodGauges, floodIndex, validCaseId } from "@/lib/flood/sim";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Stored flood simulation results (lib/flood/sim.ts). Nothing is computed here.
//
// GET                    → { available, kind, cases: [{ id, name, country, status, bounds?, time?, headline? }] }
// GET ?case=id           → { status: "ready", id, meta, scores, scenarios }, or 404 { status: "not built", id, reason }
// GET ?case=id&gauges=1  → { timezone_offset_hours, gauges: [...], forcing }, or 404
// The files can be rewritten while the server runs, so answers are not cached.
const fresh = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const id = q.get("case");
  if (id === null) return NextResponse.json(await floodIndex(), { headers: fresh });
  if (!validCaseId(id)) return NextResponse.json({ error: "case must be a case id from the index" }, { status: 400, headers: fresh });
  if (q.get("gauges") === "1") {
    const gauges = await floodGauges(id);
    return gauges ? NextResponse.json(gauges, { headers: fresh }) : NextResponse.json({ error: "no gauge series for this case" }, { status: 404, headers: fresh });
  }
  const found = await floodCase(id);
  return NextResponse.json(found, { status: found.status === "ready" ? 200 : 404, headers: fresh });
}
