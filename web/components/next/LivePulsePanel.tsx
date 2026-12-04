"use client";

// Live public opinion: runs a web search for recent public discussion of the kinds of change in
// the plan and shows what people are saying, with the links the search returned and the time it
// ran. A sample of discussion, not a poll; the panel says so.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, Loader2, MessagesSquare, RefreshCw } from "lucide-react";
import { Label } from "@/components/v2/ui";
import { PULSE_TOPICS, pulseTopics, type PulseResult } from "@/lib/next/pulse";

const STANCE: Record<string, { word: string; cls: string }> = {
  for: { word: "In favour", cls: "text-signal-300 border-signal-300/30" },
  against: { word: "Against", cls: "text-risk-300 border-risk-400/30" },
  mixed: { word: "Mixed", cls: "text-warn-300 border-warn-400/30" },
};
const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export default function LivePulsePanel({ areaName, country, kinds }: { areaName: string; country: "sg" | "th" | "in" | "vn"; kinds: string[] }) {
  const topics = useMemo(() => pulseTopics(kinds), [kinds]);
  const topicKey = topics.join(",");
  const [data, setData] = useState<PulseResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = useCallback(async (refresh: boolean) => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/next/pulse", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ areaName, country, kinds: topicKey.split(","), refresh }) });
      const d = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
      if (d.error) setError(d.error);
      else setData(d as PulseResult);
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  }, [areaName, country, topicKey]);

  useEffect(() => {
    setData(null);
    run(false);
  }, [run]);

  return (
    <section aria-label="Public opinion, live" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label><span className="flex items-center gap-1.5"><MessagesSquare size={12} aria-hidden /> What people are saying now</span></Label>
        <button type="button" onClick={() => run(true)} disabled={busy} className="v2-btn !h-7 !px-2 text-[11px]" aria-busy={busy}>
          {busy ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <RefreshCw size={12} aria-hidden />} Search again
        </button>
      </div>
      <p className="text-[11px] text-white/55">About {topics.map((t) => PULSE_TOPICS[t]).join("; ")} in {areaName}.</p>
      <div aria-live="polite">
        {busy && !data && <p className="text-[11.5px] text-white/60">Searching public discussion…</p>}
        {error && <p className="rounded-[4px] border border-warn-400/25 bg-warn-400/[0.08] px-2 py-1.5 text-[11.5px] text-warn-300">{error} Nothing is shown rather than something old.</p>}
        {data && (
          <div className="space-y-2">
            <p className="mono text-[10px] text-white/45">Searched {when(data.checkedAt)}{(data as { recorded?: { at?: string } }).recorded?.at ? " · recorded response" : data.cached ? " · kept for 20 minutes" : " · just now"}</p>
            {data.widenedTo && <p className="rounded-[4px] border border-warn-400/25 bg-warn-400/[0.08] px-2 py-1 text-[11.5px] text-warn-300">Nothing recent was found about {areaName} by name, so this is the discussion across {data.widenedTo}.</p>}
            {data.overall && <p className="text-[12px] text-white/85">{data.overall}</p>}
            {data.points.length === 0 && <p className="text-[11.5px] text-white/60">The search found no recent public discussion on these topics here.</p>}
            <ul className="space-y-1.5">
              {data.points.map((p, i) => (
                <li key={i} className="rounded-[4px] border border-line bg-white/[0.03] px-2 py-1.5">
                  <div className="flex items-center gap-1.5 text-[10px]">
                    <span className={`rounded-[3px] border px-1 py-px ${STANCE[p.stance].cls}`}>{STANCE[p.stance].word}</span>
                    <span className="text-white/45">{PULSE_TOPICS[p.topic]} · {p.where}</span>
                  </div>
                  <p className="mt-1 text-[11.5px] leading-snug text-white/80">{p.view}</p>
                </li>
              ))}
            </ul>
            {data.sources.length > 0 && (
              <div>
                <p className="text-[10.5px] text-white/50">Pages the search read</p>
                <ul className="mt-1 flex flex-wrap gap-1">
                  {data.sources.map((s) => (
                    <li key={s.url}>
                      <a href={s.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 rounded-[3px] border border-line px-1.5 py-0.5 text-[10.5px] text-white/65 hover:text-white">
                        {s.title} <ExternalLink size={10} aria-hidden /><span className="sr-only"> (opens in a new tab)</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-[10px] text-white/40">{data.label}</p>
          </div>
        )}
      </div>
    </section>
  );
}
