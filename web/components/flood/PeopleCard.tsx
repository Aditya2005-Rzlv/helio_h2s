"use client";

// What the people in the flooded blocks do under a warning: who is out before the water, who walks
// out through it, who waits upstairs and who needs a boat. The two controls are the warning's
// timing and how it is sent. The arithmetic is in lib/flood/people.ts.

import { useMemo } from "react";
import { CHANNELS, arrivalHour, peopleOutcome, planBlocks, stateAt, type ChannelId, type PeopleFile, type Warning } from "@/lib/flood/people";
import { KindTag } from "./FloodPanels";

export const LEADS = [0, 6, 12, 24, 48];

const int = (x: number) => Math.round(x).toLocaleString("en-US");
const signed = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${int(Math.abs(x))}`;

/** The warning the two controls describe: sent `leadHours` before water reaches the first homes. */
export function warningFor(file: PeopleFile, channel: ChannelId, leadHours: number): Warning {
  return { channel, issuedAtHour: arrivalHour(file, 0.05) - leadHours };
}

export default function PeopleCard({ file, country, channel, leadHours, hourNow, onChannel, onLead, showOnMap, onShowOnMap }: {
  file: PeopleFile;
  country: string;
  channel: ChannelId;
  leadHours: number;
  /** Hour of the map's current time step, or null when the map is not showing a time step. */
  hourNow: number | null;
  onChannel: (c: ChannelId) => void;
  onLead: (h: number) => void;
  showOnMap: boolean;
  onShowOnMap: (v: boolean) => void;
}) {
  const warning = useMemo(() => warningFor(file, channel, leadHours), [file, channel, leadHours]);
  const none = useMemo(() => peopleOutcome(file, { channel: "none", issuedAtHour: 0 }, country), [file, country]);
  const chosen = useMemo(() => peopleOutcome(file, warning, country), [file, warning, country]);
  const now = useMemo(() => (hourNow === null ? null : stateAt(planBlocks(file, warning, country), hourNow)), [file, warning, country, hourNow]);
  const warned = channel !== "none";
  const rows: [string, number, number, boolean][] = [
    ["Out before the water arrived", none.leftBeforeWater, chosen.leftBeforeWater, true],
    ["Walked out through shallow water", none.walkedOutThroughWater, chosen.walkedOutThroughWater, false],
    ["Stayed in a home with under 1 m of water", none.stayedInWater, chosen.stayedInWater, false],
    ["Waiting on an upper floor, cut off", none.upstairs, chosen.upstairs, false],
    ["Needing rescue by boat", none.needsRescue, chosen.needsRescue, false],
    ["Boat trips to bring them out", none.boatTrips, chosen.boatTrips, false],
    ["Public shelter places needed", none.shelterPlaces, chosen.shelterPlaces, true],
  ];
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-[12px] text-white/75">
          How the warning is sent <KindTag label="assumed" />
          <select value={channel} onChange={(e) => onChannel(e.target.value as ChannelId)} className="mt-1 block h-8 w-full rounded-[4px] border border-white/15 bg-[#0b0e13] px-2 text-[12px] text-white">
            {CHANNELS.map((c) => <option key={c.id} value={c.id}>{c.label}{c.reach ? ` (reaches ${Math.round(c.reach * 100)}%)` : ""}</option>)}
          </select>
        </label>
        <div className="text-[12px] text-white/75">
          <span id="flood-lead">Sent this long before water reaches the first homes</span>
          <div role="group" aria-labelledby="flood-lead" className="mt-1 flex flex-wrap gap-1">
            {LEADS.map((h) => (
              <button key={h} type="button" className="v2-btn !h-8 disabled:opacity-40" disabled={!warned} aria-pressed={warned && leadHours === h} data-active={warned && leadHours === h} onClick={() => onLead(h)}>{h === 0 ? "As it arrives" : `${h} h`}</button>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-[12px]">
          <caption className="sr-only">What the {int(chosen.people)} people in flooded blocks do, with no warning and with the chosen warning.</caption>
          <thead className="text-white/50">
            <tr>
              <th scope="col" className="py-1 pr-3 font-normal">Of {int(chosen.people)} people whose homes flood</th>
              <th scope="col" className="py-1 pr-3 text-right font-normal">No warning</th>
              <th scope="col" className="py-1 pr-3 text-right font-normal">This warning</th>
              <th scope="col" className="py-1 text-right font-normal">Change</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map(([label, a, b, moreIsGood]) => {
              const d = Math.round(b) - Math.round(a);
              const good = d !== 0 && d > 0 === moreIsGood;
              return (
                <tr key={label} className="border-t border-white/5">
                  <th scope="row" className="py-1.5 pr-3 text-left font-normal text-white/80">{label}</th>
                  <td className="py-1.5 pr-3 text-right text-white/65">{int(a)}</td>
                  <td className="py-1.5 pr-3 text-right text-white">{int(b)}</td>
                  <td className={`py-1.5 text-right ${d === 0 ? "text-white/40" : good ? "text-emerald-300" : "text-white/65"}`}>{d === 0 ? "no change" : signed(d)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-white/75">
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={showOnMap} onChange={(e) => onShowOnMap(e.target.checked)} className="accent-teal-300" />
          Show the largest flooded blocks on the map
        </label>
        {now && (
          <span aria-live="polite">
            At the map&apos;s time step: <span className="text-white">{int(now.away)}</span> away, <span className="text-white">{int(now.homeInWater)}</span> at home in water, <span className="text-white">{int(now.upstairs)}</span> upstairs, <span className="text-white">{int(now.needsRescue)}</span> needing rescue.
          </span>
        )}
      </div>
      <p className="mt-2 text-[10.5px] leading-snug text-white/45">
        A planning exercise on a past flood: where people live comes from a gridded population estimate, when the water reaches them from the simulation, and how they respond from assumed rates. It is not a record of what people did.
      </p>
    </div>
  );
}
