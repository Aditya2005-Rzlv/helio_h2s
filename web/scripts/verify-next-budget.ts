// verify-next-budget.ts: checks for the budget game (rules, store, cookie, routes, and the comparison).
//
// Run: npx tsx scripts/verify-next-budget.ts
// No server and no browser: the store writes to a temporary folder, the route handlers are called
// directly, and the comparison runs on a stub simulator whose metric is linear and additive, so the
// right answer is known by hand.

import { promises as fs } from "fs";
import os from "os";
import path from "path";
import type { Candidate, SimResult, Simulate } from "../lib/next/autopilot";
import type { Shock, WorldModifier } from "../lib/compass/world/types";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}
async function throws(fn: () => Promise<unknown> | unknown, status?: number): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (e: any) {
    return status == null || e?.status === status;
  }
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

const opt = (id: string, unitCostUsd: number) => ({ id, label: `Option ${id}`, kindLabel: "Tree planting", plainLine: "Rows of shade trees.", unitCostUsd });
const OPTIONS = [opt("A", 300_000), opt("B", 300_000), opt("C", 500_000), opt("D", 100_000)];
const BUDGET = 600_000;

async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "helios-budget-"));
  process.env.BUDGET_DATA_DIR = tmp;
  delete process.env.CONSULT_SECRET;

  const rules = await import("../lib/next/budget/rules");
  const store = await import("../lib/next/budget/store");
  const http = await import("../lib/next/budget/http");
  const consultHttp = await import("../lib/next/consult/http");
  const cmp = await import("../lib/next/budget/compare");

  // ---- Options and budget ----
  console.log("\nOptions and budget");
  check("six options are accepted", rules.cleanOptions(["a", "b", "c", "d", "e", "f"].map((id) => opt(id, 1000))).length === 6);
  check("seven options are refused", await throws(() => rules.cleanOptions(["a", "b", "c", "d", "e", "f", "g"].map((id) => opt(id, 1000))), 400));
  check("an empty list is refused", (await throws(() => rules.cleanOptions([]), 400)) && (await throws(() => rules.cleanOptions(null), 400)));
  check("a repeated id is refused", await throws(() => rules.cleanOptions([opt("a", 1), opt("a", 2)]), 400));
  check("a cost of zero or less is refused", (await throws(() => rules.cleanOptions([opt("a", 0)]), 400)) && (await throws(() => rules.cleanOptions([opt("a", -5)]), 400)) && (await throws(() => rules.cleanOptions([{ ...opt("a", 1), unitCostUsd: "lots" }]), 400)));
  const dirty = rules.cleanOptions([{ id: "x", label: "<b>Trees</b>\u0007 on Elm", kindLabel: "Tree planting", plainLine: "Shade.", unitCostUsd: 1234.6, ownerKey: "leak" }])[0] as any;
  check("option text is cleaned and extra fields dropped", dirty.label === "bTrees/b on Elm" && dirty.unitCostUsd === 1235 && !("ownerKey" in dirty), JSON.stringify(dirty));
  check("the budget must be a number above zero", rules.cleanBudget(600000) === 600000 && rules.cleanBudget("2500.4") === 2500 && (await throws(() => rules.cleanBudget(0), 400)) && (await throws(() => rules.cleanBudget(-1), 400)) && (await throws(() => rules.cleanBudget("a lot"), 400)) && (await throws(() => rules.cleanBudget(Infinity), 400)));

  // ---- Allocation ----
  console.log("\nAllocation (code)");
  const clean = (a: unknown) => rules.cleanAllocation(a, OPTIONS, BUDGET);
  check("a split within the budget is accepted", JSON.stringify(clean({ A: 300_000, D: 100_000 })) === JSON.stringify({ A: 300_000, B: 0, C: 0, D: 100_000 }));
  check("an option left out counts as zero", clean({}).A === 0 && rules.spentOf(clean({})) === 0);
  check("a split that uses the whole budget is accepted", rules.spentOf(clean({ A: 300_000, B: 300_000 })) === BUDGET);
  check("one dollar over the budget is refused", await throws(() => clean({ A: 300_000, B: 300_000, D: 1 }), 400));
  check("a negative amount is refused", await throws(() => clean({ A: -1 }), 400));
  check("an amount that is not a number is refused", (await throws(() => clean({ A: "plenty" }), 400)) && (await throws(() => clean({ A: NaN }), 400)) && (await throws(() => clean({ A: Infinity }), 400)) && (await throws(() => clean({ A: {} }), 400)));
  check("an option that is not in the game is refused", await throws(() => clean({ Z: 10 }), 404));
  check("more than an option costs is refused", await throws(() => clean({ D: 100_001 }), 400));
  check("something that is not a split is refused", (await throws(() => clean(null), 400)) && (await throws(() => clean([1, 2]), 400)) && (await throws(() => clean("all of it"), 400)));
  check("amounts are whole dollars", clean({ A: 1000.4, B: "2000" }).A === 1000 && clean({ A: 1000.4, B: "2000" }).B === 2000);

  // ---- Sliders ----
  console.log("\nLeft to spend never goes below zero");
  const step = rules.sliderStep(BUDGET);
  check("the slider step is a round figure", step === 10_000 && rules.sliderStep(40) === 1 && rules.sliderStep(1_000_000) === 20_000, `${step}`);
  check("a slider cannot take more than is left", rules.settleAmount(300_000, 300_000, 120_000, step) === 120_000);
  check("a slider cannot pass the option's cost", rules.settleAmount(900_000, 500_000, 600_000, step) === 500_000);
  check("a slider snaps to the step", rules.settleAmount(123_456, 300_000, 600_000, step) === 120_000);
  check("the top of the slider is reachable off the step", rules.settleAmount(312_345, 312_345, 600_000, step) === 312_345);
  check("a slider cannot go below zero", rules.settleAmount(-50, 300_000, 600_000, step) === 0 && rules.settleAmount(NaN, 300_000, 600_000, step) === 0);
  // Drag every slider to its top in turn, many times over: what is left is never negative and the result always passes the server check.
  let draft: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
  let neverNegative = true, alwaysValid = true, seed = 7;
  for (let i = 0; i < 400; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const o = OPTIONS[seed % OPTIONS.length];
    const raw = ((seed >>> 8) % 700_000) - 50_000;
    const leftForThis = BUDGET - (rules.spentOf(draft) - draft[o.id]);
    draft = { ...draft, [o.id]: rules.settleAmount(raw, rules.optionCap(o, BUDGET), leftForThis, step) };
    if (BUDGET - rules.spentOf(draft) < 0) neverNegative = false;
    try {
      clean(draft);
    } catch {
      alwaysValid = false;
    }
  }
  check("400 slider moves: left to spend is never negative", neverNegative);
  check("400 slider moves: every state is a split the server accepts", alwaysValid);

  // ---- One split per player ----
  console.log("\nOne split per player");
  let subs = rules.applySubmission([], { voterId: "p1", allocation: clean({ A: 300_000 }) }, { at: "2026-11-26T10:00:00.000Z" });
  subs = rules.applySubmission(subs, { voterId: "p2", allocation: clean({ B: 100_000 }) }, { at: "2026-11-26T10:01:00.000Z" });
  subs = rules.applySubmission(subs, { voterId: "p1", allocation: clean({ C: 500_000 }) }, { at: "2026-11-26T10:02:00.000Z" });
  check("a later split replaces the earlier one", subs.length === 2 && subs.find((s) => s.voterId === "p1")!.allocation.C === 500_000 && subs.find((s) => s.voterId === "p1")!.allocation.A === 0);
  check("a player with no id is refused", await throws(() => rules.applySubmission(subs, { voterId: "", allocation: clean({}) }), 400));
  check("a full game takes no new player but still takes a change", (await throws(() => rules.applySubmission(subs, { voterId: "p3", allocation: clean({}) }, { maxPlayers: 2 }), 429)) && rules.applySubmission(subs, { voterId: "p2", allocation: clean({}) }, { maxPlayers: 2 }).length === 2);

  // ---- Summary ----
  console.log("\nMeans and medians");
  const sub = (voterId: string, a: Record<string, number>) => ({ voterId, allocation: clean(a), at: "2026-11-26T10:00:00.000Z" });
  const three = [sub("p1", { A: 300_000, D: 100_000 }), sub("p2", { A: 150_000, C: 400_000 }), sub("p3", { D: 80_000 })];
  const s3 = rules.summarise(OPTIONS, three, BUDGET);
  const row = (s: typeof s3, id: string) => s.options.find((o) => o.optionId === id)!;
  check("players are counted", s3.players === 3);
  check("mean counts players who gave nothing", near(row(s3, "A").meanUsd, 150_000) && near(row(s3, "C").meanUsd, 400_000 / 3) && near(row(s3, "D").meanUsd, 60_000) && row(s3, "B").meanUsd === 0);
  check("median of an odd number of players is the middle one", row(s3, "A").medianUsd === 150_000 && row(s3, "C").medianUsd === 0 && row(s3, "D").medianUsd === 80_000);
  check("share of players funding each option", near(row(s3, "A").fundedShare, 2 / 3) && near(row(s3, "B").fundedShare, 0) && near(row(s3, "C").fundedShare, 1 / 3) && near(row(s3, "D").fundedShare, 2 / 3));
  check("average left unspent", near(s3.meanUnspentUsd, (200_000 + 50_000 + 520_000) / 3));
  const s4 = rules.summarise(OPTIONS, [...three, sub("p4", { A: 200_000, D: 100_000 })], BUDGET);
  check("median of an even number is halfway between the middle two", row(s4, "A").medianUsd === 175_000 && row(s4, "D").medianUsd === 90_000 && near(row(s4, "A").meanUsd, 162_500));
  const s0 = rules.summarise(OPTIONS, [], BUDGET);
  check("an empty room is all zeros", s0.players === 0 && s0.options.every((o) => o.meanUsd === 0 && o.medianUsd === 0 && o.fundedShare === 0) && s0.meanUnspentUsd === 0);
  check("median helper", rules.median([]) === 0 && rules.median([5]) === 5 && rules.median([9, 1, 5]) === 5 && rules.median([4, 1, 3, 2]) === 2.5);

  // ---- Inclusion rule ----
  console.log("\nThe room's plan (inclusion rule)");
  const plan = (means: Record<string, number>, budget = BUDGET) => rules.roomPlan(OPTIONS, means, budget);
  const why = (p: ReturnType<typeof plan>, id: string) => p.rows.find((r) => r.optionId === id)!.why;
  const exact = plan({ A: 150_000, B: 149_999 });
  check("an average of exactly half the cost is included", why(exact, "A") === "included");
  check("one dollar under half is left out", why(exact, "B") === "under_half" && exact.included.join() === "A" && exact.spendUsd === 300_000);
  const ordered = plan({ A: 200_000, B: 40_000, C: 100_000, D: 60_000 });
  check("options are taken from the largest average down", ordered.rows.map((r) => r.optionId).join() === "A,C,D,B" && ordered.included.join() === "A,D" && ordered.spendUsd === 400_000);
  const tight = plan({ A: 200_000, B: 160_000, C: 300_000, D: 60_000 });
  check("an option whose full cost no longer fits is left out, and a cheaper one after it can still fit", tight.included.join() === "C,D" && why(tight, "A") === "over_budget" && why(tight, "B") === "over_budget" && tight.spendUsd === 600_000, JSON.stringify(tight.rows.map((r) => [r.optionId, r.why])));
  check("the plan never costs more than the budget", [exact, ordered, tight, plan({ A: 300_000, B: 300_000, C: 500_000, D: 100_000 }, 450_000)].every((p, i) => p.spendUsd <= (i === 3 ? 450_000 : BUDGET)));
  check("a tie keeps the option list's order", plan({ A: 150_000, B: 150_000 }).rows.slice(0, 2).map((r) => r.optionId).join() === "A,B");
  check("an empty room funds nothing", plan({}).included.length === 0 && plan({}).spendUsd === 0);
  check("the rule is written out for the screen", /at least half of its cost/.test(rules.INCLUSION_RULE) && /largest average/.test(rules.INCLUSION_RULE) && !rules.INCLUSION_RULE.includes("—"));

  // ---- Store ----
  console.log("\nStore");
  const made = await store.createGame({ areaId: "jurong_east", areaName: "Jurong East\u0000", budgetUsd: BUDGET, options: OPTIONS });
  check("starting a game returns an id and an owner key", store.isGameId(made.id) && made.ownerKey.length >= 30);
  check("a game with too many options or no budget is refused", (await throws(() => store.createGame({ areaId: "x", areaName: "x", budgetUsd: BUDGET, options: [...OPTIONS, opt("E", 1), opt("F", 1), opt("G", 1)] }), 400)) && (await throws(() => store.createGame({ areaId: "x", areaName: "x", budgetUsd: 0, options: OPTIONS }), 400)));
  await store.submit(made.id, "p1", { A: 300_000, D: 100_000 });
  await store.submit(made.id, "p2", { A: 150_000, C: 400_000 });
  await store.submit(made.id, "p3", { D: 80_000 });
  let sum = await store.summary(made.id);
  check("three players, three splits", sum.players === 3 && near(row(sum, "A").meanUsd, 150_000) && row(sum, "D").medianUsd === 80_000);
  await store.submit(made.id, "p3", { B: 300_000, D: 100_000 });
  sum = await store.summary(made.id);
  check("sending again replaces the split and adds no player", sum.players === 3 && near(row(sum, "B").meanUsd, 100_000) && near(row(sum, "D").meanUsd, 200_000 / 3));
  check("a split over the budget is refused and changes nothing", (await throws(() => store.submit(made.id, "p1", { A: 300_000, B: 300_000, C: 500_000 }), 400)) && near(row(await store.summary(made.id), "A").meanUsd, 150_000));
  check("a negative split is refused", await throws(() => store.submit(made.id, "p9", { A: -10 }), 400));
  check("the refused player was not added", (await store.summary(made.id)).players === 3);
  const together = await Promise.all(["q1", "q2", "q3", "q4", "q5", "q6"].map((v) => store.submit(made.id, v, { D: 50_000 })));
  check("splits arriving together are all kept", together.length === 6 && (await store.summary(made.id)).players === 9);
  const pub = await store.view(made.id, "p1");
  const pubText = JSON.stringify(pub);
  check("the public view has no owner key and no player ids", !pubText.includes(made.ownerKey) && !pubText.includes('"voterId"') && !/"p1"|"q3"/.test(pubText) && pub.areaName === "Jurong East");
  check("a phone gets its own split back", pub.mine?.A === 300_000 && pub.mine?.D === 100_000 && (await store.view(made.id, "nobody")).mine === null && (await store.view(made.id)).mine === null);
  check("a game that does not exist is not found", (await throws(() => store.view("a".repeat(24)), 404)) && (await throws(() => store.submit("not-an-id", "p1", {}), 404)));
  const later = Date.now() + rules.BUDGET_TTL_MS + 1000;
  check("a game ends after 14 days", (await throws(() => store.view(made.id, null, { now: later }), 410)) && (await throws(() => store.submit(made.id, "p1", {}, { now: later }), 410)));
  const small = await store.createGame({ areaId: "x", areaName: "X", budgetUsd: 1000, options: [opt("A", 800)] });
  await store.submit(small.id, "p1", { A: 100 }, { maxPlayers: 1 });
  check("a full game takes no new player", (await throws(() => store.submit(small.id, "p2", { A: 100 }, { maxPlayers: 1 }), 429)) && (await store.submit(small.id, "p1", { A: 200 }, { maxPlayers: 1 })).submissions.length === 1);

  // ---- Routes and cookie ----
  console.log("\nRoutes and the player cookie");
  const createRoute = await import("../app/api/next/budget/route");
  const gameRoute = await import("../app/api/next/budget/[id]/route");
  const json = (url: string, body: unknown, cookie?: string) => new Request(url, { method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  const created = await createRoute.POST(json("http://localhost/api/next/budget", { areaId: "tampines", areaName: "Tampines", budgetUsd: BUDGET, options: OPTIONS }));
  const game = await created.json();
  check("POST starts a game", created.status === 200 && store.isGameId(game.id) && typeof game.ownerKey === "string");
  const url = `http://localhost/api/next/budget/${game.id}`;
  const ctx = { params: { id: game.id } };
  const first = await gameRoute.POST(json(url, { action: "submit", allocation: { A: 300_000 } }), ctx);
  const setCookie = first.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0];
  const firstBody = await first.json();
  check("the first split sets a signed, httpOnly cookie for the budget routes", first.status === 200 && cookie.startsWith(`${http.PLAYER_COOKIE}=`) && /HttpOnly/i.test(setCookie) && setCookie.includes(`Path=${http.PLAYER_COOKIE_PATH}`) && consultHttp.readVoter(cookie.slice(http.PLAYER_COOKIE.length + 1)) !== null);
  check("the answer carries the room's split and this phone's own", firstBody.game.summary.players === 1 && firstBody.game.mine.A === 300_000 && !JSON.stringify(firstBody).includes(game.ownerKey));
  const second = await gameRoute.POST(json(url, { action: "submit", allocation: { C: 500_000 } }, cookie), ctx);
  const secondBody = await second.json();
  check("the same phone sending again replaces its split", second.status === 200 && secondBody.game.summary.players === 1 && secondBody.game.mine.C === 500_000 && secondBody.game.mine.A === 0 && !second.headers.get("set-cookie"));
  const forged = await gameRoute.POST(json(url, { action: "submit", allocation: { D: 100_000 } }, `${http.PLAYER_COOKIE}=${"a".repeat(32)}.${"b".repeat(64)}`), ctx);
  check("a cookie this server did not sign is ignored: that phone is a new player", forged.status === 200 && (await forged.json()).game.summary.players === 2 && !!forged.headers.get("set-cookie"));
  const got = await (await gameRoute.GET(new Request(url, { headers: { cookie } }), ctx)).json();
  check("GET returns the budget, the options, the split so far and this phone's own split", got.game.budgetUsd === BUDGET && got.game.options.length === 4 && got.game.summary.players === 2 && got.game.mine.C === 500_000 && got.game.options[0].plainLine.length > 0);
  const over = await gameRoute.POST(json(url, { action: "submit", allocation: { A: 300_000, B: 300_000, C: 500_000 } }, cookie), ctx);
  check("the route refuses a split over the budget", over.status === 400 && (await (await gameRoute.GET(new Request(url, { headers: { cookie } }), ctx)).json()).game.mine.C === 500_000);
  check("unknown actions and unknown games are refused", (await gameRoute.POST(json(url, { action: "close" }), ctx)).status === 400 && (await gameRoute.GET(new Request("http://localhost/api/next/budget/nope"), { params: { id: "nope" } })).status === 404);

  // ---- Comparison ----
  console.log("\nComparison (stub simulator)");
  // Two years. With no plan the heat index is 100 a year. Each option takes a fixed number of heat
  // points off every year and avoids a fixed number of tonnes of CO2 in total.
  const SPECS: Record<string, { heat: number; co2: number; cost: number }> = { A: { heat: 6, co2: 10, cost: 300_000 }, B: { heat: 5, co2: 40, cost: 300_000 }, C: { heat: 10, co2: 5, cost: 500_000 }, D: { heat: 1, co2: 30, cost: 100_000 } };
  const candidates: Candidate[] = Object.entries(SPECS).map(([id, s]) => ({
    id,
    kind: "trees",
    label: `Option ${id}`,
    where: "in the stub",
    costUsd: s.cost,
    inert: false,
    modifier: { id, label: `Option ${id}`, geometry: { type: "Point", coordinates: [103.74, 1.33] }, effects: {}, economics: { capexUsd: s.cost, annualOpexUsd: 0, lifetimeYears: 15 }, metadata: { createdBy: "optimizer", confidence: "calibrated proxy", builtYear: 2027 } },
  }));
  const calls: string[] = [];
  const simulate: Simulate = async (mods: WorldModifier[], shocks: Shock[]): Promise<SimResult> => {
    calls.push(`${mods.map((m) => m.id).join("+")}|${shocks.length}`);
    const heat = mods.reduce((t, m) => t + (SPECS[m.id]?.heat ?? 0), 0);
    const co2 = mods.reduce((t, m) => t + (SPECS[m.id]?.co2 ?? 0), 0);
    const year = (h: number) => ({ heatExposureIndex: h, transportCO2Tonnes: 500 });
    return { summary: { cumulativeCO2AvoidedTonnes: co2 }, timeline: [year(100 - heat), year(100 - heat)], baselineTimeline: [year(100), year(100)] };
  };
  const means = { A: 200_000, B: 40_000, C: 100_000, D: 60_000 };
  const one = await cmp.comparePlans({ budgetUsd: BUDGET, candidates, means, simulate, shocks: [] });
  const callsOne = [...calls];
  check("the room's plan is A and D: 7% heat cut, 40 t CO2, US$400k", one.room.ids.join() === "A,D" && near(one.room.heatCutPct, 7) && near(one.room.heatCut, 7) && one.room.co2AvoidedTonnes === 40 && one.room.spendUsd === 400_000, JSON.stringify(one.room));
  check("the search, same budget and options, picks A then B: 11% heat cut, 50 t CO2, US$600k", one.search.ids.join() === "A,B" && near(one.search.heatCutPct, 11) && one.search.co2AvoidedTonnes === 50 && one.search.spendUsd === 600_000 && one.searchStop === "budget", JSON.stringify(one.search));
  check("the search never spends more than the budget", one.search.spendUsd <= BUDGET && one.room.spendUsd <= BUDGET);
  check("the verdict is written from the numbers", one.verdict === "The room's plan cuts less heat exposure than the search's plan (7% against 11%) and spends US$200k less.", one.verdict);
  check("both plans were simulated with the same simulator", callsOne[0] === "A+D|0" && callsOne[callsOne.length - 1] === "A+B|0" && one.simulations === callsOne.length);
  calls.length = 0;
  const two = await cmp.comparePlans({ budgetUsd: BUDGET, candidates, means, simulate, shocks: [] });
  check("the same split gives the same comparison, simulation for simulation", JSON.stringify(two) === JSON.stringify(one) && calls.join(";") === callsOne.join(";"));
  const fromGame = await cmp.comparePlans({ budgetUsd: BUDGET, candidates, means: rules.meansOf(s3), simulate });
  check("the comparison reads averages straight from a game's summary", fromGame.room.ids.join() === "A,D" && near(fromGame.room.heatCutPct, 7), JSON.stringify(fromGame.roomPlan.rows.map((r) => [r.optionId, r.why])));
  const same = await cmp.comparePlans({ budgetUsd: BUDGET, candidates, means: { A: 300_000, B: 300_000 }, simulate });
  check("when the room and the search agree, the verdict says so", same.room.ids.join() === "A,B" && same.verdict === "The room and the search chose the same options: heat exposure down 11% for US$600k.", same.verdict);
  const none = await cmp.comparePlans({ budgetUsd: BUDGET, candidates, means: {}, simulate });
  check("an empty room is compared honestly", none.room.ids.length === 0 && none.room.spendUsd === 0 && none.room.heatCutPct === 0 && /does not fund any option/.test(none.verdict), none.verdict);
  const better = await cmp.comparePlans({ budgetUsd: BUDGET, candidates, means: { C: 500_000, D: 100_000 }, simulate });
  check("a room that matches the search on heat for the same money is told so", better.room.ids.join() === "C,D" && near(better.room.heatCutPct, 11) && /same amount \(11%\) for the same money, with different options/.test(better.verdict), better.verdict);
  const shocked = await cmp.comparePlans({ budgetUsd: BUDGET, candidates, means, simulate, shocks: [{ type: "heatwave", startYear: 2028, durationYears: 1, severity: 0.5 }] });
  check("shocks are passed to every simulation", calls.slice(-shocked.simulations).every((c) => c.endsWith("|1")));
  check("no verdict uses an em dash", [one, same, none, better].every((c) => !c.verdict.includes("—")));
  check("the search goal is the largest heat cut the budget can buy", cmp.searchGoal(BUDGET).metric === "heat" && cmp.searchGoal(BUDGET).direction === "decrease" && cmp.searchGoal(BUDGET).budgetUsd === BUDGET);

  await fs.rm(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
