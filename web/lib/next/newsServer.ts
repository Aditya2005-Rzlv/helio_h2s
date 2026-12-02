// News watch: the server side. One grounded search per area per day, kept on disk.
//
// Opening the panel reads today's file when there is one and calls nothing. When there is none, one
// search is made; its answer goes through the rules in lib/next/news.ts and is saved. When the
// search fails (quota, an error at the search service, no answer in time), the most recent saved day
// is served instead, labelled with its date and the reason, so a failure does not empty the panel.
//
// Server only: this file reads and writes files. Client code imports lib/next/news.ts for types.

import { geminiConfigured, geminiFetch } from "@/lib/gemini";
import { isReplayMiss, recordedFrom } from "@/lib/replay";
import { guardFromCheck, guardWithoutModel, guardWithRecorded, type GuardReason, type GuardRecord } from "./guard";
import {
  NEWS_FAILURES, NEWS_FEATURE, NEWS_GUARD_FEATURE, NEWS_LIMITS, NEWS_MAX_AGE_DAYS, NEWS_RULES_VERSION,
  areaKey, failureForStatus, localDay, newsPrompt, parseGroundedNews, shortDay, staleNotice,
  type NewsCountry, type NewsFailure, type NewsGroundingMetadata, type NewsItem, type NewsStats,
} from "./news";
import { NEWS_FILE_VERSION, latestNewsDay, loadNewsDay, saveNewsDay, type NewsDay } from "./newsStore";

export const NEWS_MODEL = "gemini-3.8-flash";
export const NEWS_TIMEOUT_MS = 55_000;
/** A refresh makes a new search only when today's saved search is at least this old. */
export const NEWS_REFRESH_MIN_MS = 30 * 60_000;
/** After a failed search, the same area is not searched again for this long; the saved day is served meanwhile. */
export const NEWS_RETRY_AFTER_MS = 10 * 60_000;
/** The most searches this server makes in one UTC day, over all areas. */
export const NEWS_MAX_SEARCHES_PER_DAY = 60;
/** A saved day older than this is not served as a stand-in for today. */
export const NEWS_MAX_STALE_DAYS = NEWS_MAX_AGE_DAYS;

export interface NewsWatchResponse {
  areaName: string;
  country: NewsCountry;
  /** Today in the area, YYYY-MM-DD. */
  day: string;
  /**
   * fresh: searched just now. cached: today's saved search. stale: an earlier day's saved search,
   * because today's failed. unavailable: today's search failed and nothing is saved.
   */
  status: "fresh" | "cached" | "stale" | "unavailable";
  /** The day the items were searched on. Absent when unavailable. */
  servedDay?: string;
  /** ISO time the items were searched. Absent when unavailable. */
  fetchedAt?: string;
  items: NewsItem[];
  stats?: NewsStats;
  searchQueries: string[];
  searchSuggestionsHtml?: string;
  /** Why today's search (or the refresh) did not produce what is shown. */
  failure?: NewsFailure;
  /** One line for the person, e.g. "Last fetched 27 Nov; today's fetch failed: quota". */
  notice?: string;
  /** When the person may next ask for a new search of this area (ISO). */
  refreshAfter?: string;
  /** The number check on the sentences, present only when a search was attempted for this request. */
  guard?: GuardRecord;
  /** Present when the model response behind the items was a recorded one (lib/replay.ts). */
  recorded?: { at: string };
  limits: readonly string[];
  rulesVersion: string;
}

export interface NewsWatchOptions {
  now?: Date;
  /** Where the files live (see lib/next/newsStore.ts). */
  dir?: string;
}

// In memory: right for one server; several instances need a shared store.
const lastFailure = new Map<string, { at: number; failure: NewsFailure }>();
const inFlight = new Map<string, Promise<SearchOutcome>>();
let searchCount = { day: "", n: 0 };

/** Forget failures, searches in progress and the day's count (the checks start each case clean). */
export function resetNewsWatchState(): void {
  lastFailure.clear();
  inFlight.clear();
  searchCount = { day: "", n: 0 };
}

type SearchOutcome = { ok: true; day: NewsDay } | { ok: false; failure: NewsFailure; recorded?: { at: string } };

const GUARD_REASON: Record<NewsFailure["reason"], GuardReason> = {
  quota: "unavailable", upstream: "unavailable", "no-key": "unavailable", "replay-miss": "unavailable", refused: "unavailable",
  timeout: "timeout", "no-search": "rules", error: "error",
};

function guardFor(d: NewsDay): GuardRecord {
  const replaced = d.stats.whyReplaced > 0;
  return guardWithRecorded(
    guardFromCheck({
      feature: NEWS_GUARD_FEATURE, at: d.fetchedAt, detail: d.areaName, text: "",
      check: { ok: !replaced, unsupported: d.stats.figuresUnsupported }, accepted: !replaced, figuresChecked: d.stats.figuresChecked,
    }),
    d.recorded,
  );
}

async function search(areaName: string, country: NewsCountry, key: string, today: string, now: Date): Promise<SearchOutcome> {
  const apiKey = process.env.GEMINI_API_KEY ?? "";
  if (!geminiConfigured(apiKey)) return { ok: false, failure: NEWS_FAILURES.noKey() };
  let recorded: { at: string } | undefined;
  try {
    const res = await geminiFetch(
      NEWS_MODEL,
      "generateContent",
      {
        contents: [{ parts: [{ text: newsPrompt(areaName, country) }] }],
        tools: [{ googleSearch: {} }],
        // Low thinking: the search itself is the slow part, and long deliberation on top of it ran past the time limit.
        generationConfig: { temperature: 0.1, thinkingConfig: { thinkingLevel: "low" } },
      },
      { key: apiKey, signal: AbortSignal.timeout(NEWS_TIMEOUT_MS), replay: NEWS_FEATURE },
    );
    recorded = recordedFrom(res);
    if (isReplayMiss(res)) return { ok: false, failure: NEWS_FAILURES.replayMiss() };
    if (!res.ok) return { ok: false, failure: failureForStatus(res.status), recorded };
    const data = await res.json().catch(() => null);
    const candidate = data?.candidates?.[0];
    if (!candidate) return { ok: false, failure: { reason: "error", short: "empty answer", message: "The search returned no answer." }, recorded };
    // Thought parts carry no answer text; they keep their place so part indices match the API's.
    const parts: string[] = (Array.isArray(candidate.content?.parts) ? candidate.content.parts : []).map((p: any) => (p?.thought ? "" : typeof p?.text === "string" ? p.text : ""));
    const meta: NewsGroundingMetadata | null = candidate.groundingMetadata && typeof candidate.groundingMetadata === "object" ? candidate.groundingMetadata : null;
    // A recorded answer is judged against the time it was recorded, not against today.
    const parsed = parseGroundedNews(parts, meta, country, recorded ? new Date(recorded.at) : now);
    const searched = parsed.searchQueries.length > 0 || (Array.isArray(meta?.groundingChunks) && meta!.groundingChunks!.length > 0);
    if (!searched) return { ok: false, failure: NEWS_FAILURES.noSearch(), recorded };
    const html = meta?.searchEntryPoint?.renderedContent;
    return {
      ok: true,
      day: {
        version: NEWS_FILE_VERSION, rulesVersion: NEWS_RULES_VERSION, areaKey: key, areaName, country, day: today,
        fetchedAt: now.toISOString(), items: parsed.items, stats: parsed.stats, searchQueries: parsed.searchQueries,
        ...(typeof html === "string" && html.length > 0 && html.length <= 40_000 ? { searchSuggestionsHtml: html } : {}),
        ...(recorded ? { recorded } : {}),
      },
    };
  } catch (e: any) {
    const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
    return { ok: false, failure: timedOut ? NEWS_FAILURES.timeout(NEWS_TIMEOUT_MS / 1000) : NEWS_FAILURES.error(), recorded };
  }
}

const dayBack = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/**
 * Today's items for an area. `areaName` must already be a clean name (cleanAreaName in
 * lib/next/news.ts); the route checks it. `refresh` asks for a new search even when today's is saved.
 */
export async function newsWatch(req: { areaName: string; country: NewsCountry; refresh?: boolean }, opts: NewsWatchOptions = {}): Promise<NewsWatchResponse> {
  const now = opts.now ?? new Date();
  const { areaName, country } = req;
  const key = areaKey(areaName, country);
  const today = localDay(now, country);
  const store = { dir: opts.dir };
  const base = { areaName, country, day: today, limits: NEWS_LIMITS, rulesVersion: NEWS_RULES_VERSION };
  const served = (d: NewsDay, status: "fresh" | "cached" | "stale", extra: Partial<NewsWatchResponse> = {}): NewsWatchResponse => ({
    ...base, status, servedDay: d.day, fetchedAt: d.fetchedAt, items: d.items, stats: d.stats, searchQueries: d.searchQueries,
    ...(d.searchSuggestionsHtml ? { searchSuggestionsHtml: d.searchSuggestionsHtml } : {}),
    ...(d.recorded ? { recorded: d.recorded } : {}),
    ...extra,
  });

  const cached = await loadNewsDay(key, today, store);
  if (cached) {
    const refreshAfter = new Date(new Date(cached.fetchedAt).getTime() + NEWS_REFRESH_MIN_MS).toISOString();
    if (!req.refresh) return served(cached, "cached", { refreshAfter });
    if (now.getTime() < new Date(refreshAfter).getTime()) {
      return served(cached, "cached", { refreshAfter, notice: `Already searched today. A new search is allowed ${Math.ceil(NEWS_REFRESH_MIN_MS / 60_000)} minutes after the last one.` });
    }
  }

  // What to show when no new search can be made or the search fails.
  const fallBack = async (failure: NewsFailure, attempted: boolean, recorded?: { at: string }): Promise<NewsWatchResponse> => {
    const guard = attempted ? { guard: guardWithRecorded(guardWithoutModel({ feature: NEWS_GUARD_FEATURE, at: now, detail: areaName, reason: GUARD_REASON[failure.reason] }), recorded) } : {};
    const retryAt = new Date((lastFailure.get(key)?.at ?? now.getTime()) + NEWS_RETRY_AFTER_MS).toISOString();
    if (cached) return served(cached, "cached", { failure, refreshAfter: retryAt, notice: `Showing today's earlier search; the new search failed: ${failure.short}`, ...guard });
    const earlier = await latestNewsDay(key, dayBack(today, 1), dayBack(today, NEWS_MAX_STALE_DAYS), store);
    if (earlier) return served(earlier, "stale", { failure, refreshAfter: retryAt, notice: staleNotice(earlier.day, today, failure), ...guard });
    return { ...base, status: "unavailable", items: [], searchQueries: [], failure, refreshAfter: retryAt, notice: `Today's fetch failed: ${failure.short}. Nothing from the last ${NEWS_MAX_STALE_DAYS} days is saved for this area.`, ...guard };
  };

  const failed = lastFailure.get(key);
  if (failed && now.getTime() - failed.at < NEWS_RETRY_AFTER_MS) return fallBack(failed.failure, false);

  let run = inFlight.get(key);
  if (!run) {
    const utcDay = now.toISOString().slice(0, 10);
    if (searchCount.day !== utcDay) searchCount = { day: utcDay, n: 0 };
    if (searchCount.n >= NEWS_MAX_SEARCHES_PER_DAY) {
      return fallBack({ reason: "quota", short: "this server's daily search limit is reached", message: `This server makes at most ${NEWS_MAX_SEARCHES_PER_DAY} news searches a day, and that limit is reached.` }, false);
    }
    searchCount.n++;
    run = search(areaName, country, key, today, now).finally(() => inFlight.delete(key));
    inFlight.set(key, run);
  }
  const outcome = await run;
  if (outcome.ok === false) {
    lastFailure.set(key, { at: now.getTime(), failure: outcome.failure });
    return fallBack(outcome.failure, true, outcome.recorded);
  }
  lastFailure.delete(key);
  // A failure to save does not hide the answer; the next open simply searches again.
  await saveNewsDay(outcome.day, store).catch((e) => console.warn(`[news] ${key}: not saved: ${e instanceof Error ? e.message : String(e)}`));
  return served(outcome.day, "fresh", {
    refreshAfter: new Date(now.getTime() + NEWS_REFRESH_MIN_MS).toISOString(),
    guard: guardFor(outcome.day),
    ...(outcome.day.items.length === 0 ? { notice: `The search for ${shortDay(today)} found no item that passed the checks.` } : {}),
  });
}
