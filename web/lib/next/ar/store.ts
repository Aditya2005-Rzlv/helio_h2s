// Where AR snapshots live. A snapshot is the GLB plus a small JSON description.
//
//   Local dev:   files under .data/ar/ (or AR_DATA_DIR).
//   Production:  Google Cloud Storage when AR_BUCKET is set, through the JSON API with the
//                service-account token from the metadata server (no SDK).
//
// Snapshots expire after 7 days: an expired one is deleted when someone asks for it.
// Ids are random hex and are checked strictly before they touch a path or URL.

import { promises as fs } from "fs";
import path from "path";
import { randomBytes } from "crypto";
import type { ArStats } from "./exportScene";

export const AR_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface ArChange {
  label: string;
  /** Plain name of the kind of change, e.g. "Covered walkway". */
  kind: string;
  /** False when the change is not built yet in the snapshot's year (outline only). */
  built: boolean;
  builtYear: number;
  objects: number;
}

export interface ArMetaInput {
  areaId: string;
  areaName: string;
  year: number;
  changes: ArChange[];
  stats: ArStats;
}

export interface ArMeta extends ArMetaInput {
  id: string;
  /** ISO time. */
  createdAt: string;
  expiresAt: string;
}

const ID_RE = /^[a-f0-9]{16,64}$/;
export const isValidId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);
export const newId = () => randomBytes(12).toString("hex"); // 96 bits, 24 hex characters

interface Backend {
  put(name: string, data: Uint8Array, contentType: string): Promise<void>;
  get(name: string): Promise<Uint8Array | null>;
  del(name: string): Promise<void>;
  /** Best-effort removal of everything older than the TTL. */
  sweep(now: number): Promise<void>;
}

const localDir = () => process.env.AR_DATA_DIR || path.join(process.cwd(), ".data", "ar");

const local: Backend = {
  async put(name, data) {
    await fs.mkdir(localDir(), { recursive: true });
    const file = path.join(localDir(), name);
    await fs.writeFile(`${file}.tmp`, data);
    await fs.rename(`${file}.tmp`, file);
  },
  async get(name) {
    try {
      return new Uint8Array(await fs.readFile(path.join(localDir(), name)));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  },
  async del(name) {
    await fs.rm(path.join(localDir(), name), { force: true });
  },
  async sweep(now) {
    try {
      for (const f of await fs.readdir(localDir())) {
        if (!/^[a-f0-9]{16,64}\.(glb|json)(\.tmp)?$/.test(f)) continue;
        const st = await fs.stat(path.join(localDir(), f));
        if (now - st.mtimeMs > AR_TTL_MS) await fs.rm(path.join(localDir(), f), { force: true });
      }
    } catch {
      /* nothing to sweep */
    }
  },
};

const GCS = "https://storage.googleapis.com";

function gcs(bucket: string): Backend {
  if (!/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(bucket)) throw new Error("AR_BUCKET is not a valid bucket name");
  const auth = async () => {
    const { vertexToken } = await import("@/lib/gemini");
    return { Authorization: `Bearer ${await vertexToken()}` };
  };
  const object = (name: string) => `${GCS}/storage/v1/b/${bucket}/o/${encodeURIComponent(`ar/${name}`)}`;
  return {
    async put(name, data, contentType) {
      const url = `${GCS}/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(`ar/${name}`)}`;
      const r = await fetch(url, { method: "POST", headers: { ...(await auth()), "Content-Type": contentType }, body: Buffer.from(data), cache: "no-store" });
      if (!r.ok) throw new Error(`AR storage upload failed: HTTP ${r.status}`);
    },
    async get(name) {
      const r = await fetch(`${object(name)}?alt=media`, { headers: await auth(), cache: "no-store" });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`AR storage read failed: HTTP ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    },
    async del(name) {
      const r = await fetch(object(name), { method: "DELETE", headers: await auth(), cache: "no-store" });
      if (!r.ok && r.status !== 404) throw new Error(`AR storage delete failed: HTTP ${r.status}`);
    },
    // In the bucket, set a 7-day lifecycle rule on the ar/ prefix; reads also delete expired snapshots.
    async sweep() {},
  };
}

const backend = (): Backend => (process.env.AR_BUCKET ? gcs(process.env.AR_BUCKET) : local);

/** Save a snapshot and return its unguessable id. `now` is for tests. */
export async function saveSnapshot(glb: Uint8Array, meta: ArMetaInput, opts: { now?: number } = {}): Promise<string> {
  const now = opts.now ?? Date.now();
  const b = backend();
  const id = newId();
  const full: ArMeta = { ...meta, id, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + AR_TTL_MS).toISOString() };
  // The model first, its description last: a snapshot only counts once the description exists.
  await b.put(`${id}.glb`, glb, "model/gltf-binary");
  await b.put(`${id}.json`, new TextEncoder().encode(JSON.stringify(full)), "application/json");
  void b.sweep(Date.now()).catch(() => {});
  return id;
}

/** The description of a snapshot, or null when it is unknown, invalid or expired (then it is deleted). */
export async function loadSnapshotMeta(id: string, opts: { now?: number } = {}): Promise<ArMeta | null> {
  if (!isValidId(id)) return null;
  const b = backend();
  const raw = await b.get(`${id}.json`);
  if (!raw) return null;
  let meta: ArMeta | null = null;
  try {
    meta = JSON.parse(new TextDecoder().decode(raw)) as ArMeta;
  } catch {
    meta = null;
  }
  const created = meta ? Date.parse(meta.createdAt) : NaN;
  if (!meta || meta.id !== id || !Number.isFinite(created) || (opts.now ?? Date.now()) - created > AR_TTL_MS) {
    await Promise.all([b.del(`${id}.json`), b.del(`${id}.glb`)]).catch(() => {});
    return null;
  }
  return meta;
}

export async function loadSnapshot(id: string, opts: { now?: number } = {}): Promise<{ glb: Uint8Array; meta: ArMeta } | null> {
  const meta = await loadSnapshotMeta(id, opts);
  if (!meta) return null;
  const glb = await backend().get(`${id}.glb`);
  return glb ? { glb, meta } : null;
}
