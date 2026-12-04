// Item 5 — interaction: two changes together vs the sum of each alone.
// Run: npx tsx scripts/stress/s5-interaction.ts [area=tampines]
import { loadBaselineWorld, landmarks, make, staticEval, headline, lineAlong, edgeEnds, pointGeom, squareAt, mdTable, writeOut, r, type LL, type WorldModifier } from "./lib";

const AREA = process.argv[2] ?? "tampines";
(async () => {
  const world = await loadBaselineWorld(AREA, 2026);
  const L = landmarks(world);
  const e1 = L.byTrips[0];
  const [a, b] = edgeEnds(world, e1);
  const mid: LL = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const line = lineAlong(a, b, 1), pt = pointGeom(mid), zone = squareAt(mid, 1);
  // every change is put on the SAME place (the busiest corridor) so that they genuinely overlap
  const S: [string, WorldModifier][] = [
    ["bus_stop", make("bus_stop", pt, 2026, "i_bs")], ["bus_priority", make("bus_priority", line, 2026, "i_bp")], ["mrt_station", make("mrt_station", pt, 2026, "i_ms")],
    ["cycle_lane", make("cycle_lane", line, 2026, "i_cl")], ["link_bridge", make("link_bridge", line, 2026, "i_lb")], ["mobility_hub", make("mobility_hub", pt, 2026, "i_mh")],
    ["trees", make("trees", line, 2026, "i_tr")], ["covered_walkway", make("covered_walkway", line, 2026, "i_cw")],
    ["car_free", make("car_free", line, 2026, "i_cf")], ["road_to_green", make("road_to_green", line, 2026, "i_rg")], ["congestion_zone", make("congestion_zone", zone, 2026, "i_cz")],
    ["solar", make("solar", pt, 2026, "i_so")], ["ev_charging", make("ev_charging", pt, 2026, "i_ev")],
  ];
  const carOff = (m: WorldModifier[]) => { const s = staticEval(world, m); return s.base.trips.car - s.scen.trips.car; };
  const alone = S.map(([, m]) => ({ h: headline(world, [m]), car: carOff([m]) }));
  const rows: (string | number)[][] = [];
  const all: { pair: string; rCo2: number; rCar: number; rW: number; co2J: number; co2S: number }[] = [];
  for (let i = 0; i < S.length; i++) for (let j = i; j < S.length; j++) {
    const mj = i === j ? [S[i][1], { ...S[i][1], id: S[i][1].id + "_dup" }] : [S[i][1], S[j][1]];
    const hj = headline(world, mj), cj = carOff(mj);
    const co2S = alone[i].h.co2 + alone[j].h.co2, carS = alone[i].car + alone[j].car, wS = alone[i].h.welfarePv + alone[j].h.welfarePv;
    all.push({ pair: `${S[i][0]} + ${S[j][0]}`, rCo2: co2S ? hj.co2 / co2S : NaN, rCar: Math.abs(carS) > 1 ? cj / carS : NaN, rW: Math.abs(wS) > 1000 ? hj.welfarePv / wS : NaN, co2J: hj.co2, co2S });
  }
  const dev = (x: number) => (Number.isFinite(x) ? Math.abs(Math.log(x)) : 0);
  const fl = all.filter((x) => Math.max(dev(x.rCo2), dev(x.rCar)) > Math.log(1.15)).sort((p, q) => Math.max(dev(q.rCo2), dev(q.rCar)) - Math.max(dev(p.rCo2), dev(p.rCar)));
  for (const x of fl) rows.push([x.pair, r(x.co2S, 1), r(x.co2J, 1), r(x.rCo2, 2), r(x.rCar, 2), r(x.rW, 2)]);
  const rs = all.map((x) => x.rCo2).filter(Number.isFinite).sort((p, q) => p - q);
  const within = (lo: number, hi: number) => all.filter((x) => Number.isFinite(x.rCo2) && x.rCo2 >= lo && x.rCo2 <= hi).length;
  // whole package
  const allMods = S.map(([, m]) => m);
  const hAll = headline(world, allMods);
  const sumAll = alone.reduce((s, x) => s + x.h.co2, 0);
  const SAME = ["bus_stop + bus_stop", "bus_stop + bus_priority", "bus_priority + bus_priority", "cycle_lane + cycle_lane", "cycle_lane + link_bridge", "cycle_lane + mobility_hub", "trees + trees", "trees + covered_walkway", "covered_walkway + covered_walkway", "car_free + car_free", "car_free + congestion_zone", "car_free + road_to_green", "mrt_station + mrt_station", "bus_stop + mrt_station", "bus_stop + congestion_zone", "cycle_lane + car_free"];
  const sameRows = SAME.map((k) => all.find((x) => x.pair === k)).filter(Boolean).map((x) => [x!.pair, r(x!.co2S, 1), r(x!.co2J, 1), r(x!.rCo2, 2), r(x!.rCar, 2), r(x!.rW, 2)]);
  const text0 = `#### Pairs that work through the SAME mechanism on the same spot (where diminishing returns would be expected)\n\n` + mdTable(["pair", "sum of each alone, CO2 t", "together, CO2 t", "CO2 ratio", "car-trips-removed ratio", "traveller-benefit ratio"], sameRows) + "\n\n";
  const text = text0 + `### Interaction: joint vs sum of parts (item 5) — \`${AREA}\`\n\nReproduce: \`npx tsx scripts/stress/s5-interaction.ts ${AREA}\`\n\n13 changes placed on the same busiest corridor; all ${all.length} pairs (including each change with a copy of itself). Ratio = joint ÷ (A alone + B alone); 1.00 = purely additive.\n\n` +
    mdTable(["statistic", "value"], [["pairs tested", all.length], ["CO2 ratio: min / median / max", `${r(rs[0], 2)} / ${r(rs[Math.floor(rs.length / 2)], 2)} / ${r(rs[rs.length - 1], 2)}`], ["pairs with CO2 ratio inside 0.95–1.05", within(0.95, 1.05)], ["pairs inside 0.85–1.15", within(0.85, 1.15)], ["all 13 together: joint CO2 t vs sum of 13 alone", `${hAll.co2} vs ${r(sumAll, 1)} (ratio ${r(hAll.co2 / sumAll, 2)})`]]) +
    `\n\n#### Pairs more than 15% away from additive (CO2 or car trips)\n\n` + mdTable(["pair", "sum of each alone, CO2 t", "together, CO2 t", "CO2 ratio", "car-trips-removed ratio", "traveller-benefit ratio"], rows.length ? rows : [["none", "", "", "", "", ""]]) + "\n";
  await writeOut(`s5-interaction-${AREA}`, text, all);
})();
