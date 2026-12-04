// verify-next-trust.ts — checks for the plain-language and trust layer (lib/next/trust.ts).
//
// Run: npx tsx scripts/verify-next-trust.ts
//
// No server: runs the real engine on Jurong East for (a) an empty plan, (b) a good plan,
// (c) a deliberately bad plan from the red-team gallery, plus two more real plans that exercise
// "heat gets worse" and "poor value", then checks that every sentence is traceable to the result.
// Prints `N passed, M failed`; exits non-zero on any failure.

import fs from "fs";
import path from "path";
import { loadBaselineWorld } from "@/lib/compass/world/buildWorld";
import { simulateTimeline } from "@/lib/compass/world/simulateTimeline";
import { buildModifier } from "@/lib/compass/flow/scenario";
import { placementCheck } from "@/lib/compass/feasibility/placementCheck";
import { loadFeasibilityGeo } from "@/lib/compass/feasibility/geoData";
import { runRedTeam } from "@/lib/compass/redteam/scenarios";
import { runBacktests } from "@/lib/compass/backtest/runBacktest";
import { verdictFor } from "@/lib/compass/finance/verdict";
import { formatMoney, type CurrencyCode } from "@/lib/compass/finance/currency";
import type { ModifierGeometry, ScenarioResult, WorldModifier } from "@/lib/compass/world/types";
import {
  verdictSentence, scorecard, engineScorecard, dataTags, actionTable, actionTableCsv, roleView, toneStyle, toneOfVerdict,
  ROLES, LIMITS, CB_PALETTE, CANNOT_SEE, INDICATIVE_OWNER, BACKTEST_SIZE_CAVEAT, ACTION_CSV_HEADER,
  type Role, type Tone, type UsedNumber, type VerdictSentence,
} from "@/lib/next/trust";

const START = 2026;
const END = 2036;
const CUR: CurrencyCode = "SGD";

let passed = 0;
let failed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log(`  ✗ ${name}${detail ? `   [${detail}]` : ""}`);
  }
}

// ---- Independent re-implementations (deliberately not imported from trust.ts) ------------------

function roundTonnesRef(t: number): number {
  const a = Math.abs(t);
  return a >= 1000 ? Math.round(t / 10) * 10 : a >= 10 ? Math.round(t) : Math.round(t * 10) / 10;
}
const numRef = (n: number) => (n === 0 ? 0 : n).toLocaleString("en-SG", { maximumFractionDigits: 1 });

/** Source value for each `field` string a sentence may cite. */
const FIELD: Record<string, (r: ScenarioResult) => number | null> = {
  "summary.cumulativeCO2AvoidedTonnes": (r) => r.summary.cumulativeCO2AvoidedTonnes,
  "−summary.cumulativeCO2AvoidedTonnes": (r) => -r.summary.cumulativeCO2AvoidedTonnes,
  "summary.cumulativeCO2AvoidedLow": (r) => r.summary.cumulativeCO2AvoidedLow,
  "summary.cumulativeCO2AvoidedHigh": (r) => r.summary.cumulativeCO2AvoidedHigh,
  "summary.costPerTonneUsd": (r) => r.summary.costPerTonneUsd,
  "summary.totalCapexUsd": (r) => r.summary.totalCapexUsd,
  "summary.heatExposureReducedPct": (r) => r.summary.heatExposureReducedPct,
  "−summary.heatExposureReducedPct": (r) => -r.summary.heatExposureReducedPct,
  "summary.embodiedCO2Tonnes": (r) => r.summary.embodiedCO2Tonnes,
  "summary.carbonPaybackYear": (r) => r.summary.carbonPaybackYear,
  "summary.tripsShiftedPerDay": (r) => r.summary.tripsShiftedPerDay,
  "endYear − startYear": (r) => r.endYear - r.startYear,
  endYear: (r) => r.endYear,
  baselineCO2Tpy: (r) => r.baselineCO2Tpy,
  "placementWarnings.length": (r) => r.placementWarnings?.length ?? 0,
};

function expectedValue(u: UsedNumber, raw: number): string {
  switch (u.rounding) {
    case "tonnes": return numRef(roundTonnesRef(raw));
    case "money": return formatMoney(raw, CUR);
    case "pct1": return `${Math.abs(Math.round(raw * 10) / 10).toFixed(1)}%`;
    case "int": return u.field.toLowerCase().includes("year") && raw > 1900 ? String(Math.round(raw)) : numRef(Math.round(raw));
    case "ratio1": return raw.toFixed(1);
  }
}

/** Every number token in a sentence: optional minus sign and currency symbol, digits, optional k/M/B, optional %. */
function numbersIn(text: string): string[] {
  return text.match(/(?<![\w.])-?(?:S\$|\$|฿|₫)?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[kMB](?![A-Za-z]))?%?/g) ?? [];
}

const BANNED = [/guarantee/i, /will reduce/i, /proven/i];
const allText = (v: VerdictSentence) => [v.headline, ...v.reasons].join(" ");

/** Minimal RFC 4180 parser (quoted fields, doubled quotes, CRLF or LF records). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", q = false, i = 0, started = false;
  while (i < text.length) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        q = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { q = true; started = true; i++; continue; }
    if (c === ",") { row.push(field); field = ""; started = true; i++; continue; }
    if (c === "\r" && text[i + 1] === "\n") { row.push(field); rows.push(row); row = []; field = ""; started = false; i += 2; continue; }
    if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; started = false; i++; continue; }
    field += c; started = true; i++;
  }
  if (started || field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** The checks that must hold for the sentence of ANY plan. */
function checkTraceable(tag: string, v: VerdictSentence, result: ScenarioResult) {
  const values = new Set(v.used.map((u) => u.value));
  const headNums = numbersIn(v.headline);
  const missing = headNums.filter((n) => !values.has(n));
  check(`${tag}: every number in the headline is listed in "used"`, missing.length === 0, `headline="${v.headline}" missing=${JSON.stringify(missing)}`);
  const reasonMissing = v.reasons.flatMap(numbersIn).filter((n) => !values.has(n));
  check(`${tag}: every number in the reasons is listed in "used"`, reasonMissing.length === 0, JSON.stringify(reasonMissing));

  const bad: string[] = [];
  for (const u of v.used) {
    const get = FIELD[u.field];
    if (!get) { bad.push(`unknown field ${u.field}`); continue; }
    const raw = get(result);
    if (raw === null || raw !== u.raw) { bad.push(`${u.field}: raw ${u.raw} ≠ result ${raw}`); continue; }
    const exp = expectedValue(u, raw);
    if (exp !== u.value) bad.push(`${u.field}: shown ${u.value} ≠ expected ${exp}`);
    if (!allText(v).includes(u.value)) bad.push(`${u.field}: ${u.value} is not in the text`);
  }
  check(`${tag}: each used number equals its result field after the stated rounding`, bad.length === 0, bad.join("; "));
  check(`${tag}: no overclaiming words`, !BANNED.some((re) => re.test(allText(v))), allText(v));
}

async function main() {
  console.log("== HELIOS Next: plain-language and trust layer ==\n");
  const world = await loadBaselineWorld("jurong_east", START);
  const geo = await loadFeasibilityGeo();
  const sim = (mods: WorldModifier[]): ScenarioResult => {
    const r = simulateTimeline(world, mods, START, END, "target_achieved", []);
    // Same placement screen the simulate API attaches (app/api/compass/simulate/route.ts).
    const placementWarnings = mods.flatMap((m) => {
      const fc = placementCheck(m, world, geo);
      return fc.severity === "ok" ? [] : [{ modifierId: m.id, label: m.label, severity: fc.severity as "block" | "review", flags: fc.flags.map((f) => ({ code: f.code, message: f.message, fix: f.fix })) }];
    });
    return { ...r, placementWarnings };
  };

  const CORRIDOR: ModifierGeometry = { type: "LineString", coordinates: [[103.742, 1.333], [103.746, 1.335]] };
  // Same geometry as the red-team gallery's scenarios (lib/compass/redteam/scenarios.ts).
  const OPEN_FIELD: ModifierGeometry = { type: "Point", coordinates: [103.715, 1.315] };
  const TOWER_PATH: ModifierGeometry = { type: "LineString", coordinates: [[103.77777, 1.312503], [103.77857, 1.312503]] };
  const STUB: ModifierGeometry = { type: "LineString", coordinates: [[103.742, 1.333], [103.7423, 1.3331]] };

  const goodMods = [
    buildModifier({ geometry: CORRIDOR, capabilityIds: ["adds_shade"], costTier: "med", builtYear: 2027, label: "Shade trees on the corridor" }),
    buildModifier({ geometry: { type: "Point", coordinates: [103.744, 1.334] }, capabilityIds: ["solar_canopy"], costTier: "med", builtYear: 2027, label: "Solar canopy" }),
  ];
  const badMods = [buildModifier({ geometry: OPEN_FIELD, capabilityIds: ["battery"], costTier: "high", builtYear: 2027 })]; // red-team: standalone_battery
  const towerMods = [buildModifier({ geometry: TOWER_PATH, capabilityIds: ["rain_protection", "adds_shade"], costTier: "high", builtYear: 2027 })]; // red-team: path_through_tower
  const stubMods = [buildModifier({ geometry: STUB, capabilityIds: ["restricts_cars"], costTier: "high", builtYear: 2027 })]; // red-team: gold_plated_car_restriction
  const cycleMods = [buildModifier({ geometry: CORRIDOR, capabilityIds: ["allows_cycling"], costTier: "med", builtYear: 2027 })];

  const rEmpty = sim([]);
  const rGood = sim(goodMods);
  const rBad = sim(badMods);
  const rTower = sim(towerMods);
  const rStub = sim(stubMods);
  const rCycle = sim(cycleMods);

  // ---- (a) empty plan ----
  console.log("empty plan");
  const vEmpty = verdictSentence(rEmpty, [], CUR);
  check("empty plan gives a sentence that says there are no changes", /no changes/i.test(vEmpty.headline) && vEmpty.headline.length > 20, vEmpty.headline);
  check("empty plan does not claim any CO₂ avoided", !/avoid/i.test(vEmpty.headline), vEmpty.headline);
  check("empty plan says 'modelled'", /modelled/.test(vEmpty.headline));
  checkTraceable("empty plan", vEmpty, rEmpty);
  const vNull = verdictSentence(null, [], CUR);
  check("no result at all still gives a sentence, with no numbers", vNull.headline.length > 20 && numbersIn(vNull.headline).length === 0 && vNull.used.length === 0, vNull.headline);
  check("empty plan: no role cards, no action rows, no 'caught' rows", roleView("planner", rEmpty, [], CUR).length === 0 && actionTable(rEmpty, [], CUR).length === 0 && scorecard(rEmpty, []).caught.length === 0);

  // ---- (b) good plan ----
  console.log("\ngood plan (shade trees + solar canopy)");
  const vGood = verdictSentence(rGood, goodMods, CUR);
  console.log(`    "${vGood.headline}"`);
  check("good plan really avoids CO₂ in the engine", rGood.summary.cumulativeCO2AvoidedTonnes > 0 && rGood.summary.costPerTonneUsd !== null);
  check("headline says 'modelled' and 'avoid'", /modelled/.test(vGood.headline) && /avoid/.test(vGood.headline));
  check("headline has the CO₂, the period and the cost per tonne", numbersIn(vGood.headline).length >= 3, JSON.stringify(numbersIn(vGood.headline)));
  check("headline quotes cost per tonne in the chosen currency", vGood.headline.includes(formatMoney(rGood.summary.costPerTonneUsd!, CUR)));
  checkTraceable("good plan", vGood, rGood);
  const clean = !rGood.summary.netNegativeOnCarbon && rGood.summary.heatExposureReducedPct >= 0;
  check("tone matches verdictFor(costPerTonne)", clean && vGood.tone === toneOfVerdict(verdictFor(rGood.summary.costPerTonneUsd)), `tone=${vGood.tone} verdict=${verdictFor(rGood.summary.costPerTonneUsd).verdict} clean=${clean}`);
  check("good plan tone is 'good'", vGood.tone === "good", vGood.tone);
  const usd = verdictSentence(rGood, goodMods, "USD");
  check("currency switch changes the money text only", usd.headline.includes(formatMoney(rGood.summary.costPerTonneUsd!, "USD")) && usd.tone === vGood.tone);

  // ---- (c) deliberately bad plan (red-team: standalone battery) ----
  console.log("\nbad plan (red-team: standalone battery)");
  const vBad = verdictSentence(rBad, badMods, CUR);
  console.log(`    "${vBad.headline}"`);
  checkTraceable("bad plan", vBad, rBad);
  check("bad plan: cost per tonne is null in the engine and the sentence copes", rBad.summary.costPerTonneUsd === null && !/per tonne, which/.test(vBad.headline));
  check("bad plan does not read as good", vBad.tone !== "good", vBad.tone);
  check("bad plan: sentence says the build carbon outweighs what it avoids", /more than it avoids/.test(vBad.headline), vBad.headline);
  check("bad plan: payback beyond the horizon is stated", vBad.reasons.some((r) => r.includes(`not repaid by ${END}`)), vBad.reasons.join(" | "));
  const scBad = scorecard(rBad, badMods);
  check("bad plan: scorecard blocks it as a problem-shift", scBad.caught.some((c) => c.id === "substitution" && c.status === "block"));
  check("bad plan: scorecard flags unrepaid build carbon", scBad.caught.some((c) => c.id === "embodied" && c.status === "flag"));

  console.log("\nbad plan (red-team: path through a tower)");
  const scTower = scorecard(rTower, towerMods);
  check("engine's placement screen blocks it", rTower.placementWarnings?.[0]?.severity === "block");
  check("scorecard shows the placement block", scTower.caught.some((c) => c.id === `place_${towerMods[0].id}` && c.status === "block"));
  check("action table carries the siting flag", actionTable(rTower, towerMods, CUR)[0].flags.startsWith("Cannot be built here"));
  checkTraceable("tower plan", verdictSentence(rTower, towerMods, CUR), rTower);

  console.log("\nbad plan (red-team: gold-plated car restriction)");
  const vStub = verdictSentence(rStub, stubMods, CUR);
  console.log(`    "${vStub.headline}"`);
  checkTraceable("stub plan", vStub, rStub);
  const stubVerdict = verdictFor(rStub.summary.costPerTonneUsd);
  check("tone is never better than verdictFor's", ({ good: 0, warn: 1, bad: 2 } as Record<Tone, number>)[vStub.tone] >= ({ good: 0, warn: 1, bad: 2 } as Record<Tone, number>)[toneOfVerdict(stubVerdict)], `${vStub.tone} vs ${stubVerdict.verdict}`);
  if (stubVerdict.verdict === "POOR_VALUE") {
    check("poor value: tone is 'bad' and the scorecard flags it", vStub.tone === "bad" && scorecard(rStub, stubMods).caught.some((c) => c.id === "poor_value"));
  }

  // ---- heat gets worse (real engine result: a cycling link draws people outdoors) ----
  console.log("\nheat-worse plan (cycling link, no shade)");
  const vCycle = verdictSentence(rCycle, cycleMods, CUR);
  console.log(`    "${vCycle.headline}"`);
  check("engine reports heat exposure rising for this plan", rCycle.summary.heatExposureReducedPct < 0, String(rCycle.summary.heatExposureReducedPct));
  check("sentence says heat gets worse", /worse/.test(vCycle.headline) && !/cooler/.test(vCycle.headline), vCycle.headline);
  check("heat-worse plan is not toned 'good'", vCycle.tone !== "good", vCycle.tone);
  check("scorecard flags heat getting worse", scorecard(rCycle, cycleMods).caught.some((c) => c.id === "heat_worse"));
  checkTraceable("heat-worse plan", vCycle, rCycle);
  check("good plan says cooler, not worse", rGood.summary.heatExposureReducedPct > 0 ? /cooler/.test(vGood.headline) && !/worse/.test(vGood.headline) : !/worse/.test(vGood.headline));

  // ---- negative CO₂ (derived fixture: a real result with the CO₂ fields negated; the engine did not produce it) ----
  console.log("\nnegative CO₂ (derived fixture)");
  const rNeg: ScenarioResult = { ...rGood, summary: { ...rGood.summary, cumulativeCO2AvoidedTonnes: -42.4, cumulativeCO2AvoidedLow: -60, cumulativeCO2AvoidedHigh: -30, costPerTonneUsd: null } };
  const vNeg = verdictSentence(rNeg, goodMods, CUR);
  check("says it adds CO₂, tone 'bad', no cost per tonne", /add about 42 tonnes/.test(vNeg.headline) && vNeg.tone === "bad" && !/per tonne/.test(vNeg.headline), vNeg.headline);
  checkTraceable("negative CO₂", vNeg, rNeg);

  // ---- action table + CSV ----
  console.log("\naction table and CSV");
  const nasty: WorldModifier[] = [
    { ...goodMods[0], id: "n1", label: 'Trees, "big" ones' },
    { ...goodMods[1], id: "n2", label: "Solar\ncanopy, line two" },
    { ...cycleMods[0], id: "n3", label: " padded label " },
    { ...badMods[0], id: "n4", label: 'He said ""hi""\r\nthen left' },
    { ...stubMods[0], id: "n5", label: "" },
  ];
  const rows = actionTable(rGood, nasty, CUR);
  check("one row per change, in order", rows.length === nasty.length && rows.every((r, i) => r.id === nasty[i].id && r.change === nasty[i].label));
  check("good plan: one row per change", actionTable(rGood, goodMods, CUR).length === goodMods.length);
  check("rows carry size, build year, cost, owner, first step, confidence", rows.every((r) => r.size && r.buildYear === 2027 && r.cost && r.owner && r.firstStep && r.confidenceWord));
  check("owner comes from the indicative mapping", rows.every((r) => r.owner === INDICATIVE_OWNER[r.kind]) && rows[0].owner === "NParks" && rows[3].owner === "SP Group / EMA" && rows[1].owner === "Building owner");
  const csv = actionTableCsv(rows);
  const parsed = parseCsv(csv);
  check("CSV has no byte-order mark and uses CRLF", csv.charCodeAt(0) !== 0xfeff && csv.endsWith("\r\n") && !/[^\r]\n/.test(csv.replace(/"(?:[^"]|"")*"/g, "")));
  check("CSV header + one record per row", parsed.length === rows.length + 1 && parsed[0].join("|") === ACTION_CSV_HEADER.join("|"));
  check("every record has the header's field count", parsed.every((r) => r.length === ACTION_CSV_HEADER.length), parsed.map((r) => r.length).join(","));
  check("labels with commas, quotes, newlines and edge spaces round-trip exactly", rows.every((r, i) => parsed[i + 1][0] === r.change), JSON.stringify(parsed.map((r) => r[0])));
  check("all other cells round-trip", rows.every((r, i) => {
    const p = parsed[i + 1];
    return p[1] === r.kindLabel && p[2] === r.size && p[3] === String(r.buildYear) && p[4] === r.cost && p[5] === String(Math.round(r.costUsd)) && p[6] === r.owner && p[7] === r.firstStep && p[8] === r.confidenceWord && p[9] === r.flags;
  }));
  check("empty table is just the header", parseCsv(actionTableCsv([])).length === 1);

  // ---- roles ----
  console.log("\nreading roles");
  const views = Object.fromEntries(ROLES.map((r) => [r.id, roleView(r.id, rGood, goodMods, CUR)])) as Record<Role, ReturnType<typeof roleView>>;
  const order = (r: Role) => views[r].map((c) => c.id).join(">");
  check("three roles: resident, planner, funder", ROLES.map((r) => r.id).join(",") === "resident,planner,funder");
  check("each role has cards with a label, value and explanation", ROLES.every((r) => views[r.id].length >= 4 && views[r.id].every((c) => c.label && c.value && c.explain)));
  check("each role has a different ordering", new Set([order("resident"), order("planner"), order("funder")]).size === 3, `${order("resident")} | ${order("planner")} | ${order("funder")}`);
  check("resident leads with heat then travel", views.resident[0].id === "heat" && views.resident[1].id === "trips");
  check("funder leads with cost per tonne then build cost", views.funder[0].id === "costPerTonne" && views.funder[1].id === "capex");
  check("planner leads with CO₂", views.planner[0].id === "co2");
  check("resident view avoids jargon", !views.resident.some((c) => /person-km|capex|benefit-cost|logsum/i.test(`${c.label} ${c.explain}`)));
  check("role cards: no overclaiming words", !ROLES.some((r) => views[r.id].some((c) => BANNED.some((re) => re.test(`${c.label} ${c.value} ${c.explain}`)))));

  // ---- data tags ----
  console.log("\ndata tags");
  const tags = dataTags(rGood);
  const byLabel = (l: string) => rGood.assumptions.filter((a) => a.label === l).length;
  check("five groups in fixed order", tags.map((t) => t.kind).join(",") === "measured,research,estimate,speculative,policy");
  check("group counts equal counts by confidence label", tags[0].count === byLabel("measured") && tags[1].count === byLabel("literature-derived") && tags[2].count === byLabel("calibrated proxy") && tags[3].count === byLabel("speculative") && tags[4].count === byLabel("policy pathway"), tags.map((t) => t.count).join(","));
  check("every assumption is in exactly one group", tags.reduce((s, t) => s + t.count, 0) === rGood.assumptions.length && rGood.assumptions.length > 0);
  check("no result gives five empty groups", dataTags(null).length === 5 && dataTags(null).every((t) => t.count === 0));

  // ---- engine scorecard vs independent counts ----
  console.log("\nengine scorecard (running the red-team gallery and backtests)");
  const rt = await runRedTeam();
  const bt = await runBacktests();
  const es = engineScorecard({ redteam: rt, backtest: bt });
  let caught = 0, critMissed = 0;
  for (const r of rt.rows) { if (r.status === "caught") caught++; else if (r.critical) critMissed++; }
  let dir = 0, under = 0, inRange = 0, over = 0;
  for (const r of bt.rows) { if (r.direction === "match") dir++; if (r.verdict === "conservative") under++; if (r.verdict === "in-range") inRange++; if (r.verdict === "overshoots") over++; }
  const fileCases = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "backtest_cases.json"), "utf8")).cases.length;
  console.log(`    red-team ${caught}/${rt.rows.length} caught · backtests ${dir}/${bt.rows.length} direction, ${under} under, ${inRange} in range, ${over} over · ${fileCases} cases on file`);
  check("red-team counts equal independent counts", es.redteam?.caught === caught && es.redteam?.total === rt.rows.length && es.redteam?.criticalMissed === critMissed);
  check("red-team counts agree with the gallery's own summary", es.redteam?.caught === rt.summary.caught && es.redteam?.total === rt.summary.total);
  check("backtest counts equal independent counts", es.backtest?.total === bt.rows.length && es.backtest?.directionMatches === dir && es.backtest?.underPredicts === under && es.backtest?.inRange === inRange && es.backtest?.overshoots === over);
  check("backtest case count equals the data file", es.backtestCases === fileCases && bt.rows.length === fileCases);
  check("lines quote exactly those counts", es.lines.some((l) => l.startsWith(`${caught} of ${rt.rows.length} deliberately bad plans`)) && es.lines.some((l) => l.startsWith(`${dir} of ${bt.rows.length} backtests`)), es.lines.join(" | "));
  check("states that backtests under-predict effect size", /under-predict their size/.test(es.sizeCaveat) && es.sizeCaveat === BACKTEST_SIZE_CAVEAT);
  const readme = fs.readFileSync(path.join(process.cwd(), "..", "README.md"), "utf8").replace(/\s+/g, " ");
  check("that statement is the README's own wording", readme.includes(BACKTEST_SIZE_CAVEAT));
  const bare = engineScorecard();
  check("without the reports, counts are omitted, not guessed", bare.redteam === undefined && bare.backtest === undefined && bare.backtestCases === fileCases && !bare.lines.some((l) => /caught|same direction/.test(l)));
  check("links to the evidence page", es.href === "/helio-flow/evidence");
  check("the red-team plans used above are in the gallery", ["standalone_battery", "path_through_tower", "gold_plated_car_restriction"].every((id) => rt.rows.some((r) => r.id === id)));

  // ---- fixed lists, palette ----
  console.log("\nlimits, cannot-see list, palette");
  check("limits list covers forecast, 47 of 55, Jurong East, conservative, compliance, synthetic residents", ["Not a forecast", "47 of", "Jurong East", "conservative", "not legal advice", "synthetic"].every((k) => LIMITS.some((l) => l.text.includes(k))));
  check("cannot-see list covers utilities, land, construction, traffic, residents, flood", ["utilities", "land", "construction", "traffic", "residents", "flood"].every((id) => CANNOT_SEE.some((c) => c.id === id)));
  check("cannot-see list is the same for every plan", scorecard(rGood, goodMods).cannotSee === scorecard(rBad, badMods).cannotSee);
  check("fixed text: no overclaiming words", ![...LIMITS.map((l) => l.text), ...CANNOT_SEE.map((c) => `${c.title} ${c.detail}`), ...es.lines].some((t) => BANNED.some((re) => re.test(t))));
  check("Okabe–Ito palette", Object.values(CB_PALETTE).join(",").toUpperCase() === "#000000,#E69F00,#56B4E9,#009E73,#F0E442,#0072B2,#D55E00,#CC79A7");
  const tones: Tone[] = ["good", "warn", "bad"];
  check("each tone has its own shape and word", new Set(tones.map((t) => toneStyle(t).shape)).size === 3 && new Set(tones.map((t) => toneStyle(t).word)).size === 3);
  check("colour-blind mode changes colour only, from the Okabe–Ito set", tones.every((t) => toneStyle(t, true).shape === toneStyle(t).shape && toneStyle(t, true).word === toneStyle(t).word && toneStyle(t, true).color !== toneStyle(t).color && (Object.values(CB_PALETTE) as string[]).includes(toneStyle(t, true).color)));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) {
    console.log("\nFailures:");
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
