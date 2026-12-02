// Stored flood simulation results, read from disk on the server.
//
// The files are written by heliosv2/ml/flood/export_app.py into data/flood/ (or the folder named by
// FLOOD_SIM_DATA_DIR): index.json, then one folder per case with meta.json, scores.json,
// scenarios.json, gauges.json and the PNG layers. Nothing here computes a flood: it reads what the
// simulation wrote and says plainly when a case, or the whole index, is not there.
//
// The types and the pure helpers the page uses live in components/flood/simShared.ts so the
// browser can import them without this file's disk access; they are re-exported here.

import { promises as fs } from "fs";
import path from "path";
import { KNOWN_CASES, PLANNING_KIND, type FloodCase, type FloodGauges, type FloodIndex, type FloodMeta, type FloodScenarios, type FloodScores, type IndexCase } from "@/components/flood/simShared";

export * from "@/components/flood/simShared";

export interface SimOptions {
  /** Folder that holds index.json and the case folders. */
  dir?: string;
}

export const floodDataDir = (o: SimOptions = {}): string => path.resolve(o.dir ?? process.env.FLOOD_SIM_DATA_DIR ?? path.join(process.cwd(), "data", "flood"));

const CASE_ID = /^[a-z0-9][a-z0-9_]{0,63}$/;
/** Case ids are lower-case letters, digits and underscores. "fixtures" belongs to the live feeds and is never a case. */
export const validCaseId = (id: unknown): id is string => typeof id === "string" && CASE_ID.test(id) && id !== "fixtures";

/**
 * Parses JSON written by Python. Python writes NaN and Infinity as bare words, which are not JSON;
 * when the strict parse fails, those words in value positions are read as null.
 */
export function parseExported(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return JSON.parse(text.replace(/([:\[,]\s*)(?:NaN|-?Infinity)(?=\s*[,\]}])/g, "$1null"));
  }
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    const v = parseExported(await fs.readFile(file, "utf8"));
    return v && typeof v === "object" ? (v as T) : null;
  } catch {
    return null;
  }
}

const notBuilt = (reason: string): FloodIndex => ({ available: false, kind: PLANNING_KIND, reason, cases: KNOWN_CASES.map((c) => ({ id: c.id, name: c.name, country: c.country, status: "not built" as const })) });

/** The list of cases. With no index file the known cases are listed as not built. */
export async function floodIndex(o: SimOptions = {}): Promise<FloodIndex> {
  const raw = await readJson<{ kind?: unknown; cases?: unknown }>(path.join(floodDataDir(o), "index.json"));
  if (!raw) return notBuilt("The simulation results have not been written yet (no index file).");
  if (!Array.isArray(raw.cases)) return notBuilt("The index file does not list any cases.");
  const cases: IndexCase[] = [];
  for (const c of raw.cases as Record<string, unknown>[]) {
    if (!c || !validCaseId(c.id)) continue;
    const known = KNOWN_CASES.find((k) => k.id === c.id);
    const base = { id: c.id, name: typeof c.name === "string" ? c.name : known?.name ?? c.id, country: typeof c.country === "string" ? c.country : known?.country ?? "" };
    const b = c.bounds;
    const boundsOk = Array.isArray(b) && b.length === 4 && b.every((x) => typeof x === "number" && Number.isFinite(x));
    if (c.status !== "ready" || !boundsOk) {
      cases.push({ ...base, status: "not built" });
      continue;
    }
    cases.push({ ...(c as unknown as IndexCase), ...base, status: "ready" });
  }
  return { available: true, kind: typeof raw.kind === "string" ? raw.kind : PLANNING_KIND, cases };
}

const metaOk = (m: FloodMeta | null): m is FloodMeta =>
  !!m && Array.isArray(m.bounds) && m.bounds.length === 4 && m.bounds.every((x) => typeof x === "number" && Number.isFinite(x)) && Array.isArray(m.frames) && !!m.max_depth && typeof m.max_depth.image === "string";

/** One case: meta, scores and scenarios. A case with no readable meta.json is "not built". */
export async function floodCase(id: string, o: SimOptions = {}): Promise<FloodCase> {
  if (!validCaseId(id)) return { status: "not built", id: String(id), reason: "That is not a case id." };
  const dir = path.join(floodDataDir(o), id);
  const meta = await readJson<FloodMeta>(path.join(dir, "meta.json"));
  if (!metaOk(meta)) return { status: "not built", id, reason: "This case has not been simulated yet: its result files are not on the server." };
  const [scores, scenarios] = await Promise.all([readJson<FloodScores>(path.join(dir, "scores.json")), readJson<FloodScenarios>(path.join(dir, "scenarios.json"))]);
  return {
    status: "ready",
    id,
    meta: { ...meta, observed: Array.isArray(meta.observed) ? meta.observed : [], assumptions: Array.isArray(meta.assumptions) ? meta.assumptions : [], sources: Array.isArray(meta.sources) ? meta.sources : [] },
    scores: scores && typeof scores.extent === "object" ? scores : null,
    scenarios: scenarios && Array.isArray(scenarios.scenarios) ? scenarios : null,
  };
}

/** Simulated and observed river levels per gauge, and the rain and inflow that drove the run. Null when not written. */
export async function floodGauges(id: string, o: SimOptions = {}): Promise<FloodGauges | null> {
  if (!validCaseId(id)) return null;
  const g = await readJson<FloodGauges>(path.join(floodDataDir(o), id, "gauges.json"));
  return g && Array.isArray(g.gauges) ? g : null;
}

export type FloodFile = { path: string; contentType: "image/png" | "application/json" } | { refused: string; status: 400 | 404 };

const TYPES: Record<string, "image/png" | "application/json"> = { ".png": "image/png", ".json": "application/json" };
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Resolves a file inside one case folder. Refuses anything else: other folders, absolute paths,
 * "..", odd characters, links that lead outside the case, and every type except .png and .json.
 */
export async function floodFilePath(id: string, rel: string, o: SimOptions = {}): Promise<FloodFile> {
  if (!validCaseId(id)) return { refused: "case is not a case id", status: 400 };
  if (typeof rel !== "string" || rel.length === 0 || rel.length > 200) return { refused: "path is missing or too long", status: 400 };
  if (rel.includes("\\") || rel.includes("\0") || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return { refused: "path must be relative to the case folder", status: 400 };
  const parts = rel.split("/");
  if (parts.length > 4 || parts.some((p) => !SEGMENT.test(p) || p.includes(".."))) return { refused: "path may only name a file inside the case folder", status: 400 };
  const contentType = TYPES[path.extname(rel).toLowerCase()];
  if (!contentType) return { refused: "only .png and .json files are served", status: 400 };
  const root = path.join(floodDataDir(o), id);
  const full = path.join(root, ...parts);
  if (!full.startsWith(root + path.sep)) return { refused: "path leaves the case folder", status: 400 };
  try {
    const [realRoot, real] = await Promise.all([fs.realpath(root), fs.realpath(full)]);
    if (!real.startsWith(realRoot + path.sep)) return { refused: "path leaves the case folder", status: 400 };
    if (!(await fs.stat(real)).isFile()) return { refused: "no such file", status: 404 };
    return { path: real, contentType };
  } catch {
    return { refused: "no such file", status: 404 };
  }
}
