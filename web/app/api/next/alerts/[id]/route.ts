import { AlertError } from "@/lib/next/alerts/draft";
import { alertDeps } from "@/lib/next/alerts/deps";
import { fail, json, officerGate, rateLimit, readBody } from "@/lib/next/alerts/http";
import { prepareLanguages } from "@/lib/next/alerts/send";
import { alertView, audienceView, editAlert, isAlertId, loadAlert } from "@/lib/next/alerts/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET → { alert, audience }
 *
 * PATCH { ownerKey, body?, issuer?, prepare? } → { alert, audience }
 *   Changes the English body or the issuer of a draft. The number check runs on the server on every
 *   change; a text with a number that is not in the fact list is saved with its problems listed and
 *   cannot be approved. Any change clears the translations.
 *   `prepare: true` then translates the text into every other language through the translation
 *   route and stores each translation with its own number check.
 */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    officerGate(req);
    rateLimit(req, "alerts.get", 240);
    const a = isAlertId(params.id) ? await loadAlert(params.id) : null;
    if (!a) throw new AlertError("This alert does not exist or has been removed.", 404);
    return json({ alert: alertView(a), audience: await audienceView(a.areaId, a.role) });
  } catch (e) {
    return fail(e);
  }
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  try {
    officerGate(req);
    const body = await readBody(req);
    rateLimit(req, body.prepare === true ? "alerts.prepare" : "alerts.edit", body.prepare === true ? 6 : 120);
    if (!isAlertId(params.id)) throw new AlertError("This alert does not exist or has been removed.", 404);
    let a = await editAlert(params.id, body.ownerKey, { body: body.body, issuer: body.issuer });
    if (body.prepare === true) a = await prepareLanguages(a.id, body.ownerKey, alertDeps());
    return json({ alert: alertView(a), audience: await audienceView(a.areaId, a.role) });
  } catch (e) {
    return fail(e);
  }
}
