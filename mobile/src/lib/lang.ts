// Languages the app offers. The list is the overlap of the languages asked for in the field
// (English, Hindi, Tamil, Kannada, Malayalam, Bengali, Thai, Malay, Mandarin) and the codes the
// server's translate and voice routes accept (web/lib/next/lang.ts: en, zh, ms, ta, hi, vi, th).

export type LangCode = "en" | "hi" | "ta" | "th" | "ms" | "zh";

export interface Lang {
  code: LangCode;
  /** English name. */
  name: string;
  /** Name in the language itself. */
  native: string;
  /** Tag given to the phone's own voice. */
  bcp47: string;
}

export const LANGS: readonly Lang[] = [
  { code: "en", name: "English", native: "English", bcp47: "en-SG" },
  { code: "hi", name: "Hindi", native: "हिन्दी", bcp47: "hi-IN" },
  { code: "ta", name: "Tamil", native: "தமிழ்", bcp47: "ta-IN" },
  { code: "th", name: "Thai", native: "ไทย", bcp47: "th-TH" },
  { code: "ms", name: "Malay", native: "Bahasa Melayu", bcp47: "ms-MY" },
  { code: "zh", name: "Mandarin", native: "中文", bcp47: "zh-CN" },
];

/** Asked for, but the server cannot translate into them yet, so they are not offered. */
export const LANGS_NOT_ON_SERVER: readonly string[] = ["Kannada", "Malayalam", "Bengali"];

export const DEFAULT_LANG: LangCode = "en";

export const isLangCode = (x: unknown): x is LangCode => typeof x === "string" && LANGS.some((l) => l.code === x);
export const langOf = (code: LangCode): Lang => LANGS.find((l) => l.code === code) ?? LANGS[0];

/**
 * The first of the phone's preferred languages that the app offers, else English.
 * Takes language tags or codes as the phone reports them ("hi-IN", "zh-Hans-SG", "ta").
 */
export function pickLang(deviceLanguages: readonly (string | null | undefined)[]): LangCode {
  for (const tag of deviceLanguages) {
    if (!tag) continue;
    const code = tag.toLowerCase().split(/[-_]/)[0];
    if (code === "cmn" || code === "yue") return "zh";
    if (isLangCode(code)) return code;
  }
  return DEFAULT_LANG;
}

/** Longest text the server's voice route accepts (MAX_SPEAK_CHARS) and its translate route accepts. */
export const MAX_SPEAK_CHARS = 800;
export const MAX_TRANSLATE_CHARS = 1500;

/**
 * Text short enough for one voice clip. Cuts at the last sentence end that fits, so a clip never
 * stops in the middle of a sentence when that can be avoided.
 */
export function clipForSpeech(text: string, max = MAX_SPEAK_CHARS): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  const cut = Math.max(head.lastIndexOf(". "), head.lastIndexOf("। "), head.lastIndexOf("。"), head.lastIndexOf("! "), head.lastIndexOf("? "));
  if (cut >= max * 0.4) return head.slice(0, cut + 1).trim();
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : head).trim();
}
