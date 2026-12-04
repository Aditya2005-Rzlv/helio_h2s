// verify-food-engine.ts — checks for the food decision engine (lib/food/engine.ts, lib/food/params.ts).
//
// Run: npx tsx scripts/verify-food-engine.ts
// No server, no browser, no data files: the districts below are synthetic fixtures.

import type { FoodDistrict, FoodScenario, Range } from "../lib/food/types";
import { FOOD_SCENARIOS } from "../lib/food/types";
import { FOOD_PARAMS, GROUP_IDS, RUNGS } from "../lib/food/params";
import {
  DECISION_KINDS, DECISION_SPECS, bestPackage, decisionCapacity, explain, foodBalance, householdGroups, rankDecisions, simulateFood,
} from "../lib/food/engine";
import type { DecisionKind, FoodDecision, FoodResult, FoodShock } from "../lib/food/engine";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

// ---- Fixtures ----------------------------------------------------------------------------------

const rng = (p10: number, p50: number, p90: number): Range => ({ p10, p50, p90 });

function district(over: Partial<FoodDistrict> = {}): FoodDistrict {
  return {
    lgd: 9001, name: "Sukha", state: "Test State", lon: 77, lat: 20,
    pop: 2_000_000, u5: 220_000, rural: 0.8, needT: 360_000, prodT: 250_000, areaHa: 300_000, pdsT: 90_000,
    irrigated: 0.3, rainfed: 0.7, smallMarginal: 0.85, milletsShare: 0.1, pulsesShare: 0.1,
    stunting: 40, underweight: 38, wasting: 18, nutritionRound: "test",
    rain: { neutral: 0, lanina: 8, elnino: -12, elnino_strong: -25 },
    shock: { neutral: rng(-4, 0, 4), lanina: rng(-2, 3, 8), elnino: rng(-16, -9, -2), elnino_strong: rng(-30, -20, -10) },
    years: 20,
    ...over,
  };
}

/** Deficit district, mostly rain-fed. */
const SUKHA = district();
/** Grows far more than it eats; neutral shock exactly zero. */
const HARA = district({ lgd: 9002, name: "Hara", prodT: 900_000, irrigated: 0.9, rainfed: 0.1, shock: { ...SUKHA.shock, neutral: rng(0, 0, 0) } });
/** Almost nothing known. */
const KHALI = district({
  lgd: 9003, name: "Khali", rural: null, prodT: null, areaHa: null, pdsT: null, irrigated: null, rainfed: null, smallMarginal: null,
  milletsShare: null, pulsesShare: null, stunting: null, underweight: null, wasting: null, nutritionRound: null,
  rain: { neutral: null, lanina: null, elnino: null, elnino_strong: null },
  shock: { neutral: null, lanina: null, elnino: null, elnino_strong: null }, years: 0,
});
/** Same district with a chosen central yield change. */
const withYield = (c: number, d = SUKHA): FoodDistrict => ({ ...d, shock: { ...d.shock, elnino_strong: rng(c - 8, c, c + 8) } });

const STRONG: FoodShock = { scenario: "elnino_strong" };
const FLOOD: FoodShock = { scenario: "elnino_strong", supplyCut: { share: 0.4, weeks: 6, startMonth: 9 } };
const SHOCKS: [string, FoodShock][] = [
  ["strong El Niño", STRONG],
  ["strong El Niño + flood", FLOOD],
  ["El Niño, price set", { scenario: "elnino", priceRisePct: 25 }],
  ["normal year + early flood", { scenario: "neutral", supplyCut: { share: 0.5, weeks: 8, startMonth: 2 } }],
];

/** Each kind of decision at a given fraction of its capacity for the district. */
function decisionAt(kind: DecisionKind, frac: number, d: FoodDistrict): FoodDecision {
  const cap = decisionCapacity(d, kind) * frac;
  switch (kind) {
    case "preposition_grain": return { kind, tonnes: cap };
    case "extra_ration": return { kind, kgPerPersonMonth: cap, months: 4 };
    case "mobile_shops": return { kind, count: Math.floor(cap) };
    case "community_kitchens": return { kind, mealsPerDay: cap, weeks: 12 };
    case "cash_transfer": return { kind, inrPerHousehold: cap, groups: ["rural_labour", "small_farm", "urban_poor"] };
    case "public_works": return { kind, personDays: cap };
    case "seed_switch": return { kind, shareOfRainfed: cap, weeksBeforeSowing: 10 };
  }
}
const FRACS = [0, 0.05, 0.2, 0.5, 1];

/** Every number in a value, with its path. */
function numbers(v: unknown, path = "", out: [string, number][] = []): [string, number][] {
  if (typeof v === "number") out.push([path, v]);
  else if (Array.isArray(v)) v.forEach((x, i) => numbers(x, `${path}[${i}]`, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) numbers(x, path ? `${path}.${k}` : k, out);
  return out;
}
/** Paths where a negative number is legitimate (a yield change, a longitude, a combination effect). */
const MAY_BE_NEGATIVE = /yieldChange|\.lon$|\.lat$|^lon$|^lat$|\.rain\./;
function badNumbers(v: unknown): string[] {
  return numbers(v).filter(([p, x]) => !Number.isFinite(x) || (x < 0 && !MAY_BE_NEGATIVE.test(p))).map(([p, x]) => `${p}=${x}`);
}
const nonIncreasing = (xs: number[]) => xs.every((x, i) => i === 0 || x <= xs[i - 1]);
const nonDecreasing = (xs: number[]) => xs.every((x, i) => i === 0 || x >= xs[i - 1]);
const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

function main() {
  const all: FoodDecision[] = DECISION_KINDS.map((k) => decisionAt(k, 0.2, SUKHA));

  // ---- Params ----------------------------------------------------------------------------------
  console.log("Params");
  const leaves: [string, any][] = [];
  (function walk(v: any, path: string) {
    if (v && typeof v === "object" && "basis" in v) leaves.push([path, v]);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
    else leaves.push([path, v]); // a bare value inside FOOD_PARAMS would be a magic number
  })(FOOD_PARAMS, "FOOD_PARAMS");
  const badParams = leaves.filter(([, v]) => !(v && v.basis === "assumed" && typeof v.note === "string" && v.note.trim().length > 10 && typeof v.unit === "string" && v.unit.length > 0 && v.value !== undefined));
  check(`every param (${leaves.length}) has a value, a unit, basis "assumed" and a note`, leaves.length > 40 && badParams.length === 0, badParams.map(([p]) => p).join(", "));
  const season = FOOD_PARAMS.calendar.seasonalStress.value;
  check("seasonal stress has twelve months and averages 1", season.length === 12 && close(season.reduce((s, x) => s + x, 0) / 12, 1));
  const th = FOOD_PARAMS.ladder.thresholds.value;
  check("coping ladder thresholds rise rung by rung", th.cheaper_staples < th.rations && th.rations < th.borrow_sell && th.borrow_sell < th.cut_meals && th.cut_meals < th.migrate);
  check("every decision has a placeholder unit cost, a lead time and a mechanism", DECISION_KINDS.every((k) => { const s = DECISION_SPECS[k]; return s.unitCostInr > 0 && s.costBasis === "assumed" && s.costIsPlaceholder === true && s.leadWeeks > 0 && s.mechanism.length > 20 && decisionCapacity(SUKHA, k) > 0; }));

  // ---- Food balance ----------------------------------------------------------------------------
  console.log("Food balance");
  const bal = foodBalance(SUKHA, "elnino_strong");
  check("harvest = production × (1 + shock)", bal.harvestT != null && close(bal.harvestT.p50, 250_000 * 0.8) && close(bal.harvestT.p10, 250_000 * 0.7) && close(bal.harvestT.p90, 250_000 * 0.9));
  check("local shortfall = need − harvest, in tonnes and people-years", bal.localShortfallT != null && close(bal.localShortfallT.p50, 160_000) && close(bal.shortfallPeopleYears!.p50, 160_000 / 0.18));
  check("months covered = 12 × harvest ÷ need", close(bal.monthsCovered!.p50, (12 * 200_000) / 360_000));
  check("shortfall after rations subtracts ration supply", close(bal.shortfallAfterRationsT!.p50, 70_000));
  check("surplus district has no local shortfall", foodBalance(HARA, "elnino_strong").localShortfallT!.p10 === 0);
  const balNull = foodBalance(KHALI, "elnino");
  check("null district: balance says what is missing and does not invent a harvest", balNull.harvestT === null && balNull.localShortfallT === null && balNull.missing.length === 3 && badNumbers(balNull).length === 0, balNull.missing.join(" | "));
  check("balance wording: trade, rations or stock; never famine", /trade, rations or stock/.test(bal.summary) && !/famine|starv/i.test(bal.summary + balNull.summary));

  // ---- Groups ----------------------------------------------------------------------------------
  console.log("Household groups");
  const hg = householdGroups(SUKHA);
  check("five groups that add up to the population", hg.groups.length === 5 && close(hg.groups.reduce((s, g) => s + g.people, 0), SUKHA.pop));
  check("measured rural share is used", close(hg.groups.filter((g) => g.id.startsWith("urban")).reduce((s, g) => s + g.shareOfPopulation, 0), 0.2));
  const hgNull = householdGroups(KHALI);
  check("missing rural / small-farm shares fall back to stated assumptions", close(hgNull.groups.reduce((s, g) => s + g.people, 0), KHALI.pop) && hgNull.notes.some((n) => /No measured rural share/.test(n)) && hgNull.notes.some((n) => /No measured small\/marginal/.test(n)));

  // ---- Determinism -----------------------------------------------------------------------------
  console.log("Determinism");
  check("same inputs give byte-identical results", JSON.stringify(simulateFood(SUKHA, FLOOD, all)) === JSON.stringify(simulateFood(SUKHA, FLOOD, all)));
  check("ranking and package are repeatable", JSON.stringify(rankDecisions(SUKHA, FLOOD, all)) === JSON.stringify(rankDecisions(SUKHA, FLOOD, all)) && JSON.stringify(bestPackage(SUKHA, FLOOD, 5e8, all)) === JSON.stringify(bestPackage(SUKHA, FLOOD, 5e8, all)));
  const frozen = JSON.stringify([SUKHA, FLOOD, all]);
  simulateFood(SUKHA, FLOOD, all);
  check("inputs are not mutated", JSON.stringify([SUKHA, FLOOD, all]) === frozen);

  // ---- Sanity of the base case -------------------------------------------------------------------
  console.log("Base case");
  const base = simulateFood(SUKHA, STRONG);
  check("a strong shock in a deficit district puts some people on the ladder", base.peopleCuttingMealsNoDecisions > 0 && base.peopleCuttingMeals === base.peopleCuttingMealsNoDecisions, `${base.peopleCuttingMeals} people cutting meals, month ${base.peakMonth}`);
  check("no decisions: nothing protected, nothing spent", base.peopleProtected === 0 && base.totalCostInr === 0 && base.costPerPersonProtectedInr === null);
  check("low ≤ central ≤ high across the yield range", base.peopleCuttingMealsLow <= base.peopleCuttingMeals && base.peopleCuttingMeals <= base.peopleCuttingMealsHigh && base.peopleCuttingMealsLow < base.peopleCuttingMealsHigh);
  check("stress peaks in the lean season, not just after harvest", base.peakMonth >= 8 && base.months[0].cuttingMeals <= base.months[base.peakMonth - 1].cuttingMeals && base.months.length === 12);
  check("each month's rungs add up to the population", base.months.every((m) => Math.abs(RUNGS.reduce((s, r) => s + m.byRung[r], 0) - SUKHA.pop) <= RUNGS.length));
  check("each group's rungs add up to the group", base.groups.every((g) => Math.abs(RUNGS.reduce((s, r) => s + g.atPeak[r], 0) - g.people) <= RUNGS.length));
  check("groups add up to the headline count", Math.abs(base.groups.reduce((s, g) => s + g.cuttingMeals, 0) - base.peopleCuttingMeals) <= GROUP_IDS.length);
  check("children at risk: under-fives in affected households, scaled, never more than them", base.childrenAtRisk > 0 && base.childrenAtRisk <= base.childrenInAffectedHouseholds && base.childrenInAffectedHouseholds <= Math.round(base.peopleCuttingMeals * (SUKHA.u5 / SUKHA.pop)) + 1);
  check("a higher underweight rate raises children at risk", simulateFood({ ...SUKHA, underweight: 10 }, STRONG).childrenAtRisk < base.childrenAtRisk);
  const derived = simulateFood(SUKHA, STRONG), over = simulateFood(SUKHA, { ...STRONG, priceRisePct: 40 });
  check("price rise: derived from yield loss by default, override honoured", derived.shock.priceRiseSource === "derived" && close(derived.shock.priceRisePct, 20 * FOOD_PARAMS.shocks.pricePassThrough.value) && over.shock.priceRiseSource === "override" && over.shock.priceRisePct === 40 && over.peopleCuttingMeals >= derived.peopleCuttingMeals);
  const heatNo = simulateFood(SUKHA, { ...STRONG, heat: { extraLossPct: 15 } }), heatYes = simulateFood(SUKHA, { ...STRONG, heat: { extraLossPct: 15, rabiShare: 0.4 } });
  check("heat hit without a rabi share is skipped and says so", !heatNo.shock.heatApplied && heatNo.peopleCuttingMeals === base.peopleCuttingMeals && heatNo.notes.some((n) => /Heat hit skipped/.test(n)));
  check("heat hit with a rabi share lowers the yield and is no better", heatYes.shock.heatApplied && close(heatYes.shock.yieldChangePct.p50, -26) && heatYes.peopleCuttingMeals >= base.peopleCuttingMeals);

  // ---- Zero shock --------------------------------------------------------------------------------
  console.log("Zero shock");
  const calm = simulateFood(HARA, { scenario: "neutral" });
  check("zero shock in a self-sufficient district: nobody cuts meals, in any month or yield case", calm.peopleCuttingMeals === 0 && calm.peopleCuttingMealsHigh === 0 && calm.childrenAtRisk === 0 && calm.months.every((m) => m.cuttingMeals === 0 && m.byRung.none === HARA.pop));
  check("zero shock: nothing for a decision to protect", simulateFood(HARA, { scenario: "neutral" }, all.map((d) => decisionAt(d.kind, 0.2, HARA))).peopleProtected === 0);

  // ---- Conservation ------------------------------------------------------------------------------
  console.log("Conservation");
  for (const [label, shock] of SHOCKS) {
    const r = simulateFood(SUKHA, shock, DECISION_KINDS.map((k) => decisionAt(k, 0.5, SUKHA)));
    const lineOk = r.ledger.lines.every((l) => close(l.inT, l.usedT + l.leftT) && l.inT >= 0 && l.usedT >= -1e-9 && l.leftT >= -1e-9);
    check(`tonnes in = used + left, line by line and in total (${label})`, lineOk && close(r.ledger.inT, r.ledger.usedT + r.ledger.leftT) && r.ledger.inT > 0, `${Math.round(r.ledger.inT)} t in, ${Math.round(r.ledger.usedT)} used, ${Math.round(r.ledger.leftT)} left`);
  }
  {
    const r = simulateFood(SUKHA, FLOOD, [{ kind: "preposition_grain", tonnes: 5000 }, { kind: "extra_ration", kgPerPersonMonth: 3, months: 4 }]);
    const by = Object.fromEntries(r.ledger.lines.map((l) => [l.label, l]));
    check("ledger takes in exactly what the decisions bring", close(by["Pre-positioned grain"].inT, 5000) && close(by["Usual rations"].inT, SUKHA.pdsT!) && by["Extra ration allocation"].inT > 0 && close(by["Local harvest"].inT, 200_000));
    check("a supply cut leaves some rations uncollected", by["Usual rations"].leftT > 0 && simulateFood(SUKHA, STRONG).ledger.lines[1].leftT < by["Usual rations"].leftT);
    check("extra ration cost = tonnes brought in × unit cost", Math.abs(r.decisions[1].costInr - by["Extra ration allocation"].inT * DECISION_SPECS.extra_ration.unitCostInr) <= 1);
  }

  // ---- Monotonicity: yield shock -----------------------------------------------------------------
  console.log("Monotonicity: worse yield");
  const yields = [10, 0, -5, -10, -15, -20, -25, -30, -40, -60];
  for (const [label, decisions] of [["no decisions", []], ["with a package", all]] as [string, FoodDecision[]][]) {
    for (const cutOn of [false, true]) {
      const shock: FoodShock = cutOn ? FLOOD : STRONG;
      const rs = yields.map((y) => simulateFood(withYield(y), shock, decisions));
      const monthsOk = Array.from({ length: 12 }, (_, i) => nonDecreasing(rs.map((r) => r.months[i].cuttingMeals))).every(Boolean);
      check(`a worse yield never reduces people cutting meals (${label}${cutOn ? ", flood" : ""})`, nonDecreasing(rs.map((r) => r.peopleCuttingMeals)) && nonDecreasing(rs.map((r) => r.personMonthsCuttingMeals)) && nonDecreasing(rs.map((r) => r.childrenAtRisk)) && monthsOk, rs.map((r) => r.peopleCuttingMeals).join(" ≤ "));
    }
  }
  check("scenarios order as their shocks do", nonDecreasing((["lanina", "neutral", "elnino", "elnino_strong"] as FoodScenario[]).map((s) => simulateFood(SUKHA, { scenario: s }).peopleCuttingMeals)));
  check("a bigger supply cut is never better", nonDecreasing([0, 0.1, 0.3, 0.6, 1].map((s) => simulateFood(SUKHA, { scenario: "elnino", supplyCut: { share: s, weeks: 6 } }).personMonthsCuttingMeals)) && nonDecreasing([0, 2, 4, 8, 16].map((w) => simulateFood(SUKHA, { scenario: "elnino", supplyCut: { share: 0.3, weeks: w } }).personMonthsCuttingMeals)));

  // ---- Monotonicity: decisions -------------------------------------------------------------------
  console.log("Monotonicity: more of a decision");
  for (const kind of DECISION_KINDS) {
    let ok = true, everHelped = false;
    const detail: string[] = [];
    for (const [label, shock] of SHOCKS) {
      for (const d of [SUKHA, withYield(-35), KHALI]) {
        const rs = FRACS.map((f) => simulateFood(d, shock, [decisionAt(kind, f, d)]));
        const monthsOk = Array.from({ length: 12 }, (_, i) => nonIncreasing(rs.map((r) => r.months[i].cuttingMeals))).every(Boolean);
        const good = nonIncreasing(rs.map((r) => r.peopleCuttingMeals)) && nonIncreasing(rs.map((r) => r.personMonthsCuttingMeals)) && monthsOk && nonDecreasing(rs.map((r) => r.totalCostInr))
          && rs.every((r) => r.peopleProtected >= 0 && r.peopleProtected <= r.peopleCuttingMealsNoDecisions && r.peopleProtected === r.peopleCuttingMealsNoDecisions - r.peopleCuttingMeals && r.childrenProtected >= 0 && r.childrenProtected <= r.childrenAtRiskNoDecisions);
        if (!good) { ok = false; detail.push(`${label}/${d.name}: ${rs.map((r) => r.peopleCuttingMeals).join(",")}`); }
        if (rs[rs.length - 1].personMonthsProtected > 0) everHelped = true;
      }
    }
    check(`${DECISION_SPECS[kind].label}: more never increases people cutting meals, never protects more than were affected, and helps somewhere`, ok && everHelped, detail.join(" | "));
  }
  {
    const longer = [1, 2, 4, 6, 9, 12].map((m) => simulateFood(SUKHA, STRONG, [{ kind: "extra_ration", kgPerPersonMonth: 4, months: m }]));
    check("extra rations for more months is never worse, month by month", Array.from({ length: 12 }, (_, i) => nonIncreasing(longer.map((r) => r.months[i].cuttingMeals))).every(Boolean) && nonIncreasing(longer.map((r) => r.peopleCuttingMeals)));
    const weeks = [1, 3, 4, 5, 8, 9, 13, 26, 52].map((w) => simulateFood(SUKHA, STRONG, [{ kind: "community_kitchens", mealsPerDay: 60_000, weeks: w }]));
    check("kitchens for more weeks is never worse, month by month", Array.from({ length: 12 }, (_, i) => nonIncreasing(weeks.map((r) => r.months[i].cuttingMeals))).every(Boolean) && nonDecreasing(weeks.map((r) => r.totalCostInr)));
    const more = [["rural_labour"], ["rural_labour", "small_farm"], ["rural_labour", "small_farm", "urban_poor"], [...GROUP_IDS]].map((g) => simulateFood(SUKHA, STRONG, [{ kind: "cash_transfer", inrPerHousehold: 3000, groups: g as any }]));
    check("cash to more groups is never worse and costs more", nonIncreasing(more.map((r) => r.peopleCuttingMeals)) && nonDecreasing(more.map((r) => r.totalCostInr)));
    const capped = simulateFood(SUKHA, STRONG, [{ kind: "cash_transfer", inrPerHousehold: 1e9, groups: ["rural_labour"] }]);
    check("an amount above capacity is limited and the note says so", capped.decisions[0].applied === decisionCapacity(SUKHA, "cash_transfer") && capped.decisions[0].requested === 1e9 && capped.notes.some((n) => /limited to/.test(n)));
    const dup = simulateFood(SUKHA, STRONG, [{ kind: "public_works", personDays: 1e6 }, { kind: "public_works", personDays: 1e6 }]);
    check("a second decision of the same kind is ignored, with a note", dup.decisions.length === 1 && dup.notes.some((n) => /only the first is used/.test(n)));
    const lab = simulateFood(withYield(-30), STRONG, [{ kind: "public_works", personDays: 5e6 }]);
    const g = (r: FoodResult, id: string) => r.groups.find((x) => x.id === id)!;
    check("public works reach labour households, not urban ones", g(lab, "rural_labour").protected > 0 && g(lab, "urban_poor").protected === 0 && g(lab, "urban_other").protected === 0);
  }

  // ---- Supply cut and mobile shops ---------------------------------------------------------------
  console.log("Supply cut");
  const noShops = simulateFood(SUKHA, FLOOD), shops = simulateFood(SUKHA, FLOOD, [{ kind: "mobile_shops", count: 150 }]);
  check("a supply cut is never better than none", noShops.personMonthsCuttingMeals > base.personMonthsCuttingMeals && noShops.peopleCuttingMeals >= base.peopleCuttingMeals);
  check("supply cut with mobile shops is no worse than without, in every month", shops.peopleCuttingMeals <= noShops.peopleCuttingMeals && shops.months.every((m, i) => m.cuttingMeals <= noShops.months[i].cuttingMeals && m.cutOffShare <= noShops.months[i].cutOffShare) && shops.personMonthsProtected > 0);
  check("mobile shops never do better than having no cut", shops.months.every((m, i) => m.cuttingMeals >= base.months[i].cuttingMeals));
  const idle = simulateFood(SUKHA, STRONG, [{ kind: "mobile_shops", count: 50 }]);
  check("mobile shops with no supply cut do nothing, cost money, and say so", idle.peopleProtected === 0 && idle.totalCostInr > 0 && !idle.decisions[0].active && idle.notes.some((n) => /no supply cut/.test(n)));
  const prepo = simulateFood(SUKHA, FLOOD, [{ kind: "preposition_grain", tonnes: 20_000 }]), extra = simulateFood(SUKHA, FLOOD, [{ kind: "extra_ration", kgPerPersonMonth: 5, months: 2, startMonth: 9 }]);
  check("pre-positioned grain helps during the cut", prepo.months[8].cuttingMeals < noShops.months[8].cuttingMeals);
  check("pre-positioned grain, unlike an extra allocation, reaches cut-off households", prepo.ledger.lines[3].leftT === 0 && extra.ledger.lines[2].leftT > 0);

  // ---- Seed switch and lead time -----------------------------------------------------------------
  console.log("Seed switch");
  const early = simulateFood(SUKHA, STRONG, [{ kind: "seed_switch", shareOfRainfed: 0.4, weeksBeforeSowing: 8 }]);
  const late = simulateFood(SUKHA, STRONG, [{ kind: "seed_switch", shareOfRainfed: 0.4, weeksBeforeSowing: 2 }]);
  check("seed switch in time reduces the yield shock itself", early.shock.yieldChangePct.p50 > early.shock.yieldChangeNoDecisionsPct.p50 && close(early.shock.yieldChangePct.p50, -20 * (1 - 0.4 * 0.7 * FOOD_PARAMS.decisions.seedSwitch.lossAvoidedShare.value)) && early.peopleProtected > 0 && early.totalCostInr > 0);
  check("seed switch after its lead time does nothing, costs nothing, and says so", late.peopleProtected === 0 && late.totalCostInr === 0 && late.shock.yieldChangePct.p50 === -20 && JSON.stringify(late.months) === JSON.stringify(base.months) && !late.decisions[0].active && late.notes.some((n) => /Too late/.test(n)) && explain(late).some((s) => /Too late/.test(s)));
  check("seed switch does not turn a good year into a better one", simulateFood(SUKHA, { scenario: "lanina" }, [{ kind: "seed_switch", shareOfRainfed: 0.4, weeksBeforeSowing: 8 }]).shock.yieldChangePct.p50 === 3);
  const lateStart = simulateFood(SUKHA, STRONG, [{ kind: "public_works", personDays: 5e6, startMonth: 1 }]);
  check("a decision cannot start before its lead time", lateStart.decisions[0].firstMonth! >= 1 + Math.floor(DECISION_SPECS.public_works.leadWeeks / FOOD_PARAMS.calendar.weeksPerMonth.value));

  // ---- Choosing ----------------------------------------------------------------------------------
  console.log("Ranking and packages");
  const candidates = DECISION_KINDS.map((k) => decisionAt(k, 0.3, SUKHA));
  const ranked = rankDecisions(SUKHA, FLOOD, candidates);
  const costs = ranked.map((r) => r.costPerPersonProtectedInr);
  check("ranking: every candidate once, cheapest per person protected first, non-helpers last", ranked.length === candidates.length && costs.every((c, i) => i === 0 || (c == null ? true : costs[i - 1] != null && costs[i - 1]! <= c)) && costs[0] != null, ranked.map((r) => `${r.decision.kind}:${r.costPerPersonProtectedInr ?? "–"}`).join("  "));
  check("ranking: each row matches the decision simulated alone", ranked.every((r) => JSON.stringify(r.result) === JSON.stringify(simulateFood(SUKHA, FLOOD, [r.decision])) && r.costInr === r.result.totalCostInr));

  const affected = simulateFood(SUKHA, FLOOD).peopleCuttingMealsNoDecisions;
  let lastProtected = -1, budgetsOk = true, growsOk = true, resimOk = true, withinAffected = true, partsOk = true;
  const seenPk: string[] = [];
  for (const budget of [0, 1e6, 1e7, 5e7, 2e8, 1e9, 1e11]) {
    const pk = bestPackage(SUKHA, FLOOD, budget, candidates);
    const again = simulateFood(SUKHA, FLOOD, pk.decisions);
    if (pk.costInr > budget || pk.result.totalCostInr > budget || pk.unspentInr !== budget - pk.costInr) budgetsOk = false;
    if (pk.result.peopleProtected < lastProtected) growsOk = false;
    if (JSON.stringify(again) !== JSON.stringify(pk.result)) resimOk = false;
    if (pk.result.peopleProtected > affected || pk.result.peopleProtected < 0) withinAffected = false;
    if (pk.peopleProtectedCredited > pk.sumOfPartsPeopleProtected || pk.peopleProtectedCredited > pk.result.peopleProtected || pk.peopleProtectedCredited !== Math.min(pk.sumOfPartsPeopleProtected, pk.result.peopleProtected)
      || pk.overlapPeople !== Math.max(0, pk.sumOfPartsPeopleProtected - pk.result.peopleProtected) || pk.complementPeople !== pk.result.peopleProtected - pk.peopleProtectedCredited || pk.overlapPeople < 0 || pk.complementPeople < 0) partsOk = false;
    if (close(pk.steps.reduce((s, x) => s + x.marginalPeopleProtected, 0), pk.result.peopleProtected) === false) resimOk = false;
    lastProtected = pk.result.peopleProtected;
    seenPk.push(`${budget.toExponential(0)}→${pk.decisions.length} decisions, ${pk.result.peopleProtected} protected, credited ${pk.peopleProtectedCredited}, overlap ${pk.overlapPeople}, complement ${pk.complementPeople}`);
  }
  check("package cost never exceeds the budget", budgetsOk, seenPk.join(" | "));
  check("a bigger budget never protects fewer people", growsOk);
  check("package result is the re-simulated combination, and its steps add up to it", resimOk);
  check("package never protects more people than were affected", withinAffected);
  check("package is never credited more than the sum of its parts, nor more than its own re-simulation", partsOk);
  {
    // Two decisions that each protect everyone: together they must be credited once, not twice.
    const mild: FoodShock = STRONG;
    const a: FoodDecision = { kind: "cash_transfer", inrPerHousehold: 10_000, groups: [...GROUP_IDS] }, b: FoodDecision = { kind: "community_kitchens", mealsPerDay: 400_000, weeks: 52 };
    const ra = simulateFood(SUKHA, mild, [a]), rb = simulateFood(SUKHA, mild, [b]), rab = simulateFood(SUKHA, mild, [a, b]);
    check("overlapping decisions are counted once", ra.peopleCuttingMealsNoDecisions > 0 && ra.peopleProtected > 0 && rb.peopleProtected > 0 && rab.peopleProtected <= ra.peopleCuttingMealsNoDecisions && rab.peopleProtected < ra.peopleProtected + rb.peopleProtected && rab.peopleProtected >= Math.max(ra.peopleProtected, rb.peopleProtected) && rab.totalCostInr === ra.totalCostInr + rb.totalCostInr && bestPackage(SUKHA, mild, 1e12, [a, b]).peopleProtectedCredited <= ra.peopleCuttingMealsNoDecisions, `${ra.peopleProtected} + ${rb.peopleProtected} alone, ${rab.peopleProtected} together of ${ra.peopleCuttingMealsNoDecisions} affected`);
  }
  const zero = bestPackage(SUKHA, FLOOD, 0, candidates);
  check("zero budget: empty package, every candidate explained", zero.decisions.length === 0 && zero.costInr === 0 && zero.skipped.length === candidates.length && zero.skipped.every((s) => s.reason.length > 0));
  const two = bestPackage(SUKHA, FLOOD, 1e11, [decisionAt("cash_transfer", 0.2, SUKHA), decisionAt("cash_transfer", 0.6, SUKHA)]);
  check("package takes at most one option of a kind", two.decisions.length === 1 && two.skipped.length === 1);

  // ---- Null-heavy district -----------------------------------------------------------------------
  console.log("Missing data");
  let crashed = "";
  let nullRuns: FoodResult[] = [];
  try {
    for (const s of FOOD_SCENARIOS) nullRuns.push(simulateFood(KHALI, { scenario: s }), simulateFood(KHALI, { scenario: s, priceRisePct: 30, supplyCut: { share: 0.5, weeks: 6 }, heat: { extraLossPct: 10 } }, DECISION_KINDS.map((k) => decisionAt(k, 0.5, KHALI))));
    rankDecisions(KHALI, FLOOD, candidates);
    bestPackage(KHALI, FLOOD, 1e9, candidates);
    simulateFood({ ...KHALI, pop: 0, u5: 0, needT: 0 }, FLOOD, candidates);
    simulateFood({ ...KHALI, shock: undefined as any, rain: undefined as any, u5: null as any }, FLOOD, candidates);
    simulateFood(SUKHA, { scenario: "elnino", priceRisePct: NaN, supplyCut: { share: NaN, weeks: -3 } }, [{ kind: "cash_transfer", inrPerHousehold: NaN, groups: [] }, { kind: "extra_ration", kgPerPersonMonth: -5, months: Infinity }, { kind: "nonsense" } as any]);
  } catch (e: any) {
    crashed = String(e?.stack ?? e);
  }
  check("null-heavy districts and bad inputs do not crash", crashed === "", crashed);
  const kn = nullRuns[1];
  const said = (re: RegExp) => kn.notes.some((n) => re.test(n));
  check("null-heavy district reports what is missing", said(/No production figure/) && said(/No modelled yield change/) && said(/No ration offtake/) && said(/No measured rural share/) && said(/No measured small\/marginal/) && said(/No underweight rate/) && said(/Heat hit skipped/) && said(/no crop area figure/), kn.notes.length + " notes");
  check("with no modelled shock the yield shock is zero, and a set price rise still acts", nullRuns[0].peopleCuttingMeals === 0 && nullRuns[0].shock.yieldChangePct.p50 === 0 && kn.peopleCuttingMealsNoDecisions > 0);
  const empty = simulateFood({ ...KHALI, pop: 0, u5: 0, needT: 0 }, FLOOD, candidates);
  check("a district with no people gives zero people, not NaN", empty.peopleCuttingMeals === 0 && empty.peopleProtected === 0 && badNumbers(empty).length === 0);

  // ---- No NaN, no negative people ----------------------------------------------------------------
  console.log("Numbers");
  const bad: string[] = [];
  let runs = 0;
  for (const d of [SUKHA, HARA, KHALI, withYield(-60), withYield(-100), withYield(25)]) {
    for (const [, shock] of SHOCKS) {
      for (const f of [0, 0.3, 1, 50]) {
        const r = simulateFood(d, shock, DECISION_KINDS.map((k) => decisionAt(k, f, d)));
        runs++;
        bad.push(...badNumbers(r).slice(0, 3).map((b) => `${d.name}: ${b}`));
        if (r.peopleCuttingMeals > r.district.pop || r.childrenAtRisk > d.u5) bad.push(`${d.name}: more people than the district has`);
      }
    }
  }
  bad.push(...badNumbers(rankDecisions(SUKHA, FLOOD, candidates)).slice(0, 3), ...badNumbers(bestPackage(SUKHA, FLOOD, 1e9, candidates)).slice(0, 3));
  check(`no NaN, no infinity and no negative people or tonnes in ${runs} runs`, bad.length === 0, bad.slice(0, 6).join(" | "));
  check("people are whole numbers", [base, shops, kn].every((r) => [r.peopleCuttingMeals, r.peopleProtected, r.childrenAtRisk, ...r.months.map((m) => m.cuttingMeals), ...r.groups.map((g) => g.cuttingMeals)].every(Number.isInteger)));

  // ---- Explanations ------------------------------------------------------------------------------
  console.log("Explanations");
  const pkg = simulateFood(SUKHA, FLOOD, all);
  const text = [explain(base), explain(pkg), explain(calm), explain(kn)].map((x) => x.join(" "));
  check("explain() gives sentences that carry the result's own numbers", text[1].includes(pkg.peopleProtected.toLocaleString("en-IN")) && text[1].includes(pkg.totalCostInr.toLocaleString("en-IN")) && text[0].includes(base.peopleCuttingMeals.toLocaleString("en-IN")) && explain(base).length >= 4);
  const everything = text.join(" ") + [base, pkg, kn].map((r) => r.notes.join(" ") + r.balance.summary).join(" ") + JSON.stringify(DECISION_SPECS);
  check("wording: results are modelled; no 'forecast', no famine, no NaN or undefined", /[Mm]odelled/.test(text[0]) && !/forecast|famine|starv|NaN|undefined|Infinity/i.test(everything));
  check("results are labelled modelled and costs flagged as placeholders", base.basis === "modelled" && base.balance.basis === "modelled" && pkg.notes.some((n) => /placeholders/.test(n)) && /placeholder/.test(text[1]));

  // ---- Households buy less grain when its price rises ----
  {
    const g = (r: ReturnType<typeof simulateFood>, id: string) => r.groups.find((x) => x.id === id)!;
    check("no shock: nobody eats less grain", calm.grainNotEatenT === 0 && calm.groups.every((x) => x.grainEatenFallPct === 0));
    check("a price rise makes households eat less grain", base.grainNotEatenNoDecisionsT > 0);
    check("labour households cut grain more than larger farms", g(base, "rural_labour").grainEatenFallNoDecisionsPct > g(base, "large_farm").grainEatenFallNoDecisionsPct);
    check("a higher price means more grain forgone", nonDecreasing([0, 10, 20, 40, 80].map((p) => simulateFood(SUKHA, { ...STRONG, priceRisePct: p }).grainNotEatenT)));
    const fed = simulateFood(SUKHA, STRONG, [{ kind: "extra_ration", kgPerPersonMonth: 4, months: 12 }]);
    check("extra rations put grain back", fed.grainNotEatenT < fed.grainNotEatenNoDecisionsT && fed.grainNotEatenNoDecisionsT === base.grainNotEatenNoDecisionsT);
    const paid = simulateFood(SUKHA, STRONG, [{ kind: "cash_transfer", inrPerHousehold: 3000, groups: ["rural_labour"] }]);
    check("cash to labour households lowers only their shortfall", g(paid, "rural_labour").grainEatenFallPct < g(base, "rural_labour").grainEatenFallNoDecisionsPct && g(paid, "urban_poor").grainEatenFallPct === g(base, "urban_poor").grainEatenFallNoDecisionsPct);
    check("the grain forgone is a small part of need (under 25% for any group)", base.groups.every((x) => x.grainEatenFallNoDecisionsPct < 25));
    check("explain() reports the grain forgone", explain(base).some((t) => /tonnes less eaten/.test(t)));
    console.log(`  strong El Nino, Sukha: ${base.grainNotEatenNoDecisionsT} t forgone; by group ${base.groups.map((x) => `${x.id} ${x.grainEatenFallNoDecisionsPct}%`).join(", ")}`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main();
