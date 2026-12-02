import { NextRequest, NextResponse } from "next/server";
import { geminiFetch, geminiConfigured } from "@/lib/gemini";
import { guardFromCheck, guardReasonForError, guardWithRecorded, guardWithoutModel, type GuardRecord } from "@/lib/next/guard";
import { recordedFrom } from "@/lib/replay";
import { geminiTourPrompt, parseTourRequest, recipeScript, scriptFigures, tourFacts, validateScript, TOUR_INPUT_LIMITS } from "@/lib/next/tour";

export const runtime = "nodejs";

// POST {areaName, areaView, modifiers, summary?, shocks?} → {script, problems, note?, guard}
//
// Gemini picks the shots and writes the captions; `validateScript` checks every id, move, duration,
// year and every number in every caption. If Gemini is not configured, fails, or its script does not
// survive the checks, the standard (recipe) tour is returned with source "recipe" and a `note`
// saying why — a recipe script is never labelled as Gemini's. `guard` reports the number check on
// Gemini's title and captions: figures found, figures that are not in the plan's facts, and whether
// any of its text was replaced by code-written text. `guard.recorded` is set when Gemini's script
// was a recorded response served by replay (lib/replay.ts).
export async function POST(req: NextRequest) {
  let text: string;
  try {
    text = await req.text();
  } catch {
    return NextResponse.json({ error: "could not read the request body" }, { status: 400 });
  }
  if (text.length > TOUR_INPUT_LIMITS.maxBodyChars) return NextResponse.json({ error: "request too large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const parsed = parseTourRequest(body);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { input } = parsed;

  const FEATURE = "tour.script";
  let recorded: ReturnType<typeof recordedFrom>;
  const recipe = (note: string, guard: GuardRecord, problems: string[] = []) => NextResponse.json({ script: recipeScript(input), problems, note, guard: guardWithRecorded(guard, recorded) });

  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return recipe("no API key is configured on the server", guardWithoutModel({ feature: FEATURE, reason: "unavailable" }));

  let raw: unknown;
  try {
    const res = await geminiFetch(
      "gemini-3.8-flash",
      "generateContent",
      {
        contents: [{ parts: [{ text: geminiTourPrompt(tourFacts(input)) }] }],
        generationConfig: { temperature: 0.6, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } },
      },
      { key, signal: AbortSignal.timeout(40_000), replay: "next.tour" }
    );
    recorded = recordedFrom(res);
    if (!res.ok) return recipe(`the request failed with HTTP ${res.status}`, guardWithoutModel({ feature: FEATURE, reason: "error" }));
    const data = await res.json();
    const out = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    if (!out) return recipe("it returned an empty answer", guardWithoutModel({ feature: FEATURE, reason: "empty" }));
    raw = JSON.parse(stripFences(out));
  } catch (e: any) {
    const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
    return recipe(timedOut ? "no answer within 40 seconds" : e instanceof SyntaxError ? "its answer was not valid JSON" : "the request failed", guardWithoutModel({ feature: FEATURE, reason: guardReasonForError(e) }));
  }

  const checked = validateScript(raw, input, "gemini");
  // validateScript decides what is kept; this only reports what the number check found in the model's text.
  const figures = scriptFigures(raw, input);
  const numbers = { ok: figures.unsupported.length === 0, unsupported: figures.unsupported };
  if (!checked.ok) return recipe("its script did not pass the checks", guardFromCheck({ feature: FEATURE, text: "", figuresChecked: figures.figuresChecked, check: numbers, accepted: false }), checked.problems);
  // The script is the model's, but a caption or title that failed its check was rewritten by code.
  const guard: GuardRecord = { ...guardFromCheck({ feature: FEATURE, text: "", figuresChecked: figures.figuresChecked, check: numbers, accepted: true }), replaced: figures.textReplaced };
  if (figures.textReplaced) guard.reason = figures.unsupported.length ? "numbers" : "rules";
  return NextResponse.json({ script: checked.script, problems: checked.problems, guard: guardWithRecorded(guard, recorded) });
}

/** Gemini sometimes wraps JSON in ```json fences despite the mime hint. */
function stripFences(s: string): string {
  return s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
}
