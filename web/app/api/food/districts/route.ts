import { NextResponse } from "next/server";
import districts from "@/data/food/districts.json";
import buffer from "@/data/food/buffer.json";
import card from "@/data/food/model_card.json";

export const runtime = "nodejs";

// GET → every district with its scenario forecasts, the central grain stock and the model card.
export async function GET() {
  return NextResponse.json({ districts, buffer, card }, { headers: { "Cache-Control": "public, max-age=3600" } });
}
