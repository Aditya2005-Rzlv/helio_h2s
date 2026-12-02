"use client";

// A passage in the chosen language. English shows at once. Other languages are translated by
// Gemini and then checked by code: every number in the English must be in the translation and
// no new number may appear. The tag says which of the two happened; a mismatch is listed, never
// hidden. If translation is unavailable the English is shown with the reason.

import { useEffect, useMemo, useState } from "react";
import { Loader2, AlertTriangle, Check, Pencil } from "lucide-react";
import { langOf, numberCheck, MAX_TRANSLATE_CHARS, type LangCode, type NumberCheck } from "@/lib/next/lang";
import { recordGuard } from "@/lib/next/guardLog";
import RecordedTag, { readRecorded, type RecordedMark } from "./RecordedTag";
import SpeakButton from "./SpeakButton";

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; translation: string; check: NumberCheck; /** Set when the translation was a recorded response. */ recorded?: RecordedMark | null }
  | { status: "error"; error: string };

export interface TranslatedProps {
  text: string;
  lang: LangCode;
  /** Let the user correct the draft translation in a textarea. */
  editable?: boolean;
  /** Called with the draft each time the user edits it. */
  onEdited?: (t: string) => void;
  /** Optional: show a Listen button for whatever is currently displayed. */
  speak?: boolean;
  className?: string;
}

function Mismatch({ check }: { check: NumberCheck }) {
  return (
    <div role="alert" className="flex items-start gap-1.5 rounded-[4px] border border-warn-400/40 bg-warn-400/[0.07] px-2 py-1.5 text-[11px] leading-snug text-warn-300">
      <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
      <div>
        <div>Numbers do not match the English. Check before using.</div>
        {check.missing.length > 0 && <div className="mono text-[10.5px]">Missing from the translation: {check.missing.join(", ")}</div>}
        {check.extra.length > 0 && <div className="mono text-[10.5px]">Not in the English: {check.extra.join(", ")}</div>}
      </div>
    </div>
  );
}

export default function Translated({ text, lang, editable = false, onEdited, speak = false, className = "" }: TranslatedProps) {
  const [state, setState] = useState<State>({ status: "idle" });
  const [draft, setDraft] = useState<string | null>(null); // the user's edit, when there is one
  const [showOriginal, setShowOriginal] = useState(false);

  useEffect(() => {
    setDraft(null);
    setShowOriginal(false);
    if (lang === "en" || !text.trim()) {
      setState({ status: "idle" });
      return;
    }
    if (text.length > MAX_TRANSLATE_CHARS) {
      setState({ status: "error", error: `this passage is too long to translate (over ${MAX_TRANSLATE_CHARS} characters)` });
      return;
    }
    const ctrl = new AbortController();
    setState({ status: "loading" });
    fetch("/api/next/translate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, lang }), signal: ctrl.signal })
      .then(async (res) => {
        const j = await res.json().catch(() => null);
        if (!res.ok || typeof j?.translation !== "string") throw new Error(typeof j?.error === "string" ? j.error : `translation service answered HTTP ${res.status}`);
        recordGuard(j.guard);
        // The server's check is repeated here: the tag below is only ever shown for text this code has checked.
        setState({ status: "done", translation: j.translation, check: numberCheck(text, j.translation, lang), recorded: readRecorded(j.guard?.recorded) });
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setState({ status: "error", error: e instanceof Error ? e.message : String(e) });
      });
    return () => ctrl.abort();
  }, [text, lang]);

  const l = langOf(lang);
  const shown = state.status === "done" ? draft ?? state.translation : text;
  const edited = state.status === "done" && draft != null && draft !== state.translation;
  const check = useMemo(() => (state.status === "done" ? (draft != null ? numberCheck(text, draft, lang) : state.check) : null), [state, draft, text, lang]);

  if (lang === "en") {
    return (
      <div className={className}>
        <p lang="en" className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-white/85">{text}</p>
        {speak && <div className="mt-1.5"><SpeakButton text={text} lang="en" /></div>}
      </div>
    );
  }

  if (state.status === "idle" || state.status === "loading") {
    return (
      <div className={className}>
        <p lang="en" className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-white/60">{text}</p>
        <div className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-white/45" aria-live="polite">
          <Loader2 size={11} className="animate-spin motion-reduce:animate-none" aria-hidden /> Translating into {l.name}. English shown meanwhile.
        </div>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className={className}>
        <p lang="en" className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-white/85">{text}</p>
        <div role="alert" className="mt-1.5 flex items-start gap-1.5 rounded-[4px] border border-warn-400/40 bg-warn-400/[0.07] px-2 py-1.5 text-[11px] leading-snug text-warn-300">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
          <span>Not translated into {l.name}: {state.error}. Showing the English.</span>
        </div>
        {speak && <div className="mt-1.5"><SpeakButton text={text} lang="en" /></div>}
      </div>
    );
  }

  return (
    <div className={className}>
      {editable ? (
        <textarea
          lang={l.bcp47}
          value={shown}
          onChange={(e) => {
            setDraft(e.target.value);
            onEdited?.(e.target.value);
          }}
          rows={Math.min(12, Math.max(3, Math.ceil(shown.length / 60)))}
          aria-label={`${l.name} translation (editable draft)`}
          className="w-full rounded-[4px] border border-line bg-ink-1/60 p-2 text-[12.5px] leading-relaxed text-white/90 outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/25"
        />
      ) : (
        <p lang={l.bcp47} className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-white/90">{shown}</p>
      )}

      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
        {check?.ok && (
          <span className="mono inline-flex items-center gap-1 rounded-[3px] border border-signal-400/30 px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider text-signal-300">
            <Check size={10} aria-hidden /> {edited ? "Gemini draft, edited — numbers checked" : "Translated by Gemini — numbers checked"}
          </span>
        )}
        {check && !check.ok && (
          <span className="mono inline-flex items-center gap-1 rounded-[3px] border border-warn-400/40 px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider text-warn-300">
            <AlertTriangle size={10} aria-hidden /> {edited ? "Gemini draft, edited — numbers differ" : "Translated by Gemini — numbers differ"}
          </span>
        )}
        {state.status === "done" && <RecordedTag recorded={state.recorded} />}
        <button type="button" className="text-[10.5px] text-white/50 underline underline-offset-2 hover:text-white/80" aria-expanded={showOriginal} onClick={() => setShowOriginal((s) => !s)}>
          {showOriginal ? "Hide original" : "Show original"}
        </button>
        {edited && (
          <button type="button" className="text-[10.5px] text-white/50 underline underline-offset-2 hover:text-white/80" onClick={() => { setDraft(null); if (state.status === "done") onEdited?.(state.translation); }}>
            Undo my edits
          </button>
        )}
        {speak && <SpeakButton text={shown} lang={lang} />}
      </div>

      {check && !check.ok && <div className="mt-1.5"><Mismatch check={check} /></div>}

      {showOriginal && (
        <p lang="en" className="mt-1.5 whitespace-pre-wrap border-l border-line pl-2 text-[11.5px] leading-relaxed text-white/55">{text}</p>
      )}

      {editable && (
        <div className="mt-1.5 flex items-start gap-1.5 text-[10.5px] leading-snug text-white/55">
          <Pencil size={11} className="mt-0.5 shrink-0" aria-hidden />
          Machine-translated draft — have a fluent speaker review before publishing
        </div>
      )}
    </div>
  );
}
