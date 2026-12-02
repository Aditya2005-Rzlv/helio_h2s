"use client";

// Plan versus reality, on the phone: the plan's changes drawn as labelled markers over the live
// rear-camera view, placed from the phone's position and compass heading.
//
// Camera, compass and location are each optional. Whatever is refused or missing, the list
// "Planned changes near you" stays on the page; it is also what a screen reader reads, because
// the moving markers are hidden from it. Markers show direction, not exact outlines.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, Camera, CameraOff, Compass, MapPin } from "lucide-react";
import {
  ASSUMED_HORIZONTAL_FOV_DEG, bearingToScreenX, cameraHeadingDeg, compassWord, distanceWords, facingWord, nearestFirst, smoothHeading, turnDeg,
  type NearbyChange, type PlanRealityChange, type PlanRealityShare,
} from "@/lib/next/planReality";

type CameraState = "off" | "starting" | "on" | "refused" | "unavailable";
type SensorState = "off" | "waiting" | "on" | "refused" | "unavailable";
type Position = { lng: number; lat: number; accuracyM: number | null };

/** Share of each new compass reading blended in. A chosen value that steadies the markers; not measured. */
const HEADING_WEIGHT = 0.25;
/** How often the markers are redrawn from the compass, and the smallest turn worth redrawing for. */
const REDRAW_MS = 100;
const REDRAW_MIN_TURN_DEG = 0.5;
/** How long to wait for a first compass reading before saying there is none. */
const COMPASS_WAIT_MS = 4000;
/** The spoken "nearest change" line changes no more often than this. */
const ANNOUNCE_MS = 6000;
const MAX_MARKERS = 6;
const MAX_EDGE_CHIPS = 3;

type OrientationEventLike = DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number };
type OrientationPermission = { requestPermission?: () => Promise<"granted" | "denied"> };

const isNearby = (c: PlanRealityChange | NearbyChange): c is NearbyChange => "distanceM" in c;
const checkHref = (c: PlanRealityChange) => (c.checkId ? `/check/${c.checkId}` : null);

function whereWords(c: NearbyChange, heading: number | null): string {
  const facing = heading == null ? "" : `, ${facingWord(turnDeg(heading, c.bearingDeg))}`;
  return `${distanceWords(c.distanceM)} to the ${compassWord(c.bearingDeg)}${facing}`;
}

export default function PlanRealityView({ share }: { share: PlanRealityShare }) {
  const [camera, setCamera] = useState<CameraState>("off");
  const [compass, setCompass] = useState<SensorState>("off");
  const [location, setLocation] = useState<SensorState>("off");
  const [position, setPosition] = useState<Position | null>(null);
  const [heading, setHeading] = useState<number | null>(null);
  const [compassAccuracy, setCompassAccuracy] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const watchRef = useRef<number | null>(null);
  const headingRef = useRef<number | null>(null);
  const compassOnRef = useRef(false);
  const latestRef = useRef<{ nearest: NearbyChange | null; heading: number | null }>({ nearest: null, heading: null });

  const nearby = useMemo(() => (position ? nearestFirst(share.changes, [position.lng, position.lat]) : null), [position, share.changes]);
  const selected = useMemo(() => (selectedId ? (nearby ?? share.changes).find((c) => c.id === selectedId) ?? null : null), [selectedId, nearby, share.changes]);
  latestRef.current = { nearest: nearby?.[0] ?? null, heading };

  // ---- location ------------------------------------------------------------------------------

  const startLocation = useCallback(() => {
    if (watchRef.current != null) return;
    if (typeof navigator === "undefined" || !navigator.geolocation) return setLocation("unavailable");
    setLocation("waiting");
    watchRef.current = navigator.geolocation.watchPosition(
      (p) => {
        setPosition({ lng: p.coords.longitude, lat: p.coords.latitude, accuracyM: Number.isFinite(p.coords.accuracy) ? p.coords.accuracy : null });
        setLocation("on");
      },
      (e) => {
        // A refusal is final. A timeout or a lost signal is not: the watch keeps trying.
        if (e.code === e.PERMISSION_DENIED) {
          setLocation("refused");
          if (watchRef.current != null) navigator.geolocation.clearWatch(watchRef.current);
          watchRef.current = null;
        } else setLocation((s) => (s === "on" ? s : "unavailable"));
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 },
    );
  }, []);

  // ---- compass -------------------------------------------------------------------------------

  const onOrientation = useCallback((ev: Event) => {
    const e = ev as OrientationEventLike;
    let next: number | null = null;
    if (typeof e.webkitCompassHeading === "number" && Number.isFinite(e.webkitCompassHeading)) {
      // Safari on iPhone and iPad gives a compass heading directly, with its own accuracy figure.
      next = e.webkitCompassHeading;
      const acc = e.webkitCompassAccuracy;
      setCompassAccuracy(typeof acc === "number" && acc >= 0 ? acc : null);
    } else if (e.absolute && e.alpha != null && e.beta != null && e.gamma != null) {
      next = cameraHeadingDeg(e.alpha, e.beta, e.gamma);
    }
    if (next == null) return;
    headingRef.current = smoothHeading(headingRef.current, next, HEADING_WEIGHT);
    if (!compassOnRef.current) {
      compassOnRef.current = true;
      setCompass("on");
    }
  }, []);

  const listenToCompass = useCallback(() => {
    window.addEventListener("deviceorientationabsolute", onOrientation);
    window.addEventListener("deviceorientation", onOrientation);
    setCompass("waiting");
    window.setTimeout(() => {
      if (!compassOnRef.current) setCompass("unavailable");
    }, COMPASS_WAIT_MS);
  }, [onOrientation]);

  /** Must run inside a tap: Safari only shows its motion-and-orientation question then. */
  const startCompass = useCallback(() => {
    if (compassOnRef.current || typeof window === "undefined") return;
    if (!("DeviceOrientationEvent" in window)) return setCompass("unavailable");
    const ask = (window.DeviceOrientationEvent as unknown as OrientationPermission).requestPermission;
    if (typeof ask !== "function") return listenToCompass();
    setCompass("waiting");
    ask()
      .then((answer) => (answer === "granted" ? listenToCompass() : setCompass("refused")))
      .catch(() => setCompass("refused"));
  }, [listenToCompass]);

  // Redraw from the compass a few times a second, not on every sensor event.
  useEffect(() => {
    if (compass !== "on") return;
    const h = window.setInterval(() => {
      const now = headingRef.current;
      if (now == null) return;
      setHeading((prev) => (prev != null && Math.abs(turnDeg(prev, now)) < REDRAW_MIN_TURN_DEG ? prev : now));
    }, REDRAW_MS);
    return () => window.clearInterval(h);
  }, [compass]);

  // ---- camera --------------------------------------------------------------------------------

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamera((s) => (s === "on" || s === "starting" ? "off" : s));
  }, []);

  const startCamera = useCallback(() => {
    if (streamRef.current) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return setCamera("unavailable");
    setCamera("starting");
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })
      .then((stream) => {
        streamRef.current = stream;
        setCamera("on");
      })
      .catch((e: unknown) => setCamera(e instanceof Error && (e.name === "NotAllowedError" || e.name === "SecurityError") ? "refused" : "unavailable"));
  }, []);

  // The <video> exists only while the camera is on; attach the stream once it is there.
  useEffect(() => {
    const v = videoRef.current;
    if (camera !== "on" || !v || !streamRef.current) return;
    v.srcObject = streamRef.current;
    void v.play().catch(() => {});
  }, [camera]);

  useEffect(
    () => () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (watchRef.current != null) navigator.geolocation?.clearWatch(watchRef.current);
      window.removeEventListener("deviceorientationabsolute", onOrientation);
      window.removeEventListener("deviceorientation", onOrientation);
    },
    [onOrientation],
  );

  // Each of the three is asked for on its own, in the same tap, and none waits for another.
  const startAll = () => {
    startCompass();
    startCamera();
    startLocation();
  };
  const startListOnly = () => {
    startCompass();
    startLocation();
  };

  // ---- the spoken "nearest change" line ------------------------------------------------------

  useEffect(() => {
    const say = () => {
      const { nearest, heading: h } = latestRef.current;
      if (!nearest) return;
      const text = `Nearest change: ${nearest.label}, ${whereWords(nearest, h)}.`;
      setAnnouncement((prev) => (prev === text ? prev : text));
    };
    const first = window.setTimeout(say, 1500);
    const h = window.setInterval(say, ANNOUNCE_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(h);
    };
  }, []);

  // ---- markers -------------------------------------------------------------------------------

  const placed = useMemo(() => {
    if (!nearby || heading == null) return null;
    const all = nearby.map((c) => ({ c, place: bearingToScreenX(c.bearingDeg, heading) }));
    return {
      ahead: all.filter((m) => m.place.x != null).slice(0, MAX_MARKERS),
      left: all.filter((m) => m.place.side === "left"),
      right: all.filter((m) => m.place.side === "right"),
      hiddenAhead: Math.max(0, all.filter((m) => m.place.x != null).length - MAX_MARKERS),
    };
  }, [nearby, heading]);

  const started = camera !== "off" || location !== "off" || compass !== "off";
  const cameraNote =
    camera === "refused" ? "Camera permission was refused, so there is no camera view. The list below works without it."
    : camera === "unavailable" ? "This browser cannot open the camera here (it needs an https address and a camera). The list below works without it."
    : null;
  const locationNote =
    location === "refused" ? "Location permission was refused, so distances and directions cannot be worked out. The list below still shows every planned change."
    : location === "unavailable" ? "This phone is not giving a position (it needs an https address and location turned on). The list below still shows every planned change."
    : location === "waiting" ? "Waiting for your position…"
    : null;
  const compassNote =
    compass === "refused" ? "Motion and orientation access was refused, so markers cannot be placed on the camera view. The list below gives compass directions in words."
    : compass === "unavailable" ? "This phone is not giving a compass direction, so markers cannot be placed on the camera view. The list below gives compass directions in words."
    : null;
  const overlayWaiting =
    !position ? (location === "refused" || location === "unavailable" ? "No position, so nothing can be placed. Use the list below." : "Waiting for your position…")
    : heading == null ? (compass === "refused" || compass === "unavailable" ? "No compass, so nothing can be placed. Use the list below." : "Waiting for the compass. Hold the phone upright.")
    : null;

  const list: (PlanRealityChange | NearbyChange)[] = nearby ?? share.changes;
  const date = (iso: string) => new Date(iso).toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric" });

  return (
    <main className="v2 min-h-full">
      <div className="mx-auto max-w-xl px-4 pb-10 pt-4">
        <div className="v2-label">HELIOS · plan versus reality</div>
        <h1 className="mt-1 text-[22px] font-semibold leading-tight text-white">{share.areaName}</h1>
        <p className="mt-0.5 text-[13px] leading-relaxed text-white/60">
          {share.changes.length} planned change{share.changes.length === 1 ? "" : "s"}, shown from where you are standing. Nothing here is recorded: the camera picture and your position stay on this phone.
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {camera === "on" || camera === "starting" ? (
            <button type="button" className="v2-btn !h-10 !px-3 !text-[13px]" onClick={stopCamera}>
              <CameraOff size={15} aria-hidden /> Stop the camera
            </button>
          ) : (
            <button type="button" className="v2-btn-primary !h-10 !px-4 !text-[14px]" onClick={startAll}>
              <Camera size={16} aria-hidden /> Start camera view
            </button>
          )}
          {location === "off" && (
            <button type="button" className="v2-btn !h-10 !px-3 !text-[13px]" onClick={startListOnly}>
              <MapPin size={15} aria-hidden /> List only, no camera
            </button>
          )}
        </div>
        {!started && (
          <p className="mt-2 text-[12px] leading-relaxed text-white/50">
            Your phone will ask for the camera, your location and, on iPhone, motion and orientation. You can refuse any of them: the list below always works, with less detail.
          </p>
        )}

        {(cameraNote || locationNote || compassNote) && (
          <div role="status" className="mt-3 space-y-1.5 rounded-[6px] border border-warn-400/30 bg-warn-400/[0.06] p-3 text-[12.5px] leading-relaxed text-warn-300">
            {[cameraNote, locationNote, compassNote].filter(Boolean).map((t) => (
              <div key={t} className="flex items-start gap-2">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden /> <span>{t}</span>
              </div>
            ))}
          </div>
        )}

        {/* Spoken at most once every few seconds; never shown. */}
        <div role="status" aria-live="polite" className="sr-only">{announcement}</div>

        {camera === "on" && (
          <>
            {/* The markers move with the phone, so they are hidden from screen readers; the list below carries the same changes. */}
            <div className="relative mt-3 h-[56vh] min-h-[300px] overflow-hidden rounded-[8px] border border-line bg-black" aria-hidden>
              <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 h-full w-full object-cover" />
              {overlayWaiting && (
                <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 px-6 text-center text-[13px] leading-relaxed text-white">
                  <span className="rounded-[4px] bg-black/70 px-2 py-1">{overlayWaiting}</span>
                </div>
              )}
              {placed?.ahead.map(({ c, place }, i) => (
                <button
                  key={c.id}
                  type="button"
                  tabIndex={-1}
                  onClick={() => setSelectedId(c.id)}
                  className={`absolute max-w-[62%] -translate-x-1/2 rounded-[6px] border px-2 py-1 text-left shadow-lg ${c.id === selectedId ? "border-signal-300 bg-black/85" : "border-white/30 bg-black/70"}`}
                  style={{ left: `${(place.x ?? 0.5) * 100}%`, top: `${8 + i * 13}%` }}
                >
                  <span className="block truncate text-[13px] font-semibold leading-tight text-white">{c.label}</span>
                  <span className="block truncate text-[11px] leading-tight text-white/75">
                    {c.kind && c.kind !== c.label ? `${c.kind} · ` : ""}planned {c.builtYear}
                  </span>
                  <span className="mono block text-[11px] leading-tight text-signal-300">{distanceWords(c.distanceM)}</span>
                </button>
              ))}
              {placed && placed.hiddenAhead > 0 && (
                <div className="absolute left-1/2 top-[88%] -translate-x-1/2 rounded-[4px] bg-black/70 px-2 py-0.5 text-[11px] text-white/80">
                  and {placed.hiddenAhead} more ahead, further away
                </div>
              )}
              {placed &&
                (["left", "right"] as const).map((side) => {
                  const items = placed[side];
                  if (items.length === 0) return null;
                  return (
                    <div key={side} className={`absolute bottom-2 flex max-w-[47%] flex-col gap-1 ${side === "left" ? "left-2 items-start" : "right-2 items-end"}`}>
                      {items.slice(0, MAX_EDGE_CHIPS).map(({ c }) => (
                        <button
                          key={c.id}
                          type="button"
                          tabIndex={-1}
                          onClick={() => setSelectedId(c.id)}
                          className={`flex max-w-full items-center gap-1 rounded-[4px] border px-1.5 py-1 text-[11.5px] leading-tight text-white ${c.id === selectedId ? "border-signal-300 bg-black/85" : "border-white/25 bg-black/70"}`}
                        >
                          {side === "left" && <ArrowLeft size={13} className="shrink-0 text-signal-300" />}
                          <span className="truncate">{c.label}</span>
                          <span className="mono shrink-0 text-white/70">{Math.round(c.distanceM / 5) * 5} m</span>
                          {side === "right" && <ArrowRight size={13} className="shrink-0 text-signal-300" />}
                        </button>
                      ))}
                      {items.length > MAX_EDGE_CHIPS && <span className="rounded-[4px] bg-black/70 px-1.5 py-0.5 text-[10.5px] text-white/70">+{items.length - MAX_EDGE_CHIPS} more</span>}
                    </div>
                  );
                })}
            </div>
            <p className="mt-1.5 text-[11.5px] leading-snug text-white/45">Tap a marker for its details. Turn towards an arrow to bring that change into view.</p>
          </>
        )}

        {selected && (
          <div className="v2-panel mt-3 p-3.5">
            <div className="v2-label">Selected change</div>
            <div className="mt-1 text-[15px] font-semibold leading-tight text-white">{selected.label}</div>
            <div className="mt-0.5 text-[12.5px] text-white/60">
              {selected.kind && selected.kind !== selected.label ? `${selected.kind} · ` : ""}planned for {selected.builtYear}
              {isNearby(selected) ? ` · ${whereWords(selected, heading)}` : ""}
            </div>
            <CheckLink change={selected} />
          </div>
        )}

        <div className="mt-3 flex items-start gap-2 rounded-[6px] border border-line p-3 text-[12px] leading-relaxed text-white/60">
          <Compass size={14} className="mt-0.5 shrink-0 text-white/40" aria-hidden />
          <div className="space-y-1">
            <p>
              Markers show direction, not exact outlines. Phone positions are typically several metres off, and a phone compass can be further off near buildings, vehicles and steel. Each change is marked at one point (its middle), not at its edges.
            </p>
            {position?.accuracyM != null && (
              <p>
                Your phone reports its position to within about <span className="mono text-white/85">{Math.round(position.accuracyM)} m</span> right now (the phone's own figure).
              </p>
            )}
            {compassAccuracy != null && (
              <p>
                It reports its compass to within about <span className="mono text-white/85">{Math.round(compassAccuracy)}°</span> (the phone's own figure).
              </p>
            )}
            <p>
              Where a marker sits across the picture assumes the camera sees about {ASSUMED_HORIZONTAL_FOV_DEG}° from side to side with the phone upright. That is an assumed value, not read from this phone. Height in the picture means nothing: markers are stacked nearest first.
            </p>
          </div>
        </div>

        <section className="v2-panel mt-3 p-3.5" aria-labelledby="reality-list">
          <h2 id="reality-list" className="v2-label">Planned changes near you</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-white/50">
            {nearby ? "Nearest first. Distances are straight-line, to the middle of each change." : "In the order of the plan. Start the camera view or the list to see how far away each one is."}
          </p>
          <ol className="mt-2 space-y-2.5">
            {list.map((c) => (
              <li key={c.id} className="border-t border-line pt-2.5 first:border-t-0 first:pt-0">
                <div className="text-[14px] leading-tight text-white/90">{c.label}</div>
                <div className="mt-0.5 text-[12.5px] leading-snug text-white/60">
                  {c.kind && c.kind !== c.label ? `${c.kind} · ` : ""}planned for {c.builtYear}
                </div>
                {isNearby(c) && <div className="mt-0.5 text-[12.5px] leading-snug text-signal-300">{whereWords(c, heading)}</div>}
                <CheckLink change={c} />
              </li>
            ))}
          </ol>
        </section>

        <div className="mono mt-4 text-[10.5px] text-white/30">
          Made {date(share.createdAt)} · link expires {date(share.expiresAt)}
        </div>
      </div>
    </main>
  );
}

/** The hand-off to the site photo check, when the planner has ordered one for this change. */
function CheckLink({ change }: { change: PlanRealityChange }) {
  const href = checkHref(change);
  if (!href) return <div className="mt-1 text-[11.5px] leading-snug text-white/40">No site photo check has been ordered for this change.</div>;
  return (
    <a href={href} className="v2-btn mt-1.5 !h-9 !text-[13px]" aria-label={`Check this one: photograph ${change.label} for the site check`}>
      <Camera size={14} aria-hidden /> Check this one
    </a>
  );
}
