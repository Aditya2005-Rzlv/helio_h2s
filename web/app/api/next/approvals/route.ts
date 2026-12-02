import { NextResponse } from "next/server";
import { auditRow, recordAudit } from "@/lib/next/auditLog";
import { approvalTally, listApprovals, readApproval, saveApproval } from "@/lib/next/approvals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST { decision, area, changeIds, shocks?, sessionId?, numbersTraced?, untracedNumbers? } → { record }
//      Records that a person applied or declined a plan an agent team proposed.
// GET  → { records, tally }: the latest decisions, newest first.

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 30;
const hits = new Map<string, number[]>();
function limited(key: string): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(key, recent);
  return recent.length > MAX_PER_WINDOW;
}

export async function POST(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  if (limited(ip)) return NextResponse.json({ error: "Too many requests from this address. Try again in a minute." }, { status: 429, headers: { "Retry-After": "60" } });
  const raw = await req.text();
  if (raw.length > 6_000) return NextResponse.json({ error: "request too large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const read = readApproval(body);
  if ("error" in read) return NextResponse.json({ error: read.error }, { status: 400 });
  try {
    const record = await saveApproval(read.value);
    const audit = await recordAudit(auditRow("plan_decision", { id: record.id, at: record.at, area: record.area, outcome: record.decision, detail: { team: record.team, sessionId: record.sessionId, changeIds: record.changeIds, shocks: record.shocks, numbersTraced: record.numbersTraced, untracedNumbers: record.untracedNumbers.length } }));
    return NextResponse.json({ record, audit: audit.written ? "bigquery" : "file_only" });
  } catch {
    return NextResponse.json({ error: "the decision could not be recorded" }, { status: 503 });
  }
}

export async function GET() {
  const records = await listApprovals();
  return NextResponse.json({ records, tally: approvalTally(records) }, { headers: { "Cache-Control": "no-store" } });
}
