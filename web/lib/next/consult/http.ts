// Resident voting: request helpers shared by the routes.
// A phone is recognised by a random id in an httpOnly cookie. The id is signed, so a cookie that
// was edited or invented by the client is ignored and the phone is given a fresh id.

import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { ConsultError, CONSULT_TTL_MS } from "./rules";

export const VOTER_COOKIE = "helios_voter";
export const VOTER_COOKIE_MAX_AGE_S = Math.round(CONSULT_TTL_MS / 1000);
export const MAX_VOTE_BODY_BYTES = 20_000;
/** A whole plan (up to 30 drawn shapes) is larger than a vote. */
export const MAX_CREATE_BODY_BYTES = 256_000;

// Without CONSULT_SECRET the secret lasts as long as the process. It is kept on globalThis so a
// module reload in development does not sign the same phone out.
const g = globalThis as { __heliosConsultSecret?: string };
export const voterSecret = (): string => process.env.CONSULT_SECRET || (g.__heliosConsultSecret ??= randomBytes(32).toString("hex"));

const VOTER_ID_RE = /^[a-f0-9]{32}$/;
const mac = (id: string, secret: string) => createHmac("sha256", secret).update(`voter:${id}`).digest("hex");

export const newVoterId = (): string => randomBytes(16).toString("hex");

/** The cookie value for a voter id: the id and its signature. */
export const signVoter = (id: string, secret = voterSecret()): string => `${id}.${mac(id, secret)}`;

/** The voter id inside a cookie value, or null when the value is missing, malformed or not signed by this server. */
export function readVoter(value: unknown, secret = voterSecret()): string | null {
  if (typeof value !== "string") return null;
  const dot = value.indexOf(".");
  if (dot < 0) return null;
  const id = value.slice(0, dot), sig = value.slice(dot + 1);
  if (!VOTER_ID_RE.test(id)) return null;
  const want = mac(id, secret);
  if (sig.length !== want.length) return null;
  return timingSafeEqual(Buffer.from(sig), Buffer.from(want)) ? id : null;
}

/** One cookie from a Cookie header. */
export function cookieFrom(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export const voterFrom = (req: Request): string | null => readVoter(cookieFrom(req.headers.get("cookie"), VOTER_COOKIE));

export const isHttps = (req: Request): boolean => req.headers.get("x-forwarded-proto")?.split(",")[0].trim() === "https" || new URL(req.url).protocol === "https:";

/** The JSON object in a request body, refusing anything larger than `maxBytes`. */
export async function readJson(req: Request, maxBytes: number): Promise<Record<string, any>> {
  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) throw new ConsultError("The request is too large.", 413);
  const text = await req.text().catch(() => "");
  if (Buffer.byteLength(text) > maxBytes) throw new ConsultError("The request is too large.", 413);
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {}
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ConsultError("body must be JSON");
  return body as Record<string, any>;
}
