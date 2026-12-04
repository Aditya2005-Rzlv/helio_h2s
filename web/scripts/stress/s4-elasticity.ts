// Item 4 — the engine's implied elasticities (computed, not assumed). Published ranges are added in the report.
// Run: npx tsx scripts/stress/s4-elasticity.ts
import { loadBaselineWorld, landmarks, make, staticEval, cloneWorld, modeShares, lineAlong, edgeEnds, pointGeom, squareAt, mdTable, writeOut, r, MODES, type LL, type WorldState, type CorridorEdge, type Mode } from "./lib";
import mc from "@/data/assumptions/mode_choice.json";
import wd from "@/data/assumptions/world_defaults.json";

const AREAS = ["tampines", "jurong_east", "woodlands", "bukit_timah", "downtown_core"];
type Tot = Record<Mode, number> & { carKm: number };
function tot(w: WorldState): Tot {
  const t: any = { car: 0, bus: 0, mrt: 0, walk: 0, cycle: 0, carKm: 0 };
  for (const e of w.edges) { const s = modeShares(e); for (const m of MODES) t[m] += s[m] * e.totalTripsDaily; t.carKm += s.car * e.totalTripsDaily * e.distKm; }
  return t;
}
function mutate(world: WorldState, f: (e: CorridorEdge) => void): WorldState { const w = cloneWorld(world, 2026); w.edges.forEach(f); return w; }
const el = (q0: number, q1: number, x0: number, x1: number) => Math.log(q1 / q0) / Math.log(x1 / x0);
const RAMP1 = (wd as any).economics.adoption_ramp.value[0] as number;
const CK = (mc as any).cost_per_km_usd, CF = (mc as any).fixed_cost_usd, SP = (mc as any).speed_kmh;

(async () => {
  const E: Record<string, number[]> = {};
  const push = (k: string, v: number) => (E[k] ??= []).push(v);
  const toll: Record<string, number[]> = {};
  const div: Record<string, number[]> = {};
  const infra: (string | number)[][] = [];
  for (const area of AREAS) {
    const world = await loadBaselineWorld(area, 2026);
    const b = tot(world);
    // 1. bus wait +10% (5.8 → 6.38 min) — wait = headway/2, so this is also the headway elasticity
    const w1 = tot(mutate(world, (e) => { e.attrs.busWaitDeltaMin += 0.58; }));
    push("bus trips w.r.t. bus wait time (= headway)", el(b.bus, w1.bus, 1, 1.1));
    push("all public transport (bus+MRT) w.r.t. bus wait time", el(b.bus + b.mrt, w1.bus + w1.mrt, 1, 1.1));
    // where do new bus riders come from when the wait is cut by 3 min everywhere?
    const w3 = tot(mutate(world, (e) => { e.attrs.busWaitDeltaMin -= 3; }));
    const gain = w3.bus - b.bus;
    for (const m of ["mrt", "car", "walk", "cycle"] as Mode[]) (div[m] ??= []).push((b[m] - w3[m]) / gain);
    push("bus trips: % change for −3 min wait (area-wide)", (w3.bus / b.bus - 1) * 100);
    // 2. bus in-vehicle time +10%
    const w2 = tot(mutate(world, (e) => { e.attrs.travelTimeMultiplier.bus = 1.1; }));
    push("bus trips w.r.t. bus in-vehicle time", el(b.bus, w2.bus, 1, 1.1));
    // 2b. bus generalised cost +10% (in-vehicle ×1.1, wait ×1.1, fare ×1.1)
    const w2b = tot(mutate(world, (e) => { e.attrs.travelTimeMultiplier.bus = 1.1; e.attrs.busWaitDeltaMin += 0.58; e.attrs.costMultiplier.bus = 1.1; }));
    push("bus trips w.r.t. bus generalised cost", el(b.bus, w2b.bus, 1, 1.1));
    const w2c = tot(mutate(world, (e) => { e.attrs.costMultiplier.bus = 1.1; }));
    push("bus trips w.r.t. bus fare", el(b.bus, w2c.bus, 1, 1.1));
    // 3. MRT in-vehicle time +10%
    const w3m = tot(mutate(world, (e) => { e.attrs.travelTimeMultiplier.mrt = 1.1; }));
    push("MRT trips w.r.t. MRT in-vehicle time", el(b.mrt, w3m.mrt, 1, 1.1));
    // 4. car money cost +10%
    const w4 = tot(mutate(world, (e) => { e.attrs.costMultiplier.car = 1.1; }));
    push("car trips w.r.t. car money cost", el(b.car, w4.car, 1, 1.1));
    push("car-km w.r.t. car money cost", el(b.carKm, w4.carKm, 1, 1.1));
    push("public transport trips w.r.t. car money cost (cross)", el(b.bus + b.mrt, w4.bus + w4.mrt, 1, 1.1));
    const w4t = tot(mutate(world, (e) => { e.attrs.travelTimeMultiplier.car = 1.1; }));
    push("car trips w.r.t. car in-vehicle time", el(b.car, w4t.car, 1, 1.1));
    // 5. flat per-trip charge (congestion toll), area-wide
    for (const usd of [1, 2, 5, 10, 15]) {
      const wt = tot(mutate(world, (e) => { e.attrs.costMultiplier.car = 1 + usd / (e.distKm * CK.car + CF.car); }));
      (toll[usd] ??= []).push((wt.car / b.car - 1) * 100);
    }
    // the app's congestion zone (+25% car cost) expressed as a toll
    let cst = 0, n = 0; for (const e of world.edges) { const s = modeShares(e).car * e.totalTripsDaily; cst += s * 0.25 * (e.distKm * CK.car + CF.car); n += s; }
    push("app congestion zone (+25%): average charge per car trip, US$", cst / n);
    const wz = tot(mutate(world, (e) => { e.attrs.costMultiplier.car = 1.25; }));
    push("app congestion zone (+25%): % change in car trips inside it (long run)", (wz.car / b.car - 1) * 100);
    // 6. walking w.r.t. shade (+0.45 everywhere, clamped at 1)
    const w6 = tot(mutate(world, (e) => { e.attrs.shadeScore = Math.min(1, e.attrs.shadeScore + 0.45); }));
    push("walk trips: % change for +0.45 shade everywhere", (w6.walk / b.walk - 1) * 100);
    // 7. infrastructure presets on the treated corridors (weight ≥ 0.5), long-run
    const L = landmarks(world);
    const cl = make("cycle_lane", lineAlong(...edgeEnds(world, L.cycleRange[0])), 2026, "cl");
    const sc = staticEval(world, [cl], { minW: 0.5 });
    const upC = (sc.scenAff.trips.cycle / sc.baseAff.trips.cycle - 1) * 100;
    const p: LL = [L.byFoot[0].lng, L.byFoot[0].lat];
    const ms = make("mrt_station", pointGeom(p), 2026, "ms");
    const sm = staticEval(world, [ms], { minW: 0.5 });
    const sh = (t: any, m: Mode) => (t.trips[m] / t.total) * 100;
    const bsMod = make("bus_stop", pointGeom([L.busStops[0].lng, L.busStops[0].lat]), 2026, "bs");
    const sb = staticEval(world, [bsMod], { minW: 0.5 });
    const cw = make("covered_walkway", lineAlong(...edgeEnds(world, L.heat[0])), 2026, "cw");
    const sw = staticEval(world, [cw], { minW: 0.5 });
    infra.push([area, r(upC, 1), r(upC * RAMP1, 1), r((sb.scenAff.trips.bus / sb.baseAff.trips.bus - 1) * 100, 1), r(sh(sm.scenAff, "mrt") - sh(sm.baseAff, "mrt"), 2), r(sh(sm.scenAff, "car") - sh(sm.baseAff, "car"), 2), r((sw.scenAff.trips.walk / sw.baseAff.trips.walk - 1) * 100, 1)]);
  }
  const B = (mc as any).betas;
  const vot = (B.time_per_min.value / B.cost_per_usd.value) * 60;
  const rows = Object.entries(E).map(([k, v]) => [k, r(v[0], 3), `${r(Math.min(...v), 3)} … ${r(Math.max(...v), 3)}`, /%|US\$/.test(k) ? "—" : r(v[0] * RAMP1, 3)]);
  const tollRows = Object.entries(toll).map(([usd, v]) => [`US$${usd}`, r(v[0], 1), `${r(Math.min(...v), 1)} … ${r(Math.max(...v), 1)}`, r(v[0] * RAMP1, 1)]);
  const divRows = Object.entries(div).map(([m, v]) => [m, r(v[0] * 100, 1), `${r(Math.min(...v) * 100, 1)} … ${r(Math.max(...v) * 100, 1)}`]);
  const text = `### Implied elasticities of the engine (item 4)\n\nReproduce: \`npx tsx scripts/stress/s4-elasticity.ts\`\n\nArc elasticities for a +10% change applied to every corridor of the area, mode choice fully adapted ("long run" = the engine's year-10 response). "Year 1" multiplies by the engine's first-year adoption factor (${RAMP1}). Areas: ${AREAS.join(", ")}.\n\n` +
    mdTable(["quantity", "tampines (long run)", "range over 5 areas", "tampines, year 1"], rows) +
    `\n\n#### Flat per-trip road charge, area-wide: % change in car trips\n\n` + mdTable(["charge per car trip", "tampines, long run %", "range over 5 areas %", "tampines, year 1 %"], tollRows) +
    `\n\n#### Where the new bus riders come from when the bus wait is cut 3 minutes (share of the bus gain)\n\n` + mdTable(["taken from", "tampines %", "range over 5 areas %"], divRows) +
    `\n\n#### Built changes, measured on the treated corridors (weight ≥ 0.5), long run\n\n` + mdTable(["area", "cycle lane: cycling +% (long run)", "cycle lane: cycling +% (year 1)", "bus stop: bus trips +%", "MRT station preset: MRT share change, pp", "MRT station preset: car share change, pp", "covered walkway: walking +%"], infra) +
    `\n\n#### Structural constants\n\n` + mdTable(["constant", "value"], [["value of time implied by β_time/β_cost", `US$${r(vot, 1)}/hour`], ["weight of one minute of waiting vs one minute in vehicle", "1.0 (same β for both)"], ["long-run ÷ first-year response (adoption ramp)", r(1 / RAMP1, 1)], ["years to reach 50% of long-run response", ((wd as any).economics.adoption_ramp.value as number[]).findIndex((x) => x >= 0.5) + 1], ["bus speed / MRT speed / car speed km/h", `${SP.bus} / ${SP.mrt} / ${SP.car}`]]) + "\n";
  await writeOut("s4-elasticity", text, { E, toll, div, infra, vot });
})();
