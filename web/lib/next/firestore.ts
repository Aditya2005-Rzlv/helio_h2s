// Firestore as the shared record store, over its REST API.
//
// Resident votes and resident reports are written by any instance of the web service and read by
// every other, so they need a store all instances share. Calls run as the service account (the
// metadata server token, as in lib/gemini.ts); nothing is installed for this. A write can carry the
// version it read, so two instances updating the same record cannot overwrite each other: the
// second write fails with FirestoreConflict and the caller reads again.
//
// Switched on by FIRESTORE_DATABASE (use "(default)" for the default database) together with
// GOOGLE_CLOUD_PROJECT. When it is not set the stores keep their JSON files. Server only.

import { vertexToken } from "@/lib/gemini";

export interface FirestoreConfig {
  project: string;
  database: string;
}

export function firestoreConfig(env: Record<string, string | undefined> = process.env): FirestoreConfig | null {
  const project = (env.GOOGLE_CLOUD_PROJECT ?? "").trim();
  const database = (env.FIRESTORE_DATABASE ?? "").trim();
  if (!project || !database || !/^(\(default\)|[a-z][a-z0-9-]{2,62})$/.test(database)) return null;
  return { project, database };
}

export class FirestoreConflict extends Error {
  constructor() {
    super("the record changed since it was read");
  }
}

// ---- Values ----------------------------------------------------------------------------------------

type Json = string | number | boolean | null | Date | Json[] | { [k: string]: Json | undefined };

/** A plain value as a Firestore Value. A Date becomes a timestamp, so a TTL policy can act on it. */
export function toValue(v: Json | undefined): Record<string, unknown> {
  if (v === null || v === undefined) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isSafeInteger(v) ? { integerValue: String(v) } : { doubleValue: Number.isFinite(v) ? v : 0 };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  return { mapValue: { fields: toFields(v) } };
}

export function toFields(o: { [k: string]: Json | undefined }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = toValue(v);
  return out;
}

export function fromValue(v: any): unknown {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue?.values ?? []).map(fromValue);
  if ("mapValue" in v) return fromFields(v.mapValue?.fields);
  return null;
}

export function fromFields(fields: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields ?? {})) out[k] = fromValue(v);
  return out;
}

// ---- Calls -----------------------------------------------------------------------------------------

export interface FirestoreOptions {
  config?: FirestoreConfig | null;
  fetchImpl?: typeof fetch;
  tokenImpl?: () => Promise<string>;
  timeoutMs?: number;
}

const SAFE = /^[A-Za-z0-9_-]{1,120}$/;

function base(config: FirestoreConfig) {
  return `https://firestore.googleapis.com/v1/projects/${config.project}/databases/${encodeURIComponent(config.database)}/documents`;
}

async function call(o: FirestoreOptions, method: string, url: string, body?: unknown): Promise<Response> {
  const token = await (o.tokenImpl ?? vertexToken)();
  return (o.fetchImpl ?? fetch)(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
  });
}

function need(o: FirestoreOptions, collection: string, id?: string): FirestoreConfig {
  const config = o.config === undefined ? firestoreConfig() : o.config;
  if (!config) throw new Error("Firestore is not configured");
  if (!SAFE.test(collection) || (id !== undefined && !SAFE.test(id))) throw new Error("bad collection or record id");
  return config;
}

async function fail(what: string, r: Response): Promise<never> {
  const text = await r.text().catch(() => "");
  throw new Error(`Firestore ${what}: HTTP ${r.status} ${text.slice(0, 160)}`);
}

export interface Stored<T> {
  data: T;
  /** The version read; pass it back to `putDoc` to write only if nothing changed in between. */
  version: string;
}

export async function getDoc<T>(collection: string, id: string, o: FirestoreOptions = {}): Promise<Stored<T> | null> {
  const config = need(o, collection, id);
  const r = await call(o, "GET", `${base(config)}/${collection}/${id}`);
  if (r.status === 404) return null;
  if (!r.ok) return fail("read", r);
  const j = await r.json();
  return { data: fromFields(j.fields) as T, version: String(j.updateTime ?? "") };
}

/**
 * Write a whole record. `ifVersion` is the version from `getDoc`, or null to write only when the
 * record does not exist yet; leave it out to write regardless. Throws FirestoreConflict when the
 * condition does not hold.
 */
export async function putDoc(collection: string, id: string, data: { [k: string]: Json | undefined }, o: FirestoreOptions & { ifVersion?: string | null } = {}): Promise<void> {
  const config = need(o, collection, id);
  const q = o.ifVersion === undefined ? "" : o.ifVersion === null ? "?currentDocument.exists=false" : `?currentDocument.updateTime=${encodeURIComponent(o.ifVersion)}`;
  const r = await call(o, "PATCH", `${base(config)}/${collection}/${id}${q}`, { fields: toFields(data) });
  if (r.status === 409 || r.status === 412 || (r.status === 400 && o.ifVersion !== undefined && /FAILED_PRECONDITION/.test(await r.clone().text().catch(() => "")))) throw new FirestoreConflict();
  if (!r.ok) return fail("write", r);
}

export async function deleteDoc(collection: string, id: string, o: FirestoreOptions = {}): Promise<void> {
  const config = need(o, collection, id);
  const r = await call(o, "DELETE", `${base(config)}/${collection}/${id}`);
  if (!r.ok && r.status !== 404) return fail("delete", r);
}

/**
 * Records whose text field `field` is at or after `from`, highest first. Uses the single-field index
 * Firestore keeps for every field, so no index has to be created. ISO times sort by time.
 */
export async function listDocsFrom<T>(collection: string, field: string, from: string, limit: number, o: FirestoreOptions = {}): Promise<T[]> {
  const config = need(o, collection);
  if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(field)) throw new Error("bad field name");
  const r = await call(o, "POST", `${base(config)}:runQuery`, {
    structuredQuery: {
      from: [{ collectionId: collection }],
      where: { fieldFilter: { field: { fieldPath: field }, op: "GREATER_THAN_OR_EQUAL", value: { stringValue: from } } },
      orderBy: [{ field: { fieldPath: field }, direction: "DESCENDING" }],
      limit: Math.max(1, Math.min(500, Math.floor(limit))),
    },
  });
  if (!r.ok) return fail("list", r);
  const rows = (await r.json()) as any[];
  return rows.filter((x) => x?.document?.fields).map((x) => fromFields(x.document.fields) as T);
}
