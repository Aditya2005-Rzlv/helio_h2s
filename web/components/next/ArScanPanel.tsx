"use client";

// AR Scan: turn the current plan into a table-sized 3D block model and show a QR code that
// opens it on a phone, where it can be placed on a table in AR.

import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { ScanLine, Loader2, Copy, Check, AlertTriangle, RefreshCw } from "lucide-react";
import { Label } from "@/components/v2/ui";
import type { WorldModifier } from "@/lib/compass/world/types";

interface ArStatsLite {
  triangles: number;
  bytes: number;
  scale: number;
  widthM: number;
  depthM: number;
  tableWidthM: number;
  objects: number;
  planned: number;
  simplified: boolean;
  buildings: { included: number; available: number };
}
interface ArResult {
  id: string;
  url: string;
  stats: ArStatsLite;
  /** Fingerprint of the plan this model was made from. */
  sig: string;
}

const ORIGIN_KEY = "helios.ar.origin";
const isLocalHost = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".localhost");

function cleanOrigin(v: string): string | null {
  const t = v.trim();
  if (!t) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `http://${t}`);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

export default function ArScanPanel({ areaId, areaName, modifiers, year }: { areaId: string; areaName: string; modifiers: WorldModifier[]; year: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ArResult | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pageOrigin, setPageOrigin] = useState("");
  const [override, setOverride] = useState("");

  useEffect(() => {
    setPageOrigin(window.location.origin);
    try {
      setOverride(window.localStorage.getItem(ORIGIN_KEY) ?? "");
    } catch {
      /* storage unavailable */
    }
  }, []);

  const sig = useMemo(() => JSON.stringify([areaId, year, modifiers.map((m) => [m.id, m.kind, m.geometry, m.effects, m.metadata.builtYear, m.label])]), [areaId, year, modifiers]);
  const stale = !!result && result.sig !== sig;

  const local = useMemo(() => {
    try {
      return pageOrigin ? isLocalHost(new URL(pageOrigin).hostname) : false;
    } catch {
      return false;
    }
  }, [pageOrigin]);
  const overrideOrigin = cleanOrigin(override);
  const origin = overrideOrigin ?? pageOrigin;
  const link = result && origin ? `${origin}${result.url}` : null;
  const stillLocal = local && (!overrideOrigin || isLocalHost(new URL(overrideOrigin).hostname));
  const insecure = !!link && link.startsWith("http://");
  const lanExample = useMemo(() => {
    try {
      const port = new URL(pageOrigin).port;
      return `http://192.168.1.20${port ? `:${port}` : ""}`;
    } catch {
      return "http://192.168.1.20:3000";
    }
  }, [pageOrigin]);

  useEffect(() => {
    let alive = true;
    setQr(null);
    if (!link) return;
    QRCode.toDataURL(link, { errorCorrectionLevel: "M", margin: 2, width: 440, color: { dark: "#000000", light: "#ffffff" } })
      .then((d) => alive && setQr(d))
      .catch(() => alive && setError("Could not draw the QR code. Use the link instead."));
    return () => {
      alive = false;
    };
  }, [link]);

  const saveOverride = (v: string) => {
    setOverride(v);
    try {
      if (v.trim()) window.localStorage.setItem(ORIGIN_KEY, v.trim());
      else window.localStorage.removeItem(ORIGIN_KEY);
    } catch {
      /* storage unavailable */
    }
  };

  async function scan() {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const r = await fetch("/api/next/ar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ areaId, modifiers, year }) });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.id) throw new Error(j?.error ?? `The AR model could not be made (HTTP ${r.status}).`);
      setResult({ id: j.id, url: j.url, stats: j.stats, sig });
    } catch (e) {
      setResult(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Could not copy. Select the link and copy it by hand.");
    }
  }

  const s = result?.stats;

  return (
    <div className="v2-panel p-3 space-y-2.5" data-tour="ar-scan">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12.5px] text-white">
          <ScanLine size={14} className="text-signal-300" aria-hidden /> AR Scan
        </div>
        <span className="mono text-[10px] uppercase tracking-wider text-white/35">
          {areaName} · {year}
        </span>
      </div>
      <p className="text-[11px] leading-snug text-white/50">
        See this plan as a small 3D block model on a real table, through a phone camera.{" "}
        {modifiers.length === 0
          ? "The plan has no changes yet, so the model will show the area only."
          : `Includes ${modifiers.length} change${modifiers.length === 1 ? "" : "s"} as built in ${year}; later ones appear as outlines.`}
      </p>

      <button type="button" onClick={scan} disabled={busy} aria-busy={busy} className="v2-btn-primary w-full" title="Build the 3D model and show a QR code for your phone">
        {busy ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : result ? <RefreshCw size={13} aria-hidden /> : <ScanLine size={13} aria-hidden />}
        {busy ? "Building the model…" : result ? "Make a new AR Scan" : "AR Scan"}
      </button>

      {error && (
        <div className="rounded-[4px] border border-risk-400/30 bg-risk-400/[0.06] p-2.5 text-[11px] text-risk-300 flex items-start gap-1.5" role="alert">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden /> <span>{error}</span>
        </div>
      )}

      <div role="status" className="sr-only">{busy ? "Building the 3D model." : result && link ? `The AR Scan is ready. A QR code and a link to it follow.${stale ? " The plan has changed since it was made." : ""}` : ""}</div>
      {result && s && link && (
        <div className="space-y-2.5">
          {stale && (
            <div className="rounded-[4px] border border-warn-400/30 bg-warn-400/[0.06] p-2 text-[11px] text-warn-300 flex items-start gap-1.5">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden /> The plan or year changed after this code was made. The code still shows the earlier version.
            </div>
          )}
          <div className="flex gap-3">
            <div className="h-[132px] w-[132px] shrink-0 rounded-[4px] bg-white p-1">
              {qr ? <img src={qr} alt={`QR code that opens ${link}`} className="h-full w-full" /> : <div className="flex h-full w-full items-center justify-center" role="img" aria-label="The QR code is being drawn"><Loader2 size={14} className="animate-spin motion-reduce:animate-none text-black/40" aria-hidden /></div>}
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <Label>Scan with a phone camera</Label>
              <div className="text-[11px] leading-snug text-white/55">Then tap “View on your table”. Works on recent iPhones and iPads, and ARCore Android phones. Other devices show the 3D model without AR.</div>
              <div className="flex items-center gap-1.5">
                <a href={link} target="_blank" rel="noreferrer" className="mono min-w-0 flex-1 truncate text-[10.5px] text-signal-300 hover:underline" title={link}>
                  {link}
                </a>
                <button type="button" onClick={copy} className="v2-btn !h-6 !px-1.5 shrink-0" title="Copy the link" aria-label={copied ? "Link copied" : "Copy the link"}>
                  {copied ? <Check size={11} className="text-signal-300" aria-hidden /> : <Copy size={11} aria-hidden />}
                  <span role="status" className="sr-only">{copied ? "Link copied" : ""}</span>
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 text-[11px]">
            <div>
              <div className="text-white/45">Scale</div>
              <div className="mono text-white/85">1:{s.scale}</div>
            </div>
            <div>
              <div className="text-white/45">Triangles</div>
              <div className="mono text-white/85">{s.triangles.toLocaleString("en-SG")}</div>
            </div>
            <div>
              <div className="text-white/45">Download</div>
              <div className="mono text-white/85">{(s.bytes / 1e6).toFixed(2)} MB</div>
            </div>
          </div>
          <div className="text-[10px] leading-snug text-white/35">
            1 cm on the table is {s.scale / 100} m in the city. Shows {Math.round(s.widthM)} m × {Math.round(s.depthM)} m, about {s.tableWidthM.toFixed(1)} m wide on the table. {s.objects.toLocaleString("en-SG")} plan object{s.objects === 1 ? "" : "s"}
            {s.planned > 0 ? `, ${s.planned} change${s.planned === 1 ? "" : "s"} not built yet (outline)` : ""}.
            {s.simplified ? ` ${s.buildings.included.toLocaleString("en-SG")} of ${s.buildings.available.toLocaleString("en-SG")} nearby buildings shown, smallest left out to keep it light.` : ""} Block model with approximate building heights: for discussion, not for design or construction. The link works for 7 days.
          </div>

          {(local || override) && (
            <div className="rounded-[4px] border border-line p-2.5 space-y-1.5">
              {stillLocal && (
                <div className="flex items-start gap-1.5 text-[11px] leading-snug text-warn-300">
                  <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
                  <span>This app is running on localhost, which a phone cannot reach. Put the phone on the same Wi-Fi and enter this computer's network address below (for example {lanExample}).</span>
                </div>
              )}
              <label className="block text-[10.5px] text-white/50" htmlFor="ar-origin">
                Address the phone should use
              </label>
              <input id="ar-origin" type="url" inputMode="url" value={override} onChange={(e) => saveOverride(e.target.value)} placeholder={lanExample} spellCheck={false} className="mono w-full h-7 rounded-[4px] border border-line bg-ink-1 px-1.5 text-[11px] text-white/85" />
              {override.trim() !== "" && !overrideOrigin && <div role="alert" className="text-[10.5px] text-risk-300">That is not a web address. Using {pageOrigin} instead.</div>}
            </div>
          )}
          {insecure && (
            <div className="text-[10px] leading-snug text-white/35">
              This link is plain http. The 3D view works, and AR on iPhone is expected to work, but Android phones usually need an https address for AR.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
