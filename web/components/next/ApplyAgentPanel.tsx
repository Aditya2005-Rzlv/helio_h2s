"use client";

// Application agent. From a rooftop farm in the plan (or the selected building's roof), the server
// works out the answers a tender proposal would need, and this panel types them into the practice
// form one field at a time. It never presses Submit: it stops and lists what a person must still
// provide. Values come from the server's farm model; this panel only relays them.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Loader2, Pause, Play, Square } from "lucide-react";
import type { WorldModifier } from "@/lib/compass/world/types";
import { CROP_MIXES, CROP_MIX_IDS, FARM_DEFAULTS, FARM_SYSTEMS, FARM_SYSTEM_IDS, fmt, type CropMixId, type FarmSystemId } from "@/lib/food/farm";
import { describeStep, verifyFill, type FillMismatch, type FillReport, type FillStep } from "@/lib/next/apply/agent";
import { SOURCES_ACCESSED, TENDER_SOURCES, TENDER_STATUS_NOTE, fieldById, type Answer, type ChecklistItem } from "@/lib/next/apply/farmTender";
import { recordGuard } from "@/lib/next/guardLog";
import RecordedTag, { readRecorded } from "./RecordedTag";

export type ApplyStatus = "none" | "drafted";

export interface ApplyAgentPanelProps {
  modifiers: WorldModifier[];
  areaName: string;
  building?: { footprintM2: number; height: number; name?: string };
  onStatus?: (s: ApplyStatus) => void;
}

interface Draft {
  answers: Answer[];
  steps: FillStep[];
  checklist: ChecklistItem[];
  proposal: { text: string; source: "code" | "gemini"; note?: string };
  /** The route's number-check record; `recorded` is set when the model text was a recorded response. */
  guard?: { recorded?: { at: string } };
  farm: { roofAreaM2: number; growingAreaM2: number; kgPerYear: { low: number; typical: number; high: number } };
}

type Phase = "idle" | "loading" | "filling" | "paused" | "stopped" | "done" | "error";
type FillResult = { ok: true; value: string } | { ok: false; reason: string };

const FORM_PATH = "/apply/farm-tender";
const BUILDING = "building";
const MS_PER_CHAR = 15;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const INPUT = "w-full rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[12.5px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 placeholder:text-white/30 focus:border-white/40";

export default function ApplyAgentPanel({ modifiers, areaName, building, onStatus }: ApplyAgentPanelProps) {
  const farms = useMemo(() => modifiers.filter((m) => m.kind === "rooftop_farm" && m.geometry?.type === "Polygon"), [modifiers]);
  const hasBuilding = !!building && building.footprintM2 > 0;

  const [choice, setChoice] = useState<string>("");
  const [system, setSystem] = useState<FarmSystemId>(FARM_DEFAULTS.system);
  const [cropMix, setCropMix] = useState<CropMixId>(FARM_DEFAULTS.cropMix);
  const [company, setCompany] = useState("");
  const [contact, setContact] = useState("");
  const [address, setAddress] = useState("");

  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [done, setDone] = useState(0);
  const [mismatches, setMismatches] = useState<FillMismatch[]>([]);
  const [frameKey, setFrameKey] = useState(0);
  const [frameOpen, setFrameOpen] = useState(false);

  const frame = useRef<HTMLIFrameElement | null>(null);
  const logBox = useRef<HTMLDivElement | null>(null);
  const run = useRef({ id: 0, paused: false, stopped: false, ready: false });
  const waiting = useRef(new Map<string, (r: FillResult) => void>());
  const statusRef = useRef(onStatus);
  statusRef.current = onStatus;

  // Keep the choice valid as the plan and the selection change.
  const selected = choice === BUILDING ? (hasBuilding ? BUILDING : "") : farms.some((m) => m.id === choice) ? choice : "";
  const current = selected || (farms[0]?.id ?? (hasBuilding ? BUILDING : ""));

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || !frame.current || e.source !== frame.current.contentWindow) return;
      const d = e.data;
      if (!d || typeof d !== "object") return;
      if (d.type === "helios-ready") run.current.ready = true;
      else if (d.type === "helios-filled" && typeof d.fieldId === "string" && typeof d.value === "string") waiting.current.get(d.fieldId)?.({ ok: true, value: d.value });
      else if (d.type === "helios-rejected" && typeof d.fieldId === "string") waiting.current.get(d.fieldId)?.({ ok: false, reason: typeof d.reason === "string" ? d.reason : "the form refused it" });
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      run.current.id++;
      run.current.stopped = true;
    };
  }, []);

  useEffect(() => {
    logBox.current?.scrollTo({ top: logBox.current.scrollHeight });
  }, [log]);

  const post = (message: unknown) => frame.current?.contentWindow?.postMessage(message, window.location.origin);

  const typeStep = useCallback((step: FillStep): Promise<FillResult> => {
    return new Promise<FillResult>((resolve) => {
      const timer = setTimeout(() => finish({ ok: false, reason: "the form did not answer in time" }), step.value.length * MS_PER_CHAR + 8000);
      const finish = (r: FillResult) => {
        clearTimeout(timer);
        waiting.current.delete(step.fieldId);
        resolve(r);
      };
      waiting.current.set(step.fieldId, finish);
      post({ type: "helios-fill", fieldId: step.fieldId, value: step.value });
    });
  }, []);

  const start = useCallback(async () => {
    if (!current) return;
    const id = ++run.current.id;
    run.current.paused = false;
    run.current.stopped = false;
    run.current.ready = false;
    const live = () => run.current.id === id && !run.current.stopped;
    setPhase("loading");
    setError("");
    setDraft(null);
    setLog([]);
    setDone(0);
    setMismatches([]);
    statusRef.current?.("none");

    const applicant = { company, contact };
    const settings = { system, cropMix };
    const farm = farms.find((m) => m.id === current);
    const body = farm
      ? { geometry: farm.geometry, overrides: settings, site: { name: `${farm.label}, ${areaName}`, address }, applicant }
      : { farmInput: { roofAreaM2: building?.footprintM2 ?? 0, ...settings }, site: { name: `${building?.name || "Selected building"}, ${areaName}`, address }, applicant };

    let next: Draft;
    try {
      const res = await fetch("/api/next/apply", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.steps) throw new Error(data?.error ?? "the answers could not be prepared");
      recordGuard(data.guard);
      next = data as Draft;
    } catch (e) {
      if (run.current.id !== id) return;
      setError(e instanceof Error ? e.message : "the answers could not be prepared");
      setPhase("error");
      return;
    }
    if (!live()) return;
    setDraft(next);
    setFrameOpen(true);
    setFrameKey((k) => k + 1);
    setPhase("filling");

    // The form says when it is ready; ask until it does.
    for (let i = 0; i < 60 && live() && !run.current.ready; i++) {
      await sleep(250);
      post({ type: "helios-ping" });
    }
    if (!live()) return;
    if (!run.current.ready) {
      setError("the practice form did not open");
      setPhase("error");
      return;
    }

    const reported: FillReport[] = [];
    for (let i = 0; i < next.steps.length; i++) {
      while (live() && run.current.paused) await sleep(120);
      if (!live()) break;
      const step = next.steps[i];
      const result = await typeStep(step);
      if (run.current.id !== id) return;
      if (result.ok === true) {
        reported.push({ fieldId: step.fieldId, value: result.value });
        setLog((l) => [...l, describeStep(step)]);
      } else {
        const reason = result.reason;
        setLog((l) => [...l, `${fieldById(step.fieldId)?.label ?? step.fieldId}: not typed, ${reason}`]);
      }
      setDone(i + 1);
    }
    if (run.current.id !== id) return;
    if (run.current.stopped) {
      setPhase("stopped");
      return;
    }
    setMismatches(verifyFill(next.steps, reported));
    setPhase("done");
    statusRef.current?.("drafted");
  }, [current, farms, building, areaName, address, company, contact, system, cropMix, typeStep]);

  const togglePause = () => {
    run.current.paused = !run.current.paused;
    setPhase(run.current.paused ? "paused" : "filling");
  };
  const stop = () => {
    run.current.stopped = true;
    run.current.paused = false;
    setPhase("stopped");
  };

  const active = phase === "loading" || phase === "filling" || phase === "paused";
  const total = draft?.steps.length ?? 0;
  const nothing = farms.length === 0 && !hasBuilding;

  return (
    <div className="space-y-3 text-[12.5px] text-white/80">
      <p className="leading-snug text-white/60">
        Types a rooftop farm's modelled figures into a practice tender form, one field at a time, then stops before Submit and lists what a person must still provide. Nothing is sent to any agency.
      </p>

      {nothing ? (
        <p className="rounded-[4px] border border-line p-2.5 text-white/60">Add a rooftop farm to the plan, or select a building, to draft a proposal for its roof.</p>
      ) : (
        <div className="space-y-2">
          <label className="block">
            <span className="mb-1 block text-[11px] text-white/50">Roof</span>
            <select value={current} onChange={(e) => setChoice(e.target.value)} disabled={active} className={INPUT}>
              {farms.map((m) => <option key={m.id} value={m.id}>{m.label} (rooftop farm in the plan)</option>)}
              {hasBuilding && <option value={BUILDING}>{building?.name || "Selected building"} ({fmt(building!.footprintM2)} m² footprint)</option>}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-[11px] text-white/50">Growing system</span>
              <select value={system} onChange={(e) => setSystem(e.target.value as FarmSystemId)} disabled={active} className={INPUT}>
                {FARM_SYSTEM_IDS.map((id) => <option key={id} value={id}>{FARM_SYSTEMS[id].label}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-white/50">Crops</span>
              <select value={cropMix} onChange={(e) => setCropMix(e.target.value as CropMixId)} disabled={active} className={INPUT}>
                {CROP_MIX_IDS.map((id) => <option key={id} value={id}>{CROP_MIXES[id].label}</option>)}
              </select>
            </label>
          </div>
          <details className="rounded-[4px] border border-line p-2">
            <summary className="cursor-pointer text-[11.5px] text-white/60">Applicant details (optional)</summary>
            <div className="mt-2 space-y-2">
              <input value={company} onChange={(e) => setCompany(e.target.value)} disabled={active} maxLength={120} placeholder="Company name" aria-label="Company name" className={INPUT} />
              <input value={contact} onChange={(e) => setContact(e.target.value)} disabled={active} maxLength={120} placeholder="Contact person" aria-label="Contact person" className={INPUT} />
              <input value={address} onChange={(e) => setAddress(e.target.value)} disabled={active} maxLength={120} placeholder="Site address" aria-label="Site address" className={INPUT} />
              <p className="text-[11px] leading-snug text-white/45">Typed into the form exactly as entered. The registration number, track record, accounts and rent bid are always left to you.</p>
            </div>
          </details>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={start} disabled={active || !current} className="v2-btn-primary inline-flex items-center gap-1.5 rounded-[4px] px-3 py-1.5 text-[12.5px]">
              {phase === "loading" ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Play className="h-3.5 w-3.5" />}
              {phase === "idle" ? "Fill the form" : "Fill the form again"}
            </button>
            {(phase === "filling" || phase === "paused") && (
              <>
                <button type="button" onClick={togglePause} className="v2-btn inline-flex items-center gap-1.5 rounded-[4px] px-2.5 py-1.5 text-[12px]">
                  {phase === "paused" ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                  {phase === "paused" ? "Resume" : "Pause"}
                </button>
                <button type="button" onClick={stop} className="v2-btn inline-flex items-center gap-1.5 rounded-[4px] px-2.5 py-1.5 text-[12px]">
                  <Square className="h-3.5 w-3.5" />
                  Stop
                </button>
              </>
            )}
            <a href={FORM_PATH} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11.5px] text-white/60 underline underline-offset-2">
              Open the practice form in a new tab <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      )}

      {phase === "error" && <p role="alert" className="rounded-[4px] border border-red-300/40 bg-red-300/[0.06] p-2.5 text-red-100">Could not fill the form: {error}.</p>}

      {draft && (
        <p className="text-[11.5px] leading-snug text-white/55">
          Farm model: about {fmt(draft.farm.growingAreaM2)} m² of growing area on a {fmt(draft.farm.roofAreaM2)} m² roof, about {fmt(draft.farm.kgPerYear.typical)} kg a year (estimate; range {fmt(draft.farm.kgPerYear.low)} to {fmt(draft.farm.kgPerYear.high)}).
        </p>
      )}

      {frameOpen && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11.5px] text-white/60">
            <span aria-live="polite">
              {phase === "paused" ? "Paused. " : phase === "stopped" ? "Stopped by you. " : ""}
              {done} of {total} answers typed
            </span>
            {phase === "paused" && <span className="text-white/45">Pause takes effect after the field being typed.</span>}
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label="Form fields filled in" aria-valuetext={`${done} of ${total} fields`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
            <div className="h-full bg-teal-300/80 transition-[width]" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
          </div>
          <iframe key={frameKey} ref={frame} src={FORM_PATH} title="Practice tender form" className="h-[420px] w-full rounded-[4px] border border-line bg-[#06080b]" />
          <div ref={logBox} className="v2-scroll max-h-40 overflow-y-auto rounded-[4px] border border-line bg-white/[0.02] p-2" aria-label="What the agent typed">
            {log.length === 0 ? (
              <p className="text-[11.5px] text-white/40">{phase === "filling" ? "Opening the form." : "Nothing typed yet."}</p>
            ) : (
              <ol className="space-y-1 text-[11.5px] leading-snug text-white/75">
                {log.map((line, i) => <li key={i}><span className="mono mr-1.5 text-white/35">{i + 1}</span>{line}</li>)}
              </ol>
            )}
          </div>
        </div>
      )}

      {phase === "stopped" && <p className="rounded-[4px] border border-line p-2.5 text-white/65">Stopped before the form was finished. Nothing was submitted. Fill the form again to start over.</p>}

      {phase === "done" && draft && (
        <div className="space-y-2.5 rounded-[4px] border border-amber-200/40 bg-amber-200/[0.05] p-3">
          <p className="text-[13px] font-medium leading-snug text-amber-100">Stopped before Submit. A person must check every answer, add the items below and send it.</p>
          {mismatches.length > 0 && (
            <div role="alert" className="rounded-[4px] border border-red-300/40 p-2 text-[11.5px] text-red-100">
              {mismatches.length} answer{mismatches.length === 1 ? "" : "s"} in the form did not match what was planned. Check: {mismatches.map((m) => fieldById(m.fieldId)?.label ?? m.fieldId).join("; ")}.
            </div>
          )}
          <ul className="space-y-1.5 text-[12px] leading-snug">
            {draft.checklist.map((item, i) => (
              <li key={i} className="flex gap-2">
                <span aria-hidden className="mt-[3px] h-3 w-3 shrink-0 rounded-[2px] border border-white/40" />
                <span><span className="text-white">{item.label}.</span> <span className="text-white/55">{item.why}</span></span>
              </li>
            ))}
          </ul>
          <p className="text-[11.5px] leading-snug text-white/55">
            {draft.proposal.source === "gemini" ? "The concept proposal's wording was tidied by a language model and its numbers were checked against the farm's figures." : draft.proposal.note ?? "The concept proposal was written by code from the farm's figures."}
            <RecordedTag recorded={readRecorded(draft.guard?.recorded)} className="ml-1.5" />
          </p>
          <div className="border-t border-line pt-2 text-[11.5px] leading-snug text-white/55">
            <p className="text-white/70">Sources, read on {SOURCES_ACCESSED}</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-4">
              {TENDER_SOURCES.map((s) => (
                <li key={s.id}><a href={s.url} target="_blank" rel="noreferrer" className="text-white/80 underline underline-offset-2">{s.title}</a>. {s.publisher}, {s.published}.</li>
              ))}
            </ol>
            <p className="mt-1.5">{TENDER_STATUS_NOTE} The tender documents themselves were not read; the form marks which fields the announcements name and which are only typical.</p>
          </div>
        </div>
      )}
    </div>
  );
}
