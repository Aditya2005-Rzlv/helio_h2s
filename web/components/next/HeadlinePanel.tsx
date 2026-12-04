"use client";

// Headline to simulation: paste a news headline, check how it was read, then run it.
// A headline can only become a Singapore food import cut or one of the city shock presets.
// Nothing runs until the person confirms the reading, and every field can be edited first.

import RecordedTag, { readRecorded, recordedLabel, type RecordedMark } from "./RecordedTag";
import { useMemo, useState } from "react";
import { Loader2, Newspaper, Play, Plus, X } from "lucide-react";
import { Label } from "@/components/v2/ui";
import { SHOCK_PRESETS } from "@/lib/compass/flow/scenario";
import { SG_CATEGORIES, SG_CATEGORY_IDS, SG_PRESETS, simulateSgShock, type SgCategoryId, type SgCut, type SgShockResult } from "@/lib/food/sgImports";
import {
  EXAMPLE_HEADLINES, NEWS_AGENT, agentSteps, MAX_CUTS, MAX_HEADLINE_CHARS, MAX_WEEKS, NOT_UNDERSTOOD,
  describeParsed, parseHeadlineLocally, sourcesFor, validateParsed, type ParsedHeadline,
} from "@/lib/next/headline";

export interface HeadlinePanelProps {
  onCityShocks?: (presetIds: string[]) => void;
  onFoodCuts?: (cuts: SgCut[]) => void;
}

/** One cut as typed in the form. Share and weeks stay text so a half-typed number is not lost. */
interface Row { category: SgCategoryId; source: string; pct: string; weeks: string }
interface Draft { kind: "food" | "city"; cityId: string; rows: Row[]; confidence: number }
interface Reading { source: "gemini" | "rules"; note?: string; /** Set when the model answer was a recorded response replayed for an identical request. */ recorded?: RecordedMark | null }
type Ran = { kind: "food"; result: SgShockResult; readAs: string } | { kind: "city"; label: string; sent: boolean };

const FIELD = "rounded-[4px] border border-line bg-ink-1/60 px-2 py-1 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-signal-300/50";
const rowOf = (c: SgCut): Row => ({ category: c.category, source: c.source, pct: String(Math.round(c.cutShare * 100)), weeks: String(c.weeks) });
const draftOf = (p: ParsedHeadline): Draft =>
  p.kind === "city"
    ? { kind: "city", cityId: p.presetId, rows: SG_PRESETS[0].cuts.map(rowOf), confidence: p.confidence }
    : { kind: "food", cityId: SHOCK_PRESETS[0].id, rows: p.cuts.map(rowOf), confidence: p.confidence };
const parsedOf = (d: Draft): ParsedHeadline | null =>
  validateParsed(
    d.kind === "city"
      ? { kind: "city", presetId: d.cityId, confidence: d.confidence }
      : { kind: "food", cuts: d.rows.map((r) => ({ category: r.category, source: r.source, cutShare: Number(r.pct) / 100, weeks: Number(r.weeks) })), confidence: d.confidence },
  );
const n1 = (v: number) => (Math.round(v * 10) / 10).toLocaleString("en-SG");

export default function HeadlinePanel({ onCityShocks, onFoodCuts }: HeadlinePanelProps) {
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [reading, setReading] = useState<Reading | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [ran, setRan] = useState<Ran | null>(null);

  const parsed = useMemo(() => (draft ? parsedOf(draft) : null), [draft]);
  const edit = (patch: Partial<Draft>) => {
    setRan(null);
    setDraft((d) => (d ? { ...d, ...patch } : d));
  };
  const editRow = (i: number, patch: Partial<Row>) => {
    if (!draft) return;
    edit({
      rows: draft.rows.map((r, j) => {
        if (j !== i) return r;
        const next = { ...r, ...patch };
        // A new food keeps the source only if that food also comes from it.
        if (patch.category && !sourcesFor(next.category).some((s) => s.id === next.source)) next.source = sourcesFor(next.category)[0].id;
        return next;
      }),
    });
  };

  const read = async (value = text) => {
    const headline = value.replace(/\s+/g, " ").trim();
    if (!headline || loading) return;
    setLoading(true);
    setRan(null);
    setMessage(null);
    let p: ParsedHeadline | null = null;
    let info: Reading;
    try {
      const res = await fetch("/api/next/headline", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: headline }) });
      const j = await res.json();
      if (!res.ok) throw new Error(typeof j?.error === "string" ? j.error : "failed");
      // The server already cleaned the reading. It is cleaned again here before it reaches the form.
      p = validateParsed(j?.parsed);
      info = { source: j?.source === "gemini" ? "gemini" : "rules", note: typeof j?.note === "string" ? j.note : undefined, recorded: readRecorded(j?.recorded) };
    } catch {
      p = parseHeadlineLocally(headline);
      info = { source: "rules", note: "the server could not be reached, so keywords were used in this browser" };
    }
    setReading(info);
    setDraft(p ? draftOf(p) : null);
    if (!p) setMessage(info.recorded ? `${NOT_UNDERSTOOD} (${recordedLabel(info.recorded.at)})` : NOT_UNDERSTOOD);
    setLoading(false);
  };

  const runIt = () => {
    if (!parsed) return;
    if (parsed.kind === "food") {
      setRan({ kind: "food", result: simulateSgShock({ cuts: parsed.cuts }), readAs: describeParsed(parsed) });
      onFoodCuts?.(parsed.cuts);
    } else {
      setRan({ kind: "city", label: SHOCK_PRESETS.find((s) => s.id === parsed.presetId)?.label ?? parsed.presetId, sent: Boolean(onCityShocks) });
      onCityShocks?.([parsed.presetId]);
    }
  };

  return (
    <div className="space-y-3 text-[12px] text-white/80">
      <div>
        <Label>{NEWS_AGENT} · the news agent</Label>
        <div className="mt-0.5 text-[11px] leading-snug text-white/50">Paste a news headline. {NEWS_AGENT} reads it as a food import cut or a city shock, checks its own reading, shows it to you, and runs it once you agree.</div>
      </div>

      <ol aria-label={`What ${NEWS_AGENT} is doing`} className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {agentSteps({ loading, reader: reading?.source ?? null, understood: Boolean(parsed), readAs: parsed ? describeParsed(parsed) : undefined, ran: ran ? (ran.kind === "food" ? ran.readAs : ran.label) : null }).map((st, i) => (
          <li key={st.id} title={st.detail} className={`rounded-[4px] border px-2 py-1.5 leading-snug ${st.state === "now" ? "border-signal-300/60 bg-signal-400/10" : st.state === "done" ? "border-line bg-white/[0.04]" : st.state === "stopped" ? "border-warn-400/40 bg-warn-400/5" : "border-line opacity-55"}`}>
            <div className="text-[11.5px] text-white">{i + 1}. {st.label}</div>
            <div className="mono text-[9.5px] uppercase tracking-wider text-white/45">{st.by} · {st.state === "now" ? "now" : st.state === "done" ? "done" : st.state === "stopped" ? "stopped" : "waiting"}</div>
          </li>
        ))}
      </ol>

      <div className="space-y-1.5">
        <textarea
          className={`${FIELD} block w-full resize-none leading-snug`}
          rows={2}
          maxLength={MAX_HEADLINE_CHARS}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void read();
            }
          }}
          placeholder="Type or paste a headline"
          aria-label="News headline"
        />
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-[10.5px] text-white/40">Try:</span>
          {EXAMPLE_HEADLINES.map((h) => (
            <button key={h} type="button" className="v2-btn !h-auto whitespace-normal py-1 text-left leading-snug" onClick={() => { setText(h); void read(h); }}>
              {h}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="v2-btn-primary" onClick={() => void read()} disabled={loading || !text.trim()}>
            {loading ? <Loader2 size={13} className="mr-1 inline animate-spin motion-reduce:animate-none" /> : <Newspaper size={13} className="mr-1 inline" />} Read it
          </button>
          <span className="mono text-[10px] text-white/35">{text.length}/{MAX_HEADLINE_CHARS}</span>
        </div>
      </div>

      <div aria-live="polite">
        {message && !draft && <div className="rounded-[4px] border border-line bg-white/[0.03] px-2.5 py-2 text-[11.5px] leading-snug text-white/75">{message}</div>}
      </div>

      {draft && (
        <div className="space-y-2.5 rounded-[4px] border border-line bg-white/[0.02] p-2.5">
          <div className="flex items-start justify-between gap-2">
            <Label>Check the reading</Label>
            {reading && (
              <span className="mono shrink-0 rounded-[3px] border border-line px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider text-white/50" title={reading.note ? `Why: ${reading.note}.` : undefined}>
                {reading.source === "gemini" ? "read by Gemini, checked by code" : "read by keywords"} · {Math.round(draft.confidence * 100)}% sure
              </span>
            )}
          </div>
          {reading?.note && <div className="text-[10.5px] leading-snug text-white/40">Note: {reading.note}.</div>}
          <RecordedTag recorded={reading?.recorded} className="block" />

          <div className="text-[12px] leading-snug text-white">{parsed ? describeParsed(parsed) : `Some values are outside what can be run. A share must be 1 to 100% and a length 1 to ${MAX_WEEKS} weeks.`}</div>

          <label className="flex items-center justify-between gap-2 text-[11px] text-white/60">
            Type of event
            <select className={FIELD} value={draft.kind} onChange={(e) => edit({ kind: e.target.value as Draft["kind"] })}>
              <option value="food">Food import cut</option>
              <option value="city">City shock</option>
            </select>
          </label>

          {draft.kind === "city" ? (
            <label className="flex items-center justify-between gap-2 text-[11px] text-white/60">
              Shock
              <select className={FIELD} value={draft.cityId} onChange={(e) => edit({ cityId: e.target.value })}>
                {SHOCK_PRESETS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
          ) : (
            <>
              <label className="flex items-center justify-between gap-2 text-[11px] text-white/60">
                Test
                <select
                  className={`${FIELD} min-w-0 max-w-[70%]`}
                  value={parsed?.kind === "food" && parsed.presetId ? parsed.presetId : "custom"}
                  onChange={(e) => {
                    const p = SG_PRESETS.find((x) => x.id === e.target.value);
                    if (p) edit({ rows: p.cuts.map(rowOf) });
                  }}
                >
                  <option value="custom">Custom cut</option>
                  {SG_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <div className="space-y-1.5">
                {draft.rows.map((r, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-1.5 rounded-[4px] border border-line bg-ink-1/40 p-1.5">
                    <select className={FIELD} value={r.category} onChange={(e) => editRow(i, { category: e.target.value as SgCategoryId })} aria-label="Food">
                      {SG_CATEGORY_IDS.map((id) => <option key={id} value={id}>{SG_CATEGORIES[id].label}</option>)}
                    </select>
                    <select className={FIELD} value={r.source} onChange={(e) => editRow(i, { source: e.target.value })} aria-label="Source">
                      {sourcesFor(r.category).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                    <label className="inline-flex items-center gap-1 text-[11px] text-white/55">
                      <input className={`${FIELD} mono w-14`} type="number" min={1} max={100} step={1} value={r.pct} onChange={(e) => editRow(i, { pct: e.target.value })} aria-label="Share that stops, percent" />% stops
                    </label>
                    <label className="inline-flex items-center gap-1 text-[11px] text-white/55">
                      for
                      <input className={`${FIELD} mono w-14`} type="number" min={1} max={MAX_WEEKS} step={1} value={r.weeks} onChange={(e) => editRow(i, { weeks: e.target.value })} aria-label="Length in weeks" />
                      weeks
                    </label>
                    {draft.rows.length > 1 && (
                      <button type="button" className="v2-btn ml-auto" onClick={() => edit({ rows: draft.rows.filter((_, j) => j !== i) })} aria-label="Remove this cut">
                        <X size={12} />
                      </button>
                    )}
                  </div>
                ))}
                {draft.rows.length < MAX_CUTS && (
                  <button type="button" className="v2-btn" onClick={() => edit({ rows: [...draft.rows, { category: "vegetables", source: sourcesFor("vegetables")[0].id, pct: "50", weeks: "4" }] })}>
                    <Plus size={12} /> Add a cut
                  </button>
                )}
              </div>
            </>
          )}

          <button type="button" className="v2-btn-primary" onClick={runIt} disabled={!parsed}>
            <Play size={12} className="mr-1 inline" /> Run it
          </button>
        </div>
      )}

      {ran?.kind === "city" && (
        <div className="rounded-[4px] border border-signal-300/30 bg-signal-300/[0.06] px-2.5 py-2 text-[11.5px] leading-snug text-white/85" aria-live="polite">
          {ran.sent ? `${ran.label} was sent to the simulation as a shock.` : `${ran.label} is ready, but this screen has no simulation to send it to.`}
        </div>
      )}

      {ran?.kind === "food" && (
        <div className="space-y-2 rounded-[4px] border border-line bg-white/[0.02] p-2.5" aria-live="polite">
          <div className="flex items-start justify-between gap-2">
            <Label>Result</Label>
            <span className="mono shrink-0 rounded-[3px] border border-warn-400/30 px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider text-warn-300">stress test, not a forecast</span>
          </div>
          <div className="text-[11.5px] leading-snug text-white/85">{ran.readAs}</div>
          <div className="text-[10.5px] leading-snug text-white/45">Share of normal supply that stops arriving while the cut lasts.</div>
          <div className="space-y-1.5">
            {ran.result.categories.map((c) => (
              <div key={c.id}>
                <div className="flex items-baseline justify-between gap-2 text-[11px]">
                  <span className="text-white/75">{c.label}</span>
                  <span className="mono text-white">
                    {c.gapPct > 0 ? `${n1(c.gapPct)}% gap` : "no gap"}
                    {c.gapPct > 0 && <span className="text-white/45"> · {c.bufferCoversCut ? "buffer lasts" : `buffer short by ${n1(c.weeksShort)} wk`}</span>}
                  </span>
                </div>
                <div className="mt-0.5 h-2 w-full overflow-hidden rounded-[2px] bg-white/[0.06]" role="img" aria-label={`${c.label}: ${n1(c.gapPct)} percent of normal supply missing`}>
                  <div className="h-full rounded-[2px]" style={{ width: `${Math.min(100, c.gapPct)}%`, background: c.bufferCoversCut ? "#fcd34d" : "#f87171" }} />
                </div>
              </div>
            ))}
          </div>
          <ul className="space-y-1 text-[11.5px] leading-snug text-white/80">
            {ran.result.explanation.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
