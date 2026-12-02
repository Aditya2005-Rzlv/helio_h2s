"use client";

// One page per country. Everything the engine models for that country (energy, floods, food,
// travel) is a layer of the same page, switched in place, so no part of a country's world
// lives on a page of its own.
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import type { TravelCityOption } from "@/components/city/CityTravel";

const loading = () => <div className="grid h-screen place-items-center bg-ink-0 text-[13px] text-white/50">Loading…</div>;
const SolarExplorer = dynamic(() => import("@/components/SolarExplorer"), { ssr: false, loading });
const FloodExplorer = dynamic(() => import("@/components/flood/FloodExplorer"), { ssr: false, loading });
const FoodExplorer = dynamic(() => import("@/components/food/FoodExplorer"), { ssr: false, loading });
const IndiaExplorer = dynamic(() => import("@/components/india/IndiaExplorer"), { ssr: false, loading });
const HanoiSandbox = dynamic(() => import("@/components/hanoi/HanoiSandbox"), { ssr: false, loading });
const CityTravel = dynamic(() => import("@/components/city/CityTravel"), { ssr: false, loading });

export type CountryId = "thailand" | "india" | "vietnam";
interface Layer { id: string; label: string; hint: string }

const LAYERS: Record<CountryId, { name: string; layers: Layer[] }> = {
  thailand: {
    name: "Thailand",
    layers: [
      { id: "rooftops", label: "Rooftops", hint: "Solar on each roof in Bangkok" },
      { id: "flood", label: "Flood", hint: "Hat Yai, November 2025: water, harvest, food and people" },
      { id: "travel", label: "Travel", hint: "How Bangkok switches when fares or lines change" },
    ],
  },
  india: {
    name: "India",
    layers: [
      { id: "cities", label: "Cities", hint: "Heat, flooding and rooftops in each city" },
      { id: "food", label: "Food", hint: "Harvest, prices and shortages by district" },
      { id: "flood", label: "Flood", hint: "Kerala, August 2018: water, harvest, food and people" },
      { id: "travel", label: "Travel", hint: "How ten cities switch when fares or lines change" },
    ],
  },
  vietnam: {
    name: "Vietnam",
    layers: [
      { id: "charging", label: "Charging", hint: "Where to fund EV charging in Hanoi" },
      { id: "travel", label: "Travel", hint: "How Hanoi switches when fares or lines change" },
    ],
  },
};

export function countryLayers(country: CountryId): Layer[] {
  return LAYERS[country].layers;
}

export default function CountryWorld({ country, initial, cities }: { country: CountryId; initial?: string; cities: TravelCityOption[] }) {
  const { name, layers } = LAYERS[country];
  const [layer, setLayer] = useState(layers.some((l) => l.id === initial) ? (initial as string) : layers[0].id);

  // The address keeps the layer, so a link can open a country on its flood or its food.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (layer === layers[0].id) url.searchParams.delete("layer");
    else url.searchParams.set("layer", layer);
    window.history.replaceState(null, "", url);
  }, [layer, layers]);

  let body: JSX.Element;
  if (layer === "flood") body = <FloodExplorer initialCase={country === "india" ? "periyar_2018" : "hatyai_2025"} place={name} />;
  else if (layer === "food") body = <FoodExplorer place={name} />;
  else if (layer === "travel") body = <CityTravel cities={cities} initial={country === "thailand" ? "bangkok" : country === "vietnam" ? "hanoi" : "bengaluru"} place={name} />;
  else if (country === "thailand") body = <SolarExplorer initialCountry="TH" />;
  else if (country === "india") body = <IndiaExplorer />;
  else body = <HanoiSandbox />;

  return (
    <>
      <div key={layer}>{body}</div>
      <nav aria-label={`${name}: what to look at`} className="fixed bottom-3 left-1/2 z-[60] flex max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-full border border-white/15 bg-ink-1/95 p-1 shadow-lg backdrop-blur">
        <span className="shrink-0 pl-3 pr-1 text-[12px] font-medium text-white/60">{name}</span>
        {layers.map((l) => (
          <button
            key={l.id}
            type="button"
            title={l.hint}
            aria-pressed={layer === l.id}
            onClick={() => setLayer(l.id)}
            className={`shrink-0 rounded-full px-3.5 py-1.5 text-[13px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-signal-300 ${layer === l.id ? "bg-signal-400 font-medium text-ink-0" : "text-white/80 hover:bg-white/10"}`}
          >
            {l.label}
          </button>
        ))}
      </nav>
    </>
  );
}
