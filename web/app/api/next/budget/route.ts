import { NextResponse } from "next/server";
import { readJson } from "@/lib/next/consult/http";
import { ConsultError } from "@/lib/next/consult/rules";
import { MAX_CREATE_BODY_BYTES } from "@/lib/next/budget/http";
import { BudgetError, createGame } from "@/lib/next/budget/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown) => (e instanceof BudgetError || e instanceof ConsultError ? NextResponse.json({ error: e.message }, { status: e.status }) : NextResponse.json({ error: e instanceof Error ? e.message : "request failed" }, { status: 500 }));

/**
 * POST { areaId, areaName, budgetUsd, options: [{ id, label, kindLabel, plainLine, unitCostUsd }] } → { id, ownerKey }
 *      Starts a budget game with up to six options. The owner key is returned here only.
 */
export async function POST(req: Request) {
  try {
    const body = await readJson(req, MAX_CREATE_BODY_BYTES);
    return NextResponse.json(await createGame({ areaId: body.areaId, areaName: body.areaName, budgetUsd: body.budgetUsd, options: body.options }));
  } catch (e) {
    return fail(e);
  }
}
