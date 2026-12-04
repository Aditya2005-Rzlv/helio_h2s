// How long to wait before sending a queued report again.

export interface BackoffOptions {
  baseMs?: number;
  factor?: number;
  maxMs?: number;
  /** Returns 0..1; spreads retries so many phones do not all retry at the same moment. */
  random?: () => number;
}

export const BACKOFF_DEFAULTS = { baseMs: 5_000, factor: 2, maxMs: 10 * 60_000 } as const;

/**
 * Wait after the given number of failed attempts (1 = first failure): 5 s, 10 s, 20 s, … capped
 * at 10 minutes. With `random`, the wait is spread over 75% to 100% of that figure.
 */
export function backoffMs(failedAttempts: number, options: BackoffOptions = {}): number {
  const base = options.baseMs ?? BACKOFF_DEFAULTS.baseMs;
  const factor = options.factor ?? BACKOFF_DEFAULTS.factor;
  const max = options.maxMs ?? BACKOFF_DEFAULTS.maxMs;
  const n = Math.max(1, Math.floor(failedAttempts));
  const full = Math.min(max, base * Math.pow(factor, Math.min(n - 1, 30)));
  if (!options.random) return full;
  const r = Math.max(0, Math.min(1, options.random()));
  return Math.round(full * (0.75 + 0.25 * r));
}

/** After this many failed attempts a report stops retrying on its own and waits for the person. */
export const MAX_AUTO_ATTEMPTS = 8;
