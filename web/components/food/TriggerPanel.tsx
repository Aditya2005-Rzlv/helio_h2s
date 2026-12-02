"use client";

// HELIOS Food: pay-before-the-shock triggers for one district.
// Set a rule ("pay when the forecast is at or below X"), see how it would have done over the
// district's past forecasts, and try the payment path on the PayPal test system.
// Every figure carries a label: measured, modelled or assumed.

import TriggerTuning from "@/components/food/TriggerTuning";
import { useEffect, useMemo, useState } from "react";
import { decisionCapacity } from "@/lib/food/engine";
import { GROUP_IDS, GROUP_LABEL, type GroupId } from "@/lib/food/params";
import type { Basis, FoodDistrict } from "@/lib/food/types";
import {
  DEFAULT_CASH_GROUPS,
  DEFAULT_SWEEP_THRESHOLDS,
  OUTCOME_LABEL,
  SUMMARY_BASIS,
  TRIGGER_LIMITS,
  explainTrigger,
  replayTrigger,
  sweepThresholds,
  type TriggerOutcome,
  type TriggerRange,
  type TriggerRule,
  type TriggerSeriesRow,
  type TriggerSummary,
  type TriggerYear,
} from "@/lib/food/triggers";
import type { TriggerView } from "@/lib/food/triggerPay";
import { APPROVER_ROLES, APPROVER_ROLE_LABEL, type ApproverRole } from "@/lib/food/triggerApproval";
import { indiaAlertTriggers, type AlertTrigger } from "@/lib/next/alerts/draft";

const FIRST_YEAR = 2008;
const WFP_URL = "https://executiveboard.wfp.org/document_download/WFP-0000173422";

const nf = (x: number, d = 0) => (Number.isFinite(x) ? x.toLocaleString("en-IN", { maximumFractionDigits: d }) : "n/a");
const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? "n/a" : `${x > 0 ? "+" : ""}${x.toFixed(d)}%`);
const share = (x: number | null) => (x === null ? "n/a" : `${Math.round(x * 100)}%`);
function inr(x: number): string {
  if (!Number.isFinite(x)) return "n/a";
  if (Math.abs(x) >= 1e7) return `₹${nf(x / 1e7, 1)} crore`;
  if (Math.abs(x) >= 1e5) return `₹${nf(x / 1e5, 1)} lakh`;
  return `₹${nf(x)}`;
}
const usd = (cents: number) => `US$${(cents / 100).toFixed(2)}`;

function Tag({ basis }: { basis: Basis }) {
  const c = basis === "measured" ? "border-emerald-400/40 text-emerald-300" : basis === "modelled" ? "border-sky-400/40 text-sky-300" : "border-amber-400/40 text-amber-300";
  return <span className={`ml-1 inline-block rounded-[3px] border px-1 py-[1px] align-middle text-[9px] uppercase tracking-wide ${c}`}>{basis}</span>;
}

function Stat({ label, value, sub, basis }: { label: string; value: string; sub?: string; basis: Basis }) {
  return (
    <div className="rounded-[4px] border border-white/10 bg-white/[0.03] p-2.5">
      <div className="text-[10.5px] leading-snug text-white/55">
        {label}
        <Tag basis={basis} />
      </div>
      <div className="mt-1 text-[19px] font-semibold leading-none text-white">{value}</div>
      {sub && <div className="mt-1 text-[10.5px] leading-snug text-white/50">{sub}</div>}
    </div>
  );
}

function Slider(p: { label: string; value: number; set: (v: number) => void; min: number; max: number; step: number; show: string }) {
  return (
    <div className="mt-2">
      <div className="flex items-baseline justify-between gap-2 text-[12px]">
        <span aria-hidden="true">{p.label}</span>
        <span className="mono text-[11px] text-white/70">{p.show}</span>
      </div>
      <input type="range" min={p.min} max={p.max} step={p.step} value={p.value} onChange={(e) => p.set(Number(e.target.value))} className="w-full accent-sky-400" aria-label={p.label} />
    </div>
  );
}

const OUTCOME_STYLE: Record<TriggerOutcome, { bg: string; fg: string; mark: string; short: string }> = {
  hit: { bg: "#34d399", fg: "#052e1f", mark: "✓", short: "Hit" },
  false_alarm: { bg: "#fbbf24", fg: "#3b2500", mark: "!", short: "False alarm" },
  miss: { bg: "#f87171", fg: "#3f0a0a", mark: "✕", short: "Miss" },
  quiet: { bg: "#3f4857", fg: "#cbd5e1", mark: "·", short: "Quiet" },
  no_forecast: { bg: "transparent", fg: "#64748b", mark: "", short: "No forecast" },
};
const LEGEND: TriggerOutcome[] = ["hit", "false_alarm", "miss", "quiet"];

function yearTitle(y: TriggerYear): string {
  const forecast = y.pred === null ? "no forecast" : `forecast ${pct(y.pred)} (range ${pct(y.lo)} to ${pct(y.hi)})`;
  const paid = y.fired ? ` Payment ${inr(y.costInr)}, about ${nf(y.peopleProtected)} people protected (modelled).` : "";
  return `${y.year} (${y.phase}): ${forecast}, happened ${pct(y.actual)}. ${OUTCOME_LABEL[y.outcome]}.${paid}`;
}

function YearStrip({ years }: { years: TriggerYear[] }) {
  return (
    <div>
      <div role="list" aria-label="Each year tested" className="mt-2 grid gap-1" style={{ gridTemplateColumns: `repeat(${Math.max(1, years.length)}, minmax(0, 1fr))` }}>
        {years.map((y) => {
          const s = OUTCOME_STYLE[y.outcome];
          return (
            <div key={y.year} role="listitem" title={yearTitle(y)} className="text-center">
              <span className="sr-only">{yearTitle(y)}</span>
              <div aria-hidden="true" className="flex h-7 items-center justify-center rounded-[3px] border border-white/10 text-[12px] font-semibold" style={{ background: s.bg, color: s.fg }}>{s.mark}</div>
              <div aria-hidden="true" className="mt-0.5 text-[9px] text-white/55">{String(y.year).slice(2)}</div>
              <div aria-hidden="true" className="text-[8px] leading-none text-white/35">{y.phase === "El Niño" ? "EN" : y.phase === "La Niña" ? "LN" : ""}</div>
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10.5px] text-white/60">
        {LEGEND.map((o) => (
          <span key={o} className="inline-flex items-center gap-1">
            <span className="inline-flex h-3 w-3 items-center justify-center rounded-[2px] text-[8px] font-bold" style={{ background: OUTCOME_STYLE[o].bg, color: OUTCOME_STYLE[o].fg }}>{OUTCOME_STYLE[o].mark}</span>
            {OUTCOME_STYLE[o].short}: {OUTCOME_LABEL[o].toLowerCase()}
          </span>
        ))}
        <span>EN El Niño · LN La Niña · hover a year for its forecast and outcome</span>
      </div>
    </div>
  );
}

function SweepChart({ sweep, current, set }: { sweep: TriggerSummary[]; current: number; set: (v: number) => void }) {
  if (!sweep.length) return null;
  const top = Math.max(2, ...sweep.map((s) => Math.max(s.misses, s.falseAlarms)));
  const lo = sweep[0].thresholdPct, hi = sweep[sweep.length - 1].thresholdPct;
  const x = (t: number) => 30 + ((t - lo) / Math.max(1, hi - lo)) * 400;
  const y = (n: number) => 12 + (1 - n / top) * 92;
  const line = (f: (s: TriggerSummary) => number) => sweep.map((s, i) => `${i ? "L" : "M"}${x(s.thresholdPct).toFixed(1)},${y(f(s)).toFixed(1)}`).join(" ");
  const step = sweep.length > 1 ? (x(sweep[1].thresholdPct) - x(sweep[0].thresholdPct)) : 20;
  const ticks = sweep.filter((s) => s.thresholdPct % 10 === 0);
  return (
    <div>
      <svg viewBox="0 0 440 128" className="mt-1 block w-full" role="img" aria-label="Misses and false alarms at each threshold">
        {[0, Math.round(top / 2), top].map((n) => (
          <g key={n}>
            <line x1="28" x2="434" y1={y(n)} y2={y(n)} stroke="#ffffff18" />
            <text x="22" y={y(n) + 3} fontSize="8" textAnchor="end" fill="#ffffff80">{n}</text>
          </g>
        ))}
        <line x1={x(current)} x2={x(current)} y1="8" y2="104" stroke="#7dd3fc" strokeDasharray="3 3" />
        <path d={line((s) => s.misses)} fill="none" stroke="#f87171" strokeWidth="2" />
        <path d={line((s) => s.falseAlarms)} fill="none" stroke="#fbbf24" strokeWidth="2" />
        {sweep.map((s) => (
          <g key={s.thresholdPct}>
            <circle cx={x(s.thresholdPct)} cy={y(s.misses)} r="2.2" fill="#f87171" />
            <circle cx={x(s.thresholdPct)} cy={y(s.falseAlarms)} r="2.2" fill="#fbbf24" />
            <rect x={x(s.thresholdPct) - step / 2} y="8" width={step} height="100" fill="transparent" className="cursor-pointer" onClick={() => set(s.thresholdPct)}>
              <title>{`Pay at ${pct(s.thresholdPct, 0)} or below: paid in ${s.timesFired} of ${s.yearsTested} years, ${s.hits} hits, ${s.misses} misses, ${s.falseAlarms} false alarms`}</title>
            </rect>
          </g>
        ))}
        {ticks.map((s) => <text key={s.thresholdPct} x={x(s.thresholdPct)} y="118" textAnchor="middle" fontSize="8" fill="#ffffff80">{pct(s.thresholdPct, 0)}</text>)}
        <text x="232" y="127" textAnchor="middle" fontSize="7.5" fill="#ffffff60">threshold: pay when the forecast is at or below this</text>
      </svg>
      <table className="sr-only">
        <caption>Misses and false alarms at each threshold. Use the threshold slider to choose one.</caption>
        <thead><tr><th scope="col">Pay at or below</th><th scope="col">Years paid</th><th scope="col">Hits</th><th scope="col">Misses</th><th scope="col">False alarms</th></tr></thead>
        <tbody>
          {sweep.map((s) => (
            <tr key={s.thresholdPct}><th scope="row">{pct(s.thresholdPct, 0)}{s.thresholdPct === current ? " (current)" : ""}</th><td>{s.timesFired} of {s.yearsTested}</td><td>{s.hits}</td><td>{s.misses}</td><td>{s.falseAlarms}</td></tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap gap-x-3 text-[10.5px] text-white/60">
        <span><span className="text-red-400">●</span> misses: a loss followed and the rule had not paid</span>
        <span><span className="text-amber-400">●</span> false alarms: the rule paid and no loss followed</span>
        <span><span className="text-sky-300">┆</span> your threshold. Click the chart to move it.</span>
      </div>
    </div>
  );
}

async function post(body: Record<string, unknown>): Promise<any> {
  const res = await fetch("/api/food/triggers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "The request failed.");
  return data;
}

const STATE_COLOUR: Record<string, string> = {
  armed: "border-sky-400/40 text-sky-200",
  awaiting_approval: "border-amber-400/60 text-amber-100",
  declined: "border-white/30 text-white/75",
  released: "border-amber-400/40 text-amber-200",
  paid: "border-emerald-400/40 text-emerald-200",
  payout_failed: "border-red-400/40 text-red-200",
  voided: "border-white/20 text-white/60",
};

export default function TriggerPanel({ district, onAlertTriggers }: { district: FoodDistrict; /** Receives each replayed season as something an alert can be drafted about (components/next/AlertPanel.tsx). */ onAlertTriggers?: (triggers: AlertTrigger[]) => void }) {
  const [series, setSeries] = useState<TriggerSeriesRow[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [thresholdPct, setThresholdPct] = useState(-20);
  const [useRange, setUseRange] = useState<TriggerRange>("likely");
  const [inrPerHousehold, setInrPerHousehold] = useState(2000);
  const [groups, setGroups] = useState<GroupId[]>(DEFAULT_CASH_GROUPS);
  const [lossPct, setLossPct] = useState(-10);

  const [email, setEmail] = useState("");
  const [armed, setArmed] = useState<{ trigger: TriggerView; ownerKey: string } | null>(null);
  const [year, setYear] = useState<number | null>(null);
  const [busy, setBusy] = useState("");
  const [payError, setPayError] = useState("");
  const [fireMessage, setFireMessage] = useState("");
  const [approverRole, setApproverRole] = useState<ApproverRole>("officer");
  const [declineReason, setDeclineReason] = useState("");

  useEffect(() => {
    let live = true;
    setSeries(null);
    setLoadError("");
    setArmed(null);
    setFireMessage("");
    setPayError("");
    fetch(`/api/food/backtest?lgd=${district.lgd}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("The past forecasts could not be loaded."))))
      .then((d) => {
        if (live) setSeries(Array.isArray(d?.series) ? d.series : []);
      })
      .catch((e) => {
        if (live) setLoadError(e instanceof Error ? e.message : "The past forecasts could not be loaded.");
      });
    return () => {
      live = false;
    };
  }, [district.lgd]);

  const maxCash = decisionCapacity(district, "cash_transfer");
  const rule: TriggerRule = useMemo(() => ({ thresholdPct, useRange, lossPct, decision: { kind: "cash_transfer", inrPerHousehold, groups } }), [thresholdPct, useRange, lossPct, inrPerHousehold, groups]);
  const replay = useMemo(() => (series ? replayTrigger(district, series, rule) : null), [district, series, rule]);
  const sweep = useMemo(() => (series ? sweepThresholds(district, series, rule, DEFAULT_SWEEP_THRESHOLDS) : []), [district, series, rule]);
  const strip = useMemo(() => (replay ? replay.years.filter((y) => y.year >= FIRST_YEAR) : []), [replay]);
  useEffect(() => {
    onAlertTriggers?.(replay ? indiaAlertTriggers(replay) : []);
  }, [replay, onAlertTriggers]);
  const pickable = strip.map((y) => y.year);
  const chosenYear = year !== null && pickable.includes(year) ? year : pickable[pickable.length - 1] ?? null;
  const s = replay?.summary ?? null;

  const toggleGroup = (g: GroupId) => setGroups((cur) => (cur.includes(g) ? cur.filter((x) => x !== g) : GROUP_IDS.filter((x) => x === g || cur.includes(x))));

  async function run(name: string, fn: () => Promise<void>) {
    setBusy(name);
    setPayError("");
    try {
      await fn();
    } catch (e) {
      setPayError(e instanceof Error ? e.message : "The request failed.");
    } finally {
      setBusy("");
    }
  }
  const arm = () =>
    run("arm", async () => {
      setFireMessage("");
      const d = await post({ action: "arm", lgd: district.lgd, rule, payeeEmail: email.trim() });
      setArmed({ trigger: d.trigger, ownerKey: d.ownerKey });
    });
  const fire = () =>
    run("fire", async () => {
      if (!armed || chosenYear === null) return;
      try {
        const d = await post({ action: "fire", id: armed.trigger.id, ownerKey: armed.ownerKey, year: chosenYear });
        setArmed({ trigger: d.trigger, ownerKey: armed.ownerKey });
        setFireMessage(d.message);
      } catch (e) {
        const d = await post({ action: "get", id: armed.trigger.id, ownerKey: armed.ownerKey }).catch(() => null);
        if (d?.trigger) setArmed({ trigger: d.trigger, ownerKey: armed.ownerKey });
        throw e;
      }
    });
  const decide = (action: "approve" | "decline") =>
    run(action, async () => {
      if (!armed) return;
      try {
        const d = await post({ action, id: armed.trigger.id, ownerKey: armed.ownerKey, role: approverRole, ...(action === "decline" ? { reason: declineReason } : {}) });
        setArmed({ trigger: d.trigger, ownerKey: armed.ownerKey });
        setFireMessage(action === "approve" ? d.message : "Payout declined. Nothing was paid. The money is still held; cancel the rule to release it.");
        setDeclineReason("");
      } catch (e) {
        const d = await post({ action: "get", id: armed.trigger.id, ownerKey: armed.ownerKey }).catch(() => null);
        if (d?.trigger) setArmed({ trigger: d.trigger, ownerKey: armed.ownerKey });
        throw e;
      }
    });
  const refresh = () =>
    run("get", async () => {
      if (!armed) return;
      const d = await post({ action: "get", id: armed.trigger.id, ownerKey: armed.ownerKey });
      setArmed({ trigger: d.trigger, ownerKey: armed.ownerKey });
    });
  const cancel = () =>
    run("void", async () => {
      if (!armed) return;
      const d = await post({ action: "void", id: armed.trigger.id, ownerKey: armed.ownerKey });
      setArmed({ trigger: d.trigger, ownerKey: armed.ownerKey });
      setFireMessage("");
    });

  const t = armed?.trigger ?? null;
  const armedRule = t?.rule ?? null;
  const finished = t ? t.state === "paid" || t.state === "voided" : false;
  const ev = t?.pending ?? null;
  const canReplay = t ? t.state === "armed" || t.state === "declined" : false;

  return (
    <div className="space-y-3 text-white">
      <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
        <h2 className="text-[12.5px] font-semibold">Pay before the shock: {district.name}, {district.state}</h2>
        <p className="mt-1 text-[11.5px] leading-snug text-white/60">
          Set a rule that sends cash when the season-ahead forecast is bad enough. Below, the rule is replayed over this district's past forecasts, each made with earlier years only, and compared with what happened.
        </p>

        <div className="mt-2 grid gap-x-5 gap-y-1 md:grid-cols-2">
          <div>
            <div className="text-[11px] font-semibold text-white/75">The rule <Tag basis="assumed" /></div>
            <Slider label="Pay when the forecast yield change is at or below" value={thresholdPct} set={setThresholdPct} min={TRIGGER_LIMITS.thresholdMin} max={TRIGGER_LIMITS.thresholdMax} step={1} show={pct(thresholdPct, 0)} />
            <div className="mt-2 text-[12px]">Compare the threshold against</div>
            <div className="mt-1 flex gap-1.5">
              {(["likely", "low"] as TriggerRange[]).map((r) => (
                <button type="button" key={r} onClick={() => setUseRange(r)} aria-pressed={useRange === r} className={`rounded-[4px] border px-2.5 py-1 text-[12px] ${useRange === r ? "border-sky-400/60 bg-sky-400/10 text-white" : "border-white/15 text-white/65 hover:text-white"}`}>
                  {r === "likely" ? "The likely forecast" : "The low end of the range"}
                </button>
              ))}
            </div>
            <div className="mt-1 text-[10.5px] leading-snug text-white/50">{useRange === "low" ? "The low end is the poor-harvest end of the forecast range (1 year in 10). The rule pays more often." : "The likely forecast is the middle of the forecast range."}</div>
            <Slider label="A real loss is a yield change at or below" value={lossPct} set={setLossPct} min={TRIGGER_LIMITS.lossMin} max={TRIGGER_LIMITS.lossMax} step={1} show={pct(lossPct, 0)} />
          </div>
          <div>
            <div className="text-[11px] font-semibold text-white/75">The payment <Tag basis="assumed" /></div>
            <Slider label="Cash per household" value={Math.min(inrPerHousehold, maxCash)} set={setInrPerHousehold} min={0} max={maxCash} step={250} show={`₹${nf(Math.min(inrPerHousehold, maxCash))}`} />
            <div className="mt-2 text-[12px]">Paid to</div>
            <div className="mt-1 grid gap-0.5">
              {GROUP_IDS.map((g) => (
                <label key={g} className="flex items-center gap-1.5 text-[11.5px] text-white/75">
                  <input type="checkbox" checked={groups.includes(g)} onChange={() => toggleGroup(g)} className="accent-sky-400" />
                  {GROUP_LABEL[g]}
                </label>
              ))}
            </div>
          </div>
        </div>
      </section>

      {loadError && <div className="rounded-[4px] border border-red-400/30 bg-red-400/5 p-2.5 text-[12px] text-red-100/90">{loadError}</div>}
      {!series && !loadError && <div className="rounded-[4px] border border-white/10 p-2.5 text-[12px] text-white/55">Loading this district's past forecasts…</div>}

      {replay && s && s.yearsTested === 0 && <div className="rounded-[4px] border border-amber-400/30 bg-amber-400/5 p-2.5 text-[12px] leading-snug text-amber-100/90">There is no past forecast for this district, so a rule cannot be tested here.</div>}

      {replay && s && s.yearsTested > 0 && (
        <>
          <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
            <h2 className="text-[12.5px] font-semibold">What the rule would have done, year by year <Tag basis="modelled" /></h2>
            <YearStrip years={strip} />
            <div className="mt-1 text-[10.5px] text-white/50">Forecast and whether the rule paid: modelled. What happened to yields: measured.</div>
          </section>

          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat label="Years tested" value={String(s.yearsTested)} sub={`${s.lossYears} had a real loss`} basis={SUMMARY_BASIS.yearsTested} />
            <Stat label="Times the rule paid" value={String(s.timesFired)} sub={`of ${s.yearsTested} years`} basis={SUMMARY_BASIS.timesFired} />
            <Stat label="Losses it paid ahead of" value={`${s.hits} of ${s.lossYears}`} sub={`hit rate ${share(s.hitRate)}`} basis={SUMMARY_BASIS.hits} />
            <Stat label="Losses it missed" value={String(s.misses)} sub="a loss followed, no payment" basis={SUMMARY_BASIS.misses} />
            <Stat label="False alarms" value={String(s.falseAlarms)} sub={`${share(s.falseAlarmRate)} of payments`} basis={SUMMARY_BASIS.falseAlarms} />
            <Stat label="Total cost of payments" value={inr(s.totalCostInr)} sub="placeholder unit costs" basis={SUMMARY_BASIS.totalCostInr} />
            <Stat label="Cost per person protected" value={s.costPerPersonProtectedInr === null ? "n/a" : inr(s.costPerPersonProtectedInr)} sub={`${nf(s.peopleProtected)} people kept from cutting meals`} basis={SUMMARY_BASIS.costPerPersonProtectedInr} />
            <Stat label="Spent on false alarms" value={inr(s.falseAlarmCostInr)} sub="paid, no loss followed" basis={SUMMARY_BASIS.falseAlarmCostInr} />
          </div>

          <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
            <h2 className="text-[12.5px] font-semibold">The trade-off: misses against false alarms <Tag basis="modelled" /></h2>
            <SweepChart sweep={sweep} current={thresholdPct} set={setThresholdPct} />
          </section>

          <TriggerTuning district={district} series={series} thresholdPct={thresholdPct} useRange={useRange} lossPct={lossPct} onUse={setThresholdPct} onLossPct={setLossPct} onUseRange={setUseRange} />
          <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
            <h2 className="text-[12.5px] font-semibold">In plain words</h2>
            <ul className="mt-1 space-y-1 text-[12.5px] leading-relaxed text-white/80">
              {explainTrigger(s).map((line, i) => <li key={i}>{line}</li>)}
            </ul>
            <details className="mt-2 text-[11px] leading-snug text-white/55">
              <summary className="cursor-pointer text-white/65">How to read these figures</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {replay.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            </details>
          </section>
        </>
      )}

      <section className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3">
        <h2 className="text-[12.5px] font-semibold">Pay on trigger (PayPal test system)</h2>
        <p className="mt-1 text-[11.5px] leading-snug text-white/60">
          Arming the rule places a hold of {usd(t?.amountCents ?? 500)} on the PayPal test system. Replaying a past year then checks the rule on the server. If the rule fired that year, the payout waits for a person: only "Approve payout" captures the hold and pays the payee. "Decline" pays nothing and leaves the hold in place. No real money is involved.
          <Tag basis="assumed" />
          <span className="ml-1 text-white/45">The amount is a fixed test amount that stands in for the programme budget. It is not the modelled cost above.</span>
        </p>

        {!t && (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className="text-[11.5px] text-white/70">
              Payee PayPal email (test account)
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="payee@example.com" className="mt-0.5 block w-64 max-w-full rounded-[4px] border border-white/15 bg-black/30 px-2 py-1 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-sky-400/60" />
            </label>
            <button type="button" onClick={arm} disabled={busy !== "" || !email.trim() || !series} className="rounded-[4px] border border-emerald-400/50 bg-emerald-400/10 px-2.5 py-1 text-[12px] hover:bg-emerald-400/20 disabled:opacity-50">{busy === "arm" ? "Arming…" : "Arm this rule"}</button>
          </div>
        )}

        {t && armedRule && (
          <div className="mt-2 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className={`rounded-[4px] border px-2 py-0.5 ${STATE_COLOUR[t.state] ?? "border-white/20 text-white/70"}`}>{t.stateWords}</span>
              <span className="text-white/55">{t.mode === "simulated" ? "Simulated: no PayPal call was made" : "PayPal sandbox"}</span>
            </div>
            <div className="text-[11.5px] leading-snug text-white/65">
              Armed rule: pay when {armedRule.useRange === "low" ? "the low end of the forecast range" : "the likely forecast"} is at or below {pct(armedRule.thresholdPct, 0)}. Held {usd(t.amountCents)} for {t.payeeEmail}. Moving the sliders above does not change the armed rule.
            </div>
            {canReplay && (
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-[11.5px] text-white/70">
                  Year to replay
                  <select value={chosenYear ?? ""} onChange={(e) => setYear(Number(e.target.value))} className="mt-0.5 block rounded-[4px] border border-white/15 bg-black/30 px-2 py-1 text-[12px] text-white">
                    {pickable.map((y) => <option key={y} value={y}>{y}</option>)}
                  </select>
                </label>
                <button type="button" onClick={fire} disabled={busy !== "" || chosenYear === null} className="rounded-[4px] border border-sky-400/50 bg-sky-400/10 px-2.5 py-1 text-[12px] hover:bg-sky-400/20 disabled:opacity-50">{busy === "fire" ? "Replaying…" : "Replay year"}</button>
                <button type="button" onClick={cancel} disabled={busy !== ""} className="rounded-[4px] border border-white/20 px-2.5 py-1 text-[12px] text-white/75 hover:text-white disabled:opacity-50">Cancel and release the hold</button>
              </div>
            )}

            {t.state === "awaiting_approval" && ev && (
              <div className="rounded-[4px] border border-amber-400/40 bg-amber-400/[0.05] p-2.5">
                <h3 className="text-[12px] font-semibold text-amber-100">The rule fired. A person must decide before any money moves.</h3>
                <table className="mt-1.5 w-full text-[11.5px]">
                  <caption className="sr-only">Evidence for the payout decision</caption>
                  <tbody>
                    <tr className="border-t border-white/5"><th scope="row" className="py-1 pr-2 text-left font-normal text-white/60">Year replayed</th><td className="mono">{ev.year}</td></tr>
                    <tr className="border-t border-white/5"><th scope="row" className="py-1 pr-2 text-left font-normal text-white/60">Forecast ({ev.comparedWith === "low" ? "low end of the range" : "likely"})<Tag basis="modelled" /></th><td className="mono">{pct(ev.forecastPct)}{ev.pred !== null && ` (likely ${pct(ev.pred)}, range ${pct(ev.lo)} to ${pct(ev.hi)})`}</td></tr>
                    <tr className="border-t border-white/5"><th scope="row" className="py-1 pr-2 text-left font-normal text-white/60">Threshold: pay at or below<Tag basis="assumed" /></th><td className="mono">{pct(ev.thresholdPct, 0)}</td></tr>
                    <tr className="border-t border-white/5"><th scope="row" className="py-1 pr-2 text-left font-normal text-white/60">Replay result<Tag basis="measured" /></th><td>{OUTCOME_LABEL[ev.outcome]}: the harvest that year was {pct(ev.actualPct)} against trend (a real loss is {pct(ev.lossPct, 0)} or below).</td></tr>
                  </tbody>
                </table>
                <p className="mt-1 text-[10.5px] leading-snug text-white/50">In a live season the result would not be known yet. It is shown here because this is a replay of a past year.</p>
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <label className="text-[11.5px] text-white/70">
                    I am deciding as
                    <select value={approverRole} onChange={(e) => setApproverRole(e.target.value as ApproverRole)} className="mt-0.5 block rounded-[4px] border border-white/15 bg-black/30 px-2 py-1 text-[12px] text-white">
                      {APPROVER_ROLES.map((r) => <option key={r} value={r}>{APPROVER_ROLE_LABEL[r]}</option>)}
                    </select>
                  </label>
                  <label className="text-[11.5px] text-white/70">
                    Reason, if declining (optional)
                    <input type="text" value={declineReason} maxLength={280} onChange={(e) => setDeclineReason(e.target.value)} className="mt-0.5 block w-64 max-w-full rounded-[4px] border border-white/15 bg-black/30 px-2 py-1 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-sky-400/60" />
                  </label>
                  <button type="button" onClick={() => decide("approve")} disabled={busy !== ""} className="rounded-[4px] border border-emerald-400/50 bg-emerald-400/10 px-2.5 py-1 text-[12px] hover:bg-emerald-400/20 disabled:opacity-50">{busy === "approve" ? "Paying…" : `Approve payout of ${usd(t.amountCents)}`}</button>
                  <button type="button" onClick={() => decide("decline")} disabled={busy !== ""} className="rounded-[4px] border border-white/25 px-2.5 py-1 text-[12px] text-white/80 hover:text-white disabled:opacity-50">{busy === "decline" ? "Declining…" : "Decline"}</button>
                </div>
                <p className="mt-1 text-[10.5px] leading-snug text-white/50">The role you choose is written into the record with the time. HELIOS does not check who you are; it checks that this browser armed the rule.</p>
              </div>
            )}

            {(t.state === "released" || t.state === "payout_failed") && (
              <div className="flex flex-wrap items-end gap-2">
                {t.state === "payout_failed" && <button type="button" onClick={() => decide("approve")} disabled={busy !== ""} className="rounded-[4px] border border-sky-400/50 bg-sky-400/10 px-2.5 py-1 text-[12px] hover:bg-sky-400/20 disabled:opacity-50">{busy === "approve" ? "Paying…" : "Try the payout again"}</button>}
                {t.state === "released" && <button type="button" onClick={refresh} disabled={busy !== ""} className="rounded-[4px] border border-white/20 px-2.5 py-1 text-[12px] text-white/75 hover:text-white disabled:opacity-50">Check with PayPal</button>}
              </div>
            )}

            {t.decisions.length > 0 && (
              <div className="text-[11.5px] leading-snug text-white/70">
                <div className="font-semibold text-white/80">Decisions on this rule</div>
                <ol className="mt-0.5 space-y-0.5">
                  {t.decisions.map((d, i) => (
                    <li key={i}>{d.action === "approved" ? "Approved" : "Declined"} for {d.year} by a {APPROVER_ROLE_LABEL[d.role].toLowerCase()} (role as stated) at <span className="mono">{d.at.slice(0, 16).replace("T", " ")} UTC</span>{d.reason ? `. Reason: ${d.reason}` : ""}</li>
                  ))}
                </ol>
              </div>
            )}
            <div role="status" aria-live="polite">{fireMessage && <div className="rounded-[4px] border border-white/10 bg-white/[0.03] p-2 text-[12px] leading-snug text-white/85">{fireMessage}</div>}</div>
            {t.events.length > 0 && (
              <ol className="space-y-0.5 text-[11px] leading-snug text-white/55">
                {t.events.map((e, i) => <li key={i}><span className="mono text-white/35">{e.at.slice(11, 19)}</span> {e.text}</li>)}
              </ol>
            )}
            {finished && <button type="button" onClick={() => { setArmed(null); setFireMessage(""); setPayError(""); }} className="rounded-[4px] border border-white/20 px-2.5 py-1 text-[12px] text-white/75 hover:text-white">Arm another rule</button>}
          </div>
        )}
        <div role="alert">{payError && <div className="mt-2 rounded-[4px] border border-red-400/30 bg-red-400/5 p-2 text-[12px] leading-snug text-red-100/90">{payError}</div>}</div>
      </section>

      <section className="rounded-[6px] border border-amber-400/25 bg-amber-400/[0.04] p-3 text-[11.5px] leading-snug text-amber-100/90">
        <div className="font-semibold">What the evidence says, and what it does not</div>
        <p className="mt-1">
          A randomised trial in Nepal by the World Food Programme found that cash sent before a flood raised the share of households with acceptable food security by 8 points compared with cash sent after it <Tag basis="measured" />. Wider evidence on paying before a shock is still limited, and that trial was about floods, not a failed harvest.{" "}
          <a href={WFP_URL} target="_blank" rel="noreferrer" className="underline decoration-amber-200/50 hover:text-white">Source: WFP Executive Board document</a>.
        </p>
        <p className="mt-1">The people protected and the costs on this screen are modelled, and the way households respond to a payment is assumed. They are a way to compare rules, not a measured result for this district.</p>
      </section>
    </div>
  );
}
