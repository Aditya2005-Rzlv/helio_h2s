// A plain-language account of a flood's chain of effects.
// A language model writes it from the chain's own sentences; fixed rules then check that it uses
// no number the chain does not hold. If the model is unavailable or adds a number, the account is
// the chain's sentences joined, and the answer says which of the two it is.
import { NextResponse } from "next/server";
import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import { checkNumbers } from "@/lib/next/numbers";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_SENTENCES = 8, MAX_SENTENCE = 420, MAX_FACTS = 120;

export async function POST(req: Request) {
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "The request is not JSON." }, { status: 400 }); }
  const sentences: string[] = Array.isArray(body?.sentences) ? body.sentences.filter((s: unknown) => typeof s === "string" && s.trim()).slice(0, MAX_SENTENCES).map((s: string) => s.slice(0, MAX_SENTENCE)) : [];
  const facts: number[] = Array.isArray(body?.facts) ? body.facts.filter((x: unknown) => typeof x === "number" && Number.isFinite(x)).slice(0, MAX_FACTS) : [];
  const event = typeof body?.event === "string" ? body.event.replace(/[^\p{L}\p{N} ,.:()-]/gu, "").slice(0, 120) : "this flood";
  if (!sentences.length) return NextResponse.json({ error: "No chain was sent." }, { status: 400 });
  const plain = sentences.join(" ");
  const rules = (why: string) => NextResponse.json({ text: plain, by: "rules", why });

  const key = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(key)) return rules("no language model is set up");
  try {
    const res = await geminiFetch(
      "gemini-3.8-flash",
      "generateContent",
      {
        systemInstruction: { parts: [{ text: "You explain the knock-on effects of a flood to a city officer in plain words. Write one short paragraph of four to six sentences that walks from the water, to the fields, to food, to what households do, and ends with the one thing most worth acting on. Use only the numbers given in the statements, written exactly as given. Do not add any number, date, place or cause that is not in the statements. Say 'about' where the statement does. No lists, no headings." }] },
        contents: [{ role: "user", parts: [{ text: `Flood: ${event}\nStatements:\n${sentences.map((s) => `- ${s}`).join("\n")}` }] }],
        generationConfig: { temperature: 0.2, thinkingConfig: { thinkingLevel: "low" } },
      },
      { key, signal: AbortSignal.timeout(20_000) }
    );
    if (!res.ok) return rules(`the language model answered HTTP ${res.status}`);
    const data = await res.json();
    const text = (data?.candidates?.[0]?.content?.parts ?? []).filter((p: any) => typeof p?.text === "string").map((p: any) => p.text).join(" ").replace(/\s+/g, " ").trim().slice(0, 1400);
    if (!text) return rules("the language model returned nothing");
    const checked = checkNumbers(text, facts, (x) => Number.isInteger(x) && x >= 0 && x <= 3);
    if (!checked.ok) return rules("the language model added a number that is not in the chain");
    return NextResponse.json({ text, by: "model" });
  } catch (e: any) {
    return rules(`the language model did not answer (${e?.name ?? "error"})`);
  }
}
