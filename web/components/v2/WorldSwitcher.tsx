"use client";

// One menu to move between places and between the questions the engine answers. It is the same
// menu on every page, so nothing is reachable only from the home page.
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, Globe2 } from "lucide-react";
import { flightHref } from "@/lib/next/walkthrough";

/** Which country a page belongs to, by the start of its address. Codes are those of lib/cities.ts. */
const COUNTRY_OF: [string, string][] = [["/sg", "SG"], ["/bangkok", "TH"], ["/india", "IN"], ["/hanoi", "VN"]];

interface Entry { href: string; label: string; hint: string; code?: string }
const PLACES: Entry[] = [
  { href: "/sg", label: "Singapore", code: "SG", hint: "Streets, buildings and travel in 55 planning areas" },
  { href: "/bangkok", label: "Thailand", code: "TH", hint: "Rooftops, the Hat Yai flood, and travel in Bangkok" },
  { href: "/india", label: "India", code: "IN", hint: "Cities, food supply, the Kerala flood, and travel" },
  { href: "/hanoi", label: "Vietnam", code: "VN", hint: "EV charging and travel in Hanoi" },
];
const QUESTIONS: Entry[] = [
  { href: "/bangkok?layer=flood", label: "Floods", hint: "Where water goes, what it does to food, and what people do" },
  { href: "/india?layer=food", label: "Food supply", hint: "Prices, shortages and where to send stock" },
  { href: "/india?layer=travel", label: "City travel", hint: "How people switch when fares, fuel or new lines change" },
  { href: "/evidence", label: "What the numbers rest on", hint: "Checks against measured events, and the sources" },
  { href: "/sg/rules", label: "Rules desk", hint: "Compliance rules drafted from policy documents, for a person to approve" },
  { href: "/sg/open", label: "Open sources", hint: "Every open dataset and tool this is built from" },
];

export default function WorldSwitcher({ current, className = "" }: { current: string; className?: string }) {
  const [open, setOpen] = useState(false);
  // The menu is placed against the window, so a header that clips its contents cannot cut it off.
  const [at, setAt] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [open]);

  const group = (title: string, entries: Entry[]) => (
    <div className="py-1">
      <div className="px-3 pb-1 pt-1.5 text-[10px] uppercase tracking-wide text-white/40">{title}</div>
      {entries.map((e) => {
        const here = e.label === current;
        return (
          <Link key={e.href} href={e.href} onClick={(ev) => {
            setOpen(false);
            // Moving to another country flies there on the globe; everything else is a page change.
            const from = COUNTRY_OF.find(([prefix]) => window.location.pathname === prefix || window.location.pathname.startsWith(prefix + "/"))?.[1];
            if (e.code && from && from !== e.code && !ev.metaKey && !ev.ctrlKey) {
              ev.preventDefault();
              window.location.assign(flightHref(from, e.code, e.href));
            }
          }} aria-current={here ? "page" : undefined} className={`block px-3 py-1.5 hover:bg-white/[0.06] focus-visible:bg-white/[0.06] focus-visible:outline-none ${here ? "bg-white/[0.04]" : ""}`}>
            <div className={`text-[12.5px] ${here ? "text-signal-300" : "text-white/90"}`}>{e.label}{here ? " · you are here" : ""}</div>
            <div className="text-[11px] leading-snug text-white/50">{e.hint}</div>
          </Link>
        );
      })}
    </div>
  );

  return (
    <div ref={box} className={`relative shrink-0 ${className}`}>
      <button
        ref={button}
        type="button"
        onClick={() => {
          const r = button.current?.getBoundingClientRect();
          if (r) setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - 308)), top: r.bottom + 4 });
          setOpen((o) => !o);
        }} aria-expanded={open} aria-controls={menuId} className="flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-line px-2 text-[12px] text-white/85 hover:border-white/25">
        <Globe2 size={12} className="text-signal-300" aria-hidden />
        {current}
        <ChevronDown size={11} className="text-white/45" aria-hidden />
        <span className="sr-only">Change place or question</span>
      </button>
      {open && (
        <div id={menuId} style={{ left: at.left, top: at.top }} className="fixed z-[95] max-h-[calc(100vh-60px)] w-[300px] overflow-y-auto divide-y divide-line rounded-[6px] border border-line bg-ink-1 shadow-xl">
          {group("Places", PLACES)}
          {group("Questions", QUESTIONS)}
          <div className="py-1">
            <Link href="/" onClick={() => setOpen(false)} className="block px-3 py-1.5 text-[12px] text-white/70 hover:bg-white/[0.06]">The whole globe</Link>
          </div>
        </div>
      )}
    </div>
  );
}
