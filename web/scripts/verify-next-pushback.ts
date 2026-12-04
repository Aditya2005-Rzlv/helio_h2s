// Checks the rule the assistant uses to argue with a change (lib/next/pushback.ts).
import { alternativesFor, dominates, isSwapReply, pushback, MAX_ALTERNATIVES } from "../lib/next/pushback";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) pass++;
  else {
    fail++;
    console.log(`FAIL ${name} ${detail}`);
  }
};

const mod = (id: string, capex: number, at: number): any => ({ id, label: id, geometry: { type: "Point", coordinates: [103 + at, 1.3] }, economics: { capexUsd: capex }, metadata: {} });
const cand = (id: string, kind: string, cost: number, at: number, inert = false): any => ({ id, kind, label: `A ${kind}`, where: "at the interchange", modifier: mod(id, cost, at), costUsd: cost, inert });
// Each change has a fixed effect; a plan's result is the sum.
const EFFECT: Record<string, [number, number]> = { lane: [20, 0.2], solar: [400, 0.2], trees: [15, 1.5], weak: [2, 0], charger: [30, 0.1], dear: [900, 2] };
let runs = 0;
const simulate = async (mods: any[]) => {
  runs++;
  return { endYear: 2036, summary: { cumulativeCO2AvoidedTonnes: mods.reduce((s, m) => s + (EFFECT[m.id]?.[0] ?? 0), 0), heatExposureReducedPct: mods.reduce((s, m) => s + (EFFECT[m.id]?.[1] ?? 0), 0) } };
};
const money = (usd: number) => `US$${Math.round(usd).toLocaleString("en-US")}`;

async function main() {
  check("dominates on carbon", dominates({ tonnes: 400, heatPts: 0.2 }, { tonnes: 20, heatPts: 0.2 }) === "carbon");
  check("dominates on heat", dominates({ tonnes: 20, heatPts: 1.5 }, { tonnes: 20, heatPts: 0.2 }) === "heat");
  check("worse on heat is not better", dominates({ tonnes: 400, heatPts: 0 }, { tonnes: 20, heatPts: 1 }) === null);
  check("under twice is not better", dominates({ tonnes: 35, heatPts: 0.2 }, { tonnes: 20, heatPts: 0.2 }) === null);
  check("a small gap is not better", dominates({ tonnes: 8, heatPts: 0 }, { tonnes: 1, heatPts: 0 }) === null);

  const lane = mod("lane", 100000, 0);
  const cands = [cand("solar", "solar", 90000, 1), cand("trees", "trees", 50000, 2), cand("dear", "mrt_station", 5e6, 3), cand("farm", "rooftop_farm", 10, 4, true), cand("lane2", "cycle_lane", 100000, 5), cand("charger", "ev_charger", 60000, 6)];
  const alts = alternativesFor(lane, "cycle_lane", [lane], cands);
  check("alternatives respect the budget and skip inert", alts.length === MAX_ALTERNATIVES && !alts.some((c) => c.id === "dear" || c.id === "farm"), alts.map((c) => c.id).join());
  check("other kinds come first", alts[0].kind !== "cycle_lane" && !alts.some((c) => c.id === "lane2"));
  check("a site already in the plan is not offered", !alternativesFor(lane, "cycle_lane", [lane, cands[0].modifier], cands).some((c) => c.id === "solar"));

  runs = 0;
  const p = await pushback({ plan: [lane], added: lane, candidates: cands, simulate, money }, "cycle_lane");
  check("offers the better option", p?.kind === "better_option" && p.better?.candidate.id === "solar" && p.better.on === "carbon", JSON.stringify(p?.better?.candidate.id));
  check("states both figures", !!p && p.text.includes("about 20 tonnes") && p.text.includes("about 400 tonnes") && p.text.includes("20 times as much") && p.text.includes("US$100,000") && p.text.includes("US$90,000"), p?.text);
  check("simulates the plan, the plan without it, and each alternative", runs === 2 + MAX_ALTERNATIVES, String(runs));

  const solar = mod("solar", 90000, 1);
  const q = await pushback({ plan: [solar], added: solar, candidates: cands, simulate, money }, "solar");
  check("a strong change is not argued with", q === null, q?.text);

  const weak = mod("weak", 1000, 9);
  const w = await pushback({ plan: [solar, weak], added: weak, candidates: cands, simulate, money }, "trees");
  check("a change that does nothing is called out", w?.kind === "does_nothing" && w.text.includes("almost no CO2"), w?.text);
  check("its effect is the difference, not the plan total", !!w && Math.abs(w.added.effect.tonnes - 2) < 1e-9);

  runs = 0;
  check("an inert change is never argued with", (await pushback({ plan: [weak], added: weak, candidates: cands, simulate, money, inert: true }, "rooftop_farm")) === null && runs === 0);

  for (const t of ["swap it", "Swap it.", "ok swap it", "yes, do that", "switch it please", "swap"]) check(`"${t}" accepts`, isSwapReply(t));
  for (const t of ["swap the trees for solar", "add a bus stop", "do that again next to the station", "undo"]) check(`"${t}" is not an acceptance`, !isSwapReply(t));

  console.log(`${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}
main();
