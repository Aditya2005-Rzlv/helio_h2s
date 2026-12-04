"use client";

// A map in words, for pages outside the planning workspace. The page passes what its map shows
// (lib/next/mapWords.ts); this renders it as a region that is always in the page for assistive
// technology and is shown on screen when "Describe the map" is pressed or keyboard focus moves
// into it. A change to the summary is announced once. `PageSkipLinks` adds the links that jump
// to this region and to the page's main parts.
//
// Not tested with a screen reader or with blind or low-vision users, and not a conformance claim.

import { useEffect, useRef, useState } from "react";
import { useAnnounce } from "@/lib/next/a11y";
import { mapAnnouncement, type MapWords } from "@/lib/next/mapWords";
import SkipLinks, { type SkipLink } from "./SkipLinks";

export const MAP_WORDS_ID = "map-in-words";

export function PageSkipLinks({ links = [] }: { links?: SkipLink[] }) {
  return <SkipLinks links={[...links, { target: MAP_WORDS_ID, label: "Skip to the map description" }]} />;
}

export default function MapInWords({ title, words, onSelect, className, light = false }: { title: string; words: MapWords; onSelect?: (id: string) => void; className?: string; light?: boolean }) {
  const [shown, setShown] = useState(false);
  const [focusInside, setFocusInside] = useState(false);
  const { message, announce, liveProps } = useAnnounce();

  const before = useRef<string | null>(null);
  useEffect(() => {
    const line = mapAnnouncement(before.current, words.summary);
    before.current = words.summary;
    if (!line) return;
    // Sliders change the summary many times a second; say only where it settles.
    const t = setTimeout(() => announce(line), 1200);
    return () => clearTimeout(t);
  }, [words.summary, announce]);

  const row = "block w-full rounded-[4px] border border-white/15 px-2 py-1.5 text-left leading-snug";
  return (
    <div className={className}>
      <button type="button" aria-pressed={shown} aria-controls={MAP_WORDS_ID} onClick={() => setShown((v) => !v)} className={`rounded-[4px] border px-2.5 py-1 text-[12px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-300 ${light ? "border-white/25 bg-black/60 text-white" : "border-white/20 text-white/85 hover:bg-white/10"}`}>
        {shown ? "Hide map description" : "Describe the map"}
      </button>
      <div {...liveProps} className="sr-only">{message}</div>
      <section
        id={MAP_WORDS_ID}
        tabIndex={-1}
        aria-label={title}
        onFocus={() => setFocusInside(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusInside(false);
        }}
        className={shown || focusInside ? "mt-2 max-h-[60vh] w-[min(420px,calc(100vw-2rem))] overflow-y-auto rounded-[6px] border border-white/15 bg-[#0b0e13]/95 p-3 text-[12px] text-white/85" : "sr-only"}
      >
        <h2 className="text-[13px] font-semibold text-white">Map description</h2>
        <p className="mt-1 leading-snug">{words.summary}</p>
        {words.facts && words.facts.length > 0 && (
          <ul className="mt-2 space-y-0.5">
            {words.facts.map((f) => <li key={f.name}>{f.name}: <span className="text-white">{f.value}</span></li>)}
          </ul>
        )}
        {words.items.length > 0 && (
          <>
            {words.itemsTitle && <h3 className="mt-3 text-[12px] font-semibold text-white">{words.itemsTitle}</h3>}
            <ul className="mt-1.5 space-y-1.5">
              {words.items.map((it) => {
                const body = (
                  <>
                    <span className="block text-white">{it.label}{it.selected ? " (selected)" : ""}</span>
                    {it.detail && <span className="block text-[11px] text-white/70">{it.detail}</span>}
                  </>
                );
                return (
                  <li key={it.id}>
                    {it.selectable && onSelect ? (
                      <button type="button" aria-pressed={!!it.selected} onClick={() => onSelect(it.id)} className={`${row} hover:border-white/40 ${it.selected ? "border-teal-300/70 bg-teal-300/10" : ""}`}>{body}</button>
                    ) : (
                      <div className={row}>{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
            {words.more ? <p className="mt-1.5 text-[11px] text-white/55">{words.more.toLocaleString("en-US")} more are on the map and not listed here.</p> : null}
          </>
        )}
        {words.note && <p className="mt-3 text-[10.5px] leading-snug text-white/55">{words.note}</p>}
      </section>
    </div>
  );
}
