// POST /api/compass/agent — proxy to the HELIOS engine's ADK agent team (engine/api /agent/chat).
// The engine runs on Cloud Run (ENGINE_URL) or locally on :8080. Fails soft with a clear reason.

import { NextResponse } from "next/server";

export const maxDuration = 300;

const ENGINE = process.env.ENGINE_URL ?? "http://localhost:8080";

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  if (!body?.question || typeof body.question !== "string") {
    return NextResponse.json({ error: "question required" }, { status: 400 });
  }
  try {
    const r = await fetch(`${ENGINE}/agent/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: body.question.slice(0, 2000), session_id: body.sessionId }),
      signal: AbortSignal.timeout(290_000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return NextResponse.json({ error: j?.detail ?? `engine returned ${r.status}` }, { status: 502 });
    return NextResponse.json(j);
  } catch (e: any) {
    if (e?.name === "TimeoutError") return NextResponse.json({ error: "The agent team is taking too long (Gemini on Vertex AI is busy). Try again, or ask a narrower question." }, { status: 504 });
    return NextResponse.json({ error: "The agent service is not reachable right now, so the agent team cannot answer. The rest of the workspace does not depend on it." }, { status: 503 });
  }
}
