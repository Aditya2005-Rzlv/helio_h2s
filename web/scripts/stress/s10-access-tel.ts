// First look at the access model on the Thomson-East Coast Line stations (stages 2 to 4).
// The 2025 commute shares hold in today's world, which has the stations. Each area's shares are
// re-computed with the new stations taken away; the difference is the model's effect of opening them.
// Observed effects are from the stress-test table (census 2020 to survey 2025, less the change in
// eighteen control areas). Run: npx tsx scripts/stress/s10-access-tel.ts
import { accessTimes, cellBaseShares, pivotShares, type LngLat } from "../../lib/compass/world/access";
import { accessParams, areaCells, areaCommuteShares, areaWorkers, islandTransit } from "../../lib/compass/world/accessData";
import workplaces from "../../data/sg/workplaces.json";
import areasFile from "../../data/sg/areas.json";
import transit from "../../data/sg/transit.json";

const OBSERVED: [string, number, number][] = [
  ["marine_parade", 17.78, -9.88], ["outram", 11.25, -7.5], ["tanglin", 8.69, -10.37], ["ang_mo_kio", 7.49, -3.51], ["bedok", 4.39, -1.55],
  ["bukit_merah", 3.06, -0.96], ["bishan", 1.32, -2.03], ["toa_payoh", 0.42, 1.11], ["yishun", -0.02, -0.06], ["kallang", -0.81, -2.13],
];
const TEL = ["Springleaf", "Lentor", "Mayflower", "Bright Hill", "Upper Thomson", "Caldecott", "Stevens", "Napier", "Orchard Boulevard", "Orchard", "Great World", "Havelock", "Outram Park", "Maxwell", "Shenton Way", "Marina Bay", "Gardens by the Bay", "Tanjong Rhu", "Katong Park", "Tanjong Katong", "Marine Parade", "Marine Terrace", "Siglap", "Bayshore"];

(async () => {
  const weights = process.argv.slice(2).map(Number).filter(Number.isFinite);
  const t = islandTransit();
  // A station that already had another line stays in the "before" world.
  const codes = new Map((transit as any).stations.map((s: any) => [s.name, s.codes.length]));
  const isNew = (name: string) => TEL.includes(name) && !codes.get(name);
  const after: LngLat[] = t.stations.map((s) => s.at);
  const before: LngLat[] = t.stations.filter((s) => !isNew(s.name)).map((s) => s.at);
  console.log(`stations today ${after.length}, without the new line ${before.length}`);
  for (const w of weights.length ? weights : [accessParams().walkWeight]) {
    const p = { ...accessParams(), walkWeight: w };
    // Minutes saved on the last leg, by workplace area, then averaged over where each region's residents work.
    const saved: Record<string, number> = {};
    for (const id of Object.keys((workplaces as any).areas)) {
      const w = await areaWorkers(id);
      if (!w) continue;
      const b1 = accessTimes(w.cells, after, t.stops, p), b0 = accessTimes(w.cells, before, t.stops, p);
      let sum = 0, tot = 0;
      w.cells.forEach((c, i) => { sum += (b0[i].railMin - b1[i].railMin) * c.people; tot += c.people; });
      saved[id] = tot ? sum / tot : 0;
    }
    const destSaved = (areaId: string) => {
      const region = (areasFile as any).areas.find((a: any) => a.id === areaId)?.region;
      const dest = ((workplaces as any).destinations_by_home_region[region] ?? {}) as Record<string, number>;
      return Object.entries(dest).reduce((s, [j, share]) => s + share * (saved[j] ?? 0), 0);
    };
    let errRail = 0, errCar = 0, naive = 0, n = 0;
    const rows: string[] = [];
    for (const [id, obsRail, obsCar] of OBSERVED) {
      const cells = await areaCells(id);
      const area = areaCommuteShares(id);
      if (!cells.length || !area) { rows.push(`${id}: no data`); continue; }
      const a1 = accessTimes(cells, after, t.stops, p), a0 = accessTimes(cells, before, t.stops, p);
      const now = cellBaseShares(cells, a1, area, p);
      let rail0 = 0, car0 = 0, tot = 0, gain = 0;
      // Off by default: the observed figures are net of control areas, which removes an island-wide last-leg gain.
      const dest = process.env.WITH_DEST ? destSaved(id) : 0;
      cells.forEach((c, i) => {
        const s = pivotShares(now[i], { mrt: p.betaTime * (a0[i].railMin - a1[i].railMin + dest) }, p.lambda);
        rail0 += s.mrt * c.people; car0 += s.car * c.people; tot += c.people;
        if (a0[i].railMin - a1[i].railMin >= 1) gain += c.people;
      });
      const dRail = (area.mrt - rail0 / tot) * 100, dCar = (area.car - car0 / tot) * 100;
      errRail += Math.abs(dRail - obsRail); errCar += Math.abs(dCar - obsCar); naive += Math.abs(obsRail); n++;
      rows.push(`${id.padEnd(14)} rail ${dRail.toFixed(2).padStart(6)} (observed ${obsRail.toFixed(2).padStart(6)})  car ${dCar.toFixed(2).padStart(6)} (observed ${obsCar.toFixed(2).padStart(6)})  residents gaining ${(100 * gain / tot).toFixed(0)}%  last leg ${dest.toFixed(2)} min`);
    }
    console.log(`\nwalk weight ${w}`);
    rows.forEach((r) => console.log("  " + r));
    console.log(`  mean absolute error: rail ${(errRail / n).toFixed(2)} pp, car ${(errCar / n).toFixed(2)} pp; assuming no effect: rail ${(naive / n).toFixed(2)} pp`);
  }
})();
