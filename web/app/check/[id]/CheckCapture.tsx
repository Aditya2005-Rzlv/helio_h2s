"use client";

// Checker's side of a paid site check.
// The photo is taken inside this page (camera stream → canvas), within a 120-second window the
// server starts, with the device's location read at the shutter. A picked file is allowed for
// testing, but the rules always send it to a person.

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Loader2, MapPin, Upload } from "lucide-react";
import { VERDICT_WORDS, type Verdict } from "@/lib/next/builtCheck";
import { usd, type Decision, type Gate } from "@/lib/next/pay/rules";

interface CheckerTask {
  id: string;
  state: "unfunded" | "open" | "review" | "payout" | "paid" | "voided";
  mode: "sandbox" | "simulated";
  areaName: string;
  label: string;
  expected: { items: string[]; photoTip: string };
  payCents: number;
  /** Set when half was paid at ordering: the amount and whether PayPal confirmed it. */
  firstHalf?: { cents: number; status: "pending" | "waiting" | "paid" | "failed" } | null;
  /** True when the payee was fixed at ordering, so no email is asked for here. */
  payeeFixed?: boolean;
  deadline: string;
  attemptsLeft: number;
  attempts: { n: number; gates: Gate[]; verdict: Verdict | null; reason: string | null; modelNote: string | null; decision: Decision; person: { action: "approved" | "rejected" } | null; coverageRequest?: string | null }[];
  paid: { cents: number; status: string | null } | null;
  payout: { cents: number; status: string | null; failed: boolean } | null;
}

type Gps = { lng: number; lat: number; accuracyM: number };
const GATE_TONE: Record<Gate["result"], string> = { pass: "text-signal-300", person: "text-warn-300", reject: "text-red-300" };
const GATE_WORD: Record<Gate["result"], string> = { pass: "Pass", person: "Needs a person", reject: "Rejected" };

const locate = () =>
  new Promise<Gps | null>((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lng: p.coords.longitude, lat: p.coords.latitude, accuracyM: p.coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
    );
  });

export default function CheckCapture({ id }: { id: string }) {
  const [task, setTask] = useState<CheckerTask | null>(null);
  const [missing, setMissing] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<{ nonce: string; endsAt: number } | null>(null);
  const [left, setLeft] = useState(0);
  const [camOn, setCamOn] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/next/pay/tasks/${id}`, { cache: "no-store" });
      if (res.status === 404) return setMissing(true);
      const data = await res.json().catch(() => null);
      if (res.ok && data?.task) setTask(data.task);
    } catch {}
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // While the planner is deciding, look again every few seconds.
  useEffect(() => {
    if (task?.state !== "review" && task?.state !== "payout") return;
    const h = setInterval(() => void load(), 5000);
    return () => clearInterval(h);
  }, [task?.state, load]);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamOn(false);
  }, []);
  useEffect(() => stopCamera, [stopCamera]);

  useEffect(() => {
    if (!session) return;
    const tick = () => {
      const s = Math.max(0, Math.ceil((session.endsAt - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) {
        setSession(null);
        stopCamera();
        setError("The 2-minute window ran out. Start again.");
      }
    };
    tick();
    const h = setInterval(tick, 500);
    return () => clearInterval(h);
  }, [session, stopCamera]);

  const emailOk = !!task?.payeeFixed || /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email.trim());

  const startSession = async (): Promise<{ nonce: string } | null> => {
    const res = await fetch(`/api/next/pay/tasks/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "session" }) });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.nonce) throw new Error(data?.error ?? `the server answered HTTP ${res.status}`);
    setSession({ nonce: data.nonce, endsAt: Date.now() + data.seconds * 1000 });
    return { nonce: data.nonce };
  };

  const startCamera = async () => {
    setError(null);
    setBusy("camera");
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot open the camera on this address (it needs HTTPS or localhost). Use a picked file instead; a person will review it.");
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      streamRef.current = stream;
      setCamOn(true);
      await startSession();
      // The <video> appears once camOn is true; attach on the next frame.
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      });
    } catch (e) {
      stopCamera();
      setSession(null);
      setError(e instanceof Error ? (e.name === "NotAllowedError" ? "Camera permission was refused." : e.message) : String(e));
    } finally {
      setBusy(null);
    }
  };

  const send = async (blob: Blob, source: "camera" | "file", nonce: string) => {
    const gps = await locate();
    const form = new FormData();
    form.set("image", blob, source === "camera" ? "capture.jpg" : "picked");
    form.set("nonce", nonce);
    form.set("source", source);
    form.set("gps", gps ? JSON.stringify(gps) : "");
    form.set("payeeEmail", task?.payeeFixed ? "" : email.trim());
    const res = await fetch(`/api/next/pay/tasks/${id}/photo`, { method: "POST", body: form });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.task) throw new Error(data?.error ?? `the server answered HTTP ${res.status}`);
    setTask(data.task);
  };

  const shoot = async () => {
    const v = videoRef.current;
    if (!v || !session || !v.videoWidth) return;
    setBusy("send");
    setError(null);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      canvas.getContext("2d")!.drawImage(v, 0, 0);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.9));
      if (!blob) throw new Error("The photo could not be captured.");
      const nonce = session.nonce;
      stopCamera();
      setSession(null);
      await send(blob, "camera", nonce);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setBusy("send");
    setError(null);
    try {
      const s = await startSession();
      setSession(null);
      await send(f, "file", s!.nonce);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  if (missing) return <div className="v2-panel p-5 text-center text-[13px] text-white/70">This site check does not exist or has been removed.</div>;
  if (!task) return <div className="v2-panel flex items-center justify-center gap-2 p-5 text-[13px] text-white/60"><Loader2 size={14} className="animate-spin" aria-hidden /> Loading…</div>;

  const last = task.attempts[task.attempts.length - 1];
  const canShoot = task.state === "open" && task.attemptsLeft > 0;

  return (
    <div className="space-y-3">
      <div className="v2-panel space-y-2 p-4">
        <div className="mono text-[10px] uppercase tracking-widest text-white/40">HELIOS · site check · {task.areaName}</div>
        <h1 className="text-[18px] leading-tight text-white">{task.label}</h1>
        <div className="text-[13px] text-white/70">Photograph this on site. You are paid <span className="text-white">{usd(task.payCents)}</span> when the photo passes the checks and the planner approves it.</div>
        <div className="rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[11.5px] leading-snug text-white/70">
          {task.mode === "sandbox" ? "PayPal sandbox: this is a test, and no real money moves." : "Simulated: no PayPal call is made."}
        </div>
        <div>
          <div className="text-[11px] uppercase tracking-wider text-white/40">What the photo should show</div>
          <ul className="mt-1 space-y-0.5 text-[12.5px] text-white/80">{task.expected.items.map((x, i) => <li key={i}>· {x}</li>)}</ul>
          <div className="mt-1 flex items-start gap-1 text-[11.5px] text-white/50"><MapPin size={12} className="mt-0.5 shrink-0" aria-hidden /> {task.expected.photoTip} You must be within 150 m of it.</div>
        </div>
      </div>

      {task.state === "paid" && <div className="v2-panel p-4 text-[13px] text-signal-300">Paid: PayPal confirmed {usd(task.paid?.cents ?? task.payCents)} to your account.</div>}
      {task.state === "payout" && (
        <div className="v2-panel p-4 text-[13px] text-white/80">
          {task.payout?.failed
            ? "Your photo was approved, but PayPal could not send the payment. The planner has been told and can send it again."
            : `Your photo was approved. PayPal is sending ${usd(task.payout?.cents ?? task.payCents)}${task.payout?.status ? ` (PayPal status: ${task.payout.status})` : ""}. This page updates when it arrives.`}
        </div>
      )}
      {task.state === "voided" && <div className="v2-panel p-4 text-[13px] text-white/70">This check was closed and its money released. No photo is needed.</div>}
      {task.state === "unfunded" && <div className="v2-panel p-4 text-[13px] text-white/70">This check is not funded yet, so it is not open for photos.</div>}
      {task.state === "review" && <div className="v2-panel flex items-center gap-2 p-4 text-[13px] text-white/80"><Loader2 size={14} className="animate-spin" aria-hidden /> Your photo is with the planner. This page updates when they decide.</div>}

      {canShoot && (
        <div className="v2-panel space-y-2.5 p-4">
          {task.payeeFixed ? (
            <div className="text-[12px] leading-snug text-white/70">
              {task.firstHalf?.status === "paid" ? <>First half paid: <span className="text-white">{usd(task.firstHalf.cents)}</span>. </> : task.firstHalf ? <>First half of {usd(task.firstHalf.cents)} is on its way. </> : null}
              The remaining <span className="text-white">{usd(task.payCents)}</span> goes to the same PayPal account when this photo is accepted.
            </div>
          ) : (
            <label className="block text-[12px] text-white/60">
              PayPal email to pay
              <input type="email" inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className="mt-1 w-full rounded-[4px] border border-line bg-ink-1 px-2 py-2 text-[14px] text-white outline-none focus:border-white/25" />
            </label>
          )}

          {camOn && (
            <div className="space-y-2">
              <video ref={videoRef} playsInline muted className="block w-full rounded-[4px] border border-line bg-black" />
              <div className="flex items-center justify-between">
                <span className="mono text-[12px] text-white/70">{left} s left</span>
                <button type="button" className="v2-btn-primary" disabled={!!busy} onClick={() => void shoot()}>
                  {busy === "send" ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Camera size={13} aria-hidden />} Take photo and send
                </button>
              </div>
            </div>
          )}

          {!camOn && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="v2-btn-primary" disabled={!!busy || !emailOk} onClick={() => void startCamera()}>
                {busy === "camera" || busy === "send" ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Camera size={13} aria-hidden />} {busy === "send" ? "Checking the photo…" : "Start camera (2 minutes)"}
              </button>
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label="Pick a photo file" onChange={(e) => void onFile(e.target.files?.[0])} />
              <button type="button" className="v2-btn" disabled={!!busy || !emailOk} onClick={() => fileRef.current?.click()}><Upload size={12} aria-hidden /> Pick a file (testing)</button>
            </div>
          )}
          <div className="text-[11px] leading-snug text-white/45">{task.attemptsLeft} of 3 attempts left. The page asks for your location when you send. A picked file always goes to a person for review.</div>
          {error && <div className="text-[12px] leading-snug text-red-300">{error}</div>}
        </div>
      )}

      {last && (
        <div className="v2-panel space-y-1.5 p-4">
          <div className="text-[11px] uppercase tracking-wider text-white/40">Photo {last.n}: what the checks found</div>
          <ul className="space-y-1">
            {last.gates.map((g) => (
              <li key={g.id} className="flex gap-1.5 text-[12px] leading-snug">
                <span className={`shrink-0 font-semibold ${GATE_TONE[g.result]}`}>{GATE_WORD[g.result]}</span>
                <span className="text-white/70"><span className="text-white/90">{g.label}.</span> {g.detail}</span>
              </li>
            ))}
          </ul>
          <div className="text-[12px] leading-snug text-white/70">{last.verdict ? <><span className="text-white">{VERDICT_WORDS[last.verdict]}.</span> {last.reason}</> : last.modelNote}</div>
          {last.coverageRequest && <div role="status" className="rounded-[4px] border border-sky-300/30 bg-sky-300/[0.06] p-2 text-[12px] leading-snug text-white/90"><strong className="font-semibold">Not complete.</strong> {last.coverageRequest}</div>}
          <div className={`text-[12.5px] font-semibold ${last.decision.recommendation === "reject" ? "text-red-300" : last.person?.action === "rejected" ? "text-red-300" : "text-white"}`}>
            {last.decision.recommendation === "reject" ? "Not accepted. You can try again." : last.person?.action === "rejected" ? "The planner did not accept this photo. You can try again." : last.person?.action === "approved" ? "Accepted." : "Sent to the planner."}
          </div>
          {last.decision.recommendation === "reject" && <ul className="space-y-0.5 text-[11.5px] text-white/60">{last.decision.reasons.map((r, i) => <li key={i}>· {r}</li>)}</ul>}
        </div>
      )}
    </div>
  );
}
