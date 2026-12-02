"use client";

// Read a passage aloud. Tries the Gemini voice (/api/next/tts); if that is unavailable it falls
// back to the browser's own voice and SAYS so with a visible tag, or says plainly that this
// device has no voice for the language. Never plays on its own: only after a click.

import RecordedTag from "./RecordedTag";
import { useCallback, useEffect, useRef, useState } from "react";
import { Volume2, Square, Loader2 } from "lucide-react";
import { langOf, splitForSpeech, MAX_SPEAK_CHARS, type LangCode } from "@/lib/next/lang";

type Phase = "idle" | "loading" | "playing";
type Source = "gemini" | "browser" | null;

/** A browser voice for the language, preferring the exact regional tag. */
export function pickVoice(voices: SpeechSynthesisVoice[], lang: LangCode): SpeechSynthesisVoice | null {
  const tag = langOf(lang).bcp47.toLowerCase();
  const norm = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().replace("_", "-");
  const primaries = lang === "zh" ? ["zh", "cmn"] : [lang];
  const matches = voices.filter((v) => primaries.some((p) => norm(v) === p || norm(v).startsWith(`${p}-`)));
  // Cantonese voices are listed under zh-HK / yue: not Mandarin.
  const usable = lang === "zh" ? matches.filter((v) => !/^zh-hk|^yue/.test(norm(v))) : matches;
  return usable.find((v) => norm(v) === tag) ?? usable.find((v) => v.localService) ?? usable[0] ?? null;
}

/** Browser voices load late in some browsers; wait briefly for them. */
export function loadVoices(synth: SpeechSynthesis): Promise<SpeechSynthesisVoice[]> {
  const now = synth.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      synth.removeEventListener?.("voiceschanged", done);
      resolve(synth.getVoices());
    };
    const timer = setTimeout(done, 1200);
    synth.addEventListener?.("voiceschanged", done);
  });
}

export default function SpeakButton({ text, lang, label }: { text: string; lang: LangCode; label?: string }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [source, setSource] = useState<Source>(null);
  const [note, setNote] = useState<string | null>(null); // visible message (no voice, tap again…)
  const [why, setWhy] = useState<string | null>(null); // why the Gemini voice was not used

  const run = useRef(0); // increments on every start/stop; stale async work checks it and quits
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [recordedAt, setRecordedAt] = useState<string | null>(null); // set while the clip being played is a recorded response
  const clips = useRef<Map<string, { url: string; recordedAt: string | null }>>(new Map()); // chunk text → object URL of its Gemini clip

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
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    setPhase("idle");
  }, []);

  // New text or language: stop, and forget clips made for the old text.
  useEffect(() => {
    const held = clips.current;
    return () => {
      stop();
      held.forEach((clip) => URL.revokeObjectURL(clip.url));
      held.clear();
    };
  }, [text, lang, stop]);

  useEffect(() => {
    setSource(null);
    setNote(null);
    setWhy(null);
    setRecordedAt(null);
  }, [text, lang]);

  const langName = langOf(lang).name;

  /** Fetch one chunk's Gemini clip. Returns its object URL, or the reason there is none. */
  const fetchClip = async (chunk: string, signal: AbortSignal): Promise<{ url: string; recordedAt: string | null } | { reason: string }> => {
    const have = clips.current.get(chunk);
    if (have) return have;
    try {
      const res = await fetch("/api/next/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: chunk, lang }), signal });
      if (res.ok && (res.headers.get("content-type") ?? "").startsWith("audio/")) {
        // The server marks a clip that came from a recorded response rather than a call made just now.
        const clip = { url: URL.createObjectURL(await res.blob()), recordedAt: res.headers.get("x-helios-recorded") };
        clips.current.set(chunk, clip);
        return clip;
      }
      const j = await res.json().catch(() => null);
      return { reason: typeof j?.error === "string" ? j.error : `voice service answered HTTP ${res.status}` };
    } catch (e) {
      if (signal.aborted) throw e;
      return { reason: "the voice service could not be reached" };
    }
  };

  const speakWithBrowser = async (chunks: string[], id: number) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setNote(`No voice available for ${langName} on this device`);
      setPhase("idle");
      return;
    }
    const synth = window.speechSynthesis;
    const voice = pickVoice(await loadVoices(synth), lang);
    if (run.current !== id) return;
    if (!voice) {
      setNote(`No voice available for ${langName} on this device`);
      setPhase("idle");
      return;
    }
    setSource("browser");
    setPhase("playing");
    synth.cancel();
    chunks.forEach((chunk, i) => {
      const u = new SpeechSynthesisUtterance(chunk);
      u.lang = voice.lang || langOf(lang).bcp47;
      u.voice = voice;
      const last = i === chunks.length - 1;
      u.onend = () => {
        if (last && run.current === id) setPhase("idle");
      };
      u.onerror = (ev) => {
        if (run.current !== id) return;
        // "canceled"/"interrupted" are our own stop(); anything else is a real failure.
        if (ev.error !== "canceled" && ev.error !== "interrupted") setNote(`The browser voice failed (${ev.error})`);
        setPhase("idle");
      };
      synth.speak(u);
    });
  };

  const start = async () => {
    const chunks = splitForSpeech(text, MAX_SPEAK_CHARS);
    if (!chunks.length) return;
    stop();
    const id = ++run.current;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setNote(null);
    setPhase("loading");

    try {
      for (let i = 0; i < chunks.length; i++) {
        const clip = await fetchClip(chunks[i], ctrl.signal);
        if (run.current !== id) return;
        if ("reason" in clip) {
          // Gemini voice unavailable: continue from this chunk with the browser voice, and say so.
          setWhy(clip.reason);
          await speakWithBrowser(chunks.slice(i), id);
          return;
        }
        setSource("gemini");
        setRecordedAt(clip.recordedAt);
        const el = new Audio(clip.url);
        audioRef.current = el;
        const ended = new Promise<"ended" | "error">((resolve) => {
          el.onended = () => resolve("ended");
          el.onerror = () => resolve("error");
        });
        try {
          await el.play();
        } catch {
          if (run.current !== id) return;
          // The browser refused to start audio this long after the click. The clip is kept,
          // so the next click plays it immediately.
          setNote("Ready. Press again to play");
          setPhase("idle");
          return;
        }
        if (run.current !== id) return;
        setPhase("playing");
        const how = await ended;
        if (run.current !== id) return;
        if (how === "error") {
          setNote("The audio clip could not be played");
          setPhase("idle");
          return;
        }
        if (i < chunks.length - 1) setPhase("loading");
      }
      if (run.current === id) setPhase("idle");
    } catch {
      /* aborted by stop() */
    }
  };

  const busy = phase !== "idle";
  const empty = !text.trim();
  const name = label ?? "Listen";

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 align-middle">
      <button
        type="button"
        className="v2-btn"
        data-active={busy}
        disabled={empty}
        onClick={() => (busy ? stop() : void start())}
        aria-label={busy ? `Stop reading aloud` : `${name}: read aloud in ${langName}`}
        aria-pressed={busy}
      >
        {phase === "loading" ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" /> : phase === "playing" ? <Square size={11} /> : <Volume2 size={13} />}
        {busy ? "Stop" : name}
      </button>
      <span aria-live="polite" className="inline-flex flex-wrap items-center gap-1.5">
        {source === "browser" && !note && (
          <span title={why ? `Gemini voice not used: ${why}` : undefined} className="mono rounded-[3px] border border-warn-400/40 px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider text-warn-300">
            browser voice
          </span>
        )}
        {source === "gemini" && phase !== "idle" && !note && (
          <span className="mono rounded-[3px] border border-line px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider text-white/45">Gemini voice</span>
        )}
        {source === "gemini" && phase !== "idle" && !note && recordedAt && <RecordedTag recorded={{ at: recordedAt }} />}
        {note && (
          <span title={why ? `Gemini voice not used: ${why}` : undefined} className="text-[10.5px] text-warn-300">
            {note}
          </span>
        )}
      </span>
    </span>
  );
}
