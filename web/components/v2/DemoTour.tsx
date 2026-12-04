"use client";

// Guided demo tours that drive the real app: each step can run an action first (fly the
// camera, open a tab, inject today's haze), then spotlights an element and explains it.
// One engine, one script per city; `next` chains them into a Singapore → Bangkok → Hanoi → India journey.

import { parseWalkState, WALK_KEY } from "@/lib/next/walkthrough";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PlayCircle, X, ChevronLeft, ChevronRight } from "lucide-react";
import { toursOff, useToursOff } from "@/lib/tourPreference";

export interface DemoStep {
  /** CSS selector to spotlight (omit for a centred card). */
  element?: string;
  title: string;
  body: string;
  /** Runs before the step is shown (navigate, open a tab, start a simulation…). */
  before?: () => void | Promise<void>;
  /** ms to wait after `before` so the UI settles (camera flights, data loads). */
  wait?: number;
  /** false keeps the page undimmed (e.g. to watch the map react). */
  dim?: boolean;
  /** Google products this step runs on, shown as a "Built on Google" strip. */
  google?: string[];
  /** The assessment criteria this step evidences, each with a one-line proof. */
  criteria?: { id: CriterionId; proof: string }[];
}

export type CriterionId = "tech" | "impact" | "innovation" | "ux";

// The four assessment criteria a step can evidence.
const CRITERIA: Record<CriterionId, { label: string; weight: string; colour: string }> = {
  tech: { label: "Technical Merit & Gen AI", weight: "40%", colour: "#a78bfa" },
  impact: { label: "Problem Alignment & Impact", weight: "25%", colour: "#34d399" },
  innovation: { label: "Innovation & Creativity", weight: "25%", colour: "#fbbf24" },
  ux: { label: "User Experience & Design", weight: "10%", colour: "#38bdf8" },
};

function CriterionStamps({ items }: { items: { id: CriterionId; proof: string }[] }) {
  return (
    <div className="mt-3 rounded-[6px] border border-white/10 bg-white/[0.03] px-2.5 py-2 space-y-2">
      {items.map(({ id, proof }) => {
        const c = CRITERIA[id];
        return (
          <div key={id} className="pl-2" style={{ borderLeft: `2px solid ${c.colour}` }}>
            <div className="mono text-[9.5px] uppercase tracking-[0.14em]" style={{ color: c.colour }}>
              ⚖ {c.label} · {c.weight}
            </div>
            <div className="text-[11.5px] text-white/80 mt-0.5 leading-snug" dangerouslySetInnerHTML={{ __html: proof }} />
          </div>
        );
      })}
    </div>
  );
}

const GOOGLE_COLOURS = ["#4285F4", "#EA4335", "#FBBC05", "#4285F4", "#34A853", "#EA4335"];

function BuiltOnGoogle({ products }: { products: string[] }) {
  return (
    <div className="mt-3 rounded-[6px] border border-white/10 bg-white/[0.03] px-2.5 py-2">
      <div className="text-[11px] font-semibold tracking-tight text-white/80">
        Built on{" "}
        {"Google".split("").map((ch, k) => (
          <span key={k} style={{ color: GOOGLE_COLOURS[k] }}>{ch}</span>
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1">
        {products.map((p, k) => (
          <span key={p} className="rounded-full px-2 py-[2px] text-[10.5px] text-white/85" style={{ border: `1px solid ${GOOGLE_COLOURS[k % 6]}66`, background: `${GOOGLE_COLOURS[k % 6]}14` }}>
            {p}
          </span>
        ))}
      </div>
    </div>
  );
}

const JOURNEY_DONE = "helios-journey-done";
const DONE_PREFIX = "helios-tour-done:";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function useRect(selector: string | undefined, tick: number) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    if (!selector) {
      setRect(null);
      return;
    }
    let raf = 0;
    const measure = () => {
      const el = document.querySelector(selector) as HTMLElement | null;
      if (el) {
        const r = el.getBoundingClientRect();
        setRect(r.width && r.height ? r : null);
      } else setRect(null);
      raf = requestAnimationFrame(measure);
    };
    const el = document.querySelector(selector) as HTMLElement | null;
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    measure();
    return () => cancelAnimationFrame(raf);
  }, [selector, tick]);
  return rect;
}

export default function DemoTour({
  steps,
  label = "Demo",
  autoStart = false,
  onFinish,
  required = false,
  next,
  journeyEnd = false,
  className = "",
}: {
  steps: DemoStep[];
  label?: string;
  /** Kept for callers; tours no longer remember being seen. */
  storageKey?: string;
  /** Start on every visit (not in film mode or with ?notour), so first-time viewers always get the walkthrough. */
  autoStart?: boolean;
  /** Runs when the last step's Finish is pressed (not on close). */
  onFinish?: () => void;
  /** No close button or Esc: the tour ends only with Finish. */
  required?: boolean;
  /** Multi-city journey: the last step's button opens the next city, whose tour then starts. */
  next?: { href: string; label: string; from?: string; to?: string };
  /** Last stop of the journey: finishing it stops tours auto-starting for the rest of this browser session. */
  journeyEnd?: boolean;
  className?: string;
}) {
  const [i, setI] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const [off, setOff] = useToursOff();

  const go = useCallback(
    async (n: number) => {
      if (n < 0 || n >= steps.length) {
        setI(null);
        return;
      }
      setBusy(true);
      try {
        await steps[n].before?.();
        if (steps[n].wait) await sleep(steps[n].wait!);
      } catch {}
      setI(n);
      setTick((t) => t + 1);
      setBusy(false);
    },
    [steps]
  );

  useEffect(() => {
    if (!autoStart) return;
    // Local testing: NEXT_PUBLIC_HELIOS_NO_TOUR=1 in .env.local stops the tour from starting by itself.
    if (process.env.NEXT_PUBLIC_HELIOS_NO_TOUR === "1") return;
    try {
      const q = new URLSearchParams(window.location.search);
      if (q.has("film") || q.has("notour") || toursOff()) return;
      // Unskippable while it runs, but once a city's tour is finished it never restarts in this
      // session: a visitor who roams back into a city keeps their plan and their view.
      if (sessionStorage.getItem(JOURNEY_DONE) || sessionStorage.getItem(DONE_PREFIX + label)) return;
      // The guided run has its own strip; a city's own tour stays closed while it is on.
      if (parseWalkState(sessionStorage.getItem(WALK_KEY)).on) return;
    } catch {}
    const t = setTimeout(() => go(0), 1500);
    return () => clearTimeout(t);
  }, [autoStart]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (i == null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !required) setI(null);
      if (e.key === "ArrowRight" && !busy) go(i + 1);
      if (e.key === "ArrowLeft" && !busy) go(i - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [i, busy, go, required]);

  const finish = () => {
    setI(null);
    try {
      sessionStorage.setItem(DONE_PREFIX + label, "1");
      if (journeyEnd) sessionStorage.setItem(JOURNEY_DONE, "1");
    } catch {}
    if (next) {
      // Country to country on the Google 3D globe, then into the next city's page.
      window.location.href = next.from && next.to ? `/fly?from=${next.from}&to=${next.to}&next=${encodeURIComponent(next.href)}` : next.href;
    } else onFinish?.();
  };

  const step = i != null ? steps[i] : null;
  const last = i === steps.length - 1;
  const rect = useRect(step?.element, tick);
  const pad = 6;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const cardW = Math.min(340, vw - 32);
  // Real card height (bodies and Google strips vary), so the card and its Next button stay on screen.
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardH, setCardH] = useState(320);
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setCardH(el.offsetHeight));
    ro.observe(el);
    setCardH(el.offsetHeight);
    return () => ro.disconnect();
  }, [i, mounted]);
  let cardStyle: React.CSSProperties = { left: (vw - cardW) / 2, top: "50%", transform: "translateY(-50%)" };
  if (rect) {
    const spaceRight = vw - rect.right;
    const left = spaceRight > cardW + 24 ? rect.right + 14 : rect.left > cardW + 24 ? rect.left - cardW - 14 : Math.max(16, Math.min(vw - cardW - 16, rect.left));
    const h = Math.min(cardH, vh - 32);
    const beside = spaceRight > cardW + 24 || rect.left > cardW + 24;
    const raw = beside ? rect.top : rect.bottom + 14 + h <= vh - 16 ? rect.bottom + 14 : rect.top - 14 - h;
    cardStyle = { left, top: Math.max(16, Math.min(vh - 16 - h, raw)) };
  }

  return (
    <>
      <button onClick={() => go(0)} disabled={busy} className={`v2-btn ${className}`} data-tour="demo-button" title={`Guided ${label.toLowerCase()} — drives the app for you`}>
        <PlayCircle size={13} className="text-signal-300" /> <span className="v2-lbl">{label}</span><span className="v2-lbl-short">Tour</span>
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={!off}
        onClick={() => {
          setOff(!off);
          if (!off) setI(null);
        }}
        className={`v2-btn ${className}`}
        data-tour="tour-switch"
        title={off ? "Tours are off: pages open without a walkthrough. Click to turn them back on." : "Tours start by themselves on each page. Click to turn them off and explore freely."}
      >
        <span aria-hidden="true" className={`relative inline-block h-3 w-6 rounded-full transition-colors ${off ? "bg-white/15" : "bg-signal-400/70"}`}>
          <span className={`absolute top-[2px] h-2 w-2 rounded-full bg-white transition-all ${off ? "left-[2px]" : "left-[14px]"}`} />
        </span>
        <span className="v2-lbl">Tours {off ? "off" : "on"}</span><span className="v2-lbl-short">{off ? "Off" : "On"}</span>
      </button>
      {mounted &&
        step &&
        createPortal(
          <div className="fixed inset-0 z-[1000] pointer-events-none">
            {rect ? (
              <div
                className="absolute rounded-[6px] transition-all duration-300"
                style={{ left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2, boxShadow: `${step.dim === false ? "" : "0 0 0 9999px rgba(3,6,10,0.62), "}0 0 0 2px #5eead4, 0 0 24px rgba(94,234,212,0.35)` }}
              />
            ) : (
              step.dim !== false && <div className="absolute inset-0 bg-[rgba(3,6,10,0.55)]" />
            )}
            <div className="v2 absolute pointer-events-auto v2-panel v2-ticks p-4 shadow-2xl transition-all duration-300 overflow-y-auto max-h-[calc(100vh-32px)]" ref={cardRef} style={{ ...cardStyle, width: cardW }} role="dialog" aria-label={step.title}>
              {step.google?.length ? <div className="absolute top-0 inset-x-0 h-[3px]" style={{ background: "linear-gradient(90deg,#4285F4 0 25%,#EA4335 25% 50%,#FBBC05 50% 75%,#34A853 75%)" }} /> : null}
              <div className="flex items-center justify-between gap-2">
                <span className="mono text-[9.5px] uppercase tracking-[0.16em] text-signal-300">
                  {label} · {i! + 1}/{steps.length}
                </span>
                <span className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      setOff(true);
                      setI(null);
                    }}
                    className="mono text-[9.5px] uppercase tracking-[0.12em] text-white/45 hover:text-white"
                    title="Close this tour and stop tours starting by themselves. Turn them back on with the Tours switch."
                  >
                    Turn tours off
                  </button>
                  {!required && (
                    <button onClick={() => setI(null)} className="text-white/40 hover:text-white" aria-label="Close tour">
                      <X size={14} />
                    </button>
                  )}
                </span>
              </div>
              <div className="text-[15px] text-white mt-1.5">{step.title}</div>
              <p className="text-[12.5px] text-white/70 mt-1.5 leading-relaxed" dangerouslySetInnerHTML={{ __html: step.body }} />
              {step.criteria?.length ? <CriterionStamps items={step.criteria} /> : null}
              {step.google?.length ? <BuiltOnGoogle products={step.google} /> : null}
              {/* Pinned to the card's bottom edge, so Next stays reachable when a long card scrolls on a short screen. */}
              <div className="sticky -bottom-4 z-10 -mx-4 -mb-4 px-4 pb-4 pt-2.5 mt-1 bg-[#0b0e13] flex items-center justify-between">
                <button onClick={() => go(i! - 1)} disabled={busy || i === 0} className="v2-btn !h-7 disabled:opacity-30">
                  <ChevronLeft size={13} /> Back
                </button>
                <div className="h-1 flex-1 mx-3 rounded bg-white/10 overflow-hidden">
                  <div className="h-full bg-signal-400 transition-all" style={{ width: `${((i! + 1) / steps.length) * 100}%` }} />
                </div>
                <button onClick={() => (last ? finish() : go(i! + 1))} disabled={busy} className="v2-btn-primary !h-7 whitespace-nowrap">
                  {busy ? "…" : last ? (next ? `Fly to ${next.label}` : "Finish") : "Next"} {(!last || next) && <ChevronRight size={13} />}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
