// Application agent: planning and checking. Pure.
//
// The agent types only what answersFromFarm marked as answered. It has no say over values: a step
// is an answer copied in form order, and verifyFill compares what the form reports back with what
// was planned.

import { fmt, type FarmResult } from "@/lib/food/farm";
import { answersFromFarm, checklist, conceptProposal, fieldById, TENDER_FIELDS, type Answer, type AnswerOrigin, type ChecklistItem, type TenderApplicant, type TenderSite } from "./farmTender";

export interface FillStep {
  fieldId: string;
  value: string;
  origin: AnswerOrigin;
}

export interface FillReport {
  fieldId: string;
  value: string;
}

export interface FillMismatch {
  fieldId: string;
  /** Null when the form reported a field the plan never typed. */
  expected: string | null;
  /** Null when the form never reported the field. */
  reported: string | null;
}

/** The steps to type, in form order: one per answered field, none for fields left to a person. */
export function planFill(answers: Answer[]): FillStep[] {
  const order = new Map(TENDER_FIELDS.map((f, i) => [f.id, i]));
  return answers
    .filter((a): a is Extract<Answer, { from: "model" }> => a.from === "model" && order.has(a.fieldId) && !fieldById(a.fieldId)!.personOnly)
    .sort((x, y) => order.get(x.fieldId)! - order.get(y.fieldId)!)
    .map((a) => ({ fieldId: a.fieldId, value: a.value, origin: a.origin }));
}

/** Differences between what was planned and what the form says it holds. Empty when they agree. */
export function verifyFill(expected: Pick<FillStep, "fieldId" | "value">[], reported: FillReport[]): FillMismatch[] {
  const out: FillMismatch[] = [];
  const got = new Map(reported.map((r) => [r.fieldId, r.value]));
  const planned = new Set(expected.map((e) => e.fieldId));
  for (const e of expected) {
    const r = got.get(e.fieldId);
    if (r === undefined) out.push({ fieldId: e.fieldId, expected: e.value, reported: null });
    else if (r !== e.value) out.push({ fieldId: e.fieldId, expected: e.value, reported: r });
  }
  for (const r of reported) if (!planned.has(r.fieldId)) out.push({ fieldId: r.fieldId, expected: null, reported: r.value });
  return out;
}

const ORIGIN_WORDS: Record<AnswerOrigin, string> = {
  "farm model": "from the farm model",
  plan: "from the plan",
  applicant: "from the details you entered",
};

/** The log line for one step: "Expected yearly harvest: typed 18,000 kg per year, from the farm model". */
export function describeStep(step: FillStep): string {
  const field = fieldById(step.fieldId);
  const label = field?.label ?? step.fieldId;
  const from = ORIGIN_WORDS[step.origin] ?? "from the plan";
  if (!field) return `${label}: typed, ${from}`;
  if (field.type === "number") {
    const digits = (step.value.split(".")[1] ?? "").length;
    return `${label}: typed ${fmt(Number(step.value), digits)}${field.unit ? ` ${field.unit}` : ""}, ${from}`;
  }
  if (field.type === "select") return `${label}: chose ${step.value}, ${from}`;
  if (field.type === "textarea") return `${label}: typed ${step.value.split(/\s+/).filter(Boolean).length} words, written by code ${from}`;
  return `${label}: typed ${step.value}, ${from}`;
}

export interface TenderDraft {
  answers: Answer[];
  steps: FillStep[];
  checklist: ChecklistItem[];
  /** The code-written concept proposal. */
  proposal: string;
}

/** Everything the panel needs for one farm. `proposal` replaces the code paragraph when given. */
export function buildDraft(farm: FarmResult, site: TenderSite, applicant: TenderApplicant = {}, proposal?: string): TenderDraft {
  const answers = answersFromFarm(farm, site, applicant, proposal ? { proposal } : {});
  return { answers, steps: planFill(answers), checklist: checklist(answers), proposal: proposal ?? conceptProposal(farm) };
}
