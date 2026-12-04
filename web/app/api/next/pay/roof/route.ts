import { NextResponse } from "next/server";
import { createRoofOrder, getRoofOrder, releaseRoofOrder, retryRoofHold, ROOF_DEPOSIT_CENTS, roofInstallers, RoofOrderError, roofOrderView } from "@/lib/next/pay/roofOrder";
import { payApi } from "@/lib/next/pay/paypal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown) => (e instanceof RoofOrderError ? NextResponse.json({ error: e.message }, { status: e.status }) : NextResponse.json({ error: e instanceof Error ? e.message : "request failed" }, { status: 500 }));

/** GET → the installers a home-owner can reserve, the survey deposit, and how payments run here. */
export async function GET() {
  const installers = roofInstallers().map((v) => ({ name: v.name, website: v.website, offers: v.offers, limitations: v.limitations, reputation: v.reputation, verification: v.verification, rating: v.rating }));
  return NextResponse.json({ installers, depositCents: ROOF_DEPOSIT_CENTS, mode: payApi().mode });
}

/**
 * POST { action: "create", installer, address, lat, lng, kwp } → { order, ownerKey }
 *      Reserves an installer's survey for a sized roof and places the PayPal hold (sandbox only).
 * POST { action: "get" | "retry" | "release", id, key } → { order }
 *      The owner reads the reservation, retries a failed hold, or cancels and releases it.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  try {
    if (body.action === "create") {
      const o = await createRoofOrder(body);
      return NextResponse.json({ order: roofOrderView(o), ownerKey: o.ownerKey });
    }
    if (body.action === "get") return NextResponse.json({ order: roofOrderView(await getRoofOrder(body.id, body.key)) });
    if (body.action === "retry") return NextResponse.json({ order: roofOrderView(await retryRoofHold(body.id, body.key)) });
    if (body.action === "release") return NextResponse.json({ order: roofOrderView(await releaseRoofOrder(body.id, body.key)) });
    return NextResponse.json({ error: 'action must be "create", "get", "retry" or "release"' }, { status: 400 });
  } catch (e) {
    return fail(e);
  }
}
