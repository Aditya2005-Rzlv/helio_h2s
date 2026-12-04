// Item 10 — what the existing back-test (lib/compass/backtest/runBacktest.ts) does and does not show.
// Run: npx tsx scripts/stress/s10-backtest-critique.ts
import { runBacktests } from "@/lib/compass/backtest/runBacktest";
import { buildModifier } from "@/lib/compass/flow/scenario";
import cases from "@/data/backtest_cases.json";
import { loadBaselineWorld, cloneWorld, applyModifier, affectedEdgeWeights, modeShares, scaleEffects, landmarks, lineAlong, edgeEnds, mulberry32, mdTable, writeOut, r, type Mode, type WorldState, type WorldModifier, type ModifierGeometry } from "./lib";

/** Same measurement as the back-test's corridorUplift, but with the adoption ramp chosen by the caller. */
function uplift(world: WorldState, mod: WorldModifier, mode: Mode, yearsSinceBuilt: number): number {
  const m = { ...mod, metadata: { ...mod.metadata, builtYear: 2027 } };
  const w = affectedEdgeWeights(world, m);
  const after = cloneWorld(world, 2027 + yearsSinceBuilt);
  applyModifier(after, m, 2027 + yearsSinceBuilt);
  let sb = 0, sa = 0;
  world.edges.forEach((e, i) => { if ((w.get(e.id) ?? 0) >= 0.5) { sb += modeShares(e)[mode]; sa += modeShares(after.edges[i])[mode]; } });
  return sb > 0 ? ((sa - sb) / sb) * 100 : 0;
}

(async () => {
  const rep = await runBacktests();
  const world = await loadBaselineWorld("jurong_east", 2027);
  const geometry: ModifierGeometry = { type: "LineString", coordinates: (cases as any).corridor };
  const rows: any[] = [];
  for (const c of (cases as any).cases as any[]) {
    const mod = buildModifier({ geometry, capabilityIds: c.caps, costTier: "med", builtYear: 2027 });
    const y1 = uplift(world, mod, c.mode, 0), y10 = uplift(world, mod, c.mode, 9);
    const tiny = uplift(world, scaleEffects(mod, 0.01), c.mode, 0);
    // smallest effect multiplier whose LONG-RUN uplift reaches the low end of the measured range
    let k = 1; while (k < 200 && uplift(world, scaleEffects(mod, k), c.mode, 9) < c.measuredLoPct) k += 0.25;
    const row = rep.rows.find((x) => x.id === c.id)!;
    rows.push([c.project.slice(0, 44), c.mode, `${c.measuredLoPct}–${c.measuredHiPct}%`, `${row.modelledUpliftPct}% → "${row.verdict}"`, r(y1, 1), r(y10, 1), y10 >= c.measuredLoPct && y10 <= c.measuredHiPct ? "in range" : y10 < c.measuredLoPct ? "below range" : "ABOVE range", `${r(tiny, 2)}% → still "${tiny > 0 ? "conservative" : "wrong-direction"}"`, k >= 200 ? ">200×" : `${k}×`]);
  }
  // Can the direction test fail at all? Apply each case to 100 random corridors in 5 areas (seeded).
  const rnd = mulberry32(7);
  const dir: any[] = [];
  for (const c of (cases as any).cases as any[]) {
    let ok = 0, n = 0; const ups: number[] = [];
    for (const area of ["tampines", "woodlands", "bedok", "bukit_timah", "downtown_core"]) {
      const w = await loadBaselineWorld(area, 2027);
      for (let i = 0; i < 20; i++) {
        const e = w.edges[Math.floor(rnd() * w.edges.length)];
        const mod = buildModifier({ geometry: lineAlong(...edgeEnds(w, e)), capabilityIds: c.caps, costTier: "med", builtYear: 2027 });
        const u = uplift(w, mod, c.mode, 9);
        if (u === 0) continue;
        n++; if (u > 0) ok++; ups.push(u);
      }
    }
    ups.sort((a, b) => a - b);
    dir.push([c.id, n, `${ok}/${n}`, `${r(ups[0], 1)} … ${r(ups[ups.length - 1], 1)}`, r(ups[Math.floor(ups.length / 2)], 1)]);
  }
  const text = `### The existing back-test, examined (item 10)\n\nReproduce: \`npx tsx scripts/stress/s10-backtest-critique.ts\`\n\nThe shipped test reports: direction matches ${rep.summary.directionMatches}/${rep.summary.total}, "conservative or in range" ${rep.summary.conservative}/${rep.summary.total}.\n\n` +
    mdTable(["case", "mode", "measured range (other place, other year)", "what the shipped test reads and concludes", "uplift at year 1 (10% adoption) %", "uplift at full adoption %", "full adoption vs measured", "same case with effects cut to 1%", "effect multiplier needed to reach the measured low end (long run)"], rows) +
    `\n\n#### Can the direction check ever fail? Each case on 100 random corridors (5 areas, seed 7)\n\n` + mdTable(["case", "corridors with any effect", "right direction", "long-run uplift range %", "median %"], dir) + "\n";
  await writeOut("s10-backtest-critique", text, { rows, dir, rep });
})();
