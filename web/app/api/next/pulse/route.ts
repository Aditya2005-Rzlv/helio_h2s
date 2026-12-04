import { NextRequest, NextResponse } from "next/server";
import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import { cleanAreaName } from "@/lib/next/news";
import { NEWS_MODEL } from "@/lib/next/newsServer";
import { PULSE_CACHE_MS, PULSE_LABEL, parsePulse, pulsePrompt, pulseSources, pulseTopics, type PulseResult } from "@/lib/next/pulse";
import { savedRoute } from "@/lib/savedRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Live public opinion for the kinds of change in a plan (lib/next/pulse.ts). One web search per
// area and topic set, kept for twenty minutes so repeated opens do not search again.

const COUNTRIES: Record<string, string> = { sg: "Singapore", th: "Thailand", in: "India", vn: "Vietnam" };
const cache = new Map<string, PulseResult>();
const inFlight = new Map<string, Promise<PulseResult | { error: string; status: number }>>();
const hits = new Map<string, number[]>();
function limited(ip: string, now = Date.now()): boolean {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 6) return true;
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return false;
}

async function search(areaName: string, topics: string[]): Promise<PulseResult | { error: string; status: number }> {
  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return { error: "Web search is not configured on this deployment.", status: 503 };
  const now = new Date();
  try {
    const res = await geminiFetch(
      NEWS_MODEL,
      "generateContent",
      {
        contents: [{ parts: [{ text: pulsePrompt(areaName, topics, now.toISOString().slice(0, 10)) }] }],
        tools: [{ googleSearch: {} }],
        generationConfig: { temperature: 0.1, thinkingConfig: { thinkingLevel: "low" } },
      },
      { key, signal: AbortSignal.timeout(50_000) },
    );
    if (!res.ok) return { error: `The search answered HTTP ${res.status}.`, status: 502 };
    const data = await res.json().catch(() => null);
    const candidate = data?.candidates?.[0];
    const text = (Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []).map((p: any) => (p?.thought ? "" : typeof p?.text === "string" ? p.text : "")).join("");
    const { sources, searchQueries } = pulseSources(candidate?.groundingMetadata);
    if (!sources.length && !searchQueries.length) return { error: "The model answered without searching, so nothing is shown.", status: 502 };
    const { points, overall } = parsePulse(text, topics);
    return { areaName, topics, checkedAt: now.toISOString(), points, sources, searchQueries, overall, label: PULSE_LABEL };
  } catch (e: any) {
    const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
    return { error: timedOut ? "The search took too long." : "The search failed.", status: 504 };
  }
}

async function handlePOST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const areaName = cleanAreaName(body?.areaName);
  if (!areaName) return NextResponse.json({ error: "A place name is required." }, { status: 400 });
  const country = COUNTRIES[String(body?.country ?? "")] ?? "";
  const place = country && areaName.toLowerCase() !== country.toLowerCase() ? `${areaName}, ${country}` : areaName;
  const topics = pulseTopics(body?.kinds);
  const id = `${place.toLowerCase()}|${[...topics].sort().join(",")}`;
  const hit = cache.get(id);
  if (hit && Date.now() - Date.parse(hit.checkedAt) < PULSE_CACHE_MS && !body?.refresh) return NextResponse.json({ ...hit, cached: true });
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  if (limited(ip)) return NextResponse.json({ error: "Too many searches in a minute. Try again shortly." }, { status: 429 });
  let run = inFlight.get(id);
  if (!run) {
    run = search(place, topics).finally(() => inFlight.delete(id));
    inFlight.set(id, run);
  }
  let out = await run;
  if ("error" in out) return NextResponse.json({ error: out.error }, { status: out.status });
  // Small places are often not discussed by name. When the area search finds nothing, the same
  // topics are searched across the country, and the answer says that it was widened.
  if (!out.points.length && country && place !== country) {
    const wider = await search(country, topics);
    if (!("error" in wider) && wider.points.length) out = { ...wider, areaName: out.areaName, searchQueries: [...out.searchQueries, ...wider.searchQueries].slice(0, 8), widenedTo: country };
  }
  if (cache.size > 200) cache.clear();
  cache.set(id, out);
  return NextResponse.json(out);
}

export const POST = savedRoute("next.pulse", handlePOST, (b) => ({ areaName: b?.areaName ?? null, country: b?.country ?? null, kinds: b?.kinds ?? null }));
