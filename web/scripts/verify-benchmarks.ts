// Evidence checks: the BigQuery reader, its cost guard and fallback, and the stored benchmark.
// Run: npx tsx scripts/verify-benchmarks.ts
import { bigQueryConfig, MAX_BYTES_BILLED, queryRows, readRows } from "../lib/benchmarks/bigquery";
import { foodBenchmark, summarise, validRows, type FoodBenchmarkRow } from "../lib/benchmarks/food";
import stored from "../data/benchmarks/food_vs_baselines.json";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
};
const config = { project: "p", location: "asia-southeast1", dataset: "helios" };
const token = async () => "tok";

async function main() {
  ok("not configured without a dataset", bigQueryConfig({ GOOGLE_CLOUD_PROJECT: "p" }) === null);
  ok("dataset name must be plain", bigQueryConfig({ GOOGLE_CLOUD_PROJECT: "p", BIGQUERY_DATASET: "a;drop" }) === null);
  ok("configured", bigQueryConfig({ GOOGLE_CLOUD_PROJECT: "p", BIGQUERY_DATASET: "helios" })?.location === "asia-southeast1");

  const typed = readRows({ schema: { fields: [{ name: "year", type: "STRING" }, { name: "n", type: "INTEGER" }, { name: "mae", type: "FLOAT" }, { name: "x", type: "FLOAT" }] }, rows: [{ f: [{ v: "2008" }, { v: "557" }, { v: "16.91" }, { v: null }] }] });
  ok("rows are typed by the schema", typed[0].year === "2008" && typed[0].n === 557 && typed[0].mae === 16.91 && typed[0].x === null);
  ok("NaN becomes null", readRows({ schema: { fields: [{ name: "a", type: "FLOAT" }] }, rows: [{ f: [{ v: "NaN" }] }] })[0].a === null);

  let sent: any = null;
  const fetchOk = (async (_u: any, init: any) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ jobComplete: true, totalBytesProcessed: "1200", schema: { fields: [{ name: "a", type: "INTEGER" }] }, rows: [{ f: [{ v: "1" }] }] }));
  }) as typeof fetch;
  const out = await queryRows("SELECT a FROM t", { config, fetchImpl: fetchOk, tokenImpl: token });
  ok("query returns rows", out.rows[0].a === 1 && out.bytesProcessed === 1200);
  ok("every query carries the bytes ceiling", sent.maximumBytesBilled === String(MAX_BYTES_BILLED) && sent.useLegacySql === false && sent.location === "asia-southeast1");
  const refused = async (sql: string) => queryRows(sql, { config, fetchImpl: fetchOk, tokenImpl: token }).then(() => false, () => true);
  ok("writes are refused", (await refused("DELETE FROM t")) && (await refused("SELECT 1; DROP TABLE t")));
  ok("no config throws", await queryRows("SELECT 1", { config: null }).then(() => false, () => true));
  const fetchErr = (async () => new Response(JSON.stringify({ error: { message: "Query exceeded limit for bytes billed" } }), { status: 400 })) as typeof fetch;
  ok("a failed query reports why", await queryRows("SELECT 1", { config, fetchImpl: fetchErr, tokenImpl: token }).then(() => false, (e) => String(e.message).includes("bytes billed")));

  const rows = stored.rows as FoodBenchmarkRow[];
  ok("stored rows are valid", validRows(rows) !== null && rows.length === 18);
  ok("rows without a total are refused", validRows(rows.filter((r) => r.year !== "all")) === null);
  ok("rows with a missing figure are refused", validRows([{ ...rows[0], mae_helios: null }, rows[17]]) === null);
  const all = rows.find((r) => r.year === "all")!;
  const yearly = rows.filter((r) => r.year !== "all");
  ok("district-years add up", yearly.reduce((s, r) => s + r.n, 0) === all.n, `${yearly.reduce((s, r) => s + r.n, 0)} vs ${all.n}`);
  ok("excluded count matches the note", stored.excluded.timesfmNoForecast === 256);

  const s = summarise(rows);
  ok("summary counts years", s.years === 17 && s.districtYears === 10230);
  ok("overall error by method", s.mae.helios === 15.76 && s.mae.timesfm === 17.87 && s.mae.zero === 16.53);
  ok("ahead of TimesFM in 15 of 17 years", s.yearsAhead.timesfm === 15);
  ok("ahead of the no-change baseline in 12 of 17 years", s.yearsAhead.zero === 12);
  ok("years behind are listed, not hidden", s.yearsBehind.some((y) => y.year === "2024" && y.beatenBy.includes("timesfm")) && s.yearsBehind.some((y) => y.year === "2021"));
  ok("error below TimesFM", s.errorBelowTimesfmPct === 11.8, String(s.errorBelowTimesfmPct));

  const fallback = await foodBenchmark({ config: null });
  ok("falls back to the stored copy with the reason", fallback.source === "stored" && !!fallback.reason && fallback.rows.length === 18);
  const liveFetch = (async () =>
    new Response(JSON.stringify({ jobComplete: true, schema: { fields: Object.keys(rows[0]).map((name) => ({ name, type: name === "year" ? "STRING" : name === "n" ? "INTEGER" : "FLOAT" })) }, rows: rows.map((r) => ({ f: Object.values(r).map((v) => ({ v: String(v) })) })) }))) as typeof fetch;
  const live = await foodBenchmark({ config, fetchImpl: liveFetch, tokenImpl: token });
  ok("live read is used when it is complete", live.source === "bigquery" && live.summary.yearsAhead.timesfm === 15);
  const brokenFetch = (async () => new Response(JSON.stringify({ jobComplete: true, schema: { fields: [{ name: "year", type: "STRING" }] }, rows: [{ f: [{ v: "all" }] }, { f: [{ v: "2008" }] }] }))) as typeof fetch;
  ok("an incomplete table falls back", (await foodBenchmark({ config, fetchImpl: brokenFetch, tokenImpl: token })).source === "stored");

  console.log(`benchmarks: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}
main();
