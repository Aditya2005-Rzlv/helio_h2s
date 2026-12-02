// The district food forecast scored against four baselines, including Google's TimesFM run through
// BigQuery AI.FORECAST. The scores live in the BigQuery table helios.food_benchmark; a copy measured
// on the date in the file is kept in the repository and is what is served when BigQuery cannot be
// reached. Nothing here recomputes a score.

import stored from "@/data/benchmarks/food_vs_baselines.json";
import { queryRows, type QueryOptions } from "./bigquery";

export interface FoodBenchmarkRow {
  year: string;
  n: number;
  mae_helios: number;
  mae_timesfm: number;
  mae_last_year: number;
  mae_long_run: number;
  mae_zero: number;
  corr_helios: number;
  corr_timesfm: number;
  corr_last_year: number;
  corr_long_run: number;
  cover_helios: number;
  cover_timesfm: number;
  helios_closer_share: number;
}

export const METHODS = ["helios", "timesfm", "last_year", "long_run", "zero"] as const;
export type Method = (typeof METHODS)[number];

const NUMERIC = ["n", "mae_helios", "mae_timesfm", "mae_last_year", "mae_long_run", "mae_zero", "corr_helios", "corr_timesfm", "corr_last_year", "corr_long_run", "cover_helios", "cover_timesfm", "helios_closer_share"] as const;

/** Accepts rows only when every expected figure is a finite number; anything else is treated as unusable. */
export function validRows(rows: unknown): FoodBenchmarkRow[] | null {
  if (!Array.isArray(rows) || rows.length < 2) return null;
  for (const r of rows) {
    if (!r || typeof r.year !== "string") return null;
    for (const k of NUMERIC) if (typeof r[k] !== "number" || !Number.isFinite(r[k])) return null;
  }
  if (!rows.some((r) => r.year === "all")) return null;
  return rows as FoodBenchmarkRow[];
}

export interface FoodBenchmarkSummary {
  years: number;
  districtYears: number;
  /** Mean absolute error by method across all rows, percentage points. */
  mae: Record<Method, number>;
  /** Years in which HELIOS had the lower error than each other method. */
  yearsAhead: Record<Exclude<Method, "helios">, number>;
  /** Years in which another method beat HELIOS, named, so misses are shown rather than averaged away. */
  yearsBehind: { year: string; beatenBy: Exclude<Method, "helios">[] }[];
  /** Percent by which HELIOS error is below TimesFM error over all rows. */
  errorBelowTimesfmPct: number;
}

export function summarise(rows: FoodBenchmarkRow[]): FoodBenchmarkSummary {
  const all = rows.find((r) => r.year === "all")!;
  const yearly = rows.filter((r) => r.year !== "all").sort((a, b) => a.year.localeCompare(b.year));
  const others = ["timesfm", "last_year", "long_run", "zero"] as const;
  const mae = Object.fromEntries(METHODS.map((m) => [m, all[`mae_${m}`]])) as Record<Method, number>;
  const yearsAhead = Object.fromEntries(others.map((m) => [m, yearly.filter((r) => r.mae_helios < r[`mae_${m}`]).length])) as FoodBenchmarkSummary["yearsAhead"];
  const yearsBehind = yearly.map((r) => ({ year: r.year, beatenBy: others.filter((m) => r[`mae_${m}`] < r.mae_helios) })).filter((x) => x.beatenBy.length);
  return { years: yearly.length, districtYears: all.n, mae, yearsAhead, yearsBehind, errorBelowTimesfmPct: Math.round((1 - all.mae_helios / all.mae_timesfm) * 1000) / 10 };
}

export interface FoodBenchmark {
  source: "bigquery" | "stored";
  /** Why the stored copy was used, when it was. */
  reason?: string;
  measuredAt: string;
  table: string;
  what: string;
  methods: Record<string, string>;
  columns: Record<string, string>;
  excluded: typeof stored.excluded;
  rows: FoodBenchmarkRow[];
  summary: FoodBenchmarkSummary;
}

const SQL = "SELECT * FROM food_benchmark ORDER BY year";

export async function foodBenchmark(o: QueryOptions = {}): Promise<FoodBenchmark> {
  const base = { measuredAt: stored.measuredAt, table: stored.table, what: stored.what, methods: stored.methods, columns: stored.columns, excluded: stored.excluded };
  const kept = stored.rows as FoodBenchmarkRow[];
  const fromStore = (reason: string): FoodBenchmark => ({ ...base, source: "stored", reason, rows: kept, summary: summarise(kept) });
  try {
    const live = validRows((await queryRows(SQL, o)).rows);
    if (!live) return fromStore("the table did not hold the expected figures");
    return { ...base, source: "bigquery", rows: live, summary: summarise(live) };
  } catch (e) {
    return fromStore(e instanceof Error ? e.message : String(e));
  }
}
