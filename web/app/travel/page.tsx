import type { Metadata } from "next";
import CityTravel from "@/components/city/CityTravel";
import { travelOptions } from "@/lib/world/travelOptions";

export const metadata: Metadata = { title: "HELIOS — Who changes how they travel" };

export default function TravelPage({ searchParams }: { searchParams: { city?: string } }) {
  return <CityTravel cities={travelOptions()} initial={typeof searchParams.city === "string" ? searchParams.city : undefined} />;
}
