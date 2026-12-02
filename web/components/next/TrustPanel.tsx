"use client";

// Plain-language and trust panel (feature: trust). Every word and number here is assembled by
// code in lib/next/trust.ts from the simulation result; no model is called. Meaning is always
// carried by a shape and a word as well as a colour.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { Check, AlertTriangle, X, EyeOff, Download, ChevronDown, ChevronRight, ExternalLink, Loader2, Eye } from "lucide-react";
import type { ScenarioResult, WorldModifier } from "@/lib/compass/world/types";
import type { CurrencyCode } from "@/lib/compass/finance/currency";
import type { RedTeamReport } from "@/lib/compass/redteam/scenarios";
import type { BacktestReport } from "@/lib/compass/backtest/runBacktest";
import { Label } from "@/components/v2/ui";
import DataTag from "./DataTag";
import {
  ROLES, LIMITS, ROUNDING_TEXT, CB_PALETTE,
  verdictSentence, scorecard, engineScorecard, dataTags, actionTable, actionTableCsv, roleView, toneStyle, caughtTone,
  type Role, type Tone,
} from "@/lib/next/trust";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-300";

export interface TrustPanelProps {
  result: ScenarioResult | null;
  modifiers: WorldModifier[];
  currency: CurrencyCode;
  role: Role;
  onRoleChange: (r: Role) => void;
  colourBlind: boolean;
  onColourBlindChange: (b: boolean) => void;
}

function ToneMark({ tone, colourBlind, size = 13 }: { tone: Tone; colourBlind: boolean; size?: number }) {
  const st = toneStyle(tone, colourBlind);
  const Icon = st.shape === "check" ? Check : st.shape === "triangle" ? AlertTriangle : X;
  return <Icon size={size} style={{ color: st.color }} aria-hidden="true" className="shrink-0" />;
}

function Disclosure({ title, children, defaultOpen = false, onOpen }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean; onOpen?: () => void }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
        className={`flex w-full items-center gap-1.5 rounded-[3px] py-1 text-left text-[11.5px] text-white/75 hover:text-white ${FOCUS}`}
      >
        {open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
        {title}
      </button>
      {open && <div className="mt-1.5">{children}</div>}
    </div>
  );
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="rounded-[4px] border border-line p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <Label className="!text-white/60">{title}</Label>
        {aside}
      </div>
      {children}
    </section>
  );
}

type Loaded<T> = { state: "idle" | "loading" | "ready" | "error"; data?: T; error?: string };

export default function TrustPanel({ result, modifiers, currency, role, onRoleChange, colourBlind, onColourBlindChange }: TrustPanelProps) {
  const verdict = useMemo(() => verdictSentence(result, modifiers, currency), [result, modifiers, currency]);
  const cards = useMemo(() => roleView(role, result, modifiers, currency), [role, result, modifiers, currency]);
  const score = useMemo(() => scorecard(result, modifiers), [result, modifiers]);
  const tags = useMemo(() => dataTags(result), [result]);
  const actions = useMemo(() => actionTable(result, modifiers, currency), [result, modifiers, currency]);

  // Engine checks are run by the existing API routes, only when the reader opens that section.
  const [wantEngine, setWantEngine] = useState(false);
  const [redteam, setRedteam] = useState<Loaded<RedTeamReport>>({ state: "idle" });
  const [backtest, setBacktest] = useState<Loaded<BacktestReport>>({ state: "idle" });
  useEffect(() => {
    if (!wantEngine) return;
    let live = true;
    const load = <T,>(url: string, set: (v: Loaded<T>) => void) => {
      set({ state: "loading" });
      fetch(url)
        .then((r) => r.json())
        .then((d) => live && set(d?.error || !Array.isArray(d?.rows) ? { state: "error", error: String(d?.error ?? "unexpected response") } : { state: "ready", data: d as T }))
        .catch((e) => live && set({ state: "error", error: String(e) }));
    };
    load<RedTeamReport>("/api/compass/redteam", setRedteam);
    load<BacktestReport>("/api/compass/backtest", setBacktest);
    return () => {
      live = false;
    };
  }, [wantEngine]);
  const engine = useMemo(() => engineScorecard({ redteam: redteam.data, backtest: backtest.data }), [redteam.data, backtest.data]);

  const downloadCsv = () => {
    const blob = new Blob([actionTableCsv(actions)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `helios-actions-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const st = toneStyle(verdict.tone, colourBlind);
  const hasPlan = !!result && modifiers.length > 0;

  return (
    <div className="space-y-3 text-[12px] text-white/80" data-tour="trust">
      {/* Role switch */}
      <div>
        <Label className="!text-white/60">Read this as</Label>
        <div className="mt-1.5 grid grid-cols-3 gap-1.5" role="group" aria-label="Reading role">
          {ROLES.map((r) => (
            <button
              key={r.id}
              type="button"
              aria-pressed={role === r.id}
              data-active={role === r.id}
              onClick={() => onRoleChange(r.id)}
              title={r.blurb}
              className={`v2-btn !h-auto flex-col !items-start !gap-0 !whitespace-normal py-1.5 text-left ${FOCUS}`}
            >
              <span className="text-[12px]">{r.label}</span>
              <span className="text-[10px] leading-tight text-white/55">{r.blurb}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Verdict sentence */}
      <section className="rounded-[4px] border p-3" style={{ borderColor: `${st.color}66` }} aria-live="polite">
        <div className="mb-1.5 flex items-center gap-1.5">
          <ToneMark tone={verdict.tone} colourBlind={colourBlind} />
          <span className="mono text-[10px] uppercase tracking-wider" style={{ color: st.color }}>
            {st.word}
          </span>
          <span className="ml-auto text-[10px] text-white/55">Written by code from the result, not by a language model</span>
        </div>
        <p className="text-[13.5px] leading-snug text-white">{verdict.headline}</p>
        {verdict.reasons.length > 0 && (
          <ul className="mt-2 space-y-1 text-[11.5px] leading-snug text-white/70">
            {verdict.reasons.map((r, i) => (
              <li key={i} className="flex gap-1.5">
                <span aria-hidden="true" className="text-white/40">·</span>
                <span>{r}</span>
              </li>
            ))}
          </ul>
        )}
        {verdict.used.length > 0 && (
          <div className="mt-2 border-t border-line pt-1.5">
            <Disclosure title={`Numbers used (${verdict.used.length})`}>
              <div className="overflow-x-auto v2-scroll">
                <table className="w-full text-left text-[10.5px]">
                  <caption className="sr-only">Every number in the sentence above, with the result field it came from</caption>
                  <thead className="text-white/55">
                    <tr>
                      <th scope="col" className="py-0.5 pr-2 font-normal">Number</th>
                      <th scope="col" className="py-0.5 pr-2 font-normal">What it is</th>
                      <th scope="col" className="py-0.5 pr-2 font-normal">Result field</th>
                      <th scope="col" className="py-0.5 font-normal">Exact value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {verdict.used.map((u) => (
                      <tr key={`${u.field}:${u.value}`} className="border-t border-line align-top">
                        <td className="mono py-1 pr-2 text-white">{u.value}</td>
                        <td className="py-1 pr-2 text-white/75">{u.label}</td>
                        <td className="mono py-1 pr-2 text-white/60 break-all">{u.field}</td>
                        <td className="mono py-1 text-white/60" title={ROUNDING_TEXT[u.rounding]}>
                          {Number(u.raw.toFixed(3)).toLocaleString("en-SG")}
                          {u.rounding === "money" ? " USD" : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-1 text-[10px] leading-snug text-white/55">Hover an exact value to see how it was rounded. Money is stored in USD and shown in {currency}.</p>
            </Disclosure>
          </div>
        )}
      </section>

      {/* Role cards */}
      {cards.length > 0 && (
        <div className="grid grid-cols-2 gap-1.5" aria-label={`Key numbers for a ${role}`}>
          {cards.map((c, i) => (
            <div key={c.id} className={`rounded-[4px] border border-line p-2 ${i === 0 ? "col-span-2" : ""}`}>
              <div className="v2-label !text-white/60">{c.label}</div>
              <div className={`mono mt-0.5 text-white ${i === 0 ? "text-[18px]" : "text-[14px]"}`}>{c.value}</div>
              <div className="mt-0.5 text-[10.5px] leading-snug text-white/60">{c.explain}</div>
            </div>
          ))}
        </div>
      )}

      {/* Caught / cannot see */}
      <Section title="What HELIOS checked, and what it cannot see">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <div className="mb-1 flex items-center gap-1.5 text-[11.5px] text-white">
              <Eye size={12} aria-hidden="true" /> Checked for this plan
            </div>
            {score.caught.length === 0 ? (
              <p className="text-[11px] leading-snug text-white/60">{hasPlan ? "No checks produced a result for this plan." : "Add a change and simulate to see what the checks find."}</p>
            ) : (
              <ul className="space-y-1.5">
                {score.caught.map((c) => {
                  const cs = toneStyle(caughtTone(c.status), colourBlind);
                  return (
                    <li key={c.id} className="flex gap-1.5">
                      <span className="mt-0.5">
                        <ToneMark tone={caughtTone(c.status)} colourBlind={colourBlind} size={12} />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[11.5px] leading-snug text-white">
                          <span className="mono mr-1 text-[9.5px] uppercase tracking-wider" style={{ color: cs.color }}>
                            {c.status === "block" ? "Blocked" : c.status === "flag" ? "Flagged" : "Passed"}
                          </span>
                          {c.title}
                        </span>
                        <span className="block text-[10.5px] leading-snug text-white/60">{c.detail}</span>
                        <span className="block text-[9.5px] text-white/45">from the {c.source}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div>
            <div className="mb-1 flex items-center gap-1.5 text-[11.5px] text-white">
              <EyeOff size={12} aria-hidden="true" /> Cannot see (always)
            </div>
            <ul className="space-y-1.5">
              {score.cannotSee.map((c) => (
                <li key={c.id} className="flex gap-1.5">
                  <EyeOff size={11} aria-hidden="true" className="mt-0.5 shrink-0 text-white/45" />
                  <span>
                    <span className="block text-[11.5px] leading-snug text-white/85">{c.title}</span>
                    <span className="block text-[10.5px] leading-snug text-white/60">{c.detail}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Section>

      {/* Data tags */}
      <Section title="Where the inputs come from">
        {tags.every((g) => g.count === 0) ? (
          <p className="text-[11px] text-white/60">Simulate a plan to list the assumptions behind it.</p>
        ) : (
          <div className="space-y-1">
            {tags.map((g) => (
              <Disclosure
                key={g.kind}
                title={
                  <span className="flex flex-1 items-center justify-between gap-2">
                    <DataTag kind={g.kind} colourBlind={colourBlind} count={g.count} />
                    <span className="text-[10.5px] text-white/55">{g.explain}</span>
                  </span>
                }
              >
                {g.count === 0 ? (
                  <p className="pl-4 text-[10.5px] text-white/55">None in this result.</p>
                ) : (
                  <ul className="space-y-1 pl-4">
                    {g.items.map((a, i) => (
                      <li key={`${a.name}-${i}`} className="text-[10.5px] leading-snug">
                        <span className="text-white/85">{a.name}</span> <span className="mono text-white/70">{a.value}</span>
                        <span className="block text-white/50">{a.source}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Disclosure>
            ))}
          </div>
        )}
      </Section>

      {/* Engine reliability */}
      <Section
        title="How reliable is the engine?"
        aside={
          <Link href="/helio-flow/evidence" className={`inline-flex items-center gap-1 rounded-[3px] text-[10.5px] text-signal-300 underline underline-offset-2 hover:text-signal-200 ${FOCUS}`}>
            Evidence page <ExternalLink size={10} aria-hidden="true" />
          </Link>
        }
      >
        <p className="flex gap-1.5 text-[11.5px] leading-snug text-white/85">
          <ToneMark tone="warn" colourBlind={colourBlind} size={12} />
          <span>{engine.sizeCaveat}</span>
        </p>
        <ul className="mt-1.5 space-y-1 text-[11.5px] leading-snug text-white/75">
          {engine.lines.map((l, i) => (
            <li key={i} className="flex gap-1.5">
              <span aria-hidden="true" className="text-white/40">·</span>
              <span>{l}</span>
            </li>
          ))}
        </ul>
        <div className="mt-2">
          {!wantEngine ? (
            <button type="button" onClick={() => setWantEngine(true)} className={`v2-btn !h-7 ${FOCUS}`}>
              Run the engine checks now
            </button>
          ) : (
            <div className="space-y-0.5 text-[10.5px] text-white/60" aria-live="polite">
              {([["Bad-plan gallery", redteam], ["Backtests", backtest]] as const).map(([name, l]) => (
                <div key={name} className="flex items-center gap-1.5">
                  {l.state === "loading" && <Loader2 size={10} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                  {l.state === "ready" && <Check size={10} aria-hidden="true" />}
                  {l.state === "error" && <X size={10} aria-hidden="true" />}
                  {name}: {l.state === "loading" ? "running on the live engine…" : l.state === "ready" ? "counted from the live run" : l.state === "error" ? `could not run, so no count is shown (${l.error})` : "not run"}
                </div>
              ))}
            </div>
          )}
        </div>
        <p className="mt-1.5 text-[10px] leading-snug text-white/50">
          Counts come from running the engine on its own test cases. See the{" "}
          <Link href="/helio-flow/evidence" className={`underline underline-offset-2 hover:text-white/80 ${FOCUS}`}>evidence page</Link> for the method.
        </p>
      </Section>

      {/* Action table */}
      <Section
        title="Who would do what"
        aside={
          <button type="button" onClick={downloadCsv} disabled={actions.length === 0} className={`v2-btn !h-7 disabled:opacity-40 ${FOCUS}`} aria-label="Download the action table as a CSV file">
            <Download size={12} aria-hidden="true" /> Download CSV
          </button>
        }
      >
        {actions.length === 0 ? (
          <p className="text-[11px] text-white/60">No changes in the plan yet.</p>
        ) : (
          <div className="overflow-x-auto v2-scroll">
            <table className="w-full min-w-[560px] text-left text-[10.5px]">
              <caption className="sr-only">One row per change in the plan</caption>
              <thead className="text-white/55">
                <tr>
                  {["Change", "Size", "Build", "Cost", "Who would act (indicative)", "First step", "Confidence"].map((h) => (
                    <th key={h} scope="col" className="py-1 pr-2 font-normal">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {actions.map((a) => (
                  <tr key={a.id} className="border-t border-line align-top">
                    <th scope="row" className="py-1.5 pr-2 font-normal">
                      <span className="block text-white">{a.change}</span>
                      <span className="block text-white/55">{a.kindLabel}</span>
                      {a.flags && (
                        <span className="mt-0.5 flex gap-1 text-white/75">
                          <ToneMark tone="warn" colourBlind={colourBlind} size={10} /> {a.flags}
                        </span>
                      )}
                    </th>
                    <td className="mono py-1.5 pr-2 text-white/75">{a.size}</td>
                    <td className="mono py-1.5 pr-2 text-white/75">{a.buildYear}</td>
                    <td className="mono py-1.5 pr-2 text-white/85">{a.cost}</td>
                    <td className="py-1.5 pr-2 text-white/75">{a.owner}</td>
                    <td className="py-1.5 pr-2 text-white/75">{a.firstStep}</td>
                    <td className="py-1.5">
                      <DataTag kind={a.tag} colourBlind={colourBlind} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-1.5 text-[10px] leading-snug text-white/50">
          "Who would act" is an indicative lookup by type of change, not a confirmed responsibility. Costs are modelled screening estimates.
        </p>
      </Section>

      {/* Colour-blind palette */}
      <Section title="Display">
        <button
          type="button"
          role="switch"
          aria-checked={colourBlind}
          onClick={() => onColourBlindChange(!colourBlind)}
          className={`flex w-full items-center justify-between gap-3 rounded-[4px] text-left ${FOCUS}`}
        >
          <span>
            <span className="block text-[12px] text-white">Colour-blind-safe palette</span>
            <span className="block text-[10.5px] leading-snug text-white/60">Uses the Okabe–Ito colours. Shapes and words stay the same either way.</span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            <span className="mono text-[10px] uppercase tracking-wider text-white/75">{colourBlind ? "On" : "Off"}</span>
            <span aria-hidden="true" className={`relative inline-block h-4 w-7 rounded-full border ${colourBlind ? "border-white/70 bg-white/25" : "border-white/30"}`}>
              <span className={`absolute top-[1px] h-3 w-3 rounded-full bg-white transition-all ${colourBlind ? "left-[13px]" : "left-[1px]"}`} />
            </span>
          </span>
        </button>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="Legend">
          {(["good", "warn", "bad"] as Tone[]).map((t) => {
            const s = toneStyle(t, colourBlind);
            return (
              <span key={t} className="inline-flex items-center gap-1 text-[10.5px]" style={{ color: s.color }}>
                <ToneMark tone={t} colourBlind={colourBlind} size={11} /> {s.word}
              </span>
            );
          })}
          {colourBlind && (
            <span className="ml-auto flex gap-0.5" aria-hidden="true">
              {Object.values(CB_PALETTE).slice(1).map((c) => (
                <span key={c} className="h-2 w-3 rounded-[1px]" style={{ background: c }} />
              ))}
            </span>
          )}
        </div>
      </Section>

      {/* Limits */}
      <Section title="What this tool is not">
        <ul className="space-y-1">
          {LIMITS.map((l) => (
            <li key={l.id} className="flex gap-1.5 text-[11px] leading-snug text-white/75">
              <span aria-hidden="true" className="text-white/40">·</span>
              <span>{l.text}</span>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
