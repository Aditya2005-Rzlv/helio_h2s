// Item 1 — direction and dose-response for every change kind.
// Run: npx tsx scripts/stress/s1-dose.ts [area=tampines]
import { loadBaselineWorld, landmarks, make, scaleEffects, staticEval, headline, lineAlong, edgeEnds, pointGeom, squareAt, mdTable, writeOut, r, type WorldModifier, type ModifierGeometry, type Mode, type LL, type WorldState } from "./lib";

const AREA = process.argv[2] ?? "tampines";
type Spec = { kind: string; shape: "line" | "point" | "zone"; site: "bus" | "cycle" | "heat" | "node"; target: Mode | null; sign: 1 | -1 };
const SPECS: Spec[] = [
  { kind: "bus_stop", shape: "point", site: "bus", target: "bus", sign: 1 },
  { kind: "bus_priority", shape: "line", site: "bus", target: "bus", sign: 1 },
  { kind: "mrt_station", shape: "point", site: "node", target: "mrt", sign: 1 },
  { kind: "cycle_lane", shape: "line", site: "cycle", target: "cycle", sign: 1 },
  { kind: "link_bridge", shape: "line", site: "cycle", target: "cycle", sign: 1 },
  { kind: "mobility_hub", shape: "point", site: "node", target: "cycle", sign: 1 },
  { kind: "trees", shape: "line", site: "heat", target: "walk", sign: 1 },
  { kind: "covered_walkway", shape: "line", site: "heat", target: "walk", sign: 1 },
  { kind: "walk_link", shape: "line", site: "heat", target: "walk", sign: 1 },
  { kind: "car_free", shape: "line", site: "bus", target: "car", sign: -1 },
  { kind: "road_to_green", shape: "line", site: "bus", target: "car", sign: -1 },
  { kind: "congestion_zone", shape: "zone", site: "node", target: "car", sign: -1 },
  { kind: "solar", shape: "point", site: "node", target: null, sign: 1 },
  { kind: "ev_charging", shape: "point", site: "node", target: null, sign: 1 },
  { kind: "battery", shape: "point", site: "node", target: null, sign: 1 },
  { kind: "rooftop_farm", shape: "zone", site: "node", target: null, sign: 1 },
  { kind: "new_road", shape: "line", site: "bus", target: null, sign: 1 },
];

function analyse(xs: number[], ys: number[]) {
  // ys = signed response in the EXPECTED direction (positive = right way)
  const d = ys.slice(1).map((y, i) => y - ys[i]);
  const tol = 1e-6 * Math.max(1, ...ys.map(Math.abs));
  const wrongSign = ys.some((y) => y < -tol);
  const nonMono = d.filter((x) => x < -tol).length;
  const nz = d.map(Math.abs).filter((x) => x > tol).sort((a, b) => a - b);
  const med = nz.length ? nz[Math.floor(nz.length / 2)] : 0;
  const maxStep = nz.length ? nz[nz.length - 1] : 0;
  const iMax = d.findIndex((x) => Math.abs(x) === maxStep);
  let i = d.length;
  while (i > 0 && Math.abs(d[i - 1]) <= tol) i--;
  return { wrongSign, nonMono, cliff: med > 0 ? maxStep / med : 0, cliffAt: iMax >= 0 ? xs[iMax + 1] : null, flatFrom: i < d.length ? xs[i] : null };
}

(async () => {
  const world: WorldState = await loadBaselineWorld(AREA, 2026);
  const L = landmarks(world);
  const p = (n: { lng: number; lat: number }): LL => [n.lng, n.lat];
  const siteEdge = { bus: L.byTrips[0], cycle: L.cycleRange[0], heat: L.heat[0], node: L.byTrips[0] };
  const sitePoint = { bus: p(L.busStops[0]), node: p(L.byFoot[0]), cycle: p(L.byFoot[0]), heat: p(L.byFoot[0]) };
  const geom = (s: Spec, size?: number): ModifierGeometry =>
    s.shape === "line" ? lineAlong(...edgeEnds(world, siteEdge[s.site]), size ?? 1) : s.shape === "zone" ? squareAt(sitePoint[s.site], size ?? 1) : pointGeom(sitePoint[s.site]);
  const resp = (s: Spec, mods: WorldModifier[]) => {
    if (!s.target) return 0;
    const e = staticEval(world, mods);
    return s.sign * (e.scen.trips[s.target] - e.base.trips[s.target]);
  };

  const summary: (string | number | null)[][] = [];
  const detail: string[] = [];
  const json: any = {};
  for (const s of SPECS) {
    const base = make(s.kind, geom(s));
    const hasTravel = !!s.target;
    const ks = Array.from({ length: 61 }, (_, i) => i * 0.05); // 0 … 3
    const ya = ks.map((k) => resp(s, [scaleEffects(base, k)]));
    const A = analyse(ks, ya);
    let xs: number[], yb: number[];
    if (s.shape === "point") {
      xs = [0, 1, 2, 3, 4, 5, 6, 8, 10, 15, 20];
      const sites = (s.site === "bus" ? L.busStops : L.byFoot).slice(0, 20);
      yb = xs.map((n) => resp(s, sites.slice(0, n).map((nd, i) => make(s.kind, pointGeom(p(nd)), 2026, `d${i}`))));
    } else {
      xs = s.shape === "line" ? Array.from({ length: 61 }, (_, i) => i * 0.1) : Array.from({ length: 41 }, (_, i) => i * 0.1);
      yb = xs.map((x) => (x === 0 ? 0 : resp(s, [make(s.kind, geom(s, x))])));
    }
    const B = analyse(xs, yb);
    const kc = [0, 0.5, 1, 2, 3, 5, 10];
    const hc = kc.map((k) => headline(world, [scaleEffects(base, k)]));
    const co2 = hc.map((h) => h.co2);
    const co2Mono = co2.every((v, i) => i === 0 || v >= co2[i - 1] - 0.11);
    const sizes = s.shape === "point" ? [1, 2, 5, 10] : s.shape === "line" ? [0.25, 0.5, 1, 2, 4, 8] : [0.25, 0.5, 1, 2, 4];
    const hs = sizes.map((x) => {
      const mods = s.shape === "point" ? (s.site === "bus" ? L.busStops : L.byFoot).slice(0, x).map((nd, i) => make(s.kind, pointGeom(p(nd)), 2026, `h${i}`)) : [make(s.kind, geom(s, x))];
      return headline(world, mods);
    });
    const stackMods = (n: number) => Array.from({ length: n }, (_, i) => make(s.kind, geom(s), 2026, `s${i}`));
    const stack = [1, 2, 3, 5].map((n) => (hasTravel ? resp(s, stackMods(n)) : headline(world, stackMods(n)).co2));
    json[s.kind] = { effects: base.effects, capex: base.economics.capexUsd, intensity: { k: ks, resp: ya }, size: { x: xs, resp: yb }, headlineByIntensity: kc.map((k, i) => ({ k, ...hc[i] })), headlineBySize: sizes.map((x, i) => ({ size: x, ...hs[i] })), stack, A, B };
    const y1 = ya[20], y3 = ya[60];
    summary.push([
      s.kind,
      hasTravel ? `${s.sign > 0 ? "+" : "−"}${s.target}` : "energy/none",
      hasTravel ? r(y1, 1) : "n/a",
      hc[2].co2, hc[2].heatPct,
      hasTravel ? (A.wrongSign ? "WRONG SIGN" : "ok") : co2.every((v) => v >= 0) ? "ok" : "neg",
      hasTravel ? (A.nonMono ? `${A.nonMono} reversals` : "monotone") : co2Mono ? "monotone" : "NOT monotone",
      hasTravel ? `${r(A.cliff, 1)}${A.cliff > 5 ? ` @${r(A.cliffAt ?? 0, 2)}×` : ""}` : "n/a",
      hasTravel && y1 ? r(y3 / y1, 2) : co2[2] ? r(co2[4] / co2[2], 2) : "n/a",
      hasTravel ? (B.nonMono ? `${B.nonMono} reversals` : "monotone") : "n/a",
      hasTravel ? r(B.cliff, 1) : "n/a",
      hasTravel ? (B.flatFrom ?? "—") : "n/a",
      stack[0] ? r(stack[1] / stack[0], 2) : "n/a",
      co2Mono ? "yes" : "NO",
    ]);
    detail.push(`\n#### ${s.kind}  (effects ${JSON.stringify(base.effects)}, capex US$${base.economics.capexUsd.toLocaleString("en-US")})\n`);
    detail.push(mdTable(["intensity ×", ...kc.map(String)], [["10-yr CO2 avoided (t)", ...co2], ["heat exposure reduced %", ...hc.map((h) => h.heatPct)], ["car trips shifted/day (yr 10)", ...hc.map((h) => h.tripsShifted)], ["benefit–cost ratio", ...hc.map((h) => h.bcr)]]));
    detail.push("\n" + mdTable([s.shape === "point" ? "number of sites" : s.shape === "line" ? "length km" : "zone side km", ...sizes.map(String)], [["10-yr CO2 avoided (t)", ...hs.map((h) => h.co2)], ["capex US$", ...hs.map((h) => h.capex)], ["cost per tonne US$", ...hs.map((h) => h.costPerT)], ["corridors affected (w≥0.3)", ...hs.map((h) => h.affected)]]));
    if (hasTravel) detail.push(`\nSame change stacked n× on the same spot — long-run ${s.target} trips/day moved (expected direction): ${[1, 2, 3, 5].map((n, i) => `${n}× → ${r(stack[i], 1)}`).join(", ")}`);
  }
  const head = `### Dose-response summary — area \`${AREA}\` (${world.edges.length} corridors)\n\nReproduce: \`npx tsx scripts/stress/s1-dose.ts ${AREA}\`\n\n` +
    mdTable(["kind", "expected", "long-run trips/day moved at 1× (target mode)", "10-yr CO2 t at 1×", "heat % at 1×", "direction", "intensity 0→3×", "cliff ratio (intensity)", "response 3× ÷ 1×", "size sweep", "cliff ratio (size)", "size response flat from", "2 stacked ÷ 1", "CO2 monotone 0→10×"], summary) +
    `\n\n"Cliff ratio" = largest single step ÷ median step over 60 equal steps (a smooth curve gives ≈1–3). "Flat from" = the size beyond which nothing more happens.\n`;
  await writeOut(`s1-dose-${AREA}`, head + "\n### Detail per kind\n" + detail.join("\n"), json);
})();
