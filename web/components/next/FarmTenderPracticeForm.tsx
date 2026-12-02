"use client";

// The practice tender form. It is drawn from TENDER_FIELDS and sends nothing anywhere: Submit only
// shows a notice. A window on the same origin (the Application agent panel) may ask it to type a
// value into a field; messages from any other origin are ignored, and fields that only a person
// may answer refuse to be filled.
//
// Messages in:  { type: "helios-fill", fieldId, value } · { type: "helios-focus", fieldId } · { type: "helios-ping" }
// Messages out: { type: "helios-ready" } · { type: "helios-filled", fieldId, value } · { type: "helios-rejected", fieldId, reason }

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { SOURCE_LABEL, SOURCES_ACCESSED, SOURCES_NOT_READ, TENDER_FIELDS, TENDER_SECTIONS, TENDER_SOURCES, fieldById, type TenderField } from "@/lib/next/apply/farmTender";

const MS_PER_CHAR = 15;
const MAX_VALUE_LENGTH = 4000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Values = Record<string, string | boolean>;
type Job = { kind: "fill"; fieldId: string; value: string; reply: Window | null } | { kind: "focus"; fieldId: string };

const INITIAL: Values = Object.fromEntries(TENDER_FIELDS.map((f) => [f.id, f.type === "checkbox" ? false : ""]));
const INPUT = "w-full rounded-[4px] border bg-white/[0.03] px-2.5 py-1.5 text-[13px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 transition-colors placeholder:text-white/25 focus:border-white/40";

/** Why a value cannot be typed into a field, or null when it can. */
function refusal(field: TenderField | undefined, value: unknown): string | null {
  if (!field) return "unknown field";
  if (field.personOnly) return "only a person may answer this field";
  if (typeof value !== "string" || value.length > MAX_VALUE_LENGTH) return "the value is not usable text";
  if (field.type === "checkbox") return "only a person may tick a box";
  if (field.type === "number" && !/^\d+(\.\d+)?$/.test(value)) return "the value is not a number";
  if (field.type === "select" && !(field.options ?? []).includes(value)) return "the value is not one of the choices";
  return null;
}

export default function FarmTenderPracticeForm() {
  const [values, setValues] = useState<Values>(INITIAL);
  const [active, setActive] = useState<string | null>(null);
  const [typed, setTyped] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState(false);
  const queue = useRef<Job[]>([]);
  const busy = useRef(false);
  const alive = useRef(true);

  const show = useCallback((fieldId: string) => {
    setActive(fieldId);
    document.getElementById(`row-${fieldId}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, []);

  const drain = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const origin = window.location.origin;
    while (alive.current && queue.current.length) {
      const job = queue.current.shift()!;
      const field = fieldById(job.fieldId);
      if (job.kind === "focus") {
        if (field) show(field.id);
        continue;
      }
      const why = refusal(field, job.value);
      if (why || !field) {
        job.reply?.postMessage({ type: "helios-rejected", fieldId: job.fieldId, reason: why ?? "unknown field" }, origin);
        continue;
      }
      show(field.id);
      if (field.type === "select") {
        await sleep(200);
        setValues((v) => ({ ...v, [field.id]: job.value }));
      } else {
        // Long paragraphs are typed a few characters at a time so they finish in seconds.
        const chunk = job.value.length > 300 ? 3 : 1;
        for (let i = 0; i <= job.value.length && alive.current; i += chunk) {
          const part = job.value.slice(0, i);
          setValues((v) => ({ ...v, [field.id]: part }));
          await sleep(MS_PER_CHAR);
        }
        setValues((v) => ({ ...v, [field.id]: job.value }));
      }
      setTyped((t) => ({ ...t, [field.id]: true }));
      // Report what the field really holds once the page has drawn it, not what was asked for.
      await sleep(60);
      if (!alive.current) break;
      const el = document.getElementById(field.id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
      job.reply?.postMessage({ type: "helios-filled", fieldId: field.id, value: el ? el.value : "" }, origin);
    }
    busy.current = false;
  }, [show]);

  useEffect(() => {
    alive.current = true;
    const origin = window.location.origin;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== origin) return;
      const d = e.data;
      if (!d || typeof d !== "object" || typeof d.type !== "string") return;
      const from = (e.source as Window | null) ?? null;
      if (d.type === "helios-ping") {
        from?.postMessage({ type: "helios-ready" }, origin);
        return;
      }
      if (typeof d.fieldId !== "string") return;
      if (d.type === "helios-fill") queue.current.push({ kind: "fill", fieldId: d.fieldId, value: d.value, reply: from });
      else if (d.type === "helios-focus") queue.current.push({ kind: "focus", fieldId: d.fieldId });
      else return;
      void drain();
    };
    window.addEventListener("message", onMessage);
    const host = window.parent !== window ? window.parent : (window.opener as Window | null);
    try {
      host?.postMessage({ type: "helios-ready" }, origin);
    } catch {}
    return () => {
      alive.current = false;
      busy.current = false;
      queue.current = [];
      window.removeEventListener("message", onMessage);
    };
  }, [drain]);

  const set = (id: string, value: string | boolean) => {
    setValues((v) => ({ ...v, [id]: value }));
    setTyped((t) => (t[id] ? { ...t, [id]: false } : t));
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setNotice(true);
  };

  const control = (f: TenderField) => {
    const common = { id: f.id, name: f.id, "data-field": f.id, "aria-describedby": `help-${f.id}`, onFocus: () => setActive(f.id) };
    const border = active === f.id ? "border-teal-300/70" : "border-line";
    if (f.type === "checkbox") {
      return <input {...common} type="checkbox" checked={values[f.id] === true} onChange={(e) => set(f.id, e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-teal-300" />;
    }
    if (f.type === "select") {
      return (
        <select {...common} value={String(values[f.id] ?? "")} onChange={(e) => set(f.id, e.target.value)} className={`${INPUT} ${border}`}>
          <option value="">Choose</option>
          {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    }
    if (f.type === "textarea") {
      return <textarea {...common} rows={5} value={String(values[f.id] ?? "")} onChange={(e) => set(f.id, e.target.value)} className={`${INPUT} ${border} leading-relaxed`} />;
    }
    return (
      <div className="flex items-center gap-2">
        <input {...common} type="text" inputMode={f.type === "number" ? "decimal" : "text"} autoComplete="off" value={String(values[f.id] ?? "")} onChange={(e) => set(f.id, e.target.value)} className={`${INPUT} ${border} ${f.type === "number" ? "mono" : ""}`} />
        {f.unit && <span className="shrink-0 text-[11.5px] text-white/50">{f.unit}</span>}
      </div>
    );
  };

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5" data-practice-form="farm-tender">
      {TENDER_SECTIONS.map((section) => (
        <fieldset key={section} className="rounded-[6px] border border-line bg-white/[0.02] p-3 sm:p-4">
          <legend className="px-1.5 text-[12px] font-medium uppercase tracking-[0.08em] text-white/60">{section}</legend>
          <div className="space-y-3.5">
            {TENDER_FIELDS.filter((f) => f.section === section).map((f) => (
              <div key={f.id} id={`row-${f.id}`} data-field-row={f.id} className={`rounded-[4px] p-2 transition-colors ${active === f.id ? "bg-teal-300/[0.07] ring-1 ring-teal-300/40" : ""}`}>
                {f.type === "checkbox" ? (
                  <label htmlFor={f.id} className="flex items-start gap-2 text-[13px] text-white">
                    {control(f)}
                    <span>{f.label}</span>
                  </label>
                ) : (
                  <>
                    <label htmlFor={f.id} className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 text-[13px] text-white">
                      <span>{f.label}</span>
                      {typed[f.id] && <span className="text-[10.5px] text-teal-300/90">Typed by the agent. Check it.</span>}
                    </label>
                    {control(f)}
                  </>
                )}
                <p id={`help-${f.id}`} className="mt-1 text-[11px] leading-snug text-white/45">
                  {f.help}{" "}
                  <span className={f.source === "tender" ? "text-white/65" : "text-amber-200/70"}>
                    Source: {SOURCE_LABEL[f.source]}
                    {f.source === "tender" && (f.sourceIds ?? []).map((id) => {
                      const n = TENDER_SOURCES.findIndex((s) => s.id === id) + 1;
                      return n > 0 ? <a key={id} href={`#source-${id}`} className="ml-1 underline underline-offset-2">[{n}]</a> : null;
                    })}
                    .
                  </span>
                </p>
              </div>
            ))}
          </div>
        </fieldset>
      ))}

      <div className="rounded-[6px] border border-line p-3 sm:p-4">
        <button type="submit" aria-describedby="submit-note" className="cursor-not-allowed rounded-[4px] border border-line bg-white/[0.04] px-4 py-2 text-[13px] text-white/45">
          Submit
        </button>
        <p id="submit-note" className="mt-2 text-[11.5px] leading-snug text-white/50">This button does not send anything. A real tender is submitted by a person on the agency's own portal.</p>
        {notice && (
          <p role="status" className="mt-2 rounded-[4px] border border-amber-200/40 bg-amber-200/[0.06] p-2.5 text-[12.5px] leading-snug text-amber-100">
            Nothing was sent. This is a practice copy and it is not connected to any agency.
          </p>
        )}
      </div>

      <section aria-labelledby="sources-heading" className="rounded-[6px] border border-line p-3 text-[11.5px] leading-snug text-white/60 sm:p-4">
        <h2 id="sources-heading" className="text-[12px] font-medium uppercase tracking-[0.08em] text-white/60">Sources</h2>
        <p className="mt-1.5">Pages read on {SOURCES_ACCESSED}. The wording of every field on this page is ours. The tender documents themselves were not read.</p>
        <ol className="mt-2 list-decimal space-y-2 pl-5">
          {TENDER_SOURCES.map((s) => (
            <li key={s.id} id={`source-${s.id}`}>
              <a href={s.url} target="_blank" rel="noreferrer" className="text-white/85 underline underline-offset-2">{s.title}</a>
              <span>. {s.publisher}, {s.published}.</span>
              <ul className="mt-0.5 list-disc pl-4 text-white/50">
                {s.verified.map((v) => <li key={v}>{v}</li>)}
              </ul>
            </li>
          ))}
        </ol>
        <p className="mt-2 text-white/50">Not read:</p>
        <ul className="list-disc pl-5 text-white/50">
          {SOURCES_NOT_READ.map((s) => <li key={s.url}>{s.title}. {s.why}</li>)}
        </ul>
      </section>
    </form>
  );
}
