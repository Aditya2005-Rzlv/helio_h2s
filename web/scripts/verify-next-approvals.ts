// Approval record checks: what is accepted, what is stored, and the order it is read back in.
// Run: npx tsx scripts/verify-next-approvals.ts
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { APPROVAL_LIMITS, approvalTally, listApprovals, readApproval, saveApproval } from "../lib/next/approvals";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
};
const good = { decision: "applied", area: "tampines", changeIds: ["opt_shade_CG1|EW2", "opt_bus_3"], shocks: ["haze"], sessionId: "0b8ba7eb-ba4e-478c-9a02-d55b3f9c559f", numbersTraced: true };

async function main() {
  const r = readApproval(good);
  ok("a full decision is accepted", r.ok && r.value.team === "studio" && r.value.changeIds.length === 2 && r.value.sessionId === good.sessionId);
  ok("decision must be applied or declined", !readApproval({ ...good, decision: "maybe" }).ok);
  ok("area must be an id", !readApproval({ ...good, area: "../etc" }).ok);
  ok("at least one change", !readApproval({ ...good, changeIds: [] }).ok);
  ok("too many changes refused", !readApproval({ ...good, changeIds: Array.from({ length: APPROVAL_LIMITS.maxChanges + 1 }, (_, i) => `c${i}`) }).ok);
  ok("change ids with markup refused", !readApproval({ ...good, changeIds: ["<script>"] }).ok);
  ok("shock must be a type name", !readApproval({ ...good, shocks: ["Haze!"] }).ok);
  const loose = readApproval({ decision: "declined", area: "bedok", changeIds: ["a", "a"], sessionId: "x", numbersTraced: "yes", untracedNumbers: ["S$4.2M".repeat(20)] });
  ok("duplicates removed, bad session dropped, unknown trace state kept as unknown", loose.ok && loose.value.changeIds.length === 1 && loose.value.sessionId === null && loose.value.numbersTraced === null);
  ok("untraced numbers are cut to length", loose.ok && loose.value.untracedNumbers[0].length === 40);
  ok("free text is never stored", loose.ok && !("comment" in loose.value) && !("message" in loose.value));

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "approvals-"));
  try {
    ok("empty store lists nothing", (await listApprovals({ dir })).length === 0);
    const t0 = Date.UTC(2026, 10, 30, 8);
    if (!r.ok || !loose.ok) throw new Error("fixtures");
    const a = await saveApproval(r.value, { dir, now: t0 });
    await saveApproval(loose.value, { dir, now: t0 + 60_000 });
    await saveApproval({ ...r.value, numbersTraced: false, untracedNumbers: ["12%"] }, { dir, now: t0 + 120_000 });
    ok("record carries its time and id", a.at === "2026-11-30T08:00:00.000Z" && /^\d{13}-[a-f0-9]{12}$/.test(a.id));
    const list = await listApprovals({ dir, now: t0 + 200_000 });
    ok("newest first", list.length === 3 && list[0].numbersTraced === false && list[2].id === a.id);
    ok("no temporary files left", (await fs.readdir(dir)).every((f) => f.endsWith(".json")));
    const tally = approvalTally(list);
    ok("tally", tally.applied === 2 && tally.declined === 1 && tally.appliedWithUntracedNumbers === 1);
    ok("limit respected", (await listApprovals({ dir, now: t0 + 200_000, limit: 2 })).length === 2);
    await fs.writeFile(path.join(dir, "notes.txt"), "x");
    ok("other files are ignored", (await listApprovals({ dir, now: t0 + 200_000 })).length === 3);
    const later = t0 + (APPROVAL_LIMITS.keepDays + 1) * 86_400_000;
    ok("old records are not listed", (await listApprovals({ dir, now: later })).length === 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
  console.log(`approvals: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}
main();
