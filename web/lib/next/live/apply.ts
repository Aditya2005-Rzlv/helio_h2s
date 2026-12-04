// Applying a spoken edit. A plan edit asked for by voice goes through exactly the code the text
// chat uses (lib/next/chat.ts: sanitiseCalls → runCalls → applyCall): the model only chose a tool
// and its arguments; this code finds the place, builds the change, computes its size and cost and
// refuses anything that does not validate. The message returned to the model is the same
// code-written sentence the text chat shows.

import type { WorldModifier } from "@/lib/compass/world/types";
import { runCalls, sanitiseCalls, type ChatContext, type ChatShock, type ChatState, type Place } from "@/lib/next/chat";
import type { LngLat } from "@/lib/next/geo";
import type { LiveToolResult } from "./prompt";

/** What the workspace does with the outcome of an edit: the same callbacks ChatEditor takes. */
export interface LiveEditHandlers {
  onApply: (modifiers: WorldModifier[], shocks: ChatShock[]) => void;
  onYear: (year: number) => void;
  onSelect: (id: string | null) => void;
  onLookAt: (pos: LngLat) => void;
  /** Step the plan history back; false when there is nothing to undo. */
  onUndo: () => boolean;
  onRedo: () => boolean;
  /** A change was refused at this place (it cannot be built there, or it fails the whole-life gate). */
  onRefused?: (pos: LngLat) => void;
}

/**
 * Run one edit tool call against the current plan and hand the outcome to the workspace.
 * `state` must be the plan as it is now (read it from a ref, not from a stale closure).
 */
export function applyLiveEdit(name: string, args: Record<string, unknown>, state: ChatState, ctx: ChatContext, handlers: LiveEditHandlers): LiveToolResult {
  const calls = sanitiseCalls([{ name, args }]);
  if (!calls.length) return { ok: false, changed: false, message: `"${name}" is not an action the plan supports. Nothing was changed.` };
  const run = runCalls(calls, state, ctx);
  const lines = run.lines.map((l) => l.text);
  let ok = run.lines.every((l) => l.ok);
  let changed = run.changed;

  if (run.changed) handlers.onApply(run.state.modifiers, run.state.shocks);
  if (run.state.year !== state.year) handlers.onYear(run.state.year);
  if (run.state.selectedId !== state.selectedId) handlers.onSelect(run.state.selectedId);
  if (run.lookAt) handlers.onLookAt(run.lookAt);
  if (run.refusedAt) handlers.onRefused?.(run.refusedAt);
  for (let i = 0; i < Math.abs(run.historySteps); i++) {
    const done = run.historySteps < 0 ? handlers.onUndo() : handlers.onRedo();
    lines.push(done ? (run.historySteps < 0 ? "Undone." : "Redone.") : run.historySteps < 0 ? "Nothing to undo." : "Nothing to redo.");
    ok = ok && done;
    changed = changed || done;
  }
  return {
    ok,
    changed,
    message: lines.join(" ") || "Nothing was changed.",
    ...(changed ? { next: "The plan changed, so earlier figures are out of date. Call get_results before stating any figure." } : {}),
  };
}

/**
 * Stations and bus stops of an area, as the text chat loads them (GET /api/district/{id}).
 * The list is loaded once per page, so a failed or empty answer is tried again twice before giving
 * up; without it no named place can be resolved for the rest of the visit.
 */
export async function fetchAreaPlaces(areaId: string, signal?: AbortSignal): Promise<Place[]> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1500 * attempt));
    if (signal?.aborted) return [];
    try {
      const r = await fetch(`/api/district/${encodeURIComponent(areaId)}`, { signal });
      if (!r.ok) continue;
      const d = await r.json();
      const places = (d?.nodes ?? [])
        .filter((n: any) => n?.name && n.lat && n.lng)
        .map((n: any): Place => ({ name: String(n.name), type: n.type === "TRAIN" ? "station" : "bus_stop", pos: [n.lng, n.lat] as LngLat }));
      if (places.length) return places;
    } catch {
      if (signal?.aborted) return [];
    }
  }
  return [];
}
