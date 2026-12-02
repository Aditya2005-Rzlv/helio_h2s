import { NextRequest, NextResponse } from "next/server";
import backtest from "@/data/food/backtest.json";
import type { BacktestYear } from "@/lib/food/types";

export const runtime = "nodejs";
const YEARS = backtest as BacktestYear[];

// GET            → one line per past year (no district rows)
// GET ?year=2015 → that year with every district's forecast and outcome
// GET ?lgd=490   → one district across all years
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("year");
  const headers = { "Cache-Control": "public, max-age=3600" };
  const lgd = req.nextUrl.searchParams.get("lgd");
  if (lgd) {
    const id = Number(lgd);
    const series = YEARS.map((y) => ({ year: y.year, phase: y.phase, ...(y.rows.find((r) => r.lgd === id) ?? null) })).filter((r: any) => r.actual !== undefined);
    return NextResponse.json({ lgd: id, series }, { headers });
  }
  if (!q) return NextResponse.json({ years: YEARS.map(({ rows, ...y }) => ({ ...y, n: rows.length })) }, { headers });
  const y = YEARS.find((v) => v.year === Number(q));
  if (!y) return NextResponse.json({ error: "no such year" }, { status: 404 });
  return NextResponse.json(y, { headers });
}
