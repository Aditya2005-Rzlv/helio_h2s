// Who gains from a new station and a new bus stop, from the area's sampled residents.
// Run: npx tsx scripts/stress/s15-who-gains.ts [area ...]
import { loadBaselineWorld } from "../../lib/compass/world/buildWorld";
import { simulateTimeline } from "../../lib/compass/world/simulateTimeline";
import { accessContext, accessTimes } from "../../lib/compass/world/access";
import { buildKindModifier } from "../../lib/next/kinds";

(async () => {
  const ids = process.argv.slice(2).length ? process.argv.slice(2) : ["jurong_east", "tampines", "clementi", "ang_mo_kio"];
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  for (const id of ids) {
    const world = await loadBaselineWorld(id, 2026);
    const ctx = accessContext(id);
    if (!ctx?.people) {
      console.log(`${id}: no sampled residents`);
      continue;
    }
    const acc = accessTimes(ctx.cells, ctx.stations, ctx.stops, ctx.params);
    const populated = ctx.cells.map((c, i) => ({ c, a: acc[i] })).filter((x) => x.c.people >= 200);
    const farRail = [...populated].sort((a, b) => b.a.stationKm - a.a.stationKm)[0];
    const farStop = [...populated].sort((a, b) => b.a.stopKm - a.a.stopKm)[0];
    const hdbShare = ctx.people.list.filter((p) => p.hdb).length / ctx.people.list.length;
    console.log(`\n${id}: ${ctx.people.list.length} sampled residents x ${ctx.people.weight.toFixed(0)}, ${pct(hdbShare)} in public housing, ${ctx.cells.filter((c) => (c.hdbPeople ?? 0) > 0).length} of ${ctx.cells.length} cells hold public housing`);
    for (const [name, kind, at] of [["station where rail is furthest", "mrt_station", farRail], ["bus stop where stops are furthest", "bus_stop", farStop]] as const) {
      const p = simulateTimeline(world, [buildKindModifier(kind, { type: "Point", coordinates: [at.c.lng, at.c.lat] }, 2027)], 2026, 2036).summary.people;
      if (!p) {
        console.log(`  ${name}: nobody gains`);
        continue;
      }
      console.log(`  ${name}: ${p.residentsCloser} residents closer, ${p.commutersLeavingCar} commuters leave the car; of the gain: 65+ ${pct(p.seniors.shareOfGain)} (${pct(p.seniors.shareOfPeople)} of residents), low income ${pct(p.lowIncome.shareOfGain)} (${pct(p.lowIncome.shareOfPeople)}), public housing ${pct(p.publicHousing.shareOfGain)} (${pct(p.publicHousing.shareOfPeople)})`);
    }
  }
})();
