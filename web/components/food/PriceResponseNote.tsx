"use client";

// HELIOS Food: the assumed grain price response beside the measured one.
// The engine turns a yield loss into a price rise with an assumed constant. This note shows what
// retail rice and wheat prices actually did when state harvests fell, with its interval, and what
// that does and does not cover. Every figure carries a label: measured, modelled or assumed.

import type { Basis } from "@/lib/food/types";
import {
  PRICE_RESPONSE,
  assumedStatement,
  findingStatement,
  nationwideStatement,
  outOfTimeStatement,
  priceRise,
  recentPrices,
  recentZonePrices,
  yearOnYearPct,
  type RecentPrice,
} from "@/lib/food/priceResponse";

function Tag({ basis }: { basis: Basis }) {
  const c = basis === "measured" ? "border-emerald-400/40 text-emerald-300" : basis === "modelled" ? "border-sky-400/40 text-sky-300" : "border-amber-400/40 text-amber-300";
  return <span className={`ml-1 inline-block rounded-[3px] border px-1 py-[1px] align-middle text-[9px] uppercase tracking-wide ${c}`}>{basis}</span>;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function monthWords(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return MONTHS[m - 1] ? `${MONTHS[m - 1]} ${y}` : ym;
}
const pct = (x: number, d = 1) => `${x > 0 ? "+" : ""}${x.toFixed(d)}%`;

function priceWords(name: string, p: RecentPrice | null): string | null {
  if (!p) return null;
  const yoy = yearOnYearPct(p);
  return `${name} ₹${p.inrPerKg.toFixed(1)} a kg in ${monthWords(p.month)}${yoy == null ? "" : ` (${pct(yoy)} on a year earlier)`}`;
}

export interface PriceResponseNoteProps {
  /** State of the district on screen. Decides whether the measured figure applies and which prices are shown. */
  state?: string | null;
  /** District name, for the sentence about this place. */
  districtName?: string;
  /** Yield change (%) versus trend for the case on screen (the likely case). Null when there is none. */
  yieldChangePct?: number | null;
  /** Show the latest retail prices for the state. Defaults to true. */
  showRecentPrices?: boolean;
}

export default function PriceResponseNote({ state, districtName, yieldChangePct, showRecentPrices = true }: PriceResponseNoteProps) {
  const A = PRICE_RESPONSE;
  const m = A.measured, a = A.assumed;
  const finding = findingStatement(), assumed = assumedStatement(), oot = outOfTimeStatement(), nation = nationwideStatement();
  const here = typeof yieldChangePct === "number" ? priceRise(yieldChangePct, state) : null;
  const place = districtName ?? state ?? "this district";

  // One axis from zero to a little past the larger of the two figures; the measured interval is drawn as a band.
  const axisHi = Math.max(a.passThrough, m.interval[1], m.passThrough) * 1.15 || 1;
  const axisLo = Math.min(0, m.interval[0]);
  const x = (v: number) => 30 + ((v - axisLo) / (axisHi - axisLo)) * 380;
  const chart = `Bar comparing the two figures, in percent price rise per 1% of harvest lost. Assumed: ${a.passThrough}. Measured: ${m.passThrough.toFixed(2)}, range ${m.interval[0].toFixed(2)} to ${m.interval[1].toFixed(2)}.`;

  const recent = showRecentPrices ? recentPrices(state) : null;
  const zones = showRecentPrices ? recentZonePrices() : [];
  const recentLine = recent && recent.level ? [priceWords("rice", recent.rice), priceWords("wheat", recent.wheat)].filter(Boolean).join("; ") : "";
  const zoneMonth = zones.map((z) => z.rice?.month ?? z.wheat?.month).filter(Boolean).sort().pop();

  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3" aria-label="Grain price response: assumed and measured">
      <h2 className="text-[12.5px] font-semibold">Does a poor harvest raise the grain price here? <Tag basis="measured" /></h2>

      <svg viewBox="0 0 440 50" className="mt-2 block w-full" role="img" aria-label={chart}>
        <line x1={x(axisLo)} x2={x(axisHi)} y1="20" y2="20" stroke="#ffffff25" />
        <line x1={x(0)} x2={x(0)} y1="8" y2="32" stroke="#ffffff50" strokeDasharray="3 3" />
        <text x={x(0)} y="46" textAnchor="middle" fontSize="8" fill="#ffffff80">0</text>
        <rect x={x(m.interval[0])} y="14" width={Math.max(2, x(m.interval[1]) - x(m.interval[0]))} height="12" fill="#6ee7b7" opacity="0.4" />
        <rect x={x(m.passThrough) - 1} y="11" width="2" height="18" fill="#6ee7b7" />
        <text x={x(m.passThrough) + 6} y="9" textAnchor="start" fontSize="8" fill="#6ee7b7">measured {m.passThrough.toFixed(2)}</text>
        <rect x={x(a.passThrough) - 1} y="11" width="2" height="18" fill="#fcd34d" />
        <text x={x(a.passThrough)} y="9" textAnchor="middle" fontSize="8" fill="#fcd34d">assumed {a.passThrough}</text>
        <text x={x(axisHi)} y="46" textAnchor="end" fontSize="8" fill="#ffffff80">% price rise per 1% of harvest lost</text>
      </svg>

      <ul className="mt-2 space-y-1 text-[11.5px] leading-relaxed text-white/75">
        <li className="text-[12.5px] text-white/85">{finding.text}<Tag basis={finding.basis} /></li>
        <li>{assumed.text}<Tag basis={assumed.basis} /></li>
        {oot && <li>{oot.text}<Tag basis={oot.basis} /></li>}
        {nation && <li>{nation.text}<Tag basis={nation.basis} /></li>}
        {here && here.ok && typeof yieldChangePct === "number" && yieldChangePct < 0 && (
          <li>
            {here.basis === "measured"
              ? `For ${place}, a harvest ${(-yieldChangePct).toFixed(1)}% below trend: the measured figure gives a price rise of ${here.priceRisePct.toFixed(1)}% (range ${here.lowPct!.toFixed(1)}% to ${here.highPct!.toFixed(1)}%); the assumed figure gives ${(a.passThrough * -yieldChangePct).toFixed(1)}%.`
              : `For ${place}, a harvest ${(-yieldChangePct).toFixed(1)}% below trend: ${here.fallback === "state_not_in_sample" ? "this state is not in the price sample" : "a loss this large lies outside what the price sample saw"}, so only the assumed figure is available: ${here.priceRisePct.toFixed(1)}%.`}
            <Tag basis={here.basis} />
          </li>
        )}
        <li>
          Why it may be flat: rice and wheat are bought, stocked and rationed by government and move freely between states. Limits: these are retail prices in cities, not wholesale yard prices; yield is all foodgrains, prices are rice and wheat.
          <Tag basis="assumed" />
        </li>
      </ul>

      {showRecentPrices && (recentLine || zoneMonth) && (
        <div className="mt-2 border-t border-white/10 pt-2 text-[11.5px] leading-relaxed text-white/75">
          {recentLine && <p>Latest retail prices reported for {recent!.place}: {recentLine}.<Tag basis="measured" /></p>}
          {zoneMonth && (
            <p className="mt-1">
              Zone averages, {monthWords(zoneMonth)}:{" "}
              {zones.map((z) => `${z.place?.replace(" Zone", "")} rice ₹${z.rice ? z.rice.inrPerKg.toFixed(1) : "n/a"}, wheat ₹${z.wheat ? z.wheat.inrPerKg.toFixed(1) : "n/a"}`).join("; ")}.
              <Tag basis="measured" />
            </p>
          )}
        </div>
      )}

      <div className="mt-1 text-[10.5px] text-white/45">
        Measured {A.builtAt} on {m.n.toLocaleString("en-IN")} state-cereal-years. Prices: {A.sources[0]?.origin} ({A.sources[0]?.licence}).
      </div>
    </section>
  );
}
