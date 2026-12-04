// The flood people model against what was reported in the two floods it is run on, and against a
// household survey of who evacuates when warned. Published figures are in data/backtests/observed.json.
// Nothing is fitted: this prints the model beside each figure and the size of the miss.
// Run: npx tsx scripts/backtest-flood-people.ts
import fs from "fs";
import path from "path";
import { arrivalHour, peopleOutcome, type ChannelId, type PeopleFile } from "../lib/flood/people";
import observed from "../data/backtests/observed.json";
import assumptions from "../data/assumptions/flood_people.json";

const int = (x: number) => Math.round(x).toLocaleString("en-US");
const ratio = (model: number, seen: number) => `${(model / seen).toFixed(2)}x`;
const load = (id: string) => JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "flood", id, "people.json"), "utf8")) as PeopleFile;
const rows: { case: string; figure: string; seen: number; low: number; high: number }[] = [];
const line = (c: string, figure: string, seen: number, a: number, b: number) => {
  const low = Math.min(a, b), high = Math.max(a, b);
  rows.push({ case: c, figure, seen, low, high });
  const inside = seen >= low && seen <= high;
  console.log(`  ${figure.padEnd(58)} reported ${int(seen).padStart(9)}   model ${int(low).padStart(9)} to ${int(high).padEnd(9)} ${inside ? "reported figure is inside the model's range" : `model is ${ratio(seen < low ? low : high, seen)} the reported figure`}`);
};

for (const id of ["hatyai_2025", "periyar_2018"] as const) {
  const o = observed.flood_people[id];
  const file = load(id);
  const first = arrivalHour(file, 0.05);
  const [l0, l1] = o.warning.lead_hours;
  const run = (lead: number) => peopleOutcome(file, { channel: o.warning.channel as ChannelId, issuedAtHour: first - lead }, o.country);
  const a = run(l0), b = run(l1);
  console.log(`\n${id}: ${int(file.people_in_blocks)} people in flooded blocks in the model; warning by ${o.warning.channel}, ${l0} to ${l1} hours ahead`);
  const seen = Object.fromEntries(o.rows.map((r) => [r.id, r.value])) as Record<string, number>;
  const left = (x: typeof a) => x.leftBeforeWater + x.walkedOutThroughWater;
  const stayed = (x: typeof a) => x.stayedInWater + x.upstairs + x.needsRescue;
  if (id === "hatyai_2025") {
    line(id, "people who left their homes (reported: evacuated)", seen.evacuated, left(a), left(b));
    line(id, "places needed in public shelters (reported: evacuated)", seen.evacuated, a.shelterPlaces, b.shelterPlaces);
    line(id, "people still in flooded homes (reported: asked for help)", seen.asked_for_help, stayed(a), stayed(b));
    const perCase = seen.asked_for_help / 40000;
    line(id, "people needing rescue (reported: urgent cases x people a case)", seen.urgent_cases * perCase, a.needsRescue, b.needsRescue);
    console.log(`  largest single shelter held ${int(seen.largest_shelter)} of nine centres; the model's shelter need is ${int(Math.min(a.shelterPlaces, b.shelterPlaces))} to ${int(Math.max(a.shelterPlaces, b.shelterPlaces))} places`);
  } else {
    line(id, "places needed in public shelters (reported: in relief camps)", seen.in_relief_camps, a.shelterPlaces, b.shelterPlaces);
    line(id, "people who left their homes (reported: in relief camps)", seen.in_relief_camps, left(a), left(b));
    console.log(`  the camps held ${((seen.in_relief_camps / file.people_in_blocks) * 100).toFixed(0)}% as many people as the model has in flooded blocks; the district is larger than the modelled reach of river`);
    console.log(`  the model sends ${((assumptions.share_of_evacuees_using_public_shelter as unknown as Record<string, number>).India * 100).toFixed(0)}% of people who leave to a public shelter in India; that share was set from this flood`);
  }
}

// Who evacuates when warned. The survey gives the share warned and the share that left; the model's
// share that leaves is reach x most-who-respond x (1 - exp(-lead / scale)).
const e = Object.fromEntries(observed.flood_people.evacuation_rate.rows.map((r) => [r.id, r.value])) as Record<string, number>;
const r = assumptions.response;
const leaving = (lead: number) => e.warned_share * r.max_share_leaving_when_warned * (1 - Math.exp(-lead / r.lead_time_scale_hours));
console.log(`\nSurvey: ${(e.warned_share * 100).toFixed(0)}% of households warned, ${(e.evacuated_share * 100).toFixed(0)}% evacuated`);
for (const lead of [3, 6, 12, 24, 48]) console.log(`  model with the same share warned and ${String(lead).padStart(2)} h of warning: ${(leaving(lead) * 100).toFixed(0)}% leave`);
const ceiling = e.warned_share * r.max_share_leaving_when_warned;
const match = e.evacuated_share < ceiling ? -r.lead_time_scale_hours * Math.log(1 - e.evacuated_share / ceiling) : NaN;
console.log(`  the model gives the surveyed ${(e.evacuated_share * 100).toFixed(0)}% at ${match.toFixed(1)} h of warning; with a day or more it gives ${(leaving(24) * 100).toFixed(0)}% to ${(ceiling * 100).toFixed(0)}%`);

const inside = rows.filter((x) => x.seen >= x.low && x.seen <= x.high).length;
console.log(`\n${inside} of ${rows.length} reported figures fall inside the model's range`);
console.log("The shelter figures for both floods were used to set each country's shelter share and are not independent tests.");
