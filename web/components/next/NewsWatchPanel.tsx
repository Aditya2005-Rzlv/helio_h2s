"use client";

// News watch: today's press items for the area, each tied to something HELIOS can test.
// A language model with web search reads the press; fixed rules (lib/next/news.ts) decide what is
// kept and which test an item is tied to; the person decides whether to test it. Pressing
// "Test this in HELIOS" hands the test to the caller through `onTest`. Nothing is applied here.
// Everything that came from the web is shown as text.

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, FlaskConical, Loader2, Newspaper, RefreshCw } from "lucide-react";
import { Label } from "@/components/v2/ui";
import { recordGuard } from "@/lib/next/guardLog";
import { NEWS_LIMITS, NEWS_MAX_AGE_DAYS, NO_MATCH, reviveItem, shortDay, type NewsCountry, type NewsFailure, type NewsItem, type NewsMapping } from "@/lib/next/news";
import RecordedTag, { readRecorded, type RecordedMark } from "./RecordedTag";

export type { NewsMapping } from "@/lib/next/news";

export interface NewsWatchPanelProps {
  areaName: string;
  country: NewsCountry;
  /** Called when the person presses "Test this in HELIOS" on an item. Without it the items are shown with no button. */
  onTest?: (m: NewsMapping) => void;
}

interface Watch {
  status: "fresh" | "cached" | "stale" | "unavailable";
  day: string;
  servedDay?: string;
  fetchedAt?: string;
  items: NewsItem[];
  dropped: number;
  failure?: Pick<NewsFailure, "reason" | "message">;
  notice?: string;
  searchSuggestionsHtml?: string;
  recorded: RecordedMark | null;
  limits: string[];
}

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-signal-300";
const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** The route's answer, read field by field. Items are checked again by the same rules the server used. */
function readWatch(data: any, country: NewsCountry): Watch | null {
  const status = (["fresh", "cached", "stale", "unavailable"] as const).find((s) => s === data?.status);
  if (!status || typeof data.day !== "string") return null;
  const s = data.stats ?? {};
  return {
    status,
    day: data.day,
    ...(typeof data.servedDay === "string" ? { servedDay: data.servedDay } : {}),
    ...(typeof data.fetchedAt === "string" && !Number.isNaN(new Date(data.fetchedAt).getTime()) ? { fetchedAt: data.fetchedAt } : {}),
    items: (Array.isArray(data.items) ? data.items : []).map((i: unknown) => reviveItem(i, country)).filter((i: NewsItem | null): i is NewsItem => !!i),
    dropped: count(s.droppedNoSource) + count(s.droppedUndated) + count(s.droppedOld) + count(s.droppedMalformed) + count(s.droppedDuplicate),
    ...(data.failure && typeof data.failure.message === "string" ? { failure: { reason: data.failure.reason, message: text(data.failure.message, 300) } } : {}),
    ...(typeof data.notice === "string" && data.notice ? { notice: text(data.notice, 300) } : {}),
    ...(typeof data.searchSuggestionsHtml === "string" && data.searchSuggestionsHtml ? { searchSuggestionsHtml: data.searchSuggestionsHtml } : {}),
    recorded: readRecorded(data.recorded),
    limits: Array.isArray(data.limits) ? data.limits.filter((l: unknown): l is string => typeof l === "string").map((l: string) => text(l, 400)) : [],
  };
}

function SourceLink({ url, name }: { url: string; name: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={`inline-flex items-baseline gap-1 text-signal-300 underline decoration-signal-300/40 underline-offset-2 hover:text-signal-200 ${FOCUS}`}>
      <span className="break-all">{name}</span>
      <ExternalLink size={10} aria-hidden className="shrink-0 self-center" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

export default function NewsWatchPanel({ areaName, country, onTest }: NewsWatchPanelProps) {
  const [watch, setWatch] = useState<Watch | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; label: string } | null>(null);
  // Only the answer to the latest request is shown.
  const latest = useRef(0);

  const load = useCallback(async (refresh: boolean) => {
    const ticket = ++latest.current;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/next/news", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ areaName, country, ...(refresh ? { refresh: true } : {}) }) });
      const data = await res.json().catch(() => null);
      if (ticket !== latest.current) return;
      const read = res.ok ? readWatch(data, country) : null;
      if (!read) throw new Error(typeof data?.error === "string" ? data.error.slice(0, 200) : `the server answered HTTP ${res.status}`);
      // The number check is logged once, for the request that ran the search.
      if (data.guard) recordGuard(data.guard);
      setWatch(read);
    } catch (e) {
      if (ticket === latest.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (ticket === latest.current) setBusy(false);
    }
  }, [areaName, country]);

  useEffect(() => {
    setWatch(null);
    setSent(null);
    void load(false);
    return () => {
      latest.current++;
    };
  }, [load]);

  const test = (item: NewsItem) => {
    if (!item.mapping || !onTest) return;
    onTest(item.mapping);
    setSent({ id: item.id, label: item.mapping.label });
  };

  const stale = watch?.status === "stale";
  const limits = watch?.limits.length ? watch.limits : NEWS_LIMITS;

  return (
    <section className="v2-panel space-y-3 p-3" aria-label={`News watch for ${areaName}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Label className="flex items-center gap-1.5"><Newspaper size={12} className="text-signal-300" aria-hidden /> News watch</Label>
          <h3 className="mt-1 truncate text-[12.5px] text-white">{areaName}</h3>
        </div>
        <button type="button" className={`v2-btn ${FOCUS}`} disabled={busy} onClick={() => void load(true)} aria-label={`Search the press again for ${areaName}`}>
          <RefreshCw size={12} aria-hidden className={busy ? "animate-spin motion-reduce:animate-none" : ""} /> Refresh
        </button>
      </div>

      <div className="flex items-start gap-1.5 rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5 text-[11px] leading-snug text-white/75">
        <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn-300" aria-hidden />
        <span><strong className="font-semibold text-white">A press scan, not an official alert feed.</strong> One web search a day, items from the last {NEWS_MAX_AGE_DAYS} days. For warnings, follow the responsible agency.</span>
      </div>

      <div role="status" aria-live="polite" className="space-y-1">
        {busy && (
          <p className="flex items-center gap-1.5 text-[11.5px] text-white/60">
            <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> {watch ? "Checking for a newer search…" : "Reading today's press for this area. The first search of the day takes up to 25 seconds."}
          </p>
        )}
        {watch?.fetchedAt && !busy && (
          <p className="mono flex flex-wrap items-center gap-x-2 text-[10px] text-white/45">
            <span>{stale && watch.servedDay ? `Fetched ${shortDay(watch.servedDay, watch.day)} (not today)` : `Fetched ${when(watch.fetchedAt)}`}</span>
            <RecordedTag recorded={watch.recorded} />
          </p>
        )}
        {sent && <p className="text-[11px] leading-snug text-signal-300">Sent to HELIOS: {sent.label}.</p>}
      </div>

      {error && (
        <p role="alert" className="text-[11.5px] leading-snug text-red-300">The news watch did not load: {error}</p>
      )}

      {watch?.notice && !busy && (
        <p className={`rounded-[4px] border px-2 py-1.5 text-[11px] leading-snug ${watch.failure ? "border-warn-300/40 bg-warn-300/[0.06] text-warn-300" : "border-line text-white/60"}`}>
          {watch.notice}
          {watch.failure && <span className="mt-0.5 block text-white/60">{watch.failure.message}</span>}
        </p>
      )}

      {watch && watch.items.length === 0 && !busy && !error && (
        <p className="text-[11.5px] leading-snug text-white/55">
          {watch.status === "unavailable"
            ? "There are no items to show. Try Refresh later."
            : `No item from the last ${NEWS_MAX_AGE_DAYS} days passed the checks for this area. That does not mean nothing happened.`}
        </p>
      )}

      {watch && watch.items.length > 0 && (
        <ul className="space-y-2" aria-label={`Press items for ${areaName}`}>
          {watch.items.map((item) => (
            <li key={item.id} className="space-y-1.5 rounded-[4px] border border-line p-2.5">
              <div className="text-[12.5px] leading-snug text-white [overflow-wrap:anywhere]">{item.headline}</div>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[10.5px] text-white/55">
                <SourceLink url={item.sourceUrl} name={item.sourceName} />
                {item.otherSources?.map((s) => <SourceLink key={s.url} url={s.url} name={s.name} />)}
                <span className="mono text-white/45">dated {shortDay(item.date, watch.day)}</span>
                <span className="rounded-[3px] border border-line px-1 py-[1px] text-white/60">{item.categoryLabel}</span>
              </div>
              <p className="text-[11.5px] leading-snug text-white/75 [overflow-wrap:anywhere]">
                <span className="text-white/45">Why it matters: </span>{item.why}
                {item.whySource === "code" && <span className="mt-0.5 block text-[10px] text-white/45">Written by code: the model&apos;s sentence gave a figure that the sourced text does not contain.</span>}
              </p>
              {item.mapping ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-1.5">
                  <span className="min-w-0 text-[11px] leading-snug text-white/65"><span className="text-white/45">Matching test: </span>{item.mapping.label}</span>
                  {onTest && (
                    <button type="button" className={`v2-btn shrink-0 ${FOCUS}`} data-active={sent?.id === item.id} onClick={() => test(item)} aria-label={`Test this in HELIOS: ${item.mapping.label}. Item: ${item.headline}`}>
                      <FlaskConical size={12} aria-hidden /> Test this in HELIOS
                    </button>
                  )}
                </div>
              ) : (
                <p className="border-t border-line pt-1.5 text-[11px] leading-snug text-white/50">
                  {NO_MATCH}.{item.noMatchReason && item.noMatchReason !== NO_MATCH ? ` ${item.noMatchReason}` : ""}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      {watch && watch.dropped > 0 && !busy && (
        <p className="text-[10.5px] leading-snug text-white/45">
          {watch.dropped} line{watch.dropped === 1 ? "" : "s"} from the search {watch.dropped === 1 ? "was" : "were"} left out: no source link from the search service, no readable date, older than {NEWS_MAX_AGE_DAYS} days, or a repeat.
        </p>
      )}

      {watch?.searchSuggestionsHtml && (
        <div>
          <h4 className="text-[11px] uppercase tracking-wider text-white/45">Search suggestions from Google</h4>
          {/* Shown as the search service provides it. Sandboxed: no scripts, links open in a new tab. */}
          <iframe title={`Google Search suggestions for the ${areaName} news watch`} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={watch.searchSuggestionsHtml} className="mt-1 h-[64px] w-full rounded-[4px] border border-line bg-white" />
        </div>
      )}

      <details className="text-[10.5px] leading-snug text-white/55">
        <summary className={`cursor-pointer text-[11px] uppercase tracking-wider text-white/45 ${FOCUS}`}>Limits of this scan</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">{limits.map((l, i) => <li key={i}>{l}</li>)}</ul>
      </details>
    </section>
  );
}
