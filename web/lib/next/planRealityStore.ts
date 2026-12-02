// Where "Plan versus reality" shares live: one small JSON file per share under
// .data/plan-reality (or PLAN_REALITY_DATA_DIR). That is right for a single server; a deployment
// with several instances needs a shared store.
//
// A share expires after 7 days: an expired one is deleted when someone asks for it. Ids are
// random hex and are checked strictly before they touch a path. Server only.

import { promises as fs } from "fs";
import path from "path";
import { randomBytes } from "crypto";
import { PLAN_REALITY_TTL_MS, isShareId, type PlanRealityInput, type PlanRealityShare } from "./planReality";

export interface PlanRealityStoreOptions {
  /** Where the files live. Defaults to PLAN_REALITY_DATA_DIR, then .data/plan-reality. */
  dir?: string;
  /** The current time in milliseconds. Defaults to the clock. */
  now?: number;
}

const dir = (override?: string) => override || process.env.PLAN_REALITY_DATA_DIR || path.join(process.cwd(), ".data", "plan-reality");
const file = (id: string, d?: string) => path.join(dir(d), `${id}.json`);

/** Best-effort removal of every share older than the time limit. */
async function sweep(now: number, d?: string) {
  try {
    for (const f of await fs.readdir(dir(d))) {
      if (!/^[a-f0-9]{24}\.json(\.[a-f0-9]{8}\.tmp)?$/.test(f)) continue;
      const st = await fs.stat(path.join(dir(d), f));
      if (now - st.mtimeMs > PLAN_REALITY_TTL_MS) await fs.rm(path.join(dir(d), f), { force: true });
    }
  } catch {
    /* nothing to sweep */
  }
}

/** Save a share and return it with its unguessable id (96 random bits). */
export async function saveShare(input: PlanRealityInput, opts: PlanRealityStoreOptions = {}): Promise<PlanRealityShare> {
  const now = opts.now ?? Date.now();
  const share: PlanRealityShare = {
    id: randomBytes(12).toString("hex"),
    areaId: input.areaId,
    areaName: input.areaName,
    changes: input.changes,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + PLAN_REALITY_TTL_MS).toISOString(),
  };
  await fs.mkdir(dir(opts.dir), { recursive: true });
  const tmp = `${file(share.id, opts.dir)}.${randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(share));
  await fs.rename(tmp, file(share.id, opts.dir));
  void sweep(Date.now(), opts.dir);
  return share;
}

/** A share, or null when the id is unknown, not valid or expired (an expired share is deleted). */
export async function loadShare(id: string, opts: PlanRealityStoreOptions = {}): Promise<PlanRealityShare | null> {
  if (!isShareId(id)) return null;
  let raw: string;
  try {
    raw = await fs.readFile(file(id, opts.dir), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  let share: PlanRealityShare | null = null;
  try {
    share = JSON.parse(raw) as PlanRealityShare;
  } catch {
    share = null;
  }
  const created = share ? Date.parse(share.createdAt) : NaN;
  if (!share || share.id !== id || !Array.isArray(share.changes) || !Number.isFinite(created) || (opts.now ?? Date.now()) - created > PLAN_REALITY_TTL_MS) {
    await fs.rm(file(id, opts.dir), { force: true }).catch(() => {});
    return null;
  }
  return share;
}
