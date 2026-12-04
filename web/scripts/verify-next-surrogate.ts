// verify-next-surrogate.ts: checks for the fast model (lib/next/surrogate.ts).
//
// Run: npx tsx scripts/verify-next-surrogate.ts
// No server and no browser. It checks that the TypeScript evaluator gives the same numbers as the
// Python model it was exported from, that the features are rebuilt identically from raw plans, that
// the held-out figures in the model card are inside the bounds below, that the stored engine
// figures still match the engine, and that prediction is fast.

import { promises as fs } from "fs";
import path from "path";
import {
  SURROGATE_INFO, SURROGATE_METRICS, baselineFor, estimate, explain, explainChanges, featuresMatchModel, inScope, makePreRank, planFeatures, predict, preRank,
} from "../lib/next/surrogate";
import { FACTOR_GROUPS, FEATURE_NAMES } from "../lib/next/surrogateFeatures";
import { buildKindModifier } from "../lib/next/kinds";
import { lineAt } from "../lib/next/geo";
import { candidateSites, areaDataFromWorld, readMetrics, type MetricId } from "../lib/next/autopilot";
import { loadBaselineWorld } from "../lib/compass/world/buildWorld";
import { simulateTimeline } from "../lib/compass/world/simulateTimeline";
import type { Shock, WorldModifier } from "../lib/compass/world/types";

// Time limits are set for a developer laptop. Shared build machines are slower, so the limits can be
// widened there (HELIOS_TIMING_SLACK=3 triples them) without loosening them locally.
const SLACK = Math.max(1, Number(process.env.HELIOS_TIMING_SLACK) || 1);

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

const ML = path.resolve(__dirname, "../../ml/surrogate");
const MODEL_FILE = path.resolve(__dirname, "../data/next/surrogate.json");
const MAX_MODEL_BYTES = 1_500_000;

/** Held-out bounds the model card must stay inside. A retrained model that falls outside fails here. */
const BOUNDS: Record<MetricId, { minR2: number; maxMae: number; minRank: number; minTop5: number }> = {
  heat: { minR2: 0.99, maxMae: 30, minRank: 0.99, minTop5: 0.95 },
  // Bounds for heat over the decade and for CO2 were widened on 1 December 2026, when the engine
  // gained the access model, the overlap rule, congestion relief and roof-sized solar. The same
  // features now explain less of the engine: CO2 error went from under 35 tonnes to about 86
  // (11% of the mean plan), and deeper or larger tree sets did not recover it.
  heat_decade: { minR2: 0.99, maxMae: 200, minRank: 0.99, minTop5: 0.95 },
  // Retrained on 4,000 plans (1 Dec 2026): CO2 error 63 t against 86 t on 1,500 plans.
  co2: { minR2: 0.97, maxMae: 75, minRank: 0.98, minTop5: 0.95 },
};
/** Search sets: how often the model's three best candidates must include the engine's best. */
/** Plans with a new road may miss by this much more than the general bound; there are few of them in the sample. */
// Plans with a new road are predicted less well: measured 39 against 23 index points (heat) and
// 250 against 163 (decade heat) on the 4,000-plan model, so they are allowed 35% over the bound.
const NEW_ROAD_SLACK = 1.35;
const MIN_SEARCH_TOP3 = 0.85; // was 0.9 before the engine changes noted above

interface Fixture {
  featureNames: string[];
  rows: { id: string; x: number[]; engine: Record<MetricId, number>; python: Record<MetricId, number> }[];
  plans: { id: string; modifiers: WorldModifier[]; shocks: Shock[]; x: number[]; engine: Record<MetricId, number>; python: Record<MetricId, number> }[];
}

async function main() {
  const fixture = JSON.parse(await fs.readFile(path.join(ML, "fixture.json"), "utf8")) as Fixture;
  const card = JSON.parse(await fs.readFile(path.join(ML, "model_card.json"), "utf8"));

  console.log("model file");
  const bytes = (await fs.stat(MODEL_FILE)).size;
  check("the model file is under 1.5 MB", bytes < MAX_MODEL_BYTES, `${(bytes / 1e6).toFixed(2)} MB`);
  check("the model file's feature list is the one the code computes", featuresMatchModel() && fixture.featureNames.join() === FEATURE_NAMES.join());
  check("every factor names features that exist", FACTOR_GROUPS.every((g) => g.features.every((f) => FEATURE_NAMES.includes(f))));
  check("every feature belongs to a factor", FEATURE_NAMES.every((f) => FACTOR_GROUPS.some((g) => g.features.includes(f))), FEATURE_NAMES.filter((f) => !FACTOR_GROUPS.some((g) => g.features.includes(f))).join(" "));
  check("the model file and the model card are the same training run", SURROGATE_INFO.trainedAt === card.trainedAt && SURROGATE_INFO.trainingPlans === card.data.trainingPlans && SURROGATE_METRICS.every((m) => SURROGATE_INFO.metrics[m].mae === card.heldOut.metrics[m].mae));

  console.log("same numbers as the Python model");
  let worst = 0;
  for (const r of fixture.rows) {
    const p = predict(r.x);
    for (const m of SURROGATE_METRICS) worst = Math.max(worst, Math.abs(p[m] - r.python[m]) / Math.max(1, Math.abs(r.python[m])));
  }
  check(`${fixture.rows.length} held-out rows x ${SURROGATE_METRICS.length} metrics agree to 1e-6`, fixture.rows.length >= 100 && worst <= 1e-6, `largest relative gap ${worst.toExponential(2)}`);

  let featGap = 0, planGap = 0;
  for (const p of fixture.plans) {
    const x = planFeatures(p.modifiers, p.shocks);
    for (let i = 0; i < x.length; i++) featGap = Math.max(featGap, Math.abs(x[i] - p.x[i]) / Math.max(1, Math.abs(p.x[i])));
    const y = predict(x);
    for (const m of SURROGATE_METRICS) planGap = Math.max(planGap, Math.abs(y[m] - p.python[m]) / Math.max(1, Math.abs(p.python[m])));
  }
  check(`features rebuilt from ${fixture.plans.length} raw plans match the training rows`, fixture.plans.length >= 20 && featGap <= 1e-9, `largest relative gap ${featGap.toExponential(2)}`);
  check("predictions from raw plans agree with Python to 1e-6", planGap <= 1e-6, `largest relative gap ${planGap.toExponential(2)}`);

  console.log("model card (held-out plans, measured in training)");
  check("every section of the model card is labelled measured", ["heldOut", "searchSets", "sizeCapCost", "permutationImportance"].every((k) => card[k]?.label === "measured"));
  check("the card records the training-set size and date", card.data.trainingPlans > 0 && card.data.heldOutPlans > 0 && !Number.isNaN(Date.parse(card.trainedAt)));
  for (const m of SURROGATE_METRICS) {
    const h = card.heldOut.metrics[m], b = BOUNDS[m];
    check(`${m}: R2 >= ${b.minR2}, MAE <= ${b.maxMae} ${h.unit}, rank correlation >= ${b.minRank}, top-5-of-50 >= ${b.minTop5}`, h.r2 >= b.minR2 && h.mae <= b.maxMae && h.rankCorrelation >= b.minRank && h.top5Of50HitRate >= b.minTop5, `R2 ${h.r2}, MAE ${h.mae}, rank ${h.rankCorrelation}, top-5 ${h.top5Of50HitRate}`);
    const s = card.searchSets.metrics[m];
    check(`${m}: on search sets the model's three best include the engine's best >= ${MIN_SEARCH_TOP3}`, s.top3HitRate >= MIN_SEARCH_TOP3 && s.top3HitRatePerDollar >= MIN_SEARCH_TOP3, `by gain ${s.top3HitRate}, per dollar ${s.top3HitRatePerDollar}, over ${s.sets} sets`);
  }
  const byRoad = card.heldOutByNewRoad;
  check("the card scores held-out plans with a new road on their own", byRoad?.label === "measured" && byRoad.trainingPlansWithNewRoad > 0 && SURROGATE_METRICS.every((m) => byRoad.withNewRoad?.[m]?.plans >= 10));
  for (const m of SURROGATE_METRICS) {
    const w = byRoad?.withNewRoad?.[m], o = byRoad?.withoutNewRoad?.[m];
    check(`${m}: held-out plans with a new road are inside the same error bound`, !!w && w.mae <= BOUNDS[m].maxMae * NEW_ROAD_SLACK, w ? `MAE ${w.mae} over ${w.plans} plans with a new road, ${o.mae} over ${o.plans} without` : "");
  }
  // Recompute the held-out error from the fixture rows with the TypeScript evaluator.
  for (const m of SURROGATE_METRICS) {
    const mae = fixture.rows.reduce((s, r) => s + Math.abs(predict(r.x)[m] - r.engine[m]), 0) / fixture.rows.length;
    check(`${m}: error recomputed here on ${fixture.rows.length} held-out rows is within the bound`, mae <= BOUNDS[m].maxMae, `MAE ${mae.toFixed(2)}`);
  }

  console.log("engine agreement and behaviour");
  const world = await loadBaselineWorld(SURROGATE_INFO.scope.districtId, SURROGATE_INFO.scope.startYear);
  const run = (mods: WorldModifier[], shocks: Shock[]) => simulateTimeline(world, mods, SURROGATE_INFO.scope.startYear, SURROGATE_INFO.scope.endYear, "target_achieved", shocks, "base");
  let engineGap = 0, baseGap = 0, engineMs = 0;
  const spot = fixture.plans.filter((p) => p.modifiers.length > 0).slice(0, 3);
  for (const p of spot) {
    const t0 = performance.now();
    const read = readMetrics(run(p.modifiers, p.shocks));
    engineMs += performance.now() - t0;
    const base = baselineFor(p.shocks);
    for (const m of SURROGATE_METRICS) {
      engineGap = Math.max(engineGap, Math.abs(read[m].baseline - read[m].value - p.engine[m]));
      if (base) baseGap = Math.max(baseGap, Math.abs(base[m] - read[m].baseline));
    }
  }
  check("the stored engine figures still match the engine (the model is not stale)", spot.length === 3 && engineGap <= 1e-6, `largest gap ${engineGap.toExponential(2)}`);
  check("stored no-plan levels match the engine", baseGap <= 1e-6 && baselineFor([]) != null, `largest gap ${baseGap.toExponential(2)}`);

  // A new road has no effect the engine models: the three figures must not move, and the model's should barely move.
  const scopeReq = { areaId: SURROGATE_INFO.scope.districtId, pathway: SURROGATE_INFO.scope.pathway, evDisplacement: SURROGATE_INFO.scope.evDisplacement };
  const [cx, cy] = [world.nodes[0].lng, world.nodes[0].lat];
  const roadOf = (i: number) => buildKindModifier("new_road", lineAt([cx + ((i % 5) - 2) * 0.002, cy + ((i % 3) - 1) * 0.002], 300 + (i % 4) * 400, (i * 37) % 180), SURROGATE_INFO.scope.startYear + (i % 8));
  check("a plan with a new road is inside the model's scope", inScope(scopeReq, [roadOf(0)], []).ok && FEATURE_NAMES.includes("n_new_road"));
  const roadBase = spot[0];
  const withRoad = readMetrics(run([...roadBase.modifiers, roadOf(1)], roadBase.shocks));
  check("the engine's three figures do not move when a new road is added", SURROGATE_METRICS.every((m) => Math.abs(withRoad[m].baseline - withRoad[m].value - roadBase.engine[m]) <= 1e-6));
  const shift = Object.fromEntries(SURROGATE_METRICS.map((m) => [m, 0])) as Record<MetricId, number>;
  fixture.plans.forEach((p, i) => {
    const a = predict(planFeatures(p.modifiers, p.shocks)), b = predict(planFeatures([...p.modifiers, roadOf(i)], p.shocks));
    for (const m of SURROGATE_METRICS) shift[m] += Math.abs(b[m] - a[m]) / fixture.plans.length;
  });
  check("adding a new road moves each modelled figure by less than the typical error, on average", SURROGATE_METRICS.every((m) => shift[m] <= SURROGATE_INFO.metrics[m].mae), SURROGATE_METRICS.map((m) => `${m} ${shift[m].toFixed(1)} against ${SURROGATE_INFO.metrics[m].mae}`).join(", "));

  const empty = predict(planFeatures([], []));
  check("an empty plan is modelled as close to no change", SURROGATE_METRICS.every((m) => Math.abs(empty[m]) <= 2 * SURROGATE_INFO.metrics[m].mae), JSON.stringify(empty));
  const cands = candidateSites(areaDataFromWorld(world, SURROGATE_INFO.scope.startYear + 1));
  const ranked = preRank(cands, { metric: "heat", direction: "decrease" });
  check("preRank returns every candidate, best modelled value first", ranked.length === cands.length && ranked.every((r, i) => i === 0 || ranked[i - 1].modelledGainPerDollar >= r.modelledGainPerDollar));
  check("a candidate with no modelled effect gets a gain of zero", ranked.filter((r) => r.candidate.inert).every((r) => r.modelledGain === 0));
  check("preRank is repeatable", JSON.stringify(preRank(cands, { metric: "heat", direction: "decrease" }).map((r) => r.candidate.id)) === JSON.stringify(ranked.map((r) => r.candidate.id)));
  const hook = makePreRank({ areaId: SURROGATE_INFO.scope.districtId, pathway: "target_achieved", evDisplacement: "base" }, 5);
  const aim = { metric: "heat" as const, direction: "decrease" as const, targetChangePct: 10 };
  check("the search hook keeps the five best", hook(cands, [], [], aim).length === 5 && hook(cands, [], [], aim)[0].id === ranked[0].candidate.id);
  check("outside the trained area the hook returns the candidates unchanged", makePreRank({ areaId: "somewhere_else" }, 5)(cands, [], [], aim) === cands);
  check("a custom shock is reported as out of scope", !inScope({ areaId: SURROGATE_INFO.scope.districtId }, [], [{ type: "heatwave", startYear: 2031, durationYears: 5, severity: 0.9 }]).ok && inScope({ areaId: SURROGATE_INFO.scope.districtId }, [], []).ok);

  // Does the model's first pick for an empty plan match the engine's? Printed, and checked loosely:
  // the engine's best candidate must be among the model's three best.
  const base0 = readMetrics(run([], [])).heat;
  const truth = cands.filter((c) => !c.inert).map((c) => {
    const r = readMetrics(run([c.modifier], [])).heat;
    return { id: c.id, perDollar: (base0.value - r.value) / c.costUsd };
  }).sort((a, b) => b.perDollar - a.perDollar);
  const top3 = ranked.slice(0, 3).map((r) => r.candidate.id);
  check("for an empty plan, the engine's best-value candidate for heat is among the model's three best", top3.includes(truth[0].id), `engine best ${truth[0].id}; model order ${top3.join(", ")}`);

  const plan = fixture.plans.find((p) => p.modifiers.length >= 3)!;
  const why = explain(planFeatures(plan.modifiers, plan.shocks), 3);
  check("explain gives at most three factors per metric, largest first", SURROGATE_METRICS.every((m) => why[m].length >= 1 && why[m].length <= 3 && why[m].every((f, i) => i === 0 || Math.abs(why[m][i - 1].effect) >= Math.abs(f.effect))));
  check("explainChanges gives one row per change", explainChanges(plan.modifiers, plan.shocks).length === plan.modifiers.length);
  const est = estimate(plan.modifiers, plan.shocks);
  check("estimate carries the unit and the typical error", SURROGATE_METRICS.every((m) => est[m].unit.length > 0 && est[m].typicalError === SURROGATE_INFO.metrics[m].mae));

  console.log("speed");
  const xs = fixture.rows.map((r) => r.x);
  for (let i = 0; i < 200; i++) predict(xs[i % xs.length]);
  let t0 = performance.now();
  for (let i = 0; i < 1000; i++) predict(xs[i % xs.length]);
  const predictMs = performance.now() - t0;
  check(`1,000 predictions (all metrics) take under ${250 * SLACK} ms`, predictMs < 250 * SLACK, `${predictMs.toFixed(1)} ms, ${(predictMs / 1000).toFixed(4)} ms each`);

  // Whole path from a raw plan. Fresh objects each time, so nothing remembered from an earlier call helps.
  const fresh = Array.from({ length: 1000 }, (_, i) => JSON.parse(JSON.stringify(fixture.plans[i % fixture.plans.length])) as Fixture["plans"][number]);
  t0 = performance.now();
  for (const p of fresh) predict(planFeatures(p.modifiers, p.shocks));
  const coldMs = performance.now() - t0;
  t0 = performance.now();
  for (const p of fresh) predict(planFeatures(p.modifiers, p.shocks));
  const warmMs = performance.now() - t0;
  check(`1,000 plans from raw changes to figures take under ${5 * SLACK} s on first sight`, coldMs < 5000 * SLACK, `${coldMs.toFixed(0)} ms first time (${(coldMs / 1000).toFixed(2)} ms each), ${warmMs.toFixed(0)} ms when the changes were seen before`);
  t0 = performance.now();
  for (let i = 0; i < 100; i++) explain(xs[i % xs.length]);
  console.log(`      explain: ${((performance.now() - t0) / 100).toFixed(3)} ms each; one engine run here: ${(engineMs / 3).toFixed(0)} ms`);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
