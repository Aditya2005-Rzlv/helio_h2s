"use client";

// The guided run: a tour card that points at the control for the action in hand, moves on when that
// control is pressed, and names the Google products at work. It never blocks a click: the ring
// around the control and the dimming let every press through. → or PageDown moves to the next step, ← or
// PageUp goes back, Esc ends the run. A step on another page opens as an ordinary page change, or
// through a flight of the 3D globe when it is in another country; a step on the page already open
// only changes the strip. It starts from /login or /walkthrough and follows the visitor from page
// to page (session storage).

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Check, ChevronLeft, ChevronRight, ListChecks, MessageSquareText, X } from "lucide-react";
import { DEFAULT_BRAND, readBrand, type Brand } from "@/lib/next/brand";
import { flightHref, hrefOf, moveStep, parseWalkState, readSaved, WALK_KEY, WALK_STEPS, type WalkState } from "@/lib/next/walkthrough";

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
const HIDDEN_ON = ["/walkthrough", "/login", "/welcome", "/fly"];
/** Google's four colours, used for the dot on each product tag as on the printed brochure. */
const GOOGLE_COLOURS = ["#4285F4", "#EA4335", "#FBBC04", "#34A853"];
const CARD_W = 360;

const words = (el: Element) => ((el as HTMLElement).innerText ?? "").replace(/\s+/g, " ").replace(/\s\d+$/, "").trim();
const hasSize = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width > 4 && r.height > 4;
};
/** True when the middle of the control can be seen and pressed: inside the window and not scrolled out of its list. */
const inView = (el: Element) => {
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false;
  const top = document.elementFromPoint(x, y);
  return !top || el.contains(top) || !!top.closest("[data-guide]");
};
/** The control a label names: its exact words first, then its title, accessible name or placeholder, then words that start with it. */
function findControl(label: string): HTMLElement | null {
  const want = label.toLowerCase();
  const all = [...document.querySelectorAll<HTMLElement>('button, a, [role="tab"], label, input, textarea')].filter((el) => !el.closest("[data-guide]") && hasSize(el));
  const named = (el: HTMLElement) => [el.title, el.getAttribute("aria-label"), el.getAttribute("placeholder")].map((v) => (v ?? "").toLowerCase());
  return (
    all.find((el) => words(el).toLowerCase() === want) ??
    all.find((el) => named(el).some((v) => v === want || (v && v.startsWith(want)))) ??
    all.find((el) => words(el).toLowerCase().startsWith(want)) ??
    null
  );
}
/** The control's place on screen, and the left and right edges of the panel or dialog it sits in, which the card keeps clear of. */
interface Box { x: number; y: number; w: number; h: number; ax: number; ar: number }
/** The column or dialog a control belongs to: its widest ancestor that is still a tall, narrow block. */
function panelOf(el: HTMLElement): DOMRect {
  let found = el.getBoundingClientRect();
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const r = p.getBoundingClientRect();
    if (r.width > window.innerWidth * 0.6) break;
    if (r.height >= window.innerHeight * 0.45) found = r;
  }
  return found;
}

export default function WalkthroughBar() {
  const [listOpen, setListOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<WalkState>({ on: false, index: 0 });
  const [note, setNote] = useState("");
  const [brand, setBrand] = useState<Brand>(DEFAULT_BRAND);
  /** Which action of the step is in hand. */
  const [sub, setSub] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [view, setView] = useState({ w: 1280, h: 800 });
  const [cardH, setCardH] = useState(200);
  const cardRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef<HTMLElement | null>(null);
  /** The control last scrolled into view, so the guide brings each one up once and then leaves scrolling to the reader. */
  const scrolledRef = useRef<HTMLElement | null>(null);

  // Read on every page change: the start pages write the state before they send the visitor on.
  useEffect(() => {
    try {
      setState(parseWalkState(window.sessionStorage.getItem(WALK_KEY)));
      setBrand(readBrand(window.localStorage));
    } catch {
      // storage blocked: the run stays off
    }
  }, [pathname]);

  const save = (s: WalkState) => {
    setState(s);
    try {
      if (s.on) window.sessionStorage.setItem(WALK_KEY, JSON.stringify(s));
      else window.sessionStorage.removeItem(WALK_KEY);
      window.dispatchEvent(new CustomEvent("helios-walk", { detail: s }));
    } catch {
      // the run still works on this page
    }
  };

  const goTo = useCallback(
    (next: number) => {
      if (next === state.index || next < 0 || next >= WALK_STEPS.length) return;
      const forward = next > state.index;
      const step = WALK_STEPS[next];
      const { href, missing } = hrefOf(step, readSaved(window.localStorage));
      setNote(missing ? "Nothing is saved in this browser for this step yet, so it opens the planning page. Create it there first." : "");
      save({ on: true, index: next });
      const here = window.location.pathname + window.location.search;
      if (href === here || (href.split("?")[0] === window.location.pathname && step.via === "stay")) return;
      // A step in another country flies there on the globe, from wherever the previous step was.
      const from = WALK_STEPS[state.index];
      if (typeof step.via === "object" && forward) window.location.assign(flightHref(step.via.fly.from, step.via.fly.to, href));
      else if (typeof from.via === "object" && !forward) window.location.assign(flightHref(from.via.fly.to, from.via.fly.from, href));
      else router.push(href);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.index, router],
  );
  const go = useCallback((dir: -1 | 1) => goTo(moveStep(state.index, dir)), [goTo, state.index]);

  useEffect(() => {
    if (!state.on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        go(1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        go(-1);
      } else if (e.key === "Escape") save({ on: false, index: 0 });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.on, go]);

  const active = state.on && !HIDDEN_ON.includes(pathname ?? "");
  const step = WALK_STEPS[state.index] ?? WALK_STEPS[0];
  const label = active ? step.targets?.[sub] ?? null : null;

  useEffect(() => setSub(0), [state.index]);

  // Follow the control for the action in hand: it may appear after a press, move when the panel scrolls, or leave.
  useEffect(() => {
    if (!active) return;
    const look = () => {
      setView((v) => (v.w === window.innerWidth && v.h === window.innerHeight ? v : { w: window.innerWidth, h: window.innerHeight }));
      const el = label ? findControl(label) : null;
      if (el && el !== scrolledRef.current && !inView(el)) {
        scrolledRef.current = el;
        el.scrollIntoView({ block: "center", inline: "nearest" });
      }
      targetRef.current = el;
      if (!el || !inView(el)) return setBox((b) => (b ? null : b));
      const r = el.getBoundingClientRect();
      const a = panelOf(el);
      const next: Box = { x: r.left, y: r.top, w: r.width, h: r.height, ax: Math.min(a.left, r.left), ar: Math.max(a.right, r.right) };
      setBox((b) => (b && (Object.keys(next) as (keyof Box)[]).every((k) => Math.abs(b[k] - next[k]) < 1) ? b : next));
    };
    look();
    const t = window.setInterval(look, 250);
    return () => window.clearInterval(t);
  }, [active, label]);

  // Pressing the control the guide points at moves to the next action of the step.
  useEffect(() => {
    if (!active) return;
    const onPress = (e: MouseEvent) => {
      const el = targetRef.current;
      if (el && e.target instanceof Node && el.contains(e.target)) window.setTimeout(() => setSub((n) => Math.min(n + 1, step.doing.length - 1)), 250);
    };
    document.addEventListener("click", onPress, true);
    return () => document.removeEventListener("click", onPress, true);
  }, [active, step]);

  useLayoutEffect(() => {
    const h = cardRef.current?.offsetHeight;
    if (h && Math.abs(h - cardH) > 2) setCardH(h);
  });

  if (!active) return null;
  const accent = `#${brand.accent}`;
  const chapters = WALK_STEPS.reduce<{ name: string; steps: { step: (typeof WALK_STEPS)[number]; index: number }[] }[]>((acc, st, index) => {
    const last = acc[acc.length - 1];
    if (last && last.name === st.chapter) last.steps.push({ step: st, index });
    else acc.push({ name: st.chapter, steps: [{ step: st, index }] });
    return acc;
  }, []);

  // Where the card sits: beside the control it points at, kept inside the window; along the bottom on a narrow window or with nothing to point at.
  const narrow = view.w < 700;
  const width = Math.min(CARD_W, view.w - 16);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  let place: { left: number; top: number } | null = null;
  let arrow: "left" | "right" | "up" | "down" | null = null;
  if (box && !narrow) {
    const gap = 14;
    const top = clamp(box.y + box.h / 2 - 60, 56, view.h - cardH - 12);
    if (box.ax - gap - width >= 8) { place = { left: box.ax - gap - width, top }; arrow = "right"; }
    else if (box.ar + gap + width <= view.w - 8) { place = { left: box.ar + gap, top }; arrow = "left"; }
    else if (box.x - gap - width >= 8) { place = { left: box.x - gap - width, top }; arrow = "right"; }
    else if (box.x + box.w + gap + width <= view.w - 8) { place = { left: box.x + box.w + gap, top }; arrow = "left"; }
    else if (box.y + box.h + gap + cardH <= view.h - 8) { place = { left: clamp(box.x + box.w / 2 - width / 2, 8, view.w - width - 8), top: box.y + box.h + gap }; arrow = "up"; }
    else { place = { left: clamp(box.x + box.w / 2 - width / 2, 8, view.w - width - 8), top: Math.max(8, box.y - gap - cardH) }; arrow = "down"; }
  }
  const lastSub = sub >= step.doing.length - 1;
  const forward = () => (lastSub ? go(1) : setSub((n) => n + 1));
  const back = () => (sub > 0 ? setSub((n) => n - 1) : go(-1));
  const arrowAt = !place || !box || !arrow ? null : arrow === "right" ? { left: width - 5, top: clamp(box.y + box.h / 2 - place.top - 5, 12, cardH - 22) } : arrow === "left" ? { left: -5, top: clamp(box.y + box.h / 2 - place.top - 5, 12, cardH - 22) } : arrow === "up" ? { left: clamp(box.x + box.w / 2 - place.left - 5, 14, width - 24), top: -5 } : { left: clamp(box.x + box.w / 2 - place.left - 5, 14, width - 24), top: cardH - 5 };

  return (
    <div data-guide="">
      {box && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-[70] rounded-lg transition-all duration-200 motion-safe:animate-pulse"
          style={{ left: box.x - 5, top: box.y - 5, width: box.w + 10, height: box.h + 10, border: `2px solid ${accent}`, boxShadow: `0 0 0 4px ${accent}40, 0 0 0 200vmax rgba(0,0,0,0.38)` }}
        />
      )}
      <aside
        aria-label="Guide"
        ref={cardRef}
        className={`fixed z-[71] text-white transition-[left,top] duration-200 ${place ? "" : narrow ? "bottom-2 left-2" : "left-[68px] top-1/2 -translate-y-1/2"}`}
        style={place ? { left: place.left, top: place.top, width } : { width: narrow ? view.w - 16 : width }}
      >
        {arrowAt && <span aria-hidden className="absolute h-[10px] w-[10px] rotate-45 border border-white/20 bg-[#0b0d12]" style={{ left: arrowAt.left, top: arrowAt.top, borderColor: accent }} />}
        <div className="relative overflow-hidden rounded-xl border bg-[#0b0d12]/95 shadow-2xl backdrop-blur" style={{ borderColor: `${accent}99` }}>
          <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
            {brand.logo && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={brand.logo} alt={brand.name} className="h-5 w-5 shrink-0" />
            )}
            <button type="button" onClick={() => setListOpen((v) => !v)} aria-expanded={listOpen} className="flex min-w-0 items-center gap-1 rounded font-mono text-[11px] text-white/60 underline-offset-2 hover:text-white hover:underline">
              <ListChecks size={12} aria-hidden className="shrink-0" /> <span className="truncate">{state.index + 1} / {WALK_STEPS.length} · {step.chapter}</span>
            </button>
            <span className="flex-1" />
            <button type="button" onClick={() => setCompact((v) => !v)} aria-label={compact ? "Show what to say" : "Hide what to say"} aria-pressed={!compact} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white/60 hover:bg-white/10 hover:text-white"><MessageSquareText size={13} aria-hidden /></button>
            <button type="button" onClick={() => save({ on: false, index: 0 })} aria-label="Close the guide" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white/60 hover:bg-white/10 hover:text-white"><X size={13} aria-hidden /></button>
          </div>

          {listOpen ? (
            <nav aria-label="All steps" className="max-h-[50vh] overflow-y-auto p-2">
              {chapters.map((c) => (
                <div key={c.name} className="mb-2 last:mb-0">
                  <p className="px-2 text-[10px] uppercase tracking-[0.2em] text-white/45">{c.name}</p>
                  <ol className="mt-0.5">
                    {c.steps.map(({ step: st, index }) => (
                      <li key={st.id}>
                        <button
                          type="button"
                          onClick={() => { goTo(index); setListOpen(false); }}
                          aria-current={index === state.index ? "step" : undefined}
                          className={`flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[12.5px] hover:bg-white/10 ${index === state.index ? "bg-white/10 text-white" : index < state.index ? "text-white/45" : "text-white/80"}`}
                        >
                          <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[9px]" style={index <= state.index ? { background: accent, borderColor: accent, color: "#000" } : { borderColor: "rgba(255,255,255,0.3)" }}>
                            {index < state.index ? <Check size={10} aria-hidden /> : null}
                          </span>
                          <span className="font-mono text-[10.5px] text-white/40">{index + 1}</span>
                          <span className="min-w-0 flex-1">{st.title}</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </nav>
          ) : (
            <div className="px-3 py-2.5" role="status" aria-live="polite">
              <strong className="block text-[15px] leading-tight">{step.title}</strong>
              {note ? (
                <p className="mt-1.5 text-[12.5px] leading-snug text-white/85">{note}</p>
              ) : (
                <ol className="mt-1.5 space-y-1">
                  {step.doing.map((d, i) => (
                    <li key={d}>
                      <button type="button" onClick={() => setSub(i)} className={`flex w-full items-start gap-2 rounded-md px-1.5 py-1 text-left text-[12.5px] leading-snug ${i === sub ? "bg-white/10 text-white" : i < sub ? "text-white/40" : "text-white/70 hover:bg-white/5"}`}>
                        <span className="mt-[1px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full border font-mono text-[9px]" style={i < sub ? { background: accent, borderColor: accent, color: "#000" } : i === sub ? { borderColor: accent, color: accent } : { borderColor: "rgba(255,255,255,0.3)" }}>
                          {i < sub ? <Check size={10} aria-hidden /> : i + 1}
                        </span>
                        <span className="min-w-0 flex-1">{d}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
              {!compact && <p className="mt-2 border-l-2 pl-2 text-[12px] italic leading-snug text-white/60" style={{ borderColor: accent }}>{step.say}</p>}
              {step.google && step.google.length > 0 && (
                <div className="mt-2.5">
                  <div className="flex h-[3px] overflow-hidden rounded-full" aria-hidden>{GOOGLE_COLOURS.map((c) => <i key={c} className="flex-1" style={{ background: c }} />)}</div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <span className="text-[9.5px] font-semibold uppercase tracking-[0.16em] text-white/50">Built on Google</span>
                    {step.google.map((g, i) => (
                      <span key={g} className="inline-flex items-center gap-1.5 rounded-full border border-black/80 bg-white py-[2px] pl-1.5 pr-2 text-[11px] font-semibold leading-tight text-[#1a1a1a]">
                        <i aria-hidden className="block h-[7px] w-[7px] rounded-full" style={{ background: GOOGLE_COLOURS[(state.index + i) % 4] }} />
                        {g}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center gap-2 border-t border-white/10 px-3 py-2">
            <button type="button" onClick={back} disabled={state.index === 0 && sub === 0} className="flex h-7 items-center gap-1 rounded-full px-2 text-[12px] text-white/70 hover:bg-white/10 disabled:opacity-30"><ChevronLeft size={14} aria-hidden /> Back</button>
            <span className="flex flex-1 justify-center gap-[3px]" aria-hidden>
              {WALK_STEPS.map((st, i) => <i key={st.id} className="block h-[4px] w-[4px] rounded-full" style={{ background: i === state.index ? accent : i < state.index ? "rgba(255,255,255,0.45)" : "rgba(255,255,255,0.18)" }} />)}
            </span>
            <button type="button" onClick={forward} disabled={state.index === WALK_STEPS.length - 1 && lastSub} className="flex h-7 items-center gap-1 rounded-full px-3 text-[12px] font-semibold text-black disabled:opacity-30" style={{ background: accent }}>{lastSub ? "Next step" : "Next"} <ChevronRight size={14} aria-hidden /></button>
          </div>
        </div>
      </aside>
    </div>
  );
}
