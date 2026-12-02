import { AlertError } from "@/lib/next/alerts/draft";
import { alertDeps } from "@/lib/next/alerts/deps";
import { fail, json, officerGate, rateLimit, readBody } from "@/lib/next/alerts/http";
import { sendAlert } from "@/lib/next/alerts/send";
import { alertView, isAlertId } from "@/lib/next/alerts/store";
import { connected } from "@/lib/next/alerts/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST { ownerKey, confirm: true, expectCount } → { alert, counts, englishInstead, voice }
 *   Sends an APPROVED alert to the subscribers of its area and audience, each in their language,
 *   as text and then as a voice note. Refused with 503 when no Telegram bot is connected, and with
 *   409 for a draft, a cancelled or already sent alert, an empty audience, or when the number of
 *   subscribers is no longer the `expectCount` the officer confirmed.
 *   `counts` gives totals; the alert's `sent.deliveries` lists one line per chat by short tag.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    officerGate(req);
    rateLimit(req, "alerts.send", 6);
    const body = await readBody(req);
    if (!isAlertId(params.id)) throw new AlertError("This alert does not exist or has been removed.", 404);
    if (body.confirm !== true) throw new AlertError("Sending needs an explicit confirmation.", 400);
    if (!Number.isInteger(body.expectCount) || body.expectCount < 1) throw new AlertError("Sending needs the number of subscribers you confirmed (expectCount).", 400);
    if (!connected()) throw new AlertError("No Telegram bot is connected to this server, so nothing can be sent. The alert stays approved.", 503);
    const r = await sendAlert(params.id, body.ownerKey, alertDeps(), body.expectCount);
    return json({ alert: alertView(r.alert), counts: r.counts, englishInstead: r.englishInstead, voice: r.voice });
  } catch (e) {
    return fail(e);
  }
}
