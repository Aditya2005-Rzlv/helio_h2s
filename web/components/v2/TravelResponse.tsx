"use client";

// How people's travel changes under the plan: the share of trips by each way of getting around in
// the last simulated year, without the plan and with it, and what a fare or charge moves between
// travellers and the public purse.
import type { ScenarioResult } from "@/lib/compass/world/types";
import PeopleField from "@/components/v2/PeopleField";
import { formatMoney, type CurrencyCode } from "@/lib/compass/finance/currency";

const NAMES: [string, string][] = [["bus", "Bus"], ["mrt", "Train"], ["car", "Car"], ["walk", "Walk"], ["cycle", "Cycle"]];

const COLOURS: Record<string, string> = { bus: "#60a5fa", mrt: "#34d399", car: "#f87171", walk: "#e5e7eb", cycle: "#c4b5fd" };

export default function TravelResponse({ result, currency, className = "" }: { result: ScenarioResult; currency: CurrencyCode; className?: string }) {
  const before = result.baselineTimeline[result.baselineTimeline.length - 1]?.modeShare as unknown as Record<string, number> | undefined;
  const after = result.timeline[result.timeline.length - 1]?.modeShare as unknown as Record<string, number> | undefined;
  if (!before || !after) return null;
  const rows = NAMES.filter(([k]) => typeof before[k] === "number" && typeof after[k] === "number").map(([k, name]) => ({ name, before: before[k] * 100, after: after[k] * 100, change: (after[k] - before[k]) * 100 }));
  const moved = rows.some((r) => Math.abs(r.change) >= 0.05);
  const purse = result.summary.chargeRevenueUsdPerYear ?? 0;
  const year = result.timeline[result.timeline.length - 1].year;
  return (
    <section className={`rounded-[4px] border border-line px-3 py-2.5 ${className}`} aria-label="How people respond">
      <div className="mb-1.5 flex items-baseline justify-between">
        <h3 className="text-[10px] uppercase tracking-wide text-white/45">How people respond</h3>
        <span className="text-[10px] text-white/40">share of trips in {year}</span>
      </div>
      {moved ? (
        <table className="w-full text-[11.5px]">
          <thead>
            <tr className="text-left text-[10px] text-white/40">
              <th className="font-normal">By</th><th className="text-right font-normal">Without the plan</th><th className="text-right font-normal">With it</th><th className="text-right font-normal">Change</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name} className="border-t border-line/60">
                <td className="py-0.5 text-white/80">{r.name}</td>
                <td className="mono text-right text-white/60">{r.before.toFixed(1)}%</td>
                <td className="mono text-right text-white/85">{r.after.toFixed(1)}%</td>
                <td className={`mono text-right ${Math.abs(r.change) < 0.05 ? "text-white/40" : "text-white/90"}`}>{Math.abs(r.change) < 0.05 ? "no change" : `${r.change > 0 ? "+" : "−"}${Math.abs(r.change).toFixed(1)} pts`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-[11.5px] leading-snug text-white/65">This plan does not change how people get around: the share of trips by each way of travelling stays the same.</p>
      )}
      {moved && (
        <div className="mt-2">
          <PeopleField
            title={`Trips in ${year}, by how they are made`}
            unit="trips in every 1,000"
            basis="modelled"
            groups={NAMES.filter(([k]) => typeof after[k] === "number").map(([k, name]) => ({ id: k, label: name, colour: COLOURS[k], count: after[k] * 1000 }))}
            before={Object.fromEntries(NAMES.map(([k]) => [k, (before[k] ?? 0) * 1000]))}
          />
        </div>
      )}
      {Math.abs(purse) >= 1 && (
        <p className="mt-1.5 text-[11px] leading-snug text-white/65">
          {purse > 0 ? "Travellers pay" : "Travellers save"} about {formatMoney(Math.abs(purse), currency)} a year {purse > 0 ? "more in fares and charges, which goes to the public purse" : "in fares, which the public purse gives up"}. That is money moved, not a gain or a loss to the area.
        </p>
      )}
    </section>
  );
}
