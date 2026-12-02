// Read-only BigQuery access for the evidence pages.
//
// Queries run as the service account (metadata server token, as in lib/gemini.ts). Each one carries
// a ceiling on bytes billed, so a mistaken query fails instead of costing money; the project also
// has a daily query quota. Outside Google Cloud there is no metadata server and callers fall back
// to the stored copy of the result.

import { vertexToken } from "@/lib/gemini";

export interface BigQueryConfig {
  project: string;
  location: string;
  dataset: string;
}

/** 200 MB. The benchmark tables are a few kilobytes; nothing an evidence page reads should come near this. */
export const MAX_BYTES_BILLED = 200_000_000;

export function bigQueryConfig(env: Record<string, string | undefined> = process.env): BigQueryConfig | null {
  const project = (env.GOOGLE_CLOUD_PROJECT ?? "").trim();
  const dataset = (env.BIGQUERY_DATASET ?? "").trim();
  if (!project || !/^[A-Za-z0-9_]+$/.test(dataset)) return null;
  return { project, dataset, location: (env.BIGQUERY_LOCATION ?? "asia-southeast1").trim() || "asia-southeast1" };
}

type Cell = string | number | boolean | null;

/** Turns BigQuery's REST rows ({f:[{v}]} with every value a string) into objects typed by the schema. */
export function readRows(body: any): Record<string, Cell>[] {
  const fields: { name: string; type: string }[] = body?.schema?.fields ?? [];
  const cell = (v: unknown, type: string): Cell => {
    if (v == null) return null;
    if (type === "INTEGER" || type === "INT64" || type === "FLOAT" || type === "FLOAT64" || type === "NUMERIC") {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    if (type === "BOOLEAN" || type === "BOOL") return v === "true" || v === true;
    return String(v);
  };
  return (body?.rows ?? []).map((r: any) => Object.fromEntries(fields.map((f, i) => [f.name, cell(r?.f?.[i]?.v, f.type)])));
}

export interface QueryOptions {
  config?: BigQueryConfig | null;
  fetchImpl?: typeof fetch;
  tokenImpl?: () => Promise<string>;
  timeoutMs?: number;
}

/** Runs one read query. Throws with a short reason on any failure; callers decide the fallback. */
export async function queryRows(sql: string, o: QueryOptions = {}): Promise<{ rows: Record<string, Cell>[]; bytesProcessed: number; cacheHit: boolean }> {
  const config = o.config === undefined ? bigQueryConfig() : o.config;
  if (!config) throw new Error("BigQuery is not configured");
  if (!/^\s*select\b/i.test(sql) || /;/.test(sql)) throw new Error("only a single SELECT is allowed");
  const token = await (o.tokenImpl ?? vertexToken)();
  const res = await (o.fetchImpl ?? fetch)(`https://bigquery.googleapis.com/bigquery/v2/projects/${config.project}/queries`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query: sql, useLegacySql: false, location: config.location, maximumBytesBilled: String(MAX_BYTES_BILLED), timeoutMs: 20_000, maxResults: 1_000, defaultDataset: { projectId: config.project, datasetId: config.dataset } }),
    signal: AbortSignal.timeout(o.timeoutMs ?? 25_000),
    cache: "no-store",
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error?.message ? String(body.error.message).slice(0, 200) : `BigQuery answered HTTP ${res.status}`);
  if (body?.jobComplete === false) throw new Error("the query did not finish in time");
  return { rows: readRows(body), bytesProcessed: Number(body?.totalBytesProcessed ?? 0), cacheHit: body?.cacheHit === true };
}
