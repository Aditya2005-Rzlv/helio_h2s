// Checks for the food layer's glue: data files against the contract, briefings, and food site checks.
// Run: npx tsx scripts/verify-food-ui.ts
import districtsJson from "../data/food/districts.json";
import backtestJson from "../data/food/backtest.json";
import cardJson from "../data/food/model_card.json";
import bufferJson from "../data/food/buffer.json";
import { simulateFood } from "../lib/food/engine";
import { briefingFacts, briefingPrompt, checkBriefing, codeBriefing, BRIEFING_ROLES } from "../lib/food/briefing";
import { FOOD_CHECK_IDS, FOOD_SITE_CHECKS, foodCheckChange, foodCheckOf } from "../lib/food/siteChecks";
import { builtCheckPrompt, expectedEvidence } from "../lib/next/builtCheck";
import { pickModifier } from "../lib/next/builtCheckRun";
import { quoteCheck } from "../lib/next/pay/rules";
import { FOOD_SCENARIOS, type BacktestYear, type FoodDistrict, type ModelCard } from "../lib/food/types";
import { parseFlags } from "../lib/next/flags";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : ` — ${detail}`}`); };

const D = districtsJson as unknown as FoodDistrict[];
const B = backtestJson as unknown as BacktestYear[];
const C = cardJson as unknown as ModelCard;

console.log("Data files");
check("753 districts", D.length === 753, String(D.length));
check("district codes are unique", new Set(D.map((d) => d.lgd)).size === D.length);
check("every district has a place", D.every((d) => Number.isFinite(d.lon) && Number.isFinite(d.lat)));
check("22 newer districts have no population figure, and the model card says so", D.filter((d) => !(d.pop > 0)).length === 22 && C.caveats.some((c) => /no population figure/.test(c)));
check("need is people × 0.18 t", D.every((d) => Math.abs(d.needT - d.pop * 0.18) <= Math.max(1, d.needT * 0.001)));
const modelled = D.filter((d) => d.shock.neutral);
check("689 districts have forecasts", modelled.length === 689, String(modelled.length));
check("ranges are ordered low ≤ likely ≤ high in every scenario", modelled.every((d) => FOOD_SCENARIOS.every((s) => { const r = d.shock[s]!; return r.p10 <= r.p50 && r.p50 <= r.p90; })));
const med = (s: (typeof FOOD_SCENARIOS)[number]) => { const v = modelled.map((d) => d.shock[s]!.p50).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
check("a strong El Niño is worse than El Niño, which is worse than a normal year (median district)", med("elnino_strong") < med("elnino") && med("elnino") < med("neutral"), `${med("elnino_strong")} ${med("elnino")} ${med("neutral")}`);
check("La Niña is better than a normal year (median district)", med("lanina") > med("neutral"));
check("back-test covers 2003 to 2024", B.length === 22 && B[0].year === 2003 && B[21].year === 2024);
const rows = B.flatMap((y) => y.rows);
check("back-test has 13,306 district-years", rows.length === 13306, String(rows.length));
const scored = rows.filter((r) => r.pred !== null);
const inside = scored.filter((r) => r.actual >= r.lo! && r.actual <= r.hi!).length / scored.length;
check("no forecast before 2008 (needs five earlier years)", B.filter((y) => y.year < 2008).every((y) => y.rows.every((r) => r.pred === null)));
check("75% to 90% of outcomes fall inside the shipped ranges", inside > 0.75 && inside < 0.9, inside.toFixed(3));
check("the model card reports that same coverage honestly (out-of-sample figure within 3 points)", Math.abs(C.rangeCoverage.forward - inside) < 0.03, `${C.rangeCoverage.forward} vs ${inside.toFixed(3)}`);
check("model card panel matches the back-test", C.panel.districtYears === rows.length && C.panel.districts === 689);
check("forward test beats always guessing normal", C.forward.helios.mae < C.forward.predictZeroMae);
check("HELIOS beats the reference on rank correlation and error, same rows", C.leaveOneYearOut.helios.rho > C.leaveOneYearOut.reference.rho && C.leaveOneYearOut.helios.mae < C.leaveOneYearOut.reference.mae && C.leaveOneYearOut.helios.n === C.leaveOneYearOut.reference.n);
check("the gain's 90% interval is above zero", C.leaveOneYearOut.rhoGainCi90[0] > 0);
check("the reference project is credited in the sources", C.sources.some((s) => /AnnaDrishti/.test(s.name)));
check("the card states caveats", C.caveats.length >= 5);
check("grain stock has a date and a source", typeof (bufferJson as any).asOf === "string" && typeof (bufferJson as any).source === "string");

console.log("Briefings");
const d = D.find((x) => x.name === "Bhilwara")!;
const r = simulateFood(d, { scenario: "elnino_strong" }, [{ kind: "cash_transfer", inrPerHousehold: 3000, groups: ["rural_labour", "urban_poor"] }]);
const facts = briefingFacts(r);
check("fact list is not empty and every fact is labelled", facts.length > 15 && facts.every((f) => ["measured", "modelled", "assumed"].includes(f.basis) && Number.isFinite(f.value)));
for (const role of BRIEFING_ROLES.filter((x) => x !== "officer")) {
  const text = codeBriefing(r, role).join(" ");
  const c = checkBriefing(text, facts);
  check(`code-written ${role} briefing uses only numbers from the fact list`, c.ok, c.unsupported.join(", "));
}
check("a made-up number is caught", !checkBriefing(`About 987,654 people are affected in ${d.name}.`, facts).ok);
check("a number from the list passes", checkBriefing(`About ${Math.round(r.peopleCuttingMeals).toLocaleString("en-IN")} people cut meals.`, facts).ok);
check("the prompt forbids new numbers and lists the facts", /ONLY the numbers/.test(briefingPrompt(r, "officer", facts)) && briefingPrompt(r, "officer", facts).includes(String(facts[0].value)));

console.log("Food site checks");
for (const id of FOOD_CHECK_IDS) {
  const m = foodCheckChange(id, "Shop 14, Mandal", 74.63, 25.35, 2026);
  const picked = pickModifier(m);
  check(`${id}: accepted by the paid check`, !!picked && picked.kind === `food:${id}`);
  const ev = expectedEvidence(m as any);
  check(`${id}: evidence comes from the food check, with its own question`, ev.kindLabel === FOOD_SITE_CHECKS[id].label && ev.items.length >= 3 && !!ev.question);
  check(`${id}: the prompt asks the food question, not "is it built"`, builtCheckPrompt(m as any).includes(FOOD_SITE_CHECKS[id].question) && !/is the planned change visibly built/.test(builtCheckPrompt(m as any)));
  check(`${id}: priced as a single-point visit`, quoteCheck(m as any).lines.length === 1);
}
check("an ordinary change is unaffected", foodCheckOf("solar") === null && foodCheckOf(undefined) === null && !expectedEvidence({ kind: "solar", effects: {} } as any).question);
check("an unknown food kind is not treated as a food check", foodCheckOf("food:nonsense") === null);

console.log("Switches");
check("food and farm switches exist and default off", parseFlags("").food === false && parseFlags("").farm === false && parseFlags("food,farm").food && parseFlags("all").farm);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
