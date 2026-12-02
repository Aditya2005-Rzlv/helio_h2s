"use client";

// One button per language, each in its own script, so a resident can find theirs without reading English.

import { Languages } from "lucide-react";
import { LANGS, type LangCode } from "@/lib/next/lang";

export default function LanguageBar({ lang, onChange }: { lang: LangCode; onChange: (l: LangCode) => void }) {
  return (
    <div role="group" aria-label="Language" className="flex flex-wrap items-center gap-1.5">
      <Languages size={13} className="text-white/40" aria-hidden />
      {LANGS.map((l) => (
        <button
          key={l.code}
          type="button"
          lang={l.bcp47}
          title={l.name}
          aria-label={l.native === l.name ? l.name : `${l.native} (${l.name})`}
          aria-pressed={lang === l.code}
          data-active={lang === l.code}
          onClick={() => onChange(l.code)}
          className="v2-btn"
        >
          {l.native}
        </button>
      ))}
    </div>
  );
}
