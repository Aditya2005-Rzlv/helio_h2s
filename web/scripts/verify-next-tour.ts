// verify-next-tour.ts — checks for the AI-directed tour (lib/next/tour.ts).
// Run: npx tsx scripts/verify-next-tour.ts   Exits non-zero on any failure.

import type { Shock, WorldModifier } from "@/lib/compass/world/types";
import { lineAt, squareAt, type LngLat } from "@/lib/next/geo";
import {
  TOUR, TOUR_MOVES, allowedNumbers, buildTimeline, cameraPath, checkCaption, codeCaption, extractNumbers, geminiTourPrompt, normBearing,
  parseTourRequest, recipeScript, scriptDuration, tourFacts, transition, validateScript, zoomForSize,
  type TourInput, type TourScript, type TourShot, type TourView,
} from "@/lib/next/tour";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? `   [${detail}]` : ""}`);
  }
}

// ---- Fixtures (Tampines-like area) -----------------------------------------------------------

const AREA_VIEW: TourView = { longitude: 103.945, latitude: 1.353, zoom: 13.5, pitch: 50, bearing: 20 };
const C: LngLat = [103.945, 1.353];

function mod(id: string, label: string, geometry: WorldModifier["geometry"], capexUsd: number, builtYear: number, kind?: string): WorldModifier {
  return {
    id, label, geometry,
    effects: { shadeDelta: 0.2 },
    economics: { capexUsd, annualOpexUsd: 0, lifetimeYears: 20 },
    metadata: { createdBy: "user", confidence: "calibrated proxy", builtYear },
    ...(kind ? { kind } : {}),
  };
}

const at = (i: number): LngLat => [C[0] + ((i % 4) - 1.5) * 0.006, C[1] + (Math.floor(i / 4) - 1) * 0.005];
const zigzag: WorldModifier["geometry"] = {
  type: "LineString",
  coordinates: [[103.94, 1.35], [103.944, 1.35], [103.944, 1.354], [103.94, 1.354], [103.94, 1.3545], [103.948, 1.3545]],
};
const twelve: WorldModifier[] = Array.from({ length: 12 }, (_, i) =>
  i % 3 === 0 ? mod(`m${i}`, `Cycle lane ${i}`, i === 3 ? zigzag : lineAt(at(i), 100 + i * 150, 30 * i), 200_000 + i * 55_000, 2026 + (i % 5), "cycle_lane")
  : i % 3 === 1 ? mod(`m${i}`, `Solar roof ${i}`, squareAt(at(i), 60 + i * 20), 900_000 - i * 10_000, 2026 + (i % 5), "solar")
  : mod(`m${i}`, `Bus stop ${i}`, { type: "Point", coordinates: at(i) }, 80_000, 2026 + (i % 5), "bus_stop")
);
const SUMMARY = { cumulativeCO2AvoidedTonnes: 12_437.6, costPerTonneUsd: 213.4, heatExposureReducedPct: 8, totalCapexUsd: 4_230_000, tripsShiftedPerDay: 1_254 };
const SHOCKS: Shock[] = [
  { type: "heatwave", startYear: 2030, durationYears: 2, severity: 0.7 },
  { type: "haze", startYear: 2033, durationYears: 1, psi: 150, daysPerYear: 20 },
];

const EMPTY: TourInput = { areaName: "Tampines", modifiers: [] };
const ONE: TourInput = { areaName: "Tampines", modifiers: [twelve[0]], summary: SUMMARY };
const FULL: TourInput = { areaName: "Tampines", modifiers: twelve, summary: SUMMARY, shocks: SHOCKS };
const CASES: [string, TourInput][] = [["empty plan", EMPTY], ["1 change", ONE], ["12 changes + shocks", FULL], ["12 changes, not simulated", { areaName: "Tampines", modifiers: twelve }]];

const inSG = (v: TourView) => v.longitude >= 103.5 && v.longitude <= 104.1 && v.latitude >= 1.15 && v.latitude <= 1.5;
const sane = (v: TourView) => [v.longitude, v.latitude, v.zoom, v.pitch, v.bearing].every(Number.isFinite) && inSG(v) && v.zoom >= 10 && v.zoom <= 19 && v.pitch >= 0 && v.pitch <= 80;

// ---- Recipe ----------------------------------------------------------------------------------

console.log("== Recipe script ==");
for (const [name, input] of CASES) {
  const s = recipeScript(input);
  const v = validateScript(s, input, "recipe");
  const total = scriptDuration(s);
  check(`${name}: recipe passes validation with no repairs`, v.ok && v.problems.length === 0, v.problems.join(" | "));
  check(`${name}: validation leaves the recipe unchanged`, JSON.stringify(v.script) === JSON.stringify(s));
  check(`${name}: source is "recipe"`, s.source === "recipe");
  check(`${name}: starts with an overview, ends with an overview in ${TOUR.endYear}`, s.shots[0].target.type === "overview" && s.shots[s.shots.length - 1].target.type === "overview" && s.shots[s.shots.length - 1].year === TOUR.endYear);
  check(`${name}: total ${total}s within ${TOUR.minTotalSec}–${TOUR.maxTotalSec}s`, total >= TOUR.minTotalSec && total <= TOUR.maxTotalSec);
  check(`${name}: every shot ${TOUR.minShotSec}–${TOUR.maxShotSec}s, year in range, caption ≤ ${TOUR.maxCaption}`, s.shots.every((x) => x.durationSec >= 3 && x.durationSec <= 10 && x.year >= 2026 && x.year <= 2036 && x.caption.length > 0 && x.caption.length <= TOUR.maxCaption));
  const allowed = allowedNumbers(input);
  const bad = s.shots.filter((x) => !checkCaption(x.caption, allowed).ok);
  check(`${name}: every code-written caption passes the number check`, bad.length === 0, bad.map((x) => x.caption).join(" | "));
  check(`${name}: deterministic`, JSON.stringify(recipeScript(input)) === JSON.stringify(s));
}
{
  const s = recipeScript(FULL);
  const changes = s.shots.filter((x) => x.target.type === "change") as (TourShot & { target: { type: "change"; modifierId: string } })[];
  check("12 changes: at most 6 change shots", changes.length === TOUR.maxRecipeChanges);
  const ms = changes.map((x) => twelve.find((m) => m.id === x.target.modifierId)!);
  check("changes in build-year order, biggest capex first within a year", ms.every((m, i) => i === 0 || ms[i - 1].metadata.builtYear < m.metadata.builtYear || (ms[i - 1].metadata.builtYear === m.metadata.builtYear && ms[i - 1].economics.capexUsd >= m.economics.capexUsd)));
  check("recipe order does not depend on input order", JSON.stringify(recipeScript({ ...FULL, modifiers: [...twelve].reverse() })) === JSON.stringify(s));
  check("with shocks: a shock shot is included", s.shots.some((x) => x.target.type === "shock"));
  check("without shocks: no shock shot", !recipeScript(ONE).shots.some((x) => x.target.type === "shock"));
  const last = s.shots[s.shots.length - 1].caption;
  check("closing caption carries the headline result and says it is modelled", /12,400 tonnes/.test(last) && /modelled/i.test(last), last);
  check("empty plan: closing caption does not claim a result", !/tonnes/.test(recipeScript(EMPTY).shots[1].caption));
  check('no code caption makes a promise ("will")', CASES.every(([, inp]) => recipeScript(inp).shots.every((x) => !/\bwill\b/i.test(x.caption))));
}

// ---- Facts and the number check --------------------------------------------------------------

console.log("== Facts and number check ==");
{
  const f = tourFacts(FULL);
  check("facts list every change with id, label, kind, size, year, capex", f.changes.length === 12 && f.changes.every((c) => c.id && c.label && c.kind && c.size && c.builtYear && c.capex.startsWith("US$")));
  check("facts: rounded summary with units", f.results.some((r) => r.value === "12,400 tonnes") && f.results.some((r) => r.value === "US$213 per tonne") && f.results.some((r) => r.value === "US$4.2 million") && f.results.some((r) => r.value === "8%"), JSON.stringify(f.results));
  check("facts: shocks listed", f.shocks.length === 2 && f.shocks[0].kind === "heatwave" && f.shocks[0].startYear === 2030);
  check("facts: no results when not simulated", tourFacts(EMPTY).results.length === 0);
  check("prompt contains the facts and the rules", geminiTourPrompt(f).includes('"m0"') && /modelled/.test(geminiTourPrompt(f)) && /JSON only/.test(geminiTourPrompt(f)));

  const nums = (t: string) => extractNumbers(t).map((n) => n.value);
  check("extract: thousands separators, decimals, scale words", JSON.stringify(nums("12,400 tonnes, US$4.2 million, 8.5%, $80k, 2030, 2 years")) === JSON.stringify([12400, 4_200_000, 8.5, 80_000, 2030, 2]), JSON.stringify(nums("12,400 tonnes, US$4.2 million, 8.5%, $80k, 2030, 2 years")));
  check("extract: CO2, PM2.5 and 3D are not quantities; 1.2km is", JSON.stringify(nums("CO2 and PM2.5 in 3D along 1.2km")) === JSON.stringify([1.2]));

  const allowed = allowedNumbers(FULL);
  const ok = (c: string) => checkCaption(c, allowed).ok;
  check("accepts the exact fact", ok("The model estimates 12,400 tonnes of CO2 avoided by 2036."));
  check("accepts the raw value rounded differently (12,438 / 12,000 / 12.4 thousand)", ok("About 12,438 tonnes.") && ok("About 12,000 tonnes.") && ok("About 12.4 thousand tonnes."));
  check("accepts money rounded (US$4.2 million, US$4.23 million, $4.2M, 4,230,000)", ok("Modelled cost: US$4.2 million.") && ok("US$4.23 million") && ok("$4.2M in total") && ok("4,230,000 dollars"));
  check("accepts US$213 and US$210 per tonne", ok("About US$213 per tonne.") && ok("About US$210 per tonne."));
  check("accepts years 2026–2036 and facts from labels/sizes", ok("Built in 2029, modelled to 2036.") && ok("Cycle lane 9 opens in 2030."));
  check("rejects an invented number", !ok("This plan cuts 50,000 tonnes of CO2."));
  check("rejects a wrong order of magnitude (124,000 for 12,400)", !ok("About 124,000 tonnes avoided."));
  check("rejects 1-significant-figure distortion (10,000 for 12,438)", !ok("About 10,000 tonnes avoided."));
  check("rejects an invented percentage", !ok("Heat exposure falls 35%."));
  check("rejects a year outside the horizon that is not a fact", !ok("By 2050 the area is transformed."));
  check("reports which numbers were invented", JSON.stringify(checkCaption("Saves 999 tonnes and 12,400 tonnes.", allowed).invented) === JSON.stringify(["999"]));
  check('rejects a promise ("will")', !ok("This lane will make cycling safer."));
  check("rejects captions over 140 characters", !ok("x".repeat(141)));
}

// ---- validateScript --------------------------------------------------------------------------

console.log("== validateScript ==");
{
  const good = {
    title: "A cooler, easier Tampines",
    shots: [
      { target: { type: "overview" }, move: "rise", durationSec: 6, year: 2026, caption: "Tampines today, before any of the 12 planned changes." },
      { target: { type: "change", modifierId: "m0" }, move: "flyover", durationSec: 7, year: 2026, caption: "A protected cycle lane, built in 2026." },
      { target: { type: "change", modifierId: "m1" }, move: "orbit", durationSec: 6, year: 2027, caption: "Solar panels on this roof make clean electricity." },
      { target: { type: "shock", shockIndex: 0 }, move: "hold", durationSec: 5, year: 2030, caption: "The plan is also modelled through a heatwave starting in 2030." },
      { target: { type: "overview" }, move: "orbit", durationSec: 8, year: 2036, caption: "By 2036 the model estimates about 12,400 tonnes of CO2 avoided." },
    ],
  };
  const v = validateScript(good, FULL);
  check("a correct script is accepted untouched", v.ok && v.problems.length === 0 && v.script.source === "gemini" && v.script.shots.length === 5 && v.script.shots.every((s, i) => s.caption === good.shots[i].caption), v.problems.join(" | "));
  check("shots get ids s1..sn", v.script.shots.map((s) => s.id).join() === "s1,s2,s3,s4,s5");
  check("deterministic", JSON.stringify(validateScript(good, FULL)) === JSON.stringify(v));

  const withBad = (patch: (shots: any[]) => void) => {
    const c = JSON.parse(JSON.stringify(good));
    patch(c.shots);
    return validateScript(c, FULL);
  };

  let r = withBad((s) => (s[1].target.modifierId = "does-not-exist"));
  check("unknown modifier id: shot dropped and reported", r.script.shots.length === 4 && !r.script.shots.some((s) => s.target.type === "change" && s.target.modifierId === "does-not-exist") && r.problems.some((p) => /not in the plan/.test(p)), r.problems.join(" | "));

  r = withBad((s) => (s[3].target.shockIndex = 7));
  check("unknown shock index: shot dropped and reported", r.script.shots.length === 4 && r.problems.some((p) => /stress test/.test(p)));

  r = withBad((s) => ((s[1].durationSec = 45), (s[2].durationSec = 0.5), (s[3].durationSec = "long")));
  check("bad durations repaired to 3–10s and reported", r.ok && r.script.shots[1].durationSec === 10 && r.script.shots[2].durationSec === 3 && r.script.shots[3].durationSec === 6 && r.problems.length === 3, r.problems.join(" | "));

  r = withBad((s) => ((s[1].year = 1999), (s[4].year = 2050)));
  check("out-of-range years clamped and reported", r.script.shots[1].year === 2026 && r.script.shots[4].year === 2036 && r.problems.length === 2);

  r = withBad((s) => (s[2].year = 2026)); // m1 is built in 2027
  check("a change is not shown before it is built", r.script.shots[2].year === 2027 && r.problems.some((p) => /not built until 2027/.test(p)));

  r = withBad((s) => ((s[1].move = "barrel_roll"), (s[2].move = "flyover")));
  check("bad move repaired; flyover on a zone becomes orbit", r.script.shots[1].move === "flyover" && r.script.shots[2].move === "orbit" && r.problems.length === 2, r.problems.join(" | "));

  r = withBad((s) => (s[4].caption = "By 2036 this plan cuts 50,000 tonnes of CO2."));
  check("invented number: caption replaced by the code-written one and reported", r.ok && r.script.shots[4].caption === codeCaption({ type: "overview" }, FULL, { closing: true }) && r.problems.some((p) => /50,000/.test(p)), r.script.shots[4].caption);
  check("…and the other captions are left alone", r.script.shots.slice(0, 4).every((s, i) => s.caption === good.shots[i].caption));

  r = withBad((s) => (s[1].caption = "This lane will save 300 lives."));
  check("promise + invented number: replaced with the change's standard caption", r.script.shots[1].caption === codeCaption({ type: "change", modifierId: "m0" }, FULL) && r.problems.length === 1);

  r = withBad((s) => s.shift());
  check("first shot must be an overview: one is added and reported", r.script.shots[0].target.type === "overview" && r.script.shots.length === 5 && r.problems.some((p) => /opening overview/.test(p)));

  r = withBad((s) => s.push({ ...s[1] }));
  check("the same change twice: second dropped", r.script.shots.filter((s) => s.target.type === "change" && s.target.modifierId === "m0").length === 1 && r.problems.length === 1);

  const long = { shots: [good.shots[0], ...twelve.map((m) => ({ target: { type: "change", modifierId: m.id }, move: "orbit", durationSec: 10, year: 2036, caption: "A planned change." }))] };
  r = validateScript(long, FULL);
  check(`too long: clamped to ≤ ${TOUR.maxTotalSec}s and ≤ ${TOUR.maxShots} shots, reported`, r.ok && scriptDuration(r.script) <= TOUR.maxTotalSec && r.script.shots.length <= TOUR.maxShots && r.script.shots.every((s) => s.durationSec >= 3) && r.problems.some((p) => /over 75s/.test(p)), `${scriptDuration(r.script)}s ${r.problems.join(" | ")}`);

  r = validateScript({ shots: [{ ...good.shots[0], durationSec: 3 }, { ...good.shots[1], durationSec: 3 }, { ...good.shots[4], durationSec: 3 }] }, FULL);
  check(`too short: stretched to ≥ ${TOUR.minTotalSec}s, reported`, r.ok && scriptDuration(r.script) >= TOUR.minTotalSec && r.script.shots.every((s) => s.durationSec <= 10) && r.problems.some((p) => /under 20s/.test(p)), `${scriptDuration(r.script)}s`);

  for (const junk of [null, "hello", 42, {}, { shots: "no" }, { shots: [null, 3, { target: { type: "teleport" } }] }]) {
    const j = validateScript(junk, FULL);
    check(`junk input ${JSON.stringify(junk)} → not ok, no crash`, !j.ok && j.problems.length > 0);
  }
  r = validateScript({ shots: [good.shots[0], good.shots[4]] }, FULL);
  check("a script that ignores every change is not ok", !r.ok && r.problems.some((p) => /No shot looks at/.test(p)));
  r = validateScript({ title: "Saves 99,999 tonnes", shots: good.shots }, FULL);
  check("title with an invented number is replaced", r.script.title !== "Saves 99,999 tonnes" && r.problems.length === 1);
}

// ---- Camera ----------------------------------------------------------------------------------

console.log("== Camera ==");
{
  check("zoom: 100 m ≈ 17.2, 1 km ≈ 15.2", Math.abs(zoomForSize(100) - 17.2) < 1e-9 && Math.abs(zoomForSize(1000) - 15.2) < 1e-9);

  const targets: TourShot["target"][] = [{ type: "overview" }, { type: "shock", shockIndex: 0 }, ...twelve.map((m) => ({ type: "change" as const, modifierId: m.id })), { type: "change", modifierId: "gone" }];
  let allSane = true, maxBearing = 0, maxZoom = 0, maxPitch = 0, maxMoveM = 0, worst = "", det = true;
  for (const target of targets) for (const move of TOUR_MOVES) for (const durationSec of [3, 6, 10]) {
    const shot: TourShot = { id: "x", target, move, durationSec, year: 2030, caption: "" };
    const p = cameraPath(shot, FULL, AREA_VIEW), p2 = cameraPath(shot, FULL, AREA_VIEW);
    const frames = durationSec * 60;
    let prev = p(0);
    for (let i = 0; i <= frames; i++) {
      const v = p(i / frames);
      if (!sane(v)) allSane = false, (worst = `${JSON.stringify(target)} ${move} ${JSON.stringify(v)}`);
      if (JSON.stringify(v) !== JSON.stringify(p2(i / frames))) det = false;
      const db = Math.abs(v.bearing - prev.bearing);
      if (db > maxBearing) maxBearing = db;
      maxZoom = Math.max(maxZoom, Math.abs(v.zoom - prev.zoom));
      maxPitch = Math.max(maxPitch, Math.abs(v.pitch - prev.pitch));
      if (move !== "flyover") maxMoveM = Math.max(maxMoveM, Math.hypot((v.longitude - prev.longitude) * 111_000, (v.latitude - prev.latitude) * 111_000));
      prev = v;
    }
  }
  check("every frame of every move on every target: finite, in Singapore, zoom 10–19, pitch 0–80", allSane, worst);
  check(`bearing is continuous: max step ${maxBearing.toFixed(2)}° per frame at 60 fps (< 2°)`, maxBearing < 2);
  check(`zoom and pitch are continuous: max ${maxZoom.toFixed(3)} zoom, ${maxPitch.toFixed(2)}° pitch per frame`, maxZoom < 0.02 && maxPitch < 0.6);
  check("non-flyover moves keep the target centred", maxMoveM < 1e-6);
  check("camera paths are deterministic", det);

  const shot = (target: TourShot["target"], move: TourShot["move"]): TourShot => ({ id: "x", target, move, durationSec: 6, year: 2030, caption: "" });
  const ov = cameraPath(shot({ type: "overview" }, "hold"), FULL, AREA_VIEW)(0.3);
  check("overview hold = the area view", JSON.stringify(ov) === JSON.stringify(AREA_VIEW));
  const orbit = cameraPath(shot({ type: "overview" }, "orbit"), FULL, AREA_VIEW);
  check("orbit sweeps ~70° of bearing", Math.abs(orbit(1).bearing - orbit(0).bearing - 70) < 1e-9);
  const push = cameraPath(shot({ type: "change", modifierId: "m1" }, "push_in"), FULL, AREA_VIEW);
  check("push_in zooms in by 0.8", Math.abs(push(1).zoom - push(0).zoom - 0.8) < 1e-9);
  const rise = cameraPath(shot({ type: "change", modifierId: "m1" }, "rise"), FULL, AREA_VIEW);
  check("rise: pitch 65 → 35, zoom −0.6", rise(0).pitch === 65 && Math.abs(rise(1).pitch - 35) < 1e-9 && Math.abs(rise(0).zoom - rise(1).zoom - 0.6) < 1e-9);
  const line = twelve[0].geometry as { type: "LineString"; coordinates: LngLat[] };
  const fly = cameraPath(shot({ type: "change", modifierId: "m0" }, "flyover"), FULL, AREA_VIEW);
  const near = (v: TourView, p: LngLat) => Math.hypot((v.longitude - p[0]) * 111_000, (v.latitude - p[1]) * 111_000) < 1;
  check("flyover starts at the line's start and ends at its end", near(fly(0), line.coordinates[0]) && near(fly(1), line.coordinates[line.coordinates.length - 1]));
  const small = cameraPath(shot({ type: "change", modifierId: "m0" }, "hold"), FULL, AREA_VIEW)(0); // 100 m line
  check(`a 100 m corridor is framed at zoom ≈ 17 (${small.zoom.toFixed(2)})`, small.zoom > 16.8 && small.zoom <= 17.2);
  check("flyover on a point falls back to a safe move", sane(cameraPath(shot({ type: "change", modifierId: "m2" }, "flyover"), FULL, AREA_VIEW)(0.5)));
  const weird = cameraPath(shot({ type: "overview" }, "rise"), FULL, { longitude: 103.9, latitude: 1.35, zoom: NaN, pitch: 500, bearing: Infinity })(0.5);
  check("a broken area view still yields a finite camera", sane(weird));

  const a: TourView = { longitude: 103.94, latitude: 1.35, zoom: 16, pitch: 55, bearing: 170 };
  const b: TourView = { longitude: 103.95, latitude: 1.36, zoom: 15, pitch: 40, bearing: -170 };
  check("transition: starts at from, ends at to", JSON.stringify(transition(a, b, 0)) === JSON.stringify(a) && near(transition(a, b, 1), [b.longitude, b.latitude]) && Math.abs(transition(a, b, 1).zoom - 15) < 1e-9);
  check("transition: bearing takes the short way (170 → 190, not back through 0)", Math.abs(transition(a, b, 1).bearing - 190) < 1e-9 && transition(a, b, 0.5).bearing > 170 && normBearing(transition(a, b, 1).bearing) === -170);
}

// ---- Timeline --------------------------------------------------------------------------------

console.log("== Timeline ==");
for (const [name, input] of CASES) {
  const script: TourScript = recipeScript(input);
  const tl = buildTimeline(script, input, AREA_VIEW);
  check(`${name}: timeline total equals the script duration`, Math.abs(tl.total - scriptDuration(script)) < 1e-6 && tl.starts.length === script.shots.length);
  let ok = true, maxB = 0, maxZ = 0, prev = tl.viewAt(0);
  const frames = Math.round(tl.total * 60);
  for (let i = 0; i <= frames; i++) {
    const v = tl.viewAt(i / 60);
    if (!sane(v)) ok = false;
    maxB = Math.max(maxB, Math.abs(v.bearing - prev.bearing));
    maxZ = Math.max(maxZ, Math.abs(v.zoom - prev.zoom));
    prev = v;
  }
  check(`${name}: whole tour finite and in bounds`, ok);
  check(`${name}: no jumps between shots (max ${maxB.toFixed(2)}° bearing, ${maxZ.toFixed(3)} zoom per frame)`, maxB < 4 && maxZ < 0.12);
  check(`${name}: still views (reduced motion) are in bounds`, script.shots.every((_, i) => sane(tl.stillView(i)) && Math.abs(tl.stillView(i).bearing) <= 180));
  check(`${name}: shotIndexAt maps times to shots`, tl.shotIndexAt(0) === 0 && tl.shotIndexAt(tl.total) === script.shots.length - 1 && tl.shotIndexAt(tl.starts[1] + 0.01) === 1);
}

// ---- Request parsing -------------------------------------------------------------------------

console.log("== Request parsing ==");
{
  const okReq = parseTourRequest({ areaName: "Tampines", areaView: AREA_VIEW, modifiers: twelve, summary: { ...SUMMARY, junk: "x" }, shocks: SHOCKS });
  check("a valid request parses", !("error" in okReq) && okReq.input.modifiers.length === 12 && !("junk" in (okReq.input.summary ?? {})));
  check("rejects a missing area view", "error" in parseTourRequest({ areaName: "T", modifiers: [] }));
  check("rejects too many changes", "error" in parseTourRequest({ areaName: "T", areaView: AREA_VIEW, modifiers: Array.from({ length: 101 }, (_, i) => ({ ...twelve[0], id: `x${i}` })) }));
  check("rejects non-finite geometry", "error" in parseTourRequest({ areaName: "T", areaView: AREA_VIEW, modifiers: [{ ...twelve[2], geometry: { type: "Point", coordinates: [NaN, 1.3] } }] }));
  check("rejects an unknown shock type", "error" in parseTourRequest({ areaName: "T", areaView: AREA_VIEW, modifiers: [], shocks: [{ type: "meteor", startYear: 2030, durationYears: 1 }] }));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
