// Flood history for the flood places, from two public satellite records read with Google Earth
// Engine (ml/earth-engine/history.py) and stored in data/earth/history.json.
//
//   flood_events      Global Flood Database v1: large floods 2000 to 2018, mapped one by one at 250 m
//   water_occurrence  JRC Global Surface Water v1.4: land that is water in some months, 1984 to 2021
//
// These show where water has been seen from space. They are not a hazard map: see `limits`.

import stored from "@/data/earth/history.json";
import type { EarthFact, EarthOverlay } from "./layers";

export interface FloodEvent {
  id: string;
  began: string;
  ended: string;
  cause: string;
  country: string;
  km2: number;
}

export interface FloodHistoryPlace {
  id: string;
  bbox: number[];
  layers: {
    flood_events: {
      source: string;
      years: number[];
      resolution_m: number;
      events_in_record: number;
      events_with_mapped_water: number;
      events: FloodEvent[];
      flooded_at_least_once_km2: number;
      flooded_twice_or_more_km2: number;
      most_times_one_place_flooded: number;
      residents_where_flooded_at_least_once: number;
      residents_where_flooded_twice_or_more: number;
      residents_source: string;
    };
    water_occurrence: { source: string; years: number[]; resolution_m: number; rule: string; sometimes_water_km2: number };
  };
  overlays: Record<"flood_events" | "water_occurrence", EarthOverlay>;
}

export const FLOOD_HISTORY = stored as unknown as { computedAt: string; method: string; limits: string; places: FloodHistoryPlace[] };

export const floodHistory = (id: string): FloodHistoryPlace | null => FLOOD_HISTORY.places.find((p) => p.id === id) ?? null;

/** The largest mapped events, biggest first. */
export const largestEvents = (p: FloodHistoryPlace, n = 3): FloodEvent[] => [...p.layers.flood_events.events].sort((a, b) => b.km2 - a.km2).slice(0, n);

const int = (x: number) => Math.round(x).toLocaleString("en-US");

export function historyFacts(p: FloodHistoryPlace): EarthFact[] {
  const e = p.layers.flood_events;
  const w = p.layers.water_occurrence;
  const big = largestEvents(p, 1)[0];
  const out: EarthFact[] = [
    { label: `Mapped floods, ${e.years[0]}–${e.years[1]}`, value: `${e.events_with_mapped_water} events with water mapped here`, source: e.source },
    { label: "Land under water at least once", value: `${e.flooded_at_least_once_km2.toFixed(1)} km² (${e.flooded_twice_or_more_km2.toFixed(1)} km² twice or more)`, source: e.source },
    { label: "Residents on that land", value: `${int(e.residents_where_flooded_at_least_once)} (${int(e.residents_where_flooded_twice_or_more)} where it flooded twice or more)`, source: `${e.source}; ${e.residents_source}` },
  ];
  if (big) out.push({ label: "Largest mapped event", value: `${big.km2.toFixed(1)} km², ${big.began} to ${big.ended}`, source: e.source });
  out.push({ label: "Land that is water in some months", value: `${w.sometimes_water_km2.toFixed(1)} km²`, source: w.source });
  return out;
}
