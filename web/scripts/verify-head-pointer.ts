// Checks for the head pointer arithmetic. Run: npx tsx scripts/verify-head-pointer.ts

import { BlinkPress, CHIN, Dwell, NOSE, OneEuro, SIDE_A, SIDE_B, Stillness, TOP, cleanSettings, distanceToBox, edgeScroll, headPose, restingPose, snapTarget, toScreen, type Box, type Point } from "../lib/next/headPointer";

let pass = 0;
let failed = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else failed++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond || !detail ? "" : `  (${detail})`}`);
};
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;

/** A face in the camera image: centre, width and height as shares of the image, and where the nose sits in it. */
function face(cx: number, cy: number, w: number, h: number, noseDx = 0, noseDy = 0): Point[] {
  const pts: Point[] = Array.from({ length: 478 }, () => ({ x: cx, y: cy }));
  pts[SIDE_A] = { x: cx - w / 2, y: cy };
  pts[SIDE_B] = { x: cx + w / 2, y: cy };
  pts[TOP] = { x: cx, y: cy - h / 2 };
  pts[CHIN] = { x: cx, y: cy + h / 2 };
  pts[NOSE] = { x: cx + noseDx * w, y: cy + noseDy * h };
  return pts;
}

const size = { width: 1600, height: 900 };
const rest = { yaw: 0, pitch: 0 };

console.log("Pose");
ok("a face looking straight has no turn", near(headPose(face(0.5, 0.5, 0.3, 0.4))!.yaw, 0) && near(headPose(face(0.5, 0.5, 0.3, 0.4))!.pitch, 0));
const close = headPose(face(0.5, 0.5, 0.5, 0.6, 0.1, 0.05))!, far = headPose(face(0.3, 0.4, 0.15, 0.2, 0.1, 0.05))!;
ok("the pose is the same near the camera and far from it", near(close.yaw, far.yaw) && near(close.pitch, far.pitch));
ok("no face gives no pose", headPose(null) === null && headPose([]) === null);
ok("a face too small to read gives no pose", headPose(face(0.5, 0.5, 0.01, 0.01)) === null);
ok("a broken point gives no pose", headPose(face(0.5, 0.5, 0.3, 0.4).map((p, i) => (i === NOSE ? { x: NaN, y: 0 } : p))) === null);

console.log("Screen position");
const centre = toScreen(rest, rest, size, 1);
ok("the resting pose is the middle of the screen", centre.x === 800 && centre.y === 450);
ok("turning to the person's right moves the pointer right", toScreen({ yaw: -0.1, pitch: 0 }, rest, size, 1).x > 800);
ok("tilting down moves the pointer down", toScreen({ yaw: 0, pitch: 0.05 }, rest, size, 1).y > 450);
ok("a full comfortable turn reaches the edge", toScreen({ yaw: -0.25, pitch: 0 }, rest, size, 1).x === size.width - 1);
ok("the pointer never leaves the screen", toScreen({ yaw: 5, pitch: -5 }, rest, size, 2).x === 0 && toScreen({ yaw: 5, pitch: -5 }, rest, size, 2).y === 0);
ok("higher sensitivity moves further for the same turn", toScreen({ yaw: -0.05, pitch: 0 }, rest, size, 2).x > toScreen({ yaw: -0.05, pitch: 0 }, rest, size, 1).x);
ok("the resting pose is taken from the middle value", near(restingPose([{ yaw: 0.1, pitch: 0 }, { yaw: 0.12, pitch: 0.01 }, { yaw: 9, pitch: 9 }])!.yaw, 0.12));
ok("no samples give no resting pose", restingPose([]) === null);

console.log("Smoothing");
const f = new OneEuro(1, 0.02);
let steadyMax = 0;
for (let i = 0; i < 120; i++) {
  const v = f.next(500 + (i % 2 ? 6 : -6), i / 30);
  if (i > 30) steadyMax = Math.max(steadyMax, Math.abs(v - 500));
}
ok("a 6 pixel tremor is cut to under 2 pixels", steadyMax < 2, steadyMax.toFixed(2));
const g = new OneEuro(1, 0.02);
let v = 0;
for (let i = 0; i < 30; i++) v = g.next(i < 5 ? 0 : 1000, i / 30);
ok("a real move arrives within a second", v > 950, v.toFixed(0));
ok("the first value passes straight through", new OneEuro().next(42, 0) === 42);

console.log("Targets");
const boxes: Box[] = [
  { id: "save", left: 100, top: 100, right: 200, bottom: 140 },
  { id: "cancel", left: 220, top: 100, right: 320, bottom: 140 },
  { id: "panel", left: 0, top: 0, right: 400, bottom: 400 },
  { id: "far", left: 900, top: 700, right: 1000, bottom: 740 },
];
ok("distance is zero inside a box", distanceToBox({ x: 150, y: 120 }, boxes[0]) === 0);
ok("distance is measured to the nearest edge", distanceToBox({ x: 210, y: 120 }, boxes[0]) === 10);
ok("the smallest box under the pointer wins", snapTarget({ x: 150, y: 120 }, boxes)?.id === "save");
ok("just outside a button still selects it", snapTarget({ x: 850, y: 690 }, boxes.slice(3), 60)?.id === "far");
ok("nothing near gives no target", snapTarget({ x: 600, y: 600 }, boxes.slice(0, 2).concat(boxes[3])) === null);
const twoButtons = boxes.slice(0, 2);
ok("between two buttons the nearer one is chosen", snapTarget({ x: 207, y: 120 }, twoButtons)?.id === "save" && snapTarget({ x: 214, y: 120 }, twoButtons)?.id === "cancel");
ok("the held button is kept until another is clearly nearer", snapTarget({ x: 214, y: 120 }, twoButtons, 36, "save")?.id === "save");
ok("moving onto another button lets go of the held one", snapTarget({ x: 230, y: 120 }, twoButtons, 36, "save")?.id === "cancel");

console.log("Dwell");
const d = new Dwell();
ok("no press before the time is up", !d.update("save", 0, 1000).press && !d.update("save", 900, 1000).press);
ok("progress grows while resting", near(d.update("save", 500, 1000).progress, 0.5));
ok("a press when the time is up", d.update("save", 1000, 1000).press);
ok("no second press while still on it", !d.update("save", 1500, 1000).press && !d.update("save", 5000, 1000).press);
ok("moving to another button starts again", d.update("cancel", 5100, 1000).progress === 0 && !d.update("cancel", 6000, 1000).press && d.update("cancel", 6100, 1000).press);
ok("leaving and coming back allows another press", !d.update(null, 6200, 1000).press && !d.update("cancel", 6300, 1000).press && d.update("cancel", 7300, 1000).press);
ok("no target never presses", !new Dwell().update(null, 99999, 1000).press);
const st = new Stillness();
const a = st.update({ x: 100, y: 100 });
ok("small movement counts as staying put", st.update({ x: 110, y: 105 }) === a);
ok("a real move counts as a new place", st.update({ x: 200, y: 100 }) !== a);

console.log("Blink");
const b = new BlinkPress();
b.update(0.9, 0.9, 0);
ok("an ordinary blink does not press", b.update(0.1, 0.1, 200) === false);
b.update(0.9, 0.9, 1000);
ok("nothing fires while the eyes are shut", b.update(0.9, 0.9, 1600) === false);
ok("a long blink presses when the eyes open", b.update(0.1, 0.1, 1700) === true);
b.update(0.9, 0.9, 3000);
ok("resting the eyes for 3 seconds does not press", b.update(0.1, 0.1, 6000) === false);
b.update(0.9, 0.1, 7000);
ok("a wink does not press", b.update(0.1, 0.1, 7800) === false);

console.log("Scrolling and settings");
ok("no scrolling in the middle of the screen", edgeScroll(450, 900) === 0);
ok("the top edge scrolls up and the bottom edge down", edgeScroll(5, 900) < 0 && edgeScroll(895, 900) > 0);
ok("nearer the edge is faster", Math.abs(edgeScroll(2, 900)) > Math.abs(edgeScroll(60, 900)));
const s = cleanSettings({ sensitivity: 99, dwellMs: 10, blinkPress: "yes" as unknown as boolean });
ok("settings are kept inside their limits", s.sensitivity === 2 && s.dwellMs === 600 && s.blinkPress === false);
ok("missing settings fall back to the defaults", cleanSettings(null).dwellMs === 1200 && cleanSettings({}).sensitivity === 1);

console.log(`\n${pass} passed, ${failed} failed`);
if (failed) process.exit(1);
