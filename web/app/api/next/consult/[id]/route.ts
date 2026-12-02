import { NextResponse } from "next/server";
import { isHttps, MAX_VOTE_BODY_BYTES, newVoterId, readJson, signVoter, VOTER_COOKIE, VOTER_COOKIE_MAX_AGE_S, voterFrom } from "@/lib/next/consult/http";
import { closeConsult, ConsultError, publicView, view, vote } from "@/lib/next/consult/store";

import { blockedMessage, screenNote, screenText } from "@/lib/next/modelArmor";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown) => (e instanceof ConsultError ? NextResponse.json({ error: e.message }, { status: e.status }) : NextResponse.json({ error: e instanceof Error ? e.message : "request failed" }, { status: 500 }));
const noStore = { "Cache-Control": "no-store" };

/** GET → { consult }: the changes, the tallies and the asking phone's own votes. Never the owner key. */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    return NextResponse.json({ consult: await view(params.id, voterFrom(req)) }, { headers: noStore });
  } catch (e) {
    return fail(e);
  }
}

/**
 * POST { action: "vote", changeId, stance: "support" | "oppose", comment? } → { consult }
 *      One vote per phone for each change; voting again replaces the earlier vote.
 *      The phone is recognised by a signed httpOnly cookie, set here when it is missing.
 * POST { action: "close", ownerKey } → { consult }
 *      The planner stops the vote. Tallies stay readable.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const body = await readJson(req, MAX_VOTE_BODY_BYTES);
    if (body.action === "close") return NextResponse.json({ consult: publicView(await closeConsult(params.id, body.ownerKey)) }, { headers: noStore });
    if (body.action !== "vote") return NextResponse.json({ error: 'action must be "vote" or "close"' }, { status: 400 });

    // A comment is shown to the planner and summarised later, so it is screened before it is stored.
    if (typeof body.comment === "string" && body.comment.trim()) {
      const screen = await screenText(body.comment);
      if (screen.state === "blocked") return NextResponse.json({ error: blockedMessage(screen).replace("sent to the model", "saved"), screen: screenNote(screen) }, { status: 422 });
    }

    const known = voterFrom(req);
    const voterId = known ?? newVoterId();
    const c = await vote(params.id, { voterId, changeId: body.changeId, stance: body.stance, comment: body.comment });
    const res = NextResponse.json({ consult: publicView(c, voterId) }, { headers: noStore });
    if (!known) res.cookies.set(VOTER_COOKIE, signVoter(voterId), { httpOnly: true, sameSite: "lax", secure: isHttps(req), path: "/api/next/consult", maxAge: VOTER_COOKIE_MAX_AGE_S });
    return res;
  } catch (e) {
    return fail(e);
  }
}
