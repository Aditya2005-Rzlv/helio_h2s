"use client";

// Synthetic town hall: five simulated residents react to the plan on screen.
// Their numbers and their stance come from code (lib/next/townhall.ts). "Hold the town hall" asks
// the server to word each statement, then reads them aloud one after another. If the plan changes
// afterwards, the panel says who changed their mind and which number moved them.

import RecordedTag, { readRecorded, type RecordedMark } from "./RecordedTag";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Square, Users, Volume2, VolumeX } from "lucide-react";
import { Label } from "@/components/v2/ui";
import type { ScenarioResult, WorldModifier } from "@/lib/compass/world/types";
import { recordGuard } from "@/lib/next/guardLog";
import { STANCE_LABEL, STANCE_RULE, diff, planSummary, townhall, viewKey, type PersonaId, type PersonaView, type Stance } from "@/lib/next/townhall";

export interface TownHallPanelProps {
  modifiers: WorldModifier[];
  result: ScenarioResult | null;
  baseline: ScenarioResult | null;
  areaName: string;
}

interface Spoken {
  text: string;
  source: "gemini" | "code";
  note?: string;
  /** Set when the model's wording was a recorded response. */
  recorded?: RecordedMark | null;
  /** The stance and numbers this statement was written for. */
  key: string;
}
interface Session {
  views: PersonaView[];
  statements: Partial<Record<PersonaId, Spoken>>;
}
type Phase = "idle" | "writing" | "speaking";

const TONE: Record<Stance, { border: string; text: string; dot: string }> = {
  support: { border: "border-signal-300/45", text: "text-signal-300", dot: "#5eead4" },
  oppose: { border: "border-risk-400/45", text: "text-risk-300", dot: "#f87171" },
  unsure: { border: "border-warn-400/40", text: "text-warn-300", dot: "#fcd34d" },
};

const readingMs = (text: string) => Math.max(2500, Math.min(9000, text.split(/\s+/).length * 320));
const signed = (v: number, unit: string) => `${v > 0 && unit ? "+" : ""}${v}${unit}`;

export default function TownHallPanel({ modifiers, result, baseline, areaName }: TownHallPanelProps) {
  const views = useMemo(() => townhall(baseline, result, modifiers), [baseline, result, modifiers]);
  const [session, setSession] = useState<Session | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [speaking, setSpeaking] = useState<PersonaId | null>(null);
  const [muted, setMuted] = useState(false);
  const [audioNote, setAudioNote] = useState<string | null>(null);
  const [audioRecordedAt, setAudioRecordedAt] = useState<string | null>(null); // set when a statement's voice clip was a recorded response

  const run = useRef(0); // increments on every start and stop; stale async work checks it and quits
  const mutedRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const wake = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    run.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current = null;
    }
    wake.current?.();
    wake.current = null;
    setSpeaking(null);
    setPhase("idle");
  }, []);
  useEffect(() => stop, [stop]);

  const toggleMute = () => {
    const next = !muted;
    mutedRef.current = next;
    setMuted(next);
    if (audioRef.current) audioRef.current.muted = next;
  };

  /** Show a card as speaking for as long as the text takes to read, with no sound. */
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        resolve();
      }
      wake.current = done;
    });

  /** Play one statement aloud. Resolves false when there was no sound to play. */
  const playAloud = async (text: string, voice: string, signal: AbortSignal): Promise<boolean> => {
    let url: string | null = null;
    try {
      const res = await fetch("/api/next/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, lang: "en", voice }), signal });
      if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("audio/")) return false;
      const recordedAt = res.headers.get("x-helios-recorded");
      if (recordedAt) setAudioRecordedAt(recordedAt);
      url = URL.createObjectURL(await res.blob());
      const el = new Audio(url);
      el.muted = mutedRef.current;
      audioRef.current = el;
      const ended = new Promise<boolean>((resolve) => {
        el.onended = () => resolve(true);
        el.onerror = () => resolve(false);
        wake.current = () => resolve(true);
      });
      await el.play();
      return await ended;
    } catch {
      return false;
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  };

  const hold = async () => {
    stop();
    const id = ++run.current;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const now = views;
    const summary = planSummary(modifiers, areaName);
    setAudioNote(null);
    setAudioRecordedAt(null);
    setPhase("writing");

    const entries = await Promise.all(
      now.map(async (v): Promise<[PersonaId, Spoken]> => {
        const key = viewKey(v);
        const code = (note: string): [PersonaId, Spoken] => [v.persona.id, { text: v.statement, source: "code", note, key }];
        try {
          const res = await fetch("/api/next/townhall", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ personaId: v.persona.id, stance: v.stance, reason: v.reason, facts: v.facts, planSummary: summary, fallback: v.statement }),
            signal: ctrl.signal,
          });
          const j = await res.json().catch(() => null);
          if (!res.ok || typeof j?.text !== "string" || !j.text.trim()) return code("the statement service could not be reached");
          recordGuard(j.guard);
          return [v.persona.id, { text: j.text, source: j.source === "gemini" ? "gemini" : "code", note: typeof j.note === "string" ? j.note : undefined, recorded: readRecorded(j.guard?.recorded), key }];
        } catch {
          return code("the statement service could not be reached");
        }
      }),
    );
    if (run.current !== id) return;
    const statements = Object.fromEntries(entries) as Session["statements"];
    setSession({ views: now, statements });
    setPhase("speaking");

    let silent = false;
    for (const v of now) {
      if (run.current !== id) return;
      const text = statements[v.persona.id]?.text ?? v.statement;
      setSpeaking(v.persona.id);
      const heard = !silent && !mutedRef.current && (await playAloud(text, v.persona.voice, ctrl.signal));
      if (run.current !== id) return;
      if (!heard) {
        if (!mutedRef.current && !silent) {
          silent = true;
          setAudioNote("Sound is not available, so the statements are shown without it.");
        }
        await pause(readingMs(text));
      }
      audioRef.current = null;
    }
    if (run.current !== id) return;
    setSpeaking(null);
    setPhase("idle");
  };

  const changes = useMemo(() => (session ? diff(session.views, views) : []), [session, views]);
  const busy = phase !== "idle";
  const noRun = !result && !baseline;
  const counts = { support: 0, oppose: 0, unsure: 0 } as Record<Stance, number>;
  for (const v of views) counts[v.stance]++;

  return (
    <div className="space-y-3 text-[12px] text-white/80">
      <div className="flex items-start justify-between gap-2">
        <div>
          <Label>Town hall</Label>
          <div className="mt-0.5 text-[11px] leading-snug text-white/50">Five simulated residents react to the plan for {areaName}. Their numbers come from the simulation and from the changes in the plan.</div>
        </div>
        <button type="button" className="v2-btn shrink-0" onClick={toggleMute} aria-pressed={muted} aria-label={muted ? "Turn sound on" : "Turn sound off"} title={muted ? "Sound is off" : "Sound is on"}>
          {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
          {muted ? "Sound off" : "Sound on"}
        </button>
      </div>

      <div className="rounded-[4px] border border-warn-400/30 bg-warn-400/[0.06] px-2.5 py-1.5 text-[11px] leading-snug text-warn-300">Simulated residents. Not real people and not a survey.</div>

      <div className="flex flex-wrap items-center gap-2">
        {busy ? (
          <button type="button" className="v2-btn" onClick={stop}>
            <Square size={11} /> Stop
          </button>
        ) : (
          <button type="button" className="v2-btn-primary" onClick={() => void hold()} disabled={noRun || modifiers.length === 0}>
            <Users size={13} className="mr-1 inline" /> Hold the town hall
          </button>
        )}
        {phase === "writing" && (
          <span className="inline-flex items-center gap-1 text-[11px] text-white/55">
            <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> Writing the statements
          </span>
        )}
        {!busy && (
          <span className="mono text-[10.5px] text-white/55">
            {counts.support} support · {counts.oppose} oppose · {counts.unsure} unsure
          </span>
        )}
        {!busy && modifiers.length === 0 && <span className="text-[11px] text-white/45">Add a change to the plan first.</span>}
        {!busy && modifiers.length > 0 && noRun && <span className="text-[11px] text-white/45">Run the simulation first.</span>}
      </div>
      <div aria-live="polite" className="text-[10.5px] text-warn-300">{audioNote}</div>
      {audioRecordedAt && <div className="text-[10.5px] text-white/45">Voice: <RecordedTag recorded={{ at: audioRecordedAt }} /></div>}

      {changes.length > 0 && (
        <div className="space-y-1 rounded-[4px] border border-line bg-white/[0.03] p-2.5">
          <Label>What changed</Label>
          {changes.map((c) => (
            <div key={c.personaId} className="flex items-start gap-1.5 text-[11.5px] leading-snug text-white/80">
              <span className="mt-[5px] inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: TONE[c.to].dot }} />
              <span>{c.why}</span>
            </div>
          ))}
        </div>
      )}

      <div className="space-y-2">
        {views.map((v) => {
          const tone = TONE[v.stance];
          const said = session?.statements[v.persona.id];
          const current = said && said.key === viewKey(v) ? said : null;
          const isSpeaking = speaking === v.persona.id;
          const moved = v.impact.lines.filter((l) => l.value !== 0).sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
          return (
            <div
              key={v.persona.id}
              className={`rounded-[4px] border bg-white/[0.02] p-2.5 transition-shadow ${tone.border} ${isSpeaking ? "shadow-[0_0_0_2px_rgba(94,234,212,0.55)]" : ""}`}
              aria-current={isSpeaking ? "true" : undefined}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[12.5px] text-white">{v.persona.label}</div>
                  <div className="text-[10.5px] leading-snug text-white/45">{v.persona.profile}</div>
                </div>
                <div className="shrink-0 text-right">
                  <div className={`mono text-[11px] uppercase tracking-wider ${tone.text}`}>{STANCE_LABEL[v.stance]}</div>
                  <div className="mono text-[10px] text-white/40" title={STANCE_RULE}>score {v.total > 0 ? "+" : ""}{v.total.toFixed(2)}</div>
                </div>
              </div>

              {moved.length > 0 ? (
                <div className="mt-2 space-y-0.5">
                  {moved.slice(0, 4).map((l) => (
                    <div key={l.measure} className="flex items-baseline justify-between gap-2 text-[11px]">
                      <span className="min-w-0 truncate text-white/60" title={`${l.source === "simulation" ? "From the simulation result" : "From the changes in the plan"}. Weight ${l.weight}.`}>{l.label}</span>
                      <span className={`mono shrink-0 ${l.contribution > 0 ? "text-signal-300" : l.contribution < 0 ? "text-risk-300" : "text-white/70"}`}>{signed(l.value, l.unit)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="mt-2 text-[11px] text-white/40">Nothing this resident cares about most has changed.</div>
              )}

              <div className="mt-2 border-t border-line pt-2 text-[12px] leading-snug text-white/85">{current?.text ?? v.statement}</div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-white/40">
                {isSpeaking && <span className={`mono uppercase tracking-wider ${tone.text}`}>speaking now</span>}
                <span className="mono rounded-[3px] border border-line px-1.5 py-[1px] uppercase tracking-wider" title={current?.source === "gemini" ? "Worded by Gemini from the numbers above. Every number was checked against them." : current?.note ? `Written by code: ${current.note}.` : "Written by code from the numbers above."}>
                  {current?.source === "gemini" ? "worded by Gemini, numbers checked" : "written by code"}
                </span>
                <RecordedTag recorded={current?.recorded} />
              </div>
            </div>
          );
        })}
      </div>

      <div className="text-[10.5px] leading-snug text-white/40">How a position is decided: {STANCE_RULE} Counts of changes cover the whole area, not the streets one person uses.</div>
    </div>
  );
}
