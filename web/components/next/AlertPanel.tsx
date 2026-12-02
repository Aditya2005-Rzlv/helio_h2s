"use client";

// Alerts over Telegram: the officer's side.
// When a trigger fires (or the officer decides to warn anyway) HELIOS drafts a short alert from its
// own figures. The officer reads it, may edit the words, has it translated, approves it, and only
// then sends it to the people who subscribed to that area, as text and as a voice note in each
// person's language. Subscribers can answer with a field report, which appears at the bottom.
//
// An alert is a model-based early warning from the office named in it. It is not an official
// government warning and the text always says so.
//
// Without a Telegram bot the panel says "not connected": drafting, translating, approving and
// listening all work, and the send step is switched off.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { AlertTriangle, Check, Copy, Loader2, RefreshCw, Send } from "lucide-react";
import { LANGS, langOf, type LangCode } from "@/lib/next/lang";
import { ALERT_LIMITS, ALERT_ROLES, ALERT_ROLE_LABEL, alertTextProblems, composeAlert, wordCount, type AlertIssuer, type AlertRole, type AlertTrigger } from "@/lib/next/alerts/draft";
import type { AlertView, AudienceView, ReportView } from "@/lib/next/alerts/store";
import SpeakButton from "./SpeakButton";

export interface AlertPanelProps {
  /** The district or area alerts are for. `id` is indiaAreaId(lgd) or SG_AREA_ID from lib/next/alerts/draft. */
  area: { id: string; name: string };
  /** What an alert can be drafted about, newest first: each carries the rule's outcome and its fact list. */
  triggers: AlertTrigger[];
  defaultRole?: AlertRole;
  className?: string;
}

interface Connection {
  connected: boolean;
  botUsername: string | null;
  error: string | null;
  inbound: "webhook" | "polling";
  voiceConverter: boolean;
  keyRequired: boolean;
}
type Session = { id: string; ownerKey: string };
interface InviteState { code: string; link: string | null; note: string | null; role: AlertRole; expiresAt: string }

const INPUT = "block w-full min-w-0 rounded-[4px] border border-line bg-ink-1 px-2 py-1.5 text-[12px] text-white outline-none focus-visible:ring-1 focus-visible:ring-signal-300 focus:border-white/30";
const SECTION = "space-y-2 rounded-[4px] border border-line bg-white/[0.02] p-2.5";
const ADMIN_HEADER = "x-helios-alerts-key";

const sessionKey = (areaId: string) => `helios-alerts:${areaId}`;
const readSession = (areaId: string): Session | null => {
  try {
    const v = JSON.parse(localStorage.getItem(sessionKey(areaId)) ?? "null");
    return v && typeof v.id === "string" && typeof v.ownerKey === "string" ? { id: v.id, ownerKey: v.ownerKey } : null;
  } catch {
    return null;
  }
};
const writeSession = (areaId: string, s: Session | null) => {
  try {
    if (s) localStorage.setItem(sessionKey(areaId), JSON.stringify(s));
    else localStorage.removeItem(sessionKey(areaId));
  } catch {}
};
const readAdminKey = () => {
  try {
    return sessionStorage.getItem("helios-alerts-key") ?? "";
  } catch {
    return "";
  }
};

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

function BasisTag({ kind }: { kind: "measured" | "modelled" | "assumed" }) {
  const tone = kind === "modelled" ? "text-sky-300 border-sky-400/30" : kind === "assumed" ? "text-warn-300 border-warn-400/30" : "text-signal-300 border-signal-300/30";
  return <span className={`mono inline-flex shrink-0 items-center rounded-[3px] border px-1 py-[1px] text-[8.5px] uppercase tracking-wider ${tone}`}>{kind}</span>;
}

function ConfirmSend({ count, area, role, onCancel, onConfirm }: { count: number; area: string; role: AlertRole; onCancel: () => void; onConfirm: () => void }) {
  const titleId = useId(), textId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={textId} className="v2-panel w-full max-w-sm space-y-3 p-4">
        <div id={titleId} className="text-[13.5px] font-semibold text-white">Send this alert to {count} {count === 1 ? "subscriber" : "subscribers"}?</div>
        <div id={textId} className="text-[12px] leading-snug text-white/70">
          {count} {count === 1 ? "person" : "people"} subscribed to {area} ({ALERT_ROLE_LABEL[role].toLowerCase()}) will get the approved text and a voice note on Telegram, each in their own language. A message that has been sent cannot be taken back.
        </div>
        <div className="flex justify-end gap-2">
          <button ref={cancelRef} type="button" className="v2-btn" onClick={onCancel}>Do not send</button>
          <button type="button" className="v2-btn-primary" onClick={onConfirm}><Send size={13} aria-hidden /> Send to {count}</button>
        </div>
      </div>
    </div>
  );
}

export default function AlertPanel({ area, triggers, defaultRole = "resident", className = "" }: AlertPanelProps) {
  const uid = useId();
  const [conn, setConn] = useState<Connection | null>(null);
  const [audience, setAudience] = useState<AudienceView | null>(null);
  const [reports, setReports] = useState<ReportView[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [alert, setAlert] = useState<AlertView | null>(null);
  const [role, setRole] = useState<AlertRole>(defaultRole);
  const [triggerId, setTriggerId] = useState<string>("");
  const [issuer, setIssuer] = useState<AlertIssuer>({ name: "", office: "", contact: "" });
  const [body, setBody] = useState("");
  const [excluded, setExcluded] = useState<LangCode[]>([]);
  const [agreed, setAgreed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adminKey, setAdminKey] = useState("");
  const [needKey, setNeedKey] = useState(false);
  const [invite, setInvite] = useState<InviteState | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const api = useCallback(async (path: string, method: "GET" | "POST" | "PATCH", payload?: unknown) => {
    const res = await fetch(`/api/next/alerts${path}`, {
      method,
      cache: "no-store",
      headers: { ...(payload !== undefined ? { "Content-Type": "application/json" } : {}), ...(adminKey ? { [ADMIN_HEADER]: adminKey } : {}) },
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (res.status === 401) setNeedKey(true);
    if (!res.ok) throw Object.assign(new Error(data?.error ?? `The server answered HTTP ${res.status}.`), { status: res.status });
    return data;
  }, [adminKey]);

  // The chosen trigger: the one picked, else the newest that fired, else the newest.
  const trigger = useMemo(() => triggers.find((t) => t.id === triggerId) ?? triggers.find((t) => t.fired) ?? triggers[0] ?? null, [triggers, triggerId]);

  useEffect(() => {
    setAdminKey(readAdminKey());
  }, []);

  // Another area: pick up that area's alert, if this browser drafted one.
  useEffect(() => {
    setSession(readSession(area.id));
    setAlert(null);
    setInvite(null);
    setError(null);
    setNotice(null);
    setAgreed(false);
    setExcluded([]);
  }, [area.id]);

  const adopt = useCallback((a: AlertView, keepText = false) => {
    setAlert(a);
    if (!keepText) {
      setBody(a.body);
      setIssuer(a.issuer);
    }
    if (a.state !== "draft") setExcluded(a.excluded);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const d = await api(`?area=${encodeURIComponent(area.id)}&role=${alert?.role ?? role}`, "GET");
      setConn(d.connection);
      setAudience(d.audience);
      setReports(Array.isArray(d.reports) ? d.reports : []);
      setNeedKey(false);
    } catch {
      // Keep what is on screen: a failed refresh is retried on the next tick, and a 401 shows the key field.
    }
  }, [api, area.id, role, alert?.role]);

  // Status, subscribers and field reports: now, and every 15 seconds while the tab can be seen.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== "hidden") void refresh();
    };
    tick();
    const timer = setInterval(tick, 15_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const sessionId = session?.id ?? null;
  useEffect(() => {
    if (!sessionId) return;
    let on = true;
    api(`/${sessionId}`, "GET")
      .then((d) => on && d?.alert && adopt(d.alert))
      .catch((e: any) => {
        if (on && e?.status === 404) {
          writeSession(area.id, null);
          setSession(null);
        }
      });
    return () => {
      on = false;
    };
  }, [sessionId, api, adopt, area.id]);

  useEffect(() => {
    if (!invite?.link) return setQr(null);
    let on = true;
    QRCode.toDataURL(invite.link, { errorCorrectionLevel: "M", margin: 2, width: 300 }).then((d) => on && setQr(d)).catch(() => {});
    return () => {
      on = false;
    };
  }, [invite?.link]);

  async function run(name: string, fn: () => Promise<void>) {
    setBusy(name);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The request failed.");
    } finally {
      setBusy("");
    }
  }

  const isDraft = alert?.state === "draft";
  const dirty = !!alert && isDraft && (body !== alert.body || issuer.name !== alert.issuer.name || issuer.office !== alert.issuer.office || issuer.contact !== alert.issuer.contact);
  // The same check the server runs, re-run on every keystroke against the alert's own fact list.
  const problems = useMemo(() => (alert && isDraft ? alertTextProblems(body, alert.facts, issuer) : []), [alert, isDraft, body, issuer]);
  const english = alert ? (isDraft ? composeAlert(body, issuer) : alert.english) : "";
  const words = wordCount(english);
  const issuerMissing = [!issuer.name.trim() && "your name", !issuer.office.trim() && "your office", !issuer.contact.trim() && "who to contact"].filter(Boolean) as string[];
  const langRows = useMemo(() => LANGS.filter((l) => l.code !== "en").map((l) => ({ lang: l, t: alert?.texts[l.code] ?? null })), [alert]);
  const prepared = langRows.some((r) => r.t);
  const failing = langRows.filter((r) => r.t && r.t.text && !r.t.ok).map((r) => r.lang.code);
  const failingKept = failing.filter((l) => !excluded.includes(l));
  const canApprove = !!alert && isDraft && !dirty && problems.length === 0 && issuerMissing.length === 0 && failingKept.length === 0 && agreed && !busy;
  const recipients = audience?.recipients ?? 0;
  const connected = !!conn?.connected;

  const draft = (manual: boolean) =>
    run("draft", async () => {
      if (!trigger) return;
      const d = await api("", "POST", { source: trigger.source, role, manual, issuer });
      const next = { id: d.alert.id, ownerKey: d.ownerKey };
      writeSession(area.id, next);
      setSession(next);
      setAgreed(false);
      setExcluded([]);
      adopt(d.alert);
    });
  const save = (prepare: boolean) =>
    run(prepare ? "prepare" : "save", async () => {
      if (!alert || !session) return;
      const d = await api(`/${alert.id}`, "PATCH", { ownerKey: session.ownerKey, body, issuer, prepare });
      adopt(d.alert);
      setAudience(d.audience);
      setAgreed(false);
      if (prepare) {
        const bad = LANGS.filter((l) => l.code !== "en" && d.alert.texts[l.code] && !d.alert.texts[l.code].ok);
        setExcluded(bad.filter((l) => !d.alert.texts[l.code].text).map((l) => l.code));
        setNotice(bad.length ? `Prepared. ${bad.length} ${bad.length === 1 ? "language needs" : "languages need"} attention below.` : "Prepared. Every translation passed the number check.");
      }
    });
  const approve = () =>
    run("approve", async () => {
      if (!alert || !session) return;
      const d = await api(`/${alert.id}/approve`, "POST", { ownerKey: session.ownerKey, officerName: issuer.name, confirm: true, excludeLangs: excluded });
      adopt(d.alert);
      setAudience(d.audience);
      setNotice("Approved. Nothing has been sent yet.");
    });
  const send = () =>
    run("send", async () => {
      setConfirming(false);
      if (!alert || !session) return;
      const d = await api(`/${alert.id}/send`, "POST", { ownerKey: session.ownerKey, confirm: true, expectCount: recipients });
      adopt(d.alert);
      setNotice(`Sent to ${d.counts.textSent} of ${d.counts.subscribers} subscribers.`);
      void refresh();
    });
  const cancel = () =>
    run("cancel", async () => {
      if (!alert || !session) return;
      const d = await api(`/${alert.id}/cancel`, "POST", { ownerKey: session.ownerKey });
      adopt(d.alert);
    });
  const startOver = () => {
    writeSession(area.id, null);
    setSession(null);
    setAlert(null);
    setAgreed(false);
    setExcluded([]);
    setNotice(null);
    setError(null);
  };
  const makeInvite = () =>
    run("invite", async () => {
      const d = await api("/invite", "POST", { areaId: area.id, areaName: area.name, role });
      setInvite({ code: d.invite.code, link: d.link, note: d.note, role: d.invite.role, expiresAt: d.invite.expiresAt });
    });
  const poll = () =>
    run("poll", async () => {
      const d = await api("/poll", "POST", {});
      setNotice(d.updates ? `${d.updates} new ${d.updates === 1 ? "message" : "messages"} handled.` : "No new messages.");
      await refresh();
    });

  const field = (key: keyof AlertIssuer, label: string, placeholder: string, max: number) => (
    <label className="block text-[11px] text-white/60">
      {label}
      <input className={`${INPUT} mt-0.5`} value={issuer[key]} maxLength={max} placeholder={placeholder} disabled={!!alert && !isDraft} onChange={(e) => setIssuer((v) => ({ ...v, [key]: e.target.value }))} />
    </label>
  );

  return (
    <div className={`v2-panel space-y-3 p-3 text-[12px] text-white/80 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[12.5px] text-white"><Send size={14} className="text-signal-300" aria-hidden /> Alerts over Telegram: {area.name}</div>
          <div className="mt-0.5 text-[11.5px] leading-snug text-white/60">
            Draft a short warning from the figures on this screen, approve it, then send it to people who subscribed, as text and a voice note in their language. A model-based early warning from your office, not an official government warning.
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5" aria-live="polite">
          <span className={`mono rounded-[3px] border px-1.5 py-[2px] text-[10px] uppercase tracking-wider ${connected ? "border-signal-300/40 text-signal-300" : "border-warn-400/40 text-warn-300"}`}>
            {conn === null ? "checking…" : connected ? `connected${conn.botUsername ? ` as @${conn.botUsername}` : ""}` : "not connected"}
          </span>
          <button type="button" className="v2-btn" onClick={() => void refresh()} aria-label="Refresh status, subscribers and field reports"><RefreshCw size={12} aria-hidden /></button>
        </div>
      </div>

      {needKey && (
        <div className={SECTION}>
          <label className="block text-[11.5px] text-white/70">
            This server asks for the alerts access key.
            <input type="password" autoComplete="off" className={`${INPUT} mt-1`} value={adminKey} onChange={(e) => { setAdminKey(e.target.value); try { sessionStorage.setItem("helios-alerts-key", e.target.value); } catch {} }} />
          </label>
        </div>
      )}

      {conn && !connected && (
        <div className="rounded-[4px] border border-warn-400/30 bg-warn-400/[0.05] p-2.5 text-[11.5px] leading-snug text-warn-300" role="note">
          <div className="font-semibold">Not connected to Telegram: nothing can be sent from here yet.</div>
          <div className="mt-1 text-white/70">
            You can still draft, translate, listen to and approve an alert, and see exactly what would go out. To connect: in Telegram, open a chat with @BotFather and create a bot; put the token it gives you in the file web/.env.local as TELEGRAM_BOT_TOKEN; restart the app; then run <span className="mono">npx tsx scripts/alerts-poll.ts</span> in web so the bot can answer people who subscribe.
          </div>
        </div>
      )}
      {conn?.error && <div role="alert" className="text-[11px] leading-snug text-red-300">A token is set, but Telegram did not confirm the bot: {conn.error}</div>}
      {conn && !conn.voiceConverter && (
        <div className="text-[11px] leading-snug text-white/50">This server has no ffmpeg, so alerts would go out as text without a voice note. Telegram needs voice notes as OGG/Opus and the speech here is WAV.</div>
      )}

      {/* ───────── Draft ───────── */}
      {!alert && (
        <div className={SECTION}>
          <div className="text-[12px] font-semibold text-white">Draft an alert</div>
          {triggers.length === 0 || !trigger ? (
            <div className="text-[11.5px] leading-snug text-white/55">There is nothing to draft from yet. Set a rule (or an import cut) above; its outcome appears here.</div>
          ) : (
            <>
              <label className="block text-[11px] text-white/60" htmlFor={`${uid}-trigger`}>About</label>
              <select id={`${uid}-trigger`} className={INPUT} value={trigger.id} onChange={(e) => setTriggerId(e.target.value)}>
                {triggers.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
              <div className={`text-[11.5px] leading-snug ${trigger.fired ? "text-signal-300" : "text-white/55"}`}>
                {trigger.fired
                  ? "The rule fired here. HELIOS can draft the alert for you to review."
                  : "The rule did not fire here. You can still draft an alert by hand; its text will say that it is sent at the officer's discretion."}
              </div>
              <details className="text-[11px] leading-snug text-white/55">
                <summary className="cursor-pointer text-white/70">The {trigger.facts.length} figures the alert may use</summary>
                <ul className="mt-1 space-y-0.5">
                  {trigger.facts.map((f) => <li key={f.id} className="flex flex-wrap items-center gap-1.5"><span>{f.label}:</span><span className="mono text-white/85">{f.value} {f.unit}</span><BasisTag kind={f.basis} /></li>)}
                </ul>
              </details>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="block text-[11px] text-white/60">
                  Who it is for
                  <select className={`${INPUT} mt-0.5`} value={role} onChange={(e) => setRole(e.target.value as AlertRole)}>
                    {ALERT_ROLES.map((r) => <option key={r} value={r}>{ALERT_ROLE_LABEL[r]}</option>)}
                  </select>
                </label>
                {field("name", "Your name (shown in the alert)", "Name of the issuing officer", ALERT_LIMITS.name)}
                {field("office", "Your office (shown in the alert)", "Office that issues the alert", ALERT_LIMITS.office)}
                {field("contact", "Who people should contact", "Office desk or phone line", ALERT_LIMITS.contact)}
              </div>
              <div className="text-[10.5px] leading-snug text-white/45">HELIOS has no accounts: the name and office are recorded and shown as you type them, and are not verified.</div>
              <div className="flex flex-wrap gap-1.5">
                {trigger.fired && <button type="button" className="v2-btn-primary" disabled={!!busy} onClick={() => void draft(false)}>{busy === "draft" ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Draft alert from this trigger</button>}
                <button type="button" className={trigger.fired ? "v2-btn" : "v2-btn-primary"} disabled={!!busy} onClick={() => void draft(true)}>{!trigger.fired && busy === "draft" ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Draft an alert by hand</button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ───────── Review ───────── */}
      {alert && (
        <>
          <div className={SECTION}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[12px] font-semibold text-white">1. The text <span className="font-normal text-white/50">for {ALERT_ROLE_LABEL[alert.role].toLowerCase()}</span></div>
              <span className="mono rounded-[3px] border border-line px-1.5 py-[1px] text-[10px] text-white/70" aria-live="polite">{alert.stateWords}</span>
            </div>
            {alert.manual && <div className="text-[11px] leading-snug text-warn-300">Drafted by hand: the rule had not fired. The text says so.</div>}
            {isDraft ? (
              <>
                <label className="block text-[11px] text-white/60" htmlFor={`${uid}-body`}>Alert text in English. You may change the words; every number must come from the figures below.</label>
                <textarea id={`${uid}-body`} className={`${INPUT} min-h-[112px] leading-snug`} value={body} maxLength={ALERT_LIMITS.bodyChars + 200} aria-invalid={problems.length > 0} aria-describedby={`${uid}-problems`} onChange={(e) => setBody(e.target.value)} />
                <div className="grid gap-2 sm:grid-cols-3">
                  {field("name", "Your name", "Name of the issuing officer", ALERT_LIMITS.name)}
                  {field("office", "Your office", "Office that issues the alert", ALERT_LIMITS.office)}
                  {field("contact", "Who to contact", "Office desk or phone line", ALERT_LIMITS.contact)}
                </div>
              </>
            ) : null}
            <div className="rounded-[4px] border border-line bg-ink-1/60 p-2">
              <div className="text-[10.5px] text-white/45">Exactly what goes out in English</div>
              <div className="mt-0.5 whitespace-pre-wrap text-[12.5px] leading-snug text-white">{english}</div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[10.5px] text-white/45">
                <span className={words > ALERT_LIMITS.words ? "text-warn-300" : ""}>{words} words{words > ALERT_LIMITS.words ? ` (aim for ${ALERT_LIMITS.words} or fewer)` : ""}</span>
                <SpeakButton text={english} lang="en" label="Play" />
              </div>
            </div>
            <div id={`${uid}-problems`} aria-live="polite">
              {isDraft && problems.length > 0 && (
                <div role="alert" className="flex items-start gap-1.5 rounded-[4px] border border-red-400/40 bg-red-400/[0.07] px-2 py-1.5 text-[11.5px] leading-snug text-red-200">
                  <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
                  <div>
                    <div className="font-semibold">This text cannot be approved yet.</div>
                    <ul className="list-disc pl-4">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
                  </div>
                </div>
              )}
              {isDraft && problems.length === 0 && <div className="flex items-center gap-1 text-[11px] text-signal-300"><Check size={12} aria-hidden /> Every number in the text is in the fact list.</div>}
              {isDraft && issuerMissing.length > 0 && <div className="text-[11px] leading-snug text-warn-300">Still needed before approval: {issuerMissing.join(", ")}.</div>}
            </div>
            <details className="text-[11px] leading-snug text-white/55">
              <summary className="cursor-pointer text-white/70">The {alert.facts.length} figures this alert may use</summary>
              <ul className="mt-1 space-y-0.5">
                {alert.facts.map((f) => <li key={f.id} className="flex flex-wrap items-center gap-1.5"><span>{f.label}:</span><span className="mono text-white/85">{f.value} {f.unit}</span><BasisTag kind={f.basis} /></li>)}
              </ul>
            </details>
            {isDraft && (
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className="v2-btn" disabled={!!busy || !dirty} onClick={() => void save(false)}>{busy === "save" ? <Loader2 size={12} className="animate-spin" aria-hidden /> : null} Save text</button>
                <button type="button" className="v2-btn" disabled={!!busy || body === alert.codeBody} onClick={() => setBody(alert.codeBody)}>Back to the text HELIOS wrote</button>
                <button type="button" className="v2-btn" disabled={!!busy || problems.length > 0 || issuerMissing.length > 0} onClick={() => void save(true)}>
                  {busy === "prepare" ? <Loader2 size={12} className="animate-spin" aria-hidden /> : null} {prepared && !dirty ? "Translate again" : "Save and translate into 6 languages"}
                </button>
              </div>
            )}
            {isDraft && dirty && <div className="text-[11px] leading-snug text-white/50">You have unsaved changes. Saving clears the translations, because they were made from the earlier text.</div>}
          </div>

          <div className={SECTION}>
            <div className="text-[12px] font-semibold text-white">2. Each language, as it would be sent</div>
            {!prepared && <div className="text-[11.5px] leading-snug text-white/55">Not translated yet. Until it is, subscribers in other languages would get the English text with a note saying why.</div>}
            <ul className="space-y-1.5">
              {langRows.filter((r) => r.t).map(({ lang, t }) => {
                const out = excluded.includes(lang.code);
                const count = audience?.byLang[lang.code] ?? 0;
                return (
                  <li key={lang.code} className="rounded-[4px] border border-line bg-ink-1/60 p-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11.5px] text-white/85">{lang.name} <span className="text-white/45">({lang.native})</span> <span className="mono text-[10.5px] text-white/45">{count} {count === 1 ? "subscriber" : "subscribers"}</span></span>
                      {t!.text && t!.ok && !out && <span className="mono inline-flex items-center gap-1 rounded-[3px] border border-signal-300/30 px-1 py-[1px] text-[9px] uppercase tracking-wider text-signal-300"><Check size={10} aria-hidden /> numbers match</span>}
                      {(!t!.text || !t!.ok || out) && <span className="mono rounded-[3px] border border-warn-400/40 px-1 py-[1px] text-[9px] uppercase tracking-wider text-warn-300">{out || !t!.text ? "English will be sent instead" : "numbers do not match"}</span>}
                    </div>
                    {t!.text ? (
                      <>
                        <div lang={lang.bcp47} className={`mt-1 whitespace-pre-wrap text-[12.5px] leading-snug ${out ? "text-white/40 line-through" : "text-white"}`}>{t!.text}</div>
                        {!out && t!.ok && <div className="mt-1"><SpeakButton text={t!.text} lang={lang.code} label="Play" /></div>}
                      </>
                    ) : (
                      <div className="mt-1 text-[11px] leading-snug text-white/55">No translation: {t!.note ?? "it could not be made"}.</div>
                    )}
                    {t!.text && !t!.ok && (
                      <div role="alert" className="mt-1 text-[11px] leading-snug text-warn-300">
                        {t!.missing.length > 0 && <div className="mono text-[10.5px]">Missing from the translation: {t!.missing.join(", ")}</div>}
                        {t!.extra.length > 0 && <div className="mono text-[10.5px]">Not in the English: {t!.extra.join(", ")}</div>}
                        {isDraft && (
                          <label className="mt-1 flex items-start gap-1.5 text-white/75">
                            <input type="checkbox" className="mt-0.5 accent-teal-300" checked={out} onChange={(e) => setExcluded((v) => (e.target.checked ? [...new Set([...v, lang.code])] : v.filter((x) => x !== lang.code)))} />
                            Leave {lang.name} out: its subscribers get the English text with a note. Or translate again.
                          </label>
                        )}
                      </div>
                    )}
                    {alert.state === "sent" && <div className="mt-1 text-[10.5px] text-white/45">{t!.audioHash ? <>Voice note sent · audio <span className="mono">{t!.audioHash.slice(0, 12)}</span></> : t!.voiceNote ?? "Not sent in this language."}</div>}
                  </li>
                );
              })}
            </ul>
          </div>

          {isDraft && (
            <div className={SECTION}>
              <div className="text-[12px] font-semibold text-white">3. Approve</div>
              <div className="text-[11.5px] leading-snug text-white/60">Approving records that <span className="text-white">{issuer.name.trim() || "(your name)"}</span>, <span className="text-white">{issuer.office.trim() || "(your office)"}</span> approved this exact text. It sends nothing. The server checks every language again before it agrees.</div>
              <label className="flex items-start gap-1.5 text-[11.5px] leading-snug text-white/80">
                <input type="checkbox" className="mt-0.5 accent-teal-300" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                I have read the text in every language I can read, and I approve this alert.
              </label>
              {failingKept.length > 0 && <div className="text-[11px] leading-snug text-warn-300">{failingKept.map((l) => langOf(l).name).join(", ")}: the numbers do not match. Translate again or leave {failingKept.length === 1 ? "it" : "them"} out above.</div>}
              {dirty && <div className="text-[11px] leading-snug text-warn-300">Save the text before approving.</div>}
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className="v2-btn-primary" disabled={!canApprove} onClick={() => void approve()}>{busy === "approve" ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Check size={13} aria-hidden />} Approve</button>
                <button type="button" className="v2-btn" disabled={!!busy} onClick={() => void cancel()}>Cancel this alert</button>
              </div>
            </div>
          )}

          {alert.state === "approved" && (
            <div className={SECTION}>
              <div className="text-[12px] font-semibold text-white">4. Send</div>
              <div className="text-[11.5px] leading-snug text-white/60">
                Approved by {alert.approval?.by}, {alert.approval?.office} on {alert.approval ? when(alert.approval.at) : ""} (name and office as typed). Nothing has been sent.
              </div>
              {!connected && <div className="text-[11.5px] leading-snug text-warn-300">Sending is switched off: no Telegram bot is connected. The texts above are exactly what would be sent.</div>}
              {connected && recipients === 0 && <div className="text-[11.5px] leading-snug text-warn-300">Nobody is subscribed to {area.name} for this audience yet. Share an invite below.</div>}
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className="v2-btn-primary" disabled={!connected || recipients === 0 || !!busy} onClick={() => setConfirming(true)}>
                  {busy === "send" ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Send size={13} aria-hidden />} Send to {recipients} {recipients === 1 ? "subscriber" : "subscribers"}
                </button>
                <button type="button" className="v2-btn" disabled={!!busy} onClick={() => void cancel()}>Cancel this alert</button>
              </div>
            </div>
          )}

          {alert.state === "sent" && alert.sent && (
            <div className={SECTION}>
              <div className="text-[12px] font-semibold text-white">Delivery</div>
              <div className="text-[11.5px] leading-snug text-white/70">
                Sent {when(alert.sent.at)}. Text reached {alert.sent.counts.textSent} of {alert.sent.counts.subscribers} subscribers; {alert.sent.counts.voiceSent} voice notes
                {alert.sent.counts.noVoice > 0 ? `; ${alert.sent.counts.noVoice} without a voice note` : ""}
                {alert.sent.counts.failed > 0 ? `; ${alert.sent.counts.failed} failed` : ""}
                {alert.sent.counts.blocked > 0 ? ` (${alert.sent.counts.blocked} had blocked the bot and are now marked inactive)` : ""}
                {alert.sent.counts.sentInEnglishInstead > 0 ? `; ${alert.sent.counts.sentInEnglishInstead} got English instead of their language, with a note` : ""}.
              </div>
              <details className="text-[11px] leading-snug text-white/60">
                <summary className="cursor-pointer text-white/70">Each chat ({alert.sent.deliveries.length})</summary>
                <table className="mt-1 w-full text-left">
                  <caption className="sr-only">Delivery result for each subscriber, shown by a short tag instead of a chat id</caption>
                  <thead className="text-white/45"><tr><th scope="col" className="font-normal">Subscriber</th><th scope="col" className="font-normal">Language</th><th scope="col" className="font-normal">Text</th><th scope="col" className="font-normal">Voice note</th></tr></thead>
                  <tbody>
                    {alert.sent.deliveries.map((d, i) => (
                      <tr key={`${d.tag}-${i}`} className="border-t border-line">
                        <td className="mono py-0.5">{d.tag}</td>
                        <td>{langOf(d.sentLang).name}{d.fallback ? ` (asked for ${langOf(d.lang).name})` : ""}</td>
                        <td className={d.text === "sent" ? "" : "text-red-300"}>{d.text}{d.error ? `: ${d.error}` : ""}</td>
                        <td>{d.voice === "none" ? "no voice note" : d.voice}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </div>
          )}

          {(alert.state === "sent" || alert.state === "cancelled") && (
            <button type="button" className="v2-btn" onClick={startOver}>Draft another alert</button>
          )}
        </>
      )}

      <div aria-live="polite">
        {notice && <div className="text-[11.5px] leading-snug text-signal-300">{notice}</div>}
        {error && <div role="alert" className="text-[11.5px] leading-snug text-red-300">{error}</div>}
      </div>

      {/* ───────── Subscribers ───────── */}
      <div className={SECTION}>
        <div className="text-[12px] font-semibold text-white">Subscribers and invites</div>
        <div className="text-[11.5px] leading-snug text-white/60">
          {audience ? <>{audience.recipients} {audience.recipients === 1 ? "person is" : "people are"} subscribed to {area.name} as {ALERT_ROLE_LABEL[alert?.role ?? role].toLowerCase()}{audience.optedOut ? `; ${audience.optedOut} stopped` : ""}{audience.inactive ? `; ${audience.inactive} blocked the bot` : ""}.</> : "Loading…"}{" "}
          People subscribe by scanning a code or opening a link, then pick a language. They can send /stop at any time.
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className="v2-btn" disabled={!!busy} onClick={() => void makeInvite()}>{busy === "invite" ? <Loader2 size={12} className="animate-spin" aria-hidden /> : null} New invite for {ALERT_ROLE_LABEL[role].toLowerCase()}</button>
          {connected && conn?.inbound === "polling" && <button type="button" className="v2-btn" disabled={!!busy} onClick={() => void poll()}>{busy === "poll" ? <Loader2 size={12} className="animate-spin" aria-hidden /> : null} Check for new messages</button>}
        </div>
        {invite && (
          <div className="flex gap-3">
            {qr && <img src={qr} alt={`QR code to subscribe to alerts for ${area.name}`} className="h-[132px] w-[132px] shrink-0 rounded-[3px] bg-white" />}
            <div className="min-w-0 space-y-1.5">
              {invite.link ? (
                <>
                  <div className="text-[11px] leading-snug text-white/60">Scan the code or open the link in Telegram and press Start. Valid until {when(invite.expiresAt)}, for {ALERT_ROLE_LABEL[invite.role].toLowerCase()}.</div>
                  <div className="mono break-all text-[10.5px] text-white/80">{invite.link}</div>
                  <button type="button" className="v2-btn" onClick={() => navigator.clipboard?.writeText(invite.link!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {})}><Copy size={12} aria-hidden /> {copied ? "Copied" : "Copy link"}</button>
                </>
              ) : (
                <div className="text-[11px] leading-snug text-white/60">{invite.note ?? "No link yet."} Invite code: <span className="mono break-all text-white/80">{invite.code}</span></div>
              )}
            </div>
          </div>
        )}
        {connected && conn?.inbound === "polling" && <div className="text-[10.5px] leading-snug text-white/45">This server is not reachable by Telegram, so the bot answers only while <span className="mono">npx tsx scripts/alerts-poll.ts</span> is running, or when you press Check for new messages. Use one or the other, not both at once.</div>}
      </div>

      {/* ───────── Field reports ───────── */}
      <div className={SECTION}>
        <div className="text-[12px] font-semibold text-white">Field reports ({reports.length})</div>
        <div className="text-[11px] leading-snug text-white/50">Written by subscribers, shown as received and not checked. Senders appear as a short tag, never a phone number or chat id.</div>
        {reports.length === 0 ? (
          <div className="text-[11.5px] text-white/50">None yet. Subscribers send one with /report or by replying to an alert.</div>
        ) : (
          <ul className="space-y-1">
            {reports.map((r) => (
              <li key={r.id} className="rounded-[4px] border border-line bg-ink-1/60 p-2">
                <div className="flex flex-wrap items-center gap-x-2 text-[10.5px] text-white/45">
                  <span className="mono">{r.from}</span>
                  <span>{when(r.at)}</span>
                  <span>{ALERT_ROLE_LABEL[r.role]}</span>
                  {r.alertId && <span>{r.alertId === alert?.id ? "about this alert" : "about an earlier alert"}</span>}
                  {r.hasPhoto && <span>photo attached (kept on Telegram, not downloaded)</span>}
                </div>
                {/* Rendered as text by React: nothing a subscriber typed is treated as markup. */}
                {r.text && <div className="mt-0.5 whitespace-pre-wrap break-words text-[12px] leading-snug text-white/85">{r.text}</div>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {confirming && alert && <ConfirmSend count={recipients} area={area.name} role={alert.role} onCancel={() => setConfirming(false)} onConfirm={() => void send()} />}
    </div>
  );
}
