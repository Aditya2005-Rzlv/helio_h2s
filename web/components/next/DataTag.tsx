"use client";

// Small chip saying where a number comes from: an icon and a word, so the meaning never rests
// on colour. Same five confidence labels the engine uses (see ConfChip in components/v2/ui.tsx),
// in plain words.

import { Ruler, BookOpen, SlidersHorizontal, HelpCircle, Landmark, type LucideIcon } from "lucide-react";
import { TAG_META, tagColor, type TagKind } from "@/lib/next/trust";

const ICON: Record<TagKind, LucideIcon> = {
  measured: Ruler,
  research: BookOpen,
  estimate: SlidersHorizontal,
  speculative: HelpCircle,
  policy: Landmark,
};

export default function DataTag({ kind, colourBlind = false, count }: { kind: TagKind; colourBlind?: boolean; count?: number }) {
  const Icon = ICON[kind];
  const meta = TAG_META[kind];
  const color = tagColor(kind, colourBlind);
  return (
    <span
      title={meta.explain}
      className="mono inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider whitespace-nowrap"
      style={{ color, borderColor: `${color}55` }}
    >
      <Icon size={10} aria-hidden="true" />
      {meta.word}
      {count != null && <span className="text-white/60">· {count}</span>}
    </span>
  );
}
