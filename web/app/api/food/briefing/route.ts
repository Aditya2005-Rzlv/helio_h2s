import { NextRequest, NextResponse } from "next/server";
import districts from "@/data/food/districts.json";
import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import { simulateFood, type FoodDecision, type FoodShock } from "@/lib/food/engine";
import { BRIEFING_ROLES, briefingFacts, briefingPlain, briefingPrompt, checkBriefing, codeBriefing, type BriefingRole } from "@/lib/food/briefing";
import { guardFromCheck, guardReasonForError, guardWithRecorded, guardWithoutModel, type GuardRecord, type GuardReason } from "@/lib/next/guard";
import { recordedFrom } from "@/lib/replay";
import { FOOD_SCENARIOS, type FoodDistrict } from "@/lib/food/types";

export const runtime = "nodejs";
const ALL = districts as unknown as FoodDistrict[];

// POST {lgd, role, shock, decisions} → {text, source: "gemini" | "code", note?, facts, guard}
//
// The server re-runs the engine itself, so the numbers never come from the browser or from Gemini.
// Gemini only rewords them; if its text contains a number that is not in the fact list, the
// code-written briefing is returned instead and `note` says why. `guard` reports the check itself:
// how many figures the model's text contained, which were not in the fact list, and whose text is returned.
// `guard.recorded` is set when Gemini's text was a recorded response served by replay (lib/replay.ts).
export async function POST(req: NextRequest) {
  let body: any;
  try {
    const text = await req.text();
    if (text.length > 20_000) return NextResponse.json({ error: "request too large" }, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const district = ALL.find((d) => d.lgd === Number(body?.lgd));
  if (!district) return NextResponse.json({ error: "unknown district" }, { status: 400 });
  const role: BriefingRole = BRIEFING_ROLES.includes(body?.role) ? body.role : "officer";
  const shock = body?.shock as FoodShock;
  if (!shock || !FOOD_SCENARIOS.includes(shock.scenario)) return NextResponse.json({ error: "unknown scenario" }, { status: 400 });
  const decisions: FoodDecision[] = Array.isArray(body?.decisions) ? body.decisions.slice(0, 7) : [];

  // "Plan for a poor harvest": treat the poor end of the range (1 year in 10) as the case to brief on.
  const range = district.shock[shock.scenario];
  const planned: FoodDistrict = body?.planFor === "poor" && range ? { ...district, shock: { ...district.shock, [shock.scenario]: { p10: range.p10, p50: range.p10, p90: range.p50 } } } : district;

  let result;
  try {
    result = simulateFood(planned, shock, decisions);
  } catch {
    return NextResponse.json({ error: "could not run the model with these inputs" }, { status: 400 });
  }
  const facts = briefingFacts(result);
  const FEATURE = "food.briefing";
  let recorded: ReturnType<typeof recordedFrom>;
  const code = (note: string, guard: GuardRecord) => NextResponse.json({ text: codeBriefing(result, role).join(" "), source: "code", note, facts, guard: guardWithRecorded(guard, recorded) });
  const noModel = (note: string, reason: GuardReason) => code(note, guardWithoutModel({ feature: FEATURE, reason, facts }));

  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return noModel("no API key is configured on the server", "unavailable");
  try {
    const res = await geminiFetch(
      "gemini-3.8-flash",
      "generateContent",
      {
        contents: [{ parts: [{ text: briefingPrompt(result, role, facts) }] }],
        generationConfig: { temperature: 0.3, thinkingConfig: { thinkingLevel: "low" } },
      },
      { key, signal: AbortSignal.timeout(40_000), replay: "food.briefing" },
    );
    recorded = recordedFrom(res);
    if (!res.ok) return noModel(`the request failed with HTTP ${res.status}`, "error");
    const data = await res.json();
    const out: string = (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p?.text ?? "").join("").trim();
    if (!out) return noModel("it returned an empty answer", "empty");
    const check = checkBriefing(out, facts);
    const guard = guardFromCheck({ feature: FEATURE, text: briefingPlain(out), check, facts });
    if (!check.ok) return code(`its text used numbers that are not in the fact list (${check.unsupported.slice(0, 4).join(", ")})`, guard);
    return NextResponse.json({ text: out, source: "gemini", facts, guard: guardWithRecorded(guard, recorded) });
  } catch (e: any) {
    return noModel(e?.name === "TimeoutError" || e?.name === "AbortError" ? "no answer within 40 seconds" : "the request failed", guardReasonForError(e));
  }
}
