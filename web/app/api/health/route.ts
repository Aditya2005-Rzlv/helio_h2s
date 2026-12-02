import { NextResponse } from "next/server";
import { firestoreConfig } from "@/lib/next/firestore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ ok: true, service: "helio-scout", records: firestoreConfig() ? "firestore" : "files" });
}
