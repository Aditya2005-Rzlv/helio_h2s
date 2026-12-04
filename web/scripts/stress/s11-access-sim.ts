// A new station and a new bus stop through the full timeline simulation, for a few areas.
// Run: npx tsx scripts/stress/s11-access-sim.ts [area ...]
import { loadBaselineWorld } from "../../lib/compass/world/buildWorld";
import { simulateTimeline } from "../../lib/compass/world/simulateTimeline";
import { buildKindModifier } from "../../lib/next/kinds";
import { accessContext } from "../../lib/compass/world/access";

(async () => {
  const ids = process.argv.slice(2).length ? process.argv.slice(2) : ["jurong_east", "tampines", "clementi", "marine_parade"];
  for (const id of ids) {
    const world = await loadBaselineWorld(id, 2026);
    const ctx = accessContext(id);
    if (!ctx) { console.log(`${id}: no access data`); continue; }
    const km = (a: number[], lng: number, lat: number) => Math.hypot((a[0] - lng) * 111, (a[1] - lat) * 110.6);
    // The cell furthest from rail that still holds at least 200 people, and the busiest existing stop.
    const far = ctx.cells.filter((c) => c.people >= 200).map((c) => ({ c, d: Math.min(...ctx.stations.map((s) => km(s, c.lng, c.lat))) })).sort((a, b) => b.d - a.d)[0];
    const busy = world.nodes.filter((n) => n.type === "bus_stop").sort((a, b) => (b.attrs.footfallDaily ?? 0) - (a.attrs.footfallDaily ?? 0))[0];
    const nearest = ctx.stations.map((s) => ({ s, d: km(s, far.c.lng, far.c.lat) })).sort((a, b) => a.d - b.d)[0].s;
    const run = (kind: string, at: [number, number], n = 1) => {
      const mods = Array.from({ length: n }, (_, i) => ({ ...buildKindModifier(kind as any, { type: "Point", coordinates: at }, 2027), id: `m${i}` }));
      const r = simulateTimeline(world, mods as any, 2026, 2036).summary;
      const pp = (x?: number) => ((x ?? 0) * 100).toFixed(2);
      return `${String(r.cumulativeCO2AvoidedTonnes).padStart(8)} t  rail ${pp(r.modeShareChange.mrt)} pp  bus ${pp(r.modeShareChange.bus)} pp  car ${pp(r.modeShareChange.car)} pp  trips off cars ${r.tripsShiftedPerDay}  benefit/yr $${r.userBenefitUsdPerYear}  BCR ${r.benefitCostRatio}`;
    };
    console.log(`\n${id}: furthest populated cell is ${far.d.toFixed(2)} km from rail`);
    console.log("  station where rail is furthest   ", run("mrt_station", [far.c.lng, far.c.lat]));
    console.log("  station on an existing station   ", run("mrt_station", [nearest[0], nearest[1]]));
    console.log("  bus stop where rail is furthest  ", run("bus_stop", [far.c.lng, far.c.lat]));
    console.log("  bus stop on the busiest stop     ", run("bus_stop", [busy.lng, busy.lat]));
    console.log("  same bus stop drawn three times  ", run("bus_stop", [far.c.lng, far.c.lat], 3));
  }
})();
