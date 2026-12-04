// The words for maps outside the planning workspace (flood, food, travel, charging). Each page
// builds a `MapWords` from the same state its map is drawn from; components/next/MapInWords.tsx
// renders it. Pure functions, so the wording is checked without a browser.

export interface MapWordsItem {
  id: string;
  label: string;
  detail?: string;
  /** True when choosing this item does something on the page (it is then drawn as a button). */
  selectable?: boolean;
  selected?: boolean;
}

export interface MapWords {
  /** One or two sentences: what the map shows now. */
  summary: string;
  itemsTitle?: string;
  items: MapWordsItem[];
  /** Items that exist beyond the ones listed. */
  more?: number;
  facts?: { name: string; value: string }[];
  note?: string;
}

const n0 = (v: number) => Math.round(v).toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${n0(n)} ${n === 1 ? one : many}`;

/** Keep the first `max` items and count the rest. */
export function capped<T>(items: T[], max: number): { shown: T[]; more: number } {
  return { shown: items.slice(0, max), more: Math.max(0, items.length - max) };
}

/** What a screen reader hears when the map changes: the summary, once, and only when it differs. */
export function mapAnnouncement(before: string | null, now: string): string | null {
  return before !== null && before !== now && now ? `Map updated. ${now}` : null;
}

export function floodWords(input: { summary: string; points: { id: string; tooltip: string }[]; floodedKm2?: number | null; max?: number }): MapWords {
  const { shown, more } = capped(input.points, input.max ?? 24);
  return {
    summary: input.summary,
    itemsTitle: shown.length ? "Points drawn on the map" : undefined,
    items: shown.map((p) => ({ id: p.id, label: p.tooltip })),
    more,
    facts: typeof input.floodedKm2 === "number" ? [{ name: "Flooded at this time step", value: `${input.floodedKm2.toFixed(2)} square kilometres` }] : undefined,
    note: "Depths and extents are modelled from rain, river inflow and terrain. They describe a past flood and are not a forecast.",
  };
}

export function foodWords(input: {
  districts: number;
  colourBy: string;
  scenario: string;
  totalCutting?: number | null;
  top: { lgd: number; name: string; state: string; cutting: number }[];
  selectedLgd: number | null;
  selectedName?: string | null;
  max?: number;
}): MapWords {
  const { shown, more } = capped(input.top, input.max ?? 10);
  return {
    summary: `Map of India with ${plural(input.districts, "district")}, one dot each, coloured by ${input.colourBy}. Case: ${input.scenario}.${input.selectedName ? ` Chosen district: ${input.selectedName}.` : " No district is chosen."}`,
    itemsTitle: shown.length ? "Districts with the most people cutting meals, before any decision" : undefined,
    items: shown.map((r, i) => ({ id: String(r.lgd), label: `${i + 1}. ${r.name}, ${r.state}`, detail: `About ${n0(r.cutting)} people cutting meals.`, selectable: true, selected: r.lgd === input.selectedLgd })),
    more,
    facts: typeof input.totalCutting === "number" ? [{ name: "People cutting meals across all districts", value: n0(input.totalCutting) }] : undefined,
    note: "Modelled, not measured. Any district can also be chosen from the search box below the map.",
  };
}

export function travelWords(input: { city: string; modes: { label: string; beforeTrips: number; afterTrips: number }[]; tripsLeavingPrivate?: number; co2Tonnes?: number }): MapWords {
  const moved = input.modes.filter((m) => Math.abs(m.afterTrips - m.beforeTrips) >= 1);
  return {
    summary: `Map of ${input.city}. Each dot stands for a share of daily trips, coloured by how the trip is made. ${moved.length ? `With the change, ${plural(moved.length, "mode")} gain or lose trips.` : "No change is set, so the dots show travel today."}`,
    itemsTitle: "Trips a day by mode",
    items: input.modes.map((m) => {
      const d = m.afterTrips - m.beforeTrips;
      return { id: m.label, label: m.label, detail: `${n0(m.afterTrips)} with the change, ${n0(m.beforeTrips)} today${Math.abs(d) >= 1 ? ` (${d > 0 ? "up" : "down"} ${n0(Math.abs(d))})` : " (no change)"}.` };
    }),
    facts: [
      ...(typeof input.tripsLeavingPrivate === "number" ? [{ name: "Car and motorcycle trips a day", value: `${input.tripsLeavingPrivate >= 0 ? "down" : "up"} ${n0(Math.abs(input.tripsLeavingPrivate))}` }] : []),
      ...(typeof input.co2Tonnes === "number" ? [{ name: "CO2 a year", value: `${input.co2Tonnes >= 0 ? "down" : "up"} ${n0(Math.abs(input.co2Tonnes))} tonnes` }] : []),
    ],
    note: "Modelled. Dots are placed across the city to show shares, not where each trip starts.",
  };
}

export function chargingWords(input: {
  existing: number;
  candidates: { id: string; name: string; district: string; capexUsd: number; dailyEvs: number }[];
  chosenIds: ReadonlySet<string>;
  selectedId: string | null;
  remainingBudgetUsd: number;
  max?: number;
}): MapWords {
  // Chosen sites first, so the list always shows what the plan holds.
  const ordered = [...input.candidates].sort((a, b) => Number(input.chosenIds.has(b.id)) - Number(input.chosenIds.has(a.id)));
  const { shown, more } = capped(ordered, input.max ?? 30);
  return {
    summary: `Map of Hanoi with ${plural(input.existing, "existing charging site")} and ${plural(input.candidates.length, "candidate site")}. ${plural(input.chosenIds.size, "candidate")} chosen. US$${n0(input.remainingBudgetUsd)} of the budget is left.`,
    itemsTitle: shown.length ? "Candidate sites" : undefined,
    items: shown.map((s) => ({ id: s.id, label: `${s.name}, ${s.district}`, detail: `${input.chosenIds.has(s.id) ? "Chosen. " : ""}Costs US$${n0(s.capexUsd)}; about ${n0(s.dailyEvs)} vehicles a day.`, selectable: true, selected: s.id === input.selectedId })),
    more,
    note: "Choosing a site here opens its analysis, the same as clicking it on the map. Figures are modelled.",
  };
}
