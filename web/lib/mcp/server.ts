// HELIOS as a Model Context Protocol server.
//
// Any MCP client (an IDE assistant, an agent framework, another city's planning tool) can call the
// same deterministic engine the HELIOS agents use: list areas, read candidate changes, simulate a
// plan over 2026–2036, check it against cited rules, screen its sites, and read the district food
// forecast with its past record. Every tool is read-only; nothing here moves money or stores data.
//
// Transport: Streamable HTTP in its stateless form. Each POST carries one JSON-RPC message (or a
// batch) and gets a JSON answer; there are no sessions and no server-initiated messages.
// This module is the protocol and the tool catalogue. The route supplies `ToolBackend`, which is
// how a tool reaches the engine, so the protocol can be tested without a server.

export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const SERVER_INFO = { name: "helios", title: "HELIOS planning engine", version: "1.0.0" };

type Json = Record<string, unknown>;

export interface ToolBackend {
  /** Runs one engine tool (the same dispatcher the agent team uses). */
  engine(tool: string, args: Json): Promise<unknown>;
  /** Reads one of the app's own JSON endpoints by path. */
  get(path: string): Promise<any>;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  run(args: Json, backend: ToolBackend): Promise<unknown>;
}

const str = (description: string) => ({ type: "string", description });
const obj = (properties: Json, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

const AREA = str("Planning area id in lowercase with underscores, for example tampines. Call list_areas for valid ids.");
const CHANGE_IDS = { type: "array", items: { type: "string" }, minItems: 1, maxItems: 8, description: "Candidate ids from list_candidate_changes." };
const SHOCKS = {
  type: "array",
  maxItems: 4,
  description: "Events to test the plan against.",
  items: obj(
    {
      type: { type: "string", enum: ["heatwave", "heavy_rain", "oil_price_spike", "pandemic", "grid_carbon_spike", "mrt_loop_closure", "haze"] },
      startYear: { type: "integer", minimum: 2026, maximum: 2036 },
    },
    ["type", "startYear"],
  ),
};

const engineTool = (name: string, title: string, description: string, inputSchema: Json): ToolDef => ({ name, title, description, inputSchema, run: (args, b) => b.engine(name, args) });

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export const TOOLS: ToolDef[] = [
  engineTool("list_areas", "List planning areas", "Planning areas that have a calibrated travel simulation, with resident counts.", obj({})),
  engineTool("area_profile", "Area profile", "Measured facts about one area: residents, how people travel to work, seniors, tree cover, flood-prone spots. Each figure names its source.", obj({ area: AREA }, ["area"])),
  engineTool(
    "list_candidate_changes",
    "List candidate changes",
    "Buildable changes for one area (shaded walkways, cycle links, bus priority, solar canopies, EV charging), each already simulated alone with its cost and effect. Changes that would cross a building or rail line are removed.",
    obj({ area: AREA, kind: { type: "string", enum: ["shaded_walkway", "protected_cycle_link", "bus_priority", "solar_canopy", "ev_charging_hub"] } }, ["area"]),
  ),
  engineTool(
    "simulate_plan",
    "Simulate a plan",
    "Runs a set of changes through the travel model for 2026–2036 and returns carbon avoided with its range, cost, cost per tonne, heat exposure, trips shifted off cars and mode-share change. Modelled, not a forecast of ridership. Deterministic: the same input gives the same output.",
    obj({ area: AREA, change_ids: CHANGE_IDS, shocks: SHOCKS, pathway: str("Grid pathway id; defaults to target_achieved."), ev_displacement: { type: "string", enum: ["conservative", "base", "aggressive"] } }, ["area", "change_ids"]),
  ),
  engineTool("check_compliance", "Check against rules", "Checks each change in a plan against planning and building rules, with the clause each result rests on. An indicator of policy alignment, not legal advice.", obj({ area: AREA, change_ids: CHANGE_IDS }, ["area", "change_ids"])),
  engineTool("screen_sites", "Screen sites", "Nature, flood and heat screening at the location of each change in a plan.", obj({ area: AREA, change_ids: CHANGE_IDS }, ["area", "change_ids"])),
  engineTool("air_quality", "Air quality now", "Current air quality readings for a city from the official feed.", obj({ city: str("City name; defaults to singapore.") })),
  {
    name: "food_find_district",
    title: "Find a district",
    description: "Finds Indian districts by name or state and returns their ids for the food tools.",
    inputSchema: obj({ query: str("District or state name, or part of one.") }, ["query"]),
    async run(args, b) {
      const q = norm(String(args.query ?? ""));
      if (q.length < 2) throw new Error("query must be at least 2 letters");
      const all: any[] = (await b.get("/api/food/districts")).districts ?? [];
      const hits = all.filter((d) => norm(d.name).includes(q) || norm(d.state).includes(q)).slice(0, 25);
      return { matches: hits.map((d) => ({ lgd: d.lgd, name: d.name, state: d.state, residents: d.pop })), total_districts: all.length };
    },
  },
  {
    name: "food_district_forecast",
    title: "District food forecast",
    description:
      "Staple-grain outlook for one Indian district: yearly need and production in tonnes, and the modelled production shock (percent, with a 10th–90th percentile range) under neutral, La Niña, El Niño and strong El Niño seasons.",
    inputSchema: obj({ lgd: { type: "integer", description: "District id from food_find_district." } }, ["lgd"]),
    async run(args, b) {
      const lgd = Number(args.lgd);
      const d = ((await b.get("/api/food/districts")).districts ?? []).find((x: any) => x.lgd === lgd);
      if (!d) throw new Error(`No district with id ${args.lgd}. Call food_find_district first.`);
      return {
        district: d.name,
        state: d.state,
        residents: d.pop,
        grain_need_t_per_year: d.needT,
        grain_production_t_per_year: d.prodT,
        public_distribution_t_per_year: d.pdsT,
        rainfed_share: d.rainfed,
        child_stunting_pct: d.stunting,
        production_shock_pct_by_season: d.shock,
        rain_anomaly_pct_by_season: d.rain,
        years_of_record: d.years,
        basis: "Modelled from district crop statistics and rainfall; ranges are the 10th to 90th percentile.",
      };
    },
  },
  {
    name: "food_forecast_record",
    title: "Past forecasts and outcomes",
    description: "How the food forecast did in the past: for one district across years, or for every year in summary. Each past forecast was made without that year's outcome.",
    inputSchema: obj({ lgd: { type: "integer", description: "District id. Leave out for the yearly summary." } }),
    async run(args, b) {
      return b.get(args.lgd == null ? "/api/food/backtest" : `/api/food/backtest?lgd=${encodeURIComponent(String(Number(args.lgd)))}`);
    },
  },
  {
    name: "food_forecast_benchmark",
    title: "Food forecast vs baselines",
    description: "The food forecast scored against Google TimesFM (BigQuery AI.FORECAST) and three simple baselines over 2008–2024, year by year, including the years it lost.",
    inputSchema: obj({}),
    run: (_args, b) => b.get("/api/benchmarks/food"),
  },
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Checks arguments against the tool's declared properties: required ones present, no unknown ones, simple types right. */
export function argumentProblem(tool: ToolDef, args: unknown): string | null {
  if (args != null && (typeof args !== "object" || Array.isArray(args))) return "arguments must be an object";
  const a = (args ?? {}) as Json;
  const schema = tool.inputSchema as { properties: Record<string, any>; required: string[] };
  for (const k of schema.required) if (a[k] == null) return `missing argument "${k}"`;
  for (const [k, v] of Object.entries(a)) {
    const p = schema.properties[k];
    if (!p) return `unknown argument "${k}"`;
    if (p.type === "string" && typeof v !== "string") return `"${k}" must be a string`;
    if (p.type === "integer" && !Number.isInteger(v)) return `"${k}" must be a whole number`;
    if (p.type === "array" && (!Array.isArray(v) || v.length > (p.maxItems ?? Infinity) || v.length < (p.minItems ?? 0))) return `"${k}" must be a list of ${p.minItems ?? 0} to ${p.maxItems} items`;
    if (p.enum && !p.enum.includes(v)) return `"${k}" must be one of ${p.enum.join(", ")}`;
    if (typeof v === "string" && v.length > 200) return `"${k}" is too long`;
  }
  return null;
}

const MAX_RESULT_CHARS = 60_000;

const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });

/** Handles one JSON-RPC message. Returns null for notifications (no answer is sent). */
export async function handleMessage(msg: any, backend: ToolBackend): Promise<Json | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id, -32600, "not a JSON-RPC 2.0 request");
  const isNotification = !("id" in msg);
  if (isNotification) return null;
  const { id, method, params } = msg;
  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      const protocolVersion = (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          "HELIOS computes; you choose and explain. Quote only numbers a tool returned and say what each one is. Results of simulate_plan are modelled outcomes with ranges, not forecasts. Start with list_areas or food_find_district.",
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: TOOLS.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } })) });
    case "tools/call": {
      const tool = TOOL_BY_NAME.get(String(params?.name ?? ""));
      if (!tool) return rpcError(id, -32602, `unknown tool "${params?.name}"`);
      const problem = argumentProblem(tool, params?.arguments);
      if (problem) return rpcError(id, -32602, problem);
      try {
        const out = await tool.run((params?.arguments ?? {}) as Json, backend);
        let text = JSON.stringify(out);
        const cut = text.length > MAX_RESULT_CHARS;
        if (cut) text = `${text.slice(0, MAX_RESULT_CHARS)}… (cut at ${MAX_RESULT_CHARS} characters; narrow the request)`;
        return rpcResult(id, { content: [{ type: "text", text }], ...(cut || out == null || typeof out !== "object" || Array.isArray(out) ? {} : { structuredContent: out }), isError: false });
      } catch (e) {
        // A tool that fails answers with isError so the calling model can read why and correct itself.
        return rpcResult(id, { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
    }
    default:
      return rpcError(id, -32601, `method "${method}" is not supported`);
  }
}

/** Handles a request body: one message or a batch. Returns null when there is nothing to answer. */
export async function handleBody(body: unknown, backend: ToolBackend): Promise<unknown | null> {
  if (Array.isArray(body)) {
    if (body.length === 0 || body.length > 20) return rpcError(null, -32600, "a batch must hold 1 to 20 messages");
    const answers = (await Promise.all(body.map((m) => handleMessage(m, backend)))).filter(Boolean);
    return answers.length ? answers : null;
  }
  return handleMessage(body, backend);
}
