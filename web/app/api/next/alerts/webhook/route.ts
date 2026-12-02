import { fail, json, MAX_WEBHOOK_BODY_BYTES, rateLimit, readBody, sameSecret } from "@/lib/next/alerts/http";
import { handleUpdate } from "@/lib/next/alerts/inbound";
import { connected, isWebhookSecret, redact, telegram } from "@/lib/next/alerts/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST (from Telegram) one Update as JSON → { ok: true }
 *   Telegram sends the secret given to setWebhook back in the header
 *   "X-Telegram-Bot-Api-Secret-Token" (https://core.telegram.org/bots/api#setwebhook). A request
 *   without the right value is refused with 401 and nothing in it is read. With no
 *   TELEGRAM_WEBHOOK_SECRET set on the server the route is closed (503): it never accepts
 *   unauthenticated updates. An update Telegram delivers twice is handled once (by update_id).
 */
export async function POST(req: Request) {
  try {
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (!isWebhookSecret(secret) || !connected()) return json({ error: "The webhook is not set up on this server." }, 503);
    if (!sameSecret(secret, req.headers.get("x-telegram-bot-api-secret-token"))) return json({ error: "Not authorised." }, 401);
    // Telegram's own addresses share this bucket; the limit only caps a runaway sender.
    rateLimit(req, "alerts.webhook", 1200);
    const update = await readBody(req, MAX_WEBHOOK_BODY_BYTES);
    await handleUpdate(update, { telegram: telegram(), log: (line) => console.warn(`[alerts] ${redact(line)}`) });
    return json({ ok: true });
  } catch (e) {
    return fail(e);
  }
}
