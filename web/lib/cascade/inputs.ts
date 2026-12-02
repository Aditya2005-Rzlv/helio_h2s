// Gathers what the chain needs for one stored flood run.
import stored from "@/data/earth/layers.json";
import { arrivalHour, type PeopleFile, type Warning } from "@/lib/flood/people";
import type { ChainInput } from "./chain";

/** The satellite land-cover record that covers each flood run's rectangle. */
const EARTH_PLACE: Record<string, string> = { hatyai_2025: "hat_yai", periyar_2018: "periyar" };

export function landCoverFor(floodId: string): ChainInput["landCover"] {
  const places = (stored as unknown as { places: { id: string; layers?: { land_cover?: { share?: Record<string, number> } } }[] | Record<string, { id: string; layers?: { land_cover?: { share?: Record<string, number> } } }> }).places;
  const list = Array.isArray(places) ? places : Object.values(places);
  const share = list.find((p) => p.id === EARTH_PLACE[floodId])?.layers?.land_cover?.share;
  return share ? { crop: share.crop ?? 0, water: share.water ?? 0 } : null;
}

/** A warning by phone, sent the given hours before water reaches the first twentieth of flooded people. */
export const defaultWarning = (people: PeopleFile, leadHours = 12): Warning => ({ channel: "phone", issuedAtHour: arrivalHour(people, 0.05) - leadHours });
