// Item 7 (continued) — what does the optimiser actually recommend across all 47 ready areas?
// If the answer is the same package everywhere, "stable" just means "does not look at the area".
// Run: npx tsx scripts/stress/s7b-optimiser-all-areas.ts
import { promises as fs } from "fs";
import path from "path";
import { loadBaselineWorld, mdTable, writeOut, r, START, END } from "./lib";
import { suggestModifiers } from "@/lib/compass/optimizer/suggestModifiers";
import { DISTRICT_BUDGET_USD } from "@/lib/compass/finance/intervention";
import { loadFeasibilityGeo } from "@/lib/compass/feasibility/geoData";

const fam = (id: string) => id.split("_")[1] ?? id;
(async () => {
  const areas = (JSON.parse(await fs.readFile(path.join(process.cwd(), "data", "sg", "areas.json"), "utf-8")).areas as any[]).filter((a) => a.simulation === "ready");
  const geo = await loadFeasibilityGeo();
  const rows: any[] = []; const shapes = new Map<string, number>(); let solar2 = 0, solarShareSum = 0, n = 0; const blockedShare: number[] = [];
  for (const a of areas) {
    const world = await loadBaselineWorld(a.id, 2026);
    let evSites: any[] = [];
    if (a.id === "jurong_east") evSites = JSON.parse(await fs.readFile(path.join(process.cwd(), "data", "ev_candidate_sites.json"), "utf-8")).sites ?? [];
    const o = suggestModifiers(world, { budgetUsd: DISTRICT_BUDGET_USD, startYear: START, endYear: END, pathway: "target_achieved", shocks: [], evSites, existingModifierIds: [], geo });
    const ids = o.package?.ids ?? [];
    const fams = ids.map(fam).sort();
    const shape = fams.join("+") || "(nothing)";
    shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
    const picked = o.suggestions.filter((s) => s.selected);
    const sumAlone = picked.reduce((s, x) => s + x.aloneAvoidedT, 0);
    const solarAlone = picked.filter((x) => fam(x.modifier.id) === "solar").reduce((s, x) => s + x.aloneAvoidedT, 0);
    const blocked = o.suggestions.filter((s) => !s.feasibility.feasible).length;
    const trips = world.edges.reduce((s, e) => s + e.totalTripsDaily, 0);
    n++; if (fams.filter((f) => f === "solar").length === 2) solar2++;
    solarShareSum += sumAlone > 0 ? solarAlone / sumAlone : 0;
    blockedShare.push(o.considered ? blocked / o.considered : 0);
    rows.push([a.id, r(trips, 0), o.considered, blocked, shape, o.package?.cumulativeCO2AvoidedTonnes ?? 0, sumAlone > 0 ? `${r((solarAlone / sumAlone) * 100, 0)}%` : "—", o.package?.capexUsd ?? 0, o.package?.heatExposureReducedPct ?? 0]);
  }
  rows.sort((x, y) => y[1] - x[1]);
  const sh = [...shapes.entries()].sort((a, b) => b[1] - a[1]).map(([s, c]) => [s, c, `${r((c / n) * 100, 0)}%`]);
  const text = `### What the optimiser recommends in every ready area (item 7, continued)\n\nReproduce: \`npx tsx scripts/stress/s7b-optimiser-all-areas.ts\`\n\n${n} areas, budget US$${DISTRICT_BUDGET_USD.toLocaleString("en-US")} each. Areas whose package contains two solar canopies: **${solar2} of ${n}**. Mean share of the picked candidates' CO2 that comes from the solar canopies: **${r((solarShareSum / n) * 100, 0)}%**. Mean share of candidates removed by the placement screen: ${r((blockedShare.reduce((a, b) => a + b, 0) / n) * 100, 0)}%.\n\n#### Package "shape" (kinds picked)\n\n` + mdTable(["kinds in the recommended package", "areas", "share"], sh) +
    `\n\n#### Per area (sorted by travel demand in the model)\n\n` + mdTable(["area", "trips/day in model", "candidates", "blocked by placement screen", "package", "package CO2 t (10 yr)", "share from solar", "capex US$", "heat %"], rows) + "\n";
  await writeOut("s7b-optimiser-all-areas", text, { rows, sh });
})();
