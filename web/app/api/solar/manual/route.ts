import { areaIdError, failure, geometryError, readJson } from "@/lib/compass/apiErrors";
import { NextRequest, NextResponse } from "next/server";
import { reverseCountry } from "@/lib/geocoder";
import { solarViaManual } from "@/lib/solar-service";
import { TARIFFS } from "@/lib/finance";

export const runtime = "nodejs";
export const maxDuration = 30;

const GOOGLE_MAPS_KEY = process.env.GOOGLE_MAPS_API_KEY ?? "";

export async function POST(req: NextRequest) {
  const parsed = await readJson(req);
  if ("refusal" in parsed) return parsed.refusal;
  const body = parsed.body;
  const area = Number(body.roof_area_m2);
  if (![body.lat, body.lng].every((n) => typeof n === "number" && Number.isFinite(n)) || Math.abs(body.lat) > 90 || Math.abs(body.lng) > 180) return NextResponse.json({ error: "lat and lng must be a real place." }, { status: 400 });
  if (!Number.isFinite(area) || area < 0 || area > 1_000_000) return NextResponse.json({ error: "roof_area_m2 must be a number from 0 to 1,000,000." }, { status: 400 });
  const { lat, lng, roof_area_m2, roof_type, address } = body;
  let country = body.country_code as string | undefined;
  if (!country) {
    country = (await reverseCountry(lat, lng, GOOGLE_MAPS_KEY).catch(() => null)) ?? "DEFAULT";
  }
  if (!(country in TARIFFS)) country = "DEFAULT";

  const result = await solarViaManual(
    lat,
    lng,
    Number(roof_area_m2),
    String(roof_type ?? "flat"),
    address ?? null,
    country
  );
  return NextResponse.json(result);
}
