// verify-next-transplant.ts: checks for "Transplant this plan" (Singapore plan scored in an India city).
//
// Run: npx tsx scripts/verify-next-transplant.ts
// No server, no browser and no network: the India side is scored with the same pure function the
// India urban API calls, and the request body is validated with the API's own validators.

import type { WorldModifier } from "../lib/compass/world/types";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

function mod(id: string, kind: string | undefined, geometry: WorldModifier["geometry"], effects: WorldModifier["effects"], capexUsd: number): WorldModifier {
  return { id, label: id, kind, geometry, effects, economics: { capexUsd, annualOpexUsd: 0, lifetimeYears: 20 }, metadata: { createdBy: "user", confidence: "calibrated proxy", builtYear: 2026 } };
}

async function main() {
  const t = await import("../lib/next/transplant");
  const geo = await import("../lib/next/geo");
  const { KIND_META } = await import("../lib/next/kinds");
  const { INDIA_CITIES } = await import("../lib/india/cities");
  const { roofPolygon } = await import("../lib/india/geometry");
  const { simulateUrban, validateUrbanInputs, DEFAULT_URBAN_INPUTS } = await import("../lib/india/urban");
  const { estimatedRoof, DEFAULT_SOLAR_ASSUMPTIONS } = await import("../lib/india/solar");
  const { capexForModifier } = await import("../lib/compass/finance/intervention");

  const c: [number, number] = [103.742, 1.333];
  const line500 = geo.lineAt(c, 500);
  const square50 = geo.squareAt(c, 50);
  const point = { type: "Point", coordinates: c } as const;

  const trees = mod("trees-line", "trees", line500, { shadeDelta: 0.45 }, 45_000);
  const grove = mod("trees-zone", "trees", square50, { shadeDelta: 0.45 }, 9_000);
  const walkway = mod("walkway", "covered_walkway", geo.lineAt(c, 200), { rainProtectionDelta: 0.5, shadeDelta: 0.2 }, 222_000);
  const solar = mod("solar", "solar", point, { solarAnnualKWhDelta: 120_000 }, 74_700);
  const busStop = mod("bus-stop", "bus_stop", point, { busWaitDeltaMin: -3 }, 80_000);
  const cycle = mod("cycle", "cycle_lane", geo.lineAt(c, 800), { cycleMaxKmExtension: 1, safetyDelta: { cycle: 0.3 } }, 456_000);
  const farm = mod("farm", "rooftop_farm", square50, {}, 100_000);
  const treeSpot = mod("tree-spot", "trees", point, { shadeDelta: 0.45 }, 1_000);
  const derived = mod("derived-trees", undefined, line500, { shadeDelta: 0.45 }, 45_000);
  const plan = [trees, grove, walkway, solar, busStop, cycle, farm, treeSpot];
  const city = INDIA_CITIES[0];

  // ---- Sizes ----
  console.log("\nSizes from geometry");
  const dLine = t.describeChange(trees), dZone = t.describeChange(grove), dPoint = t.describeChange(solar);
  check("a line reports its length only", near(dLine.lengthM!, 500, 1) && dLine.areaM2 == null && dLine.count == null, JSON.stringify(dLine));
  check("a zone reports its area only", near(dZone.areaM2!, 2500, 5) && dZone.lengthM == null && dZone.count == null, JSON.stringify(dZone));
  check("a spot reports a count of one", dPoint.count === 1 && dPoint.lengthM == null && dPoint.areaM2 == null);
  check("kind is read from the change", dLine.kind === "trees" && dPoint.kind === "solar" && t.describeChange(derived).kind === "trees");
  check("sizes match the shared measuring code", dLine.lengthM === geo.measure(line500).lengthM && dZone.areaM2 === geo.measure(square50).areaM2);

  // ---- Mapping ----
  console.log("\nMapping");
  const m = t.mapToIndia(plan, city, { year: 10 });
  const outcomes = ["carried", "scaled", "not_carried"];
  check("every change gets exactly one row", m.rows.length === plan.length && plan.every((p) => m.rows.filter((r) => r.id === p.id).length === 1));
  check("every row has one known outcome and a sentence", m.rows.every((r) => outcomes.includes(r.outcome) && r.text.length > 20));
  const row = (id: string) => m.rows.find((r) => r.id === id)!;
  check("trees become tree plots", row("trees-line").indiaField === "treePct" && row("trees-zone").indiaField === "treePct");
  check("a covered walkway becomes a shade structure and says rain cover is lost", row("walkway").indiaField === "shadePct" && /rain/i.test(row("walkway").text));
  check("a line states its assumed width", row("trees-line").assumedWidthM === t.ASSUMED_STRIP_WIDTH_M.trees && row("trees-line").text.includes(`${t.ASSUMED_STRIP_WIDTH_M.trees} m wide`));
  check("a zone uses its drawn area with no assumed width", row("trees-zone").assumedWidthM == null && near(row("trees-zone").sourceAreaM2!, 2500, 5));
  const unsupported = ["solar", "bus-stop", "cycle", "farm", "tree-spot"];
  check("unsupported changes are reported, not dropped", unsupported.every((id) => row(id).outcome === "not_carried" && (row(id).reason ?? "").length > 20 && row(id).text.startsWith("Cannot be carried over")));
  check("unsupported changes carry no India type or area", unsupported.every((id) => row(id).indiaField == null && row(id).carriedAreaM2 == null));
  check("a tree drawn as one spot has no size to carry", /single spot/.test(row("tree-spot").reason ?? ""));
  check("nothing is scaled when the plan fits", m.factor === 1 && m.rows.every((r) => r.outcome !== "scaled"));
  check("carried area equals drawn area when it fits", ["trees-line", "trees-zone", "walkway"].every((id) => near(row(id).carriedAreaM2!, row(id).sourceAreaM2!, 0.01)), `${row("trees-line").carriedAreaM2}`);

  // Every kind the Singapore tool knows has a decision.
  const allKinds = Object.keys(KIND_META);
  const perKind = allKinds.map((k) => t.mapToIndia([mod(k, k, line500, k === "mixed" ? {} : { shadeDelta: 0.1 }, 1000)], city).rows[0]);
  check("every Singapore change kind maps to one outcome", perKind.length === allKinds.length && perKind.every((r) => outcomes.includes(r.outcome)), allKinds.filter((_, i) => perKind[i].outcome !== "not_carried").join(", "));
  check("only trees, road to green and covered walkway carry over by kind", allKinds.filter((_, i) => perKind[i].outcome !== "not_carried").sort().join() === ["covered_walkway", "road_to_green", "trees"].join());

  // ---- Request body ----
  console.log("\nIndia request");
  const body = m.body!;
  let valid = true, siteArea = 0;
  try {
    validateUrbanInputs(body.inputs);
    siteArea = roofPolygon(body.vertices, city.bounds).areaM2;
  } catch (e) {
    valid = false;
  }
  check("the body passes the India API's own validators", valid && siteArea > 0);
  check("the site area reported is the area the API will compute", near(siteArea, m.site!.areaM2, 1e-6));
  check("shares of paving add up to the carried areas", near((body.inputs.treePct + body.inputs.shadePct) / 100 * m.site!.pavedM2, m.rows.reduce((s, r) => s + (r.carriedAreaM2 ?? 0), 0), 0.01));
  check("interventions with no Singapore origin stay at zero", body.inputs.coolRoofPct === 0 && body.inputs.permeablePct === 0 && body.inputs.gardenPct === 0 && body.inputs.harvestPct === 0);
  check("every other input is the sandbox default", Object.keys(DEFAULT_URBAN_INPUTS).every((k) => k === "treePct" || k === "shadePct" || (body.inputs as any)[k] === (DEFAULT_URBAN_INPUTS as any)[k]));
  check("the body works for every India city", INDIA_CITIES.every((ct) => {
    try {
      const b = t.mapToIndia(plan, ct).body!;
      simulateUrban(roofPolygon(b.vertices, ct.bounds).areaM2, b.inputs, b.year);
      return true;
    } catch {
      return false;
    }
  }));
  const empty = t.mapToIndia([solar, busStop], city);
  check("a plan with nothing to carry sends no request and says why", empty.body === null && empty.rows.length === 2 && empty.notes.length > 0);

  // ---- Limits ----
  console.log("\nSandbox limit");
  let limitHolds = false;
  try {
    simulateUrban(t.INDIA_SITE_LIMIT_M2 + 1, DEFAULT_URBAN_INPUTS, 0);
  } catch {
    limitHolds = simulateUrban(t.INDIA_SITE_LIMIT_M2, DEFAULT_URBAN_INPUTS, 0).areaM2 === t.INDIA_SITE_LIMIT_M2;
  }
  check("the limit constant is the India engine's limit", limitHolds);
  const bigPark = mod("big-park", "trees", geo.squareAt(c, 400), { shadeDelta: 0.45 }, 500_000);
  const big = t.mapToIndia([bigPark, walkway], city, { year: 10 });
  const bigRow = big.rows.find((r) => r.id === "big-park")!;
  check("an oversized plan is scaled down, not rejected", big.body !== null && big.factor > 0 && big.factor < 1 && bigRow.outcome === "scaled", `factor ${big.factor.toFixed(4)}`);
  check("the factor is stated in the row and the notes", bigRow.text.includes("Scaled down to the sandbox limit") && big.notes.some((n) => n.includes(big.factor.toFixed(4))));
  check("each scaled row carries factor times its drawn area", big.rows.filter((r) => r.outcome === "scaled").every((r) => near(r.carriedAreaM2!, r.sourceAreaM2! * big.factor, r.sourceAreaM2! * 1e-4) && r.factor === big.factor));
  check("the scaled site stays inside the limit and validates", big.site!.areaM2 <= t.INDIA_SITE_LIMIT_M2 && (() => {
    try {
      validateUrbanInputs(big.body!.inputs);
      roofPolygon(big.body!.vertices, city.bounds);
      return true;
    } catch {
      return false;
    }
  })());
  check("the year is kept inside the sandbox range", t.mapToIndia(plan, city, { year: 40 }).body!.year === t.INDIA_MAX_YEAR && t.mapToIndia(plan, city, { year: -3 }).body!.year === 0);

  // ---- Comparison ----
  console.log("\nComparison");
  const india = { cityName: city.name, inputs: body.inputs, result: simulateUrban(m.site!.areaM2, body.inputs, body.year) };
  const sgResult: any = {
    startYear: 2026, endYear: 2036, affectedEdges: 42,
    summary: { solarKWhOverHorizon: 1_200_000, tripsShiftedPerDay: 310, cumulativeCO2AvoidedTonnes: 900 },
    assumptions: [
      { name: "Grid carbon factor", value: "0.4 → 0.3 kgCO₂/kWh (2026→2036)", label: "policy pathway", source: "x" },
      { name: "Baseline heat exposure", value: "0.48", label: "measured", source: "x" },
      { name: "Adoption ramp", value: "10/20/…/95/100% over 10 years", label: "calibrated proxy", source: "x" },
    ],
  };
  const sg = t.summariseSingapore(plan, sgResult, m, "Jurong East");
  const cmp = t.compare(sg, india);
  check("Singapore cost covers only the carried changes", sg.carriedCapexUsd === 45_000 + 9_000 + 222_000 && sg.carriedChanges === 3 && sg.totalChanges === plan.length);
  check("at most four rows", cmp.rows.length >= 1 && cmp.rows.length <= 4, cmp.rows.map((r) => r.id).join(", "));
  check("every row has a positive value, a unit and a basis on both sides", cmp.rows.every((r) => [r.singapore, r.india].every((s) => s.value > 0 && s.unit.length > 0 && ["measured", "modelled", "assumed"].includes(s.basis) && s.note.length > 0)));
  check("no row for carbon, trips, solar or runoff", !cmp.rows.some((r) => /carbon|trip|solar|runoff/i.test(r.measure)));
  check("one-sided measures are listed with a reason instead", ["Carbon avoided", "Solar electricity", "Trips shifted", "Rain runoff held back", "Whole-plan totals"].every((name) => cmp.notCompared.some((n) => n.measure === name && n.reason.length > 20)));
  check("India cost row equals the engine's cost", cmp.rows.find((r) => r.id === "cost")!.india.value === india.result.costInr);
  check("shade row equals the engine's shade gain", cmp.rows.find((r) => r.id === "shade_area")!.india.value === india.result.delta.shadeM2);

  const noCost = t.compare({ ...sg, carriedCapexUsd: 0 }, india);
  check("a row is left out when one side lacks the measure", !noCost.rows.some((r) => r.id === "cost" || r.id === "cost_per_m2") && noCost.rows.some((r) => r.id === "shade_area"));
  const flat = simulateUrban(m.site!.areaM2, DEFAULT_URBAN_INPUTS, 10);
  check("no rows at all when the India side changed nothing", t.compare(sg, { ...india, inputs: DEFAULT_URBAN_INPUTS, result: flat }).rows.length === 0);
  const noRun = t.compare(t.summariseSingapore(plan, null, m, "Jurong East"), india);
  check("without a Singapore run, differences that need its inputs are left out", !noRun.differences.some((d) => ["What is counted", "Climate inputs", "Grid electricity carbon"].includes(d.topic)) && noRun.rows.length > 0);

  console.log("\nWhy the results differ");
  const topics = cmp.differences.map((d) => d.topic);
  check("differences have both sides filled in", cmp.differences.length >= 4 && cmp.differences.every((d) => d.singapore.length > 10 && d.india.length > 10), topics.join(" | "));
  const topic = (name: string) => cmp.differences.find((d) => d.topic.startsWith(name));
  check("grid factors quote each engine's own input", topic("Grid")!.singapore.includes("0.4 → 0.3") && topic("Grid")!.india.includes(String(DEFAULT_URBAN_INPUTS.gridKgKwh)));
  check("climate quotes the sandbox's sun and rain inputs", topic("Climate")!.india.includes(String(DEFAULT_URBAN_INPUTS.sunKwhM2Day)) && topic("Climate")!.india.includes(`${DEFAULT_URBAN_INPUTS.stormMm} mm`) && topic("Climate")!.singapore.includes("0.48"));
  check("tree growth quotes the maturity the sandbox applied", topic("Tree growth")!.india.includes("100%") && topic("Tree growth")!.india.includes(`${DEFAULT_URBAN_INPUTS.maturityYears} years`));
  check("tree cost quotes both unit costs", topic("Tree planting cost")!.singapore.includes("90,000") && topic("Tree planting cost")!.india.includes(String(DEFAULT_URBAN_INPUTS.treeCost)));
  check("rain cover quotes the walkway's own effect", topic("Rain cover")!.singapore.includes("0.5"));
  check("solar yield appears only when the plan has solar", !!topic("Solar yield") && !t.compare(t.summariseSingapore([trees], sgResult, t.mapToIndia([trees], city), "Jurong East"), india).differences.some((d) => d.topic.startsWith("Solar")));
  check("no size difference unless the plan was scaled", !topic("Size"));
  const bigIndia = { cityName: city.name, inputs: big.body!.inputs, result: simulateUrban(big.site!.areaM2, big.body!.inputs, big.body!.year) };
  const bigCmp = t.compare(t.summariseSingapore([bigPark, walkway], sgResult, big, "Jurong East"), bigIndia);
  check("a scaled plan says so in the differences and scales the Singapore side", bigCmp.differences.some((d) => d.topic === "Size") && near(bigCmp.rows.find((r) => r.id === "cost")!.singapore.value, (500_000 + 222_000) * big.factor, 1));

  // The yields quoted are the ones the two code bases use.
  const sgKwp = capexForModifier(mod("s", "solar", point, { solarAnnualKWhDelta: t.SG_SOLAR_YIELD_KWH_PER_KWP * 100 }, 0)).lines[0].detail;
  check("Singapore solar yield matches the engine", sgKwp.startsWith("100 kWp"), sgKwp);
  const roof = estimatedRoof(city.center.lat, city.center.lng, 200, "flat", "Drawn roof estimate", city);
  check("India solar yield and conversion match the rooftop tool", roof.estimation!.dcYieldPerKwp === t.INDIA_SOLAR_DC_YIELD_KWH_PER_KWP && DEFAULT_SOLAR_ASSUMPTIONS.acEfficiency === t.INDIA_SOLAR_AC_EFFICIENCY);

  // ---- Deterministic ----
  console.log("\nDeterministic");
  const again = t.mapToIndia(plan, city, { year: 10 });
  check("same plan and city give the same mapping and body", JSON.stringify(again) === JSON.stringify(m));
  check("same inputs give the same comparison", JSON.stringify(t.compare(t.summariseSingapore(plan, sgResult, again, "Jurong East"), india)) === JSON.stringify(cmp));
  check("the plan is not modified", JSON.stringify(plan) === JSON.stringify([trees, grove, walkway, solar, busStop, cycle, farm, treeSpot]) && trees.effects.shadeDelta === 0.45);
  const all = JSON.stringify([m, cmp, big, bigCmp]);
  check("plain wording: no em dashes", !all.includes("\u2014"));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
