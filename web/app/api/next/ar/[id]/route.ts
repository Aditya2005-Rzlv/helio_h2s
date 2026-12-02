// GET /api/next/ar/<id>          -> the GLB
// GET /api/next/ar/<id>?meta=1   -> what the snapshot shows (area, year, changes, stats)

import { NextRequest, NextResponse } from "next/server";
import { isValidId, loadSnapshot, loadSnapshotMeta } from "@/lib/next/ar/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const gone = () => NextResponse.json({ error: "This AR snapshot does not exist or has expired (snapshots last 7 days)." }, { status: 404, headers: { "Cache-Control": "no-store" } });

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!isValidId(params.id)) return gone();
  try {
    if (req.nextUrl.searchParams.get("meta")) {
      const meta = await loadSnapshotMeta(params.id);
      return meta ? NextResponse.json(meta, { headers: { "Cache-Control": "private, max-age=60" } }) : gone();
    }
    const snap = await loadSnapshot(params.id);
    if (!snap) return gone();
    return new NextResponse(Buffer.from(snap.glb), {
      headers: {
        "Content-Type": "model/gltf-binary",
        "Content-Length": String(snap.glb.byteLength),
        "Content-Disposition": `inline; filename="helios-plan-${snap.meta.areaId}.glb"`,
        // A snapshot never changes; it only expires. One hour keeps expiry honest.
        "Cache-Control": "public, max-age=3600, immutable",
        "Access-Control-Allow-Origin": "*",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    console.error("[ar] read failed", e);
    return NextResponse.json({ error: "Could not read the AR snapshot." }, { status: 500 });
  }
}
