// One typed client for every HELIOS server route the app calls. No React and no native modules:
// the fetch function is passed in, so this file runs unchanged in tests.

import {
  alertsResponse,
  alertsOverview,
  builtCheckResponse,
  consultResponse,
  paySessionResponse,
  payTaskResponse,
  earthResponse,
  reportResponse,
  reportsListResponse,
  translateResponse,
  voiceResponse,
  warningPayload,
  type AlertRole,
  type AlertView,
  type AlertsOverview,
  type BuiltCheck,
  type ConsultView,
  type PaySession,
  type PayTask,
  type Stance,
  type EarthPlaceFacts,
  type NearbyReport,
  type ReportKind,
  type ServerReport,
  type Translation,
  type VoiceAnswer,
  type WarningPayload,
} from "./schemas";
import { multipartBody } from "./pay";
import { ValidationError, type Validator } from "./validate";
import type { LangCode } from "./lang";

export type ApiErrorKind = "offline" | "timeout" | "not_available" | "rejected" | "too_large" | "busy" | "unauthorised" | "server" | "invalid_response" | "bad_address";

/** Every failure a call can end in. `message` is written for the person using the app. */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  /** True when sending the same request again later could succeed. */
  readonly retryable: boolean;
  constructor(kind: ApiErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
    this.retryable = kind === "offline" || kind === "timeout" || kind === "busy" || kind === "server" || kind === "not_available";
  }
}

export const NOT_AVAILABLE_TEXT = "Not available on this server yet.";

/** Turns an HTTP error status and the server's own reason into an ApiError. */
export function errorFromStatus(status: number, serverReason: string | null): ApiError {
  const reason = serverReason?.trim() || null;
  if (status === 404) return new ApiError("not_available", NOT_AVAILABLE_TEXT, status);
  if (status === 401 || status === 403) return new ApiError("unauthorised", reason ?? "This server needs an access key.", status);
  if (status === 413) return new ApiError("too_large", reason ?? "The server said the upload is too large.", status);
  if (status === 429) return new ApiError("busy", reason ?? "Too many requests. Try again in a minute.", status);
  if (status >= 500) return new ApiError("server", reason ?? `The server could not answer (HTTP ${status}).`, status);
  return new ApiError("rejected", reason ?? `The server refused the request (HTTP ${status}).`, status);
}

/** The server address as typed, cleaned up; null when it is not an http(s) address. */
export function normaliseBaseUrl(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `${/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(raw) ? "http" : "https"}://${raw}`;
  const m = /^(https?):\/\/([a-z0-9.-]+|\[[0-9a-f:]+\])(:\d{1,5})?(\/[^\s?#]*)?$/i.exec(withScheme);
  if (!m) return null;
  const path = (m[4] ?? "").replace(/\/+$/, "");
  return `${m[1].toLowerCase()}://${m[2].toLowerCase()}${m[3] ?? ""}${path}`;
}

export interface ReportBody {
  kind: ReportKind;
  text?: string;
  audioBase64?: string;
  audioMimeType?: string;
  lang?: LangCode;
  lat: number;
  lng: number;
  accuracyM?: number;
  capturedAt: string;
  photoBase64?: string;
  clientId: string;
}

export interface SiteCheckBody {
  modifier: unknown;
  year: number;
  imageBase64: string;
  mimeType: "image/jpeg";
  capture: { capturedAt: string; gps?: { lng: number; lat: number; accuracyM?: number } };
}

export interface PayPhotoBody {
  nonce: string;
  jpeg: Uint8Array;
  gps: { lng: number; lat: number; accuracyM: number } | null;
  /** Left empty when the payee was fixed at ordering; the server ignores it then. */
  payeeEmail?: string;
  /** Fixed in tests so the body can be compared. */
  boundary?: string;
}

export interface VoiceBody {
  audioBase64?: string;
  audioMimeType?: string;
  text?: string;
  lang?: LangCode;
  place?: string;
}

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; signal?: AbortSignal; credentials?: "include" | "omit" | "same-origin" }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export interface ApiOptions {
  baseUrl: string;
  fetchImpl: FetchLike;
  /** Sent as x-helios-alerts-key on the alerts route when the server asks for one. */
  alertsKey?: string | null;
  /** Default time allowed for a call, in milliseconds. */
  timeoutMs?: number;
  /**
   * Where the site's voter cookie is kept. The site recognises a phone by a signed cookie it sets
   * on the first vote; a browser keeps it by itself, a phone app keeps it here and sends it back.
   */
  voterCookie?: { get(): string | null; set(value: string): void };
}

/** The cookie the site's vote route sets (web/lib/next/consult/http.ts). */
export const VOTER_COOKIE = "helios_voter";

/** The voter cookie in a Set-Cookie header, as "name=value", or null when it is not there. */
export function voterCookieFrom(setCookie: string | null): string | null {
  if (!setCookie) return null;
  const m = new RegExp(`(?:^|[,;]\\s*)${VOTER_COOKIE}=([^;,\\s]+)`).exec(setCookie);
  return m ? `${VOTER_COOKIE}=${m[1]}` : null;
}

/** The plan id in a shared-plan link from the site (…/consult/<id>), or the id itself. */
export function consultIdFrom(input: string): string | null {
  const m = /(?:^|\/consult\/)([a-f0-9]{20,40})(?:[/?#]|$)/i.exec(input.trim());
  return m ? m[1].toLowerCase() : null;
}

export const DEFAULT_TIMEOUT_MS = 30_000;
/** Calls that upload a photo or audio and wait for a model to read it. */
export const UPLOAD_TIMEOUT_MS = 95_000;
export const ALERTS_KEY_HEADER = "x-helios-alerts-key";

interface CallOptions {
  method?: "GET" | "POST";
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Send and keep the site's voter cookie. */
  withCookies?: boolean;
  /** A body sent as these bytes with this content type, instead of JSON. */
  rawBody?: { bytes: Uint8Array; contentType: string };
}

export function createApi(options: ApiOptions) {
  const base = normaliseBaseUrl(options.baseUrl);

  async function raw(path: string, call: CallOptions) {
    if (!base) throw new ApiError("bad_address", "The server address in Settings is not a valid web address.");
    const controller = new AbortController();
    const limit = call.timeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, limit);
    try {
      const res = await options.fetchImpl(`${base}${path}`, {
        method: call.method ?? "GET",
        headers: { Accept: "application/json", ...(call.rawBody ? { "Content-Type": call.rawBody.contentType } : call.body !== undefined ? { "Content-Type": "application/json" } : {}), ...call.headers },
        body: call.rawBody ? call.rawBody.bytes : call.body !== undefined ? JSON.stringify(call.body) : undefined,
        signal: controller.signal,
        ...(call.withCookies ? { credentials: "include" as const } : {}),
      });
      if (call.withCookies && options.voterCookie) {
        const got = voterCookieFrom(res.headers.get("set-cookie"));
        if (got) options.voterCookie.set(got);
      }
      if (!res.ok) {
        let reason: string | null = null;
        try {
          const data = (await res.json()) as { error?: unknown } | null;
          if (data && typeof data.error === "string") reason = data.error;
        } catch {
          // The error had no JSON body; the status alone is reported.
        }
        throw errorFromStatus(res.status, reason);
      }
      return res;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (timedOut) throw new ApiError("timeout", `The server did not answer within ${Math.round(limit / 1000)} seconds.`);
      throw new ApiError("offline", "The server could not be reached. Check the connection and the server address.");
    } finally {
      clearTimeout(timer);
    }
  }

  async function json<T>(path: string, validator: Validator<T>, call: CallOptions = {}): Promise<T> {
    const res = await raw(path, call);
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new ApiError("invalid_response", "The server answered with something that is not JSON.", res.status);
    }
    try {
      return validator(data);
    } catch (e) {
      const detail = e instanceof ValidationError ? e.message : "unexpected shape";
      throw new ApiError("invalid_response", `The server's answer could not be read (${detail}).`, res.status);
    }
  }

  /** A phone app has no cookie jar it can rely on, so the voter cookie is sent by hand. */
  const cookieHeader = (): Record<string, string> | undefined => {
    const v = options.voterCookie?.get();
    return v ? { Cookie: v } : undefined;
  };

  const query = (params: Record<string, string | number | undefined>) =>
    Object.entries(params)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join("&");

  return {
    baseUrl: base,

    /** Alerts drafted for an area. The area id is a district or country code, never a person's position. */
    async alerts(area: string, role: AlertRole): Promise<AlertView[]> {
      const headers = options.alertsKey ? { [ALERTS_KEY_HEADER]: options.alertsKey } : undefined;
      return (await json(`/api/next/alerts?${query({ area, role })}`, alertsResponse, { headers })).alerts;
    },

    /** The same answer with the alert channel's state and how many people receive it. */
    async alertsOverview(area: string, role: AlertRole): Promise<AlertsOverview> {
      const headers = options.alertsKey ? { [ALERTS_KEY_HEADER]: options.alertsKey } : undefined;
      return json(`/api/next/alerts?${query({ area, role })}`, alertsOverview, { headers });
    },

    /** A plan shared with residents on the site: its changes, the live tallies and this phone's own votes. */
    async consult(id: string): Promise<ConsultView> {
      return (await json(`/api/next/consult/${encodeURIComponent(id)}`, consultResponse, { headers: cookieHeader(), withCookies: true })).consult;
    },

    /** One vote on one change. Voting again replaces this phone's earlier vote. */
    async vote(id: string, changeId: string, stance: Stance, comment?: string): Promise<ConsultView> {
      const body: Record<string, string> = { action: "vote", changeId, stance };
      if (comment && comment.trim()) body.comment = comment.trim();
      return (await json(`/api/next/consult/${encodeURIComponent(id)}`, consultResponse, { method: "POST", body, headers: cookieHeader(), withCookies: true })).consult;
    },

    /** A paid site check as the builder sees it: what to photograph, the pay, and each photo's outcome. */
    async payTask(id: string): Promise<PayTask> {
      return (await json(`/api/next/pay/tasks/${encodeURIComponent(id)}`, payTaskResponse)).task;
    },

    /** Starts the capture window for one photo. The nonce must come back with the photo. */
    paySession(id: string): Promise<PaySession> {
      return json(`/api/next/pay/tasks/${encodeURIComponent(id)}`, paySessionResponse, { method: "POST", body: { action: "session" } });
    },

    /** Sends the photo taken in the app, with the position read at the shutter. */
    async payPhoto(id: string, photo: PayPhotoBody): Promise<PayTask> {
      const { body, contentType } = multipartBody(
        { nonce: photo.nonce, source: "camera", gps: photo.gps ? JSON.stringify(photo.gps) : "", payeeEmail: photo.payeeEmail ?? "" },
        { name: "image", filename: "capture.jpg", type: "image/jpeg", bytes: photo.jpeg },
        photo.boundary
      );
      return (await json(`/api/next/pay/tasks/${encodeURIComponent(id)}/photo`, payTaskResponse, { method: "POST", rawBody: { bytes: body, contentType }, timeoutMs: UPLOAD_TIMEOUT_MS })).task;
    },

    translate(text: string, lang: LangCode): Promise<Translation> {
      return json("/api/next/translate", translateResponse, { method: "POST", body: { text, lang }, timeoutMs: 60_000 });
    },

    /** A spoken clip for the text, as WAV bytes. Throws when the server has no voice. */
    async speech(text: string, lang: LangCode): Promise<Uint8Array> {
      const res = await raw("/api/next/tts", { method: "POST", body: { text, lang }, headers: { Accept: "audio/wav" }, timeoutMs: UPLOAD_TIMEOUT_MS });
      const type = res.headers.get("content-type") ?? "";
      if (!type.toLowerCase().startsWith("audio/")) throw new ApiError("invalid_response", "The server answered the voice request without audio.", res.status);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length <= 44) throw new ApiError("invalid_response", "The server's voice clip was empty.", res.status);
      return bytes;
    },

    indiaWarning(city: string): Promise<WarningPayload> {
      return json(`/api/next/india-warning?${query({ city, scenario: "forecast" })}`, warningPayload, { timeoutMs: 60_000 });
    },

    earth(place: string): Promise<EarthPlaceFacts> {
      return json(`/api/earth?${query({ place })}`, earthResponse);
    },

    async sendReport(body: ReportBody): Promise<ServerReport> {
      return (await json("/api/next/reports", reportResponse, { method: "POST", body, timeoutMs: UPLOAD_TIMEOUT_MS })).report;
    },

    async reportsIn(bbox: [number, number, number, number], kind?: ReportKind, sinceHours = 48): Promise<NearbyReport[]> {
      return (await json(`/api/next/reports?${query({ bbox: bbox.join(","), kind, sinceHours })}`, reportsListResponse)).reports;
    },

    /** The two-reader "was it built?" check, with the capture time and position the phone recorded. */
    siteCheck(body: SiteCheckBody): Promise<BuiltCheck> {
      return json("/api/next/built-check", builtCheckResponse, { method: "POST", body: { ...body, dual: true }, timeoutMs: UPLOAD_TIMEOUT_MS });
    },

    voice(body: VoiceBody): Promise<VoiceAnswer> {
      return json("/api/next/voice", voiceResponse, { method: "POST", body, timeoutMs: UPLOAD_TIMEOUT_MS });
    },

    /** Any HTTP answer at all means the address reaches a server. Returns the status it gave. */
    async ping(): Promise<number> {
      try {
        return (await raw("/api/earth", { timeoutMs: 12_000 })).status;
      } catch (e) {
        if (e instanceof ApiError && e.status != null) return e.status;
        throw e;
      }
    },
  };
}

export type Api = ReturnType<typeof createApi>;

/** A sentence for any thrown value, for showing a failure and its reason. */
export const errorText = (e: unknown): string => (e instanceof Error && e.message ? e.message : "Something went wrong.");
