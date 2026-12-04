// Items 3 and 8 — conservation / sanity checks, and extreme or absurd inputs.
// Run: npx tsx scripts/stress/s3-sanity-extremes.ts
import { loadBaselineWorld, landmarks, make, scaleEffects, staticEval, headline, candidatePlans, lineAlong, edgeEnds, pointGeom, squareAt, mdTable, writeOut, r, MODES, modeShares, simulateTimeline, cloneWorld, spearman, START, END, type LL, type WorldState, type WorldModifier, type Shock, type CorridorEdge } from "./lib";
import { suggestModifiers } from "@/lib/compass/optimizer/suggestModifiers";
import { DISTRICT_BUDGET_USD } from "@/lib/compass/finance/intervention";

const rows: (string | number)[][] = [];
const check = (name: string, ok: boolean, detail: string) => rows.push([name, ok ? "PASS" : "FAIL", detail]);
const finiteDeep = (o: any): boolean => {
  if (typeof o === "number") return Number.isFinite(o);
  if (o === null || o === undefined) return true;
  if (typeof o !== "object") return true;
  return Object.values(o).every(finiteDeep);
};

(async () => {
  // ---------- item 3: conservation and sanity ----------
  let maxSumErr = 0, minShare = 1, maxTripErr = 0, maxRoundErr = 0, negCo2 = 0, baseChanged = 0;
  for (const area of ["tampines", "jurong_east", "marine_parade", "lim_chu_kang"]) {
    const world = await loadBaselineWorld(area, 2026);
    const plans = candidatePlans(world);
    const all = plans.flatMap((p) => p.mods);
    const ev = staticEval(world, all);
    for (const w of [ev.baseWorld, ev.scenWorld]) for (const e of w.edges) {
      const s = modeShares(e);
      const sum = MODES.reduce((a, m) => a + s[m], 0);
      maxSumErr = Math.max(maxSumErr, Math.abs(sum - 1));
      for (const m of MODES) minShare = Math.min(minShare, s[m]);
    }
    for (const t of [ev.base, ev.scen]) maxTripErr = Math.max(maxTripErr, Math.abs(MODES.reduce((a, m) => a + t.trips[m], 0) - t.total) / Math.max(1, t.total));
    const none = simulateTimeline(world, [], START, END);
    const withAll = simulateTimeline(world, all, START, END);
    for (const y of withAll.timeline) {
      maxRoundErr = Math.max(maxRoundErr, Math.abs(MODES.reduce((a, m) => a + y.modeShare[m], 0) - 1));
      if (y.transportCO2Tonnes < 0) negCo2++;
    }
    if (JSON.stringify(none.baselineTimeline) !== JSON.stringify(withAll.baselineTimeline)) baseChanged++;
  }
  check("Mode shares sum to 1 on every corridor (4 areas, with and without all 12 plans)", maxSumErr < 1e-9, `max |sum−1| = ${maxSumErr.toExponential(2)}`);
  check("No negative mode share", minShare >= 0, `smallest share = ${minShare.toExponential(2)}`);
  check("Trips conserved (Σ trips by mode = total trips)", maxTripErr < 1e-9, `max relative error = ${maxTripErr.toExponential(2)}`);
  check("Published (rounded) yearly mode shares sum to 1", maxRoundErr <= 0.0021, `max |sum−1| after 3-dp rounding = ${r(maxRoundErr, 4)}`);
  check("No negative yearly transport CO2", negCo2 === 0, `${negCo2} negative years`);
  check("Baseline timeline is unchanged by adding modifiers", baseChanged === 0, `${baseChanged} of 4 areas differ`);

  const world = await loadBaselineWorld("tampines", 2026);
  const L = landmarks(world);
  const p = (n: { lng: number; lat: number }): LL => [n.lng, n.lat];
  const plans = candidatePlans(world);
  const e1 = L.byTrips[0];
  const none = headline(world, []);
  check("Empty plan gives exactly zero", none.co2 === 0 && none.tripsShifted === 0 && none.heatPct === 0 && none.welfarePv === 0, `CO2 ${none.co2}, trips ${none.tripsShifted}, heat ${none.heatPct}, welfare ${none.welfarePv}`);
  // zero-size change of every kind: effects scaled to 0
  let zeroBad = 0;
  for (const pl of plans) { const h = headline(world, pl.mods.map((m) => scaleEffects(m, 0))); if (h.co2 !== 0 || h.tripsShifted !== 0 || h.heatPct !== 0) zeroBad++; }
  check("Zero-strength change of every kind leaves the result at baseline", zeroBad === 0, `${zeroBad} of ${plans.length} kinds moved the result`);
  const far = headline(world, [make("cycle_lane", lineAlong([104.5, 1.9], [104.51, 1.9]), 2026, "far"), make("bus_stop", pointGeom([104.5, 1.9]), 2026, "far2")]);
  check("A change 60+ km away has no effect", far.co2 === 0 && far.tripsShifted === 0, `CO2 ${far.co2}, trips ${far.tripsShifted}`);
  // determinism
  const a = JSON.stringify(simulateTimeline(world, plans.flatMap((x) => x.mods), START, END).summary);
  const b = JSON.stringify(simulateTimeline(world, plans.flatMap((x) => x.mods), START, END).summary);
  check("Identical inputs give identical outputs (same process, run twice)", a === b, a === b ? "byte-identical summary" : "DIFFERENT");
  const rev = JSON.stringify(simulateTimeline(world, plans.flatMap((x) => x.mods).reverse(), START, END).summary.cumulativeCO2AvoidedTonnes);
  const fwd = JSON.stringify(simulateTimeline(world, plans.flatMap((x) => x.mods), START, END).summary.cumulativeCO2AvoidedTonnes);
  check("Order of changes in a plan does not matter", rev === fwd, `CO2 forward ${fwd} vs reversed ${rev}`);

  // zero-LENGTH and tiny geometry: does size reach zero effect smoothly?
  const [ea, eb] = edgeEnds(world, L.cycleRange[0]);
  const lane = (km: number) => make("cycle_lane", lineAlong(ea, eb, km), 2026, "tiny");
  const s1km = staticEval(world, [lane(1)]), s1m = staticEval(world, [lane(0.001)]), s10m = staticEval(world, [lane(0.01)]);
  const d = (s: ReturnType<typeof staticEval>) => s.scen.trips.cycle - s.base.trips.cycle;
  const h1m = headline(world, [lane(0.001)]), h1km = headline(world, [lane(1)]);
  check("A 1-metre cycle lane has ≈ no effect", d(s1m) / d(s1km) < 0.02, `1 m lane gives ${r((d(s1m) / d(s1km)) * 100, 1)}% of the new cycle trips of a 1 km lane (${r(d(s1m), 1)} vs ${r(d(s1km), 1)} trips/day); 10 m lane ${r((d(s10m) / d(s1km)) * 100, 1)}%. Headline: 1 m lane ${h1m.co2} t CO2 at capex US$${h1m.capex.toLocaleString("en-US")}; 1 km lane ${h1km.co2} t at US$${h1km.capex.toLocaleString("en-US")}`);
  // split invariance and duplicate
  const [ba, bb] = edgeEnds(world, e1);
  const whole = make("bus_priority", lineAlong(ba, bb, 2), 2026, "whole");
  const g = (whole.geometry as any).coordinates as LL[];
  const mid: LL = [(g[0][0] + g[1][0]) / 2, (g[0][1] + g[1][1]) / 2];
  const halves = [make("bus_priority", { type: "LineString", coordinates: [g[0], mid] }, 2026, "h1"), make("bus_priority", { type: "LineString", coordinates: [mid, g[1]] }, 2026, "h2")];
  const db = (m: WorldModifier[]) => { const s = staticEval(world, m); return s.scen.trips.bus - s.base.trips.bus; };
  const ratioSplit = db(halves) / db([whole]);
  check("Drawing one 2 km bus-priority line as two 1 km halves gives the same answer", Math.abs(ratioSplit - 1) < 0.05, `two halves ÷ one line = ${r(ratioSplit, 2)} (new bus trips ${r(db(halves), 0)} vs ${r(db([whole]), 0)})`);
  const dup = db([whole, { ...whole, id: "dup" }]) / db([whole]);
  check("Drawing the same line twice does not double the benefit", dup < 1.2, `duplicate ÷ single = ${r(dup, 2)}`);
  // single-corridor threshold cliffs
  const long = world.edges.find((e) => e.distKm > 6.3 && e.distKm < 6.6) ?? world.edges.find((e) => e.distKm > 6)!;
  const cyc = (ext: number) => { const e2: CorridorEdge = { ...long, attrs: { ...long.attrs, cycleMaxKmExtension: ext } }; return modeShares(e2).cycle; };
  const need = long.distKm - 6;
  const jump = cyc(need + 0.001) / cyc(need - 0.001);
  check("Cycling on one corridor responds smoothly to reach extension (no cliff)", jump < 2, `corridor ${r(long.distKm, 2)} km: cycle share ${(cyc(need - 0.001) * 100).toFixed(4)}% → ${(cyc(need + 0.001) * 100).toFixed(3)}% when the extension crosses ${r(need, 2)} km (×${r(jump, 0)})`);
  const mkE = (km: number): CorridorEdge => ({ ...world.edges[0], distKm: km });
  const wj = modeShares(mkE(2.199)).walk / modeShares(mkE(2.201)).walk;
  check("Walking share is continuous in trip length (baseline)", wj < 2, `walk share at 2.199 km ÷ at 2.201 km = ×${r(wj, 0)} (hard 2.2 km cut-off, penalty −6 utility)`);
  // bus wait floor
  const bw = (dlt: number) => { const e2: CorridorEdge = { ...e1, attrs: { ...e1.attrs, busWaitDeltaMin: dlt } }; return modeShares(e2).bus; };
  check("Bus share keeps responding to wait cuts beyond −4.8 min", bw(-9) > bw(-4.8) + 1e-9, `bus share at −3: ${r(bw(-3), 4)}, −4.8: ${r(bw(-4.8), 4)}, −6: ${r(bw(-6), 4)}, −9: ${r(bw(-9), 4)} (wait floored at 1 min: baseline wait is 5.8)`);
  // "heat reduced" sign for active-travel changes
  const hc = headline(world, plans.find((x) => x.name.startsWith("cycle_lane"))!.mods), hw = headline(world, plans.find((x) => x.name.startsWith("covered_walkway"))!.mods);
  check("A cycle lane / covered walkway never shows as making heat WORSE", hc.heatPct >= 0 && hw.heatPct >= 0, `headline 'heat exposure reduced' = ${hc.heatPct}% (cycle lane), ${hw.heatPct}% (covered walkway): the index counts every new walker/cyclist as extra exposure`);
  // sign of welfare / BCR for restrictions
  const hz = headline(world, plans.find((x) => x.name.startsWith("congestion"))!.mods), hb = headline(world, plans.find((x) => x.name.startsWith("bus_stop"))!.mods);
  check("Benefit–cost ratios stay in a believable range (−5 … 50)", [hz.bcr!, hb.bcr!].every((x) => x > -5 && x < 50), `bus stop BCR ${hb.bcr} (welfare PV US$${hb.welfarePv.toLocaleString("en-US")} on US$80k); congestion zone BCR ${hz.bcr} (welfare PV US$${hz.welfarePv.toLocaleString("en-US")}; toll revenue not counted)`);

  // ---------- item 8: extremes ----------
  const xr: (string | number | null)[][] = [];
  const base10 = simulateTimeline(world, [], START, END).timeline.reduce((s, y) => s + y.transportCO2Tonnes, 0);
  const pt = pointGeom(p(L.byFoot[0]));
  const big = squareAt(p(L.byFoot[0]), 60);
  const mk = (id: string, geometry: any, effects: WorldModifier["effects"], capexUsd = 100_000): WorldModifier => ({ id, label: id, geometry, effects, economics: { capexUsd, annualOpexUsd: 0, lifetimeYears: 15 }, metadata: { createdBy: "user", confidence: "speculative", builtYear: START } });
  const X: [string, WorldModifier[]][] = [
    ["bus wait −1,000,000 min (whole area)", [mk("x1", big, { busWaitDeltaMin: -1e6 })]],
    ["bus wait +1,000,000 min", [mk("x2", big, { busWaitDeltaMin: 1e6 })]],
    ["car cost ×1,000,000", [mk("x3", big, { costMultiplier: { car: 1e6 } })]],
    ["car cost ×0 (free driving)", [mk("x4", big, { costMultiplier: { car: 0 } })]],
    ["car cost ×−5 (negative price)", [mk("x5", big, { costMultiplier: { car: -5 } })]],
    ["MRT time ×0 (teleport)", [mk("x6", big, { travelTimeMultiplier: { mrt: 0 } })]],
    ["MRT time ×−1 (negative time)", [mk("x7", big, { travelTimeMultiplier: { mrt: -1 } })]],
    ["shade +100", [mk("x8", big, { shadeDelta: 100 })]],
    ["shade −100 (remove all shade)", [mk("x9", big, { shadeDelta: -100 })]],
    ["cycle reach +1e9 km", [mk("x10", big, { cycleMaxKmExtension: 1e9 })]],
    ["cycle comfort +1e6", [mk("x11", big, { comfortDelta: { cycle: 1e6 } })]],
    ["car penalty +10,000 min", [mk("x12", big, { carTimePenaltyMin: 1e4 })]],
    ["solar 1e15 kWh/yr", [mk("x13", pt, { solarAnnualKWhDelta: 1e15 })]],
    ["EV charging 1e9 kW", [mk("x14", pt, { chargingCapacityKWDelta: 1e9 })]],
    ["NaN bus wait", [mk("x15", big, { busWaitDeltaMin: NaN })]],
    ["Infinity car penalty", [mk("x16", big, { carTimePenaltyMin: Infinity })]],
    ["capex 0", [mk("x17", pt, { busWaitDeltaMin: -3 }, 0)]],
    ["capex −1,000,000", [mk("x18", pt, { busWaitDeltaMin: -3 }, -1e6)]],
    ["10,000 km cycle lane", [make("cycle_lane", lineAlong([103.0, 1.35], [104.9, 1.35], 10000), 2026, "x19")]],
    ["500 bus stops on one spot", Array.from({ length: 500 }, (_, i) => make("bus_stop", pt, 2026, `x20_${i}`))],
    ["all 12 candidate plans ×10 strength", plans.flatMap((x) => x.mods.map((m) => scaleEffects(m, 10)))],
  ];
  for (const [name, mods] of X) {
    let res: any, err = "";
    try { res = simulateTimeline(world, mods, START, END); } catch (e: any) { err = String(e?.message ?? e).slice(0, 60); }
    if (!res) { xr.push([name, "THROWS", err, "", "", "", ""]); continue; }
    const s = res.summary, last = res.timeline[res.timeline.length - 1];
    const fin = finiteDeep(res.timeline) && finiteDeep({ a: s.cumulativeCO2AvoidedTonnes, b: s.socialNpvUsd, c: s.userBenefitPvUsd, d: s.heatExposureReducedPct });
    const shareOk = MODES.every((m) => last.modeShare[m] >= 0 && last.modeShare[m] <= 1);
    xr.push([name, fin ? "finite" : "NaN/∞ in output", shareOk ? "valid" : "INVALID", s.cumulativeCO2AvoidedTonnes, r((s.cumulativeCO2AvoidedTonnes / base10) * 100, 1) + "%", `${last.modeShare.car}/${last.modeShare.bus}/${last.modeShare.mrt}/${last.modeShare.walk}/${last.modeShare.cycle}`, s.benefitCostRatio ?? "null"]);
  }

  // thin-data areas
  const tr: (string | number | null)[][] = [];
  for (const area of ["lim_chu_kang", "southern_islands", "mandai", "boon_lay", "newton", "river_valley", "paya_lebar"]) {
    const w = await loadBaselineWorld(area, 2026);
    const trips = w.edges.reduce((s, e) => s + e.totalTripsDaily, 0);
    let opt: any = null, err = "";
    try { opt = suggestModifiers(w, { budgetUsd: DISTRICT_BUDGET_USD, startYear: START, endYear: END, pathway: "target_achieved", shocks: [], evSites: [], existingModifierIds: [] }); } catch (e: any) { err = String(e?.message ?? e).slice(0, 80); }
    let bs: any = null;
    try { const Lw = landmarks(w); bs = headline(w, [make("bus_stop", pointGeom([Lw.byFoot[0].lng, Lw.byFoot[0].lat]), 2026, "thin")]); } catch (e: any) { err += " | bus_stop: " + String(e?.message ?? e).slice(0, 60); }
    tr.push([area, w.edges.length, r(trips, 0), opt ? opt.considered : "THROWS", opt?.package ? opt.package.ids.length : 0, opt?.package ? opt.package.cumulativeCO2AvoidedTonnes : "—", opt?.package ? opt.package.capexUsd : "—", opt?.package?.costPerTonneUsd ?? "—", bs ? bs.co2 : "—", bs ? bs.bcr : "—", err || "—"]);
  }

  // 30-year horizon
  const mods30 = plans.filter((x) => /bus_stop|cycle_lane|solar|ev_hub/.test(x.name)).flatMap((x) => x.mods);
  const r30 = simulateTimeline(world, mods30, 2026, 2056);
  const r10 = simulateTimeline(world, mods30, 2026, 2036);
  const y = (yr: number) => r30.timeline.find((t) => t.year === yr)!;
  const hr = [[2026, 2030, 2036, 2037, 2046, 2056].map(String), [2026, 2030, 2036, 2037, 2046, 2056].map((yr) => y(yr).annualCO2AvoidedTonnes), [2026, 2030, 2036, 2037, 2046, 2056].map((yr) => r30.baselineTimeline.find((t) => t.year === yr)!.transportCO2Tonnes)];
  const flat = y(2037).annualCO2AvoidedTonnes === y(2056).annualCO2AvoidedTonnes;
  check("30-year run stays finite", finiteDeep(r30.timeline), `cumulative ${r30.summary.cumulativeCO2AvoidedTonnes} t over 30 yr vs ${r10.summary.cumulativeCO2AvoidedTonnes} t over 10 yr`);
  check("30-year run keeps evolving after 2036 (demand, fleet, grid, asset life)", !flat, `annual avoided 2037 = ${y(2037).annualCO2AvoidedTonnes} t, 2056 = ${y(2056).annualCO2AvoidedTonnes} t; baseline transport CO2 2037 = ${hr[2][3]}, 2056 = ${hr[2][5]} (frozen: no growth, no fleet change, 15-year assets never wear out)`);

  // all shocks at once, at the maximum the API accepts
  const shocks: Shock[] = [
    { type: "heatwave", startYear: 2026, durationYears: 11, severity: 1 }, { type: "heavy_rain", startYear: 2026, durationYears: 11, severity: 1 },
    { type: "oil_price_spike", startYear: 2026, durationYears: 11, carCostIncreasePct: 200 }, { type: "pandemic", startYear: 2026, durationYears: 11, demandDropPct: 95, recoveryYears: 10 },
    { type: "grid_carbon_spike", startYear: 2026, durationYears: 11, gridFactorMultiplier: 3 }, { type: "mrt_loop_closure", startYear: 2026, durationYears: 11, mrtSpeedupPct: 50 },
    { type: "haze", startYear: 2026, durationYears: 11, psi: 500, daysPerYear: 180 },
  ];
  const co2None = plans.map((x) => headline(world, x.mods).co2);
  const hsAll = plans.map((x) => headline(world, x.mods, { shocks }));
  const co2All = hsAll.map((h) => h.co2);
  const allFinite = hsAll.every((h) => finiteDeep(h));
  check("All seven shocks at maximum severity for 11 years: outputs stay finite", allFinite, `plan CO2 range ${Math.min(...co2All)} … ${Math.max(...co2All)} t`);
  const rho = spearman(co2None, co2All);
  const sr = plans.map((x, i) => [x.name, co2None[i], co2All[i]]);

  const text = `### Conservation and sanity (item 3) + extremes (item 8)\n\nReproduce: \`npx tsx scripts/stress/s3-sanity-extremes.ts\`\n\n` + mdTable(["check", "result", "detail"], rows) +
    `\n\n#### Absurd inputs (Tampines; engine called directly, as the /api/compass/simulate route does not range-check effect values)\n\n10-year baseline transport CO2 for the area: ${r(base10, 0)} t.\n\n` +
    mdTable(["input", "numbers", "final shares", "10-yr CO2 avoided t", "as % of all baseline transport CO2", "final car/bus/mrt/walk/cycle", "BCR"], xr) +
    `\n\n#### Thin-data areas — what the optimiser recommends\n\n` + mdTable(["area", "corridors", "trips/day in model", "candidates", "picked", "package CO2 t (10 yr)", "package capex US$", "US$/t", "bus stop at busiest stop: CO2 t", "its BCR", "errors"], tr) +
    `\n\n#### 30-year horizon (bus stop + cycle lane + solar + EV hub, Tampines)\n\n` + mdTable(["year", ...hr[0].map(String)], [["annual CO2 avoided t", ...hr[1]], ["baseline transport CO2 t", ...hr[2]]]) +
    `\n\n#### All seven shocks at once (max severity the API accepts, all 11 years) — do the plans keep their order?\n\nSpearman rank correlation of the 12 plans by 10-yr CO2, shocks vs none: **${r(rho, 2)}**\n\n` + mdTable(["plan", "CO2 t, no shocks", "CO2 t, all shocks"], sr) + "\n";
  await writeOut("s3-sanity-extremes", text, { rows, xr, tr });
})();
