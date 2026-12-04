"use client";

// Accessibility settings, on every page: text size, contrast and the head pointer. One button at
// the left edge opens it. Choices are kept on this device (lib/next/accessPrefs.ts).

import dynamic from "next/dynamic";
import { useEffect, useId, useRef, useState } from "react";
import { PersonStanding, X } from "lucide-react";
import { useFocusTrap } from "@/lib/next/a11y";
import { loadAccessPrefs, setAccessPrefs, TEXT_SIZES, useAccessPrefs, type Contrast } from "@/lib/next/accessPrefs";
import { POINTER_LIMITS } from "@/lib/next/headPointer";

const HeadPointer = dynamic(() => import("./HeadPointer"), { ssr: false });

const CONTRASTS: { id: Contrast; label: string }[] = [
  { id: "standard", label: "Standard" },
  { id: "high", label: "High contrast" },
];

const choice = (on: boolean) => `min-h-[48px] rounded-[6px] border px-3 text-[14px] font-semibold ${on ? "border-[#5eead4] bg-[#5eead4] text-black" : "border-white/50 text-white hover:border-white"}`;

export default function AccessPanel() {
  const prefs = useAccessPrefs();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const title = useId();
  useEffect(() => {
    loadAccessPrefs();
  }, []);
  useFocusTrap(dialog, open, () => setOpen(false));

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="fixed left-0 top-[62%] z-[900] flex h-12 w-12 items-center justify-center rounded-r-[8px] border border-l-0 border-white/40 bg-black/85 text-white hover:bg-black"
        title="Accessibility settings"
      >
        <PersonStanding size={22} aria-hidden />
        <span className="sr-only">Accessibility settings</span>
      </button>

      {open && (
        <div className="fixed inset-0 z-[2147481000] flex items-center justify-start bg-black/50 p-3" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={title} className="max-h-[calc(100dvh-1.5rem)] w-[min(420px,100%)] overflow-y-auto rounded-[10px] border border-white/40 bg-[#0b0f17] p-4 text-white shadow-2xl">
            <div className="flex items-center justify-between gap-3">
              <h2 id={title} className="text-[18px] font-semibold">Accessibility</h2>
              <button type="button" onClick={() => setOpen(false)} className="flex h-12 w-12 items-center justify-center rounded-[6px] border border-white/50" aria-label="Close accessibility settings">
                <X size={18} aria-hidden />
              </button>
            </div>

            <fieldset className="mt-4">
              <legend className="text-[14px] font-semibold">Text size</legend>
              <div role="radiogroup" aria-label="Text size" className="mt-2 grid grid-cols-2 gap-2">
                {TEXT_SIZES.map((t) => (
                  <button key={t.id} type="button" role="radio" aria-checked={prefs.text === t.id} onClick={() => setAccessPrefs({ text: t.id })} className={choice(prefs.text === t.id)}>
                    {t.label}
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset className="mt-4">
              <legend className="text-[14px] font-semibold">Contrast</legend>
              <div role="radiogroup" aria-label="Contrast" className="mt-2 grid grid-cols-2 gap-2">
                {CONTRASTS.map((c) => (
                  <button key={c.id} type="button" role="radio" aria-checked={prefs.contrast === c.id} onClick={() => setAccessPrefs({ contrast: c.id })} className={choice(prefs.contrast === c.id)}>
                    {c.label}
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset className="mt-4">
              <legend className="text-[14px] font-semibold">Head pointer</legend>
              <p className="mt-1 text-[13px] leading-snug text-white/80">
                Move a pointer by turning your head and press a button by resting on it. Uses the camera. The picture is read on this device and is never sent or saved.
              </p>
              <button
                type="button"
                role="switch"
                aria-checked={prefs.headPointer}
                onClick={() => {
                  setAccessPrefs({ headPointer: !prefs.headPointer });
                  if (!prefs.headPointer) setOpen(false);
                }}
                className={`mt-2 w-full ${choice(prefs.headPointer)}`}
              >
                {prefs.headPointer ? "Head pointer is on. Turn off" : "Turn on head pointer"}
              </button>
              <label className="mt-3 block text-[13px]">
                Pointer speed: {prefs.pointer.sensitivity.toFixed(1)}
                <input type="range" min={POINTER_LIMITS.sensitivity[0]} max={POINTER_LIMITS.sensitivity[1]} step={0.1} value={prefs.pointer.sensitivity} onChange={(e) => setAccessPrefs({ pointer: { ...prefs.pointer, sensitivity: Number(e.target.value) } })} className="mt-1 block h-8 w-full" />
              </label>
              <label className="mt-2 block text-[13px]">
                Rest time before a press: {(prefs.pointer.dwellMs / 1000).toFixed(1)} seconds
                <input type="range" min={POINTER_LIMITS.dwellMs[0]} max={POINTER_LIMITS.dwellMs[1]} step={100} value={prefs.pointer.dwellMs} onChange={(e) => setAccessPrefs({ pointer: { ...prefs.pointer, dwellMs: Number(e.target.value) } })} className="mt-1 block h-8 w-full" />
              </label>
              <label className="mt-2 flex min-h-[48px] items-center gap-2 text-[13px]">
                <input type="checkbox" checked={prefs.pointer.blinkPress} onChange={(e) => setAccessPrefs({ pointer: { ...prefs.pointer, blinkPress: e.target.checked } })} className="h-5 w-5" />
                Also press with a long blink (half a second or more)
              </label>
              <p className="mt-1 text-[12px] leading-snug text-white/70">Sliders cannot be dragged and the 3D map cannot be moved with the head pointer. Typing still needs a keyboard or the voice input. Press Escape to turn it off.</p>
            </fieldset>
          </div>
        </div>
      )}

      {prefs.headPointer && <HeadPointer settings={prefs.pointer} onOff={() => setAccessPrefs({ headPointer: false })} />}
    </>
  );
}
