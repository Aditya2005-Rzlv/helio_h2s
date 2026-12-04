// verify-food-farm.ts — checks for the rooftop / building farm model and the `rooftop_farm` change.
//
// Run: npx tsx scripts/verify-food-farm.ts
// No server, no browser, no model. The simulation engine is called once, only to prove that a
// rooftop farm leaves its result untouched.

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CROP_MIXES, CROP_MIX_IDS, FARM_DEFAULTS, FARM_PARAMS, FARM_SYSTEMS, FARM_SYSTEM_IDS, VEG_NEED_KG_PER_PERSON_YEAR,
  compareRoofUses, estimateResidents, explainFarm, farmAssumptions, farmForGeometry, farmForModifier, simulateDevelopment, simulateFarm,
  type CropMixId, type FarmInput, type FarmResult, type FarmSystemId, type Range3,
} from "../lib/food/farm";
import { KIND_META, KIND_PRESETS, buildKindModifier, componentsOf, kindOf } from "../lib/next/kinds";
import { MESH_KEYS, objectMesh, objectSize } from "../lib/next/objectMeshes";
import { buildScene } from "../lib/next/sceneObjects";
import { expectedEvidence } from "../lib/next/builtCheck";
import { ADDABLE_KINDS, TOOL_DECLARATIONS, kindsInText } from "../lib/next/chat";
import { ROOF_SCREENING, answerFromFacts, buildingFacts, checkBuildingAnswer } from "../lib/next/askBuilding";
import { INDICATIVE_OWNER } from "../lib/next/trust";
import { measure, squareAt, distM } from "../lib/next/geo";
import { loadBaselineWorld } from "../lib/compass/world/buildWorld";
import { simulateTimeline } from "../lib/compass/world/simulateTimeline";
import fin from "../data/assumptions/finance.json";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const near = (x: number, y: number, tol = 1e-9) => Math.abs(x - y) <= tol * Math.max(1, Math.abs(x), Math.abs(y));
const ordered = (r: Range3) => r.low <= r.typical && r.typical <= r.high;

/** Every number anywhere in a result, with its path. */
function numbers(x: unknown, path = ""): [string, number][] {
  if (typeof x === "number") return [[path, x]];
  if (x && typeof x === "object") return Object.entries(x as Record<string, unknown>).flatMap(([k, v]) => numbers(v, path ? `${path}.${k}` : k));
  return [];
}
const allFinite = (x: unknown) => numbers(x).every(([, v]) => Number.isFinite(v));
const firstBad = (x: unknown) => numbers(x).find(([, v]) => !Number.isFinite(v))?.[0] ?? "";

const base: FarmInput = { roofAreaM2: 1000, usableShare: 0.6, system: "hydroponic_open", cropMix: "leafy", solarShare: 0, residents: 400 };
const C: [number, number] = [103.7423, 1.3336];

async function main() {
  console.log("\nDeterminism");
  check("same input → identical farm result", JSON.stringify(simulateFarm(base)) === JSON.stringify(simulateFarm({ ...base })));
  const devIn = { footprintM2: 1200, floors: 20, units: 160, peoplePerUnit: 3, roofUsableShare: 0.6, system: "hydroponic_open" as FarmSystemId, cropMix: "leafy" as CropMixId, podiumAreaM2: 800, indoorFarmFloors: 1 };
  check("same input → identical development result", JSON.stringify(simulateDevelopment(devIn)) === JSON.stringify(simulateDevelopment({ ...devIn })));
  check("same input → identical comparison and sentences", JSON.stringify(compareRoofUses(base)) === JSON.stringify(compareRoofUses(base)) && explainFarm(simulateFarm(base)).join("|") === explainFarm(simulateFarm(base)).join("|"));
  check("the input object is not changed", JSON.stringify(base) === JSON.stringify({ roofAreaM2: 1000, usableShare: 0.6, system: "hydroponic_open", cropMix: "leafy", solarShare: 0, residents: 400 }));

  console.log("\nHand-checked figures (open hydroponics, leafy greens, 1,000 m² roof, 60% usable)");
  const r = simulateFarm(base);
  check("growing area = 1000 × 0.6 = 600 m²", near(r.growingAreaM2, 600));
  check("typical harvest = 600 × 25 = 15,000 kg", near(r.kgPerYear.typical, 15000), String(r.kgPerYear.typical));
  check("per-person need = 400 g × 365 = 146 kg a year", near(VEG_NEED_KG_PER_PERSON_YEAR, 146) && r.needKgPerPersonYear === VEG_NEED_KG_PER_PERSON_YEAR);
  check("people covered = kg ÷ need", near(r.peopleFed.typical, 15000 / 146));
  check("residents' share = people covered ÷ residents", near(r.residentsShare!.typical, 15000 / 146 / 400));
  check("water = kg × litres per kg", near(r.waterM3PerYear, (15000 * 20) / 1000));
  check("electricity = kg × kWh per kg", near(r.electricityKWhPerYear, 15000 * 0.5));
  check("build cost = area × cost per m²", near(r.cost.capexUsd, 600 * 250));
  check("running cost adds up", near(r.cost.opex.totalUsd, r.cost.opex.suppliesUsd + r.cost.opex.labourUsd + r.cost.opex.electricityUsd + r.cost.opex.waterUsd));
  check("yearly net = sales − running cost", near(r.cost.netUsdPerYear.typical, r.cost.revenueUsdPerYear - r.cost.opex.totalUsd));
  check("payback = build cost ÷ yearly net", r.cost.paybackYears != null && near(r.cost.paybackYears, r.cost.capexUsd / r.cost.netUsdPerYear.typical), String(r.cost.paybackYears));
  check("jobs = labour hours ÷ hours in a job", near(r.jobsFte, (600 * 4) / 2000));
  check("CO₂ net = transport saved − farm electricity + solar", near(r.co2.netSavedKgPerYear, r.co2.transportSavedKgPerYear - r.co2.farmElectricityKgPerYear + r.co2.solarAvoidedKgPerYear));

  console.log("\nMore roof never lowers output");
  for (const system of FARM_SYSTEM_IDS)
    for (const cropMix of CROP_MIX_IDS) {
      let ok = true, okShare = true, okRange = true, okFinite = true, why = "";
      let prev: FarmResult | null = null;
      for (const area of [0, 50, 200, 1000, 5000, 40000]) {
        const cur = simulateFarm({ ...base, system, cropMix, roofAreaM2: area, solarShare: 0.3 });
        if (prev && (cur.kgPerYear.low < prev.kgPerYear.low || cur.kgPerYear.typical < prev.kgPerYear.typical || cur.kgPerYear.high < prev.kgPerYear.high || cur.solar.kwhPerYear < prev.solar.kwhPerYear || cur.peopleFed.typical < prev.peopleFed.typical)) ok = false;
        prev = cur;
      }
      prev = null;
      for (const usableShare of [0, 0.1, 0.35, 0.6, 0.9, 1]) {
        const cur = simulateFarm({ ...base, system, cropMix, usableShare, solarShare: 0.3 });
        if (prev && (cur.kgPerYear.typical < prev.kgPerYear.typical || cur.solar.kwhPerYear < prev.solar.kwhPerYear || cur.residentsShare!.typical < prev.residentsShare!.typical)) okShare = false;
        prev = cur;
        for (const range of [cur.kgPerYear, cur.peopleFed, cur.residentsShare!, cur.cost.netUsdPerYear]) if (!ordered(range)) okRange = false;
        if (!allFinite({ ...cur, structure: { ...cur.structure, note: "" } })) { okFinite = false; why = firstBad(cur); }
      }
      check(`${system} / ${cropMix}: more roof area never lowers food, people or solar`, ok);
      check(`${system} / ${cropMix}: a higher usable share never lowers food, solar or residents' share`, okShare);
      check(`${system} / ${cropMix}: low ≤ typical ≤ high (food, people, residents' share, yearly net)`, okRange);
      check(`${system} / ${cropMix}: every number is finite`, okFinite, why);
    }

  console.log("\nLow ≤ typical ≤ high in the parameters");
  for (const row of farmAssumptions()) if (row.low != null || row.high != null) check(`${row.id}: low ≤ value ≤ high`, row.low! <= row.value && row.value <= row.high!, `${row.low} ${row.value} ${row.high}`);
  const d0 = simulateDevelopment(devIn);
  check("development: low ≤ typical ≤ high (food, people, residents' share, yearly net)", ordered(d0.kgPerYear) && ordered(d0.peopleFed) && ordered(d0.residentsShare!) && ordered(d0.cost.netUsdPerYear));

  console.log("\nSolar versus farm on the same roof");
  check("solar constants equal Ask a building's", FARM_PARAMS.usableRoofShare.value === ROOF_SCREENING.usableRoof && FARM_PARAMS.solarKwpPerM2.value === ROOF_SCREENING.kwpPerM2 && FARM_PARAMS.solarYieldKWhPerKwp.value === ROOF_SCREENING.yieldKWhPerKwp && FARM_PARAMS.gridKgCo2PerKWh.value === ROOF_SCREENING.gridKgCo2PerKWh);
  check("solar cost and tariff equal data/assumptions/finance.json", FARM_PARAMS.solarUsdPerKwp.value === (fin as any).unit_costs_usd.solar_per_kwp.value && FARM_PARAMS.electricityUsdPerKWh.value === (fin as any).energy_value_usd_per_kwh.electricity_tariff.value);
  const cmp = compareRoofUses({ ...base, solarShare: 0.4 });
  const facts = buildingFacts({ lng: C[0], lat: C[1], height: 40, footprintM2: 1000, areaName: "Jurong East" });
  const fact = (id: string) => facts.find((f) => f.field === id)!;
  check("solar-only kWp equals Ask a building's for the same roof", Math.round(cmp.solarOnly.solarKwp) === fact("roof_solar_kwp").value && near(cmp.solarOnly.solarKwp, 1000 * 0.6 * 0.17), String(cmp.solarOnly.solarKwp));
  check("solar-only kWh equals Ask a building's for the same roof", Math.round(cmp.solarOnly.solarKWhPerYear) === fact("roof_solar_kwh_year").value);
  check("solar-only CO₂ equals Ask a building's for the same roof", Math.round(cmp.solarOnly.co2NetSavedKgPerYear / 1000) === fact("roof_solar_co2_t_year").value);
  check("solar share 0 reproduces farm-only", JSON.stringify(simulateFarm({ ...base, solarShare: 0 })) === JSON.stringify(cmp.farmOnly.result) && cmp.farmOnly.solarKwp === 0 && cmp.farmOnly.solarAreaM2 === 0);
  check("solar share 1 reproduces solar-only", JSON.stringify(simulateFarm({ ...base, solarShare: 1 })) === JSON.stringify(cmp.solarOnly.result) && cmp.solarOnly.growingAreaM2 === 0 && cmp.solarOnly.kgPerYear.high === 0 && cmp.solarOnly.farmKWhPerYear === 0);
  check("solar-only has no farm cost, water or labour", cmp.solarOnly.result.cost.farmCapexUsd === 0 && cmp.solarOnly.result.waterM3PerYear === 0 && cmp.solarOnly.result.jobsFte === 0);
  check("the split uses the given share", cmp.splitSolarShare === 0.4 && cmp.split.solarShare === 0.4);
  check("with share 0, 1 or none the split is half and half", compareRoofUses({ ...base, solarShare: 0 }).splitSolarShare === 0.5 && compareRoofUses({ ...base, solarShare: 1 }).splitSolarShare === 0.5 && compareRoofUses({ roofAreaM2: 1000, usableShare: 0.6, system: "soil_beds", cropMix: "mixed" }).splitSolarShare === 0.5);
  let conserved = true, linear = true;
  for (const s of [0, 0.05, 0.25, 0.4, 0.5, 0.75, 0.95, 1]) {
    const x = simulateFarm({ ...base, solarShare: s });
    if (!near(x.growingAreaM2 + x.solar.areaM2, x.usableAreaM2) || !near(x.usableAreaM2, 600)) conserved = false;
    if (!near(x.kgPerYear.typical, (1 - s) * cmp.farmOnly.kgPerYear.typical) || !near(x.solar.kwhPerYear, s * cmp.solarOnly.solarKWhPerYear)) linear = false;
  }
  check("the split conserves roof area (farm + solar = usable roof)", conserved);
  check("food and solar scale with their share of the roof", linear);
  check("out-of-range shares are clamped", simulateFarm({ ...base, solarShare: 7 }).growingAreaM2 === 0 && simulateFarm({ ...base, solarShare: -2 }).solar.areaM2 === 0 && near(simulateFarm({ ...base, usableShare: 3 }).usableAreaM2, 1000));
  check("three options in the order farm, solar, split", cmp.options.map((o) => o.use).join() === "farm,solar,split" && cmp.options.every((o) => o.label.length > 0));

  console.log("\nResidents' share");
  check("no residents → no share (null, not NaN)", simulateFarm({ ...base, residents: undefined }).residentsShare === null && simulateFarm({ ...base, residents: 0 }).residentsShare === null && simulateFarm({ ...base, residents: NaN }).residentsShare === null);
  const few = simulateFarm({ ...base, residents: 5 });
  check("more food than the residents need → capped at 100%, flagged as surplus", few.residentsShare!.low === 1 && few.residentsShare!.typical === 1 && few.residentsShare!.high === 1 && few.surplus);
  const many = simulateFarm({ ...base, residents: 1e7 });
  check("a huge building → a tiny share, never negative or NaN", many.residentsShare!.typical > 0 && many.residentsShare!.typical < 0.001 && !many.surplus);
  check("zero roof with residents → 0%", simulateFarm({ ...base, roofAreaM2: 0 }).residentsShare!.typical === 0);
  const dCap = simulateDevelopment({ ...devIn, units: 2, peoplePerUnit: 2, indoorFarmFloors: 5 });
  check("development: share capped at 100%, uncapped share still reported", dCap.residentsShare!.typical === 1 && dCap.residentsShareUncapped! > 1 && dCap.surplus);

  console.log("\nStructural check");
  const okAt = FARM_PARAMS.structureOkRatio.value;
  for (const system of FARM_SYSTEM_IDS) {
    const wet = FARM_SYSTEMS[system].wetWeightKgM2.value;
    const at = (allowance: number) => simulateFarm({ ...base, system, roofAllowanceKgM2: allowance }).structure;
    check(`${system}: 'ok' at exactly ${okAt * 100}% of the allowance, 'check' just above`, at(wet / okAt).status === "ok" && at((wet / okAt) * 0.999).status === "check with an engineer", `${at(wet / okAt).ratio}`);
    check(`${system}: 'check' at exactly 100% of the allowance, 'too heavy' just above`, at(wet).status === "check with an engineer" && at(wet * 0.999).status === "too heavy");
    const s = simulateFarm({ ...base, system }).structure;
    check(`${system}: default uses the assumed ${FARM_PARAMS.roofAllowanceKgM2.value} kg/m² and says so`, s.allowanceKgM2 === FARM_PARAMS.roofAllowanceKgM2.value && s.allowanceAssumed && near(s.ratio, wet / s.allowanceKgM2) && /assumed/.test(s.note));
    check(`${system}: the note is never a guarantee`, /not a structural check/.test(s.note) && !/guarantee|safe|certif|approved/i.test(s.note), s.note);
  }
  check("a heavier system never gets a better status on the same roof", (() => {
    const rank = { ok: 0, "check with an engineer": 1, "too heavy": 2 } as const;
    const byWeight = [...FARM_SYSTEM_IDS].sort((x, y) => FARM_SYSTEMS[x].wetWeightKgM2.value - FARM_SYSTEMS[y].wetWeightKgM2.value);
    return byWeight.every((id, i) => i === 0 || rank[simulateFarm({ ...base, system: id }).structure.status] >= rank[simulateFarm({ ...base, system: byWeight[i - 1] }).structure.status]);
  })());
  check("no farm area → no load", simulateFarm({ ...base, solarShare: 1 }).structure.totalWetTonnes === 0 && simulateFarm({ ...base, solarShare: 1 }).structure.ratio === 0);
  check("total wet weight = weight per m² × growing area", near(r.structure.totalWetTonnes, (50 * 600) / 1000));

  console.log("\nCarbon, stated honestly");
  const open = simulateFarm({ ...base, system: "hydroponic_open" }), indoor = simulateFarm({ ...base, system: "indoor_vertical" });
  check("indoor vertical racks: worse net CO₂ than an open rooftop farm (per roof)", indoor.co2.netSavedKgPerYear < open.co2.netSavedKgPerYear, `${Math.round(indoor.co2.netSavedKgPerYear)} vs ${Math.round(open.co2.netSavedKgPerYear)}`);
  check("indoor vertical racks: worse net CO₂ per kg grown too", indoor.co2.netSavedKgPerYear / indoor.kgPerYear.typical < open.co2.netSavedKgPerYear / open.kgPerYear.typical);
  check("indoor vertical racks: net CO₂ is negative on the declared grid factor", indoor.co2.farmNetSavedKgPerYear < 0 && near(indoor.co2.farmElectricityKgPerYear, indoor.electricityKWhPerYear * FARM_PARAMS.gridKgCo2PerKWh.value));
  check("transport saved is small: below the solar the same roof would avoid", open.co2.transportSavedKgPerYear < cmp.solarOnly.co2NetSavedKgPerYear && near(open.co2.transportSavedKgPerYear, open.kgPerYear.typical * FARM_PARAMS.transportKgCo2PerKg.value));
  check("both parts and the net are reported", ["transportSavedKgPerYear", "farmElectricityKgPerYear", "farmNetSavedKgPerYear", "solarAvoidedKgPerYear", "netSavedKgPerYear"].every((k) => typeof (open.co2 as any)[k] === "number"));
  check("the sentences say a negative net plainly", explainFarm(indoor).some((s) => /tonnes added/.test(s)) && explainFarm(open).some((s) => /which is small/.test(s)));
  check("a farm that loses money has no payback and the sentences say so", indoor.cost.netUsdPerYear.typical < 0 && indoor.cost.paybackYears === null && explainFarm(indoor).some((s) => /does not pay back/.test(s)));

  console.log("\nZero and bad inputs");
  for (const [name, input] of [
    ["zero roof", { ...base, roofAreaM2: 0 }],
    ["zero usable share", { ...base, usableShare: 0 }],
    ["negative roof", { ...base, roofAreaM2: -500 }],
    ["NaN roof", { ...base, roofAreaM2: NaN }],
    ["infinite roof", { ...base, roofAreaM2: Infinity }],
  ] as [string, FarmInput][]) {
    let z: FarmResult | null = null, threw = false;
    try { z = simulateFarm(input); } catch { threw = true; }
    check(`${name}: zeros, no error`, !threw && !!z && z.kgPerYear.high === 0 && z.peopleFed.high === 0 && z.solar.kwhPerYear === 0 && z.cost.capexUsd === 0 && z.cost.netUsdPerYear.typical === 0 && z.cost.paybackYears === null && z.waterM3PerYear === 0 && z.co2.netSavedKgPerYear === 0 && z.jobsFte === 0 && allFinite(z), z ? firstBad(z) : "threw");
    let c2 = null, threw2 = false;
    try { c2 = compareRoofUses(input); } catch { threw2 = true; }
    check(`${name}: comparison and sentences still work`, !threw2 && !!c2 && c2.options.every((o) => o.capexUsd === 0 && o.paybackYears === null) && explainFarm(z!).length === 1);
  }
  check("unknown system or crop mix falls back to the defaults", simulateFarm({ ...base, system: "dragon" as any, cropMix: "gold" as any }).input.system === FARM_DEFAULTS.system && simulateFarm({ ...base, system: "dragon" as any, cropMix: "gold" as any }).input.cropMix === FARM_DEFAULTS.cropMix);
  const dz = simulateDevelopment({ footprintM2: 0, floors: 0, roofUsableShare: 0.6, system: "soil_beds", cropMix: "mixed" });
  check("development with zero footprint: zeros, no error", dz.kgPerYear.high === 0 && dz.residents === 0 && dz.residentsShare === null && dz.cost.capexUsd === 0 && dz.dominant === null && dz.indoorFloorsForAllResidents === null && allFinite({ ...dz, notes: [] }) && explainFarm(dz).length === 1, firstBad(dz));
  const dn = simulateDevelopment({ footprintM2: NaN, floors: -3, residents: -5, roofUsableShare: 9, system: "soil_beds", cropMix: "mixed", podiumAreaM2: -1, indoorFarmFloors: NaN });
  check("development with nonsense inputs: zeros, no error", dn.kgPerYear.high === 0 && allFinite({ ...dn, notes: [] }));

  console.log("\nNew development");
  const d = simulateDevelopment(devIn);
  check("residents = homes × people per home", d.residents === 480 && d.residentsBasis === "units × people per unit");
  check("given residents win over homes", simulateDevelopment({ ...devIn, residents: 900 }).residents === 900 && simulateDevelopment({ ...devIn, residents: 900 }).residentsBasis === "given");
  const guessed = simulateDevelopment({ ...devIn, units: undefined, peoplePerUnit: undefined });
  check("no residents given → guessed from floor area, and a note says so", guessed.residents === estimateResidents(1200, 20) && guessed.residents === 800 && guessed.residentsBasis === "guessed from floor area" && guessed.notes.some((n) => /guess/.test(n)));
  check("three parts: roof, podium, indoor", d.parts.map((p) => p.key).join() === "roof,podium,indoor");
  check("parts add up to the building's harvest", near(d.parts.reduce((s, p) => s + p.farm.kgPerYear.typical, 0), d.kgPerYear.typical) && near(d.parts.reduce((s, p) => s + p.shareOfHarvest, 0), 1));
  check("parts' shares of residents' need add up to the uncapped share", near(d.parts.reduce((s, p) => s + p.shareOfResidentsNeed, 0), d.residentsShareUncapped!));
  check("roof part equals a plain roof simulation", near(d.parts[0].farm.kgPerYear.typical, simulateFarm({ ...base, roofAreaM2: 1200, residents: 480 }).kgPerYear.typical));
  check("indoor floors use racks on the usable share of the floor", near(d.parts[2].farm.growingAreaM2, 1200 * 1 * FARM_PARAMS.indoorUsableShare.value) && d.parts[2].farm.input.system === "indoor_vertical");
  check("cost, water, electricity and CO₂ are the sums of the parts", near(d.cost.capexUsd, d.parts.reduce((s, p) => s + p.farm.cost.capexUsd, 0)) && near(d.waterM3PerYear, d.parts.reduce((s, p) => s + p.farm.waterM3PerYear, 0)) && near(d.electricityKWhPerYear, d.parts.reduce((s, p) => s + p.farm.electricityKWhPerYear, 0)) && near(d.co2.netSavedKgPerYear, d.parts.reduce((s, p) => s + p.farm.co2.netSavedKgPerYear, 0)));
  check("indoor floors are capped at the number of floors", near(simulateDevelopment({ ...devIn, indoorFarmFloors: 999 }).parts[2].farm.roofAreaM2, 1200 * 20));
  check("more indoor floors never lower the harvest", [0, 1, 2, 5].every((n, i, a) => i === 0 || simulateDevelopment({ ...devIn, indoorFarmFloors: n }).kgPerYear.typical >= simulateDevelopment({ ...devIn, indoorFarmFloors: a[i - 1] }).kgPerYear.typical));
  check("more floors of homes lower the residents' share of a roof-only farm", simulateDevelopment({ ...devIn, units: undefined, peoplePerUnit: undefined, podiumAreaM2: 0, indoorFarmFloors: 0, floors: 40 }).residentsShare!.typical < simulateDevelopment({ ...devIn, units: undefined, peoplePerUnit: undefined, podiumAreaM2: 0, indoorFarmFloors: 0, floors: 5 }).residentsShare!.typical);
  check("dominant part is the one that grows the most", d.dominant === [...d.parts].sort((x, y) => y.farm.kgPerYear.typical - x.farm.kgPerYear.typical)[0].key);
  check("worst structural status across the parts is reported", (() => { const rank = { ok: 0, "check with an engineer": 1, "too heavy": 2 } as const; return rank[d.structure.status] === Math.max(...d.parts.map((p) => rank[p.farm.structure.status])); })());
  check("floors of racks needed for everyone is a whole number computed from the same factors", d.indoorFloorsForAllResidents === Math.ceil((480 * 146) / (1200 * 0.7 * 100)), String(d.indoorFloorsForAllResidents));
  check("notes are plain sentences and say what dominates", d.notes.length >= 3 && d.notes.every((n) => n.length > 20 && /[.!]$/.test(n)) && d.notes.some((n) => /grows? the most/.test(n)) && d.notes.some((n) => /electricity dominates/.test(n)), d.notes.join(" | "));
  check("development sentences mention residents and structure", explainFarm(d).some((s) => /residents/.test(s)) && explainFarm(d).some((s) => /^Structure:/.test(s)));
  check("solar share applies to the roof only", near(simulateDevelopment({ ...devIn, solarShare: 1 }).solar.kwp, 1200 * 0.6 * 0.17) && simulateDevelopment({ ...devIn, solarShare: 1 }).parts[0].farm.kgPerYear.high === 0 && simulateDevelopment({ ...devIn, solarShare: 1 }).parts[1].farm.kgPerYear.typical > 0);

  console.log("\nCrop mixes and climate");
  check("a crop mix scales the yield by its factor", CROP_MIX_IDS.every((id) => near(simulateFarm({ ...base, cropMix: id }).kgPerYear.typical, 15000 * CROP_MIXES[id].yieldFactor.value)));
  check("temperate climate lowers outdoor yields, not indoor ones", simulateFarm({ ...base, climate: "temperate" }).kgPerYear.typical < r.kgPerYear.typical && near(simulateFarm({ ...base, system: "indoor_vertical", climate: "temperate" }).kgPerYear.typical, indoor.kgPerYear.typical));
  check("every system has crops, a label and a plain sentence", FARM_SYSTEM_IDS.every((id) => FARM_SYSTEMS[id].typicalCrops.length >= 3 && FARM_SYSTEMS[id].label.length > 3 && FARM_SYSTEMS[id].plain.length > 20) && FARM_SYSTEM_IDS.length === 4 && CROP_MIX_IDS.length === 4);
  check("only indoor racks are marked indoor", FARM_SYSTEM_IDS.filter((id) => FARM_SYSTEMS[id].indoor).join() === "indoor_vertical");

  console.log("\nAssumptions");
  const rows = farmAssumptions();
  check("every assumed parameter has a note, a unit and a finite value", rows.length > 40 && rows.every((x) => x.note.trim().length >= 20 && x.unit.length > 0 && Number.isFinite(x.value) && x.label.length > 3), rows.find((x) => !(x.note.trim().length >= 20))?.id ?? "");
  check("every 'assumed' parameter has a low/high range and says to replace it", rows.filter((x) => x.basis === "assumed").every((x) => x.low != null && x.high != null && /replace with supplier or site data/.test(x.note)));
  check("ids are unique", new Set(rows.map((x) => x.id)).size === rows.length);
  check("only the per-person need is called published, and it names the WHO", rows.filter((x) => x.basis === "published").map((x) => x.id).join() === "vegNeedGPerDay" && /WHO/.test(FARM_PARAMS.vegNeedGPerDay.note) && FARM_PARAMS.vegNeedGPerDay.value === 400);
  check("mirrored parameters name where they come from", rows.filter((x) => x.basis === "mirrored").length === 6 && rows.filter((x) => x.basis === "mirrored").every((x) => /askBuilding|finance\.json/.test(x.note)));
  check("no citation is invented: no year, journal or 'et al.' in any note", rows.every((x) => !/et al|\b(19|20)\d\d\b|journal|study shows|according to/i.test(x.note)), rows.find((x) => /et al|\b(19|20)\d\d\b|journal|study shows|according to/i.test(x.note))?.id ?? "");
  check("filtered list covers the chosen system, the chosen mix and all shared parameters", farmAssumptions("soil_beds", "herbs").length === 8 + 2 + Object.keys(FARM_PARAMS).length && farmAssumptions("soil_beds", "herbs").every((x) => !x.id.startsWith("indoor_vertical")));

  console.log("\nThe rooftop_farm change");
  const roof = squareAt(C, 40);
  const mod = buildKindModifier("rooftop_farm", roof, 2028);
  check("kind is known and labelled", "rooftop_farm" in KIND_META && KIND_META.rooftop_farm.label === "Rooftop farm" && KIND_META.rooftop_farm.plain.length > 20);
  check("builds a valid modifier", mod.kind === "rooftop_farm" && mod.id.length > 0 && mod.label === "Rooftop farm" && mod.geometry.type === "Polygon" && mod.metadata.builtYear === 2028 && mod.metadata.createdBy === "user" && (mod.metadata.notes?.[0] ?? "").length > 20 && mod.economics.lifetimeYears > 0);
  check("it has no effects at all (nothing for the simulation to read)", JSON.stringify(mod.effects) === "{}" && componentsOf(mod).length === 0);
  check("kindOf recognises it by its saved kind", kindOf(mod) === "rooftop_farm" && kindOf({ kind: "rooftop_farm", effects: {} }) === "rooftop_farm");
  check("without the saved kind it is just an empty change", kindOf({ effects: {} }) === "mixed");
  const farmOfMod = farmForModifier(mod);
  check("its food figures come from the area of its shape", near(farmOfMod.roofAreaM2, measure(roof).areaM2) && Math.abs(farmOfMod.roofAreaM2 - 1600) < 5 && near(farmOfMod.kgPerYear.typical, farmOfMod.roofAreaM2 * 0.6 * 25), String(farmOfMod.roofAreaM2));
  check("its build cost is the farm model's, from the same area", mod.economics.capexUsd === Math.round(farmOfMod.cost.capexUsd) && mod.economics.capexUsd > 0);
  check("a bigger roof costs more and grows more", buildKindModifier("rooftop_farm", squareAt(C, 80), 2028).economics.capexUsd > mod.economics.capexUsd * 3.9 && farmForGeometry(squareAt(C, 80)).kgPerYear.typical > farmOfMod.kgPerYear.typical * 3.9);
  check("a point or a line has no area, so no food", farmForGeometry({ type: "Point", coordinates: C }).kgPerYear.high === 0 && farmForGeometry({ type: "LineString", coordinates: [C, [C[0] + 0.001, C[1]]] }).kgPerYear.high === 0);
  let refused = false;
  try { buildKindModifier("rooftop_farm", { type: "Point", coordinates: C }, 2028); } catch { refused = true; }
  check("a rooftop farm on a point is refused (it needs a drawn roof)", refused);
  check("its preset is not speculative and states the assumption", KIND_PRESETS.find((p) => p.kind === "rooftop_farm")!.speculative !== true && /simulation is unchanged/.test(mod.metadata.notes![0]) && /not checked/.test(mod.metadata.notes![0]));

  const mesh = objectMesh("farmPlot");
  const size = objectSize("farmPlot");
  check("mesh exists, with finite vertices, normals and colours", MESH_KEYS.includes("farmPlot") && mesh.triangles > 50 && mesh.p.length === mesh.n.length && mesh.p.length === mesh.c.length && mesh.p.every(Number.isFinite) && mesh.n.every(Number.isFinite) && mesh.c.every((v) => v >= 0 && v <= 1), `tris=${mesh.triangles}`);
  check("mesh sits on the ground and is a believable size (about 10 × 12 m, under 4 m tall)", Math.abs(mesh.bounds().min[2]) < 0.01 && Math.abs(size.widthM - 10) < 0.5 && Math.abs(size.lengthM - 12) < 0.5 && size.heightM > 2.5 && size.heightM < 4, JSON.stringify(size));
  check("mesh stays light", mesh.triangles < 500, String(mesh.triangles));

  const scene = buildScene([mod], { year: 2030 });
  const plots = scene.instances.filter((i) => i.mesh === "farmPlot");
  check("appears in buildScene as farm modules", plots.length >= 4 && scene.instances.length === plots.length && scene.summary[0].kind === "rooftop_farm" && scene.summary[0].built && scene.summary[0].objects === plots.length, String(plots.length));
  check("modules sit inside the drawn roof", plots.every((i) => distM(i.pos, C) < 40));
  check("the roof is tinted in the farm's colour", scene.surfaces.length === 1 && scene.surfaces[0].type === "area" && scene.surfaces[0].color.slice(0, 3).join() === KIND_META.rooftop_farm.color.join());
  check("before its build year it is only an outline", buildScene([mod], { year: 2027 }).instances.length === 0 && buildScene([mod], { year: 2027 }).outlines.length === 1);
  check("a small roof still gets one (scaled-down) module", (() => { const s = buildScene([buildKindModifier("rooftop_farm", squareAt(C, 8), 2028)], { year: 2030 }); return s.instances.length === 1 && s.instances[0].mesh === "farmPlot" && s.instances[0].scale[0] < 1 && s.instances[0].scale[0] > 0; })());
  check("a very large roof stays within the object cap", buildScene([buildKindModifier("rooftop_farm", squareAt(C, 900), 2028)], { year: 2030 }).instances.length <= 260);
  check("same plan and year → identical scene", JSON.stringify(buildScene([mod], { year: 2030 })) === JSON.stringify(buildScene([mod], { year: 2030 })));
  check("colour-blind palette gives a different tint", JSON.stringify(buildScene([mod], { year: 2030, colourBlind: true }).surfaces) !== JSON.stringify(scene.surfaces));
  check("a hand-made farm on a point still draws one module", buildScene([{ ...mod, geometry: { type: "Point", coordinates: C } }], { year: 2030 }).instances.map((i) => i.mesh).join() === "farmPlot");

  const ev = expectedEvidence(mod);
  check("site-photo check knows what a built farm shows", ev.kind === "rooftop_farm" && ev.kindLabel === "Rooftop farm" && ev.items.length >= 2 && /planter beds|growing channels/.test(ev.items[0]) && ev.photoTip.length > 10);
  check("chat can add it", ADDABLE_KINDS.includes("rooftop_farm") && (TOOL_DECLARATIONS[0] as any).parameters.properties.kind.enum.includes("rooftop_farm"));
  check("chat words: 'rooftop farm' and 'vegetable garden' mean the farm", kindsInText("add a rooftop farm on this block").join() === "rooftop_farm" && kindsInText("put a vegetable garden here").join() === "rooftop_farm");
  check("chat words: 'solar farm' is still solar only", kindsInText("add a solar farm").join() === "solar");
  check("an indicative owner is listed", INDICATIVE_OWNER.rooftop_farm.length > 5);

  console.log("\nThe simulation is unchanged by a rooftop farm");
  const world = await loadBaselineWorld("jurong_east", 2026);
  const before = simulateTimeline(world, [], 2026, 2036), after = simulateTimeline(world, [mod], 2026, 2036);
  check("mode shares in every year are identical with and without the farm", JSON.stringify(before.timeline.map((t: any) => t.modeShare)) === JSON.stringify(after.timeline.map((t: any) => t.modeShare)));
  check("energy added by the plan is identical (the farm adds none)", JSON.stringify(before.timeline.map((t: any) => t.energy ?? null)) === JSON.stringify(after.timeline.map((t: any) => t.energy ?? null)));
  const withKind = simulateTimeline(world, [{ ...mod, kind: "anything-else" }], 2026, 2036);
  check("the engine does not read the kind: renaming it changes nothing", JSON.stringify(after.timeline) === JSON.stringify(withKind.timeline) && JSON.stringify(after.summary) === JSON.stringify(withKind.summary));

  console.log("\nAsk a building");
  const ids = ["roof_farm_area_m2", "roof_farm_kg_year", "roof_farm_kg_year_low", "roof_farm_kg_year_high", "roof_farm_people_fed", "roof_farm_structural"];
  check("farm facts are in the list", ids.every((id) => facts.some((f) => f.field === id)) && new Set(facts.map((f) => f.field)).size === facts.length);
  check("farm facts equal the farm model for the same roof", fact("roof_farm_area_m2").value === 600 && fact("roof_farm_kg_year").value === 15000 && fact("roof_farm_kg_year_low").value === 9000 && fact("roof_farm_kg_year_high").value === 24000 && fact("roof_farm_people_fed").value === Math.round(15000 / 146));
  check("none of them is called measured", ids.every((id) => fact(id).basis !== "measured" && fact(id).source.length > 10));
  check("the structural fact is words, says 'not checked' and asks for an engineer", typeof fact("roof_farm_structural").value === "string" && /^Not checked/.test(String(fact("roof_farm_structural").value)) && /engineer/.test(String(fact("roof_farm_structural").value)));
  check("the existing solar and size facts are unchanged", fact("roof_solar_kwp").value === 102 && fact("roof_solar_kwh_year").value === 122400 && fact("roof_solar_co2_t_year").value === 49 && fact("footprint_m2").value === 1000 && fact("floors").value === 11);
  const ans = answerFromFacts("Could this building have a farm? How much food would it grow?", facts);
  check("a farm question is answered from the farm facts", ans.matched && ids.every((id) => ans.fieldsUsed.includes(id)) && /15,000 kg/.test(ans.answer) && /\(assumed\)/.test(ans.answer), ans.answer);
  check("a height question still gets the height facts only", answerFromFacts("How tall is it?", facts).fieldsUsed.join() === "height_m,floors");
  check("the code-written farm answer passes the number check", checkBuildingAnswer({ answer: ans.answer, fieldsUsed: ans.fieldsUsed }, facts)!.check.ok, checkBuildingAnswer({ answer: ans.answer, fieldsUsed: ans.fieldsUsed }, facts)!.check.problems.join("; "));
  check("an answer with the right farm numbers passes", checkBuildingAnswer({ answer: "A rooftop farm of about 600 m² could grow an estimated 15,000 kg of vegetables a year, enough for about 103 people at 400 g a day.", fieldsUsed: ["roof_farm_area_m2", "roof_farm_kg_year", "roof_farm_people_fed"] }, facts)!.check.ok);
  check("an answer with an invented farm number fails", !checkBuildingAnswer({ answer: "It could grow 48,000 kg of vegetables a year.", fieldsUsed: ["roof_farm_kg_year"] }, facts)!.check.ok);
  check("a zero-footprint building gives zero farm facts, no error", buildingFacts({ lng: C[0], lat: C[1], height: 10, footprintM2: 0, areaName: "x" }).find((f) => f.field === "roof_farm_kg_year")!.value === 0);

  console.log("\nThe simulator renders (server render, no browser)");
  (globalThis as any).React = React;
  const { default: FarmSimulator } = await import("../components/food/FarmSimulator");
  const html = (props: Record<string, unknown>) => renderToStaticMarkup(React.createElement(FarmSimulator as any, props));
  const hb = html({ building: { footprintM2: 1000, height: 40, name: "Block 123" } });
  check("'This building' renders with the building prefilled", /Block 123/.test(hb) && /value="1000"/.test(hb) && /15,000/.test(hb) && /Farm only/.test(hb) && /Solar only/.test(hb));
  const hd = html({ mode: "development" });
  check("'New development' renders with its inputs and the parts table", /Footprint/.test(hd) && /Indoor farm floors/.test(hd) && /Where the food would come from/.test(hd) && /Farm only/.test(hd));
  for (const [name, h] of [["building", hb], ["development", hd]] as const) {
    check(`${name}: shows the comparison, the structural line, CO₂ and the assumptions list`, /three ways/.test(h) && /On paper:/.test(h) && /Net CO₂/.test(h) && /<details/.test(h) && /Assumptions \(\d+\)/.test(h));
    check(`${name}: figures are tagged modelled or assumed, and nothing is called measured except to deny it`, (h.match(/>modelled</g) ?? []).length >= 10 && (h.match(/>assumed</g) ?? []).length >= 10 && !/>measured</.test(h) && /Nothing here is measured/.test(h));
    check(`${name}: every assumption shown carries its note`, farmAssumptions("hydroponic_open", "leafy").every((x) => h.includes(x.label.replace(/&/g, "&amp;").replace(/'/g, "&#x27;"))));
    check(`${name}: no NaN, undefined or Infinity reaches the screen`, !/NaN|undefined|Infinity/.test(h));
  }
  check("tabs can be hidden", !/role="tablist"/.test(html({ mode: "development", lockMode: true })) && /role="tablist"/.test(hd));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
