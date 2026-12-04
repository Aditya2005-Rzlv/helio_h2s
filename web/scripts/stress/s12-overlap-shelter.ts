// Overlap and shelter rules through the full simulation.
// Run: npx tsx scripts/stress/s12-overlap-shelter.ts [area]
import { loadBaselineWorld } from "../../lib/compass/world/buildWorld";
import { simulateTimeline } from "../../lib/compass/world/simulateTimeline";
import { accessContext, accessTimes } from "../../lib/compass/world/access";
import type { WorldModifier } from "../../lib/compass/world/types";

(async () => {
  const id = process.argv[2] ?? "jurong_east";
  const world = await loadBaselineWorld(id, 2026);
  const ctx = accessContext(id)!;
  const sim = (mods: WorldModifier[]) => simulateTimeline(world, mods, 2026, 2036).summary;
  const show = (name: string, r: any) =>
    console.log(`  ${name.padEnd(40)} ${String(r.cumulativeCO2AvoidedTonnes).padStart(8)} t  benefit/yr $${r.userBenefitUsdPerYear}  rail ${(r.modeShareChange.mrt * 100).toFixed(2)} bus ${(r.modeShareChange.bus * 100).toFixed(2)} car ${(r.modeShareChange.car * 100).toFixed(2)}`);
  const walkway = (idn: string, line: [number, number][]): WorldModifier => ({
    id: idn,
    label: "Covered walkway",
    kind: "covered_walkway" as any,
    geometry: { type: "LineString", coordinates: line },
    effects: { shadeDelta: 0.45, rainProtectionDelta: 0.5, comfortDelta: { walk: 0.25 } },
    economics: { capexUsd: 500_000, annualOpexUsd: 10_000, lifetimeYears: 15 },
    metadata: { createdBy: "user", confidence: "literature-derived", builtYear: 2027 },
  });
  // From a populated cell 300 to 600 m from its station, straight to that station.
  const km = (a: number[], b: number[]) => Math.hypot((a[0] - b[0]) * 111.3, (a[1] - b[1]) * 110.6);
  const acc = accessTimes(ctx.cells, ctx.stations, ctx.stops, ctx.params);
  const pick = ctx.cells
    .map((c, i) => ({ c, a: acc[i] }))
    .filter((x) => x.a.stationKm > 0.3 && x.a.stationKm < 0.6)
    .sort((a, b) => b.c.people - a.c.people)[0];
  const station = ctx.stations.map((s) => ({ s, d: km(s, [pick.c.lng, pick.c.lat]) })).sort((a, b) => a.d - b.d)[0].s;
  const toStation: [number, number][] = [[pick.c.lng, pick.c.lat], [station[0], station[1]]];
  const mid: [number, number] = [(pick.c.lng + station[0]) / 2, (pick.c.lat + station[1]) / 2];
  const away: [number, number][] = [[pick.c.lng + 0.02, pick.c.lat + 0.02], [pick.c.lng + 0.024, pick.c.lat + 0.02]];
  console.log(`${id}: walkway from a cell of ${Math.round(pick.c.people)} residents, ${(pick.a.stationKm * 1000).toFixed(0)} m from its station`);
  show("walkway to the station", sim([walkway("a", toStation)]));
  show("the same walkway drawn twice", sim([walkway("a", toStation), walkway("b", toStation)]));
  show("first half, then second half", sim([walkway("a", [toStation[0], mid]), walkway("b", [mid, toStation[1]])]));
  show("first half only", sim([walkway("a", [toStation[0], mid])]));
  show("same length two kilometres away", sim([walkway("a", away)]));
})();
