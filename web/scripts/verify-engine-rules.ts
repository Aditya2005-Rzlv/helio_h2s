// Checks for the engine's rules on input ranges, long horizons, repeatable uncertainty, road
// charges, solar sizing and the optimiser's two lists. Run: npx tsx scripts/verify-engine-rules.ts
import { effectError, yearError } from "../lib/compass/world/effectLimits";
import { horizonBand, simulateTimeline } from "../lib/compass/world/simulateTimeline";
import { loadBaselineWorld } from "../lib/compass/world/buildWorld";
import { adoptionRamp } from "../lib/compass/world/modifiers";
import { monteCarlo } from "../lib/compass/act/monteCarlo";
import { monteCarloFull } from "../lib/compass/act/monteCarloFull";
import { normal, seedFrom, uniform } from "../lib/compass/act/seeded";
import { PARAM_OVERRIDES } from "../lib/compass/world/agentChoice";
import { buildKindModifier, zoneChargingPoints } from "../lib/next/kinds";
import { roofSolar, solarForGeometry, ringAreaM2, SOLAR } from "../lib/compass/energy/solarSizing";
import { areaRoofs } from "../lib/compass/energy/roofData";
import { studioCandidates } from "../lib/compass/optimizer/studioCandidates";
import { computeFinancials } from "../lib/finance";
import type { WorldModifier } from "../lib/compass/world/types";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
};
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const square = (lng: number, lat: number, sideM: number) => {
  const dx = sideM / 2 / 111_320, dy = sideM / 2 / 110_574;
  return { type: "Polygon" as const, coordinates: [[[lng - dx, lat - dy], [lng + dx, lat - dy], [lng + dx, lat + dy], [lng - dx, lat + dy], [lng - dx, lat - dy]] as [number, number][]] };
};
const mod = (effects: any, economics: any = { capexUsd: 1000, annualOpexUsd: 10, lifetimeYears: 15 }): any => ({ label: "Test change", effects, economics });

(async () => {
  // ---- input ranges
  ok("an ordinary change passes", effectError(mod({ shadeDelta: 0.45, comfortDelta: { walk: 0.25 }, costMultiplier: { car: 1.25 } })) === null);
  ok("shade above 1 is refused", !!effectError(mod({ shadeDelta: 50 })));
  ok("a negative solar output is refused", !!effectError(mod({ solarAnnualKWhDelta: -5 })));
  ok("a hundredfold car cost is refused", !!effectError(mod({ costMultiplier: { car: 100 } })));
  ok("an unknown mode is refused", !!effectError(mod({ comfortDelta: { boat: 0.2 } })));
  ok("a non-number is refused", !!effectError(mod({ busWaitDeltaMin: "3" })) && !!effectError(mod({ shadeDelta: NaN })));
  ok("an unknown access node is refused", !!effectError(mod({ accessNode: "ferry" })) && effectError(mod({ accessNode: "rail" })) === null);
  ok("a negative or absurd cost is refused", !!effectError(mod({}, { capexUsd: -1 })) && !!effectError(mod({}, { capexUsd: 1e13 })));
  ok("every preset passes the limits", ["bus_stop", "mobility_hub", "mrt_station"].every((k) => effectError(buildKindModifier(k as any, { type: "Point", coordinates: [103.74, 1.33] }, 2027)) === null) && effectError(buildKindModifier("congestion_zone", square(103.74, 1.33, 800), 2027)) === null);
  ok("an ordinary year range passes", yearError(2026, 2036) === null && yearError(2026, 2056) === null);
  ok("years out of range, reversed or too far apart are refused", !!yearError(1990, 2000) && !!yearError(2036, 2026) && !!yearError(2026, 2061) && !!yearError(2020, 2055) && !!yearError(2026.5, 2036) && !!yearError("2026", 2036));

  // ---- long horizon
  const b10 = horizonBand(2026, 2036), b20 = horizonBand(2026, 2046);
  ok("the range is unchanged for a ten-year run to 2036", near(b10.low, 0.7, 1e-9) && near(b10.high, 1.35, 1e-9));
  ok("a longer run has a wider range", b20.low < b10.low && b20.high > b10.high && b20.low >= 0);

  // ---- take-up
  ok("take-up starts at about a third and is complete by the sixth year", near(adoptionRamp(0), 0.34, 1e-9) && adoptionRamp(5) === 1 && adoptionRamp(20) === 1 && adoptionRamp(-1) === 0);
  ok("take-up never falls", [0, 1, 2, 3, 4, 5].every((y) => adoptionRamp(y + 1) >= adoptionRamp(y)));

  // ---- repeatable uncertainty
  const u1 = uniform(7), u2 = uniform(7);
  ok("the same seed gives the same numbers", [1, 2, 3, 4, 5].every(() => u1() === u2()) && seedFrom("a") !== seedFrom("b"));
  const n = normal(11);
  const draws = Array.from({ length: 4000 }, () => n());
  const mean = draws.reduce((s, x) => s + x, 0) / draws.length;
  const sd = Math.sqrt(draws.reduce((s, x) => s + (x - mean) ** 2, 0) / draws.length);
  ok("seeded normal numbers have mean 0 and spread 1", Math.abs(mean) < 0.06 && near(sd, 1, 0.06), `mean ${mean.toFixed(3)}, sd ${sd.toFixed(3)}`);
  const q1 = monteCarlo(1000, 500, 500), q2 = monteCarlo(1000, 500, 500);
  ok("the quick band is the same on every call", q1.co2Tonnes.p10 === q2.co2Tonnes.p10 && q1.co2Tonnes.p90 === q2.co2Tonnes.p90 && q1.co2Tonnes.p10 < 1000 && q1.co2Tonnes.p90 > 1000);

  const world = await loadBaselineWorld("outram", 2026);
  const C: [number, number] = [world.edges.reduce((s, e) => s + e.midLng, 0) / world.edges.length, world.edges.reduce((s, e) => s + e.midLat, 0) / world.edges.length];
  const zone = buildKindModifier("congestion_zone", square(C[0], C[1], 1500), 2027);
  const f1 = monteCarloFull(world, [zone], 2026, 2036, "target_achieved", [], 24);
  const f2 = monteCarloFull(world, [zone], 2026, 2036, "target_achieved", [], 24);
  ok("the full band is the same on every call", f1.co2Tonnes.p10 === f2.co2Tonnes.p10 && f1.co2Tonnes.p50 === f2.co2Tonnes.p50 && f1.co2Tonnes.p90 === f2.co2Tonnes.p90, `${JSON.stringify(f1.co2Tonnes)} vs ${JSON.stringify(f2.co2Tonnes)}`);
  ok("the full band has width", f1.co2Tonnes.p90 > f1.co2Tonnes.p10);
  ok("the model's coefficients are back at their central values afterwards", PARAM_OVERRIDES.betaTimeMult === 1 && PARAM_OVERRIDES.betaCostMult === 1);

  // ---- road charge
  const z = simulateTimeline(world, [zone], 2026, 2036).summary;
  const none = simulateTimeline(world, [], 2026, 2036).summary;
  ok("a pricing zone raises revenue and lowers car share", (z.chargeRevenueUsdPerYear ?? 0) > 0 && (z.modeShareChange.car ?? 0) <= 0, `${z.chargeRevenueUsdPerYear}`);
  ok("no charge, no revenue", (none.chargeRevenueUsdPerYear ?? 0) === 0);
  ok("a zone's cost follows its boundary", zoneChargingPoints(square(C[0], C[1], 400)) === 4 && zoneChargingPoints(square(C[0], C[1], 2000)) === 16 && buildKindModifier("congestion_zone", square(C[0], C[1], 2000), 2027).economics.capexUsd === 640_000);

  // ---- heat per kilometre
  ok("heat per kilometre walked is reported", typeof z.heatPerActiveKmReducedPct === "number" && none.heatPerActiveKmReducedPct === 0);

  // ---- solar sizing
  const r = roofSolar(1000);
  ok("a 1,000 m2 roof carries 102 kWp", near(r.kwp, 1000 * SOLAR.usableRoof * SOLAR.kwpPerM2, 1e-9) && near(r.kwh, r.kwp * SOLAR.yieldKWhPerKwp, 1e-6) && Math.round(r.kwp) === 102);
  const sq = square(103.74, 1.33, 100);
  ok("a drawn zone is measured", near(ringAreaM2(sq.coordinates[0]), 10_000, 30), String(ringAreaM2(sq.coordinates[0])));
  ok("solar drawn as a zone, a line and a point", solarForGeometry(sq).basis === "drawn area" && near(solarForGeometry(sq).kwp, 1020, 5) && solarForGeometry({ type: "LineString", coordinates: [[103.74, 1.33], [103.741, 1.33]] }).basis === "canopy along a line" && solarForGeometry({ type: "Point", coordinates: [103.74, 1.33] }).kwh === SOLAR.defaultSiteKWh);
  const roofs = await areaRoofs("outram", 5000);
  ok("an area's roofs load, largest installation first, none below the minimum", roofs.length > 10 && roofs.every((x, i) => x.areaM2 >= SOLAR.minRoofM2 && (i === 0 || roofSolar(roofs[i - 1].areaM2, roofs[i - 1].kind).kwp >= roofSolar(x.areaM2, x.kind).kwp)));
  ok("a public housing roof carries panels on a third of it", near(roofSolar(1000, "public_housing").kwp, 1000 * 0.33 * SOLAR.kwpPerM2, 1e-9) && roofs.some((x) => x.kind === "public_housing") && roofs.some((x) => x.kind === "other"));
  ok("an unknown area has no roofs", (await areaRoofs("nowhere")).length === 0);
  const sg = computeFinancials(100_000, 80, "SG"), fr = computeFinancials(100_000, 80, "FR");
  ok("lifetime solar CO2 is less than twenty first years where the grid is getting cleaner", sg.co2_offset_tonnes_lifetime > 0 && sg.co2_offset_tonnes_lifetime < sg.co2_offset_tonnes_per_year * 20 && sg.grid_decline_per_year > 0, `${sg.co2_offset_tonnes_lifetime} vs ${sg.co2_offset_tonnes_per_year * 20}`);
  ok("with a flat grid only panel ageing lowers it", fr.grid_decline_per_year === 0 && fr.co2_offset_tonnes_lifetime > fr.co2_offset_tonnes_per_year * 18);

  // ---- optimiser lists
  const opt = await studioCandidates("outram", true);
  const ids = new Set(opt.suggestions.map((s) => s.modifier.id));
  ok("every candidate is in exactly one list", opt.lists.travel.length + opt.lists.energy.length === opt.suggestions.length && [...opt.lists.travel, ...opt.lists.energy].every((id) => ids.has(id)));
  ok("ranks run from 1 within each list", (["travel", "energy"] as const).every((l) => opt.lists[l].every((id, i) => opt.suggestions.find((s) => s.modifier.id === id)!.rankInList === i + 1)));
  const tr = opt.lists.travel.map((id) => opt.suggestions.find((s) => s.modifier.id === id)!.aloneBenefitCostRatio ?? -Infinity);
  ok("the travel list is in order of benefit-cost ratio", tr.every((v, i) => i === 0 || tr[i - 1] >= v));
  const picked = opt.suggestions.filter((s) => s.selected);
  ok("no more than two energy changes and one solar site are picked", picked.filter((s) => s.list === "energy").length <= 2 && picked.filter((s) => s.modifier.id.startsWith("opt_solar_")).length <= 1);
  ok("no travel change is picked whose costs exceed its benefits", picked.filter((s) => s.list === "travel").every((s) => (s.aloneBenefitCostRatio ?? 0) >= 1));
  const solar = opt.suggestions.filter((s) => s.modifier.id.startsWith("opt_solar_"));
  ok("solar is proposed on real roofs at their own size", solar.length >= 1 && solar.every((s) => (s.modifier.effects.solarAnnualKWhDelta ?? 0) > 0 && s.modifier.economics.capexUsd <= opt.budgetUsd * 0.4 + 1) && new Set(solar.map((s) => s.modifier.effects.solarAnnualKWhDelta)).size === solar.length);
  ok("rank stability is reported", !!opt.rankStability && opt.rankStability.sets === 4 && (opt.rankStability.topEnergyHeld ?? 0) <= 4 && Object.values(opt.rankStability.held).every((v) => v >= 0 && v <= 4));
  const again = await studioCandidates("outram", true);
  ok("the optimiser gives the same answer twice", JSON.stringify(again.lists) === JSON.stringify(opt.lists) && JSON.stringify(again.rankStability) === JSON.stringify(opt.rankStability));

  console.log(`engine rules: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
