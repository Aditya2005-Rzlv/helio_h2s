// verify-next-apply.ts: checks for the Application agent (practice tender form, answers, fill plan).
//
// Run: npx tsx scripts/verify-next-apply.ts
// No server, no browser and no Gemini: answers, steps, checklist and the concept proposal are all
// built by code from the farm model, and the wording-acceptance rule is tested with fixed strings.

import { promises as fs } from "fs";
import path from "path";
import { FARM_SYSTEMS, FARM_SYSTEM_IDS, CROP_MIX_IDS, simulateFarm, farmForGeometry, type FarmInput, type FarmResult } from "../lib/food/farm";
import { checkNumbers } from "../lib/next/numbers";
import {
  FARM_FIGURES, FIELD_FIGURE, PROPOSAL_FIELD, RENT_BID_FIELD, SOURCE_LABEL, SOURCES_ACCESSED, SOURCES_NOT_READ, TENDER_FIELDS, TENDER_SECTIONS, TENDER_SOURCES,
  acceptProposal, answersFromFarm, checkProposal, checklist, conceptProposal, designSummary, farmFacts, fieldById, proposalPrompt, type Answer,
} from "../lib/next/apply/farmTender";
import { buildDraft, describeStep, planFill, verifyFill } from "../lib/next/apply/agent";
import { readApplyRequest } from "../lib/next/apply/request";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}
const throws = (fn: () => unknown): boolean => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

const base: FarmInput = { roofAreaM2: 2096, usableShare: 0.6, system: "hydroponic_open", cropMix: "leafy", solarShare: 0 };
const site = { name: "Carpark roof farm, Jurong West", address: "Blk 517B Jurong West Street 52", roofAreaM2: 2096 };
const applicant = { company: "Example Growers Pte Ltd", contact: "A. Tan" };
const PERSON_ONLY = ["company_registration", "track_record", "financial_statements", RENT_BID_FIELD, "business_plan", "site_type", "gebiz_ready", "layout_drawing", "engineer_letter", "declaration"];

/** Every system and crop mix, plus small, split, temperate and entered-allowance roofs. */
function cases(): FarmResult[] {
  const out: FarmResult[] = [];
  for (const system of FARM_SYSTEM_IDS) for (const cropMix of CROP_MIX_IDS) out.push(simulateFarm({ ...base, system, cropMix }));
  out.push(simulateFarm({ ...base, roofAreaM2: 37 }));
  out.push(simulateFarm({ ...base, roofAreaM2: 3192, solarShare: 0.4 }));
  out.push(simulateFarm({ ...base, climate: "temperate", system: "greenhouse_hydroponic" }));
  out.push(simulateFarm({ ...base, roofAllowanceKgM2: 40 }));
  out.push(simulateFarm({ ...base, roofAreaM2: 123456.7, system: "indoor_vertical" }));
  return out;
}

async function main() {
  delete process.env.GEMINI_API_KEY;
  const farm = simulateFarm(base);
  const answers = answersFromFarm(farm, site, applicant);
  const byId = new Map(answers.map((a) => [a.fieldId, a]));
  const modelOf = (list: Answer[]) => list.filter((a): a is Extract<Answer, { from: "model" }> => a.from === "model");

  // ---- Fields and sources ----
  console.log("\nFields and sources");
  const ids = TENDER_FIELDS.map((f) => f.id);
  check("field ids are unique and usable as HTML ids", new Set(ids).size === ids.length && ids.every((id) => /^[a-z][a-z0-9_]*$/.test(id)));
  check("every field has a label, a section, a type and help", TENDER_FIELDS.every((f) => f.label && f.section && f.help && ["text", "number", "select", "textarea", "checkbox"].includes(f.type)));
  check("every field has a source label", TENDER_FIELDS.every((f) => (f.source === "tender" || f.source === "typical") && SOURCE_LABEL[f.source].length > 10));
  check("the typical label says it is not from the tender documents", SOURCE_LABEL.typical === "typical for a farm proposal (not from the tender documents)");
  const sourceIds = new Set(TENDER_SOURCES.map((s) => s.id));
  check("every tender field names a source entry with a URL", TENDER_FIELDS.filter((f) => f.source === "tender").every((f) => (f.sourceIds ?? []).length > 0 && f.sourceIds!.every((id) => sourceIds.has(id))), TENDER_FIELDS.filter((f) => f.source === "tender" && !(f.sourceIds ?? []).length).map((f) => f.id).join());
  check("no typical field claims a tender source", TENDER_FIELDS.filter((f) => f.source === "typical").every((f) => !f.sourceIds));
  check("every source has an https URL, an access date and what was verified", TENDER_SOURCES.every((s) => /^https:\/\/[^\s]+$/.test(s.url) && s.accessed === SOURCES_ACCESSED && /^\d{4}-\d{2}-\d{2}$/.test(s.accessed) && /^\d{4}-\d{2}-\d{2}$/.test(s.published) && s.verified.length > 0));
  check("pages that could not be read are listed apart and back no field", SOURCES_NOT_READ.length > 0 && SOURCES_NOT_READ.every((s) => !TENDER_SOURCES.some((t) => t.url === s.url)));
  check("the evaluated items are tender fields: bid price, production output, design and layout, business plan", [RENT_BID_FIELD, "harvest_typical_kg", "design_summary", "business_plan"].every((id) => fieldById(id)?.source === "tender" && fieldById(id)!.sourceIds!.includes("award-2021")));
  check("selects have options and sections keep form order", TENDER_FIELDS.filter((f) => f.type === "select").every((f) => (f.options ?? []).length >= 2) && TENDER_SECTIONS.length >= 4 && TENDER_SECTIONS[0] === TENDER_FIELDS[0].section);
  check("the growing-system choices are the model's systems", fieldById("farming_system")!.options!.join() === FARM_SYSTEM_IDS.map((id) => FARM_SYSTEMS[id].label).join());

  // ---- Answers ----
  console.log("\nAnswers");
  check("one answer per field, in form order", answers.length === TENDER_FIELDS.length && answers.every((a, i) => a.fieldId === TENDER_FIELDS[i].id));
  check("an answer is either typed with a basis and a note, or left to a person with a reason", answers.every((a) => (a.from === "model" ? typeof a.value === "string" && a.value.length > 0 && a.basis.length > 3 && a.note.length > 3 : a.value === null && a.why.length > 10)));
  let figuresOk = true, figureDetail = "";
  let personOk = true, rentOk = true, stepsOk = true, proposalOk = true, designOk = true, proposalDetail = "";
  for (const f of cases()) {
    const list = answersFromFarm(f, { ...site, roofAreaM2: f.roofAreaM2 }, applicant);
    for (const a of modelOf(list)) {
      const spec = FIELD_FIGURE[a.fieldId];
      if (fieldById(a.fieldId)!.type === "number") {
        const expected = spec ? FARM_FIGURES[spec.key](f).toFixed(spec.digits) : null;
        if (!spec || !a.figure || a.figure.key !== spec.key || a.value !== expected || !/^\d+(\.\d+)?$/.test(a.value)) {
          figuresOk = false;
          figureDetail = `${a.fieldId}: ${a.value} vs ${expected}`;
        }
      } else if (a.figure) figuresOk = false;
    }
    if (PERSON_ONLY.some((id) => list.find((a) => a.fieldId === id)!.from !== "person")) personOk = false;
    if (TENDER_FIELDS.some((fl) => fl.personOnly && list.find((a) => a.fieldId === fl.id)!.from !== "person")) personOk = false;
    const rent = list.find((a) => a.fieldId === RENT_BID_FIELD)!;
    if (rent.from !== "person" || rent.value !== null || /\d/.test(rent.why)) rentOk = false;
    const steps = planFill(list);
    if (steps.map((s) => s.fieldId).join() !== modelOf(list).map((a) => a.fieldId).join() || steps.some((s, i) => s.value !== modelOf(list)[i].value) || steps.some((s) => s.fieldId === RENT_BID_FIELD || fieldById(s.fieldId)!.personOnly)) stepsOk = false;
    const text = conceptProposal(f);
    const c = checkProposal(text, f);
    if (!c.ok || !/estimate/.test(text) || !/engineer must confirm/.test(text) || /[\u2013\u2014]/.test(text)) {
      proposalOk = false;
      proposalDetail = `${f.input.system}/${f.input.cropMix}: ${c.unsupported.join(", ")}`;
    }
    if (!checkProposal(designSummary(f), f).ok) designOk = false;
  }
  check("every typed number equals the farm figure it names, across systems, crops and roof sizes", figuresOk, figureDetail);
  check("person-only fields are never filled", personOk);
  check("the rent bid is never suggested, and its reason carries no figure", rentOk);
  check("spot check: yearly harvest, water and jobs are the farm's own numbers", byId.get("harvest_typical_kg")!.value === farm.kgPerYear.typical.toFixed(0) && byId.get("water_m3_year")!.value === farm.waterM3PerYear.toFixed(0) && byId.get("jobs_fte")!.value === farm.jobsFte.toFixed(1) && byId.get("site_area_m2")!.value === "2096", JSON.stringify([byId.get("harvest_typical_kg")!.value, farm.kgPerYear.typical]));
  check("site and applicant details are copied exactly, never invented", byId.get("site_name")!.value === site.name && byId.get("site_address")!.value === site.address && byId.get("company_name")!.value === applicant.company && byId.get("contact_person")!.value === applicant.contact);
  const bare = answersFromFarm(farm, { name: site.name, roofAreaM2: farm.roofAreaM2 });
  check("with no applicant details, company, contact and address are left to the person", ["company_name", "contact_person", "site_address"].every((id) => bare.find((a) => a.fieldId === id)!.from === "person"));
  check("the growing system answer is one of the form's choices", fieldById("farming_system")!.options!.includes(byId.get("farming_system")!.value as string));
  const empty = answersFromFarm(simulateFarm({ ...base, usableShare: 0 }), site, applicant);
  check("a roof with no growing area types no farm figures", modelOf(empty).every((a) => ["site_name", "site_address", "site_area_m2", "company_name", "contact_person"].includes(a.fieldId)), modelOf(empty).map((a) => a.fieldId).join());
  check("a typed answer never sits in a checkbox", modelOf(answers).every((a) => fieldById(a.fieldId)!.type !== "checkbox"));

  // ---- Checklist ----
  console.log("\nChecklist");
  const list = checklist(answers);
  check("every field left to a person is on the checklist", answers.filter((a) => a.from === "person").every((a) => list.some((i) => i.fieldId === a.fieldId)));
  check("no typed field is listed as missing", modelOf(answers).every((a) => !list.some((i) => i.fieldId === a.fieldId)));
  check("the rent bid, accounts, engineer's confirmation and layout drawing are on it", [RENT_BID_FIELD, "financial_statements", "engineer_letter", "layout_drawing", "track_record", "company_registration"].every((id) => list.some((i) => i.fieldId === id)));
  check("attachments read as attachments", list.find((i) => i.fieldId === "financial_statements")!.action === "attach" && /^Attach: /.test(list.find((i) => i.fieldId === "engineer_letter")!.label));
  check("it tells the person to check the typed answers and read the real documents", list.filter((i) => i.fieldId === null).length === 2 && list.some((i) => /Check the \d+ answers/.test(i.label)));

  // ---- Steps ----
  console.log("\nSteps and checking");
  const steps = planFill(answers);
  check("steps cover exactly the typed fields, in form order", stepsOk && steps.length === modelOf(answers).length && steps.every((s, i) => i === 0 || ids.indexOf(s.fieldId) > ids.indexOf(steps[i - 1].fieldId)));
  check("planFill drops a person-only field even if an answer claims it", planFill([...answers.filter((a) => a.fieldId !== RENT_BID_FIELD), { fieldId: RENT_BID_FIELD, value: "50000", from: "model", basis: "x", origin: "farm model", note: "x" }]).every((s) => s.fieldId !== RENT_BID_FIELD));
  const echo = steps.map((s) => ({ fieldId: s.fieldId, value: s.value }));
  check("verifyFill passes when the form reports what was planned", verifyFill(steps, echo).length === 0);
  const changed = echo.map((r) => (r.fieldId === "harvest_typical_kg" ? { ...r, value: String(Number(r.value) + 1) } : r));
  const m1 = verifyFill(steps, changed);
  check("verifyFill catches a changed value", m1.length === 1 && m1[0].fieldId === "harvest_typical_kg" && m1[0].expected === byId.get("harvest_typical_kg")!.value && m1[0].reported !== m1[0].expected);
  check("verifyFill catches a missing field", verifyFill(steps, echo.slice(1)).some((m) => m.fieldId === steps[0].fieldId && m.reported === null));
  check("verifyFill catches a field that was never planned", verifyFill(steps, [...echo, { fieldId: RENT_BID_FIELD, value: "1" }]).some((m) => m.fieldId === RENT_BID_FIELD && m.expected === null));
  const harvestLine = describeStep(steps.find((s) => s.fieldId === "harvest_typical_kg")!);
  check("log line: label, the number with separators and unit, and where it came from", harvestLine === `Expected yearly harvest: typed 31,440 kg per year, from the farm model`, harvestLine);
  check("log lines name the plan and the applicant for copied details", /from the plan$/.test(describeStep(steps.find((s) => s.fieldId === "site_name")!)) && /from the details you entered$/.test(describeStep(steps.find((s) => s.fieldId === "company_name")!)));
  check("log lines for long text give a word count, not the text", /typed \d+ words, written by code from the farm model$/.test(describeStep(steps.find((s) => s.fieldId === PROPOSAL_FIELD)!)));
  check("no log line uses a long dash", steps.every((s) => !/[\u2013\u2014]/.test(describeStep(s))));

  // ---- Proposal ----
  console.log("\nConcept proposal");
  const proposal = conceptProposal(farm);
  check("it passes the number check against the farm's figures, for every case", proposalOk, proposalDetail);
  check("the design summary passes the number check too", designOk);
  check("it names the system, the crops, the harvest range, water, power, roof load and jobs", /hydroponic, open roof/.test(proposal) && /leafy greens/.test(proposal) && proposal.includes("31,440 kg") && proposal.includes("18,864 to 50,304 kg") && /m³ of water/.test(proposal) && /kWh of electricity/.test(proposal) && /kg per m² when wet/.test(proposal) && /full-time job/.test(proposal), proposal);
  check("it calls the harvest an estimate and says an engineer must confirm the roof load", /This is an estimate/.test(proposal) && /A structural engineer must confirm that the roof can carry this load/.test(proposal));
  check("the number check is strict: a changed figure fails", !checkProposal(proposal.replace("31,440", "41,440"), farm).ok && !checkNumbers("about 999 kg", farmFacts(farm)).ok);
  check("the typed concept proposal is the code paragraph", byId.get(PROPOSAL_FIELD)!.value === proposal);
  check("a too-heavy system is said to be too heavy", /too heavy/.test(conceptProposal(simulateFarm({ ...base, roofAllowanceKgM2: 40 }))));

  console.log("\nWording pass (no model is called)");
  const tidy = proposal.replace("We propose a", "Our proposal is a").replace("Running the farm is about", "The farm needs about");
  check("a rewording that keeps every figure is accepted", acceptProposal(tidy, proposal, farm).ok === true, JSON.stringify(acceptProposal(tidy, proposal, farm)));
  check("a rewording with a new number is refused", acceptProposal(`${tidy} It will feed 5,000 families.`, proposal, farm).ok === false);
  check("a rewording that drops the engineer statement is refused", acceptProposal(tidy.replace(/A structural engineer must confirm[^.]*\./, ""), proposal, farm).ok === false);
  check("a rewording that drops the word estimate is refused", acceptProposal(tidy.replace(/estimates?/gi, "figure"), proposal, farm).ok === false);
  check("a rewording that leaves out figures, uses a long dash or is empty is refused", acceptProposal("This is an estimate. An engineer must confirm the roof.", proposal, farm).ok === false && acceptProposal(tidy.replace("Crops:", "Crops \u2014"), proposal, farm).ok === false && acceptProposal("  ", proposal, farm).ok === false);
  check("the wording instruction carries the code paragraph and asks to keep the numbers", proposalPrompt(proposal).includes(proposal) && /Keep every number/.test(proposalPrompt(proposal)));
  const withTidy = buildDraft(farm, site, applicant, tidy);
  check("an accepted rewording changes only the concept proposal field", withTidy.answers.every((a, i) => (a.fieldId === PROPOSAL_FIELD ? a.value === tidy : JSON.stringify(a) === JSON.stringify(answers[i]))) && withTidy.steps.find((s) => s.fieldId === PROPOSAL_FIELD)!.value === tidy);

  // ---- Request reading ----
  console.log("\nRequest (server recomputes the farm)");
  const square = { type: "Polygon", coordinates: [[[103.8, 1.3], [103.8005, 1.3], [103.8005, 1.3005], [103.8, 1.3005], [103.8, 1.3]]] } as const;
  const fromGeom = readApplyRequest({ geometry: square, overrides: { system: "soil_beds", kgPerYear: 999999 }, site: { name: "  Carpark\u0007 roof  " }, applicant: {} });
  check("a drawn farm is measured and simulated on the server", Math.abs(fromGeom.farm.kgPerYear.typical - farmForGeometry(square as any, { system: "soil_beds" }).kgPerYear.typical) < 1e-9 && fromGeom.farm.input.system === "soil_beds" && fromGeom.site.roofAreaM2 === fromGeom.farm.roofAreaM2);
  check("text is trimmed and control characters removed", fromGeom.site.name === "Carpark roof" && fromGeom.applicant.company === undefined);
  const fromInput = readApplyRequest({ farmInput: { roofAreaM2: 2096, system: "nonsense", cropMix: "herbs", usableShare: 7 }, site: { name: "x", roofAreaM2: 5 }, applicant: { company: "A".repeat(500) } });
  check("unknown settings fall back to defaults and shares are clamped", fromInput.farm.input.system === "hydroponic_open" && fromInput.farm.input.cropMix === "herbs" && fromInput.farm.input.usableShare === 1);
  check("the site area is the server's, not the browser's", fromInput.site.roofAreaM2 === 2096 && fromInput.applicant.company!.length === 120);
  check("requests that describe no roof are refused", throws(() => readApplyRequest(null)) && throws(() => readApplyRequest({})) && throws(() => readApplyRequest({ farmInput: { roofAreaM2: -1 } })) && throws(() => readApplyRequest({ geometry: { type: "Point", coordinates: [103.8, 1.3] } })) && throws(() => readApplyRequest({ geometry: { type: "Polygon", coordinates: [[[1, 2], ["x", 3], [1, 2], [1, 2]]] } })));

  // ---- Deterministic ----
  console.log("\nDeterministic");
  const d1 = buildDraft(simulateFarm(base), site, applicant), d2 = buildDraft(simulateFarm(base), site, applicant);
  check("the same farm gives the same answers, steps, checklist and proposal", JSON.stringify(d1) === JSON.stringify(d2));
  check("a different farm gives different figures", JSON.stringify(buildDraft(simulateFarm({ ...base, roofAreaM2: 3000 }), site, applicant).steps) !== JSON.stringify(d1.steps));

  // ---- Page and wiring ----
  console.log("\nPage");
  const root = path.join(__dirname, "..");
  const read = (p: string) => fs.readFile(path.join(root, p), "utf8");
  const [page, form, panel, route, lib, agent] = await Promise.all([read("app/apply/farm-tender/page.tsx"), read("components/next/FarmTenderPracticeForm.tsx"), read("components/next/ApplyAgentPanel.tsx"), read("app/api/next/apply/route.ts"), read("lib/next/apply/farmTender.ts"), read("lib/next/apply/agent.ts")]);
  check("the page carries the practice-copy banner", page.includes("Practice copy of a tender form. Nothing here is sent to any agency."));
  check("the form accepts messages from its own origin only", /e\.origin !== origin\) return/.test(form));
  check("the form refuses person-only fields and reports what the field holds", /field\.personOnly\) return/.test(form) && form.includes('"helios-filled"') && form.includes('"helios-rejected"') && /el \? el\.value/.test(form));
  check("the form has no network call and Submit only shows a notice", !/fetch\(|XMLHttpRequest|sendBeacon|action=/.test(form) && /e\.preventDefault\(\);\s*setNotice\(true\)/.test(form) && form.includes("Nothing was sent."));
  check("every field gets a stable id, name and data-field", /id: f\.id, name: f\.id, "data-field": f\.id/.test(form));
  check("the panel checks the message source, never posts a submit, and ends with the stop notice", /e\.origin !== window\.location\.origin/.test(panel) && /e\.source !== frame\.current\.contentWindow/.test(panel) && !/submit\(|requestSubmit|helios-submit/.test(panel) && panel.includes("Stopped before Submit. A person must check every answer, add the items below and send it."));
  check("the pure files and this check never call a model; the route only words the proposal", !/gemini/i.test(agent) && !/geminiFetch|fetch\(/.test(lib) && /proposalPrompt\(codeText\)/.test(route) && /acceptProposal\(out, codeText, farm\)/.test(route));
  check("no long dashes in the new files", [page, form, panel, route, lib, agent].every((s) => !/[\u2013\u2014]/.test(s)));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
