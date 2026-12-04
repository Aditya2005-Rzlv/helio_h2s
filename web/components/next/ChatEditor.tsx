"use client";

// Chat editing with Gaia, the assistant: say what to change; the plan changes on the map. Gemini (or the keyword reader)
// chooses a tool; code finds the place, builds the change and writes the reply — so every size
// and cost in a reply was computed, not generated. Every edit can be undone. After a change is
// added Gaia measures what it does and, when another change does clearly more for the same money,
// says so and offers the swap (lib/next/pushback.ts). With voice on, "Hey Gaia, ..." sends an
// instruction hands-free, and replies to spoken instructions are read aloud.

import { readRecorded, recordedLabel } from "./RecordedTag";
import { useEffect, useMemo, useRef, useState } from "react";
import { Send, Undo2, Redo2, Loader2, Mic, MicOff, MessageSquare } from "lucide-react";
import type { WorldModifier } from "@/lib/compass/world/types";
import { runCalls, type ChatContext, type ChatShock, type ChatState, type Place, type ToolCall } from "@/lib/next/chat";
import { kindOf } from "@/lib/next/kinds";
import type { LngLat } from "@/lib/next/geo";
import { isSwapReply, nameOf, type Pushback } from "@/lib/next/pushback";
import { browserReaderAvailable, loadBrowserReader, onBrowserReaderStatus, readInBrowser, type BrowserReaderStatus } from "@/lib/next/browserReader";

interface Line {
  who: "you" | "helios";
  text: string;
  ok?: boolean;
  tag?: string;
}

// "Hey Gaia" as speech recognisers write it down, then the instruction.
export const WAKE_RE = /\b(?:hey|hi|ok|okay)[, ]+(?:gaia|gaya|gaea|gya|kaia|kaya|guy a|gay a)\b[,.!]?\s*(.*)$/i;

const EXAMPLES = ["Add a cycle lane from Jurong East to Chinese Garden", "Plant trees near the bus interchange", "Make it twice as long", "Add a heatwave in 2029", "Undo"];

export default function ChatEditor({
  areaId, areaName, areaCentre, modifiers, shocks, year, selectedId, selectedBuilding, startYear, endYear, money, allowSpeculative, voiceInput, buildings, placement, challenge, onRefused,
  onApply, onUndo, onRedo, canUndo, canRedo, onLookAt, onYear, onSelect, incoming, large = false,
}: {
  /** An instruction typed elsewhere (the overview's box), sent once per key. */
  incoming?: { text: string; key: number } | null;
  /** The roomy layout used as the main screen of the Decide step. */
  large?: boolean;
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
  /** Measure a change that was just added against other changes for the same money. */
  challenge?: (plan: WorldModifier[], added: WorldModifier) => Promise<Pushback | null>;
  /** A change was refused at this spot (it cannot be built there). */
  onRefused?: (pos: LngLat) => void;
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
  // The swap Gaia last offered, and whether the instruction being handled was spoken.
  const offer = useRef<Pushback | null>(null);
  const spoken = useRef(false);
  const latest = useRef({ modifiers, shocks });
  latest.current = { modifiers, shocks };

  const say = (t: string) => {
    try {
      const synth = window.speechSynthesis;
      if (!synth) return;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(t);
      u.lang = "en-SG";
      synth.speak(u);
    } catch {
      // no voice on this device: the reply is on screen
    }
  };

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

  // Our fine-tuned model can also run inside this tab, where the deployment carries its browser copy.
  const [browserThere, setBrowserThere] = useState(false);
  const [useBrowser, setUseBrowser] = useState(false);
  const [browserStatus, setBrowserStatus] = useState<BrowserReaderStatus>({ state: "idle" });
  useEffect(() => {
    browserReaderAvailable().then((m) => setBrowserThere(!!m));
    return onBrowserReaderStatus(setBrowserStatus);
  }, []);
  const toggleBrowser = (on: boolean) => {
    setUseBrowser(on);
    if (on) loadBrowserReader().catch(() => {});
  };

  /** One instruction to tool calls: in this tab when chosen, otherwise on the server. */
  const interpret = async (t: string): Promise<any> => {
    let browserMiss = "";
    if (useBrowser) {
      try {
        const r = await readInBrowser(t, modifiers.map((m) => ({ label: m.label, kind: kindOf(m) })));
        if (r.valid) return { calls: r.calls, source: "browser", ms: r.ms, device: r.device };
        browserMiss = "The model in this browser could not read this, so the server read it.";
      } catch (e) {
        browserMiss = `The model in this browser did not run (${e instanceof Error ? e.message : "error"}), so the server read it.`;
      }
    }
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
    return browserMiss && !d.error ? { ...d, note: d.note ? `${browserMiss} ${d.note}` : browserMiss } : d;
  };

  const send = async (raw?: string) => {
    const t = (raw ?? text).trim();
    if (t.length < 2 || busy) return;
    setText("");
    setBusy(true);
    setLines((l) => [...l, { who: "you", text: t }]);
    const wasSpoken = spoken.current;
    spoken.current = false;
    if (offer.current?.better && isSwapReply(t)) {
      const o = offer.current;
      offer.current = null;
      const better = o.better!.candidate;
      onApply([...modifiers.filter((m) => m.id !== o.added.id), better.modifier], shocks);
      onSelect(better.modifier.id);
      const done = `Swapped. I removed ${o.added.label} and added ${nameOf(better)}.`;
      setLines((l) => [...l, { who: "helios", ok: true, text: done, tag: "Gaia · both options were simulated before the offer" }]);
      if (wasSpoken) say(done);
      setBusy(false);
      return;
    }
    try {
      const d = await interpret(t);
      if (d.error) {
        setLines((l) => [...l, { who: "helios", ok: false, text: `Couldn't read that (${d.error}).` }]);
        return;
      }
      // A recorded response (replayed for an identical request) is labelled on every line it produced.
      const recorded = readRecorded(d.recorded);
      const tag = `${d.source === "browser" ? `Our fine-tuned Gemma, running in this browser · ${d.ms} ms · nothing sent to a server · code did the rest` : d.source === "gemini" ? "Gemini chose the action · code did the rest" : d.source === "small" ? `Our fine-tuned small model${d.ms ? ` · ${d.ms} ms` : ""} · code did the rest` : d.source === "trained" ? "Small trained reader (no Gemini) · code did the rest" : "Keyword reader (no model)"}${d.decision ? ` · Gemini Decision 1: ${d.decision.tool === "other" ? "not an edit" : String(d.decision.tool).replace(/_/g, " ")} (${d.decision.probability >= 0.995 ? "over 99" : Math.round(d.decision.probability * 100)}%)` : ""}${recorded ? ` · ${recordedLabel(recorded.at)}` : ""}`;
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
      if (run.refusedAt) onRefused?.(run.refusedAt);
      for (let i = 0; i < Math.abs(run.historySteps); i++) {
        const done = run.historySteps < 0 ? onUndo() : onRedo();
        out.push({ who: "helios", ok: done, tag, text: done ? (run.historySteps < 0 ? "Undone." : "Redone.") : run.historySteps < 0 ? "Nothing to undo." : "Nothing to redo." });
      }
      if (d.note) out.push({ who: "helios", text: d.note, tag: "note" });
      setLines((l) => [...l, ...out]);
      if (wasSpoken) say(run.lines.map((x) => x.text).join(" "));
      // Gaia checks what the newest change does, without holding up the next instruction.
      const before = new Set(modifiers.map((m) => m.id));
      const added = run.state.modifiers.filter((m) => !before.has(m.id)).pop();
      if (run.changed && added && challenge) {
        offer.current = null;
        challenge(run.state.modifiers, added)
          .then((p) => {
            // Skip if the plan has moved on and the change is no longer in it.
            if (!p || !latest.current.modifiers.some((m) => m.id === added.id)) return;
            offer.current = p;
            setLines((l) => [...l, { who: "helios", ok: true, text: p.text, tag: "Gaia · each figure is a simulation run, with and without the change" }]);
            if (wasSpoken) say(p.text);
          })
          .catch(() => {});
      }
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
    r.onresult = (e: any) => {
      spoken.current = true;
      setText(e.results?.[0]?.[0]?.transcript ?? "");
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    setListening(true);
    r.start();
  };
  useEffect(() => () => rec.current?.stop?.(), []);

  // "Hey Gaia, add trees near the station": listens until switched off and sends what follows the name.
  const [wake, setWake] = useState(false);
  const sendRef = useRef(send);
  sendRef.current = send;
  const lastIncoming = useRef<number | null>(null);
  useEffect(() => {
    if (!incoming || incoming.key === lastIncoming.current) return;
    lastIncoming.current = incoming.key;
    void sendRef.current(incoming.text);
  }, [incoming]);
  useEffect(() => {
    if (!wake) return;
    const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    if (!SR) {
      setLines((l) => [...l, { who: "helios", ok: false, text: "This browser has no speech recognition, so Gaia cannot listen for her name here." }]);
      setWake(false);
      return;
    }
    let on = true;
    let waiting = false; // the name was said on its own; the next phrase is the instruction
    const r = new SR();
    r.lang = "en-SG";
    r.continuous = true;
    r.interimResults = false;
    r.onresult = (e: any) => {
      const heard = String(e.results?.[e.results.length - 1]?.[0]?.transcript ?? "").trim();
      const m = heard.match(WAKE_RE);
      const instruction = m ? m[1].trim() : waiting ? heard : "";
      waiting = !!m && instruction.length < 2;
      if (waiting) say("Yes?");
      if (instruction.length >= 2) {
        spoken.current = true;
        sendRef.current(instruction);
      }
    };
    r.onend = () => {
      if (on) {
        try {
          r.start();
        } catch {
          setWake(false);
        }
      }
    };
    r.onerror = (e: any) => {
      if (e?.error === "not-allowed" || e?.error === "service-not-allowed") {
        on = false;
        setWake(false);
        setLines((l) => [...l, { who: "helios", ok: false, text: "The microphone is blocked for this page, so Gaia cannot listen for her name." }]);
      }
    };
    try {
      r.start();
    } catch {
      setWake(false);
    }
    return () => {
      on = false;
      r.onend = null;
      try {
        r.stop();
      } catch {
        // already stopped
      }
    };
  }, [wake]);

  const reader: "gemini" | "browser" | "small" = useBrowser ? "browser" : useSmall ? "small" : "gemini";
  const pickReader = (r: "gemini" | "browser" | "small") => {
    toggleBrowser(r === "browser");
    setUseSmall(r === "small");
  };
  const readers: { id: "gemini" | "browser" | "small"; label: string; sub: string; there: boolean; title: string }[] = [
    { id: "gemini", label: "Gemini", sub: "Google's model", there: true, title: "Gemini" },
    { id: "browser", label: "In this browser", sub: browserThere ? (useBrowser && browserStatus.state === "loading" ? `Loading ${Math.round(browserStatus.loadedMb)} of ${Math.round(browserStatus.totalMb)} MB` : useBrowser && browserStatus.state === "error" ? "Did not load here" : "Our model, on this computer") : "Not on this device", there: browserThere, title: "In this browser" },
    { id: "small", label: "Our small model", sub: smallThere ? "Our model, on our server" : "Not running now", there: smallThere, title: "Our small model" },
  ];

  return (
    <div className={`v2-cq rounded-xl border border-line bg-ink-0/40 ${large ? "v2-gaia-large" : ""}`}>
      <div className="flex flex-col gap-2.5 border-b border-line px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-white/85"><MessageSquare size={13} className="shrink-0 text-signal-300" aria-hidden /> Gaia</span>
          <span className="flex shrink-0 items-center gap-0.5">
            <button type="button" onClick={() => { const ok = onUndo(); setLines((l) => [...l, { who: "helios", ok, text: ok ? "Undone." : "Nothing to undo." }]); }} disabled={!canUndo} title="Undo the last edit" aria-label="Undo" className="h-7 w-7 flex items-center justify-center rounded-md text-white/60 hover:bg-white/5 hover:text-white disabled:opacity-25"><Undo2 size={14} aria-hidden /></button>
            <button type="button" onClick={() => { const ok = onRedo(); setLines((l) => [...l, { who: "helios", ok, text: ok ? "Redone." : "Nothing to redo." }]); }} disabled={!canRedo} title="Redo" aria-label="Redo" className="h-7 w-7 flex items-center justify-center rounded-md text-white/60 hover:bg-white/5 hover:text-white disabled:opacity-25"><Redo2 size={14} aria-hidden /></button>
          </span>
        </div>
        <div role="radiogroup" aria-label="Read by" className="v2-reader">
          <span className="v2-reader-label">Read by</span>
          {readers.map((r) => (
            <button
              key={r.id}
              type="button"
              role="radio"
              aria-checked={reader === r.id}
              disabled={!r.there}
              title={r.title}
              onClick={() => pickReader(r.id)}
              className="v2-reader-opt"
              data-on={reader === r.id || undefined}
            >
              <span className="block text-[12.5px] leading-tight">{r.label}</span>
              <span className="block text-[11px] leading-tight opacity-60" aria-live={r.id === "browser" ? "polite" : undefined}>{r.sub}</span>
            </button>
          ))}
        </div>
        {voiceInput && (
          <label className="flex cursor-pointer items-center gap-2.5 text-[12px] text-white/70" title="Keep the microphone open and send whatever follows “Hey Gaia”. Replies to spoken instructions are read aloud.">
            <input type="checkbox" role="switch" checked={wake} onChange={(e) => setWake(e.target.checked)} className="v2-switch" />
            <span>Hands-free: say “Hey Gaia”{wake && <span className="ml-1.5 text-risk-300" aria-live="polite">listening</span>}</span>
          </label>
        )}
      </div>
      <div ref={scroller} className={`${large ? "max-h-[260px] min-h-[96px]" : "max-h-[190px]"} overflow-y-auto v2-scroll px-3 py-2.5 space-y-1.5`} role="log" aria-live="polite" aria-label="Edits made by chat" tabIndex={0}>
        {lines.length === 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {EXAMPLES.map((e) => (
              <button key={e} type="button" onClick={() => send(e)} className="rounded-full border border-line px-2.5 py-1 text-[11.5px] text-white/60 hover:text-white hover:border-white/30">{e}</button>
            ))}
          </div>
        ) : (
          lines.map((l, i) => (
            <div key={i} className={l.who === "you" ? "text-right" : ""}>
              <span className={`inline-block max-w-[92%] rounded-[4px] px-2 py-1 text-[11.5px] leading-snug text-left ${l.who === "you" ? "bg-signal-300/10 text-white/85" : l.ok === false ? "bg-warn-400/[0.08] text-warn-300 border border-warn-400/25" : "bg-white/[0.04] text-white/80"}`}>
                <span className="sr-only">{l.who === "you" ? "You: " : "Gaia: "}</span>
                {l.who === "helios" && l.ok === false && <span className="mono text-[9.5px] uppercase tracking-wider mr-1">Not done ·</span>}
                {l.text}
                {l.tag && l.tag !== "note" && <span className="block mono text-[9px] text-white/30 mt-0.5">{l.tag}</span>}
              </span>
            </div>
          ))
        )}
      </div>
      <div className="border-t border-line p-2.5">
        <div className={`flex items-center gap-1 rounded-lg border border-line bg-ink-1 pl-3 pr-1 focus-within:border-signal-300/60 ${large ? "h-12" : "h-10"}`}>
          <input
            value={text}
            maxLength={400}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
            placeholder={places.length ? `e.g. add a bus stop near ${places.find((p) => p.type === "station")?.name ?? places[0].name}` : "e.g. add trees along the main road"}
            aria-label="Describe an edit to the plan"
            className={`h-full min-w-0 flex-1 bg-transparent text-white placeholder:text-white/30 outline-none ${large ? "text-[14px]" : "text-[13px]"}`}
          />
          {voiceInput && (
            <button type="button" onClick={toggleMic} title={listening ? "Stop listening" : "Speak the instruction"} aria-label={listening ? "Stop listening" : "Speak the instruction"} aria-pressed={listening} className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${listening ? "bg-risk-400/15 text-risk-300" : "text-white/55 hover:bg-white/5 hover:text-white"}`}>
              {listening ? <MicOff size={15} aria-hidden /> : <Mic size={15} aria-hidden />}
            </button>
          )}
          <button type="button" onClick={() => send()} disabled={busy || text.trim().length < 2} aria-busy={busy} aria-label={busy ? "Working on the edit" : "Send"} className="v2-btn-primary !h-8 !w-9 shrink-0 !rounded-md !px-0">
            {busy ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Send size={14} aria-hidden />}
          </button>
        </div>
      </div>
    </div>
  );
}
