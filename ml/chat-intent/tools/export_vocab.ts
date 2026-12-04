// Exports the chat vocabulary the training data is built from, read from the app itself:
// tool declarations and addable kinds (imported from lib/next/chat.ts), the kind and event
// synonym tables (parsed from the chat.ts source, where they are module-private), and real
// place names from the repo's data files. Nothing here is invented.
// Run from web:  npx tsx ../ml/chat-intent/tools/export_vocab.ts
import fs from "node:fs";
import path from "node:path";
import { TOOL_DECLARATIONS, ADDABLE_KINDS } from "../../../web/lib/next/chat";
import { KIND_META } from "../../../web/lib/next/kinds";

const fe = path.join(__dirname, "../../../web");
const src = fs.readFileSync(path.join(fe, "lib/next/chat.ts"), "utf8");
const literal = (name: string): any => {
  const m = src.match(new RegExp(`const ${name}[^=]*=\\s*([\\[{][\\s\\S]*?\\n[\\]}]);`));
  if (!m) throw new Error(`could not find ${name} in chat.ts`);
  return new Function(`return (${m[1]});`)();
};
const kindWords: [string, string[]][] = literal("KIND_WORDS");
const shockWords: [string, string[]][] = literal("SHOCK_WORDS");
const kindCaps: Record<string, string[]> = literal("KIND_CAPS");
const defaultShape: Record<string, string> = literal("DEFAULT_SHAPE");

const read = (...p: string[]) => JSON.parse(fs.readFileSync(path.join(fe, "data", ...p), "utf8"));
const stations = new Set<string>(), busStops = new Set<string>(), buildings = new Set<string>();
for (const s of read("sg", "transit.json").stations) if (s?.name) stations.add(String(s.name));
const worlds = [path.join("world_baseline_jurong_east.json"), ...fs.readdirSync(path.join(fe, "data/areas")).map((a) => path.join("areas", a, "world.json"))];
for (const w of worlds) {
  if (!fs.existsSync(path.join(fe, "data", w))) continue;
  for (const n of read(w).nodes ?? []) {
    if (!n?.name) continue;
    if (n.type === "bus_stop") busStops.add(String(n.name));
    else if (n.type === "mrt_station") stations.add(String(n.name));
    else if (n.type === "building") buildings.add(String(n.name));
  }
}
for (const b of read("sg", "buildings.json").buildings ?? []) if (b?.name) buildings.add(String(b.name));

const out = {
  source: "web/lib/next/chat.ts, lib/next/kinds.ts, data/sg/transit.json, data/sg/buildings.json, data/areas/*/world.json, data/world_baseline_jurong_east.json",
  tools: TOOL_DECLARATIONS.map((t: any) => ({ name: t.name, description: t.description, args: Object.keys(t.parameters?.properties ?? {}) })),
  addableKinds: ADDABLE_KINDS,
  kindCaps: Object.keys(kindCaps),
  kindLabels: Object.fromEntries(ADDABLE_KINDS.map((k) => [k, KIND_META[k].label])),
  defaultShape,
  kindWords,
  shockWords,
  places: { stations: [...stations].sort(), busStops: [...busStops].sort(), buildings: [...buildings].sort() },
};
const dest = path.join(__dirname, "../vocab.json");
fs.writeFileSync(dest, JSON.stringify(out));
console.log(`wrote ${dest}: ${out.tools.length} tools, ${out.addableKinds.length} kinds, ${shockWords.length} events, ${stations.size} stations, ${busStops.size} bus stops, ${buildings.size} buildings`);
