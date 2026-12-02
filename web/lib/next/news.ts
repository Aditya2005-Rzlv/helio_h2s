// News watch: the rules. Pure: no network, no DOM, no file access.
//
// Principle: a language model with Google Search grounding reads the press and writes one line per
// item; fixed rules decide what is kept and what it is tied to in HELIOS; a person decides whether
// to test it. Nothing here applies anything to a plan.
//
// What is here:
//   • NEWS_CATEGORIES, the one table that ties a category to a HELIOS test. The model may only pick
//     a category id from this closed list; code checks the pick against the item's own words and
//     then looks the test up. The model never names a shock, a preset or a change type.
//   • parseGroundedNews: the model's answer as items. An item is kept only when the API's grounding
//     metadata ties its line to a returned web source. Links come from that metadata and from
//     nowhere else; any URL the model writes is removed and never used.
//   • The number check on the "why it matters" sentence, and the code-written sentence that takes
//     its place when the check fails.
//
// Everything that comes back from the search is untrusted text. It is cleaned, capped and shown as
// text. It is never sent to a model again and never rendered as markup.
//
// This is a press scan. It is not an official alert feed, and an empty list does not mean nothing
// happened.

import { SHOCK_PRESETS } from "@/lib/compass/flow/scenario";
import { SG_PRESETS } from "@/lib/food/sgImports";
import { FOOD_SCENARIOS, SCENARIO_LABEL, type FoodScenario } from "@/lib/food/types";
import { KIND_META, type ModifierKind } from "./kinds";
import { checkNumbers, numbersIn, numberTokens } from "./numbers";

export const NEWS_RULES_VERSION = "news-watch-1";
export const NEWS_FEATURE = "next.news";
/** Feature id of the number check on the "why it matters" sentences (lib/next/guard.ts). */
export const NEWS_GUARD_FEATURE = "news.why";

export type NewsCountry = "sg" | "in";
export const NEWS_COUNTRIES: readonly NewsCountry[] = ["sg", "in"];
const COUNTRY_NAME: Record<NewsCountry, string> = { sg: "Singapore", in: "India" };
/** Minutes ahead of UTC. Neither country changes its clocks. */
const UTC_OFFSET_MIN: Record<NewsCountry, number> = { sg: 480, in: 330 };

export const NEWS_MAX_ITEMS = 8;
export const NEWS_MAX_AGE_DAYS = 7;
export const NEWS_HEADLINE_MAX = 160;
export const NEWS_SUMMARY_MAX = 240;
export const NEWS_SOURCE_NAME_MAX = 80;
const HEADLINE_MIN = 8;
const SUMMARY_MIN = 12;

// ---- What an item can be tied to -------------------------------------------------------------------

/**
 * The HELIOS test an item is tied to. Handed to the caller when the person presses
 * "Test this in HELIOS"; the panel itself applies nothing.
 */
export type NewsMapping =
  /** A city shock: `presetId` is an id in SHOCK_PRESETS (lib/compass/flow/scenario.ts). */
  | { type: "city_shock"; presetId: string; label: string; category: NewsCategoryId }
  /** A Singapore food import stress test: `presetId` is an id in SG_PRESETS (lib/food/sgImports.ts). */
  | { type: "food_preset"; presetId: string; label: string; category: NewsCategoryId }
  /** A kind of change to draw: `kind` is a key of KIND_META (lib/next/kinds.ts). */
  | { type: "change_kind"; kind: ModifierKind; label: string; category: NewsCategoryId }
  /** A season scenario of the India district food forecast (lib/food/types.ts). */
  | { type: "food_scenario"; scenario: FoodScenario; label: string; category: NewsCategoryId };

type Target =
  | { type: "city_shock"; presetId: string }
  | { type: "food_preset"; presetId: string }
  | { type: "change_kind"; kind: ModifierKind }
  | { type: "food_scenario"; scenario: FoodScenario };

export type NewsCategoryId =
  | "food_import_chicken" | "food_import_rice" | "food_import_fresh" | "food_import_all"
  | "heat" | "heavy_rain" | "haze" | "fuel_price" | "pandemic" | "grid_power"
  | "solar" | "ev_charging" | "battery_storage" | "trees" | "cycling" | "covered_walkway" | "bus_service" | "congestion_pricing" | "urban_farming"
  | "monsoon_deficit" | "monsoon_excess"
  | "other";

export interface NewsCategory {
  id: NewsCategoryId;
  /** Shown to the person. */
  label: string;
  /** Shown to the model: what belongs under this id. */
  covers: string;
  /**
   * Words at least one of which must appear in the item's own text (headline, sentence or grounded
   * text) for the model's pick to stand. A pick the item's words do not support is treated as "other".
   */
  evidence: RegExp;
  /** The test per country. A country that is absent has no matching test for this category. */
  target: Partial<Record<NewsCountry, Target>>;
  /**
   * Narrower picks within the category, decided by words in the item's text. The first match wins;
   * with no match the country's `target` is used.
   */
  refine?: { country: NewsCountry; when: RegExp; target: Target }[];
}

/** The fixed table. Change what a category is tied to here and nowhere else. */
export const NEWS_CATEGORIES: readonly NewsCategory[] = [
  {
    id: "food_import_chicken", label: "Chicken or poultry imports",
    covers: "an export limit, ban, disease outbreak or supply problem affecting chicken or poultry imported by the country",
    evidence: /\b(chicken|poultry|broiler|bird flu|avian)/i,
    target: { sg: { type: "food_preset", presetId: "malaysia_chicken_2022" } },
    refine: [{ country: "sg", when: /\bbrazil/i, target: { type: "food_preset", presetId: "brazil_chicken_halt" } }],
  },
  {
    id: "food_import_rice", label: "Rice imports",
    covers: "an export ban, limit, price jump or supply problem affecting imported rice",
    evidence: /\brice\b/i,
    target: { sg: { type: "food_preset", presetId: "rice_largest_source" } },
  },
  {
    id: "food_import_fresh", label: "Fresh food imports (vegetables, eggs, seafood)",
    covers: "a disruption to imported vegetables, eggs, fish or seafood, for example floods or a border closure in a supplying country",
    evidence: /\b(vegetables?|eggs?|seafood|fish|produce|fresh food)\b/i,
    target: { sg: { type: "food_preset", presetId: "malaysia_fresh_half" } },
  },
  {
    id: "food_import_all", label: "Wide disruption to food imports",
    covers: "a shipping, port or trade disruption that affects food imports in general",
    evidence: /\b(food|imports?|shipping|port|supply chain|freight|strait)\b/i,
    target: { sg: { type: "food_preset", presetId: "all_imports_30" } },
  },
  {
    id: "heat", label: "Heat",
    covers: "a heatwave, a heat advisory, record temperatures or a forecast of unusually hot weather",
    evidence: /\b(heat|heatwave|hot|hottest|temperatures?|warm(?:er|est)?)\b/i,
    target: { sg: { type: "city_shock", presetId: "heatwave" } },
  },
  {
    id: "heavy_rain", label: "Heavy rain or flooding",
    covers: "heavy rain, flash floods, a monsoon surge or a flood warning in the city",
    evidence: /\b(rain|rainfall|floods?|flooding|monsoon|downpour|storm|thunderstorms?)\b/i,
    target: { sg: { type: "city_shock", presetId: "rain" } },
  },
  {
    id: "haze", label: "Haze or smoke",
    covers: "transboundary haze, smoke from fires, or a poor air quality reading",
    evidence: /\b(haze|smoke|psi|air quality|pm2\.5|hotspots?|smog)\b/i,
    target: { sg: { type: "city_shock", presetId: "haze" } },
  },
  {
    id: "fuel_price", label: "Fuel or oil price",
    covers: "a jump in oil, petrol or diesel prices",
    evidence: /\b(oil|petrol|diesel|fuel|crude|pump prices?)\b/i,
    target: { sg: { type: "city_shock", presetId: "oil" } },
  },
  {
    id: "pandemic", label: "Disease outbreak that limits travel",
    covers: "an outbreak, epidemic or pandemic that leads to movement limits or far fewer trips",
    evidence: /\b(pandemic|epidemic|outbreak|virus|lockdown|quarantine|covid)/i,
    target: { sg: { type: "city_shock", presetId: "pandemic" } },
  },
  {
    id: "grid_power", label: "Electricity supply or grid emissions",
    covers: "a gas or power supply problem, a change in how the grid's electricity is made, or a rise in grid emissions",
    evidence: /\b(grid|electricity|power|natural gas|lng|energy|emissions?)\b/i,
    target: { sg: { type: "city_shock", presetId: "grid" } },
  },
  {
    id: "solar", label: "Solar power",
    covers: "a solar tender, programme, target, grant or installation",
    evidence: /\b(solar|photovoltaic|pv)\b/i,
    target: { sg: { type: "change_kind", kind: "solar" } },
  },
  {
    id: "ev_charging", label: "Electric vehicle charging",
    covers: "electric vehicle chargers, charging hubs, or rules and grants for them",
    evidence: /\b(ev|evs|electric (?:vehicles?|cars?|buses)|charg(?:er|ers|ing))\b/i,
    target: { sg: { type: "change_kind", kind: "ev_charging" } },
  },
  {
    id: "battery_storage", label: "Battery storage",
    covers: "battery or energy storage systems",
    evidence: /\b(battery|batteries|energy storage|storage system|ess)\b/i,
    target: { sg: { type: "change_kind", kind: "battery" } },
  },
  {
    id: "trees", label: "Trees and greenery",
    covers: "tree planting, parks, green corridors or urban cooling by greenery",
    evidence: /\b(trees?|greenery|park|parks|planting|green corridor|canopy|nature)\b/i,
    target: { sg: { type: "change_kind", kind: "trees" } },
  },
  {
    id: "cycling", label: "Cycling paths",
    covers: "cycling paths, cycle lanes or cycling rules",
    evidence: /\b(cycling|cycle|cyclists?|bicycles?|bike|bikes)\b/i,
    target: { sg: { type: "change_kind", kind: "cycle_lane" } },
  },
  {
    id: "covered_walkway", label: "Walkways and footpaths",
    covers: "covered walkways, sheltered linkways, footpaths or pedestrian schemes",
    evidence: /\b(walkways?|linkways?|footpaths?|pedestrians?|walking)\b/i,
    target: { sg: { type: "change_kind", kind: "covered_walkway" } },
  },
  {
    id: "bus_service", label: "Bus services",
    covers: "new or changed bus services, bus lanes or bus frequency",
    evidence: /\b(bus|buses)\b/i,
    target: { sg: { type: "change_kind", kind: "bus_priority" } },
  },
  {
    id: "congestion_pricing", label: "Road pricing",
    covers: "road pricing, congestion charges or changes to such charges",
    evidence: /\b(erp|road pricing|congestion (?:charge|charges|pricing)|toll|tolls)\b/i,
    target: { sg: { type: "change_kind", kind: "congestion_zone" } },
  },
  {
    id: "urban_farming", label: "Local and rooftop farming",
    covers: "rooftop farms, urban farms, local food production targets or grants",
    evidence: /\b(farm|farms|farming|rooftop|local produce|agri(?:culture|-food|tech)?)\b/i,
    target: { sg: { type: "change_kind", kind: "rooftop_farm" } },
  },
  {
    id: "monsoon_deficit", label: "Weak monsoon or drought",
    covers: "a monsoon forecast below normal, a rainfall deficit, a drought declaration or an El Niño outlook",
    evidence: /\b(monsoon|drought|rainfall|deficit|dry|el ni[nñ]o|kharif|sowing)\b/i,
    target: { in: { type: "food_scenario", scenario: "elnino" } },
  },
  {
    id: "monsoon_excess", label: "Above-normal monsoon rain",
    covers: "a monsoon forecast above normal, excess rainfall or a La Niña outlook",
    evidence: /\b(monsoon|rainfall|excess|floods?|flooding|la ni[nñ]a|kharif)\b/i,
    target: { in: { type: "food_scenario", scenario: "lanina" } },
  },
  {
    id: "other", label: "Other",
    covers: "relevant to the area's food, energy, transport or climate resilience but none of the above",
    evidence: /(?:)/,
    target: {},
  },
];

const CATEGORY = Object.fromEntries(NEWS_CATEGORIES.map((c) => [c.id, c])) as Record<NewsCategoryId, NewsCategory>;
export const newsCategory = (id: NewsCategoryId): NewsCategory => CATEGORY[id];

/** The category with exactly this id (case and surrounding spaces aside), or null. Nothing is guessed. */
export function validCategory(raw: unknown): NewsCategoryId | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(CATEGORY, id) ? (id as NewsCategoryId) : null;
}

/** The target as a mapping with the catalogue's own label, or null when the catalogue has no such entry. */
function resolve(t: Target, category: NewsCategoryId): NewsMapping | null {
  switch (t.type) {
    case "city_shock": {
      const p = SHOCK_PRESETS.find((x) => x.id === t.presetId);
      return p ? { type: "city_shock", presetId: p.id, label: `${p.label} (city stress test)`, category } : null;
    }
    case "food_preset": {
      const p = SG_PRESETS.find((x) => x.id === t.presetId);
      return p ? { type: "food_preset", presetId: p.id, label: `${p.label} (food import stress test)`, category } : null;
    }
    case "change_kind": {
      const k = KIND_META[t.kind];
      return k ? { type: "change_kind", kind: t.kind, label: `${k.label} (a change you can add to the plan)`, category } : null;
    }
    case "food_scenario":
      return FOOD_SCENARIOS.includes(t.scenario) ? { type: "food_scenario", scenario: t.scenario, label: `${SCENARIO_LABEL[t.scenario]} (season scenario of the district food forecast)`, category } : null;
  }
}

export const NO_MATCH = "No matching test in HELIOS";

export interface MappingResult {
  /** The category after the check against the item's words; "other" when the model's pick did not stand. */
  category: NewsCategoryId;
  mapping: NewsMapping | null;
  /** Why there is no mapping, in plain words. Absent when there is one. */
  noMatchReason?: string;
}

/**
 * Tie a category to a HELIOS test. `category` is the model's pick; `text` is the item's own words
 * (headline, sentence and grounded text), read only by the fixed patterns in the table.
 */
export function mapCategory(category: unknown, country: NewsCountry, text: string): MappingResult {
  const id = validCategory(category);
  if (!id) return { category: "other", mapping: null, noMatchReason: "The category was not one of the allowed ones." };
  if (id === "other") return { category: "other", mapping: null, noMatchReason: "This item is outside the kinds of event HELIOS can test." };
  const row = CATEGORY[id];
  if (!row.evidence.test(text)) return { category: "other", mapping: null, noMatchReason: `The item's own words do not support the category "${row.label}".` };
  const target = row.refine?.find((r) => r.country === country && r.when.test(text))?.target ?? row.target[country];
  if (!target) return { category: id, mapping: null, noMatchReason: `HELIOS has no test for "${row.label}" in ${COUNTRY_NAME[country]}.` };
  const mapping = resolve(target, id);
  return mapping ? { category: id, mapping } : { category: id, mapping: null, noMatchReason: "The test this category points to is not in the HELIOS catalogue." };
}

// ---- Text from the web -------------------------------------------------------------------------------

// C0 and C1 controls, soft hyphen, zero-width characters, direction marks, embeddings, overrides and
// isolates, line and paragraph separators, the byte order mark and the tag block.
const UNSAFE_SRC = "[\\u0000-\\u001F\\u007F-\\u009F\\u00AD\\u061C\\u180E\\u200B-\\u200F\\u2028-\\u202F\\u2060-\\u206F\\uFEFF\\uFFF9-\\uFFFB]|\\uDB40[\\uDC00-\\uDC7F]";
const UNSAFE_CHARS = new RegExp(UNSAFE_SRC, "g");
const UNSAFE_CHAR = new RegExp(UNSAFE_SRC);

/**
 * Untrusted text made safe to show as text: control and direction characters removed, URLs and
 * markdown marks removed, spaces collapsed, cut to `max` characters.
 */
export function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  const s = raw
    .normalize("NFC")
    .replace(UNSAFE_CHARS, " ")
    .replace(/\[([^\]]{0,200})\]\([^)]*\)/g, "$1")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "")
    .replace(/\[\d+(?:,\s*\d+)*\]/g, "")
    .replace(/[*_`#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).trimEnd()}…`;
}

/** An absolute http(s) URL with no embedded credentials, or null. */
export function newsUrl(u: unknown): string | null {
  if (typeof u !== "string" || u.length > 2000 || UNSAFE_CHAR.test(u.trim())) return null;
  try {
    const p = new URL(u.trim());
    if (p.protocol !== "https:" && p.protocol !== "http:") return null;
    if (p.username || p.password || !p.hostname) return null;
    return p.toString();
  } catch {
    return null;
  }
}

const DOMAIN_RE = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;
const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, "");

/**
 * The name shown for a source. The search service returns redirect links on its own host with the
 * publisher's domain as the title, so for those the title is the name; otherwise the link's host.
 */
export function sourceName(url: string, title?: string): string {
  const t = cleanText(title ?? "", NEWS_SOURCE_NAME_MAX);
  let host = "";
  try {
    host = bareHost(new URL(url).hostname);
  } catch {}
  if (DOMAIN_RE.test(t)) return bareHost(t);
  if (/(^|\.)vertexaisearch\.cloud\.google\.com$/.test(host)) return t || "Source";
  return host || t || "Source";
}

// ---- Dates -------------------------------------------------------------------------------------------

/** The calendar day in the country at `now`, as YYYY-MM-DD. */
export function localDay(now: Date, country: NewsCountry): string {
  return new Date(now.getTime() + UTC_OFFSET_MIN[country] * 60_000).toISOString().slice(0, 10);
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A real calendar day written YYYY-MM-DD, or null. */
export function parseDay(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = DAY_RE.exec(raw.trim());
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? m[0] : null;
}
const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
/** Whole days from `day` to `today` (both YYYY-MM-DD). Negative when `day` is later. */
export const daysBefore = (day: string, today: string): number => dayNumber(today) - dayNumber(day);

/** "27 Nov" for a YYYY-MM-DD day (with the year when it is not `today`'s year). Fixed English month names. */
export function shortDay(day: string, today?: string): string {
  const m = DAY_RE.exec(day);
  if (!m) return day;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+m[2] - 1];
  return `${+m[3]} ${month}${today && today.slice(0, 4) !== m[1] ? ` ${m[1]}` : ""}`;
}

// ---- Area names --------------------------------------------------------------------------------------

/**
 * An area name fit to put in a search prompt and a file name: letters, digits, spaces and . ' - only,
 * 2 to 60 characters. Anything else gives null.
 */
export function cleanAreaName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (s.length < 2 || s.length > 60) return null;
  return /^[\p{L}\p{N}][\p{L}\p{N} .'\-]*$/u.test(s) ? s : null;
}

/** The key an area's cache is stored under. */
export function areaKey(areaName: string, country: NewsCountry): string {
  const slug = areaName.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "area";
  return `${country}-${slug}`;
}

// ---- The prompt --------------------------------------------------------------------------------------

/**
 * The prompt for the one grounded search. It carries the area, the country and the category list and
 * nothing else: no text from an earlier search and no date, so the same request on a later day is the
 * same request. The age limit is enforced by code from the date on each line.
 */
export function newsPrompt(areaName: string, country: NewsCountry): string {
  const cats = NEWS_CATEGORIES.filter((c) => c.id === "other" || c.target[country]);
  const place = country === "sg" ? `${areaName}, Singapore, and Singapore as a whole` : `${areaName} district, its state, and India as a whole where the district is affected`;
  return [
    `You are scanning the press for a government planning officer. Use Google Search.`,
    `Area: ${place}.`,
    ``,
    `Find news items published in the last ${NEWS_MAX_AGE_DAYS} days that matter for this area's food supply, energy, transport or climate resilience. Prefer items about the area itself, then the country, then events abroad that affect its supply.`,
    `Report only what a source you found states. Do not infer, estimate or add background. Do not include items older than ${NEWS_MAX_AGE_DAYS} days or items whose publication date you cannot read from the source.`,
    ``,
    `Answer with at most ${NEWS_MAX_ITEMS} lines and nothing else. One item per line, in exactly this form:`,
    `ITEM | category | date | headline | one plain sentence saying why it matters for the area`,
    `category is exactly one of these ids:`,
    ...cats.map((c) => `  ${c.id}: ${c.covers}`),
    `date is the publication date of the source as YYYY-MM-DD.`,
    `headline is the source's headline, at most ${NEWS_HEADLINE_MAX} characters.`,
    `The sentence is at most ${NEWS_SUMMARY_MAX} characters and uses only figures the source states.`,
    `Do not put URLs, citation marks, markdown or the character | inside the headline or the sentence. If you find nothing, answer with the single line: NONE`,
  ].join("\n");
}

// ---- Model answer → items ----------------------------------------------------------------------------

/** The parts of the API's groundingMetadata this file reads (generateContent, v1beta and Vertex). */
export interface NewsGroundingMetadata {
  webSearchQueries?: string[];
  searchEntryPoint?: { renderedContent?: string };
  groundingChunks?: { web?: { uri?: string; title?: string; domain?: string } }[];
  groundingSupports?: { segment?: { partIndex?: number; startIndex?: number; endIndex?: number; text?: string }; groundingChunkIndices?: number[] }[];
}

export interface NewsSource {
  url: string;
  name: string;
}

export interface NewsItem {
  id: string;
  /** The headline as the model read it from the source. */
  headline: string;
  /** Publication date as the model read it from the source, YYYY-MM-DD. */
  date: string;
  /** One sentence on why it matters. */
  why: string;
  /** "model": the model's sentence, which passed the number check. "code": written by code because the check failed. */
  whySource: "model" | "code";
  category: NewsCategoryId;
  categoryLabel: string;
  /** The first source the API tied to this item. */
  sourceUrl: string;
  sourceName: string;
  /** Further sources the API tied to the same item. */
  otherSources?: NewsSource[];
  mapping: NewsMapping | null;
  noMatchReason?: string;
}

export interface NewsStats {
  /** Lines the model wrote in the asked form. */
  produced: number;
  kept: number;
  /** No grounding source returned by the API for the line. */
  droppedNoSource: number;
  /** No date, or a date that is not a real day. */
  droppedUndated: number;
  /** Older than NEWS_MAX_AGE_DAYS, or dated after the reference day. */
  droppedOld: number;
  /** Headline or sentence empty or too short after cleaning. */
  droppedMalformed: number;
  droppedDuplicate: number;
  /** Category picks that were not in the list or not supported by the item's words. */
  categoryRejected: number;
  /** "Why it matters" sentences replaced by a code-written one. */
  whyReplaced: number;
  /** Numbers found in the model's sentences, and those that the grounded text does not contain. */
  figuresChecked: number;
  figuresUnsupported: number[];
}

export interface NewsParse {
  items: NewsItem[];
  stats: NewsStats;
  /** Search queries the service says it ran. */
  searchQueries: string[];
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** The sentence code writes when the model's sentence fails the number check. It contains no figure from the web. */
export function codeWhy(category: NewsCategoryId, mapping: NewsMapping | null): string {
  const label = CATEGORY[category].label.toLowerCase();
  if (mapping) return `Filed under ${label}. HELIOS can test an event of this kind with: ${mapping.label}. Open the source for the figures.`;
  return category === "other"
    ? "This item may bear on the area. Open the source for the details and the figures."
    : `Filed under ${label}. Open the source for the details and the figures.`;
}

export interface WhyCheck {
  ok: boolean;
  /** Numbers found in the sentence. */
  figures: number;
  unsupported: number[];
}

/**
 * Every number in the sentence must appear in the grounded text of the same item (exactly, or as a
 * rounding of it). No number is allowed without one: not a year, not a small count.
 */
export function checkWhy(sentence: string, groundedText: string): WhyCheck {
  const c = checkNumbers(sentence, numbersIn(groundedText));
  return { ok: c.ok, figures: numberTokens(sentence).length, unsupported: c.unsupported };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);

/**
 * Read the model's answer into items. `parts` are the text parts of the first candidate, in order
 * (pass an empty string for a part with no text so indices stay aligned with the API's).
 * `reference` is the moment ages are measured from: now for a live answer, the recording time for a
 * recorded one.
 *
 * An item is kept only when a grounding support overlaps its line (by byte range, or, when the
 * support carries no usable range, by its quoted text appearing in the line) and points at a
 * grounding chunk with an http(s) URI. The "grounded text" of an item is the text of those supports:
 * the stretches of the line that the API itself attributes to a source. The API returns no page
 * text, so this is the closest thing to a snippet it offers.
 */
export function parseGroundedNews(parts: string[], meta: NewsGroundingMetadata | null | undefined, country: NewsCountry, reference = new Date()): NewsParse {
  const chunks = (meta?.groundingChunks ?? []).map((c) => {
    const url = newsUrl(c?.web?.uri);
    return url ? { url, name: sourceName(url, typeof c?.web?.title === "string" && c.web.title.trim() ? c.web.title : typeof c?.web?.domain === "string" ? c.web.domain : undefined) } : null;
  });
  const supports = (meta?.groundingSupports ?? []).filter((s) => Array.isArray(s?.groundingChunkIndices) && s.groundingChunkIndices.length > 0);
  const searchQueries = (Array.isArray(meta?.webSearchQueries) ? meta!.webSearchQueries! : []).filter((q): q is string => typeof q === "string").map((q) => cleanText(q, 200)).filter(Boolean).slice(0, 12);

  const today = localDay(reference, country);
  const stats: NewsStats = { produced: 0, kept: 0, droppedNoSource: 0, droppedUndated: 0, droppedOld: 0, droppedMalformed: 0, droppedDuplicate: 0, categoryRejected: 0, whyReplaced: 0, figuresChecked: 0, figuresUnsupported: [] };
  const items: NewsItem[] = [];
  const seen = new Set<string>();

  parts.forEach((text, partIndex) => {
    let offset = 0; // byte offset of the current line within this part
    for (const line of (typeof text === "string" ? text : "").split("\n")) {
      const lineBytes = enc.encode(line);
      const start = offset, end = offset + lineBytes.length;
      offset = end + 1;
      const m = /^\s*(?:[-*\d.)\s]*)ITEM\s*\|(.*)$/i.exec(line);
      if (!m) continue;
      const cells = m[1].split("|").map((c) => c.trim());
      if (cells.length < 4) continue;
      if (stats.produced >= NEWS_MAX_ITEMS) continue; // lines past the asked limit are ignored
      stats.produced++;

      // Sources: from the API's grounding metadata only.
      const cited: number[] = [];
      const grounded: string[] = [];
      for (const s of supports) {
        const seg = s.segment ?? {};
        if ((seg.partIndex ?? 0) !== partIndex) continue;
        const from = typeof seg.startIndex === "number" ? seg.startIndex : 0;
        const hasRange = typeof seg.endIndex === "number" && seg.endIndex > from;
        const quote = typeof seg.text === "string" ? seg.text.trim() : "";
        if (hasRange) {
          if (!(from < end && seg.endIndex! > start)) continue;
          // Only the stretch that lies inside this line counts as this item's grounded text.
          grounded.push(dec.decode(lineBytes.slice(Math.max(0, from - start), Math.min(lineBytes.length, seg.endIndex! - start))));
        } else {
          if (quote.length < 20 || !line.includes(quote)) continue;
          grounded.push(quote);
        }
        for (const i of s.groundingChunkIndices!) if (Number.isInteger(i) && chunks[i] && !cited.includes(i)) cited.push(i);
      }
      if (cited.length === 0) {
        stats.droppedNoSource++;
        continue;
      }

      const [rawCategory, rawDate, ...rest] = cells;
      const rawWhy = rest.length > 1 ? rest[rest.length - 1] : "";
      const headline = cleanText(rest.slice(0, Math.max(1, rest.length - 1)).join(" "), NEWS_HEADLINE_MAX);
      const modelWhy = cleanText(rawWhy, NEWS_SUMMARY_MAX);
      if (headline.length < HEADLINE_MIN || modelWhy.length < SUMMARY_MIN) {
        stats.droppedMalformed++;
        continue;
      }
      const date = parseDay(rawDate);
      if (!date) {
        stats.droppedUndated++;
        continue;
      }
      const age = daysBefore(date, today);
      // A day of slack forward: the source's own time zone can be ahead of the area's.
      if (age > NEWS_MAX_AGE_DAYS || age < -1) {
        stats.droppedOld++;
        continue;
      }
      const [first, ...more] = cited.map((i) => chunks[i]!);
      const key = slug(headline);
      if (seen.has(key) || seen.has(first.url)) {
        stats.droppedDuplicate++;
        continue;
      }
      seen.add(key);
      seen.add(first.url);

      const groundedText = cleanText(grounded.join(" "), 4000);
      const mapped = mapCategory(rawCategory, country, `${headline} ${modelWhy} ${groundedText}`);
      if (validCategory(rawCategory) !== mapped.category) stats.categoryRejected++;

      const check = checkWhy(modelWhy, groundedText);
      stats.figuresChecked += check.figures;
      if (!check.ok) {
        stats.whyReplaced++;
        for (const n of check.unsupported) if (stats.figuresUnsupported.length < 24) stats.figuresUnsupported.push(n);
      }

      items.push({
        id: `${date}:${key || items.length + 1}`,
        headline, date,
        why: check.ok ? modelWhy : codeWhy(mapped.category, mapped.mapping),
        whySource: check.ok ? "model" : "code",
        category: mapped.category,
        categoryLabel: CATEGORY[mapped.category].label,
        sourceUrl: first.url,
        sourceName: first.name,
        ...(more.length ? { otherSources: more.slice(0, 3) } : {}),
        mapping: mapped.mapping,
        ...(mapped.noMatchReason ? { noMatchReason: mapped.noMatchReason } : {}),
      });
    }
  });
  items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  stats.kept = items.length;
  return { items, stats, searchQueries };
}

// ---- Reading stored or received items ----------------------------------------------------------------

/**
 * An item that came from a file or over the wire, checked again field by field. The mapping is not
 * trusted as stored: it is looked up again from the category, so a stored file cannot name a test
 * the table does not allow. Returns null when the item is not well formed.
 */
export function reviveItem(x: unknown, country: NewsCountry): NewsItem | null {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const r = x as Record<string, unknown>;
  const sourceUrl = newsUrl(r.sourceUrl);
  const date = parseDay(r.date);
  const headline = cleanText(r.headline, NEWS_HEADLINE_MAX);
  const why = cleanText(r.why, NEWS_SUMMARY_MAX);
  const category = validCategory(r.category);
  if (!sourceUrl || !date || !category || headline.length < HEADLINE_MIN || why.length < SUMMARY_MIN) return null;
  if (r.whySource !== "model" && r.whySource !== "code") return null;
  const stored = r.mapping as { type?: unknown; presetId?: unknown; kind?: unknown; scenario?: unknown } | null | undefined;
  const row = CATEGORY[category];
  // Every target the table allows for this category and country; the stored one must be among them.
  const allowed = [row.target[country], ...(row.refine ?? []).filter((f) => f.country === country).map((f) => f.target)].filter((t): t is Target => !!t);
  const target = stored && typeof stored === "object"
    ? allowed.find((t) => t.type === stored.type && (t.type === "change_kind" ? t.kind === stored.kind : t.type === "food_scenario" ? t.scenario === stored.scenario : t.presetId === stored.presetId))
    : undefined;
  const mapping = target ? resolve(target, category) : null;
  const others = (Array.isArray(r.otherSources) ? r.otherSources : [])
    .map((s: any) => {
      const url = newsUrl(s?.url);
      return url ? { url, name: cleanText(s?.name, NEWS_SOURCE_NAME_MAX) || sourceName(url) } : null;
    })
    .filter((s): s is NewsSource => !!s)
    .slice(0, 3);
  const noMatchReason = cleanText(r.noMatchReason, 200);
  return {
    id: cleanText(r.id, 80) || `${date}:${slug(headline)}`,
    headline, date, why, whySource: r.whySource, category, categoryLabel: row.label,
    sourceUrl, sourceName: cleanText(r.sourceName, NEWS_SOURCE_NAME_MAX) || sourceName(sourceUrl),
    ...(others.length ? { otherSources: others } : {}),
    mapping,
    ...(mapping ? {} : { noMatchReason: noMatchReason || NO_MATCH }),
  };
}

// ---- Failures, in the words shown to the person ------------------------------------------------------

export type NewsFailureReason = "quota" | "upstream" | "timeout" | "no-key" | "no-search" | "replay-miss" | "refused" | "error";

export interface NewsFailure {
  reason: NewsFailureReason;
  /** HTTP status of the search service's answer, when there was one. */
  httpStatus?: number;
  /** A short phrase that completes "today's fetch failed: …". */
  short: string;
  /** One full sentence. */
  message: string;
}

/** The failure for an HTTP status that is not a success. */
export function failureForStatus(status: number): NewsFailure {
  if (status === 429) return { reason: "quota", httpStatus: 429, short: "quota", message: "The search service refused the request because the quota is used up (HTTP 429)." };
  if (status >= 500) return { reason: "upstream", httpStatus: status, short: `search service error (HTTP ${status})`, message: `The search service had an error of its own (HTTP ${status}).` };
  if (status === 401 || status === 403) return { reason: "refused", httpStatus: status, short: `key not accepted (HTTP ${status})`, message: `The search service did not accept the server's key (HTTP ${status}).` };
  return { reason: "error", httpStatus: status, short: `HTTP ${status}`, message: `The search request failed with HTTP ${status}.` };
}

export const NEWS_FAILURES = {
  timeout: (seconds: number): NewsFailure => ({ reason: "timeout", short: "no answer in time", message: `The search gave no answer within ${seconds} seconds.` }),
  noKey: (): NewsFailure => ({ reason: "no-key", short: "no key on the server", message: "No language model key is configured on the server, so no search was run." }),
  noSearch: (): NewsFailure => ({ reason: "no-search", short: "the model did not search", message: "The model answered without running a search, so nothing it wrote was used." }),
  replayMiss: (): NewsFailure => ({ reason: "replay-miss", httpStatus: 503, short: "no recorded response", message: "The server is set to use recorded responses only and has none for this request. No search was run." }),
  error: (): NewsFailure => ({ reason: "error", short: "request failed", message: "The search request failed before an answer arrived." }),
} as const;

/** "Last fetched 27 Nov; today's fetch failed: quota". */
export const staleNotice = (servedDay: string, today: string, failure: Pick<NewsFailure, "short">): string =>
  `Last fetched ${shortDay(servedDay, today)}; today's fetch failed: ${failure.short}`;

/** What this scan is not. Returned by the route and shown by the panel. */
export const NEWS_LIMITS: readonly string[] = [
  "This is a press scan from one web search a day. It is not an official alert feed, and it does not replace notices from the weather service, the food agency or any other authority.",
  "An empty list does not mean nothing happened. A web search can miss items, items in other languages, and items published after the day's search.",
  "Each headline, date and sentence is a language model's reading of a source. Open the source before relying on any of them.",
  "Links are the ones the search service returned. They may stop working after some time.",
  "The tie between an item and a HELIOS test comes from a fixed table of categories. It says the test is of the same kind of event, not that it has the same size.",
  "Nothing is applied to the plan until a person presses the button, and the test that runs is the standard one in HELIOS, not one sized from the news item.",
];
