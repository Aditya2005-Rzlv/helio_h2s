import { NextRequest, NextResponse } from "next/server";
import { geminiFetch, geminiConfigured } from "@/lib/gemini";
import { recordedFrom } from "@/lib/replay";
import { TOOL_DECLARATIONS, chatSystemPrompt, keywordCalls, sanitiseCalls } from "@/lib/next/chat";
import { predictIntent } from "@/lib/next/intentBaseline";
import { readWithSmallModel, smallReaderUrl, wakeSmallReader } from "@/lib/next/smallReader";
import { blockedMessage, screenNote, screenText } from "@/lib/next/modelArmor";
import { decide, toolDecisionFrom, toolDisagreement, toolQuestion } from "@/lib/next/decisions";
import { savedRoute } from "@/lib/savedRoute";

/** Below this the trained reader's answer is not used and the keyword reader answers instead. */
const TRAINED_READER_MIN_CONFIDENCE = 0.9;

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * Chat editing: one instruction in, a list of tool calls out. The model (Gemini function calling)
 * only chooses tools and arguments; the browser applies them with the same validating code used
 * by the keyword reader. Without Gemini — or if it fails — a small trained reader or the keyword reader answers and the
 * response says so (`source`), never pretending a model was used. `recorded: { at }` is present
 * when Gemini's answer was a recorded response served by replay (lib/replay.ts).
 *
 * Alongside whichever reader answers, Google's decision model is asked one question: which tool
 * does this instruction call for. Its choice and probability go back as `decision`, and a note is
 * added when it is firm and the reader chose a different tool. It never changes the calls.
 */
/** Which readers this deployment has, so the chat box can offer the small model only where it runs. */
export async function GET() {
  await wakeSmallReader();
  return NextResponse.json({ gemini: geminiConfigured(process.env.GEMINI_API_KEY ?? ""), smallReader: smallReaderUrl() !== null });
}

async function handlePOST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const text = String(body?.text ?? "").trim();
  if (text.length < 2) return NextResponse.json({ error: "text required" }, { status: 400 });
  if (text.length > 400) return NextResponse.json({ error: "text too long (max 400 chars)" }, { status: 400 });
  // Typed text is screened before any model sees it. If the screen cannot run, the request continues and says so.
  const screen = await screenText(text);
  if (screen.state === "blocked") return NextResponse.json({ calls: [], source: "screen", reply: blockedMessage(screen), screen: screenNote(screen) });
  const key = process.env.GEMINI_API_KEY ?? "";
  const decisionP = geminiConfigured(key) ? decide(text, { tool: toolQuestion(TOOL_DECLARATIONS) }, { key, timeoutMs: 4000 }).then(toolDecisionFrom) : Promise.resolve(null);
  const send = async (payload: { calls: { name: string }[]; note?: string } & Record<string, unknown>) => {
    const decision = await decisionP;
    const differs = toolDisagreement(decision, payload.calls[0]?.name ?? null);
    return NextResponse.json({ ...payload, ...(decision ? { decision } : {}), ...(differs ? { note: payload.note ? `${payload.note} ${differs}` : differs } : {}) });
  };
  const c = body?.context ?? {};
  const changes: { id: string; label: string; kind: string; builtYear: number }[] = (Array.isArray(c.changes) ? c.changes : [])
    .slice(0, 40)
    .map((x: any) => ({ id: String(x?.id ?? "").slice(0, 60), label: String(x?.label ?? "").slice(0, 80), kind: String(x?.kind ?? "").slice(0, 30), builtYear: Number(x?.builtYear) || 0 }));
  const places: string[] = (Array.isArray(c.places) ? c.places : []).slice(0, 200).map((p: any) => String(p).slice(0, 60));
  // Without Gemini a small trained reader answers when it is confident; otherwise the keyword reader does.
  // Without Gemini: the classic trained reader answers when it is confident, then the fine-tuned small
  // model where one is running, then the keyword reader. The response always says which one answered.
  const small = async (why: string) => {
    const r = await readWithSmallModel(text, changes);
    const calls = r ? sanitiseCalls(r.calls) : [];
    return r && calls.length ? { calls, source: "small", model: r.model, ms: r.ms, screen: screenNote(screen), note: `${why}, so our fine-tuned small model (${r.model}) interpreted this in ${r.ms} ms.` } : null;
  };
  const local = async (why: string) => {
    try {
      const guess = predictIntent(text, changes);
      const calls = sanitiseCalls(guess.calls);
      if (calls.length && guess.confidence >= TRAINED_READER_MIN_CONFIDENCE) return { calls, source: "trained", note: `${why}, so a small trained reader interpreted this.` };
    } catch {
      // fall through to the next reader
    }
    return (await small(why)) ?? { calls: keywordCalls(text, changes), source: "keywords", note: `${why}, so a keyword reader interpreted this.` };
  };

  // The planner can ask for the small model by name. If it is not running or cannot read this, say so and carry on.
  let smallMiss = "";
  if (body?.reader === "small") {
    const answered = await small("You chose the small model");
    if (answered) return send({ ...answered, note: undefined });
    smallMiss = smallReaderUrl() ? "The small model could not read this" : "The small model is not running here";
  }

  if (!geminiConfigured(key)) return send(await local(smallMiss ? `${smallMiss} and Gemini is not configured` : "Gemini is not configured"));

  try {
    const res = await geminiFetch(
      "gemini-3.8-flash",
      "generateContent",
      {
        systemInstruction: { parts: [{ text: chatSystemPrompt({ areaName: String(c.areaName ?? "this area").slice(0, 60), year: Number(c.year) || 2026, places, changes, selected: c.selectedId ? String(c.selectedId).slice(0, 60) : null, shocks: (Array.isArray(c.shocks) ? c.shocks : []).slice(0, 10).map(String) }) }] },
        contents: [{ role: "user", parts: [{ text }] }],
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        toolConfig: { functionCallingConfig: { mode: "AUTO" } },
        generationConfig: { temperature: 0.1, thinkingConfig: { thinkingLevel: "low" } },
      },
      { key, signal: AbortSignal.timeout(8_000), replay: "next.chat" }
    );
    if (!res.ok) return send(await local(`Gemini answered HTTP ${res.status}`));
    const recorded = recordedFrom(res);
    const data = await res.json();
    const parts: any[] = data?.candidates?.[0]?.content?.parts ?? [];
    const calls = sanitiseCalls(parts.filter((p) => p?.functionCall).map((p) => ({ name: p.functionCall.name, args: p.functionCall.args ?? {} })));
    const reply = parts.filter((p) => typeof p?.text === "string").map((p) => p.text).join(" ").trim().slice(0, 300);
    return send({ calls, source: "gemini", ...(smallMiss ? { note: `${smallMiss}, so Gemini interpreted it.` } : {}), screen: screenNote(screen), ...(calls.length ? {} : { reply: reply || "I can add, move, resize, retime or remove changes, add stress tests, and undo." }), ...(recorded ? { recorded } : {}) });
  } catch (e: any) {
    return send(await local(`Gemini did not answer (${e?.name ?? "error"})`));
  }
}

export const POST = savedRoute("next.chat", handlePOST, (b) => ({ text: String(b?.text ?? "").trim().toLowerCase(), reader: b?.reader ?? null, context: b?.context ?? null }), (body) => body.source === "gemini");
