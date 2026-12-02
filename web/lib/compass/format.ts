// Display helpers shared across panels.

/** Heat exposure change from a "reduced %" value: positive = less heat (−x%), negative = more heat (+x%). */
export function formatHeatChange(reducedPct: number, digits = 1): string {
  const v = Number(reducedPct.toFixed(digits));
  if (v === 0) return "0%";
  return `${v > 0 ? "−" : "+"}${Math.abs(v).toFixed(digits)}%`;
}
