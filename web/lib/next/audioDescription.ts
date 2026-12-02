// Audio description for the tour, and the same scene put into words for the map summary.
//
// A tour caption says what a change is and what the model estimates. This file writes what the
// caption leaves out and a sighted viewer gets from the picture: where the camera is looking, what
// the change looks like and how large it is, what the colours on the ground encode, and how the
// picture changes during the stop. Every sentence is written by CODE from scene data (the plan's
// geometry, `buildScene`, `cameraPath`, the area's place list). There is no model rewording pass, so
// there is no model text to check; every figure written is listed in `facts` with where it came from.
//
// Pure module: no React, no DOM, no network. Shared by the player, the map summary and the verifier.
//
// GUIDANCE READ BEFORE WRITING THE RULES (pages opened on 2026-11-29; nothing else is cited):
//   [WAI]   W3C WAI, "Description of Visual Information" — https://www.w3.org/WAI/media/av/description/
//           (sections "Tips for Writing Descriptions", "Tips for Recording Descriptions",
//           "Video Without Space", "Other Options")
//   [1.2.5] W3C, "Understanding Success Criterion 1.2.5: Audio Description (Prerecorded)" —
//           https://www.w3.org/WAI/WCAG22/Understanding/audio-description-prerecorded.html
//   [DCMP-W] Described and Captioned Media Program, "Description Key - What to Describe" —
//           https://dcmp.org/learn/618-description-key---what-to-describe
//   [DCMP-H] Described and Captioned Media Program, "Description Key - How to Describe" —
//           https://dcmp.org/learn/617-description-key---how-to-describe
//   (The Description Key index, https://dcmp.org/learn/descriptionkey, was opened to find the two pages above.)
//
// RULES ENCODED HERE (each has a check in `checkDescriptionRules` or in the fit rule):
//   objective      Describe what is seen, without interpretation, judgement or outcome claims. [WAI, DCMP-H]
//   present-tense  Present tense, active voice, third person. [WAI, DCMP-H]
//   not-in-caption Leave out what the audience already gets from the caption. [WAI, 1.2.5, DCMP-W]
//   colour-encodes Name a colour only when it matters, with what it encodes, in basic colour words. [DCMP-W]
//   context-first  Set the context (where the view is) before the details. [DCMP-W]
//   units          Sizes in standard units, positions in compass directions. [DCMP-H]
//   one-voice      Do not describe over other speech: one description at a time, finished before the
//                  next stop starts. [1.2.5, DCMP-H] — the fit rule below, and the player's hold.
//   in-time        Speak a description during its visual, not after it. [WAI] — the fit rule below.
//
// This is a pass against the rules above. It is not a conformance certification, and it has not been
// tested with blind or low-vision users or with a screen reader.

import type { Shock, WorldModifier } from "@/lib/compass/world/types";
import { distM, geometryCentre, geometryPoints, headingDeg, measure, toXY, type LngLat } from "./geo";
import { KIND_META, kindOf } from "./kinds";
import type { LangCode } from "./lang";
import { MAX_SPEAK_CHARS } from "./lang";
import { numberTokens } from "./numbers";
import { buildScene } from "./sceneObjects";
import { TOUR, cameraPath, type TourInput, type TourScript, type TourShot, type TourView } from "./tour";

// ---- Constants (every assumption is named here) ---------------------------------------------------

export type SpeechFamily = "spaced" | "unspaced";

/**
 * ASSUMED speaking rates used only to estimate how long a text takes to say before any audio exists.
 * They are working figures chosen for this app, not taken from a standard. Where the voice service
 * returns a clip, the clip's real length replaces the estimate (see `AdOptions.measured`).
 */
export const AD_SPEECH_RATE: Record<SpeechFamily, { unitsPerMin: number; unit: string }> = {
  /** Languages written with spaces between words (English, Malay, Tamil, Hindi, Vietnamese). */
  spaced: { unitsPerMin: 160, unit: "words" },
  /** Languages written without spaces (Mandarin, Thai): counted in characters. */
  unspaced: { unitsPerMin: 260, unit: "characters" },
};

export const AD_LANG_FAMILY: Record<LangCode, SpeechFamily> = { en: "spaced", ms: "spaced", ta: "spaced", hi: "spaced", vi: "spaced", zh: "unspaced", th: "unspaced", mr: "spaced", bn: "spaced", te: "spaced", kn: "spaced", ml: "spaced", gu: "spaced" };

export const AD = {
  /** Silence kept between the end of a description and the next stop. */
  gapSec: 0.4,
  /** Assumed pause at each sentence end. */
  sentencePauseSec: 0.3,
  /** A stop is never extended beyond this, however long its description. */
  maxStopSec: 30,
  /** Clauses at or below this priority are the minimum description: a stop is extended to fit them. */
  minimumPriority: 2,
  /** A place this many screen pixels or fewer from the middle of the view is called "near the centre of the view". */
  nearCentrePx: 150,
  /** Longest text sent to the voice in one request (the voice route's own limit). */
  maxChars: MAX_SPEAK_CHARS,
} as const;

/**
 * THE FIT RULE.
 *  1. What is spoken at a stop is the description clauses that are kept. With `includeCaption`, the
 *     caption (on-screen text) is voiced first and counts toward the time.
 *  2. The spoken text must end `AD.gapSec` before the stop ends. Its length is the real clip length
 *     where one has been measured, otherwise the estimate from `AD_SPEECH_RATE`.
 *  3. If it does not fit, clauses are dropped, lowest priority first. Speech is never sped up.
 *  4. The caption (when voiced) and the clauses of priority ≤ `AD.minimumPriority` (where the view is, what the
 *     change looks like and its size) are the minimum. If the minimum does not fit, the STOP IS
 *     EXTENDED to fit it, up to `AD.maxStopSec`. In "extended" mode the stop is extended to fit every
 *     clause instead of dropping any.
 *  5. Whatever was dropped, extended, or still does not fit is listed in `AdTrack.report`.
 */
export type AdMode = "standard" | "extended";

// ---- Types -----------------------------------------------------------------------------------

export interface AdPlace {
  name: string;
  pos: LngLat;
  type?: string;
}

export interface AdScene {
  input: TourInput;
  areaView: TourView;
  /** Named places in the area (stations, bus stops, named buildings), from the area's own data. */
  places?: AdPlace[];
  colourBlind?: boolean;
}

/** One figure written in a description, as written, with the value and source it was rounded from. */
export interface AdFact {
  label: string;
  /** The value as it is written in the text. */
  value: number;
  unit?: string;
  /** The unrounded value the written one comes from. */
  raw: number;
  /** Which computation produced it. */
  source: string;
}

export type AdClauseKind = "where" | "look" | "nearby" | "colour" | "year" | "scale" | "motion";

export interface AdClause {
  kind: AdClauseKind;
  /** 1 = kept longest. Clauses are dropped from the highest number down. */
  priority: 1 | 2 | 3 | 4 | 5;
  text: string;
}

export interface AdDescription {
  shotId: string;
  /** Every clause written for the stop, in spoken order. */
  clauses: AdClause[];
  kept: AdClause[];
  dropped: AdClause[];
  /** The description as spoken and shown (kept clauses only; the caption is not repeated here). */
  text: string;
  /** Caption + description: the text handed to the voice. */
  spokenText: string;
  /** Length of `spokenText` in seconds. */
  durationSec: number;
  durationBasis: "measured" | "estimated";
  /** The stop's length in the script. */
  stopSec: number;
  /** The stop's length with audio description on (≥ stopSec). */
  effectiveStopSec: number;
  extendedBySec: number;
  /** True when durationSec + AD.gapSec ≤ effectiveStopSec. */
  fits: boolean;
  facts: AdFact[];
}

export interface AdTrack {
  descriptions: AdDescription[];
  /** The script with each stop's length replaced by its effective length. Captions are untouched. */
  script: TourScript;
  /** Plain statements of everything dropped, extended or not fitted. Empty when nothing was. */
  report: string[];
  totalExtendedSec: number;
}

export interface AdOptions {
  mode?: AdMode;
  lang?: LangCode;
  /** Also voice the caption, before the description (default false: the caption is left to the screen). */
  includeCaption?: boolean;
  /** Real clip lengths in seconds, keyed by the exact spoken text. */
  measured?: ReadonlyMap<string, number>;
}

// ---- Words for directions, sizes and colours ---------------------------------------------------

const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"] as const;
export type Compass = (typeof COMPASS)[number];

/** A heading in degrees clockwise from north, as one of eight compass words. */
export function compass8(deg: number): Compass {
  const d = ((deg % 360) + 360) % 360;
  return COMPASS[Math.round(d / 45) % 8];
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** A distance as it is written: nearest 10 m under a kilometre, one decimal of a kilometre above. */
export function writtenDistance(m: number): { value: number; unit: "m" | "km"; text: string } {
  if (m >= 995) {
    const km = round1(m / 1000);
    return { value: km, unit: "km", text: `${km} km` };
  }
  const v = Math.max(10, Math.round(m / 10) * 10);
  return { value: v, unit: "m", text: `${v} m` };
}

function writtenArea(m2: number): { value: number; unit: "m²" | "ha"; text: string } {
  if (m2 >= 10_000) {
    const ha = Math.round(m2 / 100) / 100;
    return { value: ha, unit: "ha", text: `${ha} ha` };
  }
  const v = Math.max(10, Math.round(m2 / 10) * 10);
  return { value: v, unit: "m²", text: `${v} m²` };
}

/** Basic colour words only (rule colour-encodes). */
export const BASIC_COLOURS = ["red", "orange", "yellow", "green", "blue-green", "blue", "purple", "pink", "brown", "grey", "white", "black"] as const;

/** An RGB colour as a basic colour word, with "light" or "dark" where the shade is plain. */
export function basicColourName([r, g, b]: readonly [number, number, number]): string {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  // Little difference between the channels: no hue worth naming.
  if (d < 0.15) return l > 0.85 ? "white" : l < 0.18 ? "black" : l > 0.7 ? "light grey" : "grey";
  let h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  h = (h * 60 + 360) % 360;
  let name: string;
  if (h < 15 || h >= 340) name = "red";
  else if (h < 50) name = s < 0.5 || l < 0.35 ? "brown" : "orange";
  else if (h < 70) name = "yellow";
  else if (h < 160) name = "green";
  else if (h < 190) name = "blue-green";
  else if (h < 260) name = "blue";
  else if (h < 300) name = "purple";
  else name = "pink";
  return l < 0.36 ? `dark ${name}` : l > 0.7 ? `light ${name}` : name;
}

// Ground colours, as drawn by lib/next/sceneObjects.ts (SURFACE / SURFACE_CB there), and what each one encodes.
const SURFACE_MEANING: { rgb: [number, number, number]; cb: [number, number, number]; what: string }[] = [
  { rgb: [34, 160, 94], cb: [0, 158, 115], what: "cycle space" },
  { rgb: [203, 190, 160], cb: [230, 159, 0], what: "walking space" },
  { rgb: [200, 62, 52], cb: [213, 94, 0], what: "a bus lane" },
  { rgb: [148, 163, 184], cb: [204, 121, 167], what: "road space taken from cars" },
  { rgb: [74, 160, 90], cb: [0, 158, 115], what: "planted ground" },
  { rgb: [37, 78, 140], cb: [0, 114, 178], what: "solar panels" },
  { rgb: [168, 85, 247], cb: [204, 121, 167], what: "a pricing zone" },
];

// Sky tints and label chips, as drawn by ShockAtmosphere in components/next/SceneExtras.tsx.
export const SHOCK_PICTURE: Record<Shock["type"], { label: string; tint: string | null }> = {
  heatwave: { label: "Heatwave", tint: "orange" },
  haze: { label: "Haze", tint: "grey" },
  heavy_rain: { label: "Monsoon rain", tint: "blue" },
  oil_price_spike: { label: "Oil price spike", tint: null },
  pandemic: { label: "Pandemic", tint: "dark" },
  grid_carbon_spike: { label: "Grid carbon spike", tint: null },
  mrt_loop_closure: { label: "Circle Line loop closed", tint: null },
};

const MESH_NOUN: Record<string, [string, string]> = {
  tree: ["tree", "trees"],
  canopy: ["roof section", "roof sections"],
  solarCanopy: ["solar canopy", "solar canopies"],
  panelRow: ["row of panels", "rows of panels"],
  charger: ["charging point", "charging points"],
  battery: ["battery unit", "battery units"],
  busShelter: ["bus shelter", "bus shelters"],
  hub: ["hub building", "hub buildings"],
  station: ["station building", "station buildings"],
  planter: ["planter", "planters"],
  bridge: ["bridge section", "bridge sections"],
  gantry: ["gantry", "gantries"],
  marker: ["marker", "markers"],
  farmPlot: ["farm plot", "farm plots"],
};

const list = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** A label as it is spoken: no characters that end a sentence or read as markup. */
const say = (s: string, max = 48) => {
  const t = String(s ?? "").replace(/[<>.!?;:]/g, " ").replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
};

/** Numbers that are part of a name ("Blk 135", "Cycle lane 3") are facts too: they are copied, not computed. */
function nameFacts(name: string, source: string): AdFact[] {
  return numberTokens(say(name, 80)).map((t) => ({ label: `number in the name "${say(name, 40)}"`, value: t.value, raw: t.value, source }));
}

// ---- Location in words (shared with the map summary) ----------------------------------------------

export interface LocationWords {
  /** e.g. "420 m north-east of the area centre" or "at the area centre". */
  fromCentre: string;
  /** e.g. "Jem, 120 m to the north" — the nearest named place, if any place is known. */
  nearest: string | null;
  nearestName: string | null;
  facts: AdFact[];
}

function nearestPlace(p: LngLat, places: AdPlace[]): { place: AdPlace; d: number } | null {
  let best: { place: AdPlace; d: number } | null = null;
  for (const pl of places) {
    if (!pl || typeof pl.name !== "string" || !pl.name.trim() || !Array.isArray(pl.pos)) continue;
    const d = distM(p, pl.pos);
    if (Number.isFinite(d) && (!best || d < best.d)) best = { place: pl, d };
  }
  return best;
}

/** Where a point is, in words: compass direction and distance from the area centre, and the nearest named place. */
export function locationWords(p: LngLat, areaCentre: LngLat, places: AdPlace[] = []): LocationWords {
  const facts: AdFact[] = [];
  const d = distM(areaCentre, p);
  let fromCentre: string;
  if (d < 25) fromCentre = "at the area centre";
  else {
    const w = writtenDistance(d);
    facts.push({ label: "distance from the area centre", value: w.value, unit: w.unit, raw: w.unit === "km" ? d / 1000 : d, source: "distM(areaCentre, geometryCentre)" });
    fromCentre = `${w.text} ${compass8(headingDeg(areaCentre, p))} of the area centre`;
  }
  const near = nearestPlace(p, places);
  let nearest: string | null = null;
  if (near) {
    facts.push(...nameFacts(near.place.name, "place name"));
    if (near.d < 25) nearest = `at ${say(near.place.name)}`;
    else {
      const w = writtenDistance(near.d);
      facts.push({ label: `distance to ${say(near.place.name)}`, value: w.value, unit: w.unit, raw: w.unit === "km" ? near.d / 1000 : near.d, source: "distM(geometryCentre, place.pos)" });
      nearest = `${w.text} ${compass8(headingDeg(near.place.pos, p))} of ${say(near.place.name)}`;
    }
  }
  return { fromCentre, nearest, nearestName: near ? say(near.place.name) : null, facts };
}

/** The size of a change in words, from `measure`. */
export function sizeWords(m: WorldModifier): { text: string; shape: "line" | "zone" | "single site"; facts: AdFact[] } {
  const ms = measure(m.geometry);
  if (m.geometry.type === "Point") return { text: "a single site", shape: "single site", facts: [] };
  if (m.geometry.type === "LineString") {
    const w = writtenDistance(ms.lengthM);
    return { text: `a ${w.text} line`, shape: "line", facts: [{ label: "length", value: w.value, unit: w.unit, raw: w.unit === "km" ? ms.lengthM / 1000 : ms.lengthM, source: "measure(geometry).lengthM" }] };
  }
  const a = writtenArea(ms.areaM2), p = writtenDistance(ms.lengthM);
  return {
    text: `a ${a.text} zone, ${p.text} around`,
    shape: "zone",
    facts: [
      { label: "area", value: a.value, unit: a.unit, raw: a.unit === "ha" ? ms.areaM2 / 10_000 : ms.areaM2, source: "measure(geometry).areaM2" },
      { label: "perimeter", value: p.value, unit: p.unit, raw: p.unit === "km" ? ms.lengthM / 1000 : ms.lengthM, source: "measure(geometry).lengthM" },
    ],
  };
}

// ---- Speech length -------------------------------------------------------------------------------

/** Roughly how many words a written number takes to say ("300" → 2, "1,240" → 5, "0.35" → 4). */
function numberWords(tok: string): number {
  const [int, dec] = tok.replace(/,/g, "").split(".");
  // A year is read in two parts ("twenty thirty-one").
  if (!dec && !tok.includes(",") && /^(19|20)\d\d$/.test(int)) return 3;
  const nonZero = int.replace(/0/g, "").length || 1;
  return nonZero + (int.length >= 3 ? 1 : 0) + (int.length >= 4 ? 1 : 0) + (dec ? 1 + dec.length : 0);
}

/** Speech units in a text: words (numbers counted as the words they are read as) or characters. */
export function speechUnits(text: string, family: SpeechFamily = "spaced"): number {
  const t = String(text ?? "").trim();
  if (!t) return 0;
  if (family === "unspaced") return t.replace(/[\s\p{P}]/gu, "").length;
  let n = 0;
  for (const w of t.split(/\s+/)) {
    const num = /^\D*(\d[\d,]*(?:\.\d+)?)/.exec(w);
    if (num) n += numberWords(num[1]) + (/[A-Za-z%]/.test(w.slice(num[0].length)) ? 1 : 0);
    else if (/[\p{L}]/u.test(w)) n += w === "m²" ? 2 : 1;
  }
  return n;
}

/** Estimated seconds to say a text at the assumed rate for the language. Never used once a clip has been measured. */
export function estimateSpeechSec(text: string, lang: LangCode = "en"): number {
  const family = AD_LANG_FAMILY[lang] ?? "spaced";
  const units = speechUnits(text, family);
  if (!units) return 0;
  const sentences = (String(text).match(/[.!?。！？।]+(?=\s|$)/g) ?? []).length;
  return round1((units / AD_SPEECH_RATE[family].unitsPerMin) * 60 + sentences * AD.sentencePauseSec);
}

/**
 * The playing time of a WAV clip, read from its header (data bytes ÷ bytes per second). Returns null
 * for anything that is not a plain RIFF/WAVE file with a "data" chunk at the usual place.
 */
export function wavDurationSec(bytes: ArrayBuffer): number | null {
  if (!bytes || bytes.byteLength < 44) return null;
  const v = new DataView(bytes);
  const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  // Walk the chunks: "fmt " gives the byte rate, "data" gives the length.
  let byteRate = 0, o = 12;
  while (o + 8 <= v.byteLength) {
    const id = tag(o), size = v.getUint32(o + 4, true);
    if (id === "fmt " && o + 20 <= v.byteLength) byteRate = v.getUint32(o + 16, true);
    if (id === "data") {
      const len = Math.min(size, v.byteLength - (o + 8));
      return byteRate > 0 && len > 0 ? len / byteRate : null;
    }
    o += 8 + size + (size % 2);
  }
  return null;
}

// ---- Rule checks ---------------------------------------------------------------------------------

export type AdRule = "objective" | "present-tense" | "not-in-caption" | "colour-encodes" | "context-first" | "units" | "empty";

export interface AdRuleIssue {
  rule: AdRule;
  detail: string;
}

// Interpretation, judgement and outcome claims: none of these is something seen on the map.
const SUBJECTIVE_RE = /\b(beautiful|attractive|impressive|stunning|striking|ugly|pleasant|lovely|nice|good|bad|better|worse|best|worst|important|clearly|obviously|sadly|unfortunately|fortunately|should|must|ought|probably|perhaps|seems?|suggests?|implies|means|meaning|because|so that|in order to|improves?|reduces?|cuts?|avoids?|saves?|benefits?|helps?|cooler|safer|cleaner|emissions?|tonnes?|cost|costs)\b|\bUS\$|\bCO2\b/i;
const TENSE_RE = /\b(will|would|shall|was|were|had|has been|have been|is being|are being|going to|did)\b/i;
const PERSON_RE = /\b(?:I|[Ww]e|[Yy]ou|[Yy]our|[Oo]ur|us|[Mm]e|[Mm]y)\b/;
const COLOUR_RE = /\b(red|orange|yellow|green|blue|purple|pink|brown|grey|gray|white|black|teal|cyan|magenta|violet|beige|turquoise|maroon|crimson|lime|navy|gold|silver)\b/i;
const NON_BASIC_RE = /\b(gray|teal|cyan|magenta|violet|beige|turquoise|maroon|crimson|lime|navy|gold|silver)\b/i;
const ENCODES_RE = /\b(marks?|shows?)\b/i;
const WHERE_RE = /\b(view|camera)\b/i;
// A number must be a measurement with a unit, a count of named things, a year, or a compass turn.
const UNIT_AFTER_RE = /^\s?(m²|m\b|km\b|ha\b|degrees?\b|changes?\b|lines?\b|zones?\b|single sites?\b|sites?\b|of (?:them|the)\b|is\b|are\b|as\b|to\b|not\b|[a-z-]+ (?:of panels|sections?|buildings?|units?|points?|shelters?|canop(?:y|ies)|plots?)\b|trees?\b|planters?\b|gantr(?:y|ies)\b|markers?\b|rows?\b|[.,]|$)/i;

const sentencesOf = (text: string) => text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/).filter(Boolean);
const normal = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Check a description against the encoded rules. Used on every description this file writes (the
 * verifier fails if any issue is found) and by the verifier on deliberately bad text.
 */
export function checkDescriptionRules(text: string, caption = "", names: string[] = []): AdRuleIssue[] {
  const issues: AdRuleIssue[] = [];
  let clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return [{ rule: "empty", detail: "there is no description" }];
  // Names of places and changes are copied from data, not written here: they are not judged as wording.
  for (const name of [...names].map((n) => say(n, 80)).filter((n) => n.length > 1).sort((a, b) => b.length - a.length)) clean = clean.split(name).join("the named place");
  const sentences = sentencesOf(clean);

  const subj = SUBJECTIVE_RE.exec(clean);
  if (subj) issues.push({ rule: "objective", detail: `"${subj[0]}" interprets or judges; describe what is seen` });
  const tense = TENSE_RE.exec(clean);
  if (tense) issues.push({ rule: "present-tense", detail: `"${tense[0]}" is not present tense, active voice` });
  const person = PERSON_RE.exec(clean);
  if (person) issues.push({ rule: "present-tense", detail: `"${person[0]}" is not third person` });

  for (const s of sentences) {
    const col = COLOUR_RE.exec(s);
    if (!col) continue;
    if (NON_BASIC_RE.test(s)) issues.push({ rule: "colour-encodes", detail: `"${NON_BASIC_RE.exec(s)![0]}" is not a basic colour word` });
    if (!ENCODES_RE.test(s)) issues.push({ rule: "colour-encodes", detail: `"${col[0]}" is named without what it marks` });
  }

  if (!WHERE_RE.test(sentences[0] ?? "")) issues.push({ rule: "context-first", detail: "the first sentence does not say where the view is" });

  const numRe = /(?<![A-Za-z\d.])\d[\d,]*(?:\.\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = numRe.exec(clean))) {
    const value = Number(m[0].replace(/,/g, ""));
    const after = clean.slice(m.index + m[0].length);
    const isYear = Number.isInteger(value) && value >= TOUR.startYear - 10 && value <= TOUR.endYear + 10 && !/^\s?(m|km|ha)\b/.test(after);
    if (!isYear && !UNIT_AFTER_RE.test(after)) issues.push({ rule: "units", detail: `${m[0]} has no unit or counted thing after it` });
  }

  const capSentences = sentencesOf(String(caption ?? "")).map(normal).filter((s) => s.split(" ").length >= 4);
  const body = normal(clean);
  for (const c of capSentences) if (body.includes(c)) issues.push({ rule: "not-in-caption", detail: "a sentence of the caption is repeated" });

  return issues;
}

// ---- Clauses for one stop ------------------------------------------------------------------------

const metresPerPixel = (lat: number, zoom: number) => (78_271.517 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);

/** Bounding extent of the plan: east–west and north–south spans in metres. */
function planSpan(mods: WorldModifier[]): { ew: number; ns: number } | null {
  const pts = mods.flatMap((m) => geometryPoints(m.geometry));
  if (pts.length < 2) return null;
  const o = pts[0];
  const xy = pts.map((p) => toXY(p, o));
  return { ew: Math.max(...xy.map((q) => q[0])) - Math.min(...xy.map((q) => q[0])), ns: Math.max(...xy.map((q) => q[1])) - Math.min(...xy.map((q) => q[1])) };
}

function motionClause(shot: TourShot, scene: AdScene, facts: AdFact[]): AdClause | null {
  const path = cameraPath(shot, scene.input, scene.areaView);
  const a = path(0), b = path(1);
  const g = shot.target.type === "change" ? scene.input.modifiers.find((m) => m.id === (shot.target as { modifierId: string }).modifierId)?.geometry : undefined;
  if (shot.move === "flyover" && g?.type === "LineString") {
    const line = g.coordinates;
    return { kind: "motion", priority: 5, text: `The camera travels along it, ${compass8(headingDeg(line[line.length - 1], line[0]))} to ${compass8(headingDeg(line[0], line[line.length - 1]))}.` };
  }
  if (shot.move === "orbit") {
    const turn = Math.round(Math.abs(b.bearing - a.bearing));
    facts.push({ label: "camera turn", value: turn, unit: "degrees", raw: Math.abs(b.bearing - a.bearing), source: "cameraPath(1).bearing − cameraPath(0).bearing" });
    return { kind: "motion", priority: 5, text: `The camera turns ${turn} degrees, from ${compass8(a.bearing)} to ${compass8(b.bearing)}.` };
  }
  if (shot.move === "push_in") return { kind: "motion", priority: 5, text: "The camera moves closer." };
  if (shot.move === "rise") return { kind: "motion", priority: 5, text: "The camera rises and tilts down." };
  return { kind: "motion", priority: 5, text: "The view is still." };
}

function placesNearCentre(view: TourView, places: AdPlace[], facts: AdFact[]): string | null {
  const c: LngLat = [view.longitude, view.latitude];
  const radius = AD.nearCentrePx * metresPerPixel(view.latitude, view.zoom);
  const near = places
    .filter((p) => p && typeof p.name === "string" && p.name.trim() && Array.isArray(p.pos))
    .map((p) => ({ p, d: distM(c, p.pos) }))
    .filter((x) => Number.isFinite(x.d))
    .sort((x, y) => x.d - y.d || (x.p.name < y.p.name ? -1 : 1));
  const seen = new Set<string>();
  const unique = near.filter((x) => (seen.has(x.p.name) ? false : (seen.add(x.p.name), true)));
  const inside = unique.filter((x) => x.d <= radius).slice(0, 2);
  for (const x of inside.length ? inside : unique.slice(0, 1)) facts.push(...nameFacts(x.p.name, "place name"));
  if (inside.length) return `Near the centre of the view: ${list(inside.map((x) => say(x.p.name)))}.`;
  const first = unique[0];
  if (!first) return null;
  const w = writtenDistance(first.d);
  facts.push({ label: `distance from the centre of the view to ${say(first.p.name)}`, value: w.value, unit: w.unit, raw: w.unit === "km" ? first.d / 1000 : first.d, source: "distM(view centre, place.pos)" });
  return `The nearest named place, ${say(first.p.name)}, is ${w.text} ${compass8(headingDeg(c, first.p.pos))} of the centre of the view.`;
}

function overviewClauses(shot: TourShot, index: number, scene: AdScene, facts: AdFact[]): AdClause[] {
  const { input } = scene;
  const mods = input.modifiers;
  const view = cameraPath(shot, input, scene.areaView)(0.5);
  const area = say(input.areaName || "the area", 40);
  facts.push(...nameFacts(area, "area name"));
  const out: AdClause[] = [];
  out.push({ kind: "where", priority: 1, text: `The view ${index === 0 ? "is" : "returns to"} the whole of ${area}, facing ${compass8(view.bearing)}.` });

  if (!mods.length) out.push({ kind: "look", priority: 2, text: "No changes are drawn on the map." });
  else {
    const built = mods.filter((m) => shot.year >= m.metadata.builtYear).length;
    const planned = mods.length - built;
    facts.push({ label: "changes drawn as built", value: built, raw: built, source: "count of modifiers with builtYear ≤ the year shown" });
    facts.push({ label: "changes drawn as planned", value: planned, raw: planned, source: "count of modifiers with builtYear > the year shown" });
    const n = mods.length;
    const drawn = built === n ? (n === 1 ? "the 1 change is drawn as built" : `all ${n} changes are drawn as built`) : `${built} of the ${n} changes ${built === 1 ? "is" : "are"} drawn as built`;
    out.push({ kind: "look", priority: 2, text: `In ${shot.year}, ${drawn}${planned ? `; dashed outlines mark the ${planned} not built yet` : ""}.` });
    facts.push({ label: "changes in the plan", value: mods.length, raw: mods.length, source: "modifiers.length" });
    facts.push({ label: "year shown", value: shot.year, raw: shot.year, source: "shot.year" });
  }

  const near = placesNearCentre(view, scene.places ?? [], facts);
  if (near) out.push({ kind: "nearby", priority: 3, text: near });

  if (mods.length) {
    const kinds = new Map<string, string>();
    for (const m of mods) {
      const meta = KIND_META[kindOf(m)];
      const colour = basicColourName(scene.colourBlind ? meta.cbColor : meta.color);
      if (!kinds.has(meta.label)) kinds.set(meta.label, colour);
    }
    const byColour = new Map<string, string[]>();
    for (const [label, colour] of kinds) byColour.set(colour, [...(byColour.get(colour) ?? []), label.toLowerCase()]);
    [...byColour].forEach(([colour, labels], k) => out.push({ kind: "colour", priority: 4, text: k === 0 ? `In the legend, ${colour} marks ${list(labels)}.` : `${colour[0].toUpperCase()}${colour.slice(1)} marks ${list(labels)}.` }));

    const span = planSpan(mods);
    if (span && Math.max(span.ew, span.ns) >= 20) {
      const ew = span.ew >= span.ns;
      const w = writtenDistance(Math.max(span.ew, span.ns));
      facts.push({ label: "extent of the plan", value: w.value, unit: w.unit, raw: w.unit === "km" ? Math.max(span.ew, span.ns) / 1000 : Math.max(span.ew, span.ns), source: "bounding box of all modifier geometry" });
      const lines = mods.filter((m) => m.geometry.type === "LineString").length, zones = mods.filter((m) => m.geometry.type === "Polygon").length, sites = mods.filter((m) => m.geometry.type === "Point").length;
      for (const [label, v] of [["lines in the plan", lines], ["zones in the plan", zones], ["single sites in the plan", sites]] as const) facts.push({ label, value: v, raw: v, source: "count of modifiers by geometry type" });
      const shapes = [lines ? plural(lines, "line", "lines") : "", zones ? plural(zones, "zone", "zones") : "", sites ? plural(sites, "single site", "single sites") : ""].filter(Boolean);
      out.push({ kind: "scale", priority: 3, text: `The changes span ${w.text} ${ew ? "west to east" : "south to north"}: ${list(shapes)}.` });
    }
  }
  const motion = motionClause(shot, scene, facts);
  if (motion) out.push(motion);
  return out;
}

function changeClauses(shot: TourShot, scene: AdScene, facts: AdFact[]): AdClause[] {
  const { input } = scene;
  const id = (shot.target as { modifierId: string }).modifierId;
  const m = input.modifiers.find((x) => x.id === id);
  const view = cameraPath(shot, input, scene.areaView)(0.5);
  if (!m) return [{ kind: "where", priority: 1, text: `The view is one of the planned changes, facing ${compass8(view.bearing)}.` }];
  const out: AdClause[] = [];
  const centre = geometryCentre(m.geometry);
  const areaCentre: LngLat = [scene.areaView.longitude, scene.areaView.latitude];
  const loc = locationWords(centre, areaCentre, scene.places ?? []);
  const label = say(m.label || KIND_META[kindOf(m)].label);
  const centreFacts = loc.facts.filter((f) => f.label === "distance from the area centre");
  const placeFacts = loc.facts.filter((f) => f.label !== "distance from the area centre");
  facts.push(...centreFacts, ...nameFacts(label, "modifier.label"));
  out.push({ kind: "where", priority: 1, text: `The view moves to ${label}, ${loc.fromCentre}, facing ${compass8(view.bearing)}.` });

  // What it looks like: shape and size from `measure`, objects from `buildScene` for the year shown.
  const size = sizeWords(m);
  facts.push(...size.facts);
  const sc = buildScene([m], { year: shot.year, colourBlind: scene.colourBlind });
  const built = sc.summary[0]?.built ?? shot.year >= m.metadata.builtYear;
  if (!built) {
    facts.push({ label: "build year", value: m.metadata.builtYear, raw: m.metadata.builtYear, source: "modifier.metadata.builtYear" });
    out.push({ kind: "look", priority: 2, text: `It is ${size.text}, shown as a dashed outline, which marks a change not built until ${m.metadata.builtYear}.` });
  } else {
    const counts = new Map<string, number>();
    for (const inst of sc.instances) counts.set(inst.mesh, (counts.get(inst.mesh) ?? 0) + 1);
    const objs = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([mesh, n]) => {
      facts.push({ label: `${MESH_NOUN[mesh]?.[1] ?? mesh} drawn`, value: n, raw: n, source: "buildScene(...).instances for this change" });
      return plural(n, MESH_NOUN[mesh]?.[0] ?? "object", MESH_NOUN[mesh]?.[1] ?? "objects");
    });
    out.push({ kind: "look", priority: 2, text: `It is ${size.text}${objs.length ? `${size.shape === "zone" ? "," : ""} with ${list(objs)}` : ", drawn flat on the ground"}.` });
  }

  if (loc.nearest) {
    facts.push(...placeFacts);
    out.push({ kind: "nearby", priority: 3, text: `It is ${loc.nearest}.` });
  }

  // Colour: the top ground surface drawn for this change, with what that surface is.
  const top = sc.surfaces[sc.surfaces.length - 1];
  if (built && top) {
    const rgb: [number, number, number] = [top.color[0], top.color[1], top.color[2]];
    const hit = SURFACE_MEANING.find((s) => (scene.colourBlind ? s.cb : s.rgb).every((v, i) => v === rgb[i]));
    const what = hit?.what ?? KIND_META[kindOf(m)].label.toLowerCase();
    out.push({ kind: "colour", priority: 4, text: `On the ground, ${basicColourName(rgb)} marks ${what}.` });
  }

  // Scale against the rest of the plan.
  const same = input.modifiers.filter((x) => x.geometry.type === m.geometry.type);
  if (m.geometry.type !== "Point" && same.length > 1) {
    const key = (x: WorldModifier) => (x.geometry.type === "Polygon" ? measure(x.geometry).areaM2 : measure(x.geometry).lengthM);
    const rank = [...same].sort((a, b) => key(b) - key(a)).findIndex((x) => x.id === m.id) + 1;
    facts.push({ label: `${size.shape}s in the plan`, value: same.length, raw: same.length, source: "count of modifiers by geometry type" });
    const place = rank === 1 ? (m.geometry.type === "Polygon" ? "the largest" : "the longest") : rank === same.length ? (m.geometry.type === "Polygon" ? "the smallest" : "the shortest") : null;
    if (place) out.push({ kind: "scale", priority: 4, text: `It is ${place} of the ${same.length} ${size.shape}s.` });
  }
  const motion = motionClause(shot, scene, facts);
  if (motion) out.push(motion);
  return out;
}

function shockClauses(shot: TourShot, scene: AdScene, facts: AdFact[]): AdClause[] {
  const s = scene.input.shocks?.[(shot.target as { shockIndex: number }).shockIndex];
  const view = cameraPath(shot, scene.input, scene.areaView)(0.5);
  const area = say(scene.input.areaName || "the area", 40);
  facts.push(...nameFacts(area, "area name"));
  const out: AdClause[] = [{ kind: "where", priority: 1, text: `The view is the whole of ${area}, facing ${compass8(view.bearing)}.` }];
  if (!s) return out;
  const pic = SHOCK_PICTURE[s.type];
  const last = s.startYear + s.durationYears - 1;
  facts.push({ label: "stress test first year", value: s.startYear, raw: s.startYear, source: "shock.startYear" }, { label: "stress test last year", value: last, raw: last, source: "shock.startYear + shock.durationYears − 1" });
  const active = shot.year >= s.startYear && shot.year < s.startYear + s.durationYears;
  if (pic && active) {
    out.push({ kind: "look", priority: 2, text: `A label at the top of the map reads ${pic.label}, ${last > s.startYear ? `${s.startYear} to ${last}` : s.startYear}.` });
    if (pic.tint) out.push({ kind: "colour", priority: 3, text: `${/^[aeiou]/.test(pic.tint) ? "An" : "A"} ${pic.tint} tint over the map marks the stress test.` });
  } else out.push({ kind: "look", priority: 2, text: "The map itself does not change for this stress test." });
  const motion = motionClause(shot, scene, facts);
  if (motion) out.push(motion);
  return out;
}

/** Every clause for one stop, in spoken order, with the facts behind every figure in them. */
export function describeStop(shot: TourShot, index: number, scene: AdScene): { clauses: AdClause[]; facts: AdFact[] } {
  const facts: AdFact[] = [];
  const clauses =
    shot.target.type === "change" ? changeClauses(shot, scene, facts) : shot.target.type === "shock" ? shockClauses(shot, scene, facts) : overviewClauses(shot, index, scene, facts);
  return { clauses, facts };
}

// ---- The fit -------------------------------------------------------------------------------------

const joinClauses = (c: AdClause[]) => c.map((x) => x.text).join(" ");
const ceil1 = (v: number) => Math.ceil(v * 10 - 1e-9) / 10;

/** The numbers a description may contain: exactly the figures listed in its facts. */
export const descriptionNumbers = (d: Pick<AdDescription, "facts">): number[] => d.facts.map((f) => f.value);

/**
 * Build the description track for a script. Deterministic: the same script, scene and options give
 * the same track. `script` is not modified; the returned `script` carries the effective stop lengths.
 */
export function buildDescriptionTrack(script: TourScript, scene: AdScene, opts: AdOptions = {}): AdTrack {
  const mode: AdMode = opts.mode ?? "standard";
  const lang = opts.lang ?? "en";
  const withCaption = opts.includeCaption === true;
  const measured = opts.measured;
  const report: string[] = [];
  const descriptions: AdDescription[] = [];

  // One correction for all estimates once any clip has been measured: real seconds per estimated second.
  let ratioSum = 0, ratioN = 0;
  measured?.forEach((sec, text) => {
    const est = estimateSpeechSec(text, lang);
    if (est > 0 && sec > 0) (ratioSum += sec / est), ratioN++;
  });
  const scale = ratioN ? ratioSum / ratioN : 1;

  script.shots.forEach((shot, i) => {
    const n = i + 1;
    const { clauses, facts } = describeStop(shot, i, scene);
    const caption = withCaption ? shot.caption.replace(/\s+/g, " ").trim() : "";
    const spoken = (kept: AdClause[]) => [caption, joinClauses(kept)].filter(Boolean).join(" ");
    const length = (kept: AdClause[]): { sec: number; basis: "measured" | "estimated" } => {
      const text = spoken(kept);
      const real = measured?.get(text);
      return real !== undefined && real > 0 ? { sec: round1(real), basis: "measured" } : { sec: round1(estimateSpeechSec(text, lang) * scale), basis: "estimated" };
    };

    let kept = [...clauses];
    const dropped: AdClause[] = [];
    const dropOne = (floor: number): boolean => {
      const worst = Math.max(...kept.map((c) => c.priority));
      if (worst <= floor) return false;
      const at = kept.map((c) => c.priority).lastIndexOf(worst as AdClause["priority"]);
      dropped.unshift(...kept.splice(at, 1));
      return true;
    };

    // The voice route takes a limited number of characters per request.
    while (spoken(kept).length > AD.maxChars && dropOne(1)) { /* keep dropping */ }

    const budget = shot.durationSec - AD.gapSec;
    if (mode === "standard") while (length(kept).sec > budget + 1e-9 && dropOne(AD.minimumPriority)) { /* keep dropping */ }

    let { sec, basis } = length(kept);
    let effective = shot.durationSec;
    if (sec > budget + 1e-9) effective = Math.min(AD.maxStopSec, ceil1(sec + AD.gapSec));
    // Still over at the longest stop allowed: drop down to the "where" clause before giving up.
    while (sec + AD.gapSec > effective + 1e-9 && dropOne(1)) ({ sec, basis } = length(kept));
    const fits = sec + AD.gapSec <= effective + 1e-9;
    const extendedBySec = round1(effective - shot.durationSec);

    if (dropped.length) report.push(`Stop ${n}: ${dropped.length} ${dropped.length === 1 ? "part" : "parts"} of the description left out to fit ${effective}s (${dropped.map((c) => c.kind).join(", ")}).`);
    if (extendedBySec > 0) report.push(`Stop ${n}: lengthened from ${shot.durationSec}s to ${effective}s so the ${withCaption ? "caption and description" : "description"} (${sec}s, ${basis}) can be spoken in full.`);
    if (!fits) report.push(`Stop ${n}: NOT FITTED. The spoken text takes ${sec}s (${basis}) and the longest stop allowed is ${AD.maxStopSec}s. The tour waits for the voice to finish.`);

    const keptFacts = facts.filter((f) => kept.some((c) => mentions(c.text, f.value)));
    descriptions.push({
      shotId: shot.id,
      clauses,
      kept,
      dropped,
      text: joinClauses(kept),
      spokenText: spoken(kept),
      durationSec: sec,
      durationBasis: basis,
      stopSec: shot.durationSec,
      effectiveStopSec: effective,
      extendedBySec,
      fits,
      facts: keptFacts.length ? keptFacts : facts,
    });
  });

  const totalExtendedSec = round1(descriptions.reduce((a, d) => a + d.extendedBySec, 0));
  return {
    descriptions,
    script: { ...script, shots: script.shots.map((s, i) => ({ ...s, durationSec: descriptions[i].effectiveStopSec })) },
    report,
    totalExtendedSec,
  };
}

function mentions(text: string, value: number): boolean {
  const re = /(?<![A-Za-z\d.])\d[\d,]*(?:\.\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) if (Number(m[0].replace(/,/g, "")) === value) return true;
  return false;
}

// ---- The map in words (components/next/MapSummary.tsx) ---------------------------------------------

export interface PlanItemWords {
  id: string;
  label: string;
  kind: string;
  /** "420 m north-east of the area centre; 120 m north of Jem". */
  location: string;
  size: string;
  builtYear: number;
  /** "built" or "planned" for the year shown. */
  status: "built" | "planned";
  /** Feasibility status in words, when a result was given. */
  feasibility?: string;
  /** The whole item as one sentence (the button's accessible name). */
  sentence: string;
}

export interface PlanWordsInput {
  areaName: string;
  areaCentre: LngLat;
  modifiers: WorldModifier[];
  year: number;
  places?: AdPlace[];
  /** Feasibility status per change id, already in words (e.g. "Feasible", "Needs attention"). */
  feasibility?: Record<string, string>;
}

/** Each change in the plan as words: kind, location, size, build year and status. */
export function planInWords(input: PlanWordsInput): PlanItemWords[] {
  return input.modifiers.map((m) => {
    const kind = KIND_META[kindOf(m)].label;
    const loc = locationWords(geometryCentre(m.geometry), input.areaCentre, input.places ?? []);
    const location = [loc.fromCentre, loc.nearest].filter(Boolean).join("; ");
    const size = sizeWords(m).text.replace(/^a /, "");
    const status = input.year >= m.metadata.builtYear ? "built" : "planned";
    const feasibility = input.feasibility?.[m.id];
    const label = say(m.label || kind, 80);
    const sentence = `${label}. ${kind}, ${size}, ${location}. ${status === "built" ? `Built in ${m.metadata.builtYear}` : `Planned for ${m.metadata.builtYear}, not built in ${input.year}`}.${feasibility ? ` Feasibility screen: ${feasibility}.` : ""}`;
    return { id: m.id, label, kind, location, size, builtYear: m.metadata.builtYear, status, feasibility, sentence };
  });
}

/** The one-line announcement when the plan changes ("Added: Solar panels on Jem. 3 changes in the plan."). */
export function planChangeAnnouncement(before: Pick<WorldModifier, "id" | "label">[], after: Pick<WorldModifier, "id" | "label">[]): string | null {
  const was = new Map(before.map((m) => [m.id, m.label]));
  const now = new Map(after.map((m) => [m.id, m.label]));
  const added = after.filter((m) => !was.has(m.id)).map((m) => say(m.label, 60));
  const removed = before.filter((m) => !now.has(m.id)).map((m) => say(m.label, 60));
  const renamed = after.filter((m) => was.has(m.id) && was.get(m.id) !== m.label).map((m) => say(m.label, 60));
  if (!added.length && !removed.length && !renamed.length) return null;
  const some = (xs: string[]) => (xs.length <= 3 ? list(xs) : `${xs.length} changes`);
  const parts = [added.length ? `Added: ${some(added)}.` : "", removed.length ? `Removed: ${some(removed)}.` : "", renamed.length ? `Renamed: ${some(renamed)}.` : ""].filter(Boolean);
  const n = after.length;
  return `${parts.join(" ")} ${n === 0 ? "No changes in the plan." : `${n} ${n === 1 ? "change" : "changes"} in the plan.`}`;
}
