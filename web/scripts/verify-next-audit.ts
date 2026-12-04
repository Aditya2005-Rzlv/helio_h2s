// Checks for the BigQuery copy of decision records (lib/next/auditLog.ts). No network.
import { auditRow, coarse, recordAudit, AUDIT_TABLE } from "../lib/next/auditLog";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean) => { cond ? pass++ : fail++; console.log(`${cond ? "✓" : "✗"} ${name}`); };

async function main() {
  const config = { project: "p", location: "asia-southeast1", dataset: "helios" };
  const row = auditRow("plan_decision", { id: "0001-abc", at: "2026-11-30T00:00:00.000Z", area: "jurong_east", outcome: "applied", detail: { changeIds: ["a", "b"] } });
  ok("row carries kind, id, area and outcome", row.kind === "plan_decision" && row.record_id === "0001-abc" && row.area === "jurong_east" && row.outcome === "applied");
  ok("detail is JSON text", JSON.parse(row.detail).changeIds.length === 2);
  ok("detail is cut to a fixed size", auditRow("resident_report", { id: "x", at: row.at, outcome: "kept", detail: { big: "y".repeat(9_000) } }).detail.length === 2_000);
  ok("positions are rounded to two decimals", coarse(7.00861) === 7.01 && coarse(100.47412) === 100.47);

  ok("not configured: nothing is sent", (await recordAudit(row, { config: null, fetchImpl: (async () => { throw new Error("called"); }) as any })).written === false);

  let seen: any = null;
  const good = (async (url: string, init: any) => { seen = { url, body: JSON.parse(init.body), auth: init.headers.Authorization }; return new Response("{}", { status: 200 }); }) as any;
  const r = await recordAudit(row, { config, tokenImpl: async () => "tok", fetchImpl: good });
  ok("a row is written", r.written === true);
  ok("it goes to the audit table of the configured dataset", seen.url.endsWith(`/projects/p/datasets/helios/tables/${AUDIT_TABLE}/insertAll`) && seen.auth === "Bearer tok");
  ok("the insert id is the record id, so a repeat is not a second row", seen.body.rows[0].insertId === "plan_decision:0001-abc" && seen.body.rows[0].json.outcome === "applied");

  const refused = await recordAudit(row, { config, tokenImpl: async () => "tok", fetchImpl: (async () => new Response(JSON.stringify({ insertErrors: [{ index: 0 }] }), { status: 200 })) as any });
  ok("row-level errors count as not written", refused.written === false && "reason" in refused && refused.reason === "refused");
  const denied = await recordAudit(row, { config, tokenImpl: async () => "tok", fetchImpl: (async () => new Response("{}", { status: 403 })) as any });
  ok("a refusal is reported, not thrown", denied.written === false);
  const down = await recordAudit(row, { config, tokenImpl: async () => { throw new Error("no metadata server"); } });
  ok("no token: reported as unavailable", down.written === false && "reason" in down && down.reason === "unavailable");

  console.log(`\n${fail ? "❌" : "✅"} ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}
main();
