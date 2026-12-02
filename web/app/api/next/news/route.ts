import { NextResponse } from "next/server";
import { AREAS } from "@/lib/compass/areas";
import { NEWS_COUNTRIES, cleanAreaName, type NewsCountry } from "@/lib/next/news";
import { newsWatch } from "@/lib/next/newsServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POST { areaName, country: "sg" | "in", refresh?: boolean } → today's press items for the area.
//
// One search with Google Search grounding is made per area per day and saved under .data/news
// (lib/next/newsServer.ts, lib/next/newsStore.ts). Opening the panel again reads the saved day. A
// refresh makes a new search only when the saved one is at least 30 minutes old. When the search
// fails, the most recent saved day is served with its date and the reason; the answer is still
// HTTP 200, with `status` "stale" or "unavailable" and a `failure`.
//
// Grounding with Google Search, generateContent REST:
//   Request:  { contents, tools: [{ googleSearch: {} }] }
//   Response: candidates[0].groundingMetadata = {
//               webSearchQueries: string[],
//               searchEntryPoint: { renderedContent },
//               groundingChunks: [{ web: { uri, title } }],
//               groundingSupports: [{ segment: { partIndex, startIndex, endIndex, text }, groundingChunkIndices }]
//             }
// Source links are taken from groundingChunks only (lib/next/news.ts). A line that no
// groundingSupport ties to a chunk is dropped and counted; URLs in the model's prose are never used.
//
// The area name goes into the search prompt, so it is checked first: a Singapore name must be a
// planning area in data/sg/areas.json (or "Singapore"); an India name must be a plain place name.
//
// Response: NewsWatchResponse (lib/next/newsServer.ts). `recorded: { at }` is present when the model
// response behind the items was a recorded one served by replay (lib/replay.ts).

// Per-IP limit, in memory: right for one server; several instances need a shared store.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 12;
const MAX_REFRESH_PER_WINDOW = 3;
const hits = new Map<string, number[]>();
function limited(bucket: string, max: number, now = Date.now()): boolean {
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= max) {
    hits.set(bucket, recent);
    return true;
  }
  recent.push(now);
  hits.set(bucket, recent);
  return false;
}
const ipOf = (req: Request) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "local";

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** The name as the search may use it, or null. Singapore names come from the planning-area index, spelled as it spells them. */
function knownArea(raw: unknown, country: NewsCountry): string | null {
  const name = cleanAreaName(raw);
  if (!name) return null;
  if (country === "in") return name;
  if (norm(name) === "singapore") return "Singapore";
  return AREAS.find((a) => norm(a.name) === norm(name))?.name ?? null;
}

export async function POST(req: Request) {
  let body: any;
  try {
    const raw = await req.text();
    if (raw.length > 1_000) return NextResponse.json({ error: "request too large" }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const country = NEWS_COUNTRIES.find((c) => c === body?.country);
  if (!country) return NextResponse.json({ error: 'country must be "sg" or "in"' }, { status: 400 });
  const areaName = knownArea(body?.areaName, country);
  if (!areaName) return NextResponse.json({ error: country === "sg" ? "areaName must be a Singapore planning area." : "areaName must be a place name of 2 to 60 letters." }, { status: 400 });
  const refresh = body?.refresh === true;

  const ip = ipOf(req);
  const tooMany = { error: "Too many requests from this address. Try again in a minute." };
  if (limited(ip, MAX_PER_WINDOW)) return NextResponse.json(tooMany, { status: 429, headers: { "Retry-After": "60" } });
  if (refresh && limited(`${ip}|refresh`, MAX_REFRESH_PER_WINDOW)) return NextResponse.json(tooMany, { status: 429, headers: { "Retry-After": "60" } });

  return NextResponse.json(await newsWatch({ areaName, country, refresh }));
}
