// Runs the app's keyword reader (keywordCalls in lib/next/chat.ts) over a JSONL of
// {text, changes} and writes {calls} per line. Used to compare it with the baseline on
// instructions other than the labelled set.
// Run from web:  npx tsx ../ml/chat-intent/tools/keyword_predict.ts <in.jsonl> <out.jsonl>
import fs from "node:fs";
import { keywordCalls } from "../../../web/lib/next/chat";

const [src, dst] = process.argv.slice(2);
if (!src || !dst) throw new Error("usage: keyword_predict.ts <in.jsonl> <out.jsonl>");
const lines = fs.readFileSync(src, "utf8").split("\n").filter(Boolean);
fs.writeFileSync(dst, lines.map((l) => { const r = JSON.parse(l); return JSON.stringify({ calls: keywordCalls(r.text, r.changes ?? []) }); }).join("\n") + "\n");
console.log(`keyword reader: ${lines.length} instructions`);
