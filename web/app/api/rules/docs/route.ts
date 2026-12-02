import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { PAGES_DIR, readDrafts } from "@/lib/compass/compliance/drafts";
import { reconcileDraft, KIND_HINT } from "@/lib/compass/compliance/reconcile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let docs: { slug: string; title: string; pages: number }[] = [];
  try {
    const files = (await fs.readdir(PAGES_DIR)).filter((f) => f.endsWith(".json"));
    docs = await Promise.all(
      files.map(async (f) => {
        const d = JSON.parse(await fs.readFile(path.join(PAGES_DIR, f), "utf-8"));
        return { slug: f.replace(/\.json$/, ""), title: d.title, pages: d.pages.length };
      })
    );
  } catch {}
  // Each draft is checked against the hand-built engine rules (two independent readings of the law).
  const drafts = (await readDrafts()).map((d) => ({ ...d, engine: reconcileDraft(d), hint: KIND_HINT[d.kind]?.how }));
  return NextResponse.json({ docs: docs.sort((a, b) => a.title.localeCompare(b.title)), drafts });
}
