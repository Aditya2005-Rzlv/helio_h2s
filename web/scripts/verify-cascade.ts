// Checks for the chain from a flood to food and to people. Run: npx tsx scripts/verify-cascade.ts
import fs from "node:fs";
import path from "node:path";
import { buildChain, blockCounts, PERSON_STATES, plainAccount, type Chain, type ChainInput } from "../lib/cascade/chain";
import { arrivalHour, planBlocks, type PeopleFile } from "../lib/flood/people";
import { checkNumbers } from "../lib/next/numbers";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, note = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${note ? `   [${note}]` : ""}`); };
const read = (p: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", p), "utf8"));
const earth = read("data/earth/layers.json");
const EARTH_ID: Record<string, string> = { hatyai_2025: "hat_yai", periyar_2018: "periyar" };

function inputFor(id: string): ChainInput {
  const meta = read(`data/flood/${id}/meta.json`), people = read(`data/flood/${id}/people.json`) as PeopleFile;
  const place = (Array.isArray(earth.places) ? earth.places : Object.values(earth.places)).find((p: any) => p.id === EARTH_ID[id]);
  const share = place?.layers?.land_cover?.share;
  return { country: meta.country, grid: meta.grid, frames: meta.frames, people, landCover: share ? { crop: share.crop ?? 0, water: share.water ?? 0 } : null, warning: { channel: "phone", issuedAtHour: arrivalHour(people, 0.05) - 12 } };
}

for (const id of ["hatyai_2025", "periyar_2018"]) {
  console.log(`\n${id}`);
  const input = inputFor(id);
  const c = buildChain(input) as Chain;
  check("the chain builds", !("error" in c));
  for (const l of c.links) console.log(`    ${l.title} (${l.basis}): ${l.says}`);
  const total = (t: Chain["timeline"][number]) => PERSON_STATES.reduce((s, x) => s + t.counts[x.id], 0);
  const first = total(c.timeline[0]);
  check("nobody appears or vanishes: every step holds the same people", c.timeline.every((t) => Math.abs(total(t) - first) < 1e-6 * first + 1e-6), `${Math.round(first)}`);
  check("that total is the people living where the water reaches", Math.abs(first - input.people.people_in_blocks) <= 1);
  check("every range is ordered low, central, high", c.links.every((l) => l.figures.every((f) => f.range.low <= f.range.value + 1e-9 && f.range.value <= f.range.high + 1e-9)));
  check("no count is negative", c.timeline.every((t) => PERSON_STATES.every((x) => t.counts[x.id] >= 0)));
  const crop = c.links.find((l) => l.id === "cropland"), loss = c.links.find((l) => l.id === "crop_loss");
  check("cropland under water is no more than the cropland there is", !crop || crop.figures[0].range.high <= crop.figures[1].range.value + 1e-9);
  check("harvest lost is between 0 and 100%", !loss || (loss.figures[0].range.low >= 0 && loss.figures[0].range.high <= 100));
  const dry = buildChain({ ...input, frames: input.frames.map((f: any) => ({ ...f, flooded_km2: 0 })) }) as Chain;
  check("no flooded area gives no cropland under water and no harvest lost", (dry.links.find((l) => l.id === "cropland")?.figures[0].range.high ?? 0) === 0 && (dry.links.find((l) => l.id === "crop_loss")?.figures[0].range.high ?? 0) === 0);
  const noCover = buildChain({ ...input, landCover: null }) as Chain;
  check("without land cover the crop and price links are left out, not guessed", !noCover.links.some((l) => l.id === "cropland" || l.id === "crop_loss" || l.id === "price"));
  const plan = planBlocks(input.people, input.warning, input.country);
  const b = plan.find((x) => x.tDry === null || x.tDry - x.t03 > 96)!;
  check("a longer food stock never leaves more people short", !b || blockCounts(b, b.t03 + 90, 0.5, 7).cut_off_short_of_food <= blockCounts(b, b.t03 + 90, 0.5, 2).cut_off_short_of_food);
  check("the plain account uses only numbers the chain holds", checkNumbers(plainAccount(c), c.facts, (x) => Number.isInteger(x) && x >= 0 && x <= 3).ok, checkNumbers(plainAccount(c), c.facts, (x) => Number.isInteger(x) && x >= 0 && x <= 3).unsupported.slice(0, 6).join(", "));
}
check("a run with no time steps is refused", "error" in buildChain({ ...inputFor("hatyai_2025"), frames: [] }));

console.log(`\ncascade: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
