"use client";

// Resident report form: flooding or heat, in a few words, with the phone's position and an
// optional photo. Opened from a QR code on a poster (app/report/poster) or a link. The server
// reads the words and shows back exactly what it understood and the words it relied on
// (app/api/next/reports). Nothing is sent until the person presses Send.

import { useEffect, useRef, useState } from "react";

type Kind = "flood" | "heat";
interface Reading { summary: string; waterDepthCm?: number; quotes: string[]; dropped: string[]; readBy: string }
interface Sent { id: string; status: "accepted" | "needs_review"; reading: Reading }

const MAX_SIDE = 1280;

/** Shrinks a photo in the browser to a JPEG no larger than 1280 px a side and returns base64 without the prefix. */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.8).split(",")[1];
}

function clientId(): string {
  try {
    const have = localStorage.getItem("helios-report-client");
    if (have) return have;
    const id = crypto.randomUUID();
    localStorage.setItem("helios-report-client", id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

export default function ReportPage() {
  const [kind, setKind] = useState<Kind>("flood");
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoName, setPhotoName] = useState("");
  const [pos, setPos] = useState<{ lat: number; lng: number; accuracyM: number } | null>(null);
  const [posError, setPosError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<Sent | null>(null);
  const result = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const k = new URLSearchParams(window.location.search).get("kind");
    if (k === "heat" || k === "flood") setKind(k);
  }, []);
  useEffect(() => {
    if (sent || error) result.current?.focus();
  }, [sent, error]);

  const locate = () => {
    setPosError("");
    if (!navigator.geolocation) return setPosError("This browser cannot share a position.");
    navigator.geolocation.getCurrentPosition(
      (p) => setPos({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy) }),
      (e) => setPosError(e.code === e.PERMISSION_DENIED ? "Position sharing was refused. Allow it for this page to send a report." : "The position could not be found. Try again outdoors."),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 30_000 },
    );
  };

  const send = async () => {
    if (!pos || busy) return;
    setBusy(true);
    setError("");
    setSent(null);
    try {
      const r = await fetch("/api/next/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, text: text.trim() || undefined, lat: pos.lat, lng: pos.lng, accuracyM: pos.accuracyM, capturedAt: new Date().toISOString(), photoBase64: photo ?? undefined, clientId: clientId(), lang: navigator.language?.slice(0, 2) }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok) setError(d?.error ?? `The report was not accepted (HTTP ${r.status}).`);
      else {
        setSent(d.report);
        setText("");
        setPhoto(null);
        setPhotoName("");
      }
    } catch {
      setError("No connection. The report was not sent. Try again when you are online.");
    }
    setBusy(false);
  };

  const canSend = !!pos && (text.trim().length > 0 || !!photo) && !busy;
  const btn = "min-h-[48px] rounded-lg px-4 text-[16px] font-medium";

  return (
    <main className="min-h-screen bg-[#090b10] px-4 py-6 text-white">
      <div className="mx-auto max-w-md space-y-5">
        <header>
          <h1 className="text-[24px] font-semibold leading-tight">Report flooding or heat</h1>
          <p className="mt-1 text-[15px] leading-relaxed text-white/70">Tell your city what you see. For an emergency, call the emergency number first.</p>
        </header>

        <fieldset>
          <legend className="text-[14px] text-white/70">What are you reporting?</legend>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {(["flood", "heat"] as Kind[]).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={`${btn} border ${kind === k ? "border-sky-300 bg-sky-400/20 text-white" : "border-white/20 text-white/75"}`}>
                {kind === k ? "✓ " : ""}{k === "flood" ? "Flooding" : "Heat"}
              </button>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor="words" className="text-[14px] text-white/70">What do you see? Any language.</label>
          <textarea id="words" value={text} onChange={(e) => setText(e.target.value.slice(0, 600))} rows={4} placeholder={kind === "flood" ? "Water is knee deep outside the school. The road to the bridge is closed." : "People are fainting in the queue at the bus stop. There is no shade."} className="mt-2 w-full rounded-lg border border-white/20 bg-black/40 p-3 text-[16px] text-white placeholder:text-white/35" />
          <div className="text-right text-[12px] text-white/45">{text.length} of 600</div>
        </div>

        <div>
          <label htmlFor="photo" className="text-[14px] text-white/70">Photo (optional)</label>
          <input id="photo" type="file" accept="image/*" capture="environment" className="mt-2 block w-full text-[14px] text-white/80 file:mr-3 file:min-h-[44px] file:rounded-lg file:border-0 file:bg-white/15 file:px-4 file:text-white"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                setPhoto(await shrink(f));
                setPhotoName(f.name);
              } catch {
                setError("That photo could not be read. Try another.");
              }
            }} />
          {photoName && <p className="mt-1 text-[13px] text-white/60">Attached: {photoName}. It is read once and not kept.</p>}
        </div>

        <div>
          <button type="button" onClick={locate} className={`${btn} w-full border border-white/25 text-white/90`}>{pos ? "Update my position" : "Share my position"}</button>
          <p className="mt-1 text-[13px] text-white/60" aria-live="polite">
            {pos ? `Position found, accurate to about ${pos.accuracyM} m. Others see it rounded to about 100 m.` : posError || "Your position is needed so the report can be placed on the map."}
          </p>
        </div>

        <button type="button" onClick={send} disabled={!canSend} className={`${btn} w-full bg-sky-500 text-black disabled:bg-white/15 disabled:text-white/40`}>{busy ? "Sending…" : "Send report"}</button>

        <div ref={result} tabIndex={-1} aria-live="assertive" className="outline-none">
          {error && <p role="alert" className="rounded-lg border border-rose-300/50 bg-rose-400/10 p-3 text-[15px] text-rose-100">Not sent. {error}</p>}
          {sent && (
            <div className="rounded-lg border border-emerald-300/40 bg-emerald-400/10 p-3 text-[15px] leading-relaxed">
              <p className="font-medium text-emerald-100">Sent. {sent.status === "accepted" ? "It is on the map." : "A person will check it before it is used."}</p>
              <p className="mt-2 text-white/85">What was understood: {sent.reading.summary}</p>
              {sent.reading.quotes.length > 0 && (
                <ul className="mt-2 list-disc pl-5 text-[14px] text-white/70">
                  {sent.reading.quotes.map((q) => <li key={q}>From your words: “{q}”</li>)}
                </ul>
              )}
              {sent.reading.quotes.length === 0 && <p className="mt-2 text-[14px] text-white/70">Nothing specific could be read from the words, so only the place and time were recorded.</p>}
            </div>
          )}
        </div>

        <p className="text-[12.5px] leading-relaxed text-white/45">No name or phone number is collected. Photos are read once and not stored. Reports are removed after 14 days.</p>
      </div>
    </main>
  );
}
