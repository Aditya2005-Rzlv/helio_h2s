// verify-next-audiodesc.ts — checks for the tour's audio description (lib/next/audioDescription.ts).
// Run: npx tsx scripts/verify-next-audiodesc.ts   Exits non-zero on any failure.
//
// Nothing here calls a model or a voice service: clip lengths are supplied as plain numbers.

import fs from "fs";
import path from "path";
import type { Shock, WorldModifier } from "@/lib/compass/world/types";
import { distM, geometryCentre, lineAt, measure, squareAt, type LngLat } from "@/lib/next/geo";
import { checkNumbers } from "@/lib/next/numbers";
import { MAX_SPEAK_CHARS } from "@/lib/next/lang";
import { recipeScript, validateScript, type TourInput, type TourScript, type TourView } from "@/lib/next/tour";
import {
  AD, AD_LANG_FAMILY, AD_SPEECH_RATE, BASIC_COLOURS, SHOCK_PICTURE, basicColourName, buildDescriptionTrack, checkDescriptionRules, compass8,
  descriptionNumbers, estimateSpeechSec, locationWords, planChangeAnnouncement, planInWords, speechUnits, wavDurationSec, writtenDistance,
  type AdPlace, type AdScene, type AdTrack,
} from "@/lib/next/audioDescription";
import { KIND_META } from "@/lib/next/kinds";
import { pcmToWav, TTS_SAMPLE_RATE } from "@/lib/next/tts";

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

// ---- Fixture: a Jurong East-like area ------------------------------------------------------------

const AREA_VIEW: TourView = { longitude: 103.742, latitude: 1.333, zoom: 14.2, pitch: 50, bearing: 15 };
const C: LngLat = [103.742, 1.333];
const PLACES: AdPlace[] = [
  { name: "Jurong East MRT", type: "station", pos: [103.7422, 1.3331] },
  { name: "Jem", type: "building", pos: [103.7433, 1.3334] },
  { name: "Blk 135", type: "building", pos: [103.7385, 1.3362] },
  { name: "Bus stop 28009", type: "bus_stop", pos: [103.7462, 1.3301] },
];

function mod(id: string, label: string, geometry: WorldModifier["geometry"], effects: WorldModifier["effects"], builtYear: number, kind?: string): WorldModifier {
  return { id, label, geometry, effects, economics: { capexUsd: 400_000, annualOpexUsd: 0, lifetimeYears: 20 }, metadata: { createdBy: "user", confidence: "calibrated proxy", builtYear }, ...(kind ? { kind } : {}) };
}
const MODS: WorldModifier[] = [
  mod("m1", "Cycle lane on Gateway Drive", lineAt([103.7445, 1.3345], 640, 70), { safetyDelta: { cycle: 0.3 }, cycleMaxKmExtension: 1, shadeDelta: 0.2 }, 2027, "cycle_lane"),
  mod("m2", "Solar panels on Jem", squareAt([103.7433, 1.3334], 80), { solarAnnualKWhDelta: 400_000 }, 2026, "solar"),
  mod("m3", "Bus stop 3", { type: "Point", coordinates: [103.739, 1.3305] }, { busWaitDeltaMin: -3 }, 2029, "bus_stop"),
  mod("m4", "Good low-cost green street", lineAt([103.7405, 1.3352], 220, 160), { carTimePenaltyMin: 4, shadeDelta: 0.45 }, 2030, "road_to_green"),
  mod("m5", "Pricing zone", squareAt([103.7418, 1.3318], 300), { costMultiplier: { car: 1.25 } }, 2031, "congestion_zone"),
];
const SHOCKS: Shock[] = [
  { type: "heatwave", startYear: 2030, durationYears: 2, severity: 0.7 },
  { type: "oil_price_spike", startYear: 2032, durationYears: 1, carCostIncreasePct: 30 },
];
const SUMMARY = { cumulativeCO2AvoidedTonnes: 12_437.6, costPerTonneUsd: 213.4, heatExposureReducedPct: 8, totalCapexUsd: 2_000_000, tripsShiftedPerDay: 1_254 };
const INPUT: TourInput = { areaName: "Jurong East", modifiers: MODS, summary: SUMMARY, shocks: SHOCKS };
const SCENE: AdScene = { input: INPUT, areaView: AREA_VIEW, places: PLACES };
const SCRIPT: TourScript = recipeScript(INPUT);
const NAMES = [...PLACES.map((p) => p.name), ...MODS.map((m) => m.label), INPUT.areaName];

const fitsRule = (t: AdTrack) => t.descriptions.every((d) => (d.durationSec + AD.gapSec <= d.effectiveStopSec + 1e-9) === d.fits && (d.fits || t.report.some((r) => /NOT FITTED/.test(r))));

// ---- Descriptions are built --------------------------------------------------------------------

console.log("== Descriptions for the fixture tour ==");
const track = buildDescriptionTrack(SCRIPT, SCENE);
check("the fixture script is a valid tour", validateScript(SCRIPT, INPUT, "recipe").ok);
check("one description per stop", track.descriptions.length === SCRIPT.shots.length && track.descriptions.every((d, i) => d.shotId === SCRIPT.shots[i].id));
check("no description is empty", track.descriptions.every((d) => d.text.trim().length > 0 && d.kept.length > 0));
check("deterministic", JSON.stringify(buildDescriptionTrack(SCRIPT, SCENE)) === JSON.stringify(track));
check("the script passed in is not modified, and captions are untouched", JSON.stringify(SCRIPT) === JSON.stringify(recipeScript(INPUT)) && track.script.shots.every((s, i) => s.caption === SCRIPT.shots[i].caption && s.id === SCRIPT.shots[i].id));
check("every stop keeps the clause that says where the view is, first", track.descriptions.every((d) => d.kept[0]?.kind === "where"));
check("a change stop keeps what it looks like and its size (the minimum description)", track.descriptions.filter((_, i) => SCRIPT.shots[i].target.type === "change").every((d) => d.kept.some((c) => c.kind === "look")));
check(`spoken text is never longer than the voice route takes (${MAX_SPEAK_CHARS} characters)`, track.descriptions.every((d) => d.spokenText.length <= MAX_SPEAK_CHARS));
for (const d of track.descriptions) console.log(`    ${d.shotId} ${d.stopSec}s→${d.effectiveStopSec}s (${d.durationSec}s ${d.durationBasis}): ${d.text}`);

// ---- Every number is in the scene facts --------------------------------------------------------

console.log("== Numbers ==");
for (const mode of ["standard", "extended"] as const) {
  const t = buildDescriptionTrack(SCRIPT, SCENE, { mode });
  const bad = t.descriptions.map((d) => ({ d, c: checkNumbers(d.text, descriptionNumbers(d)) })).filter((x) => !x.c.ok);
  check(`${mode}: every number in every description is in that description's facts (checkNumbers)`, bad.length === 0, bad.map((x) => `${x.d.shotId}: ${x.c.unsupported.join(", ")}`).join(" | "));
  const noSource = t.descriptions.flatMap((d) => d.facts).filter((f) => !f.source || !f.label || !Number.isFinite(f.value) || !Number.isFinite(f.raw));
  check(`${mode}: every fact has a label, a source and the value it was rounded from`, noSource.length === 0);
  const off = t.descriptions.flatMap((d) => d.facts).filter((f) => Math.abs(f.value - f.raw) > (f.unit === "m" || f.unit === "m²" ? 5.001 : f.unit === "km" ? 0.0501 : f.unit === "ha" ? 0.00501 : f.unit === "degrees" ? 0.5001 : 1e-9));
  check(`${mode}: every written figure is within its rounding of the raw value`, off.length === 0, off.map((f) => `${f.label} ${f.value} vs ${f.raw}`).join(" | "));
}
check("an invented number is caught by the same check", !checkNumbers(`${track.descriptions[1].text} It is 977 m wide.`, descriptionNumbers(track.descriptions[1])).ok);

// Recompute figures from the geometry, independently of the description code.
const full = buildDescriptionTrack(SCRIPT, SCENE, { mode: "extended" });
const descOf = (id: string) => full.descriptions[SCRIPT.shots.findIndex((s) => s.target.type === "change" && s.target.modifierId === id)];
const lane = descOf("m1"), roof = descOf("m2");
const laneLen = Math.round(measure(MODS[0].geometry).lengthM / 10) * 10;
check(`cycle lane: the length written is measure(geometry) rounded to 10 m (${laneLen} m)`, lane.text.includes(`a ${laneLen} m line`), lane.text);
const laneDist = writtenDistance(distM(C, geometryCentre(MODS[0].geometry))).text;
check(`cycle lane: the distance from the area centre is recomputed here (${laneDist})`, lane.text.includes(`${laneDist} ${compass8(Math.atan2((geometryCentre(MODS[0].geometry)[0] - C[0]) * Math.cos((C[1] * Math.PI) / 180), geometryCentre(MODS[0].geometry)[1] - C[1]) * 180 / Math.PI)} of the area centre`), lane.text);
const roofArea = Math.round(measure(MODS[1].geometry).areaM2 / 10) * 10;
check(`solar roof: the area written is measure(geometry) (${roofArea} m²)`, roof.text.includes(`${roofArea} m²`), roof.text);
check("solar roof: the named place it sits on is named", /at Jem\b/.test(roof.text), roof.text);
check("solar roof: object counts come from the scene (rows of panels)", /\d+ rows? of panels/.test(roof.text), roof.text);
check("solar roof: colour is given with what it marks", /dark blue marks solar panels/.test(roof.text), roof.text);
check("a stop for a line says which way the camera travels or turns", /The camera travels along it, west to east\./.test(lane.text), lane.text);

// ---- The fit rule --------------------------------------------------------------------------------

console.log("== Fit ==");
for (const [name, t] of [["standard", track], ["extended", full]] as const) {
  check(`${name}: spoken length + ${AD.gapSec}s gap ≤ the stop's effective length, for every stop`, t.descriptions.every((d) => d.fits && d.durationSec + AD.gapSec <= d.effectiveStopSec + 1e-9), t.report.join(" | "));
  check(`${name}: a stop is only ever lengthened, never beyond ${AD.maxStopSec}s`, t.descriptions.every((d) => d.effectiveStopSec >= d.stopSec && d.effectiveStopSec <= AD.maxStopSec && Math.abs(d.effectiveStopSec - d.stopSec - d.extendedBySec) < 1e-6));
  check(`${name}: the returned script carries the effective lengths`, t.script.shots.every((s, i) => s.durationSec === t.descriptions[i].effectiveStopSec));
  check(`${name}: the length used is the estimate for the spoken text`, t.descriptions.every((d) => d.durationBasis === "estimated" && Math.abs(d.durationSec - estimateSpeechSec(d.spokenText)) < 0.11));
  const silent = t.descriptions.filter((d) => (d.dropped.length > 0 || d.extendedBySec > 0) && !t.report.some((r) => r.startsWith(`Stop ${t.descriptions.indexOf(d) + 1}:`)));
  check(`${name}: every drop and every extension is in the report`, silent.length === 0);
}
check("standard: shortening drops the lowest-priority clauses first", track.descriptions.every((d) => !d.dropped.length || Math.min(...d.dropped.map((c) => c.priority)) >= Math.max(...d.kept.map((c) => c.priority))));
check("standard: kept + dropped is every clause written", track.descriptions.every((d) => d.kept.length + d.dropped.length === d.clauses.length));
check("standard: nothing of the minimum (priority ≤ 2) is dropped", track.descriptions.every((d) => d.dropped.every((c) => c.priority > AD.minimumPriority)));
check(`extended: stops are lengthened instead of dropping clauses; anything dropped is only at the ${AD.maxStopSec}s limit, and reported`, full.totalExtendedSec >= track.totalExtendedSec && full.descriptions.some((d) => d.dropped.length === 0 && d.extendedBySec > 0) && full.descriptions.every((d, i) => d.dropped.length === 0 || (d.effectiveStopSec === AD.maxStopSec && full.report.some((r) => r.startsWith(`Stop ${i + 1}:`) && /left out/.test(r)))));
check("speech is never sped up: the rate constants are the only rates used", AD_SPEECH_RATE.spaced.unitsPerMin === 160 && AD_SPEECH_RATE.unspaced.unitsPerMin === 260 && Object.values(AD_LANG_FAMILY).every((f) => f in AD_SPEECH_RATE));
console.log(`    standard report: ${track.report.length} lines, +${track.totalExtendedSec}s; extended: +${full.totalExtendedSec}s`);
for (const r of track.report) console.log(`      · ${r}`);

// A stop too short for any description is extended, not left silent.
const shortScript: TourScript = { ...SCRIPT, shots: SCRIPT.shots.map((s) => ({ ...s, durationSec: 3 })) };
const short = buildDescriptionTrack(shortScript, SCENE);
check("3-second stops: every description is still there and every stop is lengthened to fit it", short.descriptions.every((d) => d.text.length > 0 && d.fits && d.extendedBySec > 0) && fitsRule(short));
check("3-second stops: each extension is reported", short.descriptions.every((_, i) => short.report.some((r) => r.startsWith(`Stop ${i + 1}: lengthened`))));

// Real clip lengths replace the estimate.
const measured = new Map<string, number>();
for (const d of track.descriptions) measured.set(d.spokenText, d.durationSec * 0.8);
const fast = buildDescriptionTrack(SCRIPT, SCENE, { measured });
check("measured clips: where the text is unchanged its real length is used", fast.descriptions.some((d) => d.durationBasis === "measured") && fast.descriptions.every((d) => d.durationBasis !== "measured" || Math.abs(d.durationSec - Math.round(measured.get(d.spokenText)! * 10) / 10) < 1e-9) && fitsRule(fast));
const slowMap = new Map<string, number>();
for (const d of track.descriptions) slowMap.set(d.spokenText, d.durationSec * 1.6);
const slow = buildDescriptionTrack(SCRIPT, SCENE, { measured: slowMap });
check("measured clips 60% slower than estimated: descriptions are shortened or stops lengthened, and the rule still holds", slow.descriptions.every((d) => d.fits) && fitsRule(slow) && (slow.totalExtendedSec > track.totalExtendedSec || slow.descriptions.some((d, i) => d.kept.length < track.descriptions[i].kept.length)));
check("measured clips: other texts are estimated with the measured correction, not the bare assumption", slow.descriptions.filter((d) => d.durationBasis === "estimated").every((d) => d.durationSec > estimateSpeechSec(d.spokenText)));

// Something that cannot be fitted is reported, not hidden.
const huge = new Map<string, number>();
for (let round = 0; round < 6; round++) for (const d of buildDescriptionTrack(SCRIPT, SCENE, { measured: huge }).descriptions) huge.set(d.spokenText, 45);
const stuck = buildDescriptionTrack(SCRIPT, SCENE, { measured: huge });
check("a clip longer than the longest stop allowed is reported as NOT FITTED", stuck.descriptions.some((d) => !d.fits) && stuck.descriptions.filter((d) => !d.fits).every((d) => stuck.report.some((r) => r.startsWith(`Stop ${stuck.descriptions.indexOf(d) + 1}: NOT FITTED`))) && stuck.descriptions.every((d) => d.text.length > 0));

// Without the caption (description only).
check("by default the caption is not in the spoken text", track.descriptions.every((d) => d.spokenText === d.text));
const withCap = buildDescriptionTrack(SCRIPT, SCENE, { includeCaption: true });
check("includeCaption: the caption is voiced first, counts toward the time, and the rule still holds", withCap.descriptions.every((d, i) => d.spokenText.startsWith(SCRIPT.shots[i].caption) && d.spokenText.endsWith(d.text) && d.durationSec > track.descriptions[i].durationSec - 1e-9) && fitsRule(withCap) && withCap.totalExtendedSec > track.totalExtendedSec);

// Speech estimate.
check("estimate: empty text takes no time", estimateSpeechSec("") === 0 && speechUnits("   ") === 0);
check("estimate: numbers are counted as the words they are read as", speechUnits("1,240 m") === 6 && speechUnits("300 m") === 3 && speechUnits("0.35 ha") === 5 && speechUnits("in 2031") === 4);
check("estimate: 160 words take a minute plus sentence pauses", Math.abs(estimateSpeechSec(`${Array(160).fill("word").join(" ")}.`) - (60 + AD.sentencePauseSec)) < 0.11);
check("estimate: unspaced scripts are counted in characters", speechUnits("视图向北", "unspaced") === 4 && estimateSpeechSec("视图向北。", "zh") > 0);

// Clip length from a WAV header (the voice route returns WAV).
const twoSec = pcmToWav(new Uint8Array(TTS_SAMPLE_RATE * 2 * 2));
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
check("clip length: a 2-second 24 kHz mono 16-bit WAV reads as 2 s", Math.abs((wavDurationSec(ab(twoSec)) ?? 0) - 2) < 1e-9);
check("clip length: not a WAV, or too short → null (the estimate is used)", wavDurationSec(new ArrayBuffer(10)) === null && wavDurationSec(ab(Buffer.from("x".repeat(64)))) === null && wavDurationSec(ab(pcmToWav(new Uint8Array(0)))) === null);

// ---- Rules fire on bad text ----------------------------------------------------------------------

console.log("== Rules ==");
for (const mode of ["standard", "extended"] as const) {
  const t = buildDescriptionTrack(SCRIPT, SCENE, { mode });
  const bad = t.descriptions.map((d, i) => ({ d, issues: checkDescriptionRules(d.text, SCRIPT.shots[i].caption, NAMES) })).filter((x) => x.issues.length);
  check(`${mode}: every description written by code passes every rule`, bad.length === 0, bad.map((x) => `${x.d.shotId}: ${x.issues.map((i) => `${i.rule} (${i.detail})`).join("; ")}`).join(" | "));
}
const fires = (text: string, rule: string, caption = "") => checkDescriptionRules(text, caption).some((i) => i.rule === rule);
const OK_TEXT = "The view moves to the lane, 420 m north of the area centre, facing east. It is a 640 m line with 26 trees.";
check("a good description raises nothing", checkDescriptionRules(OK_TEXT).length === 0, JSON.stringify(checkDescriptionRules(OK_TEXT)));
check("objective: a judgement fires", fires("The view is an impressive new cycle lane.", "objective"));
check("objective: an outcome claim fires (what it means, not what is seen)", fires("The view is a lane. It reduces heat for walkers.", "objective") && fires("The view is a lane that avoids 300 tonnes of CO2.", "objective"));
check("present-tense: future tense fires", fires("The view will move to the lane.", "present-tense"));
check("present-tense: past tense and passive perfect fire", fires("The view was the lane.", "present-tense") && fires("The view is a lane that has been planted.", "present-tense"));
check("present-tense: first and second person fire", fires("The view is the lane. You see trees.", "present-tense") && fires("The view is the lane we planted.", "present-tense"));
check("colour-encodes: a colour with no meaning fires", fires("The view is the lane. It is green.", "colour-encodes"));
check("colour-encodes: a colour with what it marks does not", !fires("The view is the lane. On the ground, green marks cycle space.", "colour-encodes"));
check("colour-encodes: a fancy colour word fires", fires("The view is the lane. Turquoise marks cycle space.", "colour-encodes"));
check("context-first: a description that starts with detail fires", fires("It is a line 640 m long. The view moves to the lane.", "context-first"));
check("units: a bare number fires", fires("The view is the lane. It is 640 long.", "units"));
check("units: a year is not a bare number", !fires("The view is the whole area. In 2030, 4 of the 5 changes are drawn as built; dashed outlines mark the 1 not built yet.", "units"));
check("not-in-caption: repeating a caption sentence fires", fires("The view is the lane. Solar panels that generate clean electricity on site.", "not-in-caption", "Solar roof (0.64 ha), built in 2026. Solar panels that generate clean electricity on site."));
check("empty: an empty description fires", fires("  ", "empty"));
check("a name from the data is not judged as wording (\"Good low-cost green street\")", !checkDescriptionRules("The view moves to Good low-cost green street, 250 m north-west of the area centre, with the camera facing north.", "", NAMES).length);

// ---- Words -------------------------------------------------------------------------------------

console.log("== Words ==");
check("compass: eight directions, wrapping", compass8(0) === "north" && compass8(44) === "north-east" && compass8(-90) === "west" && compass8(359) === "north" && compass8(180) === "south" && compass8(495) === "south-east");
const colourWords = Object.values(KIND_META).flatMap((m) => [basicColourName(m.color), basicColourName(m.cbColor)]);
check("colours: every legend colour (both palettes) gets a basic colour word", colourWords.every((w) => BASIC_COLOURS.includes(w.replace(/^(light|dark) /, "") as (typeof BASIC_COLOURS)[number])), [...new Set(colourWords)].join(", "));
check("colours: known swatches", basicColourName([220, 38, 38]) === "red" && basicColourName([37, 78, 140]) === "dark blue" && basicColourName([74, 170, 96]) === "green" && basicColourName([168, 85, 247]) === "purple" && basicColourName([226, 232, 240]) === "white");
check("distance: rounded to 10 m, then to 0.1 km", writtenDistance(424).text === "420 m" && writtenDistance(3).text === "10 m" && writtenDistance(1249).text === "1.2 km" && writtenDistance(996).text === "1 km");
const loc = locationWords([103.7433, 1.33345], C, PLACES);
check("location: distance and direction from the centre, and the nearest named place", /^\d+ m (north-)?east of the area centre$/.test(loc.fromCentre) && loc.nearestName === "Jem" && loc.nearest === "at Jem", JSON.stringify(loc));
check("location: no places known → no place is named", locationWords([103.75, 1.34], C).nearest === null);

// The stress-test picture mirrors what ShockAtmosphere draws.
const extras = fs.readFileSync(path.join(process.cwd(), "components/next/SceneExtras.tsx"), "utf8");
const atmos = [...extras.matchAll(/^\s+(\w+): \{ label: "([^"]+)", icon: \w+, css: "([^"]*)"/gm)].map((m) => ({ type: m[1], label: m[2], tinted: m[3].length > 0 }));
check("stress tests: labels and tints match ShockAtmosphere in SceneExtras.tsx", atmos.length === Object.keys(SHOCK_PICTURE).length && atmos.every((a) => SHOCK_PICTURE[a.type as Shock["type"]]?.label === a.label && (SHOCK_PICTURE[a.type as Shock["type"]].tint !== null) === a.tinted), JSON.stringify(atmos));
const heat = full.descriptions[SCRIPT.shots.findIndex((s) => s.target.type === "shock" && s.target.shockIndex === 0)];
check("stress-test stop: the on-screen label and the tint are described", /reads Heatwave, 2030 to 2031\./.test(heat.text) && /An orange tint over the map marks the stress test\./.test(heat.text), heat.text);

// ---- The map in words ----------------------------------------------------------------------------

console.log("== Map summary ==");
const items = planInWords({ areaName: "Jurong East", areaCentre: C, modifiers: MODS, year: 2028, places: PLACES, feasibility: { m5: "Needs attention" } });
check("one item per change, in plan order", items.length === MODS.length && items.every((it, i) => it.id === MODS[i].id));
check("each item has kind, location, size, build year and status", items.every((it) => it.kind && it.location && it.size && it.builtYear >= 2026 && (it.status === "built" || it.status === "planned") && it.sentence.includes(it.kind)));
check("status follows the year shown", items[0].status === "built" && items[2].status === "planned" && /Planned for 2029, not built in 2028/.test(items[2].sentence));
check("feasibility is added only where a result was given", items[4].sentence.includes("Feasibility screen: Needs attention.") && !items[0].sentence.includes("Feasibility"));
check("announcement: added", planChangeAnnouncement(MODS.slice(0, 2), MODS.slice(0, 3)) === "Added: Bus stop 3. 3 changes in the plan.");
check("announcement: removed, down to none", planChangeAnnouncement(MODS.slice(0, 1), []) === "Removed: Cycle lane on Gateway Drive. No changes in the plan.");
check("announcement: nothing changed → nothing said", planChangeAnnouncement(MODS, [...MODS]) === null);
check("announcement: many at once are counted, not listed", /^Added: 5 changes\. 5 changes in the plan\.$/.test(planChangeAnnouncement([], MODS) ?? ""));

// ---- Edge cases ----------------------------------------------------------------------------------

console.log("== Edge cases ==");
const emptyInput: TourInput = { areaName: "Jurong East", modifiers: [] };
const emptyTrack = buildDescriptionTrack(recipeScript(emptyInput), { input: emptyInput, areaView: AREA_VIEW });
check("empty plan: descriptions are still written and say that nothing is drawn", emptyTrack.descriptions.every((d) => d.text.length > 0 && d.fits) && /No changes are drawn/.test(emptyTrack.descriptions[0].text));
const noPlaces = buildDescriptionTrack(SCRIPT, { input: INPUT, areaView: AREA_VIEW }, { mode: "extended" });
check("no place data: no place is named, and the numbers still check", noPlaces.descriptions.every((d) => !/Jem|Blk|MRT/.test(d.text.replace(/Solar panels on Jem/g, "")) && checkNumbers(d.text, descriptionNumbers(d)).ok));
const cb = buildDescriptionTrack(SCRIPT, { ...SCENE, colourBlind: true }, { mode: "extended" });
check("colour-blind palette: the colour words follow the palette in use", cb.descriptions.some((d, i) => d.text !== full.descriptions[i].text) && cb.descriptions.every((d, i) => checkDescriptionRules(d.text, SCRIPT.shots[i].caption, NAMES).length === 0));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
