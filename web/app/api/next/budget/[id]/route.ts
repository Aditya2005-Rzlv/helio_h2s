import { NextResponse } from "next/server";
import { isHttps, newVoterId, readJson, signVoter } from "@/lib/next/consult/http";
import { ConsultError } from "@/lib/next/consult/rules";
import { MAX_SUBMIT_BODY_BYTES, PLAYER_COOKIE, PLAYER_COOKIE_MAX_AGE_S, PLAYER_COOKIE_PATH, playerFrom } from "@/lib/next/budget/http";
import { BudgetError, publicView, submit, view } from "@/lib/next/budget/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown) => (e instanceof BudgetError || e instanceof ConsultError ? NextResponse.json({ error: e.message }, { status: e.status }) : NextResponse.json({ error: e instanceof Error ? e.message : "request failed" }, { status: 500 }));
const noStore = { "Cache-Control": "no-store" };

/** GET → { game }: the budget, the options, the room's split so far and the asking phone's own split. Never the owner key. */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    return NextResponse.json({ game: await view(params.id, playerFrom(req)) }, { headers: noStore });
  } catch (e) {
    return fail(e);
  }
}

/**
 * POST { action: "submit", allocation: { [optionId]: usd } } → { game }
 *      One split per phone; sending again replaces the earlier one.
 *      The phone is recognised by a signed httpOnly cookie, set here when it is missing.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const body = await readJson(req, MAX_SUBMIT_BODY_BYTES);
    if (body.action !== "submit") return NextResponse.json({ error: 'action must be "submit"' }, { status: 400 });
    const known = playerFrom(req);
    const voterId = known ?? newVoterId();
    const g = await submit(params.id, voterId, body.allocation);
    const res = NextResponse.json({ game: publicView(g, voterId) }, { headers: noStore });
    if (!known) res.cookies.set(PLAYER_COOKIE, signVoter(voterId), { httpOnly: true, sameSite: "lax", secure: isHttps(req), path: PLAYER_COOKIE_PATH, maxAge: PLAYER_COOKIE_MAX_AGE_S });
    return res;
  } catch (e) {
    return fail(e);
  }
}
