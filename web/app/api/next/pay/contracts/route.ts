import { NextResponse } from "next/server";
import { ContractError, contractView, createContract, listOwnedContracts } from "@/lib/next/pay/contract";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (e: unknown) => (e instanceof ContractError ? NextResponse.json({ error: e.message }, { status: e.status }) : NextResponse.json({ error: e instanceof Error ? e.message : "request failed" }, { status: 500 }));

/**
 * POST { action: "create", areaId, areaName, year, modifier, totalCents, payeeEmail, vendorCheck? } → { contract, ownerKey }
 *      Makes an outcome contract on one plan change and places one PayPal hold per tranche (sandbox only).
 *      The owner key is returned here only. `vendorCheck` is optional: a vendor screening result with
 *      the decision a person recorded (lib/next/vendorCheck.ts). It is checked for shape, stored and
 *      returned with the contract; it changes nothing else.
 *      Optional `requiredPasses` (default 2) and `minDaysBetween` (default 30): how many passing visits
 *      "Working" needs before the contract closes and how many days apart they must be; bounds are in
 *      VISIT_RULES (lib/next/pay/contractRules.ts). The "Working" share is split equally between the
 *      visits, with one hold each. `modifier.geometry`, when sent, is kept to compare a photo's position.
 * POST { action: "list", pairs: [{ id, key }] } → { contracts }
 *      The planner's own contracts: only those whose owner key the browser holds.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  try {
    if (body.action === "list") {
      const pairs = Array.isArray(body.pairs) ? body.pairs.filter((p: any) => p && typeof p.id === "string" && typeof p.key === "string") : [];
      return NextResponse.json({ contracts: (await listOwnedContracts(pairs)).map(contractView) });
    }
    if (body.action === "create") {
      const c = await createContract({ areaId: body.areaId, areaName: body.areaName, year: body.year, modifier: body.modifier, totalCents: body.totalCents, payeeEmail: body.payeeEmail, vendorCheck: body.vendorCheck, vendorOverride: body.vendorOverride, requiredPasses: body.requiredPasses, minDaysBetween: body.minDaysBetween });
      return NextResponse.json({ contract: contractView(c), ownerKey: c.ownerKey });
    }
    return NextResponse.json({ error: 'action must be "create" or "list"' }, { status: 400 });
  } catch (e) {
    return fail(e);
  }
}
