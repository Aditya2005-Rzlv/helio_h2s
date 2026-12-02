"use client";

// HELIOS Food: where the forecast was wrong, for one past year.
// Counts, the ten largest misses by name and the states where misses bunch. The map beside it is
// coloured by the same miss (FoodExplorer). Every figure comes from data/food/backtest.json.

import { LARGEST_MISSES, MIN_STATE_DISTRICTS, MISS_SCALE_PP, missColour, missWords, type YearMisses } from "@/lib/food/errorMap";
import type { Basis } from "@/lib/food/types";

const pct = (x: number, d = 1) => `${x > 0 ? "+" : ""}${x.toFixed(d)}%`;
const pts = (x: number) => `${x > 0 ? "+" : ""}${x.toFixed(1)}`;
const share = (x: number) => `${Math.round(x * 100)}%`;

function Tag({ basis }: { basis: Basis }) {
  const c = basis === "measured" ? "border-emerald-400/40 text-emerald-300" : basis === "modelled" ? "border-sky-400/40 text-sky-300" : "border-amber-400/40 text-amber-300";
  return <span className={`ml-1 inline-block rounded-[3px] border px-1 py-[1px] align-middle text-[9px] uppercase tracking-wide ${c}`}>{basis}</span>;
}

/** The legend for the miss colours. Used under the map. */
export function MissLegend() {
  return (
    <span>
      <span aria-hidden="true" style={{ color: missColour(-MISS_SCALE_PP) }}>■</span> forecast {MISS_SCALE_PP} points too low
      <span aria-hidden="true" className="ml-2" style={{ color: missColour(0) }}>■</span> no miss
      <span aria-hidden="true" className="ml-2" style={{ color: missColour(MISS_SCALE_PP) }}>■</span> {MISS_SCALE_PP} points too high
      <span className="ml-2">○ white ring: outcome outside the forecast range</span>
    </span>
  );
}

export default function ErrorMapPanel({ misses, targetShare, onPick, onShowMap, mapShowsMiss }: {
  misses: YearMisses;
  /** Share of outcomes the range is meant to hold (model card), for example 0.8. */
  targetShare: number | null;
  onPick: (lgd: number) => void;
  onShowMap: () => void;
  mapShowsMiss: boolean;
}) {
  const m = misses;
  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3" aria-labelledby="error-map-title">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="error-map-title" className="text-[12.5px] font-semibold">Where we were wrong, {m.year}</h2>
        {m.hasForecast && !mapShowsMiss && <button type="button" onClick={onShowMap} className="rounded-[4px] border border-white/20 px-2 py-0.5 text-[11.5px] text-white/75 hover:text-white">Show the miss on the map</button>}
      </div>
      <p className="mt-1 text-[11.5px] leading-snug text-white/60">
        The miss is the forecast minus what happened, in percentage points. A plus sign means the forecast was too high: the harvest came in worse than we said. A minus sign means the forecast was too low.
      </p>

      {!m.hasForecast ? (
        <div role="status" className="mt-2 rounded-[4px] border border-amber-400/30 bg-amber-400/5 p-2.5 text-[12px] leading-snug text-amber-100/90">
          There was no forecast for {m.year}, so there is no miss to show. The model needs at least five earlier years to learn from.
        </div>
      ) : (
        <>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <div className="rounded-[4px] border border-white/10 bg-white/[0.03] p-2.5">
              <div className="text-[10.5px] leading-snug text-white/55">Districts outside the forecast range<Tag basis="measured" /></div>
              <div className="mt-1 text-[19px] font-semibold leading-none">{m.outside} of {m.scored}</div>
              <div className="mt-1 text-[10.5px] leading-snug text-white/50">
                {share(m.outsideShare ?? 0)} of districts.{targetShare !== null && ` The range is meant to hold ${share(targetShare)} of outcomes, so about ${share(1 - targetShare)} outside is expected.`}
              </div>
            </div>
            <div className="rounded-[4px] border border-white/10 bg-white/[0.03] p-2.5">
              <div className="text-[10.5px] leading-snug text-white/55">Which way they fell<Tag basis="measured" /></div>
              <div className="mt-1 text-[19px] font-semibold leading-none">{m.below} below, {m.above} above</div>
              <div className="mt-1 text-[10.5px] leading-snug text-white/50">Below the range: the harvest was worse than the lowest we said. Above: better than the highest.</div>
            </div>
            <div className="rounded-[4px] border border-white/10 bg-white/[0.03] p-2.5">
              <div className="text-[10.5px] leading-snug text-white/55">Average miss, ignoring direction<Tag basis="measured" /></div>
              <div className="mt-1 text-[19px] font-semibold leading-none">{(m.meanAbsMissPp ?? 0).toFixed(1)} points</div>
              <div className="mt-1 text-[10.5px] leading-snug text-white/50">
                Keeping direction, the forecast was {Math.abs(m.meanMissPp ?? 0).toFixed(1)} points {(m.meanMissPp ?? 0) > 0 ? "too high" : (m.meanMissPp ?? 0) < 0 ? "too low" : "off"} on average.
              </div>
            </div>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-[11.5px]">
              <caption className="pb-1 text-left text-[11.5px] font-semibold text-white/80">The {Math.min(LARGEST_MISSES, m.largest.length)} largest misses in {m.year}</caption>
              <thead className="text-white/45">
                <tr>
                  <th scope="col" className="text-left font-normal">District</th>
                  <th scope="col" className="text-right font-normal">Forecast</th>
                  <th scope="col" className="text-right font-normal">Forecast range</th>
                  <th scope="col" className="text-right font-normal">What happened</th>
                  <th scope="col" className="text-right font-normal">Miss (points)</th>
                  <th scope="col" className="text-left font-normal pl-2">Outcome against the range</th>
                </tr>
              </thead>
              <tbody>
                {m.largest.map((r) => (
                  <tr key={r.lgd} className="border-t border-white/5 align-top">
                    <th scope="row" className="py-1 text-left font-normal">
                      <button type="button" onClick={() => onPick(r.lgd)} className="text-left hover:underline" title={missWords(r)}>{r.name}</button> <span className="text-white/40">{r.state}</span>
                    </th>
                    <td className="mono text-right">{pct(r.pred)}</td>
                    <td className="mono text-right">{pct(r.lo)} to {pct(r.hi)}</td>
                    <td className="mono text-right">{pct(r.actual)}</td>
                    <td className="mono text-right"><span aria-hidden="true" style={{ color: missColour(r.missPp) }}>■ </span>{pts(r.missPp)}</td>
                    <td className="pl-2 text-white/70">{r.side === "inside" ? "inside" : r.side === "below" ? "below the range" : "above the range"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-3">
            <table className="w-full text-[11.5px]">
              <caption className="pb-1 text-left text-[11.5px] font-semibold text-white/80">Do the misses bunch by state? The five states with the largest share of districts outside the range</caption>
              <thead className="text-white/45">
                <tr>
                  <th scope="col" className="text-left font-normal">State</th>
                  <th scope="col" className="text-right font-normal">Districts outside the range</th>
                  <th scope="col" className="text-right font-normal">Districts scored</th>
                  <th scope="col" className="text-right font-normal">Share outside</th>
                </tr>
              </thead>
              <tbody>
                {m.topStates.map((s) => (
                  <tr key={s.state} className="border-t border-white/5">
                    <th scope="row" className="py-1 text-left font-normal">{s.state}</th>
                    <td className="mono text-right">{s.outside}</td>
                    <td className="mono text-right">{s.scored}</td>
                    <td className="mono text-right">{share(s.share)}</td>
                  </tr>
                ))}
                {m.topStates.length === 0 && <tr><td colSpan={4} className="py-1 text-white/55">No state had enough scored districts to rank.</td></tr>}
              </tbody>
            </table>
            <p className="mt-2 text-[12px] leading-relaxed text-white/80">{m.clusterText}</p>
            <p className="mt-1 text-[10.5px] leading-snug text-white/45">
              Only states with {MIN_STATE_DISTRICTS} or more scored districts are ranked, so one district cannot top the list. Bunching matters: when a whole state is missed together, the cause is likely shared weather or a shared data problem, not chance.
              {m.notScored > 0 && ` ${m.notScored} district rows had no forecast this year and are not counted.`}
            </p>
          </div>
        </>
      )}
    </section>
  );
}
