// What the Singapore district engine says happens to bus and rail riders when fares change.
// Prints the rider response and the fare elasticity it implies, area by area.
// Run: npx tsx scripts/backtest-sg-fares.ts
import { loadBaselineWorld } from "../lib/compass/world/buildWorld";
import { simulateTimeline } from "../lib/compass/world/simulateTimeline";
import { buildFareChange } from "../lib/next/kinds";

const AREAS = ["jurong_east", "tampines", "bedok"];
const pct1 = (x: number) => `${(x * 100).toFixed(1)}%`;

(async () => {
  const elasticities: number[] = [];
  for (const area of AREAS) {
    const world = await loadBaselineWorld(area, 2026);
    const lng = world.nodes.reduce((s, n) => s + n.lng, 0) / world.nodes.length, lat = world.nodes.reduce((s, n) => s + n.lat, 0) / world.nodes.length;
    const d = 5 / 111 / 2;
    const ring: [number, number][] = [[lng - d, lat - d], [lng + d, lat - d], [lng + d, lat + d], [lng - d, lat + d], [lng - d, lat - d]];
    const zone = { type: "Polygon" as const, coordinates: [ring] };
    console.log(area);
    for (const pct of [-50, -10, 10, 30]) {
      const r = simulateTimeline(world, [buildFareChange(zone, 2027, pct)], 2026, 2036, "target_achieved", []);
      const b = r.baselineTimeline[r.baselineTimeline.length - 1].modeShare, a = r.timeline[r.timeline.length - 1].modeShare;
      const before = b.bus + b.mrt, after = a.bus + a.mrt;
      const e = Math.log(after / before) / Math.log(1 + pct / 100);
      if (Math.abs(pct) === 10) elasticities.push(e);
      console.log(`  fares ${pct > 0 ? "+" : ""}${pct}%: bus ${pct1(b.bus)} -> ${pct1(a.bus)}, rail ${pct1(b.mrt)} -> ${pct1(a.mrt)}, car ${pct1(b.car)} -> ${pct1(a.car)}; riders ${((after / before - 1) * 100).toFixed(1)}%, elasticity ${e.toFixed(2)}; CO2 avoided over ten years ${Math.round(r.summary.netCO2AvoidedTonnes)} t; public purse ${Math.round(r.summary.chargeRevenueUsdPerYear ?? 0).toLocaleString("en-US")} US$ a year`);
    }
  }
  const lo = Math.min(...elasticities), hi = Math.max(...elasticities);
  console.log(`\nFare elasticity of bus and rail riders for a 10% change: ${lo.toFixed(2)} to ${hi.toFixed(2)}.`);
  console.log("Reviews of measured fare elasticities put short-run values for city bus and rail at about -0.2 to -0.5; that range is quoted from memory of the literature and has not been read at source here.");
})();
