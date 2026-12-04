// Checks the classic baseline reader (lib/next/intentBaseline.ts):
//   1. it gives the same calls as the Python predictor it was exported from, on every labelled
//      instruction (the Python calls are stored in the model file under "parity");
//   2. its accuracy on the labelled instructions, scored with the rule in verify-next-chat.ts;
//   3. how long one prediction takes.
// Run: npx tsx scripts/verify-next-intent.ts [more.jsonl]
// The optional file holds {text, changes, calls} lines written by ml/chat-intent/baseline.py
// (ml/chat-intent/work/val_predictions.jsonl) for a wider parity check.
import fs from "node:fs";
import path from "node:path";
import { createIntentPredictor, predictIntent, type IntentCall, type IntentModel } from "../lib/next/intentBaseline";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

type Case = { text: string; expect: { name: string; args?: Record<string, any> }[]; changes?: { label: string; kind: string }[] };
const dataDir = path.join(__dirname, "../data/next");
const cases: Case[] = JSON.parse(fs.readFileSync(path.join(dataDir, "chat_eval.json"), "utf8")).cases;
const modelPath = path.join(dataDir, "intent_baseline.json");
const model: IntentModel & { parity?: IntentCall[][]; about?: any } = JSON.parse(fs.readFileSync(modelPath, "utf8"));
const predictor = createIntentPredictor(model);

// ---- 1. Same calls as Python ---------------------------------------------------------------------
const parity = model.parity ?? [];
ok("model file carries Python's calls for every labelled instruction", parity.length === cases.length, `${parity.length} vs ${cases.length}`);
let same = 0;
cases.forEach((c, i) => {
  const got = JSON.stringify(predictor.predict(c.text, c.changes ?? []).calls);
  const want = JSON.stringify(parity[i]);
  if (got === want) same++;
  else console.log(`  ✗ parity: "${c.text}"\n      python     ${want}\n      typescript ${got}`);
});
console.log(`Parity with Python: ${same}/${cases.length} labelled instructions give identical calls`);
ok("TypeScript and Python agree on every labelled instruction", same === cases.length, `${same}/${cases.length}`);

const extra = process.argv[2];
if (extra) {
  const rows = fs.readFileSync(extra, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  let agree = 0;
  for (const r of rows) {
    const got = JSON.stringify(predictor.predict(r.text, r.changes ?? []).calls);
    if (got === JSON.stringify(r.calls)) agree++;
    else if (rows.length - agree <= 5) console.log(`  ✗ parity: "${r.text}"\n      python     ${JSON.stringify(r.calls)}\n      typescript ${got}`);
  }
  console.log(`Parity with Python on ${path.basename(extra)}: ${agree}/${rows.length}`);
  ok("TypeScript and Python agree on the extra file", agree === rows.length, `${agree}/${rows.length}`);
}

// ---- 2. Accuracy (the rule from verify-next-chat.ts: only the listed arguments are checked) -------
let hit = 0;
for (const c of cases) {
  const got = predictor.predict(c.text, c.changes ?? []).calls;
  const good =
    got.length === c.expect.length &&
    c.expect.every((e, i) => got[i].name === e.name && Object.entries(e.args ?? {}).every(([k, v]) => (typeof v === "number" ? Math.abs(Number(got[i].args[k]) - v) < 1e-6 : JSON.stringify(got[i].args[k]) === JSON.stringify(v))));
  if (good) hit++;
  else console.log(`  miss: "${c.text}"\n      want ${JSON.stringify(c.expect)}\n      got  ${JSON.stringify(got)}`);
}
console.log(`Baseline reader: ${hit}/${cases.length} labelled instructions read correctly`);
const exported = model.about?.measured?.heldOut72?.exact;
ok("accuracy matches the figure recorded at export", exported === hit, `recorded ${exported}, measured ${hit}`);

// ---- 3. Behaviour and speed ----------------------------------------------------------------------
ok("bundled model gives the same answer as the file", JSON.stringify(predictIntent(cases[0].text).calls) === JSON.stringify(predictor.predict(cases[0].text).calls));
const g = predictor.predict("hello");
ok("a greeting yields no call and a confidence between 0 and 1", g.calls.length === 0 && g.confidence > 0 && g.confidence <= 1, JSON.stringify(g));
ok("empty text yields no call", predictor.predict("   ").calls.length === 0);
ok("at most 8 calls", predictor.predict(Array.from({ length: 20 }, () => "undo").join("; ")).calls.length <= 8);

const times: number[] = [];
for (let rep = 0; rep < 50; rep++)
  for (const c of cases) {
    const t = performance.now();
    predictor.predict(c.text, c.changes ?? []);
    times.push(performance.now() - t);
  }
times.sort((a, b) => a - b);
const t0 = performance.now();
createIntentPredictor(model);
const buildMs = performance.now() - t0;
console.log(`Speed: median ${times[Math.floor(times.length / 2)].toFixed(3)} ms, 95th percentile ${times[Math.floor(times.length * 0.95)].toFixed(3)} ms per instruction (${times.length} predictions); predictor built in ${buildMs.toFixed(1)} ms`);
console.log(`Model file: ${(fs.statSync(modelPath).size / 1024).toFixed(0)} KB`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
