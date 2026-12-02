"use client";

// HELIOS Food: how good the forecast is, and when. One row per point in time, read from
// data/food/season_update.json through lib/food/leadTime.ts. Rows the file cannot support are
// left out and the notes say why.

import { useMemo } from "react";
import { LEAD_TIME_LEVEL, leadTimeTable } from "@/lib/food/leadTime";

const change = (x: number | null) => (x === null ? "first row" : x === 0 ? "no change" : `${Math.abs(x).toFixed(3)} ${x < 0 ? "smaller" : "larger"}`);

export default function LeadTimeTable() {
  const t = useMemo(() => leadTimeTable(), []);
  const level = Math.round(LEAD_TIME_LEVEL * 100);
  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3" aria-labelledby="lead-time-title">
      <h2 id="lead-time-title" className="text-[12.5px] font-semibold">
        How good is the forecast, and when
        <span className="ml-1 inline-block rounded-[3px] border border-emerald-400/40 px-1 py-[1px] align-middle text-[9px] uppercase tracking-wide text-emerald-300">measured</span>
      </h2>
      <p className="mt-1 text-[11.5px] leading-snug text-white/60">
        The average miss is how far the forecast was from the real harvest, in percentage points. Smaller is better. Each row adds one more month of satellite greenness (how green the district looks from space against its own earlier years).
      </p>
      {t.rows.length === 0 ? (
        <div role="status" className="mt-2 text-[12px] text-white/60">The file holds no measured rows, so no table is shown.</div>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-[11.5px]">
            <caption className="sr-only">Average miss of the forecast at each point in the season, the change against the row above, and the width of the forecast range</caption>
            <thead className="text-white/45">
              <tr>
                <th scope="col" className="text-left font-normal">Point in time</th>
                <th scope="col" className="text-right font-normal">Average miss (points)</th>
                <th scope="col" className="text-right font-normal">Change against the row above</th>
                <th scope="col" className="text-right font-normal">Width of the {level}% range (points)</th>
                <th scope="col" className="pl-2 text-left font-normal">Did the update help?</th>
              </tr>
            </thead>
            <tbody>
              {t.rows.map((r) => (
                <tr key={r.id} className="border-t border-white/5 align-top">
                  <th scope="row" className="py-1 pr-2 text-left font-normal text-white/85">{r.when}</th>
                  <td className="mono text-right">{r.maePp.toFixed(3)}</td>
                  <td className="mono text-right">{change(r.changePp)}</td>
                  <td className="mono text-right">{r.rangeWidthPp === null ? "not stored" : r.rangeWidthPp.toFixed(2)}</td>
                  <td className="pl-2 text-white/70">{r.verdictText}{r.yearsBetter !== null && r.years !== null && ` Closer in ${r.yearsBetter} of ${r.years} years.`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-[12px] leading-relaxed text-white/80">{t.summary}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[10.5px] leading-snug text-white/50">
        {t.errorN !== null && t.errorYears && <li>Average miss: {t.errorN.toLocaleString("en-IN")} district forecasts from {t.errorYears[0]} to {t.errorYears[1]}, years that played no part in choosing the correction.</li>}
        {t.rangeN !== null && t.rangeYears && <li>Range width: {t.rangeN.toLocaleString("en-IN")} forecasts from {t.rangeYears[0]} to {t.rangeYears[1]}. The {level}% range is the one meant to hold {level} outcomes in 100.</li>}
        {t.notes.map((n, i) => <li key={i}>{n}</li>)}
      </ul>
    </section>
  );
}
