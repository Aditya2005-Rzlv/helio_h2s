// Freeze Agent Studio's candidate changes per area (data/studio_candidates/<area>.json).
// suggestModifiers is deterministic over frozen world data but takes 30–100 s per area on Cloud Run,
// so the studio tools route reads these files and only computes live when one is missing.
//   npx tsx scripts/precompute-studio-candidates.ts [area ...]
import { promises as fs } from "fs";
import path from "path";
import { AREAS } from "@/lib/compass/areas";
import { studioCandidates } from "@/lib/compass/optimizer/studioCandidates";

async function main() {
  const want = process.argv.slice(2);
  const areas = AREAS.filter((a) => a.simulation === "ready" && (!want.length || want.includes(a.id)));
  const dir = path.join(process.cwd(), "data", "studio_candidates");
  await fs.mkdir(dir, { recursive: true });
  for (const a of areas) {
    const t = Date.now();
    const r = await studioCandidates(a.id, true);
    await fs.writeFile(path.join(dir, `${a.id}.json`), JSON.stringify(r));
    console.log(`${a.id}: ${r.suggestions.length} candidates in ${((Date.now() - t) / 1000).toFixed(1)}s; top travel held ${r.rankStability?.topTravelHeld ?? "-"}/${r.rankStability?.sets}, top energy held ${r.rankStability?.topEnergyHeld ?? "-"}/${r.rankStability?.sets}`);
  }
}
main();
