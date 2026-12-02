// Tabletop city: turn settled tokens into proposed changes.
//
// Each token becomes a change through the same "add_change" action the chat editor uses
// (lib/next/chat.ts), with the token's position given to it as a named place. That keeps one
// definition of what "solar here" or "trees here" means: the default shape and size, the effects,
// the cost, and the nudge that stops two changes sitting on top of each other all come from there.
// Nothing here writes to the plan; the panel hands the result over only when the person confirms.

import type { WorldModifier } from "@/lib/compass/world/types";
import { applyCall, type ChatContext, type ChatState } from "./chat";
import type { LngLat } from "./geo";
import type { TokenKind } from "./tabletop";

export type Placement = NonNullable<ChatContext["placement"]>;

export interface TokenInput {
  id: number;
  kind: TokenKind;
  lngLat: LngLat;
}

export interface TokenProposal {
  tokenId: number;
  kind: TokenKind;
  lngLat: LngLat;
  /** The change that would be added; null when it could not be built. */
  modifier: WorldModifier | null;
  /** `unchecked` when no placement screen was supplied; `error` when the change could not be built. */
  status: "ok" | "warning" | "blocked" | "unchecked" | "error";
  /** One sentence on the status, for the list. */
  line: string;
}

export interface ProposeOptions {
  /** The plan as it stands; proposals are built as if added after it, in order. */
  plan: WorldModifier[];
  /** Opening year given to each change. */
  year: number;
  areaName: string;
  /** Centre of the sheet; the chat action uses it to orient line-shaped changes. */
  areaCentre: LngLat;
  /** The workspace's placement screen (lib/next/feasibility.ts), when the feasibility switch is on. */
  placement?: Placement;
}

const money = (usd: number) => `US$${Math.round(usd).toLocaleString("en-US")}`;

export function proposeChanges(tokens: TokenInput[], opts: ProposeOptions): TokenProposal[] {
  let state: ChatState = { modifiers: opts.plan, shocks: [], year: opts.year, selectedId: null };
  const out: TokenProposal[] = [];
  for (const t of tokens) {
    const place = `tabletop token ${t.id}`;
    // The year window is pinned to the requested year, so the action opens the change in exactly that year.
    const ctx: ChatContext = { areaName: opts.areaName, areaCentre: opts.areaCentre, places: [{ name: place, type: "building", pos: t.lngLat }], startYear: opts.year - 1, endYear: opts.year, money };
    const res = applyCall({ name: "add_change", args: { kind: t.kind, where: place } }, state, ctx);
    const built = res.type === "state" ? res.state.modifiers[res.state.modifiers.length - 1] : null;
    if (res.type !== "state" || !built) {
      out.push({ tokenId: t.id, kind: t.kind, lngLat: t.lngLat, modifier: null, status: "error", line: res.type === "error" ? res.message : "This change could not be built." });
      continue;
    }
    if (!opts.placement) {
      out.push({ tokenId: t.id, kind: t.kind, lngLat: t.lngLat, modifier: built, status: "unchecked", line: "Not screened: the feasibility screen is switched off." });
      state = res.state;
      continue;
    }
    // The same screen a chat edit goes through: a blocked change is not offered for adding.
    const placed = opts.placement(built, state.modifiers);
    out.push({ tokenId: t.id, kind: t.kind, lngLat: t.lngLat, modifier: placed.status === "blocked" ? null : placed.modifier, status: placed.status, line: placed.line });
    if (placed.status !== "blocked") state = { ...state, modifiers: [...state.modifiers, placed.modifier] };
  }
  return out;
}
