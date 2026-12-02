// Application agent: a practice copy of an urban farm rooftop tender form, and the answers a
// simulated rooftop farm can give to it. Pure: no I/O, no model calls, the same input always gives
// the same output.
//
// What is and is not known about the real tenders:
//   - The Singapore Food Agency and HDB tendered carpark rooftop sites for urban farming in 2020
//     and 2021 through GeBIZ. The tender documents themselves were not read for this file.
//   - A field marked "tender" is one the public announcements name (see TENDER_SOURCES). The
//     announcements do not list the exact questions, so the wording of every field is ours.
//   - A field marked "typical" is one we added because farm proposals commonly carry it.
//
// Every number an answer carries comes from a FarmResult through FARM_FIGURES. The rent bid and
// the other fields flagged `personOnly` are never answered here.

import { CROP_MIXES, FARM_SYSTEMS, FARM_SYSTEM_IDS, fmt, type FarmResult } from "@/lib/food/farm";
import { checkNumbers, numbersIn } from "@/lib/next/numbers";

// ---- Sources ----------------------------------------------------------------------------------

export interface TenderSource {
  id: string;
  title: string;
  publisher: string;
  published: string;
  url: string;
  /** ISO date the page was opened and read. */
  accessed: string;
  /** What the page was read to say. */
  verified: string[];
}

export const SOURCES_ACCESSED = "2026-11-26";

export const TENDER_SOURCES: TenderSource[] = [
  {
    id: "award-2021",
    title: "Award of tender for the rental of 7 HDB MSCP rooftop sites for urban farming (media release)",
    publisher: "Singapore Food Agency and Housing & Development Board",
    published: "2021-09-24",
    url: "https://sfa.gov.sg/docs/default-source/newsroom/2021/joint-sfa-hdb-media-release-award-of-tender-for-the-rental-of-7-hdb-mscp-rooftop-sites-for-urban-farming3ba2dad2500d4c8482acba2c11cbef3f.pdf",
    accessed: SOURCES_ACCESSED,
    verified: [
      "The sites were tendered using the Price-Quality method: bid price and quality attributes were both part of the evaluation.",
      "The quality attributes named are production output, design and site layout, and business/marketing plan.",
      "The tendered amount is an annual rent in Singapore dollars.",
      "Sites were offered as single sites or cluster sites, each listed by location, address and approximate area in square metres.",
    ],
  },
  {
    id: "launch-2021-report",
    title: "7 HDB carpark rooftop sites open for urban farming tender (news report of the launch)",
    publisher: "Mothership",
    published: "2021-02-23",
    url: "https://mothership.sg/2021/02/7-rooftop-urban-farm-tender",
    accessed: SOURCES_ACCESSED,
    verified: [
      "Tenderers had to submit their proposals through GeBIZ, the government procurement portal.",
      "The sites were for farming vegetables and other food crops, and for packing and storing produce.",
      "Proposals were to be assessed on bid price, production output, design and site layout, and business and marketing plans.",
      "One single site and three cluster sites were offered; the tender closed on 23 March 2021.",
    ],
  },
  {
    id: "launch-2020-report",
    title: "Rooftop farming to be allowed at nine HDB car parks (news report of the first tender)",
    publisher: "Yahoo Finance Singapore",
    published: "2020-05-13",
    url: "https://sg.finance.yahoo.com/news/rooftop-farming-allowed-nine-hdb-034927167.html",
    accessed: SOURCES_ACCESSED,
    verified: [
      "The first tender in 2020 used the same criteria: bid price, production output, design and site layout, and business/marketing plan.",
      "The sites were for farming vegetables and other food crops, and for packing and storing produce.",
    ],
  },
  {
    id: "reply-2025",
    title: "Written reply to Parliamentary Question on rooftop urban farms",
    publisher: "Ministry of Sustainability and the Environment",
    published: "2025-11-05",
    url: "https://www.mse.gov.sg/latest-news/written-reply-to-parliamentary-question-on-rooftop-urban-farms-nov-2025/",
    accessed: SOURCES_ACCESSED,
    verified: [
      "16 carpark rooftop sites were tendered in 2020 and 2021 to pilot commercial urban farming; 7 of the farms remain.",
      "There are no plans to launch new tenders for commercial farming at carpark rooftop sites.",
    ],
  },
];

/** Pages that could not be opened on the access date. Listed so nobody assumes they were read. */
export const SOURCES_NOT_READ: { title: string; url: string; why: string }[] = [
  {
    title: "SFA launches tender for the rental of 7 HDB MSCP rooftop sites for urban farming (press release)",
    url: "https://sfa.gov.sg/newsroom/press-releases/sfa-launches-tender-for-the-rental-of-7-hdb-mscp-rooftop-sites-for-urban-farming",
    why: "The page returned 'not found' on the access date.",
  },
  {
    title: "The tender documents issued on GeBIZ for the 2020 and 2021 tenders",
    url: "https://www.gebiz.gov.sg/",
    why: "The tenders are closed and their documents were not available to read.",
  },
];

export const TENDER_STATUS_NOTE =
  "The 2020 and 2021 carpark rooftop tenders are closed. A November 2025 written reply in Parliament says there are no plans for new ones. This form is for practice with the kind of answers such a tender asked for.";

// ---- Fields -----------------------------------------------------------------------------------

export type FieldType = "text" | "number" | "select" | "textarea" | "checkbox";
export type FieldSource = "tender" | "typical";
export type PersonAction = "fill" | "attach" | "confirm";

export interface TenderField {
  id: string;
  label: string;
  section: string;
  type: FieldType;
  unit?: string;
  options?: string[];
  source: FieldSource;
  /** For "tender" fields: the TENDER_SOURCES entries that name this item. */
  sourceIds?: string[];
  help: string;
  /** Only a person may answer this field. The agent never fills it and the form refuses a fill. */
  personOnly?: boolean;
  /** What the person does with it when it is left to them. Default "fill". */
  action?: PersonAction;
}

export const SOURCE_LABEL: Record<FieldSource, string> = {
  tender: "named in the tender announcements",
  typical: "typical for a farm proposal (not from the tender documents)",
};

export const RENT_BID_FIELD = "rent_bid";
export const PROPOSAL_FIELD = "concept_proposal";

const SYSTEM_OPTIONS = FARM_SYSTEM_IDS.map((id) => FARM_SYSTEMS[id].label);

export const TENDER_FIELDS: TenderField[] = [
  { id: "site_name", label: "Site", section: "Site", type: "text", source: "tender", sourceIds: ["award-2021"], help: "The roof you are tendering for. The award notice lists each site by location." },
  { id: "site_address", label: "Site address", section: "Site", type: "text", source: "tender", sourceIds: ["award-2021"], help: "The award notice lists each site by block and street." },
  { id: "site_area_m2", label: "Site area", section: "Site", type: "number", unit: "m²", source: "tender", sourceIds: ["award-2021"], help: "The award notice lists each site with its approximate area." },
  { id: "site_type", label: "Type of site", section: "Site", type: "select", options: ["Single site", "Cluster site"], source: "tender", sourceIds: ["award-2021", "launch-2021-report"], help: "Sites were offered singly or as clusters awarded together.", personOnly: true },

  { id: "company_name", label: "Company name", section: "Tenderer", type: "text", source: "typical", help: "The company or person making the proposal." },
  { id: "company_registration", label: "Company registration number", section: "Tenderer", type: "text", source: "typical", help: "Your business registration number.", personOnly: true },
  { id: "contact_person", label: "Contact person", section: "Tenderer", type: "text", source: "typical", help: "Who the agency should write to." },
  { id: "gebiz_ready", label: "We are registered to submit through GeBIZ", section: "Tenderer", type: "checkbox", source: "tender", sourceIds: ["launch-2021-report"], help: "Proposals had to be submitted through GeBIZ, the government procurement portal.", personOnly: true, action: "confirm" },

  { id: RENT_BID_FIELD, label: "Bid price (annual rent)", section: "Bid price", type: "number", unit: "S$ per year", source: "tender", sourceIds: ["award-2021"], help: "Bid price was one part of the evaluation. The tendered amount was an annual rent.", personOnly: true },

  { id: "crops", label: "Crops to be grown", section: "Production output", type: "text", source: "tender", sourceIds: ["launch-2021-report", "launch-2020-report"], help: "The sites were for farming vegetables and other food crops." },
  { id: "harvest_typical_kg", label: "Expected yearly harvest", section: "Production output", type: "number", unit: "kg per year", source: "tender", sourceIds: ["award-2021"], help: "Production output was a quality attribute in the evaluation. Enter an estimate you can defend." },
  { id: "harvest_low_kg", label: "Expected yearly harvest, low estimate", section: "Production output", type: "number", unit: "kg per year", source: "typical", help: "A poor year." },
  { id: "harvest_high_kg", label: "Expected yearly harvest, high estimate", section: "Production output", type: "number", unit: "kg per year", source: "typical", help: "A good year." },

  { id: "design_summary", label: "Design and site layout summary", section: "Design and site layout", type: "textarea", source: "tender", sourceIds: ["award-2021"], help: "Design and site layout was a quality attribute in the evaluation." },
  { id: "farming_system", label: "Growing system", section: "Design and site layout", type: "select", options: SYSTEM_OPTIONS, source: "typical", help: "How the crops are grown." },
  { id: "growing_area_m2", label: "Growing area", section: "Design and site layout", type: "number", unit: "m²", source: "typical", help: "Beds or racks plus the paths between them." },
  { id: "layout_drawing", label: "Site layout drawing attached", section: "Design and site layout", type: "checkbox", source: "typical", help: "A drawing of where the growing system, paths, tanks and stores go.", personOnly: true, action: "attach" },
  { id: "water_m3_year", label: "Estimated water use", section: "Design and site layout", type: "number", unit: "m³ per year", source: "typical", help: "Mains water for irrigation or nutrient solution." },
  { id: "electricity_kwh_year", label: "Estimated electricity use", section: "Design and site layout", type: "number", unit: "kWh per year", source: "typical", help: "Pumps, fans, cooling and lights." },
  { id: "roof_load_kg_m2", label: "Estimated load on the roof when wet", section: "Design and site layout", type: "number", unit: "kg per m²", source: "typical", help: "Weight of the growing system full of water, averaged over the growing area." },
  { id: "roof_load_total_t", label: "Estimated total weight when wet", section: "Design and site layout", type: "number", unit: "tonnes", source: "typical", help: "The load per m² times the growing area." },
  { id: "engineer_letter", label: "Structural engineer's confirmation of the roof load attached", section: "Design and site layout", type: "checkbox", source: "typical", help: "A model cannot confirm what a roof can carry. An engineer must.", personOnly: true, action: "attach" },

  { id: "business_plan", label: "Business and marketing plan", section: "Business and marketing plan", type: "textarea", source: "tender", sourceIds: ["award-2021"], help: "Business/marketing plan was a quality attribute in the evaluation.", personOnly: true },
  { id: "setup_cost_usd", label: "Estimated set-up cost", section: "Business and marketing plan", type: "number", unit: "US$", source: "typical", help: "Building the farm. Rent is not included." },
  { id: "running_cost_usd_year", label: "Estimated running cost", section: "Business and marketing plan", type: "number", unit: "US$ per year", source: "typical", help: "Supplies, labour, electricity and water. Rent is not included." },
  { id: "jobs_fte", label: "Estimated jobs", section: "Business and marketing plan", type: "number", unit: "full-time jobs", source: "typical", help: "Work the farm needs, in full-time jobs." },
  { id: "track_record", label: "Farming track record", section: "Business and marketing plan", type: "textarea", source: "typical", help: "Farms you have run and what they produced.", personOnly: true },
  { id: "financial_statements", label: "Financial statements attached", section: "Business and marketing plan", type: "checkbox", source: "typical", help: "Recent accounts showing you can fund the farm.", personOnly: true, action: "attach" },
  { id: PROPOSAL_FIELD, label: "Concept proposal", section: "Business and marketing plan", type: "textarea", source: "typical", help: "A short description of the farm in plain words." },

  { id: "declaration", label: "I have checked every answer and I am authorised to submit this proposal", section: "Declaration", type: "checkbox", source: "typical", help: "Only the person submitting can confirm this.", personOnly: true, action: "confirm" },
];

export const TENDER_SECTIONS: string[] = TENDER_FIELDS.reduce<string[]>((out, f) => (out.includes(f.section) ? out : [...out, f.section]), []);

export const fieldById = (id: string): TenderField | undefined => TENDER_FIELDS.find((f) => f.id === id);

// ---- Farm figures -----------------------------------------------------------------------------

/** Every FarmResult figure an answer may carry. The check script reads the same table. */
export const FARM_FIGURES = {
  roofAreaM2: (f: FarmResult) => f.roofAreaM2,
  growingAreaM2: (f: FarmResult) => f.growingAreaM2,
  kgPerYearTypical: (f: FarmResult) => f.kgPerYear.typical,
  kgPerYearLow: (f: FarmResult) => f.kgPerYear.low,
  kgPerYearHigh: (f: FarmResult) => f.kgPerYear.high,
  waterM3PerYear: (f: FarmResult) => f.waterM3PerYear,
  electricityKWhPerYear: (f: FarmResult) => f.electricityKWhPerYear,
  wetWeightKgM2: (f: FarmResult) => f.structure.wetWeightKgM2,
  totalWetTonnes: (f: FarmResult) => f.structure.totalWetTonnes,
  farmCapexUsd: (f: FarmResult) => f.cost.farmCapexUsd,
  opexTotalUsd: (f: FarmResult) => f.cost.opex.totalUsd,
  jobsFte: (f: FarmResult) => f.jobsFte,
} satisfies Record<string, (f: FarmResult) => number>;

export type FigureKey = keyof typeof FARM_FIGURES;

/** Which figure each numeric field carries, and to how many decimal places. */
export const FIELD_FIGURE: Record<string, { key: FigureKey; digits: number; what: string }> = {
  site_area_m2: { key: "roofAreaM2", digits: 0, what: "roof area" },
  growing_area_m2: { key: "growingAreaM2", digits: 0, what: "growing area" },
  harvest_typical_kg: { key: "kgPerYearTypical", digits: 0, what: "yearly harvest at the typical yield" },
  harvest_low_kg: { key: "kgPerYearLow", digits: 0, what: "yearly harvest at the low yield" },
  harvest_high_kg: { key: "kgPerYearHigh", digits: 0, what: "yearly harvest at the high yield" },
  water_m3_year: { key: "waterM3PerYear", digits: 0, what: "water use" },
  electricity_kwh_year: { key: "electricityKWhPerYear", digits: 0, what: "electricity use" },
  roof_load_kg_m2: { key: "wetWeightKgM2", digits: 0, what: "weight when wet per m²" },
  roof_load_total_t: { key: "totalWetTonnes", digits: 1, what: "total weight when wet" },
  setup_cost_usd: { key: "farmCapexUsd", digits: 0, what: "farm build cost" },
  running_cost_usd_year: { key: "opexTotalUsd", digits: 0, what: "yearly running cost" },
  jobs_fte: { key: "jobsFte", digits: 1, what: "work in full-time jobs" },
};

/** The plain string typed into a number field: no thousands separators, fixed decimals. */
export const figureString = (x: number, digits: number): string => (Number.isFinite(x) ? x : 0).toFixed(digits);

// ---- Answers ----------------------------------------------------------------------------------

export type AnswerOrigin = "farm model" | "plan" | "applicant";

export interface ModelAnswer {
  fieldId: string;
  value: string;
  from: "model";
  /** Where the value comes from, in plain words. */
  basis: string;
  origin: AnswerOrigin;
  /** For numeric answers: the farm figure the value is. */
  figure?: { key: FigureKey; digits: number };
  note: string;
}

export interface PersonAnswer {
  fieldId: string;
  value: null;
  from: "person";
  why: string;
}

export type Answer = ModelAnswer | PersonAnswer;

export interface TenderSite {
  name: string;
  address?: string;
  roofAreaM2: number;
}

export interface TenderApplicant {
  company?: string;
  contact?: string;
}

const ESTIMATE_NOTE = "An estimate from a screening model with assumed yields and costs. Replace it with your own figure if you have one.";

const PERSON_WHY: Record<string, string> = {
  site_type: "Whether you bid for one site or a cluster is your decision.",
  company_registration: "Your registration number is yours to give.",
  gebiz_ready: "Only you know whether your company is registered on the portal.",
  [RENT_BID_FIELD]: "The rent you offer is your commercial decision. The agent never suggests a figure.",
  layout_drawing: "The model has areas, not a drawing. A person must draw and attach the layout.",
  engineer_letter: "The model only compares an assumed weight with an assumed allowance. A structural engineer must confirm the roof.",
  business_plan: "Who buys the harvest, at what price and through which channels is your plan to write.",
  track_record: "Your past farms and results are yours to describe.",
  financial_statements: "Your accounts are yours to attach.",
  declaration: "Only the person submitting can confirm the answers.",
};

const clean = (s: unknown): string => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");

function cropsText(farm: FarmResult): string {
  const mix = CROP_MIXES[farm.input.cropMix], system = FARM_SYSTEMS[farm.input.system];
  return `${mix.label}, for example ${system.typicalCrops.slice(0, 3).join(", ")}`;
}

const pctOfRoof = (farm: FarmResult): number => (farm.roofAreaM2 > 0 ? (farm.growingAreaM2 / farm.roofAreaM2) * 100 : 0);

/** The design summary, written by code. Areas only: it says plainly that no drawing is included. */
export function designSummary(farm: FarmResult): string {
  const system = FARM_SYSTEMS[farm.input.system];
  const solar = farm.solar.areaM2 > 0 ? ` About ${fmt(farm.solar.areaM2)} m² is set aside for solar panels.` : "";
  return `${system.label} on about ${fmt(farm.growingAreaM2)} m² of growing area, ${fmt(pctOfRoof(farm))}% of the ${fmt(farm.roofAreaM2)} m² site. The rest is left for access, setbacks and equipment.${solar} ${system.plain} These areas are estimates and no layout drawing is included.`;
}

/**
 * The concept proposal paragraph, written by code from the farm's figures. It names the system and
 * crops, the harvest as an estimate with its range, water and power use, the roof load with the
 * statement that an engineer must confirm it, and the jobs.
 */
export function conceptProposal(farm: FarmResult): string {
  if (farm.growingAreaM2 <= 0) return "This roof has no growing area with the current settings, so there is no farm to describe.";
  const system = FARM_SYSTEMS[farm.input.system];
  const s = farm.structure;
  const jobs = fmt(farm.jobsFte, 1);
  const allowance = s.allowanceAssumed ? `an assumed typical allowance of ${fmt(s.allowanceKgM2)} kg per m²` : `the allowance entered for this roof, ${fmt(s.allowanceKgM2)} kg per m²`;
  const heavy = s.status === "too heavy" ? " On these figures the system is too heavy for that allowance." : "";
  return [
    `We propose a ${system.label.toLowerCase()} farm on about ${fmt(farm.growingAreaM2)} m² of growing area, ${fmt(pctOfRoof(farm))}% of the ${fmt(farm.roofAreaM2)} m² roof.`,
    `Crops: ${cropsText(farm).toLowerCase()}.`,
    `Expected harvest: about ${fmt(farm.kgPerYear.typical)} kg a year. This is an estimate, with a range of ${fmt(farm.kgPerYear.low)} to ${fmt(farm.kgPerYear.high)} kg a year.`,
    `The farm would use about ${fmt(farm.waterM3PerYear)} m³ of water and ${fmt(farm.electricityKWhPerYear)} kWh of electricity a year.`,
    `Roof load: about ${fmt(s.wetWeightKgM2)} kg per m² when wet, ${fmt(s.ratio * 100)}% of ${allowance}.${heavy} A structural engineer must confirm that the roof can carry this load before anything is placed on it.`,
    `Running the farm is about ${jobs} full-time job${jobs === "1.0" ? "" : "s"} of work.`,
    "All figures are estimates from a screening model and will be replaced with supplier and site data.",
  ].join(" ");
}

/**
 * The numbers a proposal may contain: the farm's figures, each also at the precision the form shows
 * it (a small figure such as 0.26 jobs is shown as 0.3, which the number check would not otherwise
 * accept as a rounding).
 */
export function farmFacts(farm: FarmResult): number[] {
  const raw = [
    ...Object.values(FARM_FIGURES).map((f) => f(farm)),
    farm.usableAreaM2,
    farm.solar.areaM2,
    pctOfRoof(farm),
    farm.structure.allowanceKgM2,
    farm.structure.ratio * 100,
  ].filter((n) => Number.isFinite(n));
  const shown = raw.flatMap((n) => [Number(n.toFixed(0)), Number(n.toFixed(1))]);
  return [...raw, ...shown];
}

export const checkProposal = (text: string, farm: FarmResult) => checkNumbers(text, farmFacts(farm));

/** The instruction for an optional wording pass. The paragraph's numbers must come back unchanged. */
export function proposalPrompt(codeText: string): string {
  return [
    "Tidy the wording of this paragraph for a farm concept proposal. Use plain English and short sentences.",
    "Keep every number and unit exactly as written. Do not add numbers, names, claims or promises. Do not remove any fact.",
    "Keep the word \"estimate\". Keep the sentence saying a structural engineer must confirm the roof load.",
    "Do not use dashes as punctuation. Return the paragraph only, with no heading and no quotation marks.",
    "",
    codeText,
  ].join("\n");
}

/** Whether a reworded proposal may replace the code paragraph. Returns the reason when it may not. */
export function acceptProposal(text: string, codeText: string, farm: FarmResult): { ok: true } | { ok: false; why: string } {
  const t = text.trim();
  if (!t) return { ok: false, why: "it returned an empty answer" };
  if (t.length > codeText.length * 1.5 + 200) return { ok: false, why: "its text was much longer than the original" };
  if (/[\u2013\u2014]/.test(t)) return { ok: false, why: "its text used dashes" };
  if (!/estimate/i.test(t)) return { ok: false, why: "its text dropped the word estimate" };
  if (!/engineer[^.]*\bmust\b|\bmust\b[^.]*engineer/i.test(t)) return { ok: false, why: "its text dropped the statement that an engineer must confirm the roof load" };
  const check = checkProposal(t, farm);
  if (!check.ok) return { ok: false, why: `its text used numbers that are not in the farm's figures (${check.unsupported.slice(0, 4).join(", ")})` };
  const kept = checkNumbers(codeText, numbersIn(t));
  if (!kept.ok) return { ok: false, why: "its text left out some of the figures" };
  return { ok: true };
}

/**
 * The answer to every field, in form order. A field is answered from the farm model, from the plan
 * (the site) or from the applicant details given, or it is left to the person with the reason.
 * `options.proposal` replaces the code-written concept proposal with an already accepted rewording.
 */
export function answersFromFarm(farm: FarmResult, site: TenderSite, applicant: TenderApplicant = {}, options: { proposal?: string } = {}): Answer[] {
  const hasFarm = farm.growingAreaM2 > 0;
  const system = FARM_SYSTEMS[farm.input.system];
  const person = (fieldId: string, why: string): PersonAnswer => ({ fieldId, value: null, from: "person", why });
  const model = (fieldId: string, value: string, origin: AnswerOrigin, basis: string, note: string, figure?: ModelAnswer["figure"]): ModelAnswer => ({ fieldId, value, from: "model", basis, origin, note, ...(figure ? { figure } : {}) });
  const noFarm = "The farm has no growing area with these settings, so there is nothing to enter.";

  return TENDER_FIELDS.map((field): Answer => {
    const id = field.id;
    if (field.personOnly) return person(id, PERSON_WHY[id] ?? "Only a person can answer this.");

    const fig = FIELD_FIGURE[id];
    if (fig) {
      if (id !== "site_area_m2" && !hasFarm) return person(id, noFarm);
      if (id === "site_area_m2" && !(farm.roofAreaM2 > 0)) return person(id, "The roof has no measured area. Enter the site area.");
      const value = figureString(FARM_FIGURES[fig.key](farm), fig.digits);
      return model(id, value, "farm model", `Farm model: ${fig.what}`, id === "site_area_m2" ? "The area of the roof in the plan. Check it against the site's stated area." : ESTIMATE_NOTE, { key: fig.key, digits: fig.digits });
    }

    switch (id) {
      case "site_name": {
        const name = clean(site.name);
        return name ? model(id, name, "plan", "The site selected in the plan", "Use the site's name as the agency lists it.") : person(id, "No site name was given.");
      }
      case "site_address": {
        const address = clean(site.address);
        return address ? model(id, address, "applicant", "The address you entered", "Check it against the agency's site list.") : person(id, "No address was given. Enter the block and street.");
      }
      case "company_name": {
        const company = clean(applicant.company);
        return company ? model(id, company, "applicant", "The company name you entered", "Typed exactly as you entered it.") : person(id, "No company name was given.");
      }
      case "contact_person": {
        const contact = clean(applicant.contact);
        return contact ? model(id, contact, "applicant", "The contact you entered", "Typed exactly as you entered it.") : person(id, "No contact was given.");
      }
      case "crops":
        return hasFarm ? model(id, cropsText(farm), "farm model", "Farm model: crop mix and the system's usual crops", "Examples only. List the crops you will really grow.") : person(id, noFarm);
      case "farming_system":
        return hasFarm ? model(id, system.label, "farm model", "Farm model: growing system", "The system the estimate was run with.") : person(id, noFarm);
      case "design_summary":
        return hasFarm ? model(id, designSummary(farm), "farm model", "Written by code from the farm model's areas", "A summary of areas only. A person must attach the layout drawing.") : person(id, noFarm);
      case PROPOSAL_FIELD:
        return hasFarm
          ? model(id, options.proposal ?? conceptProposal(farm), "farm model", options.proposal ? "Written by code from the farm model, wording tidied and number-checked" : "Written by code from the farm model", "Every figure in it is an estimate. Rewrite it in your own words.")
          : person(id, noFarm);
      default:
        return person(id, "Only a person can answer this.");
    }
  });
}

// ---- Checklist --------------------------------------------------------------------------------

export interface ChecklistItem {
  /** Null for the items that are not tied to one field. */
  fieldId: string | null;
  label: string;
  action: PersonAction | "check";
  why: string;
}

const itemLabel = (field: TenderField): string => {
  if (field.action === "attach") return `Attach: ${field.label.replace(/ attached$/, "")}`;
  if (field.action === "confirm") return `Confirm: ${field.label}`;
  return `Enter: ${field.label}`;
};

/** What a person must still supply, attach, confirm or check before the form could be sent. */
export function checklist(answers: Answer[]): ChecklistItem[] {
  const out: ChecklistItem[] = [];
  for (const a of answers) {
    if (a.from !== "person") continue;
    const field = fieldById(a.fieldId);
    if (!field) continue;
    out.push({ fieldId: field.id, label: itemLabel(field), action: field.action ?? "fill", why: a.why });
  }
  const typed = answers.filter((a) => a.from === "model").length;
  if (typed > 0) out.push({ fieldId: null, label: `Check the ${typed} answers that were typed for you`, action: "check", why: "They are estimates from a screening model or details copied from the plan. Correct any that differ from your own figures." });
  out.push({ fieldId: null, label: "Read the real tender documents", action: "check", why: "This is a practice copy. A real tender sets its own questions, forms and deadlines." });
  return out;
}
