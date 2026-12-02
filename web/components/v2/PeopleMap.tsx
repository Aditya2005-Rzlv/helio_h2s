"use client";

// The people dots (see PeopleField) drawn on a street map of the city. Colour is what each dot
// does now; a ring marks a dot that changed. The dots are spread evenly around the city centre:
// they show how many people changed, not where those people live.

import { useEffect, useMemo, useState } from "react";
import DeckGL from "@deck.gl/react";
import { MapView } from "@deck.gl/core";
import { ScatterplotLayer } from "@deck.gl/layers";
import { esriTiles, hasWebGL2 } from "@/components/flood/FloodMap";
import { assign, type PeopleGroup } from "@/components/v2/PeopleField";

const DOTS = 600;
const RADIUS_KM = 9;
const int = (x: number) => Math.round(x).toLocaleString("en-US");

/** A CSS hex colour as red, green, blue. */
export function rgbOf(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const v = parseInt(full, 16);
  return Number.isFinite(v) && full.length === 6 ? [(v >> 16) & 255, (v >> 8) & 255, v & 255] : [200, 205, 215];
}

/** Fixed places for the dots: an even spiral over a disc around the centre, mixed so groups do not sit in rings. */
export function dotPlaces(center: { lat: number; lng: number }, n = DOTS, radiusKm = RADIUS_KM): [number, number][] {
  const out: [number, number][] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const kmLat = 1 / 110.57, kmLng = 1 / (111.32 * Math.cos((center.lat * Math.PI) / 180));
  for (let i = 0; i < n; i++) {
    const r = radiusKm * Math.sqrt((i + 0.5) / n), a = i * golden;
    out.push([center.lng + r * Math.cos(a) * kmLng, center.lat + r * Math.sin(a) * kmLat]);
  }
  // deal the places out in a fixed mixed order
  let s = 20261202;
  for (let i = n - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

interface Dot { position: [number, number]; colour: [number, number, number]; moved: boolean; tooltip: string }

export default function PeopleMap({ title, unit, center, groups, before, height = 380 }: {
  title: string;
  unit: string;
  center: { lat: number; lng: number };
  groups: PeopleGroup[];
  before: Record<string, number>;
  height?: number;
}) {
  const [gl, setGl] = useState<boolean | null>(null);
  useEffect(() => setGl(hasWebGL2()), []);
  const home = useMemo(() => ({ longitude: center.lng, latitude: center.lat, zoom: 10.4, pitch: 0, bearing: 0 }), [center.lat, center.lng]);
  const [viewState, setViewState] = useState<any>(home);
  useEffect(() => setViewState(home), [home]);
  // a slow beat that grows and fades the rings; held still when the person asked for less motion
  const [beat, setBeat] = useState(0.5);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setBeat((b) => (b + 0.08) % 1), 120);
    return () => clearInterval(t);
  }, []);

  const total = groups.reduce((s, g) => s + Math.max(0, g.count), 0);
  const perDot = total / DOTS;
  const places = useMemo(() => dotPlaces(center), [center.lat, center.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  const dots = useMemo<Dot[]>(() => {
    const { was, is } = assign(groups.map((g) => before[g.id] ?? 0), groups.map((g) => g.count), DOTS);
    return is.map((g, i) => {
      const moved = g !== was[i];
      return { position: places[i], colour: rgbOf(groups[g]?.colour ?? "#c8cdd7"), moved, tooltip: moved ? `About ${int(perDot)} ${unit}: ${groups[was[i]]?.label} before, ${groups[g]?.label} now` : `About ${int(perDot)} ${unit}: ${groups[g]?.label}` };
    });
  }, [groups, before, places, perDot, unit]);
  const movedDots = useMemo(() => dots.filter((d) => d.moved), [dots]);
  const changed = groups.reduce((s, g) => s + Math.max(0, g.count - (before[g.id] ?? 0)), 0);

  const layers = useMemo(() => [
    esriTiles("people-basemap", "World_Dark_Gray_Base", [105, 112, 125]),
    esriTiles("people-basemap-labels", "World_Dark_Gray_Reference", [170, 178, 190]),
    new ScatterplotLayer<Dot>({
      id: "people",
      data: dots,
      getPosition: (d) => d.position,
      getRadius: (d) => (d.moved ? 5 : 3),
      radiusUnits: "pixels",
      getFillColor: (d) => [d.colour[0], d.colour[1], d.colour[2], d.moved || movedDots.length === 0 ? 255 : 130],
      pickable: true,
      updateTriggers: { getFillColor: [movedDots.length] },
    }),
    new ScatterplotLayer<Dot>({
      id: "people-rings",
      data: movedDots,
      getPosition: (d) => d.position,
      getRadius: 7 + beat * 12,
      radiusUnits: "pixels",
      filled: false,
      stroked: true,
      lineWidthUnits: "pixels",
      getLineWidth: 1.5,
      getLineColor: (d) => [d.colour[0], d.colour[1], d.colour[2], Math.round(255 * (1 - beat))],
      updateTriggers: { getRadius: [beat], getLineColor: [beat] },
    }),
  ], [dots, movedDots, beat]);

  if (total <= 0 || gl === false) return null;
  const words = `${title}. ${groups.filter((g) => g.count >= 0.5).map((g) => `${g.label}: ${int(g.count)}, was ${int(before[g.id] ?? 0)}`).join(". ")}. About ${int(changed)} ${unit} changed.`;

  return (
    <section aria-label={title} className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3 md:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-[13px] font-medium text-white/90">{title}</h2>
        <div className="text-[11px] text-white/55">One dot is about {int(perDot)} {unit}. Modelled.</div>
      </div>
      <div role="img" aria-label={words} className="relative mt-2 overflow-hidden rounded-[6px] border border-white/10 bg-[#0b0e13]" style={{ height }}>
        {gl === true ? (
          <DeckGL
            views={new MapView({ id: "people", repeat: true })}
            viewState={viewState}
            onViewStateChange={({ viewState: v }: any) => setViewState(v)}
            controller={{ scrollZoom: false }}
            layers={layers}
            onError={() => setGl(false)}
            style={{ background: "#0A0B0F" }}
            getTooltip={({ object }: any) => (object?.tooltip ? { text: object.tooltip, style: { background: "#0b0e13", color: "#e6ebf1", fontSize: "11px", maxWidth: "260px", border: "1px solid rgba(255,255,255,0.12)", borderRadius: "4px", padding: "6px 8px" } } : null)}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-[12px] text-white/45">Preparing the map</div>
        )}
        <div className="pointer-events-none absolute bottom-1 left-2 text-[9px] text-white/40">Basemap: Esri, HERE, Garmin, © OpenStreetMap contributors.</div>
      </div>
      <p className="mt-2 text-[10.5px] leading-snug text-white/45">
        {movedDots.length > 0 ? `Ringed dots changed how they travel: about ${int(changed)} ${unit}. ` : changed < 0.5 ? "Nothing has changed yet. " : `Fewer than ${int(perDot / 2)} ${unit} changed, too few to show as a dot. `}
        The dots are spread evenly within {RADIUS_KM} km of the city centre. They show how many changed, not where those people live.
      </p>
    </section>
  );
}
