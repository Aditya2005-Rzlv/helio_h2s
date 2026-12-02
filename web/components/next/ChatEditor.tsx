"use client";

// Chat editing: say what to change; the plan changes on the map. Gemini (or the keyword reader)
// chooses a tool; code finds the place, builds the change and writes the reply — so every size
// and cost in a reply was computed, not generated. Every edit can be undone.

import { readRecorded, recordedLabel } from "./RecordedTag";
import { useEffect, useMemo, useRef, useState } from "react";
import { Send, Undo2, Redo2, Loader2, Mic, MicOff, MessageSquare } from "lucide-react";
import type { WorldModifier } from "@/lib/compass/world/types";
import { runCalls, type ChatContext, type ChatShock, type ChatState, type Place, type ToolCall } from "@/lib/next/chat";
import { kindOf } from "@/lib/next/kinds";
import type { LngLat } from "@/lib/next/geo";

interface Line {
  who: "you" | "helios";
  text: string;
  ok?: boolean;
  tag?: string;
}

const EXAMPLES = ["Add a cycle lane from Jurong East to Chinese Garden", "Plant trees near the bus interchange", "Make it twice as long", "Add a heatwave in 2029", "Undo"];

export default function ChatEditor({
  areaId, areaName, areaCentre, modifiers, shocks, year, selectedId, selectedBuilding, startYear, endYear, money, allowSpeculative, voiceInput, buildings, placement,
  onApply, onUndo, onRedo, canUndo, canRedo, onLookAt, onYear, onSelect,
}: {
  areaId: string;
  areaName: string;
  areaCentre: LngLat;
  modifiers: WorldModifier[];
  shocks: ChatShock[];
  year: number;
  selectedId: string | null;
  selectedBuilding: LngLat | null;
  startYear: number;
  endYear: number;
  money: (usd: number) => string;
  allowSpeculative: boolean;
  /** Named buildings a roof change can be placed on. */
  buildings?: ChatContext["buildings"];
  /** Placement screen run on each new change. */
  placement?: ChatContext["placement"];
  /** Show a microphone button (browser speech recognition). */
  voiceInput?: boolean;
  onApply: (modifiers: WorldModifier[], shocks: ChatShock[]) => void;
  onUndo: () => boolean;
  onRedo: () => boolean;
  canUndo: boolean;
  canRedo: boolean;
  onLookAt: (pos: LngLat) => void;
  onYear: (y: number) => void;
  onSelect: (id: string | null) => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [places, setPlaces] = useState<Place[]>([]);
  const [listening, setListening] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const rec = useRef<any>(null);

  // Stations and bus stops of this area (LTA world) — the names the planner can refer to.
  useEffect(() => {
    setPlaces([]);
    fetch(`/api/district/${areaId}`)
      .then((r) => (r.ok ? r.json() : { nodes: [] }))
      .then((d) => setPlaces((d.nodes ?? []).filter((n: any) => n.name && n.lat && n.lng).map((n: any) => ({ name: n.name, type: n.type === "TRAIN" ? "station" : "bus_stop", pos: [n.lng, n.lat] as LngLat }))))
      .catch(() => {});
  }, [areaId]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [lines]);

  const ctx: ChatContext = useMemo(() => ({ areaName, areaCentre, places, selectedBuilding, startYear, endYear, money, allowSpeculative, buildings, placement }), [areaName, areaCentre, places, selectedBuilding, startYear, endYear, money, allowSpeculative, buildings, placement]);

  // The fine-tuned small model is offered only where the server says one is running.
  const [smallThere, setSmallThere] = useState(false);
  const [useSmall, setUseSmall] = useState(false);
  useEffect(() => {
    fetch("/api/next/chat").then((r) => (r.ok ? r.json() : null)).then((d) => setSmallThere(!!d?.smallReader)).catch(() => {});
  }, []);

  const send = async (raw?: string) => {
    const t = (raw ?? text).trim();
    if (t.length < 2 || busy) return;
    setText("");
    setBusy(true);
    setLines((l) => [...l, { who: "you", text: t }]);
    try {
      const r = await fetch("/api/next/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: t,
          ...(useSmall ? { reader: "small" } : {}),
          context: { areaName, year, selectedId, places: places.map((p) => p.name), changes: modifiers.map((m) => ({ id: m.id, label: m.label, kind: kindOf(m), builtYear: m.metadata.builtYear })), shocks: shocks.map((s) => s.presetId) },
        }),
      });
      const d = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
      if (d.error) {
        setLines((l) => [...l, { who: "helios", ok: false, text: `Couldn't read that (${d.error}).` }]);
        return;
      }
      // A recorded response (replayed for an identical request) is labelled on every line it produced.
      const recorded = readRecorded(d.recorded);
      const tag = `${d.source === "gemini" ? "Gemini chose the action · code did the rest" : d.source === "small" ? `Our fine-tuned small model${d.ms ? ` · ${d.ms} ms` : ""} · code did the rest` : d.source === "trained" ? "Small trained reader (no Gemini) · code did the rest" : "Keyword reader (no model)"}${recorded ? ` · ${recordedLabel(recorded.at)}` : ""}`;
      const calls: ToolCall[] = d.calls ?? [];
      if (!calls.length) {
        setLines((l) => [...l, { who: "helios", ok: false, tag, text: d.reply ?? "I didn't find an edit in that. Try: “add trees near <a station>”, “move it to …”, “make it twice as long”, “remove the bus stop”, “undo”." }]);
        return;
      }
      const state: ChatState = { modifiers, shocks, year, selectedId };
      const run = runCalls(calls, state, ctx);
      const out: Line[] = run.lines.map((x) => ({ who: "helios", text: x.text, ok: x.ok, tag }));
      if (run.changed) onApply(run.state.modifiers, run.state.shocks);
      if (run.state.year !== year) onYear(run.state.year);
      if (run.state.selectedId !== selectedId) onSelect(run.state.selectedId);
      if (run.lookAt) onLookAt(run.lookAt);
      for (let i = 0; i < Math.abs(run.historySteps); i++) {
        const done = run.historySteps < 0 ? onUndo() : onRedo();
        out.push({ who: "helios", ok: done, tag, text: done ? (run.historySteps < 0 ? "Undone." : "Redone.") : run.historySteps < 0 ? "Nothing to undo." : "Nothing to redo." });
      }
      if (d.note) out.push({ who: "helios", text: d.note, tag: "note" });
      setLines((l) => [...l, ...out]);
    } catch {
      setLines((l) => [...l, { who: "helios", ok: false, text: "Couldn't reach the server. Nothing was changed." }]);
    } finally {
      setBusy(false);
    }
  };

  const toggleMic = () => {
    const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    if (!SR) {
      setLines((l) => [...l, { who: "helios", ok: false, text: "This browser has no speech recognition. Type the instruction instead." }]);
      return;
    }
    if (listening) {
      rec.current?.stop();
      return;
    }
    const r = new SR();
    r.lang = "en-SG";
    r.interimResults = false;
    r.onresult = (e: any) => setText(e.results?.[0]?.[0]?.transcript ?? "");
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    setListening(true);
    r.start();
  };
  useEffect(() => () => rec.current?.stop?.(), []);

  return (
    <div className="rounded-[4px] border border-line bg-ink-0/40">
      <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-line">
        <span className="flex items-center gap-1.5 text-[11.5px] text-white/80"><MessageSquare size={12} className="text-signal-300" aria-hidden /> Edit by chat</span>
        <span className="flex items-center gap-1">
          {smallThere && (
            <label className="mr-1 flex items-center gap-1 text-[10.5px] text-white/60" title="Read instructions with the small model we fine-tuned, instead of Gemini">
              <input type="checkbox" checked={useSmall} onChange={(e) => setUseSmall(e.target.checked)} className="h-3 w-3 accent-current" /> Our small model
            </label>
          )}
          <button type="button" onClick={() => { const ok = onUndo(); setLines((l) => [...l, { who: "helios", ok, text: ok ? "Undone." : "Nothing to undo." }]); }} disabled={!canUndo} title="Undo the last edit" aria-label="Undo" className="h-6 w-6 flex items-center justify-center rounded-[3px] text-white/60 hover:text-white disabled:opacity-25"><Undo2 size={13} aria-hidden /></button>
          <button type="button" onClick={() => { const ok = onRedo(); setLines((l) => [...l, { who: "helios", ok, text: ok ? "Redone." : "Nothing to redo." }]); }} disabled={!canRedo} title="Redo" aria-label="Redo" className="h-6 w-6 flex items-center justify-center rounded-[3px] text-white/60 hover:text-white disabled:opacity-25"><Redo2 size={13} aria-hidden /></button>
        </span>
      </div>
      <div ref={scroller} className="max-h-[190px] overflow-y-auto v2-scroll px-2.5 py-2 space-y-1.5" role="log" aria-live="polite" aria-label="Edits made by chat" tabIndex={0}>
        {lines.length === 0 ? (
          <div className="flex flex-wrap gap-1">
            {EXAMPLES.map((e) => (
              <button key={e} type="button" onClick={() => send(e)} className="rounded-[3px] border border-line px-1.5 py-0.5 text-[10.5px] text-white/55 hover:text-white hover:border-white/30">{e}</button>
            ))}
          </div>
        ) : (
          lines.map((l, i) => (
            <div key={i} className={l.who === "you" ? "text-right" : ""}>
              <span className={`inline-block max-w-[92%] rounded-[4px] px-2 py-1 text-[11.5px] leading-snug text-left ${l.who === "you" ? "bg-signal-300/10 text-white/85" : l.ok === false ? "bg-warn-400/[0.08] text-warn-300 border border-warn-400/25" : "bg-white/[0.04] text-white/80"}`}>
                <span className="sr-only">{l.who === "you" ? "You: " : "HELIOS: "}</span>
                {l.who === "helios" && l.ok === false && <span className="mono text-[9.5px] uppercase tracking-wider mr-1">Not done ·</span>}
                {l.text}
                {l.tag && l.tag !== "note" && <span className="block mono text-[9px] text-white/30 mt-0.5">{l.tag}</span>}
              </span>
            </div>
          ))
        )}
      </div>
      <div className="flex items-center gap-1.5 p-2 border-t border-line">
        <input
          value={text}
          maxLength={400}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && send()}
          placeholder={places.length ? `e.g. add a bus stop near ${places.find((p) => p.type === "station")?.name ?? places[0].name}` : "e.g. add trees along the main road"}
          aria-label="Describe an edit to the plan"
          className="flex-1 h-8 rounded-[4px] bg-ink-1 border border-line px-2 text-[12px] text-white placeholder:text-white/30 outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-signal-300/50"
        />
        {voiceInput && (
          <button type="button" onClick={toggleMic} title={listening ? "Stop listening" : "Speak the instruction"} aria-label={listening ? "Stop listening" : "Speak the instruction"} aria-pressed={listening} className={`h-8 w-8 flex items-center justify-center rounded-[4px] border border-line ${listening ? "text-risk-300 border-risk-400/40" : "text-white/55 hover:text-white"}`}>
            {listening ? <MicOff size={13} aria-hidden /> : <Mic size={13} aria-hidden />}
          </button>
        )}
        <button type="button" onClick={() => send()} disabled={busy || text.trim().length < 2} aria-busy={busy} aria-label={busy ? "Working on the edit" : "Send"} className="v2-btn-primary !h-8 !px-2.5">
          {busy ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Send size={13} aria-hidden />}
        </button>
      </div>
    </div>
  );
}
