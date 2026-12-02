import { NextRequest, NextResponse } from "next/server";
import { readDrafts, writeDrafts } from "@/lib/compass/compliance/drafts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Human review of a Gemma-drafted rule: approve, reject or reset, with an optional note. */
export async function POST(req: NextRequest) {
  const { id, status, note } = await req.json();
  if (!["approved", "rejected", "pending"].includes(status)) return NextResponse.json({ error: "bad status" }, { status: 400 });
  const drafts = await readDrafts();
  const d = drafts.find((x) => x.id === id);
  if (!d) return NextResponse.json({ error: "not found" }, { status: 404 });
  d.status = status;
  d.note = note ?? d.note;
  d.reviewed = new Date().toISOString();
  await writeDrafts(drafts);
  return NextResponse.json({ ok: true, draft: d });
}
