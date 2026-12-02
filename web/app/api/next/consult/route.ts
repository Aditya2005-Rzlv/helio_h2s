import { NextResponse } from "next/server";
import { MAX_CREATE_BODY_BYTES, readJson } from "@/lib/next/consult/http";
import { ConsultError, createConsult } from "@/lib/next/consult/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown) => (e instanceof ConsultError ? NextResponse.json({ error: e.message }, { status: e.status }) : NextResponse.json({ error: e instanceof Error ? e.message : "request failed" }, { status: 500 }));

/**
 * POST { areaId, areaName, year, modifiers } → { id, ownerKey }
 *      Shares a plan with residents. The plan is saved as it is now; later edits do not change what residents see.
 *      The owner key is returned here only.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson(req, MAX_CREATE_BODY_BYTES);
    return NextResponse.json(await createConsult({ areaId: body.areaId, areaName: body.areaName, year: body.year, modifiers: body.modifiers }));
  } catch (e) {
    return fail(e);
  }
}
