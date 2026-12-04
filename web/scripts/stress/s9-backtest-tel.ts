// Item 9 — real-event back-test: Thomson–East Coast Line stages 2–4 (opened Aug 2021, Nov 2022, Jun 2024)
// against the only before/after data in the repo: SingStat mode-to-work by planning area of residence,
// Census 2020 vs General Household Survey 2025 (engine/data/processed/mode_by_pa_res_{2020,2025}.csv).
// Also prints the inventory of historical data on hand.
// Run: npx tsx scripts/stress/s9-backtest-tel.ts
import { promises as fs } from "fs";
import path from "path";
import { loadBaselineWorld, make, pointGeom, cloneWorld, applyModifier, modeShares, policyYear, applyPolicyToWorld, mdTable, writeOut, r, spearman, MODES, type Mode, type WorldState, type WorldModifier } from "./lib";

const ROOT = process.cwd();
const PROC = path.join(ROOT, "..", "engine", "data", "processed");
// Same category mapping as engine/helios_engine/choice/census.py
const MAP: Record<string, "car" | "bus" | "mrt" | "active"> = {
  "Car Only": "car", "Taxi/Private Hire Car Only": "car", "Motorcycle/Scooter Only": "car", "Lorry/Pickup Only": "car",
  "Public Bus Only": "bus", "Private Chartered Bus/Van Only": "bus",
  "Rail (MRT/LRT) Only": "mrt", "Rail (MRT/LRT) & Public Bus Only": "mrt", "Combination of Rail (MRT/LRT) and/or Public Bus, with Other Modes": "mrt", "Others": "active",
};
async function census(year: number) {
  const txt = await fs.readFile(path.join(PROC, `mode_by_pa_res_${year}.csv`), "utf-8");
  const out = new Map<string, { car: number; bus: number; mrt: number; active: number; n: number }>();
  for (const line of txt.trim().split("\n").slice(1)) {
    // row_no,row,level,col,value,uom — `col` may contain commas inside quotes
    const m = line.match(/^([^,]*),([^,]*),([^,]*),(?:"([^"]*)"|([^,]*)),([^,]*),/);
    if (!m) continue;
    const row = m[2], level = m[3], col = m[4] ?? m[5], val = Number(m[6]);
    if (level !== "2" || row === "Others" || !MAP[col] || !Number.isFinite(val)) continue;
    const o = out.get(row) ?? { car: 0, bus: 0, mrt: 0, active: 0, n: 0 };
    o[MAP[col]] += val; o.n += val; out.set(row, o);
  }
  return out;
}
// TEL stations and opening dates: LTA, https://www.lta.gov.sg/content/ltagov/en/upcoming_projects/rail_expansion/thomson_east_coast_line.html
const TEL: [string, number, string][] = [
  ["Springleaf", 2021, "TEL2"], ["Lentor", 2021, "TEL2"], ["Mayflower", 2021, "TEL2"], ["Bright Hill", 2021, "TEL2"], ["Upper Thomson", 2021, "TEL2"], ["Caldecott", 2021, "TEL2"],
  ["Stevens", 2022, "TEL3"], ["Napier", 2022, "TEL3"], ["Orchard Boulevard", 2022, "TEL3"], ["Orchard", 2022, "TEL3"], ["Great World", 2022, "TEL3"], ["Havelock", 2022, "TEL3"], ["Outram Park", 2022, "TEL3"], ["Maxwell", 2022, "TEL3"], ["Shenton Way", 2022, "TEL3"], ["Marina Bay", 2022, "TEL3"], ["Gardens by the Bay", 2022, "TEL3"],
  ["Tanjong Rhu", 2024, "TEL4"], ["Katong Park", 2024, "TEL4"], ["Tanjong Katong", 2024, "TEL4"], ["Marine Parade", 2024, "TEL4"], ["Marine Terrace", 2024, "TEL4"], ["Siglap", 2024, "TEL4"], ["Bayshore", 2024, "TEL4"],
];

function shares(w: WorldState) {
  const t: any = { car: 0, bus: 0, mrt: 0, walk: 0, cycle: 0 }; let n = 0;
  for (const e of w.edges) { const s = modeShares(e); for (const m of MODES) t[m] += s[m] * e.totalTripsDaily; n += e.totalTripsDaily; }
  for (const m of MODES) t[m] = (t[m] / n) * 100;
  return t as Record<Mode, number>;
}
/** Engine's change in area mode shares (pp) from adding the stations, read in `year` (frozen policy so only the stations act). */
function enginePP(world: WorldState, mods: WorldModifier[], year: number | "longrun") {
  const py = policyYear("frozen", 2026);
  const base = cloneWorld(world, 2026); applyPolicyToWorld(base, py);
  const scen = cloneWorld(world, 2026); applyPolicyToWorld(scen, py);
  for (const m of mods) applyModifier(scen, year === "longrun" ? { ...m, metadata: { ...m.metadata, builtYear: 1900 } } : m, year === "longrun" ? 2026 : year);
  const b = shares(base), s = shares(scen);
  return { mrt: s.mrt - b.mrt, car: s.car - b.car, bus: s.bus - b.bus };
}

(async () => {
  // ---------- inventory ----------
  const areasDir = path.join(ROOT, "data", "areas");
  const months = new Map<string, number>();
  for (const a of await fs.readdir(areasDir)) {
    try { const b = JSON.parse(await fs.readFile(path.join(areasDir, a, "baseline.json"), "utf-8")); months.set(b.pv_month, (months.get(b.pv_month) ?? 0) + 1); } catch {}
  }
  const je = JSON.parse(await fs.readFile(path.join(ROOT, "data", "district_baseline.json"), "utf-8"));
  months.set(je.pv_month, (months.get(je.pv_month) ?? 0) + 1);
  const procFiles = (await fs.readdir(PROC)).filter((f) => /mode_by|ridership|travel_time/.test(f));
  const inv = [
    ["LTA fare-card origin–destination (bus + rail), by area", [...months.entries()].map(([m, n]) => `${m}: ${n} area file(s)`).join("; "), "ONE month per area — no second month anywhere, so no before/after is possible from fare-card data"],
    ["SingStat mode of transport to work × planning area of residence", "Census 2020 and GHS 2025 (" + procFiles.filter((f) => f.startsWith("mode_by_pa_res")).join(", ") + ")", "two snapshots five years apart — the only before/after data in the repo; commuters only, by home area"],
    ["SingStat mode to work × planning area of workplace", procFiles.filter((f) => f.startsWith("mode_by_pa_work")).join(", "), "same two years, by workplace"],
    ["LTA annual ridership and rail length", "pt_ridership_annual.csv, national totals 1995–2025", "national only — no station, line or area detail"],
    ["Travel time to work × planning area", "travel_time_by_pa_2025.csv", "2025 only (the 2020 table was not ingested)"],
    ["data/backtest_cases.json", "3 cases", "literature ranges from other places, not before/after data"],
  ];

  // ---------- observed change 2020 → 2025 ----------
  const c20 = await census(2020), c25 = await census(2025);
  const transit = JSON.parse(await fs.readFile(path.join(ROOT, "data", "sg", "transit.json"), "utf-8"));
  const areas = JSON.parse(await fs.readFile(path.join(ROOT, "data", "sg", "areas.json"), "utf-8")).areas as { id: string; name: string }[];
  const nameOf = new Map(areas.map((a) => [a.id, a.name]));
  const st = new Map<string, any>((transit.stations as any[]).map((s) => [s.name.toLowerCase(), s]));
  const byArea = new Map<string, { name: string; year: number; stage: string; lat: number; lng: number; interchange: boolean }[]>();
  const missing: string[] = [];
  for (const [name, year, stage] of TEL) {
    const s = st.get(name.toLowerCase());
    if (!s) { missing.push(name); continue; }
    const pa = nameOf.get(s.area) ?? s.area;
    (byArea.get(pa) ?? byArea.set(pa, []).get(pa)!).push({ name, year, stage, lat: s.lat, lng: s.lng, interchange: (s.codes ?? []).length > 0 });
  }
  const common = [...c20.keys()].filter((k) => c25.has(k) && c20.get(k)!.n >= 2000 && c25.get(k)!.n >= 2000);
  const d = (pa: string, m: "mrt" | "car" | "bus") => (c25.get(pa)![m] / c25.get(pa)!.n - c20.get(pa)![m] / c20.get(pa)!.n) * 100;
  const treated = common.filter((pa) => byArea.has(pa));
  const control = common.filter((pa) => !byArea.has(pa));
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); };
  const cM = control.map((pa) => d(pa, "mrt")), cC = control.map((pa) => d(pa, "car"));
  const ctrl = { mrt: mean(cM), car: mean(cC), sdMrt: sd(cM), sdCar: sd(cC) };

  // ---------- engine prediction for each treated area ----------
  const rows: any[] = []; const obs: number[] = [], pred25: number[] = [], predLR: number[] = [], obsCar: number[] = [], predCarLR: number[] = [], pred25Car: number[] = [];
  for (const pa of treated) {
    const id = areas.find((a) => a.name === pa)!.id;
    const world = await loadBaselineWorld(id, 2026);
    const sts = byArea.get(pa)!;
    // The app's only tool for a new station: the "New MRT station" preset (MRT trips 15% quicker + comfort, within 400 m)
    const mods = sts.map((s, i) => make("mrt_station", pointGeom([s.lng, s.lat]), s.year, `tel_${i}`));
    const p25 = enginePP(world, mods, 2025), pLR = enginePP(world, mods, "longrun");
    const o = d(pa, "mrt") - ctrl.mrt, oc = d(pa, "car") - ctrl.car;
    obs.push(o); pred25.push(p25.mrt); predLR.push(pLR.mrt); obsCar.push(oc); predCarLR.push(pLR.car); pred25Car.push(p25.car);
    rows.push([pa, sts.map((s) => `${s.name}${s.interchange ? "*" : ""} (${s.year})`).join(", "), r(c20.get(pa)!.n, 0), r(d(pa, "mrt"), 2), r(o, 2), r(p25.mrt, 2), r(pLR.mrt, 2), r(oc, 2), r(p25.car, 2), r(pLR.car, 2)]);
  }
  const mae = (p: number[], o: number[]) => mean(p.map((x, i) => Math.abs(x - o[i])));
  const zero = obs.map(() => 0);
  const signOk = (p: number[], o: number[]) => p.filter((x, i) => Math.sign(x) === Math.sign(o[i])).length;
  const score = [
    ["engine, read in 2025 (its own adoption ramp)", r(mae(pred25, obs), 2), `${signOk(pred25, obs)}/${obs.length}`, r(spearman(pred25, obs), 2), r(mae(pred25Car, obsCar), 2), `${signOk(pred25Car, obsCar)}/${obs.length}`],
    ["engine, long run (100% adoption)", r(mae(predLR, obs), 2), `${signOk(predLR, obs)}/${obs.length}`, r(spearman(predLR, obs), 2), r(mae(predCarLR, obsCar), 2), `${signOk(predCarLR, obsCar)}/${obs.length}`],
    ["naive: a new station changes nothing (0 pp)", r(mae(zero, obs), 2), "—", "—", r(mae(zero, obsCar), 2), "—"],
  ];
  const big = obs.filter((x) => Math.abs(x) > ctrl.sdMrt).length;
  const text = `### Real-event back-test (item 9)\n\nReproduce: \`npx tsx scripts/stress/s9-backtest-tel.ts\`\n\n#### What historical data is in the repo\n\n` + mdTable(["data", "what is there", "what it allows"], inv) +
    `\n\n#### Thomson–East Coast Line stages 2–4 vs census mode-to-work, 2020 → 2025\n\n${treated.length} planning areas that gained a TEL station between the two surveys (and have ≥2,000 commuters in both) vs ${control.length} that did not.${missing.length ? ` Stations not found in data/sg/transit.json: ${missing.join(", ")}.` : ""} TEL stations in areas without a census row in both years (Orchard, Singapore River, Downtown Core, Marina South) cannot be scored.\n\nControl areas, 2020→2025 change: rail share ${r(ctrl.mrt, 2)} pp (sd ${r(ctrl.sdMrt, 2)}), car share ${r(ctrl.car, 2)} pp (sd ${r(ctrl.sdCar, 2)}). "Observed effect" below = the area's change minus the control mean (difference-in-differences). \\* = interchange with an existing line.\n\n` +
    mdTable(["planning area", "TEL stations (year opened)", "commuters 2020", "rail share change pp", "observed effect on rail share pp (vs controls)", "engine: rail share pp in 2025", "engine: rail share pp long run", "observed effect on car share pp", "engine: car pp in 2025", "engine: car pp long run"], rows) +
    `\n\n` + mdTable(["predictor", "mean abs error, rail share pp", "sign right (rail)", "rank corr with observed (rail)", "mean abs error, car share pp", "sign right (car)"], score) +
    `\n\nObserved effects larger than one control-group standard deviation (${r(ctrl.sdMrt, 2)} pp): ${big} of ${obs.length}. Mean observed effect on rail share: ${r(mean(obs), 2)} pp; mean engine long-run prediction: ${r(mean(predLR), 2)} pp; mean engine 2025 prediction: ${r(mean(pred25), 2)} pp.\n`;
  await writeOut("s9-backtest-tel", text, { rows, ctrl, obs, pred25, predLR });
})();
