import { NextResponse } from "next/server";
import { createTask, listOwned, PayError, plannerView } from "@/lib/next/pay/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown) => (e instanceof PayError ? NextResponse.json({ error: e.message }, { status: e.status }) : NextResponse.json({ error: e instanceof Error ? e.message : "request failed" }, { status: 500 }));

/**
 * POST { action: "create", areaId, areaName, year, modifier } → { task, ownerKey }
 *      Orders a paid photo check on one plan change and places the PayPal hold (sandbox only).
 * POST { action: "list", pairs: [{ id, key }] } → { tasks }
 *      The planner's own checks: only those whose owner key the browser holds.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  try {
    if (body.action === "list") {
      const pairs = Array.isArray(body.pairs) ? body.pairs.filter((p: any) => p && typeof p.id === "string" && typeof p.key === "string") : [];
      return NextResponse.json({ tasks: (await listOwned(pairs)).map(plannerView) });
    }
    if (body.action === "create") {
      const t = await createTask(body);
      return NextResponse.json({ task: plannerView(t), ownerKey: t.ownerKey });
    }
    return NextResponse.json({ error: 'action must be "create" or "list"' }, { status: 400 });
  } catch (e) {
    return fail(e);
  }
}
