// Resident voting on a shared plan: the server side.
//
// With FIRESTORE_DATABASE set, each shared plan is one Firestore record in the `consults`
// collection, shared by every instance of the service; a vote is written only if the record has not
// changed since it was read, and is retried if it has. Without it, one JSON file per shared plan
// under .data/consult (or CONSULT_DATA_DIR), which is right for a single server and for tests.
// The owner key is returned once, when the plan is shared, and is never part of the public view.

import { promises as fs } from "fs";
import path from "path";
import { randomBytes, timingSafeEqual } from "crypto";
import { deleteDoc, firestoreConfig, FirestoreConflict, getDoc, putDoc } from "../firestore";
import { applyVote, cleanText, ConsultError, CONSULT_TTL_MS, isExpired, snapshotPlan, tally, votesOf, type ConsultChange, type Stance, type Tallies, type Vote } from "./rules";

export { ConsultError } from "./rules";

export interface Consult {
  id: string;
  ownerKey: string;
  createdAt: string;
  expiresAt: string;
  /** Set when the planner stops the vote early. */
  closedAt: string | null;
  areaId: string;
  areaName: string;
  year: number;
  changes: ConsultChange[];
  votes: Vote[];
}

export interface ConsultView {
  id: string;
  areaName: string;
  year: number;
  createdAt: string;
  expiresAt: string;
  closed: boolean;
  changes: ConsultChange[];
  tallies: Tallies;
  /** The votes of the phone that asked, by change id. Empty when it has not voted. */
  mine: Record<string, { stance: Stance; comment: string }>;
}

const ID_RE = /^[a-f0-9]{20,40}$/;
export const isConsultId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);
const dir = (override?: string) => override || process.env.CONSULT_DATA_DIR || path.join(process.cwd(), ".data", "consult");
const file = (id: string, d?: string) => path.join(dir(d), `${id}.json`);

export interface StoreOptions {
  /** Where the files live. Defaults to CONSULT_DATA_DIR, then .data/consult. */
  dir?: string;
  /** The current time in milliseconds. Defaults to the clock. */
  now?: number;
  maxVoters?: number;
}

export const CONSULT_COLLECTION = "consults";
/** How long a record is kept after its vote ends, before the Firestore TTL policy on `expireAt` removes it. */
const KEEP_AFTER_END_MS = 30 * 86_400_000;
/** Firestore is used unless a folder is given (tests) or it is not configured. */
const shared = (opts: StoreOptions) => (opts.dir ? null : firestoreConfig());

interface Read {
  c: Consult;
  /** The Firestore version read, or null for a file. */
  version: string | null;
}

async function read(id: string, opts: StoreOptions): Promise<Read | null> {
  if (!isConsultId(id)) return null;
  if (shared(opts)) {
    const got = await getDoc<Consult & { expireAt?: string }>(CONSULT_COLLECTION, id);
    if (!got) return null;
    const { expireAt: _ttl, ...c } = got.data;
    return { c: { ...c, votes: c.votes ?? [], changes: c.changes ?? [] } as Consult, version: got.version };
  }
  try {
    return { c: JSON.parse(await fs.readFile(file(id, opts.dir), "utf8")) as Consult, version: null };
  } catch {
    return null;
  }
}

/** `version` is what `read` returned; null means the record must not exist yet. Undefined writes regardless (files). */
async function save(c: Consult, opts: StoreOptions, version?: string | null) {
  if (shared(opts)) {
    const record = JSON.parse(JSON.stringify(c)) as Record<string, never>;
    await putDoc(CONSULT_COLLECTION, c.id, { ...record, expireAt: new Date(Date.parse(c.expiresAt) + KEEP_AFTER_END_MS) }, { ifVersion: version });
    return;
  }
  const d = opts.dir;
  await fs.mkdir(dir(d), { recursive: true });
  const tmp = `${file(c.id, d)}.${randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(c));
  await fs.rename(tmp, file(c.id, d));
}

export async function load(id: string, opts: StoreOptions = {}): Promise<Consult | null> {
  return (await read(id, opts))?.c ?? null;
}

/** Read, change and write a shared plan; if another instance wrote in between, read again and retry. */
async function change(id: string, opts: StoreOptions, fn: (c: Consult) => boolean): Promise<Consult> {
  for (let attempt = 0; ; attempt++) {
    const got = await read(id, opts);
    if (!got) throw new ConsultError("This vote does not exist or has been removed.", 404);
    if (isExpired(got.c, opts.now ?? Date.now())) throw new ConsultError("This vote has ended.", 410);
    if (!fn(got.c)) return got.c;
    try {
      await save(got.c, opts, got.version ?? undefined);
      return got.c;
    } catch (e) {
      if (!(e instanceof FirestoreConflict) || attempt >= 5) throw e;
    }
  }
}

/** A shared plan that exists and is still within its 14 days. */
async function mustLoad(id: string, opts: StoreOptions): Promise<Consult> {
  const c = await load(id, opts);
  if (!c) throw new ConsultError("This vote does not exist or has been removed.", 404);
  if (isExpired(c, opts.now ?? Date.now())) throw new ConsultError("This vote has ended.", 410);
  return c;
}

// One writer per shared plan at a time, so two votes arriving together cannot overwrite each other.
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const next = prev.then(fn);
  const tail: Promise<unknown> = next.catch(() => undefined).then(() => {
    if (locks.get(id) === tail) locks.delete(id);
  });
  locks.set(id, tail);
  return next;
}

/** Remove files of votes that ended, so the folder does not grow without limit. In Firestore the TTL policy does this. */
async function sweep(opts: StoreOptions) {
  if (shared(opts)) return;
  let names: string[] = [];
  try {
    names = await fs.readdir(dir(opts.dir));
  } catch {
    return;
  }
  for (const n of names.slice(0, 500)) {
    if (!n.endsWith(".json")) continue;
    const c = await load(n.slice(0, -5), opts);
    if (c && isExpired(c, opts.now ?? Date.now())) await fs.rm(file(c.id, opts.dir), { force: true });
  }
}

export async function createConsult(input: { areaId: unknown; areaName: unknown; year: unknown; modifiers: unknown }, opts: StoreOptions = {}): Promise<{ id: string; ownerKey: string }> {
  const year = Number(input.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new ConsultError("year must be a whole number, 2000 to 2100");
  const changes = snapshotPlan(input.modifiers);
  const nowMs = opts.now ?? Date.now();
  const c: Consult = {
    id: randomBytes(12).toString("hex"),
    ownerKey: randomBytes(18).toString("hex"),
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + CONSULT_TTL_MS).toISOString(),
    closedAt: null,
    areaId: cleanText(input.areaId, 60),
    areaName: cleanText(input.areaName, 80),
    year,
    changes,
    votes: [],
  };
  await sweep(opts);
  await save(c, opts, shared(opts) ? null : undefined);
  return { id: c.id, ownerKey: c.ownerKey };
}

export const vote = (id: string, input: { voterId: string; changeId: unknown; stance: unknown; comment?: unknown }, opts: StoreOptions = {}): Promise<Consult> =>
  withLock(id, () =>
    change(id, opts, (c) => {
      if (c.closedAt) throw new ConsultError("The planner has closed this vote.", 409);
      c.votes = applyVote(c.votes, c.changes, input, { at: new Date(opts.now ?? Date.now()).toISOString(), maxVoters: opts.maxVoters });
      return true;
    })
  );

export async function tallies(id: string, opts: StoreOptions = {}): Promise<Tallies> {
  const c = await mustLoad(id, opts);
  return tally(c.changes, c.votes);
}

/** What anyone with the link may see. Built field by field, so the owner key and voter ids cannot leak. */
export function publicView(c: Consult, voterId: string | null = null): ConsultView {
  return {
    id: c.id,
    areaName: c.areaName,
    year: c.year,
    createdAt: c.createdAt,
    expiresAt: c.expiresAt,
    closed: !!c.closedAt,
    changes: c.changes.map((x) => ({ id: x.id, label: x.label, kind: x.kind, kindLabel: x.kindLabel, line: x.line, lon: x.lon, lat: x.lat })),
    tallies: tally(c.changes, c.votes),
    mine: votesOf(c.votes, voterId),
  };
}

export async function view(id: string, voterId: string | null = null, opts: StoreOptions = {}): Promise<ConsultView> {
  return publicView(await mustLoad(id, opts), voterId);
}

function sameKey(a: string, b: unknown): boolean {
  if (typeof b !== "string" || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** The planner stops the vote. Tallies stay readable; no more votes are taken. */
export const closeConsult = (id: string, ownerKey: unknown, opts: StoreOptions = {}): Promise<Consult> =>
  withLock(id, () =>
    change(id, opts, (c) => {
      if (!sameKey(c.ownerKey, ownerKey)) throw new ConsultError("Only the planner who shared this plan can close the vote.", 403);
      if (c.closedAt) return false;
      c.closedAt = new Date(opts.now ?? Date.now()).toISOString();
      return true;
    })
  );
