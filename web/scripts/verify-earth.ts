// Earth Engine layer checks: the stored file is complete, internally consistent and its images exist.
// Run: npx tsx scripts/verify-earth.ts
import { existsSync, readFileSync } from "fs";
import path from "path";
import { EARTH, bboxAreaKm2, earthFacts, earthPlace } from "../lib/earth/layers";
import { FLOOD_HISTORY, floodHistory, historyFacts, largestEvents } from "../lib/earth/history";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

ok("four places in three countries", EARTH.places.length === 4 && new Set(EARTH.places.map((p) => p.country)).size === 3);
ok("no layer failed when computed", EARTH.places.every((p) => Object.keys(p.errors).length === 0));
ok("lookup by id", earthPlace("hat_yai")?.country === "Thailand" && earthPlace("nowhere") === null);
ok("rectangle area is right for a known case", Math.abs(bboxAreaKm2([103.715, 1.305, 103.765, 1.355]) - 30.9) < 0.3, String(bboxAreaKm2([103.715, 1.305, 103.765, 1.355])));

for (const p of EARTH.places) {
  const L = p.layers;
  const area = bboxAreaKm2(p.bbox);
  ok(`${p.id}: base layers present`, !!(L.terrain && L.land_cover && L.population && L.built && L.heat && L.greenness));
  ok(`${p.id}: every layer names its dataset`, Object.values(L).every((l: any) => typeof l.source === "string" && l.source.length > 8));
  const shares = Object.values(L.land_cover!.share);
  ok(`${p.id}: land-cover shares sum to one`, Math.abs(shares.reduce((a, b) => a + b, 0) - 1) < 0.005, String(shares.reduce((a, b) => a + b, 0)));
  ok(`${p.id}: built surface fits inside the area`, L.built!.built_km2 > 0 && L.built!.built_km2 < area);
  ok(`${p.id}: elevation percentiles are ordered`, L.terrain!.min_m <= L.terrain!.p5_m && L.terrain!.p5_m <= L.terrain!.median_m && L.terrain!.median_m <= L.terrain!.p95_m && L.terrain!.p95_m <= L.terrain!.max_m);
  ok(`${p.id}: surface temperature is plausible and ordered`, L.heat!.p10_c < L.heat!.mean_c && L.heat!.mean_c < L.heat!.p90_c && L.heat!.p10_c > 15 && L.heat!.p90_c < 60 && L.heat!.scenes >= 5);
  ok(`${p.id}: water is cooler than built-up land`, L.heat!.mean_c_by_land_cover.water < L.heat!.mean_c_by_land_cover.built);
  ok(`${p.id}: density is plausible`, L.population!.residents / area > 100 && L.population!.residents / area < 60_000, String(L.population!.residents / area));
  for (const [k, o] of Object.entries(p.overlays)) {
    const file = path.join(process.cwd(), "public", o!.image);
    ok(`${p.id}: ${k} overlay image exists and is a PNG`, existsSync(file) && readFileSync(file).subarray(1, 4).toString() === "PNG");
    ok(`${p.id}: ${k} overlay covers the place rectangle`, o!.bounds.join() === p.bbox.join());
  }
  if (L.flood) {
    ok(`${p.id}: flood share matches area`, Math.abs(L.flood.flooded_km2 / area - L.flood.flooded_share_of_area) < 0.003, `${L.flood.flooded_km2 / area} vs ${L.flood.flooded_share_of_area}`);
    ok(`${p.id}: flood passes fall inside the stated window`, L.flood.scene_dates_during.length > 0 && L.flood.scene_dates_during.every((d) => d >= L.flood!.during[0] && d <= L.flood!.during[1]));
    ok(`${p.id}: flood layer states what radar misses`, /built-up/.test(L.flood.limits) && !!p.overlays.flood);
  }
  const facts = earthFacts(p);
  ok(`${p.id}: facts each carry a source`, facts.length >= 6 && facts.every((f) => f.source && f.value && !/NaN|undefined/.test(f.value)));
}
ok("flood cases are Hat Yai and Periyar", EARTH.places.filter((p) => p.layers.flood).map((p) => p.id).join() === "hat_yai,periyar");

// Flood history (lib/earth/history.ts)
for (const h of FLOOD_HISTORY.places) {
  const e = h.layers.flood_events;
  ok(`${h.id}: history uses the same rectangle as the other layers`, earthPlace(h.id)?.bbox.join() === h.bbox.join());
  ok(`${h.id}: mapped events are a subset of the record`, e.events.length === e.events_with_mapped_water && e.events_with_mapped_water <= e.events_in_record);
  ok(`${h.id}: events are dated inside the record and in order`, e.events.every((x, i) => x.began >= "2000" && x.ended < "2019" && x.began <= x.ended && (i === 0 || e.events[i - 1].began <= x.began)));
  ok(`${h.id}: land flooded twice is part of land flooded once`, e.flooded_twice_or_more_km2 <= e.flooded_at_least_once_km2 && e.residents_where_flooded_twice_or_more <= e.residents_where_flooded_at_least_once);
  ok(`${h.id}: no single event is larger than the union`, e.events.every((x) => x.km2 <= e.flooded_at_least_once_km2 + 0.01));
  ok(`${h.id}: the most-flooded place is flooded no more often than there are events`, e.most_times_one_place_flooded <= e.events_in_record);
  ok(`${h.id}: overlay images exist`, Object.values(h.overlays).every((o) => existsSync(path.join(process.cwd(), "public", o.image))));
  ok(`${h.id}: facts each carry a source`, historyFacts(h).length === 5 && historyFacts(h).every((f) => f.source && !/NaN|undefined/.test(f.value)));
  ok(`${h.id}: largest event is found`, largestEvents(h, 1)[0].km2 === Math.max(...e.events.map((x) => x.km2)));
}
ok("history states its limits, including the missing 2018 Kerala flood", /2018 Kerala/.test(FLOOD_HISTORY.limits) && /cloud/.test(FLOOD_HISTORY.limits));
ok("history covers the two flood places", FLOOD_HISTORY.places.map((p) => p.id).join() === "hat_yai,periyar" && floodHistory("jurong_east") === null);

console.log(`earth: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
