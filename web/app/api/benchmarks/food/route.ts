import { NextResponse } from "next/server";
import { foodBenchmark, type FoodBenchmark } from "@/lib/benchmarks/food";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET → the food forecast scored against Google's TimesFM and three simple baselines.
// Read from BigQuery, with the copy stored in the repository as the fallback. The answer is kept
// for ten minutes so a busy page does not run a query per visitor.
const KEEP_MS = 10 * 60_000;
let kept: { at: number; value: FoodBenchmark } | null = null;

export async function GET() {
  if (kept && Date.now() - kept.at < KEEP_MS) return NextResponse.json(kept.value);
  const value = await foodBenchmark();
  // Only a live read is kept; a fallback is retried on the next request.
  if (value.source === "bigquery") kept = { at: Date.now(), value };
  return NextResponse.json(value);
}
