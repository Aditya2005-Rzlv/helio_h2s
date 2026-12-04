// The record of what a person decided about a plan an agent team proposed.
//
// An agent team never changes the map on its own: its plan waits until a person applies or
// declines it. Each decision is stored as one small JSON file under .data/approvals (or
// APPROVALS_DATA_DIR), one file per decision so the store also works on a mounted bucket, where
// appending to a file is not possible. Records hold no personal data: no name, no address, no
// free text from the person. Server only.

import { promises as fs } from "fs";
import path from "path";
import { randomBytes } from "crypto";
import { recordStore } from "@/lib/next/pay/store";

export const DECISIONS = ["applied", "declined"] as const;
export type Decision = (typeof DECISIONS)[number];

export interface ApprovalRecord {
  id: string;
  at: string;
  decision: Decision;
  /** Which agent team proposed the plan. */
  team: string;
  /** The agent run the plan came from, so the record can be matched to its trace. */
  sessionId: string | null;
  area: string;
  changeIds: string[];
  shocks: string[];
  /** Whether every number in the team's answer was traced to a tool result. */
  numbersTraced: boolean | null;
  /** Numbers the check could not trace, as written in the answer. */
  untracedNumbers: string[];
}

export const APPROVAL_LIMITS = { maxChanges: 12, maxShocks: 8, maxUntraced: 20, idChars: 120, listed: 50, keepDays: 90 } as const;

const ID = /^[A-Za-z0-9_|:.\- ]{1,120}$/;
const AREA = /^[a-z0-9_]{2,40}$/;

/** Checks a decision sent by the browser. Returns the clean record fields, or a reason it was refused. */
export function readApproval(body: any): { ok: true; value: Omit<ApprovalRecord, "id" | "at"> } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!body || typeof body !== "object") return bad("body must be an object");
  if (!DECISIONS.includes(body.decision)) return bad('decision must be "applied" or "declined"');
  if (typeof body.area !== "string" || !AREA.test(body.area)) return bad("area must be an area id");
  const ids = body.changeIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > APPROVAL_LIMITS.maxChanges || !ids.every((x) => typeof x === "string" && ID.test(x))) return bad(`changeIds must list 1 to ${APPROVAL_LIMITS.maxChanges} change ids`);
  const shocks = body.shocks ?? [];
  if (!Array.isArray(shocks) || shocks.length > APPROVAL_LIMITS.maxShocks || !shocks.every((x) => typeof x === "string" && /^[a-z_]{2,40}$/.test(x))) return bad("shocks must be a short list of shock types");
  const untraced = body.untracedNumbers ?? [];
  if (!Array.isArray(untraced) || !untraced.every((x) => typeof x === "string")) return bad("untracedNumbers must be a list of strings");
  const sessionId = typeof body.sessionId === "string" && /^[A-Za-z0-9-]{8,64}$/.test(body.sessionId) ? body.sessionId : null;
  const team = typeof body.team === "string" && /^[a-z_]{2,40}$/.test(body.team) ? body.team : "studio";
  return {
    ok: true,
    value: {
      decision: body.decision,
      team,
      sessionId,
      area: body.area,
      changeIds: [...new Set(ids as string[])],
      shocks: [...new Set(shocks as string[])],
      numbersTraced: typeof body.numbersTraced === "boolean" ? body.numbersTraced : null,
      untracedNumbers: (untraced as string[]).slice(0, APPROVAL_LIMITS.maxUntraced).map((s) => s.slice(0, 40)),
    },
  };
}

export interface ApprovalStoreOptions {
  dir?: string;
  now?: number;
}

const dir = (override?: string) => override || process.env.APPROVALS_DATA_DIR || path.join(process.cwd(), ".data", "approvals");
// File names start with the time so a directory listing is already in order.
const NAME = /^(\d{13})-[a-f0-9]{12}\.json$/;

// With Firestore configured every instance of the service shares the record
// (lib/next/pay/store.ts). A folder passed in `opts.dir` always uses files.
interface StoredApproval {
  id: string;
  createdAt: string;
  record: ApprovalRecord;
}
const shared = recordStore<StoredApproval>("approvals", () => dir());
const useShared = (d?: string) => !d && shared.kind() === "firestore";

export async function saveApproval(value: Omit<ApprovalRecord, "id" | "at">, opts: ApprovalStoreOptions = {}): Promise<ApprovalRecord> {
  const now = opts.now ?? Date.now();
  const id = `${String(now).padStart(13, "0")}-${randomBytes(6).toString("hex")}`;
  const record: ApprovalRecord = { id, at: new Date(now).toISOString(), ...value };
  if (useShared(opts.dir)) {
    await shared.save({ id, createdAt: record.at, record });
    return record;
  }
  await fs.mkdir(dir(opts.dir), { recursive: true });
  const target = path.join(dir(opts.dir), `${id}.json`);
  const tmp = `${target}.${randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(record));
  await fs.rename(tmp, target);
  return record;
}

/** The most recent decisions, newest first. Records older than the keep period are removed as they are met. */
export async function listApprovals(opts: ApprovalStoreOptions & { limit?: number } = {}): Promise<ApprovalRecord[]> {
  const now = opts.now ?? Date.now();
  if (useShared(opts.dir)) {
    const from = new Date(now - APPROVAL_LIMITS.keepDays * 86_400_000).toISOString();
    return (await shared.since(from, Math.min(opts.limit ?? APPROVAL_LIMITS.listed, APPROVAL_LIMITS.listed))).map((r) => r.record);
  }
  let names: string[];
  try {
    names = await fs.readdir(dir(opts.dir));
  } catch {
    return [];
  }
  const kept: string[] = [];
  for (const n of names) {
    const m = NAME.exec(n);
    if (!m) continue;
    if (now - Number(m[1]) > APPROVAL_LIMITS.keepDays * 86_400_000) void fs.rm(path.join(dir(opts.dir), n), { force: true });
    else kept.push(n);
  }
  kept.sort().reverse();
  const out: ApprovalRecord[] = [];
  for (const n of kept.slice(0, Math.min(opts.limit ?? APPROVAL_LIMITS.listed, APPROVAL_LIMITS.listed))) {
    try {
      out.push(JSON.parse(await fs.readFile(path.join(dir(opts.dir), n), "utf8")));
    } catch {
      /* a file that vanished or is half-written is skipped */
    }
  }
  return out;
}

/** Counts for a one-line summary of the record. */
export function approvalTally(records: ApprovalRecord[]): { applied: number; declined: number; appliedWithUntracedNumbers: number } {
  return {
    applied: records.filter((r) => r.decision === "applied").length,
    declined: records.filter((r) => r.decision === "declined").length,
    appliedWithUntracedNumbers: records.filter((r) => r.decision === "applied" && r.numbersTraced === false).length,
  };
}
