"use client";

// Shows an AR snapshot with Google's <model-viewer>: a 3D view everywhere, and "View on your
// table" where the phone supports AR (Quick Look on iOS, WebXR or Scene Viewer on Android).
// No ios-src is given: model-viewer converts the GLB to USDZ on the phone for Quick Look.

import { createElement, useEffect, useRef, useState } from "react";
import Script from "next/script";
import { Box, Loader2, Smartphone, AlertTriangle } from "lucide-react";
import type { ArMeta } from "@/lib/next/ar/store";

// Pinned. Checked to exist on Google's CDN when this was written.
const MODEL_VIEWER_SRC = "https://ajax.googleapis.com/ajax/libs/model-viewer/4.1.0/model-viewer.min.js";

type ArState = "checking" | "available" | "unavailable";

const fmtM = (m: number) => (m >= 1 ? `${m.toFixed(1)} m` : `${Math.round(m * 100)} cm`);

export default function ArViewer({ meta }: { meta: ArMeta }) {
  const ref = useRef<HTMLElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ar, setAr] = useState<ArState>("checking");
  const [arFailed, setArFailed] = useState(false);
  const [scriptFailed, setScriptFailed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onLoad = () => {
      setLoaded(true);
      setAr((el as unknown as { canActivateAR?: boolean }).canActivateAR ? "available" : "unavailable");
    };
    const onError = () => setError("The 3D model could not be loaded. It may have expired; ask for a new AR Scan code.");
    const onArStatus = (e: Event) => {
      const status = (e as CustomEvent<{ status?: string }>).detail?.status;
      if (status === "failed") setArFailed(true);
      if (status === "session-started") setArFailed(false);
    };
    el.addEventListener("load", onLoad);
    el.addEventListener("error", onError);
    el.addEventListener("ar-status", onArStatus);
    return () => {
      el.removeEventListener("load", onLoad);
      el.removeEventListener("error", onError);
      el.removeEventListener("ar-status", onArStatus);
    };
  }, []);

  const s = meta.stats;
  const built = meta.changes.filter((c) => c.built), planned = meta.changes.filter((c) => !c.built);
  const perCm = s.scale / 100;

  const viewer = createElement(
    "model-viewer",
    {
      ref,
      src: `/api/next/ar/${meta.id}`,
      alt: `3D block model of the plan for ${meta.areaName} in ${meta.year}`,
      ar: "",
      "ar-modes": "webxr scene-viewer quick-look",
      "ar-scale": "fixed",
      "ar-placement": "floor",
      "camera-controls": "",
      "touch-action": "pan-y",
      "shadow-intensity": "1",
      "shadow-softness": "0.8",
      "environment-image": "neutral",
      exposure: "1",
      "camera-orbit": "-25deg 58deg auto",
      "min-camera-orbit": "auto 5deg auto",
      "max-camera-orbit": "auto 88deg auto",
      "interaction-prompt": "auto",
      loading: "eager",
      style: { width: "100%", height: "100%", backgroundColor: "#10141b", "--poster-color": "transparent" },
    },
    <button
      key="ar"
      slot="ar-button"
      style={{ position: "absolute", left: "50%", bottom: 14, transform: "translateX(-50%)", height: 46, padding: "0 20px", borderRadius: 8, background: "#5eead4", color: "#04110f", fontWeight: 600, fontSize: 15, display: "inline-flex", alignItems: "center", gap: 8, border: 0, whiteSpace: "nowrap", boxShadow: "0 6px 24px rgba(0,0,0,0.45)" }}
    >
      <Box size={18} /> View on your table
    </button>,
  );

  return (
    <main className="v2 min-h-full">
      <Script src={MODEL_VIEWER_SRC} type="module" strategy="afterInteractive" onError={() => setScriptFailed(true)} />
      <div className="mx-auto max-w-xl px-4 pb-10 pt-4">
        <div className="v2-label">HELIOS · AR Scan</div>
        <h1 className="mt-1 text-[22px] font-semibold leading-tight text-white">{meta.areaName}</h1>
        <div className="mt-0.5 text-[13px] text-white/60">
          The plan as it would stand in <span className="mono text-white/85">{meta.year}</span>
        </div>

        <div className="relative mt-3 h-[58vh] min-h-[320px] overflow-hidden rounded-[8px] border border-line bg-ink-2">
          {viewer}
          {!loaded && !error && !scriptFailed && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-[12.5px] text-white/50">
              <Loader2 size={14} className="animate-spin" /> Loading the model ({(s.bytes / 1e6).toFixed(1)} MB)…
            </div>
          )}
          {(error || scriptFailed) && (
            <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-[13px] leading-relaxed text-risk-300">
              {error ?? "The 3D viewer could not be downloaded. Check your connection and reload the page."}
            </div>
          )}
        </div>

        {loaded && ar === "available" && !arFailed && (
          <p className="mt-2.5 text-[12.5px] leading-relaxed text-white/60">
            Tap <span className="text-white/85">View on your table</span>, point the camera at a large table or the floor and move the phone slowly until the model appears. It needs about {fmtM(s.tableWidthM)} × {fmtM(s.tableDepthM)} of clear space.
          </p>
        )}
        {loaded && (ar === "unavailable" || arFailed) && (
          <div className="mt-2.5 flex items-start gap-2 rounded-[6px] border border-warn-400/30 bg-warn-400/[0.06] p-3 text-[12.5px] leading-relaxed text-warn-300">
            <Smartphone size={15} className="mt-0.5 shrink-0" />
            <span>
              {arFailed ? "AR could not start on this device. " : "AR is not available in this browser. "}
              Placing the model on a table needs a recent iPhone or iPad (Safari) or an ARCore-supported Android phone (Chrome). You can still turn and zoom the 3D model above.
            </span>
          </div>
        )}

        <div className="v2-panel mt-4 p-3.5">
          <div className="v2-label">Scale</div>
          <div className="mt-1 text-[14px] text-white">
            <span className="mono">1:{s.scale}</span> — 1 cm on your table is {perCm} m in the city
          </div>
          <div className="mt-1 text-[12px] leading-relaxed text-white/50">
            Shows {Math.round(s.widthM)} m × {Math.round(s.depthM)} m of {meta.areaName}; the model is about {fmtM(s.tableWidthM)} wide. North is away from you when the model first appears.
          </div>
        </div>

        <div className="v2-panel mt-3 p-3.5">
          <div className="v2-label">Changes in this plan</div>
          {meta.changes.length === 0 ? (
            <p className="mt-1.5 text-[13px] text-white/60">No changes yet. This shows the area as it is today.</p>
          ) : (
            <ul className="mt-1.5 space-y-1.5">
              {built.map((c, i) => (
                <li key={`b${i}`} className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span className="min-w-0 text-white/90">
                    {c.label}
                    {c.kind && c.kind !== c.label && <span className="text-white/45"> · {c.kind}</span>}
                  </span>
                  <span className="mono shrink-0 text-[11px] text-white/45">since {c.builtYear}</span>
                </li>
              ))}
              {planned.map((c, i) => (
                <li key={`p${i}`} className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span className="min-w-0 text-white/55">
                    {c.label}
                    {c.kind && c.kind !== c.label && <span className="text-white/35"> · {c.kind}</span>}
                  </span>
                  <span className="mono shrink-0 text-[11px] text-warn-300">outline only · planned {c.builtYear}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-3 flex items-start gap-2 rounded-[6px] border border-line p-3 text-[12px] leading-relaxed text-white/55">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-white/40" />
          <span>
            Block model for discussion, not a photoreal or survey-accurate model. Grey blocks are existing buildings from OpenStreetMap footprints with approximate heights{s.simplified ? `; ${s.buildings.included.toLocaleString("en-SG")} of ${s.buildings.available.toLocaleString("en-SG")} nearby buildings are shown (the smallest are left out to keep the model light)` : ""}. Coloured objects are schematic stand-ins for the proposed changes. Not for design or construction.
          </span>
        </div>

        <div className="mono mt-4 text-[10.5px] text-white/30">
          Made {new Date(meta.createdAt).toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric" })} · link expires {new Date(meta.expiresAt).toLocaleDateString("en-SG", { day: "numeric", month: "short" })} · {s.triangles.toLocaleString("en-SG")} triangles
        </div>
      </div>
    </main>
  );
}
