// Vendor screening: the rules. Pure: no network, no DOM, no file access.
//
// Principle: the language model reads and summarises sources; fixed rules compute the score; a
// person decides. No source, no points: a finding without a source URL contributes nothing to the
// score.
//
// What is here:
//   • VENDOR_RULES, the one table of weights. Every weight is an ASSUMED value chosen by the
//     authors of this file, not a calibrated or regulatory figure. The panel prints the table.
//   • directoryFindings: the directory record of a vendor (data/vendor_directory.json) as findings.
//   • parseGroundedFindings: the model's search summary as findings, keeping only statements that
//     the API's own grounding metadata ties to a returned source.
//   • scoreVendor: findings → score, band, confidence, the lines behind the score, conditions.
//
// This is press and directory screening. It is not a sanctions check, a legal check or a credit
// check, and nothing here says a vendor is on or off any official list.

import { vendorsForKinds, type Vendor, type VendorCity } from "@/lib/compass/act/vendors";
import type { AssetKind } from "@/lib/compass/act/decisionBrief";

export const VENDOR_RULES_VERSION = "vendor-check-1";

export type FindingCategory = "identity" | "track_record" | "adverse_news" | "certification" | "circularity" | "public_sector" | "data_gap";
export type FindingPolarity = "positive" | "negative" | "neutral";
export type AdverseSeverity = "serious" | "moderate" | "minor";
export type VendorBand = "proceed" | "proceed with conditions" | "refer to a person";
export type VendorConfidence = "high" | "medium" | "low";

export interface VendorSource {
  url: string;
  title?: string;
  /** YYYY, YYYY-MM or YYYY-MM-DD. */
  date?: string;
}

export interface VendorFinding {
  id: string;
  category: FindingCategory;
  polarity: FindingPolarity;
  statement: string;
  sourceUrl?: string;
  sourceTitle?: string;
  /** YYYY, YYYY-MM or YYYY-MM-DD. For search findings this is the date as the model read it from the source. */
  sourceDate?: string;
  origin: "directory" | "search";
  /** Sources beyond the first that the API tied to the same statement. */
  otherSources?: VendorSource[];
  /** Adverse findings only. The rules also read the statement (adverseSeverity) and use the more severe of the two. */
  severity?: AdverseSeverity;
  /** True for a directory claim the directory itself has not verified: the vendor's own claim. */
  ownClaim?: boolean;
  /** Directory findings name the rule row they are offered to. Search findings are routed by category and polarity. */
  rule?: VendorRuleId;
}

// ---- The rules table -------------------------------------------------------------------------------

export type VendorRuleId =
  | "base"
  | "directory_verified" | "directory_partial" | "directory_indicative"
  | "certification" | "takeback" | "second_life" | "recycled_content" | "public_sector"
  | "independent_confirmation"
  | "adverse_minor" | "adverse_moderate" | "adverse_serious"
  | "no_registration";

export interface VendorRule {
  id: VendorRuleId;
  label: string;
  /** Points for one finding under this rule. */
  points: number;
  /** The most (or, for deductions, the least) this rule can add in total. Absent: no cap. */
  cap?: number;
  /** Every weight in this table is an assumed value. */
  basis: "assumed";
  applies: string;
}

/** The fixed table. Change a weight here and nowhere else. All values are assumed. */
export const VENDOR_RULES: readonly VendorRule[] = [
  { id: "base", label: "Starting point", points: 40, basis: "assumed", applies: "Every vendor in the directory starts here, before any finding is read." },
  { id: "directory_verified", label: "Directory entry: verified", points: 15, basis: "assumed", applies: "The directory tags the entry as verified (sourced from company or government sites, filings or press)." },
  { id: "directory_partial", label: "Directory entry: partial", points: 8, basis: "assumed", applies: "The directory tags the entry as partial (the company is real; the specific capability claim is secondhand)." },
  { id: "directory_indicative", label: "Directory entry: indicative", points: 3, basis: "assumed", applies: "The directory tags the entry as indicative (the company is confirmed; the capability is inferred)." },
  { id: "certification", label: "Named certification or registration", points: 4, cap: 12, basis: "assumed", applies: "Each certification or registration the directory names for the vendor." },
  { id: "takeback", label: "Take-back programme", points: 6, basis: "assumed", applies: "The directory records an end-of-life take-back programme." },
  { id: "second_life", label: "Second-life reuse", points: 3, basis: "assumed", applies: "The directory records second-life reuse of the asset." },
  { id: "recycled_content", label: "Recycled content", points: 3, basis: "assumed", applies: "The directory records recycled content in the asset." },
  { id: "public_sector", label: "Public-sector work", points: 8, basis: "assumed", applies: "The directory records work for a public body." },
  { id: "independent_confirmation", label: "Confirmed by an independent source", points: 4, cap: 12, basis: "assumed", applies: "Each sourced positive search finding, counted once per source site." },
  { id: "adverse_minor", label: "Adverse report: minor", points: -5, basis: "assumed", applies: "Each sourced adverse report that is neither moderate nor serious." },
  { id: "adverse_moderate", label: "Adverse report: moderate", points: -12, basis: "assumed", applies: "Each sourced adverse report of a fine, penalty, injury, lawsuit, breach, recall or similar." },
  { id: "adverse_serious", label: "Adverse report: serious", points: -30, basis: "assumed", applies: "Each sourced adverse report of fraud, corruption, a sanction or debarment, a safety prohibition or insolvency. Always refers the vendor to a person, whatever the total." },
  { id: "no_registration", label: "No certification or registration on record", points: 0, basis: "assumed", applies: "The directory names none. An absence has no source, so it carries no points; it adds a condition instead." },
];

/** Claims the directory has not verified (tag partial or indicative) count at this share of the rule's points. Assumed. */
export const OWN_CLAIM_FACTOR = 0.5;

/** Score thresholds for the band. Assumed. */
export const VENDOR_BANDS = { proceedAt: 70, conditionsAt: 50 } as const;

/** Thresholds for confidence, which is worked out apart from the score. Assumed. */
export const VENDOR_CONFIDENCE = {
  recentMonths: 24,
  high: { independentSources: 3, recentSources: 2, maxOwnClaimShare: 0.25 },
  medium: { independentSources: 1, maxOwnClaimShare: 0.5 },
} as const;

export const BAND_RULES: readonly string[] = [
  `Any sourced serious adverse report: refer to a person, whatever the score.`,
  `Score below ${VENDOR_BANDS.conditionsAt}: refer to a person.`,
  `Score of ${VENDOR_BANDS.proceedAt} or more with no conditions: proceed.`,
  `Otherwise: proceed with conditions.`,
];

export const CONFIDENCE_RULES: readonly string[] = [
  `High: at least ${VENDOR_CONFIDENCE.high.independentSources} independent source sites, at least ${VENDOR_CONFIDENCE.high.recentSources} of the search findings dated within ${VENDOR_CONFIDENCE.recentMonths} months, and no more than ${VENDOR_CONFIDENCE.high.maxOwnClaimShare * 100}% of scored findings resting on the vendor's own unverified claims.`,
  `Medium: at least ${VENDOR_CONFIDENCE.medium.independentSources} independent source site and no more than ${VENDOR_CONFIDENCE.medium.maxOwnClaimShare * 100}% of scored findings resting on the vendor's own unverified claims.`,
  `Low: anything else, including every result that rests on the directory alone.`,
  `Confidence never changes the score, and the score never changes confidence.`,
];

/** What this screening is not. Returned by the route and shown by the panel. */
export const VENDOR_CHECK_LIMITS: readonly string[] = [
  "This is press and directory screening. It is not a sanctions check, a legal check or a credit check, and it does not cover any official sanctions or debarment list.",
  "Finding nothing adverse does not mean nothing adverse exists. A web search can miss reports, reports in other languages, and companies with similar names.",
  "Each search statement is a language model's summary of a source, and each date is the date as the model read it. Open the source before relying on either.",
  "Source links for search findings are the links the search service returned. They may stop working after some time.",
  "Every weight and threshold in the rules table is an assumed value, not a calibrated or regulatory one.",
  "Two reports of the same event from different sites are counted as two findings.",
  "The score and band are an aid. The decision is made and recorded by a person.",
];

const RULE = Object.fromEntries(VENDOR_RULES.map((r) => [r.id, r])) as Record<VendorRuleId, VendorRule>;
export const vendorRule = (id: VendorRuleId): VendorRule => RULE[id];

// ---- Sources ---------------------------------------------------------------------------------------

/** An absolute http(s) URL, or null. */
export function httpUrl(u: unknown): string | null {
  if (typeof u !== "string" || u.length > 2000) return null;
  try {
    const p = new URL(u.trim());
    return p.protocol === "https:" || p.protocol === "http:" ? p.toString() : null;
  } catch {
    return null;
  }
}

const DOMAIN_RE = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;
const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");

/**
 * The site a source belongs to. The search service returns redirect links on its own host with the
 * publisher's domain as the title, so for those the title is the site.
 */
export function sourceSite(s: { url: string; title?: string }): string {
  let host = "";
  try {
    host = bare(new URL(s.url).hostname);
  } catch {
    return "";
  }
  const title = (s.title ?? "").trim();
  if (/(^|\.)vertexaisearch\.cloud\.google\.com$/.test(host) && DOMAIN_RE.test(title)) return bare(title);
  return host;
}

const DATE_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
/** A YYYY, YYYY-MM or YYYY-MM-DD date that is a real date and not after `now`; otherwise undefined. */
export function cleanDate(d: unknown, now = new Date()): string | undefined {
  if (typeof d !== "string") return undefined;
  const m = DATE_RE.exec(d.trim());
  if (!m) return undefined;
  const y = +m[1], mo = m[2] ? +m[2] : 1, da = m[3] ? +m[3] : 1;
  if (y < 1990 || mo < 1 || mo > 12 || da < 1 || da > 31) return undefined;
  const t = Date.UTC(y, mo - 1, da);
  if (Number.isNaN(t) || t > now.getTime()) return undefined;
  return m[0];
}
/** The end of the period a date names, so "2025" is as recent as 31 Dec 2025. */
function dateEnd(d: string): number {
  const m = DATE_RE.exec(d)!;
  const y = +m[1];
  if (m[3]) return Date.UTC(y, +m[2] - 1, +m[3]);
  if (m[2]) return Date.UTC(y, +m[2], 0);
  return Date.UTC(y, 11, 31);
}

const sourcesOf = (f: VendorFinding): VendorSource[] => {
  const first = httpUrl(f.sourceUrl);
  if (!first) return [];
  const rest = (f.otherSources ?? []).filter((s) => httpUrl(s.url));
  return [{ url: first, title: f.sourceTitle, date: f.sourceDate }, ...rest];
};

// ---- Directory record → findings ---------------------------------------------------------------------

const NOT_FOUND = /^\s*(\[?\s*not found\s*\]?|none|n\/a|-)?\s*$/i;
/** The certifications field as separate named items. "[not found]" and blanks give none. */
export function namedCertifications(field: string): string[] {
  if (NOT_FOUND.test(field ?? "")) return [];
  return field.split(";").map((s) => s.trim()).filter((s) => s && !NOT_FOUND.test(s));
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** The vendor's website field as an https URL, or undefined when the directory has none. */
export function vendorWebsiteUrl(vendor: Pick<Vendor, "website">): string | undefined {
  const w = (vendor.website ?? "").trim();
  if (!w) return undefined;
  return httpUrl(/^https?:\/\//i.test(w) ? w : `https://${w}`) ?? undefined;
}

const DIRECTORY_TAG_RULE: Record<Vendor["verification"], VendorRuleId> = { verified: "directory_verified", partial: "directory_partial", indicative: "directory_indicative" };

/**
 * The directory record as findings. Each is sourced to the vendor's website field, which is the only
 * reference the directory keeps per vendor. When the directory tag is not "verified" the finding is
 * marked as the vendor's own claim and says so.
 */
export function directoryFindings(vendor: Vendor): VendorFinding[] {
  const url = vendorWebsiteUrl(vendor);
  const ownClaim = vendor.verification !== "verified";
  const sourceTitle = url ? `${vendor.website} (vendor's website, the reference the directory keeps)` : undefined;
  const tail = ownClaim ? " This is the vendor's own claim; the directory has not verified it." : "";
  const id = (part: string) => `dir:${slug(vendor.name)}:${part}`;
  const make = (part: string, category: FindingCategory, polarity: FindingPolarity, rule: VendorRuleId, statement: string, claim = ownClaim): VendorFinding => ({
    id: id(part), category, polarity, statement: claim ? statement + tail : statement, origin: "directory", rule,
    ...(url ? { sourceUrl: url, sourceTitle } : {}),
    ...(claim ? { ownClaim: true } : {}),
  });

  const out: VendorFinding[] = [];
  const tagWords: Record<Vendor["verification"], string> = {
    verified: "verified: sourced from company or government sites, filings or press",
    partial: "partial: the company is real, the specific capability claim is secondhand",
    indicative: "indicative: the company is confirmed, the capability is inferred from sector activity",
  };
  // The tag is the directory's own statement about its entry, not a claim by the vendor.
  out.push(make("identity", "identity", "positive", DIRECTORY_TAG_RULE[vendor.verification], `${vendor.name} is listed in the vendor directory for ${vendor.city}. The entry is tagged ${tagWords[vendor.verification]}.`, false));

  const certs = namedCertifications(vendor.certifications);
  certs.forEach((c, i) => out.push(make(`cert-${i + 1}`, "certification", "positive", "certification", `The directory names this certification or registration: ${c}.`)));
  if (certs.length === 0) {
    // An absence: no source, no points. It is listed so the gap is visible and becomes a condition.
    out.push({ id: id("no-registration"), category: "data_gap", polarity: "neutral", statement: "The directory names no certification or registration for this vendor.", origin: "directory", rule: "no_registration" });
  }
  if (vendor.takeback) out.push(make("takeback", "circularity", "positive", "takeback", "The directory records an end-of-life take-back programme."));
  if (vendor.secondLife) out.push(make("second-life", "circularity", "positive", "second_life", "The directory records second-life reuse."));
  if (vendor.recycledContent) out.push(make("recycled", "circularity", "positive", "recycled_content", "The directory records recycled content."));
  if (vendor.publicSector) out.push(make("public-sector", "public_sector", "positive", "public_sector", `The directory records public-sector work${vendor.scale ? `: ${vendor.scale}` : ""}.`));
  return out;
}

const ALL_KINDS: AssetKind[] = ["ev_charging", "solar", "cycling", "walkway", "greenery", "battery"];
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** The directory entry with this exact name in this city (case and spacing aside), or null. */
export function findDirectoryVendor(name: unknown, city: unknown): Vendor | null {
  if (typeof name !== "string" || typeof city !== "string" || !name.trim() || name.length > 120) return null;
  const c = (["Singapore", "Bangkok", "Hanoi"] as VendorCity[]).find((x) => norm(x) === norm(city));
  if (!c) return null;
  return vendorsForKinds(ALL_KINDS, { city: c }).find((v) => norm(v.name) === norm(name)) ?? null;
}

// ---- Model search summary → findings -----------------------------------------------------------------

const SERIOUS_RE = /\b(fraud\w*|corrupt\w*|brib\w*|embezzl\w*|money[- ]laundering|sanction(?:s|ed)?|debar\w*|blacklist\w*|insolven\w*|bankrupt\w*|liquidat\w*|wound up|winding[- ]up|judicial management|receivership|stop[- ]work order|prohibition (?:order|notice)|convict\w*|cartel|bid[- ]rigging)\b/i;
const MODERATE_RE = /\b(fine[sd]?|penalt\w*|fatal\w*|death|died|injur\w*|lawsuit|sued|suing|litigation|court|charged|prosecut\w*|breach\w*|recall\w*|violat\w*|accident|explosion|fire|default\w*|terminated|suspend\w*)\b/i;

/** How severe an adverse statement is, from its wording. Fixed keyword lists; the lists are assumed. */
export function adverseSeverity(statement: string): AdverseSeverity {
  if (SERIOUS_RE.test(statement)) return "serious";
  if (MODERATE_RE.test(statement)) return "moderate";
  return "minor";
}
const SEVERITY_RANK: Record<AdverseSeverity, number> = { minor: 0, moderate: 1, serious: 2 };
const moreSevere = (a: AdverseSeverity, b: AdverseSeverity | undefined): AdverseSeverity => (b && SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a);

const SEARCH_CATEGORIES: FindingCategory[] = ["identity", "track_record", "adverse_news", "certification", "circularity", "public_sector", "data_gap"];
export const MAX_SEARCH_FINDINGS = 12;
const MAX_STATEMENT_CHARS = 320;

/** The prompt for the grounded search. The model is told the line format the parser reads. */
export function vendorCheckPrompt(vendor: Pick<Vendor, "name" | "city" | "website" | "offers">, today = new Date()): string {
  return [
    `You are screening a company before a city government commits money to it. Use Google Search.`,
    `Company: ${vendor.name}. City: ${vendor.city}. Website: ${vendor.website || "unknown"}. Line of business: ${vendor.offers}.`,
    `Today is ${today.toISOString().slice(0, 10)}.`,
    ``,
    `Search for public reporting about this exact company from the last five years:`,
    `1. Adverse news: regulatory fines, safety incidents, stop-work or prohibition orders, litigation, insolvency or winding-up, fraud or corruption cases, and sanctions or debarment as reported in the press.`,
    `2. Evidence of track record: completed projects, public-sector contracts, certifications or registrations, and end-of-life take-back or recycling programmes.`,
    ``,
    `Report only what a source you found states about this company. Do not report on a different company with a similar name. Do not infer, estimate or add background. If you find nothing for a heading, write nothing for it.`,
    ``,
    `Answer with at most ${MAX_SEARCH_FINDINGS} lines and nothing else. One finding per line, in exactly this form:`,
    `FINDING | category | polarity | severity | date | one plain sentence stating what the source reports`,
    `category is one of: adverse_news, track_record, certification, circularity, public_sector, identity`,
    `polarity is one of: positive, negative, neutral`,
    `severity is one of: serious, moderate, minor, none (serious = fraud, corruption, sanction or debarment, safety prohibition, insolvency; use none unless the category is adverse_news)`,
    `date is the date of the source as YYYY-MM-DD, YYYY-MM or YYYY, or unknown`,
    `Do not put URLs, citation marks or markdown in the lines. If you find nothing at all, answer with the single line: NONE`,
  ].join("\n");
}

/** The parts of the API's groundingMetadata this file reads (generateContent, v1beta and Vertex). */
export interface GroundingMetadata {
  webSearchQueries?: string[];
  searchEntryPoint?: { renderedContent?: string };
  groundingChunks?: { web?: { uri?: string; title?: string; domain?: string } }[];
  groundingSupports?: { segment?: { partIndex?: number; startIndex?: number; endIndex?: number; text?: string }; groundingChunkIndices?: number[] }[];
}

export interface GroundedParse {
  findings: VendorFinding[];
  /** Statements the model wrote in the asked form. */
  produced: number;
  kept: number;
  /** Statements with no grounding source returned by the API. Not shown, not scored. */
  droppedNoSource: number;
  /** Search queries the service says it ran. */
  searchQueries: string[];
}

const enc = new TextEncoder();
const bytes = (s: string) => enc.encode(s).length;
const cleanStatement = (s: string) =>
  s
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\[[^\]]{0,40}\]\([^)]*\)/g, "")
    .replace(/\[\d+(?:,\s*\d+)*\]/g, "")
    .replace(/[*_`#]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_STATEMENT_CHARS);

/**
 * Read the model's answer into findings. `parts` are the text parts of the first candidate, in
 * order (pass an empty string for a part with no text so indices stay aligned with the API's).
 *
 * A statement is kept only when the API's grounding metadata ties it to a returned web source:
 * a grounding support whose byte range overlaps the statement's line (or, when the support carries
 * no usable range, whose quoted text appears in the line) and which points at a grounding chunk with
 * an http(s) URI. Source URLs and titles come from those chunks and from nowhere else; any URL the
 * model writes in its prose is removed and never used.
 */
export function parseGroundedFindings(parts: string[], meta: GroundingMetadata | null | undefined, vendor: Pick<Vendor, "name">, now = new Date()): GroundedParse {
  const chunks = (meta?.groundingChunks ?? []).map((c) => {
    const url = httpUrl(c?.web?.uri);
    const title = typeof c?.web?.title === "string" && c.web.title.trim() ? c.web.title.trim().slice(0, 160) : typeof c?.web?.domain === "string" ? c.web.domain.trim().slice(0, 160) : undefined;
    return url ? { url, title } : null;
  });
  const supports = (meta?.groundingSupports ?? []).filter((s) => Array.isArray(s?.groundingChunkIndices) && s.groundingChunkIndices.length > 0);
  const searchQueries = (meta?.webSearchQueries ?? []).filter((q): q is string => typeof q === "string").map((q) => q.slice(0, 200)).slice(0, 12);

  const findings: VendorFinding[] = [];
  let produced = 0, droppedNoSource = 0;
  parts.forEach((text, partIndex) => {
    let offset = 0; // byte offset of the current line within this part
    for (const line of (text ?? "").split("\n")) {
      const start = offset, end = offset + bytes(line);
      offset = end + 1;
      const m = /^\s*(?:[-*\d.)\s]*)FINDING\s*\|(.*)$/i.exec(line);
      if (!m) continue;
      const cells = m[1].split("|").map((c) => c.trim());
      if (cells.length < 5) continue;
      const [cat, pol, sev, date, ...rest] = cells;
      const statement = cleanStatement(rest.join(" | "));
      const category = SEARCH_CATEGORIES.find((c) => c === cat.toLowerCase());
      const polarity = (["positive", "negative", "neutral"] as FindingPolarity[]).find((p) => p === pol.toLowerCase());
      if (!category || !polarity || statement.length < 12) continue;
      if (produced >= MAX_SEARCH_FINDINGS) continue; // lines past the asked limit are ignored
      produced++;

      const cited: number[] = [];
      for (const s of supports) {
        const seg = s.segment ?? {};
        if ((seg.partIndex ?? 0) !== partIndex) continue;
        const hasRange = typeof seg.endIndex === "number" && seg.endIndex > (seg.startIndex ?? 0);
        const overlaps = hasRange ? (seg.startIndex ?? 0) < end && seg.endIndex! > start : false;
        const quoted = !hasRange && typeof seg.text === "string" && seg.text.trim().length >= 20 && line.includes(seg.text.trim());
        if (!overlaps && !quoted) continue;
        for (const i of s.groundingChunkIndices!) if (Number.isInteger(i) && chunks[i] && !cited.includes(i)) cited.push(i);
      }
      if (cited.length === 0) {
        droppedNoSource++;
        continue;
      }
      const sourceDate = cleanDate(date, now);
      const [first, ...more] = cited.map((i) => chunks[i]!);
      const adverse = category === "adverse_news" && polarity === "negative";
      const stated = (["serious", "moderate", "minor"] as AdverseSeverity[]).find((x) => x === sev.toLowerCase());
      findings.push({
        id: `search:${slug(vendor.name)}:${findings.length + 1}`,
        category, polarity, statement, origin: "search",
        sourceUrl: first.url,
        ...(first.title ? { sourceTitle: first.title } : {}),
        ...(sourceDate ? { sourceDate } : {}),
        ...(more.length ? { otherSources: more.slice(0, 4).map((c) => ({ url: c.url, ...(c.title ? { title: c.title } : {}) })) } : {}),
        ...(adverse ? { severity: moreSevere(adverseSeverity(statement), stated) } : {}),
      });
    }
  });
  return { findings, produced, kept: findings.length, droppedNoSource, searchQueries };
}

// ---- Scoring -----------------------------------------------------------------------------------------

export interface ScoreLine {
  ruleId: VendorRuleId;
  label: string;
  points: number;
  findingIds: string[];
  sources: VendorSource[];
  /** Why the points differ from the rule's, e.g. a cap or an unverified claim. */
  note?: string;
}

export interface ConfidenceBasis {
  /** Distinct sites behind scored search findings, the vendor's own site excluded. */
  independentSources: number;
  /** Scored search findings dated within VENDOR_CONFIDENCE.recentMonths. */
  recentSources: number;
  /** Share (0 to 1) of scored findings that are the vendor's own unverified claims. */
  ownClaimShare: number;
  reason: string;
}

export interface VendorScore {
  score: number;
  band: VendorBand;
  bandReason: string;
  confidence: VendorConfidence;
  confidenceBasis: ConfidenceBasis;
  lines: ScoreLine[];
  conditions: string[];
  /** Findings left out of the score because they have no source. */
  unscored: VendorFinding[];
  rulesVersion: string;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Which rule a finding is offered to, or null when no rule reads it. */
function ruleFor(f: VendorFinding): VendorRuleId | null {
  if (f.origin === "directory") return f.rule ?? null;
  if (f.category === "adverse_news" && f.polarity === "negative") return `adverse_${moreSevere(adverseSeverity(f.statement), f.severity)}` as VendorRuleId;
  if (f.polarity === "positive" && f.category !== "data_gap" && f.category !== "adverse_news") return "independent_confirmation";
  return null;
}

/**
 * Score a vendor from its findings. Deterministic: the same vendor, findings and `now` always give
 * the same result. `now` is used only for confidence (how recent the sources are).
 */
export function scoreVendor(vendor: Vendor, findings: VendorFinding[], opts: { now?: Date } = {}): VendorScore {
  const now = opts.now ?? new Date();
  const scored = findings.filter((f) => httpUrl(f.sourceUrl));
  // An absence (data gap) has no source by nature; it is handled as a condition, not as a dropped finding.
  const unscored = findings.filter((f) => !httpUrl(f.sourceUrl) && f.rule !== "no_registration");
  const ownSite = bare((() => { try { return new URL(vendorWebsiteUrl(vendor) ?? "").hostname; } catch { return ""; } })());

  const lines: ScoreLine[] = [{ ruleId: "base", label: RULE.base.label, points: RULE.base.points, findingIds: [], sources: [] }];
  const conditions: string[] = [];
  const used: Partial<Record<VendorRuleId, number>> = {};
  const confirmedSites = new Set<string>();
  let serious = 0;

  for (const f of scored) {
    const ruleId = ruleFor(f);
    if (!ruleId) continue;
    const rule = RULE[ruleId];
    const notes: string[] = [];
    let points = rule.points;
    if (f.ownClaim && points > 0) {
      points *= OWN_CLAIM_FACTOR;
      notes.push(`counted at ${OWN_CLAIM_FACTOR * 100}%: the vendor's own claim, not verified by the directory`);
    }
    if (ruleId === "independent_confirmation") {
      const site = sourceSite({ url: f.sourceUrl!, title: f.sourceTitle });
      if (site && site === ownSite) {
        points = 0;
        notes.push("the source is the vendor's own site, so it is not independent");
      } else if (confirmedSites.has(site)) {
        points = 0;
        notes.push("same source site as an earlier line");
      } else confirmedSites.add(site);
    }
    if (rule.cap != null && points > 0) {
      const room = Math.max(0, rule.cap - (used[ruleId] ?? 0));
      if (points > room) {
        points = room;
        notes.push(`cap of ${rule.cap} points for this rule reached`);
      }
    }
    used[ruleId] = (used[ruleId] ?? 0) + points;
    lines.push({ ruleId, label: rule.label, points: round1(points), findingIds: [f.id], sources: sourcesOf(f), ...(notes.length ? { note: notes.join("; ") } : {}) });

    if (ruleId === "adverse_serious") serious++;
    else if (ruleId === "adverse_moderate" || ruleId === "adverse_minor") conditions.push(`Ask the vendor for a written account of this report: "${short(f.statement)}"`);
  }

  const gap = findings.find((f) => f.rule === "no_registration");
  if (gap) {
    lines.push({ ruleId: "no_registration", label: RULE.no_registration.label, points: 0, findingIds: [gap.id], sources: [], note: "an absence has no source, so it carries no points" });
    conditions.push("Obtain the vendor's registration or licence for this type of work before award.");
  }
  if (vendor.verification !== "verified") conditions.push(`The directory entry is tagged ${vendor.verification}. Ask the vendor for documents that confirm the capability claims the directory could not verify.`);
  if (unscored.length) conditions.push(`${unscored.length} finding${unscored.length === 1 ? " has" : "s have"} no source and ${unscored.length === 1 ? "was" : "were"} not scored. Treat ${unscored.length === 1 ? "it" : "them"} as unconfirmed.`);
  if (serious) conditions.unshift(`${serious} serious adverse report${serious === 1 ? " was" : "s were"} found. A person must read the source${serious === 1 ? "" : "s"} and decide before any money is committed.`);

  const total = lines.reduce((s, l) => s + l.points, 0);
  const score = Math.max(0, Math.min(100, Math.round(total)));

  let band: VendorBand, bandReason: string;
  if (serious) [band, bandReason] = ["refer to a person", "A sourced serious adverse report always refers the vendor to a person, whatever the score."];
  else if (score < VENDOR_BANDS.conditionsAt) [band, bandReason] = ["refer to a person", `The score is below ${VENDOR_BANDS.conditionsAt}.`];
  else if (score >= VENDOR_BANDS.proceedAt && conditions.length === 0) [band, bandReason] = ["proceed", `The score is ${VENDOR_BANDS.proceedAt} or more and there are no conditions.`];
  else [band, bandReason] = ["proceed with conditions", score >= VENDOR_BANDS.proceedAt ? `The score is ${VENDOR_BANDS.proceedAt} or more, but there are conditions to meet first.` : `The score is between ${VENDOR_BANDS.conditionsAt} and ${VENDOR_BANDS.proceedAt - 1}.`];

  // ---- Confidence: worked out from the sources alone. It reads no points and changes none. ----
  const search = scored.filter((f) => f.origin === "search");
  const sites = new Set<string>();
  for (const f of search) for (const s of sourcesOf(f)) {
    const site = sourceSite(s);
    if (site && site !== ownSite) sites.add(site);
  }
  const cutoff = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - VENDOR_CONFIDENCE.recentMonths, now.getUTCDate());
  const recentSources = search.filter((f) => f.sourceDate && cleanDate(f.sourceDate, now) && dateEnd(f.sourceDate) >= cutoff).length;
  const ownClaimShare = scored.length ? scored.filter((f) => f.ownClaim).length / scored.length : 0;
  const H = VENDOR_CONFIDENCE.high, M = VENDOR_CONFIDENCE.medium;
  const confidence: VendorConfidence =
    sites.size >= H.independentSources && recentSources >= H.recentSources && ownClaimShare <= H.maxOwnClaimShare ? "high"
    : sites.size >= M.independentSources && ownClaimShare <= M.maxOwnClaimShare ? "medium"
    : "low";
  const pct = Math.round(ownClaimShare * 100);
  const reason =
    sites.size === 0
      ? "No independent source: the result rests on the directory record alone."
      : `${sites.size} independent source site${sites.size === 1 ? "" : "s"}; ${recentSources} search finding${recentSources === 1 ? "" : "s"} dated within ${VENDOR_CONFIDENCE.recentMonths} months; ${pct}% of scored findings rest on the vendor's own unverified claims.`;

  return {
    score, band, bandReason, confidence,
    confidenceBasis: { independentSources: sites.size, recentSources, ownClaimShare: Math.round(ownClaimShare * 100) / 100, reason },
    lines, conditions, unscored, rulesVersion: VENDOR_RULES_VERSION,
  };
}

// ---- The decision a person records, as a contract can carry it -----------------------------------------

export type VendorDecision = "proceed" | "proceed with conditions" | "do not proceed";
export const VENDOR_DECISIONS: readonly VendorDecision[] = ["proceed", "proceed with conditions", "do not proceed"];
const BANDS: readonly VendorBand[] = ["proceed", "proceed with conditions", "refer to a person"];
const CONFIDENCES: readonly VendorConfidence[] = ["high", "medium", "low"];

/** What a contract keeps of a screening: the result as shown and the decision the person recorded. */
export interface VendorCheckRecord {
  vendor: string;
  score: number;
  band: VendorBand;
  confidence: VendorConfidence;
  decision: VendorDecision;
  /** ISO time the person recorded the decision. */
  decidedAt: string;
  note: string;
}
export const VENDOR_NOTE_MAX = 280;

/**
 * Shape check only: the right fields with values of the right kind. It does not re-run the
 * screening, so a stored record says what the person's browser reported, not what the server found.
 * Returns the cleaned record, or null when the shape is wrong.
 */
export function parseVendorCheckRecord(x: unknown): VendorCheckRecord | null {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const r = x as Record<string, unknown>;
  const vendor = typeof r.vendor === "string" ? r.vendor.trim() : "";
  if (!vendor || vendor.length > 120) return null;
  if (typeof r.score !== "number" || !Number.isInteger(r.score) || r.score < 0 || r.score > 100) return null;
  const band = BANDS.find((b) => b === r.band);
  const confidence = CONFIDENCES.find((c) => c === r.confidence);
  const decision = VENDOR_DECISIONS.find((d) => d === r.decision);
  if (!band || !confidence || !decision) return null;
  if (typeof r.decidedAt !== "string" || r.decidedAt.length > 40 || Number.isNaN(new Date(r.decidedAt).getTime())) return null;
  if (r.note != null && typeof r.note !== "string") return null;
  const note = typeof r.note === "string" ? r.note.replace(/\s+/g, " ").trim() : "";
  if (note.length > VENDOR_NOTE_MAX) return null;
  return { vendor, score: r.score, band, confidence, decision, decidedAt: new Date(r.decidedAt).toISOString(), note };
}
