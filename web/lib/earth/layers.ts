// Satellite layers computed with Google Earth Engine (ml/earth-engine/compute.py) and stored in
// data/earth/layers.json with their overlay images in public/earth. Nothing here calls Earth
// Engine: the pixel work was done once, and the app reads the stored result.
//
// Every figure is for the rectangle in `bbox`, and every layer names the catalogue dataset it
// came from. The flood layer is what radar can see (open water); see its `limits`.

import stored from "@/data/earth/layers.json";

export interface EarthOverlay {
  image: string;
  /** [west, south, east, north] in degrees. */
  bounds: number[];
  min_c?: number;
  max_c?: number;
}

export interface EarthPlace {
  id: string;
  name: string;
  country: string;
  bbox: number[];
  area_note: string;
  layers: {
    terrain?: { source: string; mean_m: number; p5_m: number; median_m: number; p95_m: number; min_m: number; max_m: number; share_below_5m: number };
    land_cover?: { source: string; share: Record<string, number> };
    population?: { source: string; residents: number };
    built?: { source: string; built_km2: number };
    greenness?: { source: string; mean_2024_2025: number; mean_2014_2018: number; change: number };
    heat?: { source: string; months: number[]; years: number[]; scenes: number; mean_c: number; p10_c: number; p90_c: number; mean_c_by_land_cover: Record<string, number>; built_minus_tree_c?: number };
    flood?: {
      source: string;
      event: string;
      before: string[];
      during: string[];
      scenes_before: number;
      scenes_during: number;
      scene_dates_during: string[];
      rule: string;
      flooded_km2: number;
      flooded_share_of_area: number;
      residents_in_flooded_area: number;
      built_km2_in_flooded_area: number;
      limits: string;
    };
  };
  overlays: Partial<Record<"heat" | "flood", EarthOverlay>>;
  errors: Record<string, string>;
}

export const EARTH = stored as unknown as { project: string; computedAt: string; method: string; places: EarthPlace[] };

export const earthPlace = (id: string): EarthPlace | null => EARTH.places.find((p) => p.id === id) ?? null;

/** Area of the place's rectangle in km², on a sphere. */
export function bboxAreaKm2([w, s, e, n]: number[]): number {
  const R = 6371.0088;
  const rad = Math.PI / 180;
  return R * R * (e - w) * rad * (Math.sin(n * rad) - Math.sin(s * rad));
}

export interface EarthFact {
  label: string;
  value: string;
  source: string;
}

const pct = (x: number, digits = 0) => `${(x * 100).toFixed(digits)}%`;
const int = (x: number) => Math.round(x).toLocaleString("en-US");

/** Plain-language facts for one place, each with the dataset it rests on. Only layers that exist are listed. */
export function earthFacts(p: EarthPlace): EarthFact[] {
  const out: EarthFact[] = [];
  const L = p.layers;
  if (L.terrain) out.push({ label: "Land below 5 m", value: pct(L.terrain.share_below_5m), source: L.terrain.source });
  if (L.land_cover) {
    const top = Object.entries(L.land_cover.share).slice(0, 3).map(([k, v]) => `${k} ${pct(v)}`).join(", ");
    out.push({ label: "Land cover", value: top, source: L.land_cover.source });
  }
  if (L.population) out.push({ label: "Residents", value: int(L.population.residents), source: L.population.source });
  if (L.built) out.push({ label: "Built surface", value: `${L.built.built_km2.toFixed(1)} km²`, source: L.built.source });
  if (L.heat) {
    out.push({ label: "Surface temperature, hot months", value: `${L.heat.mean_c.toFixed(1)} °C (10th–90th percentile ${L.heat.p10_c.toFixed(1)}–${L.heat.p90_c.toFixed(1)})`, source: L.heat.source });
    if (L.heat.built_minus_tree_c != null) out.push({ label: "Built-up land against tree cover", value: `${L.heat.built_minus_tree_c > 0 ? "+" : ""}${L.heat.built_minus_tree_c.toFixed(1)} °C`, source: L.heat.source });
  }
  if (L.greenness) out.push({ label: "Greenness, 2024–25 against 2014–18", value: `${L.greenness.change > 0 ? "+" : ""}${L.greenness.change.toFixed(3)} NDVI`, source: L.greenness.source });
  if (L.flood) out.push({ label: `Open water seen by radar, ${L.flood.event}`, value: `${L.flood.flooded_km2.toFixed(1)} km² (${pct(L.flood.flooded_share_of_area, 1)} of the area), passes on ${L.flood.scene_dates_during.join(", ")}`, source: L.flood.source });
  return out;
}
