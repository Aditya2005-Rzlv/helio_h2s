// The guide through HELIOS, one step at a time, grouped in chapters. Each step names where it
// happens, what to do there and how to explain it. Pure data plus the rule for moving between steps; the
// bar that shows it is components/next/WalkthroughBar.tsx.

export interface WalkStep {
  id: string;
  /** Part of the run this step belongs to; steps of one chapter are listed together in the guide. */
  chapter: string;
  /** Short name of the step, shown on the guide and in its list. */
  title: string;
  /** Page of the step. A function reads this browser's saved work (a vote link, a site check). */
  href: string | ((saved: Saved) => string | null);
  /** Where the step goes when `href` finds nothing saved. */
  fallback?: string;
  place: string;
  /** What to do on the page, in order. */
  doing: string[];
  /**
   * For each entry of `doing`, the control it is done with: the words on the button, its title or
   * its placeholder. The guide points at it and moves on when it is pressed. null = nothing to point at.
   */
  targets?: (string | null)[];
  /** One or two sentences that explain the step to someone watching. */
  say: string;
  /** Google products at work in this step, shown as tags on the guide. */
  google?: string[];
  /**
   * How the step is entered: an ordinary page change (default), a flight of the 3D globe between two
   * countries, or nothing when it is the next thing to do on the page already open.
   */
  via?: "page" | "stay" | { fly: { from: string; to: string } };
}

/** Links to work this browser created earlier, read from its storage. */
export interface Saved {
  consultId: string | null;
  checkId: string | null;
}

export const WALK_STEPS: WalkStep[] = [
  { id: "alive", chapter: "The city", title: "The city is alive", href: "/sg", place: "Jurong East, Singapore", doing: ["Let it move for a moment", "Click any building"], say: "This is Jurong East. The trips are real fare-card trips, and every building can tell you who lives there and how they travel.", google: ["Photorealistic 3D Tiles", "Maps 3D"] },
  { id: "opinion", chapter: "The city", title: "What people are saying", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Overview", "Public opinion"], targets: ["Overview", "Public opinion"], say: "Public posts and news about this area, read as they arrive and scored for mood.", google: ["Gemini", "Search grounding"] },
  { id: "herald", chapter: "The city", title: "A headline becomes an event", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Stress test", "From a headline", "Pick the heatwave headline", "Read it", "Agree, and it runs"], targets: ["Stress test", "From a headline", "Record heatwave grips Singapore", "Read it", null], say: "An agent reads a real headline and turns it into an event the plan has to survive.", google: ["Gemini", "Search grounding"] },
  { id: "place", chapter: "The decision", title: "Place an EV charging hub", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Point tool", "Recommended EV site", "EV charging hub", "Second-life battery", "Add to world"], targets: ["Draw a point", "Recommended EV site", "EV charging hub", "Second-life battery", "Add to world"], say: "Placed by hand, no prompt, on the site the demand screen ranks first. Second-life equipment lowers the cost and the build carbon. The district is then simulated year by year with the hub in it.", google: ["Maps 3D", "Cloud Run"] },
  { id: "numbers", chapter: "The decision", title: "Read the result", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Result", "Carbon avoided with its range", "How people respond, and who benefits"], targets: ["Result", null, null], say: "Not one number: a range, from re-running the district many times. The switch between car, bus and train comes from a travel choice model fitted on household surveys.", google: ["Cloud Run"] },
  { id: "events", chapter: "Stress it", title: "Inject a shock", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Stress test", "Inject an event", "Add a heatwave, then a fuel price rise"], targets: ["Stress test", "Inject an event", null], say: "A plan that only works on a calm day is not a plan. Shocks are injected and the result is recomputed.", google: ["Cloud Run"] },
  { id: "challenge", chapter: "Stress it", title: "Challenge the plan", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Stress test", "Challenge", "Challenge this plan"], targets: ["Stress test", "Challenge", "Challenge this plan"], say: "Fixed checks run first. Then a second model writes its own objections, and every figure it uses is checked against the simulation.", google: ["Gemini"] },
  { id: "comply", chapter: "Rules and money", title: "Check the rules", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Rules", "Open one rule to see its clause"], targets: ["Rules", null], say: "The EV Charging Act, the carbon tax as it stands in law, and the Singapore-Asia Taxonomy. Each rule cites its clause.", google: ["Gemini"] },
  { id: "site", chapter: "Rules and money", title: "Can it be built here?", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Rules", "Site check"], targets: ["Rules", "Site check"], say: "The ground is checked: buildings, rail reserves, the planning boundary and the grid connection.", google: ["Maps 3D"] },
  { id: "suppliers", chapter: "Circular economy", title: "Buy second-life", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Suppliers", "Screen this vendor", "Read its sources, score and band"], targets: ["Suppliers", "Screen this vendor", null], say: "The hub was added with a second-life battery, which costs less and carries less build carbon. Each seller is checked the way a bank checks a customer: no source, no points, and a person decides.", google: ["Gemini", "Search grounding"] },
  { id: "residents", chapter: "Ask residents", title: "Put it to a vote", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Residents", "Show the QR code", "Watch the tally move"], targets: ["Residents", null, null], say: "Residents scan and vote on each change, in any of 13 languages. The tally on this screen is live.", google: ["Firestore", "Gemini speech"] },
  { id: "brief", chapter: "Deliver it", title: "The decision brief", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Report", "Open the decision brief", "Read the verdict: fund, study or defer", "PowerPoint", "Close the brief"], targets: ["Report", "Open the decision brief", null, "PowerPoint", "Close the brief"], say: "A brief a committee can act on, and a deck that carries the organisation’s own name.", google: ["Gemini"] },
  { id: "paid", chapter: "Deliver it", title: "Pay on proof", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Fund and pay", "Paid check", "Order a check on the hub"], targets: ["Fund and pay", "Paid check", null], say: "A checker photographs the site. Two readers judge the photo. PayPal pays only if it passes.", google: ["Gemini vision", "Gemini Decisions"] },
  { id: "own-model", chapter: "Our own model", title: "Read in this browser", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Decide", "Tick “In this browser”", "Type “add a bus stop near the library”"], targets: ["Decide", "In this browser", "Describe an edit to the plan"], say: "That sentence never left this laptop. A small model we fine-tuned reads it inside the tab.", google: ["Gemma"] },
  { id: "voice", chapter: "The bad decision", title: "Ask Gaia for a road", href: "/sg", place: "Jurong East, Singapore", via: "stay", doing: ["Decide", "Also here", "Talk to Gaia", "Press the microphone", "Say “Build a new road by Jurong East station”", "Ask “Why not?”, then “What should I do instead?”", "Say “Add the shaded walkway”", "Slow network: the numbered recorded answers"], targets: ["Decide", "Also here", "Talk to Gaia", "Start talking to the city", null, null, null, "1. Build a new road"], say: "Gaia refuses the road: it runs through a building, costs about 150 tonnes of carbon to build and saves none. Asked what to do instead, she offers what does count, and builds it.", google: ["Gemini Live", "Gemini Decisions"] },
  { id: "owner", chapter: "Thailand", title: "One home roof", href: "/bangkok?roof=13.6680,100.6340", place: "Bang Na, Thailand", via: { fly: { from: "SG", to: "TH" } }, doing: ["The roof is scanned on arrival", "See it installed", "What the state gives back", "Installers we checked"], targets: [null, "See it installed", null, null], say: "Google measured this roof. The yield is panels times sun hours, less haze; the payback uses the Thai tariff, the tax deduction and the buy-back. The installers went through the same supplier check.", google: ["Solar API", "Photorealistic 3D Tiles", "Gemini image"] },
  { id: "officer", chapter: "India", title: "The food officer", href: "/india?layer=food", place: "All districts, India", via: { fly: { from: "TH", to: "IN" } }, doing: ["Pick the El Niño case", "Click the top district", "Move grain early with the slider", "Pay on a trigger"], say: "The harvest is forecast for 753 districts. Where it falls short, the officer sees who would cut meals and what moving grain early would save.", google: ["Gemini", "BigQuery"] },
];

export const WALK_KEY = "helios-walkthrough";

export interface WalkState {
  on: boolean;
  index: number;
}

export function parseWalkState(raw: string | null): WalkState {
  try {
    const v = JSON.parse(raw ?? "null");
    if (v && v.on === true && Number.isInteger(v.index) && v.index >= 0 && v.index < WALK_STEPS.length) return { on: true, index: v.index };
  } catch {
    // not ours
  }
  return { on: false, index: 0 };
}

/** The step after moving by `dir`, held at both ends. */
export const moveStep = (index: number, dir: -1 | 1): number => Math.min(WALK_STEPS.length - 1, Math.max(0, index + dir));

/** The page a flight between two countries starts from; it opens `next` when the globe lands. Codes are those of lib/cities.ts. */
export const flightHref = (from: string, to: string, next: string) => `/fly?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&next=${encodeURIComponent(next)}`;

export function hrefOf(step: WalkStep, saved: Saved): { href: string; missing: boolean } {
  if (typeof step.href === "string") return { href: step.href, missing: false };
  const found = step.href(saved);
  return found ? { href: found, missing: false } : { href: step.fallback ?? "/", missing: true };
}

const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

/** Reads the newest vote and site check this browser created. Ids are checked before they reach a link. */
export function readSaved(storage: Pick<Storage, "getItem" | "key" | "length">): Saved {
  let consultId: string | null = null;
  let checkId: string | null = null;
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k?.startsWith("helios-consult:")) continue;
      const v = JSON.parse(storage.getItem(k) ?? "null");
      if (v && typeof v.id === "string" && ID_RE.test(v.id)) consultId = v.id;
    }
    const pairs = JSON.parse(storage.getItem("helios-pay-keys") ?? "[]");
    const first = Array.isArray(pairs) ? pairs.find((p) => p && typeof p.id === "string" && ID_RE.test(p.id)) : null;
    if (first) checkId = first.id;
  } catch {
    // storage blocked or malformed: the steps fall back
  }
  return { consultId, checkId };
}
