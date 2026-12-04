// MCP server checks: protocol handshake, tool listing, argument checking and error behaviour.
// Run: npx tsx scripts/verify-mcp.ts
import { argumentProblem, handleBody, handleMessage, PROTOCOL_VERSIONS, TOOLS, type ToolBackend } from "../lib/mcp/server";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

const calls: { tool: string; args: any }[] = [];
const districts = [
  { lgd: 1, name: "Anantnag", state: "Jammu & Kashmir", pop: 10, needT: 5, prodT: 3, pdsT: 1, rainfed: 0.3, stunting: 20, shock: { neutral: { p10: -1, p50: 0, p90: 1 } }, rain: { neutral: 0 }, years: 22 },
  { lgd: 490, name: "Pune", state: "Maharashtra", pop: 20, needT: 9, prodT: 4, pdsT: 2, rainfed: 0.6, stunting: 30, shock: {}, rain: {}, years: 22 },
];
const backend: ToolBackend = {
  async engine(tool, args) {
    calls.push({ tool, args });
    if (tool === "simulate_plan" && args.area === "nowhere") throw new Error('Unknown area "nowhere". Call list_areas for valid ids.');
    return { tool, echoed: args };
  },
  async get(path) {
    if (path === "/api/food/districts") return { districts };
    return { path };
  },
};
const rpc = (method: string, params?: unknown, id: unknown = 1) => ({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });

async function main() {
  const init: any = await handleMessage(rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } }), backend);
  ok("initialize echoes a supported version", init.result.protocolVersion === "2025-03-26");
  ok("initialize declares tools", !!init.result.capabilities.tools && init.result.serverInfo.name === "helios");
  const initNew: any = await handleMessage(rpc("initialize", { protocolVersion: "2099-01-01" }), backend);
  ok("unknown version falls back to the newest supported", initNew.result.protocolVersion === PROTOCOL_VERSIONS[0]);

  ok("notification gets no answer", (await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, backend)) === null);
  ok("ping", JSON.stringify(((await handleMessage(rpc("ping"), backend)) as any).result) === "{}");

  const list: any = await handleMessage(rpc("tools/list"), backend);
  ok("tools listed", list.result.tools.length === TOOLS.length && TOOLS.length >= 10);
  ok("every tool has an object schema and a description", list.result.tools.every((t: any) => t.inputSchema.type === "object" && t.description.length > 20 && /^[a-z_]+$/.test(t.name)));
  ok("tools are marked read-only", list.result.tools.every((t: any) => t.annotations.readOnlyHint === true));
  ok("tool names are unique", new Set(TOOLS.map((t) => t.name)).size === TOOLS.length);

  const sim: any = await handleMessage(rpc("tools/call", { name: "simulate_plan", arguments: { area: "tampines", change_ids: ["opt_shade_1"] } }), backend);
  ok("tool call reaches the engine with its arguments", calls.at(-1)?.tool === "simulate_plan" && calls.at(-1)?.args.area === "tampines");
  ok("tool result is text plus structured content", sim.result.isError === false && sim.result.content[0].type === "text" && sim.result.structuredContent.tool === "simulate_plan");
  ok("text and structured content agree", JSON.stringify(sim.result.structuredContent) === sim.result.content[0].text);

  const before = calls.length;
  const missing: any = await handleMessage(rpc("tools/call", { name: "simulate_plan", arguments: { area: "tampines" } }), backend);
  ok("missing argument is refused before the engine runs", missing.error?.code === -32602 && calls.length === before, JSON.stringify(missing));
  const extra: any = await handleMessage(rpc("tools/call", { name: "area_profile", arguments: { area: "tampines", sql: "drop" } }), backend);
  ok("unknown argument is refused", extra.error?.code === -32602);
  const badEnum: any = await handleMessage(rpc("tools/call", { name: "list_candidate_changes", arguments: { area: "tampines", kind: "airport" } }), backend);
  ok("value outside the allowed set is refused", badEnum.error?.code === -32602);
  ok("too many change ids refused", argumentProblem(TOOLS.find((t) => t.name === "simulate_plan")!, { area: "a", change_ids: Array(9).fill("x") }) !== null);
  ok("non-object arguments refused", argumentProblem(TOOLS[0], [1]) !== null);
  ok("no arguments is fine for a tool with none required", argumentProblem(TOOLS[0], undefined) === null);

  const engineErr: any = await handleMessage(rpc("tools/call", { name: "simulate_plan", arguments: { area: "nowhere", change_ids: ["x"] } }), backend);
  ok("an engine error comes back as a readable tool error", engineErr.result?.isError === true && engineErr.result.content[0].text.includes("list_areas"));

  ok("unknown tool", ((await handleMessage(rpc("tools/call", { name: "pay_vendor", arguments: {} }), backend)) as any).error?.code === -32602);
  ok("unknown method", ((await handleMessage(rpc("resources/list"), backend)) as any).error?.code === -32601);
  ok("malformed message", ((await handleMessage({ id: 1, method: "ping" }, backend)) as any).error?.code === -32600);

  const find: any = await handleMessage(rpc("tools/call", { name: "food_find_district", arguments: { query: "maharashtra" } }), backend);
  ok("district search matches state names", find.result.structuredContent.matches.length === 1 && find.result.structuredContent.matches[0].lgd === 490);
  const fc: any = await handleMessage(rpc("tools/call", { name: "food_district_forecast", arguments: { lgd: 1 } }), backend);
  ok("district forecast names its figures", fc.result.structuredContent.district === "Anantnag" && fc.result.structuredContent.grain_need_t_per_year === 5);
  const noDistrict: any = await handleMessage(rpc("tools/call", { name: "food_district_forecast", arguments: { lgd: 99999 } }), backend);
  ok("missing district is a tool error", noDistrict.result.isError === true);
  const rec: any = await handleMessage(rpc("tools/call", { name: "food_forecast_record", arguments: { lgd: 490 } }), backend);
  ok("forecast record asks for the district", rec.result.structuredContent.path === "/api/food/backtest?lgd=490");

  const batch: any = await handleBody([rpc("ping", undefined, 1), { jsonrpc: "2.0", method: "notifications/initialized" }, rpc("tools/list", undefined, 2)], backend);
  ok("batch answers requests only", Array.isArray(batch) && batch.length === 2 && batch[1].id === 2);
  ok("batch of notifications has no answer", (await handleBody([{ jsonrpc: "2.0", method: "notifications/initialized" }], backend)) === null);
  ok("empty batch refused", ((await handleBody([], backend)) as any).error?.code === -32600);

  console.log(`mcp: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}
main();
