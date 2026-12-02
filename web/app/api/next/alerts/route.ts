import { alertFacts, codeAlertBody, cleanIssuer, isAlertRole, isAreaId, AlertError } from "@/lib/next/alerts/draft";
import { adminKeyRequired, fail, json, officerGate, rateLimit, readBody } from "@/lib/next/alerts/http";
import { cleanSource, contextFromSource } from "@/lib/next/alerts/source";
import { alertView, audienceView, createAlert, listAlerts, reportsView } from "@/lib/next/alerts/store";
import { botUsername, connected, isWebhookSecret, redact } from "@/lib/next/alerts/telegram";
import { voiceConverterAvailable } from "@/lib/next/alerts/voice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET ?area=<area id>&role=resident|officer
 *   → { connection, audience, alerts, reports }
 *   connection.connected is false until TELEGRAM_BOT_TOKEN is set; everything else still works.
 *   No chat id is ever part of this answer: subscribers appear as counts, senders as short tags.
 *
 * POST { source, role, manual?, issuer: { name, office, contact } } → { alert, ownerKey }
 *   Drafts an alert. `source` names a district, a rule and a season (india_trigger) or a set of
 *   import cuts (sg_import); the server runs the replay or the stress test again and writes the
 *   text from its own figures. A rule that did not fire needs `manual: true`. Nothing is sent.
 */
export async function GET(req: Request) {
  try {
    officerGate(req);
    rateLimit(req, "alerts.list", 120);
    const url = new URL(req.url);
    const area = url.searchParams.get("area");
    const role = url.searchParams.get("role") ?? "resident";
    if (!isAreaId(area)) throw new AlertError("area is required");
    if (!isAlertRole(role)) throw new AlertError("role must be resident or officer");
    const isConnected = connected();
    let bot: string | null = null, connectionError: string | null = null;
    if (isConnected) {
      try {
        bot = await botUsername();
      } catch (e) {
        connectionError = redact(e instanceof Error ? e.message : "Telegram did not answer");
      }
    }
    return json({
      connection: {
        connected: isConnected,
        botUsername: bot,
        error: connectionError,
        inbound: isWebhookSecret(process.env.TELEGRAM_WEBHOOK_SECRET) ? "webhook" : "polling",
        voiceConverter: await voiceConverterAvailable(),
        keyRequired: adminKeyRequired(),
      },
      audience: await audienceView(area, role),
      alerts: (await listAlerts(area)).map(alertView),
      reports: await reportsView(area),
    });
  } catch (e) {
    return fail(e);
  }
}

export async function POST(req: Request) {
  try {
    officerGate(req);
    rateLimit(req, "alerts.draft", 20);
    const body = await readBody(req);
    if (!isAlertRole(body.role)) throw new AlertError("role must be resident or officer");
    const source = cleanSource(body.source);
    const context = contextFromSource(source);
    const facts = alertFacts(context);
    const issuer = cleanIssuer(body.issuer);
    const alert = await createAlert({ source, context, facts, role: body.role, manual: body.manual === true, issuer, body: codeAlertBody(facts, body.role, context, issuer) });
    return json({ alert: alertView(alert), ownerKey: alert.ownerKey });
  } catch (e) {
    return fail(e);
  }
}
