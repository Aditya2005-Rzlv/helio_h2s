// verify-next-blockcard.ts: checks for the My block card (lib/next/blockCard.ts).
//
// Run: npx tsx scripts/verify-next-blockcard.ts
// No server, no browser. Lookup is checked against the building listing in data/sg/buildings.json
// and the Jurong East outlines in data/district_vector.json; the simulation results are fixtures.

import { readFileSync } from "fs";
import path from "path";
import type { ScenarioResult, WorldModifier, YearResult } from "../lib/compass/world/types";
import {
  blockCard, blockTokens, distanceToGeometryM, findBlock, footprintFor, formatBlockLine, postalOf, searchBlocks, SCOPE_LABEL,
} from "../lib/next/blockCard";
import type { BlockBuilding, BlockFootprint } from "../lib/next/blockCard";
import { buildingFacts } from "../lib/next/askBuilding";
import { farmForGeometry } from "../lib/food/farm";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

// ---- Data and fixtures ---------------------------------------------------------------------------

const read = (...p: string[]) => JSON.parse(readFileSync(path.join(process.cwd(), ...p), "utf-8"));
const ALL: BlockBuilding[] = read("data", "sg", "buildings.json").buildings;
const JE = ALL.filter((b) => b.area === "jurong_east");
const OUTLINES: BlockFootprint[] = read("data", "district_vector.json").buildings;

const yr = (year: number, car: number, walk: number, heat: number, avoided: number): YearResult => ({
  year, modeShare: { car, bus: 0.3, mrt: 1 - car - 0.3 - walk - 0.02, walk, cycle: 0.02 },
  transportCO2Tonnes: 1000, annualCO2AvoidedTonnes: avoided, cumulativeCO2AvoidedTonnes: avoided, heatExposureIndex: heat,
  solarKWh: 0, evChargingKWh: 0, evCO2AvoidedTonnes: 0, demandFactor: 1, capexSpentUsd: 0, cumulativeCostUsd: 0,
});
const run = (timeline: YearResult[], baselineTimeline: YearResult[]) => ({ districtId: "jurong_east", startYear: 2026, endYear: 2028, timeline, baselineTimeline } as unknown as ScenarioResult);
const NO_PLAN = [yr(2026, 0.32, 0.1, 500, 0), yr(2027, 0.318, 0.1, 500, 0), yr(2028, 0.316, 0.1, 500, 0)];
const WITH_PLAN = [yr(2026, 0.32, 0.1, 500, 0), yr(2027, 0.31, 0.108, 480, 40), yr(2028, 0.3, 0.115, 450, 90)];
const BASELINE = run(NO_PLAN, NO_PLAN);
const RESULT = run(WITH_PLAN, NO_PLAN);

const mod = (id: string, label: string, geometry: WorldModifier["geometry"], extra: Partial<WorldModifier> = {}): WorldModifier => ({
  id, label, geometry, effects: {}, economics: { capexUsd: 0, annualOpexUsd: 0, lifetimeYears: 20 },
  metadata: { createdBy: "user", confidence: "estimate" as any, builtYear: 2027 }, ...extra,
});

function main() {
  console.log("My block card\n");

  // ---- What the listing holds --------------------------------------------------------------------
  const withPostal = JE.filter((b) => postalOf(b)).length, withAddress = JE.filter((b) => b.address).length;
  check("the listing carries postal codes for every building and street addresses for some", JE.length > 0 && withPostal === JE.length && withAddress > 0, `${JE.length} buildings in Jurong East, ${withPostal} with a postal code, ${withAddress} with a street address; ${ALL.length} island-wide, ${ALL.filter((b) => postalOf(b)).length} with a postal code, ${ALL.filter((b) => b.address).length} with a street address`);
  const cpf = JE.find((b) => b.name === "Cpf Jurong Building")!;
  check("postal code is read from its field, or from the end of the address", postalOf(cpf) === "608546" && postalOf({ id: "x", name: "X", address: "21 Jurong Gateway Road, Singapore 608546" }) === "608546" && postalOf({ id: "x", name: "X", address: "Blk 123456 Lane" } as BlockBuilding) === "123456" && postalOf({ id: "x", name: "X" }) === null);

  // ---- Lookup -------------------------------------------------------------------------------------
  check("postal code finds the building", findBlock("608546", JE)?.building.id === cpf.id && findBlock("608546", JE)?.matchedOn === "postal code");
  check("postal code written as S608546 or inside a sentence still finds it", findBlock("S608546", JE)?.building.id === cpf.id && findBlock("Singapore 608546", JE)?.building.id === cpf.id);
  check("number and street finds the building", findBlock("21 Jurong Gateway Road", JE)?.building.id === cpf.id && findBlock("21 Jurong Gateway Road", JE)?.matchedOn === "address");
  check("street abbreviations and 'Blk' are understood", findBlock("blk 21 jurong gateway rd", JE)?.building.id === cpf.id && blockTokens("Blk 21 Jurong Gateway Rd.").join(" ") === "21 jurong gateway road");
  check("building name finds the building, whatever the case", findBlock("cpf jurong building", JE)?.building.id === cpf.id && findBlock("CPF Jurong", JE)?.building.id === cpf.id && findBlock("German Centre", JE)?.building.name === "German Centre");
  check("a block number must match exactly: 2 does not find 21", (() => { const m = findBlock("2 Jurong Gateway Road", JE); return !m || blockTokens(m.building.address ?? "").includes("2") || blockTokens(m.building.name).includes("2"); })());
  check("a postal code that is not in the list gives null", findBlock("999999", JE) === null);
  check("nonsense gives null", findBlock("zzqx vvvk", JE) === null && findBlock("12345678", JE) === null);
  check("an empty search gives null", findBlock("", JE) === null && findBlock("   ", JE) === null && findBlock("Blk Singapore", JE) === null);
  check("no buildings gives null", findBlock("608546", []) === null && findBlock("608546", undefined as any) === null);
  const many = searchBlocks("jurong", JE, 5);
  check("a loose search lists up to five, best first", many.length > 1 && many.length <= 5 && many.every((m, i) => i === 0 || many[i - 1].score >= m.score));
  check("the best match is the first of the list", findBlock("jurong", JE)?.building.id === many[0].building.id);
  check("search is deterministic and ignores list order", JSON.stringify(searchBlocks("jurong gateway", JE)) === JSON.stringify(searchBlocks("jurong gateway", JE)) && findBlock("jurong gateway", [...JE].reverse())?.building.id === findBlock("jurong gateway", JE)?.building.id);
  const everyPostal = JE.filter((b) => findBlock(postalOf(b)!, JE)?.matchedOn === "postal code").length;
  check("every listed postal code finds a building with that code", everyPostal === JE.length && JE.every((b) => postalOf(findBlock(postalOf(b)!, JE)!.building) === postalOf(b)), `${everyPostal} of ${JE.length}`);
  const addressed = JE.filter((b) => b.address);
  const byAddress = addressed.filter((b) => { const street = b.address!.split(",")[0]; const m = findBlock(street, JE); return !!m && (m.building.address ?? "").split(",")[0] === street; }).length;
  check("every listed street address finds a building at that address", byAddress === addressed.length, `${byAddress} of ${addressed.length}`);
  const byName = JE.filter((b) => { const m = findBlock(b.name, JE); return !!m && m.building.name === b.name; }).length;
  check("every listed name finds a building of that name", byName === JE.length, `${byName} of ${JE.length}`);

  // ---- Roof outline and geometry -----------------------------------------------------------------
  const matched = JE.filter((b) => footprintFor(b, OUTLINES)).length;
  const fp = footprintFor(cpf, OUTLINES);
  check("a roof outline is found near a listed position", !!fp && fp.distanceM <= 80 && fp.polygon.length >= 3, `${matched} of ${JE.length} Jurong East buildings have an outline within 80 m; this one is ${fp ? Math.round(fp.distanceM) : "?"} m away`);
  check("no position or no outlines gives no outline", footprintFor({}, OUTLINES) === null && footprintFor(cpf, []) === null && footprintFor({ lat: 1.2, lng: 103.5 }, OUTLINES) === null);
  const p: [number, number] = [cpf.lng!, cpf.lat!];
  const square = (dLng: number, half = 0.0002): WorldModifier["geometry"] => ({ type: "Polygon", coordinates: [[[p[0] + dLng - half, p[1] - half], [p[0] + dLng + half, p[1] - half], [p[0] + dLng + half, p[1] + half], [p[0] + dLng - half, p[1] + half], [p[0] + dLng - half, p[1] - half]]] });
  const dPoint = distanceToGeometryM(p, { type: "Point", coordinates: [p[0] + 0.001, p[1]] });
  check("distance to a point about 111 m east is about 111 m", Math.abs(dPoint - 111.3) < 1, `${dPoint.toFixed(1)} m`);
  check("distance to a line is to its nearest part, and zero inside a zone", Math.abs(distanceToGeometryM(p, { type: "LineString", coordinates: [[p[0] - 0.01, p[1] + 0.001], [p[0] + 0.01, p[1] + 0.001]] }) - 111.3) < 1 && distanceToGeometryM(p, square(0)) === 0 && distanceToGeometryM(p, square(0.001)) > 80);

  // ---- The card, with a plan ---------------------------------------------------------------------
  const far = mod("m-far", "Covered walkway", { type: "LineString", coordinates: [[p[0] + 0.004, p[1]], [p[0] + 0.006, p[1]]] });
  const nearMod = mod("m-near", "Shade trees", { type: "Point", coordinates: [p[0] + 0.001, p[1]] });
  const input = { building: cpf, areaName: "Jurong East", baseline: BASELINE, result: RESULT, modifiers: [far, nearMod], year: 2028, footprint: fp };
  const card = blockCard(input);
  const L = (id: string, c = card) => c.lines.find((l) => l.id === id);
  check("the card names the building, its address, the area and the year", card.title === "Cpf Jurong Building" && card.address === cpf.address && card.areaName === "Jurong East" && card.year === 2028 && card.hasPlan);
  check("every line carries a basis, a unit, a label and a note", card.lines.length >= 6 && card.lines.every((l) => ["measured", "modelled", "assumed"].includes(l.basis) && l.unit.length > 0 && l.label.length > 0 && l.note.length > 10 && Number.isFinite(l.digits)), `${card.lines.length} lines`);
  check("every line says your block or your area", card.lines.every((l) => l.scopeLabel === SCOPE_LABEL[l.scope] && (l.scope === "block" || l.scope === "area")) && SCOPE_LABEL.block === "your block" && SCOPE_LABEL.area === "your area");
  const areaLines = card.lines.filter((l) => l.id.startsWith("area_")), blockLines = card.lines.filter((l) => l.id.startsWith("block_"));
  check("area figures are labelled as area figures and say so in their note", areaLines.length >= 4 && areaLines.every((l) => l.scope === "area" && l.scopeLabel === "your area" && /Whole of Jurong East/.test(l.note) && /not on single buildings/.test(l.note) && l.basis === "modelled"));
  check("block figures are labelled as block figures", blockLines.length >= 3 && blockLines.every((l) => l.scope === "block" && l.scopeLabel === "your block"));
  check("no simulation figure is presented as the block's own", blockLines.every((l) => !/trips|heat|CO₂/i.test(l.label)));
  check("area before and after come from the two timelines in the chosen year", L("area_car_share")!.before === 31.6 && L("area_car_share")!.after === 30 && L("area_walk_cycle_share")!.before === 12 && L("area_walk_cycle_share")!.after === 13.5 && L("area_heat")!.before === 100 && L("area_heat")!.after === 90 && L("area_co2")!.before === 0 && L("area_co2")!.after === 90);
  check("mode shares on the card add to 100", [card].every((c) => Math.abs(L("area_car_share", c)!.after! + L("area_walk_cycle_share", c)!.after! + L("area_transit_share", c)!.after! - 100) < 0.11));
  check("another year reads that year", L("area_car_share", blockCard({ ...input, year: 2027 }))!.after === 31 && blockCard({ ...input, year: 2027 }).year === 2027);
  check("distance is to the nearest change, with no 'before'", L("block_nearest_change")!.before === null && Math.abs(L("block_nearest_change")!.after! - 111) <= 1 && /Shade trees/.test(L("block_nearest_change")!.label) && L("block_nearest_change")!.basis === "modelled");
  const area = Math.round(buildingFacts({ lng: 0, lat: 0, height: 0, footprintM2: 1, areaName: "" }).length) > 0;
  const solarFact = buildingFacts({ lng: cpf.lng!, lat: cpf.lat!, height: fp?.height ?? 0, footprintM2: farmForGeometry({ type: "Polygon", coordinates: [fp!.polygon] }).roofAreaM2, areaName: "Jurong East" }).find((f) => f.field === "roof_solar_kwh_year")!.value as number;
  check("roof solar equals the Ask a building figure for the same roof, labelled modelled", area && L("block_solar_potential")!.after === solarFact && L("block_solar_potential")!.before === solarFact && L("block_solar_potential")!.basis === "modelled", `${solarFact.toLocaleString("en-SG")} kWh a year`);
  const people = Math.round(farmForGeometry({ type: "Polygon", coordinates: [fp!.polygon] }).peopleFed.typical);
  check("rooftop farm people equal farmForGeometry on the same outline, labelled assumed", L("block_farm_people")!.after === people && L("block_farm_people")!.basis === "assumed" && /not checked/.test(L("block_farm_people")!.note), `${people} people`);
  const lastEui = Object.keys(cpf.eui!).sort().pop()!;
  check("energy use is the latest measured year from the listing", L("block_eui")!.after === cpf.eui![lastEui] && L("block_eui")!.basis === "measured" && L("block_eui")!.label.includes(lastEui));
  check("summary is one sentence, names the block and the area, and marks the area part as modelled", (card.summary.match(/\.(\s|$)/g) ?? []).length === 1 && /Cpf Jurong Building/.test(card.summary) && /whole of Jurong East/.test(card.summary) && /111 m/.test(card.summary) && /31\.6% to 30\.0%/.test(card.summary) && /modelled/.test(card.summary), card.summary);

  // ---- Solar the plan puts on this roof, and a measured roof survey ------------------------------
  const hosted = mod("m-solar", "Rooftop solar", { type: "Point", coordinates: p }, { effects: { solarAnnualKWhDelta: 120000 }, metadata: { createdBy: "user", confidence: "estimate" as any, builtYear: 2027, hostBuildingId: cpf.id } });
  const withSolar = blockCard({ ...input, modifiers: [hosted] });
  check("solar placed on this building by the plan is a block line from 0 to its yearly output", L("block_solar_in_plan", withSolar)?.before === 0 && L("block_solar_in_plan", withSolar)?.after === 120000 && L("block_nearest_change", withSolar)?.after === 0 && !L("block_solar_in_plan", card));
  check("solar built after the chosen year is not counted yet", !L("block_solar_in_plan", blockCard({ ...input, modifiers: [hosted], year: 2026 })));
  const surveyed = blockCard({ ...input, building: { ...cpf, rooftop_solar: { kwp: 100, annual_kwh: 125000 } } });
  check("a measured roof survey is used as is and labelled measured", L("block_solar_potential", surveyed)!.after === 125000 && L("block_solar_potential", surveyed)!.basis === "measured");

  // ---- Missing pieces ----------------------------------------------------------------------------
  const noPlan = blockCard({ ...input, modifiers: [], result: null });
  check("no plan: area lines show the no-plan figure once, and no distance or CO₂ line", !noPlan.hasPlan && L("area_car_share", noPlan)!.before === L("area_car_share", noPlan)!.after && formatBlockLine(L("area_car_share", noPlan)!) === "31.6" && !L("block_nearest_change", noPlan) && !L("area_co2", noPlan) && /no plan yet/.test(noPlan.summary));
  const noRuns = blockCard({ ...input, baseline: null, result: null });
  check("no simulation result: no area lines, and the card says why", noRuns.lines.every((l) => l.scope === "block") && noRuns.missing.some((m) => /No simulation result/.test(m)) && /111 m/.test(noRuns.summary));
  const noRoof = blockCard({ ...input, footprint: null });
  check("no roof outline: no roof figures are made up, and the card says why", !L("block_solar_potential", noRoof) && !L("block_farm_people", noRoof) && noRoof.missing.some((m) => /No roof outline/.test(m)) && !!L("block_eui", noRoof));
  const bare = blockCard({ building: { id: "b", name: "Somewhere" }, areaName: "Jurong East", baseline: null, result: null, modifiers: [far], year: 2028 });
  check("a building with nothing held gives an empty card with reasons, not invented figures", bare.lines.length === 0 && bare.missing.length >= 3 && bare.summary.length > 20);
  check("formatting: one number when unchanged, before and after when changed", formatBlockLine(L("area_car_share")!) === "31.6 → 30.0" && formatBlockLine(L("block_eui")!) === Math.round(cpf.eui![lastEui]).toLocaleString("en-SG") && formatBlockLine(L("block_nearest_change")!) === String(L("block_nearest_change")!.after));

  // ---- Wording and determinism -------------------------------------------------------------------
  const cards = [card, withSolar, surveyed, noPlan, noRuns, noRoof, bare];
  const text = cards.map((c) => [c.summary, ...c.missing, ...c.lines.flatMap((l) => [l.label, l.unit, l.note, formatBlockLine(l)])].join(" ")).join(" ");
  check("no NaN, undefined, Infinity or em dash anywhere on a card", !/NaN|undefined|Infinity|—/.test(text));
  check("every summary is a single sentence", cards.every((c) => (c.summary.match(/\.(\s|$)/g) ?? []).length === 1));
  check("same input, same card", JSON.stringify(blockCard(input)) === JSON.stringify(blockCard(input)) && JSON.stringify(blockCard(input)) === JSON.stringify(card));
  check("the input is not changed", JSON.stringify(input.modifiers) === JSON.stringify([far, nearMod]) && cpf.name === "Cpf Jurong Building");

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main();
