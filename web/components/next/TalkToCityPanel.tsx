"use client";

// Talk to the city: a live spoken conversation with the district's plan.
// Press the microphone, speak, and the district answers aloud. Requests to change the plan run
// through the same tool calls as the text chat, applied by the workspace (`onToolCall`).
// Questions are answered from figures code hands the model as tool results; after every spoken
// answer the transcript is checked against those figures and a correction line is shown if one
// does not match (audio cannot be unsaid, so this flags rather than blocks: lib/next/live/guard.ts).
// Nothing plays and no microphone opens until the user presses a button.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { recordedTalkFor, type RecordedTurn } from "@/lib/next/live/recorded";
import { AlertTriangle, Loader2, MessageSquare, Mic, MicOff, Send, Square, Volume2 } from "lucide-react";
import { Label } from "@/components/v2/ui";
import type { ScenarioResult, WorldModifier } from "@/lib/compass/world/types";
import type { CurrencyCode } from "@/lib/compass/finance/currency";
import { recordGuard } from "@/lib/next/guardLog";
import { langOf, type LangCode } from "@/lib/next/lang";
import { BrowserAudio, liveSupport, type LiveSupport } from "@/lib/next/live/browserAudio";
import { EDIT_TOOL_NAMES, explainChangePayload, liveChanges, resultsPayload, runShockPayload, type LiveToolResult } from "@/lib/next/live/prompt";
import { LiveSession, tokenFetcher, type LiveState, type ToolCallEvent, type TranscriptEvent } from "@/lib/next/live/session";

export interface TalkToCityPanelProps {
  modifiers: WorldModifier[];
  /** Latest simulation result for `modifiers`; null before the first run. */
  result: ScenarioResult | null;
  /** Active stress tests, as the text chat holds them. */
  shocks: { presetId: string; startYear?: number }[];
  lang: LangCode;
  /**
   * Apply one plan edit (a tool of lib/next/chat.ts) and return what happened. The workspace
   * implements it with applyLiveEdit (lib/next/live/apply.ts). Read-only tools never reach it.
   */
  onToolCall: (name: string, args: Record<string, unknown>) => LiveToolResult | Promise<LiveToolResult>;
  disabled?: boolean;
  areaName?: string;
  /** Currency spoken for money. Default SGD. */
  currency?: CurrencyCode;
  /** Year on the plan clock. */
  year?: number;
  selectedId?: string | null;
  /** Names of stations and bus stops the planner may refer to. */
  places?: string[];
  /** True while the workspace is re-running the simulation. When omitted, the panel watches `result` change. */
  simulating?: boolean;
  /** Open the existing text chat (offered when live voice is unavailable). */
  onOpenChat?: () => void;
}

type Item =
  | { kind: "say"; id: string; role: "user" | "model"; text: string; final: boolean; interrupted?: boolean; typed?: boolean }
  | { kind: "tool"; id: string; text: string; status: ToolCallEvent["status"] }
  | { kind: "guard"; id: string; text: string }
  | { kind: "note"; id: string; text: string };

const STATE_TEXT: Record<LiveState, string> = {
  idle: "Press to talk",
  connecting: "Connecting",
  listening: "Listening",
  speaking: "Speaking",
  error: "Voice stopped. Press to try again",
};

const EXAMPLES = ["What does the rooftop farm do for food security?", "Add trees near Chinese Garden", "What happens if chicken imports stop?"];

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** First sentence of a code-written message, for a chip. A full stop between digits is a decimal point, not an ending. */
const firstSentence = (s: string) => clip((s.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? s).replace(/[.!?]$/, ""), 90);

function chipText(e: ToolCallEvent): string {
  const r = (e.result ?? {}) as Partial<LiveToolResult> & { label?: string; status?: string };
  if (e.status === "running") return e.name === "get_results" ? "Reading the results" : e.name === "run_shock" ? "Running a stress test" : e.name === "explain_change" ? "Looking up a change" : "Changing the plan";
  if (e.status === "cancelled") return "Cancelled";
  if (e.name === "get_results") return r.status === "simulating" ? "Results are still being computed" : "Read the results";
  if (e.name === "run_shock") return r.ok ? `Stress test: ${clip(String(r.label ?? ""), 70)}` : "Stress test not found";
  if (e.name === "explain_change") return r.ok ? `Looked up: ${clip(String(r.label ?? ""), 70)}` : firstSentence(String(r.message ?? "Change not found"));
  const msg = firstSentence(String(r.message ?? ""));
  if (!msg) return e.status === "failed" ? "Not changed" : "Done";
  // "Added Shade trees (300 m) by …" reads better on a chip as "Added: Shade trees (300 m) by …".
  return e.status === "done" ? msg.replace(/^(Added|Moved|Removed|Resized|Cleared)\s+/, "$1: ") : `Not changed: ${msg}`;
}

export default function TalkToCityPanel({ modifiers, result, shocks, lang, onToolCall, disabled = false, areaName = "this district", currency = "SGD", year, selectedId = null, places, simulating, onOpenChat }: TalkToCityPanelProps) {
  const [state, setState] = useState<LiveState>("idle");
  const [micOn, setMicOn] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [guardLine, setGuardLine] = useState<string | null>(null);
  const [offerChat, setOfferChat] = useState(false);
  const [text, setText] = useState("");
  const [support, setSupport] = useState<LiveSupport | null>(null);

  const sessionRef = useRef<LiveSession | null>(null);
  const meterRef = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  /** The plan as it is now, for callbacks that outlive a render. */
  const live = useRef({ modifiers, result, shocks, lang, currency, areaName, year, selectedId, places, simulating, onToolCall });
  live.current = { modifiers, result, shocks, lang, currency, areaName, year, selectedId, places, simulating, onToolCall };
  /** Counts renders in which the plan or its result changed, so a tool call can wait for the next one. */
  const planTick = useRef(0);
  /** Set by an edit: the result object that was current, which a later get_results waits to see replaced. */
  const staleResult = useRef<{ result: ScenarioResult | null; since: number } | null>(null);

  useEffect(() => setSupport(liveSupport()), []);
  useEffect(() => {
    planTick.current++;
  }, [modifiers, shocks, result]);
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [items]);

  const push = useCallback((item: Item) => setItems((list) => [...list.slice(-80), item]), []);
  const note = useCallback((t: string) => push({ kind: "note", id: `n${++seq.current}`, text: t }), [push]);

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  /** Wait until `done()` holds, checking every 80 ms, for at most `maxMs`. */
  const waitFor = async (done: () => boolean, maxMs: number) => {
    const until = Date.now() + maxMs;
    while (!done() && Date.now() < until) await sleep(80);
    return done();
  };

  /** Answer one function call from the model. Read-only tools are answered here; edits go to the workspace. */
  const handleTool = useCallback(async (name: string, args: Record<string, unknown>): Promise<LiveToolResult> => {
    if (name === "get_results") {
      // After an edit the workspace re-runs the simulation. Wait for it, so the figures read out
      // belong to the plan as it now is; if it takes too long, say so instead of reading old ones.
      let stillRunning = false;
      const stale = staleResult.current;
      if (stale) {
        const settled = await waitFor(() => (live.current.simulating !== undefined ? !live.current.simulating && Date.now() - stale.since > 250 : live.current.result !== stale.result), 8000);
        stillRunning = !settled;
        staleResult.current = null;
      } else if (live.current.simulating) {
        stillRunning = !(await waitFor(() => !live.current.simulating, 8000));
      }
      const c = live.current;
      return resultsPayload(c.result, c.modifiers, { currency: c.currency, simulating: stillRunning });
    }
    if (name === "run_shock") return runShockPayload(args.id, live.current.modifiers);
    if (name === "explain_change") {
      const c = live.current;
      return explainChangePayload(args.id, c.result, c.modifiers, { currency: c.currency, selectedId: c.selectedId });
    }
    if (!EDIT_TOOL_NAMES.includes(name)) return { ok: false, message: `"${name}" is not an action the plan supports. Nothing was changed.` };

    const before = live.current.result;
    const tick = planTick.current;
    const out = await live.current.onToolCall(name, args);
    const res: LiveToolResult = out && typeof out === "object" && typeof out.message === "string" ? out : { ok: false, message: "The plan did not report what happened. Nothing may have changed." };
    if (res.changed !== false && res.ok) {
      staleResult.current = { result: before, since: Date.now() };
      // Let the workspace render the new plan before the next call in the same request runs.
      await waitFor(() => planTick.current !== tick, 600);
    }
    return res;
  }, []);

  const stop = useCallback(() => {
    sessionRef.current?.dispose();
    sessionRef.current = null;
    setMicOn(false);
    setState("idle");
    if (meterRef.current) meterRef.current.style.transform = "scaleX(0)";
  }, []);
  useEffect(() => stop, [stop]);

  const start = useCallback(
    async (withMic: boolean): Promise<LiveSession | null> => {
      if (sessionRef.current) return sessionRef.current;
      const sup = liveSupport();
      setSupport(sup);
      if (!sup.ok) {
        setNotice(sup.reason);
        setOfferChat(true);
        return null;
      }
      setNotice(withMic && !sup.mic ? sup.reason : null);
      setGuardLine(null);
      setOfferChat(false);
      const session = new LiveSession({
        lang: live.current.lang,
        audio: new BrowserAudio(),
        mic: withMic && sup.mic,
        onToolCall: handleTool,
        fetchToken: tokenFetcher(() => {
          const c = live.current;
          return { lang: c.lang, context: { areaName: c.areaName, year: c.year, selected: c.selectedId, changes: liveChanges(c.modifiers), shocks: c.shocks.map((s) => s.presetId), places: c.places ?? [] } };
        }),
      });
      sessionRef.current = session;
      session.on("state", (s) => {
        if (sessionRef.current !== session) return;
        setState(s);
        setMicOn(session.micActive);
      });
      session.on("level", (v) => {
        if (meterRef.current) meterRef.current.style.transform = `scaleX(${v.toFixed(3)})`;
      });
      session.on("transcript", (t: TranscriptEvent) => {
        setItems((list) => {
          const item: Item = { kind: "say", id: t.id, role: t.role, text: t.text, final: t.final, interrupted: t.interrupted, typed: t.typed };
          const i = list.findIndex((x) => x.kind === "say" && x.id === t.id);
          return i >= 0 ? list.map((x, j) => (j === i ? item : x)) : [...list.slice(-80), item];
        });
      });
      session.on("toolCall", (e) => {
        setItems((list) => {
          const item: Item = { kind: "tool", id: `t-${e.id}`, text: chipText(e), status: e.status };
          const i = list.findIndex((x) => x.kind === "tool" && x.id === item.id);
          return i >= 0 ? list.map((x, j) => (j === i ? item : x)) : [...list.slice(-80), item];
        });
      });
      session.on("guard", (g) => {
        // The record goes to the guard log whether or not anything was wrong.
        recordGuard(g.record);
        setGuardLine(g.line);
        if (g.line) push({ kind: "guard", id: `g${++seq.current}`, text: g.line });
      });
      session.on("error", (e) => {
        setNotice(e.message);
        setMicOn(session.micActive);
        if (e.fatal || e.code === "idle") {
          if (e.code === "token" || e.code === "unsupported") setOfferChat(true);
          if (sessionRef.current === session) {
            session.dispose();
            sessionRef.current = null;
            setState(e.fatal ? "error" : "idle");
            setMicOn(false);
          }
        }
      });
      await session.start();
      if (sessionRef.current === session) setMicOn(session.micActive);
      return sessionRef.current === session ? session : null;
    },
    [handleTool, push],
  );

  // A different language or a disabled panel ends the conversation; the next press starts a new one.
  useEffect(() => {
    if (sessionRef.current) {
      stop();
      note(`The language changed to ${langOf(lang).name}. Press the microphone to continue.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);
  useEffect(() => {
    if (disabled && sessionRef.current) stop();
  }, [disabled, stop]);

  const toggleMic = async () => {
    if (disabled) return;
    const s = sessionRef.current;
    if (!s) return void start(true);
    if (state === "connecting") return stop();
    // A session that was started by typing has no microphone yet: the button adds it.
    if (!s.micActive && support?.mic) {
      const ok = await s.setMic(true);
      setMicOn(ok);
      return;
    }
    stop();
  };

  const sendTyped = async () => {
    const t = text.trim();
    if (t.length < 2 || disabled) return;
    setText("");
    const s = sessionRef.current ?? (await start(false));
    if (!s) return note("Voice is not available, so this was not sent. Use the text chat for edits.");
    s.sendText(t);
  };

  // A saved conversation for this area: the answers are recordings of real sessions; edits run now.
  const recorded = useMemo(() => recordedTalkFor(areaName), [areaName]);
  const [recordedStep, setRecordedStep] = useState(0);
  const clipRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => clipRef.current?.pause(), []);
  const playRecorded = async (turn: RecordedTurn, index: number) => {
    if (!recorded || disabled) return;
    clipRef.current?.pause();
    stop();
    const n = ++seq.current;
    push({ kind: "say", id: `ru${n}`, role: "user", text: turn.ask, final: true, typed: true });
    const clip = new Audio(turn.audio);
    clipRef.current = clip;
    void clip.play().catch(() => note("The recording could not be played here; its words are shown instead."));
    if (turn.tool) {
      const res = await handleTool(turn.tool.name, turn.tool.args);
      push({ kind: "tool", id: `rt${n}`, text: chipText({ id: `rt${n}`, name: turn.tool.name, args: turn.tool.args, status: res.ok ? "done" : "failed", result: res } as ToolCallEvent), status: res.ok ? "done" : "failed" });
    }
    push({ kind: "say", id: `rm${n}`, role: "model", text: turn.say, final: true });
    note(`Recorded answer from a live session on ${new Date(recorded.recordedAt).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}. The plan change, if any, was made just now by code.`);
    setRecordedStep(index + 1);
  };

  const running = state === "connecting" || state === "listening" || state === "speaking";
  const langName = useMemo(() => langOf(lang).name, [lang]);
  const unavailable = support !== null && !support.ok;
  const ring = state === "speaking" ? "border-signal-300 bg-signal-300/20 shadow-[0_0_0_6px_rgba(94,234,212,0.14)]" : state === "listening" ? "border-signal-400 bg-signal-400/10 shadow-[0_0_0_4px_rgba(94,234,212,0.10)]" : state === "error" ? "border-risk-400/60 bg-risk-400/[0.06]" : "border-line bg-white/[0.03] hover:border-signal-300/60";
  const buttonLabel = disabled
    ? "Talk to the city (not available right now)"
    : !running
      ? "Start talking to the city"
      : state === "connecting"
        ? "Cancel connecting"
        : !micOn && support?.mic
          ? "Turn the microphone on"
          : "Stop the conversation";

  return (
    <div className="space-y-3 text-[12px] text-white/80">
      <div>
        <Label>Gaia · talk to the city</Label>
        <div className="mt-0.5 text-[11px] leading-snug text-white/50">
          Speak with {areaName} about this plan, in {langName}. Ask what a change does, or ask for one. Figures are read from the model results, never made up by the voice.
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void toggleMic()}
          disabled={disabled || unavailable}
          aria-pressed={running}
          aria-label={buttonLabel}
          title={buttonLabel}
          className={`flex h-[68px] w-[68px] shrink-0 items-center justify-center rounded-full border-2 text-white transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-signal-300 disabled:cursor-not-allowed disabled:opacity-35 ${ring}`}
        >
          {state === "connecting" ? <Loader2 size={26} className="animate-spin motion-reduce:animate-none text-white/70" /> : state === "speaking" ? <Volume2 size={26} className="text-signal-300" /> : running && !micOn ? <MicOff size={26} className="text-white/60" /> : running ? <Mic size={26} className="text-signal-300" /> : <Mic size={26} className="text-white/75" />}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={`mono text-[11px] uppercase tracking-wider ${state === "error" ? "text-risk-300" : running ? "text-signal-300" : "text-white/60"}`} role="status">
              {disabled ? "Not available" : running && state === "listening" && !micOn ? "Connected. Type below" : STATE_TEXT[state]}
            </span>
            {running && (
              <button type="button" className="v2-btn !h-[24px] !px-2 !text-[11px]" onClick={stop}>
                <Square size={10} /> End
              </button>
            )}
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={1} aria-valuenow={micOn ? undefined : 0} aria-valuetext={micOn ? "Microphone on" : "Microphone off"}>
            <div ref={meterRef} className="h-full origin-left rounded-full bg-signal-300 transition-transform duration-75" style={{ transform: "scaleX(0)" }} />
          </div>
          <div className="mt-1 text-[10.5px] leading-snug text-white/40">
            {running ? (micOn ? "The microphone is on. You can talk over the voice to interrupt it." : "The microphone is off. Type a question, or press the button to turn it on.") : "Space or Enter on the button starts and stops the conversation."}
          </div>
        </div>
      </div>

      {(notice || unavailable) && (
        <div className="flex items-start gap-2 rounded-[4px] border border-warn-400/30 bg-warn-400/[0.06] px-2.5 py-2 text-[11px] leading-snug text-warn-300" role="alert">
          <AlertTriangle size={13} className="mt-[1px] shrink-0" />
          <div className="min-w-0">
            <div>{notice ?? support?.reason}</div>
            {(offerChat || unavailable) && (
              <div className="mt-1 text-white/60">
                Everything a spoken request can change can also be typed in the text chat.{" "}
                {onOpenChat ? (
                  <button type="button" className="v2-btn mt-1 !h-[24px] !px-2 !text-[11px]" onClick={onOpenChat}>
                    <MessageSquare size={11} /> Open the text chat
                  </button>
                ) : (
                  "It is in the Plan tab."
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {recorded && (
        <div className="rounded-[4px] border border-line bg-white/[0.02] px-2.5 py-2">
          <div className="mono text-[9.5px] uppercase tracking-wider text-white/45">Recorded conversation · {recorded.title}</div>
          <div className="mt-0.5 text-[10.5px] leading-snug text-white/45">Gaia's saved answers from a live session, played at once. Plan changes still run for real.</div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {recorded.turns.map((t, i) => (
              <button key={t.audio} type="button" disabled={disabled} onClick={() => void playRecorded(t, i)} className={`rounded-[3px] border px-1.5 py-[3px] text-left text-[11px] leading-snug transition-colors disabled:opacity-40 ${i === recordedStep ? "border-signal-300/60 text-signal-300" : i < recordedStep ? "border-line text-white/40" : "border-line text-white/70 hover:border-signal-300/50"}`}>
                {i + 1}. {t.ask}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* The correction for the latest answer stays in view here; the same line in the conversation below is the one screen readers announce. */}
      {guardLine && <div className="rounded-[4px] border border-risk-400/45 bg-risk-400/[0.07] px-2.5 py-1.5 text-[11.5px] leading-snug text-risk-300">{guardLine}</div>}

      <div ref={scroller} role="log" aria-label="Conversation" tabIndex={0} className="max-h-[260px] min-h-[72px] space-y-1.5 overflow-y-auto rounded-[4px] border border-line bg-white/[0.02] p-2.5" aria-live="polite" aria-relevant="additions text">
        {items.length === 0 && (
          <div className="text-[11px] leading-snug text-white/40">
            Try saying:
            <ul className="mt-1 space-y-0.5">
              {EXAMPLES.map((e) => (
                <li key={e}>“{e}”</li>
              ))}
            </ul>
          </div>
        )}
        {items.map((it) =>
          it.kind === "say" ? (
            <div key={it.id} className={`flex ${it.role === "user" ? "justify-end" : "justify-start"}`}>
              <div className={`max-w-[88%] rounded-[4px] border px-2 py-1 text-[12px] leading-snug ${it.role === "user" ? "border-line bg-white/[0.05] text-white/85" : "border-signal-300/30 bg-signal-300/[0.06] text-white/90"} ${it.final ? "" : "opacity-70"}`}>
                <span className="mono mr-1.5 text-[9.5px] uppercase tracking-wider text-white/40">{it.role === "user" ? (it.typed ? "You typed" : "You") : "Gaia"}</span>
                {it.text}
                {it.interrupted && <span className="mono ml-1.5 text-[9.5px] uppercase tracking-wider text-white/35">interrupted</span>}
              </div>
            </div>
          ) : it.kind === "tool" ? (
            <div key={it.id} className="flex justify-start">
              <span className={`mono inline-flex max-w-full items-center gap-1 rounded-[3px] border px-1.5 py-[2px] text-[10.5px] leading-snug ${it.status === "failed" ? "border-warn-400/40 text-warn-300" : it.status === "running" ? "border-line text-white/50" : it.status === "cancelled" ? "border-line text-white/35" : "border-signal-300/40 text-signal-300"}`}>
                {it.status === "running" && <Loader2 size={10} className="shrink-0 animate-spin motion-reduce:animate-none" />}
                <span className="truncate">{it.text}</span>
              </span>
            </div>
          ) : it.kind === "guard" ? (
            <div key={it.id} className="rounded-[3px] border border-risk-400/40 bg-risk-400/[0.06] px-2 py-1 text-[11px] leading-snug text-risk-300">
              {it.text}
            </div>
          ) : (
            <div key={it.id} className="text-[10.5px] leading-snug text-white/45">
              {it.text}
            </div>
          ),
        )}
      </div>

      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void sendTyped();
        }}
      >
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={600}
          disabled={disabled || unavailable}
          placeholder="Or type a question or a change"
          aria-label="Type a question or a change for the city"
          className="h-[30px] min-w-0 flex-1 rounded-[4px] border border-line bg-white/[0.03] px-2 text-[12px] text-white placeholder:text-white/30 focus:border-signal-300/60 focus:outline-none focus-visible:ring-1 focus-visible:ring-signal-300 disabled:opacity-40"
        />
        <button type="submit" className="v2-btn shrink-0" disabled={disabled || unavailable || text.trim().length < 2} aria-label="Send">
          <Send size={12} /> Send
        </button>
      </form>

      <div className="text-[10.5px] leading-snug text-white/40">
        The voice is generated by Gemini Live. Every figure it speaks is compared with the model results. Typed text gets a spoken answer too.
      </div>
    </div>
  );
}
