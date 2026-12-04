// HELIOS Next — on/off switches for the features built on the feature/helios-next branch.
// Everything defaults OFF, so the app behaves exactly as before unless a switch is turned on.
//
// Turn on:
//   • URL:   /sg/jurong_east?next=all           (or ?next=objects3d,chat — remembered for the browser)
//   • URL:   ?next=off                          (forget it again)
//   • Build: NEXT_PUBLIC_HELIOS_NEXT=all        (or a comma list) for a whole deployment

import { useEffect, useState } from "react";

export const FLAG_IDS = ["objects3d", "chat", "newKinds", "trust", "voice", "tour", "ar", "builtCheck", "indiaWarning", "paidCheck", "food", "farm", "passport", "consult", "autopilot", "townhall", "headline", "blockCard", "contract", "budget", "apply", "transplant", "orbit", "instant", "feasibility", "live", "planOptions", "challenger", "vendorCheck", "alerts", "planReality", "warningTriggers", "newsWatch", "tabletop"] as const;
export type FlagId = (typeof FLAG_IDS)[number];
export type Flags = Record<FlagId, boolean>;

export const FLAG_LABEL: Record<FlagId, string> = {
  objects3d: "3D objects and evolving scene",
  chat: "Chat editing and Ask a building",
  newKinds: "New change types",
  trust: "Plain-language and trust layer",
  voice: "Voice and languages",
  tour: "AI-directed tour",
  ar: "AR Scan",
  builtCheck: "Was it built? photo check",
  indiaWarning: "India early warning",
  paidCheck: "Paid site check (PayPal sandbox)",
  food: "Food: import stress test and food access",
  farm: "Rooftop farm simulator",
  passport: "Decision passport",
  consult: "Residents scan and vote",
  autopilot: "Autopilot plan search and stress attack",
  townhall: "Simulated town hall",
  headline: "Herald: news headline to simulation",
  blockCard: "My block card",
  contract: "Outcome contract (PayPal sandbox)",
  budget: "Budget game",
  apply: "Application helper",
  transplant: "Carry a plan to another city",
  orbit: "Before and after from satellite",
  instant: "Instant estimate from the fast model",
  feasibility: "Feasibility screen for each change",
  live: "Talk to the city (live voice)",
  planOptions: "Three plans for one budget",
  challenger: "Independent challenge of a plan",
  vendorCheck: "Vendor screening (press and directory)",
  alerts: "Alerts over Telegram (officer-approved)",
  planReality: "Plan versus reality (phone at the site)",
  warningTriggers: "Warning rule design for heat and heavy rain",
  newsWatch: "Daily news watch (press scan)",
  tabletop: "Tabletop city (tokens on a printed map, read by a camera)",
};

const KEY = "helios-next-flags";
const NONE: Flags = Object.fromEntries(FLAG_IDS.map((f) => [f, false])) as Flags;

export function parseFlags(spec: string | null | undefined): Flags {
  const out = { ...NONE };
  if (!spec) return out;
  const parts = spec.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.includes("all")) return Object.fromEntries(FLAG_IDS.map((f) => [f, true])) as Flags;
  for (const p of parts) if ((FLAG_IDS as readonly string[]).includes(p)) out[p as FlagId] = true;
  return out;
}

/** Remember every tool as switched on in this browser, as the ?next=all address parameter does. */
export function rememberAllFlags(storage: Pick<Storage, "setItem"> | null | undefined): void {
  try {
    storage?.setItem(KEY, "all");
  } catch {
    // storage blocked: the tools named in the build still show
  }
}

/** Flags from the build environment only (safe on the server and during the first render). */
export const envFlags = (): Flags => parseFlags(process.env.NEXT_PUBLIC_HELIOS_NEXT);

/** Client hook: env switches, then the ?next= URL parameter (remembered in localStorage). */
export function useFlags(): Flags {
  const [flags, setFlags] = useState<Flags>(envFlags);
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get("next");
      if (q === "off") localStorage.removeItem(KEY);
      else if (q) localStorage.setItem(KEY, q);
      const stored = localStorage.getItem(KEY);
      const env = envFlags();
      const local = parseFlags(stored);
      setFlags(Object.fromEntries(FLAG_IDS.map((f) => [f, env[f] || local[f]])) as Flags);
    } catch {}
  }, []);
  return flags;
}

export const anyFlag = (f: Flags) => FLAG_IDS.some((id) => f[id]);
