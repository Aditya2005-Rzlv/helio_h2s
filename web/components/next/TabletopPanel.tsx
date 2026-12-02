"use client";

// Tabletop city: a camera looks down at a printed map of the area (app/tabletop/print/[area]).
// People place coloured tokens on it; this panel reads where they are and proposes one change per
// token at the matching place. Nothing joins the plan until "Add these to the plan" is pressed.
//
// The reading is done in the browser from the camera's pixels (lib/next/tabletop.ts); no picture
// leaves the device. Colour seen by a camera depends on the light, so the panel has a calibration
// step, a way to mark the sheet's corners by hand, and says what it sees in words as well as in
// the overlay.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Camera, CameraOff, Check, CircleSlash, HelpCircle, Printer, RotateCw, ScanEye, Undo2 } from "lucide-react";
import { Label } from "@/components/v2/ui";
import type { WorldModifier } from "@/lib/compass/world/types";
import type { LngLat, XY } from "@/lib/next/geo";
import { KIND_META } from "@/lib/next/kinds";
import {
  COLOUR_CLASSES, DEFAULT_PROFILE, MARK_COLOUR, NOMINAL_TOKEN_MM, PAPERS, PERSIST_FRAMES, SHEET_VIEWS, TOKEN_COLOURS,
  applyHomography, calibrateRange, emptyTracker, gridRef, isPaperId, isSheetView, parseProfile, profileConflicts, readFrame, stableTracks, stepTracker, tokenColour, tokenSummary,
  type Box, type ColourClass, type ColourProfile, type Frame, type FrameReading, type PaperId, type SheetSpec, type SheetView, type Track, type TrackerState,
} from "@/lib/next/tabletop";
import { proposeChanges, type Placement, type TokenProposal } from "@/lib/next/tabletopChanges";

const SHEET_KEY = "helios.tabletop.sheet";
const COLOUR_KEY = "helios.tabletop.colours";

/** Width the camera picture is reduced to before it is read. Chosen: 640 px keeps a 25 mm token about 25 px wide on an A3 sheet. */
const ANALYSIS_WIDTH = 640;
/** Pause between readings. Chosen: 160 ms, about six a second, so a token settles in about a second. */
const ANALYSE_EVERY_MS = 160;
/** How often the written status and the token list may change. Chosen: once a second, so a screen reader is not flooded. */
const STATUS_EVERY_MS = 1000;
/** Side of the calibration box as a share of the picture's height. Chosen. */
const CAL_BOX_SHARE = 0.16;

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-signal-300";
const field = `h-7 rounded-[4px] border border-line bg-black/30 px-1.5 text-[11.5px] text-white ${FOCUS}`;
const CORNER_NAMES = ["top left", "top right", "bottom right", "bottom left"];

type CameraState = "off" | "starting" | "live" | "none" | "denied" | "insecure" | "error";

const CAMERA_TEXT: Record<Exclude<CameraState, "off" | "starting" | "live">, string> = {
  none: "No camera was found on this device.",
  denied: "The browser did not allow camera use. Allow the camera for this site in the browser's settings, then start again.",
  insecure: "The browser only gives camera access on a secure (https) address or on localhost, and this page is on neither.",
  error: "The camera could not be started. It may be in use by another program.",
};

const STATUS_WORD: Record<TokenProposal["status"], string> = { ok: "Feasible", warning: "Needs attention", blocked: "Not feasible here", unchecked: "Not screened", error: "Cannot be added" };

const className = (cls: ColourClass) => (cls === "mark" ? `${MARK_COLOUR.colour} corner marks` : `${tokenColour(cls).colour} (${KIND_META[cls].label.toLowerCase()})`);
const calBox = (w: number, h: number): Box => {
  const side = Math.round(h * CAL_BOX_SHARE);
  return { x: Math.round((w - side) / 2), y: Math.round((h - side) / 2), w: side, h: side };
};

interface Snapshot {
  /** One sentence on whether the sheet is found. */
  sheetLine: string;
  found: boolean;
  stable: Track[];
  settling: number;
}
const NO_SNAPSHOT: Snapshot = { sheetLine: "", found: false, stable: [], settling: 0 };

export interface TabletopPanelProps {
  areaId: string;
  areaName: string;
  modifiers: WorldModifier[];
  /** Opening year given to each proposed change. */
  year: number;
  /** Called with the confirmed changes only when the person presses "Add these to the plan". */
  onAddChanges: (mods: WorldModifier[]) => void;
  /** The workspace's placement screen, when the feasibility switch is on. */
  placement?: Placement;
}

export default function TabletopPanel({ areaId, areaName, modifiers, year, onAddChanges, placement }: TabletopPanelProps) {
  const [paper, setPaper] = useState<PaperId>("a3");
  const [view, setView] = useState<SheetView>("district");
  const [sheet, setSheet] = useState<SheetSpec | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [camera, setCamera] = useState<CameraState>("off");
  const [devices, setDevices] = useState<{ id: string; label: string }[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [profile, setProfile] = useState<ColourProfile>(DEFAULT_PROFILE);
  const [calOpen, setCalOpen] = useState(false);
  const [calNote, setCalNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [picking, setPicking] = useState<XY[] | null>(null);
  const [manual, setManual] = useState<XY[] | null>(null);
  const [turns, setTurns] = useState(0);
  const [snap, setSnap] = useState<Snapshot>(NO_SNAPSHOT);
  const [added, setAdded] = useState<Set<number>>(new Set());
  const [addNote, setAddNote] = useState("");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const workRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const frameRef = useRef<Frame | null>(null);
  const trackerRef = useRef<TrackerState>(emptyTracker());
  const mounted = useRef(true);
  // The reading loop runs on a timer; it reads the latest settings from here instead of restarting.
  const live = useRef({ sheet, profile, manual, turns, calOpen, picking });
  live.current = { sheet, profile, manual, turns, calOpen, picking };

  // Saved choices: which sheet was printed, and the calibrated colours.
  useEffect(() => {
    try {
      const s = JSON.parse(window.localStorage.getItem(SHEET_KEY) ?? "null");
      if (isPaperId(s?.paper)) setPaper(s.paper);
      if (isSheetView(s?.view)) setView(s.view);
      const p = parseProfile(JSON.parse(window.localStorage.getItem(COLOUR_KEY) ?? "null"));
      if (p) setProfile(p);
    } catch {
      /* storage unavailable or unreadable: the defaults stand */
    }
  }, []);
  const chooseSheet = (p: PaperId, v: SheetView) => {
    setPaper(p);
    setView(v);
    try {
      window.localStorage.setItem(SHEET_KEY, JSON.stringify({ paper: p, view: v }));
    } catch {
      /* storage unavailable */
    }
  };
  const saveProfile = (p: ColourProfile | null) => {
    setProfile(p ?? DEFAULT_PROFILE);
    try {
      if (p) window.localStorage.setItem(COLOUR_KEY, JSON.stringify(p));
      else window.localStorage.removeItem(COLOUR_KEY);
    } catch {
      /* storage unavailable: the colours last for this visit only */
    }
  };

  // The sheet's layout, exactly as the printable page drew it.
  useEffect(() => {
    let on = true;
    setSheet(null);
    setSheetError(null);
    setManual(null);
    setPicking(null);
    setAdded(new Set());
    setAddNote("");
    setSnap(NO_SNAPSHOT);
    trackerRef.current = emptyTracker(trackerRef.current.nextId);
    fetch(`/api/next/tabletop?area=${encodeURIComponent(areaId)}&paper=${paper}&view=${view}`)
      .then(async (r) => ({ ok: r.ok, body: await r.json().catch(() => null) }))
      .then(({ ok, body }) => {
        if (!on) return;
        if (ok && body?.sheet) setSheet(body.sheet as SheetSpec);
        else setSheetError("No tabletop sheet can be drawn for this area: its roads and building outlines are not held.");
      })
      .catch(() => on && setSheetError("The sheet layout could not be loaded. Check the connection and open this tab again."));
    return () => {
      on = false;
    };
  }, [areaId, paper, view]);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    frameRef.current = null;
  }, []);

  // The camera is released when the panel goes away.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopCamera();
    };
  }, [stopCamera]);

  async function startCamera(id = deviceId) {
    stopCamera();
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamera(window.isSecureContext ? "none" : "insecure");
      return;
    }
    setCamera("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: id ? { deviceId: { exact: id }, width: { ideal: 1280 } } : { facingMode: { ideal: "environment" }, width: { ideal: 1280 } } });
      if (!mounted.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {});
      }
      trackerRef.current = emptyTracker(trackerRef.current.nextId);
      setCamera("live");
      const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      if (mounted.current) setDevices(all.filter((d) => d.kind === "videoinput" && d.deviceId).map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` })));
    } catch (e: any) {
      if (!mounted.current) return;
      const name = e?.name ?? "";
      setCamera(name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" || name === "OverconstrainedError" ? "none" : "error");
    }
  }
  const turnOff = () => {
    stopCamera();
    setCamera("off");
    setPicking(null);
    setCalOpen(false);
    setSnap(NO_SNAPSHOT);
    trackerRef.current = emptyTracker(trackerRef.current.nextId);
  };

  // The reading loop: about six times a second while the camera is on and the tab is visible.
  useEffect(() => {
    if (camera !== "live") return;
    let timer = 0, stopped = false, lastFlush = 0, lastSig = "";

    const draw = (w: number, h: number, reading: FrameReading | null) => {
      const canvas = overlayRef.current;
      if (!canvas) return;
      if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
      const g = canvas.getContext("2d");
      if (!g) return;
      const cfg = live.current;
      g.clearRect(0, 0, w, h);
      g.lineJoin = "round";
      g.font = "600 15px ui-sans-serif, system-ui, sans-serif";
      g.textBaseline = "middle";
      const outline = (path: () => void, colour: string, dash: number[] = []) => {
        g.setLineDash(dash);
        g.lineWidth = 5; g.strokeStyle = "rgba(0,0,0,0.75)"; g.beginPath(); path(); g.stroke();
        g.lineWidth = 2; g.strokeStyle = colour; g.beginPath(); path(); g.stroke();
        g.setLineDash([]);
      };
      const tag = (text: string, x: number, y: number) => {
        const tw = g.measureText(text).width + 10;
        const tx = Math.min(Math.max(2, x), w - tw - 2), ty = Math.min(Math.max(11, y), h - 11);
        g.fillStyle = "rgba(0,0,0,0.8)";
        g.fillRect(tx, ty - 10, tw, 20);
        g.fillStyle = "#fff";
        g.fillText(text, tx + 5, ty + 1);
      };
      const quad = (pts: XY[]) => () => { pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); };

      if (reading?.ok === true && cfg.sheet) {
        const m = cfg.sheet.map;
        outline(quad(reading.corners), "#5eead4");
        outline(quad(([[m.x, m.y], [m.x + m.w, m.y], [m.x + m.w, m.y + m.h], [m.x, m.y + m.h]] as XY[]).map((p) => applyHomography(reading.toImage, p))), "#ffffff", [6, 5]);
        reading.corners.forEach((c, i) => tag(CORNER_NAMES[i], c[0] + 10, c[1]));
        for (const t of trackerRef.current.tracks) {
          if (t.missed > 0) continue;
          outline(() => g.arc(t.image[0], t.image[1], 15, 0, Math.PI * 2), "#ffffff", t.stable ? [] : [4, 4]);
          tag(t.stable ? KIND_META[t.kind].label : "settling…", t.image[0] + 19, t.image[1]);
        }
      } else if (reading?.ok === false) {
        for (const b of reading.markBlobs) outline(() => g.rect(b.box[0] - 2, b.box[1] - 2, b.box[2] - b.box[0] + 4, b.box[3] - b.box[1] + 4), "#fcd34d");
      }
      if (cfg.picking) {
        cfg.picking.forEach((p, i) => {
          outline(() => g.arc(p[0], p[1], 8, 0, Math.PI * 2), "#fcd34d");
          tag(`${i + 1} ${CORNER_NAMES[i]}`, p[0] + 12, p[1]);
        });
      }
      if (cfg.calOpen) {
        const b = calBox(w, h);
        outline(() => g.rect(b.x, b.y, b.w, b.h), "#ffffff");
        tag("hold the colour here", b.x + b.w + 6, b.y + b.h / 2);
      }
    };

    const analyse = () => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth || document.hidden) return;
      const w = Math.min(ANALYSIS_WIDTH, video.videoWidth), h = Math.max(1, Math.round((w * video.videoHeight) / video.videoWidth));
      const work = (workRef.current ??= document.createElement("canvas"));
      if (work.width !== w || work.height !== h) [work.width, work.height] = [w, h];
      const ctx = work.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, w, h);
      const frame: Frame = { data: ctx.getImageData(0, 0, w, h).data, width: w, height: h };
      frameRef.current = frame;
      const cfg = live.current;
      let reading: FrameReading | null = null;
      if (cfg.sheet) {
        reading = readFrame(frame, cfg.sheet, cfg.profile, { manualCorners: cfg.manual, quarterTurns: cfg.turns });
        // A refused frame says nothing about the tokens, so the tracker is left as it was.
        if (reading.ok === true) trackerRef.current = stepTracker(trackerRef.current, reading.tokens, cfg.sheet);
      }
      draw(w, h, reading);

      const stable = stableTracks(trackerRef.current);
      const sheetLine = !reading ? "" : reading.ok === false ? reading.message : reading.cornersFrom === "manual" ? "Sheet placed from the four corners you marked." : "Sheet found: all four corner marks are in view.";
      const settling = reading?.ok === true ? trackerRef.current.tracks.length - stable.length : 0;
      const sig = `${sheetLine}|${settling}|${stable.map((t) => `${t.id}:${t.kind}:${Math.round(t.sheet[0])}:${Math.round(t.sheet[1])}`).join(",")}`;
      const now = Date.now();
      if (sig !== lastSig && now - lastFlush >= STATUS_EVERY_MS) {
        lastSig = sig;
        lastFlush = now;
        setSnap({ sheetLine, found: reading?.ok === true, stable, settling });
      }
    };

    const tick = () => {
      if (stopped) return;
      try {
        analyse();
      } catch {
        /* one unreadable frame (for example while the camera is switching) is skipped */
      }
      timer = window.setTimeout(tick, ANALYSE_EVERY_MS);
    };
    tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [camera]);

  const pickCorner = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!picking) return;
    const canvas = e.currentTarget, r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const next = [...picking, [((e.clientX - r.left) * canvas.width) / r.width, ((e.clientY - r.top) * canvas.height) / r.height] as XY];
    if (next.length === 4) {
      setManual(next);
      setPicking(null);
      trackerRef.current = emptyTracker(trackerRef.current.nextId);
    } else setPicking(next);
  };

  const capture = (cls: ColourClass) => {
    const frame = frameRef.current;
    if (!frame) {
      setCalNote({ ok: false, text: "Start the camera first." });
      return;
    }
    const c = calibrateRange(frame, calBox(frame.width, frame.height));
    if (c.ok === false) {
      setCalNote({ ok: false, text: `${className(cls)}: not read. ${c.message}` });
      return;
    }
    saveProfile({ ...profile, [cls]: c.range });
    setCalNote({ ok: true, text: `${className(cls)}: read and saved on this device.` });
  };
  const conflicts = useMemo(() => profileConflicts(profile), [profile]);
  const calibrated = (cls: ColourClass) => JSON.stringify(profile[cls]) !== JSON.stringify(DEFAULT_PROFILE[cls]);

  const centre = useMemo<LngLat | null>(() => (sheet ? [(sheet.bounds.west + sheet.bounds.east) / 2, (sheet.bounds.south + sheet.bounds.north) / 2] : null), [sheet]);
  const waiting = useMemo(() => snap.stable.filter((t) => !added.has(t.id)), [snap.stable, added]);
  const proposals = useMemo(
    () => (centre ? proposeChanges(waiting.map((t) => ({ id: t.id, kind: t.kind, lngLat: t.lngLat })), { plan: modifiers, year, areaName, areaCentre: centre, placement }) : []),
    [waiting, modifiers, year, areaName, centre, placement],
  );
  const ready = proposals.filter((p) => p.modifier);
  const addAll = () => {
    if (!ready.length) return;
    onAddChanges(ready.map((p) => p.modifier as WorldModifier));
    setAdded((prev) => new Set([...prev, ...ready.map((p) => p.tokenId)]));
    const skipped = proposals.length - ready.length;
    setAddNote(`Added ${ready.length} change${ready.length === 1 ? "" : "s"} to the plan.${skipped ? ` ${skipped} could not be added and ${skipped === 1 ? "was" : "were"} left out.` : ""} A token already added is not added twice unless it is moved.`);
  };

  const printHref = `/tabletop/print/${encodeURIComponent(areaId)}?paper=${paper}&view=${view}`;
  const tokenM = sheet ? Math.round((NOMINAL_TOKEN_MM * sheet.metresPerMm) / 10) * 10 : null;
  const isLive = camera === "live";
  const cameraProblem = camera === "none" || camera === "denied" || camera === "insecure" || camera === "error" ? CAMERA_TEXT[camera] : null;
  const statusText = isLive ? `${snap.sheetLine} ${snap.found || snap.stable.length ? tokenSummary(snap.stable) : ""}${snap.settling ? ` ${snap.settling} more settling.` : ""}`.trim() : "";
  const printLink = (text: string) => (
    <a href={printHref} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1 text-signal-300 underline decoration-signal-300/40 underline-offset-2 hover:text-signal-200 ${FOCUS}`}>
      <Printer size={11} aria-hidden /> {text} <span className="sr-only">(opens in a new tab)</span>
    </a>
  );

  return (
    <section className="v2-panel space-y-3 p-3" aria-label="Tabletop city">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[12.5px] text-white">
          <ScanEye size={14} className="text-signal-300" aria-hidden /> Tabletop city
        </h3>
        <span className="mono text-[10px] uppercase tracking-wider text-white/35">{areaName} · {year}</span>
      </div>
      <p className="text-[11.5px] leading-snug text-white/60">
        Print a map of {areaName}, lay it on a table and place coloured tokens on it. A camera looking down reads the tokens and proposes one change for each, at the matching place on the map.
      </p>
      <div className="flex items-start gap-1.5 rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[11px] leading-snug text-white/75">
        <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn-300" aria-hidden />
        <span>
          <strong className="font-semibold text-white">It proposes; a person confirms.</strong> Colours are read from the camera picture, so the result depends on the light and the camera, and a token can be missed or read as the wrong colour.
          Positions are approximate to about a token&apos;s width{tokenM ? ` (about ${tokenM} m on this sheet)` : ""}. Check the list before adding. The picture is read on this device and is not sent anywhere.
        </span>
      </div>

      {/* 1. The sheet */}
      <div className="space-y-1.5">
        <Label>1 · The printed sheet</Label>
        <div className="flex flex-wrap items-end gap-2">
          <label className="block text-[11px] text-white/55">
            Paper
            <select value={paper} onChange={(e) => chooseSheet(e.target.value as PaperId, view)} className={`${field} mt-0.5 block`}>
              {(Object.keys(PAPERS) as PaperId[]).map((p) => <option key={p} value={p}>{PAPERS[p].label} landscape</option>)}
            </select>
          </label>
          <label className="block text-[11px] text-white/55">
            Map view
            <select value={view} onChange={(e) => chooseSheet(paper, e.target.value as SheetView)} className={`${field} mt-0.5 block`}>
              {(Object.keys(SHEET_VIEWS) as SheetView[]).map((v) => <option key={v} value={v}>{SHEET_VIEWS[v]}</option>)}
            </select>
          </label>
          <span className="pb-1 text-[11.5px]">{printLink("Open the printable sheet")}</span>
        </div>
        <p className="text-[11px] leading-snug text-white/45">Choose the paper and view of the sheet that is on the table: the camera can only place tokens correctly on the sheet it expects.</p>
        <ul className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] text-white/70" aria-label="Token colours">
          {TOKEN_COLOURS.map((t) => (
            <li key={t.kind} className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 shrink-0 rounded-[2px] border border-white/30" style={{ background: t.print }} aria-hidden />
              {t.colour} = {KIND_META[t.kind].label.toLowerCase()}
            </li>
          ))}
        </ul>
        {sheetError && <p role="alert" className="text-[11.5px] leading-snug text-risk-300">{sheetError}</p>}
      </div>

      {/* 2. The camera */}
      <div className="space-y-1.5">
        <Label>2 · The camera</Label>
        <div className="flex flex-wrap items-center gap-2">
          {isLive ? (
            <button type="button" className={`v2-btn ${FOCUS}`} onClick={turnOff}><CameraOff size={13} aria-hidden /> Stop the camera</button>
          ) : (
            <button type="button" className={`v2-btn-primary ${FOCUS}`} disabled={camera === "starting" || !sheet} aria-busy={camera === "starting"} onClick={() => void startCamera()}>
              <Camera size={13} aria-hidden /> {camera === "starting" ? "Starting the camera…" : "Start the camera"}
            </button>
          )}
          {isLive && devices.length > 1 && (
            <label className="flex items-center gap-1.5 text-[11px] text-white/55">
              Camera
              <select value={deviceId || devices[0].id} onChange={(e) => { setDeviceId(e.target.value); void startCamera(e.target.value); }} className={`${field} max-w-[170px]`}>
                {devices.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </select>
            </label>
          )}
        </div>
        {cameraProblem && (
          <div role="alert" className="flex items-start gap-1.5 rounded-[4px] border border-risk-400/30 bg-risk-400/[0.06] p-2.5 text-[11.5px] leading-snug text-risk-300">
            <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
            <span>
              {cameraProblem} Tabletop city needs a camera to read tokens; without one this panel cannot propose changes. You can still {printLink("print the sheet")} and use it with a device that has a camera, or add changes from the Plan tab.
            </span>
          </div>
        )}
        {camera === "off" && <p className="text-[11px] leading-snug text-white/45">Point the camera straight down at the whole sheet, with the sheet&apos;s title along the lower edge of the picture. The browser will ask for permission to use the camera.</p>}

        <div className={`relative overflow-hidden rounded-[4px] border border-line bg-black ${isLive ? "" : "hidden"}`}>
          <video ref={videoRef} muted playsInline className="block w-full" aria-label="Camera view of the table" />
          <canvas ref={overlayRef} onClick={pickCorner} aria-hidden className={`absolute inset-0 h-full w-full ${picking ? "cursor-crosshair" : "pointer-events-none"}`} />
        </div>

        {isLive && (
          <>
            {picking && <p className="text-[11.5px] leading-snug text-warn-300">Click the centre of the sheet&apos;s {CORNER_NAMES[picking.length]} corner mark in the picture ({picking.length + 1} of 4). Top left means the corner above the sheet&apos;s title, on the left when the title reads the right way up.</p>}
            <div className="flex flex-wrap items-center gap-1.5">
              {picking ? (
                <button type="button" className={`v2-btn ${FOCUS}`} onClick={() => setPicking(null)}><Undo2 size={12} aria-hidden /> Cancel</button>
              ) : manual ? (
                <button type="button" className={`v2-btn ${FOCUS}`} onClick={() => { setManual(null); trackerRef.current = emptyTracker(trackerRef.current.nextId); }}><Undo2 size={12} aria-hidden /> Go back to finding the marks</button>
              ) : (
                <>
                  <button type="button" className={`v2-btn ${FOCUS}`} onClick={() => setPicking([])} title="Use this when the corner marks are not found">Click the four corners</button>
                  <button type="button" className={`v2-btn ${FOCUS}`} onClick={() => { setTurns((t) => (t + 1) % 4); trackerRef.current = emptyTracker(trackerRef.current.nextId); }} title="Use this when the camera looks at the sheet from another side of the table">
                    <RotateCw size={12} aria-hidden /> Turn the reading a quarter turn{turns ? ` (${turns * 90}°)` : ""}
                  </button>
                </>
              )}
              <button type="button" className={`v2-btn ${FOCUS}`} aria-expanded={calOpen} onClick={() => { setCalOpen((o) => !o); setCalNote(null); }}>Calibrate colours</button>
            </div>
            <p className="text-[11px] leading-snug text-white/45">
              The four corner marks look the same, so the reading assumes the sheet&apos;s title is along the lower edge of the picture. If the labels on the corners are wrong, turn the reading or the sheet.
              {manual ? " Corners marked by hand stay where you clicked: mark them again if the camera or the sheet moves." : " Clicking the corners needs a mouse or a touch screen."}
            </p>
          </>
        )}

        {isLive && calOpen && (
          <div className="space-y-1.5 rounded-[4px] border border-line bg-white/[0.02] p-2.5">
            <Label>Calibrate colours</Label>
            <p className="text-[11px] leading-snug text-white/60">
              The starting colour ranges are a guess that suits ordinary indoor light. For each colour, hold the token (or, for the marks, a corner of the sheet) so it fills the box in the middle of the picture, then press its button. Do it again if the light changes.
            </p>
            <ul className="space-y-1">
              {COLOUR_CLASSES.map((cls) => (
                <li key={cls} className="flex items-center justify-between gap-2 text-[11.5px] text-white/80">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-[2px] border border-white/30" style={{ background: cls === "mark" ? MARK_COLOUR.print : tokenColour(cls).print }} aria-hidden />
                    <span className="truncate">{className(cls)}</span>
                    <span className="mono shrink-0 text-[10px] text-white/40">{calibrated(cls) ? "calibrated" : "starting range"}</span>
                  </span>
                  <button type="button" className={`v2-btn !h-6 shrink-0 ${FOCUS}`} onClick={() => capture(cls)} aria-label={`Read ${className(cls)} from the box`}>Read from the box</button>
                </li>
              ))}
            </ul>
            <div role="status" className={`text-[11.5px] leading-snug ${calNote?.ok === false ? "text-risk-300" : "text-signal-300"}`}>{calNote?.text ?? ""}</div>
            {conflicts.length > 0 && (
              <p className="flex items-start gap-1.5 text-[11.5px] leading-snug text-warn-300">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
                <span>Under this light the camera sees {conflicts.map(([a, b]) => `${className(a)} and ${className(b)}`).join("; ")} as nearly the same colour, so they may be mixed up. Use more even light, or tokens of more different colours.</span>
              </p>
            )}
            <button type="button" className={`v2-btn ${FOCUS}`} onClick={() => { saveProfile(null); setCalNote({ ok: true, text: "Back to the starting colour ranges." }); }}>Use the starting ranges again</button>
          </div>
        )}
      </div>

      {/* 3. What it sees */}
      <div className="space-y-1.5">
        <Label>3 · Tokens seen</Label>
        <div role="status" aria-live="polite" className="text-[12px] leading-snug text-white/85">
          {isLive ? statusText || "Looking for the sheet…" : "The camera is off."}
        </div>
        {isLive && <p className="text-[11px] leading-snug text-white/45">A token counts once it has stayed still for about a second ({PERSIST_FRAMES} readings), so a hand passing over the sheet adds nothing.</p>}

        {snap.stable.length > 0 && (
          <ul className="space-y-1" aria-label="Proposed changes, one for each token">
            {snap.stable.map((t) => {
              const p = proposals.find((x) => x.tokenId === t.id);
              const done = added.has(t.id);
              const status = done ? null : p?.status ?? "unchecked";
              const Icon = done ? Check : status === "ok" ? Check : status === "blocked" || status === "error" ? CircleSlash : status === "warning" ? AlertTriangle : HelpCircle;
              const tone = done ? "text-white/50" : status === "ok" ? "text-signal-300" : status === "blocked" || status === "error" ? "text-risk-300" : status === "warning" ? "text-warn-300" : "text-white/55";
              return (
                <li key={t.id} className="rounded-[4px] border border-line bg-white/[0.02] px-2 py-1.5 text-[11.5px] leading-snug">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-white">{tokenColour(t.kind).colour} token: {KIND_META[t.kind].label}</span>
                    <span className="mono shrink-0 text-[10px] text-white/45">{sheet ? `square ${gridRef(sheet, t.sheet)} · ` : ""}{t.lngLat[1].toFixed(4)}, {t.lngLat[0].toFixed(4)}</span>
                  </div>
                  <div className={`mt-0.5 flex items-start gap-1 ${tone}`}>
                    <Icon size={12} className="mt-0.5 shrink-0" aria-hidden />
                    <span>{done ? "Added to the plan." : <><strong className="font-semibold">{STATUS_WORD[status!]}.</strong> {p?.line ?? ""}</>}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <button type="button" className={`v2-btn-primary w-full ${FOCUS}`} disabled={!ready.length} onClick={addAll}>
          {ready.length ? `Add these to the plan (${ready.length})` : "Add these to the plan"}
        </button>
        {!placement && snap.stable.length > 0 && <p className="text-[11px] leading-snug text-white/45">The feasibility screen is switched off, so these places have not been checked against roads, buildings or protected areas.</p>}
        <div role="status" className="text-[11.5px] leading-snug text-signal-300">{addNote}</div>
      </div>
    </section>
  );
}
