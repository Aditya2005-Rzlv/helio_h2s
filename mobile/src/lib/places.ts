// The places the app can show. Each names what the server holds for it: an alert area, a city of
// the India early warning grid, and an Earth Engine place. Rectangles are the ones the server
// uses (web/lib/india/cities.ts and web/data/earth/layers.json).

export interface Place {
  id: string;
  name: string;
  country: "Singapore" | "India" | "Thailand";
  /** [west, south, east, north] */
  bbox: [number, number, number, number];
  /** Area id on the alerts route. */
  alertArea?: string;
  /** City slug on the India early warning route. */
  warningCity?: string;
  /** Place id on the Earth Engine route. */
  earthPlace?: string;
}

export const PLACES: readonly Place[] = [
  { id: "jurong_east", name: "Jurong East", country: "Singapore", bbox: [103.715, 1.305, 103.765, 1.355], alertArea: "sg", earthPlace: "jurong_east" },
  { id: "bengaluru", name: "Bengaluru", country: "India", bbox: [77.35, 12.75, 77.85, 13.25], warningCity: "bengaluru", earthPlace: "bengaluru" },
  { id: "periyar", name: "Lower Periyar (Aluva, Kochi)", country: "India", bbox: [76.2, 10.02, 76.5, 10.25], earthPlace: "periyar" },
  { id: "chennai", name: "Chennai", country: "India", bbox: [79.95, 12.75, 80.35, 13.3], warningCity: "chennai" },
  { id: "delhi-ncr", name: "Delhi NCR", country: "India", bbox: [76.8, 28.25, 77.65, 28.9], warningCity: "delhi-ncr" },
  { id: "mumbai", name: "Mumbai", country: "India", bbox: [72.75, 18.85, 73.2, 19.4], warningCity: "mumbai" },
  { id: "hyderabad", name: "Hyderabad", country: "India", bbox: [78.15, 17.15, 78.75, 17.65], warningCity: "hyderabad" },
  { id: "kolkata", name: "Kolkata", country: "India", bbox: [88.1, 22.3, 88.65, 22.85], warningCity: "kolkata" },
  { id: "pune", name: "Pune", country: "India", bbox: [73.6, 18.3, 74.1, 18.8], warningCity: "pune" },
  { id: "ahmedabad", name: "Ahmedabad", country: "India", bbox: [72.35, 22.8, 72.85, 23.3], warningCity: "ahmedabad" },
  { id: "hat_yai", name: "Hat Yai", country: "Thailand", bbox: [100.35, 6.915, 100.56, 7.2], earthPlace: "hat_yai" },
];

export const DEFAULT_PLACE_ID = PLACES[0].id;
export const placeById = (id: string | null | undefined): Place => PLACES.find((p) => p.id === id) ?? PLACES[0];

export const centreOf = (p: Place): { lat: number; lng: number } => ({ lat: (p.bbox[1] + p.bbox[3]) / 2, lng: (p.bbox[0] + p.bbox[2]) / 2 });
export const contains = (p: Place, lat: number, lng: number): boolean => lng >= p.bbox[0] && lng <= p.bbox[2] && lat >= p.bbox[1] && lat <= p.bbox[3];

/** Great-circle distance in kilometres. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Farther than this from every place, the app says none of its places is near. */
export const NEAR_LIMIT_KM = 150;

/**
 * The place for a position: the smallest place whose rectangle holds it, else the nearest centre
 * within NEAR_LIMIT_KM, else null.
 */
export function nearestPlace(lat: number, lng: number, places: readonly Place[] = PLACES): { place: Place; km: number; inside: boolean } | null {
  const area = (p: Place) => (p.bbox[2] - p.bbox[0]) * (p.bbox[3] - p.bbox[1]);
  const inside = places.filter((p) => contains(p, lat, lng)).sort((a, b) => area(a) - area(b))[0];
  if (inside) return { place: inside, km: distanceKm({ lat, lng }, centreOf(inside)), inside: true };
  let best: { place: Place; km: number } | null = null;
  for (const p of places) {
    const km = distanceKm({ lat, lng }, centreOf(p));
    if (!best || km < best.km) best = { place: p, km };
  }
  return best && best.km <= NEAR_LIMIT_KM ? { ...best, inside: false } : null;
}

/** Area ids the alerts route accepts ("sg", "in-572"). */
export const isAreaCode = (x: string): boolean => /^[a-z0-9][a-z0-9-]{0,39}$/.test(x);

/** The alert area to ask for: a code typed in Settings wins over the place's own. */
export function alertAreaFor(place: Place, typedCode: string | null | undefined): string | null {
  const typed = (typedCode ?? "").trim().toLowerCase();
  if (typed && isAreaCode(typed)) return typed;
  return place.alertArea ?? null;
}
