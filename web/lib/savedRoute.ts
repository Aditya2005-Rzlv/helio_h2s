// Server-only: save a route's whole answer once and serve it again for the same request.
//
// lib/replay.ts saves one model call. Some answers are built from several slow calls (a screen, a
// model, a search, an image edit), so this saves the finished JSON a route returned instead. It
// follows the same HELIOS_REPLAY switch:
//   off          the route runs as written
//   record       the route runs; a successful JSON answer is saved (an existing file is replaced)
//   replay       a saved answer is served when one exists for the request; otherwise the route runs
//   replay-only  a saved answer is served, or 503 REPLAY_MISS
//
// A saved answer is never passed off as a fresh one: the JSON carries `recorded: { at }` and the
// response carries the header `x-helios-saved`, and each screen that shows it says "Recorded".
//
// Files: <replay root>/route.<feature>/<key>.json

import { createHash } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { canonicalJson, replayMode, replayRoot, secretFindings, REPLAY_MISS_CODE, REPLAY_MISS_STATUS } from "@/lib/replay";

export const SAVED_HEADER = "x-helios-saved";

type Handler<R> = (req: R, ctx?: unknown) => Promise<Response>;

interface SavedFile {
  version: 1;
  feature: string;
  key: string;
  recordedAt: string;
  /** How long the route took when the answer was made, in milliseconds. */
  tookMs: number;
  /** The request the answer belongs to, after normalising, so a file can be audited by eye. */
  input: unknown;
  body: Record<string, unknown>;
}

/**
 * Ids made up in the browser for a hand-drawn change ("mod_3_lx2k9") differ on every visit and do
 * not change the answer, so they are written the same way in the key.
 */
const steady = (text: string): string => text.replace(/mod_\d+_[a-z0-9]+/g, "mod_n");

export const savedKey = (feature: string, keyed: unknown): string => createHash("sha256").update(canonicalJson({ v: 1, feature, input: keyed })).digest("hex");
const savedFile = (feature: string, key: string): string => path.join(replayRoot(), `route.${feature}`, `${key}.json`);

/** Save one answer. `keyed` is the request after `keyOf`; ids are steadied here. Refuses anything holding a credential. */
export async function writeSavedAnswer(feature: string, keyedRaw: unknown, body: Record<string, unknown>, tookMs: number): Promise<string | null> {
  const keyed = JSON.parse(steady(canonicalJson(keyedRaw ?? null)));
  const key = savedKey(feature, keyed);
  const out: SavedFile = { version: 1, feature, key, recordedAt: new Date().toISOString(), tookMs, input: keyed, body };
  const text = `${JSON.stringify(out)}\n`;
  const secrets = secretFindings(text);
  if (secrets.length) {
    console.warn(`[saved] ${feature}: answer not saved, it contains ${secrets.join(", ")}`);
    return null;
  }
  const file = savedFile(feature, key);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
  return file;
}

async function inputOf(req: Request): Promise<unknown> {
  if (req.method === "GET") return Object.fromEntries([...new URL(req.url).searchParams.entries()].sort(([a], [b]) => a.localeCompare(b)));
  return req
    .clone()
    .json()
    .catch(() => null);
}

/**
 * Wrap a route handler so its JSON answer can be saved once and served again.
 * `keyOf` picks the part of the request that decides the answer (default: all of it).
 * `worthSaving` turns down an answer that should not be kept, such as one a timeout cut short.
 */
export function savedRoute<R extends Request>(feature: string, handler: Handler<R>, keyOf: (input: any) => unknown = (x) => x, worthSaving: (body: any) => boolean = () => true): Handler<R> {
  return async (req, ctx) => {
    const mode = replayMode();
    if (mode === "off") return handler(req, ctx);
    let keyed: unknown;
    try {
      keyed = JSON.parse(steady(canonicalJson(keyOf(await inputOf(req)) ?? null)));
    } catch {
      return handler(req, ctx);
    }
    const key = savedKey(feature, keyed);
    const file = savedFile(feature, key);

    if (mode !== "record") {
      const text = await fs.readFile(file, "utf8").catch(() => null);
      if (text) {
        try {
          const saved = JSON.parse(text) as SavedFile;
          if (saved?.version === 1 && saved.key === key && saved.body && typeof saved.body === "object")
            return NextResponse.json({ ...saved.body, recorded: { at: saved.recordedAt } }, { headers: { [SAVED_HEADER]: `recorded; at=${saved.recordedAt}` } });
        } catch {
          // an unreadable file is treated as no file
        }
      }
      if (mode === "replay-only") return NextResponse.json({ error: "no saved answer for this request", code: REPLAY_MISS_CODE }, { status: REPLAY_MISS_STATUS });
      return handler(req, ctx);
    }

    const started = Date.now();
    const res = await handler(req, ctx);
    if (!res.ok || !/json/i.test(res.headers.get("content-type") ?? "")) return res;
    try {
      const body = await res.clone().json();
      if (body && typeof body === "object" && !Array.isArray(body) && !body.error && worthSaving(body)) {
        await writeSavedAnswer(feature, keyed, body, Date.now() - started);
      }
    } catch (e) {
      console.warn(`[saved] ${feature}: answer not saved (${(e as Error)?.message ?? "error"})`);
    }
    return res;
  };
}
