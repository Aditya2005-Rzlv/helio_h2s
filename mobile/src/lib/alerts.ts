// Which alerts a person sees, in what order, and in which language. Pure.

import type { LangCode } from "./lang";
import type { AlertRole, AlertView } from "./schemas";

/** When the alert last changed for the reader: the send time if it was sent, else its last edit. */
export const alertTime = (a: Pick<AlertView, "sent" | "updatedAt">): string => a.sent?.at ?? a.updatedAt;

/**
 * Residents see only alerts that were sent to residents. Officers see every alert for the area,
 * with its state in words, because a draft or an approved alert is something they act on.
 * Sent alerts come first, newest first; then the rest, newest first.
 */
export function visibleAlerts(alerts: readonly AlertView[], role: AlertRole): AlertView[] {
  const shown = role === "resident" ? alerts.filter((a) => a.state === "sent" && a.role === "resident") : [...alerts];
  const rank = (a: AlertView) => (a.state === "sent" ? 0 : a.state === "cancelled" ? 2 : 1);
  return shown.sort((a, b) => rank(a) - rank(b) || alertTime(b).localeCompare(alertTime(a)));
}

export type AlertTextSource =
  /** The alert's own English. */
  | "english"
  /** A translation the server stored with the alert, whose numbers matched the English. */
  | "server"
  /** The server has a translation but its numbers did not match, so English is shown. */
  | "failed_check"
  /** The alert has no text in this language; the app can ask the translate route. */
  | "needs_translation";

export interface AlertText {
  text: string;
  lang: LangCode;
  source: AlertTextSource;
}

export function alertTextFor(alert: Pick<AlertView, "english" | "texts">, lang: LangCode): AlertText {
  if (lang === "en") return { text: alert.english, lang: "en", source: "english" };
  const t = alert.texts[lang];
  if (t && t.text.trim()) return t.ok ? { text: t.text, lang, source: "server" } : { text: alert.english, lang: "en", source: "failed_check" };
  return { text: alert.english, lang: "en", source: "needs_translation" };
}

export const ALERT_TEXT_NOTE: Record<AlertTextSource, string | null> = {
  english: null,
  server: null,
  failed_check: "The translation's numbers did not match the English, so the English text is shown.",
  needs_translation: null,
};

/** Who signed the alert, on one line. */
export function issuerLine(issuer: AlertView["issuer"]): string {
  return [issuer.name, issuer.office, issuer.contact].map((s) => s.trim()).filter(Boolean).join(" · ");
}
