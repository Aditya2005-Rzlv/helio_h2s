// The chain from a flood to food and to what people do.
//
// Each link is arithmetic on something the app already models:
//   flood extent and how long each block stays wet   (lib/flood, simulated on a grid)
//   what people do as water arrives                   (lib/flood/people.ts)
//   how prices move when a harvest is lost            (lib/food/priceResponse.ts, fitted to Indian state prices)
//   how much grain a cut-off area needs               (lib/flood/foodAccess.ts)
// The settings that join them are in data/assumptions/cascade.json, each marked as read at a
// source or assumed. Where a link rests on an assumption the result says so.

import settings from "@/data/assumptions/cascade.json";
import peopleSettings from "@/data/assumptions/flood_people.json";
import { blockStateAt, countryName, planBlocks, type BlockPlan, type PeopleFile, type Warning } from "@/lib/flood/people";
import { foodAccess } from "@/lib/flood/foodAccess";
import { priceRise } from "@/lib/food/priceResponse";

export type Basis = "modelled" | "measured" | "assumed" | "mixed";
export interface Range { low: number; value: number; high: number }
export interface Link {
  id: "flood" | "cropland" | "crop_loss" | "price" | "access" | "people";
  title: string;
  /** One plain sentence with the central figures. */
  says: string;
  /** How the figure was worked out. */
  how: string;
  basis: Basis;
  figures: { label: string; range: Range; unit: string }[];
}

export type PersonState = "home_dry" | "left_shelter" | "left_elsewhere" | "cut_off_with_food" | "cut_off_short_of_food" | "needs_rescue";
export const PERSON_STATES: { id: PersonState; label: string }[] = [
  { id: "home_dry", label: "At home, dry" },
  { id: "left_shelter", label: "Left, in a public shelter" },
  { id: "left_elsewhere", label: "Left, staying elsewhere" },
  { id: "cut_off_with_food", label: "Cut off by water, still has food" },
  { id: "cut_off_short_of_food", label: "Cut off by water, short of food" },
  { id: "needs_rescue", label: "Needs rescue" },
];
export type StateCounts = Record<PersonState, number>;

export interface ChainInput {
  /** Country name as the flood file gives it, for example "Thailand". */
  country: string;
  /** Grid of the flood run. */
  grid: { nx: number; ny: number; cell_m: [number, number] };
  frames: { flooded_km2: number }[];
  people: PeopleFile;
  /** Shares of land cover over the same rectangle (0 to 1). */
  landCover: { crop: number; water: number } | null;
  warning: Warning;
}

export interface Chain {
  links: Link[];
  /** People by state at each time step of the flood. */
  timeline: { hour: number; counts: StateCounts }[];
  /** The step with the most people short of food. */
  worstFoodStep: { hour: number; people: number } | null;
  /** The models behind the chain, for a reader who wants to know what it rests on. */
  models: { name: string; method: string; checkedAgainst: string }[];
  /** Every number a written account of this chain may use. */
  facts: number[];
}

const S = settings as unknown as {
  cropland_exposure_factor: Range;
  rice_dies_after_days_under_water: Range;
  household_food_stock_days: Range;
  state_for_price_response: Record<string, string>;
};
const shelterShare = (country: string): number => {
  const t = (peopleSettings as unknown as { share_of_evacuees_using_public_shelter: Record<string, number | string> }).share_of_evacuees_using_public_shelter;
  const v = t[countryName(country)] ?? t.DEFAULT;
  return typeof v === "number" ? v : 0.5;
};
const zero = (): StateCounts => ({ home_dry: 0, left_shelter: 0, left_elsewhere: 0, cut_off_with_food: 0, cut_off_short_of_food: 0, needs_rescue: 0 });
const round = (x: number, d = 0) => Math.round(x * 10 ** d) / 10 ** d;
const n = (x: number, d = 0) => round(x, d).toLocaleString("en-US", { maximumFractionDigits: d });
const sorted = (a: number, b: number, c: number): Range => { const v = [a, b, c].sort((x, y) => x - y); return { low: v[0], value: b, high: v[2] }; };

/** Hours a block spends in water of 0.3 m or more; a block still wet at the end counts to the end. */
export function wetHours(b: Pick<BlockPlan, "t03" | "tDry">, endHour: number): number {
  return Math.max(0, (b.tDry ?? endHour) - b.t03);
}

/** One block's people by state at one hour. Food runs short once the block has been wet for longer than the home stock lasts. */
export function blockCounts(b: BlockPlan, hour: number, shelter: number, stockDays: number): StateCounts {
  const st = blockStateAt(b, hour);
  const out = zero();
  out.home_dry = st.homeDry;
  out.left_shelter = st.away * shelter;
  out.left_elsewhere = st.away * (1 - shelter);
  out.needs_rescue = st.needsRescue;
  const cutOff = st.homeInWater + st.upstairs;
  const short = hour - b.t03 > stockDays * 24;
  if (short) out.cut_off_short_of_food = cutOff;
  else out.cut_off_with_food = cutOff;
  return out;
}

/** The state most of a block's affected people are in, for colouring it on a map. Null when everyone is home and dry. */
export function dominantState(c: StateCounts): PersonState | null {
  let best: PersonState | null = null, top = 0.5;
  for (const { id } of PERSON_STATES) {
    if (id === "home_dry") continue;
    const v = id === "left_shelter" ? c.left_shelter + c.left_elsewhere : id === "left_elsewhere" ? 0 : c[id];
    if (v > top) { top = v; best = id; }
  }
  if (c.needs_rescue >= 1) return "needs_rescue";
  return best;
}

export function buildChain(input: ChainInput): Chain | { error: string } {
  const { grid, frames, people, country } = input;
  if (!frames.length || !people.blocks.length || !people.frame_hours.length) return { error: "The flood run has no time steps or no people to follow." };
  const endHour = people.frame_hours[people.frame_hours.length - 1];
  const domainKm2 = (grid.nx * grid.ny * grid.cell_m[0] * grid.cell_m[1]) / 1e6;
  const peakKm2 = Math.max(...frames.map((f) => f.flooded_km2 ?? 0));
  const plan = planBlocks(people, input.warning, country);
  const shelter = shelterShare(country);

  // 1. Flood.
  const links: Link[] = [{
    id: "flood", title: "The flood", basis: "modelled",
    says: `At its widest the water covers about ${n(peakKm2, 1)} km², with about ${n(people.people_in_blocks)} people living where it reaches 0.3 m or more.`,
    how: "Rain, river inflow and terrain run on a grid; people are a gridded population estimate laid over the depths.",
    figures: [{ label: "Widest flooded area", range: { low: peakKm2, value: peakKm2, high: peakKm2 }, unit: "km²" }, { label: "People where water reaches 0.3 m", range: { low: people.people_in_blocks, value: people.people_in_blocks, high: people.people_in_blocks }, unit: "people" }],
  }];

  // 2. Cropland under water.
  const lc = input.landCover;
  let cropKm2 = 0, wet: Range = { low: 0, value: 0, high: 0 };
  if (lc && lc.crop > 0) {
    cropKm2 = domainKm2 * lc.crop;
    const landKm2 = domainKm2 * Math.max(0.05, 1 - lc.water);
    const floodedShare = Math.min(1, peakKm2 / landKm2);
    const f = S.cropland_exposure_factor;
    const at = (k: number) => Math.min(cropKm2, cropKm2 * floodedShare * k);
    wet = sorted(at(f.low), at(f.value), at(f.high));
    links.push({
      id: "cropland", title: "Fields under water", basis: "mixed",
      says: `About ${n(wet.value, 1)} km² of the area's ${n(cropKm2, 1)} km² of cropland is under water at the peak (between ${n(wet.low, 1)} and ${n(wet.high, 1)}).`,
      how: "Cropland share comes from satellite land cover for the whole area. The share of land flooded is applied to it, raised by an assumed factor because fields lie on low ground.",
      figures: [{ label: "Cropland under water", range: wet, unit: "km²" }, { label: "Cropland in the area", range: { low: cropKm2, value: cropKm2, high: cropKm2 }, unit: "km²" }],
    });
  }

  // 3. Crop loss: the share of flooded ground that stays wet longer than rice survives.
  const blocksWet = plan.map((b) => wetHours(b, endHour) / 24);
  const longer = (days: number) => (blocksWet.length ? blocksWet.filter((d) => d > days).length / blocksWet.length : 0);
  const dies = S.rice_dies_after_days_under_water;
  // A hardier crop (more days) loses less, so the low loss pairs with the high day count.
  const lossShare = sorted(longer(dies.high), longer(dies.value), longer(dies.low));
  const lostKm2 = sorted(wet.low * lossShare.low, wet.value * lossShare.value, wet.high * lossShare.high);
  const harvestLostPct: Range = cropKm2 > 0 ? { low: round((lostKm2.low / cropKm2) * 100, 1), value: round((lostKm2.value / cropKm2) * 100, 1), high: round((lostKm2.high / cropKm2) * 100, 1) } : { low: 0, value: 0, high: 0 };
  if (cropKm2 > 0) {
    links.push({
      id: "crop_loss", title: "Harvest lost", basis: "mixed",
      says: `About ${n(lossShare.value * 100)}% of the flooded ground stays wet for more than ${n(dies.value)} days, long enough to kill a standing rice crop, so about ${n(harvestLostPct.value, 1)}% of the area's harvest is lost (between ${n(harvestLostPct.low, 1)}% and ${n(harvestLostPct.high, 1)}%).`,
      how: `How long each block stays wet comes from the flood run. Rice is taken to die after ${n(dies.value)} days fully under water (between ${n(dies.low)} and ${n(dies.high)} depending on the variety). The crop is treated as rice.`,
      figures: [{ label: "Harvest lost", range: harvestLostPct, unit: "%" }, { label: "Cropland lost", range: lostKm2, unit: "km²" }],
    });

    // 4. Price.
    const state = S.state_for_price_response[countryName(country)] ?? null;
    const p = priceRise(-harvestLostPct.value, state);
    if (p.ok) {
      const lo = priceRise(-harvestLostPct.low, state), hi = priceRise(-harvestLostPct.high, state);
      const pr: Range = sorted(lo.ok ? (lo.lowPct ?? lo.priceRisePct) : 0, p.priceRisePct, hi.ok ? (hi.highPct ?? hi.priceRisePct) : p.priceRisePct);
      links.push({
        id: "price", title: "Local rice price", basis: p.basis === "measured" ? "mixed" : "assumed",
        says: `A loss of that size points to a rice price about ${n(pr.value, 1)}% higher (between ${n(pr.low, 1)}% and ${n(pr.high, 1)}%).`,
        how: p.basis === "measured"
          ? `Price rise per one percent of harvest lost (${n(p.passThrough, 2)}) is fitted to Indian state prices and applied to ${state}. It describes a state's own harvest, so a flood in one district moves the state price less than this unless trade into the district is cut.`
          : `No fitted price response exists for this country, so an assumed ${n(p.passThrough, 2)}% price rise per one percent of harvest lost is used.`,
        figures: [{ label: "Rice price rise", range: pr, unit: "%" }],
      });
    }
  }

  // 5 and 6. People through time, and food access at the worst step.
  const stock = S.household_food_stock_days;
  const timeline = people.frame_hours.map((hour) => {
    const counts = zero();
    for (const b of plan) {
      const c = blockCounts(b, hour, shelter, stock.value);
      for (const { id } of PERSON_STATES) counts[id] += c[id];
    }
    return { hour, counts };
  });
  const shortAt = (days: number) => Math.max(...people.frame_hours.map((hour) => plan.reduce((s, b) => s + blockCounts(b, hour, shelter, days).cut_off_short_of_food, 0)));
  const short = sorted(shortAt(stock.high), shortAt(stock.value), shortAt(stock.low));
  const worst = timeline.reduce((a, t) => (t.counts.cut_off_short_of_food > a.counts.cut_off_short_of_food ? t : a), timeline[0]);
  const cutOffPeak = Math.max(...timeline.map((t) => t.counts.cut_off_with_food + t.counts.cut_off_short_of_food + t.counts.needs_rescue));
  const medianWetDays = [...blocksWet].sort((a, b) => a - b)[Math.floor(blocksWet.length / 2)] ?? 0;
  const access = foodAccess({ peopleInWater: Math.round(cutOffPeak), daysCutOff: Math.max(1, Math.round(medianWetDays)) });
  const grain = "error" in access ? null : access.everyoneTonnes;
  links.push({
    id: "access", title: "Food within reach", basis: "mixed",
    says: `At the worst point about ${n(cutOffPeak)} people are cut off by water. Blocks stay wet for about ${n(medianWetDays, 1)} days at the middle of the range${grain !== null ? `, and feeding everyone cut off for that time takes about ${n(grain, 1)} tonnes of grain` : ""}.`,
    how: "People cut off are those still at home in water or upstairs. Grain is the public ration of 5 kg a person a month, applied to everyone cut off for the days their block is wet.",
    figures: [{ label: "People cut off at the worst point", range: { low: cutOffPeak, value: cutOffPeak, high: cutOffPeak }, unit: "people" }, ...(grain !== null ? [{ label: "Grain to feed them", range: { low: grain, value: grain, high: grain }, unit: "tonnes" }] : [])],
  });
  const last = timeline[timeline.length - 1].counts;
  const leftPeak = Math.max(...timeline.map((t) => t.counts.left_shelter + t.counts.left_elsewhere));
  const rescuePeak = Math.max(...timeline.map((t) => t.counts.needs_rescue));
  links.push({
    id: "people", title: "What people do", basis: "mixed",
    says: `About ${n(leftPeak)} people leave, ${n(leftPeak * shelter)} of them to public shelters. About ${n(short.value)} people run short of food at home (between ${n(short.low)} and ${n(short.high)}), and about ${n(rescuePeak)} need rescue at the worst point.`,
    how: `Leaving, wading out, going upstairs and needing rescue come from the flood people model. A household is taken to run short once it has been cut off for more than ${n(stock.value)} days (between ${n(stock.low)} and ${n(stock.high)}), which is an assumption.`,
    figures: [{ label: "People who leave", range: { low: leftPeak, value: leftPeak, high: leftPeak }, unit: "people" }, { label: "People short of food at the worst point", range: short, unit: "people" }, { label: "People needing rescue at the worst point", range: { low: rescuePeak, value: rescuePeak, high: rescuePeak }, unit: "people" }, { label: "Still away at the end", range: { low: last.left_shelter + last.left_elsewhere, value: last.left_shelter + last.left_elsewhere, high: last.left_shelter + last.left_elsewhere }, unit: "people" }],
  });

  const facts = links.flatMap((l) => l.figures.flatMap((f) => [f.range.low, f.range.value, f.range.high])).concat([leftPeak * shelter, lossShare.value * 100, dies.low, dies.value, dies.high, stock.low, stock.value, stock.high, medianWetDays, 0.3, 5]);
  return {
    links, timeline,
    worstFoodStep: worst.counts.cut_off_short_of_food >= 1 ? { hour: worst.hour, people: worst.counts.cut_off_short_of_food } : null,
    models: [
      { name: "Flood", method: "Shallow-water flow on a terrain grid, driven by rain and river inflow", checkedAgainst: "Satellite flood maps and river gauges for the same event" },
      { name: "People in the flood", method: "Shares who leave, wade out, go upstairs or need rescue, by warning lead time and water depth", checkedAgainst: "Reported evacuation, shelter and rescue counts for the two floods" },
      { name: "Crop loss", method: "Days each block stays under water against how long rice survives submerged", checkedAgainst: "Not checked: no local crop-loss figure was found" },
      { name: "Price response", method: "Regression of state cereal prices on harvest shortfalls", checkedAgainst: "Held-out years of Indian state prices" },
      { name: "Food access", method: "Ration entitlement applied to people cut off and days cut off", checkedAgainst: "Not checked: it is arithmetic on the flood model's exposure" },
    ],
    facts: facts.map((x) => round(x, 2)),
  };
}

/** A plain account of the chain built only from its own sentences, used when no model is available. */
export function plainAccount(chain: Chain): string {
  return chain.links.map((l) => l.says).join(" ");
}
