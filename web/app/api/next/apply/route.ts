import { NextRequest, NextResponse } from "next/server";
import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import { buildDraft } from "@/lib/next/apply/agent";
import { acceptProposal, checkProposal, conceptProposal, proposalPrompt } from "@/lib/next/apply/farmTender";
import { readApplyRequest } from "@/lib/next/apply/request";
import { guardFromCheck, guardReasonForError, guardWithRecorded, guardWithoutModel, type GuardRecord, type GuardReason } from "@/lib/next/guard";
import { recordedFrom } from "@/lib/replay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST { geometry, overrides?, site, applicant }  (a rooftop farm drawn in the plan)
// POST { farmInput, site, applicant }             (a building's roof)
//   → { answers, steps, checklist, proposal: { text, source: "code" | "gemini", note? }, farm, guard? }
//
// The server recomputes the farm itself, so no answer carries a number from the browser. Field
// values are chosen by code only. When a Gemini key is configured, Gemini may tidy the wording of
// the concept proposal; its text is used only if every number in it is one of the farm's figures
// and nothing required was dropped. Otherwise the code paragraph is kept and `note` says why.
// When the wording pass was attempted, `guard` reports the check on its text (figures found, figures
// that are not the farm's, whose paragraph is returned); it is absent when no wording pass was asked for.
// `guard.recorded` is set when Gemini's text was a recorded response served by replay (lib/replay.ts).
export async function POST(req: NextRequest) {
  let body: any;
  try {
    const raw = await req.text();
    if (raw.length > 200_000) return NextResponse.json({ error: "request too large" }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }

  let parsed;
  try {
    parsed = readApplyRequest(body);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "bad request" }, { status: 400 });
  }
  const { farm, site, applicant } = parsed;
  const codeText = conceptProposal(farm);
  const summary = { roofAreaM2: farm.roofAreaM2, growingAreaM2: farm.growingAreaM2, kgPerYear: farm.kgPerYear, system: farm.input.system, cropMix: farm.input.cropMix };
  const FEATURE = "apply.proposal";
  let recorded: ReturnType<typeof recordedFrom>;
  const reply = (text: string | undefined, note?: string, checked?: GuardRecord) => {
    const guard = checked && guardWithRecorded(checked, recorded);
    const draft = buildDraft(farm, site, applicant, text);
    return NextResponse.json({ answers: draft.answers, steps: draft.steps, checklist: draft.checklist, proposal: { text: draft.proposal, source: text ? "gemini" : "code", ...(note ? { note } : {}) }, farm: summary, ...(guard ? { guard } : {}) });
  };
  const code = (why: string, guard: GuardRecord) => reply(undefined, `The concept proposal is the paragraph written by code: ${why}.`, guard);
  const noModel = (why: string, reason: GuardReason) => code(why, guardWithoutModel({ feature: FEATURE, reason }));

  if (farm.growingAreaM2 <= 0 || body?.tidy === false) return reply(undefined);
  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return noModel("no wording model is configured on the server", "unavailable");
  try {
    const res = await geminiFetch(
      "gemini-3.8-flash",
      "generateContent",
      {
        contents: [{ parts: [{ text: proposalPrompt(codeText) }] }],
        generationConfig: { temperature: 0.2, thinkingConfig: { thinkingLevel: "low" } },
      },
      { key, signal: AbortSignal.timeout(20_000), replay: "next.apply" },
    );
    recorded = recordedFrom(res);
    if (!res.ok) return noModel(`the wording request failed with HTTP ${res.status}`, "error");
    const data = await res.json();
    const out: string = (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p?.text ?? "").join("").replace(/\s+/g, " ").trim();
    const verdict = acceptProposal(out, codeText, farm);
    if (!out) return noModel(`the wording model was not used because ${verdict.ok === false ? verdict.why : "it returned an empty answer"}`, "empty");
    // The same number check acceptProposal runs, repeated here only to report its figures.
    const guard = guardFromCheck({ feature: FEATURE, text: out, check: checkProposal(out, farm), accepted: verdict.ok });
    if (verdict.ok === false) return code(`the wording model was not used because ${verdict.why}`, guard);
    return reply(out, undefined, guard);
  } catch (e: any) {
    return noModel(e?.name === "TimeoutError" || e?.name === "AbortError" ? "the wording model gave no answer within 20 seconds" : "the wording request failed", guardReasonForError(e));
  }
}
