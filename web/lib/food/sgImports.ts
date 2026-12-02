// HELIOS Food — Singapore: what happens to five everyday foods when an import source is cut, and
// how far local farms are from the official targets. Pure functions: no network, no React.
//
// Basis labels (same three as the rest of the food layer)
//   measured  a figure read from a published page or report. Each one carries the URL it was read
//             from and the date it was read (17 Nov 2026).
//   modelled  computed here from measured and assumed figures.
//   assumed   our own placeholder, stated with its value, because nothing is published.
//
// What is and is not published (checked 17 Nov 2026)
//   · Total supply and local production in tonnes: Singapore Food Statistics 2025 (SFA), for 2025.
//   · Each source country's share: SFA last printed these in Singapore Food Statistics 2021 (for
//     2021). Later editions only name the top three sources in alphabetical order. So the source
//     shares below are 2021 values and may have moved since.
//   · Rice is not in Singapore Food Statistics. Its source shares here are by dollar value for
//     January to September 2025, from a news agency report of Singapore trade data.
//   · Stockpiles: only the rice rule is public (importers hold twice their average monthly
//     imports). Every other buffer below is a placeholder.
//   · Targets: the older "30 by 30" goal is no longer the target. Under Singapore Food Story 2 the
//     aim for 2035 is 20% of fibre and 30% of protein (eggs and seafood) from local farms.

import type { Basis } from "./types";

export const SG_IMPORTS_VERSION = "food-sg-imports-2026-11-17";
export const SG_ACCESSED = "2026-11-17";

export interface SgSource { id: string; name: string; url: string; accessed: string; note: string }

/** Every page a measured figure below was read from. */
export const SG_SOURCES = {
  sgfs2025: {
    id: "sgfs2025", name: "Singapore Food Agency, Singapore Food Statistics 2025 (published 8 May 2026)",
    url: "https://www.sfa.gov.sg/api/images/c1f675bd-351c-4ac1-bef9-b6b534b6e229", accessed: SG_ACCESSED,
    note: "PDF linked from sfa.gov.sg/publications/sgfs. Fig 1.1 (total supply and top sources), Fig 2.2 (local production), Fig 2.3 (fibre and protein shares), page 10 (2035 targets).",
  },
  sgfs2025release: {
    id: "sgfs2025release", name: "Singapore Food Agency, media release on Singapore Food Statistics 2025",
    url: "https://www.sfa.gov.sg/news-publications/newsroom/singapore-food-statistics-2025", accessed: SG_ACCESSED,
    note: "States about 8% of fibre and 25% of protein consumption came from local farms in 2025, and the 2035 aims of 20% and 30%.",
  },
  sgfs2024: {
    id: "sgfs2024", name: "Singapore Food Agency, Singapore Food Statistics 2024 (published 5 Jun 2025)",
    url: "https://www.sfa.gov.sg/docs/default-source/publication/sg-food-statistics/singapore-food-statistics-2024.pdf", accessed: SG_ACCESSED,
    note: "Figure 2.1: local production as a share of consumption in 2024: hen shell eggs 34.4%, vegetables 3.0%, seafood 6.1% (seafood counted in live and chilled forms only).",
  },
  sgfs2021: {
    id: "sgfs2021", name: "Singapore Food Agency, Singapore Food Statistics 2021",
    url: "https://www.sfa.gov.sg/docs/default-source/publication/sg-food-statistics/singapore-food-statistics-2021.pdf", accessed: SG_ACCESSED,
    note: "Figure 1.1: supply of commonly consumed food by top sources, as a share of total tonnage, 2021. The last edition that prints source shares.",
  },
  mseFood: {
    id: "mseFood", name: "Ministry of Sustainability and the Environment, Food policy page",
    url: "https://mse.gov.sg/policies/food", accessed: SG_ACCESSED,
    note: "States the aim for local farms to supply 20% of fibre (fresh leafy and fruited vegetables, beansprouts and mushrooms) and 30% of protein (eggs and seafood) by 2035.",
  },
  riceStockpile: {
    id: "riceStockpile", name: "Ministry of Trade and Industry, written reply to a parliamentary question on stockpiling of key food items (4 Jul 2022)",
    url: "https://www.meti.gov.sg/newsroom/written-reply-to-pq-on-stockpiling-of-key-food-items", accessed: SG_ACCESSED,
    note: "Under the Rice Stockpile Scheme, rice importers hold an inventory buffer equal to two times their average monthly imports. Other stockpile items and amounts are not disclosed.",
  },
  riceShares: {
    id: "riceShares", name: "Vietnam News Agency (VietnamPlus), 25 Oct 2025, reporting Singapore trade data",
    url: "https://en.vietnamplus.vn/vietnam-remains-singapores-third-largest-rice-supplier-post331110.vnp", accessed: SG_ACCESSED,
    note: "Rice imports, January to September 2025, by dollar value: India 32.8%, Thailand 32.5%, Vietnam 25.3%. A news report, not a Singapore government table, and by value rather than tonnes.",
  },
  chickenBan: {
    id: "chickenBan", name: "Wikipedia, 2022 Malaysian chicken export ban",
    url: "https://en.wikipedia.org/wiki/2022_Malaysian_chicken_export_ban", accessed: SG_ACCESSED,
    note: "Ban announced 23 May 2022, covering up to 3.6 million chickens a month; fully lifted 11 October 2022; Singapore approved Indonesia as a new chicken source on 30 June 2022.",
  },
  chickenBanStart: {
    id: "chickenBanStart", name: "Taipei Times, 2 Jun 2022",
    url: "https://www.taipeitimes.com/News/world/archives/2022/06/02/2003779226", accessed: SG_ACCESSED,
    note: "Reports that Malaysia halted chicken exports 'yesterday', which is 1 June 2022.",
  },
} as const satisfies Record<string, SgSource>;
export type SgSourceId = keyof typeof SG_SOURCES;

/** One number with where it came from. Measured figures always have sourceId, url and accessed. */
export interface SgFigure {
  value: number;
  unit: string;
  basis: Basis;
  year?: number | string;
  sourceId?: SgSourceId;
  url?: string;
  accessed?: string;
  note: string;
}
const measured = (value: number, unit: string, sourceId: SgSourceId, year: number | string, note: string): SgFigure =>
  ({ value, unit, basis: "measured", year, sourceId, url: SG_SOURCES[sourceId].url, accessed: SG_SOURCES[sourceId].accessed, note });
const assumed = (value: number, unit: string, note: string): SgFigure => ({ value, unit, basis: "assumed", note });
const modelled = (value: number, unit: string, note: string): SgFigure => ({ value, unit, basis: "modelled", note });

export type SgCategoryId = "vegetables" | "eggs" | "seafood" | "chicken" | "rice";
export const SG_CATEGORY_IDS: SgCategoryId[] = ["vegetables", "eggs", "seafood", "chicken", "rice"];

/** One place a food comes from. `share` is percent of normal supply. */
export interface SgSupplySource { id: string; name: string; share: SgFigure }

export interface SgCategory {
  id: SgCategoryId;
  label: string;
  /** Total supply in a normal year. Null where no figure was found. */
  supply: SgFigure | null;
  /** Local farm output, same unit as supply. */
  localProduction: SgFigure;
  /** Local share of supply, percent. Computed from the two figures above where both exist. */
  localShare: SgFigure;
  /** The share SFA itself last printed for this item, where it did. */
  publishedLocalShare: SgFigure | null;
  /** Largest import source first. Ends with "other" (everything not named). Shares plus local add to 100. */
  imports: SgSupplySource[];
  /** Weeks of normal consumption held as a buffer. */
  bufferWeeks: SgFigure;
  note: string;
}

const WEEKS_PER_MONTH = 52 / 12;
const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;

function build(c: Omit<SgCategory, "localShare" | "imports"> & { named: SgSupplySource[]; localShareOverride?: SgFigure }): SgCategory {
  const { named, localShareOverride, ...rest } = c;
  const localShare = localShareOverride ?? modelled(
    round2((c.localProduction.value / (c.supply as SgFigure).value) * 100), "% of supply",
    `Local production divided by total supply (${c.localProduction.value.toLocaleString("en-SG")} / ${(c.supply as SgFigure).value.toLocaleString("en-SG")} ${(c.supply as SgFigure).unit}).`,
  );
  const namedSum = named.reduce((s, x) => s + x.share.value, 0);
  const other = Math.max(0, round2(100 - localShare.value - namedSum));
  const imports = [...named, { id: "other", name: "All other countries", share: modelled(other, "% of supply", "What is left after local farms and the named countries. Named shares are older than the local share, so this is approximate.") }];
  return { ...rest, localShare, imports };
}

export const SG_CATEGORIES: Record<SgCategoryId, SgCategory> = {
  vegetables: build({
    id: "vegetables", label: "Vegetables",
    supply: measured(582_200, "tonnes a year", "sgfs2025", 2025, "Total supply of vegetables, all types, fresh and chilled (Fig 1.1)."),
    localProduction: measured(16_600, "tonnes a year", "sgfs2025", 2025, "Local vegetable production, 16.6 thousand tonnes (Fig 2.2)."),
    publishedLocalShare: measured(3.0, "% of consumption", "sgfs2024", 2024, "SFA's own figure for 2024. The 2025 edition reports fibre and protein instead of single items."),
    named: [
      { id: "malaysia", name: "Malaysia", share: measured(42, "% of supply", "sgfs2021", 2021, "Share of total vegetable tonnage in 2021. Still named among the top three in 2025.") },
      { id: "china", name: "China", share: measured(27, "% of supply", "sgfs2021", 2021, "Share of total vegetable tonnage in 2021. Still named among the top three in 2025.") },
    ],
    bufferWeeks: assumed(0.5, "weeks of normal consumption", "Not published. Placeholder: fresh vegetables keep for days, so about half a week of stock in shops, markets and cold rooms."),
    note: "Covers all vegetables. The official fibre target counts a narrower group (leafy and fruited vegetables, beansprouts, mushrooms).",
  }),
  eggs: build({
    id: "eggs", label: "Eggs",
    supply: measured(2_288, "million eggs a year", "sgfs2025", 2025, "Total supply of hen shell eggs (Fig 1.1)."),
    localProduction: measured(736.7, "million eggs a year", "sgfs2025", 2025, "Local hen shell egg production (Fig 2.2)."),
    publishedLocalShare: measured(34.4, "% of consumption", "sgfs2024", 2024, "SFA's own figure for 2024."),
    named: [
      { id: "malaysia", name: "Malaysia", share: measured(52, "% of supply", "sgfs2021", 2021, "Share of total egg supply in 2021 (it was 72% in 2019). Still named among the top three in 2025. Likely lower now, since Singapore has added sources.") },
    ],
    bufferWeeks: assumed(1, "weeks of normal consumption", "Not published. Placeholder: about one week of eggs in the supply chain."),
    note: "Hen shell eggs only.",
  }),
  seafood: build({
    id: "seafood", label: "Seafood and fish",
    supply: measured(142_300, "tonnes a year", "sgfs2025", 2025, "Total supply of seafood: fish, crustaceans and molluscs, live, chilled and frozen (Fig 1.1)."),
    localProduction: measured(3_800, "tonnes a year", "sgfs2025", 2025, "Local seafood production, 3.8 thousand tonnes, live and chilled forms only (Fig 2.2)."),
    publishedLocalShare: measured(6.1, "% of consumption", "sgfs2024", 2024, "SFA's own figure for 2024, counted against live and chilled seafood only. That is why it is higher than the share of all seafood used here."),
    named: [
      { id: "malaysia", name: "Malaysia", share: measured(25, "% of supply", "sgfs2021", 2021, "Share of total seafood tonnage in 2021. Still named among the top three in 2025.") },
      { id: "indonesia", name: "Indonesia", share: measured(17, "% of supply", "sgfs2021", 2021, "Share of total seafood tonnage in 2021. Still named among the top three in 2025.") },
      { id: "vietnam", name: "Vietnam", share: measured(15, "% of supply", "sgfs2021", 2021, "Share of total seafood tonnage in 2021. Still named among the top three in 2025.") },
    ],
    bufferWeeks: assumed(2, "weeks of normal consumption", "Not published. Placeholder: about two weeks, because much seafood is traded frozen."),
    note: "Local share here is local output against ALL seafood supply, including frozen.",
  }),
  chicken: build({
    id: "chicken", label: "Chicken",
    supply: measured(215_800, "tonnes a year", "sgfs2025", 2025, "Total supply of chicken: live birds, chilled and frozen (Fig 1.1)."),
    localProduction: assumed(0, "tonnes a year", "No local chicken meat farming is reported in Singapore Food Statistics. Live birds from Malaysia are slaughtered in Singapore but count as imports. Taken as zero."),
    localShareOverride: assumed(0, "% of supply", "Taken as zero. See local production."),
    publishedLocalShare: null,
    named: [
      { id: "brazil", name: "Brazil", share: measured(48, "% of supply", "sgfs2021", 2021, "Share of total chicken tonnage in 2021, mostly frozen. Still named among the top three in 2025.") },
      { id: "malaysia", name: "Malaysia", share: measured(34, "% of supply", "sgfs2021", 2021, "Share of total chicken tonnage in 2021, mostly live birds. Still named among the top three in 2025.") },
      { id: "usa", name: "United States", share: measured(8, "% of supply", "sgfs2021", 2021, "Share of total chicken tonnage in 2021. Still named among the top three in 2025.") },
    ],
    bufferWeeks: assumed(2, "weeks of normal consumption", "Not published. Placeholder: about two weeks of frozen chicken held by traders. The government says it holds food stockpiles but does not publish items or amounts."),
    note: "Fresh (chilled) chicken depends on live birds from Malaysia. Frozen chicken from Brazil and others can replace it in tonnes, but not for buyers who want fresh.",
  }),
  rice: build({
    id: "rice", label: "Rice",
    supply: null,
    localProduction: assumed(0, "tonnes a year", "Singapore does not grow rice at any scale and Singapore Food Statistics lists no local rice. Taken as zero."),
    localShareOverride: assumed(0, "% of supply", "Taken as zero. See local production."),
    publishedLocalShare: null,
    named: [
      { id: "india", name: "India", share: measured(32.8, "% of imports by value", "riceShares", "Jan to Sep 2025", "By dollar value, not tonnes. From a news agency report of Singapore trade data.") },
      { id: "thailand", name: "Thailand", share: measured(32.5, "% of imports by value", "riceShares", "Jan to Sep 2025", "By dollar value, not tonnes. From a news agency report of Singapore trade data.") },
      { id: "vietnam", name: "Vietnam", share: measured(25.3, "% of imports by value", "riceShares", "Jan to Sep 2025", "By dollar value, not tonnes. From a news agency report of Singapore trade data.") },
    ],
    bufferWeeks: measured(round1(2 * WEEKS_PER_MONTH), "weeks of normal consumption", "riceStockpile", 2022, "The published rule is two times average monthly imports. Two months is about 8.7 weeks. It is a rule for importers, not a count of what is in the warehouses today."),
    note: "No total tonnage is used for rice. Shares are by value, which is not the same as by weight (fragrant rice costs more per tonne).",
  }),
};

/** Official local-production targets and where local farms stand. */
export const SG_TARGETS = {
  fibre: {
    label: "Fibre (leafy and fruited vegetables, beansprouts, mushrooms)",
    targetPct: measured(20, "% of local consumption", "sgfs2025", 2035, "Singapore Food Story 2 aim for 2035 (Singapore Food Statistics 2025, page 10; also on the MSE food policy page)."),
    currentPct: measured(8, "% of local consumption", "sgfs2025", 2025, "About 8% in 2025, the same in 2023 and 2024 (Fig 2.3). Printed as a whole number."),
  },
  protein: {
    label: "Protein (eggs and seafood)",
    targetPct: measured(30, "% of local consumption", "sgfs2025", 2035, "Singapore Food Story 2 aim for 2035 (Singapore Food Statistics 2025, page 10; also on the MSE food policy page)."),
    currentPct: measured(25, "% of local consumption", "sgfs2025", 2025, "About 25% in 2025 (26% in 2024, 25% in 2023) (Fig 2.3)."),
  },
  note: "The earlier \"30 by 30\" goal (30% of nutritional needs grown locally by 2030) is no longer the target. Singapore Food Story 2 replaced it with these two aims for 2035.",
} as const;

export interface SgParam { value: number; unit: string; basis: "assumed"; note: string }
/** Our own choices used by the model. */
export const SG_PARAMS: Record<string, SgParam> = {
  fibreShareOfLocalVegProduction: { value: 1, unit: "share (0 to 1)", basis: "assumed", note: "All 16,600 tonnes of local vegetables are taken to count as fibre under the official definition. SFA does not print fibre tonnes. If some local output is outside the definition, fibre consumption is smaller than estimated here and each extra tonne moves the share more." },
  rooftopVegCountsAsFibre: { value: 1, unit: "share (0 to 1)", basis: "assumed", note: "Extra rooftop-farm vegetables are taken to be leafy or fruited vegetables, so all of them count towards the fibre aim." },
  consumptionEqualsSupply: { value: 1, unit: "share (0 to 1)", basis: "assumed", note: "Normal consumption is taken to equal total supply. Re-exports and waste are ignored." },
  maxWeeks: { value: 26, unit: "weeks", basis: "assumed", note: "Longest disruption the sliders allow." },
};

/** Fibre consumption in tonnes, backed out of the published 8% share. Approximate: 8% is a rounded number. */
export function estimatedFibreConsumptionT(): { value: number; low: number; high: number; basis: "modelled"; note: string } {
  const local = SG_CATEGORIES.vegetables.localProduction.value * SG_PARAMS.fibreShareOfLocalVegProduction.value;
  const p = SG_TARGETS.fibre.currentPct.value;
  return {
    value: Math.round(local / (p / 100)), low: Math.round(local / ((p + 0.5) / 100)), high: Math.round(local / ((p - 0.5) / 100)), basis: "modelled",
    note: "Local vegetable tonnes divided by the published fibre share (about 8%). Because 8% is rounded, the true figure could sit anywhere between the low and high values.",
  };
}

// ── Shock model ──────────────────────────────────────────────────────────────────────────────

/** `source` is a source id of that category (for example "malaysia"), or "all_imports". */
export interface SgCut {
  category: SgCategoryId;
  source: string;
  /** Share of that source's normal deliveries that stops, 0 to 1. */
  cutShare: number;
  weeks: number;
}

export interface SgShockInput {
  cuts: SgCut[];
  /** Extra vegetables from rooftop farms, tonnes a year (for example from lib/food/farm.ts). */
  extraLocalVegT?: number;
}

export interface SgCategoryResult {
  id: SgCategoryId;
  label: string;
  /** Share of normal consumption that stops arriving while the cut lasts, percent. Before any buffer or switching. */
  lostPct: number;
  /** Part of the loss covered by extra local vegetables, percent of consumption (vegetables only). */
  coveredByExtraLocalPct: number;
  /** Supply gap in percent of normal consumption, after extra local vegetables. */
  gapPct: number;
  /** Longest cut among those applied to this category, weeks. */
  weeks: number;
  bufferWeeks: number;
  bufferBasis: Basis;
  /** Weeks until the buffer is used up if it alone fills the gap. Null when there is no gap or no buffer. */
  weeksUntilBufferOut: number | null;
  /** True when the buffer lasts as long as the cut. */
  bufferCoversCut: boolean;
  /** Weeks of the cut left after the buffer is gone. */
  weeksShort: number;
  /** How much every source that was not cut would have to raise deliveries to close the gap, percent. Null when nothing is left to raise. */
  othersIncreasePct: number | null;
  cutSources: { id: string; name: string; sharePct: number; cutShare: number; weeks: number; shareBasis: Basis }[];
  basis: "modelled";
  /** True when the result leans on a source share that is assumed or older than the supply figures. */
  usesOldShares: boolean;
  sentence: string;
}

export interface SgVegLocal {
  extraT: number;
  shareBeforePct: number;
  shareAfterPct: number;
  changePp: number;
  /** Fibre share (the official measure): published today, modelled after. */
  fibreBeforePct: number;
  fibreAfterPct: number;
  fibreAfterLowPct: number;
  fibreAfterHighPct: number;
  fibreTargetPct: number;
  /** Extra tonnes a year still needed to reach the fibre target after `extraT`. */
  tonnesStillNeededForTarget: number;
  basis: "modelled";
  note: string;
}

export interface SgShockResult {
  categories: SgCategoryResult[];
  vegLocal: SgVegLocal;
  worst: SgCategoryResult | null;
  explanation: string[];
  caveats: string[];
}

export const SG_CAVEATS: string[] = [
  "Source-country shares are from 2021, the last year SFA printed them. Singapore has added sources since, so today's shares are probably more spread out and the gaps shown here are on the high side.",
  "Rice shares are by dollar value for part of 2025, from a news report, not by tonnes from a government table.",
  "Only the rice stockpile rule is public. The buffers for vegetables, eggs, seafood and chicken are placeholders, so the weeks-until-empty figures for them are illustrations.",
  "The model does not include prices, panic buying, people switching between foods (for example frozen chicken for fresh), or how fast importers can really find new suppliers.",
  "A gap is a share of normal supply that stops arriving. It is not a forecast of empty shelves: buffers and other sources usually fill part of it.",
  "The local vegetable share covers all vegetables. The official fibre aim covers a narrower group and SFA does not print its tonnes, so the fibre figures here are estimates with a range.",
];

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
const clampWeeks = (v: number) => (Number.isFinite(v) ? Math.max(0, v) : 0);
const fmtPct = (v: number) => (v > 0 && v < 0.1 ? "under 0.1" : v >= 10 ? String(Math.round(v)) : String(round1(v)));
const fmtWeeks = (v: number) => (v < 1 ? `${Math.max(1, Math.round(v * 7))} ${Math.round(v * 7) <= 1 ? "day" : "days"}` : `${round1(v)} ${round1(v) === 1 ? "week" : "weeks"}`);

/** Local share of all vegetables, and the estimated fibre share, with extra rooftop tonnes added. Consumption is held fixed, so extra local output replaces imports. */
export function vegLocalShare(extraLocalVegT = 0): SgVegLocal {
  const extraT = Number.isFinite(extraLocalVegT) ? Math.max(0, extraLocalVegT) : 0;
  const veg = SG_CATEGORIES.vegetables;
  const supply = (veg.supply as SgFigure).value, local = veg.localProduction.value;
  const before = (local / supply) * 100, after = Math.min(100, ((local + extraT) / supply) * 100);
  const fib = estimatedFibreConsumptionT();
  const fibreExtra = extraT * SG_PARAMS.rooftopVegCountsAsFibre.value;
  const fibreLocal = local * SG_PARAMS.fibreShareOfLocalVegProduction.value;
  const fAfter = (cons: number) => Math.min(100, ((fibreLocal + fibreExtra) / cons) * 100);
  const target = SG_TARGETS.fibre.targetPct.value;
  return {
    extraT, shareBeforePct: round2(before), shareAfterPct: round2(after), changePp: round2(after - before),
    fibreBeforePct: SG_TARGETS.fibre.currentPct.value,
    fibreAfterPct: extraT === 0 ? SG_TARGETS.fibre.currentPct.value : round1(fAfter(fib.value)),
    fibreAfterLowPct: round1(fAfter(fib.high)), fibreAfterHighPct: round1(fAfter(fib.low)),
    fibreTargetPct: target,
    tonnesStillNeededForTarget: Math.max(0, Math.round((target / 100) * fib.value - fibreLocal - fibreExtra)),
    basis: "modelled",
    note: "Consumption is held fixed, so extra local vegetables replace imports tonne for tonne. The fibre figures rest on an estimate of fibre consumption backed out of the published 8%.",
  };
}

/** Per-category effect of cutting one or more import sources. Zero cuts give zero gaps. */
export function simulateSgShock(input: SgShockInput): SgShockResult {
  const vegLocal = vegLocalShare(input.extraLocalVegT ?? 0);
  const extraVegPct = vegLocal.changePp; // extra local vegetables as percent of normal consumption

  const categories: SgCategoryResult[] = SG_CATEGORY_IDS.map((id) => {
    const cat = SG_CATEGORIES[id];
    // Collapse the cuts for this category to one cut share per import source (the largest asked for).
    const perSource = new Map<string, { cutShare: number; weeks: number }>();
    for (const c of input.cuts ?? []) {
      if (c.category !== id) continue;
      const share = clamp01(c.cutShare), weeks = clampWeeks(c.weeks);
      if (share <= 0 || weeks <= 0) continue;
      const targets = c.source === "all_imports" ? cat.imports.map((s) => s.id) : cat.imports.some((s) => s.id === c.source) ? [c.source] : [];
      for (const t of targets) {
        const prev = perSource.get(t);
        perSource.set(t, { cutShare: Math.max(prev?.cutShare ?? 0, share), weeks: Math.max(prev?.weeks ?? 0, weeks) });
      }
    }
    let lost = 0, weeks = 0, uncutShare = cat.localShare.value, usesOldShares = false;
    const cutSources: SgCategoryResult["cutSources"] = [];
    for (const s of cat.imports) {
      const cut = perSource.get(s.id);
      if (!cut) { uncutShare += s.share.value; continue; }
      lost += s.share.value * cut.cutShare;
      weeks = Math.max(weeks, cut.weeks);
      // A partly cut source is not counted as free to raise deliveries.
      if (s.share.basis !== "measured" || s.share.year !== (cat.supply?.year ?? s.share.year)) usesOldShares = true;
      cutSources.push({ id: s.id, name: s.name, sharePct: s.share.value, cutShare: cut.cutShare, weeks: cut.weeks, shareBasis: s.share.basis });
    }
    lost = Math.min(100, lost);
    const covered = id === "vegetables" ? Math.min(lost, extraVegPct) : 0;
    const gap = Math.max(0, lost - covered);
    const bufferWeeks = cat.bufferWeeks.value;
    const untilOut = gap > 0 && bufferWeeks > 0 ? bufferWeeks / (gap / 100) : null;
    const bufferCoversCut = gap === 0 || (untilOut != null && untilOut >= weeks);
    const weeksShort = gap === 0 ? 0 : Math.max(0, weeks - (untilOut ?? 0));
    const othersIncreasePct = gap === 0 ? 0 : uncutShare > 0 ? (gap / uncutShare) * 100 : null;

    let sentence: string;
    if (gap === 0 && lost === 0) sentence = `${cat.label}: no cut, no gap.`;
    else if (gap === 0) sentence = `${cat.label}: the extra local vegetables cover the whole loss.`;
    else {
      const who = cutSources.length === cat.imports.length ? "all imports" : cutSources.map((s) => s.name).join(" and ");
      const buf = untilOut == null
        ? "There is no buffer to draw on."
        : bufferCoversCut
          ? `A buffer of ${fmtWeeks(bufferWeeks)} of normal use would last ${fmtWeeks(untilOut)} at this rate, longer than the cut.`
          : `A buffer of ${fmtWeeks(bufferWeeks)} of normal use would run out after ${fmtWeeks(untilOut)}, leaving ${fmtWeeks(weeksShort)} uncovered.`;
      const oth = othersIncreasePct == null ? "No other source is left to make it up." : `To close the gap without the buffer, every other source would have to deliver ${fmtPct(othersIncreasePct)}% more.`;
      sentence = `${cat.label}: a cut to ${who} for ${fmtWeeks(weeks)} removes ${fmtPct(gap)}% of normal supply. ${buf} ${oth}`;
    }
    return {
      id, label: cat.label, lostPct: round2(lost), coveredByExtraLocalPct: round2(covered), gapPct: round2(gap), weeks,
      bufferWeeks, bufferBasis: cat.bufferWeeks.basis, weeksUntilBufferOut: untilOut == null ? null : round1(untilOut), bufferCoversCut, weeksShort: round1(weeksShort),
      othersIncreasePct: othersIncreasePct == null ? null : round1(othersIncreasePct), cutSources, basis: "modelled", usesOldShares, sentence,
    };
  });

  const hit = categories.filter((c) => c.gapPct > 0);
  const worst = hit.length ? hit.reduce((a, b) => (b.gapPct > a.gapPct ? b : a)) : null;
  const result: SgShockResult = { categories, vegLocal, worst, explanation: [], caveats: SG_CAVEATS };
  result.explanation = explainSg(result);
  return result;
}

/** Plain-language account of a result. Only states what the numbers say. */
export function explainSg(r: SgShockResult): string[] {
  const out: string[] = [];
  const hit = r.categories.filter((c) => c.lostPct > 0);
  if (!hit.length) out.push("Nothing is cut, so there is no supply gap.");
  else {
    for (const c of hit) out.push(c.sentence);
    const uncovered = hit.filter((c) => !c.bufferCoversCut);
    if (uncovered.length) out.push(`The buffer would run out before the cut ends for: ${uncovered.map((c) => c.label.toLowerCase()).join(", ")}. Other sources or other foods would have to fill in.`);
    else out.push("In every food that is cut, the buffer lasts longer than the cut.");
    if (hit.some((c) => c.bufferBasis === "assumed")) out.push("Only the rice buffer comes from a published rule. The other buffers are placeholders.");
  }
  const v = r.vegLocal;
  if (v.extraT > 0) {
    out.push(`Adding ${Math.round(v.extraT).toLocaleString("en-SG")} tonnes a year of rooftop vegetables lifts the local share of all vegetables from ${v.shareBeforePct}% to ${v.shareAfterPct}%.`);
    out.push(`On the official fibre measure that is roughly ${v.fibreBeforePct}% to ${v.fibreAfterPct}% (between ${v.fibreAfterLowPct}% and ${v.fibreAfterHighPct}%), against an aim of ${v.fibreTargetPct}% by 2035. About ${v.tonnesStillNeededForTarget.toLocaleString("en-SG")} more tonnes a year would still be needed.`);
  } else {
    out.push(`Local farms grow ${v.shareBeforePct}% of all vegetables and about ${v.fibreBeforePct}% on the official fibre measure. The aim is ${v.fibreTargetPct}% by 2035, which needs about ${v.tonnesStillNeededForTarget.toLocaleString("en-SG")} more tonnes a year.`);
  }
  return out;
}

// ── Presets ──────────────────────────────────────────────────────────────────────────────────

export interface SgPreset {
  id: string;
  label: string;
  /** "past event" presets describe something that happened; "what-if" presets are invented tests. */
  kind: "past event" | "what-if";
  description: string;
  cuts: SgCut[];
  sourceIds: SgSourceId[];
}

const everyCategory = (source: string, cutShare: number, weeks: number, ids: SgCategoryId[] = SG_CATEGORY_IDS): SgCut[] => ids.map((category) => ({ category, source, cutShare, weeks }));

export const SG_PRESETS: SgPreset[] = [
  {
    id: "malaysia_chicken_2022", label: "Malaysia stops chicken exports (as in 2022)", kind: "past event",
    description: "Malaysia halted chicken exports on 1 June 2022 and fully lifted the ban on 11 October 2022, about 19 weeks. Malaysia supplied 34% of Singapore's chicken in 2021, mostly live birds. This preset cuts all Malaysian chicken for the whole period, which is the worst case: some chicken types were allowed out again later in June 2022, and Singapore approved Indonesia as a new source on 30 June 2022.",
    cuts: [{ category: "chicken", source: "malaysia", cutShare: 1, weeks: 19 }],
    sourceIds: ["chickenBan", "chickenBanStart", "sgfs2021"],
  },
  {
    id: "brazil_chicken_halt", label: "Brazil chicken stops for 8 weeks", kind: "what-if",
    description: "An invented test of losing the largest chicken source, for example to bird flu. It did not happen this way: during Brazil's bird flu outbreaks in May 2025, SFA kept imports flowing from unaffected areas.",
    cuts: [{ category: "chicken", source: "brazil", cutShare: 1, weeks: 8 }],
    sourceIds: ["sgfs2025", "sgfs2021"],
  },
  {
    id: "rice_largest_source", label: "Largest rice source stops for 12 weeks", kind: "what-if",
    description: "An invented test: all rice from India, the largest source by value in 2025, stops for 12 weeks. Shows how long the importers' stockpile rule would cover it.",
    cuts: [{ category: "rice", source: "india", cutShare: 1, weeks: 12 }],
    sourceIds: ["riceShares", "riceStockpile"],
  },
  {
    id: "malaysia_fresh_half", label: "Malaysia fresh food halved for 4 weeks", kind: "what-if",
    description: "An invented test: half of Malaysia's vegetables, eggs, seafood and chicken stop arriving for 4 weeks, for example after floods or a border closure.",
    cuts: everyCategory("malaysia", 0.5, 4, ["vegetables", "eggs", "seafood", "chicken"]),
    sourceIds: ["sgfs2021"],
  },
  {
    id: "all_imports_30", label: "All imports down 30% for 8 weeks", kind: "what-if",
    description: "An invented test of a wide shipping disruption: every import source of every food delivers 30% less for 8 weeks. Only local farms and buffers are left untouched.",
    cuts: everyCategory("all_imports", 0.3, 8),
    sourceIds: ["sgfs2025"],
  },
];
export const sgPresetById = (id: string) => SG_PRESETS.find((p) => p.id === id);

// ── Ledger ───────────────────────────────────────────────────────────────────────────────────

export interface SgLedgerRow { key: string; label: string; value: number; unit: string; basis: Basis; year?: number | string; source?: string; url?: string; accessed?: string; note: string }

/** Every figure and parameter used, flat, for a data ledger and for checks. */
export function sgLedger(): SgLedgerRow[] {
  const rows: SgLedgerRow[] = [];
  const add = (key: string, label: string, f: SgFigure) => rows.push({ key, label, value: f.value, unit: f.unit, basis: f.basis, year: f.year, source: f.sourceId ? SG_SOURCES[f.sourceId].name : undefined, url: f.url, accessed: f.accessed, note: f.note });
  for (const id of SG_CATEGORY_IDS) {
    const c = SG_CATEGORIES[id];
    if (c.supply) add(`${id}.supply`, `${c.label}: total supply`, c.supply);
    add(`${id}.localProduction`, `${c.label}: local production`, c.localProduction);
    add(`${id}.localShare`, `${c.label}: local share`, c.localShare);
    if (c.publishedLocalShare) add(`${id}.publishedLocalShare`, `${c.label}: local share as printed by SFA`, c.publishedLocalShare);
    for (const s of c.imports) add(`${id}.imports.${s.id}`, `${c.label}: from ${s.name}`, s.share);
    add(`${id}.bufferWeeks`, `${c.label}: buffer`, c.bufferWeeks);
  }
  add("targets.fibre.target", "Fibre: aim for 2035", SG_TARGETS.fibre.targetPct);
  add("targets.fibre.current", "Fibre: local share today", SG_TARGETS.fibre.currentPct);
  add("targets.protein.target", "Protein: aim for 2035", SG_TARGETS.protein.targetPct);
  add("targets.protein.current", "Protein: local share today", SG_TARGETS.protein.currentPct);
  for (const [k, p] of Object.entries(SG_PARAMS)) rows.push({ key: `params.${k}`, label: k, value: p.value, unit: p.unit, basis: p.basis, note: p.note });
  const fib = estimatedFibreConsumptionT();
  rows.push({ key: "derived.fibreConsumptionT", label: "Fibre consumption (estimate)", value: fib.value, unit: "tonnes a year", basis: fib.basis, note: `${fib.note} Range ${fib.low.toLocaleString("en-SG")} to ${fib.high.toLocaleString("en-SG")}.` });
  return rows;
}
