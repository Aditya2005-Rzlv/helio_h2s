"use client";

// One way of showing people on every layer. A fixed crowd of dots stands for the people (or trips,
// or households) a result is about. A dot's colour is what that person is doing now. A dot with a
// pulsing ring is doing something different from before the change. Dots that did not change keep
// their place and colour, so the eye goes to the ones that moved.
//
// The dots are a count, not a map: they are not placed where anyone lives.

import { useMemo } from "react";

export interface PeopleGroup {
  id: string;
  label: string;
  /** Any CSS colour. */
  colour: string;
  /** How many are in this group now. */
  count: number;
}

const DOTS = 600;
const COLS = 40;
const ROWS = DOTS / COLS;
const STEP = 10;
const int = (x: number) => Math.round(x).toLocaleString("en-US");

/** Share `total` dots between groups in proportion to `counts`, by largest remainder. */
export function allot(counts: number[], total: number): number[] {
  const sum = counts.reduce((s, c) => s + Math.max(0, c), 0);
  if (sum <= 0) return counts.map(() => 0);
  const exact = counts.map((c) => (Math.max(0, c) / sum) * total);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((s, c) => s + c, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k][1]]++;
  return out;
}

/**
 * Which group each dot is in before and now. Dots are dealt to the "before" groups in order; a
 * group that shrank gives up its last dots, and those go to the groups that grew. So the number
 * of changed dots is the smallest number of people who must have changed.
 */
export function assign(before: number[], now: number[], total = DOTS): { was: number[]; is: number[] } {
  const b = allot(before, total), a = allot(now, total);
  const was: number[] = [];
  b.forEach((k, g) => { for (let i = 0; i < k; i++) was.push(g); });
  const is = was.slice();
  const need = a.map((k, g) => k - b[g]);
  const seen = b.map(() => 0);
  let to = 0;
  for (let i = 0; i < is.length; i++) {
    const g = was[i];
    seen[g]++;
    // the last (b[g] - a[g]) dots of a shrinking group move
    if (need[g] < 0 && seen[g] > a[g]) {
      while (to < need.length && need[to] <= 0) to++;
      if (to >= need.length) break;
      is[i] = to;
      need[to]--;
    }
  }
  return { was, is };
}

// A fixed shuffle so groups are mixed through the crowd instead of sitting in bands, and the same
// dot is always in the same place.
const ORDER = (() => {
  const idx = Array.from({ length: DOTS }, (_, i) => i);
  let s = 20261202;
  for (let i = DOTS - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx;
})();

export default function PeopleField({ title, unit, groups, before, basis, note }: {
  title: string;
  /** What one unit is, plural: "people", "trips a day", "households". */
  unit: string;
  groups: PeopleGroup[];
  /** The same groups before the change, by id. Leave out when there is nothing to compare with. */
  before?: Record<string, number>;
  /** "modelled", "measured" or "assumed". */
  basis?: string;
  note?: string;
}) {
  const total = groups.reduce((s, g) => s + Math.max(0, g.count), 0);
  const { was, is } = useMemo(() => {
    const now = groups.map((g) => g.count);
    return assign(before ? groups.map((g) => before[g.id] ?? 0) : now, now);
  }, [groups, before]);
  const changedDots = is.reduce((s, g, i) => s + (g !== was[i] ? 1 : 0), 0);
  const perDot = total / DOTS;
  const changed = before ? groups.reduce((s, g) => s + Math.max(0, g.count - (before[g.id] ?? 0)), 0) : 0;
  if (total <= 0) return null;

  const words = `${title}. ${groups.filter((g) => g.count >= 0.5).map((g) => `${g.label}: ${int(g.count)}${before ? ` (was ${int(before[g.id] ?? 0)})` : ""}`).join(". ")}.${before ? ` ${int(changed)} ${unit} changed.` : ""}`;

  return (
    <section aria-label={title} className="rounded-[6px] border border-white/10 bg-white/[0.02] p-3 md:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-[13px] font-medium text-white/90">{title}</h2>
        <div className="text-[11px] text-white/55">
          One dot is about {int(perDot)} {unit}{basis ? `. ${basis[0].toUpperCase()}${basis.slice(1)}` : ""}.
        </div>
      </div>
      <svg viewBox={`0 0 ${COLS * STEP} ${ROWS * STEP}`} className="mt-2 block w-full" role="img" aria-label={words}>
        {ORDER.map((dot, slot) => {
          const g = groups[is[dot]];
          if (!g) return null;
          const cx = (slot % COLS) * STEP + STEP / 2, cy = Math.floor(slot / COLS) * STEP + STEP / 2;
          const moved = is[dot] !== was[dot];
          return (
            <g key={dot}>
              {moved && <circle className={changedDots > 150 ? undefined : "people-pulse"} opacity={changedDots > 150 ? 0.6 : undefined} cx={cx} cy={cy} r={4.4} fill="none" stroke={g.colour} strokeWidth={1} style={{ animationDelay: `${(dot % 12) * 0.12}s`, transformOrigin: `${cx}px ${cy}px` }} />}
              <circle cx={cx} cy={cy} r={moved ? 3 : 2.4} fill={g.colour} opacity={moved || !before || changedDots === 0 ? 1 : 0.55} style={{ transition: "fill 500ms ease" }} />
            </g>
          );
        })}
      </svg>
      <ul className="mt-2 grid grid-cols-1 gap-x-4 gap-y-0.5 text-[11.5px] text-white/75 sm:grid-cols-2">
        {groups.filter((g) => g.count >= 0.5 || (before?.[g.id] ?? 0) >= 0.5).map((g) => {
          const d = before ? g.count - (before[g.id] ?? 0) : 0;
          return (
            <li key={g.id} className="flex items-center gap-1.5">
              <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: g.colour }} />
              <span className="flex-1">{g.label}</span>
              <span className="mono text-white/90">{int(g.count)}</span>
              {before && <span className={`mono w-16 text-right ${Math.abs(d) < 0.5 ? "text-white/30" : "text-white/70"}`}>{Math.abs(d) < 0.5 ? "same" : `${d > 0 ? "+" : "−"}${int(Math.abs(d))}`}</span>}
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-[10.5px] leading-snug text-white/45">
        {before ? (changedDots > 0 ? `Ringed dots changed what they do: about ${int(changed)} ${unit}. ` : changed < 0.5 ? "Nothing has changed yet. " : `Fewer than ${int(perDot / 2)} ${unit} changed, too few to show as a dot. `) : ""}
        The dots are a count, not a map; they are not placed where people live.{note ? ` ${note}` : ""}
      </p>
    </section>
  );
}
