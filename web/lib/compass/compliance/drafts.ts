// Server-only: rule drafts proposed by local Gemma from policy documents, awaiting
// human review. Drafts never change engine verdicts — approved ones are the queue a
// developer maps into data/compliance/rules/*.json (with a rule kind + examples).

import { promises as fs } from "fs";
import path from "path";

export const PAGES_DIR = path.join(process.cwd(), "..", "policy_sources", "pages"); // gitignored source docs
export const DRAFTS_FILE = path.join(process.cwd(), "data", "compliance", "drafts.json");

export interface Draft {
  id: string;
  doc: string; // slug
  docTitle: string;
  page: number;
  title: string;
  kind: "threshold" | "rate" | "date" | "requirement" | "exemption" | "definition";
  metric?: string;
  operator?: string;
  value?: number | string | null;
  unit?: string;
  applies_to?: string;
  effective_from?: string | null;
  quote: string;
  quote_verified: boolean;
  status: "pending" | "approved" | "rejected";
  note?: string;
  created: string;
  reviewed?: string;
}

export async function readDrafts(): Promise<Draft[]> {
  try {
    return JSON.parse(await fs.readFile(DRAFTS_FILE, "utf-8")).drafts ?? [];
  } catch {
    return [];
  }
}

export async function writeDrafts(drafts: Draft[]) {
  await fs.writeFile(
    DRAFTS_FILE,
    JSON.stringify({ _note: "Rule candidates drafted by local Gemma 4 from policy_sources; status set by human review. Not used by the engine until mapped into rules/.", drafts }, null, 1)
  );
}

export async function readDoc(slug: string): Promise<{ title: string; file: string; pages: { page: number; text: string }[] }> {
  if (!/^[a-z0-9_]+$/.test(slug)) throw new Error("bad doc");
  return JSON.parse(await fs.readFile(path.join(PAGES_DIR, `${slug}.json`), "utf-8"));
}

/** Whitespace/case-insensitive containment — PDF text often loses spaces. */
export const squash = (s: string) => s.toLowerCase().replace(/[\s ]+/g, "").replace(/[“”"']/g, "").replace(/[—–]/g, "-");
