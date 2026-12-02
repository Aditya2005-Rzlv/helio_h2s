// A short plain-language notice about the plan, for residents. Written by code from the plan and
// its simulated result, so it can be translated and read aloud with every number traceable.

import type { WorldModifier, ScenarioResult } from "@/lib/compass/world/types";
import { KIND_META, kindOf } from "./kinds";
import { measure } from "./geo";

export function residentNotice(areaName: string, modifiers: WorldModifier[], result: ScenarioResult | null): string {
  if (!modifiers.length) return `No changes are proposed for ${areaName} yet.`;
  const lines = [...modifiers]
    .sort((a, b) => a.metadata.builtYear - b.metadata.builtYear)
    .slice(0, 8)
    .map((m) => {
      const size = measure(m.geometry).text;
      return `• ${m.metadata.builtYear}: ${m.label}${size === "single site" ? "" : ` (${size})`}. ${KIND_META[kindOf(m)].plain}`;
    });
  const more = modifiers.length > 8 ? `\n…and ${modifiers.length - 8} more.` : "";
  const s = result?.summary;
  const effect = s
    ? `\n\nWhat the computer model estimates over ten years: about ${Math.round(Math.max(0, s.cumulativeCO2AvoidedTonnes)).toLocaleString("en-SG")} tonnes of CO₂ avoided, and about ${Math.round(Math.max(0, s.tripsShiftedPerDay)).toLocaleString("en-SG")} trips a day moving out of cars.${s.heatExposureReducedPct > 0 ? ` Walking routes are modelled to be ${s.heatExposureReducedPct.toFixed(1)}% less exposed to heat.` : ""}`
    : "";
  return `Proposed changes for ${areaName}\n\n${lines.join("\n")}${more}${effect}\n\nThese are modelled estimates to support discussion, not promises. Tell us what you think.`;
}
