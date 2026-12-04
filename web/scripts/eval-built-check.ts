// Labelled test set for the "Was it built?" photo check.
// Run: GEMINI_API_KEY=... npx tsx scripts/eval-built-check.ts
//
// Sends each photo in data/next/built_check_cases.json through the same code the API route uses
// (validate → Gemini vision → coerce → importance) and prints a confusion table of expected vs
// returned verdict. Without Gemini credentials or photos it prints exactly what is missing and
// exits 0 with SKIPPED. It never makes up a photo or a result.

import { existsSync, readFileSync } from "fs";
import path from "path";
import { geminiConfigured } from "@/lib/gemini";
import { KIND_META, type ModifierKind } from "@/lib/next/kinds";
import { VERDICTS, type Verdict } from "@/lib/next/builtCheck";
import { runBuiltCheck, validatePhoto, type CheckModifier } from "@/lib/next/builtCheckRun";

interface Case { id: string; file: string; kind: string; expectedVerdict: string; note?: string }

const ROOT = path.join(__dirname, "..");
const CASES_FILE = path.join(ROOT, "data/next/built_check_cases.json");
const PHOTO_DIR = path.join(ROOT, "data/next/built_check_photos");
const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

/** A stand-in change of the case's kind: due (planned 2024, checked for 2026) and mid-sized. */
function modifierFor(c: Case): CheckModifier {
  return {
    id: `case_${c.id}`,
    label: KIND_META[c.kind as ModifierKind].label,
    kind: c.kind,
    effects: {},
    economics: { capexUsd: 200_000, annualOpexUsd: 4_000, lifetimeYears: 20 },
    metadata: { createdBy: "user", confidence: "calibrated proxy", builtYear: 2024 },
  };
}

async function main() {
  const cases: Case[] = JSON.parse(readFileSync(CASES_FILE, "utf8")).cases ?? [];
  const bad = cases.filter((c) => !(c.kind in KIND_META) || !(VERDICTS as string[]).includes(c.expectedVerdict) || !MIME[path.extname(c.file).toLowerCase()]);
  if (bad.length) {
    console.error(`Invalid cases in ${path.relative(ROOT, CASES_FILE)} (unknown kind, verdict or file type): ${bad.map((c) => c.id).join(", ")}`);
    process.exit(1);
  }

  const missing: string[] = [];
  if (!geminiConfigured()) missing.push("Gemini credentials: set GEMINI_API_KEY (or GOOGLE_CLOUD_PROJECT on Cloud Run)");
  const present = cases.filter((c) => existsSync(path.join(PHOTO_DIR, c.file)));
  const absent = cases.filter((c) => !existsSync(path.join(PHOTO_DIR, c.file)));
  if (!present.length) missing.push(`photos: none of the ${cases.length} files exist under ${path.relative(ROOT, PHOTO_DIR)}/ (${absent.map((c) => c.file).join(", ")})`);

  if (missing.length) {
    console.log("SKIPPED: the labelled photo test set was not run. Missing:");
    for (const m of missing) console.log(`  - ${m}`);
    console.log("No photos or results were made up. Add real site photos and a key, then run again.");
    return;
  }
  if (absent.length) console.log(`Note: ${absent.length} of ${cases.length} cases have no photo and are left out: ${absent.map((c) => c.file).join(", ")}\n`);

  const table: Record<string, Record<string, number>> = {};
  for (const e of VERDICTS) table[e] = Object.fromEntries([...VERDICTS, "error"].map((g) => [g, 0]));
  let correct = 0;
  let ran = 0;

  for (const c of present) {
    const bytes = new Uint8Array(readFileSync(path.join(PHOTO_DIR, c.file)));
    const photo = validatePhoto(bytes, MIME[path.extname(c.file).toLowerCase()]);
    let got: Verdict | "error" = "error";
    let detail = "";
    if (photo.ok === false) detail = photo.error;
    else {
      const out = await runBuiltCheck({ modifier: modifierFor(c), year: 2026, bytes: photo.value.bytes, mimeType: photo.value.mimeType }, { key: process.env.GEMINI_API_KEY });
      if (out.ok === false) detail = out.error;
      else {
        got = out.value.result.verdict;
        detail = out.value.result.reason;
      }
    }
    ran++;
    table[c.expectedVerdict][got]++;
    const hit = got === c.expectedVerdict;
    if (hit) correct++;
    console.log(`${hit ? "✓" : "✗"} ${c.id.padEnd(28)} expected ${c.expectedVerdict.padEnd(13)} got ${String(got).padEnd(13)} ${detail.slice(0, 90)}`);
  }

  const cols = [...VERDICTS, "error"];
  console.log("\nConfusion table (rows: expected, columns: returned)");
  console.log(["".padEnd(14), ...cols.map((c) => c.padStart(13))].join(""));
  for (const e of VERDICTS) console.log([e.padEnd(14), ...cols.map((g) => String(table[e][g]).padStart(13))].join(""));
  console.log(`\n${correct} of ${ran} correct (${ran ? Math.round((100 * correct) / ran) : 0}%). This is a small set; treat the figure as a rough guide.`);
}

main().catch((e) => {
  console.error("eval-built-check crashed:", e);
  process.exit(1);
});
