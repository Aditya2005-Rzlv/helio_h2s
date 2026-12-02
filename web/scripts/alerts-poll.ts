// alerts-poll.ts: receive Telegram messages for HELIOS alerts on a machine with no public address.
//
// Run from web:
//   npx tsx scripts/alerts-poll.ts                     long-poll getUpdates and handle each message
//   npx tsx scripts/alerts-poll.ts me                  ask Telegram who the bot is (checks the token)
//   npx tsx scripts/alerts-poll.ts set-webhook <url>   for a deployed server: point Telegram at
//                                                      <url> (https://<host>/api/next/alerts/webhook)
//                                                      with TELEGRAM_WEBHOOK_SECRET as the secret
//   npx tsx scripts/alerts-poll.ts delete-webhook      go back to polling
//
// The token is read from TELEGRAM_BOT_TOKEN in the environment or in .env.local. It is never
// printed. Long polling and a webhook cannot be used together: "You will not be able to receive
// updates using getUpdates for as long as an outgoing webhook is set up"
// (https://core.telegram.org/bots/api#setwebhook). Run one copy of this script per bot.
//
// The script handles /start, /stop, /status, /report and the language buttons with the same code
// as the webhook route (lib/next/alerts/inbound.ts) and writes to the same store (.data/alerts),
// so the workspace shows new subscribers and field reports on its next refresh.

import { promises as fs } from "fs";
import path from "path";
import { handleUpdates } from "../lib/next/alerts/inbound";
import { lastUpdateId } from "../lib/next/alerts/store";
import { TelegramError, isWebhookSecret, redact, telegramClient } from "../lib/next/alerts/telegram";

const KEYS = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "ALERTS_DATA_DIR"];

/** Copy the few keys this script needs from .env.local into the environment, without printing them. */
async function loadEnv() {
  const text = await fs.readFile(path.join(process.cwd(), ".env.local"), "utf8").catch(() => "");
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || !KEYS.includes(m[1]) || process.env[m[1]]) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2").trim();
  }
}

const say = (line: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${redact(line)}`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main() {
  await loadEnv();
  const client = telegramClient();
  if (!client.connected()) {
    console.error("Not connected: TELEGRAM_BOT_TOKEN is not set (or does not look like a bot token). Create a bot with @BotFather in Telegram, then put its token in web/.env.local as TELEGRAM_BOT_TOKEN=... and run this again.");
    process.exit(1);
  }
  const [command, arg] = process.argv.slice(2);

  if (command === "me") {
    const me = await client.getMe();
    say(`The token works. Bot username: @${me.username ?? "(none)"}`);
    return;
  }
  if (command === "set-webhook") {
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (!arg || !/^https:\/\//.test(arg)) throw new Error("Give the public https address of the webhook route, for example https://example.org/api/next/alerts/webhook");
    if (!isWebhookSecret(secret)) throw new Error("Set TELEGRAM_WEBHOOK_SECRET first (1-256 characters of A-Z, a-z, 0-9, _ and -), on the server and here.");
    await client.setWebhook(arg, secret);
    say("Webhook set. Telegram will now send updates to that address with the secret in a header. Stop any polling script.");
    return;
  }
  if (command === "delete-webhook") {
    await client.deleteWebhook();
    say("Webhook removed. Updates can be polled again.");
    return;
  }
  if (command) throw new Error(`Unknown command "${command}". Use no command to poll, or: me, set-webhook <url>, delete-webhook.`);

  const me = await client.getMe();
  say(`Polling for messages to @${me.username ?? "the bot"}. Press Ctrl+C to stop.`);
  let stop = false;
  process.on("SIGINT", () => {
    stop = true;
    say("Stopping after the current request…");
  });
  let offset = (await lastUpdateId()) + 1;
  while (!stop) {
    try {
      const updates = await client.getUpdates(offset, 25);
      if (!Array.isArray(updates) || updates.length === 0) continue;
      const { next, results } = await handleUpdates(updates, { telegram: client, log: say });
      if (next !== null) offset = next;
      // What happened, never who: no chat ids and no message text are printed.
      for (const r of results) say(`handled: ${r.kind}`);
    } catch (e) {
      if (e instanceof TelegramError && e.code === 409) {
        say("Telegram says another process is already receiving updates for this bot, or a webhook is set. Stop the other poller, or run: npx tsx scripts/alerts-poll.ts delete-webhook");
        await sleep(10_000);
      } else if (e instanceof TelegramError && e.code === 401) {
        throw new Error("Telegram rejected the token. Check TELEGRAM_BOT_TOKEN.");
      } else {
        say(`request failed, trying again in 5 seconds: ${e instanceof Error ? e.message : "unknown error"}`);
        await sleep(5000);
      }
    }
  }
}

main().catch((e) => {
  console.error(redact(e instanceof Error ? e.message : String(e)));
  process.exit(1);
});
