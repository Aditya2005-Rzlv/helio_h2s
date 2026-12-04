import { NextResponse } from "next/server";
import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import { recordedFrom } from "@/lib/replay";
import { savedRoute } from "@/lib/savedRoute";
import {
  VENDOR_CHECK_LIMITS, directoryFindings, findDirectoryVendor, parseGroundedFindings, scoreVendor, sourceSite, vendorCheckPrompt,
  type GroundingMetadata, type VendorFinding,
} from "@/lib/next/vendorCheck";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST { vendorName, city } → the screening of one vendor from the directory.
//
// The vendor must be in data/vendor_directory.json: an unknown name is a 404, so this route cannot
// be used to screen arbitrary names. The directory record becomes findings; a language model with
// Google Search grounding is then asked for recent public reporting about the company; the fixed
// rules in lib/next/vendorCheck.ts compute the score. The model never sets the score or the band.
//
// Grounding with Google Search, generateContent REST (checked 2026-11-29):
//   https://aistudio.google.com/docs/google-search            (guide; lists Gemini 3.8 Flash as supported)
//   https://aistudio.google.com/api-reference/generate-content (Tool.googleSearch, GroundingMetadata)
//   https://docs.cloud.google.com/vertex-ai/generative-ai/docs/grounding/grounding-with-google-search (same shape on Vertex)
// Request:  { contents, tools: [{ googleSearch: {} }] }
// Response: candidates[0].groundingMetadata = {
//             webSearchQueries: string[],
//             searchEntryPoint: { renderedContent },            // Search suggestions markup, shown as provided
//             groundingChunks: [{ web: { uri, title } }],       // the sources
//             groundingSupports: [{ segment: { partIndex, startIndex, endIndex, text }, groundingChunkIndices }]
//           }                                                   // startIndex/endIndex are byte offsets in the part
// Source URLs are taken from groundingChunks only. A statement that no groundingSupport ties to a
// chunk is dropped and counted; URLs in the model's prose are never used.
//
// Response: { vendor, mode: "live" | "directory-only", reason?, score, band, bandReason, confidence,
//             confidenceBasis, lines, conditions, findings, unscored, sources, searchQueries,
//             searchSuggestionsHtml?, guard, limits, rulesVersion, checkedAt, recorded? }
// `recorded: { at }` is present when the model response was a recorded one served by replay (lib/replay.ts).

const MODEL = "gemini-3.8-flash";
const TIMEOUT_MS = 30_000;
const FEATURE = "next.vendor-check";

// Per-IP limit, in memory: right for one server; several instances need a shared store.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 6;
const hits = new Map<string, number[]>();
function limited(ip: string, now = Date.now()): boolean {
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  return false;
}
const ipOf = (req: Request) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "local";

interface SearchOutcome {
  mode: "live" | "directory-only";
  reason?: string;
  findings: VendorFinding[];
  produced: number;
  kept: number;
  droppedNoSource: number;
  searchQueries: string[];
  searchSuggestionsHtml?: string;
  recorded?: { at: string };
}

const none = (reason: string, recorded?: { at: string }): SearchOutcome => ({
  mode: "directory-only",
  reason: `${reason} This result uses the directory record only; no search findings are shown.`,
  findings: [], produced: 0, kept: 0, droppedNoSource: 0, searchQueries: [], ...(recorded ? { recorded } : {}),
});

async function search(vendor: NonNullable<ReturnType<typeof findDirectoryVendor>>, now: Date): Promise<SearchOutcome> {
  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return none("No language model key is configured on the server, so no search was run.");
  let recorded: { at: string } | undefined;
  try {
    const res = await geminiFetch(
      MODEL,
      "generateContent",
      {
        contents: [{ parts: [{ text: vendorCheckPrompt(vendor, now) }] }],
        tools: [{ googleSearch: {} }],
        generationConfig: { temperature: 0.1, thinkingConfig: { thinkingLevel: "low" } },
      },
      { key, signal: AbortSignal.timeout(TIMEOUT_MS), replay: FEATURE },
    );
    recorded = recordedFrom(res);
    if (!res.ok) return none(`The search request failed with HTTP ${res.status}.`, recorded);
    const data = await res.json().catch(() => null);
    const candidate = data?.candidates?.[0];
    if (!candidate) return none("The search returned no answer.", recorded);
    // Thought parts carry no answer text; they keep their place so part indices match the API's.
    const parts: string[] = (candidate.content?.parts ?? []).map((p: any) => (p?.thought ? "" : typeof p?.text === "string" ? p.text : ""));
    const meta: GroundingMetadata | null = candidate.groundingMetadata && typeof candidate.groundingMetadata === "object" ? candidate.groundingMetadata : null;
    const parsed = parseGroundedFindings(parts, meta, vendor, now);
    const searched = parsed.searchQueries.length > 0 || (meta?.groundingChunks?.length ?? 0) > 0;
    if (!searched) {
      return { ...none("The model answered without running a search, so nothing it wrote was used.", recorded), produced: parsed.produced, droppedNoSource: parsed.produced };
    }
    const html = meta?.searchEntryPoint?.renderedContent;
    return {
      mode: "live",
      findings: parsed.findings, produced: parsed.produced, kept: parsed.kept, droppedNoSource: parsed.droppedNoSource,
      searchQueries: parsed.searchQueries,
      ...(typeof html === "string" && html.length > 0 && html.length <= 40_000 ? { searchSuggestionsHtml: html } : {}),
      ...(recorded ? { recorded } : {}),
    };
  } catch (e: any) {
    const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
    return none(timedOut ? `The search gave no answer within ${TIMEOUT_MS / 1000} seconds.` : "The search request failed.", recorded);
  }
}

async function handlePOST(req: Request) {
  let body: any;
  try {
    const raw = await req.text();
    if (raw.length > 2_000) return NextResponse.json({ error: "request too large" }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  if (typeof body?.vendorName !== "string" || typeof body?.city !== "string") return NextResponse.json({ error: "vendorName and city are required" }, { status: 400 });
  const vendor = findDirectoryVendor(body.vendorName, body.city);
  if (!vendor) return NextResponse.json({ error: "That vendor is not in the directory for that city. Only directory vendors can be screened." }, { status: 404 });
  if (limited(ipOf(req))) return NextResponse.json({ error: "Too many screenings from this address. Try again in a minute." }, { status: 429, headers: { "Retry-After": "60" } });

  const now = new Date();
  const fromDirectory = directoryFindings(vendor);
  const s = await search(vendor, now);
  const findings = [...fromDirectory, ...s.findings];
  const result = scoreVendor(vendor, findings, { now });

  const sources = new Map<string, { url: string; title?: string; date?: string; site: string; origin: "directory" | "search"; findingIds: string[] }>();
  for (const f of findings) {
    if (!f.sourceUrl || result.unscored.includes(f)) continue;
    for (const src of [{ url: f.sourceUrl, title: f.sourceTitle, date: f.sourceDate }, ...(f.otherSources ?? [])]) {
      const have = sources.get(src.url);
      if (have) have.findingIds.push(f.id);
      else sources.set(src.url, { url: src.url, ...(src.title ? { title: src.title } : {}), ...(src.date ? { date: src.date } : {}), site: sourceSite(src), origin: f.origin, findingIds: [f.id] });
    }
  }

  return NextResponse.json({
    vendor: { name: vendor.name, city: vendor.city, website: vendor.website, verification: vendor.verification, forKind: vendor.forKind },
    mode: s.mode,
    ...(s.reason ? { reason: s.reason } : {}),
    score: result.score,
    band: result.band,
    bandReason: result.bandReason,
    confidence: result.confidence,
    confidenceBasis: result.confidenceBasis,
    lines: result.lines,
    conditions: result.conditions,
    findings,
    unscored: result.unscored,
    sources: [...sources.values()],
    searchQueries: s.searchQueries,
    ...(s.searchSuggestionsHtml ? { searchSuggestionsHtml: s.searchSuggestionsHtml } : {}),
    // What happened to the model's statements. Sources come from the API's grounding metadata only.
    guard: {
      feature: FEATURE,
      at: now.toISOString(),
      source: s.mode === "live" ? "model" : "code",
      statementsProduced: s.produced,
      statementsKept: s.kept,
      statementsDroppedNoSource: s.droppedNoSource,
    },
    limits: VENDOR_CHECK_LIMITS,
    rulesVersion: result.rulesVersion,
    checkedAt: now.toISOString(),
    ...(s.recorded ? { recorded: s.recorded } : {}),
  });
}

export const POST = savedRoute("next.vendor-check", handlePOST, (b) => ({ vendorName: b?.vendorName ?? null, city: b?.city ?? null }), (body) => body.mode !== "directory-only");
