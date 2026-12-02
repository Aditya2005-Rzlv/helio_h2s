// Resident voting on a shared plan: the rules, with no file system and no network.
// The store (store.ts) and the routes call these; scripts/verify-next-consult.ts checks them directly.

import type { ModifierGeometry } from "@/lib/compass/world/types";
import { cleanPhrase } from "@/lib/next/builtCheck";
import { geometryCentre, measure } from "@/lib/next/geo";
import { KIND_META, kindOf } from "@/lib/next/kinds";

export const CONSULT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_CHANGES = 30;
export const MAX_VOTERS = 2000;
export const MAX_COMMENT = 200;
export const LATEST_COMMENTS = 20;

export type Stance = "support" | "oppose";

/** What residents are shown for one change. Fixed at the moment the plan is shared. */
export interface ConsultChange {
  id: string;
  label: string;
  kind: string;
  kindLabel: string;
  /** One plain sentence: what it is, and how big. */
  line: string;
  lon: number;
  lat: number;
}

export interface Vote {
  voterId: string;
  changeId: string;
  stance: Stance;
  comment: string;
  at: string;
}

export type ConcernId = "noise" | "smell" | "cost" | "safety" | "traffic" | "heat" | "access" | "other";

export interface Concern {
  id: ConcernId;
  label: string;
  count: number;
}

export interface ChangeTally {
  changeId: string;
  support: number;
  oppose: number;
  /** Share of votes on this change that support it, 0 to 1. Zero when nobody has voted. */
  supportShare: number;
  comments: { stance: Stance; text: string; at: string }[];
  concerns: Concern[];
}

export interface Tallies {
  voters: number;
  changes: ChangeTally[];
}

export class ConsultError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

// ---- Cleaning --------------------------------------------------------------------------------

/** Text typed by a stranger: control characters and markup removed, one line, at most `max` characters. */
export const cleanText = (x: unknown, max: number): string => cleanPhrase(x, max);

export const cleanComment = (x: unknown): string => cleanText(x, MAX_COMMENT);

const ID_OK = /^[A-Za-z0-9_.:-]{1,80}$/;
const cleanChangeId = (x: unknown): string | null => (typeof x === "string" && ID_OK.test(x) ? x : null);

export const isStance = (x: unknown): x is Stance => x === "support" || x === "oppose";

const lngLat = (p: any) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;

export function cleanGeometry(g: any): ModifierGeometry | null {
  if (!g || typeof g !== "object") return null;
  if (g.type === "Point" && lngLat(g.coordinates)) return { type: "Point", coordinates: [g.coordinates[0], g.coordinates[1]] };
  if (g.type === "LineString" && Array.isArray(g.coordinates) && g.coordinates.length >= 2 && g.coordinates.length <= 500 && g.coordinates.every(lngLat))
    return { type: "LineString", coordinates: g.coordinates.map((p: number[]) => [p[0], p[1]]) };
  if (g.type === "Polygon" && Array.isArray(g.coordinates) && g.coordinates.length >= 1 && g.coordinates.length <= 10 && g.coordinates.every((r: any) => Array.isArray(r) && r.length >= 4 && r.length <= 500 && r.every(lngLat)))
    return { type: "Polygon", coordinates: g.coordinates.map((r: number[][]) => r.map((p) => [p[0], p[1]])) };
  return null;
}

// ---- Snapshot --------------------------------------------------------------------------------

const round = (n: number, step: number) => Math.max(step, Math.round(n / step) * step);
const sizeWords = (g: ModifierGeometry): string => {
  const m = measure(g);
  if (g.type === "LineString") return m.lengthM >= 1000 ? `About ${(m.lengthM / 1000).toFixed(1)} km long.` : `About ${round(m.lengthM, 10)} m long.`;
  if (g.type === "Polygon") return m.areaM2 >= 10_000 ? `Covers about ${(m.areaM2 / 10_000).toFixed(1)} hectares.` : `Covers about ${round(m.areaM2, 10).toLocaleString("en-SG")} square metres.`;
  return "";
};

/** One change as residents will see it, or null when the input is not a usable plan change. */
export function snapshotChange(raw: unknown): ConsultChange | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const m = raw as Record<string, any>;
  const id = cleanChangeId(m.id);
  const geometry = cleanGeometry(m.geometry);
  if (!id || !geometry) return null;
  const effects = m.effects && typeof m.effects === "object" && !Array.isArray(m.effects) ? m.effects : {};
  const kind = kindOf({ effects, kind: typeof m.kind === "string" ? m.kind : undefined });
  const meta = KIND_META[kind];
  const [lon, lat] = geometryCentre(geometry);
  return {
    id,
    label: cleanText(m.label, 80) || meta.label,
    kind,
    kindLabel: meta.label,
    line: [meta.plain, sizeWords(geometry)].filter(Boolean).join(" "),
    lon: Math.round(lon * 1e6) / 1e6,
    lat: Math.round(lat * 1e6) / 1e6,
  };
}

/** The whole plan as residents will see it. Refuses an empty plan and one with too many changes. */
export function snapshotPlan(modifiers: unknown): ConsultChange[] {
  if (!Array.isArray(modifiers) || modifiers.length === 0) throw new ConsultError("Add at least one change to the plan before sharing it.");
  if (modifiers.length > MAX_CHANGES) throw new ConsultError(`A shared plan can have at most ${MAX_CHANGES} changes. This one has ${modifiers.length}.`);
  const out: ConsultChange[] = [];
  const seen = new Set<string>();
  for (const raw of modifiers) {
    const c = snapshotChange(raw);
    if (!c || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(c);
  }
  if (out.length === 0) throw new ConsultError("None of the changes in this plan has a valid location.");
  return out;
}

// ---- Voting ----------------------------------------------------------------------------------

export const isExpired = (c: { expiresAt: string }, nowMs = Date.now()): boolean => !(Date.parse(c.expiresAt) > nowMs);

export const countVoters = (votes: Vote[]): number => new Set(votes.map((v) => v.voterId)).size;

/**
 * The votes after one more is cast. A voter has one vote per change: a later vote replaces the
 * earlier one, comment included. Throws when the change is not in the plan, the stance is not
 * valid, or the vote would add a voter beyond `maxVoters`.
 */
export function applyVote(
  votes: Vote[],
  changes: Pick<ConsultChange, "id">[],
  input: { voterId: string; changeId: unknown; stance: unknown; comment?: unknown },
  opts: { at?: string; maxVoters?: number } = {}
): Vote[] {
  if (!input.voterId) throw new ConsultError("This phone could not be recognised. Reload the page and try again.");
  const changeId = cleanChangeId(input.changeId);
  if (!changeId || !changes.some((c) => c.id === changeId)) throw new ConsultError("That change is not part of this plan.", 404);
  if (!isStance(input.stance)) throw new ConsultError('Choose "Support" or "Oppose".');
  const known = votes.some((v) => v.voterId === input.voterId);
  if (!known && countVoters(votes) >= (opts.maxVoters ?? MAX_VOTERS)) throw new ConsultError("This vote has reached the largest number of voters it can take.", 429);
  const vote: Vote = { voterId: input.voterId, changeId, stance: input.stance, comment: cleanComment(input.comment), at: opts.at ?? new Date().toISOString() };
  return [...votes.filter((v) => !(v.voterId === input.voterId && v.changeId === changeId)), vote];
}

// ---- Concerns --------------------------------------------------------------------------------

const BUCKETS: { id: Exclude<ConcernId, "other">; label: string; words: string[] }[] = [
  { id: "noise", label: "Noise", words: ["noise", "noisy", "loud", "sound", "racket", "din", "quiet", "sleep"] },
  { id: "smell", label: "Smell", words: ["smell", "odour", "odor", "stink", "stench", "compost", "fumes"] },
  { id: "cost", label: "Cost", words: ["cost", "expensive", "money", "price", "pricey", "tax", "taxes", "budget", "afford", "fee", "waste"] },
  { id: "safety", label: "Safety", words: ["safe", "safety", "unsafe", "danger", "dangerous", "crime", "accident", "risk", "risky", "hazard", "fall"] },
  { id: "traffic", label: "Traffic", words: ["traffic", "congestion", "jam", "parking", "car", "lorry", "lorries", "truck", "queue", "delivery", "deliveries"] },
  { id: "heat", label: "Shade and heat", words: ["shade", "shady", "heat", "hot", "hotter", "sun", "sunny", "glare", "warm", "warmer", "cool", "cooler"] },
  { id: "access", label: "Access", words: ["access", "wheelchair", "elderly", "stairs", "step", "lift", "blocked", "block", "entrance", "detour", "pram", "stroller", "reach"] },
];
const OTHER_LABEL = "Other";
const MATCHERS = BUCKETS.map((b) => ({ id: b.id, re: new RegExp(`\\b(?:${b.words.join("|")})(?:s|es|ly|y|ing|ed)?\\b`, "i") }));

/** Every concern a comment mentions, or ["other"] when it mentions none. Empty text has no concern. */
export function concernsOf(comment: string): ConcernId[] {
  const text = comment.trim();
  if (!text) return [];
  const hit = MATCHERS.filter((m) => m.re.test(text)).map((m) => m.id);
  return hit.length ? hit : ["other"];
}

/** Concerns across a set of comments, most common first. A comment counts once in each concern it mentions. */
export function bucketConcerns(comments: string[]): Concern[] {
  const counts = new Map<ConcernId, number>();
  for (const c of comments) for (const id of concernsOf(c)) counts.set(id, (counts.get(id) ?? 0) + 1);
  const order: ConcernId[] = [...BUCKETS.map((b) => b.id), "other"];
  return order
    .filter((id) => counts.has(id))
    .map((id) => ({ id, label: BUCKETS.find((b) => b.id === id)?.label ?? OTHER_LABEL, count: counts.get(id)! }))
    .sort((a, b) => b.count - a.count);
}

// ---- Tallies ---------------------------------------------------------------------------------

export function tally(changes: Pick<ConsultChange, "id">[], votes: Vote[]): Tallies {
  return {
    voters: countVoters(votes),
    changes: changes.map((c) => {
      const mine = votes.filter((v) => v.changeId === c.id);
      const support = mine.filter((v) => v.stance === "support").length;
      const oppose = mine.length - support;
      const comments = mine
        .filter((v) => v.comment)
        .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
        .slice(0, LATEST_COMMENTS)
        .map((v) => ({ stance: v.stance, text: v.comment, at: v.at }));
      return {
        changeId: c.id,
        support,
        oppose,
        supportShare: mine.length ? support / mine.length : 0,
        comments,
        concerns: bucketConcerns(mine.filter((v) => v.stance === "oppose").map((v) => v.comment)),
      };
    }),
  };
}

/** The votes one voter has cast, by change. */
export function votesOf(votes: Vote[], voterId: string | null): Record<string, { stance: Stance; comment: string }> {
  const out: Record<string, { stance: Stance; comment: string }> = {};
  if (!voterId) return out;
  for (const v of votes) if (v.voterId === voterId) out[v.changeId] = { stance: v.stance, comment: v.comment };
  return out;
}
