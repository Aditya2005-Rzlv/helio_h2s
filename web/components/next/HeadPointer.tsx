"use client";

// Head pointer: move an on-screen pointer by turning the head, and press a control by resting on
// it or by a long blink. For people who cannot use a mouse, a trackpad or a touch screen.
//
// The camera picture is read on this device by MediaPipe Face Landmarker and is never sent or
// stored; only the pointer position leaves the tracker. The rules (pose, smoothing, snapping,
// dwell, blink) are in lib/next/headPointer.ts and are checked by scripts/verify-head-pointer.ts.
// Another tracker (a switch device, an eye tracker) can drive the same pointer by sending
// HEAD_SAMPLE_EVENT, and then the camera is not needed.
//
// Limits, stated on screen too: sliders cannot be dragged, the 3D map cannot be panned, and text
// still needs a keyboard or the voice input. Not tested with people who have motor impairments.

import { useEffect, useRef, useState } from "react";
import { BlinkPress, Dwell, HEAD_SAMPLE_EVENT, OneEuro, Stillness, edgeScroll, headPose, restingPose, snapTarget, toScreen, type Box, type HeadSample, type Pose, type PointerSettings } from "@/lib/next/headPointer";

const VISION_VERSION = "0.10.14";
const VISION_MODULE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VISION_VERSION}/vision_bundle.mjs`;
const VISION_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VISION_VERSION}/wasm`;
const FACE_MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const CLICKABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, label[for], [role="button"], [role="tab"], [role="switch"], [role="radio"], [role="checkbox"], [role="menuitem"], [role="option"]';

type Status = "starting" | "loading" | "calibrating" | "on" | "paused" | "no-face" | "no-camera" | "failed";

const STATUS_TEXT: Record<Status, string> = {
  starting: "Asking for the camera…",
  loading: "Loading the face tracker…",
  calibrating: "Look at the middle of the screen and hold still…",
  on: "On. Rest the pointer on a button to press it.",
  paused: "Paused. Rest on Resume to carry on.",
  "no-face": "Looking for your face. Face the camera.",
  "no-camera": "The camera could not be used. Allow the camera for this site and turn the head pointer on again.",
  failed: "The face tracker could not be loaded. Check the connection and turn the head pointer on again.",
};

export default function HeadPointer({ settings, onOff }: { settings: PointerSettings; onOff: () => void }) {
  const [status, setStatus] = useState<Status>("starting");
  const [paused, setPaused] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const dotRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<SVGCircleElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const recentre = useRef<() => void>(() => {});
  const offRef = useRef(onOff);
  offRef.current = onOff;

  useEffect(() => {
    let stopped = false;
    let frame = 0;
    let stream: MediaStream | null = null;
    let landmarker: { detectForVideo: (v: HTMLVideoElement, t: number) => any; close?: () => void } | null = null;

    const fx = new OneEuro(1, 0.02), fy = new OneEuro(1, 0.02);
    const dwell = new Dwell(), still = new Stillness(), blink = new BlinkPress();
    const ids = new WeakMap<Element, string>();
    let nextId = 0;
    let targets: { box: Box; el: HTMLElement }[] = [];
    let lastScan = 0;
    let held: string | null = null;
    let rest: Pose | null = null;
    let restSamples: Pose[] = [];
    let lastFace = 0;
    let lastVideoTime = -1;
    let external = 0;
    let pos = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    let shown: Status = "starting";
    const say = (s: Status) => {
      if (s !== shown && !stopped) {
        shown = s;
        setStatus(s);
      }
    };
    recentre.current = () => {
      rest = null;
      restSamples = [];
      fx.reset();
      fy.reset();
      dwell.reset();
    };

    const scan = () => {
      const out: { box: Box; el: HTMLElement }[] = [];
      const w = window.innerWidth, h = window.innerHeight;
      const all = document.querySelectorAll<HTMLElement>(CLICKABLE);
      for (let i = 0; i < all.length && out.length < 400; i++) {
        const el = all[i];
        if (pausedRef.current && !el.closest("[data-head-pointer-controls]")) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > h || r.right < 0 || r.left > w) continue;
        // Only what is really on top can be pressed: nothing behind a dialog or a panel.
        const top = document.elementFromPoint(Math.min(w - 1, Math.max(0, r.left + r.width / 2)), Math.min(h - 1, Math.max(0, r.top + r.height / 2)));
        if (!top || !(el === top || el.contains(top) || top.contains(el))) continue;
        let id = ids.get(el);
        if (!id) ids.set(el, (id = `t${nextId++}`));
        out.push({ el, box: { id, left: r.left, top: r.top, right: r.right, bottom: r.bottom } });
      }
      targets = out;
    };

    const press = (el: HTMLElement | null, at: { x: number; y: number }) => {
      if (!el) {
        // Empty ground over a drawn surface: send the click to that point, as a mouse would.
        const under = document.elementFromPoint(at.x, at.y);
        if (!under) return;
        const init = { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, view: window, button: 0 };
        for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) under.dispatchEvent(type.startsWith("pointer") ? new PointerEvent(type, { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true }) : new MouseEvent(type, init));
        return;
      }
      el.focus({ preventScroll: true });
      if (el instanceof HTMLSelectElement) {
        try {
          el.showPicker?.();
        } catch {
          /* the browser wants a real gesture; the list still has focus */
        }
        return;
      }
      if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "file", "range", "color"].includes(el.type))) return;
      el.click();
    };

    const draw = (target: { box: Box } | null, progress: number, visible: boolean) => {
      const dot = dotRef.current, ring = ringRef.current, box = boxRef.current;
      if (dot) {
        dot.style.transform = `translate(${pos.x - 22}px, ${pos.y - 22}px)`;
        dot.style.opacity = visible ? "1" : "0.25";
      }
      if (ring) ring.style.strokeDashoffset = String(119.4 * (1 - progress));
      if (box) {
        if (target) {
          const b = target.box;
          box.style.display = "block";
          box.style.transform = `translate(${b.left - 4}px, ${b.top - 4}px)`;
          box.style.width = `${b.right - b.left + 8}px`;
          box.style.height = `${b.bottom - b.top + 8}px`;
        } else box.style.display = "none";
      }
    };

    const step = (now: number, shut: number | null) => {
      if (now - lastScan > 200) {
        scan();
        lastScan = now;
      }
      const hit = snapTarget(pos, targets.map((t) => t.box), 36, held);
      held = hit?.id ?? null;
      const found = hit ? targets.find((t) => t.box.id === hit.id) ?? null : null;
      const under = found ? null : document.elementFromPoint(pos.x, pos.y);
      const onSurface = !!under && !pausedRef.current && (under.tagName === "CANVAS" || under instanceof SVGElement);
      const dwellId = found ? found.box.id : onSurface ? still.update(pos) : null;
      const s = settingsRef.current;
      const { progress, press: fire } = dwell.update(dwellId, now, s.dwellMs);
      const blinked = s.blinkPress && shut !== null && blink.update(shut, shut, now);
      if (fire || (blinked && dwellId)) press(found?.el ?? null, onSurface && still.point ? still.point : pos);
      if (!pausedRef.current) {
        const dy = edgeScroll(pos.y, window.innerHeight);
        if (dy) {
          let el: Element | null = document.elementFromPoint(pos.x, Math.min(window.innerHeight - 1, Math.max(0, pos.y)));
          while (el && el !== document.body) {
            const st = getComputedStyle(el).overflowY;
            if ((st === "auto" || st === "scroll") && el.scrollHeight > el.clientHeight + 1) break;
            el = el.parentElement;
          }
          if (el && el !== document.body) el.scrollTop += dy;
          else window.scrollBy(0, dy);
        }
      }
      draw(found, progress, true);
    };

    const onSample = (e: Event) => {
      const d = (e as CustomEvent<HeadSample>).detail;
      if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.y)) return;
      const now = performance.now();
      external = now;
      pos = { x: Math.min(window.innerWidth - 1, Math.max(0, d.x)), y: Math.min(window.innerHeight - 1, Math.max(0, d.y)) };
      say(pausedRef.current ? "paused" : "on");
      step(now, typeof d.blink === "number" ? d.blink : null);
    };
    window.addEventListener(HEAD_SAMPLE_EVENT, onSample);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") offRef.current();
    };
    window.addEventListener("keydown", onKey);

    const loop = () => {
      if (stopped) return;
      frame = requestAnimationFrame(loop);
      const video = videoRef.current;
      const now = performance.now();
      if (!landmarker || !video || video.readyState < 2 || now - external < 500 || video.currentTime === lastVideoTime) return;
      lastVideoTime = video.currentTime;
      let result: any;
      try {
        result = landmarker.detectForVideo(video, now);
      } catch {
        return;
      }
      const pose = headPose(result?.faceLandmarks?.[0]);
      if (!pose) {
        if (now - lastFace > 1500) {
          say("no-face");
          dwell.reset();
          draw(null, 0, false);
        }
        return;
      }
      lastFace = now;
      if (!rest) {
        restSamples.push(pose);
        say("calibrating");
        if (restSamples.length >= 20) rest = restingPose(restSamples);
        return;
      }
      say(pausedRef.current ? "paused" : "on");
      const raw = toScreen(pose, rest, { width: window.innerWidth, height: window.innerHeight }, settingsRef.current.sensitivity);
      pos = { x: fx.next(raw.x, now / 1000), y: fy.next(raw.y, now / 1000) };
      const cats: { categoryName: string; score: number }[] = result?.faceBlendshapes?.[0]?.categories ?? [];
      const l = cats.find((c) => c.categoryName === "eyeBlinkLeft")?.score, r = cats.find((c) => c.categoryName === "eyeBlinkRight")?.score;
      step(now, typeof l === "number" && typeof r === "number" ? Math.min(l, r) : null);
    };

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      } catch {
        say("no-camera");
        return;
      }
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {});
      }
      say("loading");
      try {
        const vision = await import(/* webpackIgnore: true */ VISION_MODULE);
        const files = await vision.FilesetResolver.forVisionTasks(VISION_WASM);
        const make = (delegate: "GPU" | "CPU") => vision.FaceLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: FACE_MODEL, delegate }, runningMode: "VIDEO", numFaces: 1, outputFaceBlendshapes: true });
        landmarker = await make("GPU").catch(() => make("CPU"));
      } catch {
        say("failed");
        return;
      }
      if (stopped) return;
      say("calibrating");
      lastFace = performance.now();
      loop();
    })();

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      window.removeEventListener(HEAD_SAMPLE_EVENT, onSample);
      window.removeEventListener("keydown", onKey);
      stream?.getTracks().forEach((t) => t.stop());
      landmarker?.close?.();
    };
  }, []);

  const label = paused && (status === "on" || status === "paused") ? STATUS_TEXT.paused : STATUS_TEXT[status];

  return (
    <div data-head-pointer>
      {/* What the pointer is resting on. */}
      <div ref={boxRef} aria-hidden className="pointer-events-none fixed left-0 top-0 z-[2147483000] hidden rounded-[6px] border-[3px] border-[#ffe14d] shadow-[0_0_0_2px_rgba(0,0,0,0.7)]" />
      {/* The pointer, with a ring that fills while it rests on something. */}
      <div ref={dotRef} aria-hidden className="pointer-events-none fixed left-0 top-0 z-[2147483001] h-11 w-11 transition-opacity">
        <svg viewBox="0 0 44 44" className="h-11 w-11">
          <circle cx="22" cy="22" r="19" fill="none" stroke="rgba(0,0,0,0.55)" strokeWidth="5" />
          <circle ref={ringRef} cx="22" cy="22" r="19" fill="none" stroke="#ffe14d" strokeWidth="4" strokeLinecap="round" strokeDasharray="119.4" strokeDashoffset="119.4" transform="rotate(-90 22 22)" />
          <circle cx="22" cy="22" r="5" fill="#ffe14d" stroke="#000" strokeWidth="1.5" />
        </svg>
      </div>
      <section
        data-head-pointer-controls
        aria-label="Head pointer"
        className="fixed left-1/2 top-14 z-[2147482000] flex max-w-[calc(100vw-1rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-[8px] border border-white/40 bg-black/90 px-2.5 py-2 text-white shadow-lg"
      >
        <video ref={videoRef} muted playsInline aria-hidden className="h-12 w-16 -scale-x-100 rounded-[4px] bg-black object-cover" />
        <p role="status" aria-live="polite" className="max-w-[260px] text-[13px] leading-snug">
          {label}
        </p>
        <button type="button" onClick={() => recentre.current()} className="min-h-[48px] min-w-[96px] rounded-[6px] border border-white/60 px-3 text-[14px] font-semibold">
          Recentre
        </button>
        <button type="button" aria-pressed={paused} onClick={() => setPaused((p) => !p)} className="min-h-[48px] min-w-[96px] rounded-[6px] border border-white/60 px-3 text-[14px] font-semibold">
          {paused ? "Resume" : "Pause"}
        </button>
        <button type="button" onClick={onOff} className="min-h-[48px] min-w-[96px] rounded-[6px] border border-white/60 bg-white px-3 text-[14px] font-semibold text-black">
          Turn off
        </button>
      </section>
    </div>
  );
}
