import { NextRequest, NextResponse } from "next/server";
import {
  ruleBasedInterpret,
  coerceAiInterpretation,
  interpretationPrompt,
} from "@/lib/compass/parser/interpretIntervention";
import { geminiFetch, geminiConfigured } from "@/lib/gemini";

export const runtime = "nodejs";
export const maxDuration = 20;


/**
 * Open intervention parser: free text → simulable effect primitives.
 * Tries Gemini for a semantic mapping; ALWAYS falls back to the deterministic
 * keyword parser so it works with no key and never fails the demo.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const text = String(body?.text ?? "").trim();
  if (!text || text.length < 2) {
    return NextResponse.json({ error: "text required" }, { status: 400 });
  }
  if (text.length > 300) {
    return NextResponse.json({ error: "text too long (max 300 chars)" }, { status: 400 });
  }

  const fallback = ruleBasedInterpret(text);
  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return NextResponse.json(fallback);

  try {
    const res = await geminiFetch("gemini-3.8-flash", "generateContent", {
        contents: [{ parts: [{ text: interpretationPrompt(text) }] }],
        generationConfig: { temperature: 0.2, responseMimeType: "application/json" },
      }, { key, signal: AbortSignal.timeout(25_000) }); // past this, the keyword parser answers instead
    if (!res.ok) return NextResponse.json(fallback);
    const data = await res.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    const parsed = JSON.parse(stripFences(raw));
    const coerced = coerceAiInterpretation(text, parsed);
    return NextResponse.json(coerced ?? fallback);
  } catch {
    return NextResponse.json(fallback);
  }
}

/** Gemini sometimes wraps JSON in ```json fences despite the mime hint. */
function stripFences(s: string): string {
  return s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
}
