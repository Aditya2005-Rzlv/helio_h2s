"use client";

// The side panel's frame: one row of numbered steps, the current step's name and purpose,
// Back and Next, and two ways out of the line (the agent studio, and a searchable list of
// every tool). Below it each step has one main screen; its other tools wait in "Also here".

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, ChevronUp, Bot, LayoutGrid, Search, X, CornerDownLeft } from "lucide-react";

export interface StepTool {
  key: string;
  label: string;
  /** One line on what the tool does. */
  hint: string;
  /** Words the guide or a reader may also look for (button title). Defaults to the label. */
  title?: string;
}

export interface StepDef {
  id: string;
  label: string;
  /** One sentence on what the step is for. */
  hint: string;
  /** The main screen's parts, shown as a switch when there is more than one. */
  parts: StepTool[];
  /** The step's other tools. */
  also: StepTool[];
  /** More names the list of all tools finds this step by. */
  extra?: StepTool[];
  optional?: boolean;
}

export interface StepMark {
  done: boolean;
  /** Under way but not finished. */
  active: boolean;
  detail?: string;
}

/** A screen outside the line of steps (the agent studio, a picked building). */
export interface SideMode {
  label: string;
  hint: string;
  kicker: string;
}

export function StepHeader({
  steps,
  current,
  marks,
  mode,
  onGo,
  onLeaveMode,
  onAgents,
  agentsOn,
  onPickTool,
}: {
  steps: StepDef[];
  current: number;
  marks: StepMark[];
  mode: SideMode | null;
  onGo: (i: number) => void;
  onLeaveMode: () => void;
  onAgents: () => void;
  agentsOn: boolean;
  onPickTool: (step: number, key: string) => void;
}) {
  const [toolsOpen, setToolsOpen] = useState(false);
  const step = steps[current];
  const prev = current > 0 ? steps[current - 1] : null;
  const next = current < steps.length - 1 ? steps[current + 1] : null;
  const doneCount = marks.filter((m) => m.done).length;
  // The lit part of the line runs to the current step.
  const fill = steps.length > 1 ? (mode ? 0 : current / (steps.length - 1)) : 0;

  return (
    <div className="v2-steps relative shrink-0 border-b border-line">
      <div className="flex items-center justify-between gap-3">
        <span className="v2-steps-kicker">{mode ? mode.kicker : `Step ${current + 1} of ${steps.length}${doneCount ? ` · ${doneCount} done` : ""}`}</span>
        <span className="flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={onAgents} aria-pressed={agentsOn} title="Agents" className="v2-steps-chip" data-on={agentsOn || undefined}>
            <Bot size={13} aria-hidden /> Agents
          </button>
          <button type="button" onClick={() => setToolsOpen((o) => !o)} aria-expanded={toolsOpen} aria-haspopup="dialog" title="All tools" className="v2-steps-chip" data-on={toolsOpen || undefined}>
            <LayoutGrid size={13} aria-hidden /> All tools
          </button>
        </span>
      </div>

      <nav aria-label="Steps" className="v2-steps-track">
        <span aria-hidden className="v2-steps-line" />
        <span aria-hidden className="v2-steps-line v2-steps-line-lit" style={{ transform: `scaleX(${fill})` }} />
        <ol className="v2-steps-dots" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
          {steps.map((st, i) => {
            const m = marks[i] ?? { done: false, active: false };
            const on = !mode && i === current;
            const state = m.done ? "done" : on ? "current" : m.active ? "active" : i < current && !mode ? "passed" : "todo";
            return (
              <li key={st.id} className="flex justify-center">
                <button
                  type="button"
                  title={st.label}
                  aria-label={`Step ${i + 1}, ${st.label}${m.done ? ", done" : m.active ? ", under way" : ""}${m.detail ? `. ${m.detail}` : ""}`}
                  aria-current={on ? "step" : undefined}
                  onClick={() => onGo(i)}
                  className="v2-dot"
                  data-state={state}
                  data-on={on || undefined}
                >
                  {m.done ? <Check size={12} strokeWidth={3} aria-hidden /> : <span aria-hidden>{i + 1}</span>}
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      <div className="v2-steps-title">
        <h2 key={mode ? mode.label : step.id} className="v2-steps-name">
          {mode ? mode.label : step.label}
          {!mode && step.optional && <span className="v2-steps-optional">optional</span>}
        </h2>
        {mode ? (
          <button type="button" onClick={onLeaveMode} className="v2-steps-nav" title="Back to the steps">
            <ChevronLeft size={14} aria-hidden /> Steps
          </button>
        ) : (
          <span className="flex shrink-0 items-center gap-1.5">
            <button type="button" onClick={() => prev && onGo(current - 1)} disabled={!prev} className="v2-steps-nav" aria-label={prev ? `Back to ${prev.label}` : "Back"}>
              <ChevronLeft size={14} aria-hidden /> Back
            </button>
            <button type="button" onClick={() => next && onGo(current + 1)} disabled={!next} className="v2-steps-nav v2-steps-next" aria-label={next ? `Next: ${next.label}` : "Next"}>
              Next <ChevronRight size={14} aria-hidden />
            </button>
          </span>
        )}
      </div>
      <p className="v2-steps-hint">{mode ? mode.hint : step.hint}{!mode && next ? <span className="v2-steps-then"> Next: {next.label}.</span> : null}</p>

      {toolsOpen && <AllTools steps={steps} onClose={() => setToolsOpen(false)} onPick={(s, k) => { setToolsOpen(false); onPickTool(s, k); }} />}
    </div>
  );
}

function AllTools({ steps, onClose, onPick }: { steps: StepDef[]; onClose: () => void; onPick: (step: number, key: string) => void }) {
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const down = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (box.current && t && !box.current.contains(t) && !t.closest('[title="All tools"]')) onClose();
    };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", down, true);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", down, true);
    };
  }, [onClose]);
  const groups = useMemo(() => {
    const want = q.trim().toLowerCase();
    return steps
      .map((st, i) => ({ st, i, tools: [...st.parts, ...(st.extra ?? []), ...st.also].filter((t) => !want || `${t.label} ${t.hint} ${st.label}`.toLowerCase().includes(want)) }))
      .filter((g) => g.tools.length > 0);
  }, [steps, q]);
  const first = groups[0];
  return (
    <div ref={box} role="dialog" aria-label="All tools" className="v2-alltools">
      <div className="flex items-center gap-2 border-b border-line px-3">
        <Search size={14} className="shrink-0 text-white/40" aria-hidden />
        <input
          ref={input}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && first && onPick(first.i, first.tools[0].key)}
          placeholder="Find a tool"
          aria-label="Find a tool"
          className="h-11 min-w-0 flex-1 bg-transparent text-[13.5px] text-white placeholder:text-white/35 outline-none"
        />
        <button type="button" onClick={onClose} aria-label="Close the list of tools" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-white/50 hover:bg-white/10 hover:text-white">
          <X size={14} aria-hidden />
        </button>
      </div>
      <div className="v2-scroll max-h-[min(60vh,520px)] overflow-y-auto p-2">
        {groups.length === 0 && <p className="px-2 py-6 text-center text-[12.5px] text-white/45">No tool matches “{q}”.</p>}
        {groups.map((g) => (
          <div key={g.st.id} className="mb-1.5 last:mb-0">
            <div className="flex items-center gap-2 px-2 pb-1 pt-2">
              <span className="v2-dot v2-dot-sm" data-state="todo" aria-hidden>{g.i + 1}</span>
              <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-white/45">{g.st.label}</span>
            </div>
            {g.tools.map((t, j) => (
              <button key={t.key} type="button" onClick={() => onPick(g.i, t.key)} className="v2-alltools-row group">
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] text-white/90">{t.label}</span>
                  <span className="block text-[11.5px] leading-snug text-white/45">{t.hint}</span>
                </span>
                {g === first && j === 0 && q ? <CornerDownLeft size={13} className="shrink-0 text-white/35" aria-hidden /> : <ChevronRight size={14} className="shrink-0 text-white/25 group-hover:text-white/60" aria-hidden />}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The parts of a step's main screen: equal cards (wide) or an equal segmented switch. */
export function PartSwitch({ parts, value, onChange, variant = "tabs", icons }: { parts: StepTool[]; value: string; onChange: (k: string) => void; variant?: "tabs" | "cards"; icons?: Record<string, ReactNode> }) {
  if (parts.length < 2) return null;
  if (variant === "cards")
    return (
      <div className="v2-cq"><div role="tablist" aria-label="Parts of this step" className="v2-cards">
        {parts.map((p, i) => (
          <button key={p.key} type="button" role="tab" aria-selected={p.key === value} title={p.title ?? p.label} onClick={() => onChange(p.key)} className="v2-card" data-on={p.key === value || undefined}>
            <span className="flex items-center gap-2">
              <span className="v2-card-icon" aria-hidden>{icons?.[p.key] ?? i + 1}</span>
              <span className="text-[13.5px] font-medium leading-tight text-white">{p.label}</span>
            </span>
            <span className="mt-1.5 block text-[11.5px] leading-snug text-white/55">{p.hint}</span>
          </button>
        ))}
      </div></div>
    );
  return (
    <div role="tablist" aria-label="Parts of this step" className="v2-seg" style={{ gridTemplateColumns: `repeat(${parts.length}, minmax(0, 1fr))` }}>
      {parts.map((p) => (
        <button key={p.key} type="button" role="tab" aria-selected={p.key === value} title={p.title} onClick={() => onChange(p.key)} className="v2-seg-btn" data-on={p.key === value || undefined}>
          {p.label}
        </button>
      ))}
    </div>
  );
}

/** A tool from "Also here" that is open in place of the main screen. */
export function ToolBar({ label, hint, backTo, onBack }: { label: string; hint: string; backTo: string; onBack: () => void }) {
  return (
    <div className="mb-5 flex items-start gap-3 rounded-xl border border-line bg-white/[0.025] px-3.5 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-medium leading-tight text-white">{label}</div>
        <div className="mt-1 text-[12px] leading-snug text-white/50">{hint}</div>
      </div>
      <button type="button" onClick={onBack} className="v2-steps-nav shrink-0" aria-label={`Back to ${backTo}`}>
        <ChevronLeft size={14} aria-hidden /> {backTo}
      </button>
    </div>
  );
}

/** The step's other tools: one quiet row that opens into a grid of equal tiles. */
export function AlsoHere({ tools, value, onPick }: { tools: StepTool[]; value: string | null; onPick: (k: string) => void }) {
  const [open, setOpen] = useState(false);
  const sig = tools.map((t) => t.key).join();
  useEffect(() => setOpen(false), [sig]);
  if (!tools.length) return null;
  return (
    <div className="v2-also shrink-0 border-t border-line">
      {open && (
        <div className="v2-scroll v2-cq max-h-[46vh] overflow-y-auto px-5 pb-1 pt-4">
          <div className="v2-also-grid">
            {tools.map((t) => (
              <button
                key={t.key}
                type="button"
                title={t.title ?? t.label}
                onClick={() => {
                  setOpen(false);
                  onPick(t.key);
                }}
                className="v2-tile"
                data-on={t.key === value || undefined}
              >
                <span className="block text-[13px] font-medium leading-tight text-white">{t.label}</span>
                <span className="mt-1 block text-[11.5px] leading-snug text-white/50">{t.hint}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} title="Also here" className="v2-also-bar">
        <span className="text-[12.5px] font-medium text-white/85">Also here</span>
        <span className="v2-also-count">{tools.length}</span>
        <span className="flex-1" />
        <span className="text-[11.5px] text-white/40">{open ? "Close" : "More tools for this step"}</span>
        <ChevronUp size={15} className={`shrink-0 text-white/50 transition-transform ${open ? "" : "rotate-180"}`} aria-hidden />
      </button>
    </div>
  );
}
