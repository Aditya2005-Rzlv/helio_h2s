// HELIOS alerts: request helpers shared by the alert routes. SERVER ONLY.
//
// HELIOS has no accounts. Two things stand in for them:
//   • every alert has an owner key, returned once to the browser that drafted it;
//   • a server can set ALERTS_ADMIN_KEY, and every officer route then also needs that key in the
//     "x-helios-alerts-key" header. Without it, anyone who can reach the server can draft alerts,
//     make invite codes and read field reports, which is acceptable on a private machine only.

import { timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import { ConsultError } from "@/lib/next/consult/rules";
import { readJson } from "@/lib/next/consult/http";
import { AlertError } from "./draft";
import { TelegramError, redact } from "./telegram";

export const ADMIN_HEADER = "x-helios-alerts-key";
export const MAX_ALERT_BODY_BYTES = 24_000;
export const MAX_WEBHOOK_BODY_BYTES = 256_000;

const noStore = { "Cache-Control": "no-store" };
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => NextResponse.json(body, { status, headers: { ...noStore, ...headers } });

/** Constant-time comparison of two secrets of any length. */
export function sameSecret(a: string, b: unknown): boolean {
  if (typeof b !== "string" || !a || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export const adminKeyRequired = (): boolean => !!process.env.ALERTS_ADMIN_KEY;

/** Throws 401 when the server has an admin key and the request does not carry it. */
export function officerGate(req: Request) {
  const want = process.env.ALERTS_ADMIN_KEY;
  if (want && !sameSecret(want, req.headers.get(ADMIN_HEADER))) throw new AlertError("This server needs the alerts access key.", 401);
}

// ---- Rate limit (per address and bucket, in memory) ------------------------------------------------
// One instance, one map: enough to stop a page or a script from hammering a route. It is not a
// substitute for authentication, and it resets when the server restarts.
const MAX_TRACKED = 5000;
const hits = new Map<string, number[]>();

export function clientAddress(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0] : req.headers.get("x-real-ip") ?? "local").trim().slice(0, 64) || "local";
}

/** Throws 429 when this address has used `max` requests of this bucket in the window. */
export function rateLimit(req: Request, bucket: string, max: number, windowMs = 60_000, now = Date.now()) {
  const key = `${bucket}|${clientAddress(req)}`;
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    const wait = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
    throw Object.assign(new AlertError(`Too many requests. Try again in ${wait} seconds.`, 429), { retryAfter: wait });
  }
  recent.push(now);
  hits.delete(key);
  hits.set(key, recent);
  while (hits.size > MAX_TRACKED) hits.delete(hits.keys().next().value as string);
}

export const readBody = (req: Request, maxBytes = MAX_ALERT_BODY_BYTES) => readJson(req, maxBytes);

/** An error as a response. Telegram errors have already had the token removed; they are redacted once more here. */
export function fail(e: unknown) {
  if (e instanceof AlertError) return json({ error: e.message }, e.status, (e as any).retryAfter ? { "Retry-After": String((e as any).retryAfter) } : {});
  if (e instanceof ConsultError) return json({ error: e.message }, e.status);
  if (e instanceof TelegramError) return json({ error: redact(e.message) }, 502);
  return json({ error: "The request failed." }, 500);
}
