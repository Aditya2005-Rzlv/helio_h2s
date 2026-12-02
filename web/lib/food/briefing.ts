// HELIOS Food — district briefings.
//
// The numbers in a briefing come from code (the yield model and the food engine). A language model may
// only reword them: its text is checked number by number against the fact list, and if any number is
// not in the list the code-written briefing is used instead.

import { checkNumbers } from "@/lib/next/numbers";
import { explain, type FoodResult } from "./engine";
import { GROUP_LABEL, RUNG_LABEL } from "./params";

export type BriefingRole = "resident" | "officer" | "planner";
export const BRIEFING_ROLES: BriefingRole[] = ["resident", "officer", "planner"];
export const ROLE_LABEL: Record<BriefingRole, string> = {
  resident: "Resident or farmer",
  officer: "District officer",
  planner: "State or national planner",
};

export interface BriefingFact {
  id: string;
  label: string;
  value: number;
  unit: string;
  basis: "measured" | "modelled" | "assumed";
}

const r0 = (x: number) => Math.round(x);
const r1 = (x: number) => Math.round(x * 10) / 10;

/** Every number a briefing is allowed to use. */
export function briefingFacts(r: FoodResult): BriefingFact[] {
  const f: BriefingFact[] = [];
  const add = (id: string, label: string, value: number | null | undefined, unit: string, basis: BriefingFact["basis"]) => {
    if (value === null || value === undefined || !Number.isFinite(value)) return;
    f.push({ id, label, value, unit, basis });
  };
  add("population", "People in the district", r.district.pop, "people", "measured");
  add("yield_likely", "Likely change in grain yield against trend", r1(r.shock.yieldChangePct.p50), "%", "modelled");
  add("yield_low", "Poor-harvest end of the range", r1(r.shock.yieldChangePct.p10), "%", "modelled");
  add("yield_high", "Good-harvest end of the range", r1(r.shock.yieldChangePct.p90), "%", "modelled");
  add("price_rise", "Grain price rise", r1(r.shock.priceRisePct), "%", r.shock.priceRiseSource === "override" ? "assumed" : "modelled");
  add("need_t", "Grain needed in a year", r0(r.balance.needT), "tonnes", "measured");
  add("prod_t", "Grain grown in the latest year", r.balance.prodT === null ? null : r0(r.balance.prodT), "tonnes", "measured");
  add("ration_t", "Grain given out through ration shops in a year", r.balance.rationT === null ? null : r0(r.balance.rationT), "tonnes", "measured");
  add("months_covered", "Months of need the local harvest covers", r.balance.monthsCovered ? r1(r.balance.monthsCovered.p50) : null, "months", "modelled");
  add("cutting_no_action", "People cutting meals in the worst month with no action", r0(r.peopleCuttingMealsNoDecisions), "people", "modelled");
  add("cutting", "People cutting meals in the worst month with the chosen actions", r0(r.peopleCuttingMeals), "people", "modelled");
  add("cutting_low", "Low end of people cutting meals", r0(r.peopleCuttingMealsLow), "people", "modelled");
  add("cutting_high", "High end of people cutting meals", r0(r.peopleCuttingMealsHigh), "people", "modelled");
  add("protected", "People protected by the chosen actions", r0(r.peopleProtected), "people", "modelled");
  add("children_no_action", "Children under five at risk with no action", r0(r.childrenAtRiskNoDecisions), "children", "modelled");
  add("children", "Children under five at risk with the chosen actions", r0(r.childrenAtRisk), "children", "modelled");
  add("children_protected", "Children protected", r0(r.childrenProtected), "children", "modelled");
  add("cost", "Cost of the chosen actions", r0(r.totalCostInr), "rupees", "assumed");
  add("cost_lakh", "Cost of the chosen actions", r1(r.totalCostInr / 1e5), "lakh rupees", "assumed");
  add("cost_crore", "Cost of the chosen actions", r1(r.totalCostInr / 1e7), "crore rupees", "assumed");
  add("cost_per_person", "Cost per person protected", r.costPerPersonProtectedInr === null ? null : r0(r.costPerPersonProtectedInr), "rupees", "assumed");
  add("worst_month", "Worst month after harvest, with the actions", r.worstMonth, "month", "modelled");
  add("peak_month", "Worst month after harvest, with no action", r.peakMonth, "month", "modelled");
  for (const g of r.groups) {
    add(`group_${g.id}_people`, `${GROUP_LABEL[g.id]}: people`, r0(g.people), "people", "assumed");
    add(`group_${g.id}_cutting`, `${GROUP_LABEL[g.id]}: cutting meals with the actions`, r0(g.cuttingMeals), "people", "modelled");
    add(`group_${g.id}_cutting_no_action`, `${GROUP_LABEL[g.id]}: cutting meals with no action`, r0(g.cuttingMealsNoDecisions), "people", "modelled");
  }
  for (const d of r.decisions) {
    add(`decision_${d.kind}_amount`, `${d.label}: amount used`, r1(d.applied), d.unit, "assumed");
    add(`decision_${d.kind}_cost`, `${d.label}: cost`, r0(d.costInr), "rupees", "assumed");
    add(`decision_${d.kind}_lead`, `${d.label}: weeks needed to start`, d.leadWeeks, "weeks", "assumed");
  }
  return f;
}

/** The briefing written by code alone. Always available. */
export function codeBriefing(r: FoodResult, role: BriefingRole): string[] {
  const n = (x: number) => r0(x).toLocaleString("en-IN");
  const y = r.shock.yieldChangePct;
  const dir = (v: number) => (v < 0 ? `${r1(-v)}% below` : `${r1(v)}% above`);
  if (role === "resident") {
    const worst = [...r.groups].sort((a, b) => b.cuttingMealsNoDecisions / Math.max(1, b.people) - a.cuttingMealsNoDecisions / Math.max(1, a.people))[0];
    const poorCase = y.p10 === y.p50;
    const out = [
      poorCase
        ? `This looks at a poor harvest in ${r.district.name} (season tested: ${r.shock.scenarioLabel}): grain ${dir(y.p50)} the usual level. A harvest this poor or worse is expected about one year in ten.`
        : `Season tested: ${r.shock.scenarioLabel}. The grain harvest in ${r.district.name} is most likely ${dir(y.p50)} the usual level. It could be as low as ${dir(y.p10)} or as high as ${dir(y.p90)}.`,
      r.peopleCuttingMealsNoDecisions > 0
        ? `If nothing is done, about ${n(r.peopleCuttingMealsNoDecisions)} people could be cutting meals in the hardest month, which is month ${r.peakMonth} after harvest. ${GROUP_LABEL[worst.id]} are hit hardest.`
        : `The model does not expect households to be cutting meals in this case.`,
    ];
    if (r.decisions.some((d) => d.active)) out.push(`With the help being planned, that number falls to about ${n(r.peopleCuttingMeals)}.`);
    out.push(`These are model results, not a forecast for your household. Ask your ration shop or block office what help is open.`);
    return out;
  }
  if (role === "planner") {
    const out = [
      `${r.district.name}, ${r.district.state}: ${r.shock.scenarioLabel}. Likely yield ${dir(y.p50)} trend (range ${r1(y.p10)}% to ${r1(y.p90)}%).`,
      `With no action, about ${n(r.peopleCuttingMealsNoDecisions)} people cut meals in the worst month and about ${n(r.childrenAtRiskNoDecisions)} children under five are at risk.`,
    ];
    if (r.totalCostInr > 0)
      out.push(
        `The chosen package costs about ${n(r.totalCostInr)} rupees and protects about ${n(r.peopleProtected)} people` +
          (r.costPerPersonProtectedInr !== null ? `, or about ${n(r.costPerPersonProtectedInr)} rupees per person protected.` : `.`),
      );
    out.push(`Costs and household responses are assumed values. Replace them with local figures before any decision.`);
    return out;
  }
  return explain(r);
}

export function briefingPrompt(r: FoodResult, role: BriefingRole, facts: BriefingFact[]): string {
  const who =
    role === "resident"
      ? "a resident or farmer in the district. Use short, simple sentences a person with basic schooling can follow. Say what may happen, who is hit hardest, and what help to ask about. No advice on what to plant or buy."
      : role === "officer"
        ? "the district supply officer. Say what the model expects, when the hardest month is, what the chosen actions do, their lead times, and what to check locally first."
        : "a state or national planner comparing districts. Lead with people affected, children at risk, cost, and cost per person protected.";
  const rungs = Object.values(RUNG_LABEL).join("; ");
  return [
    `Write a short briefing (at most 110 words, plain text, no headings, no bullet symbols) for ${who}`,
    `District: ${r.district.name}, ${r.district.state}. Season case: ${r.shock.scenarioLabel}.`,
    `Rules: use ONLY the numbers in the fact list below, written exactly as given (you may add thousands separators). Do not calculate new numbers, percentages, ratios or totals. Do not give dates or years. Say clearly that these are model results with assumed costs. Coping steps households take, mildest first: ${rungs}.`,
    `Facts:`,
    ...facts.map((f) => `- ${f.label}: ${f.value} ${f.unit} (${f.basis})`),
  ].join("\n");
}

/** The text as the number check reads it: Indian digit grouping (18,01,935) and ordinary grouping are both one number. */
export const briefingPlain = (text: string): string => text.replace(/(\d),(?=\d)/g, "$1");

/** Does every number in the text appear in the fact list? */
export function checkBriefing(text: string, facts: BriefingFact[]) {
  const plain = briefingPlain(text);
  // "45% below" is the same fact as -45.
  const values = facts.flatMap((f) => (f.value < 0 ? [f.value, -f.value] : [f.value]));
  // 2015 appears in the name of the strong El Niño case; 0 to 3 are counting words.
  return checkNumbers(plain, values, (n) => n === 2015 || (Number.isInteger(n) && n >= 0 && n <= 3));
}
