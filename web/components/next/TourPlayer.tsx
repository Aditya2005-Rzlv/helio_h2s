"use client";

// AI-directed tour: Gemini picks the shots and writes the captions; lib/next/tour.ts checks them
// and computes every camera position. This component fetches the script, lets the planner edit it
// (edits go through the same checks), flies the camera through window.__heliosSetView, and can
// record the fly-through with captions burnt in.
//
// The panel always says who wrote the script: Gemini (checked by code) or the standard recipe
// (with the reason Gemini was not used).
//
// Audio description (lib/next/audioDescription.ts): when it is on, each stop also has a description
// of what is on screen, written by code from the scene. It is spoken through the same voice route as
// SpeakButton (the browser's own voice if that is unavailable) or left to the user's screen reader,
// it is always available as a transcript, and the tour never moves to the next stop while a
// description is still being spoken. Captions are not changed by it.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowDown, ArrowUp, Clapperboard, Download, Loader2, Pause, Play, SkipBack, SkipForward, Square, Trash2, Video } from "lucide-react";
import { Label } from "@/components/v2/ui";
import type { ScenarioResult, Shock, WorldModifier } from "@/lib/compass/world/types";
import { recordGuard } from "@/lib/next/guardLog";
import RecordedTag, { readRecorded, type RecordedMark } from "./RecordedTag";
import { loadVoices, pickVoice } from "./SpeakButton";
import { readStored, useAnnounce, writeStored } from "@/lib/next/a11y";
import { AD, AD_SPEECH_RATE, buildDescriptionTrack, wavDurationSec, type AdPlace, type AdScene, type AdTrack } from "@/lib/next/audioDescription";
import {
  TOUR, allowedNumbers, buildTimeline, checkCaption, normBearing, recipeScript, scriptDuration, validateScript,
  type TourInput, type TourScript, type TourShot, type TourTimeline, type TourView,
} from "@/lib/next/tour";

export interface TourPlayerProps {
  areaName: string;
  areaView: TourView;
  modifiers: WorldModifier[];
  result: ScenarioResult | null;
  shocks: Shock[];
  year: number;
  onYearChange: (y: number) => void;
  onSelectModifier?: (id: string | null) => void;
  onActiveChange?: (active: boolean) => void;
  /** Position of the caption overlay (it is portalled to <body>). Default: bottom-centre, above the timeline. */
  captionClassName?: string;
  /** Named places in the area (stations, stops, named buildings). Audio description names the ones near each stop. */
  places?: AdPlace[];
  /** The palette the map is drawn in, so described colours match what is on screen. */
  colourBlind?: boolean;
}

const AD_PREF = { on: "helios.tour.audioDescription", delivery: "helios.tour.audioDescription.delivery", extended: "helios.tour.audioDescription.extended", caption: "helios.tour.audioDescription.caption" } as const;
type AdDelivery = "voice" | "screenreader";
/** The tour holds this far short of the next stop while a description is still being spoken. */
const HOLD_EPS = 0.05;

const MIME_CANDIDATES = ["video/webm;codecs=vp9", "video/webm", "video/mp4"];
const SHOCK_NAME: Record<string, string> = {
  heatwave: "heatwave", heavy_rain: "heavy rain", oil_price_spike: "oil price spike", pandemic: "pandemic",
  grid_carbon_spike: "dirtier grid", mrt_loop_closure: "Circle Line loop", haze: "haze",
};
const MOVE_NAME: Record<TourShot["move"], string> = { orbit: "orbit", push_in: "push in", flyover: "fly along", rise: "rise", hold: "hold" };

/** The deck.gl canvas (deck names it #deckgl-overlay); otherwise the largest canvas on the page. */
function findMapCanvas(): HTMLCanvasElement | null {
  const byId = document.querySelector<HTMLCanvasElement>("canvas#deckgl-overlay");
  if (byId && byId.width > 0 && byId.height > 0) return byId;
  let best: HTMLCanvasElement | null = null;
  document.querySelectorAll<HTMLCanvasElement>("canvas").forEach((c) => {
    if (c.width * c.height > (best ? best.width * best.height : 0)) best = c;
  });
  return best;
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

interface Recording {
  recorder: MediaRecorder;
  chunks: Blob[];
  src: HTMLCanvasElement;
  out: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  frames: number;
  checkedBlank: boolean;
}

export default function TourPlayer({ areaName, areaView, modifiers, result, shocks, year, onYearChange, onSelectModifier, onActiveChange, captionClassName, places, colourBlind }: TourPlayerProps) {
  const [loading, setLoading] = useState(false);
  const [script, setScript] = useState<TourScript | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [editNotes, setEditNotes] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<RecordedMark | null>(null); // set when the model's script was a recorded response
  const [edited, setEdited] = useState(false);
  const [playable, setPlayable] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [active, setActive] = useState(false);
  const [time, setTime] = useState(0);
  const [shotIdx, setShotIdx] = useState(0);
  const [noCamera, setNoCamera] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [recSupported, setRecSupported] = useState<boolean | null>(null);
  const [recording, setRecording] = useState(false);
  const [recMsg, setRecMsg] = useState<string | null>(null);
  const [download, setDownload] = useState<{ url: string; name: string; mb: number } | null>(null);
  // Audio description: preferences (kept in localStorage), measured clip lengths, and the voice in use.
  const [adOn, setAdOn] = useState(false);
  const [adDelivery, setAdDelivery] = useState<AdDelivery>("voice");
  const [adExtended, setAdExtended] = useState(false);
  const [adCaption, setAdCaption] = useState(false);
  const [measured, setMeasured] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [voiceSource, setVoiceSource] = useState<"gemini" | "browser" | "none" | null>(null);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [playRequest, setPlayRequest] = useState(0);
  const { message: announcement, announce, liveProps } = useAnnounce();

  // The plan as the tour sees it. Keyed on content, so a parent re-render with equal data changes nothing.
  const summary = result?.summary ?? null;
  const sigKey = useMemo(
    () =>
      JSON.stringify([
        areaName,
        modifiers.map((m) => [m.id, m.label, m.kind, m.metadata?.builtYear, m.economics?.capexUsd, m.geometry]),
        summary && [summary.cumulativeCO2AvoidedTonnes, summary.costPerTonneUsd, summary.heatExposureReducedPct, summary.totalCapexUsd, summary.tripsShiftedPerDay],
        shocks,
      ]),
    [areaName, modifiers, summary, shocks]
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const input: TourInput = useMemo(() => ({ areaName, modifiers, summary, shocks }), [sigKey]);
  const allowed = useMemo(() => allowedNumbers(input), [input]);
  const { longitude, latitude, zoom, pitch, bearing } = areaView;
  const view = useMemo<TourView>(() => ({ longitude, latitude, zoom, pitch, bearing }), [longitude, latitude, zoom, pitch, bearing]);
  // The description track: what is said at each stop and how long each stop lasts with it on.
  const placesKey = useMemo(() => JSON.stringify((places ?? []).map((p) => [p.name, p.pos])), [places]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const adScene = useMemo<AdScene>(() => ({ input, areaView: view, places: places ?? [], colourBlind }), [input, view, placesKey, colourBlind]);
  // A screen reader reads the caption (its live region) and then the description, so both count toward the time.
  const adIncludeCaption = adDelivery === "screenreader" || adCaption;
  const adTrack = useMemo<AdTrack | null>(
    () => (adOn && script ? buildDescriptionTrack(script, adScene, { mode: adExtended ? "extended" : "standard", lang: "en", includeCaption: adIncludeCaption, measured: adDelivery === "voice" ? measured : undefined }) : null),
    [adOn, script, adScene, adExtended, adIncludeCaption, adDelivery, measured]
  );
  // With audio description on, stops last as long as the track says (never shorter than the script).
  const playScript = adTrack?.script ?? script;
  const timeline = useMemo<TourTimeline | null>(() => (playScript ? buildTimeline(playScript, input, view) : null), [playScript, input, view]);
  const total = timeline?.total ?? 0;

  // Live values for the animation loop (it must not restart when props change).
  const live = useRef({ script: playScript, timeline, year, onYearChange, onSelectModifier, onActiveChange, reduced, areaName, adTrack, adDelivery, voiceSource, source: script, adScene, adExtended, adIncludeCaption, measured });
  live.current = { script: playScript, timeline, year, onYearChange, onSelectModifier, onActiveChange, reduced, areaName, adTrack, adDelivery, voiceSource, source: script, adScene, adExtended, adIncludeCaption, measured };
  // The voice: one description at a time. `busy` is true from the moment a description is asked for until it has been spoken.
  const voice = useRef({ run: 0, busy: false, paused: false, held: 0, audio: null as HTMLAudioElement | null, synth: false, abort: null as AbortController | null });
  const clips = useRef<Map<string, { url: string; sec: number | null }>>(new Map());
  const prepAbort = useRef<AbortController | null>(null);
  const speakStopRef = useRef<(i: number) => void>(() => {});
  const tRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const lastTs = useRef(0);
  const lastUi = useRef(0);
  const idxRef = useRef(-1);
  const recRef = useRef<Recording | null>(null);
  const downloadRef = useRef<string | null>(null);

  useEffect(() => {
    setAdOn(readStored(AD_PREF.on, "0") === "1");
    setAdDelivery(readStored(AD_PREF.delivery, "voice") === "screenreader" ? "screenreader" : "voice");
    setAdExtended(readStored(AD_PREF.extended, "0") === "1");
    setAdCaption(readStored(AD_PREF.caption, "0") === "1");
  }, []);

  useEffect(() => {
    setMounted(true);
    setRecSupported(typeof MediaRecorder !== "undefined" && typeof HTMLCanvasElement !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function");
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    setReduced(mq.matches);
    const on = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);

  // ---- Camera -------------------------------------------------------------------------------

  const setView = useCallback((v: TourView) => {
    const f = (window as any).__heliosSetView;
    if (typeof f === "function") f({ ...v, bearing: normBearing(v.bearing) });
    else setNoCamera(true);
  }, []);

  /** Put the map, the year and the selection where the tour is at time t. */
  const applyAt = useCallback(
    (t: number, force = false) => {
      const { script: sc, timeline: tl, reduced: still } = live.current;
      if (!sc || !tl || !sc.shots.length) return;
      const i = tl.shotIndexAt(t);
      const changed = i !== idxRef.current;
      if (changed || force) {
        idxRef.current = i;
        setShotIdx(i);
        const shot = sc.shots[i];
        if (shot.year !== live.current.year) live.current.onYearChange(shot.year);
        if (changed) live.current.onSelectModifier?.(shot.target.type === "change" ? shot.target.modifierId : null);
        if (changed) speakStopRef.current(i);
        if (still) setView(tl.stillView(i));
      }
      if (!still) setView(tl.viewAt(t));
    },
    [setView]
  );

  // ---- Recording ----------------------------------------------------------------------------

  const drawRecFrame = useCallback(() => {
    const r = recRef.current;
    const { script: sc, areaName: area } = live.current;
    if (!r || !sc) return;
    const { ctx, out, src } = r;
    const W = out.width, H = out.height;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    try {
      ctx.drawImage(src, 0, 0, W, H);
    } catch {
      /* the caption is still drawn; the blank-frame check below reports it */
    }
    r.frames++;
    if (!r.checkedBlank && r.frames === 45) {
      r.checkedBlank = true;
      try {
        let lit = 0;
        for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.3], [0.75, 0.3], [0.3, 0.7], [0.7, 0.7]]) {
          const d = ctx.getImageData(Math.floor(W * fx), Math.floor(H * fy), 8, 8).data;
          for (let k = 0; k < d.length; k += 4) if (d[k] + d[k + 1] + d[k + 2] > 0) lit++;
        }
        if (lit === 0) setRecMsg("The map frames are coming out blank, so this video will only show captions. The map must be mounted with its `recordable` option for video capture.");
      } catch {
        /* reading pixels is only a diagnostic */
      }
    }
    const shot = sc.shots[Math.max(0, idxRef.current)];
    if (!shot) return;
    const size = Math.max(18, Math.round(H / 24));
    ctx.font = `600 ${size}px Inter, system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    const lines = wrapLines(ctx, shot.caption, W * 0.8);
    const lh = Math.round(size * 1.32);
    const pad = Math.round(size * 1.1);
    const bandTop = H - (lines.length * lh + pad * 2.4);
    const grad = ctx.createLinearGradient(0, bandTop - pad * 2, 0, H);
    grad.addColorStop(0, "rgba(4,7,12,0)");
    grad.addColorStop(0.35, "rgba(4,7,12,0.72)");
    grad.addColorStop(1, "rgba(4,7,12,0.9)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, bandTop - pad * 2, W, H - bandTop + pad * 2);
    ctx.fillStyle = "#ffffff";
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = 6;
    lines.forEach((l, i) => ctx.fillText(l, W / 2, bandTop + pad + (i + 0.8) * lh));
    ctx.shadowBlur = 0;
    const small = Math.max(11, Math.round(size * 0.5));
    ctx.font = `500 ${small}px ui-monospace, "Geist Mono", Menlo, monospace`;
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.fillText(`HELIOS · ${area} · ${shot.year} · modelled scenario, not a forecast`.toUpperCase(), W / 2, H - Math.round(pad * 0.55));
  }, []);

  const stopRecording = useCallback(() => {
    const r = recRef.current;
    if (!r) return;
    recRef.current = null;
    try {
      if (r.recorder.state !== "inactive") r.recorder.stop();
    } catch {
      setRecMsg("The recording could not be finished.");
    }
    setRecording(false);
  }, []);

  // ---- Audio description voice ---------------------------------------------------------------

  const stopVoice = useCallback(() => {
    const v = voice.current;
    v.run++;
    v.busy = false;
    v.paused = false;
    v.held = 0;
    v.abort?.abort();
    v.abort = null;
    if (v.audio) {
      v.audio.onended = null;
      v.audio.onerror = null;
      v.audio.pause();
      v.audio = null;
    }
    if (v.synth && typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    v.synth = false;
    setSpeaking(false);
  }, []);

  /** One description's clip from the voice route (the route SpeakButton uses), with its real length. */
  const fetchClip = useCallback(async (text: string, signal: AbortSignal): Promise<{ url: string; sec: number | null } | { reason: string }> => {
    const have = clips.current.get(text);
    if (have) return have;
    try {
      const res = await fetch("/api/next/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, lang: "en" }), signal });
      if (res.ok && (res.headers.get("content-type") ?? "").startsWith("audio/")) {
        const bytes = await res.arrayBuffer();
        const clip = { url: URL.createObjectURL(new Blob([bytes], { type: "audio/wav" })), sec: wavDurationSec(bytes) };
        clips.current.set(text, clip);
        return clip;
      }
      const j = await res.json().catch(() => null);
      return { reason: typeof j?.error === "string" ? j.error : `the voice service answered HTTP ${res.status}` };
    } catch (e) {
      if (signal.aborted) throw e;
      return { reason: "the voice service could not be reached" };
    }
  }, []);

  const speakWithBrowser = useCallback(async (text: string, id: number) => {
    const v = voice.current;
    const done = () => {
      if (v.run !== id) return;
      v.busy = false;
      v.synth = false;
      setSpeaking(false);
    };
    const none = () => {
      setVoiceSource("none");
      setVoiceNote("This device has no English voice, so the description is not spoken. It is in the transcript.");
      done();
    };
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return none();
    const synth = window.speechSynthesis;
    const bv = pickVoice(await loadVoices(synth), "en");
    if (v.run !== id) return;
    if (!bv) return none();
    setVoiceSource("browser");
    const u = new SpeechSynthesisUtterance(text);
    u.lang = bv.lang || "en-SG";
    u.voice = bv;
    u.rate = 1; // a description is shortened to fit, never sped up
    u.onend = done;
    u.onerror = (ev) => {
      if (v.run !== id) return;
      if (ev.error !== "canceled" && ev.error !== "interrupted") setVoiceNote(`The browser voice failed (${ev.error}). The description is in the transcript.`);
      done();
    };
    v.synth = true;
    synth.cancel();
    synth.speak(u);
    if (v.paused) synth.pause();
  }, []);

  /** Speak the description of stop i. Any description still being spoken is stopped first: one voice at a time. */
  const speakStop = useCallback(
    (i: number) => {
      const { adTrack: track, adDelivery: delivery, voiceSource: src } = live.current;
      const d = track?.descriptions[i];
      stopVoice();
      if (!d || delivery !== "voice" || src === "none" || !d.spokenText) return;
      const v = voice.current;
      const id = ++v.run;
      v.busy = true;
      setSpeaking(true);
      void (async () => {
        if (src !== "browser") {
          const ctrl = new AbortController();
          v.abort = ctrl;
          let clip: Awaited<ReturnType<typeof fetchClip>>;
          try {
            clip = await fetchClip(d.spokenText, ctrl.signal);
          } catch {
            return; // stopped while loading
          }
          if (v.run !== id) return;
          if ("url" in clip) {
            setVoiceSource("gemini");
            const el = new Audio(clip.url);
            v.audio = el;
            const finish = () => {
              if (v.run !== id) return;
              v.busy = false;
              v.audio = null;
              setSpeaking(false);
            };
            el.onended = finish;
            el.onerror = () => {
              if (v.run !== id) return;
              setVoiceNote("The audio clip could not be played. The description is in the transcript.");
              finish();
            };
            if (v.paused) return; // resume() starts it
            try {
              await el.play();
              return;
            } catch {
              if (v.run !== id) return;
              // The browser would not start the clip: fall back to its own voice.
              el.onended = null;
              el.onerror = null;
              v.audio = null;
            }
          } else setVoiceNote(`Gemini voice not used: ${clip.reason}.`);
        }
        await speakWithBrowser(d.spokenText, id);
      })();
    },
    [fetchClip, speakWithBrowser, stopVoice]
  );
  speakStopRef.current = speakStop;

  const pauseVoice = useCallback(() => {
    const v = voice.current;
    if (!v.busy) return;
    v.paused = true;
    v.audio?.pause();
    if (v.synth && "speechSynthesis" in window) window.speechSynthesis.pause();
  }, []);

  const resumeVoice = useCallback(() => {
    const v = voice.current;
    if (!v.paused) return;
    v.paused = false;
    if (v.audio) void v.audio.play().catch(() => {});
    if (v.synth && "speechSynthesis" in window) window.speechSynthesis.resume();
  }, []);

  /**
   * Fetch the clip for every stop before playing, and use each clip's REAL length in the fit rule:
   * a description whose clip is too long for its stop is shortened (or the stop lengthened) and its
   * new clip fetched, for at most three rounds. If the voice route is unavailable the browser's own
   * voice is used, with estimated lengths, and the tour waits for it at each stop.
   */
  const prepareVoice = useCallback(async (): Promise<boolean> => {
    const { source: sc, adScene: scene, adExtended: extended, adIncludeCaption: includeCaption } = live.current;
    if (!sc) return false;
    prepAbort.current?.abort();
    const ctrl = new AbortController();
    prepAbort.current = ctrl;
    const map = new Map(live.current.measured);
    try {
      rounds: for (let round = 0; round < 3; round++) {
        const t = buildDescriptionTrack(sc, scene, { mode: extended ? "extended" : "standard", lang: "en", includeCaption, measured: map });
        const todo = t.descriptions.filter((d) => d.spokenText && !map.has(d.spokenText));
        if (!todo.length) break;
        for (let k = 0; k < todo.length; k++) {
          setPreparing(`Preparing the voice: clip ${k + 1} of ${todo.length}${round ? " (shortened to fit)" : ""}…`);
          const clip = await fetchClip(todo[k].spokenText, ctrl.signal);
          if ("reason" in clip) {
            setVoiceSource("browser");
            setVoiceNote(`Gemini voice not used: ${clip.reason}. The browser's own voice is used instead, with estimated timing.`);
            break rounds;
          }
          setVoiceSource("gemini");
          // A clip whose length cannot be read keeps its estimate; the tour still waits for it to finish.
          if (clip.sec) map.set(todo[k].spokenText, clip.sec);
          else break rounds;
        }
      }
    } catch {
      setPreparing(null);
      return false; // stopped while preparing
    }
    if (ctrl.signal.aborted) {
      setPreparing(null);
      return false;
    }
    setMeasured(map);
    setPreparing(null);
    return true;
  }, [fetchClip]);

  // ---- Transport ----------------------------------------------------------------------------

  const cancelFrame = () => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  };

  const end = useCallback(
    (rewind: boolean) => {
      cancelFrame();
      prepAbort.current?.abort();
      stopVoice();
      setPlaying(false);
      setActive(false);
      stopRecording();
      idxRef.current = -1;
      live.current.onSelectModifier?.(null);
      if (rewind) {
        tRef.current = 0;
        setTime(0);
        setShotIdx(0);
      }
    },
    [stopRecording, stopVoice]
  );

  const tick = useCallback(
    (ts: number) => {
      const tl = live.current.timeline;
      if (!tl) return end(true);
      const dt = Math.min(0.1, Math.max(0, (ts - lastTs.current) / 1000));
      lastTs.current = ts;
      let t = tRef.current + dt;
      // A description is still being spoken: stay on this stop until it has finished.
      const v = voice.current;
      if (v.busy && idxRef.current >= 0) {
        const i = idxRef.current;
        const boundary = (i + 1 < tl.starts.length ? tl.starts[i + 1] : tl.total) - HOLD_EPS;
        if (t >= boundary) {
          t = Math.max(tRef.current, Math.min(t, boundary));
          v.held += dt;
          // A voice that never reports its end must not stop the tour for good.
          const limit = Math.max(10, (live.current.adTrack?.descriptions[i]?.durationSec ?? 0) * 1.5);
          if (v.held > limit) {
            stopVoice();
            setVoiceNote("The voice did not report that it had finished, so the tour moved on. The description is in the transcript.");
          }
        }
      }
      if (t >= tl.total) {
        tRef.current = tl.total;
        applyAt(tl.total);
        drawRecFrame();
        setTime(tl.total);
        return end(false);
      }
      tRef.current = t;
      applyAt(t);
      drawRecFrame();
      if (ts - lastUi.current > 100) {
        lastUi.current = ts;
        setTime(t);
      }
      rafRef.current = requestAnimationFrame(tick);
    },
    [applyAt, drawRecFrame, end, stopVoice]
  );

  const play = useCallback(() => {
    const tl = live.current.timeline;
    if (!tl || !tl.total) return;
    if (tRef.current >= tl.total - 0.01) tRef.current = 0;
    cancelFrame();
    setActive(true);
    setPlaying(true);
    if (recRef.current?.recorder.state === "paused") recRef.current.recorder.resume();
    resumeVoice();
    applyAt(tRef.current, true);
    lastTs.current = performance.now();
    rafRef.current = requestAnimationFrame(tick);
  }, [applyAt, tick, resumeVoice]);

  const pause = useCallback(() => {
    cancelFrame();
    setPlaying(false);
    pauseVoice();
    if (recRef.current?.recorder.state === "recording") recRef.current.recorder.pause();
  }, [pauseVoice]);

  /** Play, fetching the description clips first when a voice will speak them. */
  const startPlay = useCallback(async () => {
    const l = live.current;
    const resuming = tRef.current > 0 && !!l.timeline && tRef.current < l.timeline.total - 0.01;
    if (l.adTrack && l.adDelivery === "voice" && l.voiceSource !== "browser" && l.voiceSource !== "none" && !resuming) {
      if (!(await prepareVoice())) return;
      // Play from an effect, after the timeline has been rebuilt with the measured lengths.
      setPlayRequest((n) => n + 1);
    } else play();
  }, [play, prepareVoice]);
  useEffect(() => {
    if (playRequest) play();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playRequest]);

  const seek = useCallback(
    (t: number) => {
      tRef.current = t;
      setTime(t);
      setActive(true);
      applyAt(t, true);
      drawRecFrame();
    },
    [applyAt, drawRecFrame]
  );

  const record = useCallback(() => {
    setRecMsg(null);
    const src = findMapCanvas();
    if (!src || !src.width || !src.height) return setRecMsg("Could not find the map canvas to record.");
    try {
      const scale = Math.min(1, 1920 / Math.max(src.width, src.height));
      const out = document.createElement("canvas");
      out.width = Math.max(2, Math.round((src.width * scale) / 2) * 2);
      out.height = Math.max(2, Math.round((src.height * scale) / 2) * 2);
      const ctx = out.getContext("2d");
      if (!ctx) return setRecMsg("This browser could not create a canvas to record on.");
      const mime = MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported?.(m));
      const recorder = new MediaRecorder(out.captureStream(30), { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 8_000_000 });
      const rec: Recording = { recorder, chunks: [], src, out, ctx, frames: 0, checkedBlank: false };
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) rec.chunks.push(e.data);
      };
      recorder.onerror = () => setRecMsg("The browser stopped the recording with an error.");
      recorder.onstop = () => {
        const type = recorder.mimeType || mime || "video/webm";
        const blob = new Blob(rec.chunks, { type });
        if (!blob.size) return setRecMsg("The recording came out empty. Playback still works; this browser may not support recording a canvas.");
        if (downloadRef.current) URL.revokeObjectURL(downloadRef.current);
        const url = URL.createObjectURL(blob);
        downloadRef.current = url;
        const slug = live.current.areaName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "area";
        setDownload({ url, name: `helios-tour-${slug}.${/mp4/.test(type) ? "mp4" : "webm"}`, mb: blob.size / 1_048_576 });
      };
      end(true);
      setDownload(null);
      recRef.current = rec;
      setRecording(true);
      recorder.start(1000);
      play();
    } catch (e: any) {
      recRef.current = null;
      setRecording(false);
      setRecMsg(`Recording could not start in this browser (${e?.message ?? "unknown error"}). Playback still works.`);
    }
  }, [end, play]);

  // Tell the page when a tour is on screen (skip the initial "false").
  const firstActive = useRef(true);
  useEffect(() => {
    if (firstActive.current) {
      firstActive.current = false;
      return;
    }
    live.current.onActiveChange?.(active);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") end(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, end]);

  useEffect(
    () => () => {
      cancelFrame();
      const r = recRef.current;
      recRef.current = null;
      try {
        if (r && r.recorder.state !== "inactive") {
          r.recorder.onstop = null;
          r.recorder.stop();
        }
      } catch {
        /* unmounting */
      }
      if (downloadRef.current) URL.revokeObjectURL(downloadRef.current);
      prepAbort.current?.abort();
      const v = voice.current;
      v.run++;
      v.abort?.abort();
      v.audio?.pause();
      if (v.synth && "speechSynthesis" in window) window.speechSynthesis.cancel();
      clips.current.forEach((c) => URL.revokeObjectURL(c.url));
      clips.current.clear();
    },
    []
  );

  // ---- Script: fetch, edit, re-check ----------------------------------------------------------

  const direct = useCallback(async () => {
    end(true);
    setLoading(true);
    setEditNotes([]);
    setEdited(false);
    let next: TourScript, probs: string[] = [], why: string | null = null, rec: RecordedMark | null = null;
    try {
      const res = await fetch("/api/next/tour", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ areaName, areaView: view, modifiers, summary, shocks }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.script) throw new Error(data?.error ? `the tour service said: ${data.error}` : `the tour service returned HTTP ${res.status}`);
      recordGuard(data.guard);
      // Never trust the wire: run the same checks again here before anything is shown or played.
      const v = validateScript(data.script, input, data.script.source === "gemini" ? "gemini" : "recipe");
      if (!v.ok) throw new Error("the script from the tour service did not pass the checks");
      next = v.script;
      probs = [...(Array.isArray(data.problems) ? data.problems.filter((p: unknown) => typeof p === "string") : []), ...v.problems];
      why = typeof data.note === "string" ? data.note : null;
      rec = readRecorded(data.guard?.recorded);
    } catch (e: any) {
      next = recipeScript(input);
      why = e?.message && /tour service/.test(e.message) ? e.message : "the tour service could not be reached";
    }
    setScript(next);
    setProblems(probs);
    setNote(why);
    setRecorded(rec);
    setPlayable(true);
    setLoading(false);
    announce(`Tour ready: ${next.shots.length} stops, ${Math.round(scriptDuration(next))} seconds. ${next.source === "gemini" ? "Written by Gemini and checked by code." : "This is the standard tour; Gemini was not used."}`);
  }, [areaName, view, modifiers, summary, shocks, input, end, announce]);

  const recheck = useCallback(
    (draft: TourScript, lead?: string) => {
      const v = validateScript(draft, input, draft.source);
      setScript(v.script);
      setPlayable(v.ok);
      setEditNotes([...(lead && (v.problems.length || !v.ok) ? [lead] : []), ...v.problems]);
    },
    [input]
  );

  // The plan changed under an existing script: re-check it (shots for deleted changes are dropped and reported).
  const scriptRef = useRef(script);
  scriptRef.current = script;
  const firstInput = useRef(true);
  useEffect(() => {
    if (firstInput.current) {
      firstInput.current = false;
      return;
    }
    const cur = scriptRef.current;
    if (!cur) return;
    const v = validateScript(cur, input, cur.source);
    if (JSON.stringify(v.script) === JSON.stringify(cur) && v.ok) return;
    end(true);
    setScript(v.script);
    setPlayable(v.ok);
    setEditNotes(["The plan changed after this tour was written, so it was checked again.", ...v.problems]);
  }, [input, end]);

  const editShots = (fn: (shots: TourShot[]) => TourShot[]) => {
    if (!script) return;
    end(true);
    setEdited(true);
    recheck({ ...script, shots: fn(script.shots.map((s) => ({ ...s }))) });
  };
  const move = (i: number, d: -1 | 1) =>
    editShots((s) => {
      const j = i + d;
      if (j < 1 || j >= s.length) return s;
      [s[i], s[j]] = [s[j], s[i]];
      return s;
    });
  const setCaption = (i: number, caption: string) => {
    if (!script) return;
    setEdited(true);
    setScript({ ...script, shots: script.shots.map((s, k) => (k === i ? { ...s, caption } : s)) });
  };

  const targetName = (s: TourShot) =>
    s.target.type === "overview"
      ? "Whole area"
      : s.target.type === "change"
        ? modifiers.find((m) => m.id === (s.target as { modifierId: string }).modifierId)?.label || "Change"
        : `Stress test: ${SHOCK_NAME[shocks[(s.target as { shockIndex: number }).shockIndex]?.type] ?? "disruption"}`;

  const current = script?.shots[Math.min(shotIdx, (script?.shots.length ?? 1) - 1)] ?? null;
  const fixes = [...problems, ...editNotes];

  // ---- Stops: jump, next, previous, and the keys for them --------------------------------------

  const startOfStop = (i: number) => (timeline ? Math.min(timeline.starts[i] + (i === 0 ? 0 : TOUR.transitionSec), timeline.total) : 0);
  const goToStop = (i: number) => {
    if (!timeline || !script) return;
    seek(startOfStop(Math.min(script.shots.length - 1, Math.max(0, i))));
  };
  const stopCount = script?.shots.length ?? 0;
  const canPlay = playable && total > 0 && !preparing;
  /** K plays or pauses, N and P move a stop. Only while focus is on the tour controls, never while typing. */
  const onTransportKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === "k") {
      e.preventDefault();
      if (playing) pause();
      else if (canPlay) void startPlay();
    } else if (k === "n" && stopCount) {
      e.preventDefault();
      goToStop((active ? shotIdx : -1) + 1);
    } else if (k === "p" && stopCount) {
      e.preventDefault();
      goToStop((active ? shotIdx : 1) - 1);
    }
  };

  const setAdPref = (key: keyof typeof AD_PREF, value: string, apply: () => void) => {
    end(true); // stop lengths change with these settings, so the tour starts again
    writeStored(AD_PREF[key], value);
    apply();
  };
  const currentDescription = adTrack?.descriptions[Math.min(shotIdx, adTrack.descriptions.length - 1)] ?? null;
  // One voice at a time: when this page's voice reads the caption, the screen reader is not also sent it.
  const captionLive = adOn && adDelivery === "voice" && adCaption ? "off" : "polite";

  return (
    <div className="v2-panel p-3 space-y-3 text-[12px] text-white/80" data-tour-player role="region" aria-label="Tour of this plan">
      <div {...liveProps} className="sr-only">{announcement}</div>
      <div className="flex items-center justify-between gap-2">
        <Label className="flex items-center gap-1.5">
          <Clapperboard size={12} aria-hidden /> Tour of this plan
        </Label>
        <button type="button" className={script ? "v2-btn" : "v2-btn-primary"} onClick={direct} disabled={loading} aria-busy={loading}>
          {loading ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Clapperboard size={13} aria-hidden />}
          {loading ? "Writing the tour…" : script ? "Direct again" : "Direct a tour"}
        </button>
      </div>

      {!script && !loading && (
        <p className="text-[11.5px] leading-relaxed text-white/50">
          Gemini picks what to show and writes the captions. Code checks every number against your plan and works out every camera move. If Gemini is not available you get the standard tour, and it says so.
        </p>
      )}

      {script && (
        <>
          <div className="space-y-1.5">
            <div className="text-[13px] text-white">{script.title}</div>
            <div
              data-tour-source={script.source}
              className={`mono inline-flex items-start gap-1.5 rounded-[3px] border px-1.5 py-[2px] text-[10px] uppercase tracking-wider ${script.source === "gemini" ? "border-signal-400/30 text-signal-300" : "border-warn-400/30 text-warn-300"}`}
            >
              {script.source === "gemini" ? "Written by Gemini, checked by code" : `Standard tour (Gemini unavailable${note ? `: ${note}` : ""})`}
              {edited ? " · edited by you" : ""}
            </div>
            <RecordedTag recorded={recorded} className="block" />
            {fixes.length > 0 && (
              <details className="text-[11px] text-white/55">
                <summary className="cursor-pointer text-warn-300">
                  {fixes.length} {fixes.length === 1 ? "note" : "notes"} from the checker
                </summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {fixes.map((p, i) => (
                    <li key={i}>{p}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>

          <ol className="max-h-[38vh] space-y-1.5 overflow-y-auto v2-scroll pr-1" aria-label="Stops in this tour">
            {script.shots.map((s, i) => {
              const c = checkCaption(s.caption, allowed);
              const on = active && i === shotIdx;
              return (
                <li key={s.id} aria-current={on ? "step" : undefined} className={`rounded-[4px] border p-2 ${on ? "border-signal-400/50 bg-signal-400/[0.06]" : "border-line"}`}>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="mono text-[10px] text-white/45 hover:text-white"
                      title="Jump to this shot"
                      aria-label={`Jump to stop ${i + 1}: ${targetName(s)}${on ? " (showing now)" : ""}`}
                      onClick={() => goToStop(i)}
                    >
                      {String(i + 1).padStart(2, "0")}
                    </button>
                    <span className="min-w-0 flex-1 truncate text-[12px] text-white">{targetName(s)}</span>
                    <span className="mono shrink-0 text-[10px] text-white/40">
                      {MOVE_NAME[s.move]} · {s.durationSec}s · {s.year}
                    </span>
                    <button type="button" className="text-white/40 hover:text-white disabled:opacity-20" disabled={i <= 1} onClick={() => move(i, -1)} aria-label={`Move shot ${i + 1} earlier`}>
                      <ArrowUp size={13} aria-hidden />
                    </button>
                    <button type="button" className="text-white/40 hover:text-white disabled:opacity-20" disabled={i === 0 || i === script.shots.length - 1} onClick={() => move(i, 1)} aria-label={`Move shot ${i + 1} later`}>
                      <ArrowDown size={13} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="text-white/40 hover:text-risk-300 disabled:opacity-20"
                      disabled={i === 0 || script.shots.length <= 2}
                      onClick={() => editShots((sh) => sh.filter((_, k) => k !== i))}
                      aria-label={`Delete shot ${i + 1}`}
                    >
                      <Trash2 size={13} aria-hidden />
                    </button>
                  </div>
                  <textarea
                    value={s.caption}
                    rows={3}
                    maxLength={TOUR.maxCaption + 40}
                    onChange={(e) => setCaption(i, e.target.value)}
                    onBlur={() => script && recheck(script)}
                    aria-label={`Caption for shot ${i + 1}`}
                    className="mt-1.5 w-full resize-none rounded-[3px] border border-line bg-ink-1/60 px-2 py-1 text-[12px] leading-snug text-white/90 outline-none focus:border-white/25 focus-visible:ring-1 focus-visible:ring-signal-300"
                  />
                  {!c.ok && (
                    <div role="status" className="mt-1 flex items-start gap-1 text-[10.5px] leading-snug text-warn-300">
                      <AlertTriangle size={11} className="mt-[1px] shrink-0" aria-hidden />
                      <span>
                        {[...(c.invented.length ? [`${c.invented.join(", ")} ${c.invented.length === 1 ? "is" : "are"} not in this plan's numbers`] : []), ...c.issues].join("; ")}. If left like this, the standard caption is used instead.
                      </span>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>

          <div className="space-y-2" role="group" aria-label="Tour controls" onKeyDown={onTransportKey}>
            <div className="flex flex-wrap items-center gap-2">
              {playing ? (
                <button type="button" className="v2-btn" onClick={pause} aria-keyshortcuts="K">
                  <Pause size={13} aria-hidden /> Pause
                </button>
              ) : (
                <button type="button" className="v2-btn-primary" onClick={() => void startPlay()} disabled={!canPlay} aria-keyshortcuts="K">
                  <Play size={13} aria-hidden /> {active && time > 0 && time < total ? "Resume" : "Play"}
                </button>
              )}
              <button type="button" className="v2-btn" onClick={() => end(true)} disabled={!active && !preparing}>
                <Square size={12} aria-hidden /> Stop
              </button>
              <button type="button" className="v2-btn !px-2" onClick={() => goToStop((active ? shotIdx : 1) - 1)} disabled={!total || (active && shotIdx === 0)} aria-label="Previous stop" aria-keyshortcuts="P" title="Previous stop (P)">
                <SkipBack size={13} aria-hidden />
              </button>
              <button type="button" className="v2-btn !px-2" onClick={() => goToStop((active ? shotIdx : -1) + 1)} disabled={!total || (active && shotIdx >= stopCount - 1)} aria-label="Next stop" aria-keyshortcuts="N" title="Next stop (N)">
                <SkipForward size={13} aria-hidden />
              </button>
              <span className="mono ml-auto text-[10.5px] text-white/45" aria-label={`Position ${fmtTime(time)} of ${fmtTime(total)}`}>
                {fmtTime(time)} / {fmtTime(total)}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={total || 1}
              step={0.1}
              value={Math.min(time, total)}
              onChange={(e) => seek(Number(e.target.value))}
              aria-label="Tour position"
              aria-valuetext={`${fmtTime(Math.min(time, total))} of ${fmtTime(total)}${active && script ? `, stop ${shotIdx + 1} of ${script.shots.length}` : ""}`}
              className="w-full accent-teal-300"
            />
            <p className="text-[10.5px] text-white/45">With focus on these controls: K plays or pauses, N is the next stop, P the previous one. Escape stops the tour.</p>
            {!playable && <div role="status" className="text-[11px] text-risk-300">This tour cannot be played as it stands (see the checker notes). Use “Direct again” to start over.</div>}
            {noCamera && <div role="status" className="text-[11px] text-warn-300">The map is not accepting camera moves right now, so only the captions and the year are changing.</div>}
            {reduced && <div className="text-[11px] text-white/45">Reduced motion is on: the tour cuts between still views instead of flying.</div>}
          </div>

          <fieldset className="space-y-2 border-t border-line pt-2.5" data-audio-description>
            <legend className="sr-only">Audio description</legend>
            <label className="flex cursor-pointer items-start gap-2 text-[12px] text-white">
              <input type="checkbox" className="mt-0.5" checked={adOn} onChange={(e) => setAdPref("on", e.target.checked ? "1" : "0", () => setAdOn(e.target.checked))} />
              <span>
                Audio description
                <span className="block text-[10.5px] leading-snug text-white/55">Says what is on the map at each stop and the caption does not: where the view is, what the change looks like and its size, and what the colours mark. Stops last longer so each description can finish.</span>
              </span>
            </label>
            {adOn && (
              <div className="space-y-2 pl-6">
                <div role="radiogroup" aria-label="Who reads the descriptions" className="space-y-1">
                  {([["voice", "This page's voice", "Gemini voice, or the browser's own voice if that is unavailable."], ["screenreader", "My screen reader", "No audio from this page. Each description is sent to the screen reader after the caption."]] as const).map(([id, name, hint]) => (
                    <label key={id} className="flex cursor-pointer items-start gap-2 text-[11.5px] text-white/85">
                      <input type="radio" name="tour-ad-delivery" className="mt-0.5" checked={adDelivery === id} onChange={() => setAdPref("delivery", id, () => setAdDelivery(id))} />
                      <span>
                        {name}
                        <span className="block text-[10.5px] leading-snug text-white/55">{hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
                {adDelivery === "voice" && (
                  <label className="flex cursor-pointer items-start gap-2 text-[11.5px] text-white/85">
                    <input type="checkbox" className="mt-0.5" checked={adCaption} onChange={(e) => setAdPref("caption", e.target.checked ? "1" : "0", () => setAdCaption(e.target.checked))} />
                    <span>
                      The voice reads each caption too
                      <span className="block text-[10.5px] leading-snug text-white/55">Otherwise captions stay on screen and go to a screen reader as before. If you use a screen reader with this page's voice, turn this on so two voices do not speak at once.</span>
                    </span>
                  </label>
                )}
                <label className="flex cursor-pointer items-start gap-2 text-[11.5px] text-white/85">
                  <input type="checkbox" className="mt-0.5" checked={adExtended} onChange={(e) => setAdPref("extended", e.target.checked ? "1" : "0", () => setAdExtended(e.target.checked))} />
                  <span>
                    Full descriptions
                    <span className="block text-[10.5px] leading-snug text-white/55">Stops are lengthened (up to {AD.maxStopSec} seconds each) so nothing is left out. Without this, only the first two parts of each description are guaranteed.</span>
                  </span>
                </label>

                {adTrack && (
                  <>
                    <div className="text-[11px] leading-snug text-white/70" data-ad-current>
                      <span className="mono text-[9.5px] uppercase tracking-wider text-white/45">{active ? `Stop ${shotIdx + 1} description` : "First description"}{speaking ? " · speaking" : ""}</span>
                      <span className="block">{(active ? currentDescription : adTrack.descriptions[0])?.text}</span>
                    </div>
                    <div role="status" className="space-y-1 text-[10.5px] leading-snug text-white/55">
                      {preparing && <div className="text-white/80">{preparing}</div>}
                      <div>
                        Tour length with descriptions: {fmtTime(total)}{adTrack.totalExtendedSec > 0 ? ` (${adTrack.totalExtendedSec.toFixed(1)} s longer)` : ""}.{" "}
                        {adDelivery === "voice"
                          ? voiceSource === "gemini" ? "Timed from the real length of each voice clip." : voiceSource === "browser" ? "Spoken by the browser's own voice; timing is estimated and the tour waits for the voice at each stop." : voiceSource === "none" ? "No voice on this device: transcript only." : `Timing is estimated at ${AD_SPEECH_RATE.spaced.unitsPerMin} words a minute (an assumed rate) until the voice clips have been fetched.`
                          : `Timing is estimated at ${AD_SPEECH_RATE.spaced.unitsPerMin} words a minute (an assumed rate): this page cannot tell when a screen reader has finished.`}
                      </div>
                      {voiceNote && <div className="text-warn-300">{voiceNote}</div>}
                    </div>
                    {adTrack.report.length > 0 && (
                      <details className="text-[10.5px] text-white/55">
                        <summary className="cursor-pointer text-warn-300">
                          {adTrack.report.length} timing {adTrack.report.length === 1 ? "note" : "notes"}: what was left out or lengthened
                        </summary>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4">
                          {adTrack.report.map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                    <details className="text-[11px] text-white/70" data-ad-transcript>
                      <summary className="cursor-pointer text-white">Read transcript</summary>
                      <ol className="mt-1.5 space-y-2 pl-4 list-decimal">
                        {adTrack.descriptions.map((d, i) => (
                          <li key={d.shotId}>
                            <span className="block text-white/85">{script.shots[i] ? targetName(script.shots[i]) : `Stop ${i + 1}`} · {script.shots[i]?.year}</span>
                            <span className="block"><span className="text-white/45">Caption: </span>{script.shots[i]?.caption}</span>
                            <span className="block"><span className="text-white/45">Description: </span>{d.text}</span>
                            {d.dropped.length > 0 && <span className="block text-white/45">Left out to fit the time: {d.dropped.map((c) => c.text).join(" ")}</span>}
                          </li>
                        ))}
                      </ol>
                    </details>
                  </>
                )}
                <p className="text-[10.5px] leading-snug text-white/45">
                  Descriptions are written by code from the plan&apos;s geometry and the map scene, in English only, and checked against a short list of rules taken from public audio-description guidance. This has not been tested with blind or low-vision users or with a screen reader, and it is not a claim of conformance to any standard.
                </p>
              </div>
            )}
          </fieldset>

          <div className="space-y-1.5 border-t border-line pt-2.5">
            <div className="flex items-center gap-2">
              <button type="button" className="v2-btn" onClick={record} disabled={!recSupported || recording || !playable || !total} data-active={recording}>
                <Video size={13} aria-hidden /> {recording ? "Recording…" : "Record video"}
              </button>
              {download && (
                <a className="v2-btn" href={download.url} download={download.name}>
                  <Download size={13} aria-hidden /> <span className="sr-only">Download the recording: </span>{download.name} <span className="text-white/40">{download.mb.toFixed(1)} MB</span>
                </a>
              )}
            </div>
            {recSupported === false && <div role="status" className="text-[11px] text-warn-300">This browser cannot record video from the map (it lacks MediaRecorder or canvas capture). Playing the tour still works; to save a video, use a current Chrome, Edge or Firefox.</div>}
            {recording && <div role="status" className="text-[11px] text-white/45">Recording the map with captions. It stops at the end of the tour, or when you press Stop.</div>}
            {adOn && <div className="text-[11px] text-white/45">The recorded video has no sound, so the audio description is not in it. The transcript above has the same text.</div>}
            {recMsg && <div role="status" className="text-[11px] text-warn-300">{recMsg}</div>}
          </div>
        </>
      )}

      {mounted &&
        createPortal(
          <div className={captionClassName ?? "fixed bottom-28 left-1/2 z-[60] w-[min(760px,calc(100vw-2rem))] -translate-x-1/2"} style={{ pointerEvents: "none" }}>
            <div className="flex flex-col items-center gap-2 text-center">
              {active && current && script && (
                <div className="mono rounded-[3px] bg-black/60 px-2 py-[2px] text-[10.5px] uppercase tracking-wider text-white/70">
                  Shot {shotIdx + 1} of {script.shots.length} · {current.year} · modelled
                </div>
              )}
              <div aria-live={captionLive} aria-atomic="true" className={active && current ? "rounded-md bg-black/75 px-5 py-3 text-[22px] font-medium leading-snug text-white shadow-lg" : "sr-only"}>
                {active && current ? current.caption : ""}
              </div>
              {/* The description as text for a screen reader. Silent when this page's voice is speaking it, so two voices never talk at once. */}
              <div aria-live={adOn && adDelivery === "screenreader" ? "polite" : "off"} aria-atomic="true" className="sr-only" data-ad-live>
                {adOn && active && currentDescription ? currentDescription.text : ""}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
