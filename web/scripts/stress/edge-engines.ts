// Edge cases for the engines that run in the browser: city travel, food, flood people and solar
// sizing. Each case feeds an extreme, empty or malformed input and checks that the answer is
// either a clear refusal or a set of finite numbers that still add up.
// Run: npx tsx scripts/stress/edge-engines.ts
import fs from "fs";
import path from "path";
import { CITY_MODES, TRAVEL_CITY_IDS, cityEffect, type CityChange, type CityResult } from "../../lib/compass/world/cityChoice";
import { simulateFood, rankDecisions, bestPackage, type FoodDecision, type FoodShock } from "../../lib/food/engine";
import type { FoodDistrict, Range } from "../../lib/food/types";
import { peopleOutcome, stateAt, planBlocks, arrivalHour, type ChannelId, type PeopleFile } from "../../lib/flood/people";
import { roofSolar, solarForGeometry } from "../../lib/compass/energy/solarSizing";
import { computeFinancials, irradianceAt } from "../../lib/finance";

type Row = { group: string; name: string; ok: boolean; detail: string };
const rows: Row[] = [];
const test = (group: string, name: string, fn: () => string | true) => {
  try {
    const r = fn();
    rows.push({ group, name, ok: r === true, detail: r === true ? "" : r });
  } catch (e) {
    rows.push({ group, name, ok: false, detail: `threw: ${(e as Error).message.slice(0, 140)}` });
  }
};
/** Path of the first number in a value that is not finite, or null. */
const badNumber = (v: unknown, at = ""): string | null => {
  if (typeof v === "number") return Number.isFinite(v) ? null : at || "(value)";
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const b = badNumber(v[i], `${at}[${i}]`);
      if (b) return b;
    }
    return null;
  }
  if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      const b = badNumber(x, at ? `${at}.${k}` : k);
      if (b) return b;
    }
  }
  return null;
};
const refusedOrClean = (r: unknown): string | true => {
  if (r && typeof r === "object" && "error" in (r as object)) return true;
  const b = badNumber(r);
  return b ? `not a finite number at ${b}` : "accepted a bad input without refusing";
};

// ---- city travel --------------------------------------------------------------------------------
const cityOk = (r: CityResult | { error: string }): string | true => {
  if ("error" in r) return `refused: ${r.error}`;
  const b = badNumber(r);
  if (b) return `not a finite number at ${b}`;
  const sum = CITY_MODES.reduce((s, m) => s + r.after[m], 0);
  if (Math.abs(sum - 1) > 1e-6) return `shares add to ${sum}`;
  if (CITY_MODES.some((m) => r.after[m] < 0 || r.after[m] > 1)) return "a share is outside 0 to 1";
  if (Math.abs(r.tripsLeavingPrivateDaily) > r.tripsPerDay + 1e-6) return "more trips leave cars than exist";
  if (r.chargeRevenueUsdPerYear < 0) return "negative revenue";
  return true;
};
const MAX: CityChange = { railAccessMinutesSaved: 30, busWaitMinutesSaved: 20, busRideMinutesSavedPer10Km: 20, farePct: -100, carChargeUsd: 20, motorcycleChargeUsd: 20, reach: 1 };
for (const id of [...TRAVEL_CITY_IDS, "lucknow"]) {
  const country = id === "lucknow" ? "India" : undefined;
  const run = (ch: CityChange, people = 1_000_000) => cityEffect(id, country, ch, people);
  test("travel", `${id}: every lever at its limit`, () => cityOk(run(MAX)));
  test("travel", `${id}: free public transport`, () => cityOk(run({ farePct: -100, railFarePct: -100, reach: 1 })));
  test("travel", `${id}: fares tripled`, () => cityOk(run({ farePct: 200, reach: 1 })));
  test("travel", `${id}: nobody lives there`, () => cityOk(run(MAX, 0)));
  test("travel", `${id}: 50 million people`, () => cityOk(run(MAX, 50_000_000)));
  test("travel", `${id}: the change reaches nobody`, () => {
    const r = run({ ...MAX, reach: 0 });
    return "error" in r ? r.error : CITY_MODES.every((m) => Math.abs(r.changePp[m]) < 1e-9) && Math.abs(r.co2AvoidedTonnesPerYear) < 1e-6 || "something moved";
  });
  test("travel", `${id}: rail rises steadily as the station gets closer`, () => {
    let prev = -1;
    for (let m = 0; m <= 30; m += 2) {
      const r = run({ railAccessMinutesSaved: m, reach: 1 }) as CityResult;
      if (r.after.rail < prev - 1e-12) return `rail fell at ${m} minutes`;
      prev = r.after.rail;
    }
    return true;
  });
  test("travel", `${id}: car use falls steadily as the charge rises`, () => {
    let prev = 2;
    for (let c = 0; c <= 20; c += 1) {
      const r = run({ carChargeUsd: c, reach: 1 }) as CityResult;
      if (r.after.car > prev + 1e-12) return `car rose at US$${c}`;
      prev = r.after.car;
    }
    return true;
  });
  test("travel", `${id}: a charge that removes every car trip raises no money from cars`, () => {
    const r = run({ carChargeUsd: 20, reach: 1 }) as CityResult;
    return r.chargeRevenueUsdPerYear <= r.tripsPerDay * 365 * 20 * r.after.car + 1 || "revenue exceeds trips x charge";
  });
}
for (const [name, ch, people] of [
  ["not a number as a lever", { busWaitMinutesSaved: NaN }, 1000], ["infinite lever", { carChargeUsd: Infinity }, 1000], ["negative lever", { railAccessMinutesSaved: -5 }, 1000],
  ["text as a lever", { farePct: "ten" as unknown as number }, 1000], ["negative people", {}, -1], ["people not a number", {}, NaN], ["fare below minus 100%", { farePct: -150 }, 1000],
  ["rail fare below minus 100%", { railFarePct: -150 }, 1000], ["reach above 1", { reach: 1.5 }, 1000],
] as [string, CityChange, number][]) test("travel", `refuses: ${name}`, () => refusedOrClean(cityEffect("hanoi", undefined, ch, people)));
test("travel", "refuses: a city it has no figures for", () => refusedOrClean(cityEffect("singapore", "Singapore", {}, 1000)));
test("travel", "refuses: a missing city id", () => refusedOrClean(cityEffect(undefined as unknown as string, undefined, {}, 1000)));

// ---- food ---------------------------------------------------------------------------------------
const rng = (p10: number, p50: number, p90: number): Range => ({ p10, p50, p90 });
const district = (over: Partial<FoodDistrict> = {}): FoodDistrict => ({
  lgd: 9001, name: "Test", state: "Test State", lon: 77, lat: 20, pop: 2_000_000, u5: 220_000, rural: 0.8, needT: 360_000, prodT: 250_000, areaHa: 300_000, pdsT: 90_000,
  irrigated: 0.3, rainfed: 0.7, smallMarginal: 0.85, milletsShare: 0.1, pulsesShare: 0.1, stunting: 40, underweight: 38, wasting: 18, nutritionRound: "test",
  rain: { neutral: 0, lanina: 8, elnino: -12, elnino_strong: -25 },
  shock: { neutral: rng(-4, 0, 4), lanina: rng(-2, 3, 8), elnino: rng(-16, -9, -2), elnino_strong: rng(-30, -20, -10) }, years: 20, ...over,
} as FoodDistrict);
const foodOk = (d: FoodDistrict, shock: FoodShock, decisions: FoodDecision[] = []): string | true => {
  const r = simulateFood(d, shock, decisions);
  const b = badNumber(r);
  if (b) return `not a finite number at ${b}`;
  if (r.peopleCuttingMeals < -1e-6) return "negative people cutting meals";
  if (r.peopleCuttingMeals > d.pop * 1.0001 + 1) return `more people cutting meals (${Math.round(r.peopleCuttingMeals)}) than live there (${d.pop})`;
  return true;
};
const STRONG: FoodShock = { scenario: "elnino_strong" };
const DISTRICTS: [string, FoodDistrict][] = [
  ["a typical district", district()], ["one person", district({ pop: 1, u5: 0, needT: 0.18, prodT: 0.1, pdsT: 0.05, areaHa: 0.2 })], ["50 million people", district({ pop: 50_000_000, u5: 5_500_000, needT: 9_000_000, prodT: 4_000_000, pdsT: 2_000_000 })],
  ["grows nothing", district({ prodT: 0, areaHa: 0 })], ["no ration grain", district({ pdsT: 0 })], ["all urban", district({ rural: 0 })], ["all rural", district({ rural: 1 })],
  ["nobody lives there", district({ pop: 0, u5: 0, needT: 0 })], ["all irrigated", district({ irrigated: 1, rainfed: 0 })], ["no yield record", district({ shock: undefined as never, years: 0 })],
];
const SHOCKS: [string, FoodShock][] = [
  ["a normal year", { scenario: "neutral" }], ["strong El Niño", STRONG], ["prices fall by half", { scenario: "neutral", priceRisePct: -50 }], ["prices up 500%", { scenario: "elnino", priceRisePct: 500 }],
  ["prices fall 100%", { scenario: "neutral", priceRisePct: -100 }], ["every shop cut off all year", { scenario: "elnino_strong", supplyCut: { share: 1, weeks: 52, startMonth: 1 } }],
  ["a cut with share above 1", { scenario: "elnino", supplyCut: { share: 1.5, weeks: 8 } }], ["a cut of no weeks", { scenario: "elnino", supplyCut: { share: 0.5, weeks: 0 } }],
  ["a cut starting in month 13", { scenario: "elnino", supplyCut: { share: 0.5, weeks: 8, startMonth: 13 } }], ["heat taking the whole winter crop", { scenario: "elnino", heat: { extraLossPct: 100, rabiShare: 1 } }],
  ["price not a number", { scenario: "elnino", priceRisePct: NaN }], ["negative cut", { scenario: "elnino", supplyCut: { share: -0.5, weeks: -4 } }],
];
for (const [dn, d] of DISTRICTS) for (const [sn, s] of SHOCKS) test("food", `${dn}, ${sn}`, () => foodOk(d, s));
const DECISIONS: [string, FoodDecision[]][] = [
  ["grain a thousand times the need", [{ kind: "preposition_grain", tonnes: 360_000_000 }]], ["negative grain", [{ kind: "preposition_grain", tonnes: -5000 }]], ["grain not a number", [{ kind: "preposition_grain", tonnes: NaN }]],
  ["cash of a billion rupees a home", [{ kind: "cash_transfer", inrPerHousehold: 1e9, groups: ["rural_labour", "urban_poor"] }]], ["cash to no group", [{ kind: "cash_transfer", inrPerHousehold: 2000, groups: [] }]],
  ["a ration for 40 months", [{ kind: "extra_ration", kgPerPersonMonth: 5, months: 40 }]], ["a ration starting in month 0", [{ kind: "extra_ration", kgPerPersonMonth: 5, months: 3, startMonth: 0 }]],
  ["kitchens serving more meals than people", [{ kind: "community_kitchens", mealsPerDay: 1e9, weeks: 52 }]], ["seed switch on 300% of fields", [{ kind: "seed_switch", shareOfRainfed: 3, weeksBeforeSowing: 10 }]],
  ["seed switch after sowing", [{ kind: "seed_switch", shareOfRainfed: 0.5, weeksBeforeSowing: -4 }]], ["a million mobile shops", [{ kind: "mobile_shops", count: 1_000_000 }]],
  ["every decision at once, doubled", [{ kind: "preposition_grain", tonnes: 50_000 }, { kind: "preposition_grain", tonnes: 50_000 }, { kind: "extra_ration", kgPerPersonMonth: 5, months: 4 }, { kind: "mobile_shops", count: 50 }, { kind: "community_kitchens", mealsPerDay: 100_000, weeks: 12 }, { kind: "cash_transfer", inrPerHousehold: 3000, groups: ["rural_labour"] }, { kind: "public_works", personDays: 2_000_000 }, { kind: "seed_switch", shareOfRainfed: 0.4, weeksBeforeSowing: 10 }]],
  ["an unknown kind of decision", [{ kind: "teleport_grain", tonnes: 5 } as unknown as FoodDecision]],
];
for (const [name, dec] of DECISIONS) {
  test("food", `decision: ${name}`, () => foodOk(district(), { scenario: "elnino_strong", supplyCut: { share: 0.4, weeks: 6 } }, dec));
  test("food", `decision never makes things worse: ${name}`, () => {
    const d = district(), s: FoodShock = { scenario: "elnino_strong" };
    const a = simulateFood(d, s).peopleCuttingMeals, b = simulateFood(d, s, dec).peopleCuttingMeals;
    return b <= a + 1 || `people cutting meals rose from ${Math.round(a)} to ${Math.round(b)}`;
  });
}
test("food", "ranking with no candidates", () => badNumber(rankDecisions(district(), STRONG, [])) ?? true);
test("food", "best package with no money", () => badNumber(bestPackage(district(), STRONG, 0, [{ kind: "preposition_grain", tonnes: 5000 }])) ?? true);
test("food", "best package with negative money", () => badNumber(bestPackage(district(), STRONG, -1e9, [{ kind: "preposition_grain", tonnes: 5000 }])) ?? true);
test("food", "best package never spends more than the budget", () => {
  const p = bestPackage(district(), STRONG, 5e7, [{ kind: "preposition_grain", tonnes: 20_000 }, { kind: "cash_transfer", inrPerHousehold: 2000, groups: ["rural_labour"] }, { kind: "community_kitchens", mealsPerDay: 50_000, weeks: 8 }]) as unknown as { costInr?: number; totalCostInr?: number };
  const cost = p.costInr ?? p.totalCostInr;
  return cost === undefined ? "no cost field found on the package" : cost <= 5e7 + 1 || `spends ${cost}`;
});

// ---- flood people -------------------------------------------------------------------------------
for (const [id, country] of [["hatyai_2025", "Thailand"], ["periyar_2018", "India"]] as const) {
  const file = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "flood", id, "people.json"), "utf8")) as PeopleFile;
  const first = arrivalHour(file, 0.05);
  const ok = (channel: ChannelId, issuedAtHour: number, c: string = country): string | true => {
    const o = peopleOutcome(file, { channel, issuedAtHour }, c);
    const b = badNumber(o);
    if (b) return `not a finite number at ${b}`;
    const parts = [o.leftBeforeWater, o.walkedOutThroughWater, o.stayedInWater, o.upstairs, o.needsRescue];
    if (parts.some((x) => x < -1e-6)) return "a negative count of people";
    if (Math.abs(parts.reduce((s, x) => s + x, 0) - o.people) > 1) return "the outcomes do not add up to everyone";
    for (const h of [-100, 0, file.frame_hours[file.frame_hours.length - 1], 1e6]) {
      const s = stateAt(planBlocks(file, { channel, issuedAtHour }, c), h);
      if (badNumber(s) || Object.values(s).some((x) => x < -1e-6)) return `bad state at hour ${h}`;
      if (Math.abs(Object.values(s).reduce((a, x) => a + x, 0) - o.people) > 1) return `people do not add up at hour ${h}`;
    }
    return true;
  };
  for (const ch of ["none", "broadcast", "phone", "door"] as ChannelId[]) for (const lead of [-1000, -24, 0, 6, 48, 1000]) test("flood people", `${id}: ${ch}, warning ${lead} h before the water`, () => ok(ch, first - lead));
  test("flood people", `${id}: warning time not a number`, () => ok("phone", NaN));
  test("flood people", `${id}: a country with no upper-floor figure`, () => ok("phone", first - 12, "Atlantis"));
  test("flood people", `${id}: an unknown channel is refused or handled`, () => {
    try {
      return badNumber(peopleOutcome(file, { channel: "pigeon" as ChannelId, issuedAtHour: 0 }, country)) ?? true;
    } catch (e) {
      return `threw: ${(e as Error).message.slice(0, 100)}`;
    }
  });
  test("flood people", `${id}: an empty flood (no blocks)`, () => badNumber(peopleOutcome({ ...file, blocks: [] }, { channel: "phone", issuedAtHour: 0 }, country)) ?? true);
}

// ---- solar --------------------------------------------------------------------------------------
for (const [name, a] of [["no roof", 0], ["negative roof", -500], ["a square kilometre", 1e6], ["a roof the size of a country", 1e12], ["roof not a number", NaN]] as [string, number][])
  test("solar", `roof: ${name}`, () => {
    const r = roofSolar(a), b = badNumber(r);
    return b ? `not a finite number at ${b}` : r.kwp >= 0 && r.kwh >= 0 || "negative output";
  });
for (const [name, g] of [
  ["a zone with two corners", { type: "Polygon", coordinates: [[[103.74, 1.33], [103.741, 1.33]]] }], ["a zone with no corners", { type: "Polygon", coordinates: [[]] }], ["a zone with no ring", { type: "Polygon", coordinates: [] }],
  ["a bow-tie zone", { type: "Polygon", coordinates: [[[103.74, 1.33], [103.741, 1.331], [103.741, 1.33], [103.74, 1.331], [103.74, 1.33]]] }], ["a line with one point", { type: "LineString", coordinates: [[103.74, 1.33]] }],
  ["a line with no points", { type: "LineString", coordinates: [] }], ["a point at 0,0", { type: "Point", coordinates: [0, 0] }],
] as [string, any][]) test("solar", `drawn: ${name}`, () => {
  const r = solarForGeometry(g), b = badNumber(r);
  return b ? `not a finite number at ${b}` : r.kwp >= 0 && r.kwp < 1e7 || `implausible size ${Math.round(r.kwp)} kWp`;
});
test("solar", "drawn: a zone across the 180th meridian is measured the short way round", () => {
  const r = solarForGeometry({ type: "Polygon", coordinates: [[[179.9, 0], [-179.9, 0], [-179.9, 0.1], [179.9, 0.1], [179.9, 0]]] });
  const expected = 0.2 * 111_320 * 0.1 * 110_574;
  return Math.abs(r.areaM2 / expected - 1) < 0.02 || `area ${Math.round(r.areaM2)} m2 against ${Math.round(expected)}`;
});
for (const lat of [-90, 0, 10.8, 16, 21.03, 23.4, 90, NaN]) test("solar", `Vietnam yield at latitude ${lat}`, () => {
  const v = irradianceAt("VN", lat);
  return Number.isFinite(v) && v * 0.75 >= 900 && v * 0.75 <= 1430 || `yield ${(v * 0.75).toFixed(0)}`;
});
for (const [name, kwh, kwp, cc] of [["no output", 0, 0, "SG"], ["negative output", -1000, -1, "SG"], ["an unknown country", 100_000, 80, "ZZ"], ["output not a number", NaN, 80, "IN"], ["a gigawatt", 1.2e9, 1e6, "VN"]] as [string, number, number, string][])
  test("solar", `money: ${name}`, () => badNumber(computeFinancials(kwh, kwp, cc)) ?? true);

// ---- report -------------------------------------------------------------------------------------
const groups = [...new Set(rows.map((r) => r.group))];
for (const g of groups) {
  const mine = rows.filter((r) => r.group === g), bad = mine.filter((r) => !r.ok);
  console.log(`\n${g}: ${mine.length - bad.length} of ${mine.length} hold`);
  for (const r of bad) console.log(`  FAIL ${r.name} — ${r.detail}`);
}
const bad = rows.filter((r) => !r.ok).length;
console.log(`\n${rows.length - bad} of ${rows.length} edge cases hold`);
fs.mkdirSync(path.join(process.cwd(), "scripts", "stress", "out"), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), "scripts", "stress", "out", "edge-engines.json"), JSON.stringify(rows, null, 1));
