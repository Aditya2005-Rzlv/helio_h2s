// The cities the travel model covers: Bangkok, Hanoi and every Indian city the product covers.
// Indian cities without their own figures use the Indian default row.
import type { TravelCityOption } from "@/components/city/CityTravel";
import { INDIA_CITIES } from "@/lib/india/cities";
import { TRAVEL_CITY_IDS, travelCity } from "@/lib/compass/world/cityChoice";

// City centres as used on the globe (lib/cities.ts).
const CENTRES: Record<string, { lat: number; lng: number }> = { bangkok: { lat: 13.7466, lng: 100.5389 }, hanoi: { lat: 21.0285, lng: 105.8542 } };

export function travelOptions(): TravelCityOption[] {
  const out: TravelCityOption[] = [];
  for (const id of TRAVEL_CITY_IDS) {
    const c = travelCity(id);
    if (c && c.country !== "India") out.push({ id, name: c.name, country: c.country, center: CENTRES[id] });
  }
  for (const c of INDIA_CITIES) out.push({ id: c.slug, name: c.name, country: "India", center: c.center });
  return out;
}
