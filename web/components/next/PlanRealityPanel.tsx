"use client";

// Plan versus reality: make a link (and a QR code) that opens this plan on a phone at the site.
// The phone shows each planned change as a marker over its camera view, placed from the phone's
// position and compass, with a plain list for when camera, compass or location is not available.
// The link carries one point per change and nothing about cost, effects or outlines.

import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { MapPin, Loader2, Copy, Check, AlertTriangle, RefreshCw } from "lucide-react";
import { Label } from "@/components/v2/ui";
import type { WorldModifier } from "@/lib/compass/world/types";
import { PLAN_REALITY_MAX_CHANGES, shareChangesFrom, type PlanRealityChange } from "@/lib/next/planReality";

interface ShareResult {
  url: string;
  expiresAt: string;
  changes: PlanRealityChange[];
  /** Fingerprint of the plan this link was made from. */
  sig: string;
}

// The address a phone should use is the same one AR Scan asks for, so it is remembered under the same key.
const ORIGIN_KEY = "helios.ar.origin";
// Where the "Paid check" panel keeps the planner's own site checks in this browser (read only here).
const PAY_KEYS = "helios-pay-keys";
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

/**
 * Site photo checks this planner has ordered that are open for photos, by change id. Uses the
 * existing paid-check list; when there are none, or the list cannot be read, the link is made
 * without any.
 */
async function openChecks(): Promise<Record<string, string>> {
  try {
    const stored = JSON.parse(window.localStorage.getItem(PAY_KEYS) ?? "[]");
    const pairs = Array.isArray(stored) ? stored.filter((p) => p && typeof p.id === "string" && typeof p.key === "string") : [];
    if (pairs.length === 0) return {};
    const r = await fetch("/api/next/pay/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "list", pairs }) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !Array.isArray(j?.tasks)) return {};
    const tasks = (j.tasks as { id?: unknown; state?: unknown; createdAt?: unknown; modifier?: { id?: unknown } }[])
      .filter((t) => t.state === "open" && typeof t.id === "string" && typeof t.modifier?.id === "string")
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    // Later checks overwrite earlier ones, so the newest open check for a change wins.
    return Object.fromEntries(tasks.map((t) => [t.modifier!.id as string, t.id as string]));
  } catch {
    return {};
  }
}

export default function PlanRealityPanel({ modifiers, areaId, areaName }: { modifiers: WorldModifier[]; areaId: string; areaName: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ShareResult | null>(null);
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

  const sig = useMemo(() => JSON.stringify([areaId, modifiers.map((m) => [m.id, m.kind, m.geometry, m.metadata.builtYear, m.label])]), [areaId, modifiers]);
  const stale = !!result && result.sig !== sig;
  const tooMany = modifiers.length > PLAN_REALITY_MAX_CHANGES;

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

  async function make() {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const changes = shareChangesFrom(modifiers, await openChecks());
      const r = await fetch("/api/next/plan-reality", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ areaId, changes }) });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.url) throw new Error(j?.error ?? `The link could not be made (HTTP ${r.status}).`);
      setResult({ url: j.url, expiresAt: j.expiresAt, changes, sig });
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

  const withCheck = result ? result.changes.filter((c) => c.checkId).length : 0;

  return (
    <div className="v2-panel p-3 space-y-2.5" data-tour="plan-reality">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12.5px] text-white">
          <MapPin size={14} className="text-signal-300" aria-hidden /> Plan versus reality
        </div>
        <span className="mono text-[10px] uppercase tracking-wider text-white/35">{areaName}</span>
      </div>
      <p className="text-[11px] leading-snug text-white/50">
        Stand at the site, open a link on a phone and see where each planned change is meant to go: a labelled marker over the camera view, with its distance. It shows direction, not exact outlines, and it cannot tell whether anything has been built.{" "}
        {modifiers.length === 0 ? "The plan has no changes yet, so there is nothing to share." : tooMany ? `A link shows at most ${PLAN_REALITY_MAX_CHANGES} changes; this plan has ${modifiers.length}.` : `The link will show ${modifiers.length} change${modifiers.length === 1 ? "" : "s"}.`}
      </p>

      <button type="button" onClick={make} disabled={busy || modifiers.length === 0 || tooMany} aria-busy={busy} className="v2-btn-primary w-full" title="Make a link and a QR code that open this plan on a phone">
        {busy ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden /> : result ? <RefreshCw size={13} aria-hidden /> : <MapPin size={13} aria-hidden />}
        {busy ? "Making the link…" : result ? "Make a new link" : "Make a link"}
      </button>

      {error && (
        <div className="rounded-[4px] border border-risk-400/30 bg-risk-400/[0.06] p-2.5 text-[11px] text-risk-300 flex items-start gap-1.5" role="alert">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden /> <span>{error}</span>
        </div>
      )}

      <div role="status" className="sr-only">{busy ? "Making the link." : result && link ? `The link is ready. A QR code, the link and the list of what it shares follow.${stale ? " The plan has changed since it was made." : ""}` : ""}</div>
      {result && link && (
        <div className="space-y-2.5">
          {stale && (
            <div className="rounded-[4px] border border-warn-400/30 bg-warn-400/[0.06] p-2 text-[11px] text-warn-300 flex items-start gap-1.5">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden /> The plan changed after this link was made. The link still shows the earlier version.
            </div>
          )}
          <div className="flex gap-3">
            <div className="h-[132px] w-[132px] shrink-0 rounded-[4px] bg-white p-1">
              {qr ? <img src={qr} alt={`QR code that opens ${link}`} className="h-full w-full" /> : <div className="flex h-full w-full items-center justify-center" role="img" aria-label="The QR code is being drawn"><Loader2 size={14} className="animate-spin motion-reduce:animate-none text-black/40" aria-hidden /></div>}
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <Label>Scan with a phone at the site</Label>
              <div className="text-[11px] leading-snug text-white/55">Then tap “Start camera view”. The phone asks for its camera, location and compass; if any is refused, a plain list of the changes is shown instead.</div>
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

          <div className="rounded-[4px] border border-line p-2.5 space-y-1.5">
            <Label>What the link shares</Label>
            <ul className="space-y-1">
              {result.changes.map((c) => (
                <li key={c.id} className="flex items-baseline justify-between gap-3 text-[11px]">
                  <span className="min-w-0 truncate text-white/85">
                    {c.label}
                    {c.kind && c.kind !== c.label && <span className="text-white/45"> · {c.kind}</span>}
                  </span>
                  <span className="mono shrink-0 text-[10px] text-white/45">
                    {c.builtYear}
                    {c.checkId ? " · site check" : ""}
                  </span>
                </li>
              ))}
            </ul>
            <div className="text-[10px] leading-snug text-white/35">
              For each change: its name, kind, planned year and one point (its middle). Not shared: costs, effects and outlines. Anyone with the link can open it. The link works for 7 days.{" "}
              {withCheck > 0
                ? `${withCheck} change${withCheck === 1 ? " has" : "s have"} an open paid site check from this browser, so “Check this one” on the phone opens that check.`
                : "No change has an open paid site check from this browser, so the phone will not offer “Check this one”. Order one under Paid check, then make a new link."}
            </div>
          </div>

          <div className="text-[10px] leading-snug text-white/35">
            Phone positions are typically several metres off and a phone compass can be further off among buildings, so markers point the way and do not trace where a change starts or ends. How well they line up depends on the phone and its surroundings.
          </div>

          {(local || override) && (
            <div className="rounded-[4px] border border-line p-2.5 space-y-1.5">
              {stillLocal && (
                <div className="flex items-start gap-1.5 text-[11px] leading-snug text-warn-300">
                  <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
                  <span>This app is running on localhost, which a phone cannot reach. Put the phone on the same Wi-Fi and enter this computer's network address below (for example {lanExample}).</span>
                </div>
              )}
              <label className="block text-[10.5px] text-white/50" htmlFor="plan-reality-origin">
                Address the phone should use
              </label>
              <input id="plan-reality-origin" type="url" inputMode="url" value={override} onChange={(e) => saveOverride(e.target.value)} placeholder={lanExample} spellCheck={false} className="mono w-full h-7 rounded-[4px] border border-line bg-ink-1 px-1.5 text-[11px] text-white/85" />
              {override.trim() !== "" && !overrideOrigin && <div role="alert" className="text-[10.5px] text-risk-300">That is not a web address. Using {pageOrigin} instead.</div>}
            </div>
          )}
          {insecure && (
            <div className="flex items-start gap-1.5 text-[11px] leading-snug text-warn-300">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
              <span>This link is plain http. Phone browsers only give the camera and location to https addresses, so on this link the phone will show the plain list without distances. Use an https address for the camera view.</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
