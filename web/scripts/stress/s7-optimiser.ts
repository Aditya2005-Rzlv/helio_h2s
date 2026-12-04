// Item 7 — optimiser stability: does the recommended package change under ±20% parameter
// perturbation, under Monte Carlo draws, with the budget, and with the objective's heat weight?
// Run: npx tsx scripts/stress/s7-optimiser.ts [area=clementi] [jointDraws=100] [mcDraws=300] [seed=42]
import { promises as fs } from "fs";
import path from "path";
import { loadBaselineWorld, withParams, resetParams, ALL_PARAM_NAMES, mulberry32, simulateTimeline, mdTable, writeOut, r, quantile, START, END, type WorldState } from "./lib";
import { suggestModifiers, type Suggestion, type OptimizeResult } from "@/lib/compass/optimizer/suggestModifiers";
import { monteCarloFull, perturb } from "@/lib/compass/act/monteCarloFull";
import { substitutionRisk } from "@/lib/compass/lifecycle/substitution";
import { DISTRICT_BUDGET_USD } from "@/lib/compass/finance/intervention";
import { loadFeasibilityGeo } from "@/lib/compass/feasibility/geoData";

const AREA = process.argv[2] ?? "clementi";
const NJ = Number(process.argv[3] ?? 100);
const NMC = Number(process.argv[4] ?? 300);
const SEED = Number(process.argv[5] ?? 42);
const key = (ids: string[]) => [...ids].sort().join(" | ");
const jac = (a: string[], b: string[]) => { const A = new Set(a); const inter = b.filter((x) => A.has(x)).length; const uni = new Set([...a, ...b]).size; return uni ? inter / uni : 1; };
const fam = (id: string) => id.split("_")[1] ?? id;

/** Copy of the engine's private greedyPickIds (suggestModifiers.ts) — checked below to reproduce the engine's own pick. */
function greedy(scored: { id: string; co2: number; heat: number; capex: number; ok: boolean }[], budget: number, heatW: number): string[] {
  const ranked = scored.filter((s) => s.co2 > 0 && s.ok).map((s) => ({ s, d: (s.co2 + heatW * s.heat) / (s.capex / 1e6) })).sort((a, b) => b.d - a.d);
  const ids: string[] = []; const fc = new Map<string, number>(); let spent = 0;
  for (const { s } of ranked) {
    if (ids.length >= 6) break;
    if (spent + s.capex > budget) continue;
    if ((fc.get(fam(s.id)) ?? 0) >= 2) continue;
    ids.push(s.id); fc.set(fam(s.id), (fc.get(fam(s.id)) ?? 0) + 1); spent += s.capex;
  }
  return ids;
}

(async () => {
  const world = await loadBaselineWorld(AREA, 2026);
  const geo = await loadFeasibilityGeo();
  let evSites: any[] = [];
  if (AREA === "jurong_east") evSites = JSON.parse(await fs.readFile(path.join(process.cwd(), "data", "ev_candidate_sites.json"), "utf-8")).sites ?? [];
  const opt = (w: WorldState, budget = DISTRICT_BUDGET_USD): OptimizeResult => suggestModifiers(w, { budgetUsd: budget, startYear: START, endYear: END, pathway: "target_achieved", shocks: [], evSites, existingModifierIds: [], geo });
  const base = opt(world);
  const baseIds = base.package?.ids ?? [];
  const label = new Map(base.suggestions.map((s) => [s.modifier.id, s.modifier.label]));
  const sc = (sug: Suggestion[]) => sug.map((s) => ({ id: s.modifier.id, co2: s.aloneAvoidedT, heat: s.aloneHeatReducedPct, capex: s.modifier.economics.capexUsd, ok: !s.regrettable && s.feasibility.feasible }));
  const mine = greedy(sc(base.suggestions), DISTRICT_BUDGET_USD, 15);
  const reproduces = key(mine) === key(baseIds);

  const candRows = [...base.suggestions].sort((a, b) => b.utilityPerMillionUsd - a.utilityPerMillionUsd).map((s) => [s.modifier.label, s.modifier.economics.capexUsd, s.aloneAvoidedT, s.aloneHeatReducedPct, s.utilityPerMillionUsd, s.selected ? "PICKED" : s.regrettable ? "regrettable" : !s.feasibility.feasible ? "blocked" : ""]);

  // ---- A. parameter perturbation, one at a time ----
  const oatRows: any[] = []; let oatChanged = 0, oatRuns = 0; const oatJ: number[] = [];
  for (const name of ALL_PARAM_NAMES) {
    const out = [0.8, 1.2].map((f) => { const o = opt(withParams(world, { [name]: f })); resetParams(); return o.package?.ids ?? []; });
    const ch = out.map((ids) => key(ids) !== key(baseIds));
    oatRuns += 2; oatChanged += ch.filter(Boolean).length; out.forEach((ids) => oatJ.push(jac(baseIds, ids)));
    if (ch.some(Boolean)) oatRows.push([name, ch[0] ? `changes (overlap ${r(jac(baseIds, out[0]), 2)})` : "same", ch[1] ? `changes (overlap ${r(jac(baseIds, out[1]), 2)})` : "same"]);
  }
  // ---- B. joint random ±20% ----
  const rnd = mulberry32(SEED);
  let jSame = 0, jTopSame = 0; const jJ: number[] = []; const pickCount = new Map<string, number>(); const pkgCount = new Map<string, number>(); const co2s: number[] = [];
  for (let d = 0; d < NJ; d++) {
    const f: Record<string, number> = {};
    for (const name of ALL_PARAM_NAMES) f[name] = 0.8 + 0.4 * rnd();
    const o = opt(withParams(world, f)); resetParams();
    const ids = o.package?.ids ?? [];
    if (key(ids) === key(baseIds)) jSame++;
    if (ids[0] === baseIds[0]) jTopSame++;
    jJ.push(jac(baseIds, ids));
    for (const id of ids) pickCount.set(id, (pickCount.get(id) ?? 0) + 1);
    pkgCount.set(key(ids), (pkgCount.get(key(ids)) ?? 0) + 1);
    co2s.push(o.package?.cumulativeCO2AvoidedTonnes ?? 0);
  }
  const pickRows = [...new Set([...baseIds, ...pickCount.keys()])].map((id) => [label.get(id) ?? id, baseIds.includes(id) ? "yes" : "no", `${r(((pickCount.get(id) ?? 0) / NJ) * 100, 0)}%`]).sort((a, b) => parseFloat(b[2] as string) - parseFloat(a[2] as string));

  // ---- C. budget and heat-weight ----
  const budRows = [0.5, 0.8, 0.9, 1, 1.1, 1.2, 1.5, 2].map((k) => { const ids = opt(world, DISTRICT_BUDGET_USD * k).package?.ids ?? []; return [`${k}× (US$${Math.round(DISTRICT_BUDGET_USD * k).toLocaleString("en-US")})`, ids.length, key(ids) === key(baseIds) ? "same" : "different", r(jac(baseIds, ids), 2)]; });
  const hwRows = [0, 5, 10, 12, 15, 18, 20, 30, 50, 100].map((w) => { const ids = greedy(sc(base.suggestions), DISTRICT_BUDGET_USD, w); return [w, ids.length, key(ids) === key(baseIds) ? "same" : "different", r(jac(baseIds, ids), 2)]; });

  // ---- D. Monte Carlo: (1) is the published band repeatable? (2) would the pick change draw to draw? ----
  const realRandom = Math.random;
  const pkgMods = base.suggestions.filter((s) => baseIds.includes(s.modifier.id)).map((s) => s.modifier);
  const mcRows: any[] = []; const p50s: number[] = [], p10s: number[] = [], p90s: number[] = [], pp: number[] = [];
  for (let s = 0; s < 20; s++) {
    Math.random = mulberry32(1000 + s);
    const m = monteCarloFull(world, pkgMods, START, END, "target_achieved", [], 300);
    p10s.push(m.co2Tonnes.p10); p50s.push(m.co2Tonnes.p50); p90s.push(m.co2Tonnes.p90); pp.push(m.probPositiveCarbon);
  }
  Math.random = realRandom;
  const rng = (a: number[]) => `${Math.min(...a)} … ${Math.max(...a)}`;
  mcRows.push(["P10 net CO2 t", rng(p10s)], ["P50 net CO2 t", rng(p50s)], ["P90 net CO2 t", rng(p90s)], ["probability net-positive %", rng(pp)], ["deterministic package (operational) CO2 t", base.package?.cumulativeCO2AvoidedTonnes ?? 0]);
  // decision flips under the Monte Carlo's own uncertainty model (behavioural sd 0.15, capex sd 0.2)
  const r2 = mulberry32(SEED + 7);
  const randn = () => { let u = 0, v = 0; while (u === 0) u = r2(); while (v === 0) v = r2(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
  const flips = { shared: 0, indep: 0 }; const jS: number[] = [], jI: number[] = [];
  for (let d = 0; d < NMC; d++) {
    const kb = clamp(1 + randn() * 0.15, 0.4, 1.8), kc = clamp(1 + randn() * 0.2, 0.5, 1.8);
    for (const mode of ["shared", "indep"] as const) {
      const scored = base.suggestions.map((s) => {
        const b = mode === "shared" ? kb : clamp(1 + randn() * 0.15, 0.4, 1.8), c = mode === "shared" ? kc : clamp(1 + randn() * 0.2, 0.5, 1.8);
        const m = perturb(s.modifier, b, c);
        const res = simulateTimeline(world, [m], START, END, "target_achieved", []);
        return { id: m.id, co2: res.summary.cumulativeCO2AvoidedTonnes, heat: res.summary.heatExposureReducedPct, capex: m.economics.capexUsd, ok: !substitutionRisk(res.summary).regrettable && s.feasibility.feasible };
      });
      const ids = greedy(scored, DISTRICT_BUDGET_USD, 15);
      if (key(ids) !== key(baseIds)) flips[mode]++;
      (mode === "shared" ? jS : jI).push(jac(baseIds, ids));
    }
  }
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const distinct = [...pkgCount.entries()].sort((a, b) => b[1] - a[1]);
  const text = `### Optimiser stability (item 7) — \`${AREA}\` (${world.edges.length} corridors, budget US$${DISTRICT_BUDGET_USD.toLocaleString("en-US")})\n\nReproduce: \`npx tsx scripts/stress/s7-optimiser.ts ${AREA} ${NJ} ${NMC} ${SEED}\`\n\nTest copy of the greedy picker reproduces the engine's own pick: **${reproduces ? "yes" : "NO"}**.\n\n#### Candidates and the shipped recommendation (${base.considered} candidates, ${baseIds.length} picked, package ${base.package?.cumulativeCO2AvoidedTonnes} t CO2, heat ${base.package?.heatExposureReducedPct}%, capex US$${base.package?.capexUsd.toLocaleString("en-US")})\n\n` +
    mdTable(["candidate", "capex US$", "alone CO2 t", "alone heat %", "objective per US$M", "status"], candRows) +
    `\n\n#### A. One parameter at a time (×0.8, ×1.2): ${oatChanged} of ${oatRuns} runs recommend a different package (mean overlap with the shipped package ${r(mean(oatJ), 2)}). Parameters that change it:\n\n` +
    mdTable(["parameter", "×0.8", "×1.2"], oatRows.length ? oatRows : [["none", "", ""]]) +
    `\n\n#### B. All parameters jointly ±20% (${NJ} draws, seed ${SEED})\n\n` +
    mdTable(["measure", "value"], [["draws recommending exactly the shipped package", `${r((jSame / NJ) * 100, 0)}%`], ["draws where the first (best-value) pick is the same", `${r((jTopSame / NJ) * 100, 0)}%`], ["mean overlap (Jaccard) with shipped package", r(mean(jJ), 2)], ["5th-percentile overlap", r(quantile(jJ, 0.05), 2)], ["distinct packages recommended", distinct.length], ["most common package: share of draws", `${r((distinct[0][1] / NJ) * 100, 0)}%`], ["package CO2 t: 5th / 50th / 95th pct", `${quantile(co2s, 0.05)} / ${quantile(co2s, 0.5)} / ${quantile(co2s, 0.95)}`]]) +
    `\n\nHow often each candidate is recommended:\n\n` + mdTable(["candidate", "in shipped package", "recommended in % of draws"], pickRows) +
    `\n\n#### C. Budget and objective weight\n\n` + mdTable(["budget", "picks", "vs shipped", "overlap"], budRows) + "\n\n" + mdTable(["heat weight (shipped: 15 t per heat-%)", "picks", "vs shipped", "overlap"], hwRows) +
    `\n\n#### D. Monte Carlo\n\nThe engine's Monte Carlo (\`monteCarloFull\`, 300 draws) uses unseeded \`Math.random\`. Re-run 20 times on the shipped package with 20 different seeds (1000–1019):\n\n` + mdTable(["output", "range across 20 runs"], mcRows) +
    `\n\nWould the pick itself change under the Monte Carlo's own uncertainty (behaviour sd 15%, capex sd 20%; ${NMC} draws, seed ${SEED + 7})?\n\n` +
    mdTable(["how the noise is applied", "draws with a different package", "mean overlap"], [["same draw for every candidate (as monteCarloFull does)", `${r((flips.shared / NMC) * 100, 0)}%`, r(mean(jS), 2)], ["independent draw per candidate", `${r((flips.indep / NMC) * 100, 0)}%`, r(mean(jI), 2)]]) + "\n";
  await writeOut(`s7-optimiser-${AREA}`, text, { baseIds, oatRows, pickRows, distinct, flips });
})();
