import { NextResponse } from "next/server";
import { DEFAULT_SWEEP_THRESHOLDS, explainTrigger, normaliseRule, replayTrigger, sweepThresholds } from "@/lib/food/triggers";
import { approveTrigger, armTrigger, declineTrigger, findDistrict, fireTrigger, getTrigger, seriesFor, TriggerPayError, triggerView, voidTrigger } from "@/lib/food/triggerPay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown) => (e instanceof TriggerPayError ? NextResponse.json({ error: e.message }, { status: e.status }) : NextResponse.json({ error: e instanceof Error ? e.message : "request failed" }, { status: 500 }));

/**
 * POST { action: "replay", lgd, rule } → { district, replay, sweep, explanation }
 *      Replays the rule over the district's past forecasts. No payment is involved.
 * POST { action: "arm", lgd, rule, amountCents?, payeeEmail } → { trigger, ownerKey }
 *      Places one PayPal hold (sandbox only) for the rule.
 * POST { action: "fire", id, ownerKey, year } → { trigger, year, movedMoney, message }
 *      Re-runs the replay for that year on the server. If the rule fired, the trigger waits for
 *      approval with the evidence. This never moves money.
 * POST { action: "approve", id, ownerKey, role } → { trigger, movedMoney, message }
 *      The only action that captures the hold and pays. Refused unless a fired rule is waiting.
 * POST { action: "decline", id, ownerKey, role, reason? } → { trigger }
 *      Records the refusal. The hold stays in place.
 * POST { action: "void", id, ownerKey } → { trigger }
 * POST { action: "get", id, ownerKey } → { trigger }
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  try {
    switch (body.action) {
      case "replay": {
        const district = findDistrict(body.lgd);
        if (!district) return NextResponse.json({ error: "no such district" }, { status: 404 });
        const rule = normaliseRule(body.rule);
        const series = seriesFor(district.lgd);
        const replay = replayTrigger(district, series, rule);
        return NextResponse.json({ district: replay.district, replay, sweep: sweepThresholds(district, series, rule, DEFAULT_SWEEP_THRESHOLDS), explanation: explainTrigger(replay.summary) });
      }
      case "arm": {
        const t = await armTrigger({ lgd: body.lgd, rule: body.rule, amountCents: body.amountCents, payeeEmail: body.payeeEmail });
        return NextResponse.json({ trigger: triggerView(t), ownerKey: t.ownerKey });
      }
      case "fire": {
        const r = await fireTrigger(String(body.id ?? ""), body.ownerKey, body.year);
        return NextResponse.json({ trigger: triggerView(r.record), year: r.year, movedMoney: r.movedMoney, message: r.message });
      }
      case "approve": {
        const r = await approveTrigger(String(body.id ?? ""), body.ownerKey, body.role);
        return NextResponse.json({ trigger: triggerView(r.record), movedMoney: r.movedMoney, message: r.message });
      }
      case "decline":
        return NextResponse.json({ trigger: triggerView(await declineTrigger(String(body.id ?? ""), body.ownerKey, body.role, body.reason)) });
      case "void":
        return NextResponse.json({ trigger: triggerView(await voidTrigger(String(body.id ?? ""), body.ownerKey)) });
      case "get":
        return NextResponse.json({ trigger: triggerView(await getTrigger(String(body.id ?? ""), body.ownerKey)) });
      default:
        return NextResponse.json({ error: 'action must be "replay", "arm", "fire", "approve", "decline", "void" or "get"' }, { status: 400 });
    }
  } catch (e) {
    return fail(e);
  }
}
