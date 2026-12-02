import { NextRequest, NextResponse } from "next/server";
import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import { guardFromCheck, guardReasonForError, guardWithRecorded, guardWithoutModel, type GuardRecord, type GuardReason } from "@/lib/next/guard";
import { recordedFrom } from "@/lib/replay";
import { checkNumbers } from "@/lib/next/numbers";
import { STANCES, checkStatement, personaById, plainStatement, statementPrompt, type Stance } from "@/lib/next/townhall";

export const runtime = "nodejs";

// POST {personaId, stance, reason, facts, planSummary, fallback?} → {text, source: "gemini" | "code", note?, guard}
//
// The stance and every number are decided by code before this route is called. Gemini only words
// a two-sentence statement. If its text changes the stance, runs long, or uses a number that is
// not in the fact list, the code-written statement is returned instead and `note` says why.
// `guard` reports the check: the figures found in the model's text, the ones not in the fact list,
// and whose text is returned. `guard.recorded` is set when Gemini's text was a recorded response
// served by replay (lib/replay.ts).
import { blockedMessage, screenNote, screenText } from "@/lib/next/modelArmor";
export async function POST(req: NextRequest) {
  let body: any;
  try {
    const raw = await req.text();
    if (raw.length > 8_000) return NextResponse.json({ error: "request too large" }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const persona = personaById(String(body?.personaId ?? ""));
  if (!persona) return NextResponse.json({ error: "unknown persona" }, { status: 400 });
  if (!STANCES.includes(body?.stance)) return NextResponse.json({ error: "stance must be support, oppose or unsure" }, { status: 400 });
  const stance = body.stance as Stance;

  const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const reason = line(body?.reason, 200);
  const planSummary = line(body?.planSummary, 400);
  const screen = await screenText([reason, planSummary].filter(Boolean).join(". "));
  if (screen.state === "blocked") return NextResponse.json({ error: blockedMessage(screen), screen: screenNote(screen) }, { status: 422 });
  const facts = (Array.isArray(body?.facts) ? body.facts : [])
    .slice(0, 12)
    .map((f: any) => ({ label: line(f?.label, 160), value: Number(f?.value) }))
    .filter((f: { label: string; value: number }) => f.label && Number.isFinite(f.value));
  const values: number[] = facts.map((f: { value: number }) => f.value);

  // The code-written statement: the one the browser built from the same facts if it passes the
  // same check, otherwise one rebuilt here from the stance and the main reason.
  const sent = line(body?.fallback, 420);
  const rebuilt = plainStatement(stance, reason);
  const codeText = sent && checkStatement(sent, stance, values).ok ? sent : checkStatement(rebuilt, stance, values).ok ? rebuilt : plainStatement(stance, "");
  const FEATURE = "townhall.statement";
  let recorded: ReturnType<typeof recordedFrom>;
  const code = (note: string, guard: GuardRecord) => NextResponse.json({ text: codeText, source: "code", note, guard: guardWithRecorded(guard, recorded) });
  const noModel = (note: string, reason: GuardReason) => code(note, guardWithoutModel({ feature: FEATURE, reason, facts }));

  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return noModel("no API key is configured on the server", "unavailable");
  try {
    const res = await geminiFetch(
      "gemini-3.8-flash",
      "generateContent",
      {
        contents: [{ parts: [{ text: statementPrompt({ persona, stance, reason, facts, planSummary }) }] }],
        generationConfig: { temperature: 0.5, thinkingConfig: { thinkingLevel: "low" } },
      },
      { key, signal: AbortSignal.timeout(40_000), replay: "next.townhall" },
    );
    recorded = recordedFrom(res);
    if (!res.ok) return noModel(`the request failed with HTTP ${res.status}`, "error");
    const data = await res.json();
    const out: string = (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p?.text ?? "").join("").replace(/\s+/g, " ").trim();
    const check = checkStatement(out, stance, values);
    if (!out) return noModel(check.why ?? "it returned an empty answer", "empty");
    // The same number check checkStatement runs, repeated here only to report its figures.
    const guard = guardFromCheck({ feature: FEATURE, text: out, check: checkNumbers(out, values), accepted: check.ok, facts });
    if (!check.ok) return code(check.why ?? "its text failed the check", guard);
    return NextResponse.json({ text: out, source: "gemini", guard: guardWithRecorded(guard, recorded) });
  } catch (e: any) {
    return noModel(e?.name === "TimeoutError" || e?.name === "AbortError" ? "no answer within 40 seconds" : "the request failed", guardReasonForError(e));
  }
}
