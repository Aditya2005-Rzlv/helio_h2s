"use client";

// The number check, made visible. Every time a route checks model-written text against the facts
// it returns a `guard` record; this lists them. One summary line (figures checked, texts replaced
// with code text) that opens into the list: which feature, when, whose text was used, how many
// figures the model's text contained and which values were not in the facts.
//
// The list only reports checks that ran in this browser tab since the page loaded.

import { useId, useState } from "react";
import { ChevronDown, ChevronRight, ShieldAlert, ShieldCheck } from "lucide-react";
import { guardFeatureLabel, type GuardFact, type GuardReason } from "@/lib/next/guard";
import { recordedLabel } from "./RecordedTag";
import { clearGuardLog, guardTotals, useGuardLog, type GuardLogEntry } from "@/lib/next/guardLog";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-300";

const REASON_TEXT: Record<GuardReason, string> = {
  numbers: "a figure was not in the facts",
  rules: "the text broke another rule of this feature",
  empty: "the model returned no text",
  format: "the model's reply could not be read",
  timeout: "the model did not answer in time",
  unavailable: "no model is configured",
  error: "the model request failed",
};

const fmtNumber = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 6 });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** What happened, in words: the outcome never rests on colour alone. */
function outcome(e: GuardLogEntry): { text: string; warn: boolean } {
  if (e.replaced) return { text: e.source === "model" ? "Model text used, part replaced with code text" : "Model text replaced with code text", warn: true };
  if (e.source === "code") return { text: "Code text used", warn: false };
  if (e.figuresUnsupported > 0 || (e.missing?.length ?? 0) > 0) return { text: "Model text shown with a warning", warn: true };
  return { text: "Model text used", warn: false };
}

function Facts({ facts }: { facts: GuardFact[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mt-1">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className={`inline-flex items-center gap-1 rounded-[3px] text-[10.5px] text-white/50 underline underline-offset-2 hover:text-white/80 ${FOCUS}`}>
        {open ? "Hide" : "Show"} the {plural(facts.length, "fact", "facts")} the text was checked against
      </button>
      {open && (
        <table id={id} className="mt-1 w-full text-left text-[10.5px] leading-snug text-white/70">
          <thead>
            <tr className="text-white/45">
              <th scope="col" className="py-0.5 pr-2 font-normal">Fact</th>
              <th scope="col" className="py-0.5 pr-2 text-right font-normal">Value</th>
              <th scope="col" className="py-0.5 font-normal">Basis</th>
            </tr>
          </thead>
          <tbody>
            {facts.map((f, i) => (
              <tr key={`${i}:${f.label}`} className="border-t border-line align-top">
                <td className="py-0.5 pr-2">{f.label}</td>
                <td className="mono whitespace-nowrap py-0.5 pr-2 text-right">{fmtNumber(f.value)}{f.unit ? ` ${f.unit}` : ""}</td>
                <td className="py-0.5">{f.basis ?? "not stated"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Entry({ e }: { e: GuardLogEntry }) {
  const o = outcome(e);
  const noModelText = e.source === "code" && !e.replaced;
  return (
    <li className="border-t border-line py-1.5 first:border-t-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <span className="text-[11.5px] text-white/85">
          {guardFeatureLabel(e.feature)}
          {e.detail ? <span className="text-white/50"> · {e.detail}</span> : null}
        </span>
        <time dateTime={e.at} className="mono text-[10px] text-white/40">{timeOf(e.at)}</time>
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] leading-snug">
        <span className={`mono inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider ${o.warn ? "border-warn-400/40 text-warn-300" : "border-signal-400/30 text-signal-300"}`}>
          {o.warn ? <ShieldAlert size={10} aria-hidden /> : <ShieldCheck size={10} aria-hidden />}
          {o.text}
        </span>
        {e.recorded && (
          <span title="This model response was recorded earlier and replayed for an identical request. No model was called just now." className="mono inline-flex items-center rounded-[3px] border border-line px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider text-white/60">
            {recordedLabel(e.recorded.at)}
          </span>
        )}
        <span className="text-white/60">
          {noModelText ? "No model text to check" : `${plural(e.figuresChecked, "figure", "figures")} checked, ${e.figuresUnsupported} not in the facts`}
          {e.reason ? ` (${REASON_TEXT[e.reason]})` : ""}
        </span>
      </div>
      {e.unsupported.length > 0 && (
        <div className="mono mt-0.5 text-[10.5px] text-warn-300">
          Not in the facts: {e.unsupported.map(fmtNumber).join(", ")}
          {e.figuresUnsupported > e.unsupported.length ? ` and ${e.figuresUnsupported - e.unsupported.length} more` : ""}
        </div>
      )}
      {e.missing && e.missing.length > 0 && <div className="mono mt-0.5 text-[10.5px] text-warn-300">Missing from the text: {e.missing.map(fmtNumber).join(", ")}</div>}
      {e.facts && e.facts.length > 0 && <Facts facts={e.facts} />}
    </li>
  );
}

export default function GuardrailLog({ className = "", defaultOpen = false }: { className?: string; defaultOpen?: boolean }) {
  const log = useGuardLog();
  const [open, setOpen] = useState(defaultOpen);
  const listId = useId();
  const totals = guardTotals(log);
  const flagged = totals.replaced > 0 || totals.figuresUnsupported > 0;

  return (
    <section aria-label="Number check log" className={`rounded-[4px] border border-line bg-ink-1/60 ${className}`}>
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((o) => !o)}
          className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-[3px] text-left text-[11px] text-white/75 hover:text-white ${FOCUS}`}
        >
          {open ? <ChevronDown size={12} className="shrink-0 text-white/45" aria-hidden /> : <ChevronRight size={12} className="shrink-0 text-white/45" aria-hidden />}
          {flagged ? <ShieldAlert size={12} className="shrink-0 text-warn-300" aria-hidden /> : <ShieldCheck size={12} className="shrink-0 text-signal-300" aria-hidden />}
          <span aria-live="polite" aria-atomic="true" className="min-w-0">
            Figures checked: <span className="mono text-white/90">{totals.figuresChecked}</span>
            <span className="text-white/35"> · </span>
            replaced with code text: <span className={`mono ${totals.replaced > 0 ? "text-warn-300" : "text-white/90"}`}>{totals.replaced}</span>
          </span>
          <span className="sr-only">{open ? "Hide the list of checks" : "Show the list of checks"}</span>
        </button>
        {open && log.length > 0 && (
          <button type="button" onClick={clearGuardLog} className={`v2-btn !h-6 !px-2 !text-[10.5px] ${FOCUS}`}>
            Clear
          </button>
        )}
      </div>

      {open && (
        <div id={listId} className="border-t border-line px-2.5 pb-2 pt-1">
          {log.length === 0 ? (
            <p className="py-1 text-[10.5px] leading-snug text-white/50">
              No model-written text has been checked yet. When a briefing, statement, answer, caption or translation is written by the model, its numbers are checked against the facts and the result is listed here.
            </p>
          ) : (
            <>
              <p className="py-1 text-[10.5px] leading-snug text-white/50">
                {plural(totals.checks, "check", "checks")} since this page loaded, newest first.
                {totals.withoutModel > 0 ? ` In ${totals.withoutModel}, the model produced no text and the code text was used as written.` : ""}
                {" "}The check traces figures to the facts the model was given; it does not test whether those facts are right.
              </p>
              <ul className="max-h-72 overflow-y-auto pr-1">
                {log.map((e) => (
                  <Entry key={e.seq} e={e} />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}
