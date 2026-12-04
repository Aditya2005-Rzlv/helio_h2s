// Paid site check, builder's side. Pure helpers: reading a check link, money in words, the
// multipart body the photo route reads, and what to say for each state of the check.

import type { PayAttempt, PayTask } from "./schemas";

/** The check id in a /check/<id> link from the site, a heliosfield://check?id=<id> link, or the id itself. */
export function checkIdFrom(input: string): string | null {
  const m = /(?:^|\/check\/|[?&]id=)([a-f0-9]{20,40})(?:[/?#&]|$)/i.exec(input.trim());
  return m ? m[1].toLowerCase() : null;
}

/** Same wording as the site: US$12.00. */
export const usd = (cents: number) => `US$${(Math.max(0, cents) / 100).toFixed(2)}`;

export const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(s.trim());

/** States where the server is still deciding or paying, so the phone looks again by itself. */
export const isWaiting = (t: PayTask) => t.state === "review" || t.state === "payout";

/** A photo can be sent now. */
export const canShoot = (t: PayTask) => t.state === "open" && t.attemptsLeft > 0;

export interface Headline {
  tone: "ok" | "info" | "warn" | "danger";
  title: string;
  text: string;
}

/** One line for where the check stands, or null while it is open for a photo. */
export function headline(t: PayTask): Headline | null {
  switch (t.state) {
    case "paid":
      return { tone: "ok", title: "Paid", text: `PayPal confirmed ${usd(t.paid?.cents ?? t.payCents)} to your account.` };
    case "payout":
      return t.payout?.failed
        ? { tone: "warn", title: "Approved, payment held up", text: "Your photo was approved, but PayPal could not send the payment. The planner has been told and can send it again." }
        : { tone: "ok", title: "Photo accepted", text: `PayPal is sending ${usd(t.payout?.cents ?? t.payCents)}${t.payout?.status ? ` (PayPal status: ${t.payout.status})` : ""}. This updates when it arrives.` };
    case "review":
      return { tone: "info", title: "With the planner", text: "Your photo is with the planner. This updates when they decide." };
    case "voided":
      return { tone: "warn", title: "Check closed", text: "This check was closed and its money released. No photo is needed." };
    case "unfunded":
      return { tone: "warn", title: "Not open yet", text: "This check is not funded yet, so it is not open for photos." };
    case "open":
      return t.attemptsLeft > 0 ? null : { tone: "danger", title: "No attempts left", text: "This check has used all its photo attempts." };
  }
}

/** The outcome line for one photo, in the site's words. */
export function attemptOutcome(a: PayAttempt): { tone: "ok" | "danger" | "info"; text: string } {
  if (a.decision.recommendation === "reject") return { tone: "danger", text: "Not accepted. You can try again." };
  if (a.person?.action === "rejected") return { tone: "danger", text: "The planner did not accept this photo. You can try again." };
  if (a.person?.action === "approved") return { tone: "ok", text: "Accepted." };
  return { tone: "info", text: "Sent to the planner." };
}

export const VERDICT_WORDS: Record<NonNullable<PayAttempt["verdict"]>, string> = {
  built: "Built: visible in the photo",
  partly_built: "Partly built",
  not_visible: "Not visible in the photo",
  cannot_judge: "Cannot judge from this photo",
};

export const GATE_WORDS = { pass: "Pass", person: "Needs a person", reject: "Rejected" } as const;

/** What the builder is told about pay before sending. */
export function payLine(t: PayTask): string {
  if (t.payeeFixed && t.firstHalf) {
    const first =
      t.firstHalf.status === "paid"
        ? `First half paid: ${usd(t.firstHalf.cents)}.`
        : t.firstHalf.status === "failed"
          ? `The first half of ${usd(t.firstHalf.cents)} did not go through; the planner has been told.`
          : `First half of ${usd(t.firstHalf.cents)} is on its way.`;
    return `${first} The remaining ${usd(t.payCents)} goes to the same PayPal account when this photo is accepted.`;
  }
  return `You are paid ${usd(t.payCents)} when the photo passes the checks and is approved.`;
}

export interface MultipartFile {
  name: string;
  filename: string;
  type: string;
  bytes: Uint8Array;
}

/** UTF-8 bytes without relying on TextEncoder being present on the device. */
function utf8(s: string): Uint8Array {
  const out: number[] = [];
  for (const ch of s) {
    let c = ch.codePointAt(0)!;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else {
      out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      c = 0;
    }
  }
  return Uint8Array.from(out);
}

export const newBoundary = () => `----heliosfield${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;

/**
 * A multipart/form-data body built by hand, so the same bytes go out from a phone (expo/fetch) and
 * a browser, and the tests can read exactly what was sent.
 */
export function multipartBody(fields: Record<string, string>, file: MultipartFile, boundary = newBoundary()): { body: Uint8Array; contentType: string } {
  const clean = (s: string) => s.replace(/["\r\n]/g, "");
  const parts: Uint8Array[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(utf8(`--${boundary}\r\nContent-Disposition: form-data; name="${clean(k)}"\r\n\r\n${v}\r\n`));
  parts.push(utf8(`--${boundary}\r\nContent-Disposition: form-data; name="${clean(file.name)}"; filename="${clean(file.filename)}"\r\nContent-Type: ${clean(file.type)}\r\n\r\n`));
  parts.push(file.bytes);
  parts.push(utf8(`\r\n--${boundary}--\r\n`));
  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    body.set(p, o);
    o += p.length;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}
