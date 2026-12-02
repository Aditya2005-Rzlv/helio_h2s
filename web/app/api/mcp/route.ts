import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { handleBody, SERVER_INFO, TOOLS, type ToolBackend } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Model Context Protocol endpoint (Streamable HTTP, stateless). See lib/mcp/server.ts.
//
//   POST /api/mcp   one JSON-RPC message or a batch → JSON
//   GET  /api/mcp   a plain description of the server (MCP clients do not need it)
//
// MCP_TOKEN, when set, is required as a bearer token. Every tool is read-only either way.

const MAX_BODY_CHARS = 20_000;
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60;
const hits = new Map<string, number[]>();

function limited(key: string): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5_000) for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  return recent.length > MAX_PER_WINDOW;
}

function authorised(req: Request): boolean {
  const want = process.env.MCP_TOKEN ?? "";
  if (!want) return true;
  const got = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(got), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Loop back to this server directly: behind Cloud Run the public origin is not reachable from inside the container.
const origin = () => `http://127.0.0.1:${process.env.PORT ?? 3000}`;

const backend: ToolBackend = {
  async engine(tool, args) {
    const r = await fetch(`${origin()}/api/studio/tools`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tool, args }), cache: "no-store", signal: AbortSignal.timeout(110_000) });
    const d = await r.json().catch(() => null);
    if (!d?.ok) throw new Error(d?.error ?? `engine answered HTTP ${r.status}`);
    return d.result;
  },
  async get(path) {
    const r = await fetch(`${origin()}${path}`, { cache: "no-store", signal: AbortSignal.timeout(60_000) });
    const d = await r.json().catch(() => null);
    if (!r.ok) throw new Error(d?.error ?? `HTTP ${r.status}`);
    return d;
  },
};

const rpcFail = (code: number, message: string, status: number, headers?: Record<string, string>) => NextResponse.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status, headers });

export async function POST(req: Request) {
  if (!authorised(req)) return rpcFail(-32001, "a valid bearer token is required", 401, { "WWW-Authenticate": "Bearer" });
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  if (limited(ip)) return rpcFail(-32002, "too many requests; try again in a minute", 429, { "Retry-After": "60" });
  const raw = await req.text();
  if (raw.length > MAX_BODY_CHARS) return rpcFail(-32600, "request too large", 413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return rpcFail(-32700, "body must be JSON", 400);
  }
  const answer = await handleBody(body, backend);
  // Notifications get no body.
  if (answer === null) return new NextResponse(null, { status: 202 });
  return NextResponse.json(answer, { headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  return NextResponse.json({
    ...SERVER_INFO,
    protocol: "Model Context Protocol, Streamable HTTP (stateless). POST JSON-RPC 2.0 messages to this URL.",
    auth: process.env.MCP_TOKEN ? "bearer token" : "none",
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description })),
  });
}

// This server never opens a stream and keeps no session to end.
export async function DELETE() {
  return new NextResponse(null, { status: 405, headers: { Allow: "GET, POST" } });
}
