"use client";

// What the flood does to food access: people cut off from ration shops and the grain that would
// have to be in place before the water arrives. Arithmetic on the flood model's exposure
// (lib/flood/foodAccess.ts); the two sliders are the person's own assumptions.

import { useMemo, useState } from "react";
import { foodAccess, foodAccessChange, NFSA_NATIONAL_COVERAGE, type FoodAccessResult } from "@/lib/flood/foodAccess";
import type { FloodScenarios } from "./simShared";
import { KindTag } from "./FloodPanels";

const int = (x: number) => Math.round(x).toLocaleString("en-US");
const signed = (x: number, digits = 0) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: digits })}`;

export default function FoodAccessCard({ scenarios, country }: { scenarios: FloodScenarios | null; country: string }) {
  const [days, setDays] = useState(7);
  const [sharePct, setSharePct] = useState(Math.round(NFSA_NATIONAL_COVERAGE * 100));
  const rows = useMemo(() => {
    const list = scenarios?.scenarios ?? [];
    return list.flatMap((s) => {
      const people = s.results?.people_in_water_over_0p3m;
      if (typeof people !== "number") return [];
      const r = foodAccess({ peopleInWater: people, roadKmCut: s.results?.road_km_cut ?? null, daysCutOff: days, rationCardShare: sharePct / 100 });
      return "error" in r ? [] : [{ id: s.id, label: s.label, r }];
    });
  }, [scenarios, days, sharePct]);
  const base = rows.find((x) => x.id === (scenarios?.baseline_key ?? "baseline"))?.r as FoodAccessResult | undefined;

  if (!rows.length || !base) {
    return <p className="text-[12px] text-white/60">The flood model has no count of people in water for this case, so nothing can be said about food access.</p>;
  }
  const india = /india/i.test(country);
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-[12px] text-white/75">
          Days the area stays cut off: <span className="tabular-nums text-white">{days}</span> <KindTag label="assumed" />
          <input type="range" min={1} max={30} value={days} onChange={(e) => setDays(Number(e.target.value))} className="mt-1 block w-full" />
        </label>
        <label className="block text-[12px] text-white/75">
          Share of those cut off who hold a ration card: <span className="tabular-nums text-white">{sharePct}%</span> <KindTag label="assumed" />
          <input type="range" min={0} max={100} step={5} value={sharePct} onChange={(e) => setSharePct(Number(e.target.value))} className="mt-1 block w-full" />
        </label>
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[620px] text-left text-[12px]">
          <thead className="text-white/50">
            <tr>
              <th className="py-1 pr-3 font-normal">Run</th>
              <th className="py-1 pr-3 text-right font-normal">People cut off</th>
              <th className="py-1 pr-3 text-right font-normal">Households</th>
              <th className="py-1 pr-3 text-right font-normal">Road cut, km</th>
              <th className="py-1 pr-3 text-right font-normal">Grain for card holders, t</th>
              <th className="py-1 text-right font-normal">Against no change</th>
            </tr>
          </thead>
          <tbody className="tabular-nums text-white/85">
            {rows.map(({ id, label, r }) => {
              const ch = foodAccessChange(base, r);
              return (
                <tr key={id} className="border-t border-white/5">
                  <td className="py-1.5 pr-3">{label}</td>
                  <td className="py-1.5 pr-3 text-right">{int(r.peopleCutOff)}</td>
                  <td className="py-1.5 pr-3 text-right">{int(r.householdsCutOff)}</td>
                  <td className="py-1.5 pr-3 text-right">{r.roadKmCut == null ? "not counted" : r.roadKmCut.toFixed(1)}</td>
                  <td className="py-1.5 pr-3 text-right">{r.entitlementTonnes.toFixed(1)}</td>
                  <td className="py-1.5 text-right text-white/65">{r === base ? "" : `${signed(ch.people)} people, ${signed(ch.entitlementTonnes, 1)} t`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[11.5px] leading-snug text-white/60">
        To feed everyone cut off at the same ration, not only card holders, the no-change run needs {base.everyoneTonnes.toFixed(1)} t.
        {!india && " The ration used is India's statutory one; it is shown here as a common yardstick, not as this country's entitlement."}
      </p>
      <ul className="mt-2 space-y-0.5 text-[11.5px] text-white/60">
        {base.basis.map((b) => (
          <li key={b.item}><KindTag label={b.label} /> <span className="text-white/75">{b.item}:</span> {b.value}</li>
        ))}
      </ul>
      <p className="mt-2 border-l-2 border-amber-400/50 pl-2 text-[11.5px] leading-snug text-white/65">
        This is arithmetic on the flood model's count of people in water. It does not know where ration shops or godowns are, whether they flooded, or how long roads really stayed shut.
      </p>
    </div>
  );
}
