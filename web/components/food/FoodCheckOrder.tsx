"use client";

// Order a paid photo check of a food decision on the ground: a ration shop open and stocked, grain
// delivered, a community kitchen serving. It reuses the paid site check (PayPal sandbox): the fee is
// held, a local person takes a photo at the place, the photo is checked, and the planner approves payment.

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import PaidCheckPanel from "@/components/next/PaidCheckPanel";
import { FOOD_CHECK_IDS, FOOD_SITE_CHECKS, foodCheckChange, type FoodCheckId } from "@/lib/food/siteChecks";
import type { WorldModifier } from "@/lib/compass/world/types";

const YEAR = new Date().getFullYear();

export default function FoodCheckOrder() {
  const [kind, setKind] = useState<FoodCheckId>("ration_shop_open");
  const [place, setPlace] = useState("");
  const [lat, setLat] = useState("");
  const [lon, setLon] = useState("");
  const [msg, setMsg] = useState("");
  const [changes, setChanges] = useState<WorldModifier[]>([]);

  function locate() {
    setMsg("Finding your location…");
    navigator.geolocation?.getCurrentPosition(
      (p) => { setLat(p.coords.latitude.toFixed(5)); setLon(p.coords.longitude.toFixed(5)); setMsg(""); },
      () => setMsg("Location is not available. Type the latitude and longitude instead."),
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }
  function add() {
    const la = Number(lat), lo = Number(lon);
    if (!place.trim()) return setMsg("Give the place a name, for example the shop number and village.");
    if (!lat || !lon || !Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return setMsg("Enter a valid latitude and longitude.");
    const c = foodCheckChange(kind, place, lo, la, YEAR) as unknown as WorldModifier;
    if (changes.some((x) => x.id === c.id)) return setMsg("That check is already in the list.");
    setChanges([...changes, c]);
    setPlace("");
    setMsg("Added. Order the check below.");
  }
  const spec = FOOD_SITE_CHECKS[kind];

  return (
    <main className="min-h-screen bg-[#0b0f17] px-4 py-4 text-white">
      <div className="mx-auto max-w-[760px] space-y-4">
        <Link href="/india?layer=food" className="flex items-center gap-1 text-[12px] text-white/60 hover:text-white"><ArrowLeft className="h-3.5 w-3.5" aria-hidden /> <span className="sr-only">Back to </span>HELIOS Food</Link>
        <div>
          <h1 className="text-[18px] font-semibold">Check a food decision on the ground</h1>
          <p className="mt-1 text-[12.5px] leading-relaxed text-white/65">The model says what a decision should do. This checks that it happened: a local person goes to the place, takes a photo with the in-app camera, and is paid only after the photo passes and you approve. Payments run on the PayPal test system, so no real money moves.</p>
        </div>

        <section aria-labelledby="fco-what" className="space-y-2 rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
          <h2 id="fco-what" className="text-[12.5px] font-semibold">1. What should be checked?</h2>
          <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="fco-what">
            {FOOD_CHECK_IDS.map((id) => (
              <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)} className={`rounded-[4px] border px-2 py-1 text-[12px] ${kind === id ? "border-emerald-400/60 bg-emerald-400/10" : "border-white/15 text-white/65 hover:text-white"}`}>{kind === id && <span aria-hidden>✓ </span>}{FOOD_SITE_CHECKS[id].label}</button>
            ))}
          </div>
          <div className="text-[11.5px] leading-snug text-white/60">The photo should show: {spec.items.join("; ")}.</div>
          <h2 id="fco-where" className="text-[12.5px] font-semibold">2. Where?</h2>
          <label htmlFor="fco-place" className="block text-[11.5px] text-white/70">Name of the place</label>
          <input id="fco-place" value={place} onChange={(e) => setPlace(e.target.value)} placeholder="Shop number, village or ward" className="w-full rounded-[4px] border border-white/15 bg-black/30 px-2.5 py-2 text-[12.5px] outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/35" />
          <div className="flex flex-wrap gap-2">
            <input value={lat} onChange={(e) => setLat(e.target.value)} inputMode="decimal" placeholder="Latitude" aria-label="Latitude, in decimal degrees" className="w-32 rounded-[4px] border border-white/15 bg-black/30 px-2.5 py-2 text-[12.5px] outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/35" />
            <input value={lon} onChange={(e) => setLon(e.target.value)} inputMode="decimal" placeholder="Longitude" aria-label="Longitude, in decimal degrees" className="w-32 rounded-[4px] border border-white/15 bg-black/30 px-2.5 py-2 text-[12.5px] outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/35" />
            <button type="button" onClick={locate} className="rounded-[4px] border border-white/20 px-2.5 py-1.5 text-[12px] text-white/80 hover:text-white">Use where I am now</button>
            <button type="button" onClick={add} className="rounded-[4px] border border-emerald-400/50 bg-emerald-400/10 px-2.5 py-1.5 text-[12px] hover:bg-emerald-400/20">Add to the list</button>
          </div>
          <div role="status" aria-live="polite" className="text-[11.5px] text-white/70">{msg}</div>
          <div className="text-[10.5px] leading-snug text-white/45">The checker must be within 150 metres of this point when the photo is taken. A photo check is a visual check, not an audit of stock registers.</div>
        </section>

        <section aria-labelledby="fco-order" className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
          <h2 id="fco-order" className="mb-2 text-[12.5px] font-semibold">3. Order and follow the check</h2>
          <PaidCheckPanel modifiers={changes} year={YEAR} areaId="india-food" areaName="India food" />
        </section>
      </div>
    </main>
  );
}
