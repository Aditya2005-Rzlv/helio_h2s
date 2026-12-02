import { NextResponse } from "next/server";
import { MAX_PHOTO_BYTES } from "@/lib/next/builtCheckRun";
import { approveMilestone, attachEvidence, ContractError, contractView, getContract, isContractId, voidMilestones } from "@/lib/next/pay/contract";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const fail = (e: unknown) => (e instanceof ContractError ? NextResponse.json({ error: e.message }, { status: e.status }) : NextResponse.json({ error: e instanceof Error ? e.message : "request failed" }, { status: 500 }));

/** GET with header x-owner-key → { contract }. While a payout is unconfirmed this asks PayPal again. */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  if (!isContractId(params.id)) return NextResponse.json({ error: "contract not found" }, { status: 404 });
  try {
    return NextResponse.json({ contract: contractView(await getContract(params.id, req.headers.get("x-owner-key") ?? "")) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return fail(e);
  }
}

/**
 * All actions need the contract's owner key.
 *
 * POST JSON { action: "evidence", key, milestone, taskId, taskKey }   milestones 1 and 2: a paid site check this browser owns
 * POST JSON { action: "evidence", key, milestone: 3, consultId }      milestone 3: a resident vote that includes the change
 * POST multipart { key, milestone, image, capture? }                  a "Working" tranche: a photo, read against the in-use list
 *      by two readers that must agree. `capture` is optional JSON { capturedAt, gps: { lng, lat, accuracyM } }
 *      as the uploading device reported them. A visit may take several photos: a photo that is accepted
 *      but does not show every expected item answers 200 with the visit still open and
 *      `contract.visits[].coverage.request` saying what the next photo should show.
 * POST JSON { action: "approve", key, milestone }                     capture that tranche and pay it out
 * POST JSON { action: "void", key, milestone? }                       release the hold of one unproved tranche, or of all of them
 *
 * Each answers { contract }, which carries `progress` (open → passing visits recorded → closed), the
 * required visits and days between them, and `visits`: date, result, both readers' verdicts, integrity
 * checks and the amount released for each. The request names where the proof is; the server reads it
 * and decides.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  if (!isContractId(params.id)) return NextResponse.json({ error: "contract not found" }, { status: 404 });
  try {
    if ((req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) {
      let form: FormData;
      try {
        form = await req.formData();
      } catch {
        return NextResponse.json({ error: "request must be multipart form data" }, { status: 400 });
      }
      const f = form.get("image");
      if (!f || typeof f === "string") return NextResponse.json({ error: "photo required" }, { status: 400 });
      if (f.size > MAX_PHOTO_BYTES) return NextResponse.json({ error: "photo is too large (the limit is 6 MB)" }, { status: 413 });
      let capture: unknown = null;
      try {
        const raw = form.get("capture");
        capture = typeof raw === "string" && raw && raw.length <= 2000 ? JSON.parse(raw) : null;
      } catch {
        capture = null;
      }
      const c = await attachEvidence(params.id, form.get("key"), { milestone: form.get("milestone") ?? 2, photo: { bytes: new Uint8Array(await f.arrayBuffer()), mimeType: f.type, capture } });
      return NextResponse.json({ contract: contractView(c) });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
    switch (body.action) {
      case "evidence":
        return NextResponse.json({ contract: contractView(await attachEvidence(params.id, body.key, { milestone: body.milestone, taskId: body.taskId, taskKey: body.taskKey, consultId: body.consultId })) });
      case "approve":
        return NextResponse.json({ contract: contractView(await approveMilestone(params.id, body.key, body.milestone)) });
      case "void":
        return NextResponse.json({ contract: contractView(await voidMilestones(params.id, body.key, body.milestone)) });
      default:
        return NextResponse.json({ error: 'action must be "evidence", "approve" or "void"' }, { status: 400 });
    }
  } catch (e) {
    return fail(e);
  }
}
