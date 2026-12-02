"use client";

// "Was it built?" The planner picks one change in the plan and uploads a site photo. Gemini
// vision fills a fixed form (verdict, what it sees, boxes); code decides what should have been
// visible, how much the finding matters and the summary sentence. The disclaimer never leaves
// the panel. The photo is shrunk in the browser, sent for this one check and not stored.
//
// Each photo is read by two readers that must agree. The panel shows both readings side by side,
// the integrity checks on the photo, and which expected items the accepted photos of this session
// have shown so far for the selected change, with a request for another photo when some are missing.

import RecordedTag, { readRecorded } from "./RecordedTag";
import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, CheckCircle2, CircleDashed, XCircle, HelpCircle, AlertTriangle, Loader2, Download, SignalHigh, SignalMedium, SignalLow } from "lucide-react";
import { Label } from "@/components/v2/ui";
import type { WorldModifier } from "@/lib/compass/world/types";
import { KIND_META, kindOf } from "@/lib/next/kinds";
import {
  BUILT_CHECK_DISCLAIMER, PHOTO_PROBLEM_ADVICE, VERDICT_WORDS, checksToCsv, expectedEvidence, fmtUsd, importanceWords,
  type BuiltCheckResult, type BuiltCheckRow, type ExpectedEvidence, type Importance, type Verdict,
} from "@/lib/next/builtCheck";
import { coverageSummary, dualAccepted, type Coverage, type DualItem, type DualView } from "@/lib/next/dualRead";
import { EVIDENCE, differenceHash, flaggedChecks, readExif, reuseChecks, sha256Hex, type CaptureMeta, type Fingerprint, type HashRecord, type IntegrityCheck } from "@/lib/next/evidence";
import { CoverageNote, IntegrityList, ReadersTable, ReviewBanner } from "./EvidenceReadout";

interface CheckResponse {
  result: BuiltCheckResult;
  importance: Importance;
  importanceReason: string;
  summary: string;
  expected: ExpectedEvidence;
  disclaimer: string;
  /** Set when the reading was a recorded response replayed for an identical photo and change. */
  recorded?: { at: string };
  /** Both readers' verdicts and what code made of them. */
  dual?: DualView;
  /** What this one photo evidences. */
  coverage?: Coverage;
  /** Capture-context and recapture checks from the server. */
  integrity?: IntegrityCheck[];
}

/** A photo prepared for upload, with what the browser could learn about it before it was shrunk. */
interface Prepared {
  dataUrl: string;
  base64: string;
  width: number;
  height: number;
  /** Capture time and position, read from the original file (shrinking drops them). */
  capture: Partial<CaptureMeta> & { exifPresent: boolean };
  fingerprint: Fingerprint;
  /** Whether this photo, or one that looks the same, was already uploaded in this session. */
  reuse: IntegrityCheck[];
}

const MAX_SIDE = 1600;

const VERDICT_ICON: Record<Verdict, typeof CheckCircle2> = { built: CheckCircle2, partly_built: CircleDashed, not_visible: XCircle, cannot_judge: HelpCircle };
const VERDICT_TONE: Record<Verdict, string> = { built: "text-signal-300", partly_built: "text-warn-300", not_visible: "text-risk-300", cannot_judge: "text-white/70" };
const IMPORTANCE_ICON: Record<Importance, typeof SignalHigh> = { high: SignalHigh, medium: SignalMedium, low: SignalLow };
const IMPORTANCE_TONE: Record<Importance, string> = { high: "text-risk-300", medium: "text-warn-300", low: "text-white/70" };

/** Capture time and position as the original file states them. Read before the photo is shrunk. */
async function captureOf(file: File): Promise<Prepared["capture"]> {
  let exif = { present: false } as ReturnType<typeof readExif>;
  try {
    exif = readExif(new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()));
  } catch {
    /* unreadable header: treated as no metadata */
  }
  const fromFile = Number.isFinite(file.lastModified) && file.lastModified > 0 ? new Date(file.lastModified).toISOString() : null;
  return {
    exifPresent: exif.present,
    capturedAt: exif.capturedAt ? `${exif.capturedAt}${exif.offset ?? ""}` : fromFile,
    capturedAtSource: exif.capturedAt ? "exif" : "device",
    ...(exif.gps ? { gps: { ...exif.gps, accuracyM: null }, gpsSource: "exif" as const } : {}),
  };
}

/** Shrink to at most 1600 px on the long side and re-encode as JPEG (this also drops EXIF, including GPS). */
async function downscale(file: File): Promise<{ dataUrl: string; base64: string; width: number; height: number; fingerprint: Fingerprint }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("this file could not be read as an image"));
      el.src = url;
    });
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("this browser cannot resize images");
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    const base64 = dataUrl.split(",")[1] ?? "";
    if (!base64) throw new Error("the photo could not be prepared for upload");
    // Fingerprint for the session's own reuse check: a hash of the bytes sent, and a difference hash of the picture.
    let fingerprint: Fingerprint = { sha256: "", dhash: "" };
    try {
      const k = Math.min(1, EVIDENCE.analysisMaxSidePx / Math.max(width, height));
      const small = document.createElement("canvas");
      small.width = Math.max(1, Math.round(width * k));
      small.height = Math.max(1, Math.round(height * k));
      const sctx = small.getContext("2d");
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      let dhash = "";
      if (sctx) {
        sctx.drawImage(img, 0, 0, small.width, small.height);
        const d = sctx.getImageData(0, 0, small.width, small.height);
        dhash = differenceHash({ width: d.width, height: d.height, channels: 4, data: d.data });
      }
      fingerprint = { sha256: await sha256Hex(bytes), dhash };
    } catch {
      /* no fingerprint: the session reuse check is then not available */
    }
    return { dataUrl, base64, width, height, fingerprint };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function PhotoWithBoxes({ src, result }: { src: string; result: BuiltCheckResult | null }) {
  return (
    <div className="relative overflow-hidden rounded-[4px] border border-line bg-black">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="The site as uploaded" className="block w-full" />
      {result?.evidence.map((e, i) => {
        const [y0, x0, y1, x1] = e.box;
        return (
          <div key={i} className="pointer-events-none absolute border-2 border-signal-300" style={{ top: `${y0 / 10}%`, left: `${x0 / 10}%`, height: `${(y1 - y0) / 10}%`, width: `${(x1 - x0) / 10}%` }}>
            <span className="mono absolute left-0 top-0 max-w-full truncate bg-signal-300 px-1 text-[9.5px] font-semibold leading-[14px] text-black">
              {i + 1} {e.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function List({ items, empty }: { items: string[]; empty: string }) {
  if (!items.length) return <div className="text-[11px] text-white/40">{empty}</div>;
  return (
    <ul className="space-y-0.5 text-[11.5px] leading-snug text-white/80">
      {items.map((s, i) => (
        <li key={i} className="flex gap-1.5">
          <span className="text-white/30" aria-hidden>·</span>
          <span>{s}</span>
        </li>
      ))}
    </ul>
  );
}

export default function BuiltCheckPanel({ modifiers, year }: { modifiers: WorldModifier[]; year: number }) {
  const [pickedId, setPickedId] = useState<string>(modifiers[0]?.id ?? "");
  const [photo, setPhoto] = useState<Prepared | null>(null);
  // Fingerprints of the photos uploaded in this session (kept in memory only), and, per change, the
  // item-by-item result of each accepted photo. Nothing here leaves the browser.
  const seenRef = useRef<HashRecord[]>([]);
  const [acceptedByChange, setAcceptedByChange] = useState<Record<string, { n: number; items: DualItem[] }[]>>({});
  const [checkedId, setCheckedId] = useState<string | null>(null); // which change the shown result is for
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<CheckResponse | null>(null);
  const [rows, setRows] = useState<BuiltCheckRow[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // If the picked change leaves the plan, fall back to the first one.
  useEffect(() => {
    if (!modifiers.some((m) => m.id === pickedId)) setPickedId(modifiers[0]?.id ?? "");
  }, [modifiers, pickedId]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const picked = modifiers.find((m) => m.id === pickedId) ?? null;
  const expected = useMemo(() => (picked ? expectedEvidence(picked) : null), [picked]);
  const resultIsCurrent = response != null && checkedId === pickedId;

  const runCheck = async (m: WorldModifier, p: Prepared) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    setError(null);
    setResponse(null);
    try {
      const res = await fetch("/api/next/built-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          modifier: { id: m.id, label: m.label, kind: m.kind, geometry: m.geometry, effects: m.effects, economics: m.economics, metadata: { builtYear: m.metadata.builtYear } },
          year, imageBase64: p.base64, mimeType: "image/jpeg",
          // Two readers that must agree, and the capture details read from the original file.
          dual: true,
          capture: { capturedAt: p.capture.capturedAt, capturedAtSource: p.capture.capturedAtSource, gps: p.capture.gps, gpsSource: p.capture.gpsSource },
        }),
        signal: ctrl.signal,
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.result) throw new Error(typeof j?.error === "string" ? j.error : `the photo check answered HTTP ${res.status}`);
      const r = j as CheckResponse;
      setResponse(r);
      setCheckedId(m.id);
      // A photo counts towards this change's coverage only when both readers agree, nothing was
      // flagged, and it is not a copy of one already uploaded.
      const dual = r.dual;
      if (dual && dualAccepted(dual) && !flaggedChecks(r.integrity ?? []).length && !p.reuse.some((c) => c.result === "flag")) {
        setAcceptedByChange((all) => ({ ...all, [m.id]: [...(all[m.id] ?? []), { n: (all[m.id]?.length ?? 0) + 1, items: dual.items }] }));
      }
      setRows((prev) => [
        {
          checkedAt: new Date().toISOString(), modifierId: m.id, label: m.label, kindLabel: KIND_META[kindOf(m)].label, builtYear: m.metadata.builtYear, year, capexUsd: m.economics.capexUsd,
          verdict: r.result.verdict, importance: r.importance, expected: r.expected.items, seen: r.result.seen, photoProblems: r.result.photoProblems, reason: r.result.reason,
        },
        ...prev,
      ]);
    } catch (e) {
      if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (abortRef.current === ctrl) setBusy(false);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file || !picked) return;
    setError(null);
    setResponse(null);
    try {
      const capture = await captureOf(file);
      const shrunk = await downscale(file);
      const known = !!shrunk.fingerprint.sha256;
      const reuse = known ? reuseChecks(shrunk.fingerprint, seenRef.current, { scope: "session" }).map((c) => ({ ...c, blocks: false, reason: c.reason.replace(/submitted .*?(?= \(|\.$)/, "uploaded earlier in this session") })) : [];
      if (known) seenRef.current = [...seenRef.current, { ...shrunk.fingerprint, scope: "session", at: new Date().toISOString() }];
      const p: Prepared = { ...shrunk, capture, reuse };
      setPhoto(p);
      await runCheck(picked, p);
    } catch (e) {
      setPhoto(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (fileRef.current) fileRef.current.value = ""; // the same file can be chosen again
    }
  };

  const downloadCsv = () => {
    const url = URL.createObjectURL(new Blob([checksToCsv(rows)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `built-checks-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const Disclaimer = (
    <div className="flex items-start gap-1.5 rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[11px] leading-snug text-white/75">
      <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn-300" aria-hidden />
      <span>
        <strong className="font-semibold text-white">{BUILT_CHECK_DISCLAIMER}</strong> It shows what one photo appears to contain. It cannot confirm size, safety, quality or that anything works.
      </span>
    </div>
  );

  if (!modifiers.length) {
    return (
      <div className="v2-panel space-y-2.5 p-3">
        <div className="flex items-center gap-1.5 text-[12.5px] text-white"><Camera size={14} className="text-sky-300" aria-hidden /> Was it built?</div>
        {Disclaimer}
        <div className="text-[11.5px] text-white/50">The plan has no changes yet. Add a change, then check it against a site photo here.</div>
      </div>
    );
  }

  const r = resultIsCurrent ? response : null;
  const accepted = acceptedByChange[pickedId] ?? [];
  const sessionCoverage = expected ? coverageSummary(expected.items, accepted) : null;
  // Session reuse first (checked here), then the server's checks on this photo.
  const integrity: IntegrityCheck[] = r ? [...(photo?.reuse ?? []), ...(r.integrity ?? [])] : [];
  const reviewTriggers = r?.dual
    ? [...(r.dual.outcome === "needs_review" ? r.dual.triggers : []), ...integrity.filter((c) => c.result === "flag").map((c) => `${c.label}: ${c.reason}`)]
    : [];
  const VIcon = r ? VERDICT_ICON[r.result.verdict] : null;
  const IIcon = r ? IMPORTANCE_ICON[r.importance] : null;

  return (
    <div className="v2-panel space-y-3 p-3">
      <div className="flex items-center gap-1.5 text-[12.5px] text-white"><Camera size={14} className="text-sky-300" aria-hidden /> Was it built?</div>
      {Disclaimer}

      <div>
        <Label>Change to check</Label>
        <select
          value={pickedId}
          onChange={(e) => setPickedId(e.target.value)}
          aria-label="Change to check"
          className="mt-1 w-full rounded-[4px] border border-line bg-ink-1 px-2 py-1.5 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/25"
        >
          {modifiers.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label} · {KIND_META[kindOf(m)].label} · planned {m.metadata.builtYear}
            </option>
          ))}
        </select>
        {picked && (
          <div className="mt-1 text-[10.5px] text-white/45">
            {KIND_META[kindOf(picked)].plain} Planned for {picked.metadata.builtYear}, {fmtUsd(picked.economics.capexUsd)}. Checking as of {year}.
          </div>
        )}
      </div>

      {expected && (
        <div>
          <Label>If built, the photo should show</Label>
          <div className="mt-1"><List items={expected.items} empty="" /></div>
          <div className="mt-1 text-[10.5px] text-white/45">Where to stand: {expected.photoTip}</div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input ref={fileRef} type="file" accept="image/*" capture="environment" className="sr-only" aria-label="Site photo" onChange={(e) => void onFile(e.target.files?.[0])} />
        <button type="button" className="v2-btn-primary" disabled={busy || !picked} onClick={() => fileRef.current?.click()}>
          {busy ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Camera size={13} aria-hidden />}
          {busy ? "Checking the photo" : photo ? "Take or upload another photo" : "Take or upload a site photo"}
        </button>
        {photo && picked && !busy && !resultIsCurrent && (
          <button type="button" className="v2-btn" onClick={() => void runCheck(picked, photo)}>
            Check this photo against the selected change
          </button>
        )}
      </div>
      <div className="text-[10.5px] text-white/40">The photo is shrunk to {MAX_SIDE} px in your browser, sent to Gemini for this check only (read by two models), and not stored. Its capture time and position, if the file has them, are sent with it.</div>

      {error && (
        <div role="alert" className="flex items-start gap-1.5 rounded-[4px] border border-risk-400/30 bg-risk-400/[0.06] p-2.5 text-[11px] leading-snug text-risk-300">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
          <span>No check was made: {error}</span>
        </div>
      )}

      {photo && <PhotoWithBoxes src={photo.dataUrl} result={r?.result ?? null} />}
      {photo && response && !resultIsCurrent && <div className="text-[10.5px] text-warn-300">This photo was checked against a different change. The result is in the list below.</div>}

      {r && VIcon && IIcon && (
        <div className="space-y-2.5" aria-live="polite">
          {reviewTriggers.length > 0 ? (
            <ReviewBanner triggers={reviewTriggers} note="This photo is not counted as evidence. What triggered the review:" />
          ) : (
            <div className={`flex items-center gap-2 text-[14px] font-medium ${VERDICT_TONE[r.result.verdict]}`}>
              <VIcon size={18} aria-hidden /> {r.dual ? r.dual.outcomeWords : VERDICT_WORDS[r.result.verdict]}
            </div>
          )}
          <div className="text-[11.5px] leading-snug text-white/75">{r.summary}</div>
          <RecordedTag recorded={readRecorded(r.recorded)} className="block" />

          {r.dual && (
            <div>
              <Label>Two readers, side by side</Label>
              <div className="mt-1"><ReadersTable dual={r.dual} /></div>
            </div>
          )}

          {integrity.length > 0 && (
            <div>
              <Label>Integrity checks on this photo</Label>
              <div className="mt-1"><IntegrityList checks={integrity} /></div>
              <div className="mt-1 text-[10.5px] leading-snug text-white/40">Thresholds are assumed values, not calibrated on site photos. The screen-or-print check is a rough heuristic. Reuse is compared within this session only.</div>
            </div>
          )}

          {r.dual && sessionCoverage && (
            <div>
              <Label>Coverage for this change (this session)</Label>
              <div className="mt-1"><CoverageNote coverage={sessionCoverage} photosCounted={accepted.length} /></div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Expected</Label>
              <div className="mt-1"><List items={r.expected.items} empty="" /></div>
            </div>
            <div>
              <Label>Seen in the photo</Label>
              <div className="mt-1"><List items={r.result.seen} empty="Nothing was listed." /></div>
            </div>
          </div>

          {r.result.evidence.length > 0 && (
            <div>
              <Label>Boxes on the photo</Label>
              <ol className="mt-1 space-y-0.5 text-[11.5px] text-white/80">
                {r.result.evidence.map((e, i) => (
                  <li key={i}><span className="mono text-signal-300">{i + 1}</span> {e.label}</li>
                ))}
              </ol>
            </div>
          )}

          <div>
            <Label>Importance (set by rule, not by the model)</Label>
            <div className={`mt-1 flex items-center gap-1.5 text-[12.5px] font-medium ${IMPORTANCE_TONE[r.importance]}`}>
              <IIcon size={15} aria-hidden /> {importanceWords(r.importance)}
            </div>
            <div className="text-[11px] leading-snug text-white/60">{r.importanceReason}</div>
          </div>

          {r.result.photoProblems.length > 0 && (
            <div className="rounded-[4px] border border-warn-400/40 bg-warn-400/[0.07] p-2 text-[11px] leading-snug text-warn-300">
              <div className="flex items-center gap-1.5 font-medium"><AlertTriangle size={12} aria-hidden /> Problems with this photo</div>
              <ul className="mt-1 space-y-0.5">
                {r.result.photoProblems.map((p) => (
                  <li key={p}>{PHOTO_PROBLEM_ADVICE[p].label}. {PHOTO_PROBLEM_ADVICE[p].advice}</li>
                ))}
              </ul>
            </div>
          )}

          {r.result.reason && (
            <div>
              <Label>{r.dual ? "First reader's note" : "Gemini's note"}</Label>
              <div className="mt-1 text-[11px] italic leading-snug text-white/60">{r.result.reason}</div>
            </div>
          )}
        </div>
      )}

      <div className="border-t border-line pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <Label>Checks this session ({rows.length})</Label>
          <button type="button" className="v2-btn" disabled={!rows.length} onClick={downloadCsv} style={rows.length ? undefined : { opacity: 0.4 }}>
            <Download size={12} aria-hidden /> Download CSV
          </button>
        </div>
        {rows.length === 0 ? (
          <div className="mt-1.5 text-[11px] text-white/40">None yet. The list is kept only until this page is closed.</div>
        ) : (
          <ul className="mt-1.5 space-y-1">
            {rows.map((row, i) => {
              const Icon = VERDICT_ICON[row.verdict];
              return (
                <li key={`${row.checkedAt}-${i}`} className="flex items-start gap-1.5 text-[11px] leading-snug">
                  <Icon size={12} className={`mt-0.5 shrink-0 ${VERDICT_TONE[row.verdict]}`} aria-hidden />
                  <span className="min-w-0">
                    <span className="text-white/85">{row.label}</span>
                    <span className="text-white/50"> · {VERDICT_WORDS[row.verdict]} · {importanceWords(row.importance)} · {new Date(row.checkedAt).toLocaleTimeString("en-SG", { hour: "2-digit", minute: "2-digit" })}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
