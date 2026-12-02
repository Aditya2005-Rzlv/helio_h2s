import { NextRequest, NextResponse } from "next/server";
import backtest from "@/data/food/backtest.json";
import districts from "@/data/food/districts.json";
import type { BacktestYear, FoodDistrict } from "@/lib/food/types";
import { statePool } from "@/lib/food/triggerTuning";

export const runtime = "nodejs";
const YEARS = backtest as BacktestYear[];
const DISTRICTS = districts as unknown as FoodDistrict[];

// GET ?lgd=490 → every district of that district's state with its forecast years, for trigger tuning.
export async function GET(req: NextRequest) {
  const lgd = Number(req.nextUrl.searchParams.get("lgd"));
  if (!Number.isFinite(lgd)) return NextResponse.json({ error: "lgd is required" }, { status: 400 });
  const pool = statePool(YEARS, DISTRICTS, lgd);
  if (!pool) return NextResponse.json({ error: "no such district" }, { status: 404 });
  return NextResponse.json({ lgd, ...pool }, { headers: { "Cache-Control": "public, max-age=3600" } });
}
