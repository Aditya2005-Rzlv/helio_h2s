import { AlertError } from "@/lib/next/alerts/draft";
import { fail, json, officerGate, rateLimit } from "@/lib/next/alerts/http";
import { handleUpdates } from "@/lib/next/alerts/inbound";
import { lastUpdateId } from "@/lib/next/alerts/store";
import { connected, isWebhookSecret, redact, telegram } from "@/lib/next/alerts/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST → { updates, handled }
 *   For local use, where Telegram cannot reach a webhook: asks Telegram once for waiting updates
 *   (getUpdates, no long wait) and handles them. For a bot that should answer at once, run
 *   `npx tsx scripts/alerts-poll.ts` instead, which long-polls. Refused when the server is set up
 *   for a webhook, because getUpdates does not work while a webhook is set
 *   (https://core.telegram.org/bots/api#getupdates). Do not run this and the script at the same
 *   time: Telegram allows one getUpdates caller per bot.
 */
export async function POST(req: Request) {
  try {
    officerGate(req);
    rateLimit(req, "alerts.poll", 20);
    if (!connected()) throw new AlertError("No Telegram bot is connected to this server.", 503);
    if (isWebhookSecret(process.env.TELEGRAM_WEBHOOK_SECRET)) throw new AlertError("This server receives updates by webhook, so it does not poll.", 409);
    const client = telegram();
    const updates = await client.getUpdates((await lastUpdateId()) + 1, 0);
    const { results } = await handleUpdates(Array.isArray(updates) ? updates : [], { telegram: client, log: (line) => console.warn(`[alerts] ${redact(line)}`) });
    const handled: Record<string, number> = {};
    for (const r of results) handled[r.kind] = (handled[r.kind] ?? 0) + 1;
    return json({ updates: Array.isArray(updates) ? updates.length : 0, handled });
  } catch (e) {
    return fail(e);
  }
}
