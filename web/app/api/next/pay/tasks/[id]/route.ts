import { NextResponse } from "next/server";
import { approve, askPayPal, checkerView, getTask, isTaskId, PayError, plannerView, rejectPhoto, retryFunding, startSession, voidTask } from "@/lib/next/pay/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown) => (e instanceof PayError ? NextResponse.json({ error: e.message }, { status: e.status }) : NextResponse.json({ error: e instanceof Error ? e.message : "request failed" }, { status: 500 }));

/** GET → the checker's view of one check: the job, the pay, and how their photos fared. No keys or emails. */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  if (!isTaskId(params.id)) return NextResponse.json({ error: "check not found" }, { status: 404 });
  try {
    return NextResponse.json({ task: checkerView(await getTask(params.id)) });
  } catch (e) {
    return fail(e);
  }
}

/**
 * POST { action, key? }
 *   session            (checker)  → { nonce, seconds }: starts the 120-second capture window.
 *   ask                (anyone)   → PayPal's own record of the hold, capture and payout, read now.
 *   approve | reject | void | fund (planner; needs the owner key) → { task }
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  if (!isTaskId(params.id)) return NextResponse.json({ error: "check not found" }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  try {
    switch (body?.action) {
      case "session":
        return NextResponse.json(await startSession(params.id));
      case "ask":
        return NextResponse.json(await askPayPal(params.id));
      case "approve":
        return NextResponse.json({ task: plannerView(await approve(params.id, body.key)) });
      case "reject":
        return NextResponse.json({ task: plannerView(await rejectPhoto(params.id, body.key)) });
      case "void":
        return NextResponse.json({ task: plannerView(await voidTask(params.id, body.key)) });
      case "fund":
        return NextResponse.json({ task: plannerView(await retryFunding(params.id, body.key)) });
      default:
        return NextResponse.json({ error: "unknown action" }, { status: 400 });
    }
  } catch (e) {
    return fail(e);
  }
}
