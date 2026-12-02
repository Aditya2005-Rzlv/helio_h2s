import { AlertError } from "@/lib/next/alerts/draft";
import { fail, json, officerGate, rateLimit, readBody } from "@/lib/next/alerts/http";
import { alertView, cancelAlert, isAlertId } from "@/lib/next/alerts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST { ownerKey } → { alert }
 *   Cancels a draft or an approved alert so that it can no longer be sent. An alert that has been
 *   sent cannot be cancelled: the messages are already in people's chats.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    officerGate(req);
    rateLimit(req, "alerts.cancel", 30);
    const body = await readBody(req);
    if (!isAlertId(params.id)) throw new AlertError("This alert does not exist or has been removed.", 404);
    return json({ alert: alertView(await cancelAlert(params.id, body.ownerKey)) });
  } catch (e) {
    return fail(e);
  }
}
