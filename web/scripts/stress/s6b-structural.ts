// Item 6 (continued) — ranking under STRUCTURAL alternatives that ±20% does not reach:
// the app's own EV-displacement scenarios, other policy pathways, a different "bus stop" assumption,
// a faster adoption curve, and a wider ±50% joint draw.
// Run: npx tsx scripts/stress/s6b-structural.ts [area=clementi] [draws=100] [seed=42]
import { loadBaselineWorld, candidatePlans, headline, withParams, resetParams, ALL_PARAM_NAMES, scaleEffects, mulberry32, spearman, topK, quantile, mdTable, writeOut, r, clearBaselineCache, type Headline, type PathwayId } from "./lib";
import wd from "@/data/assumptions/world_defaults.json";

const AREA = process.argv[2] ?? "clementi";
const N = Number(process.argv[3] ?? 100);
const SEED = Number(process.argv[4] ?? 42);
(async () => {
  const world = await loadBaselineWorld(AREA, 2026);
  const plans = candidatePlans(world);
  const short = (i: number) => plans[i].name.split("@")[0];
  const M: [string, (h: Headline) => number][] = [["CO2", (h) => h.co2], ["objective", (h) => h.density], ["BCR", (h) => h.bcr ?? 0]];
  const base = plans.map((p) => headline(world, p.mods));
  const rows: any[] = [];
  const add = (name: string, hs: Headline[]) => {
    const cells: any[] = [name];
    for (const [, f] of M) { const b = base.map(f), v = hs.map(f); cells.push(r(spearman(b, v), 2), topK(v, 3).map(short).join(" > ")); }
    rows.push(cells);
  };
  add("shipped", base);
  add("EV displacement 20% (app's 'conservative')", plans.map((p) => headline(world, p.mods, { ev: 0.2 })));
  add("EV displacement 80% (app's 'aggressive')", plans.map((p) => headline(world, p.mods, { ev: 0.8 })));
  for (const pw of ["frozen", "delayed", "accelerated", "lta_trend"] as PathwayId[]) add(`policy pathway: ${pw}`, plans.map((p) => headline(world, p.mods, { pathway: pw })));
  const bsIdx = plans.findIndex((p) => p.name.startsWith("bus_stop"));
  for (const k of [1 / 3, 5 / 3]) add(`bus stop modelled as −${r(3 * k, 0)} min instead of −3`, plans.map((p, i) => headline(world, i === bsIdx ? p.mods.map((m) => scaleEffects(m, k)) : p.mods)));
  // faster take-up: first-year response = one third of long run, full by year 5 (published long-run ≈ 2–3× short-run)
  const ramp = (wd as any).economics.adoption_ramp.value as number[];
  const orig = [...ramp];
  [0.33, 0.5, 0.67, 0.83, 1, 1, 1, 1, 1, 1].forEach((v, i) => (ramp[i] = v));
  clearBaselineCache();
  add("take-up: 33% in year 1, 100% by year 5 (instead of 10% → 100% over 10 years)", plans.map((p) => headline(world, p.mods)));
  orig.forEach((v, i) => (ramp[i] = v));
  clearBaselineCache();
  // joint ±50%
  const rnd = mulberry32(SEED);
  const st = M.map(() => ({ rho: [] as number[], top1: 0, top3: 0, wins: new Map<number, number>() }));
  for (let d = 0; d < N; d++) {
    const f: Record<string, number> = {};
    for (const name of ALL_PARAM_NAMES) f[name] = 0.5 + rnd();
    const w = withParams(world, f);
    const hs = plans.map((p) => headline(w, p.mods));
    resetParams();
    M.forEach(([, fn], k) => {
      const b = base.map(fn), v = hs.map(fn);
      st[k].rho.push(spearman(b, v));
      if (topK(v, 1)[0] === topK(b, 1)[0]) st[k].top1++;
      const A = new Set(topK(v, 3)); if (topK(b, 3).every((i) => A.has(i))) st[k].top3++;
      st[k].wins.set(topK(v, 1)[0], (st[k].wins.get(topK(v, 1)[0]) ?? 0) + 1);
    });
  }
  const jr = M.map(([name], k) => [name, r(st[k].rho.reduce((a, b) => a + b, 0) / N, 2), r(quantile(st[k].rho, 0.05), 2), `${r((st[k].top1 / N) * 100, 0)}%`, `${r((st[k].top3 / N) * 100, 0)}%`, [...st[k].wins.entries()].sort((a, b) => b[1] - a[1]).map(([i, n]) => `${short(i)} ${r((n / N) * 100, 0)}%`).join(", ")]);
  const bm = M.map(([, f]) => base.map(f));
  const cross = `\n\n#### Do the engine's own three yardsticks agree with each other (shipped parameters)?\n\n` + mdTable(["pair of yardsticks", "rank correlation over the 12 plans", "winners"], [["CO2 avoided vs optimiser objective", r(spearman(bm[0], bm[1]), 2), `${short(topK(bm[0], 1)[0])} vs ${short(topK(bm[1], 1)[0])}`], ["CO2 avoided vs benefit–cost ratio", r(spearman(bm[0], bm[2]), 2), `${short(topK(bm[0], 1)[0])} vs ${short(topK(bm[2], 1)[0])}`], ["optimiser objective vs benefit–cost ratio", r(spearman(bm[1], bm[2]), 2), `${short(topK(bm[1], 1)[0])} vs ${short(topK(bm[2], 1)[0])}`]]);
  jr.push(["", "", "", "", "", ""]);
  const text = cross + `\n\n### Ranking under structural alternatives (item 6, continued) — \`${AREA}\`\n\nReproduce: \`npx tsx scripts/stress/s6b-structural.ts ${AREA} ${N} ${SEED}\`\n\nRank correlation is against the shipped ranking of the same 12 plans; "top 3" lists the three best plans under that alternative.\n\n` +
    mdTable(["alternative", "rank corr (CO2)", "top 3 by CO2", "rank corr (objective)", "top 3 by optimiser objective", "rank corr (BCR)", "top 3 by BCR"], rows) +
    `\n\n#### All ${ALL_PARAM_NAMES.length} parameters jointly ±50% (${N} draws, seed ${SEED})\n\n` + mdTable(["ranking by", "mean rank corr", "5th-pct rank corr", "top-1 unchanged", "top-3 set unchanged", "who wins"], jr) + "\n";
  await writeOut(`s6b-structural-${AREA}`, text, { rows, jr });
})();
