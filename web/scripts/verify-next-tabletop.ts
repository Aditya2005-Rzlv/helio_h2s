// verify-next-tabletop.ts — checks for Tabletop city (marks, perspective mapping, tokens, smoothing, sheet).
//
// Run: npx tsx scripts/verify-next-tabletop.ts
// No server, no browser, no camera: every frame is drawn in code, as a sheet seen at an angle.
// What this cannot check is a real camera, real ink and real light; see lib/next/tabletop.ts.

import {
  CENTRE_VIEW_WIDTH_M, DEFAULT_PROFILE, MARK_COLOUR, MISS_FRAMES, PAPERS, PERSIST_FRAMES, STILL_MM, TOKEN_COLOURS,
  applyHomography, calibrateRange, emptyTracker, findBlobs, gridRef, hueInRange, labelPixels, lngLatToSheet, onMap, orderCorners,
  parseProfile, profileConflicts, readFrame, rgbToHsv, sheetSpec, sheetToLngLat, solveHomography, stableTracks, stepTracker, tokenSummary,
  type Bounds, type Calibration, type ColourClass, type ColourProfile, type Frame, type FrameReading, type SheetSpec, type TokenKind, type TokenReading,
} from "../lib/next/tabletop";
import { proposeChanges } from "../lib/next/tabletopChanges";
import { distM, geometryCentre, type LngLat, type XY } from "../lib/next/geo";
import { kindOf } from "../lib/next/kinds";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const show = (v: unknown) => JSON.stringify(v);
const near = (a: XY, b: XY, tol: number) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;
/** The refusal a reading carries, or null when the frame was read. */
const refusal = (r: FrameReading) => (r.ok === false ? r : null);
const why = (r: FrameReading) => refusal(r)?.reason ?? "read";
const said = (r: FrameReading) => refusal(r)?.message ?? "";
const calSaid = (c: Calibration) => (c.ok === false ? c.message : "ok");

// ---- a synthetic camera ----------------------------------------------------------------------

type RGB = [number, number, number];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const INK: Record<ColourClass, RGB> = Object.fromEntries([["mark", hex(MARK_COLOUR.print)], ...TOKEN_COLOURS.map((t) => [t.kind, hex(t.print)])]) as Record<ColourClass, RGB>;
const DESK: RGB = [92, 84, 76];
const PAPER: RGB = [236, 236, 232];

interface Thing { at: XY; sizeMm: number; colour: RGB; shape?: "disc" | "square" }
interface Scene {
  sheet: SheetSpec;
  /** Where the sheet's four mark centres land in the picture: the known perspective warp. */
  corners: XY[];
  things?: Thing[];
  /** Marks left out (0 = top left, clockwise), as if covered. */
  hideMarks?: number[];
  /** Per-channel gain: a dim or tinted light. */
  light?: RGB;
  width?: number;
  height?: number;
}

/** Draw the sheet as the camera would see it: each pixel is traced back onto the sheet. */
function render(scene: Scene): Frame {
  const width = scene.width ?? 640, height = scene.height ?? 360;
  const { sheet } = scene;
  const back = solveHomography(scene.corners, sheet.marks)!;
  const data = new Uint8ClampedArray(width * height * 4);
  const half = sheet.markMm / 2;
  const light = scene.light ?? [1, 1, 1];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [sx, sy] = applyHomography(back, [x + 0.5, y + 0.5]);
      let c = DESK;
      if (sx >= 0 && sx <= sheet.widthMm && sy >= 0 && sy <= sheet.heightMm) {
        c = PAPER;
        sheet.marks.forEach((m, i) => {
          if (!scene.hideMarks?.includes(i) && Math.abs(sx - m[0]) <= half && Math.abs(sy - m[1]) <= half) c = INK.mark;
        });
      }
      for (const t of scene.things ?? []) {
        const dx = sx - t.at[0], dy = sy - t.at[1], r = t.sizeMm / 2;
        if (t.shape === "square" ? Math.abs(dx) <= r && Math.abs(dy) <= r : dx * dx + dy * dy <= r * r) c = t.colour;
      }
      const i = (y * width + x) * 4;
      data[i] = c[0] * light[0]; data[i + 1] = c[1] * light[1]; data[i + 2] = c[2] * light[2]; data[i + 3] = 255;
    }
  return { data, width, height };
}

const token = (kind: TokenKind, at: XY, sizeMm = 25): Thing => ({ at, sizeMm, colour: INK[kind] });

// Jurong East's simulated district, as app/api/next/feasibility reports it.
const EXTENT: Bounds = { west: 103.72012, south: 1.32, east: 103.75933, north: 1.355 };
const sheet = sheetSpec(EXTENT, "a3", "district");
/** A camera looking down at an angle: the far edge of the sheet is shorter in the picture than the near edge. */
const CORNERS: XY[] = [[118, 34], [536, 42], [596, 334], [52, 322]];
const toImage = solveHomography(sheet.marks, CORNERS)!;

const PLACED: { kind: TokenKind; at: XY }[] = [
  { kind: "solar", at: [120, 70] },
  { kind: "solar", at: [300, 200] },
  { kind: "trees", at: [210, 120] },
  { kind: "ev_charging", at: [340, 60] },
  { kind: "rooftop_farm", at: [90, 210] },
];

function main() {
  console.log("\nColour");
  check("pure red, green and blue have hues 0, 120 and 240", show([rgbToHsv(255, 0, 0)[0], rgbToHsv(0, 255, 0)[0], rgbToHsv(0, 0, 255)[0]]) === show([0, 120, 240]));
  check("grey has no saturation", rgbToHsv(128, 128, 128)[1] === 0);
  check("a hue band may wrap past 360", hueInRange(355, { hMin: 340, hMax: 20, sMin: 0, vMin: 0 }) && hueInRange(10, { hMin: 340, hMax: 20, sMin: 0, vMin: 0 }) && !hueInRange(180, { hMin: 340, hMax: 20, sMin: 0, vMin: 0 }));
  for (const c of ["mark", ...TOKEN_COLOURS.map((t) => t.kind)] as ColourClass[]) {
    const [h, s, v] = rgbToHsv(...INK[c]);
    const r = DEFAULT_PROFILE[c];
    check(`the legend ink for ${c} falls in its own default range`, hueInRange(h, r) && s >= r.sMin && v >= r.vMin, `h ${h.toFixed(0)} s ${s.toFixed(2)} v ${v.toFixed(2)}`);
  }
  check("no two default colour bands overlap", profileConflicts(DEFAULT_PROFILE).length === 0, show(profileConflicts(DEFAULT_PROFILE)));
  check("the mark colour is not a token colour", !TOKEN_COLOURS.some((t) => hueInRange(rgbToHsv(...INK.mark)[0], t.range)));
  const clash: ColourProfile = { ...DEFAULT_PROFILE, rooftop_farm: { hMin: 20, hMax: 50, sMin: 0.5, vMin: 0.4 } };
  check("overlapping bands are reported as a pair", show(profileConflicts(clash)) === show([["solar", "rooftop_farm"]]), show(profileConflicts(clash)));
  check("a stored profile is read back", show(parseProfile(JSON.parse(JSON.stringify(DEFAULT_PROFILE)))) === show(DEFAULT_PROFILE));
  check("a malformed stored profile is rejected", parseProfile({ mark: { hMin: "x" } }) === null && parseProfile(null) === null && parseProfile({ ...DEFAULT_PROFILE, solar: { hMin: 0, hMax: 500, sMin: 0, vMin: 0 } }) === null);

  console.log("\nPerspective mapping");
  const known = [1.1, 0.12, 40, -0.08, 0.95, 25, 0.0004, -0.0003, 1];
  const src: XY[] = [[0, 0], [400, 0], [400, 280], [0, 280]];
  const solved = solveHomography(src, src.map((p) => applyHomography(known, p)));
  const probes: XY[] = [[200, 140], [37, 251], [399, 1], [123.4, 56.7]];
  const worst = solved ? Math.max(...probes.map((p) => { const a = applyHomography(solved, p), b = applyHomography(known, p); return Math.hypot(a[0] - b[0], a[1] - b[1]); })) : Infinity;
  check("four point pairs recover a known mapping", worst < 1e-6, `worst error ${worst.toExponential(2)}`);
  check("every entry of the mapping is recovered", !!solved && solved.every((v, i) => Math.abs(v - known[i]) < 1e-7));
  check("three points in a line are refused", solveHomography([[0, 0], [10, 0], [20, 0], [0, 10]], src) === null);
  check("four points in a line are refused", solveHomography([[0, 0], [10, 10], [20, 20], [30, 30]], src) === null);
  check("fewer than four points are refused", solveHomography(src.slice(0, 3), src.slice(0, 3)) === null);
  const there = solveHomography(sheet.marks, CORNERS)!, backAgain = solveHomography(CORNERS, sheet.marks)!;
  check("the mapping and its reverse undo each other", near(applyHomography(backAgain, applyHomography(there, [200, 100])), [200, 100], 1e-6));

  console.log("\nThe sheet");
  for (const paper of ["a3", "a4"] as const)
    for (const view of ["district", "centre"] as const) {
      const s = sheetSpec(EXTENT, paper, view);
      const P = PAPERS[paper];
      const inside = (b: { x: number; y: number; w: number; h: number }) => b.x >= 0 && b.y >= 0 && b.x + b.w <= P.widthMm && b.y + b.h <= P.heightMm;
      const half = s.markMm / 2;
      const clear = s.marks.every((m) => m[0] + half <= s.map.x || m[0] - half >= s.map.x + s.map.w);
      check(`${paper} ${view}: the map and strip are on the paper and the marks are clear of them`, inside(s.map) && inside(s.strip) && clear && s.strip.y >= s.map.y + s.map.h && s.marks.every((m) => m[0] - half >= 0 && m[1] - half >= 0 && m[0] + half <= P.widthMm && m[1] + half <= P.heightMm));
      const widthM = distM([s.bounds.west, s.bounds.south], [s.bounds.east, s.bounds.south]), heightM = distM([s.bounds.west, s.bounds.south], [s.bounds.west, s.bounds.north]);
      check(`${paper} ${view}: the ground shown has the shape of the map rectangle`, Math.abs(widthM / heightM - s.map.w / s.map.h) < 0.002, `${(widthM / heightM).toFixed(4)} against ${(s.map.w / s.map.h).toFixed(4)}`);
      check(`${paper} ${view}: metres per millimetre matches the ground width`, Math.abs(s.metresPerMm - widthM / s.map.w) < 1e-3);
      if (view === "district") check(`${paper} district: the whole extent is on the map`, s.bounds.west <= EXTENT.west + 1e-9 && s.bounds.east >= EXTENT.east - 1e-9 && s.bounds.south <= EXTENT.south + 1e-9 && s.bounds.north >= EXTENT.north - 1e-9);
      else check(`${paper} centre: the close-up is ${CENTRE_VIEW_WIDTH_M} m wide around the extent's centre`, Math.abs(widthM - CENTRE_VIEW_WIDTH_M) < 1 && Math.abs((s.bounds.west + s.bounds.east) / 2 - (EXTENT.west + EXTENT.east) / 2) < 1e-9);
    }
  const trip: LngLat[] = [[103.742, 1.3331], [103.7215, 1.3212], [103.7588, 1.3541]];
  check("longitude and latitude survive a round trip through the sheet", trip.every((p) => distM(sheetToLngLat(sheet, lngLatToSheet(sheet, p)), p) < 0.01));
  const mm: XY = [150, 90];
  check("sheet millimetres survive a round trip through longitude and latitude", near(lngLatToSheet(sheet, sheetToLngLat(sheet, mm)), mm, 1e-6));
  check("the map's top-left corner is the north-west corner", distM(sheetToLngLat(sheet, [sheet.map.x, sheet.map.y]), [sheet.bounds.west, sheet.bounds.north]) < 0.01);
  check("moving right on the sheet is east, moving down is south", sheetToLngLat(sheet, [200, 100])[0] > sheetToLngLat(sheet, [100, 100])[0] && sheetToLngLat(sheet, [100, 200])[1] < sheetToLngLat(sheet, [100, 100])[1]);
  check("10 mm on the sheet is 10 × metres-per-millimetre on the ground", Math.abs(distM(sheetToLngLat(sheet, [100, 100]), sheetToLngLat(sheet, [110, 100])) - 10 * sheet.metresPerMm) < 0.05);
  check("grid squares run A1 at the top left to H6 at the bottom right", gridRef(sheet, [sheet.map.x + 1, sheet.map.y + 1]) === "A1" && gridRef(sheet, [sheet.map.x + sheet.map.w - 1, sheet.map.y + sheet.map.h - 1]) === "H6");
  check("the marks and the legend strip are off the map", sheet.marks.every((m) => !onMap(sheet, m)) && !onMap(sheet, [sheet.strip.x + 20, sheet.strip.y + 10]));

  console.log("\nA frame seen at an angle");
  const noise: Thing[] = [
    { at: [250, 60], sizeMm: 4, colour: INK.solar, shape: "square" },
    { at: [180, 190], sizeMm: 5, colour: INK.trees, shape: "square" },
    { at: [330, 150], sizeMm: 4, colour: INK.mark, shape: "square" },
  ];
  const legend: Thing = { at: [sheet.strip.x + 120, sheet.strip.y + sheet.strip.h / 2], sizeMm: 12, colour: INK.ev_charging, shape: "square" };
  const base: Scene = { sheet, corners: CORNERS, things: [...PLACED.map((p) => token(p.kind, p.at)), ...noise, legend] };
  const frame = render(base);
  const t0 = Date.now();
  const read = readFrame(frame, sheet);
  const ms = Date.now() - t0;
  check("the frame is read", read.ok, said(read));
  if (read.ok) {
    check("all four marks are found, and only four", read.markBlobs.length === 4, `${read.markBlobs.length} mark blobs`);
    const cornerErr = Math.max(...read.corners.map((c, i) => Math.hypot(c[0] - CORNERS[i][0], c[1] - CORNERS[i][1])));
    check("the marks are in sheet order, each within 1.5 px of where it was drawn", cornerErr <= 1.5, `worst ${cornerErr.toFixed(2)} px`);
    check("corners are reported as coming from the marks", read.cornersFrom === "marks");
    const probe: XY = [222, 133];
    const mapped = applyHomography(read.toSheet, applyHomography(toImage, probe));
    check("a known point on the sheet is recovered within 2 mm", near(mapped, probe, 2), `off by ${Math.hypot(mapped[0] - probe[0], mapped[1] - probe[1]).toFixed(2)} mm`);
    check("the count of tokens is exactly the count placed", read.tokens.length === PLACED.length, `${read.tokens.length} read, ${PLACED.length} placed`);
    const match = (p: { kind: TokenKind; at: XY }) => read.tokens.find((t) => near(t.sheet, p.at, 2));
    check("every token is within 2 mm of where it was placed", PLACED.every((p) => !!match(p)), show(read.tokens.map((t) => [t.kind, t.sheet.map((v) => Math.round(v))])));
    check("every token has the kind of its colour", PLACED.every((p) => match(p)?.kind === p.kind));
    const groundErr = Math.max(...PLACED.map((p) => { const t = match(p); return t ? distM(t.lngLat, sheetToLngLat(sheet, p.at)) : Infinity; }));
    check("every token's place on the ground is within 2 mm of sheet (in metres)", groundErr <= 2 * sheet.metresPerMm, `worst ${groundErr.toFixed(1)} m, limit ${(2 * sheet.metresPerMm).toFixed(1)} m`);
    check("specks under the smallest size are ignored", !read.tokens.some((t) => noise.some((n) => near(t.sheet, n.at, 6))));
    check("a swatch in the legend strip is not read as a token", read.offMap === 1 && !read.tokens.some((t) => near(t.sheet, legend.at, 8)), `off the map: ${read.offMap}`);
    check("one frame is read in well under a second", ms < 1000, `${ms} ms`);
  }
  const specks = findBlobs(labelPixels(render({ sheet, corners: CORNERS, things: noise }), DEFAULT_PROFILE), 640, 360).filter((b) => b.cls !== "mark");
  check("with only specks on the sheet, no token blob is kept", specks.length === 0, show(specks.map((b) => [b.cls, b.area])));
  const sleeve = render({ sheet, corners: CORNERS, things: [{ at: [210, 130], sizeMm: 150, colour: INK.trees, shape: "square" }] });
  const sleeveRead = readFrame(sleeve, sheet);
  check("a patch far larger than a token is not read as one", sleeveRead.ok && sleeveRead.tokens.length === 0);

  console.log("\nRefusals");
  const three = readFrame(render({ ...base, hideMarks: [2] }), sheet);
  check("a covered mark is a refusal, not a guess", why(three) === "marks_missing" && refusal(three)?.marksFound === 3, why(three));
  check("the refusal says how many marks were found", said(three).startsWith("3 of the 4"));
  const none = readFrame(render({ ...base, hideMarks: [0, 1, 2, 3] }), sheet);
  check("no marks at all is a refusal", refusal(none)?.marksFound === 0);
  const far = readFrame(render({ sheet, corners: [[300, 160], [345, 160], [345, 192], [300, 192]], width: 1280, height: 720 }), sheet);
  check("a sheet that is tiny in the picture is refused", (why(far) === "sheet_too_small" || why(far) === "marks_missing"), why(far));
  check("four centres in a line cannot be put in order", orderCorners([[0, 0], [10, 0], [20, 0], [30, 0]]) === null);

  console.log("\nStray marks, another side of the table, corners by hand");
  const strayIn = readFrame(render({ ...base, things: [...base.things!, { at: [200, 150], sizeMm: 16, colour: INK.mark, shape: "square" }] }), sheet);
  check("a stray blob of the mark colour on the sheet does not move the corners", strayIn.ok && strayIn.corners.every((c, i) => near(c, CORNERS[i], 1.5)));
  const turned: XY[] = [CORNERS[2], CORNERS[3], CORNERS[0], CORNERS[1]];
  const upsideDown = render({ ...base, corners: turned });
  const asIs = readFrame(upsideDown, sheet), fixed = readFrame(upsideDown, sheet, DEFAULT_PROFILE, { quarterTurns: 2 });
  check("seen from the far side, two quarter turns give the right positions", fixed.ok && PLACED.every((p) => fixed.tokens.some((t) => t.kind === p.kind && near(t.sheet, p.at, 2))));
  check("without the turn the same frame reads rotated, which is why the panel offers the turn", asIs.ok && !PLACED.every((p) => asIs.tokens.some((t) => t.kind === p.kind && near(t.sheet, p.at, 2))));
  const byHand = readFrame(render({ ...base, hideMarks: [0, 1, 2, 3] }), sheet, DEFAULT_PROFILE, { manualCorners: CORNERS });
  check("with four corners given by hand, tokens are read without any mark", byHand.ok && byHand.cornersFrom === "manual" && PLACED.every((p) => byHand.tokens.some((t) => t.kind === p.kind && near(t.sheet, p.at, 2))));

  console.log("\nTokens must stay put");
  const reading = (list: { kind: TokenKind; at: XY }[]): TokenReading[] => list.map((p) => ({ kind: p.kind, image: applyHomography(toImage, p.at), sheet: p.at, lngLat: sheetToLngLat(sheet, p.at), areaPx: 500, box: [0, 0, 0, 0] }));
  const steady = { kind: "solar" as TokenKind, at: [120, 70] as XY };
  let tr = emptyTracker();
  tr = stepTracker(tr, reading([steady, { kind: "trees", at: [200, 100] }]), sheet);
  check("a new token is not counted on its first frame", stableTracks(tr).length === 0 && tr.tracks.length === 2);
  tr = stepTracker(tr, reading([steady]), sheet);
  check("a blob seen for one frame only is forgotten", tr.tracks.length === 1 && tr.tracks[0].kind === "solar");
  for (let i = 2; i < PERSIST_FRAMES - 1; i++) tr = stepTracker(tr, reading([steady]), sheet);
  check(`after ${PERSIST_FRAMES - 1} frames it is still not counted`, stableTracks(tr).length === 0, `seen ${tr.tracks[0]?.seen}`);
  tr = stepTracker(tr, reading([steady]), sheet);
  check(`after ${PERSIST_FRAMES} frames in one place it is counted`, stableTracks(tr).length === 1 && stableTracks(tr)[0].kind === "solar");
  const id = stableTracks(tr)[0]?.id;
  check("small jitter does not unsettle it", (() => { let s = tr; for (let i = 0; i < 10; i++) s = stepTracker(s, reading([{ kind: "solar", at: [120 + (i % 2 ? 1.5 : -1.5), 70 + (i % 3) - 1] }]), sheet); const t = stableTracks(s); return t.length === 1 && t[0].id === id && near(t[0].sheet, steady.at, 2); })());
  let hidden = tr;
  for (let i = 0; i < MISS_FRAMES; i++) hidden = stepTracker(hidden, [], sheet);
  check(`a settled token survives ${MISS_FRAMES} frames under a hand`, stableTracks(hidden).length === 1 && stableTracks(hidden)[0].id === id);
  check("and is back without a wait when the hand lifts", (() => { const s = stepTracker(hidden, reading([steady]), sheet); return stableTracks(s).length === 1 && stableTracks(s)[0].missed === 0; })());
  check("it is dropped after one more unseen frame", stableTracks(stepTracker(hidden, [], sheet)).length === 0);
  let sweep = emptyTracker();
  let everStable = false;
  for (let i = 0; i < 30; i++) {
    sweep = stepTracker(sweep, reading([{ kind: "rooftop_farm", at: [60 + i * (STILL_MM + 2), 120] }]), sheet);
    everStable ||= stableTracks(sweep).length > 0;
  }
  check("something moving across the sheet is never counted", !everStable);
  const moved = stepTracker(tr, reading([{ kind: "solar", at: [220, 170] }]), sheet);
  check("a settled token picked up and put down elsewhere starts again", !moved.tracks.find((t) => near(t.sheet, [220, 170], 1))?.stable);
  const twoKinds = stepTracker(tr, reading([steady, { kind: "trees", at: [121, 71] }]), sheet);
  check("a token of another colour at the same place is a separate token", twoKinds.tracks.length === 2 && stableTracks(twoKinds).length === 1);
  check("the count reads as a sentence", tokenSummary([{ kind: "solar" }, { kind: "trees" }, { kind: "solar" }]) === "Tokens seen: 2 solar, 1 trees." && tokenSummary([]) === "No tokens seen on the map yet.");
  // The whole path on drawn frames: a token present throughout, and a blob in one frame only.
  let live = emptyTracker();
  for (let f = 0; f < PERSIST_FRAMES; f++) {
    const things = [token("ev_charging", [300, 120]), ...(f === 2 ? [token("rooftop_farm", [150, 150])] : [])];
    const r = readFrame(render({ sheet, corners: CORNERS, things }), sheet);
    if (r.ok) live = stepTracker(live, r.tokens, sheet);
  }
  check("across drawn frames, the steady token is counted and the one-frame blob is not", show(stableTracks(live).map((t) => t.kind)) === show(["ev_charging"]) && near(stableTracks(live)[0].sheet, [300, 120], 2));

  console.log("\nCalibration");
  const swatches: Thing[] = [
    { at: [80, 60], sizeMm: 40, colour: INK.solar, shape: "square" },
    { at: [160, 60], sizeMm: 40, colour: INK.trees, shape: "square" },
    { at: [240, 60], sizeMm: 40, colour: INK.ev_charging, shape: "square" },
    { at: [320, 60], sizeMm: 40, colour: INK.rooftop_farm, shape: "square" },
  ];
  const DIM: RGB = [0.4, 0.37, 0.34];
  const dimScene: Scene = { sheet, corners: CORNERS, things: PLACED.map((p) => token(p.kind, p.at)), light: DIM };
  const dimDefault = readFrame(render(dimScene), sheet);
  check("under a dim, warm light the default ranges fail (marks or tokens are lost)", !dimDefault.ok || dimDefault.tokens.length < PLACED.length, dimDefault.ok ? `${dimDefault.tokens.length} tokens` : why(dimDefault));
  const calFrame = render({ sheet, corners: CORNERS, things: swatches, light: DIM });
  const boxAt = (at: XY) => { const [x, y] = applyHomography(toImage, at); return { x: x - 5, y: y - 5, w: 10, h: 10 }; };
  const profile = { ...DEFAULT_PROFILE };
  const cal = (cls: ColourClass, at: XY) => { const c = calibrateRange(calFrame, boxAt(at)); if (c.ok) profile[cls] = c.range; return c; };
  const results = [cal("mark", sheet.marks[0]), cal("solar", [80, 60]), cal("trees", [160, 60]), cal("ev_charging", [240, 60]), cal("rooftop_farm", [320, 60])];
  check("each colour can be calibrated from a box held over it", results.every((r) => r.ok), show(results.map(calSaid)));
  check("the calibrated bands do not overlap", profileConflicts(profile).length === 0, show(profileConflicts(profile)));
  const dimCal = readFrame(render(dimScene), sheet, profile);
  check("with the calibrated ranges the same dim frame reads every token correctly", dimCal.ok && dimCal.tokens.length === PLACED.length && PLACED.every((p) => dimCal.tokens.some((t) => t.kind === p.kind && near(t.sheet, p.at, 2))), dimCal.ok ? `${dimCal.tokens.length} tokens` : said(dimCal));
  const onPaper = calibrateRange(calFrame, boxAt([200, 200]));
  check("a box over bare paper is refused", !onPaper.ok);
  const twoColours = calibrateRange(calFrame, (() => { const a = applyHomography(toImage, [120, 60]); return { x: a[0] - 30, y: a[1] - 8, w: 60, h: 16 }; })());
  check("a box over two colours is refused", !twoColours.ok, calSaid(twoColours));
  check("a box outside the picture is refused", !calibrateRange(calFrame, { x: 900, y: 900, w: 20, h: 20 }).ok);

  console.log("\nProposed changes");
  const centre: LngLat = [(sheet.bounds.west + sheet.bounds.east) / 2, (sheet.bounds.south + sheet.bounds.north) / 2];
  const inputs = PLACED.map((p, i) => ({ id: i + 1, kind: p.kind, lngLat: sheetToLngLat(sheet, p.at) }));
  const props = proposeChanges(inputs, { plan: [], year: 2028, areaName: "Jurong East", areaCentre: centre });
  check("each token becomes one proposed change", props.length === inputs.length && props.every((p) => !!p.modifier));
  check("each change has the kind of its token", props.every((p) => p.modifier && kindOf(p.modifier) === p.kind), show(props.map((p) => p.modifier && kindOf(p.modifier))));
  check("each change sits at its token (a second token of a kind may be nudged, as in the chat editor)", props.every((p) => p.modifier && distM(geometryCentre(p.modifier.geometry), p.lngLat) < 60), show(props.map((p) => p.modifier && Math.round(distM(geometryCentre(p.modifier.geometry), p.lngLat)))));
  check("each change opens in the year asked for and is marked as the user's", props.every((p) => p.modifier?.metadata.builtYear === 2028 && p.modifier.metadata.createdBy === "user"));
  check("each change carries a cost from the engine's own presets", props.every((p) => (p.modifier?.economics.capexUsd ?? 0) > 0), show(props.map((p) => p.modifier?.economics.capexUsd)));
  check("change ids are distinct", new Set(props.map((p) => p.modifier?.id)).size === props.length);
  check("with no placement screen each change says it was not screened", props.every((p) => p.status === "unchecked"));
  const screened = proposeChanges(inputs, {
    plan: [], year: 2028, areaName: "Jurong East", areaCentre: centre,
    placement: (mod) => (kindOf(mod) === "ev_charging" ? { modifier: mod, status: "blocked", line: "Not feasible as drawn: test." } : kindOf(mod) === "trees" ? { modifier: { ...mod, label: "placed" }, status: "warning", line: "Needs attention: test." } : { modifier: mod, status: "ok", line: "Passed the placement screen." }),
  });
  check("a change the placement screen blocks is not offered", screened.find((p) => p.kind === "ev_charging")?.modifier === null && screened.find((p) => p.kind === "ev_charging")?.status === "blocked");
  check("the placement screen's version of a change is the one offered", screened.find((p) => p.kind === "trees")?.modifier?.label === "placed" && screened.find((p) => p.kind === "trees")?.status === "warning");
  check("the plan passed in is not changed", (() => { const plan = props.map((p) => p.modifier!); const before = show(plan); proposeChanges(inputs, { plan, year: 2028, areaName: "Jurong East", areaCentre: centre }); return show(plan) === before; })());
  const full = Array.from({ length: 40 }, (_, i) => ({ ...props[0].modifier!, id: `full_${i}` }));
  const over = proposeChanges(inputs.slice(0, 1), { plan: full, year: 2028, areaName: "Jurong East", areaCentre: centre });
  check("a full plan gives a reason instead of a change", over[0].modifier === null && over[0].status === "error" && over[0].line.includes("40"));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main();
