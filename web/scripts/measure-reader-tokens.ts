// Counts the input tokens one chat instruction costs each way, on the 188 hard instructions
// (ml/chat-intent/data_hard/hard_test.jsonl):
//   · the long way: the Gemini function-calling request the chat route sends (system prompt, tool
//     declarations, the instruction), counted by the Gemini API's own countTokens;
//   · our way: the prompt the fine-tuned Gemma reader is given (ml/chat-intent/prompt_header.txt,
//     the plan, the instruction), counted with that model's tokenizer.
// The Gemini request is built with no place list, which is the smallest request the app can send;
// in the app up to 200 place names are added. Output tokens are not counted here.
// Writes data/next/reader_tokens.json. Needs GEMINI_API_KEY; makes 188 countTokens calls.
//
//   npx tsx scripts/measure-reader-tokens.ts
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TOOL_DECLARATIONS, chatSystemPrompt } from "../lib/next/chat";

const MODEL = "gemini-3.8-flash";
const root = path.join(__dirname, "..");
const rows: { id: string; category: string; text: string; changes?: { id?: string; label: string; kind: string; builtYear?: number }[] }[] = readFileSync(path.join(root, "..", "ml", "chat-intent", "data_hard", "hard_test.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const manifest = JSON.parse(readFileSync(path.join(root, "public", "models", "helios-reader", "manifest.json"), "utf8"));
const key = process.env.GEMINI_API_KEY ?? /^GEMINI_API_KEY=(.*)$/m.exec(readFileSync(path.join(root, ".env.local"), "utf8"))?.[1]?.trim().replace(/^"|"$/g, "") ?? "";

const longWay = (r: (typeof rows)[number]) => {
  const changes = (r.changes ?? []).map((c, i) => ({ id: c.id ?? `c${i}`, label: c.label, kind: c.kind, builtYear: c.builtYear ?? 2026 }));
  return {
    systemInstruction: { parts: [{ text: chatSystemPrompt({ areaName: "Jurong East", year: 2026, places: [], changes, selected: null, shocks: [] }) }] },
    contents: [{ role: "user", parts: [{ text: r.text }] }],
    tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
  };
};
const ourWay = (r: (typeof rows)[number]) => {
  const plan = (r.changes ?? []).map((c) => `${c.label} (${c.kind})`).join("; ") || "empty";
  return `<bos><start_of_turn>user\n${manifest.promptHeader}\nPlan: ${plan}\nInstruction: ${r.text}<end_of_turn>\n<start_of_turn>model\n`;
};

async function countGemini(body: unknown): Promise<number> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:countTokens`, { method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify({ generateContentRequest: { model: `models/${MODEL}`, ...(body as object) } }) });
    if (res.ok) {
      const n = Number((await res.json())?.totalTokens);
      if (Number.isFinite(n) && n > 0) return n;
      throw new Error("countTokens gave no total");
    }
    if (attempt >= 4) throw new Error(`countTokens answered HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
}

const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

async function main() {
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  const { AutoTokenizer, env } = await import("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.localModelPath = path.join(root, "public", "models") + path.sep;
  const tokenizer = await AutoTokenizer.from_pretrained("helios-reader");

  const ours: number[] = [];
  for (const r of rows) ours.push((await tokenizer(ourWay(r), { add_special_tokens: false })).input_ids.dims[1]);

  const long: number[] = new Array(rows.length);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < rows.length) {
      const i = next++;
      long[i] = await countGemini(longWay(rows[i]));
    }
  }));
  // The instruction alone, to show how much of the long request is fixed overhead.
  const bare = await countGemini({ contents: [{ role: "user", parts: [{ text: rows[0].text }] }] });

  const out = {
    measuredAt: new Date().toISOString().slice(0, 10),
    set: "ml/chat-intent/data_hard/hard_test.jsonl",
    instructions: rows.length,
    counts: "input tokens only",
    longWay: { what: `Gemini function calling as the chat route sends it (${MODEL}), no place list`, counter: "Gemini API countTokens", total: sum(long), median: median(long), min: Math.min(...long), max: Math.max(...long) },
    ourWay: { what: `fine-tuned ${manifest.base} reader prompt`, counter: "the model's own tokenizer", total: sum(ours), median: median(ours), min: Math.min(...ours), max: Math.max(...ours) },
    savingPct: Math.round((1 - sum(ours) / sum(long)) * 1000) / 10,
    firstInstructionAlone: { text: rows[0].text, geminiTokens: bare },
    note: "The two counts use each model's own tokenizer, so a token is not the same unit on both sides. Output tokens are not counted.",
  };
  writeFileSync(path.join(root, "data", "next", "reader_tokens.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}
main().catch((e) => { console.error(String(e?.message ?? e)); process.exit(1); });
