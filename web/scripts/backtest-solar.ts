// Solar sizing against built and tendered installations and against published yields. Published
// figures are in data/backtests/observed.json. Nothing is fitted: this prints the model beside each
// figure and the size of the miss. Run: npx tsx scripts/backtest-solar.ts
import { readAreaFile } from "../lib/compass/data";
import { ringAreaM2, roofSolar, SOLAR } from "../lib/compass/energy/solarSizing";
import { getTariff, irradianceAt } from "../lib/finance";
import observed from "../data/backtests/observed.json";
import areasFile from "../data/sg/areas.json";
import hdb from "../data/sg/hdb_blocks.json";

const seen = Object.fromEntries(observed.solar.rows.map((r) => [r.id, r])) as Record<string, (typeof observed.solar.rows)[number] & { roof_m2?: number }>;
const pct = (model: number, real: number) => `${model >= real ? "+" : ""}${((model / real - 1) * 100).toFixed(0)}%`;
let scored = 0, close = 0;
const line = (what: string, model: number, real: number, unit: string, id: string, digits = 0) => {
  const read = seen[id].check === "read";
  const ok = Math.abs(model / real - 1) <= 0.15;
  if (read) {
    scored++;
    if (ok) close++;
  }
  console.log(`  ${what.padEnd(62)} published ${real.toFixed(digits).padStart(8)} ${unit.padEnd(12)} model ${model.toFixed(digits).padStart(8)}   ${pct(model, real)}${read ? "" : "   (figure not read at source; not scored)"}`);
};
const inPolygon = (p: [number, number], ring: [number, number][]) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

(async () => {
  console.log("Size of an installation from its roof");
  const port = seen.jurong_port_kwp;
  line("Jurong Port warehouse roofs, 95,000 m2", roofSolar(port.roof_m2!).kwp, port.value, "kWp", "jurong_port_kwp");

  // Public housing blocks: the mapped footprint under each block's address point, in every area with a building file.
  const points = (hdb as unknown as { points: [number, number][] }).points;
  const footprints: number[] = [];
  for (const a of (areasFile as any).areas.filter((x: any) => x.simulation === "ready")) {
    let buildings: { polygon: [number, number][] }[] = [];
    try {
      buildings = (JSON.parse(await readAreaFile(a.id, "vector")).buildings ?? []).filter((b: any) => (b.polygon ?? []).length > 2);
    } catch {
      continue;
    }
    const boxes = buildings.map((b) => {
      const xs = b.polygon.map((p) => p[0]), ys = b.polygon.map((p) => p[1]);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    });
    const used = new Set<number>();
    for (const p of points) {
      for (let i = 0; i < buildings.length; i++) {
        const bx = boxes[i];
        if (used.has(i) || p[0] < bx[0] || p[0] > bx[2] || p[1] < bx[1] || p[1] > bx[3] || !inPolygon(p, buildings[i].polygon)) continue;
        used.add(i);
        footprints.push(ringAreaM2(buildings[i].polygon));
        break;
      }
    }
  }
  footprints.sort((x, y) => x - y);
  if (footprints.length) {
    const mean = footprints.reduce((s, x) => s + x, 0) / footprints.length, median = footprints[Math.floor(footprints.length / 2)];
    console.log(`  ${footprints.length.toLocaleString("en-US")} public housing blocks matched to a mapped footprint: mean ${mean.toFixed(0)} m2, median ${median.toFixed(0)} m2`);
    line("Public housing block of mean footprint", roofSolar(mean, "public_housing").kwp, seen.hdb_kwp_per_block.value, "kWp a block", "hdb_kwp_per_block", 1);
    const useNeeded = seen.hdb_kwp_per_block.value / (mean * SOLAR.kwpPerM2);
    console.log(`  ${"".padEnd(62)} the published capacity needs ${(useNeeded * 100).toFixed(0)}% of that roof under panels; the model uses ${(SOLAR.usableRoofPublicHousing * 100).toFixed(0)}%`);
  } else console.log("  no public housing block could be matched to a mapped footprint");

  console.log("\nThe parts of the sizing rule");
  console.log(`  panel power per m2 of panel: model ${SOLAR.kwpPerM2}; published ${seen.panel_density_low.value} to ${seen.panel_density_high.value} — ${SOLAR.kwpPerM2 >= seen.panel_density_low.value && SOLAR.kwpPerM2 <= seen.panel_density_high.value ? "inside" : "outside"}`);
  line("Share of a public housing roof under panels", SOLAR.usableRoofPublicHousing, seen.roof_use_hdb.value, "", "roof_use_hdb", 2);
  line("Share of a commercial roof under panels", SOLAR.usableRoof, seen.roof_use_commercial.value, "", "roof_use_commercial", 2);

  console.log("\nEnergy from each kWp in a year");
  const fallback = (cc: string, lat: number) => irradianceAt(cc, lat) * (getTariff(cc).performance_ratio ?? 0.77);
  line("Singapore, public housing target (expected)", SOLAR.yieldKWhPerKwp, seen.sg_yield_hdb_target.value, "kWh/kWp", "sg_yield_hdb_target");
  line("Singapore, sixth public tender (expected minimum)", SOLAR.yieldKWhPerKwp, seen.sg_yield_solarnova6.value, "kWh/kWp", "sg_yield_solarnova6");
  console.log("  Vietnam's yield is now taken from these two figures, so the next two rows are no longer independent tests.");
  line("Hanoi (utility's theoretical figure)", fallback("VN", 21.03), seen.hanoi_yield.value, "kWh/kWp", "hanoi_yield");
  line("Ho Chi Minh City (utility's theoretical figure)", fallback("VN", 10.8), seen.hcmc_yield.value, "kWh/kWp", "hcmc_yield");
  // India: the area-based estimate uses 1,800 kWh per kWp before conversion losses and 0.85 after them.
  line("Bengaluru, one measured 20 kWp roof", 1800 * 0.85, seen.bengaluru_yield_measured.value, "kWh/kWp", "bengaluru_yield_measured");
  console.log(`\n${close} of ${scored} scored comparisons are within 15% of the published figure`);
})();
