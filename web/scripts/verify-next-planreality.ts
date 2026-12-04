// verify-next-planreality.ts — checks for "Plan versus reality" (distance and bearing maths,
// screen placement, compass heading, share validation, storage).
//
// Run: npx tsx scripts/verify-next-planreality.ts
// No server, no browser, no phone. Exits non-zero on any failure.

import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { offset, lineAt, squareAt, type LngLat } from "@/lib/next/geo";
import { buildKindModifier } from "@/lib/next/kinds";
import {
  ASSUMED_HORIZONTAL_FOV_DEG, EARTH_RADIUS_M, PLAN_REALITY_MAX_CHANGES, bearingToScreenX, cameraHeadingDeg, compassWord, distanceWords, facingWord,
  haversineM, initialBearingDeg, isShareId, nearestFirst, normDeg, representativePoint, shareChangesFrom, smoothHeading, turnDeg, validatePlanRealityRequest,
  type PlanRealityChange,
} from "@/lib/next/planReality";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const near = (a: number | null, b: number, tol: number) => a != null && Math.abs(a - b) <= tol;

const JURONG: LngLat = [103.742, 1.333];

async function main() {
  // ---- distance ------------------------------------------------------------------------------
  // Hand-computed on a sphere of radius 6,371,008.8 m: a quarter of a great circle is πR/2.
  console.log("distance");
  const quarter = (Math.PI * 6_371_008.8) / 2; // 10,007,557.2 m
  check("the radius is the IUGG mean radius", EARTH_RADIUS_M === 6_371_008.8);
  check("zero distance to itself", haversineM(JURONG, JURONG) === 0);
  check("equator to pole is a quarter circle (10,007,557 m)", near(haversineM([0, 0], [0, 90]), 10_007_557.2, 0.5) && near(quarter, 10_007_557.2, 0.5), haversineM([0, 0], [0, 90]).toFixed(1));
  check("a quarter of the way round the equator is the same", near(haversineM([0, 0], [90, 0]), 10_007_557.2, 0.5));
  check("the far side of the Earth is half a circle (20,015,114 m)", near(haversineM([0, 0], [180, 0]), 20_015_114.4, 1));
  check("one degree of latitude is 111,195 m", near(haversineM([10, 0], [10, 1]), 111_195.08, 0.05), haversineM([10, 0], [10, 1]).toFixed(2));
  check("one degree of longitude at 60° north is half of that at the equator, within 5 m", near(haversineM([0, 60], [1, 60]), 111_195.08 / 2, 5), haversineM([0, 60], [1, 60]).toFixed(2));
  check("distance is the same in both directions", haversineM(JURONG, [103.75, 1.34]) === haversineM([103.75, 1.34], JURONG));
  // Against the repo's separate flat-ground helper: a point placed 250 m away reads as 250 m (within 1 m).
  for (const h of [0, 90, 135, 270]) check(`250 m on heading ${h}° reads as 250 m`, near(haversineM(JURONG, offset(JURONG, h, 250)), 250, 1), haversineM(JURONG, offset(JURONG, h, 250)).toFixed(2));

  // ---- bearing -------------------------------------------------------------------------------
  console.log("bearing");
  check("due north is 0°", near(initialBearingDeg([0, 0], [0, 1]), 0, 1e-9));
  check("due east on the equator is 90°", near(initialBearingDeg([0, 0], [1, 0]), 90, 1e-9));
  check("due south is 180°", near(initialBearingDeg([0, 1], [0, 0]), 180, 1e-9));
  check("due west on the equator is 270°", near(initialBearingDeg([1, 0], [0, 0]), 270, 1e-9));
  // From (0°, 0°) to (1°E, 1°N): atan2(sin1°·cos1°, sin1°) = atan(cos 1°) = 44.99564°.
  check("to 1°E 1°N from the origin is 44.9956°", near(initialBearingDeg([0, 0], [1, 1]), 44.99564, 1e-4), initialBearingDeg([0, 0], [1, 1]).toFixed(5));
  for (const h of [30, 120, 200, 315]) check(`a point placed on heading ${h}° reads as ${h}°`, near(initialBearingDeg(JURONG, offset(JURONG, h, 300)), h, 0.5), initialBearingDeg(JURONG, offset(JURONG, h, 300)).toFixed(2));
  check("bearings stay in 0 to 360", [[-1, 0], [0, -1], [-1, -1]].every((p) => { const b = initialBearingDeg([0, 0], p as LngLat); return b >= 0 && b < 360; }));

  // ---- angles --------------------------------------------------------------------------------
  console.log("angles");
  check("normDeg wraps", normDeg(-10) === 350 && normDeg(370) === 10 && normDeg(360) === 0 && normDeg(0) === 0);
  check("turn is the short way round", turnDeg(350, 10) === 20 && turnDeg(10, 350) === -20 && turnDeg(0, 180) === 180 && turnDeg(0, 181) === -179 && turnDeg(90, 90) === 0);

  // ---- screen placement ----------------------------------------------------------------------
  console.log("screen placement");
  check("the assumed field of view is a plausible angle", ASSUMED_HORIZONTAL_FOV_DEG > 20 && ASSUMED_HORIZONTAL_FOV_DEG < 120);
  const mid = bearingToScreenX(123, 123, 60);
  check("straight ahead is the centre", mid.x === 0.5 && mid.side === "ahead" && mid.turn === 0);
  check("half the field of view to the right is the right edge", near(bearingToScreenX(30, 0, 60).x, 1, 1e-12));
  check("half the field of view to the left is the left edge", near(bearingToScreenX(330, 0, 60).x, 0, 1e-12));
  // 15° right in a 60° picture: 0.5 + tan15° / (2·tan30°) = 0.5 + 0.267949 / 1.154701 = 0.732051.
  check("15° right in a 60° picture is at 0.7321", near(bearingToScreenX(15, 0, 60).x, 0.732051, 1e-6), String(bearingToScreenX(15, 0, 60).x));
  check("15° left mirrors it at 0.2679", near(bearingToScreenX(345, 0, 60).x, 0.267949, 1e-6));
  // Heading 350°, bearing 10°: a 20° turn right across north. 0.5 + tan20° / (2·tan30°) = 0.815208.
  check("placement works across north", near(bearingToScreenX(10, 350, 60).x, 0.815208, 1e-6));
  const r = bearingToScreenX(100, 0, 60), l = bearingToScreenX(260, 0, 60), back = bearingToScreenX(180, 0, 60);
  check("outside the picture on the right gives an arrow right", r.x === null && r.side === "right" && r.turn === 100);
  check("outside the picture on the left gives an arrow left", l.x === null && l.side === "left" && l.turn === -100);
  check("directly behind is off the picture", back.x === null && back.side !== "ahead");
  check("a narrower picture pushes the same bearing further out", (bearingToScreenX(10, 0, 40).x ?? 0) > (bearingToScreenX(10, 0, 60).x ?? 1));
  check("just past the edge is off the picture", bearingToScreenX(30.01, 0, 60).x === null);
  check("the default field of view is the assumed one", bearingToScreenX(10, 0).x === bearingToScreenX(10, 0, ASSUMED_HORIZONTAL_FOV_DEG).x);

  // ---- words ---------------------------------------------------------------------------------
  console.log("words");
  check("compass words", compassWord(0) === "north" && compassWord(22) === "north" && compassWord(23) === "north-east" && compassWord(90) === "east" && compassWord(225) === "south-west" && compassWord(359) === "north" && compassWord(-90) === "west");
  check("facing words", facingWord(0) === "ahead" && facingWord(-30) === "ahead" && facingWord(31) === "to your right" && facingWord(-90) === "to your left" && facingWord(180) === "behind you" && facingWord(-150) === "behind you");
  check("distance words round to 5 m", distanceWords(4) === "under 10 m" && distanceWords(42) === "about 40 m" && distanceWords(43) === "about 45 m" && distanceWords(998) === "about 1000 m" && distanceWords(1240) === "about 1.2 km" && distanceWords(NaN) === "");

  // ---- compass heading of the rear camera ----------------------------------------------------
  // Phone upright (beta 90°), not rolled. alpha is the anticlockwise turn from north.
  console.log("camera heading");
  check("upright, alpha 0: camera faces north", near(cameraHeadingDeg(0, 90, 0), 0, 1e-9));
  check("upright, alpha 90: camera faces west", near(cameraHeadingDeg(90, 90, 0), 270, 1e-9));
  check("upright, alpha 180: camera faces south", near(cameraHeadingDeg(180, 90, 0), 180, 1e-9));
  check("upright, alpha 270: camera faces east", near(cameraHeadingDeg(270, 90, 0), 90, 1e-9));
  check("tilted back 30° still faces the same way", near(cameraHeadingDeg(270, 60, 0), 90, 1e-9));
  check("lying flat has no camera heading", cameraHeadingDeg(40, 0, 0) === null && cameraHeadingDeg(40, 5, 3) === null);
  check("missing readings give no heading", cameraHeadingDeg(NaN, 90, 0) === null);
  check("smoothing takes the short way across north", near(smoothHeading(350, 10, 0.5), 0, 1e-9) && near(smoothHeading(10, 350, 0.25), 5, 1e-9));
  check("the first reading is taken as it is", smoothHeading(null, 370, 0.25) === 10 && smoothHeading(90, 100, 1) === 100 && smoothHeading(90, 100, 0) === 90);

  // ---- what is shared ------------------------------------------------------------------------
  console.log("share contents");
  const pt = offset(JURONG, 0, 100), lineMid = offset(JURONG, 90, 300), sqMid = offset(JURONG, 180, 500);
  const mods = [
    buildKindModifier("mobility_hub", { type: "Point", coordinates: pt }, 2028, "Mobility hub at the hawker centre"),
    buildKindModifier("road_to_green", lineAt(lineMid, 200, 90), 2031, "Green street to the station"),
    buildKindModifier("rooftop_farm", squareAt(sqMid, 80), 2026, "Rooftop farm by the canal"),
  ];
  const shared = shareChangesFrom(mods, { [mods[1].id]: "0123456789abcdef01234567", constructor: "x" });
  check("one entry per change, in plan order", shared.length === 3 && shared.every((c, i) => c.id === mods[i].id && c.label === mods[i].label && c.builtYear === mods[i].metadata.builtYear));
  check("only the fields the phone needs", shared.every((c) => Object.keys(c).every((k) => ["id", "label", "kind", "builtYear", "point", "checkId"].includes(k))) && !/capex|effects|economics|geometry|coordinates/i.test(JSON.stringify(shared)));
  check("kinds are plain names", shared.every((c) => c.kind.length > 0 && !/_/.test(c.kind)), shared.map((c) => c.kind).join(" | "));
  check("a point is marked where it is", haversineM(shared[0].point, pt) < 0.01);
  check("a line is marked at its middle", haversineM(shared[1].point, lineMid) < 2, haversineM(shared[1].point, lineMid).toFixed(2));
  check("a zone is marked at its centre", haversineM(shared[2].point, sqMid) < 2, haversineM(shared[2].point, sqMid).toFixed(2));
  check("a site check id is attached only to its own change", shared[1].checkId === "0123456789abcdef01234567" && shared[0].checkId === undefined && shared[2].checkId === undefined);
  check("representativePoint returns a fresh pair", representativePoint(mods[0].geometry) !== (mods[0].geometry as { coordinates: LngLat }).coordinates);

  const ranked = nearestFirst(shared, JURONG);
  check("nearest first: 100 m, 300 m, 500 m", ranked.map((c) => c.id).join() === shared.map((c) => c.id).join() && near(ranked[0].distanceM, 100, 1) && near(ranked[1].distanceM, 300, 2) && near(ranked[2].distanceM, 500, 2), ranked.map((c) => c.distanceM.toFixed(1)).join(", "));
  check("with bearings north, east, south", Math.abs(turnDeg(0, ranked[0].bearingDeg)) < 0.5 && near(ranked[1].bearingDeg, 90, 0.5) && near(ranked[2].bearingDeg, 180, 0.5), ranked.map((c) => c.bearingDeg.toFixed(2)).join(", "));
  check("order follows the person, not the plan", nearestFirst(shared, sqMid)[0].id === shared[2].id);

  // ---- validation ----------------------------------------------------------------------------
  console.log("validation");
  const good = { areaId: "jurong_east", changes: shared };
  const v = validatePlanRealityRequest(good, JURONG);
  check("a real share is accepted", v.ok === true && v.value.changes.length === 3 && v.value.areaId === "jurong_east");
  if (v.ok) {
    check("points keep their place to within 0.2 m", v.value.changes.every((c, i) => haversineM(c.point, shared[i].point) < 0.2));
    check("the site check id is kept", v.value.changes[1].checkId === "0123456789abcdef01234567" && !("checkId" in v.value.changes[0]));
  }
  const one = (over: Record<string, unknown>) => validatePlanRealityRequest({ areaId: "jurong_east", changes: [{ ...shared[0], ...over }] }, JURONG);
  const refused = (x: ReturnType<typeof one>) => x.ok === false && x.error.length > 0;
  check("not an object is refused", refused(validatePlanRealityRequest(null, JURONG)) && refused(validatePlanRealityRequest([], JURONG)) && refused(validatePlanRealityRequest("x", JURONG)));
  check("a bad area id is refused", refused(validatePlanRealityRequest({ areaId: "../etc", changes: shared }, JURONG)) && refused(validatePlanRealityRequest({ changes: shared }, JURONG)));
  check("changes must be a list", refused(validatePlanRealityRequest({ areaId: "jurong_east", changes: {} }, JURONG)));
  check("an empty plan is refused", refused(validatePlanRealityRequest({ areaId: "jurong_east", changes: [] }, JURONG)));
  const many = Array.from({ length: PLAN_REALITY_MAX_CHANGES + 1 }, (_, i) => ({ ...shared[0], id: `m${i}` }));
  check(`more than ${PLAN_REALITY_MAX_CHANGES} changes are refused`, refused(validatePlanRealityRequest({ areaId: "jurong_east", changes: many }, JURONG)) && validatePlanRealityRequest({ areaId: "jurong_east", changes: many.slice(1) }, JURONG).ok === true);
  check("a latitude over 90 is refused", refused(one({ point: [103.7, 91] })));
  check("a longitude over 180 is refused", refused(one({ point: [181, 1.3] })));
  check("a position that is not two finite numbers is refused", refused(one({ point: [103.7, NaN] })) && refused(one({ point: [103.7] })) && refused(one({ point: ["103.7", "1.3"] })) && refused(one({ point: null })) && refused(one({ point: [103.7, 1.3, 5] })) && refused(one({ point: [Infinity, 1.3] })));
  check("a position far from the area is refused", refused(one({ point: [77.59, 12.97] })) && refused(one({ point: offset(JURONG, 0, 31_000) })) && one({ point: offset(JURONG, 0, 29_000) }).ok === true);
  check("a planned year that is not a sensible whole number is refused", refused(one({ builtYear: 2030.5 })) && refused(one({ builtYear: "2030" })) && refused(one({ builtYear: 1200 })) && refused(one({ builtYear: 99999 })) && refused(one({ builtYear: undefined })));
  check("a site check id that is not an id is refused", refused(one({ checkId: "../../admin" })) && refused(one({ checkId: "abc" })) && refused(one({ checkId: 12 })) && refused(one({ checkId: "A".repeat(24) })));
  check("a change that is not an object is refused", refused(validatePlanRealityRequest({ areaId: "jurong_east", changes: ["x"] }, JURONG)));

  const messy = one({ label: `  Solar\u0000 on\n the\u202e roof ${"x".repeat(400)}`, kind: "k".repeat(300), id: "bad id with spaces", capexUsd: 5_000_000, effects: { shadeDelta: 1 }, geometry: { type: "Point", coordinates: [0, 0] }, note: "extra" });
  check("long text is cut, control characters removed", messy.ok === true && messy.value.changes[0].label.length === 120 && messy.value.changes[0].label.startsWith("Solar on the roof x") && messy.value.changes[0].kind.length === 60);
  check("fields that are not part of a share are dropped", messy.ok === true && Object.keys(messy.value.changes[0]).sort().join() === "builtYear,id,kind,label,point");
  check("an id that is not safe is replaced", messy.ok === true && messy.value.changes[0].id === "change_1");
  const blank = one({ label: "   ", kind: 7 });
  check("a missing label gets a plain name", blank.ok === true && blank.value.changes[0].label === "Change 1" && blank.value.changes[0].kind === "");
  const dup = validatePlanRealityRequest({ areaId: "jurong_east", changes: [shared[0], shared[0]] }, JURONG);
  check("repeated ids are made different", dup.ok === true && dup.value.changes[0].id !== dup.value.changes[1].id);

  // ---- storage -------------------------------------------------------------------------------
  console.log("storage");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "helios-planreality-"));
  try {
    const store = await import("@/lib/next/planRealityStore");
    const opts = { dir: path.join(dir, "shares") };
    const input = { areaId: "jurong_east", areaName: "Jurong East", changes: (v as { value: { changes: PlanRealityChange[] } }).value.changes };
    const a = await store.saveShare(input, opts), b = await store.saveShare(input, opts);
    check("ids are 24 hex characters and differ each time", isShareId(a.id) && isShareId(b.id) && a.id !== b.id, a.id);
    const back = await store.loadShare(a.id, opts);
    check("round trip returns the same share", !!back && JSON.stringify(back) === JSON.stringify(a) && back.areaName === "Jurong East" && back.changes.length === 3 && back.changes[1].checkId === "0123456789abcdef01234567");
    check("the stored file holds nothing but the share", !/capex|effects|economics|geometry/i.test(await fs.readFile(path.join(opts.dir, `${a.id}.json`), "utf8")));
    check("a share lasts 7 days", Date.parse(a.expiresAt) - Date.parse(a.createdAt) === 7 * 24 * 60 * 60 * 1000);
    await fs.writeFile(path.join(dir, "secret.json"), JSON.stringify({ id: "x", createdAt: new Date().toISOString(), changes: [] }));
    const evil = ["../secret", "..%2Fsecret", `${a.id}/../${a.id}`, `${a.id}.json`, `../${a.id}`, a.id.toUpperCase(), "abc", "", "g".repeat(24), `${a.id}\u0000`, ` ${a.id}`, "a".repeat(25), "a".repeat(23)];
    const results = await Promise.all(evil.map((e) => store.loadShare(e, opts)));
    check("ids are validated strictly: traversal and odd ids rejected", evil.every((e) => !isShareId(e)) && results.every((x) => x === null) && !isShareId(123 as unknown) && !isShareId(null));
    check("an unknown id gives nothing", (await store.loadShare("0123456789abcdef01234567", opts)) === null);
    const day = 24 * 60 * 60 * 1000;
    const fresh = await store.saveShare(input, { ...opts, now: Date.now() - 6 * day });
    const old = await store.saveShare(input, { ...opts, now: Date.now() - 8 * day });
    check("a 6-day-old share still loads", (await store.loadShare(fresh.id, opts)) !== null);
    const expired = await store.loadShare(old.id, opts);
    const left = await fs.readdir(opts.dir);
    check("an 8-day-old share is expired and deleted on read", expired === null && !left.some((f) => f.startsWith(old.id)));
    await fs.writeFile(path.join(opts.dir, `${b.id}.json`), "{not json");
    check("a damaged file gives nothing and is removed", (await store.loadShare(b.id, opts)) === null && !(await fs.readdir(opts.dir)).some((f) => f.startsWith(b.id)));
    check("time passing expires a share", (await store.loadShare(a.id, { ...opts, now: Date.now() + 8 * day })) === null && (await store.loadShare(a.id, opts)) === null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  console.log(`\n${passed} passed, ${failed + 1} failed`);
  process.exit(1);
});
