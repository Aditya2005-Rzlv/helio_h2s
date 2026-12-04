// replay-record.ts — inspect and maintain recorded model responses (lib/replay.ts).
//
// Run from web:
//   npx tsx scripts/replay-record.ts list                       what is recorded, per feature
//   npx tsx scripts/replay-record.ts verify                     every file parses and holds no secrets
//   npx tsx scripts/replay-record.ts prune --feature next.chat  delete one feature's files
//   npx tsx scripts/replay-record.ts prune --older-than 30      delete files recorded more than 30 days ago
//   (add --dry-run to prune to see what would go; both filters together delete files matching both)
//
// Recording itself is not done here: run the app with HELIOS_REPLAY=record and use the features
// (see data/replay/README.md). No server, no network, no model is called by this script.
// Secret values are loaded from the environment and .env files to scan for them; they are never printed.

import { promises as fs } from "fs";
import path from "path";
import { parseReplayRecord, replayRoot, secretFindings, type ReplayRecord } from "../lib/replay";

interface Entry {
  file: string;
  feature: string;
  bytes: number;
  text: string;
  record: ReplayRecord | null;
}

/** KEY=value lines of .env.local and .env, added to the secrets to scan for. tsx does not load them itself. */
async function envWithDotFiles(): Promise<Record<string, string | undefined>> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of [".env.local", ".env"]) {
    const raw = await fs.readFile(path.join(process.cwd(), name), "utf8").catch(() => "");
    for (const line of raw.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (!m || env[m[1]] !== undefined) continue;
      env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  }
  return env;
}

async function readAll(root: string): Promise<Entry[]> {
  const out: Entry[] = [];
  const features = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const dir of features) {
    if (!dir.isDirectory()) continue;
    for (const name of (await fs.readdir(path.join(root, dir.name))).sort()) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(root, dir.name, name);
      const text = await fs.readFile(file, "utf8");
      out.push({ file, feature: dir.name, bytes: Buffer.byteLength(text), text, record: parseReplayRecord(text) });
    }
  }
  return out;
}

const size = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} kB`);
const day = (iso: string) => iso.slice(0, 10);

function list(entries: Entry[], root: string) {
  console.log(`Recorded responses in ${root}`);
  if (!entries.length) return console.log("  none. Run the app with HELIOS_REPLAY=record and use the features to record some.");
  const byFeature = new Map<string, Entry[]>();
  for (const e of entries) byFeature.set(e.feature, [...(byFeature.get(e.feature) ?? []), e]);
  console.log(`  ${"feature".padEnd(24)} ${"files".padStart(5)}  ${"first recorded".padEnd(14)}  ${"last recorded".padEnd(13)}  size`);
  for (const [feature, list] of [...byFeature].sort(([a], [b]) => a.localeCompare(b))) {
    const dates = list.map((e) => e.record?.recordedAt).filter((d): d is string => !!d).sort();
    const unreadable = list.filter((e) => !e.record).length;
    console.log(`  ${feature.padEnd(24)} ${String(list.length).padStart(5)}  ${(dates[0] ? day(dates[0]) : "-").padEnd(14)}  ${(dates.length ? day(dates[dates.length - 1]) : "-").padEnd(13)}  ${size(list.reduce((n, e) => n + e.bytes, 0))}${unreadable ? `  (${unreadable} unreadable)` : ""}`);
  }
  console.log(`  total: ${entries.length} files, ${size(entries.reduce((n, e) => n + e.bytes, 0))}`);
}

async function verify(entries: Entry[]): Promise<boolean> {
  const env = await envWithDotFiles();
  let bad = 0;
  for (const e of entries) {
    const problems: string[] = [];
    if (!e.record) problems.push("not a well-formed recorded response");
    else {
      if (path.basename(e.file) !== `${e.record.key}.json`) problems.push("file name does not match its key");
      if (e.record.encoding === "base64" && !/^[A-Za-z0-9+/]*={0,2}$/.test(e.record.body)) problems.push("body is not valid base64");
      if (e.record.encoding === "utf8" && /json/i.test(e.record.contentType)) {
        try {
          JSON.parse(e.record.body);
        } catch {
          problems.push("body is labelled JSON but does not parse");
        }
      }
    }
    // Names of what was found only; the values are never printed.
    for (const s of secretFindings(e.text, env)) problems.push(`contains a secret: ${s}`);
    if (problems.length) {
      bad++;
      console.log(`  FAIL ${path.relative(process.cwd(), e.file)} — ${problems.join("; ")}`);
    }
  }
  console.log(bad ? `${bad} of ${entries.length} files have problems.` : `  ok   ${entries.length} files parse and contain no configured secret values, bearer tokens or key= parameters.`);
  return bad === 0;
}

async function prune(entries: Entry[], args: string[]) {
  const value = (flag: string) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const feature = value("--feature");
  const days = value("--older-than");
  const dryRun = args.includes("--dry-run");
  if (!feature && days === undefined) throw new Error("prune needs --feature <name> and/or --older-than <days>");
  if (days !== undefined && !(Number(days) >= 0)) throw new Error("--older-than takes a number of days");
  const cutoff = days === undefined ? null : Date.now() - Number(days) * 86_400_000;
  const gone = entries.filter((e) => {
    if (feature && e.feature !== feature) return false;
    // A file whose date cannot be read is only removed by a feature-wide prune.
    if (cutoff !== null) return !!e.record && new Date(e.record.recordedAt).getTime() < cutoff;
    return true;
  });
  for (const e of gone) {
    if (!dryRun) await fs.unlink(e.file);
    console.log(`  ${dryRun ? "would delete" : "deleted"} ${path.relative(process.cwd(), e.file)}`);
  }
  console.log(`${dryRun ? "Would delete" : "Deleted"} ${gone.length} of ${entries.length} files (${size(gone.reduce((n, e) => n + e.bytes, 0))}).`);
}

async function main() {
  const [command = "list", ...args] = process.argv.slice(2);
  const root = replayRoot();
  const entries = await readAll(root);
  if (command === "list") return list(entries, root);
  if (command === "verify") {
    list(entries, root);
    if (!(await verify(entries))) process.exitCode = 1;
    return;
  }
  if (command === "prune") return prune(entries, args);
  console.log("usage: npx tsx scripts/replay-record.ts [list | verify | prune --feature <name> | prune --older-than <days>] [--dry-run]");
  process.exitCode = 2;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
