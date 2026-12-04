// Where payment records live.
//
// With Firestore configured (lib/next/firestore.ts) every instance of the web service reads and
// writes the same records, so a check ordered through one instance is there when another serves
// the checker's phone, and a restart loses nothing. Without it, records are JSON files on this
// machine, which is right for a single server and for development.
//
// A record is stored whole. In Firestore it is one document holding the record as JSON text plus
// its creation time (so recent records can be listed); a write carries the version that was read,
// so two instances cannot silently overwrite each other. Photos are larger than one document may
// be, so they are stored in parts. Server only.

import { promises as fs } from "fs";
import path from "path";
import { randomBytes } from "crypto";
import { FirestoreConflict, firestoreConfig, getDoc, listDocsFrom, putDoc, type FirestoreOptions } from "@/lib/next/firestore";

export class StoreConflict extends Error {
  constructor() {
    super("This record was changed by another request. Load it again and retry.");
  }
}

interface Row {
  id: string;
  createdAt: string;
  json: string;
}

export interface RecordStore<T extends { id: string; createdAt: string }> {
  load(id: string): Promise<T | null>;
  save(record: T): Promise<void>;
  /** Records created at or after `fromIso`, newest first. */
  since(fromIso: string, limit?: number): Promise<T[]>;
  /** "firestore" or "files": which store is in use. */
  kind(): "firestore" | "files";
}

export function recordStore<T extends { id: string; createdAt: string }>(collection: string, dir: () => string, o: FirestoreOptions = {}): RecordStore<T> {
  const shared = () => (o.config === undefined ? firestoreConfig() : o.config) !== null;
  const file = (id: string) => path.join(dir(), `${id}.json`);
  // The version each loaded record was read at. A record created here has none and is written only if absent.
  const versions = new WeakMap<object, string>();

  return {
    kind: () => (shared() ? "firestore" : "files"),

    async load(id) {
      if (shared()) {
        const got = await getDoc<Row>(collection, id, o);
        if (!got || typeof got.data.json !== "string") return null;
        const record = JSON.parse(got.data.json) as T;
        versions.set(record, got.version);
        return record;
      }
      try {
        return JSON.parse(await fs.readFile(file(id), "utf8")) as T;
      } catch {
        return null;
      }
    },

    async save(record) {
      if (shared()) {
        const known = versions.get(record);
        const seenBefore = versions.has(record);
        try {
          // First write of a new record: only if absent. First write after a load: only if unchanged.
          // Later writes of the same object in one request follow the one that was just accepted.
          await putDoc(collection, record.id, { id: record.id, createdAt: record.createdAt, json: JSON.stringify(record) }, { ...o, ...(seenBefore ? (known ? { ifVersion: known } : {}) : { ifVersion: null }) });
        } catch (e) {
          if (e instanceof FirestoreConflict) throw new StoreConflict();
          throw e;
        }
        versions.set(record, "");
        return;
      }
      await fs.mkdir(dir(), { recursive: true });
      const tmp = `${file(record.id)}.${randomBytes(4).toString("hex")}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(record));
      await fs.rename(tmp, file(record.id));
    },

    async since(fromIso, limit = 500) {
      if (shared()) {
        const rows = await listDocsFrom<Row>(collection, "createdAt", fromIso, limit, o);
        return rows.filter((r) => typeof r.json === "string").map((r) => JSON.parse(r.json) as T);
      }
      let names: string[] = [];
      try {
        names = await fs.readdir(dir());
      } catch {
        return [];
      }
      const out: T[] = [];
      for (const n of names) {
        if (!n.endsWith(".json")) continue;
        try {
          const r = JSON.parse(await fs.readFile(path.join(dir(), n), "utf8")) as T;
          if (r.createdAt >= fromIso) out.push(r);
        } catch {
          // a half-written or foreign file is not a record
        }
      }
      return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, limit);
    },
  };
}

// ---- Photos --------------------------------------------------------------------------------------

/** Bytes per part. As base64 text this stays under Firestore's limit for one document. */
const PART_BYTES = 700_000;
const key = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, "_");

export interface BlobStore {
  save(name: string, bytes: Uint8Array): Promise<void>;
  load(name: string): Promise<Uint8Array | null>;
}

export function blobStore(collection: string, dir: () => string, o: FirestoreOptions = {}): BlobStore {
  const shared = () => (o.config === undefined ? firestoreConfig() : o.config) !== null;
  return {
    async save(name, bytes) {
      if (!shared()) {
        await fs.mkdir(dir(), { recursive: true });
        await fs.writeFile(path.join(dir(), name), bytes);
        return;
      }
      const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const parts = Math.max(1, Math.ceil(buf.length / PART_BYTES));
      // Parts first, the head record last: a reader that finds the head finds every part.
      for (let i = 0; i < parts; i++) await putDoc(collection, `${key(name)}_${i}`, { data: buf.subarray(i * PART_BYTES, (i + 1) * PART_BYTES).toString("base64") }, o);
      await putDoc(collection, key(name), { name, parts, bytes: buf.length, createdAt: new Date().toISOString() }, o);
    },
    async load(name) {
      if (!shared()) {
        try {
          return new Uint8Array(await fs.readFile(path.join(dir(), name)));
        } catch {
          return null;
        }
      }
      const head = await getDoc<{ parts: number; bytes: number }>(collection, key(name), o);
      if (!head) return null;
      const chunks: Buffer[] = [];
      for (let i = 0; i < head.data.parts; i++) {
        const part = await getDoc<{ data: string }>(collection, `${key(name)}_${i}`, o);
        if (!part) return null;
        chunks.push(Buffer.from(part.data.data, "base64"));
      }
      const all = Buffer.concat(chunks);
      return all.length === head.data.bytes ? new Uint8Array(all) : null;
    },
  };
}
