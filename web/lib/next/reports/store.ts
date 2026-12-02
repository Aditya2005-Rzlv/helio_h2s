// Where resident reports are kept. With FIRESTORE_DATABASE set, one Firestore record per report in
// the `reports` collection, shared by every instance and removed by the TTL policy on `expireAt`.
// Without it, one small JSON file per report under .data/reports (or REPORTS_DATA_DIR). Either
// way the id starts with the time, so a listing is in order. Reports older than the keep period
// are removed as they are met. Photos and voice notes are never stored: they are read once for the
// request and dropped. Server only.

import { promises as fs } from "fs";
import path from "path";
import { createHmac, randomBytes } from "crypto";
import { firestoreConfig, listDocsFrom, putDoc } from "../firestore";
import { REPORT_LIMITS, type StoredReport } from "./rules";

export const REPORTS_COLLECTION = "reports";
const shared = (opts: { dir?: string }) => (opts.dir ? null : firestoreConfig());

export interface ReportStoreOptions {
  dir?: string;
  now?: number;
}

const dir = (override?: string) => override || process.env.REPORTS_DATA_DIR || path.join(process.cwd(), ".data", "reports");
const NAME = /^(\d{13})-[a-f0-9]{12}\.json$/;

// Tags are keyed with a per-process secret unless one is configured, so a tag cannot be turned back into a client id.
const tagSecret = process.env.REPORTS_TAG_SECRET || randomBytes(16).toString("hex");
export const senderTag = (clientId: string) => createHmac("sha256", tagSecret).update(clientId).digest("hex").slice(0, 16);

export async function saveReport(fields: Omit<StoredReport, "id" | "at">, opts: ReportStoreOptions = {}): Promise<StoredReport> {
  const now = opts.now ?? Date.now();
  const id = `${String(now).padStart(13, "0")}-${randomBytes(6).toString("hex")}`;
  const report: StoredReport = { id, at: new Date(now).toISOString(), ...fields };
  if (shared(opts)) {
    await putDoc(REPORTS_COLLECTION, id, { ...(JSON.parse(JSON.stringify(report)) as Record<string, never>), expireAt: new Date(now + REPORT_LIMITS.keepDays * 86_400_000) }, { ifVersion: null });
    return report;
  }
  await fs.mkdir(dir(opts.dir), { recursive: true });
  const target = path.join(dir(opts.dir), `${id}.json`);
  const tmp = `${target}.${randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(report));
  await fs.rename(tmp, target);
  return report;
}

/** Reports from the last `sinceHours`, newest first. */
export async function listReports(opts: ReportStoreOptions & { sinceHours?: number } = {}): Promise<StoredReport[]> {
  const now = opts.now ?? Date.now();
  const since = now - Math.min(opts.sinceHours ?? 48, REPORT_LIMITS.keepDays * 24) * 3_600_000;
  if (shared(opts)) {
    const rows = await listDocsFrom<StoredReport & { expireAt?: string }>(REPORTS_COLLECTION, "at", new Date(Math.max(0, since)).toISOString(), REPORT_LIMITS.listed);
    return rows.map(({ expireAt: _ttl, ...r }) => ({ ...r, claims: r.claims ?? [], dropped: r.dropped ?? [] }) as StoredReport);
  }
  let names: string[];
  try {
    names = await fs.readdir(dir(opts.dir));
  } catch {
    return [];
  }
  const fresh: string[] = [];
  for (const n of names) {
    const m = NAME.exec(n);
    if (!m) continue;
    const t = Number(m[1]);
    if (now - t > REPORT_LIMITS.keepDays * 86_400_000) void fs.rm(path.join(dir(opts.dir), n), { force: true });
    else if (t >= since) fresh.push(n);
  }
  fresh.sort().reverse();
  const out: StoredReport[] = [];
  for (const n of fresh.slice(0, REPORT_LIMITS.listed)) {
    try {
      out.push(JSON.parse(await fs.readFile(path.join(dir(opts.dir), n), "utf8")));
    } catch {
      /* a file that vanished or is half-written is skipped */
    }
  }
  return out;
}
