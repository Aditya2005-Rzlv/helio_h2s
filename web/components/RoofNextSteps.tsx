"use client";

import { useEffect, useMemo, useState } from "react";
import { BadgeCheck, ExternalLink, Loader2 } from "lucide-react";
import type { SolarData } from "@/types";
import { roofMoney, TH_BUYBACK, TH_INCENTIVES, TH_TAX_BANDS, TH_TAX_DEDUCTION } from "@/lib/next/roof";
import finance from "@/data/assumptions/finance.json";

// What a Thai home-owner does after the roof is sized: pick a checked installer, see what the
// state gives back, and reserve the installer's survey with a PayPal hold.

interface Installer {
  name: string;
  website: string;
  offers: string;
  limitations: string;
  reputation: string;
  verification: string;
  rating: number;
}

interface Order {
  id: string;
  installer: string;
  state: "unfunded" | "held" | "released";
  mode: "sandbox" | "simulated";
  depositCents: number;
  fundingError: string | null;
  paypal: { authorizationId?: string; authorizationStatus?: string; holdExpires?: string };
  events: { at: string; text: string }[];
}

const THB_PER_USD: number = (finance as any).currencies.THB.per_usd;
const baht = (v: number) => `฿${Math.round(v).toLocaleString("en-US")}`;
const years = (v: number | null) => (v === null ? "n/a" : `${v.toFixed(1)} years`);
const KEY = "helios.roofOrder";

async function post(body: unknown): Promise<any> {
  const r = await fetch("/api/next/pay/roof", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "The request failed.");
  return j;
}

export default function RoofNextSteps({ solar }: { solar: SolarData }) {
  const [installers, setInstallers] = useState<Installer[]>([]);
  const [mode, setMode] = useState<string>("");
  const [depositCents, setDepositCents] = useState(0);
  const [chosen, setChosen] = useState("");
  const [taxBand, setTaxBand] = useState(0.2);
  const [soldShare, setSoldShare] = useState(0.3);
  const [order, setOrder] = useState<Order | null>(null);
  const [ownerKey, setOwnerKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/next/pay/roof")
      .then((r) => r.json())
      .then((j) => {
        setInstallers(j.installers ?? []);
        setMode(j.mode ?? "");
        setDepositCents(j.depositCents ?? 0);
        setChosen((c) => c || j.installers?.[0]?.name || "");
      })
      .catch(() => setError("The installer list could not be loaded."));
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(KEY) || "null");
      if (saved?.id && saved?.key) {
        post({ action: "get", id: saved.id, key: saved.key })
          .then((j) => {
            setOrder(j.order);
            setOwnerKey(saved.key);
          })
          .catch(() => window.sessionStorage.removeItem(KEY));
      }
    } catch {
      // no saved reservation
    }
  }, []);

  const money = useMemo(
    () => roofMoney({ kwp: solar.kwp, yearlyKwh: solar.yearly_kwh, installCostUsd: solar.install_cost_usd, yearlySavingsUsd: solar.yearly_savings_usd, thbPerUsd: THB_PER_USD, taxBand, soldShare }),
    [solar, taxBand, soldShare],
  );

  async function act(body: Record<string, unknown>, keep = true) {
    setBusy(true);
    setError("");
    try {
      const j = await post(body);
      setOrder(j.order);
      if (j.ownerKey) {
        setOwnerKey(j.ownerKey);
        try {
          window.sessionStorage.setItem(KEY, JSON.stringify({ id: j.order.id, key: j.ownerKey }));
        } catch {
          // the reservation still shows for this visit
        }
      }
      if (!keep) window.sessionStorage.removeItem(KEY);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The request failed.");
    } finally {
      setBusy(false);
    }
  }

  const deposit = `US$${(depositCents / 100).toFixed(2)}`;
  const active = order && order.state !== "released" ? order : null;

  return (
    <section aria-label="Next steps for this roof" className="mt-3 rounded-2xl glass-strong p-4 text-[12.5px] text-white/85 space-y-4">
      <div>
        <h3 className="text-[13px] font-semibold text-white">What the state gives back</h3>
        {!money.taxEligible && (
          <p className="mt-1.5 rounded-lg bg-amber-300/10 border border-amber-300/30 p-2 text-amber-100">
            Both measures are for homes with a system of {TH_TAX_DEDUCTION.maxKwp} kW or less. This roof is sized at {solar.kwp.toLocaleString("en-US", { maximumFractionDigits: 1 })} kW, so neither applies to it. Search a house to see them worked out.
          </p>
        )}
        <ul className="mt-2 space-y-3">
          {TH_INCENTIVES.map((inc) => (
            <li key={inc.id} className="rounded-xl bg-white/5 p-3">
              <div className="font-medium text-white">{inc.name}</div>
              <p className="mt-1 text-white/75">{inc.what}</p>
              <ul className="mt-1.5 list-disc pl-4 text-white/60 text-[11.5px]">
                {inc.conditions.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <a href={inc.source.url} target="_blank" rel="noopener noreferrer" className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-amber-300 underline">
                Source: {inc.source.title} <ExternalLink className="w-3 h-3" aria-hidden />
              </a>
              {inc.id === "tax" && (
                <div className="mt-2 border-t border-white/10 pt-2">
                  {money.taxEligible ? (
                    <>
                      <label className="flex items-center justify-between gap-2">
                        <span>Your top income tax band</span>
                        <select value={taxBand} onChange={(e) => setTaxBand(Number(e.target.value))} className="rounded bg-black/40 px-2 py-1 text-white">
                          {TH_TAX_BANDS.map((b) => (
                            <option key={b} value={b}>{Math.round(b * 100)}%</option>
                          ))}
                        </select>
                      </label>
                      <p className="mt-1.5">
                        {baht(money.deductionThb)} comes off your taxable income, so you pay <strong className="text-white">{baht(money.taxSavedThb)}</strong> less tax. The roof costs {baht(money.costAfterTaxThb)} instead of {baht(money.installThb)}, and pays for itself in <strong className="text-white">{years(money.paybackAfterTaxYears)}</strong> instead of {years(money.paybackYears)}.
                      </p>
                    </>
                  ) : (
                    <p>Does not apply to this roof.</p>
                  )}
                </div>
              )}
              {inc.id === "buyback" && money.taxEligible && (
                <div className="mt-2 border-t border-white/10 pt-2">
                  <label className="flex items-center justify-between gap-2">
                    <span>Share of your power you would sell</span>
                    <select value={soldShare} onChange={(e) => setSoldShare(Number(e.target.value))} className="rounded bg-black/40 px-2 py-1 text-white">
                      {[0.1, 0.2, 0.3, 0.4, 0.5].map((s) => (
                        <option key={s} value={s}>{Math.round(s * 100)}%</option>
                      ))}
                    </select>
                  </label>
                  <p className="mt-1.5">
                    About {Math.round(money.soldKwh).toLocaleString("en-US")} units a year sold at ฿{TH_BUYBACK.thbPerKwh.toFixed(2)} is <strong className="text-white">{baht(money.buybackThbPerYear)} a year</strong> for {TH_BUYBACK.years} years.
                    {solar.kwp > TH_BUYBACK.maxKwPerMeter ? ` Only the first ${TH_BUYBACK.maxKwPerMeter} kW of this roof can be sold.` : ""}
                  </p>
                  <p className="mt-1 text-[11px] text-white/50">The share you sell is your estimate; it depends on how much power you use in the daytime. This income is shown on its own and is not added to the savings figure above, which already values every unit at your electricity price.</p>
                </div>
              )}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[11px] text-white/50">Converted at {THB_PER_USD} baht to the US dollar. This is not tax advice; the Revenue Department's rules decide what you can claim.</p>
      </div>

      <div>
        <h3 className="text-[13px] font-semibold text-white">Installers we checked in Bangkok</h3>
        <div role="radiogroup" aria-label="Installer" className="mt-2 space-y-2">
          {installers.map((v) => (
            <label key={v.name} className={`block rounded-xl p-3 cursor-pointer border ${chosen === v.name ? "border-amber-300/70 bg-amber-300/10" : "border-white/10 bg-white/5"}`}>
              <div className="flex items-center gap-2">
                <input type="radio" name="roof-installer" value={v.name} checked={chosen === v.name} onChange={() => setChosen(v.name)} disabled={!!active} />
                <span className="font-medium text-white">{v.name}</span>
                {v.verification === "verified" && (
                  <span className="inline-flex items-center gap-1 text-[10.5px] text-emerald-300"><BadgeCheck className="w-3.5 h-3.5" aria-hidden /> checked</span>
                )}
                <a href={`https://${v.website}`} target="_blank" rel="noopener noreferrer" className="ml-auto text-[11px] text-white/60 underline">{v.website}</a>
              </div>
              <p className="mt-1 text-white/75">{v.offers}</p>
            </label>
          ))}
        </div>
      </div>

      <div>
        <h3 className="text-[13px] font-semibold text-white">Reserve the site survey</h3>
        {!active ? (
          <>
            <p className="mt-1 text-white/75">PayPal holds {deposit} for {chosen || "the installer"}'s survey of this roof. Nothing is charged, and you can cancel to release it.</p>
            <button type="button" disabled={busy || !chosen || !depositCents} onClick={() => act({ action: "create", installer: chosen, address: solar.address, lat: solar.lat, lng: solar.lng, kwp: solar.kwp })} className="mt-2 w-full btn-solar flex items-center justify-center gap-2 text-sm disabled:opacity-60">
              {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />}
              Pay {deposit} deposit with PayPal
            </button>
          </>
        ) : (
          <div className="mt-2 rounded-xl bg-white/5 p-3" role="status">
            <div className="font-medium text-white">
              {active.state === "held" ? `${deposit} held for ${active.installer}` : `Reserved with ${active.installer}; the hold has not been placed`}
            </div>
            {active.paypal.authorizationId && <div className="mt-1 text-[11px] text-white/60 font-mono">PayPal authorization {active.paypal.authorizationId} · {active.paypal.authorizationStatus}</div>}
            {active.fundingError && <p className="mt-1 text-rose-300">{active.fundingError}</p>}
            <ol className="mt-2 space-y-1 text-[11.5px] text-white/70">
              {active.events.map((e, i) => (
                <li key={i}>{e.text}</li>
              ))}
            </ol>
            <div className="mt-2 flex gap-2">
              {active.state === "unfunded" && (
                <button type="button" disabled={busy} onClick={() => act({ action: "retry", id: active.id, key: ownerKey })} className="btn-ghost text-sm">Try the hold again</button>
              )}
              <button type="button" disabled={busy} onClick={() => act({ action: "release", id: active.id, key: ownerKey }, false)} className="btn-ghost text-sm flex items-center gap-2">
                {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />}
                Cancel and release the hold
              </button>
            </div>
          </div>
        )}
        {order?.state === "released" && <p className="mt-2 text-emerald-300" role="status">The hold was released. Nothing was charged.</p>}
        {error && <p className="mt-2 text-rose-300" role="alert">{error}</p>}
        {mode && <p className="mt-2 text-[11px] text-white/50">Payments here run on {mode === "sandbox" ? "PayPal's sandbox: real PayPal calls, test money" : "a simulated PayPal: no call leaves this site"}.</p>}
      </div>
    </section>
  );
}
