import { NextRequest, NextResponse } from "next/server";
import { geminiFetch, geminiConfigured } from "@/lib/gemini";
import { buildingFacts, answerFromFacts, askBuildingPrompt, checkAnswerNumbers, checkBuildingAnswer, type BuildingInput } from "@/lib/next/askBuilding";
import { guardFromCheck, guardReasonForError, guardWithRecorded, guardWithoutModel, type GuardReason } from "@/lib/next/guard";
import { recordedFrom } from "@/lib/replay";
import { blockedMessage, screenNote, screenText } from "@/lib/next/modelArmor";

export const runtime = "nodejs";
export const maxDuration = 30;

const strip = (s: string) => s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();

/**
 * Ask a building. Facts are rebuilt on the server from the building's measured geometry (never
 * taken as free text from the browser), the model answers from those facts only, and its answer
 * is checked: cited fields must exist and every number must be in the facts. A failed check
 * returns the code-written answer instead, with the reason. `guard` reports the number check:
 * the figures found in the model's answer, the ones not in the facts, and whose answer is returned.
 * `guard.recorded` is set when Gemini's answer was a recorded response served by replay (lib/replay.ts).
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const question = String(body?.question ?? "").trim();
  const b = body?.building ?? {};
  if (question.length < 2 || question.length > 300) return NextResponse.json({ error: "question must be 2–300 characters" }, { status: 400 });
  const screen = await screenText(question);
  if (screen.state === "blocked") return NextResponse.json({ error: blockedMessage(screen), screen: screenNote(screen) }, { status: 422 });
  const num = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : NaN);
  const input: BuildingInput = {
    lng: num(b.lng), lat: num(b.lat), height: num(b.height), footprintM2: num(b.footprintM2), hdb: !!b.hdb,
    areaName: String(b.areaName ?? "Singapore").slice(0, 60),
    bca: b.bca ? { name: b.bca.name ? String(b.bca.name).slice(0, 100) : undefined, type: b.bca.type ? String(b.bca.type).slice(0, 60) : undefined, euiLatest: Number.isFinite(Number(b.bca.euiLatest)) ? Number(b.bca.euiLatest) : undefined, euiYear: b.bca.euiYear ? String(b.bca.euiYear).slice(0, 8) : undefined, certificate: b.bca.certificate ? String(b.bca.certificate).slice(0, 60) : undefined } : null,
  };
  if ([input.lng, input.lat, input.height, input.footprintM2].some((v) => Number.isNaN(v)) || input.height < 0 || input.height > 400 || input.footprintM2 <= 0 || input.footprintM2 > 500_000)
    return NextResponse.json({ error: "building geometry missing or out of range" }, { status: 400 });

  const facts = buildingFacts(input);
  const fallback = answerFromFacts(question, facts);
  const FEATURE = "askBuilding.answer";
  let recorded: ReturnType<typeof recordedFrom>;
  const fromFacts = (note: string, reason: GuardReason) => NextResponse.json({ answer: fallback.answer, fieldsUsed: fallback.fieldsUsed, source: "facts", check: { ok: true, problems: [] }, note, facts, guard: guardWithRecorded(guardWithoutModel({ feature: FEATURE, reason, facts }), recorded) });

  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return fromFacts("Gemini is not configured, so this answer was assembled by code from the facts.", "unavailable");
  try {
    const res = await geminiFetch("gemini-3.8-flash", "generateContent", { contents: [{ parts: [{ text: askBuildingPrompt(question, facts) }] }], generationConfig: { temperature: 0.1, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } } }, { key, signal: AbortSignal.timeout(40_000), replay: "next.ask-building" });
    recorded = recordedFrom(res);
    if (!res.ok) return fromFacts(`Gemini answered HTTP ${res.status}, so this answer was assembled by code from the facts.`, "error");
    const data = await res.json();
    const raw = JSON.parse(strip(data?.candidates?.[0]?.content?.parts?.[0]?.text ?? ""));
    const checked = checkBuildingAnswer(raw, facts);
    if (!checked) return fromFacts("Gemini's reply could not be read, so this answer was assembled by code from the facts.", "format");
    // The same number check checkBuildingAnswer runs, repeated here only to report its figures.
    const guard = guardWithRecorded(guardFromCheck({ feature: FEATURE, text: raw.answer, check: checkAnswerNumbers(raw.answer, facts), accepted: checked.check.ok, facts }), recorded);
    if (!checked.check.ok) return NextResponse.json({ answer: fallback.answer, fieldsUsed: fallback.fieldsUsed, source: "facts", check: checked.check, note: "Gemini's answer failed the fact check and was discarded; this answer was assembled by code.", facts, guard });
    return NextResponse.json({ ...checked, facts, guard });
  } catch (e: any) {
    return fromFacts(`Gemini did not answer (${e?.name ?? "error"}), so this answer was assembled by code from the facts.`, guardReasonForError(e));
  }
}
