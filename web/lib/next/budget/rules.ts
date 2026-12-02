// Budget game: the rules, with no file system and no network.
// Residents each split one budget across a short list of options. The store (store.ts) and the
// routes call these; scripts/verify-next-budget.ts checks them directly.

import { cleanPhrase } from "@/lib/next/builtCheck";

export const BUDGET_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_OPTIONS = 6;
export const MAX_PLAYERS = 2000;
export const MAX_BUDGET_USD = 1e11;

/** One thing the budget can be spent on. Fixed when the game starts. */
export interface BudgetOption {
  id: string;
  label: string;
  kindLabel: string;
  /** One plain sentence: what it is and what it does. */
  plainLine: string;
  unitCostUsd: number;
}

/** Whole US dollars for each option id. An option left out counts as zero. */
export type Allocation = Record<string, number>;

export interface Submission {
  voterId: string;
  allocation: Allocation;
  at: string;
}

export interface OptionSummary {
  optionId: string;
  /** Average amount given, counting players who gave nothing. */
  meanUsd: number;
  medianUsd: number;
  /** Share of players who gave this option anything, 0 to 1. */
  fundedShare: number;
}

export interface BudgetSummary {
  players: number;
  /** Average amount each player left unspent. */
  meanUnspentUsd: number;
  options: OptionSummary[];
}

export class BudgetError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

// ---- Cleaning --------------------------------------------------------------------------------

const ID_OK = /^[A-Za-z0-9_.:-]{1,80}$/;
const money = (x: unknown): number | null => {
  const n = typeof x === "string" && x.trim() !== "" ? Number(x) : x;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

export function cleanBudget(x: unknown): number {
  const n = money(x);
  if (n == null || n < 1 || n > MAX_BUDGET_USD) throw new BudgetError("The budget must be a number of US dollars greater than zero.");
  return Math.round(n);
}

/** The options as residents will see them. Refuses an empty list, more than six, a repeated id or a cost that is not positive. */
export function cleanOptions(raw: unknown): BudgetOption[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new BudgetError("Choose at least one option for the game.");
  if (raw.length > MAX_OPTIONS) throw new BudgetError(`A game can have at most ${MAX_OPTIONS} options. This one has ${raw.length}.`);
  const seen = new Set<string>();
  return raw.map((o) => {
    const r = o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
    const id = typeof r.id === "string" && ID_OK.test(r.id) ? r.id : null;
    const cost = money(r.unitCostUsd);
    const label = cleanPhrase(r.label, 100);
    if (!id || seen.has(id)) throw new BudgetError("Every option needs its own id.");
    if (!label) throw new BudgetError("Every option needs a name.");
    if (cost == null || cost < 1 || cost > MAX_BUDGET_USD) throw new BudgetError(`"${label}" needs a cost greater than zero.`);
    seen.add(id);
    return { id, label, kindLabel: cleanPhrase(r.kindLabel, 60), plainLine: cleanPhrase(r.plainLine, 200), unitCostUsd: Math.round(cost) };
  });
}

/** The most one player can usefully give an option: its cost, or the whole budget when that is smaller. */
export const optionCap = (o: Pick<BudgetOption, "unitCostUsd">, budgetUsd: number) => Math.min(o.unitCostUsd, budgetUsd);

/**
 * One player's split, checked. Every amount is a whole number of dollars, zero or more, for an
 * option in the game, no larger than that option's cost; together they are at most the budget.
 */
export function cleanAllocation(raw: unknown, options: BudgetOption[], budgetUsd: number): Allocation {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BudgetError("Send the amount for each option.");
  const given = raw as Record<string, unknown>;
  for (const key of Object.keys(given)) if (!options.some((o) => o.id === key)) throw new BudgetError("One of those options is not part of this game.", 404);
  const out: Allocation = {};
  let total = 0;
  for (const o of options) {
    const n = given[o.id] === undefined || given[o.id] === null ? 0 : money(given[o.id]);
    if (n == null) throw new BudgetError(`The amount for "${o.label}" is not a number.`);
    if (n < 0) throw new BudgetError(`The amount for "${o.label}" cannot be below zero.`);
    const usd = Math.round(n);
    if (usd > optionCap(o, budgetUsd)) throw new BudgetError(`"${o.label}" cannot be given more than it costs.`);
    out[o.id] = usd;
    total += usd;
  }
  if (total > budgetUsd) throw new BudgetError("That is more than the budget. Lower one of the amounts.");
  return out;
}

export const spentOf = (a: Allocation): number => Object.values(a).reduce((s, n) => s + n, 0);

/**
 * The submissions after one more arrives. A player has one split: a later one replaces the earlier
 * one. Throws when the submission would add a player beyond `maxPlayers`.
 */
export function applySubmission(subs: Submission[], input: { voterId: string; allocation: Allocation }, opts: { at?: string; maxPlayers?: number } = {}): Submission[] {
  if (!input.voterId) throw new BudgetError("This phone could not be recognised. Reload the page and try again.");
  const known = subs.some((s) => s.voterId === input.voterId);
  if (!known && subs.length >= (opts.maxPlayers ?? MAX_PLAYERS)) throw new BudgetError("This game has reached the largest number of players it can take.", 429);
  return [...subs.filter((s) => s.voterId !== input.voterId), { voterId: input.voterId, allocation: input.allocation, at: opts.at ?? new Date().toISOString() }];
}

// ---- Summary ---------------------------------------------------------------------------------

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function summarise(options: Pick<BudgetOption, "id">[], subs: Submission[], budgetUsd: number): BudgetSummary {
  const players = subs.length;
  return {
    players,
    meanUnspentUsd: players ? subs.reduce((s, x) => s + Math.max(0, budgetUsd - spentOf(x.allocation)), 0) / players : 0,
    options: options.map((o) => {
      const given = subs.map((s) => s.allocation[o.id] ?? 0);
      return {
        optionId: o.id,
        meanUsd: players ? given.reduce((s, n) => s + n, 0) / players : 0,
        medianUsd: median(given),
        fundedShare: players ? given.filter((n) => n > 0).length / players : 0,
      };
    }),
  };
}

// ---- The room's plan ---------------------------------------------------------------------------

/** An option is in the room's plan when the average amount given to it covers at least this share of its cost. */
export const INCLUDE_SHARE = 0.5;
export const INCLUSION_RULE =
  "An option is in the room's plan when the average amount players gave it covers at least half of its cost. Options are taken from the largest average down, and one is left out if its full cost no longer fits in the budget.";

export interface RoomRow {
  optionId: string;
  meanUsd: number;
  unitCostUsd: number;
  /** Average given as a share of the cost, 0 and up. */
  coverage: number;
  included: boolean;
  why: "included" | "under_half" | "over_budget";
}

export interface RoomPlan {
  /** Ids of the options in the plan, largest average first. */
  included: string[];
  spendUsd: number;
  rows: RoomRow[];
}

/**
 * The plan the room's split stands for. Options are taken in descending average amount (the option
 * list's order breaks a tie). Each is included when its average covers at least half of its cost and
 * its full cost still fits in what is left of the budget.
 */
export function roomPlan(options: Pick<BudgetOption, "id" | "unitCostUsd">[], means: Record<string, number>, budgetUsd: number): RoomPlan {
  const order = options.map((o, i) => ({ o, i, mean: means[o.id] ?? 0 })).sort((a, b) => b.mean - a.mean || a.i - b.i);
  const rows: RoomRow[] = [];
  let spendUsd = 0;
  for (const { o, mean } of order) {
    const coverage = o.unitCostUsd > 0 ? mean / o.unitCostUsd : 0;
    const why: RoomRow["why"] = coverage < INCLUDE_SHARE ? "under_half" : spendUsd + o.unitCostUsd > budgetUsd ? "over_budget" : "included";
    if (why === "included") spendUsd += o.unitCostUsd;
    rows.push({ optionId: o.id, meanUsd: mean, unitCostUsd: o.unitCostUsd, coverage, included: why === "included", why });
  }
  return { included: rows.filter((r) => r.included).map((r) => r.optionId), spendUsd, rows };
}

export const meansOf = (s: Pick<BudgetSummary, "options">): Record<string, number> => Object.fromEntries(s.options.map((o) => [o.optionId, o.meanUsd]));

export const isExpired = (g: { expiresAt: string }, nowMs = Date.now()): boolean => !(Date.parse(g.expiresAt) > nowMs);

// ---- Words and slider steps ------------------------------------------------------------------

/** A dollar amount in full, for the phone page: "US$1,250,000". */
export const usdText = (usd: number): string => `US$${Math.round(usd).toLocaleString("en-US")}`;

/** A slider step that gives about forty stops across the budget, rounded to 1, 2 or 5 times a power of ten. */
export function sliderStep(budgetUsd: number): number {
  const raw = Math.max(1, budgetUsd / 40);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const lead = raw / pow;
  return Math.max(1, Math.round((lead >= 5 ? 5 : lead >= 2 ? 2 : 1) * pow));
}

/**
 * The amount a slider settles on: snapped to the step (the top of the slider is always reachable),
 * never below zero, never above the option's cap, and never above what this player has left.
 * `leftUsd` is the budget left with this option's current amount handed back.
 */
export function settleAmount(rawUsd: number, capUsd: number, leftUsd: number, stepUsd: number): number {
  const top = Math.max(0, Math.min(capUsd, leftUsd));
  const raw = Number.isFinite(rawUsd) ? rawUsd : 0;
  const snapped = raw >= capUsd ? capUsd : Math.round(raw / stepUsd) * stepUsd;
  return Math.max(0, Math.min(top, Math.round(snapped)));
}
