// verify-food-city.ts — checks for the two city-scale food features:
//   lib/food/cityAccess.ts  (India: reach to food shops under a warning, mobile food vans)
//   lib/food/sgImports.ts   (Singapore: import cut stress test, local share against the 2035 aims)
//   data/food/india_shops.json (saved OpenStreetMap shops)
//
// Run: npx tsx scripts/verify-food-city.ts
// No server, no browser, no network. The shops file is read from disk; everything else is synthetic.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { INDIA_CITIES } from "../lib/india/cities";
import { buildGrid } from "../lib/next/india/warning";
import {
  ACCESS_CAVEATS, ACCESS_PARAMS, accessAssumptions, cellAreaKm2, cellsFromBounds, cellsFromWarning, cityFoodAccess, defaultMinLevel, explainAccess, shopsForCity, warningCellIds,
  type AccessCell, type CityAccessResult, type ShopsFile,
} from "../lib/food/cityAccess";
import {
  SG_ACCESSED, SG_CATEGORIES, SG_CATEGORY_IDS, SG_CAVEATS, SG_PARAMS, SG_PRESETS, SG_SOURCES, SG_TARGETS, estimatedFibreConsumptionT, sgLedger, simulateSgShock, vegLocalShare,
  type SgCut,
} from "../lib/food/sgImports";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
const EM_DASH = "—";

// ---- India: fixtures ---------------------------------------------------------------------------

// A 10 km x 10 km box near Bengaluru: 5 x 5 cells of about 2 km.
const BOX = { south: 12.9, north: 12.9 + 10 / 111.32, west: 77.5, east: 77.5 + 10 / (111.32 * Math.cos((12.945 * Math.PI) / 180)) };
const CELLS = cellsFromBounds(BOX);
const byId = (id: string) => CELLS.find((c) => c.id === id)!;
const centre = (id: string): [number, number, number] => [byId(id).lng, byId(id).lat, 1];
const withPop = (cells: AccessCell[], pop: number): AccessCell[] => cells.map((c) => ({ ...c, pop }));

function parts(r: CityAccessResult) {
  return r.noShopInReach.value + (r.withShopNormally.value - r.nearestInWarning.value) + r.withAlternative.value + r.lostReach.value;
}

function indiaChecks() {
  console.log("\nIndia: reach to food shops under a warning");
  check("fixture grid is 5 x 5 cells", CELLS.length === 25, `${CELLS.length} cells`);

  // One shop in the middle cell, one in a corner cell.
  const shops = [centre("r2c2"), centre("r0c0")];
  const calm = cityFoodAccess({ cells: withPop(CELLS, 1000), shops, warningCellIds: [] });
  check("with population the unit is people", calm.unit === "people" && calm.unitBasis === "modelled");
  check("total equals the population passed in", near(calm.total, 25_000), `${calm.total}`);
  check("no warning: nobody's nearest shop is in a warning cell", calm.nearestInWarning.value === 0 && calm.lostReach.value === 0 && calm.withAlternative.value === 0);
  check("no warning: vans have nothing to do", cityFoodAccess({ cells: withPop(CELLS, 1000), shops, warningCellIds: [], vans: 5 }).vans.length === 0);
  check("groups add up to the total", near(parts(calm), calm.total), `${parts(calm)} vs ${calm.total}`);
  check("some people have a shop in reach and some do not", calm.withShopNormally.value > 0 && calm.noShopInReach.value > 0);

  const warn = cityFoodAccess({ cells: withPop(CELLS, 1000), shops, warningCellIds: ["r2c2"] });
  check("warning on the middle cell: people around it lose reach", warn.lostReach.value > 0, `${Math.round(warn.lostReach.value)} people`);
  check("lost reach is not more than those whose nearest shop is in the warning", warn.lostReach.value <= warn.nearestInWarning.value + 1e-9);
  check("groups still add up to the total", near(parts(warn), warn.total));
  check("shop count inside the warning is right", warn.shopsInWarning === 1 && warn.shopsUsed === 2);

  // An alternative just outside the warning cell's east edge, about 1.05 km from the cell centre.
  const b = byId("r2c2").bounds;
  const altShop: [number, number, number] = [b.east + 0.0005, byId("r2c2").lat, 1];
  const withAlt = cityFoodAccess({ cells: withPop(CELLS, 1000), shops: [...shops, altShop], warningCellIds: ["r2c2"] });
  check("a shop just outside the warning gives some people an alternative", withAlt.withAlternative.value > 0 && withAlt.lostReach.value < warn.lostReach.value, `${Math.round(withAlt.withAlternative.value)} can switch`);

  // Vans.
  let prevReach = -1, prevRestored = -1, monotone = true, bounded = true;
  for (let k = 0; k <= 12; k++) {
    const r = cityFoodAccess({ cells: withPop(CELLS, 1000), shops, warningCellIds: ["r2c2", "r2c3", "r0c0"], vans: k });
    if (r.withReachDuringWarning.value < prevReach - 1e-9 || r.restoredByVans.value < prevRestored - 1e-9) monotone = false;
    if (r.restoredByVans.value > r.vanNeed.value + 1e-9 || r.withReachDuringWarning.value > r.total + 1e-9 || r.vans.length > k) bounded = false;
    for (const c of [r.noShopInReach, r.noShopInWarning, r.withShopNormally, r.nearestInWarning, r.withAlternative, r.lostReach, r.vanNeed, r.restoredByVans, r.stillWithoutReach, r.withReachDuringWarning])
      if (c.value < -1e-9 || c.value > r.total + 1e-9 || c.share < -1e-9 || c.share > 1 + 1e-9) bounded = false;
    prevReach = r.withReachDuringWarning.value; prevRestored = r.restoredByVans.value;
  }
  check("more vans never reduce the number of people with reach", monotone);
  check("no count ever exceeds the population, and restored never exceeds need", bounded);

  const one = cityFoodAccess({ cells: withPop(CELLS, 1000), shops, warningCellIds: ["r2c2"], vans: 1 });
  check("the first van goes to the cell that lost its shop", one.vans[0]?.cellId === "r2c2", one.vans[0]?.cellId ?? "none");
  check("one van restores reach for some but the result stays within need", one.restoredByVans.value > 0 && near(one.restoredByVans.value + one.stillWithoutReach.value, one.vanNeed.value));
  const many = cityFoodAccess({ cells: withPop(CELLS, 1000), shops, warningCellIds: ["r2c2"], vans: 30 });
  check("vans stop being placed once nobody is left to serve", many.vans.length < 30 && many.stillWithoutReach.value < 1e-6, `${many.vans.length} vans used`);
  check("restored curve never falls", many.restoredCurve.every((v, i, a) => i === 0 || v >= a[i - 1] - 1e-9));
  check("each van restores no more than the one before (greedy)", many.vans.every((v, i, a) => i === 0 || v.restored <= a[i - 1].restored + 1e-9));
  const again = cityFoodAccess({ cells: withPop(CELLS, 1000), shops, warningCellIds: ["r2c2"], vans: 30 });
  check("same input gives the same van sites", JSON.stringify(again.vans) === JSON.stringify(many.vans));

  const wide = cityFoodAccess({ cells: withPop(CELLS, 1000), shops, warningCellIds: ["r2c2"], vans: 3, vanTarget: "lost_or_unmapped" });
  check("the wider van target is never smaller than the narrow one", wide.vanNeed.value >= one.vanNeed.value - 1e-9);

  // A larger warning area never reduces the affected count.
  const small = cityFoodAccess({ cells: withPop(CELLS, 1000), shops: [...shops, altShop], warningCellIds: ["r2c2"] });
  const large = cityFoodAccess({ cells: withPop(CELLS, 1000), shops: [...shops, altShop], warningCellIds: ["r2c2", "r2c3", "r0c0"] });
  check("a larger warning area never reduces those who lose reach", large.lostReach.value >= small.lostReach.value - 1e-9 && large.nearestInWarning.value >= small.nearestInWarning.value - 1e-9);

  // Fallback unit.
  const area = cityFoodAccess({ cells: CELLS, shops, warningCellIds: ["r2c2"], vans: 2 });
  const totalArea = CELLS.reduce((s, c) => s + cellAreaKm2(c.bounds), 0);
  check("without population the unit is land area, labelled assumed", area.unit === "km2" && area.unitBasis === "assumed" && /no population/i.test(area.unitNote));
  check("fallback total is the area of the box (about 100 km²)", near(area.total, totalArea) && Math.abs(area.total - 100) < 1, `${area.total.toFixed(2)} km²`);
  check("explanation says area, not people, in the fallback", area.explanation.some((t) => /land area, not people/.test(t)));

  // Excluded cells.
  const drowned = CELLS.map((c) => (c.id === "r2c2" ? { ...c, excluded: true } : c));
  const ex = cityFoodAccess({ cells: withPop(drowned, 1000), shops, warningCellIds: [] });
  check("excluded (likely water) cells are left out of every count", near(ex.total, 24_000) && ex.cellsCounted === 24);

  // No shops at all.
  const none = cityFoodAccess({ cells: withPop(CELLS, 1000), shops: [], warningCellIds: ["r2c2"], vans: 3 });
  check("no shops: everyone is 'no mapped shop', nobody 'loses' reach", near(none.noShopInReach.value, none.total) && none.lostReach.value === 0);

  // Bad input does not produce NaN.
  const odd = cityFoodAccess({ cells: withPop(CELLS, 1000), shops: [[NaN, 12, 1], centre("r2c2")], warningCellIds: ["nope"], vans: -3, reachKm: -1 });
  check("bad shop rows, unknown cell ids and negative settings are ignored", odd.shopsUsed === 1 && odd.params.reachKm === ACCESS_PARAMS.walkReachKm.value && odd.vans.length === 0 && Number.isFinite(odd.total));

  // Warning ids come from the early-warning layer's own levels.
  const fake = (id: string, heat: number, rain: number, likelyWater = false) => ({ id, likelyWater, heat: { level: heat, band: "", score: 0, peakDate: null, peakValue: null }, rain: { level: rain, band: "", score: 0, peak24hMm: 0, peak72hMm: 0, peakDate: null, lowLying: false }, combined: { score: 0, level: Math.max(heat, rain) } });
  const wc = [fake("a", 2, 0), fake("b", 1, 3), fake("c", 3, 4, true), fake("d", 0, 2)];
  check("heat warning cells use the heat band, default High and above", JSON.stringify(warningCellIds(wc, "heat")) === JSON.stringify(["a"]));
  check("flood warning cells use the heavy-rain band, default Heavy and above", JSON.stringify(warningCellIds(wc, "flood")) === JSON.stringify(["b", "d"]));
  check("likely-water cells are never warning cells", !warningCellIds(wc, "heat", 0).includes("c"));
  check("default levels come from the params", defaultMinLevel("heat") === ACCESS_PARAMS.heatWarningMinLevel.value && defaultMinLevel("flood") === ACCESS_PARAMS.floodWarningMinLevel.value);
  const g = buildGrid(BOX);
  check("cells built here match the early-warning grid", cellsFromWarning(g.cells.map((c) => ({ ...c, likelyWater: false }))).every((c, i) => c.id === CELLS[i].id && c.lat === CELLS[i].lat));

  // Params and text.
  const ps = accessAssumptions();
  check("every access parameter is labelled assumed, with a unit and a note", ps.length >= 5 && ps.every((p) => p.basis === "assumed" && p.unit.length > 0 && p.note.length > 20 && Number.isFinite(p.value)));
  check("walking reach is 1 km by default", ACCESS_PARAMS.walkReachKm.value === 1);
  check("every count carries a basis label", [warn.lostReach, warn.withAlternative, warn.noShopInReach, warn.restoredByVans].every((c) => c.basis === "modelled" && c.label.length > 0));
  check("caveats mention OpenStreetMap gaps and ration shops", ACCESS_CAVEATS.some((t) => /OpenStreetMap/.test(t) && /ration/.test(t)));
  const text = [...ACCESS_CAVEATS, ...explainAccess(many), ...explainAccess(calm), ...explainAccess(none), ...ps.map((p) => p.note)].join(" ");
  check("no em dashes in the India text", !text.includes(EM_DASH));
}

// ---- India: saved shops file -------------------------------------------------------------------

function shopsFileChecks() {
  console.log("\nIndia: saved OpenStreetMap shops (data/food/india_shops.json)");
  const path = join(__dirname, "..", "data", "food", "india_shops.json");
  if (!existsSync(path)) { check("shops file exists", false, "run: npx tsx scripts/fetch-food-india-shops.ts"); return; }
  let file: ShopsFile;
  try { file = JSON.parse(readFileSync(path, "utf8")); } catch (e) { check("shops file is valid JSON", false, String(e)); return; }
  check("shops file loads", true);
  check("attribution and ODbL licence are recorded", /OpenStreetMap/.test(file.attribution ?? "") && /ODbL/.test(file.licence ?? ""));
  check("the coverage caveat is in the file", Array.isArray(file.caveats) && file.caveats.some((t) => /unevenly/.test(t)) && file.caveats.some((t) => /ration/i.test(t)));
  check("types list includes ration and marketplace", Array.isArray(file.types) && file.types.includes("ration") && file.types.includes("marketplace") && file.types.includes("supermarket"));
  const missing = INDIA_CITIES.filter((c) => !shopsForCity(file, c.slug)).map((c) => c.slug);
  check(`all ${INDIA_CITIES.length} cities are present`, missing.length === 0, missing.length ? `missing: ${missing.join(", ")}` : INDIA_CITIES.map((c) => `${c.slug} ${file.cities[c.slug]!.count}`).join(", "));
  for (const city of INDIA_CITIES) {
    const sc = shopsForCity(file, city.slug);
    if (!sc) continue;
    const shops = sc.shops as number[][];
    const b = city.bounds, pad = 0.05; // large ways are stored at their centre, which can sit just outside the box
    const okRows = shops.every((s) => Array.isArray(s) && s.length === 3 && Number.isFinite(s[0]) && Number.isFinite(s[1]) && Number.isInteger(s[2]) && s[2] >= 0 && s[2] < file.types.length && s[1] >= b.south - pad && s[1] <= b.north + pad && s[0] >= b.west - pad && s[0] <= b.east + pad);
    const meta = shops.length > 0 && sc.count === shops.length && !Number.isNaN(Date.parse(sc.fetchedAt)) && typeof sc.query === "string" && sc.query.includes("marketplace") && sc.query.includes("supermarket");
    check(`${city.slug}: ${shops.length} shops, rows valid, fetch date and query saved`, okRows && meta, okRows ? "" : "bad rows");
    // Run the real data through the model with a block of warning cells around the city centre.
    const cells = cellsFromBounds(city.bounds);
    const ids = cells.filter((c) => Math.abs(c.lat - city.center.lat) < 0.06 && Math.abs(c.lng - city.center.lng) < 0.06).map((c) => c.id);
    const r0 = cityFoodAccess({ cells, shops, warningCellIds: ids, vans: 0 });
    const r5 = cityFoodAccess({ cells, shops, warningCellIds: ids, vans: 5 });
    const ok = near(parts(r0), r0.total) && r5.withReachDuringWarning.value >= r0.withReachDuringWarning.value - 1e-9 && r5.withReachDuringWarning.value <= r5.total + 1e-9 && r0.shopsUsed > 0 && r0.unit === "km2";
    check(`${city.slug}: model runs on the real shops, counts consistent`, ok, `${ids.length} warning cells, lose reach ${r0.lostReach.value.toFixed(1)} km², 5 vans restore ${r5.restoredByVans.value.toFixed(1)} km²`);
  }
}

// ---- Singapore ---------------------------------------------------------------------------------

function sgChecks() {
  console.log("\nSingapore: import cut stress test");
  const zero = simulateSgShock({ cuts: [] });
  check("no cut gives zero gap in every food", zero.categories.length === SG_CATEGORY_IDS.length && zero.categories.every((c) => c.gapPct === 0 && c.lostPct === 0 && c.weeksShort === 0 && c.bufferCoversCut));
  check("a cut of 0% or 0 weeks is also zero", simulateSgShock({ cuts: [{ category: "chicken", source: "malaysia", cutShare: 0, weeks: 10 }, { category: "rice", source: "india", cutShare: 1, weeks: 0 }] }).categories.every((c) => c.gapPct === 0));
  check("an unknown source is ignored", simulateSgShock({ cuts: [{ category: "chicken", source: "atlantis", cutShare: 1, weeks: 4 }] }).categories.every((c) => c.gapPct === 0));

  let mono = true, bounded = true, othersMono = true;
  for (const id of SG_CATEGORY_IDS) {
    const cat = SG_CATEGORIES[id];
    for (const source of [...cat.imports.map((s) => s.id), "all_imports"]) {
      let prev = -1, prevOthers = -1;
      for (let s = 0; s <= 1.0001; s += 0.05) {
        const r = simulateSgShock({ cuts: [{ category: id, source, cutShare: s, weeks: 6 }] }).categories.find((c) => c.id === id)!;
        if (r.gapPct < prev - 1e-9) mono = false;
        if (r.gapPct < 0 || r.gapPct > 100 + 1e-9 || !Number.isFinite(r.gapPct) || r.weeksShort < 0 || r.weeksShort > 6 + 1e-9) bounded = false;
        if (r.othersIncreasePct != null && s > 0.01 && r.othersIncreasePct < prevOthers - 1e-9) othersMono = false;
        if (r.othersIncreasePct != null && s > 0.01) prevOthers = r.othersIncreasePct;
        prev = r.gapPct;
      }
    }
  }
  check("a bigger cut never reduces the gap", mono);
  check("gaps stay between 0 and 100% and uncovered weeks within the cut", bounded);
  check("a bigger cut never reduces what other sources must add", othersMono);

  let longer = true;
  for (let w = 1, prev = -1; w <= 26; w++) {
    const r = simulateSgShock({ cuts: [{ category: "chicken", source: "brazil", cutShare: 1, weeks: w }] }).categories.find((c) => c.id === "chicken")!;
    if (r.weeksShort < prev - 1e-9) longer = false;
    prev = r.weeksShort;
  }
  check("a longer cut never reduces the uncovered weeks", longer);

  for (const id of SG_CATEGORY_IDS) {
    const cat = SG_CATEGORIES[id];
    const sum = cat.localShare.value + cat.imports.reduce((s, x) => s + x.share.value, 0);
    check(`${id}: local share plus import shares add to 100%`, Math.abs(sum - 100) < 0.05, sum.toFixed(2));
    const all = simulateSgShock({ cuts: [{ category: id, source: "all_imports", cutShare: 1, weeks: 4 }] }).categories.find((c) => c.id === id)!;
    check(`${id}: cutting every import leaves only the local share`, Math.abs(all.gapPct - (100 - cat.localShare.value)) < 0.05, `${all.gapPct}%`);
  }

  // Hand-checked cases.
  const ban = simulateSgShock({ cuts: SG_PRESETS.find((p) => p.id === "malaysia_chicken_2022")!.cuts }).categories.find((c) => c.id === "chicken")!;
  check("2022 preset: Malaysia's 34% of chicken goes missing for 19 weeks", ban.gapPct === 34 && ban.weeks === 19, `${ban.gapPct}% for ${ban.weeks} weeks`);
  check("2022 preset: others would need about +51.5% (34 / 66)", ban.othersIncreasePct != null && Math.abs(ban.othersIncreasePct - 51.5) < 0.1, `${ban.othersIncreasePct}`);
  check("2022 preset: an assumed 2 week buffer lasts about 5.9 weeks", ban.weeksUntilBufferOut != null && Math.abs(ban.weeksUntilBufferOut - 5.9) < 0.1 && !ban.bufferCoversCut && ban.bufferBasis === "assumed");
  const rice = simulateSgShock({ cuts: [{ category: "rice", source: "india", cutShare: 1, weeks: 12 }] }).categories.find((c) => c.id === "rice")!;
  check("rice: the published stockpile rule outlasts a 12 week loss of the largest source", rice.gapPct === 32.8 && rice.bufferCoversCut && rice.bufferBasis === "measured" && rice.weeksUntilBufferOut != null && rice.weeksUntilBufferOut > 12, `buffer lasts ${rice.weeksUntilBufferOut} weeks`);
  check("rice buffer is two months of imports (about 8.7 weeks)", Math.abs(SG_CATEGORIES.rice.bufferWeeks.value - 8.7) < 0.05);

  // Extra local vegetables.
  const v0 = vegLocalShare(0), v1 = vegLocalShare(5000), v2 = vegLocalShare(20000);
  check("no extra vegetables: share unchanged, fibre stays at the published 8%", v0.changePp === 0 && v0.fibreAfterPct === 8 && Math.abs(v0.shareBeforePct - 2.85) < 0.01);
  check("more rooftop vegetables never reduce the local share", v1.shareAfterPct > v0.shareAfterPct && v2.shareAfterPct > v1.shareAfterPct && v2.fibreAfterPct > v1.fibreAfterPct && v1.fibreAfterPct > v0.fibreAfterPct);
  check("5,000 t lifts the all-vegetable share by 5000 / 582200", Math.abs(v1.changePp - (5000 / 582200) * 100) < 0.01, `+${v1.changePp} points`);
  check("fibre range brackets the central estimate", v1.fibreAfterLowPct <= v1.fibreAfterPct && v1.fibreAfterPct <= v1.fibreAfterHighPct);
  check("tonnes still needed for the fibre aim fall as rooftop tonnes rise", v0.tonnesStillNeededForTarget > v1.tonnesStillNeededForTarget && v1.tonnesStillNeededForTarget > v2.tonnesStillNeededForTarget && v0.tonnesStillNeededForTarget === Math.round(0.2 * estimatedFibreConsumptionT().value - 16600));
  check("negative or broken rooftop tonnes count as zero", vegLocalShare(-50).extraT === 0 && vegLocalShare(NaN).extraT === 0);
  const vegCut: SgCut[] = [{ category: "vegetables", source: "malaysia", cutShare: 0.5, weeks: 4 }];
  const g0 = simulateSgShock({ cuts: vegCut }).categories[0], g1 = simulateSgShock({ cuts: vegCut, extraLocalVegT: 10000 }).categories[0];
  check("extra local vegetables never increase the vegetable gap", g1.gapPct < g0.gapPct && g0.gapPct === 21, `${g0.gapPct}% to ${g1.gapPct}%`);
  check("extra local vegetables do not touch other foods", simulateSgShock({ cuts: [{ category: "eggs", source: "malaysia", cutShare: 1, weeks: 4 }], extraLocalVegT: 10000 }).categories.find((c) => c.id === "eggs")!.gapPct === 52);

  // Presets.
  for (const p of SG_PRESETS) {
    const valid = p.cuts.length > 0 && p.cuts.every((c) => SG_CATEGORY_IDS.includes(c.category) && (c.source === "all_imports" || SG_CATEGORIES[c.category].imports.some((s) => s.id === c.source)) && c.cutShare > 0 && c.cutShare <= 1 && c.weeks > 0 && c.weeks <= SG_PARAMS.maxWeeks.value);
    const r = simulateSgShock({ cuts: p.cuts });
    check(`preset "${p.id}" is valid and produces a gap`, valid && r.worst != null && r.worst.gapPct > 0 && p.sourceIds.every((id) => !!SG_SOURCES[id]) && p.description.length > 40, r.worst ? `worst: ${r.worst.label} ${r.worst.gapPct}%` : "");
  }
  check("at least one preset is a past event with sources", SG_PRESETS.some((p) => p.kind === "past event" && p.sourceIds.length >= 2));

  // Labels and sources.
  const ledger = sgLedger();
  const measured = ledger.filter((r) => r.basis === "measured");
  const bad = measured.filter((r) => !r.url || !/^https:\/\//.test(r.url) || r.accessed !== SG_ACCESSED || !r.source);
  check(`every measured figure (${measured.length}) has a URL and the access date`, measured.length >= 20 && bad.length === 0, bad.map((r) => r.key).join(", "));
  check("the access date is 2026-11-17", SG_ACCESSED === "2026-11-17" && Object.values(SG_SOURCES).every((s) => s.accessed === SG_ACCESSED && /^https:\/\//.test(s.url) && s.note.length > 20));
  check("every figure has a basis, a unit and a note", ledger.every((r) => ["measured", "modelled", "assumed"].includes(r.basis) && r.unit.length > 0 && r.note.length > 10 && Number.isFinite(r.value)));
  check("every parameter is labelled assumed with a note", Object.values(SG_PARAMS).every((p) => p.basis === "assumed" && p.note.length > 20 && p.unit.length > 0));
  check("only the rice buffer is measured; the other buffers are assumed", SG_CATEGORY_IDS.every((id) => (SG_CATEGORIES[id].bufferWeeks.basis === "measured") === (id === "rice")));
  check("categories cover vegetables, eggs, seafood, chicken and rice", ["vegetables", "eggs", "seafood", "chicken", "rice"].every((id) => (SG_CATEGORY_IDS as string[]).includes(id)));
  check("targets are the 2035 aims (fibre 20%, protein 30%), not 30 by 30", SG_TARGETS.fibre.targetPct.value === 20 && SG_TARGETS.protein.targetPct.value === 30 && SG_TARGETS.fibre.targetPct.year === 2035 && /no longer the target/.test(SG_TARGETS.note));
  check("every result is labelled modelled", zero.categories.every((c) => c.basis === "modelled") && zero.vegLocal.basis === "modelled");
  const text = [...SG_CAVEATS, ...zero.explanation, ...simulateSgShock({ cuts: SG_PRESETS[4].cuts, extraLocalVegT: 3000 }).explanation, ...SG_PRESETS.map((p) => p.description + p.label), ...ledger.map((r) => r.note), SG_TARGETS.note].join(" ");
  check("no em dashes in the Singapore text", !text.includes(EM_DASH));
  check("explanation is never empty", zero.explanation.length > 0 && simulateSgShock({ cuts: SG_PRESETS[0].cuts }).explanation.length >= 2);
}

function main() {
  indiaChecks();
  shopsFileChecks();
  sgChecks();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main();
