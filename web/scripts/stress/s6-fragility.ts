// Item 6 — parameter fragility: perturb fitted coefficients and assumed constants by ±20%,
// one at a time and jointly at random (seeded), and see how the RANKING of 12 fixed plans moves.
// Run: npx tsx scripts/stress/s6-fragility.ts [area=tampines] [jointDraws=200] [seed=42]
import { loadBaselineWorld, candidatePlans, headline, withParams, resetParams, ALL_PARAM_NAMES, ENGINE_PARAMS, WORLD_PARAMS, mulberry32, spearman, topK, quantile, mdTable, writeOut, r, type Headline } from "./lib";

const AREA = process.argv[2] ?? "tampines";
const N = Number(process.argv[3] ?? 200);
const SEED = Number(process.argv[4] ?? 42);
const METRICS: { key: string; label: string; f: (h: Headline) => number }[] = [
  { key: "co2", label: "10-yr CO2 avoided", f: (h) => h.co2 },
  { key: "density", label: "optimiser objective (CO2 + 15·heat%) per US$M", f: (h) => h.density },
  { key: "bcr", label: "benefit–cost ratio", f: (h) => h.bcr ?? 0 },
];

(async () => {
  const world = await loadBaselineWorld(AREA, 2026);
  const plans = candidatePlans(world);
  const run = (factors: Record<string, number>) => {
    const w = withParams(world, factors);
    const hs = plans.map((p) => headline(w, p.mods));
    resetParams();
    return hs;
  };
  const base = run({});
  const baseV = METRICS.map((m) => base.map(m.f));
  const cmp = (hs: Headline[]) => METRICS.map((m, k) => {
    const v = hs.map(m.f);
    const t1 = topK(v, 1)[0] === topK(baseV[k], 1)[0];
    const a = new Set(topK(v, 3)), b = topK(baseV[k], 3);
    const overlap = b.filter((i) => a.has(i)).length;
    return { rho: spearman(baseV[k], v), top1: t1, top3: overlap === 3, overlap, winner: topK(v, 1)[0] };
  });

  // ---- one at a time ----
  const kindOf = new Map<string, string>([...ENGINE_PARAMS, ...WORLD_PARAMS].map((p) => [p.name, p.kind]));
  const oat: any[] = [];
  for (const name of ALL_PARAM_NAMES) {
    const res = [0.8, 1.2].map((f) => { const hs = run({ [name]: f }); return { hs, c: cmp(hs) }; });
    const moves = res.flatMap((x) => x.hs.map((h, i) => (Math.abs(base[i].co2) > 1 ? (h.co2 / base[i].co2 - 1) * 100 : 0)));
    const abs = moves.map(Math.abs).sort((a, b) => a - b);
    oat.push({ name, kind: kindOf.get(name), maxMove: abs[abs.length - 1], medMove: abs[Math.floor(abs.length / 2)], worstPlan: plans[moves.map(Math.abs).indexOf(abs[abs.length - 1]) % plans.length].name, rho: METRICS.map((_, k) => Math.min(res[0].c[k].rho, res[1].c[k].rho)), top1: METRICS.map((_, k) => res.every((x) => x.c[k].top1)), top3: METRICS.map((_, k) => res.every((x) => x.c[k].top3)) });
  }
  oat.sort((a, b) => b.maxMove - a.maxMove);

  // ---- joint random ----
  const rnd = mulberry32(SEED);
  const joint: { c: ReturnType<typeof cmp>; co2: number[] }[] = [];
  for (let d = 0; d < N; d++) {
    const f: Record<string, number> = {};
    for (const name of ALL_PARAM_NAMES) f[name] = 0.8 + 0.4 * rnd();
    const hs = run(f);
    joint.push({ c: cmp(hs), co2: hs.map((h) => h.co2) });
  }
  const jr = METRICS.map((m, k) => {
    const rhos = joint.map((j) => j.c[k].rho);
    const wins = new Map<number, number>();
    for (const j of joint) wins.set(j.c[k].winner, (wins.get(j.c[k].winner) ?? 0) + 1);
    const winStr = [...wins.entries()].sort((a, b) => b[1] - a[1]).map(([i, n]) => `${plans[i].name.split("@")[0]} ${r((n / N) * 100, 0)}%`).join(", ");
    return [m.label, plans[topK(baseV[k], 1)[0]].name, r(rhos.reduce((a, b) => a + b, 0) / N, 3), r(quantile(rhos, 0.05), 3), r(Math.min(...rhos), 3), `${r((joint.filter((j) => j.c[k].top1).length / N) * 100, 0)}%`, `${r((joint.filter((j) => j.c[k].top3).length / N) * 100, 0)}%`, r(joint.reduce((a, j) => a + j.c[k].overlap, 0) / N, 2), winStr];
  });
  const spread = plans.map((p, i) => {
    const ratios = joint.map((j) => (Math.abs(base[i].co2) > 0.5 ? j.co2[i] / base[i].co2 : NaN)).filter(Number.isFinite);
    return [p.name, base[i].co2, r(quantile(joint.map((j) => j.co2[i]), 0.05), 1), r(quantile(joint.map((j) => j.co2[i]), 0.5), 1), r(quantile(joint.map((j) => j.co2[i]), 0.95), 1), ratios.length ? `${r(quantile(ratios, 0.05), 2)}× … ${r(quantile(ratios, 0.95), 2)}×` : "—", `${r((joint.filter((j) => j.co2[i] < 0).length / N) * 100, 0)}%`];
  });
  const baseRows = plans.map((p, i) => [p.name, base[i].capex, base[i].co2, base[i].heatPct, base[i].tripsShifted, r(base[i].density, 1), base[i].bcr, base[i].costPerT]);
  const oatRows = oat.map((o) => [o.name, o.kind, `${r(o.maxMove, 0)}%`, `${r(o.medMove, 0)}%`, o.worstPlan.split("@")[0], r(o.rho[0], 2), o.top1[0] ? "same" : "CHANGES", o.top3[0] ? "same" : "CHANGES", r(o.rho[1], 2), o.top1[1] ? "same" : "CHANGES", r(o.rho[2], 2), o.top1[2] ? "same" : "CHANGES"]);
  const nFlip = (k: number, t: "top1" | "top3") => oat.filter((o) => !o[t][k]).length;
  const text = `### Parameter fragility (item 6) — \`${AREA}\` (${world.edges.length} corridors)\n\nReproduce: \`npx tsx scripts/stress/s6-fragility.ts ${AREA} ${N} ${SEED}\`\n\n#### The 12 fixed plans at the shipped parameters\n\n` +
    mdTable(["plan", "capex US$", "10-yr CO2 t", "heat %", "car trips shifted/day", "optimiser objective per US$M", "BCR", "US$/t"], baseRows) +
    `\n\n#### One parameter at a time, ×0.8 and ×1.2 (${ALL_PARAM_NAMES.length} parameters, sorted by the largest movement in any plan's CO2)\n\nRanking flips out of ${ALL_PARAM_NAMES.length} parameters — by CO2: top-1 ${nFlip(0, "top1")}, top-3 ${nFlip(0, "top3")}; by optimiser objective: top-1 ${nFlip(1, "top1")}, top-3 ${nFlip(1, "top3")}; by BCR: top-1 ${nFlip(2, "top1")}, top-3 ${nFlip(2, "top3")}.\n\n` +
    mdTable(["parameter", "type", "max CO2 move (any plan)", "median CO2 move", "most affected plan", "rank corr (CO2)", "top-1 (CO2)", "top-3 (CO2)", "rank corr (objective)", "top-1 (objective)", "rank corr (BCR)", "top-1 (BCR)"], oatRows) +
    `\n\n#### All ${ALL_PARAM_NAMES.length} parameters jointly, each uniform in ±20%, ${N} draws, seed ${SEED}\n\n` +
    mdTable(["ranking by", "winner at shipped parameters", "mean rank corr", "5th-percentile rank corr", "worst rank corr", "top-1 unchanged", "top-3 set unchanged", "mean top-3 overlap (of 3)", "who wins, share of draws"], jr) +
    `\n\n#### How far the headline CO2 number moves under the joint ±20% draws\n\n` + mdTable(["plan", "shipped CO2 t", "5th pct", "median", "95th pct", "5–95% range as multiple of shipped", "draws where it turns negative"], spread) + "\n";
  await writeOut(`s6-fragility-${AREA}`, text, { base, oat, joint });
})();
