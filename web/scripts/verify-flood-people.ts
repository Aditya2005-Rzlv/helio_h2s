// Checks on the flood people model (lib/flood/people.ts) against the stored block files.
// Run: npx tsx scripts/verify-flood-people.ts
import fs from "fs";
import path from "path";
import { CHANNELS, arrivalHour, peopleOutcome, planBlocks, stateAt, validPeopleFile, type PeopleFile, type Warning } from "../lib/flood/people";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) pass++;
  else {
    fail++;
    console.log(`FAIL ${name} ${detail}`);
  }
};

for (const [id, country] of [["hatyai_2025", "Thailand"], ["periyar_2018", "India"]] as const) {
  const file = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "flood", id, "people.json"), "utf8")) as PeopleFile;
  check(`${id}: file has the expected shape`, validPeopleFile(file) && file.blocks.length > 100);
  const scen = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "flood", id, "scenarios.json"), "utf8"));
  const exported = scen.scenarios.find((s: any) => s.id === scen.baseline_key).results.people_in_water_over_0p3m as number;
  // The block file is built from 12-hourly frames, the exported figure from the running maximum, so the file can only be lower.
  check(`${id}: people in blocks is within 15% below the exported count`, file.people_in_blocks <= exported * 1.01 && file.people_in_blocks >= exported * 0.85, `${file.people_in_blocks} vs ${exported}`);
  check(`${id}: every block's hours are in order`, file.blocks.every((b) => (b[4] === null || b[4] >= b[3]) && (b[6] === null || b[4] === null || b[6] >= b[4])));

  const first = arrivalHour(file, 0.05);
  const none: Warning = { channel: "none", issuedAtHour: 0 };
  const base = peopleOutcome(file, none, country);
  check(`${id}: no warning means nobody leaves early`, base.leftBeforeWater === 0);
  const sum = (o: typeof base) => o.leftBeforeWater + o.walkedOutThroughWater + o.stayedInWater + o.upstairs + o.needsRescue;
  check(`${id}: the five outcomes add up to everyone`, Math.abs(sum(base) - base.people) < 1);

  let prevRescue = base.needsRescue;
  for (const lead of [0, 6, 12, 24, 48]) {
    const o = peopleOutcome(file, { channel: "phone", issuedAtHour: first - lead }, country);
    check(`${id}: outcomes add up with ${lead} h of warning`, Math.abs(sum(o) - o.people) < 1);
    check(`${id}: more lead time never leaves more people needing rescue (${lead} h)`, o.needsRescue <= prevRescue + 1e-6);
    prevRescue = o.needsRescue;
  }
  let prev = Infinity;
  for (const c of CHANNELS) {
    const o = peopleOutcome(file, { channel: c.id, issuedAtHour: first - 24 }, country);
    check(`${id}: a channel that reaches more people leaves fewer needing rescue (${c.id})`, o.needsRescue <= prev + 1e-6);
    prev = o.needsRescue;
  }
  const w: Warning = { channel: "door", issuedAtHour: first - 24 };
  const plan = planBlocks(file, w, country);
  const total = plan.reduce((s, b) => s + b.people, 0);
  for (const h of file.frame_hours) {
    const s = stateAt(plan, h);
    const all = s.homeDry + s.away + s.homeInWater + s.upstairs + s.needsRescue;
    check(`${id}: at hour ${h} everyone is in exactly one state`, Math.abs(all - total) < 1 && Object.values(s).every((v) => v >= -1e-6), `${all} vs ${total}`);
  }
  check(`${id}: before the warning everyone is at home and dry`, stateAt(planBlocks(file, { channel: "door", issuedAtHour: 1e6 }, country), -1).homeDry > total - 1);
  const o24 = peopleOutcome(file, { channel: "phone", issuedAtHour: first - 24 }, country);
  console.log(`${id}: ${Math.round(base.people)} people; no warning: rescue ${Math.round(base.needsRescue)}, upstairs ${Math.round(base.upstairs)}, waded ${Math.round(base.walkedOutThroughWater)}; phone alert 24 h ahead: out early ${Math.round(o24.leftBeforeWater)}, rescue ${Math.round(o24.needsRescue)}, boat trips ${o24.boatTrips}, shelter places ${o24.shelterPlaces}`);
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
