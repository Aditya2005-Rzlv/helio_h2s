// Live public opinion: what people are saying online, right now, about the kinds of change in a
// plan. A language model with web search finds recent public discussion (forums such as Reddit and
// HardwareZone, comment threads, local news); this file holds the fixed parts: which topics may be
// asked about, the question, and the reading of the answer. Only links the search itself returned
// are shown. It is a sample of public discussion, not a poll, and every response says so.

export const PULSE_LABEL = "A live web search of public discussion. It is a sample of what people post, not a poll.";
export const PULSE_CACHE_MS = 20 * 60_000;
export const PULSE_MAX_POINTS = 6;

/** Kinds of change and the words people use for them. Only these can be searched. */
export const PULSE_TOPICS: Record<string, string> = {
  bus_stop: "bus stops and bus services",
  bus_priority: "bus lanes and bus priority",
  mrt_station: "new MRT or metro stations",
  mobility_hub: "transport hubs and interchanges",
  cycle_lane: "cycling lanes and cycling paths",
  covered_walkway: "covered walkways and sheltered linkways",
  walk_link: "walking routes and footpaths",
  link_bridge: "pedestrian bridges and overhead links",
  car_free: "car-free streets and pedestrianisation",
  congestion_zone: "congestion charging and road pricing",
  road_to_green: "turning roads into green space",
  new_road: "new roads and road widening",
  trees: "street trees, shade and urban heat",
  solar: "rooftop solar panels",
  battery: "neighbourhood batteries and energy storage",
  ev_charging: "electric vehicle charging points",
  rooftop_farm: "rooftop farms and community gardens",
};
export const PULSE_DEFAULT_TOPICS = ["bus_stop", "cycle_lane", "trees", "ev_charging"];

export type PulseStance = "for" | "against" | "mixed";
export interface PulsePoint {
  topic: string;
  view: string;
  stance: PulseStance;
  /** Where the discussion was found, in the model's words: "Reddit", "forum", "news comments". */
  where: string;
}
export interface PulseSource {
  title: string;
  url: string;
}
export interface PulseResult {
  /** Set when nothing recent was found for the area itself and the search was widened to this place. */
  widenedTo?: string;
  areaName: string;
  topics: string[];
  checkedAt: string;
  points: PulsePoint[];
  sources: PulseSource[];
  searchQueries: string[];
  overall: string;
  label: string;
  /** True when this answer was served from the short-lived cache rather than a new search. */
  cached?: boolean;
}

export function pulseTopics(kinds: unknown): string[] {
  const asked = Array.isArray(kinds) ? [...new Set(kinds.map(String))].filter((k) => k in PULSE_TOPICS) : [];
  return (asked.length ? asked : PULSE_DEFAULT_TOPICS).slice(0, 4);
}

export function pulsePrompt(areaName: string, topics: string[], today: string): string {
  const list = topics.map((t) => `- ${t}: ${PULSE_TOPICS[t]}`).join("\n");
  return `Today is ${today}. Search the web for what members of the public have been saying online in the last 90 days about these topics in or near ${areaName}:
${list}

Look for public discussion: Reddit threads, local forums, comment sections and local news reporting residents' reactions. Prefer the most recent. Report only what you found in the search results; if you find nothing recent for a topic, leave it out.

Answer with one JSON object and nothing else:
{"points":[{"topic":"<one of the topic ids above>","view":"<one sentence, in your own words, of what people are saying>","stance":"for" | "against" | "mixed","where":"<Reddit | forum | news comments | news report>"}],"overall":"<one sentence on the overall mood>"}
At most ${PULSE_MAX_POINTS} points. Do not quote usernames. Do not invent posts.`;
}

const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Read the model's answer. Anything that is not the asked-for shape is dropped. */
export function parsePulse(text: string, topics: string[]): { points: PulsePoint[]; overall: string } {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { points: [], overall: "" };
  let data: any;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { points: [], overall: "" };
  }
  const points: PulsePoint[] = [];
  for (const p of Array.isArray(data?.points) ? data.points : []) {
    const topic = String(p?.topic ?? "");
    const view = clean(p?.view, 240);
    const stance = p?.stance === "for" || p?.stance === "against" ? p.stance : "mixed";
    if (!topics.includes(topic) || view.length < 12) continue;
    points.push({ topic, view, stance, where: clean(p?.where, 30) || "web" });
    if (points.length >= PULSE_MAX_POINTS) break;
  }
  return { points, overall: clean(data?.overall, 240) };
}

/** Links the search returned. Only http(s) links are kept. */
export function pulseSources(meta: any): { sources: PulseSource[]; searchQueries: string[] } {
  const sources: PulseSource[] = [];
  const seen = new Set<string>();
  for (const c of Array.isArray(meta?.groundingChunks) ? meta.groundingChunks : []) {
    const url = String(c?.web?.uri ?? "");
    if (!/^https?:\/\//.test(url) || seen.has(url)) continue;
    seen.add(url);
    sources.push({ title: clean(c?.web?.title, 90) || "source", url });
    if (sources.length >= 10) break;
  }
  const searchQueries = (Array.isArray(meta?.webSearchQueries) ? meta.webSearchQueries : []).map((q: unknown) => clean(q, 120)).filter(Boolean).slice(0, 8);
  return { sources, searchQueries };
}
