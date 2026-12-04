// verify-next-headline.ts — checks for headline to simulation (keyword reader, validation, wording).
//
// Run: npx tsx scripts/verify-next-headline.ts
// No server, no browser and no Gemini: only the keyword reader and the validator run here.

import { SHOCK_PRESETS } from "../lib/compass/flow/scenario";
import { SG_CATEGORIES, SG_CATEGORY_IDS, SG_PRESETS, simulateSgShock } from "../lib/food/sgImports";
import {
  EXAMPLE_HEADLINES, MAX_WEEKS, NOT_UNDERSTOOD,
  describeParsed, headlinePrompt, parseHeadlineLocally, presetMatching, sourcesFor, validateParsed, type ParsedFood, NEWS_AGENT, agentSteps } from "../lib/next/headline";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const show = (v: unknown) => JSON.stringify(v);

function main() {
  console.log("\nThe three examples, by keywords");
  const [chicken, rice, heat] = EXAMPLE_HEADLINES.map((h) => parseHeadlineLocally(h));
  check("Malaysia halts chicken exports is the 2022 chicken preset", chicken?.kind === "food" && chicken.presetId === "malaysia_chicken_2022", show(chicken));
  check("its cut is all Malaysian chicken for 19 weeks", chicken?.kind === "food" && show(chicken.cuts) === show([{ category: "chicken", source: "malaysia", cutShare: 1, weeks: 19 }]));
  check("a major rice exporter bans exports is the largest rice source preset", rice?.kind === "food" && rice.presetId === "rice_largest_source", show(rice));
  check("a heatwave is the heatwave city shock", heat?.kind === "city" && heat.presetId === "heatwave", show(heat));
  check("every example passes validation unchanged", [chicken, rice, heat].every((p) => p !== null && show(validateParsed(p)) === show(p)));
  check("confidence is between 0 and 1", [chicken, rice, heat].every((p) => p !== null && p.confidence > 0 && p.confidence <= 1));

  console.log("\nOther headlines, by keywords");
  const kind = (t: string) => { const p = parseHeadlineLocally(t); return p ? `${p.kind}:${p.kind === "food" ? p.presetId ?? "custom" : p.presetId}` : "null"; };
  const want: [string, string][] = [
    ["Malaysia stops chicken exports", "food:malaysia_chicken_2022"],
    ["Brazil suspends poultry shipments after bird flu", "food:brazil_chicken_halt"],
    ["India bans rice exports", "food:rice_largest_source"],
    ["Thailand curbs rice exports", "food:custom"],
    ["Malaysia limits egg exports", "food:custom"],
    ["Heat wave: temperatures soar across the island", "city:heatwave"],
    ["Haze returns as PSI climbs", "city:haze"],
    ["Flash floods after heavy rain", "city:rain"],
    ["Oil prices jump after supply fears", "city:oil"],
    ["New pandemic fears as lockdowns return", "city:pandemic"],
    ["Port closure disrupts shipping across the region", "food:all_imports_30"],
    ["Local football team wins the cup", "null"],
    ["asdf qwer zxcv", "null"],
    ["Price of housing rises again", "null"],
    ["", "null"],
    ["   ", "null"],
  ];
  for (const [t, w] of want) check(`"${t}" is ${w}`, kind(t) === w, `got ${kind(t)}`);
  const thai = parseHeadlineLocally("Thailand curbs rice exports") as ParsedFood;
  check("a custom cut names the right food and source", thai.cuts.length === 1 && thai.cuts[0].category === "rice" && thai.cuts[0].source === "thailand");
  const timed = parseHeadlineLocally("Malaysia halts chicken exports for 6 weeks") as ParsedFood;
  check("a length in the headline is used, and the reading is then a custom cut", timed.cuts[0].weeks === 6 && timed.presetId === null, show(timed));
  const half = parseHeadlineLocally("Vietnam cuts seafood exports by 40% for 2 months") as ParsedFood;
  check("a percentage and months in the headline are used", half.cuts[0].source === "vietnam" && half.cuts[0].cutShare === 0.4 && half.cuts[0].weeks === 9, show(half));
  check("a country that does not supply that food is not a match", parseHeadlineLocally("Brazil bans rice exports") === null);
  check("rice is not read out of the word price", parseHeadlineLocally("Price cuts at supermarkets") === null);
  check("a very long length is capped", (parseHeadlineLocally("Malaysia halts chicken exports for 90 weeks") as ParsedFood).cuts[0].weeks === MAX_WEEKS);
  check("the same text gives the same reading", show(parseHeadlineLocally(EXAMPLE_HEADLINES[0])) === show(parseHeadlineLocally(EXAMPLE_HEADLINES[0])));
  check("case and spacing do not matter", show(parseHeadlineLocally("  MALAYSIA   HALTS chicken EXPORTS ")) === show(parseHeadlineLocally("Malaysia halts chicken exports")));
  check("everything the reader returns passes validation", want.every(([t]) => { const p = parseHeadlineLocally(t); return p === null || show(validateParsed(p)) === show(p); }));

  console.log("\nvalidateParsed: allowed");
  const cut = { category: "chicken", source: "malaysia", cutShare: 0.5, weeks: 4 };
  check("a food preset id alone is filled with that preset's cuts", SG_PRESETS.every((p) => { const v = validateParsed({ kind: "food", presetId: p.id }); return v?.kind === "food" && v.presetId === p.id && show(v.cuts) === show(p.cuts); }));
  check("every city preset id is accepted", SHOCK_PRESETS.every((p) => validateParsed({ kind: "city", presetId: p.id })?.kind === "city"));
  check("a custom cut is accepted", show(validateParsed({ kind: "food", presetId: null, cuts: [cut], confidence: 0.8 })) === show({ kind: "food", presetId: null, cuts: [cut], confidence: 0.8 }));
  check("all_imports is an allowed source", validateParsed({ kind: "food", cuts: [{ ...cut, source: "all_imports" }] }) !== null);
  check("cuts that equal a preset are named as that preset", (validateParsed({ kind: "food", cuts: SG_PRESETS[2].cuts }) as ParsedFood).presetId === SG_PRESETS[2].id);
  check("edited cuts under a preset id become a custom cut", (validateParsed({ kind: "food", presetId: "malaysia_chicken_2022", cuts: [cut] }) as ParsedFood).presetId === null);
  check("extra fields are dropped", show(Object.keys(validateParsed({ kind: "city", presetId: "heatwave", confidence: 0.7, run: "now", startYear: 1900 }) ?? {})) === show(["kind", "presetId", "confidence"]));
  check("a missing confidence becomes 0.5 and a wild one is held to 0 to 1", validateParsed({ kind: "city", presetId: "haze" })?.confidence === 0.5 && validateParsed({ kind: "city", presetId: "haze", confidence: 7 })?.confidence === 1);
  check("every source of every food is accepted", SG_CATEGORY_IDS.every((id) => sourcesFor(id).every((s) => validateParsed({ kind: "food", cuts: [{ category: id, source: s.id, cutShare: 1, weeks: 1 }] }) !== null)));

  console.log("\nvalidateParsed: rejected");
  const bad: [string, unknown][] = [
    ["an unknown food", { kind: "food", cuts: [{ ...cut, category: "beef" }] }],
    ["an unknown source", { kind: "food", cuts: [{ ...cut, source: "atlantis" }] }],
    ["a source that does not supply that food", { kind: "food", cuts: [{ ...cut, category: "rice", source: "brazil" }] }],
    ["a share above 1", { kind: "food", cuts: [{ ...cut, cutShare: 1.5 }] }],
    ["a share given as a percentage", { kind: "food", cuts: [{ ...cut, cutShare: 50 }] }],
    ["a share of zero", { kind: "food", cuts: [{ ...cut, cutShare: 0 }] }],
    ["a negative share", { kind: "food", cuts: [{ ...cut, cutShare: -0.2 }] }],
    ["a share that is text", { kind: "food", cuts: [{ ...cut, cutShare: "0.5" }] }],
    ["a share that is not a number", { kind: "food", cuts: [{ ...cut, cutShare: NaN }] }],
    ["zero weeks", { kind: "food", cuts: [{ ...cut, weeks: 0 }] }],
    ["more weeks than the limit", { kind: "food", cuts: [{ ...cut, weeks: MAX_WEEKS + 1 }] }],
    ["one bad cut among good ones", { kind: "food", cuts: [cut, { ...cut, source: "atlantis" }] }],
    ["too many cuts", { kind: "food", cuts: Array.from({ length: 9 }, () => cut) }],
    ["an unknown food preset", { kind: "food", presetId: "meteor_strike" }],
    ["an unknown food preset even with good cuts", { kind: "food", presetId: "meteor_strike", cuts: [cut] }],
    ["food with no preset and no cuts", { kind: "food" }],
    ["an unknown city preset", { kind: "city", presetId: "earthquake" }],
    ["a food preset id used as a city shock", { kind: "city", presetId: "malaysia_chicken_2022" }],
    ["an unknown kind", { kind: "war", presetId: "heatwave" }],
    ["kind none", { kind: "none" }],
    ["null", null],
    ["a string", "heatwave"],
    ["an array", [{ kind: "city", presetId: "heatwave" }]],
  ];
  for (const [name, raw] of bad) check(`rejects ${name}`, validateParsed(raw) === null, show(validateParsed(raw)));

  console.log("\nWording");
  const d1 = describeParsed(chicken), d2 = describeParsed(rice), d3 = describeParsed(heat);
  check("every reading starts with Read as:", [d1, d2, d3].every((d) => d.startsWith("Read as: ")), d1);
  check("the chicken reading names the food, the source and the length", /chicken from Malaysia/.test(d1) && /19 weeks/.test(d1), d1);
  check("the rice reading names India and 12 weeks", /rice from India/.test(d2) && /12 weeks/.test(d2), d2);
  check("the heatwave reading names the shock", /Heatwave/.test(d3), d3);
  check("a part cut is worded as a percentage", /50% of chicken from Malaysia/.test(describeParsed(validateParsed({ kind: "food", cuts: [cut] }))));
  check("nothing understood gives the plain message", describeParsed(null) === NOT_UNDERSTOOD && describeParsed(parseHeadlineLocally("Local football team wins the cup")) === NOT_UNDERSTOOD);
  const allWords = [...SG_PRESETS.map((p) => describeParsed(validateParsed({ kind: "food", presetId: p.id }))), ...SHOCK_PRESETS.map((p) => describeParsed(validateParsed({ kind: "city", presetId: p.id }))), NOT_UNDERSTOOD];
  check("every preset has a reading with a description", allWords.every((w) => w.length > 30));
  check("no em dashes, undefined or NaN in any reading", allWords.every((w) => !/[—–×]|undefined|NaN/.test(w)), allWords.find((w) => /[—–×]|undefined|NaN/.test(w)));

  console.log("\nPrompt and run");
  const prompt = headlinePrompt("Malaysia halts chicken exports");
  check("the prompt lists every preset, food and shock id", SG_PRESETS.every((p) => prompt.includes(p.id)) && SHOCK_PRESETS.every((p) => prompt.includes(p.id)) && SG_CATEGORY_IDS.every((id) => prompt.includes(`- ${id}:`)));
  check("the prompt quotes the headline as data", prompt.includes(JSON.stringify("Malaysia halts chicken exports")));
  check("presetMatching finds each preset from its cuts", SG_PRESETS.every((p) => presetMatching(p.cuts) === p.id));
  const r = simulateSgShock({ cuts: (chicken as ParsedFood).cuts });
  const share = SG_CATEGORIES.chicken.imports.find((s) => s.id === "malaysia")!.share.value;
  check("the chicken reading runs: the gap is Malaysia's published share", r.worst?.id === "chicken" && r.worst.gapPct === share, `gap ${r.worst?.gapPct}`);
  check("the run comes with an explanation", r.explanation.length > 0);

  for (const h of ["Strait of Hormuz closed to tankers as oil prices surge", "Iran closes Strait of Hormuz; crude jumps 30%", "Strait of Hormuz shipping disrupted", "Brent crude soars after attack on oil tankers"]) {
    const p = parseHeadlineLocally(h);
    check(`an oil-route headline reads as the oil shock: ${h}`, p?.kind === "city" && p.presetId === "oil");
  }
  check("every example headline is understood by keywords alone", EXAMPLE_HEADLINES.every((h) => parseHeadlineLocally(h) !== null));
  check("a chicken headline is still a food cut, not oil", parseHeadlineLocally("Malaysia halts chicken exports as fuel costs bite")?.kind === "food");
  const idle = agentSteps({ loading: false, reader: null, understood: false });
  check("the agent has four steps in order", idle.map((x) => x.id).join() === "read,check,confirm,run" && idle.every((x) => x.state === "waiting"));
  const busy = agentSteps({ loading: true, reader: null, understood: false });
  check("while reading, only the first step is active", busy[0].state === "now" && busy.slice(1).every((x) => x.state === "waiting"));
  const asked = agentSteps({ loading: false, reader: "gemini", understood: true, readAs: "Read as: a city shock, Oil price spike." });
  check("after a good reading the agent waits for the person", asked[0].state === "done" && asked[0].by === "Gemini" && asked[1].state === "done" && asked[1].by === "code" && asked[2].state === "now" && asked[3].state === "waiting");
  const none = agentSteps({ loading: false, reader: "rules", understood: false });
  check("a reading that matches nothing stops at the check and never runs", none[1].state === "stopped" && none[2].state === "waiting" && none[3].state === "waiting" && none[0].by === "keyword reader");
  const done = agentSteps({ loading: false, reader: "rules", understood: true, ran: "Oil price spike" });
  check("after the run every step is done and the run is named", done.every((x) => x.state === "done") && done[3].detail === "Oil price spike");
  check("the agent has a name", NEWS_AGENT.length > 0);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main();
