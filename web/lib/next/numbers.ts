// Number check: every figure a language model writes must already exist in the facts code gave it.
// Used by chat replies and Ask a building. Traceability, not truth: a wrong input is traced faithfully.

/** One number in the text, with a second reading when its suffix is ambiguous. */
export interface NumberToken {
  value: number;
  /** "42 m" is 42 metres far more often than 42 million; `alt` holds the other reading. */
  alt?: number;
}

/** Numbers found in text ("1,240" → 1240, "1.2k" → 1200, "3 million" → 3e6, "12%" → 12, "42 m" → 42 with alt 42e6). */
export function numberTokens(text: string): NumberToken[] {
  const out: NumberToken[] = [];
  const re = /(?<![A-Za-z])(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)(\s?(?:k|m|bn|million|billion|thousand)\b)?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const raw = parseFloat(m[1].replace(/,/g, ""));
    if (!Number.isFinite(raw)) continue;
    const spaced = /^\s/.test(m[2] ?? "");
    const suf = (m[2] ?? "").trim().toLowerCase();
    const scale = suf === "k" || suf === "thousand" ? 1e3 : suf === "m" || suf === "million" ? 1e6 : suf === "bn" || suf === "billion" ? 1e9 : 1;
    // A lone "m" is usually metres, and a spaced "k"/"m" is usually a unit: read it plainly, keep the scaled reading as alt.
    if (scale !== 1 && (suf === "m" || (suf === "k" && spaced))) out.push({ value: raw, alt: raw * scale });
    else out.push({ value: raw * scale });
  }
  return out;
}

/** Numbers found in text, as plain values (the first reading of each). */
export const numbersIn = (text: string): number[] => numberTokens(text).map((t) => t.value);

/** True when `n` matches `fact` exactly or as a sensible rounding of it (to 2+ significant figures). */
export function matchesFact(n: number, fact: number): boolean {
  if (n === fact) return true;
  const a = Math.abs(n), b = Math.abs(fact);
  if (Math.sign(n) !== Math.sign(fact) && a !== 0 && b !== 0) return false;
  if (b === 0) return a < 0.5;
  // Rounded forms: the stated number must be within half a unit of its own last significant place.
  const digits = a === 0 ? 1 : Math.max(2, String(a).replace(/[^0-9]/g, "").replace(/^0+/, "").replace(/0+$/, "").length);
  const mag = Math.pow(10, Math.floor(Math.log10(b)) - (digits - 1));
  return Math.abs(a - b) <= mag / 2 + 1e-9;
}

export interface NumberCheck {
  ok: boolean;
  /** Numbers in the text that match no fact. */
  unsupported: number[];
}

/**
 * Check a model-written text against the numbers it was given.
 * `allow` lists numbers that are fine anywhere (years on the plan clock, small counts).
 */
export function checkNumbers(text: string, facts: number[], allow: (n: number) => boolean = () => false): NumberCheck {
  const supported = (n: number) => allow(n) || facts.some((f) => matchesFact(n, f));
  const unsupported = numberTokens(text).filter((t) => !supported(t.value) && !(t.alt !== undefined && supported(t.alt))).map((t) => t.value);
  return { ok: unsupported.length === 0, unsupported };
}

/** Years on the simulation clock and tiny counting numbers never need a source. */
export const clockOrCount = (n: number) => (Number.isInteger(n) && n >= 2020 && n <= 2040) || (Number.isInteger(n) && n >= 0 && n <= 3);
