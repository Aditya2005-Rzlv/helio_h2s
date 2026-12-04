// verify-food-leadtime.ts: checks for the "how good is the forecast, and when" table (lib/food/leadTime.ts).
//
// Run: npx tsx scripts/verify-food-leadtime.ts
// No server and no browser. Every figure in the table must be a figure stored in
// data/food/season_update.json, and must agree with heliosv2/ml/satellite-update/model_card.json.

import { promises as fs } from "fs";
import path from "path";
import { SEASON_UPDATE, seasonVerdict, type SeasonUpdateArtefact } from "../lib/food/seasonUpdate";
import { LEAD_TIME_LEVEL, leadTimeTable } from "../lib/food/leadTime";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}
const A = SEASON_UPDATE;
const clone = (): SeasonUpdateArtefact => JSON.parse(JSON.stringify(A)) as SeasonUpdateArtefact;

async function main() {
  console.log("The table from the stored file");
  const t = leadTimeTable();
  for (const r of t.rows) console.log(`       ${r.when}: miss ${r.maePp}, change ${r.changePp ?? "n/a"}, width ${r.rangeWidthPp ?? "n/a"}; ${r.verdictText}`);
  console.log(`       ${t.summary}`);
  check("four rows in order: the stored forecast, then June, July, August", t.rows.map((r) => r.id).join() === "stored,month1,month2,month3" && /June/.test(t.rows[1].when) && /July/.test(t.rows[2].when) && /August/.test(t.rows[3].when));
  const conf = [1, 2, 3].map((m) => A.months[String(m)].error.confirmation);
  check("each error is the stored confirmation-years figure, not a recomputed one", t.rows[0].maePp === conf[0].baselineMae && t.rows.slice(1).every((r, i) => r.maePp === conf[i].updateMae));
  check("the change is this row minus the row above; the first row has none", t.rows[0].changePp === null && t.rows.slice(1).every((r, i) => Math.abs((r.changePp as number) - (r.maePp - t.rows[i].maePp)) < 5e-4));
  const lv = [1, 2, 3].map((m) => A.months[String(m)].levels[String(LEAD_TIME_LEVEL)].heldOut);
  check("range widths are the stored widths at the 0.8 level", t.rows[0].rangeWidthPp === lv[0].baseline.meanWidthPp && t.rows.slice(1).every((r, i) => r.rangeWidthPp === lv[i].update.meanWidthPp && r.rangeCoverage === lv[i].update.coverage));
  check("the rows and years counted are the file's own", t.errorN === conf[0].n && String(t.errorYears) === String(A.confirmationYears) && t.rangeN === lv[0].n && String(t.rangeYears) === String(A.rangeYears) && t.basis === "measured");
  check("each update carries the verdict the season-update module gives", t.rows.slice(1).every((r, i) => r.verdict === seasonVerdict(i + 1) && r.yearsBetter === conf[i].yearsBetter && r.years === conf[i].years) && t.rows[0].verdict === null);

  console.log("Saying where it did not help");
  const noGain = t.rows.slice(1).filter((r) => r.verdict !== "improved");
  check("an update that did not beat chance is said not to have helped, in its row", noGain.every((r) => /[Dd]id not/.test(r.verdictText)) && t.rows.slice(1).filter((r) => r.verdict === "improved").every((r) => /^Helped/.test(r.verdictText)));
  check("the summary says so when no update helped", noGain.length === 3 ? /did not measurably help at any point/.test(t.summary) : !/at any point/.test(t.summary), t.summary);
  const worse = t.rows.slice(1).filter((r) => (r.changePp as number) > 0);
  check("a later row with a larger miss than the row above is named in the summary", worse.every((r) => t.summary.includes(r.when.split(",")[0].replace("End of ", ""))) && (worse.length === 0 || /Waiting longer did not always help/.test(t.summary)), worse.map((r) => r.when).join("; ") || "none");
  check("the notes say there is no true before-the-season row, and why", t.notes.some((n) => /no true before-the-season row/.test(n) && /whole season's rain/.test(n)) && A.caveats.some((c) => /whole season's rain/.test(c)));
  check("the notes say the range and the error were measured on different years", String(A.rangeYears) === String(A.confirmationYears) || t.notes.some((n) => n.includes(String(A.rangeYears[0])) && n.includes(String(A.confirmationYears[0]))));
  const text = [t.summary, ...t.notes, ...t.rows.map((r) => `${r.when} ${r.verdictText}`)].join(" ");
  check("wording: no em dash, NaN or undefined", !/—|NaN|undefined|Infinity/.test(text));

  console.log("Rows the data cannot support are left out");
  const noJuly = clone();
  delete noJuly.months["2"];
  const a = leadTimeTable(noJuly);
  check("a missing month is left out, with a note, and the next row compares with the row above it", a.rows.map((r) => r.id).join() === "stored,month1,month3" && a.notes.some((n) => /End of July: left out/.test(n)) && Math.abs((a.rows[2].changePp as number) - (a.rows[2].maePp - a.rows[1].maePp)) < 5e-4);
  const noConf = clone();
  delete (noConf.months["3"].error as any).confirmation;
  const b = leadTimeTable(noConf);
  check("a month without a confirmation-years error is left out rather than filled from other years", b.rows.map((r) => r.id).join() === "stored,month1,month2" && b.notes.some((n) => /End of August: left out/.test(n)));
  const drift = clone();
  drift.months["2"].error.confirmation.baselineMae += 0.5;
  const c = leadTimeTable(drift);
  check("if the file disagrees with itself about the stored forecast, that row is left out and a note says why", !c.rows.some((r) => r.id === "stored") && c.rows[0].changePp === null && c.notes.some((n) => /Stored forecast: left out/.test(n)));
  const noRange = clone();
  delete noRange.months["1"].levels[String(LEAD_TIME_LEVEL)];
  const d = leadTimeTable(noRange);
  check("a range width that is not stored is left empty, not guessed", d.rows.find((r) => r.id === "month1")!.rangeWidthPp === null && d.rows.find((r) => r.id === "month2")!.rangeWidthPp !== null && d.notes.some((n) => /End of June: no range width/.test(n)));
  const empty = leadTimeTable({ ...clone(), months: {} });
  check("an empty file gives no rows and says there is nothing to compare", empty.rows.length === 0 && empty.notes.length === 3 && /nothing to compare/.test(empty.summary) && empty.errorN === null);
  const good = clone();
  good.months["2"].error.confirmation = { ...good.months["2"].error.confirmation, updateMae: 12.839, gainPp: 1, gainCi90ByYear: [0.5, 1.5] };
  const g = leadTimeTable(good);
  check("a month that did beat chance is reported as helping, and only that month", g.rows[2].verdict === "improved" && /^Helped/.test(g.rows[2].verdictText) && /helped at the end of July,/.test(g.summary) && !/at any point/.test(g.summary), g.summary);
  check("the stored file is not changed by any of this", JSON.stringify(leadTimeTable()) === JSON.stringify(t));

  console.log("Agreement with the model card of the satellite update");
  const card = JSON.parse(await fs.readFile(path.resolve(__dirname, "..", "..", "ml", "satellite-update", "model_card.json"), "utf8"));
  const key = `${A.feature}/${A.shape}`;
  const res = card.results?.[key];
  check("the model card holds results for the chosen correction", !!res && card.method?.chosen?.feature === A.feature && card.method?.chosen?.shape === A.shape, key);
  check("the table's errors equal the model card's confirmation-years errors", !!res && [1, 2, 3].every((m) => res[String(m)].confirmation.updateMae === t.rows[m].maePp && res[String(m)].confirmation.baselineMae === t.rows[0].maePp));
  check("confirmation years match the model card", String(card.method?.confirmationYears) === String(t.errorYears));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
