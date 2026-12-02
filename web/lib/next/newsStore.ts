// News watch: the server side store.
//
// One JSON file per area per day under .data/news/<area key>/<YYYY-MM-DD>.json (or NEWS_DATA_DIR).
// A day's file is written once the day's search has answered, so opening the panel again costs
// nothing, and an earlier day's file is what is served when today's search fails.
// That is right for a single server; a deployment with several instances needs a shared store.

import { promises as fs } from "fs";
import path from "path";
import { randomBytes } from "crypto";
import { NEWS_RULES_VERSION, parseDay, reviveItem, type NewsCountry, type NewsItem, type NewsStats } from "./news";

export const NEWS_FILE_VERSION = 1;
/** Files older than this many days are removed when a new day is saved. */
export const NEWS_KEEP_DAYS = 30;

export interface NewsDay {
  version: number;
  rulesVersion: string;
  areaKey: string;
  areaName: string;
  country: NewsCountry;
  /** The area's calendar day the search was made on, YYYY-MM-DD. */
  day: string;
  /** ISO time the search answered. */
  fetchedAt: string;
  items: NewsItem[];
  stats: NewsStats;
  searchQueries: string[];
  /** Search suggestions markup from the search service, kept as provided. */
  searchSuggestionsHtml?: string;
  /** Present when the model response was a recorded one served by replay (lib/replay.ts). */
  recorded?: { at: string };
}

export interface NewsStoreOptions {
  /** Where the files live. Defaults to NEWS_DATA_DIR, then .data/news. */
  dir?: string;
}

const KEY_RE = /^(sg|in)-[a-z0-9-]{1,60}$/;
const root = (o?: NewsStoreOptions) => o?.dir || process.env.NEWS_DATA_DIR || path.join(process.cwd(), ".data", "news");
const areaDir = (areaKey: string, o?: NewsStoreOptions) => path.join(root(o), areaKey);
const file = (areaKey: string, day: string, o?: NewsStoreOptions) => path.join(areaDir(areaKey, o), `${day}.json`);

const count = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
/** Stored counts as counts: anything that is not a non-negative number reads as 0. */
function cleanStats(x: unknown): NewsStats {
  const r = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  return {
    produced: count(r.produced), kept: count(r.kept), droppedNoSource: count(r.droppedNoSource), droppedUndated: count(r.droppedUndated),
    droppedOld: count(r.droppedOld), droppedMalformed: count(r.droppedMalformed), droppedDuplicate: count(r.droppedDuplicate),
    categoryRejected: count(r.categoryRejected), whyReplaced: count(r.whyReplaced), figuresChecked: count(r.figuresChecked),
    figuresUnsupported: (Array.isArray(r.figuresUnsupported) ? r.figuresUnsupported : []).filter((n): n is number => typeof n === "number" && Number.isFinite(n)).slice(0, 24),
  };
}

/** A file's contents as a day, every item checked again; null when it is not a well-formed day for this area. */
export function parseNewsDay(text: string, areaKey: string): NewsDay | null {
  let r: Partial<NewsDay>;
  try {
    r = JSON.parse(text);
  } catch {
    return null;
  }
  if (!r || typeof r !== "object" || r.version !== NEWS_FILE_VERSION || r.areaKey !== areaKey) return null;
  if (r.country !== "sg" && r.country !== "in") return null;
  const day = parseDay(r.day);
  if (!day || typeof r.fetchedAt !== "string" || Number.isNaN(new Date(r.fetchedAt).getTime()) || typeof r.areaName !== "string") return null;
  const country = r.country;
  const items = (Array.isArray(r.items) ? r.items : []).map((i) => reviveItem(i, country)).filter((i): i is NewsItem => !!i);
  const recordedAt = (r.recorded as { at?: unknown } | undefined)?.at;
  return {
    version: NEWS_FILE_VERSION,
    rulesVersion: typeof r.rulesVersion === "string" ? r.rulesVersion : NEWS_RULES_VERSION,
    areaKey, areaName: r.areaName.slice(0, 60), country, day,
    fetchedAt: new Date(r.fetchedAt).toISOString(),
    items,
    stats: cleanStats(r.stats),
    searchQueries: (Array.isArray(r.searchQueries) ? r.searchQueries : []).filter((q): q is string => typeof q === "string").slice(0, 12),
    ...(typeof r.searchSuggestionsHtml === "string" && r.searchSuggestionsHtml.length <= 40_000 ? { searchSuggestionsHtml: r.searchSuggestionsHtml } : {}),
    ...(typeof recordedAt === "string" && !Number.isNaN(new Date(recordedAt).getTime()) ? { recorded: { at: recordedAt } } : {}),
  };
}

export async function loadNewsDay(areaKey: string, day: string, o?: NewsStoreOptions): Promise<NewsDay | null> {
  if (!KEY_RE.test(areaKey) || !parseDay(day)) return null;
  const text = await fs.readFile(file(areaKey, day, o), "utf8").catch(() => null);
  return text === null ? null : parseNewsDay(text, areaKey);
}

/** The days on file for an area, newest first. */
async function daysOnFile(areaKey: string, o?: NewsStoreOptions): Promise<string[]> {
  if (!KEY_RE.test(areaKey)) return [];
  const names = await fs.readdir(areaDir(areaKey, o)).catch(() => [] as string[]);
  return names.filter((n) => n.endsWith(".json")).map((n) => parseDay(n.slice(0, -5))).filter((d): d is string => !!d).sort().reverse();
}

/** The most recent readable day on or before `onOrBefore` and not earlier than `notBefore`, or null. */
export async function latestNewsDay(areaKey: string, onOrBefore: string, notBefore: string, o?: NewsStoreOptions): Promise<NewsDay | null> {
  for (const day of await daysOnFile(areaKey, o)) {
    if (day > onOrBefore) continue;
    if (day < notBefore) break;
    const d = await loadNewsDay(areaKey, day, o);
    if (d) return d;
  }
  return null;
}

/** Save a day (replacing the same day's file) and remove this area's files older than NEWS_KEEP_DAYS. */
export async function saveNewsDay(d: NewsDay, o?: NewsStoreOptions): Promise<void> {
  if (!KEY_RE.test(d.areaKey) || !parseDay(d.day)) throw new Error("news day not saved: bad area key or day");
  const target = file(d.areaKey, d.day, o);
  await fs.mkdir(path.dirname(target), { recursive: true });
  // Written under a temporary name first, so a half-written file is never served.
  const tmp = `${target}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(d));
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
  const cutoff = new Date(Date.parse(`${d.day}T00:00:00Z`) - NEWS_KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const day of await daysOnFile(d.areaKey, o)) if (day < cutoff) await fs.rm(file(d.areaKey, day, o), { force: true });
}
