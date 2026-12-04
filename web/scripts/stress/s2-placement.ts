// Item 2 — placement sensitivity: does WHERE a change is put matter, and through what?
// Run: npx tsx scripts/stress/s2-placement.ts
import { loadBaselineWorld, landmarks, make, staticEval, headline, lineAlong, edgeEnds, pointGeom, mdTable, writeOut, r, mulberry32, affectedEdgeWeights, modeShares, type LL, type WorldState, type WorldModifier, type CorridorEdge } from "./lib";

const AREAS = ["tampines", "woodlands", "jurong_east", "bedok", "downtown_core", "bukit_timah", "marine_parade", "clementi", "lim_chu_kang"];
const KM_LAT = 111.32;

/** A point with no stop within 400 m (the engine's catchment), but within 1 km of one — a real service gap. */
function gapPoint(world: WorldState): { p: LL; nearestKm: number } | null {
  const stops = world.nodes.filter((n) => n.type !== "building");
  const lats = stops.map((s) => s.lat), lngs = stops.map((s) => s.lng);
  const [la0, la1, ln0, ln1] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
  const kmLng = KM_LAT * Math.cos((la0 * Math.PI) / 180);
  let best: { p: LL; nearestKm: number } | null = null;
  for (let la = la0; la <= la1; la += 0.1 / KM_LAT) for (let ln = ln0; ln <= ln1; ln += 0.1 / kmLng) {
    let d = Infinity;
    for (const s of stops) d = Math.min(d, Math.hypot((s.lat - la) * KM_LAT, (s.lng - ln) * kmLng));
    if (d > 0.45 && d <= 1.0 && (!best || d > best.nearestKm)) best = { p: [ln, la], nearestKm: d };
  }
  return best;
}

function rel(world: WorldState, mods: WorldModifier[], mode: "bus" | "cycle") {
  const e = staticEval(world, mods, { minW: 0.3 });
  return {
    newTrips: e.scen.trips[mode] - e.base.trips[mode],
    carOff: e.base.trips.car - e.scen.trips.car,
    upliftAffectedPct: e.baseAff.trips[mode] > 0 ? ((e.scenAff.trips[mode] - e.baseAff.trips[mode]) / e.baseAff.trips[mode]) * 100 : 0,
    affTrips: e.baseAff.total, affEdges: e.affectedEdges,
  };
}
function r2(x: number[], y: number[]) {
  const n = x.length, mx = x.reduce((a, b) => a + b, 0) / n, my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxx > 0 && syy > 0 ? (sxy * sxy) / (sxx * syy) : NaN;
}

(async () => {
  const busRows: any[] = [], cycRows: any[] = [], r2Rows: any[] = [], upl: number[] = [], uplC: number[] = [];
  const json: any = {};
  for (const area of AREAS) {
    const world = await loadBaselineWorld(area, 2026);
    const L = landmarks(world);
    const p = (n: { lng: number; lat: number }): LL => [n.lng, n.lat];
    const bs = L.busStops;
    const sites: [string, LL | null][] = [["busiest stop", p(bs[0])], ["median stop", p(bs[Math.floor(bs.length / 2)])], ["quietest stop", p(bs[bs.length - 1])]];
    const gap = gapPoint(world);
    sites.push([`service gap (nearest stop ${gap ? Math.round(gap.nearestKm * 1000) : "?"} m away)`, gap ? gap.p : null]);
    for (const [label, pt] of sites) {
      if (!pt) { busRows.push([area, label, "no gap found", "", "", "", "", "", ""]); continue; }
      const mod = make("bus_stop", pointGeom(pt), 2026, "bs");
      const h = headline(world, [mod]);
      const s = rel(world, [mod], "bus");
      if (s.affEdges > 0) upl.push(s.upliftAffectedPct);
      busRows.push([area, label, r(s.affTrips, 0), r(s.newTrips, 0), r(s.carOff, 0), h.co2, h.costPerT, h.bcr, s.affEdges ? r(s.upliftAffectedPct, 1) : "—"]);
    }
    // 1 km cycle lane centred on: the busiest cycle-range corridor, the median one, the quietest one
    const cr = L.cycleRange;
    if (cr.length >= 3) {
      for (const [label, e] of [["busiest cycle-range corridor", cr[0]], ["median corridor", cr[Math.floor(cr.length / 2)]], ["quietest corridor", cr[cr.length - 1]]] as [string, CorridorEdge][]) {
        const mod = make("cycle_lane", lineAlong(...edgeEnds(world, e), 1), 2026, "cl");
        const h = headline(world, [mod]);
        const s = rel(world, [mod], "cycle");
        if (s.affEdges > 0) uplC.push(s.upliftAffectedPct);
        cycRows.push([area, label, r(s.affTrips, 0), r(s.newTrips, 1), r(s.carOff, 1), h.co2, h.costPerT, h.bcr, s.affEdges ? r(s.upliftAffectedPct, 1) : "—"]);
      }
    }
    // How much of the result is explained by "trips already inside the catchment"? 40 random stops (seeded).
    const rnd = mulberry32(20261130 + AREAS.indexOf(area));
    const xs: number[] = [], ys: number[] = [], xb: number[] = [];
    const n = Math.min(40, bs.length);
    const pool = [...bs];
    for (let i = 0; i < n; i++) {
      const nd = pool.splice(Math.floor(rnd() * pool.length), 1)[0];
      const mod = make("bus_stop", pointGeom(p(nd)), 2026, "rs");
      const w = affectedEdgeWeights(world, mod);
      let wt = 0, wb = 0;
      for (const e of world.edges) { const k = w.get(e.id); if (k) { wt += k * e.totalTripsDaily; wb += k * e.totalTripsDaily * modeShares(e).bus; } }
      const s = staticEval(world, [mod]);
      xs.push(wt); xb.push(wb); ys.push(s.scen.trips.bus - s.base.trips.bus);
    }
    const ratio = ys.map((y, i) => (xs[i] > 0 ? y / xs[i] : NaN)).filter(Number.isFinite);
    const mean = ratio.reduce((a, b) => a + b, 0) / ratio.length;
    const sd = Math.sqrt(ratio.reduce((a, b) => a + (b - mean) ** 2, 0) / ratio.length);
    r2Rows.push([area, n, r(r2(xs, ys), 3), r(r2(xb, ys), 3), r(mean * 100, 2), r((sd / mean) * 100, 1), r(Math.max(...ys) / Math.max(1e-9, Math.min(...ys.filter((y) => y > 0))), 0)]);
    json[area] = { xs, xb, ys };
  }
  const cv = (a: number[]) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return { mean: m, min: Math.min(...a), max: Math.max(...a), cv: Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length) / m }; };
  const cb = cv(upl), cc = cv(uplC);
  const text = `### Placement sensitivity\n\nReproduce: \`npx tsx scripts/stress/s2-placement.ts\`\n\n#### Same bus stop (bus wait −3 min, US$80k), four sites per area\n\n` +
    mdTable(["area", "site", "trips/day already in catchment (w≥0.3)", "long-run new bus trips/day", "long-run car trips removed/day", "10-yr CO2 t", "US$/t", "BCR", "bus uplift on affected corridors %"], busRows) +
    `\n\nRelative bus uplift on the affected corridors across all sites with any effect: mean ${r(cb.mean, 1)}%, min ${r(cb.min, 1)}%, max ${r(cb.max, 1)}%, coefficient of variation ${r(cb.cv * 100, 1)}%.\n\n#### Same 1 km cycle lane, three sites per area\n\n` +
    mdTable(["area", "site", "trips/day in catchment (w≥0.3)", "long-run new cycle trips/day", "car trips removed/day", "10-yr CO2 t", "US$/t", "BCR", "cycle uplift on affected corridors %"], cycRows) +
    `\n\nRelative cycle uplift on affected corridors: mean ${r(cc.mean, 1)}%, min ${r(cc.min, 1)}%, max ${r(cc.max, 1)}%, coefficient of variation ${r(cc.cv * 100, 1)}%.\n\n#### Is the bus-stop result just "existing trips in the catchment × a constant"? (40 random existing stops per area, seed 20261130+i)\n\n` +
    mdTable(["area", "stops sampled", "R² (new bus trips vs weighted trips in catchment)", "R² (vs weighted existing BUS trips in catchment)", "new bus trips per 100 weighted catchment trips (mean)", "CV of that ratio %", "best ÷ worst site"], r2Rows) + "\n";
  await writeOut("s2-placement", text, json);
})();
