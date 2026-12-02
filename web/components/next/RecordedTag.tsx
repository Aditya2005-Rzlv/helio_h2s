// The label shown next to model output that came from a recorded response (lib/replay.ts) rather
// than a call made for this request. Renders nothing for a live response.

export interface RecordedMark {
  /** ISO time the response was recorded. */
  at: string;
}

/** `{ at }` from a route's `recorded` field (or a guard record's), or null when it is absent or malformed. */
export function readRecorded(x: unknown): RecordedMark | null {
  const at = (x as { at?: unknown } | null | undefined)?.at;
  return typeof at === "string" && !Number.isNaN(new Date(at).getTime()) ? { at } : null;
}

/** "12 Nov 2026" in the reader's locale; empty when the time cannot be read. */
export function recordedDate(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
}

export const recordedLabel = (at: string): string => {
  const date = recordedDate(at);
  return date ? `Recorded response · ${date}` : "Recorded response";
};

export default function RecordedTag({ recorded, className = "" }: { recorded?: RecordedMark | null; className?: string }) {
  if (!recorded) return null;
  return (
    <span title="This model response was recorded earlier and replayed for an identical request. No model was called just now." className={`mono text-[10px] text-white/45 ${className}`}>
      {recordedLabel(recorded.at)}
    </span>
  );
}
