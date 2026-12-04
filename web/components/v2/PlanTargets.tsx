"use client";

// Does the plan move the area closer to each target, or further away? Every row comes from the
// rule engine's own findings for each change (lib/compass/compliance/policy.ts badgesForModifier),
// plus the simulated carbon against the planned transition. Nothing here is scored separately.

import { useMemo } from "react";
import { ArrowDownRight, ArrowRight, ArrowUpRight, Minus } from "lucide-react";
import { badgesForModifier, type Badge } from "@/lib/compass/compliance/policy";
import type { DistrictBuilding } from "@/lib/compass/compliance/facts";
import type { ScenarioResult, WorldModifier } from "@/lib/compass/flow/scenario";

type Way = "closer" | "partly" | "same" | "further" | "none";

const TARGET: Record<string, string> = {
  sat: "Singapore-Asia Taxonomy",
  gm: "Green Mark 2021",
  evca: "EV Charging Act 2022",
};

const WAY: Record<Way, { word: string; cls: string; Icon: typeof ArrowUpRight }> = {
  closer: { word: "Closer", cls: "border-emerald-400/50 bg-emerald-400/10 text-emerald-200", Icon: ArrowUpRight },
  partly: { word: "Partly", cls: "border-amber-300/50 bg-amber-300/10 text-amber-100", Icon: ArrowRight },
  same: { word: "No change", cls: "border-white/15 bg-white/[0.04] text-white/65", Icon: Minus },
  further: { word: "Further", cls: "border-red-400/50 bg-red-400/10 text-red-200", Icon: ArrowDownRight },
  none: { word: "Not required", cls: "border-white/15 bg-white/[0.04] text-white/55", Icon: Minus },
};

function wayOf(b: Badge): Way {
  if (b.key === "gm") return b.label.includes("→") ? "closer" : "same";
  if (b.key === "evca") return "none";
  if (b.tone === "good") return "closer";
  if (b.tone === "warn") return "partly";
  if (b.tone === "bad") return "further";
  return "none";
}

interface Row { id: string; target: string; change: string; found: string; detail: string; way: Way }

export default function PlanTargets({ modifiers, result, buildings, asOf }: { modifiers: WorldModifier[]; result: ScenarioResult | null; buildings: DistrictBuilding[]; asOf: string }) {
  const rows = useMemo(() => {
    const out: Row[] = [];
    if (result && modifiers.length) {
      const t = result.summary.cumulativeCO2AvoidedTonnes;
      out.push({
        id: "co2",
        target: "Transport emissions",
        change: "Whole plan",
        found: `${t >= 0 ? "" : "+"}${Math.abs(Math.round(t)).toLocaleString("en-US")} t CO₂ ${t >= 0 ? "avoided" : "added"} over 10 years`,
        detail: `Against ${result.policyPathway.label}, the transition already planned.`,
        way: t > 0 ? "closer" : t < 0 ? "further" : "same",
      });
    }
    for (const m of modifiers) {
      const host = buildings.find((b) => b.id === m.metadata.hostBuildingId) ?? null;
      for (const b of badgesForModifier(m, { asOf, host })) {
        out.push({ id: `${m.id}-${b.key}`, target: TARGET[b.key] ?? b.key, change: m.label, found: b.label, detail: b.detail, way: wayOf(b) });
      }
    }
    return out;
  }, [modifiers, result, buildings, asOf]);

  const count = (w: Way) => rows.filter((r) => r.way === w).length;
  return (
    <section className="v2-sec" aria-label="The plan against each target">
      <div className="v2-sec-head">
        <span className="v2-sec-title">This plan against each target</span>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-4 text-[12.5px] leading-snug text-white/50">Add a change to the plan to see whether it moves the area closer to each target.</p>
      ) : (
        <>
          <div className="mb-3 grid grid-cols-3 gap-2">
            {(["closer", "partly", "further"] as const).map((w) => (
              <div key={w} className="rounded-xl border border-line bg-white/[0.02] px-3 py-2.5">
                <div className="mono text-[22px] leading-none text-white">{count(w)}</div>
                <div className="mt-1.5 text-[11.5px] leading-tight text-white/50">{w === "closer" ? "Closer" : w === "partly" ? "Partly" : "Further"}</div>
              </div>
            ))}
          </div>
          <ul className="space-y-2">
            {rows.map((r) => {
              const w = WAY[r.way];
              return (
                <li key={r.id} className="flex items-start gap-3 rounded-xl border border-line bg-white/[0.02] px-3.5 py-3" title={r.detail}>
                  <span className={`mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-[11.5px] leading-none ${w.cls}`}>
                    <w.Icon size={12} aria-hidden /> {w.word}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] leading-snug text-white/90">{r.target}</span>
                    <span className="mt-0.5 block text-[12px] leading-snug text-white/55">
                      {r.change}: {r.found}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
