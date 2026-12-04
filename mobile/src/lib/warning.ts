// Turns the India early warning grid (hundreds of cells) into the few lines a phone shows.
// Every figure comes from the server's cells; nothing is estimated here.

import type { WarningCell, WarningPayload } from "./schemas";

export interface WarningSummary {
  cityName: string;
  generatedAt: string;
  stale: boolean;
  staleReason: string | null;
  sourceNote: string;
  /** "cell" when the figures are for the grid cell at the person's position, "city" for the worst cell of the city. */
  scope: "cell" | "city";
  heat: { band: string; level: number; peakDate: string | null; peakValueC: number | null };
  rain: { band: string; level: number; peak24hMm: number; peakDate: string | null; lowLying: boolean };
  landCells: number;
  heatHighCells: number;
  rainHeavyCells: number;
  caveats: string[];
}

/** The grid cell whose rectangle holds the position, or null when it is outside the grid. */
export function cellAt(cells: readonly WarningCell[], lat: number, lng: number): WarningCell | null {
  return cells.find((c) => lat >= c.bounds.south && lat <= c.bounds.north && lng >= c.bounds.west && lng <= c.bounds.east) ?? null;
}

const HIGH_LEVEL = 2; // "High" heat and "Heavy" rain on the server's bands

export function summariseWarning(payload: WarningPayload, position?: { lat: number; lng: number } | null): WarningSummary | null {
  const land = payload.cells.filter((c) => !c.likelyWater);
  if (!land.length) return null;
  const here = position ? cellAt(land, position.lat, position.lng) : null;
  const worstHeat = here ?? land.reduce((a, b) => (b.heat.score > a.heat.score ? b : a));
  const worstRain = here ?? land.reduce((a, b) => (b.rain.score > a.rain.score ? b : a));
  return {
    cityName: payload.city.name,
    generatedAt: payload.generatedAt,
    stale: payload.stale === true,
    staleReason: payload.staleReason ?? null,
    sourceNote: payload.source.note,
    scope: here ? "cell" : "city",
    heat: { band: worstHeat.heat.band, level: worstHeat.heat.level, peakDate: worstHeat.heat.peakDate, peakValueC: worstHeat.heat.peakValue },
    rain: { band: worstRain.rain.band, level: worstRain.rain.level, peak24hMm: worstRain.rain.peak24hMm, peakDate: worstRain.rain.peakDate, lowLying: worstRain.rain.lowLying },
    landCells: land.length,
    heatHighCells: land.filter((c) => c.heat.level >= HIGH_LEVEL).length,
    rainHeavyCells: land.filter((c) => c.rain.level >= HIGH_LEVEL).length,
    caveats: payload.caveats,
  };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2026-12-03" → "3 December". Anything else is returned unchanged. */
export function dayText(iso: string | null): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!m) return iso ?? "";
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month}` : iso ?? "";
}

const one = (n: number) => (Math.round(n * 10) / 10).toString();

/** The summary as plain English sentences, ready to show, translate or read aloud. */
export function warningLines(s: WarningSummary): string[] {
  const where = s.scope === "cell" ? "for the grid cell at your position" : "for the most exposed part of the city";
  const lines = [`${s.cityName} outlook ${where}. This is weather-model output, not an official warning.`];
  lines.push(
    s.heat.peakValueC != null && s.heat.peakDate
      ? `Heat: ${s.heat.band}. The feels-like temperature peaks at ${one(s.heat.peakValueC)} °C on ${dayText(s.heat.peakDate)}.`
      : `Heat: ${s.heat.band}.`
  );
  lines.push(
    s.rain.peakDate && s.rain.peak24hMm > 0
      ? `Rain: ${s.rain.band}. The wettest day brings ${one(s.rain.peak24hMm)} mm on ${dayText(s.rain.peakDate)}.${s.rain.lowLying ? " This is low-lying ground, where water collects." : ""}`
      : `Rain: ${s.rain.band}.`
  );
  if (s.scope === "city") lines.push(`${s.heatHighCells} of ${s.landCells} grid cells are at High heat or above, and ${s.rainHeavyCells} are at Heavy rain or above.`);
  return lines;
}

/** Words for a band level, so the level is never shown by colour alone. */
export const levelWord = (level: number): string => (level >= 3 ? "Act now" : level === 2 ? "Be ready" : level === 1 ? "Take care" : "No action needed");
