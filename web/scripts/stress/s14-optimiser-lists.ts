// The optimiser's two ranked lists and its package, for a few areas (or "all").
// Run: npx tsx scripts/stress/s14-optimiser-lists.ts [area ... | all]
import { studioCandidates } from "../../lib/compass/optimizer/studioCandidates";
import areasFile from "../../data/sg/areas.json";

(async () => {
  let ids = process.argv.slice(2);
  const brief = ids[0] === "all";
  if (brief) ids = (areasFile as any).areas.filter((a: any) => a.simulation === "ready").map((a: any) => a.id);
  if (!ids.length) ids = ["jurong_east", "tampines", "outram"];
  const families: Record<string, number> = {};
  let n = 0;
  for (const a of ids) {
    const t = Date.now();
    let r;
    try {
      r = await studioCandidates(a);
    } catch (e: any) {
      console.log(`${a}: failed (${e?.message})`);
      continue;
    }
    n++;
    const picked = r.suggestions.filter((s) => s.selected);
    for (const s of picked) {
      const fam = s.modifier.id.split("_")[1];
      families[fam] = (families[fam] ?? 0) + 1;
    }
    console.log(`${brief ? "" : "\n"}${a}: ${r.considered} candidates, ${Date.now() - t} ms, package ${picked.length} picks (${picked.filter((s) => s.list === "energy").length} energy), $${r.package?.capexUsd ?? 0}, ${r.package?.cumulativeCO2AvoidedTonnes ?? 0} t`);
    if (brief) continue;
    for (const l of ["travel", "energy"] as const)
      for (const id of r.lists[l]) {
        const s = r.suggestions.find((x) => x.modifier.id === id)!;
        console.log(`  ${l} #${s.rankInList} ${s.selected ? "*" : " "} ${s.modifier.label.slice(0, 46).padEnd(46)} $${String(s.modifier.economics.capexUsd).padStart(9)} ${String(s.aloneAvoidedT).padStart(7)} t  BCR ${s.aloneBenefitCostRatio}  $/t ${s.aloneCostPerTonneUsd}${s.regrettable ? " regrettable" : ""}${s.feasibility.feasible ? "" : " infeasible"}`);
      }
  }
  if (brief) console.log(`\npicks by family across ${n} areas:`, families);
})();
