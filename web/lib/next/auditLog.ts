// A second copy of each decision record in BigQuery, so the record can be queried and kept apart
// from the service that wrote it.
//
// Two kinds of row are written: a person applying or declining a plan an agent team proposed, and
// a resident report being accepted. The first copy is always the JSON file store (approvals.ts,
// reports/store.ts); this one is best effort and never fails the request. Rows hold no personal
// data: no name, no free text, and report positions rounded to about a kilometre.
//
// Table (dataset BIGQUERY_DATASET): audit_log(at TIMESTAMP, kind STRING, record_id STRING,
// area STRING, outcome STRING, detail STRING). `detail` is a small JSON object.

import { vertexToken } from "@/lib/gemini";
import { bigQueryConfig, type BigQueryConfig } from "@/lib/benchmarks/bigquery";

export const AUDIT_TABLE = "audit_log";
export const AUDIT_KINDS = ["plan_decision", "resident_report"] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export interface AuditRow {
  at: string;
  kind: AuditKind;
  record_id: string;
  area: string;
  outcome: string;
  detail: string;
}

/** Builds the row. `detail` is cut to a fixed size so one record cannot grow the table. */
export function auditRow(kind: AuditKind, r: { id: string; at: string; area?: string; outcome: string; detail?: Record<string, unknown> }): AuditRow {
  return { at: r.at, kind, record_id: r.id, area: (r.area ?? "").slice(0, 60), outcome: r.outcome.slice(0, 40), detail: JSON.stringify(r.detail ?? {}).slice(0, 2_000) };
}

/** About one kilometre. A report's exact position stays in the file store only. */
export const coarse = (deg: number): number => Math.round(deg * 100) / 100;

export interface AuditOptions {
  config?: BigQueryConfig | null;
  fetchImpl?: typeof fetch;
  tokenImpl?: () => Promise<string>;
}

export type AuditResult = { written: true } | { written: false; reason: "not_configured" | "refused" | "unavailable" };

/** Writes one row. Never throws. `insertId` makes a repeated call for the same record a no-op. */
export async function recordAudit(row: AuditRow, o: AuditOptions = {}): Promise<AuditResult> {
  const config = o.config === undefined ? bigQueryConfig() : o.config;
  if (!config) return { written: false, reason: "not_configured" };
  try {
    const token = await (o.tokenImpl ?? vertexToken)();
    const res = await (o.fetchImpl ?? fetch)(`https://bigquery.googleapis.com/bigquery/v2/projects/${config.project}/datasets/${config.dataset}/tables/${AUDIT_TABLE}/insertAll`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ rows: [{ insertId: `${row.kind}:${row.record_id}`, json: row }] }),
      signal: AbortSignal.timeout(4_000),
      cache: "no-store",
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || (Array.isArray(body?.insertErrors) && body.insertErrors.length)) return { written: false, reason: "refused" };
    return { written: true };
  } catch {
    return { written: false, reason: "unavailable" };
  }
}
