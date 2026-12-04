import { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Short, stable addresses for printed material: /go/features, /go/watch, /go/vote.
// Each one forwards to the address held in a service setting, so a printed code keeps working
// when the destination changes. A link with no destination yet shows a short holding page.

interface Link {
  env: string;
  fallback?: string;
  title: string;
  waiting: string;
}

const LINKS: Record<string, Link> = {
  features: { env: "GO_FEATURES", fallback: "/features", title: "Feature list", waiting: "" },
  watch: { env: "GO_WATCH", title: "Video", waiting: "The video will be here shortly. Please try again in a little while." },
  vote: { env: "GO_VOTE", title: "Vote on the plan", waiting: "Voting is not open yet. Please scan again in a moment." },
};

/** A destination is either a path on this site or a full https address. Anything else is ignored. */
function destination(raw: string | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (v.startsWith("/") && !v.startsWith("//")) return v;
  try {
    return new URL(v).protocol === "https:" ? v : null;
  } catch {
    return null;
  }
}

function holding(title: string, message: string, status: number): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · HELIOS</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d12;color:#fff;font:18px/1.5 system-ui,sans-serif}main{max-width:28rem;padding:2rem}p{color:#d6d9e0}small{letter-spacing:.3em;color:#fcd34d}</style></head><body><main><small>HELIOS</small><h1>${title}</h1><p>${message}</p></main></body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

export async function GET(_req: NextRequest, { params }: { params: { slug: string } }) {
  const link = LINKS[params.slug];
  if (!link) return holding("Not found", "This short link does not exist.", 404);
  const to = destination(process.env[link.env]) ?? link.fallback ?? null;
  if (!to) return holding(link.title, link.waiting, 200);
  return new Response(null, { status: 307, headers: { Location: to, "Cache-Control": "no-store" } });
}
