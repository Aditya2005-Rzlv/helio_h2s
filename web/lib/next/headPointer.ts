// Head pointer: the arithmetic. A person who cannot use a mouse or a touch screen moves an on-screen
// pointer by turning their head, and presses a control by holding the pointer still on it (dwell)
// or by a long blink.
//
// This file has no camera and no page in it, so every rule can be checked on its own:
//   - headPose: where the head is turned, from face landmarks, as two numbers that do not change
//     when the person moves nearer to or further from the camera
//   - toScreen: those two numbers, relative to the person's resting position, as a screen position
//   - OneEuro: a smoothing filter that is firm when the head is still (so a tremor does not shake
//     the pointer) and loose when it moves quickly (so the pointer does not lag)
//   - snapTarget: the control nearest the pointer, if one is close enough
//   - Dwell: holding still on one target for long enough presses it, once
//   - BlinkPress: a deliberate long blink presses; an ordinary blink does not
//
// Face landmarks are those of MediaPipe Face Landmarker (478 points, x and y from 0 to 1 across the
// camera image). Not tested with people who have motor impairments; not a medical or assistive
// device claim.

export interface Point {
  x: number;
  y: number;
}

export interface Pose {
  /** Left-right turn: nose offset from the middle of the face, as a share of face width. */
  yaw: number;
  /** Up-down tilt: nose offset from the middle of the face, as a share of face height. */
  pitch: number;
}

// MediaPipe face mesh indices: nose tip, the two sides of the face, forehead top and chin.
export const NOSE = 1;
export const SIDE_A = 234;
export const SIDE_B = 454;
export const TOP = 10;
export const CHIN = 152;

/** Where the head is turned, or null when the face is not usable (too small, or points missing). */
export function headPose(landmarks: readonly Point[] | undefined | null): Pose | null {
  if (!landmarks || landmarks.length <= SIDE_B) return null;
  const nose = landmarks[NOSE], a = landmarks[SIDE_A], b = landmarks[SIDE_B], top = landmarks[TOP], chin = landmarks[CHIN];
  if (![nose, a, b, top, chin].every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
  const width = Math.hypot(b.x - a.x, b.y - a.y);
  const height = Math.hypot(chin.x - top.x, chin.y - top.y);
  if (width < 0.04 || height < 0.04) return null;
  return { yaw: (nose.x - (a.x + b.x) / 2) / width, pitch: (nose.y - (top.y + chin.y) / 2) / height };
}

export interface PointerSettings {
  /** 0.5 (large head movement needed) to 2 (small movement crosses the screen). */
  sensitivity: number;
  /** Milliseconds the pointer must rest on a target before it is pressed. */
  dwellMs: number;
  /** Press with a long blink as well as by dwelling. */
  blinkPress: boolean;
}

export const POINTER_DEFAULTS: PointerSettings = { sensitivity: 1, dwellMs: 1200, blinkPress: false };
export const POINTER_LIMITS = { sensitivity: [0.5, 2], dwellMs: [600, 3000] } as const;

export function cleanSettings(s: Partial<PointerSettings> | null | undefined): PointerSettings {
  const num = (v: unknown, [lo, hi]: readonly [number, number], d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  return {
    sensitivity: num(s?.sensitivity, POINTER_LIMITS.sensitivity, POINTER_DEFAULTS.sensitivity),
    dwellMs: Math.round(num(s?.dwellMs, POINTER_LIMITS.dwellMs, POINTER_DEFAULTS.dwellMs)),
    blinkPress: s?.blinkPress === true,
  };
}

// A comfortable turn is about a quarter of the face width to either side and about an eighth of the
// face height up or down; at sensitivity 1 that reaches the edges of the screen.
const YAW_REACH = 0.25;
const PITCH_REACH = 0.125;

/**
 * The screen position for a pose, given the person's resting pose. The camera image is not
 * mirrored, so turning the head to the person's right moves the nose left in the image and the
 * pointer right on the screen. The result is kept inside the screen.
 */
export function toScreen(pose: Pose, rest: Pose, size: { width: number; height: number }, sensitivity: number): Point {
  const x = size.width / 2 - ((pose.yaw - rest.yaw) / YAW_REACH) * sensitivity * (size.width / 2);
  const y = size.height / 2 + ((pose.pitch - rest.pitch) / PITCH_REACH) * sensitivity * (size.height / 2);
  return { x: Math.min(size.width - 1, Math.max(0, x)), y: Math.min(size.height - 1, Math.max(0, y)) };
}

/** The resting pose: the middle value of a short run of poses, so one odd frame does not skew it. */
export function restingPose(samples: readonly Pose[]): Pose | null {
  if (!samples.length) return null;
  const mid = (v: number[]) => {
    const s = [...v].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  return { yaw: mid(samples.map((p) => p.yaw)), pitch: mid(samples.map((p) => p.pitch)) };
}

// ---- Smoothing -------------------------------------------------------------------------------------

/**
 * The One Euro filter (Casiez, Roussel and Vogel, CHI 2012): a low-pass filter whose cut-off rises
 * with speed. `minCutoff` sets how steady a still pointer is, `beta` how quickly it frees up.
 */
export class OneEuro {
  private last: number | null = null;
  private lastRate = 0;
  private lastT = 0;
  constructor(private minCutoff = 1, private beta = 0.02, private rateCutoff = 1) {}

  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /** `t` is in seconds. */
  next(value: number, t: number): number {
    if (this.last === null || t <= this.lastT) {
      this.last = value;
      this.lastT = t;
      this.lastRate = 0;
      return value;
    }
    const dt = t - this.lastT;
    const rate = (value - this.last) / dt;
    const aRate = OneEuro.alpha(this.rateCutoff, dt);
    this.lastRate = aRate * rate + (1 - aRate) * this.lastRate;
    const a = OneEuro.alpha(this.minCutoff + this.beta * Math.abs(this.lastRate), dt);
    this.last = a * value + (1 - a) * this.last;
    this.lastT = t;
    return this.last;
  }

  reset() {
    this.last = null;
    this.lastRate = 0;
  }
}

// ---- Targets ---------------------------------------------------------------------------------------

export interface Box {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Distance from a point to a box; zero inside it. */
export function distanceToBox(p: Point, b: Box): number {
  const dx = Math.max(b.left - p.x, 0, p.x - b.right);
  const dy = Math.max(b.top - p.y, 0, p.y - b.bottom);
  return Math.hypot(dx, dy);
}

/**
 * The control the pointer is taken to be on: the one it is inside (the smallest, if several
 * overlap), or else the nearest one within `reach` pixels. `held` is the current target; it is kept
 * until another is clearly nearer, so the choice does not flicker between two neighbours.
 */
export function snapTarget(p: Point, boxes: readonly Box[], reach = 36, held: string | null = null): Box | null {
  let best: Box | null = null;
  let bestScore = Infinity;
  for (const b of boxes) {
    const d = distanceToBox(p, b);
    if (d > reach) continue;
    const area = Math.max(1, (b.right - b.left) * (b.bottom - b.top));
    // Inside: smaller boxes win. Outside: nearer boxes win, and always lose to a box the point is inside.
    let score = d === 0 ? -1 / area : d;
    if (b.id === held) score -= d === 0 ? 1 : 10;
    if (score < bestScore) {
      best = b;
      bestScore = score;
    }
  }
  return best;
}

// ---- Pressing --------------------------------------------------------------------------------------

/**
 * Dwell: resting on one target for `dwellMs` presses it once. Moving to another target starts
 * again. After a press the same target is not pressed again until the pointer has left it.
 */
export class Dwell {
  private target: string | null = null;
  private since = 0;
  private fired = false;

  /** Returns how far the dwell has got (0 to 1) and whether this call is the press. */
  update(target: string | null, now: number, dwellMs: number): { progress: number; press: boolean } {
    if (target !== this.target) {
      this.target = target;
      this.since = now;
      this.fired = false;
    }
    if (!target || this.fired) return { progress: 0, press: false };
    const progress = Math.min(1, (now - this.since) / dwellMs);
    if (progress >= 1) {
      this.fired = true;
      return { progress: 1, press: true };
    }
    return { progress, press: false };
  }

  reset() {
    this.target = null;
    this.fired = false;
  }
}

/** Still for the purposes of dwelling on empty ground: the pointer has stayed within `radius` of where it settled. */
export class Stillness {
  private anchor: Point | null = null;
  private n = 0;
  /** Returns an id that stays the same while the pointer stays put, and changes when it moves away. */
  update(p: Point, radius = 28): string {
    if (!this.anchor || Math.hypot(p.x - this.anchor.x, p.y - this.anchor.y) > radius) {
      this.anchor = { x: p.x, y: p.y };
      this.n++;
    }
    return `still-${this.n}`;
  }
  get point(): Point | null {
    return this.anchor;
  }
}

/**
 * A long blink presses. Ordinary blinks last 100 to 400 ms; this needs both eyes shut for 500 ms
 * to 2 s, and fires when they open again. Longer than 2 s is taken as resting the eyes.
 */
export class BlinkPress {
  private shutSince: number | null = null;
  static readonly MIN_MS = 500;
  static readonly MAX_MS = 2000;
  static readonly SHUT = 0.55;

  /** `left` and `right` are how shut each eye is, 0 to 1. */
  update(left: number, right: number, now: number): boolean {
    const shut = left >= BlinkPress.SHUT && right >= BlinkPress.SHUT;
    if (shut) {
      if (this.shutSince === null) this.shutSince = now;
      return false;
    }
    if (this.shutSince === null) return false;
    const held = now - this.shutSince;
    this.shutSince = null;
    return held >= BlinkPress.MIN_MS && held <= BlinkPress.MAX_MS;
  }
}

/** Scrolling at the edges: positive is down. Zero in the middle 84% of the screen. */
export function edgeScroll(y: number, height: number, maxSpeed = 14): number {
  const band = height * 0.08;
  if (y < band) return -maxSpeed * (1 - y / band);
  if (y > height - band) return maxSpeed * (1 - (height - y) / band);
  return 0;
}

/** The message another tracker can send to move the pointer: `window.dispatchEvent(new CustomEvent(HEAD_SAMPLE_EVENT, { detail }))`. */
export const HEAD_SAMPLE_EVENT = "helios:head-sample";
export interface HeadSample {
  /** A screen position in pixels. Given this, the camera is not needed. */
  x: number;
  y: number;
  /** How shut the eyes are, 0 to 1, if the tracker knows. */
  blink?: number;
}
