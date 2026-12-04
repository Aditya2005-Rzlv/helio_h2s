// Budget game: the server side.
//
// One JSON file per game under .data/budget (or BUDGET_DATA_DIR). That is right for a single
// server; a deployment with several instances needs a shared store.
// The owner key is returned once, when the game starts, and is never part of the public view.

import { promises as fs } from "fs";
import path from "path";
import { randomBytes } from "crypto";
import { recordStore, StoreConflict } from "@/lib/next/pay/store";
import { cleanPhrase } from "@/lib/next/builtCheck";
import { applySubmission, BudgetError, BUDGET_TTL_MS, cleanAllocation, cleanBudget, cleanOptions, isExpired, summarise, type Allocation, type BudgetOption, type BudgetSummary, type Submission } from "./rules";

export { BudgetError } from "./rules";

export interface BudgetGame {
  id: string;
  ownerKey: string;
  createdAt: string;
  expiresAt: string;
  areaId: string;
  areaName: string;
  budgetUsd: number;
  options: BudgetOption[];
  submissions: Submission[];
}

export interface BudgetGameView {
  id: string;
  areaName: string;
  createdAt: string;
  expiresAt: string;
  budgetUsd: number;
  options: BudgetOption[];
  summary: BudgetSummary;
  /** The split of the phone that asked, or null when it has not sent one. */
  mine: Allocation | null;
}

const ID_RE = /^[a-f0-9]{20,40}$/;
export const isGameId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);
const dir = (override?: string) => override || process.env.BUDGET_DATA_DIR || path.join(process.cwd(), ".data", "budget");
const file = (id: string, d?: string) => path.join(dir(d), `${id}.json`);

export interface StoreOptions {
  /** Where the files live. Defaults to BUDGET_DATA_DIR, then .data/budget. */
  dir?: string;
  /** The current time in milliseconds. Defaults to the clock. */
  now?: number;
  maxPlayers?: number;
}

// With Firestore configured every instance of the service shares the games (lib/next/pay/store.ts),
// so a phone served by one instance sees the splits another instance recorded. A folder passed in
// `opts.dir` always uses files.
const sharedGames = recordStore<BudgetGame>("budget_games", () => dir());
const useShared = (d?: string) => !d && sharedGames.kind() === "firestore";
export const budgetStoreKind = () => sharedGames.kind();

async function save(g: BudgetGame, d?: string) {
  if (useShared(d)) return sharedGames.save(g);
  await fs.mkdir(dir(d), { recursive: true });
  const tmp = `${file(g.id, d)}.${randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(g));
  await fs.rename(tmp, file(g.id, d));
}

export async function load(id: string, opts: StoreOptions = {}): Promise<BudgetGame | null> {
  if (!isGameId(id)) return null;
  if (useShared(opts.dir)) return sharedGames.load(id);
  try {
    return JSON.parse(await fs.readFile(file(id, opts.dir), "utf8")) as BudgetGame;
  } catch {
    return null;
  }
}

/** A game that exists and is still within its 14 days. */
async function mustLoad(id: string, opts: StoreOptions): Promise<BudgetGame> {
  const g = await load(id, opts);
  if (!g) throw new BudgetError("This game does not exist or has been removed.", 404);
  if (isExpired(g, opts.now ?? Date.now())) throw new BudgetError("This game has ended.", 410);
  return g;
}

// One writer per game at a time, so two splits arriving together cannot overwrite each other.
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  // Another instance may write the same game between this one's read and write; the work is then
  // done again on the fresh record.
  const attempt = async (): Promise<T> => {
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (e) {
        if (!(e instanceof StoreConflict) || i >= 4) throw e;
      }
    }
  };
  const next = prev.then(attempt);
  const tail: Promise<unknown> = next.catch(() => undefined).then(() => {
    if (locks.get(id) === tail) locks.delete(id);
  });
  locks.set(id, tail);
  return next;
}

/** Remove files of games that ended, so the folder does not grow without limit. */
async function sweep(opts: StoreOptions) {
  if (useShared(opts.dir)) return; // shared games are refused once ended; nothing accumulates on this machine
  let names: string[] = [];
  try {
    names = await fs.readdir(dir(opts.dir));
  } catch {
    return;
  }
  for (const n of names.slice(0, 500)) {
    if (!n.endsWith(".json")) continue;
    const g = await load(n.slice(0, -5), opts);
    if (g && isExpired(g, opts.now ?? Date.now())) await fs.rm(file(g.id, opts.dir), { force: true });
  }
}

export async function createGame(input: { areaId: unknown; areaName: unknown; budgetUsd: unknown; options: unknown }, opts: StoreOptions = {}): Promise<{ id: string; ownerKey: string }> {
  const budgetUsd = cleanBudget(input.budgetUsd);
  const options = cleanOptions(input.options);
  const nowMs = opts.now ?? Date.now();
  const g: BudgetGame = {
    id: randomBytes(12).toString("hex"),
    ownerKey: randomBytes(18).toString("hex"),
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + BUDGET_TTL_MS).toISOString(),
    areaId: cleanPhrase(input.areaId, 60),
    areaName: cleanPhrase(input.areaName, 80),
    budgetUsd,
    options,
    submissions: [],
  };
  await sweep(opts);
  await save(g, opts.dir);
  return { id: g.id, ownerKey: g.ownerKey };
}

/** One player's split. Checked against the game's own options and budget; a later split replaces the earlier one. */
export const submit = (id: string, voterId: string, allocation: unknown, opts: StoreOptions = {}): Promise<BudgetGame> =>
  withLock(id, async () => {
    const g = await mustLoad(id, opts);
    const clean = cleanAllocation(allocation, g.options, g.budgetUsd);
    g.submissions = applySubmission(g.submissions, { voterId, allocation: clean }, { at: new Date(opts.now ?? Date.now()).toISOString(), maxPlayers: opts.maxPlayers });
    await save(g, opts.dir);
    return g;
  });

export async function summary(id: string, opts: StoreOptions = {}): Promise<BudgetSummary> {
  const g = await mustLoad(id, opts);
  return summarise(g.options, g.submissions, g.budgetUsd);
}

/** What anyone with the link may see. Built field by field, so the owner key and player ids cannot leak. */
export function publicView(g: BudgetGame, voterId: string | null = null): BudgetGameView {
  const mine = voterId ? g.submissions.find((s) => s.voterId === voterId) : undefined;
  return {
    id: g.id,
    areaName: g.areaName,
    createdAt: g.createdAt,
    expiresAt: g.expiresAt,
    budgetUsd: g.budgetUsd,
    options: g.options.map((o) => ({ id: o.id, label: o.label, kindLabel: o.kindLabel, plainLine: o.plainLine, unitCostUsd: o.unitCostUsd })),
    summary: summarise(g.options, g.submissions, g.budgetUsd),
    mine: mine ? { ...mine.allocation } : null,
  };
}

export async function view(id: string, voterId: string | null = null, opts: StoreOptions = {}): Promise<BudgetGameView> {
  return publicView(await mustLoad(id, opts), voterId);
}
