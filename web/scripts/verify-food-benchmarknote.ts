// verify-food-benchmarknote.ts: checks for the short benchmark block on the food model tab (lib/food/benchmarkNote.ts).
//
// Run: npx tsx scripts/verify-food-benchmarknote.ts
// No server, no browser and no BigQuery: the note is built from the copy of the scores stored in
// data/benchmarks/food_vs_baselines.json, summarised by the same code the API route uses.

import { promises as fs } from "fs";
import path from "path";
import stored from "../data/benchmarks/food_vs_baselines.json";
import { summarise, type FoodBenchmark, type FoodBenchmarkRow } from "../lib/benchmarks/food";
import { BENCHMARK_URL, EVIDENCE_LINK, benchmarkNote } from "../lib/food/benchmarkNote";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

async function main() {
  const rows = stored.rows as FoodBenchmarkRow[];
  const summary = summarise(rows);
  const answer = { source: "stored", reason: "not configured", measuredAt: stored.measuredAt, summary } as unknown as FoodBenchmark;

  console.log("The note from the stored scores");
  const n = benchmarkNote(answer);
  check("a note is written", !!n && n.sentences.length === 3);
  if (!n) throw new Error("no note");
  for (const s of n.sentences) console.log(`       ${s}`);
  const text = n.sentences.join(" ");
  const yearly = rows.filter((r) => r.year !== "all");
  const all = rows.find((r) => r.year === "all")!;
  check("the three errors are the stored all-rows errors", text.includes(all.mae_helios.toFixed(2)) && text.includes(all.mae_timesfm.toFixed(2)) && text.includes(all.mae_zero.toFixed(2)));
  const lostT = yearly.filter((r) => r.mae_timesfm < r.mae_helios).map((r) => r.year).sort();
  const lostZ = yearly.filter((r) => r.mae_zero < r.mae_helios).map((r) => r.year).sort();
  check("the years lost to TimesFM are the years its error was lower, recounted from the rows", n.lostToTimesfm.join() === lostT.join() && lostT.every((y) => n.sentences[1].includes(y)), lostT.join(", ") || "none");
  check('the years lost to "no change" are named too', n.lostToNoChange.join() === lostZ.join() && lostZ.every((y) => n.sentences[2].includes(y)), lostZ.join(", ") || "none");
  check("years ahead plus years lost never exceed the years tested", summary.yearsAhead.timesfm + lostT.length <= yearly.length && summary.yearsAhead.zero + lostZ.length <= yearly.length && text.includes(`${summary.yearsAhead.timesfm} of ${yearly.length} years`) && text.includes(`${summary.yearsAhead.zero} of ${yearly.length} years`));
  check("the number of forecasts is the stored count", text.includes(all.n.toLocaleString("en-IN")));
  check("a stored copy is said to be a stored copy, with its date", n.source === "stored" && /stored with the app/.test(n.sourceText) && n.sourceText.includes(stored.measuredAt) && /could not be reached/.test(n.sourceText));
  check("a live read is said to be live", /live/.test(benchmarkNote({ ...answer, source: "bigquery" })!.sourceText));
  check("wording: no em dash, NaN or undefined", !/—|NaN|undefined|Infinity/.test(text + n.sourceText));

  console.log("Wins and losses are both reported as they are");
  const flip = JSON.parse(JSON.stringify(answer)) as FoodBenchmark;
  flip.summary.mae.timesfm = flip.summary.mae.helios - 1;
  check("if TimesFM were closer overall, the note would say HELIOS was further off", /further off overall/.test(benchmarkNote(flip)!.sentences[1]));
  const clean = JSON.parse(JSON.stringify(answer)) as FoodBenchmark;
  clean.summary.yearsBehind = [];
  check("with no lost year the note says so and names none", benchmarkNote(clean)!.lostToTimesfm.length === 0 && /did not lose a year/.test(benchmarkNote(clean)!.sentences[1]));
  const one = JSON.parse(JSON.stringify(answer)) as FoodBenchmark;
  one.summary.yearsBehind = [{ year: "2021", beatenBy: ["timesfm"] }];
  check("one lost year is worded as one year", /lost in 1 year: 2021\./.test(benchmarkNote(one)!.sentences[1]) && /did not lose a year/.test(benchmarkNote(one)!.sentences[2]));

  console.log("Unusable answers");
  const broken: unknown[] = [null, undefined, "error", {}, { error: "x" }, { ...answer, summary: undefined }, { ...answer, source: "guess" },
    { ...answer, summary: { ...summary, mae: { ...summary.mae, timesfm: "17.9" } } }, { ...answer, summary: { ...summary, mae: { ...summary.mae, zero: NaN } } }, { ...answer, summary: { ...summary, yearsBehind: "none" } }, { ...answer, summary: { ...summary, years: 0 } }];
  check("an answer without the figures gives no note rather than a guess", broken.every((b) => benchmarkNote(b) === null));

  console.log("Wiring");
  const root = path.join(__dirname, "..");
  const comp = await fs.readFile(path.join(root, "components/food/BenchmarkNote.tsx"), "utf8");
  const page = await fs.readFile(path.join(root, "components/food/FoodExplorer.tsx"), "utf8");
  const evidence = await fs.readFile(path.join(root, "app/evidence/page.tsx"), "utf8");
  check("the block reads the benchmark route and handles a failed read", BENCHMARK_URL === "/api/benchmarks/food" && /fetch\(BENCHMARK_URL\)/.test(comp) && /\.catch\(/.test(comp) && /could not be loaded/.test(comp) && /r\.ok/.test(comp));
  check("it links to the food section of the evidence page, which exists", EVIDENCE_LINK === "/evidence#food" && /href=\{EVIDENCE_LINK\}/.test(comp) && /id="food"/.test(evidence));
  check("the route exists and the block is on the model tab", (await fs.stat(path.join(root, "app/api/benchmarks/food/route.ts"))).isFile() && /<BenchmarkNote \/>/.test(page));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
