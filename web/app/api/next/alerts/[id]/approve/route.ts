import { AlertError } from "@/lib/next/alerts/draft";
import { fail, json, officerGate, rateLimit, readBody } from "@/lib/next/alerts/http";
import { alertView, approveAlert, audienceView, isAlertId } from "@/lib/next/alerts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST { ownerKey, officerName, confirm: true, excludeLangs? } → { alert, englishInstead, audience }
 *   Approves a draft. The server checks every text again before it agrees: the English text against
 *   the fact list, and each translation against the English text. A translation whose numbers do
 *   not match blocks approval unless that language is named in `excludeLangs`; its subscribers then
 *   get the English text with a note. Approval sends nothing: sending is a separate request.
 *   `officerName` is recorded as typed. HELIOS has no accounts, so it is not a verified identity.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    officerGate(req);
    rateLimit(req, "alerts.approve", 20);
    const body = await readBody(req);
    if (!isAlertId(params.id)) throw new AlertError("This alert does not exist or has been removed.", 404);
    const r = await approveAlert(params.id, body.ownerKey, { officerName: body.officerName, confirm: body.confirm, excludeLangs: body.excludeLangs });
    return json({ alert: alertView(r.alert), englishInstead: r.englishInstead, audience: await audienceView(r.alert.areaId, r.alert.role) });
  } catch (e) {
    return fail(e);
  }
}
