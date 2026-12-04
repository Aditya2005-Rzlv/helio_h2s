// Checks for lib/flood/foodAccess.ts. Run: npx tsx scripts/verify-flood-foodaccess.ts
import { foodAccess, foodAccessChange, HOUSEHOLD_SIZE, NFSA_NATIONAL_COVERAGE, type FoodAccessResult } from "../lib/flood/foodAccess";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => { if (cond) pass++; else { fail++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); } };

const r = foodAccess({ peopleInWater: 30_000, roadKmCut: 41.26, daysCutOff: 6, rationCardShare: 0.5 }) as FoodAccessResult;
// 15,000 holders x 5 kg / 30 days x 6 days = 15,000 kg = 15 t; everyone: 30 t.
ok("entitlement is holders x ration x days", r.entitlementTonnes === 15 && r.everyoneTonnes === 30, `${r.entitlementTonnes}, ${r.everyoneTonnes}`);
ok("households use the stated size", r.householdsCutOff === Math.round(30_000 / HOUSEHOLD_SIZE) && r.cardHolders === 15_000);
ok("road length is carried, rounded", r.roadKmCut === 41.3);
const d = foodAccess({ peopleInWater: 30_000, daysCutOff: 6 }) as FoodAccessResult;
ok("without a local share the national ceiling is used and said", d.cardHolders === Math.round(30_000 * NFSA_NATIONAL_COVERAGE) && /not known here/.test(d.basis[2].value) && d.roadKmCut === null);
ok("every basis row is labelled", d.basis.length === 5 && d.basis.every((b) => ["modelled", "assumed", "measured"].includes(b.label)));
ok("zero days needs no grain", (foodAccess({ peopleInWater: 30_000, daysCutOff: 0 }) as FoodAccessResult).entitlementTonnes === 0);
ok("nobody in water needs no grain", (foodAccess({ peopleInWater: 0, daysCutOff: 10 }) as FoodAccessResult).everyoneTonnes === 0);
ok("bad inputs are refused", "error" in foodAccess({ peopleInWater: -1, daysCutOff: 3 }) && "error" in foodAccess({ peopleInWater: 10, daysCutOff: 90 }) && "error" in foodAccess({ peopleInWater: NaN, daysCutOff: 3 }));
ok("share is kept inside 0 to 1", (foodAccess({ peopleInWater: 100, daysCutOff: 3, rationCardShare: 4 }) as FoodAccessResult).cardHolders === 100);
const less = foodAccess({ peopleInWater: 24_000, daysCutOff: 6, rationCardShare: 0.5 }) as FoodAccessResult;
const ch = foodAccessChange(r, less);
ok("a what-if that keeps people dry lowers the grain needed", ch.people === -6_000 && ch.entitlementTonnes === -3);

console.log(`flood-foodaccess: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
