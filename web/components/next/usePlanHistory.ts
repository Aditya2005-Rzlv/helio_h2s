"use client";

// Undo / redo for the plan. Every state of (changes, stress tests) is one entry; undo and redo
// step through them, and any entry can be restored from the history strip.

import { useCallback, useRef, useState } from "react";
import type { WorldModifier } from "@/lib/compass/world/types";

export interface PlanEntry<S> {
  id: string;
  label: string;
  at: number;
  modifiers: WorldModifier[];
  shocks: S[];
  co2: number | null;
  costPerTonne: number | null;
}

const sig = (mods: WorldModifier[], shocks: unknown[]) => JSON.stringify([mods.map((m) => [m.id, m.label, m.geometry, m.metadata.builtYear, m.economics.capexUsd]), shocks]);

export function describeDiff(before: WorldModifier[], after: WorldModifier[], shocksChanged: boolean): string {
  const a = new Map(before.map((m) => [m.id, m])), b = new Map(after.map((m) => [m.id, m]));
  const added = after.filter((m) => !a.has(m.id)), removed = before.filter((m) => !b.has(m.id));
  const changed = after.filter((m) => a.has(m.id) && JSON.stringify(a.get(m.id)) !== JSON.stringify(m));
  if (!after.length && before.length) return "Cleared the plan";
  const parts: string[] = [];
  if (added.length) parts.push(added.length === 1 ? `Added ${added[0].label}` : `Added ${added.length} changes`);
  if (removed.length) parts.push(removed.length === 1 ? `Removed ${removed[0].label}` : `Removed ${removed.length} changes`);
  if (changed.length) parts.push(changed.length === 1 ? `Edited ${changed[0].label}` : `Edited ${changed.length} changes`);
  if (shocksChanged) parts.push("Stress tests changed");
  return parts.join(" · ") || "No change";
}

export function usePlanHistory<S>(max = 40) {
  const [entries, setEntries] = useState<PlanEntry<S>[]>([]);
  const [index, setIndex] = useState(-1);
  const ref = useRef<{ entries: PlanEntry<S>[]; index: number }>({ entries: [], index: -1 });
  const commit = (e: PlanEntry<S>[], i: number) => {
    ref.current = { entries: e, index: i };
    setEntries(e);
    setIndex(i);
  };

  /** Record the current plan if it differs from the entry we are on. Redo history past this point is dropped. */
  const record = useCallback(
    (modifiers: WorldModifier[], shocks: S[]) => {
      const { entries: es, index: i } = ref.current;
      const cur = es[i];
      if (cur && sig(cur.modifiers, cur.shocks) === sig(modifiers, shocks)) return;
      const label = cur ? describeDiff(cur.modifiers, modifiers, JSON.stringify(cur.shocks) !== JSON.stringify(shocks)) : modifiers.length ? `Plan with ${modifiers.length} change${modifiers.length === 1 ? "" : "s"}` : "Empty plan";
      const next = [...es.slice(0, i + 1), { id: `h${Date.now().toString(36)}${Math.round(Math.random() * 1e4)}`, label, at: Date.now(), modifiers, shocks, co2: null, costPerTonne: null }].slice(-max);
      commit(next, next.length - 1);
    },
    [max]
  );

  /** Attach the simulated result to the entry it belongs to (matched by plan content). */
  const attach = useCallback((modifiers: WorldModifier[], shocks: S[], co2: number | null, costPerTonne: number | null) => {
    const { entries: es, index: i } = ref.current;
    const s = sig(modifiers, shocks);
    if (!es.some((e) => sig(e.modifiers, e.shocks) === s && (e.co2 !== co2 || e.costPerTonne !== costPerTonne))) return;
    commit(es.map((e) => (sig(e.modifiers, e.shocks) === s ? { ...e, co2, costPerTonne } : e)), i);
  }, []);

  const step = useCallback((d: number): PlanEntry<S> | null => {
    const { entries: es, index: i } = ref.current;
    const j = i + d;
    if (j < 0 || j >= es.length) return null;
    commit(es, j);
    return es[j];
  }, []);

  const restore = useCallback((id: string): PlanEntry<S> | null => {
    const { entries: es } = ref.current;
    const j = es.findIndex((e) => e.id === id);
    if (j < 0) return null;
    commit(es, j);
    return es[j];
  }, []);

  const reset = useCallback(() => commit([], -1), []);

  return { entries, index, current: entries[index] ?? null, canUndo: index > 0, canRedo: index >= 0 && index < entries.length - 1, record, attach, undo: () => step(-1), redo: () => step(1), restore, reset };
}
