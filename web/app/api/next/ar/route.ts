// AR Scan: build a table-sized 3D block model of a plan and store it for a phone to open.
// POST { areaId, modifiers, year } -> { id, url: "/ar/<id>", stats }

import { NextRequest, NextResponse } from "next/server";
import { readAreaFile } from "@/lib/compass/data";
import { areaById } from "@/lib/compass/areas";
import { kindLabel } from "@/lib/next/kinds";
import { buildArModel, ArBudgetError, type ArBuilding, type ArRoad } from "@/lib/next/ar/exportScene";
import { validateArRequest } from "@/lib/next/ar/validate";
import { saveSnapshot } from "@/lib/next/ar/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 1_000_000;

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return NextResponse.json({ error: "Plan is too large to send." }, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  const areaId = (body as { areaId?: unknown } | null)?.areaId;
  const area = typeof areaId === "string" ? areaById(areaId) : undefined;
  if (!area) return NextResponse.json({ error: "Unknown area." }, { status: 404 });

  const v = validateArRequest(body, area.centroid);
  if (v.ok === false) return NextResponse.json({ error: v.error }, { status: 400 });
  const { modifiers, year } = v.value;

  // City context is optional: an area without built vector data still gets the plan on a plain slab.
  let buildings: ArBuilding[] = [], roads: ArRoad[] = [];
  try {
    const vector = JSON.parse(await readAreaFile(area.id, "vector")) as { buildings?: ArBuilding[]; roads?: ArRoad[] };
    buildings = Array.isArray(vector.buildings) ? vector.buildings : [];
    roads = Array.isArray(vector.roads) ? vector.roads : [];
  } catch {
    /* no context for this area */
  }

  try {
    const model = buildArModel({ areaId: area.id, modifiers, year, buildings, roads, areaCentre: area.centroid });
    const byId = new Map(modifiers.map((m) => [m.id, m]));
    const id = await saveSnapshot(model.glb, {
      areaId: area.id,
      areaName: area.name,
      year,
      changes: model.summary.map((s) => {
        const m = byId.get(s.modId);
        return { label: s.label, kind: m ? kindLabel(m) : s.kind, built: s.built, builtYear: m?.metadata.builtYear ?? year, objects: s.objects };
      }),
      stats: model.stats,
    });
    return NextResponse.json({ id, url: `/ar/${id}`, stats: model.stats });
  } catch (e) {
    if (e instanceof ArBudgetError) return NextResponse.json({ error: e.message, code: "plan_too_detailed" }, { status: 422 });
    console.error("[ar] build failed", e);
    return NextResponse.json({ error: "Could not build the AR model." }, { status: 500 });
  }
}
