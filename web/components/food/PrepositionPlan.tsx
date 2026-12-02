"use client";

// HELIOS Food: pre-positioning plan for every district in the chosen district's state.
// One row per district: tonnes, lead weeks, cost, people and households protected, and which
// figures are assumed. The CSV is built in the browser from the same rows (lib/food/prepositionPlan.ts).

import { useMemo, useState } from "react";
import type { FoodShock } from "@/lib/food/engine";
import { prepositionCsv, prepositionPlan } from "@/lib/food/prepositionPlan";
import type { FoodDistrict } from "@/lib/food/types";

const nf = (x: number) => (Number.isFinite(x) ? x.toLocaleString("en-IN", { maximumFractionDigits: 0 }) : "–");
function inr(x: number): string {
  if (!Number.isFinite(x)) return "–";
  if (Math.abs(x) >= 1e7) return `₹${(x / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 1 })} crore`;
  if (Math.abs(x) >= 1e5) return `₹${(x / 1e5).toLocaleString("en-IN", { maximumFractionDigits: 1 })} lakh`;
  return `₹${nf(x)}`;
}
const AssumedTag = () => <span className="ml-1 inline-block rounded-[3px] border border-amber-400/40 px-1 py-[1px] align-middle text-[9px] uppercase tracking-wide text-amber-300">assumed</span>;

export default function PrepositionPlan({ state, districts, shock, shareOfLimit, shareFromSlider, caseLabel }: {
  state: string;
  /** The state's districts, already set to the case being planned for. */
  districts: FoodDistrict[];
  shock: FoodShock;
  /** Share of each district's storage limit to fill, 0 to 1. */
  shareOfLimit: number;
  /** True when the share comes from the "Pre-position grain" slider; false when the slider is off and half is used. */
  shareFromSlider: boolean;
  caseLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState("");
  const plan = useMemo(() => prepositionPlan(districts, shock, shareOfLimit), [districts, shock, shareOfLimit]);
  const t = plan.totals;

  function download() {
    const name = `preposition-plan-${state.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.csv`;
    // The byte-order mark makes spreadsheet programs read the rupee sign and district names correctly.
    const blob = new Blob(["﻿", prepositionCsv(plan)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setSaved(`Saved ${name}: ${plan.rows.length} districts.`);
  }

  return (
    <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3" aria-labelledby="preposition-plan-title">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="preposition-plan-title" className="text-[12.5px] font-semibold">Pre-positioning plan: {state}<AssumedTag /></h2>
        <button type="button" onClick={download} disabled={plan.rows.length === 0} className="rounded-[4px] border border-emerald-400/50 bg-emerald-400/10 px-2.5 py-1 text-[12px] hover:bg-emerald-400/20 disabled:opacity-50">Download the plan (CSV)</button>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="preposition-plan-rows" className="rounded-[4px] border border-white/20 px-2.5 py-1 text-[12px] text-white/75 hover:text-white">{open ? "Hide the rows" : "Show the rows"}</button>
      </div>
      <p className="mt-1 text-[11.5px] leading-snug text-white/60">
        Grain moved into local stores before the lean months, for each of the {t.districts} districts in {state}. Case: {caseLabel}. Each district fills {Math.round(plan.shareOfLimit * 100)}% of its storage limit
        {shareFromSlider ? ", the level set on the “Pre-position grain” slider above." : ". The “Pre-position grain” slider above is off, so half the limit is used; move the slider to change it."}
      </p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {([
          ["Grain to pre-position", `${nf(t.tonnes)} t`, "a chosen share of an assumed storage limit"],
          ["Cost", inr(t.costInr), "placeholder unit cost, not a quoted price"],
          ["People protected", nf(t.peopleProtected), "modelled; household behaviour is assumed"],
          ["Households protected", nf(t.householdsProtected), plan.household.length === 1 ? `people ÷ ${plan.household[0].value} per household` : "people ÷ people per household"],
        ] as const).map(([label, value, sub]) => (
          <div key={label} className="rounded-[4px] border border-white/10 bg-white/[0.03] p-2.5">
            <div className="text-[10.5px] leading-snug text-white/55">{label}<AssumedTag /></div>
            <div className="mt-1 text-[19px] font-semibold leading-none">{value}</div>
            <div className="mt-1 text-[10.5px] leading-snug text-white/50">{sub}</div>
          </div>
        ))}
      </div>
      <div role="status" aria-live="polite" className="mt-1 text-[11px] text-emerald-200/90">{saved}</div>
      <div id="preposition-plan-rows" hidden={!open} className="mt-2 max-h-[360px] overflow-auto">
        <table className="w-full text-[11.5px]">
          <caption className="sr-only">Pre-positioning plan for {state}, one row per district. All figures are assumed or modelled on assumed values.</caption>
          <thead className="text-white/45">
            <tr>
              <th scope="col" className="text-left font-normal">District</th>
              <th scope="col" className="text-right font-normal">Tonnes</th>
              <th scope="col" className="text-right font-normal">Lead weeks</th>
              <th scope="col" className="text-right font-normal">Cost</th>
              <th scope="col" className="text-right font-normal">People protected</th>
              <th scope="col" className="text-right font-normal">Households protected</th>
            </tr>
          </thead>
          <tbody>
            {plan.rows.map((r) => (
              <tr key={r.lgd} className="border-t border-white/5 align-top">
                <th scope="row" className="py-1 text-left font-normal" title={r.note}>{r.district}</th>
                <td className="mono text-right">{nf(r.tonnes)}</td>
                <td className="mono text-right">{r.leadWeeks}</td>
                <td className="mono text-right">{inr(r.costInr)}</td>
                <td className="mono text-right">{nf(r.peopleProtected)}</td>
                <td className="mono text-right">{nf(r.householdsProtected)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[10.5px] leading-snug text-white/50">
        {plan.notes.map((n, i) => <li key={i}>{n}</li>)}
        <li>Each district is modelled on its own. The totals add the districts up and do not check whether the grain exists to fill every store at once.</li>
        <li>The CSV has the same rows, with a column that says which figures are assumed and a note for any district that could not be planned.</li>
      </ul>
    </section>
  );
}
