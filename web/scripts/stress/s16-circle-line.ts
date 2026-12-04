// The access model against the published Circle Line result.
// The published comparison: after the line opened, commuters living within 500 m of a new station
// moved to rail by 6.4 points more, and away from the car by 6.7 points more, than those living
// 500 to 1,000 m away. Here the stations that are on the Circle Line alone are taken out of today's
// network, each resident cell's shares are re-computed without them, and the same two rings are
// compared. Nothing is fitted. Run: npx tsx scripts/stress/s16-circle-line.ts
import { accessTimes, cellBaseShares, pivotShares, type LngLat } from "../../lib/compass/world/access";
import { accessParams, areaCells, areaCommuteShares, islandTransit } from "../../lib/compass/world/accessData";
import areasFile from "../../data/sg/areas.json";
import transit from "../../data/sg/transit.json";

const PUBLISHED = { rail: 6.4, car: -6.7 };
const km = (a: LngLat, b: LngLat) => Math.hypot((a[0] - b[0]) * 111.32 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 110.574);

(async () => {
  const t = islandTransit();
  const circleOnly = new Set((transit as any).stations.filter((s: any) => s.codes.length > 0 && s.codes.every((c: string) => /^C[CE]/.test(c))).map((s: any) => s.name));
  const removed = t.stations.filter((s) => circleOnly.has(s.name));
  const after: LngLat[] = t.stations.map((s) => s.at);
  const before: LngLat[] = t.stations.filter((s) => !circleOnly.has(s.name)).map((s) => s.at);
  console.log(`stations today ${after.length}; on the Circle Line alone ${removed.length}`);
  const p = accessParams();
  const rings = { near: { rail: 0, car: 0, people: 0, saved: 0 }, far: { rail: 0, car: 0, people: 0, saved: 0 } };
  const ids = (areasFile as any).areas.filter((a: any) => a.simulation === "ready").map((a: any) => a.id) as string[];
  for (const id of ids) {
    const area = areaCommuteShares(id);
    if (!area) continue;
    const cells = await areaCells(id);
    if (!cells.length) continue;
    // Only areas with a removed station nearby matter; skip the rest quickly.
    const close = cells.some((c) => removed.some((s) => km([c.lng, c.lat], s.at) <= 1));
    if (!close) continue;
    const a1 = accessTimes(cells, after, t.stops, p), a0 = accessTimes(cells, before, t.stops, p);
    const now = cellBaseShares(cells, a1, area, p);
    cells.forEach((c, i) => {
      const d = Math.min(...removed.map((s) => km([c.lng, c.lat], s.at)));
      if (d > 1) return;
      const was = pivotShares(now[i], { mrt: p.betaTime * (a0[i].railMin - a1[i].railMin) }, p.lambda);
      const ring = d <= 0.5 ? rings.near : rings.far;
      ring.rail += (now[i].mrt - was.mrt) * 100 * c.people;
      ring.car += (now[i].car - was.car) * 100 * c.people;
      ring.saved += (a0[i].railMin - a1[i].railMin) * c.people;
      ring.people += c.people;
    });
  }
  const mean = (r: typeof rings.near, k: "rail" | "car" | "saved") => (r.people ? r[k] / r.people : 0);
  for (const [name, r] of [["within 500 m", rings.near], ["500 to 1,000 m", rings.far]] as const)
    console.log(`${name.padEnd(15)} ${Math.round(r.people).toLocaleString("en-US").padStart(9)} residents  weighted minutes saved ${mean(r, "saved").toFixed(1)}  rail ${mean(r, "rail").toFixed(2)} pp  car ${mean(r, "car").toFixed(2)} pp`);
  const dRail = mean(rings.near, "rail") - mean(rings.far, "rail"), dCar = mean(rings.near, "car") - mean(rings.far, "car");
  console.log(`near ring less far ring: rail ${dRail.toFixed(2)} pp (published ${PUBLISHED.rail}), car ${dCar.toFixed(2)} pp (published ${PUBLISHED.car})`);
  console.log(`miss: rail ${(dRail - PUBLISHED.rail).toFixed(2)} pp, car ${(dCar - PUBLISHED.car).toFixed(2)} pp`);
})();
