// Small text helpers shared by the screens.

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(iso: string | number, now: number = Date.now()): string {
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  if (!Number.isFinite(t)) return "at an unknown time";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Local date and time, e.g. "30 Nov, 14:05". */
export function clockTime(iso: string | number): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "unknown time";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getDate()} ${months[d.getMonth()]}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** "within 12 m", or a plain statement when the phone gave no figure. */
export function accuracyText(accuracyM: number | null | undefined): string {
  if (accuracyM == null || !Number.isFinite(accuracyM)) return "accuracy not reported by the phone";
  return `within ${accuracyM < 10 ? accuracyM.toFixed(1) : Math.round(accuracyM)} m`;
}

export const coordText = (lat: number, lng: number): string => `${Math.abs(lat).toFixed(5)}° ${lat >= 0 ? "N" : "S"}, ${Math.abs(lng).toFixed(5)}° ${lng >= 0 ? "E" : "W"}`;

/** "0:07" */
export function durationText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export const yesNo = (v: boolean | null | undefined): string => (v == null ? "Not stated" : v ? "Yes" : "No");
