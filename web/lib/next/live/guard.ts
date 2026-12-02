// Number check on speech. Pure: no network, no DOM.
//
// What this is, plainly: a detect-and-flag guard, not a filter. The model's audio reaches the
// speaker as it is generated, and audio cannot be unsaid. What code can do is read the
// transcript of what was spoken once the turn ends, compare every figure in it with the figures
// code supplied during the session (tool results, and numbers the planner said themselves), and
// show a correction line when one does not match. A wrong figure is therefore heard first and
// flagged a moment later. The transcript is itself produced by a speech recogniser, so a figure
// it mishears can be flagged wrongly or missed. Traceability, not truth, as in lib/next/numbers.ts.

import { guardShown, type GuardFact, type GuardRecord } from "@/lib/next/guard";
import { normaliseDigits, type LangCode } from "@/lib/next/lang";
import { checkNumbers, clockOrCount, numberTokens, type NumberCheck } from "@/lib/next/numbers";

export const LIVE_GUARD_FEATURE = "live";

// ---- Numbers written as English words ----------------------------------------------------------
// A transcript of speech often spells numbers out ("twelve hundred tonnes"). The standard reader
// only sees digits, so English number words are rewritten as digits first. Other languages rely
// on the recogniser writing digits (and on normaliseDigits for their own digit scripts).

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9 };
const WORD = Object.keys({ ...UNITS, ...TENS, ...SCALES, hundred: 1 }).join("|");
// A run of number words, optionally followed by "point <digits as words>".
const RUN = new RegExp(`\\b(?:${WORD})(?:(?:[\\s-]+|\\s+and\\s+)(?:${WORD}))*(?:\\s+point(?:\\s+(?:${Object.keys(UNITS).slice(0, 10).join("|")}))+)?\\b`, "gi");

function wordsToNumber(run: string): number | null {
  const [whole, frac] = run.toLowerCase().split(/\s+point\s+/);
  const words = whole.split(/[\s-]+/).filter((w) => w && w !== "and");
  let total = 0, current = 0, seen = false;
  for (const w of words) {
    if (w in UNITS) {
      // Digits read one after another ("two five") are joined, not added.
      current = current % 10 !== 0 || (current % 100 >= 10 && current % 100 < 20) ? current * (UNITS[w] >= 10 ? 100 : 10) + UNITS[w] : current + UNITS[w];
    } else if (w in TENS) {
      // Years are spoken in pairs: "twenty twenty-nine" is 2029, "nineteen ninety" is 1990.
      current = current % 100 >= 10 ? current * 100 + TENS[w] : current + TENS[w];
    }
    else if (w === "hundred") current = (current || 1) * 100;
    else if (w in SCALES) {
      total += (current || 1) * SCALES[w];
      current = 0;
    } else return null;
    seen = true;
  }
  if (!seen) return null;
  let value = total + current;
  if (frac) {
    const digits = frac.split(/\s+/).map((w) => UNITS[w]).filter((d) => d !== undefined && d < 10);
    if (digits.length) value = Number(`${value}.${digits.join("")}`);
  }
  return value;
}

/** "about twelve hundred tonnes" → "about 1200 tonnes". Text without number words is returned unchanged. */
export function numberWordsToDigits(text: string): string {
  return text.replace(RUN, (run) => {
    // A scale word on its own is left for the standard reader, which already reads "88 million"
    // and "243 thousand" as one figure when the digits come first.
    if (/^(?:hundred|thousand|million|billion)(?:[\s-]+(?:hundred|thousand|million|billion))*$/i.test(run)) return run;
    const v = wordsToNumber(run);
    return v === null ? run : String(v);
  });
}

/** The transcript as the number check reads it. */
export function spokenText(text: string, lang: LangCode = "en"): string {
  const folded = normaliseDigits(String(text ?? ""));
  return lang === "en" ? numberWordsToDigits(folded) : folded;
}

// ---- Collecting the figures code supplied ------------------------------------------------------

/** Every number in a tool result: numeric values, and numbers inside its strings (both readings of "42 m"). */
export function numbersInValue(value: unknown, out: number[] = [], depth = 0): number[] {
  if (depth > 8 || value == null) return out;
  if (typeof value === "number") {
    if (Number.isFinite(value)) out.push(value);
  } else if (typeof value === "string") {
    for (const t of numberTokens(value)) {
      out.push(t.value);
      if (t.alt !== undefined) out.push(t.alt);
    }
  } else if (Array.isArray(value)) {
    for (const v of value) numbersInValue(v, out, depth + 1);
  } else if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // Identifiers are names, not figures: digits inside them must not make a spoken number pass.
      if (k === "id" && typeof v === "string") continue;
      numbersInValue(v, out, depth + 1);
    }
  }
  return out;
}

const isFact = (x: any): x is GuardFact => x && typeof x.label === "string" && typeof x.value === "number" && Number.isFinite(x.value);

export interface SpokenTurnCheck {
  /** The transcript as it was checked (number words folded to digits). */
  text: string;
  check: NumberCheck;
  record: GuardRecord;
  /** The correction line to show, or null when every figure was supported. */
  line: string | null;
}

const fmt = (n: number) => (Object.is(n, -0) ? 0 : n).toLocaleString("en-SG", { maximumFractionDigits: 2 });

/** The visible correction for a turn with unsupported figures. */
export function correctionLine(unsupported: readonly number[]): string {
  const list = [...new Set(unsupported)].slice(0, 6).map(fmt).join(", ");
  return unsupported.length === 1
    ? `One spoken figure was not from the model results: ${list}. Treat it as unverified.`
    : `${unsupported.length} spoken figures were not from the model results: ${list}. Treat them as unverified.`;
}

/**
 * The figures supplied during one live session, and the check of each spoken turn against them.
 * Figures accumulate for the whole session: the model may repeat a number it was given earlier.
 */
export class SpeechGuard {
  private numbers: number[] = [];
  private facts: GuardFact[] = [];

  /** Record a tool result that was sent to the model. */
  addToolResult(result: unknown): void {
    numbersInValue(result, this.numbers);
    const facts = (result as { facts?: unknown } | null)?.facts;
    if (Array.isArray(facts)) this.addFacts(facts.filter(isFact));
  }

  /** Record facts given to the model. Later values replace earlier ones with the same label in the log; all values stay allowed. */
  addFacts(facts: readonly GuardFact[]): void {
    for (const f of facts) {
      this.numbers.push(f.value);
      const i = this.facts.findIndex((x) => x.label === f.label);
      if (i >= 0) this.facts[i] = f;
      else this.facts.push(f);
    }
  }

  /** Numbers the planner said or typed. Repeating them back is not inventing them. */
  addUserText(text: string, lang: LangCode = "en"): void {
    numbersInValue(spokenText(text, lang), this.numbers);
  }

  get factNumbers(): readonly number[] {
    return this.numbers;
  }

  /** Check one finished model turn. Years on the plan clock and counts up to three need no source. */
  checkTurn(transcript: string, lang: LangCode = "en", at?: Date): SpokenTurnCheck {
    const text = spokenText(transcript, lang);
    const check = checkNumbers(text, this.numbers, clockOrCount);
    const record = guardShown({
      feature: LIVE_GUARD_FEATURE,
      at,
      detail: `spoken, ${lang}`,
      figuresChecked: numberTokens(text).length,
      unsupported: check.unsupported,
      facts: this.facts,
    });
    return { text, check, record, line: check.ok ? null : correctionLine(check.unsupported) };
  }

  reset(): void {
    this.numbers = [];
    this.facts = [];
  }
}
