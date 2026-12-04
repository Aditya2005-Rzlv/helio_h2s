import { NextRequest, NextResponse } from "next/server";
import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import { recordedFrom } from "@/lib/replay";
import { blockedMessage, screenNote, screenText } from "@/lib/next/modelArmor";
import { MAX_HEADLINE_CHARS, NOT_UNDERSTOOD, describeParsed, headlinePrompt, parseHeadlineLocally, validateParsed } from "@/lib/next/headline";
import { savedRoute } from "@/lib/savedRoute";

export const runtime = "nodejs";

// POST {text} → {parsed | null, source: "gemini" | "rules", readAs, note?, recorded?}
//
// Gemini suggests a reading as JSON limited to the allowed presets, foods and sources. Its answer
// is cleaned by validateParsed, which returns null for anything outside those lists and ranges.
// With no key, a failed call or an answer that is not allowed, the keyword reader is used instead
// and `note` says why. Nothing is run here: the reading goes back to the person to confirm.
// `recorded: { at }` is present when Gemini's answer was a recorded response served by replay (lib/replay.ts).
async function handlePOST(req: NextRequest) {
  let body: any;
  try {
    const raw = await req.text();
    if (raw.length > 4_000) return NextResponse.json({ error: "request too large" }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const text = typeof body?.text === "string" ? body.text.replace(/\s+/g, " ").trim() : "";
  if (!text) return NextResponse.json({ error: "text required" }, { status: 400 });
  if (text.length > MAX_HEADLINE_CHARS) return NextResponse.json({ error: `text too long (max ${MAX_HEADLINE_CHARS} characters)` }, { status: 400 });
  const screen = await screenText(text);
  if (screen.state === "blocked") return NextResponse.json({ error: blockedMessage(screen), screen: screenNote(screen) }, { status: 422 });

  let recorded: ReturnType<typeof recordedFrom>;
  const mark = () => (recorded ? { recorded } : {});
  const rules = (note: string) => {
    const parsed = parseHeadlineLocally(text);
    return NextResponse.json({ parsed, source: "rules", readAs: describeParsed(parsed), note, ...mark() });
  };

  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return rules("no API key is configured on the server, so keywords were used");
  try {
    const res = await geminiFetch(
      "gemini-3.8-flash",
      "generateContent",
      {
        contents: [{ parts: [{ text: headlinePrompt(text) }] }],
        generationConfig: { temperature: 0.1, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } },
      },
      { key, signal: AbortSignal.timeout(12_000), replay: "next.headline" },
    );
    recorded = recordedFrom(res);
    if (!res.ok) return rules(`the request failed with HTTP ${res.status}, so keywords were used`);
    const data = await res.json();
    const out: string = (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p?.text ?? "").join("").trim();
    let raw: any;
    try {
      raw = JSON.parse(out);
    } catch {
      return rules("the answer was not valid JSON, so keywords were used");
    }
    if (raw && typeof raw === "object" && raw.kind === "none") return NextResponse.json({ parsed: null, source: "gemini", readAs: NOT_UNDERSTOOD, ...mark() });
    const parsed = validateParsed(raw);
    if (!parsed) return rules("the answer used a food, source, preset or amount that is not allowed, so keywords were used");
    return NextResponse.json({ parsed, source: "gemini", readAs: describeParsed(parsed), ...mark() });
  } catch (e: any) {
    return rules(e?.name === "TimeoutError" || e?.name === "AbortError" ? "no answer within 12 seconds, so keywords were used" : "the request failed, so keywords were used");
  }
}

export const POST = savedRoute("next.headline", handlePOST, undefined, (body) => body.source === "gemini");
