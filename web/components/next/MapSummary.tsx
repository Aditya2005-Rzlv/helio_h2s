"use client";

// The map in words. The 3D map is a canvas: a screen reader gets nothing from it. This region lists
// what the map shows, from the same data the map is drawn from: each change in the plan (what it
// is, where it is in words, how big, when it is built, whether it is built in the year shown), then
// the headline modelled results. Each change is a button that selects it, as clicking it on the
// map does.
//
// It is in the page for assistive technology at all times. On screen it is hidden until
// "Describe the map" is pressed, or until keyboard focus moves into it. A change to the plan is
// announced in one line ("Added: Solar panels on Jem. 3 changes in the plan.").
//
// Written against the rules in lib/next/audioDescription.ts. Not tested with a screen reader or with
// blind or low-vision users, and not a conformance claim.

import { useEffect, useMemo, useRef, useState } from "react";
import type { ScenarioResult, WorldModifier } from "@/lib/compass/world/types";
import { useAnnounce } from "@/lib/next/a11y";
import { planChangeAnnouncement, planInWords, type AdPlace } from "@/lib/next/audioDescription";
import { STATUS_TEXT, type PlanResult } from "@/lib/next/feasibility";
import type { LngLat } from "@/lib/next/geo";
import { tourFacts } from "@/lib/next/tour";

export const MAP_SUMMARY_ID = "map-description";

export interface MapSummaryProps {
  areaName: string;
  /** [longitude, latitude] of the area's centre: locations are given from here. */
  areaCentre: LngLat;
  modifiers: WorldModifier[];
  /** The simulation year the map is showing. */
  year: number;
  selectedId: string | null;
  /** Select a change (the same as clicking it on the map). */
  onSelect: (id: string | null) => void;
  /** Named places in the area; each change is located against the nearest one. */
  places?: AdPlace[];
  /** Modelled results, if the plan has been simulated. */
  result?: ScenarioResult | null;
  /** Feasibility screen result, if it has run. */
  feasibility?: PlanResult | null;
  /** Position of the visible toggle and panel. */
  className?: string;
}

export default function MapSummary({ areaName, areaCentre, modifiers, year, selectedId, onSelect, places, result, feasibility, className }: MapSummaryProps) {
  const [shown, setShown] = useState(false);
  // Keyboard focus inside the region shows it, so focus is never on something that cannot be seen.
  const [focusInside, setFocusInside] = useState(false);
  const { message, announce, liveProps } = useAnnounce();

  const [lng, lat] = areaCentre;
  const feasibilityWords = useMemo(() => {
    if (!feasibility) return undefined;
    const out: Record<string, string> = {};
    for (const r of feasibility.results) out[r.modifierId] = STATUS_TEXT[r.status];
    return out;
  }, [feasibility]);
  const items = useMemo(
    () => planInWords({ areaName, areaCentre: [lng, lat], modifiers, year, places, feasibility: feasibilityWords }),
    [areaName, lng, lat, modifiers, year, places, feasibilityWords]
  );
  const results = useMemo(() => (result && modifiers.length ? tourFacts({ areaName, modifiers, summary: result.summary }).results : []), [result, modifiers, areaName]);

  // Announce what changed in the plan, once per change, not on the first render.
  const before = useRef<Pick<WorldModifier, "id" | "label">[] | null>(null);
  useEffect(() => {
    const now = modifiers.map((m) => ({ id: m.id, label: m.label }));
    if (before.current) {
      const line = planChangeAnnouncement(before.current, now);
      if (line) announce(line);
    }
    before.current = now;
  }, [modifiers, announce]);

  // Announce new results once they arrive, so a run does not finish in silence.
  const resultLine = results.length ? `Results updated. ${results.slice(0, 2).map((r) => `${r.name}: ${r.value}`).join(". ")}.` : "";
  const saidResult = useRef("");
  useEffect(() => {
    if (!resultLine || resultLine === saidResult.current) return;
    saidResult.current = resultLine;
    const t = setTimeout(() => announce(resultLine), 1500);
    return () => clearTimeout(t);
  }, [resultLine, announce]);

  const built = items.filter((i) => i.status === "built").length;
  const selected = items.find((i) => i.id === selectedId) ?? null;
  const n = items.length;

  return (
    <div className={className}>
      <button type="button" className="v2-btn" aria-pressed={shown} aria-controls={MAP_SUMMARY_ID} onClick={() => setShown((v) => !v)}>
        {shown ? "Hide map description" : "Describe the map"}
      </button>
      <div {...liveProps} className="sr-only" data-map-summary-live>
        {message}
      </div>
      <section
        id={MAP_SUMMARY_ID}
        tabIndex={-1}
        aria-label={`Map description: ${areaName} in ${year}`}
        onFocus={() => setFocusInside(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusInside(false);
        }}
        className={shown || focusInside ? "v2-panel mt-2 max-h-[60vh] w-[min(380px,calc(100vw-2rem))] overflow-y-auto p-3 text-[12px] text-white/85 v2-scroll" : "sr-only"}
      >
        <h2 className="text-[13px] font-semibold text-white">Map description</h2>
        <p className="mt-1 leading-snug">
          {n === 0
            ? `The map shows ${areaName} in ${year}. No changes are drawn on it yet.`
            : `The map shows ${areaName} in ${year} with ${n} planned ${n === 1 ? "change" : "changes"}: ${built} drawn as built, ${n - built} drawn as dashed outlines because ${n - built === 1 ? "it is" : "they are"} not built yet in ${year}.`}
          {selected ? ` Selected: ${selected.label}.` : ""}
        </p>

        {n > 0 && (
          <>
            <h3 className="mt-3 text-[12px] font-semibold text-white">Changes in the plan</h3>
            <p className="text-[11px] text-white/55">Each one is a button that selects the change on the map.</p>
            <ol className="mt-1.5 space-y-1.5">
              {items.map((it, i) => (
                <li key={it.id}>
                  <button
                    type="button"
                    aria-pressed={selectedId === it.id}
                    onClick={() => onSelect(selectedId === it.id ? null : it.id)}
                    className={`block w-full rounded-[4px] border px-2 py-1.5 text-left leading-snug ${selectedId === it.id ? "border-signal-300/70 bg-signal-400/10" : "border-line hover:border-white/30"}`}
                  >
                    <span className="block text-white">
                      {i + 1}. {it.label}
                      {selectedId === it.id ? " (selected)" : ""}
                    </span>
                    <span className="block text-[11px] text-white/70">
                      {it.kind}, {it.size}. {it.location}. {it.status === "built" ? `Built in ${it.builtYear}.` : `Planned for ${it.builtYear}; not built in ${year}.`}
                      {it.feasibility ? ` Feasibility screen: ${it.feasibility}.` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </>
        )}

        <h3 className="mt-3 text-[12px] font-semibold text-white">Headline results</h3>
        {results.length > 0 ? (
          <ul className="mt-1 space-y-0.5">
            {results.map((r) => (
              <li key={r.name}>
                {r.name}: <span className="text-white">{r.value}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-white/70">{n === 0 ? "There are no results until a change is drawn." : "This plan has not been simulated yet, so there are no results."}</p>
        )}
        {feasibility && n > 0 && <p className="mt-1">Feasibility screen: {feasibility.summary.replace(/\.$/, "")}.</p>}

        <p className="mt-3 text-[10.5px] leading-snug text-white/55">
          Distances and directions are measured from the centre of {areaName}{places && places.length ? " and from the nearest named place" : ""}; sizes are measured from each drawn shape. Results are modelled, not measured. This description has not been tested with blind or low-vision users or with a screen reader.
        </p>
      </section>
    </div>
  );
}
