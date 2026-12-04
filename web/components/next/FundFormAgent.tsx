"use client";

// Funding form agent. It opens a grant application form, reads the page's HTML to learn every
// question, gathers the facts the plan and the simulation already hold, matches facts to questions,
// and types the answers in one field at a time. It never ticks a declaration, attaches a document
// or presses Submit: it stops and lists what a person must still give.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bot, CheckCircle2, ExternalLink, FileSearch, Loader2, Pause, Play, Square } from "lucide-react";
import type { WorldModifier } from "@/lib/compass/world/types";
import { readForm, reportField, setField, controlsOf, type FormField, type FormReading } from "@/lib/next/fund/form";
import { planFacts, personOnly, type Fact, type Match, type PlanFactsInput } from "@/lib/next/fund/match";
import { recordGuard } from "@/lib/next/guardLog";

export const FUND_FORMS = [{ id: "clean-energy", label: "District Clean Energy Fund", path: "/forms/clean-energy-fund.html" }];

export interface FundFormAgentProps {
  modifiers: WorldModifier[];
  areaName: string;
  year: number;
  summary: PlanFactsInput["summary"];
  horizonYears: number;
}

type Phase = "idle" | "reading" | "matching" | "filling" | "paused" | "stopped" | "done" | "error";
interface Line { label: string; value: string; from: string; ok: boolean; note?: string }

const MS_PER_CHAR = 12;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const INPUT = "w-full rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[12.5px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 placeholder:text-white/30 focus:border-white/40";
const SOURCE_WORDS: Record<Fact["source"], string> = { plan: "from the plan", simulation: "from the simulation", you: "from your details" };

export default function FundFormAgent({ modifiers, areaName, year, summary, horizonYears }: FundFormAgentProps) {
  const [formId, setFormId] = useState(FUND_FORMS[0].id);
  const form = FUND_FORMS.find((f) => f.id === formId) ?? FUND_FORMS[0];
  const [org, setOrg] = useState("");
  const [orgType, setOrgType] = useState("Public agency or town council");
  const [contact, setContact] = useState("");
  const [email, setEmail] = useState("");
  const [share, setShare] = useState(60);

  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [reading, setReading] = useState<FormReading | null>(null);
  const [matches, setMatches] = useState<Match[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [matchedBy, setMatchedBy] = useState<"code" | "model" | null>(null);
  const [frameKey, setFrameKey] = useState(0);
  const [frameOpen, setFrameOpen] = useState(false);

  const frame = useRef<HTMLIFrameElement | null>(null);
  const logBox = useRef<HTMLDivElement | null>(null);
  const run = useRef({ id: 0, paused: false, stopped: false });

  const facts = useMemo(
    () => planFacts({ areaName, year, modifiers, summary, horizonYears, applicant: { organisation: org, contact, email, orgType }, grantShare: share / 100 }),
    [areaName, year, modifiers, summary, horizonYears, org, contact, email, orgType, share],
  );

  useEffect(() => () => { run.current.id++; run.current.stopped = true; }, []);
  useEffect(() => { logBox.current?.scrollTo({ top: logBox.current.scrollHeight }); }, [lines]);

  const loadFrame = () =>
    new Promise<Document | null>((resolve) => {
      setFrameOpen(true);
      setFrameKey((k) => k + 1);
      let tries = 0;
      const wait = async () => {
        while (tries++ < 80) {
          await sleep(150);
          const doc = frame.current?.contentDocument;
          if (doc && doc.readyState === "complete" && doc.location.pathname === form.path && doc.querySelector("input, select, textarea")) return resolve(doc);
        }
        resolve(null);
      };
      void wait();
    });

  const start = useCallback(async () => {
    const id = ++run.current.id;
    run.current.paused = false;
    run.current.stopped = false;
    const live = () => run.current.id === id && !run.current.stopped;
    setError("");
    setLines([]);
    setMatches([]);
    setReading(null);
    setMatchedBy(null);
    setPhase("reading");

    const doc = await loadFrame();
    if (!live()) return;
    if (!doc) {
      setError("the form did not open");
      setPhase("error");
      return;
    }
    const read = readForm(doc);
    setReading(read);
    if (!read.fields.length) {
      setError("no questions were found on the page");
      setPhase("error");
      return;
    }

    setPhase("matching");
    let got: Match[];
    try {
      const res = await fetch("/api/next/fund-form", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields: read.fields, facts }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data?.matches)) throw new Error(data?.error ?? "the answers could not be matched");
      recordGuard(data.guard);
      got = data.matches as Match[];
      setMatchedBy(data.mode === "model" ? "model" : "code");
    } catch (e) {
      if (run.current.id !== id) return;
      setError(e instanceof Error ? e.message : "the answers could not be matched");
      setPhase("error");
      return;
    }
    if (!live()) return;
    setMatches(got);
    setPhase("filling");

    const byKey = new Map(read.fields.map((f) => [f.key, f]));
    const factById = new Map(facts.map((f) => [f.id, f]));
    for (const m of got) {
      while (live() && run.current.paused) await sleep(120);
      if (!live()) break;
      const field = byKey.get(m.key);
      if (!field || !m.factId || m.value === null) continue;
      const fact = factById.get(m.factId);
      setCurrent(field.key);
      const el = controlsOf(doc, field.key)[0] as HTMLElement | undefined;
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      el?.setAttribute("style", `${el.getAttribute("style") ?? ""};outline:3px solid #F97216;outline-offset:2px`);
      el?.focus({ preventScroll: true });
      await sleep(220);
      let res = setField(doc, field, m.value, field.type === "select" || field.type === "radio" ? undefined : 0);
      if (res.ok && field.type !== "select" && field.type !== "radio") {
        const step = Math.max(1, Math.ceil(m.value.length / 60));
        for (let n = step; n < m.value.length && live(); n += step) {
          setField(doc, field, m.value, n);
          await sleep(MS_PER_CHAR * step);
        }
        res = setField(doc, field, m.value);
      }
      el?.style.removeProperty("outline");
      el?.style.removeProperty("outline-offset");
      if (run.current.id !== id) return;
      const reported = res.ok ? res.reported : reportField(doc, field);
      const shown = field.type === "select" || field.type === "radio" ? field.options?.find((o) => o.value === reported)?.label ?? reported : field.type === "textarea" ? `${reported.split(/\s+/).filter(Boolean).length} words` : reported;
      setLines((l) => [...l, { label: field.label, value: shown, from: `${SOURCE_WORDS[fact?.source ?? "plan"]}${m.by === "model" ? ", matched by the model" : ""}`, ok: res.ok && reported === m.value, ...(res.ok === false ? { note: res.reason } : {}) }]);
      await sleep(140);
    }
    setCurrent(null);
    if (run.current.id !== id) return;
    setPhase(run.current.stopped ? "stopped" : "done");
  }, [facts, form.path]); // eslint-disable-line react-hooks/exhaustive-deps

  const togglePause = () => {
    run.current.paused = !run.current.paused;
    setPhase(run.current.paused ? "paused" : "filling");
  };
  const stop = () => {
    run.current.stopped = true;
    run.current.paused = false;
    setPhase("stopped");
  };

  const active = phase === "reading" || phase === "matching" || phase === "filling" || phase === "paused";
  const toType = matches.filter((m) => m.value !== null).length;
  const left = reading ? reading.fields.map((f) => ({ f, m: matches.find((x) => x.key === f.key) })).filter(({ f, m }) => !m || m.value === null).map(({ f, m }) => ({ f, why: personOnly(f) ?? m?.left ?? "nothing in the plan answers this" })) : [];
  const planned = modifiers.length > 0;

  return (
    <div className="space-y-3 text-[12.5px] text-white/80">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-white/[0.06] text-white"><Bot size={14} aria-hidden /></span>
        <p className="leading-snug text-white/65">
          The agent opens a grant form, reads its HTML to find every question, gathers what the plan and the simulation already know, and types each answer in. It stops before Submit.
        </p>
      </div>

      {!planned ? (
        <p className="rounded-[4px] border border-line p-2.5 text-white/60">Add a change to the plan first. The application is built from it.</p>
      ) : (
        <div className="space-y-2">
          <label className="block">
            <span className="mb-1 block text-[11px] text-white/50">Fund</span>
            <select value={formId} onChange={(e) => setFormId(e.target.value)} disabled={active} className={INPUT}>
              {FUND_FORMS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <input value={org} onChange={(e) => setOrg(e.target.value)} disabled={active} maxLength={120} placeholder="Organisation" aria-label="Organisation" className={INPUT} />
            <select value={orgType} onChange={(e) => setOrgType(e.target.value)} disabled={active} aria-label="Organisation type" className={`${INPUT} col-span-2`}>
              {["Public agency or town council", "Private company", "Non-profit or community group", "School or university"].map((o) => <option key={o}>{o}</option>)}
            </select>
            <input value={contact} onChange={(e) => setContact(e.target.value)} disabled={active} maxLength={80} placeholder="Contact person" aria-label="Contact person" className={INPUT} />
            <input value={email} onChange={(e) => setEmail(e.target.value)} disabled={active} type="email" maxLength={120} placeholder="Contact email" aria-label="Contact email" className={INPUT} />
          </div>
          <label className="block">
            <span className="mb-1 flex justify-between text-[11px] text-white/50"><span>Share of the cost to ask for</span><span className="mono text-white/80">{share}%</span></span>
            <input type="range" min={10} max={100} step={5} value={share} onChange={(e) => setShare(Number(e.target.value))} disabled={active} className="w-full accent-current" aria-label="Share of the cost to ask for" />
          </label>

          <details className="rounded-[4px] border border-line p-2">
            <summary className="cursor-pointer text-[11.5px] text-white/60">What the agent knows ({facts.length} facts)</summary>
            <ul className="mt-2 space-y-1 text-[11.5px]">
              {facts.map((f) => (
                <li key={f.id} className="flex justify-between gap-3">
                  <span className="text-white/55">{f.label}</span>
                  <span className="mono max-w-[55%] truncate text-right text-white/85" title={f.value}>{f.kind === "long" ? `${f.value.split(/\s+/).length} words` : f.value}</span>
                </li>
              ))}
            </ul>
          </details>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void start()} disabled={active} className="v2-btn-primary">
              {active && phase !== "paused" ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Play size={13} aria-hidden />}
              {phase === "idle" ? "Fill the application" : active ? (phase === "reading" ? "Reading the form" : phase === "matching" ? "Matching answers" : "Filling") : "Fill it again"}
            </button>
            {(phase === "filling" || phase === "paused") && (
              <>
                <button type="button" onClick={togglePause} className="v2-btn">{phase === "paused" ? <Play size={13} aria-hidden /> : <Pause size={13} aria-hidden />}{phase === "paused" ? "Resume" : "Pause"}</button>
                <button type="button" onClick={stop} className="v2-btn"><Square size={13} aria-hidden />Stop</button>
              </>
            )}
            <a href={form.path} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11.5px] text-white/60 underline underline-offset-2">Open the form <ExternalLink size={11} aria-hidden /></a>
          </div>
        </div>
      )}

      {phase === "error" && <p role="alert" className="rounded-[4px] border border-red-300/40 bg-red-300/[0.06] p-2.5 text-red-100">Could not fill the form: {error}.</p>}

      {reading && (
        <div className="grid grid-cols-3 gap-1.5 text-center">
          <div className="rounded-[4px] border border-line px-1 py-1.5"><div className="mono text-[16px] text-white">{reading.fields.length}</div><div className="text-[10.5px] text-white/50">questions read</div></div>
          <div className="rounded-[4px] border border-line px-1 py-1.5"><div className="mono text-[16px] text-white">{toType}</div><div className="text-[10.5px] text-white/50">answered by plan</div></div>
          <div className="rounded-[4px] border border-line px-1 py-1.5"><div className="mono text-[16px] text-white">{matches.length ? left.length : "–"}</div><div className="text-[10.5px] text-white/50">left for you</div></div>
        </div>
      )}

      {frameOpen && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11.5px] text-white/60">
            <span className="inline-flex items-center gap-1.5" aria-live="polite">
              <FileSearch size={12} aria-hidden />
              {phase === "reading" ? "Reading the page's HTML" : phase === "matching" ? "Matching facts to questions" : phase === "paused" ? "Paused" : phase === "stopped" ? "Stopped by you" : `${lines.length} of ${toType} typed`}
            </span>
            {matchedBy && <span className="text-white/40">{matchedBy === "model" ? "Matched by a model, values from the plan" : "Matched by wording"}</span>}
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label="Answers typed" aria-valuemin={0} aria-valuemax={toType || 1} aria-valuenow={lines.length}>
            <div className="h-full bg-signal-300 transition-[width]" style={{ width: `${toType ? (lines.length / toType) * 100 : 0}%` }} />
          </div>
          <iframe key={frameKey} ref={frame} src={form.path} title={`${form.label} application form`} className="h-[440px] w-full rounded-[4px] border border-line bg-white" />
          <div ref={logBox} className="v2-scroll max-h-44 overflow-y-auto rounded-[4px] border border-line bg-white/[0.02] p-2" aria-label="What the agent typed">
            {lines.length === 0 ? (
              <p className="text-[11.5px] text-white/40">{current ? "Typing." : "Nothing typed yet."}</p>
            ) : (
              <ol className="space-y-1 text-[11.5px] leading-snug">
                {lines.map((l, i) => (
                  <li key={i} className="flex gap-1.5">
                    <span className="mono w-4 shrink-0 text-right text-white/35">{i + 1}</span>
                    <span className={l.ok ? "text-white/80" : "text-amber-200"}>
                      <span className="text-white">{l.label}</span>: {l.value} <span className="text-white/45">({l.from})</span>{l.note ? ` – ${l.note}` : ""}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}

      {phase === "done" && reading && (
        <div className="space-y-2 rounded-[4px] border border-line bg-white/[0.03] p-3">
          <p className="flex items-center gap-1.5 text-[13px] font-medium text-white"><CheckCircle2 size={14} className="text-signal-300" aria-hidden /> {lines.filter((l) => l.ok).length} answers typed. Stopped before “{reading.submitLabel ?? "Submit"}”.</p>
          {left.length > 0 && (
            <>
              <p className="text-[11.5px] text-white/55">Yours to complete:</p>
              <ul className="space-y-1 text-[12px] leading-snug">
                {left.map(({ f, why }) => (
                  <li key={f.key} className="flex gap-2">
                    <span aria-hidden className="mt-[3px] h-3 w-3 shrink-0 rounded-[2px] border border-white/40" />
                    <span><span className="text-white">{f.label}</span>{f.required ? " *" : ""} <span className="text-white/50">– {why}</span></span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {phase === "stopped" && <p className="rounded-[4px] border border-line p-2.5 text-white/65">Stopped before the form was finished. Nothing was sent.</p>}
    </div>
  );
}

export type { FormField };
