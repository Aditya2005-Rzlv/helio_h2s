"use client";

// Ask a building: question in, an answer built only from this building's facts, with the fields
// it used shown underneath. Numbers in the answer are checked against those facts on the server.

import { useEffect, useState } from "react";
import { HelpCircle, Loader2, ShieldCheck, ShieldAlert } from "lucide-react";
import { Label } from "@/components/v2/ui";
import type { BuildingFact } from "@/lib/next/askBuilding";
import { recordGuard } from "@/lib/next/guardLog";
import RecordedTag, { readRecorded } from "./RecordedTag";

interface Answer {
  answer: string;
  fieldsUsed: string[];
  source: "gemini" | "facts";
  check: { ok: boolean; problems: string[] };
  note?: string;
  facts: BuildingFact[];
  /** The route's number-check record; `recorded` is set when the model text was a recorded response. */
  guard?: { recorded?: { at: string } };
}

const QUICK = ["How tall is it?", "How much solar fits on the roof?", "How energy-efficient is it?"];

export default function AskBuilding({ building }: { building: { lng: number; lat: number; height: number; footprintM2: number; hdb?: boolean; areaName: string; bca?: { name?: string; type?: string; euiLatest?: number; euiYear?: string; certificate?: string } | null } }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [a, setA] = useState<Answer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setA(null);
    setErr(null);
  }, [building.lng, building.lat]);

  const ask = async (text?: string) => {
    const question = (text ?? q).trim();
    if (question.length < 2 || busy) return;
    setQ(question);
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch("/api/next/ask-building", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question, building }) });
      const d = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
      if (d.error) setErr(d.error);
      else {
        recordGuard(d.guard);
        setA(d);
      }
    } catch {
      setErr("Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 rounded-[4px] border border-line p-2.5">
      <Label className="mb-2 flex items-center gap-1.5"><HelpCircle size={11} aria-hidden /> Ask about this building</Label>
      <div className="flex gap-1.5">
        <input value={q} maxLength={300} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ask()} placeholder="How tall is it? Could it hold solar?" aria-label="Question about this building" className="flex-1 h-8 rounded-[4px] bg-ink-1 border border-line px-2 text-[12px] text-white placeholder:text-white/30 outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-signal-300/50" />
        <button type="button" onClick={() => ask()} disabled={busy || q.trim().length < 2} aria-busy={busy} aria-label={busy ? "Asking, please wait" : undefined} className="v2-btn-primary !h-8">{busy ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : "Ask"}</button>
      </div>
      {!a && !err && (
        <div className="flex flex-wrap gap-1 mt-2">
          {QUICK.map((x) => (
            <button key={x} type="button" onClick={() => ask(x)} className="rounded-[3px] border border-line px-1.5 py-0.5 text-[10.5px] text-white/55 hover:text-white hover:border-white/30">{x}</button>
          ))}
        </div>
      )}
      {err && <div role="alert" className="mt-2 text-[11.5px] text-warn-300">{err}</div>}
      <div role="status" className="sr-only">{busy ? "Looking up the answer." : ""}</div>
      {a && (
        <div className="mt-2.5" aria-live="polite">
          <p className="text-[12px] text-white/85 leading-snug">{a.answer}</p>
          <div className="mt-1.5 flex items-center gap-1.5 mono text-[9.5px] text-white/45">
            {a.check.ok ? <ShieldCheck size={11} className="text-signal-300" aria-hidden /> : <ShieldAlert size={11} className="text-warn-300" aria-hidden />}
            {a.source === "gemini" ? "Written by Gemini from the facts below · numbers checked" : "Assembled by code from the facts below"}
          </div>
          <RecordedTag recorded={readRecorded(a.guard?.recorded)} className="mt-1 block" />
          {a.note && <div className="mt-1 text-[10.5px] text-white/45 leading-snug">{a.note}</div>}
          {!a.check.ok && a.check.problems.map((p) => <div key={p} className="mt-1 text-[10.5px] text-warn-300 leading-snug">{p}</div>)}
          <div className="mt-2">
            <div className="mono text-[9.5px] uppercase tracking-wider text-white/35 mb-1">Facts used</div>
            {a.fieldsUsed.length === 0 ? (
              <div className="text-[10.5px] text-white/40">None — the question is outside what HELIOS holds on this building.</div>
            ) : (
              <table className="w-full text-[10.5px]">
                <tbody>
                  {a.facts.filter((f) => a.fieldsUsed.includes(f.field)).map((f) => (
                    <tr key={f.field} className="border-t border-line/60">
                      <td className="py-1 text-white/55">{f.label}</td>
                      <td className="py-1 text-right mono text-white/85">{typeof f.value === "boolean" ? (f.value ? "yes" : "no") : typeof f.value === "number" ? f.value.toLocaleString("en-SG") : f.value}{f.unit ? ` ${f.unit}` : ""}</td>
                      <td className="py-1 pl-2 text-right text-white/35">{f.basis}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <details className="mt-1.5">
              <summary className="cursor-pointer text-[10.5px] text-white/40 hover:text-white/70">All {a.facts.length} facts HELIOS holds and their sources</summary>
              <ul className="mt-1 space-y-0.5">
                {a.facts.map((f) => (
                  <li key={f.field} className="text-[10px] text-white/45 leading-snug">{f.label}: <span className="text-white/70">{String(f.value)}{f.unit ? ` ${f.unit}` : ""}</span> — {f.basis}; {f.source}</li>
                ))}
              </ul>
            </details>
          </div>
        </div>
      )}
    </div>
  );
}
