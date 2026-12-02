import { promises as fs } from "fs";
import { NextRequest, NextResponse } from "next/server";
import { floodFilePath } from "@/lib/flood/sim";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET ?case=id&path=frames/depth_03.png → one stored layer image (or JSON file) of a case.
// Only .png and .json inside the case folder are served; anything else is refused with 400, a
// missing file with 404. The page adds &v=<time the case was generated>, so a rewritten case gets
// new addresses and the long cache time is safe.
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const file = await floodFilePath(q.get("case") ?? "", q.get("path") ?? "");
  if ("refused" in file) return NextResponse.json({ error: file.refused }, { status: file.status, headers: { "Cache-Control": "no-store" } });
  try {
    const body = await fs.readFile(file.path);
    return new NextResponse(new Uint8Array(body), {
      headers: { "Content-Type": file.contentType, "Content-Length": String(body.byteLength), "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
    });
  } catch {
    return NextResponse.json({ error: "no such file" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
}
