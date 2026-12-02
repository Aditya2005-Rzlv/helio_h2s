"use client";

// Inject future shocks — they hit baseline AND scenario, so the question the
// panel answers is: "does my plan still deliver under disruption?"

import { ExternalLink, Newspaper, Zap } from "lucide-react";
import newsEvents from "@/data/next/news_events.json";
import { SHOCK_PRESETS, type Shock } from "@/lib/compass/flow/scenario";

interface ActiveShock {
  presetId: string;
  startYear: number;
  /** A fully specified shock (e.g. today's measured haze) instead of a preset. */
  custom?: Shock;
}

interface Props {
  active: ActiveShock[];
  onChange: (next: ActiveShock[]) => void;
  startYear: number;
  endYear: number;
  /** City whose recent announcements are offered. */
  city?: string;
  /** Adds a fare change to the plan. Without it, fare announcements are not offered. */
  onFareChange?: (percent: number, year: number, label: string) => void;
  /** Labels of changes already in the plan, to show which announcements are in. */
  planLabels?: string[];
}

type NewsAction = { type: "fare_change"; percent: number; year: number } | { type: "shock"; shock: Omit<Shock, "startYear">; year: number; setting?: string };
interface NewsEvent { id: string; city: string; headline: string; detail: string; date: string; source: string; url: string; action: NewsAction }
const NEWS = (newsEvents as unknown as { events: NewsEvent[] }).events;
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function shocksFromActive(active: ActiveShock[]): Shock[] {
  return active
    .map((a) => {
      if (a.custom) return a.custom;
      const p = SHOCK_PRESETS.find((x) => x.id === a.presetId);
      return p ? p.make(a.startYear) : null;
    })
    .filter((s): s is Shock => s !== null);
}

export default function ShockPanel({ active, onChange, startYear, endYear, city = "singapore", onFareChange, planLabels = [] }: Props) {
  const news = NEWS.filter((n) => n.city === city && (n.action.type === "shock" || !!onFareChange));
  const newsOn = (n: NewsEvent) => (n.action.type === "shock" ? active.some((a) => a.presetId === `news_${n.id}`) : planLabels.includes(n.headline));
  const applyNews = (n: NewsEvent) => {
    if (n.action.type === "fare_change") {
      if (!newsOn(n)) onFareChange?.(n.action.percent, n.action.year, n.headline);
      return;
    }
    const id = `news_${n.id}`;
    onChange(newsOn(n) ? active.filter((a) => a.presetId !== id) : [...active, { presetId: id, startYear: n.action.year, custom: { ...n.action.shock, startYear: n.action.year } as Shock }]);
  };
  const toggle = (presetId: string, defaultYear: number) => {
    const found = active.find((a) => a.presetId === presetId);
    onChange(
      found
        ? active.filter((a) => a.presetId !== presetId)
        : [...active, { presetId, startYear: defaultYear }]
    );
  };

  const setYear = (presetId: string, year: number) =>
    onChange(active.map((a) => (a.presetId === presetId ? { ...a, startYear: year, custom: a.custom ? { ...a.custom, startYear: year } : undefined } : a)));

  return (
    <div className="glass rounded-2xl p-3 w-[290px]">
      <div className="flex items-center gap-1 text-[9.5px] uppercase tracking-wide text-white/40 mb-1.5">
        <Zap size={10} className="text-solar-300" /> Inject shocks · resilience test
      </div>
      {news.length > 0 && (
        <div className="mb-2 space-y-1">
          <div className="flex items-center gap-1 text-[9.5px] uppercase tracking-wide text-white/40"><Newspaper size={10} className="text-signal-300" /> In the news</div>
          {news.map((n) => {
            const on = newsOn(n);
            return (
              <div key={n.id} className={`rounded-lg border px-2 py-1.5 ${on ? "border-rose-400/50 bg-rose-400/10" : "border-white/10 bg-white/[0.03]"}`}>
                <button type="button" onClick={() => applyNews(n)} aria-pressed={on} className="w-full text-left">
                  <div className={`text-[11px] ${on ? "text-rose-200" : "text-white/80"}`}>{n.headline}</div>
                  <div className="text-[9.5px] leading-snug text-white/45">{n.detail}</div>
                  {n.action.type === "shock" && n.action.setting && <div className="text-[9.5px] leading-snug text-white/45">{n.action.setting}</div>}
                  <div className="mt-0.5 text-[9.5px] text-white/55">{on ? (n.action.type === "fare_change" ? "In the plan. Remove it from the plan list." : "In the model. Click to take it out.") : n.action.type === "fare_change" ? "Click to add it to the plan and see how people respond." : "Click to put it in the model."}</div>
                </button>
                <a href={n.url} target="_blank" rel="noopener noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-[9.5px] text-signal-300 underline decoration-signal-300/40 underline-offset-2">
                  {n.source}, {day(n.date)} <ExternalLink size={9} aria-hidden /><span className="sr-only">(opens in a new tab)</span>
                </a>
              </div>
            );
          })}
        </div>
      )}
      <div className="space-y-1">
        {SHOCK_PRESETS.map((p) => {
          const a = active.find((x) => x.presetId === p.id);
          return (
            <div
              key={p.id}
              className={`rounded-lg border px-2 py-1.5 transition-colors ${
                a ? "border-rose-400/50 bg-rose-400/10" : "border-white/10 bg-white/[0.03]"
              }`}
            >
              <button onClick={() => toggle(p.id, p.defaultYear)} className="w-full text-left">
                <div className={`text-[11px] ${a ? "text-rose-200" : "text-white/75"}`}>{p.label}</div>
                <div className="text-[9px] text-white/40 leading-snug">{p.hint}</div>
              </button>
              {a && (
                <div className="flex items-center gap-2 mt-1">
                  <span className="text-[9px] text-white/45">starts</span>
                  <input
                    type="range"
                    min={startYear}
                    max={endYear - 1}
                    value={a.startYear}
                    onChange={(e) => setYear(p.id, Number(e.target.value))}
                    className="flex-1 accent-[#f43f5e]"
                  />
                  <span className="text-[10px] text-rose-300 w-9 text-right">{a.startYear}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export type { ActiveShock };
