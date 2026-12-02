// What people in the flooded blocks do, hour by hour, under a warning.
//
// The flood model gives, for each block of homes, the hour the water reaches the door (0.3 m), the
// hour it becomes too deep to walk through (0.5 m), the hour the ground floor is unusable (1.0 m)
// and the hour it drains. This file moves the people in each block between five states:
//
//   home, dry      before the water arrives
//   away           left before the water (because a warning reached them) or walked out through it
//   home, in water staying in a home with under 1 m of water
//   upstairs       1 m or more at the door, waiting on an upper floor, cut off
//   needs rescue   1 m or more at the door and no upper floor
//
// The lever is the warning: when it goes out and how many people it reaches. Response rates are in
// data/assumptions/flood_people.json. Pure arithmetic: no disk, no network.

import assumptions from "@/data/assumptions/flood_people.json";

export interface PeopleFile {
  kind: string;
  block_m: number;
  frame_hours: number[];
  start_local: string;
  people_in_domain: number;
  people_in_blocks: number;
  /** [lng, lat, people, hour 0.3 m, hour 0.5 m, share reaching 0.5 m, hour 1.0 m, share reaching 1.0 m, hour back below 0.3 m, peak depth] */
  blocks: [number, number, number, number, number | null, number, number | null, number, number | null, number][];
}

export type ChannelId = "none" | "broadcast" | "phone" | "door";
export const CHANNELS = (["none", "broadcast", "phone", "door"] as const).map((id) => ({ id, label: assumptions.channels[id].label, reach: assumptions.channels[id].reach }));

export interface Warning {
  channel: ChannelId;
  /** Hour (from the first frame) the warning goes out. */
  issuedAtHour: number;
}

export interface PeopleState {
  homeDry: number;
  away: number;
  homeInWater: number;
  upstairs: number;
  needsRescue: number;
}

export interface BlockPlan {
  lng: number;
  lat: number;
  people: number;
  peakDepthM: number;
  /** Shares of the block's people. */
  early: number;
  waded: number;
  upstairs: number;
  rescue: number;
  t03: number;
  t05: number | null;
  t10: number | null;
  tDry: number | null;
  issuedAt: number | null;
}

/** Flood files name a country by code; the settings name it in full. */
const COUNTRY_NAMES: Record<string, string> = { TH: "Thailand", IN: "India", SG: "Singapore", VN: "Vietnam" };
export const countryName = (country: string): string => COUNTRY_NAMES[country] ?? country;

const upperFloorShare = (country: string): number => {
  const t = assumptions.upper_floor_share as Record<string, number | string>;
  const v = t[countryName(country)] ?? t.DEFAULT;
  return typeof v === "number" ? v : 0.5;
};

/** The hour by which the given share of flooded people have water at the door. */
export function arrivalHour(file: PeopleFile, share: number): number {
  const rows = file.blocks.map((b) => [b[3], b[2]] as const).sort((a, b) => a[0] - b[0]);
  const total = rows.reduce((s, r) => s + r[1], 0);
  let acc = 0;
  for (const [h, p] of rows) {
    acc += p;
    if (acc >= share * total) return h;
  }
  return rows.length ? rows[rows.length - 1][0] : 0;
}

/** What each block's people end up doing, as shares of the block. */
/** A setting that differs by country: the country's own value, or the general one. */
const byCountry = (table: unknown, country: string): number => {
  if (typeof table === "number") return table;
  const t = table as Record<string, number | string>;
  const v = t[countryName(country)] ?? t.DEFAULT;
  return typeof v === "number" ? v : 0;
};

export function planBlocks(file: PeopleFile, warning: Warning, country: string): BlockPlan[] {
  // An unknown channel reaches nobody, and a warning with no usable time gives no lead.
  const reach = Number.isFinite(warning.issuedAtHour) ? assumptions.channels[warning.channel]?.reach ?? 0 : 0;
  const r = assumptions.response;
  const s = assumptions.self_evacuation;
  const up = upperFloorShare(country);
  return file.blocks.map(([lng, lat, people, t03, t05, s05, t10, s10, tDry, peak]) => {
    const lead = reach > 0 ? Math.max(0, t03 - warning.issuedAtHour) : 0;
    const early = reach * r.max_share_leaving_when_warned * (1 - Math.exp(-lead / r.lead_time_scale_hours));
    const left = 1 - early;
    // Walking out is possible only while the water is under 0.5 m. Where it never gets that deep
    // people can leave at any time but have less reason to: they are counted as staying.
    const window = t05 === null ? 0 : Math.max(0, t05 - t03);
    // Only people with no floor above the water walk out through it; those who have one wait there.
    const waded = left * s05 * (1 - up) * byCountry(s.max_share_wading_out, country) * (1 - Math.exp(-window / s.time_scale_hours));
    const trapped = Math.max(0, left * s10 - waded * (s05 > 0 ? s10 / s05 : 0));
    return { lng, lat, people, peakDepthM: peak, early, waded, upstairs: trapped * up, rescue: trapped * (1 - up), t03, t05, t10, tDry, issuedAt: reach > 0 ? warning.issuedAtHour : null };
  });
}

const ramp = (t: number, from: number, to: number): number => (t <= from ? 0 : t >= to ? 1 : (t - from) / Math.max(to - from, 1e-9));

/** The block's people by state at one hour. */
export function blockStateAt(b: BlockPlan, hour: number): PeopleState {
  const earlyGone = b.issuedAt === null || b.early === 0 ? 0 : b.early * (b.issuedAt >= b.t03 ? 0 : ramp(hour, b.issuedAt, b.t03));
  if (hour < b.t03) return { homeDry: b.people * (1 - earlyGone), away: b.people * earlyGone, homeInWater: 0, upstairs: 0, needsRescue: 0 };
  // After the water has drained, the people who stayed are home and dry again; those who left are still counted away.
  const drained = b.tDry !== null && hour >= b.tDry;
  const wadedGone = b.waded * (b.t05 === null ? 0 : ramp(hour, b.t03, b.t05));
  const deep = b.t10 !== null && hour >= b.t10 && !drained;
  const away = b.early + wadedGone;
  const upstairs = deep ? b.upstairs : 0;
  const rescue = deep ? b.rescue : 0;
  const rest = Math.max(0, 1 - away - upstairs - rescue);
  return {
    homeDry: drained ? b.people * rest : 0,
    away: b.people * away,
    homeInWater: drained ? 0 : b.people * rest,
    upstairs: b.people * upstairs,
    needsRescue: b.people * rescue,
  };
}

export function stateAt(plan: BlockPlan[], hour: number): PeopleState {
  const out: PeopleState = { homeDry: 0, away: 0, homeInWater: 0, upstairs: 0, needsRescue: 0 };
  for (const b of plan) {
    const s = blockStateAt(b, hour);
    out.homeDry += s.homeDry;
    out.away += s.away;
    out.homeInWater += s.homeInWater;
    out.upstairs += s.upstairs;
    out.needsRescue += s.needsRescue;
  }
  return out;
}

export interface PeopleOutcome {
  people: number;
  leftBeforeWater: number;
  walkedOutThroughWater: number;
  stayedInWater: number;
  upstairs: number;
  needsRescue: number;
  /** Most people needing rescue at one time, and the hour it happens. */
  peakRescue: number;
  peakRescueHour: number | null;
  boatTrips: number;
  shelterPlaces: number;
}

/** Totals over the whole flood for one warning. */
export function peopleOutcome(file: PeopleFile, warning: Warning, country: string): PeopleOutcome {
  const plan = planBlocks(file, warning, country);
  let people = 0, early = 0, waded = 0, upstairs = 0, rescue = 0;
  for (const b of plan) {
    people += b.people;
    early += b.people * b.early;
    waded += b.people * b.waded;
    upstairs += b.people * b.upstairs;
    rescue += b.people * b.rescue;
  }
  let peakRescue = 0;
  let peakRescueHour: number | null = null;
  for (const h of file.frame_hours) {
    const n = stateAt(plan, h).needsRescue;
    if (n > peakRescue) {
      peakRescue = n;
      peakRescueHour = h;
    }
  }
  return {
    people,
    leftBeforeWater: early,
    walkedOutThroughWater: waded,
    stayedInWater: Math.max(0, people - early - waded - upstairs - rescue),
    upstairs,
    needsRescue: rescue,
    peakRescue,
    peakRescueHour,
    boatTrips: Math.ceil(rescue / assumptions.people_per_boat_trip),
    // People brought out by boat need somewhere to go as much as people who left on their own.
    shelterPlaces: Math.round((early + waded + rescue) * byCountry(assumptions.share_of_evacuees_using_public_shelter, country)),
  };
}

export const validPeopleFile = (v: unknown): v is PeopleFile => {
  const f = v as PeopleFile;
  return !!f && Array.isArray(f.blocks) && Array.isArray(f.frame_hours) && f.blocks.every((b) => Array.isArray(b) && b.length === 10 && typeof b[2] === "number" && typeof b[3] === "number");
};
