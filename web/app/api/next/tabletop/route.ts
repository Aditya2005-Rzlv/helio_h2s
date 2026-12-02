import { NextRequest, NextResponse } from "next/server";
import { loadTabletopSheet } from "@/lib/next/tabletopSheet";
import { isPaperId, isSheetView } from "@/lib/next/tabletop";

export const runtime = "nodejs";

/**
 * The layout of the tabletop sheet for one planning area: where the registration marks and the map
 * rectangle sit on the paper, and the ground the rectangle shows. The camera panel needs exactly
 * what the printable page (app/tabletop/print/[area]) was drawn with, so both read it from
 * loadTabletopSheet. The map data itself is not sent.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const area = q.get("area") || "jurong_east";
  const paper = q.get("paper"), view = q.get("view");
  try {
    const t = await loadTabletopSheet(area, isPaperId(paper) ? paper : "a3", isSheetView(view) ? view : "district");
    return NextResponse.json({ areaId: t.areaId, areaName: t.areaName, extentFrom: t.extentFrom, sheet: t.sheet }, { headers: { "Cache-Control": "public, max-age=3600" } });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? String(e) }, { status: 404 });
  }
}
