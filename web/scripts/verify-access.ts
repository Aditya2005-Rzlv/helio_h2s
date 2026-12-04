// Checks for lib/compass/world/access.ts. Run: npx tsx scripts/verify-access.ts
import { whoGains, accessChange, accessTimes, buildCells, cellBaseShares, nearestFinder, pivotShares, type AccessCell, type AccessParams, type LngLat } from "../lib/compass/world/access";
import { areaPeople, accessParams, areaCells, areaCommuteShares, areaWorkers, islandTransit, loadAccessContext } from "../lib/compass/world/accessData";
import type { ModeSplit } from "../lib/compass/types";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => { if (cond) pass++; else { fail++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); } };
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol;
const sum = (s: ModeSplit) => s.car + s.bus + s.mrt + s.walk + s.cycle;

const P: AccessParams = { walkWeight: 2, waitWeight: 2, detourFactor: 1.3, transferPenaltyMin: 5, walkKmh: 4.6, busKmh: 18, busWaitMin: 6, betaTime: -0.06, lambda: { pt: 0.6, active: 0.75 } };
const BASE: ModeSplit = { car: 0.35, bus: 0.2, mrt: 0.3, walk: 0.13, cycle: 0.02 };

// ---- pivot-point nested logit
const same = pivotShares(BASE, {}, P.lambda);
ok("no change in utility leaves shares alone", (Object.keys(BASE) as (keyof ModeSplit)[]).every((m) => near(same[m], BASE[m])));
const up = pivotShares(BASE, { mrt: 0.5 }, P.lambda);
ok("shares still sum to one", near(sum(up), 1));
ok("better rail raises rail and lowers every other mode", up.mrt > BASE.mrt && up.car < BASE.car && up.bus < BASE.bus && up.walk < BASE.walk);
ok("rail takes proportionally more from bus (same nest) than from car", up.bus / BASE.bus < up.car / BASE.car);
ok("walk and cycle keep their ratio when neither changes", near(up.walk / up.cycle, BASE.walk / BASE.cycle));
const mnl = pivotShares(BASE, { mrt: 0.5 }, { pt: 1, active: 1 });
const expect = (BASE.mrt * Math.exp(0.5)) / (1 - BASE.mrt + BASE.mrt * Math.exp(0.5));
ok("with every nest scale at 1 it is plain incremental logit", near(mnl.mrt, expect));
const zero = pivotShares({ ...BASE, cycle: 0, walk: 0.15 }, { mrt: 0.5 }, P.lambda);
ok("a mode with no share stays at zero", zero.cycle === 0 && near(sum(zero), 1));
const there = pivotShares(BASE, { mrt: 0.4, bus: -0.2 }, P.lambda);
const back = pivotShares(there, { mrt: -0.4, bus: 0.2 }, P.lambda);
ok("applying a change and its reverse returns the start", (Object.keys(BASE) as (keyof ModeSplit)[]).every((m) => near(back[m], BASE[m], 1e-12)));

// ---- nearest point
const pts: LngLat[] = [[103.8, 1.3], [103.9, 1.35], [103.7, 1.4]];
const find = nearestFinder(pts);
ok("nearest point is found across grid cells", near(find([103.8, 1.3]), 0) && find([103.89, 1.35]) < 1.2 && find([103.89, 1.35]) > 1.0);
ok("no points gives infinity", nearestFinder([])([103.8, 1.3]) === Infinity);
const brute = (p: LngLat) => Math.min(...pts.map((q) => Math.hypot((p[0] - q[0]) * 111.32 * Math.cos(((p[1] + q[1]) / 2) * Math.PI / 180), (p[1] - q[1]) * 110.574)));
ok("matches a full search at arbitrary places", [[103.75, 1.33], [103.95, 1.28], [103.82, 1.42]].every((p) => near(find(p as LngLat), brute(p as LngLat), 1e-9)));

// ---- cells
const sq = (lng: number, lat: number, d = 0.0002): LngLat[] => [[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]];
const cells = buildCells([{ polygon: sq(103.8, 1.3), height: 30 }, { polygon: sq(103.81, 1.3), height: 10 }, { polygon: [[0, 0]] as LngLat[] }], 4000, 100);
ok("population is conserved", near(cells.reduce((s, c) => s + c.people, 0), 4000, 1e-6) && cells.length === 2);
ok("a taller building of the same footprint holds more people", near(Math.max(...cells.map((c) => c.people)) / Math.min(...cells.map((c) => c.people)), 3, 1e-6));
ok("no buildings or no people gives no cells", buildCells([], 100, 100).length === 0 && buildCells([{ polygon: sq(103.8, 1.3) }], 0, 100).length === 0);

// ---- access times
const row: AccessCell[] = [0.2, 0.6, 1.5, 4].map((km) => ({ lng: 103.8 + km / 111.3, lat: 1.3, people: 1000 }));
const station: LngLat[] = [[103.8, 1.3]];
const stopsBeside: LngLat[] = row.map((c) => [c.lng, c.lat + 0.0005]);
const at = accessTimes(row, station, stopsBeside, P);
ok("rail access time rises with distance", at[0].railMin < at[1].railMin && at[1].railMin < at[2].railMin && at[2].railMin < at[3].railMin);
ok("close to a station people walk: weight x minutes", near(at[0].railMin, 2 * ((at[0].stationKm * 1.3) / 4.6) * 60, 1e-9));
ok("far from a station the feeder bus is quicker than walking", at[3].railMin < 2 * ((at[3].stationKm * 1.3) / 4.6) * 60);
ok("with no station rail access is the feeder, and finite only if a stop exists", accessTimes(row, [], stopsBeside, P)[0].railMin === Infinity);

// ---- base shares and the effect of a new station
const base = cellBaseShares(row, at, BASE, P);
const mean = (m: keyof ModeSplit) => base.reduce((s, b) => s + b[m], 0) / base.length;
ok("cell shares average to the area's shares", (Object.keys(BASE) as (keyof ModeSplit)[]).every((m) => near(mean(m), BASE[m], 1e-8)));
ok("cells nearer the station start with more rail", base[0].mrt > base[1].mrt && base[1].mrt > base[2].mrt);
const world = { stations: station, stops: stopsBeside };
const far = accessChange(row, BASE, world, { stations: [[row[3].lng, row[3].lat]] }, P);
ok("a station where people had none raises rail share", far.changePp.mrt > 0 && far.changePp.car < 0 && far.residentsGaining >= 1000);
const dup = accessChange(row, BASE, world, { stations: [[103.8, 1.3]] }, P);
ok("a second station on top of an existing one changes nothing", Math.abs(dup.changePp.mrt) < 1e-9 && dup.residentsGaining === 0);
const two = accessChange(row, BASE, world, { stations: [[row[3].lng, row[3].lat], [row[3].lng, row[3].lat]] }, P);
ok("the same station drawn twice counts once", near(two.changePp.mrt, far.changePp.mrt, 1e-9));
const stop = accessChange(row, BASE, { stations: station, stops: [stopsBeside[0]] }, { stops: [stopsBeside[3]] }, P);
ok("a bus stop where there was none raises bus share", stop.changePp.bus > 0 && stop.residentsGaining >= 1000);
const stopDup = accessChange(row, BASE, world, { stops: [stopsBeside[1]] }, P);
ok("a bus stop beside an existing one changes nothing", Math.abs(stopDup.changePp.bus) < 1e-9);
ok("people within 800 m of rail rises with the new station", far.nearRail.m800[1] > far.nearRail.m800[0]);
ok("shares before equal the area's", near(far.before.mrt, BASE.mrt, 1e-8) && near(sum(far.after), 1, 1e-9));

// ---- shelter on the walk
const PS: AccessParams = { ...P, shelterFactor: 1.6, shelterReachKm: 0.075 };
const lineToStation: LngLat[] = [[row[2].lng, row[2].lat], [103.8, 1.3]];
const open = accessTimes([row[2]], station, [], PS)[0];
const covered = accessTimes([row[2]], station, [], PS, [{ line: lineToStation, strength: 1 }])[0];
ok("a fully sheltered walk is weighted 1/1.6 of an open one", near(covered.railMin, open.railMin / 1.6, 1e-9), `${open.railMin} -> ${covered.railMin}`);
const half = accessTimes([row[2]], station, [], PS, [{ line: lineToStation, strength: 0.5 }])[0];
ok("half cover gives half the saving", near(open.railMin - half.railMin, (open.railMin - covered.railMin) / 2, 1e-9));
const elsewhere = accessTimes([row[2]], station, [], PS, [{ line: [[103.9, 1.4], [103.91, 1.4]], strength: 1 }])[0];
ok("a shelter away from the walk changes nothing", elsewhere.railMin === open.railMin);
ok("without a shelter factor a shelter changes nothing", accessTimes([row[2]], station, [], P, [{ line: lineToStation, strength: 1 }])[0].railMin === accessTimes([row[2]], station, [], P)[0].railMin);
const shel = accessChange(row, BASE, world, { shelters: [{ line: lineToStation, strength: 1 }] }, PS);
ok("a sheltered walk to rail raises rail share and takes from the car", shel.changePp.mrt > 0 && shel.changePp.car < 0 && shel.meanUtilityGain > 0);

// ---- real data
(async () => {
  const p = accessParams();
  ok("parameters load and are sensible", p.walkWeight >= 1 && p.betaTime < 0 && p.lambda.pt > 0 && p.lambda.pt <= 1 && p.busWaitMin > 0);
  const t = islandTransit();
  ok("island stops and stations load", t.stations.length > 150 && t.stops.length > 4000);
  const mp = await areaCells("marine_parade");
  ok("Marine Parade residents are placed and add up to the census", mp.length > 100 && near(mp.reduce((s, c) => s + c.people, 0), 47480, 1));
  const sh = areaCommuteShares("marine_parade");
  ok("commute shares load and sum to one", !!sh && near(sum(sh!), 1, 1e-9) && sh!.mrt > 0.1);
  ok("an unknown area gives nothing", (await areaCells("nowhere")).length === 0 && areaCommuteShares("nowhere") === null);
  const acc = accessTimes(mp, t.stations.map((s) => s.at), t.stops, p);
  ok("every resident has a finite access time", acc.every((a) => Number.isFinite(a.railMin) && Number.isFinite(a.busMin)));

  const work = await areaWorkers("outram");
  ok("workers are placed on the area's buildings and add up to the survey", !!work && near(work!.cells.reduce((x, c) => x + c.people, 0), 37800, 1) && near(sum(work!.shares), 1, 1e-3) && work!.tripsDaily > 0 && work!.tripsDaily <= 37800 * 2);
  const ctx = await loadAccessContext("outram");
  ok("the area's context carries a workplace side", !!ctx?.work && ctx!.work!.tripsDaily === work!.tripsDaily && ctx!.work!.work === undefined);

  // ---- sampled residents
  const tamp = await loadAccessContext("tampines");
  const ppl = tamp?.people;
  ok("sampled residents load with a home cell each", !!ppl && ppl!.list.length > 500 && ppl!.list.every((q) => q.cell >= 0 && q.cell < tamp!.cells.length) && ppl!.weight > 0);
  ok("public-housing residents live in public-housing cells, others elsewhere", !!ppl && ppl!.list.every((q) => (q.hdb ? (tamp!.cells[q.cell].hdbPeople ?? 0) > 0 : (tamp!.cells[q.cell].hdbPeople ?? 0) === 0)));
  ok("resident cells still add up to the census", near(tamp!.cells.reduce((x, c) => x + c.people, 0), 290090, 1), String(tamp!.cells.reduce((x, c) => x + c.people, 0)));
  const again = areaPeople("tampines", tamp!.cells);
  ok("the homes are the same on every load", !!again && again!.list.every((q, i) => q.cell === ppl!.list[i].cell));
  const accT = accessTimes(tamp!.cells, tamp!.stations, tamp!.stops, tamp!.params);
  const farCell = tamp!.cells.map((c, i) => ({ c, km: accT[i].stationKm })).filter((x) => x.c.people >= 200).sort((a, b) => b.km - a.km)[0].c;
  const eff = accessChange(tamp!.cells, tamp!.area, { stations: tamp!.stations, stops: tamp!.stops }, { stations: [[farCell.lng, farCell.lat]] }, tamp!.params);
  const who = whoGains(tamp!, eff);
  ok("who gains: shares are fractions and counts are within the population", !!who && [who!.seniors, who!.lowIncome, who!.publicHousing].every((g) => g.shareOfGain >= 0 && g.shareOfGain <= 1 && g.shareOfPeople >= 0 && g.shareOfPeople <= 1) && who!.residentsCloser > 0 && who!.residentsCloser <= 290090 && who!.sharesReliable);
  ok("who gains: nothing changed, nothing reported", whoGains(tamp!, accessChange(tamp!.cells, tamp!.area, { stations: tamp!.stations, stops: tamp!.stops }, {}, tamp!.params)) === null);
  const je = await loadAccessContext("jurong_east");
  ok("an area whose building file has no housing mark gets it from the block list", !!je && je!.cells.some((c) => (c.hdbPeople ?? 0) > 0));

  console.log(`access: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
