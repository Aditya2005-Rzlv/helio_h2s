// verify-food-arcs.ts: checks for the food arcs (lib/food/foodArcs.ts).
//
// Run: npx tsx scripts/verify-food-arcs.ts
// No server, no browser: everything is computed from lib/food/sgImports.ts.

import { SG_CATEGORIES, SG_CATEGORY_IDS, SG_PRESETS, simulateSgShock, vegLocalShare } from "../lib/food/sgImports";
import type { SgCategoryId, SgCut } from "../lib/food/sgImports";
import {
  FOOD_ARC_POSITIONS, SINGAPORE_POSITION, arcPath, arcSourceIds, arcWidth, arcsCaption, bowFor, buildArcSet, buildArcs, drawPosition,
} from "../lib/food/foodArcs";
import type { FoodArc } from "../lib/food/foodArcs";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

const near = (a: number, b: number, tol = 0.05) => Math.abs(a - b) <= tol;
const of = (arcs: FoodArc[], c: SgCategoryId) => arcs.filter((a) => a.category === c);
const get = (arcs: FoodArc[], c: SgCategoryId, s: string) => arcs.find((a) => a.category === c && a.sourceId === s);
const sums = (arcs: FoodArc[]) => SG_CATEGORY_IDS.map((c) => ({ c, before: of(arcs, c).reduce((s, a) => s + a.shareBefore, 0), after: of(arcs, c).reduce((s, a) => s + a.shareAfter, 0) }));
const sumsOk = (arcs: FoodArc[]) => sums(arcs).every((s) => near(s.before, 100) && near(s.after, 100));
const sumsText = (arcs: FoodArc[]) => sums(arcs).map((s) => `${s.c} ${s.before.toFixed(2)}/${s.after.toFixed(2)}`).join(", ");

function main() {
  console.log("Food arcs\n");

  // ---- No cut -----------------------------------------------------------------------------------
  const calm = buildArcs({});
  check("no cut: every food's shares add to 100 before and after", sumsOk(calm), sumsText(calm));
  check("no cut: after equals before on every entry, and nothing is marked changed", calm.every((a) => a.shareAfter === a.shareBefore && a.widthAfter === a.widthBefore && a.status === "same" && a.changePp === 0) && !buildArcSet({}).changed);
  check("no cut: one entry per food per source, plus local farms", SG_CATEGORY_IDS.every((c) => of(calm, c).length === SG_CATEGORIES[c].imports.length + 1 && SG_CATEGORIES[c].imports.every((s) => get(calm, c, s.id)?.shareBefore === Math.round(s.share.value * 100) / 100) && get(calm, c, "local")?.shareBefore === Math.round(SG_CATEGORIES[c].localShare.value * 100) / 100));
  check("no cut: an entry's basis is the basis of its share", SG_CATEGORY_IDS.every((c) => SG_CATEGORIES[c].imports.every((s) => get(calm, c, s.id)?.basis === s.share.basis && get(calm, c, s.id)?.year === s.share.year) && get(calm, c, "local")?.basis === SG_CATEGORIES[c].localShare.basis));
  check("empty and undefined input behave the same", JSON.stringify(buildArcs()) === JSON.stringify(buildArcs({ cuts: [], extraLocalVegT: 0 })));

  // ---- Positions and shapes ---------------------------------------------------------------------
  const ids = arcSourceIds();
  check("every named source has a map position", ids.length > 0 && ids.every((id) => { const p = FOOD_ARC_POSITIONS[id]; return !!p && Number.isFinite(p.lon) && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180 && !!p.label; }), ids.join(", "));
  check("Singapore has a position and every entry ends there", !!FOOD_ARC_POSITIONS.singapore && calm.every((a) => a.to[0] === SINGAPORE_POSITION[0] && a.to[1] === SINGAPORE_POSITION[1]));
  check("named countries are arcs with a start point", calm.filter((a) => a.kind === "import").every((a) => a.shape === "arc" && !!a.from && a.from[1] === FOOD_ARC_POSITIONS[a.sourceId].lat));
  check("'all other countries' is a ring with no start point, never an arc to a place", calm.filter((a) => a.kind === "other").length === SG_CATEGORY_IDS.length && calm.filter((a) => a.kind === "other").every((a) => a.shape === "ring" && a.from === null) && !("other" in FOOD_ARC_POSITIONS));
  check("local farms are a dot on Singapore", calm.filter((a) => a.kind === "local").length === SG_CATEGORY_IDS.length && calm.filter((a) => a.kind === "local").every((a) => a.shape === "dot" && a.from === null));
  check("positions are not statistics: they carry no basis and no value", Object.values(FOOD_ARC_POSITIONS).every((p) => !("basis" in p) && !("value" in p) && p.note.length > 0));
  const usa = drawPosition("usa")!, brazil = drawPosition("brazil")!;
  check("far sources are drawn the short way round", Math.abs(usa[0] - SINGAPORE_POSITION[0]) <= 180 && Math.abs(brazil[0] - SINGAPORE_POSITION[0]) <= 180 && usa[0] > 180 && brazil[0] < 0, `usa lon ${usa[0].toFixed(1)}, brazil lon ${brazil[0].toFixed(1)}`);
  check("an unknown source has no position", drawPosition("atlantis") === null);

  // ---- Widths -----------------------------------------------------------------------------------
  check("width grows with the share and is zero for a zero share", arcWidth(0) === 0 && arcWidth(10) < arcWidth(20) && arcWidth(48) < arcWidth(100) && arcWidth(1) > 0);
  check("widths follow the shares within each food", SG_CATEGORY_IDS.every((c) => { const xs = of(calm, c); return xs.every((a) => xs.every((b) => (a.shareBefore > b.shareBefore ? a.widthBefore > b.widthBefore : true))); }));

  // ---- Full cut of one source -------------------------------------------------------------------
  const banCuts: SgCut[] = [{ category: "chicken", source: "malaysia", cutShare: 1, weeks: 19 }];
  const { arcs: ban, result: banResult, changed } = buildArcSet({ cuts: banCuts });
  const my = get(ban, "chicken", "malaysia")!, br = get(ban, "chicken", "brazil")!;
  const chickenModel = banResult.categories.find((c) => c.id === "chicken")!;
  check("full cut: the cut source's arc is removed", my.shareAfter === 0 && my.widthAfter === 0 && my.status === "removed" && my.shareBefore === 34 && my.cutShare === 1 && changed);
  check("full cut: every other chicken source grows", of(ban, "chicken").filter((a) => a.sourceId !== "malaysia" && a.shareBefore > 0).every((a) => a.shareAfter > a.shareBefore && a.widthAfter > a.widthBefore && a.status === "grown"));
  check("full cut: the growth is the modelled othersIncreasePct", chickenModel.othersIncreasePct != null && near((br.shareAfter / br.shareBefore - 1) * 100, chickenModel.othersIncreasePct!, 0.06), `brazil ${br.shareBefore} to ${br.shareAfter}, model +${chickenModel.othersIncreasePct}%`);
  check("full cut: shares still add to 100", sumsOk(ban), sumsText(ban));
  check("full cut: other foods are untouched", ban.filter((a) => a.category !== "chicken").every((a) => a.status === "same" && a.shareAfter === a.shareBefore));
  check("full cut: changed figures are labelled modelled, the share before keeps its own basis", of(ban, "chicken").filter((a) => a.status !== "same").every((a) => a.basis === "modelled") && my.shareBasis === "measured" && br.shareBasis === "measured");
  check("full cut: tooltips say what happened and that growth is a need, not a certainty", /All of it is cut/.test(my.tooltip) && /would have to deliver/.test(br.tooltip) && /not what is certain/.test(br.tooltip));

  // ---- Partial cut ------------------------------------------------------------------------------
  const half = buildArcs({ cuts: [{ category: "eggs", source: "malaysia", cutShare: 0.5, weeks: 4 }] });
  const eggMy = get(half, "eggs", "malaysia")!;
  check("half cut: the source shrinks by the cut share and keeps its arc", near(eggMy.shareAfter, eggMy.shareBefore * 0.5, 0.01) && eggMy.status === "cut" && eggMy.widthAfter > 0 && eggMy.widthAfter < eggMy.widthBefore);
  check("half cut: shares add to 100", sumsOk(half), sumsText(half));
  check("a cut with zero weeks or a zero share changes nothing", JSON.stringify(buildArcs({ cuts: [{ category: "eggs", source: "malaysia", cutShare: 1, weeks: 0 }, { category: "rice", source: "india", cutShare: 0, weeks: 9 }] })) === JSON.stringify(calm));
  check("a cut naming a source the food does not have changes nothing", JSON.stringify(buildArcs({ cuts: [{ category: "rice", source: "brazil", cutShare: 1, weeks: 9 }] })) === JSON.stringify(calm));

  // ---- Every preset -----------------------------------------------------------------------------
  for (const p of SG_PRESETS) {
    const { arcs, result } = buildArcSet({ cuts: p.cuts });
    const gapsMatch = result.categories.every((c) => {
      const lost = of(arcs, c.id).filter((a) => a.cutShare > 0).reduce((s, a) => s + (a.shareBefore - a.shareAfter), 0);
      return near(lost, c.lostPct, 0.06);
    });
    check(`preset "${p.label}": shares add to 100 and the lost share matches the shock model`, sumsOk(arcs) && gapsMatch, sumsText(arcs));
  }
  const all = buildArcs({ cuts: SG_PRESETS.find((p) => p.id === "all_imports_30")!.cuts });
  const noLocal = SG_CATEGORY_IDS.filter((c) => SG_CATEGORIES[c].localShare.value === 0);
  check("all imports cut: foods with no local farms show the part no source can make up", noLocal.length > 0 && noLocal.every((c) => { const s = get(all, c, "shortfall"); return !!s && s.shape === "ring" && near(s.shareAfter, simulateSgShock({ cuts: SG_PRESETS.find((p) => p.id === "all_imports_30")!.cuts }).categories.find((x) => x.id === c)!.gapPct, 0.06) && s.shareBefore === 0; }), noLocal.join(", "));
  check("no shortfall entry appears when a source is left to raise deliveries", !ban.some((a) => a.kind === "shortfall") && !calm.some((a) => a.kind === "shortfall"));

  // ---- Extra rooftop vegetables -----------------------------------------------------------------
  const EXTRA = 5000;
  const roof = buildArcs({ extraLocalVegT: EXTRA });
  const extraEntry = get(roof, "vegetables", "local_extra")!;
  check("extra rooftop tonnes add a local vegetable entry equal to the modelled change", !!extraEntry && extraEntry.shareBefore === 0 && near(extraEntry.shareAfter, vegLocalShare(EXTRA).changePp, 0.01) && extraEntry.basis === "modelled" && extraEntry.shape === "dot");
  const localVeg = (arcs: FoodArc[]) => of(arcs, "vegetables").filter((a) => a.kind === "local" || a.kind === "local_extra").reduce((s, a) => s + a.shareAfter, 0);
  check("extra rooftop tonnes raise the local vegetable share", localVeg(roof) > localVeg(calm) && near(localVeg(roof), vegLocalShare(EXTRA).shareAfterPct, 0.02), `${localVeg(calm).toFixed(2)}% to ${localVeg(roof).toFixed(2)}%`);
  check("extra rooftop tonnes raise nothing else: imports of vegetables only fall", of(roof, "vegetables").filter((a) => a.kind === "import" || a.kind === "other").every((a) => a.shareAfter < a.shareBefore && a.status === "displaced") && get(roof, "vegetables", "local")!.shareAfter === get(roof, "vegetables", "local")!.shareBefore);
  check("extra rooftop tonnes leave the other four foods exactly as they were", JSON.stringify(roof.filter((a) => a.category !== "vegetables")) === JSON.stringify(calm.filter((a) => a.category !== "vegetables")));
  check("extra rooftop tonnes: shares add to 100", sumsOk(roof), sumsText(roof));
  check("more tonnes, larger local share", localVeg(buildArcs({ extraLocalVegT: 20000 })) > localVeg(roof));
  const vegCut: SgCut[] = [{ category: "vegetables", source: "malaysia", cutShare: 0.5, weeks: 4 }];
  const both = buildArcs({ cuts: vegCut, extraLocalVegT: EXTRA }), cutOnly = buildArcs({ cuts: vegCut });
  check("with a vegetable cut, rooftop tonnes cover part of the gap so others need to grow less", get(both, "vegetables", "china")!.shareAfter < get(cutOnly, "vegetables", "china")!.shareAfter && sumsOk(both), sumsText(both));
  check("negative or broken tonnes count as zero", JSON.stringify(buildArcs({ extraLocalVegT: -50 })) === JSON.stringify(calm) && JSON.stringify(buildArcs({ extraLocalVegT: NaN })) === JSON.stringify(calm));

  // ---- Drawing helpers, wording, determinism ----------------------------------------------------
  const path = arcPath(drawPosition("china")!, SINGAPORE_POSITION, bowFor("vegetables"), 40);
  check("a drawn arc starts at the source and ends at Singapore", path.length === 41 && near(path[0][0], FOOD_ARC_POSITIONS.china.lon, 1e-6) && near(path[0][1], FOOD_ARC_POSITIONS.china.lat, 1e-6) && near(path[40][0], SINGAPORE_POSITION[0], 1e-6) && near(path[40][1], SINGAPORE_POSITION[1], 1e-6) && path.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])));
  check("foods fan out: each food has its own bow", new Set(SG_CATEGORY_IDS.map(bowFor)).size === SG_CATEGORY_IDS.length);
  const caption = arcsCaption();
  check("caption says the shares are from 2021, the last year published", /from 2021, the last year published/.test(caption) && /Rice shares are by value/.test(caption), caption);
  const text = [...calm, ...ban, ...all, ...roof, ...both].map((a) => a.tooltip).join(" ") + caption;
  check("every entry has a tooltip naming its basis; no NaN, undefined or em dash", [...calm, ...ban, ...roof].every((a) => a.tooltip.length > 10 && /measured|modelled|assumed/.test(a.tooltip)) && !/NaN|undefined|Infinity|—/.test(text));
  check("same input, same output", JSON.stringify(buildArcs({ cuts: banCuts, extraLocalVegT: EXTRA })) === JSON.stringify(buildArcs({ cuts: banCuts, extraLocalVegT: EXTRA })));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main();
