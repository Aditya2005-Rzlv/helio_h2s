import { fail, json, officerGate, rateLimit, readBody } from "@/lib/next/alerts/http";
import { createInvite, inviteView } from "@/lib/next/alerts/store";
import { botUsername, connected, inviteLink, redact } from "@/lib/next/alerts/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST { areaId, areaName, role } → { invite, link, note }
 *   Makes an invite code for one area and one audience, valid for 30 days. With a bot connected,
 *   `link` is https://t.me/<bot username>?start=<code> (the username comes from getMe); a person who
 *   opens it and presses Start is subscribed. Without a bot the code is still made and `link` is
 *   null: the link can be built once a bot is connected.
 */
export async function POST(req: Request) {
  try {
    officerGate(req);
    rateLimit(req, "alerts.invite", 12);
    const body = await readBody(req);
    const invite = await createInvite({ areaId: body.areaId, areaName: body.areaName, role: body.role });
    let link: string | null = null, note: string | null = null;
    if (!connected()) note = "No Telegram bot is connected, so there is no link yet. The code is saved and will work once a bot is connected.";
    else {
      try {
        const username = await botUsername();
        if (username) link = inviteLink(username, invite.code);
        else note = "The bot has no username, so a link cannot be built.";
      } catch (e) {
        note = `Telegram did not confirm the bot: ${redact(e instanceof Error ? e.message : "no answer")}`;
      }
    }
    return json({ invite: inviteView(invite), link, note });
  } catch (e) {
    return fail(e);
  }
}
