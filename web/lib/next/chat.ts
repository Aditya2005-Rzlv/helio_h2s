// Chat editing — "tools" a language model (or the keyword reader) may call to change the plan.
// The model only CHOOSES a tool and its arguments. Code here finds the place, builds the change,
// computes its size and cost, and refuses anything that does not validate. Every edit is a new
// plan state, so undo/redo is just stepping through history.

import type { WorldModifier } from "@/lib/compass/world/types";
import { buildModifier, SHOCK_PRESETS } from "@/lib/compass/flow/scenario";
import { FARE_PCT_LIMITS, KIND_META, KIND_PRESETS, buildFareChange, buildKindModifier, costOnlyBuildTonnes, kindOf, type ModifierKind } from "./kinds";
import { geometryCentre, lineAt, squareAt, measure, moveTo, scaleGeometry, translate, distM, headingDeg, type LngLat } from "./geo";

// ---- Vocabulary ------------------------------------------------------------------------------

/** Kinds built from the engine's existing capability presets. */
const KIND_CAPS: Partial<Record<ModifierKind, string[]>> = {
  trees: ["adds_shade"],
  cycle_lane: ["allows_cycling"],
  covered_walkway: ["rain_protection", "walk_link"],
  walk_link: ["walk_link"],
  car_free: ["restricts_cars"],
  bus_priority: ["better_bus"],
  link_bridge: ["faster_cycle", "walk_link"],
  solar: ["solar_canopy"],
  ev_charging: ["ev_charging"],
  battery: ["battery"],
};

export const ADDABLE_KINDS = [...(Object.keys(KIND_CAPS) as ModifierKind[]), ...KIND_PRESETS.map((p) => p.kind)];

type Shape = "point" | "line" | "zone";
const DEFAULT_SHAPE: Record<string, Shape> = {
  trees: "line", cycle_lane: "line", covered_walkway: "line", walk_link: "line", car_free: "line", bus_priority: "line",
  link_bridge: "line", road_to_green: "line", solar: "point", ev_charging: "point", battery: "point", bus_stop: "point",
  mobility_hub: "point", mrt_station: "point", congestion_zone: "zone", fare_change: "zone", rooftop_farm: "zone", new_road: "line",
};
const DEFAULT_LENGTH: Record<string, number> = { link_bridge: 60, covered_walkway: 200 };
/** Side of a zone in metres when none is given. A rooftop farm is roof-sized, not district-sized. */
const DEFAULT_SIDE: Record<string, number> = { rooftop_farm: 30, fare_change: 5000 };

/** Words people use for each kind, most specific first. Matched phrases are consumed. */
const KIND_WORDS: [ModifierKind, string[]][] = [
  ["mrt_station", ["mrt station", "train station", "metro station", "rail station", "new station"]],
  ["fare_change", ["bus and train fares", "bus and rail fares", "public transport fares", "transit fares", "bus fares", "bus fare", "train fares", "train fare", "mrt fares", "mrt fare", "bus prices", "bus price", "train prices", "ticket prices", "ticket price", "fares", "fare"]],
  ["bus_stop", ["bus stop", "bus shelter"]],
  ["mobility_hub", ["mobility hub", "bike share", "bike-share", "bikeshare", "bike hub"]],
  ["congestion_zone", ["congestion pricing", "congestion charge", "congestion zone", "congestion", "erp", "road pricing", "cordon", "toll zone"]],
  ["road_to_green", ["road to green", "green street", "road diet", "greenway"]],
  // Only phrases that say the road is new: a bare "road" or "street" names an existing one.
  ["new_road", ["new road", "new street", "new link road", "link road", "access road", "road link", "bypass"]],
  ["covered_walkway", ["covered walkway", "sheltered walkway", "covered link", "covered path", "linkway", "shelter"]],
  ["link_bridge", ["link bridge", "footbridge", "bridge", "overpass", "underpass"]],
  ["cycle_lane", ["cycle lane", "cycling lane", "cycle path", "cycling path", "bike lane", "bike path", "cycleway", "pcn", "cycling", "cycle", "bicycle", "bike"]],
  ["bus_priority", ["bus lane", "bus priority", "better bus", "more buses", "bus frequency", "bus service", "bus"]],
  ["ev_charging", ["ev charging", "ev charger", "ev hub", "charging hub", "charging point", "chargers", "charger", "charging"]],
  ["battery", ["battery", "batteries", "energy storage", "bess"]],
  ["solar", ["solar farm", "solar canopy", "solar panels", "solar", "photovoltaic", "pv"]],
  ["rooftop_farm", ["rooftop farm", "roof farm", "rooftop garden", "roof garden", "urban farm", "vegetable farm", "vegetable garden", "food garden", "farming", "farm"]],
  ["trees", ["shade trees", "trees", "tree", "shade", "planting", "greenery", "green corridor"]],
  ["car_free", ["car-free", "car free", "car-light", "pedestrianise", "pedestrianize", "close the road", "no cars"]],
  ["walk_link", ["walking link", "footpath", "walkway", "pavement", "sidewalk", "walking path", "path"]],
];

const SHOCK_WORDS: [string, string[]][] = [
  ["heatwave", ["heatwave", "heat wave"]],
  ["haze", ["haze", "smoke"]],
  ["oil", ["oil price", "oil spike", "oil shock", "fuel price", "petrol price"]],
  ["pandemic", ["pandemic", "lockdown", "covid"]],
  ["rain", ["monsoon", "heavy rain", "rainstorm", "storms"]],
  ["grid", ["grid carbon", "grid spike", "dirty grid"]],
  ["mrt_loop", ["circle line", "mrt loop", "loop closes"]],
];

// ---- Tool calls ------------------------------------------------------------------------------

export type ToolName =
  | "add_change" | "move_change" | "resize_change" | "update_change" | "remove_change"
  | "add_shock" | "remove_shock" | "set_view" | "undo" | "redo" | "clear_plan";

export interface ToolCall {
  name: ToolName;
  args: Record<string, any>;
}

/** Function declarations in the shape Gemini's function calling expects. */
export const TOOL_DECLARATIONS = [
  {
    name: "add_change",
    description: "Add one new change to the plan. Code finds the place and computes its size and cost.",
    parameters: {
      type: "OBJECT",
      properties: {
        kind: { type: "STRING", enum: ADDABLE_KINDS, description: "What to add." },
        also: { type: "ARRAY", items: { type: "STRING", enum: Object.keys(KIND_CAPS) }, description: "Extra functions combined into the same object, e.g. solar on a covered walkway." },
        where: { type: "STRING", description: "Name of a station, bus stop or existing change to put it at; or 'selected' or 'centre'." },
        from: { type: "STRING", description: "For a route: the place it starts." },
        to: { type: "STRING", description: "For a route: the place it ends." },
        shape: { type: "STRING", enum: ["point", "line", "zone"] },
        lengthM: { type: "NUMBER", description: "Length of a line, or side of a zone, in metres." },
        builtYear: { type: "INTEGER", description: "Year it opens (2026–2036)." },
        percent: { type: "NUMBER", description: "For a fare change only: percent change in bus and rail fares, negative for a cut (−70 to 100)." },
        label: { type: "STRING" },
      },
      required: ["kind"],
    },
  },
  {
    name: "move_change",
    description: "Move an existing change to a named place, or by a distance.",
    parameters: {
      type: "OBJECT",
      properties: {
        target: { type: "STRING", description: "Which change: its id, its name, its kind (e.g. 'the cycle lane'), 'selected' or 'last'." },
        to: { type: "STRING", description: "Place name to move it to." },
        eastM: { type: "NUMBER" },
        northM: { type: "NUMBER" },
      },
      required: ["target"],
    },
  },
  {
    name: "resize_change",
    description: "Make a line or zone longer/shorter/bigger/smaller.",
    parameters: {
      type: "OBJECT",
      properties: { target: { type: "STRING" }, factor: { type: "NUMBER", description: "2 = twice as long." }, lengthM: { type: "NUMBER", description: "New length in metres (lines only)." } },
      required: ["target"],
    },
  },
  {
    name: "update_change",
    description: "Change the opening year or the name of an existing change.",
    parameters: { type: "OBJECT", properties: { target: { type: "STRING" }, builtYear: { type: "INTEGER" }, label: { type: "STRING" } }, required: ["target"] },
  },
  { name: "remove_change", description: "Remove an existing change from the plan.", parameters: { type: "OBJECT", properties: { target: { type: "STRING" } }, required: ["target"] } },
  {
    name: "add_shock",
    description: "Stress-test the plan with an outside event.",
    parameters: { type: "OBJECT", properties: { type: { type: "STRING", enum: SHOCK_WORDS.map((s) => s[0]) }, startYear: { type: "INTEGER" } }, required: ["type"] },
  },
  { name: "remove_shock", description: "Remove an outside event.", parameters: { type: "OBJECT", properties: { type: { type: "STRING", enum: SHOCK_WORDS.map((s) => s[0]) } }, required: ["type"] } },
  {
    name: "set_view",
    description: "Change what is shown: the year on the clock and/or where the camera looks.",
    parameters: { type: "OBJECT", properties: { year: { type: "INTEGER" }, lookAt: { type: "STRING", description: "A place or change name." } } },
  },
  { name: "undo", description: "Undo the last edit.", parameters: { type: "OBJECT", properties: {} } },
  { name: "redo", description: "Redo the edit that was undone.", parameters: { type: "OBJECT", properties: {} } },
  { name: "clear_plan", description: "Remove every change and event.", parameters: { type: "OBJECT", properties: {} } },
];

const TOOL_NAMES = new Set(TOOL_DECLARATIONS.map((t) => t.name));

// ---- Context & state -------------------------------------------------------------------------

export interface Place {
  name: string;
  type: "station" | "bus_stop" | "change" | "building" | "centre";
  pos: LngLat;
}

export interface ChatContext {
  areaName: string;
  areaCentre: LngLat;
  /** Stations and bus stops in the area (from the LTA world). */
  places: Place[];
  selectedBuilding?: LngLat | null;
  startYear: number;
  endYear: number;
  /** Money formatter for messages (the workspace's currency). */
  money: (usd: number) => string;
  /** Allow the speculative MRT station preset. */
  allowSpeculative?: boolean;
  /** Named buildings in the area. A roof change named after one is placed on that building. */
  buildings?: Place[];
  /**
   * Placement screen for a new change: may return the change with a street path or kerb position,
   * and says whether it can be built where it was put. A blocked change is not added.
   */
  placement?: (mod: WorldModifier, plan: WorldModifier[]) => { modifier: WorldModifier; status: "ok" | "warning" | "blocked"; line: string };
}

export interface ChatShock {
  presetId: string;
  startYear: number;
  custom?: any;
}

export interface ChatState {
  modifiers: WorldModifier[];
  shocks: ChatShock[];
  year: number;
  selectedId: string | null;
}

export type CallOutcome =
  | { type: "state"; state: ChatState; message: string; lookAt?: LngLat }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "error"; message: string; at?: LngLat };

// ---- Finding places and changes --------------------------------------------------------------

/** Changes that sit on a roof: a place name is matched to a building first. */
const ROOF_KINDS = new Set<string>(["solar", "rooftop_farm"]);

const STOP = new Set(["the", "a", "an", "at", "to", "of", "near", "by", "next", "beside", "outside", "in", "on", "mrt", "station", "stn", "bus", "stop", "interchange", "int", "my", "new", "existing"]);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
const tokens = (s: string) => norm(s).split(" ").filter((t) => t && !STOP.has(t));

function score(query: string, name: string): number {
  const q = tokens(query), n = tokens(name);
  if (!q.length || !n.length) return 0;
  if (norm(query) === norm(name)) return 3;
  const hit = q.filter((t) => n.some((x) => x === t || (t.length >= 4 && (x.startsWith(t) || t.startsWith(x))))).length;
  if (hit < q.length) return 0; // every meaningful word of the request must be in the name
  return 1 + hit / n.length;
}

/** Find a named place. Stations win ties when the request says "MRT"/"station". */
export function resolvePlace(query: string, state: ChatState, ctx: ChatContext, prefer?: Place["type"]): { place: Place } | { error: string } {
  const q = norm(query);
  if (!q) return { error: "No place was given." };
  if (/^(centre|center|middle|the centre|the center|town centre|here)$/.test(q)) return { place: { name: `${ctx.areaName} centre`, type: "centre", pos: ctx.areaCentre } };
  if (/^(selected|selection|the selected building|this building|that building|the building)$/.test(q)) {
    if (ctx.selectedBuilding) return { place: { name: "the selected building", type: "building", pos: ctx.selectedBuilding } };
    const sel = state.modifiers.find((m) => m.id === state.selectedId);
    if (sel) return { place: { name: sel.label, type: "change", pos: geometryCentre(sel.geometry) } };
    return { error: "Nothing is selected. Click a building or a change on the map first, or name a station or bus stop." };
  }
  const wantsStation = /\b(mrt|station|stn|lrt)\b/.test(q);
  const wantsStop = /\bbus (stop|interchange)\b/.test(q);
  // "the bus interchange", "the MRT station": no name at all, so take the one nearest the area centre.
  if (!tokens(query).length && (wantsStation || wantsStop)) {
    const interchange = /\b(interchange|int)\b/.test(q);
    let pool = ctx.places.filter((p) => p.type === (wantsStation ? "station" : "bus_stop"));
    if (interchange) pool = pool.filter((p) => /\b(int|interchange)\b/i.test(p.name));
    const d2 = (p: Place) => (p.pos[0] - ctx.areaCentre[0]) ** 2 + (p.pos[1] - ctx.areaCentre[1]) ** 2;
    const nearest = pool.sort((a, b) => d2(a) - d2(b))[0];
    if (nearest) return { place: nearest };
  }
  const changes: Place[] = state.modifiers.map((m) => ({ name: m.label, type: "change", pos: geometryCentre(m.geometry) }));
  let best: Place | null = null, bestScore = 0;
  for (const p of [...ctx.places, ...(ctx.buildings ?? []), ...changes]) {
    let s = score(query, p.name);
    if (!s) continue;
    if (prefer && p.type === prefer) s += 1;
    if (wantsStation && p.type === "station") s += 1;
    if (wantsStop && p.type === "bus_stop") s += 1;
    if (!wantsStation && !wantsStop && p.type === "station") s += 0.25;
    if (s > bestScore) [best, bestScore] = [p, s];
  }
  if (best) return { place: best };
  const sample = ctx.places.filter((p) => p.type === "station").slice(0, 4).map((p) => p.name);
  return { error: `I couldn't find "${query.trim()}" in ${ctx.areaName}.${sample.length ? ` Places I know include ${sample.join(", ")}.` : ""} You can also click a building and say "here".` };
}

/** Which kind a phrase is talking about (first, most specific match). */
export function kindsInText(text: string): ModifierKind[] {
  let t = ` ${norm(text)} `;
  const out: ModifierKind[] = [];
  for (const [kind, words] of KIND_WORDS)
    for (const w of words) {
      const re = new RegExp(`(?<![a-z])${w.replace(/[-\s]/g, "[-\\s]?")}s?(?![a-z])`);
      if (re.test(t)) {
        if (!out.includes(kind)) out.push(kind);
        t = t.replace(re, " ");
      }
    }
  return out;
}

/** Find an existing change by id, name, kind, "selected" or "last". */
export function resolveTarget(ref: string, state: ChatState): { mod: WorldModifier; note?: string } | { error: string } {
  const mods = state.modifiers;
  if (!mods.length) return { error: "The plan is empty, so there is nothing to change yet." };
  const q = norm(ref ?? "");
  const byId = mods.find((m) => m.id === ref);
  if (byId) return { mod: byId };
  if (!q || /^(it|that|this|selected|the selected one|selection|that one|this one)$/.test(q)) {
    const sel = mods.find((m) => m.id === state.selectedId);
    return sel ? { mod: sel } : { mod: mods[mods.length - 1], note: "Nothing was selected, so I used the most recent change." };
  }
  if (/^(last|latest|newest|the last one|most recent|the last change)$/.test(q)) return { mod: mods[mods.length - 1] };
  if (/^(first|the first one|oldest)$/.test(q)) return { mod: mods[0] };
  let best: WorldModifier | null = null, bs = 0;
  for (const m of mods) {
    const s = score(ref, m.label);
    if (s > bs) [best, bs] = [m, s];
  }
  if (best) return { mod: best };
  const kinds = kindsInText(ref);
  for (const k of kinds) {
    const hits = mods.filter((m) => kindOf(m) === k || kindsInText(m.label).includes(k));
    if (hits.length === 1) return { mod: hits[0] };
    if (hits.length > 1) {
      const sel = hits.find((m) => m.id === state.selectedId);
      return { mod: sel ?? hits[hits.length - 1], note: `There are ${hits.length} changes of that kind; I used ${sel ? "the selected one" : "the most recent"}.` };
    }
  }
  return { error: `I couldn't find a change called "${ref}". The plan has: ${mods.slice(-5).map((m) => m.label).join("; ")}.` };
}

// ---- Applying a call -------------------------------------------------------------------------

const clampYear = (y: any, ctx: ChatContext): number | null => {
  const n = Math.round(Number(y));
  return Number.isFinite(n) && n >= ctx.startYear && n <= ctx.endYear ? n : null;
};

const sizeText = (m: WorldModifier) => {
  const t = measure(m.geometry).text;
  return t === "single site" ? "" : ` (${t})`;
};

const replace = (state: ChatState, mod: WorldModifier): ChatState => ({ ...state, modifiers: state.modifiers.map((m) => (m.id === mod.id ? mod : m)), selectedId: mod.id });

/** Costs that depend on length are recomputed after a resize; fixed-price presets keep theirs. */
function reprice(old: WorldModifier, next: WorldModifier): WorldModifier {
  const preset = KIND_PRESETS.find((p) => p.kind === next.kind);
  if (preset) {
    const capex = preset.capexUsd(next.geometry);
    return { ...next, economics: { ...next.economics, capexUsd: capex, annualOpexUsd: Math.round(capex * 0.02) } };
  }
  const a = measure(old.geometry), b = measure(next.geometry);
  const ratio = a.areaM2 > 0 ? b.areaM2 / a.areaM2 : a.lengthM > 0 ? b.lengthM / a.lengthM : 1;
  if (!Number.isFinite(ratio) || ratio === 1) return next;
  return { ...next, economics: { ...next.economics, capexUsd: Math.round(old.economics.capexUsd * ratio), annualOpexUsd: Math.round(old.economics.annualOpexUsd * ratio) } };
}

export function applyCall(call: ToolCall, state: ChatState, ctx: ChatContext): CallOutcome {
  const a = call.args ?? {};
  if (!TOOL_NAMES.has(call.name)) return { type: "error", message: `Unknown action "${call.name}".` };

  switch (call.name) {
    case "undo":
      return { type: "undo" };
    case "redo":
      return { type: "redo" };
    case "clear_plan":
      if (!state.modifiers.length && !state.shocks.length) return { type: "error", message: "The plan is already empty." };
      return { type: "state", state: { ...state, modifiers: [], shocks: [], selectedId: null }, message: "Cleared the plan. Say “undo” to bring it back." };

    case "add_change": {
      const kind = String(a.kind ?? "") as ModifierKind;
      if (!ADDABLE_KINDS.includes(kind)) return { type: "error", message: `I can't add "${a.kind}". I can add: ${ADDABLE_KINDS.map((k) => KIND_META[k].label.toLowerCase()).join(", ")}.` };
      const preset = KIND_PRESETS.find((p) => p.kind === kind);
      if (preset?.speculative && !ctx.allowSpeculative) return { type: "error", message: `${KIND_META[kind].label} is a speculative option and is switched off. Turn on “Speculative options” in the plan panel to try it.` };
      const year = a.builtYear == null ? Math.min(ctx.endYear, Math.max(ctx.startYear + 1, state.year)) : clampYear(a.builtYear, ctx);
      if (year == null) return { type: "error", message: `The opening year must be between ${ctx.startYear} and ${ctx.endYear}.` };
      if (state.modifiers.length >= 40) return { type: "error", message: "The plan already has 40 changes, the most one simulation takes." };

      let shape: Shape = ["point", "line", "zone"].includes(a.shape) ? a.shape : DEFAULT_SHAPE[kind] ?? "point";
      if (preset && !preset.geometry.includes(shape === "point" ? "Point" : shape === "line" ? "LineString" : "Polygon"))
        shape = preset.geometry[0] === "Point" ? "point" : preset.geometry[0] === "LineString" ? "line" : "zone";
      const len = Number(a.lengthM);
      if (a.lengthM != null && (!Number.isFinite(len) || len < 10 || len > 5000)) return { type: "error", message: "A length must be between 10 m and 5 km." };

      let geometry: WorldModifier["geometry"];
      let whereText: string;
      if (a.from && a.to) {
        const p = resolvePlace(String(a.from), state, ctx), q = resolvePlace(String(a.to), state, ctx);
        if ("error" in p) return { type: "error", message: p.error };
        if ("error" in q) return { type: "error", message: q.error };
        const d = distM(p.place.pos, q.place.pos);
        if (d < 10) return { type: "error", message: `"${a.from}" and "${a.to}" are the same place.` };
        if (d > 5000) return { type: "error", message: `${p.place.name} to ${q.place.name} is ${(d / 1000).toFixed(1)} km — too long for one change (5 km at most).` };
        geometry = shape === "point" ? { type: "Point", coordinates: p.place.pos } : { type: "LineString", coordinates: [p.place.pos, q.place.pos] };
        whereText = `from ${p.place.name} to ${q.place.name}`;
      } else {
        let centre: LngLat, name: string, assumed = false;
        const where = a.where ?? a.from ?? a.to;
        if (where) {
          const p = resolvePlace(String(where), state, ctx, ROOF_KINDS.has(kind) ? "building" : undefined);
          if ("error" in p) return { type: "error", message: p.error };
          [centre, name] = [p.place.pos, p.place.name];
        } else if (ctx.selectedBuilding) [centre, name] = [ctx.selectedBuilding, "the selected building"];
        else [centre, name, assumed] = [ctx.areaCentre, `${ctx.areaName} centre`, true];
        // Nudge repeats apart so two things added at the same place don't sit on top of each other.
        const clash = state.modifiers.filter((m) => distM(geometryCentre(m.geometry), centre) < 8).length;
        if (clash) centre = translate({ type: "Point", coordinates: centre }, 0, -28 * clash).coordinates as LngLat;
        const heading = Math.abs(headingDeg(centre, ctx.areaCentre)) < 0.01 ? 75 : headingDeg(centre, ctx.areaCentre) + 90;
        geometry = shape === "point" ? { type: "Point", coordinates: centre } : shape === "line" ? lineAt(centre, Number.isFinite(len) ? len : DEFAULT_LENGTH[kind] ?? 300, heading) : squareAt(centre, Number.isFinite(len) ? len : DEFAULT_SIDE[kind] ?? 400);
        whereText = kind === "fare_change" && assumed ? `for trips across ${ctx.areaName}` : `${shape === "point" ? "at" : "by"} ${name}${assumed ? " (no place was named — move it by saying where)" : ""}`;
      }

      let mod: WorldModifier;
      try {
        if (kind === "fare_change") {
          const pct = a.percent == null ? 10 : Number(a.percent);
          if (!Number.isFinite(pct) || pct === 0 || pct < FARE_PCT_LIMITS[0] || pct > FARE_PCT_LIMITS[1]) return { type: "error", message: `A fare change must be between ${FARE_PCT_LIMITS[0]}% and +${FARE_PCT_LIMITS[1]}%, and not zero.` };
          mod = buildFareChange(geometry, year, pct, a.label ? String(a.label).slice(0, 60) : undefined);
        } else if (preset) mod = buildKindModifier(kind, geometry, year, a.label ? String(a.label).slice(0, 60) : undefined);
        else {
          const also: string[] = Array.isArray(a.also) ? a.also : [];
          const caps = [...new Set([kind, ...also].flatMap((k) => KIND_CAPS[k as ModifierKind] ?? []))];
          const label = a.label ? String(a.label).slice(0, 60) : [kind, ...also.filter((k) => k !== kind && KIND_CAPS[k as ModifierKind])].map((k) => KIND_META[k as ModifierKind].label).join(" + ");
          mod = buildModifier({ geometry, capabilityIds: caps, costTier: "med", builtYear: year, label });
          if (!also.length) mod.kind = kind;
        }
      } catch (e: any) {
        return { type: "error", message: e?.message ?? String(e) };
      }
      let placementNote = "";
      if (ctx.placement) {
        const placed = ctx.placement(mod, state.modifiers);
        if (placed.status === "blocked") {
          // A refused road is told both ways it fails: where it runs, and what it costs the climate.
          const t = costOnlyBuildTonnes(mod);
          const wholeLife = t === null ? "" : ` It would also emit about ${Math.round(t).toLocaleString("en-SG")} tonnes of CO2 to build, and the model counts no carbon or heat saving from it. A bus stop, a cycle lane or a shaded walkway on the same corridor is counted as a saving.`;
          return { type: "error", message: `Not added: ${mod.label} ${whereText} cannot be built there. ${placed.line}${wholeLife}`, at: geometryCentre(mod.geometry) };
        }
        mod = placed.modifier;
        if (placed.status === "warning") placementNote = ` ${placed.line}`;
      }
      // Whole-life gate. A change the model counts no saving for, and which emits carbon to build,
      // is not added on request: the planner is told why. It can still be drawn by hand to cost it.
      const buildT = costOnlyBuildTonnes(mod);
      if (buildT !== null) {
        return {
          type: "error",
          message: `Not added: ${mod.label} ${whereText} would emit about ${Math.round(buildT).toLocaleString("en-SG")} tonnes of CO2 to build, and the model counts no carbon or heat saving from it. A bus stop, a cycle lane or a shaded walkway on the same corridor is counted as a saving. Draw the road by hand if you want it costed.`,
          at: geometryCentre(mod.geometry),
        };
      }
      const note = (preset ? ` ${preset.confidence === "speculative" ? "Speculative: " : "Assumption: "}${preset.assumption}` : "") + placementNote;
      return {
        type: "state",
        state: { ...state, modifiers: [...state.modifiers, mod], selectedId: mod.id },
        message: `Added ${mod.label}${sizeText(mod)} ${whereText}, opening ${year}, about ${ctx.money(mod.economics.capexUsd)}.${note}`,
        lookAt: geometryCentre(mod.geometry),
      };
    }

    case "move_change": {
      const t = resolveTarget(String(a.target ?? ""), state);
      if ("error" in t) return { type: "error", message: t.error };
      let geometry = t.mod.geometry, how: string;
      if (a.to) {
        const p = resolvePlace(String(a.to), { ...state, modifiers: state.modifiers.filter((m) => m.id !== t.mod.id) }, ctx);
        if ("error" in p) return { type: "error", message: p.error };
        geometry = moveTo(geometry, p.place.pos);
        how = `to ${p.place.name}`;
      } else {
        const e = Number(a.eastM ?? 0), n = Number(a.northM ?? 0);
        if (!Number.isFinite(e) || !Number.isFinite(n) || (e === 0 && n === 0)) return { type: "error", message: "Say where to move it: a place name, or a distance and direction." };
        if (Math.hypot(e, n) > 5000) return { type: "error", message: "That is more than 5 km — name the place instead." };
        geometry = translate(geometry, e, n);
        how = [n ? `${Math.abs(n)} m ${n > 0 ? "north" : "south"}` : "", e ? `${Math.abs(e)} m ${e > 0 ? "east" : "west"}` : ""].filter(Boolean).join(" and ");
      }
      const mod = { ...t.mod, geometry };
      return { type: "state", state: replace(state, mod), message: `Moved ${mod.label} ${how}.${t.note ? ` ${t.note}` : ""}`, lookAt: geometryCentre(geometry) };
    }

    case "resize_change": {
      const t = resolveTarget(String(a.target ?? ""), state);
      if ("error" in t) return { type: "error", message: t.error };
      if (t.mod.geometry.type === "Point") return { type: "error", message: `${t.mod.label} is a single site, so it has no length to change.` };
      const before = measure(t.mod.geometry);
      let factor = Number(a.factor);
      if (a.lengthM != null) {
        const target = Number(a.lengthM);
        if (!Number.isFinite(target) || target < 10 || target > 5000) return { type: "error", message: "A length must be between 10 m and 5 km." };
        factor = target / (t.mod.geometry.type === "Polygon" ? before.lengthM / 4 : before.lengthM);
      }
      if (!Number.isFinite(factor) || factor <= 0) return { type: "error", message: "Say how much: “twice as long”, “half”, or a length in metres." };
      if (factor < 0.1 || factor > 10) return { type: "error", message: "I can resize between a tenth and ten times the current size in one step." };
      const geometry = scaleGeometry(t.mod.geometry, factor);
      const after = measure(geometry);
      if ((geometry.type === "LineString" && (after.lengthM < 10 || after.lengthM > 5000)) || after.areaM2 > 4_000_000) return { type: "error", message: `That would make it ${after.text}, outside what one change can be (10 m – 5 km, up to 4 km²).` };
      const mod = reprice(t.mod, { ...t.mod, geometry });
      return { type: "state", state: replace(state, mod), message: `Resized ${mod.label}: ${before.text} → ${after.text}; cost now about ${ctx.money(mod.economics.capexUsd)}.${t.note ? ` ${t.note}` : ""}`, lookAt: geometryCentre(geometry) };
    }

    case "update_change": {
      const t = resolveTarget(String(a.target ?? ""), state);
      if ("error" in t) return { type: "error", message: t.error };
      const parts: string[] = [];
      let mod = t.mod;
      if (a.builtYear != null) {
        const y = clampYear(a.builtYear, ctx);
        if (y == null) return { type: "error", message: `The opening year must be between ${ctx.startYear} and ${ctx.endYear}.` };
        mod = { ...mod, metadata: { ...mod.metadata, builtYear: y } };
        parts.push(`now opens in ${y}`);
      }
      if (a.label) {
        const label = String(a.label).trim().slice(0, 60);
        if (!label) return { type: "error", message: "The new name is empty." };
        mod = { ...mod, label };
        parts.push(`renamed to “${label}”`);
      }
      if (!parts.length) return { type: "error", message: "Say what to change: the opening year or the name." };
      return { type: "state", state: replace(state, mod), message: `${t.mod.label} ${parts.join(" and ")}.${t.note ? ` ${t.note}` : ""}` };
    }

    case "remove_change": {
      const t = resolveTarget(String(a.target ?? ""), state);
      if ("error" in t) return { type: "error", message: t.error };
      return { type: "state", state: { ...state, modifiers: state.modifiers.filter((m) => m.id !== t.mod.id), selectedId: null }, message: `Removed ${t.mod.label}.${t.note ? ` ${t.note}` : ""} Say “undo” to bring it back.` };
    }

    case "add_shock": {
      const p = SHOCK_PRESETS.find((x) => x.id === a.type);
      if (!p) return { type: "error", message: `I don't have an event called "${a.type}". Available: ${SHOCK_PRESETS.map((x) => x.label.toLowerCase()).join(", ")}.` };
      const y = a.startYear == null ? p.defaultYear : clampYear(a.startYear, ctx);
      if (y == null) return { type: "error", message: `The start year must be between ${ctx.startYear} and ${ctx.endYear}.` };
      const shocks = [...state.shocks.filter((s) => s.presetId !== p.id), { presetId: p.id, startYear: y }];
      return { type: "state", state: { ...state, shocks }, message: `Added a stress test: ${p.label} from ${y}. ${p.hint}. It hits the do-nothing baseline too, so the comparison stays fair.` };
    }

    case "remove_shock": {
      const p = SHOCK_PRESETS.find((x) => x.id === a.type);
      const found = state.shocks.find((s) => s.presetId === a.type);
      if (!p || !found) return { type: "error", message: `That event is not active.` };
      return { type: "state", state: { ...state, shocks: state.shocks.filter((s) => s.presetId !== a.type) }, message: `Removed the stress test: ${p.label}.` };
    }

    case "set_view": {
      let next = state, lookAt: LngLat | undefined;
      const parts: string[] = [];
      if (a.year != null) {
        const y = clampYear(a.year, ctx);
        if (y == null) return { type: "error", message: `The clock runs from ${ctx.startYear} to ${ctx.endYear}.` };
        next = { ...next, year: y };
        parts.push(`Showing ${y}`);
      }
      if (a.lookAt) {
        const t = resolveTarget(String(a.lookAt), state);
        if (!("error" in t)) {
          lookAt = geometryCentre(t.mod.geometry);
          next = { ...next, selectedId: t.mod.id };
          parts.push(`Looking at ${t.mod.label}`);
        } else {
          const p = resolvePlace(String(a.lookAt), state, ctx);
          if ("error" in p) return { type: "error", message: p.error };
          lookAt = p.place.pos;
          parts.push(`Looking at ${p.place.name}`);
        }
      }
      if (!parts.length) return { type: "error", message: "Say a year or a place to look at." };
      return { type: "state", state: next, message: `${parts.join(". ")}.`, lookAt };
    }
  }
  return { type: "error", message: "Nothing to do." };
}

// ---- Keyword reader (no model needed; also the model's safety net) -----------------------------

const YEAR = /\b(20[2-4]\d)\b/;
const LENGTH = /(\d+(?:\.\d+)?)\s*(km|kilometres?|kilometers?|m|metres?|meters?)\b/;
const lengthIn = (t: string): number | undefined => {
  const m = t.match(LENGTH);
  return m ? parseFloat(m[1]) * (m[2].startsWith("k") ? 1000 : 1) : undefined;
};
const trimPlace = (s: string) =>
  s.replace(/\b(in|by|from|opening|starting|built)\s+20[2-4]\d.*$/i, "").replace(/\b(that is|which is|about|around)?\s*\d+(?:\.\d+)?\s*(km|m|metres?|meters?)\b.*$/i, "").replace(/[.?!,]+$/g, "").trim();

/** Read one instruction without a language model. Returns [] when it cannot tell. */
export function keywordCalls(text: string, changes: { label: string; kind: string }[] = []): ToolCall[] {
  const out: ToolCall[] = [];
  const clauses = text.split(/\s*(?:;|\.\s+|\bthen\b|\band then\b|\bafter that\b)\s*/i).map((c) => c.trim()).filter(Boolean);
  for (const raw of clauses) {
    const t = ` ${raw.toLowerCase().replace(/[“”"]/g, "")} `.replace(/\s+/g, " ");
    const year = t.match(YEAR)?.[1];
    const fakeState: ChatState = { modifiers: changes.map((c, i) => ({ id: `c${i}`, label: c.label, kind: c.kind, effects: {}, geometry: { type: "Point", coordinates: [0, 0] }, economics: { capexUsd: 0, annualOpexUsd: 0, lifetimeYears: 1 }, metadata: { createdBy: "user", confidence: "speculative", builtYear: 0 } })) as WorldModifier[], shocks: [], year: 0, selectedId: null };
    const refersToExisting = (phrase: string) => /\b(the|my|that|this|it)\b/.test(phrase) && !("error" in resolveTarget(phrase, fakeState)) && !/^\s*(it|that|this)\s*$/.test(phrase) ? true : /^\s*(it|that|this|that one|this one)\s*$/.test(phrase);

    if (/^ (undo|go back|revert|undo that|undo the last (one|change|edit)) $/.test(t) || / undo /.test(t)) { out.push({ name: "undo", args: {} }); continue; }
    if (/ redo /.test(t)) { out.push({ name: "redo", args: {} }); continue; }
    if (/ (clear|reset|wipe) (the |my )?(plan|everything|all)| start (over|again) | remove (everything|all changes|all) /.test(t)) { out.push({ name: "clear_plan", args: {} }); continue; }

    const shock = SHOCK_WORDS.find(([, words]) => words.some((w) => t.includes(w)));
    if (shock) {
      if (/ (remove|delete|drop|stop|cancel|turn off|no more|without) /.test(t)) out.push({ name: "remove_shock", args: { type: shock[0] } });
      else out.push({ name: "add_shock", args: { type: shock[0], ...(year ? { startYear: +year } : {}) } });
      continue;
    }

    let m: RegExpMatchArray | null;
    if ((m = t.match(/ (?:remove|delete|get rid of|drop|scrap|take out|take away) (.+?) $/))) { out.push({ name: "remove_change", args: { target: m[1].trim() } }); continue; }
    if ((m = t.match(/ rename (.+?) (?:to|as) (.+?) $/))) { out.push({ name: "update_change", args: { target: m[1].trim(), label: raw.slice(raw.toLowerCase().lastIndexOf(m[2].trim())).trim() } }); continue; }

    if ((m = t.match(/ (?:move|shift|relocate|put) (.+?) (\d+(?:\.\d+)?)\s*(km|m|metres?|meters?) (?:to the |further |more )?(north|south|east|west) /))) {
      const d = parseFloat(m[2]) * (m[3].startsWith("k") ? 1000 : 1);
      out.push({ name: "move_change", args: { target: m[1].trim(), ...(m[4] === "north" ? { northM: d } : m[4] === "south" ? { northM: -d } : m[4] === "east" ? { eastM: d } : { eastM: -d }) } });
      continue;
    }
    if ((m = t.match(/ (?:move|shift|relocate) (.+?) (?:to|near|next to|beside|closer to|towards|outside|by) (.+?) $/))) { out.push({ name: "move_change", args: { target: m[1].trim(), to: trimPlace(m[2]) } }); continue; }

    const resizeM = t.match(/ (?:make|extend|lengthen|shorten|stretch|shrink|grow|resize|double|halve) (.+?) $/);
    const makesNew = / make (a|an|some|new|another) /.test(t);
    if (!makesNew && ((m = resizeM) || / (twice|double|half|halve) /.test(t))) {
      const rest = m?.[1] ?? t;
      const subject = rest.replace(/\b(\d+(?:\.\d+)?\s*(?:%|km|m\b|metres?|meters?)|to|by|twice|double|half|as|long|longer|shorter|bigger|smaller|larger|the size|in size|its length|the length of|length)\b.*$/, "").replace(/\s*\d+(?:\.\d+)?\s*%.*$/, "").trim() || rest.replace(/^(the length of|the size of)\s+/, "").trim();
      const target = (rest.match(/(?:the length of|the size of) (.+?)(?: to | by |$)/)?.[1] ?? subject).trim() || "it";
      const pct = t.match(/(\d+)\s*% (longer|bigger|larger|shorter|smaller)/);
      const len = lengthIn(t);
      const args: Record<string, any> = { target };
      if (/ (twice|double) /.test(t)) args.factor = 2;
      else if (/ (half|halve) /.test(t)) args.factor = 0.5;
      else if (pct) args.factor = /longer|bigger|larger/.test(pct[2]) ? 1 + +pct[1] / 100 : 1 - +pct[1] / 100;
      else if (len != null && / by /.test(t)) args.extendByM = / (shorten|shrink|cut|reduce) /.test(t) ? -len : len;
      else if (len != null) args.lengthM = len;
      else if (/ (longer|bigger|larger) /.test(t)) args.factor = 1.5;
      else if (/ (shorter|smaller) /.test(t)) args.factor = 0.67;
      out.push({ name: "resize_change", args });
      continue;
    }

    const kinds = kindsInText(t);
    const addVerb = / (add|put|build|plant|install|create|draw|place|give me|i want|we need|construct|set up|lay|introduce) /.test(t);
    const timingVerb = t.match(/ (?:build|open|delay|postpone|bring forward|move|push|start|schedule|complete) (.+?) (?:in|to|until|till|by|back to|forward to) (20[2-4]\d) /);
    if (timingVerb && refersToExisting(timingVerb[1])) { out.push({ name: "update_change", args: { target: timingVerb[1].trim(), builtYear: +timingVerb[2] } }); continue; }

    if (kinds.length && (addVerb || !/ (show|look|fly|zoom|go to|where) /.test(t))) {
      const args: Record<string, any> = { kind: kinds[0] };
      const also = kinds.slice(1).filter((k) => KIND_CAPS[k] && KIND_CAPS[kinds[0]]);
      if (also.length) args.also = also;
      const ft = t.match(/ (?:from|between) (.+?) (?:to|and) (.+?) $/);
      const at = t.match(/ (?:near|at|next to|beside|outside|by|around|along|in front of|behind|opposite|close to|on top of|on|over) (?!20[2-4]\d)(.+?) $/);
      if (ft) { args.from = trimPlace(ft[1]); args.to = trimPlace(ft[2]); }
      else if (/ (here|on (this|that|the selected) building|at the selected building|on the roof) /.test(t)) args.where = "selected";
      else if (at && trimPlace(at[1]) && !/^\d/.test(trimPlace(at[1]))) args.where = trimPlace(at[1]);
      if (/ (zone|area|district|neighbourhood|neighborhood|precinct) /.test(t) && DEFAULT_SHAPE[kinds[0]] !== "point") args.shape = "zone";
      const len = lengthIn(t);
      if (len != null && !ft) args.lengthM = len;
      if (year) args.builtYear = +year;
      if (kinds[0] === "fare_change") {
        const pc = t.match(/ (\d+(?:\.\d+)?) ?(?:%|percent|per cent) /);
        const down = / (cut|cuts|cutting|reduce|reduces|reducing|lower|lowers|lowering|cheaper|decrease|decreases|drop|drops|discount|off|less) /.test(t);
        if (pc) args.percent = (down ? -1 : 1) * +pc[1];
        else if (down) args.percent = -10;
      }
      out.push({ name: "add_change", args });
      continue;
    }

    if ((m = t.match(/ (?:show me|look at|fly to|zoom to|zoom in on|take me to|where is|find) (.+?) $/))) {
      const rest = m[1].replace(/\b(in|at)\s+20[2-4]\d\b/, "").trim();
      out.push({ name: "set_view", args: { ...(rest && !/^20[2-4]\d$/.test(rest) ? { lookAt: rest } : {}), ...(year ? { year: +year } : {}) } });
      continue;
    }
    if (year && / (go to|jump to|show|set|skip to|fast forward to|what about|in) /.test(t)) { out.push({ name: "set_view", args: { year: +year } }); continue; }
  }
  return out;
}

/** Normalise arguments the keyword reader or a model may produce in odd shapes. */
export function normaliseCall(call: ToolCall, state: ChatState): ToolCall {
  const a = { ...(call.args ?? {}) };
  if (call.name === "resize_change" && a.extendByM != null) {
    const t = resolveTarget(String(a.target ?? ""), state);
    if (!("error" in t) && t.mod.geometry.type !== "Point") {
      const cur = measure(t.mod.geometry).lengthM / (t.mod.geometry.type === "Polygon" ? 4 : 1);
      a.lengthM = Math.max(10, cur + Number(a.extendByM));
    }
    delete a.extendByM;
  }
  for (const k of Object.keys(a)) if (a[k] === undefined || a[k] === null || a[k] === "") delete a[k];
  return { name: call.name, args: a };
}

export interface ChatRun {
  state: ChatState;
  lines: { ok: boolean; text: string }[];
  lookAt?: LngLat;
  /** Number of undo (negative) / redo (positive) steps requested, applied by the caller's history. */
  historySteps: number;
  changed: boolean;
  /** Where a change was refused because it cannot be built there. */
  refusedAt?: LngLat;
}

/** Apply a list of calls in order. Stops at the first error so a half-understood request is not half-applied silently. */
export function runCalls(calls: ToolCall[], state: ChatState, ctx: ChatContext): ChatRun {
  const run: ChatRun = { state, lines: [], historySteps: 0, changed: false };
  for (const c of calls.slice(0, 8)) {
    const o = applyCall(normaliseCall(c, run.state), run.state, ctx);
    if (o.type === "error") {
      run.lines.push({ ok: false, text: o.message });
      if (o.at) run.refusedAt = o.at;
      break;
    }
    if (o.type === "undo") run.historySteps -= 1;
    else if (o.type === "redo") run.historySteps += 1;
    else {
      run.changed = run.changed || o.state.modifiers !== run.state.modifiers || o.state.shocks !== run.state.shocks;
      run.state = o.state;
      run.lines.push({ ok: true, text: o.message });
      if (o.lookAt) run.lookAt = o.lookAt;
    }
  }
  return run;
}

/** The instruction handed to Gemini alongside the tool declarations. */
export function chatSystemPrompt(info: { areaName: string; year: number; places: string[]; changes: { id: string; label: string; kind: string; builtYear: number }[]; selected: string | null; shocks: string[] }): string {
  return `You edit a city plan for ${info.areaName}, Singapore by calling tools. You never describe results yourself and never state costs, sizes or effects: code computes those after your call.

Rules:
- One message often holds several edits ("add X and Y", "make it bigger and build it in 2029"). Emit a separate tool call for EVERY edit, all in this one response, in the order the planner asked. Never stop after the first.
- Call one tool per edit. If the request is not an edit (a question, a greeting), call no tool and reply in one short sentence saying what you can do.
- Use place names exactly as listed when one matches. If the planner names a place that is not listed, pass it as written; code will report if it cannot be found. Never invent coordinates.
- "it"/"that" means the selected change (target "selected"); if none, "last".
- Do not add things the planner did not ask for.
- If the planner asks for something that is not a listed kind, use the nearest one (a park or garden → "trees" with shape "zone").

Clock year: ${info.year}. Selected change: ${info.selected ?? "none"}.
Changes in the plan: ${info.changes.length ? info.changes.map((c) => `${c.id} = "${c.label}" (${c.kind}, opens ${c.builtYear})`).join("; ") : "none"}.
Active events: ${info.shocks.join(", ") || "none"}.
Known places: ${info.places.slice(0, 120).join("; ") || "none listed"}.`;
}

/** Keep only well-formed calls from a model response. */
export function sanitiseCalls(raw: any): ToolCall[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => c && typeof c.name === "string" && TOOL_NAMES.has(c.name))
    .slice(0, 8)
    .map((c) => ({ name: c.name as ToolName, args: c.args && typeof c.args === "object" && !Array.isArray(c.args) ? c.args : {} }));
}
