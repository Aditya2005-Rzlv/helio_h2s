import { NextRequest, NextResponse } from "next/server";
import { geminiFetch, geminiConfigured } from "@/lib/gemini";
import { CHALLENGE_FEATURE, challengeFacts, challengePrompt, checkObjections, parseChallengeRequest } from "@/lib/next/challenger";
import { guardFromCheck, guardReasonForError, guardWithRecorded, guardWithoutModel, type GuardReason } from "@/lib/next/guard";
import { recordedFrom } from "@/lib/replay";
import { savedRoute } from "@/lib/savedRoute";

export const runtime = "nodejs";
export const maxDuration = 30;

const MODEL = "gemini-3.8-flash";
const TIMEOUT_MS = 15_000;
const strip = (s: string) => s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();

/**
 * The model-written half of the challenger. The model is sent the plan's changes, the area's name
 * and the engine's figures as a numbered fact list, and nothing else: the request is rebuilt here
 * from a fixed set of fields, so reasons, notes or findings a caller might attach never reach it.
 * It returns at most five objections, each tied to one fact and each with a check that could be
 * run. An objection with a figure that is not in the fact list is dropped and counted. `guard`
 * reports the number check; `guard.recorded` is set when the answer was a recorded response
 * (lib/replay.ts). When the model gives nothing usable, `objections` is empty and `note` says why.
 */
async function handlePOST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const request = parseChallengeRequest(body);
  if (!request) return NextResponse.json({ error: "a plan with at least one change and its result figures are required" }, { status: 400 });

  const facts = challengeFacts(request);
  let recorded: ReturnType<typeof recordedFrom>;
  const none = (note: string, reason: GuardReason) =>
    NextResponse.json({ objections: [], dropped: 0, source: "none", note, facts, guard: guardWithRecorded(guardWithoutModel({ feature: CHALLENGE_FEATURE, reason, facts }), recorded) });

  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return none("No language model is configured, so only the fixed checks are shown.", "unavailable");
  try {
    const res = await geminiFetch(
      MODEL,
      "generateContent",
      { contents: [{ parts: [{ text: challengePrompt(request, facts) }] }], generationConfig: { temperature: 0.3, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } } },
      { key, signal: AbortSignal.timeout(TIMEOUT_MS), replay: "next.challenge" },
    );
    recorded = recordedFrom(res);
    if (!res.ok) return none(`The language model answered HTTP ${res.status}, so only the fixed checks are shown.`, "error");
    const data = await res.json();
    const text = strip(data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "");
    if (!text) return none("The language model returned nothing, so only the fixed checks are shown.", "empty");
    const checked = checkObjections(JSON.parse(text), facts, request);
    const kept = checked.objections.length;
    const guard = guardWithRecorded(guardFromCheck({ feature: CHALLENGE_FEATURE, text: checked.text, check: checked.check, accepted: kept > 0, reason: checked.dropped > 0 ? (checked.droppedFor.figure > 0 ? "numbers" : "rules") : undefined, facts }), recorded);
    const note = kept
      ? checked.dropped
        ? `${checked.dropped} ${checked.dropped === 1 ? "objection was" : "objections were"} dropped by the checks.`
        : ""
      : "None of the language model's objections passed the checks, so only the fixed checks are shown.";
    return NextResponse.json({ objections: checked.objections, dropped: checked.dropped, droppedFor: checked.droppedFor, source: kept ? "model" : "none", note, facts, guard });
  } catch (e: any) {
    const reason = guardReasonForError(e);
    return none(reason === "timeout" ? "The language model did not answer in time, so only the fixed checks are shown." : reason === "format" ? "The language model's answer could not be read, so only the fixed checks are shown." : "The language model could not be reached, so only the fixed checks are shown.", reason);
  }
}

export const POST = savedRoute("next.challenge", handlePOST, undefined, (body) => Array.isArray(body.objections) && body.objections.length > 0);
