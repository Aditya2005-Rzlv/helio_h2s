"use client";

// Travel what-if for cities with no fitted local model: Bangkok, Hanoi and the Indian cities.
// The planner changes a station's distance, a bus's frequency or speed, fares or a charge on
// driving, and sees who changes mode. The arithmetic is lib/compass/world/cityChoice.ts.

import { useMemo, useState } from "react";
import MapInWords, { PageSkipLinks } from "@/components/next/MapInWords";
import { travelWords } from "@/lib/next/mapWords";
import Link from "next/link";
import survey from "@/data/india/travel_survey_2025_26.json";
import { CITY_MODES, cityEffect, travelCity, type CityChange, type CityMode } from "@/lib/compass/world/cityChoice";
import WorldSwitcher from "@/components/v2/WorldSwitcher";
import dynamic from "next/dynamic";
import PeopleField from "@/components/v2/PeopleField";

const PeopleMap = dynamic(() => import("@/components/v2/PeopleMap"), { ssr: false });

export interface TravelCityOption { id: string; name: string; country: string; /** City centre, where it is known. */ center?: { lat: number; lng: number } }

const MODE_LABEL: Record<CityMode, string> = { car: "Car and taxi", motorcycle: "Motorcycle", auto: "Auto-rickshaw", bus: "Bus", rail: "Rail", walk: "Walk", cycle: "Cycle" };
const MODE_COLOUR: Record<CityMode, string> = { car: "#f87171", motorcycle: "#fb923c", auto: "#facc15", bus: "#60a5fa", rail: "#34d399", walk: "#e5e7eb", cycle: "#c4b5fd" };
const int = (x: number) => Math.round(x).toLocaleString("en-US");
const signed = (x: number, digits = 1) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(digits)}`;

type SurveyedCity = { sample: { households: number }; households_owning: { car: number; motorcycle: number; bicycle: number }; minutes_to_work_mean: number; trip_km_all: { share: number[] } };
interface Lever { key: keyof CityChange; label: string; min: number; max: number; step: number; unit: (v: number, perUsd: number, currency: string) => string }
const LEVERS: Lever[] = [
  { key: "railAccessMinutesSaved", label: "Rail station closer: minutes off the trip to and from it", min: 0, max: 15, step: 1, unit: (v) => `${v} min` },
  { key: "busWaitMinutesSaved", label: "More frequent buses: minutes off the wait", min: 0, max: 7, step: 0.5, unit: (v) => `${v} min` },
  { key: "busRideMinutesSavedPer10Km", label: "Bus lane: minutes off each 10 km of bus ride", min: 0, max: 12, step: 1, unit: (v) => `${v} min` },
  { key: "farePct", label: "Bus and rail fares", min: -50, max: 50, step: 5, unit: (v) => (v === 0 ? "unchanged" : `${v > 0 ? "+" : "−"}${Math.abs(v)}%`) },
  { key: "carChargeUsd", label: "Charge on each car trip", min: 0, max: 3, step: 0.1, unit: (v, per, cur) => `${cur} ${int(v * per)}` },
  { key: "motorcycleChargeUsd", label: "Charge on each motorcycle trip", min: 0, max: 1, step: 0.05, unit: (v, per, cur) => `${cur} ${int(v * per)}` },
  { key: "motorcycleElectricPct", label: "Motorcycle travel moved to electric", min: 0, max: 100, step: 5, unit: (v) => `${v}%` },
  { key: "autoElectricPct", label: "Auto-rickshaw travel moved to electric", min: 0, max: 100, step: 5, unit: (v) => `${v}%` },
];

export default function CityTravel({ cities, initial, place }: { cities: TravelCityOption[]; initial?: string; place?: string }) {
  const [cityId, setCityId] = useState(cities.find((c) => c.id === initial)?.id ?? cities[0].id);
  const [change, setChange] = useState<CityChange>({ railAccessMinutesSaved: 6 });
  const [reachPct, setReachPct] = useState(20);
  const [people, setPeople] = useState(500_000);
  const picked = cities.find((c) => c.id === cityId) ?? cities[0];
  const row = travelCity(picked.id, picked.country);
  const result = useMemo(() => cityEffect(picked.id, picked.country, { ...change, reach: reachPct / 100 }, people), [picked, change, reachPct, people]);
  const ok = !("error" in result) ? result : null;
  const surveyed = picked.country === "India" ? (survey.cities as unknown as Record<string, SurveyedCity>)[picked.id] ?? (survey.cities.india_default as SurveyedCity) : null;
  const set = (k: keyof CityChange, v: number) => setChange((c) => ({ ...c, [k]: v }));

  return (
    <main className="v2 min-h-screen px-4 py-6 md:px-8">
      <PageSkipLinks />
      <div className="mx-auto max-w-5xl space-y-4">
        <header>
          <WorldSwitcher current={place ?? "City travel"} />
          <h1 className="mt-2 font-display text-[26px] leading-tight">Who changes how they travel</h1>
          <p className="mt-2 max-w-3xl text-[13px] leading-relaxed text-white/65">
            Move a station closer, run buses more often, change a fare or charge for driving, and see how many people in the city switch mode. For cities where no local travel model has been fitted, behaviour is carried over from a fitted model and matched to the city&apos;s own mode shares.
          </p>
        </header>

        <section aria-label="City and people" className="grid gap-3 rounded-[6px] border border-white/10 bg-white/[0.02] p-3 sm:grid-cols-3 md:p-4">
          <label className="block text-[12px] text-white/75">
            City
            <select value={cityId} onChange={(e) => setCityId(e.target.value)} className="mt-1 block h-8 w-full rounded-[4px] border border-white/15 bg-[#0b0e13] px-2 text-[12px] text-white">
              {cities.map((c) => <option key={c.id} value={c.id}>{c.name}, {c.country}</option>)}
            </select>
          </label>
          <label className="block text-[12px] text-white/75">
            People living where the change applies: <span className="tabular-nums text-white">{int(people)}</span>
            <input type="range" min={50_000} max={5_000_000} step={50_000} value={people} onChange={(e) => setPeople(Number(e.target.value))} className="mt-2 block w-full accent-teal-300" />
          </label>
          <label className="block text-[12px] text-white/75">
            Share of them the change reaches: <span className="tabular-nums text-white">{reachPct}%</span>
            <input type="range" min={5} max={100} step={5} value={reachPct} onChange={(e) => setReachPct(Number(e.target.value))} className="mt-2 block w-full accent-teal-300" />
          </label>
        </section>

        <section aria-label="What changes" className="grid gap-x-6 gap-y-3 rounded-[6px] border border-white/10 bg-white/[0.02] p-3 sm:grid-cols-2 md:p-4">
          {LEVERS.filter((l) => l.key !== "autoElectricPct" || (row?.mode_share.auto ?? 0) > 0).map((l) => {
            const v = (change[l.key] as number | undefined) ?? 0;
            return (
              <label key={l.key} className="block text-[12px] text-white/75">
                {l.label}: <span className="tabular-nums text-white">{l.unit(v, row?.per_usd ?? 1, row?.currency ?? "USD")}</span>
                <input type="range" min={l.min} max={l.max} step={l.step} value={v} onChange={(e) => set(l.key, Number(e.target.value))} className="mt-1 block w-full accent-teal-300" />
              </label>
            );
          })}
        </section>

        {!ok && <div role="alert" className="rounded-[4px] border border-rose-400/30 bg-rose-400/5 p-3 text-[12px] text-rose-100/90">{"error" in result ? result.error : ""}</div>}
        {ok && row && (
          <>
            <section aria-label="Result" className="grid gap-3 sm:grid-cols-3">
              {[
                ["Car and motorcycle trips a day", `${ok.tripsLeavingPrivateDaily >= 0 ? "−" : "+"}${int(Math.abs(ok.tripsLeavingPrivateDaily))}`, `of ${int(ok.tripsPerDay * (ok.before.car + ok.before.motorcycle))} today`],
                ["CO2 a year", `${ok.co2AvoidedTonnesPerYear >= 0 ? "−" : "+"}${int(Math.abs(ok.co2AvoidedTonnesPerYear))} t`, "from the change in how people travel"],
                ["Collected from charges a year", `${row.currency} ${int(ok.chargeRevenueUsdPerYear * row.per_usd)}`, ok.chargeRevenueUsdPerYear > 0 ? `about US$${int(ok.chargeRevenueUsdPerYear)}` : "no charge set"],
              ].map(([label, value, sub]) => (
                <div key={label} className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
                  <div className="text-[11.5px] text-white/60">{label}</div>
                  <div className="mt-1 font-display text-[22px] tabular-nums text-white">{value}</div>
                  <div className="text-[11px] text-white/45">{sub}</div>
                </div>
              ))}
            </section>

            {surveyed && (
              <section aria-label="What the travel survey found" className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3 text-[12px] text-white/70 md:p-4">
                <div className="mono text-[9.5px] uppercase tracking-[0.14em] text-white/45">{ok.city.usesDefault ? "Urban India" : picked.name} in the National Household Travel Survey 2025-26 · {int(surveyed.sample.households)} households</div>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 tabular-nums sm:grid-cols-5">
                  {([
                    ["Households with a motorcycle or scooter", `${(surveyed.households_owning.motorcycle * 100).toFixed(0)}%`],
                    ["Households with a car", `${(surveyed.households_owning.car * 100).toFixed(0)}%`],
                    ["Households with a bicycle", `${(surveyed.households_owning.bicycle * 100).toFixed(0)}%`],
                    ["Average trip to work", `${surveyed.minutes_to_work_mean.toFixed(0)} min`],
                    ["Trips of 4 km or less", `${((surveyed.trip_km_all.share[0] + surveyed.trip_km_all.share[1]) * 100).toFixed(0)}%`],
                  ] as [string, string][]).map(([k, v]) => (
                    <div key={k}>
                      <dt className="text-[11px] text-white/50">{k}</dt>
                      <dd className="text-[14px] text-white">{v}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            <MapInWords
              title={`Map description: travel in ${picked.name}`}
              words={travelWords({
                city: picked.name,
                modes: CITY_MODES.filter((m) => m !== "auto" || ok.before.auto > 0).map((m) => ({ label: MODE_LABEL[m], beforeTrips: ok.before[m] * ok.tripsPerDay, afterTrips: ok.after[m] * ok.tripsPerDay })),
                tripsLeavingPrivate: ok.tripsLeavingPrivateDaily,
                co2Tonnes: ok.co2AvoidedTonnesPerYear,
              })}
            />
            {picked.center && (
              <PeopleMap
                title={`${picked.name}: who changes how they travel`}
                unit="trips a day"
                center={picked.center}
                groups={CITY_MODES.filter((m) => m !== "auto" || ok.before.auto > 0).map((m) => ({ id: m, label: MODE_LABEL[m], colour: MODE_COLOUR[m], count: ok.after[m] * ok.tripsPerDay }))}
                before={Object.fromEntries(CITY_MODES.map((m) => [m, ok.before[m] * ok.tripsPerDay]))}
              />
            )}

{!picked.center && (
                          <PeopleField
              title={`Trips in ${picked.name}, by how they are made`}
              unit="trips a day"
              basis="modelled"
              groups={CITY_MODES.filter((m) => m !== "auto" || ok.before.auto > 0).map((m) => ({ id: m, label: MODE_LABEL[m], colour: MODE_COLOUR[m], count: ok.after[m] * ok.tripsPerDay }))}
              before={Object.fromEntries(CITY_MODES.map((m) => [m, ok.before[m] * ok.tripsPerDay]))}
            />
            )}

            <section aria-label="Mode shares" className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3 md:p-4">
              <table className="w-full text-left text-[12px]">
                <caption className="sr-only">Share of trips by mode in {picked.name}, today and with the change.</caption>
                <thead className="text-white/50">
                  <tr>
                    <th scope="col" className="py-1 pr-3 font-normal">Mode</th>
                    <th scope="col" className="py-1 pr-3 text-right font-normal">Today</th>
                    <th scope="col" className="py-1 pr-3 text-right font-normal">With the change</th>
                    <th scope="col" className="py-1 pr-3 text-right font-normal">Points</th>
                    <th scope="col" className="py-1 pr-3 text-right font-normal">Trips a day</th>
                    <th scope="col" className="hidden w-[30%] py-1 font-normal sm:table-cell"><span className="sr-only">Share drawn as a bar</span></th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {CITY_MODES.filter((m) => m !== "auto" || ok.before.auto > 0).map((m) => (
                    <tr key={m} className="border-t border-white/5">
                      <th scope="row" className="py-1.5 pr-3 text-left font-normal text-white/80"><span aria-hidden="true" className="mr-2 inline-block h-2.5 w-2.5 rounded-[2px]" style={{ background: MODE_COLOUR[m] }} />{MODE_LABEL[m]}</th>
                      <td className="py-1.5 pr-3 text-right text-white/65">{(ok.before[m] * 100).toFixed(1)}%</td>
                      <td className="py-1.5 pr-3 text-right text-white">{(ok.after[m] * 100).toFixed(1)}%</td>
                      <td className={`py-1.5 pr-3 text-right ${Math.abs(ok.changePp[m]) < 0.05 ? "text-white/40" : "text-white/85"}`}>{signed(ok.changePp[m])}</td>
                      <td className="py-1.5 pr-3 text-right text-white/65">{signed((ok.changePp[m] / 100) * ok.tripsPerDay, 0).replace(/\d+/, (d) => Number(d).toLocaleString("en-US"))}</td>
                      <td className="hidden py-1.5 sm:table-cell">
                        <div aria-hidden="true" className="relative h-2.5 rounded-[2px] bg-white/5">
                          <div className="absolute inset-y-0 left-0 rounded-[2px] opacity-40" style={{ width: `${(ok.before[m] * 100).toFixed(2)}%`, background: MODE_COLOUR[m] }} />
                          <div className="absolute inset-y-0 left-0 h-1 self-center rounded-[2px]" style={{ width: `${(ok.after[m] * 100).toFixed(2)}%`, background: MODE_COLOUR[m], top: 3 }} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-3 text-[10.5px] leading-snug text-white/45">
                Modelled. {ok.city.usesDefault ? `${picked.name} has no figures of its own, so the figures for urban India as a whole are used. ` : ""}{picked.country === "India" ? `Mode shares, trip lengths, door-to-door speeds and trip costs are from India's National Household Travel Survey 2025-26${ok.city.usesDefault ? " for urban India as a whole" : ""}; the value of time is a planning value. ` : `Fares and the value of time for ${picked.name} are planning values, and its mode shares come from a travel survey only where one exists. `}The shift between modes is a what-if, not a ridership forecast.
              </p>
            </section>
          </>
        )}
      </div>
    </main>
  );
}
