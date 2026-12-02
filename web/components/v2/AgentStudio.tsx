"use client";

// Agent Studio: tell the HELIOS agents an idea; six ADK agents design, simulate, check rules,
// screen sites and argue against it, live. The finished plan waits for the planner: it reaches the
// map and Impact only when they apply it, and each decision is recorded (lib/next/approvals.ts).

import { useEffect, useRef, useState } from "react";
import { Send, Loader2, Bot, Check, AlertTriangle, ShieldCheck, RotateCcw, Square } from "lucide-react";
import { Label } from "@/components/v2/ui";
import type { Shock, WorldModifier } from "@/lib/compass/world/types";

// Client-side ceiling for one Studio run (the server allows 15 minutes).
const RUN_DEADLINE_MS = 7 * 60_000;

const PIPELINE = [
  { id: "designer", label: "Designer", does: "turns the idea into costed changes" },
  { id: "analyst", label: "Analyst", does: "simulates 2026–2036" },
  { id: "compliance_officer", label: "Compliance", does: "checks Singapore rules" },
  { id: "site_analyst", label: "Sites", does: "nature, flood, heat" },
  { id: "red_team", label: "Red team", does: "argues against it" },
  { id: "narrator", label: "Narrator", does: "writes the answer" },
];

const TOOL_LABEL: Record<string, string> = {
  list_areas: "Looking up areas",
  area_profile: "Reading the area's census & environment",
  list_candidate_changes: "Listing costed changes",
  set_plan: "Setting the plan",
  live_air: "Reading today's air (NEA)",
  inject_haze: "Injecting haze",
  inject_shock: "Injecting a shock",
  clear_shocks: "Clearing shocks",
  simulate_current_plan: "Running the city simulation",
  check_current_plan_compliance: "Checking rules",
  screen_current_plan_sites: "Screening sites",
};

export const STUDIO_EXAMPLES = [
  "We have S$5M for Tampines. Make the walk to the MRT cooler and test it against today's haze.",
  "Get people in Woodlands out of cars with bus priority and cycle links, under S$4M.",
  "Put solar canopies at Jurong East's busiest stops and check the rules.",
];

type Ev =
  | { type: "start"; session_id: string }
  | { type: "call"; agent: string; tool: string; args: Record<string, unknown>; t: number }
  | { type: "result"; agent: string; tool: string; ok: boolean; summary: string; t: number }
  | { type: "say"; agent: string; text: string; t: number }
  | { type: "plan"; area: string | null; change_ids: string[]; shocks: Shock[]; guard?: { ok: boolean; unsupported_numbers: string[] } }
  | { type: "screen"; state: "clear" | "blocked" | "skipped"; matched?: string[]; reason?: string }
  | { type: "error"; message: string }
  | { type: "done"; seconds: number };

interface Turn {
  user: string;
  events: Ev[];
  running: boolean;
  /** What the planner did with the plan this turn proposed. Unset while it waits. */
  decision?: "applied" | "declined";
  deciding?: boolean;
}

function Answer({ text }: { text: string }) {
  return (
    <div className="space-y-1 text-[12px] leading-snug text-white/85">
      {text
        .split("\n")
        .filter((l) => l.trim())
        .map((l, i) => {
          const t = l.replace(/\*\*/g, "");
          if (/^#{1,6}\s/.test(t)) return <div key={i} className="text-[12px] font-medium text-white pt-1.5">{t.replace(/^#{1,6}\s+/, "")}</div>;
          if (/^\s*(-{3,}|\*{3,})\s*$/.test(t)) return null;
          if (/^\s*[*-]\s/.test(t)) return <div key={i} className="pl-3 text-white/75">• {t.replace(/^\s*[*-]\s/, "")}</div>;
          if (/^(Plan|Impact|Rules|Sites|Watch out)\b/.test(t)) return <div key={i} className="mono text-[10px] uppercase tracking-wider text-signal-300 pt-1.5">{t}</div>;
          return <p key={i}>{t}</p>;
        })}
    </div>
  );
}

export default function AgentStudio({
  areaName,
  onPlan,
  prefill,
  scenario,
}: {
  areaName?: string;
  /** The map's current conditions, so Studio simulates exactly what the map will show. */
  scenario?: { pathway: string; evDisplacement: string; shocks: Shock[] };
  onPlan: (area: string, modifiers: WorldModifier[], shocks: Shock[]) => void;
  prefill?: { text: string; key: number } | null;
}) {
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [session, setSession] = useState<string | null>(null);
  const lastPlan = useRef<{ area: string; change_ids: string[]; shocks: Shock[] } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  const running = turns.some((t) => t.running);
  // Heartbeat: a single model turn can think silently for a while, so show the clock.
  const [startedAt, setStartedAt] = useState(0);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns]);
  useEffect(() => {
    if (prefill?.text) send(prefill.text);
  }, [prefill?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const push = (ev: Ev) =>
    setTurns((ts) => {
      const last = ts[ts.length - 1];
      return [...ts.slice(0, -1), { ...last, events: [...last.events, ev], running: ev.type !== "done" && last.running }];
    });

  /** The agents' plan is remembered for follow-up messages, but nothing reaches the map here. */
  function holdPlan(p: Extract<Ev, { type: "plan" }>) {
    if (!p.area || !p.change_ids.length) return;
    lastPlan.current = { area: p.area, change_ids: p.change_ids, shocks: p.shocks ?? [] };
  }

  /** The planner's decision on one turn's plan: apply it to the map, or decline it. Either way it is recorded. */
  async function decide(ti: number, p: Extract<Ev, { type: "plan" }>, decision: "applied" | "declined") {
    if (!p.area) return;
    const mark = (patch: Partial<Turn>) => setTurns((ts) => ts.map((t, i) => (i === ti ? { ...t, ...patch } : t)));
    mark({ deciding: true });
    try {
      if (decision === "applied") {
        const r = await fetch("/api/studio/tools", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tool: "get_modifiers", args: { area: p.area, change_ids: p.change_ids } }) });
        const d = await r.json();
        if (!d.ok) throw new Error(d.error ?? "the plan could not be loaded");
        onPlan(p.area, d.result.modifiers, p.shocks ?? []);
      }
      mark({ decision, deciding: false });
      // The record is kept on the server; a failure to record does not undo the planner's decision.
      void fetch("/api/next/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, team: "studio", sessionId: session, area: p.area, changeIds: p.change_ids, shocks: (p.shocks ?? []).map((x) => x.type), numbersTraced: p.guard ? p.guard.ok : null, untracedNumbers: p.guard?.unsupported_numbers ?? [] }),
      }).catch(() => {});
    } catch {
      mark({ deciding: false });
    }
  }

  async function send(text: string) {
    const msg = text.trim();
    if (!msg || running) return;
    setInput("");
    setTurns((ts) => [...ts, { user: msg, events: [], running: true }]);
    setStartedAt(Date.now());
    setNow(Date.now());
    const ctl = new AbortController();
    abort.current = ctl;
    const deadline = setTimeout(() => ctl.abort("deadline"), RUN_DEADLINE_MS);
    const withContext = areaName && !session ? `${msg}\n(The planner is currently looking at ${areaName}.)` : msg;
    try {
      const r = await fetch("/api/studio/agent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: withContext, sessionId: session, plan: lastPlan.current, scenario }), signal: ctl.signal });
      if (!r.body) throw new Error(`HTTP ${r.status}`);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = chunk.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          const ev = JSON.parse(line.slice(6)) as Ev;
          if (ev.type === "start") setSession(ev.session_id);
          if (ev.type === "plan") holdPlan(ev);
          push(ev);
        }
      }
    } catch (e: any) {
      const why = ctl.signal.reason;
      push({
        type: "error",
        message:
          why === "deadline" ? `Stopped after ${RUN_DEADLINE_MS / 60000} minutes. Try a narrower idea or one area.`
          : why === "user" ? "Stopped."
          : e?.message ?? String(e),
      });
    }
    clearTimeout(deadline);
    abort.current = null;
    setTurns((ts) => ts.map((t, i) => (i === ts.length - 1 ? { ...t, running: false } : t)));
  }

  return (
    <div className="flex flex-col gap-3" data-tour="studio">
      <div>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[12.5px] text-white">
            <Bot size={14} className="text-signal-300" /> Agent Studio
          </div>
          {turns.length > 0 && !running && (
            <button
              onClick={() => {
                setTurns([]);
                setSession(null);
                lastPlan.current = null;
              }}
              className="text-[10.5px] text-white/40 hover:text-white flex items-center gap-1"
            >
              <RotateCcw size={11} /> New plan
            </button>
          )}
        </div>
        <p className="text-[11px] text-white/50 mt-1 leading-snug">
          Describe an idea. Six Google ADK agents build it from this city's costed options, simulate it, check the rules, screen the sites and argue against it. The plan waits for you: it reaches the map only when you apply it.
        </p>
      </div>

      {turns.length === 0 && (
        <div className="space-y-1.5">
          <Label>Try</Label>
          {STUDIO_EXAMPLES.map((e) => (
            <button key={e} onClick={() => send(e)} className="w-full text-left rounded-[4px] border border-line px-2.5 py-1.5 text-[11.5px] text-white/70 hover:text-white hover:border-signal-400/40">
              {e}
            </button>
          ))}
        </div>
      )}

      {turns.map((t, ti) => {
        const agentsSeen = new Set(t.events.filter((e) => "agent" in e).map((e: any) => e.agent));
        const lastAgent = [...t.events].reverse().find((e) => "agent" in e) as any;
        // The narrator's reply can arrive in several parts; show all of it, not just the last.
        const said = t.events.filter((e) => e.type === "say" && e.agent === "narrator").map((e: any) => e.text as string);
        const answer = said.length ? { text: said.join("") } : null;
        const plan = t.events.find((e) => e.type === "plan") as Extract<Ev, { type: "plan" }> | undefined;
        const err = t.events.find((e) => e.type === "error") as any;
        const done = t.events.find((e) => e.type === "done") as any;
        return (
          <div key={ti} className="space-y-2">
            <div className="ml-6 rounded-[4px] bg-signal-400/[0.08] border border-signal-400/20 px-2.5 py-1.5 text-[12px] text-white/85">{t.user}</div>
            <div className="grid grid-cols-3 gap-1">
              {PIPELINE.map((p) => {
                const active = t.running && lastAgent?.agent === p.id;
                const seen = agentsSeen.has(p.id);
                return (
                  <div key={p.id} title={p.does} className={`rounded-[3px] border px-1.5 py-1 text-[10px] transition-colors ${active ? "border-signal-400/60 bg-signal-400/[0.12] text-signal-200" : seen ? "border-line text-white/70" : "border-line/50 text-white/30"}`}>
                    <div className="flex items-center gap-1">
                      {active ? <Loader2 size={9} className="animate-spin" /> : seen ? <Check size={9} className="text-signal-300" /> : <span className="w-[9px]" />}
                      {p.label}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="space-y-0.5 max-h-[150px] overflow-y-auto v2-scroll">
              {t.events
                .filter((e) => e.type === "call" || (e.type === "result" && !e.ok))
                .map((e: any, i) => (
                  <div key={i} className={`mono text-[10px] leading-snug ${e.type === "result" ? "text-risk-300" : "text-white/45"}`}>
                    <span className="text-white/30">{e.t?.toFixed?.(0)}s</span> {e.agent} · {e.type === "result" ? `✗ ${e.summary}` : TOOL_LABEL[e.tool] ?? e.tool}
                    {e.type === "call" && e.tool === "inject_haze" ? ` (PSI ${e.args.psi}, ${e.args.days_per_year} days/yr)` : ""}
                  </div>
                ))}
              {t.running && (
                <div className="flex items-center gap-1.5 text-[11px] text-white/40">
                  <Loader2 size={11} className="animate-spin" />
                  {lastAgent ? `${PIPELINE.find((p) => p.id === lastAgent.agent)?.label ?? lastAgent.agent} is working` : "Agents starting"}
                  {" · "}
                  {Math.max(0, Math.round((now - startedAt) / 1000))}s
                  <button type="button" onClick={() => abort.current?.abort("user")} className="ml-auto flex items-center gap-1 text-white/50 hover:text-white">
                    <Square size={9} /> Stop
                  </button>
                </div>
              )}
            </div>
            {answer && (
              <div className="rounded-[4px] border border-line p-2.5">
                <Answer text={answer.text} />
              </div>
            )}
            {plan && plan.area && (
              <div className="flex items-center gap-1.5 text-[10.5px] text-white/50">
                <ShieldCheck size={11} className={plan.guard?.ok === false ? "text-warn-300" : "text-signal-300"} />
                {plan.guard?.ok === false ? `Guardrail: ${plan.guard.unsupported_numbers.length} number(s) not traced to a tool result` : "Every number traced to a tool result"}
                {done && ` · ${done.seconds}s`}
              </div>
            )}
            {plan && plan.area && plan.change_ids.length > 0 && !t.running && (
              <div className="rounded-[4px] border border-line p-2.5 space-y-2" role="group" aria-label="Decide on the agents' plan">
                {t.decision ? (
                  <div className="flex items-center gap-1.5 text-[11px] text-white/60">
                    {t.decision === "applied" ? <Check size={12} className="text-signal-300" /> : <Square size={10} className="text-white/40" />}
                    {t.decision === "applied" ? "You applied this plan to the map." : "You declined this plan. The map is unchanged."} Decision recorded.
                  </div>
                ) : (
                  <>
                    <div className="text-[11.5px] text-white/80">
                      The agents propose {plan.change_ids.length} change{plan.change_ids.length === 1 ? "" : "s"} in {plan.area.replace(/_/g, " ")}
                      {plan.shocks?.length ? `, tested against ${plan.shocks.map((x) => x.type.replace(/_/g, " ")).join(", ")}` : ""}. Nothing is on the map yet.
                    </div>
                    {plan.guard?.ok === false && plan.guard.unsupported_numbers.length > 0 && (
                      <div className="text-[10.5px] text-warn-300 leading-snug">
                        Check before you apply: {plan.guard.unsupported_numbers.slice(0, 6).join(", ")} in the answer above {plan.guard.unsupported_numbers.length === 1 ? "was" : "were"} not found in any tool result.
                      </div>
                    )}
                    <div className="flex gap-1.5">
                      <button type="button" disabled={t.deciding} onClick={() => decide(ti, plan, "applied")} className="v2-btn-primary !h-8 !px-3 text-[11.5px] disabled:opacity-40">
                        {t.deciding ? <Loader2 size={12} className="animate-spin" /> : "Apply to the map"}
                      </button>
                      <button type="button" disabled={t.deciding} onClick={() => decide(ti, plan, "declined")} className="v2-btn !h-8 !px-3 text-[11.5px] disabled:opacity-40">
                        Decline
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
            {err && (
              <div className="rounded-[4px] border border-risk-400/30 bg-risk-400/[0.06] p-2 text-[11px] text-risk-300 flex items-start gap-1.5">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" /> {err.message}
              </div>
            )}
          </div>
        );
      })}
      <div ref={bottom} />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
        className="flex gap-1.5 sticky bottom-0 bg-ink-1/95 pt-1"
      >
        <input
          id="studio-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={running}
          placeholder={turns.length ? "Edit the plan: swap a change, add a shock…" : "Describe your idea for an area…"}
          className="flex-1 h-9 rounded-[4px] border border-line bg-ink-0 px-2.5 text-[12px] text-white/90 placeholder:text-white/30 disabled:opacity-50"
        />
        <button type="submit" disabled={running || !input.trim()} className="v2-btn-primary !h-9 !px-3 disabled:opacity-40" aria-label="Send to agents">
          {running ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
        </button>
      </form>
    </div>
  );
}
