// How strongly drivers respond to a pricing zone, measured on the corridors wholly inside it.
// Cordon schemes elsewhere cut car traffic entering the zone by roughly 10 to 30 percent.
// Run: npx tsx scripts/stress/s13-zone-response.ts [area ...]
import { loadBaselineWorld } from "../../lib/compass/world/buildWorld";
import { simulateTimeline } from "../../lib/compass/world/simulateTimeline";
import { cloneWorld, applyModifier, affectedEdgeWeights } from "../../lib/compass/world/modifiers";
import { modeShares } from "../../lib/compass/world/agentChoice";
import { buildKindModifier } from "../../lib/next/kinds";

(async () => {
  const ids = process.argv.slice(2).length ? process.argv.slice(2) : ["jurong_east", "tampines", "clementi", "outram"];
  for (const id of ids) {
    const world = await loadBaselineWorld(id, 2026);
    const lng = world.edges.reduce((s, e) => s + e.midLng, 0) / world.edges.length;
    const lat = world.edges.reduce((s, e) => s + e.midLat, 0) / world.edges.length;
    for (const sideM of [800, 2000]) {
      const dx = sideM / 2 / 111_320, dy = sideM / 2 / 110_574;
      const zone = buildKindModifier("congestion_zone", { type: "Polygon", coordinates: [[[lng - dx, lat - dy], [lng + dx, lat - dy], [lng + dx, lat + dy], [lng - dx, lat + dy], [lng - dx, lat - dy]]] }, 2026);
      const w = affectedEdgeWeights(world, zone);
      const after = cloneWorld(world, 2036);
      applyModifier(after, zone, 2036);
      let car0 = 0, car1 = 0;
      world.edges.forEach((e, i) => {
        if ((w.get(e.id) ?? 0) < 0.99) return;
        car0 += modeShares(e).car * e.totalTripsDaily;
        car1 += modeShares(after.edges[i]).car * e.totalTripsDaily;
      });
      const r = simulateTimeline(world, [zone], 2026, 2036).summary;
      console.log(`${id.padEnd(12)} ${sideM} m zone: car trips inside ${car0 ? (((car1 - car0) / car0) * 100).toFixed(1) : "n/a"}%  cost $${zone.economics.capexUsd}  revenue/yr $${r.chargeRevenueUsdPerYear}  driver loss+others/yr $${r.userBenefitUsdPerYear}  BCR ${r.benefitCostRatio}  CO2 ${r.cumulativeCO2AvoidedTonnes} t`);
    }
  }
})();
