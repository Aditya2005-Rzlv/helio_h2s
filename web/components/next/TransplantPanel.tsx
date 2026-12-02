"use client";

// Transplant this plan: score the same plan in an India city's urban sandbox and set the two
// results side by side. The mapping, the rows and the list of differences are all assembled by
// code in lib/next/transplant.ts. The India figures come from the existing India urban API.

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, Check, ExternalLink, Loader2, Minimize2, X } from "lucide-react";
import type { ScenarioResult, WorldModifier } from "@/lib/compass/world/types";
import { INDIA_CITIES } from "@/lib/india/cities";
import { simulateUrban, type UrbanInputs, type UrbanResult } from "@/lib/india/urban";
import {
  INDIA_MAX_YEAR, INDIA_ONLY_TYPES, compare, mapToIndia, sizeText, summariseSingapore,
  type Basis, type CompareSide, type IndiaMapping, type MappingOutcome,
} from "@/lib/next/transplant";

export interface TransplantPanelProps {
  modifiers: WorldModifier[];
  result: ScenarioResult | null;
  areaName: string;
  /** Formats a US dollar amount in the planner's chosen currency. */
  money?: (usd: number) => string;
}

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-300";

const OUTCOME: Record<MappingOutcome, { word: string; tone: string; Icon: typeof Check }> = {
  carried: { word: "Carried over", tone: "text-signal-300", Icon: Check },
  scaled: { word: "Scaled down", tone: "text-warn-300", Icon: Minimize2 },
  not_carried: { word: "Cannot be carried over", tone: "text-red-300", Icon: X },
};

const defaultMoney = (usd: number) => `US$${Math.round(usd).toLocaleString("en-US")}`;
const number = (n: number) => (Math.abs(n) >= 100 ? Math.round(n).toLocaleString("en-IN") : (Math.round(n * 10) / 10).toLocaleString("en-IN"));

function BasisChip({ basis }: { basis: Basis }) {
  return <span className="mono rounded-[3px] border border-line px-1 py-[1px] text-[9.5px] uppercase tracking-wider text-white/60">{basis}</span>;
}

function Side({ side, money }: { side: CompareSide; money: (usd: number) => string }) {
  const value =
    side.unit === "US$" ? money(side.value)
    : side.unit === "US$ per m²" ? `${money(side.value)} per m²`
    : side.unit.startsWith("₹") ? `₹${number(side.value)}${side.unit.slice(1)}`
    : `${number(side.value)} ${side.unit}`;
  return (
    <div className="min-w-0">
      <div className="mono text-[13px] text-white">{value}</div>
      <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10.5px] leading-snug text-white/55">
        <BasisChip basis={side.basis} />
        <span>{side.note}</span>
      </div>
    </div>
  );
}

interface Scored {
  citySlug: string;
  mapping: IndiaMapping;
  inputs: UrbanInputs;
  result: UrbanResult;
  explanation: string | null;
  /** Set when the API could not add its written explanation and the score was computed here. */
  localNote: string | null;
}

export default function TransplantPanel({ modifiers, result, areaName, money = defaultMoney }: TransplantPanelProps) {
  const [slug, setSlug] = useState(INDIA_CITIES[0].slug);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [scored, setScored] = useState<Scored | null>(null);
  const request = useRef<AbortController | null>(null);

  const city = INDIA_CITIES.find((c) => c.slug === slug) ?? INDIA_CITIES[0];
  const year = result ? Math.max(0, Math.min(INDIA_MAX_YEAR, result.endYear - result.startYear)) : undefined;
  const mapping = useMemo(() => mapToIndia(modifiers, city, { year }), [modifiers, city, year]);

  // A result belongs to one plan and one city; drop it when either changes.
  useEffect(() => {
    request.current?.abort();
    setScored(null);
    setError("");
    setBusy(false);
  }, [modifiers, slug]);
  useEffect(() => () => request.current?.abort(), []);

  const comparison = useMemo(() => {
    if (!scored) return null;
    const sg = summariseSingapore(modifiers, result, scored.mapping, areaName);
    return compare(sg, { cityName: scored.mapping.city.name, inputs: scored.inputs, result: scored.result });
  }, [scored, modifiers, result, areaName]);

  async function carryOver() {
    if (!mapping.body || busy) return;
    request.current?.abort();
    const ctrl = new AbortController();
    request.current = ctrl;
    setBusy(true);
    setError("");
    const body = mapping.body;
    try {
      const r = await fetch(`/api/india/${city.slug}/urban`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const data = await r.json().catch(() => null);
      if (ctrl.signal.aborted) return;
      if (r.ok && data?.result) {
        setScored({ citySlug: city.slug, mapping, inputs: data.inputs ?? body.inputs, result: data.result, explanation: typeof data.explanation === "string" ? data.explanation : null, localNote: null });
      } else if (r.status === 503) {
        // The API scores the scenario and then asks a model to explain it. When only the
        // explanation is unavailable, the score is the same formula the sandbox page runs here.
        const local = simulateUrban(mapping.site!.areaM2, body.inputs, body.year);
        setScored({ citySlug: city.slug, mapping, inputs: body.inputs, result: local, explanation: null, localNote: "The written explanation is unavailable right now. The figures below were calculated in this browser with the same sandbox formula." });
      } else {
        setError(typeof data?.error === "string" ? data.error : "The India sandbox could not score this plan.");
      }
    } catch (e) {
      if (!ctrl.signal.aborted) setError("Could not reach the India sandbox. Check your connection and try again.");
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  const carriedCount = mapping.rows.filter((r) => r.outcome !== "not_carried").length;

  return (
    <section className="space-y-3 text-[12px] leading-snug text-white/80" aria-label="Transplant this plan">
      <div>
        <h3 className="text-[13px] font-semibold text-white">Transplant this plan</h3>
        <p className="mt-0.5 text-white/60">See how the changes drawn for {areaName} would score in an India city.</p>
      </div>

      {modifiers.length === 0 ? (
        <p className="rounded-[4px] border border-line px-2.5 py-2 text-white/60">Add at least one change to the plan first.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-[140px] flex-1">
              <span className="v2-label mb-1 block">India city</span>
              <select
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                className={`h-[34px] w-full rounded-[4px] border border-line bg-ink-2 px-2 text-[12.5px] text-white ${FOCUS}`}
              >
                {INDIA_CITIES.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
              </select>
            </label>
            <button type="button" onClick={carryOver} disabled={!mapping.body || busy} className={`v2-btn-primary ${FOCUS}`}>
              {busy ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <ArrowRight size={13} aria-hidden="true" />}
              {busy ? "Scoring" : "Carry this plan over"}
            </button>
          </div>

          <div>
            <div className="v2-label mb-1.5">What carries over ({carriedCount} of {mapping.rows.length})</div>
            <ul className="space-y-1.5">
              {mapping.rows.map((row) => {
                const o = OUTCOME[row.outcome];
                return (
                  <li key={row.id} className="rounded-[4px] border border-line bg-white/[0.02] px-2.5 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-white">{row.label}</div>
                        <div className="text-[11px] text-white/50">{row.kindLabel} · {sizeText(row.size)}</div>
                      </div>
                      <span className={`inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold ${o.tone}`}>
                        <o.Icon size={12} aria-hidden="true" />
                        {o.word}
                      </span>
                    </div>
                    <p className="mt-1 text-[11.5px] text-white/70">{row.text}</p>
                  </li>
                );
              })}
            </ul>
            {mapping.notes.map((n, i) => <p key={i} className="mt-1.5 text-[11px] text-white/55">{n}</p>)}
            <p className="mt-1.5 text-[11px] text-white/45">The India sandbox also has {INDIA_ONLY_TYPES.join(", ").toLowerCase()}. Nothing in the Singapore tool maps to them, so they stay at zero.</p>
          </div>

          <div aria-live="polite">
            {error && (
              <p className="flex items-start gap-1.5 rounded-[4px] border border-red-400/40 px-2.5 py-2 text-red-200">
                <AlertTriangle size={13} className="mt-[1px] shrink-0" aria-hidden="true" />
                {error}
              </p>
            )}
            {scored && comparison && (
              <div className="space-y-3">
                {scored.localNote && <p className="rounded-[4px] border border-line px-2.5 py-2 text-[11.5px] text-white/65">{scored.localNote}</p>}

                <div>
                  <div className="v2-label mb-1.5">Side by side</div>
                  {comparison.rows.length === 0 ? (
                    <p className="rounded-[4px] border border-line px-2.5 py-2 text-white/60">The two tools have no measure in common for this plan.</p>
                  ) : (
                    <table className="w-full border-collapse text-left">
                      <thead>
                        <tr className="text-[10.5px] uppercase tracking-wider text-white/45">
                          <th scope="col" className="py-1 pr-2 font-normal">Measure</th>
                          <th scope="col" className="py-1 pr-2 font-normal">{areaName}</th>
                          <th scope="col" className="py-1 font-normal">{scored.mapping.city.name}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {comparison.rows.map((row) => (
                          <tr key={row.id} className="border-t border-line align-top">
                            <th scope="row" className="py-1.5 pr-2 font-normal text-white/75">{row.measure}</th>
                            <td className="py-1.5 pr-2"><Side side={row.singapore} money={money} /></td>
                            <td className="py-1.5"><Side side={row.india} money={money} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <p className="mt-1.5 text-[11px] text-white/50">Amounts stay in each tool's own currency. No exchange rate is applied.</p>
                </div>

                {comparison.differences.length > 0 && (
                  <div>
                    <div className="v2-label mb-1.5">Why the results differ</div>
                    <ul className="space-y-1.5">
                      {comparison.differences.map((d) => (
                        <li key={d.topic} className="rounded-[4px] border border-line px-2.5 py-2">
                          <div className="text-white">{d.topic}</div>
                          <div className="mt-0.5 text-[11.5px] text-white/70"><span className="text-white/45">{areaName}: </span>{d.singapore}</div>
                          <div className="text-[11.5px] text-white/70"><span className="text-white/45">{scored.mapping.city.name}: </span>{d.india}</div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {comparison.notCompared.length > 0 && (
                  <div>
                    <div className="v2-label mb-1.5">Not compared</div>
                    <ul className="space-y-1 text-[11.5px] text-white/65">
                      {comparison.notCompared.map((n) => <li key={n.measure}><span className="text-white/85">{n.measure}.</span> {n.reason}</li>)}
                    </ul>
                  </div>
                )}

                {scored.explanation && (
                  <div>
                    <div className="v2-label mb-1.5">The India sandbox's own explanation (written by a model)</div>
                    <p className="whitespace-pre-line rounded-[4px] border border-line px-2.5 py-2 text-[11.5px] text-white/70">{scored.explanation}</p>
                  </div>
                )}
              </div>
            )}
          </div>

          <p className="flex items-start gap-1.5 rounded-[4px] border border-warn-300/40 px-2.5 py-2 text-[11.5px] text-white/75">
            <AlertTriangle size={13} className="mt-[1px] shrink-0 text-warn-300" aria-hidden="true" />
            <span>The two sides use different engines and different data. The Singapore side models travel on measured routes. The India side is a screening estimate from area shares and default assumptions. Read the rows as a guide to direction and scale, not as a like-for-like forecast.</span>
          </p>

          <Link href={`/india/${city.slug}/sandbox`} className={`v2-btn ${FOCUS}`}>
            <ExternalLink size={12} aria-hidden="true" />
            Open the {city.name} sandbox
          </Link>
        </>
      )}
    </section>
  );
}
