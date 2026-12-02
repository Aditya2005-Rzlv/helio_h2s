// Translate with a number check. The model call is injected so this is testable without Gemini.
// Gemini writes the words; numberCheck (code) decides whether the numbers survived.

import { numberCheck, translationPrompt, type LangCode, type NumberCheck } from "./lang";

export interface TranslateResult {
  translation: string;
  check: NumberCheck;
  /** True when the first attempt failed the number check and a second was made. */
  retried: boolean;
}

/** Gemini sometimes wraps JSON in ```json fences despite the mime hint. */
export function stripFences(s: string): string {
  return s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
}

/** The model's visible text (thought parts skipped). */
export function geminiText(data: unknown): string {
  const parts: any[] = (data as any)?.candidates?.[0]?.content?.parts ?? [];
  return parts.filter((p) => !p?.thought).map((p) => (typeof p?.text === "string" ? p.text : "")).join("");
}

export function parseTranslation(raw: string): string | null {
  try {
    const j = JSON.parse(stripFences(raw));
    const t = typeof j?.translation === "string" ? j.translation.trim() : "";
    return t || null;
  } catch {
    return null;
  }
}

/**
 * `ask(prompt)` returns the model's raw text and throws on transport errors.
 * One retry when the numbers do not match; if they still do not, the translation is
 * returned WITH the failed check so the UI can warn. It is never passed off as checked.
 */
export async function translateWithCheck(text: string, lang: LangCode, ask: (prompt: string) => Promise<string>): Promise<TranslateResult> {
  const first = parseTranslation(await ask(translationPrompt(text, lang)));
  if (!first) throw new Error("the model did not return a translation");
  const check1 = numberCheck(text, first, lang);
  if (check1.ok) return { translation: first, check: check1, retried: false };

  let second: string | null = null;
  try {
    second = parseTranslation(await ask(translationPrompt(text, lang, check1)));
  } catch {
    second = null; // keep the first attempt and its failed check
  }
  if (!second) return { translation: first, check: check1, retried: true };
  const check2 = numberCheck(text, second, lang);
  // Prefer the attempt with fewer mismatches; a passing retry always wins.
  const worse = check2.missing.length + check2.extra.length > check1.missing.length + check1.extra.length;
  return worse ? { translation: first, check: check1, retried: true } : { translation: second, check: check2, retried: true };
}
