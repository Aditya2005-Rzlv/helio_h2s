// verify-next-guard.ts — checks for the visible number-check log.
// Run: npx tsx scripts/verify-next-guard.ts   (prints "N passed, M failed"; non-zero on failure)
//
// Three parts:
//   1. the record builder (lib/next/guard.ts): counts, replaced, the listed values, caps;
//   2. the log store (lib/next/guardLog.ts): order, cap, subscribe, clear;
//   3. the six routes that check model text, end to end with the model replaced by a stubbed
//      fetch: each returns `guard` next to its existing fields.
// No network and no model key needed. What this cannot show is how a real model behaves.

import { checkNumbers } from "@/lib/next/numbers";
import {
  GUARD_MAX_FACTS, GUARD_MAX_VALUES, countFigures, guardFacts, guardFeatureLabel, guardFromCheck, guardReasonForError, guardShown, guardWithoutModel, parseGuardRecord,
  type GuardRecord,
} from "@/lib/next/guard";
import { GUARD_LOG_MAX, clearGuardLog, getGuardLog, guardTotals, recordGuard, subscribeGuardLog } from "@/lib/next/guardLog";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? `   [${detail}]` : ""}`);
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const eq = (name: string, got: unknown, want: unknown) => check(name, same(got, want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const AT = "2026-01-02T03:04:05.000Z";
const FACTS = [1240, 12, 310];
const rec = (text: string, extra: Partial<Parameters<typeof guardFromCheck>[0]> = {}) => guardFromCheck({ feature: "test.feature", at: AT, text, check: checkNumbers(text, FACTS), ...extra });

async function main() {
  // ------------------------------------------------------------------------------------------
  console.log("== Record builder ==");
  {
    const clean = rec("About 1,240 trips shift and heat falls 12%, at S$310 per tonne.");
    eq("clean text: model text used, nothing replaced", clean, { feature: "test.feature", at: AT, source: "model", figuresChecked: 3, figuresUnsupported: 0, replaced: false, unsupported: [] });

    const one = rec("About 1,240 trips shift and heat falls 15%, at S$310 per tonne.");
    eq("one unsupported number: replaced, and the value is listed", one, { feature: "test.feature", at: AT, source: "code", figuresChecked: 3, figuresUnsupported: 1, replaced: true, unsupported: [15], reason: "numbers" });

    eq("figuresChecked is the count of numbers in the text", [rec("No numbers here.").figuresChecked, rec("1,240 and 1,240 again, then 12.").figuresChecked, rec("3 million, 1.2k, 42 m and 7%").figuresChecked], [0, 3, 4]);
    eq("countFigures agrees with the number check's reader", [countFigures(""), countFigures("CO2 falls 12% by 2030"), countFigures("1,240 trips")], [0, 2, 1]);

    const several = rec("It saves 99 tonnes, 1,240 trips, 77 homes and 5.5 km.");
    eq("several unsupported numbers are all counted and listed in order", [several.figuresChecked, several.figuresUnsupported, several.unsupported, several.replaced], [4, 3, [99, 77, 5.5], true]);

    const many = Array.from({ length: 30 }, (_, i) => 1000 + i);
    const capped = rec(many.join(" and "));
    eq("the list of values is capped, the count is not", [capped.figuresUnsupported, capped.unsupported.length, capped.unsupported[0], capped.figuresChecked], [30, GUARD_MAX_VALUES, 1000, 30]);

    const ruled = rec("About 1,240 trips.", { accepted: false });
    eq("numbers pass but another rule fails: replaced, reason is the rule", [ruled.source, ruled.replaced, ruled.figuresUnsupported, ruled.reason], ["code", true, 0, "rules"]);
    eq("an explicit reason wins", rec("About 15 trips.", { reason: "format" }).reason, "format");
    eq("accepted text carries no reason", rec("About 1,240 trips.").reason, undefined);

    const counted = guardFromCheck({ feature: "f", at: AT, text: "", figuresChecked: 7, check: { ok: false, unsupported: [5, 6] } });
    eq("a feature's own figure count is kept", [counted.figuresChecked, counted.figuresUnsupported], [7, 2]);
    eq("an impossible count is corrected (unsupported cannot exceed checked)", guardFromCheck({ feature: "f", at: AT, text: "", figuresChecked: 1, check: { ok: false, unsupported: [5, 6] } }).figuresChecked, 2);

    const none = guardWithoutModel({ feature: "f", at: AT, reason: "timeout" });
    eq("no model text: code text, nothing checked, nothing replaced", none, { feature: "f", at: AT, source: "code", figuresChecked: 0, figuresUnsupported: 0, replaced: false, unsupported: [], reason: "timeout" });

    const shown = guardShown({ feature: "translate", at: AT, detail: "Thai", figuresChecked: 4, unsupported: [1420], missing: [1240] });
    eq("text shown with a warning: model text, not replaced, both lists kept", shown, { feature: "translate", at: AT, source: "model", figuresChecked: 4, figuresUnsupported: 1, replaced: false, unsupported: [1420], reason: "numbers", missing: [1240], detail: "Thai" });
    eq("text shown and clean: no reason, no missing list", guardShown({ feature: "translate", at: AT, figuresChecked: 4, unsupported: [] }), { feature: "translate", at: AT, source: "model", figuresChecked: 4, figuresUnsupported: 0, replaced: false, unsupported: [] });

    const before = Date.now();
    const stamped = guardFromCheck({ feature: "f", text: "1,240", check: checkNumbers("1,240", FACTS) });
    const t = new Date(stamped.at).getTime();
    check("the time defaults to now, in ISO form", stamped.at === new Date(t).toISOString() && t >= before && t <= Date.now());
    eq("a Date is accepted for the time", guardWithoutModel({ feature: "f", at: new Date(AT), reason: "error" }).at, AT);

    eq("reasons from errors", [guardReasonForError({ name: "TimeoutError" }), guardReasonForError({ name: "AbortError" }), guardReasonForError(new SyntaxError("x")), guardReasonForError(new Error("x")), guardReasonForError(null)], ["timeout", "timeout", "format", "error", "error"]);
    eq("feature names for the log", [guardFeatureLabel("food.briefing"), guardFeatureLabel("translate"), guardFeatureLabel("something.else")], ["District briefing", "Translation", "something.else"]);
  }

  // ------------------------------------------------------------------------------------------
  console.log("== Facts on a record ==");
  {
    const list = [
      { id: "a", label: "People cutting meals", value: 1240, unit: "people", basis: "modelled" },
      { label: "Roof area", value: 310, unit: "m²", basis: "measured" },
      { label: "Cost", value: 12, basis: "assumed" },
      { label: "Name", value: "Block 12" }, // not a number
      { label: "", value: 5 }, // no label
      { label: "Odd basis", value: 7, basis: "guessed" },
    ];
    eq("facts are copied with label, value, unit and basis only; non-numeric and unlabelled ones are left out", guardFacts(list), [
      { label: "People cutting meals", value: 1240, unit: "people", basis: "modelled" },
      { label: "Roof area", value: 310, unit: "m²", basis: "measured" },
      { label: "Cost", value: 12, basis: "assumed" },
      { label: "Odd basis", value: 7 },
    ]);
    eq("no usable facts → no facts field", [guardFacts([]), guardFacts(undefined), "facts" in rec("1,240", { facts: [] })], [undefined, undefined, false]);
    eq("facts ride on the record", rec("1,240", { facts: list }).facts?.length, 4);
    eq("the fact list is capped", guardFacts(Array.from({ length: 500 }, (_, i) => ({ label: `f${i}`, value: i })))?.length, GUARD_MAX_FACTS);
  }

  // ------------------------------------------------------------------------------------------
  console.log("== Reading a record from the wire ==");
  {
    const good = rec("About 15 trips.", { facts: [{ label: "Trips", value: 1240, unit: "trips", basis: "modelled" }] });
    eq("a record survives a JSON round trip unchanged", parseGuardRecord(JSON.parse(JSON.stringify(good))), good);
    eq("not records", [parseGuardRecord(null), parseGuardRecord("x"), parseGuardRecord({}), parseGuardRecord({ ...good, source: "gemini" }), parseGuardRecord({ ...good, at: "yesterday" }), parseGuardRecord({ ...good, feature: "" })], [null, null, null, null, null, null]);
    const odd = parseGuardRecord({ feature: "f", at: AT, source: "code", figuresChecked: -3, figuresUnsupported: "2", replaced: "yes", unsupported: [1, "2", NaN, 3], reason: "because", extra: "dropped" });
    eq("a malformed record is cleaned: counts re-derived, unknown fields and reasons dropped", odd, { feature: "f", at: AT, source: "code", figuresChecked: 2, figuresUnsupported: 2, replaced: false, unsupported: [1, 3] });
  }

  // ------------------------------------------------------------------------------------------
  console.log("== Log store ==");
  {
    clearGuardLog();
    eq("starts empty", getGuardLog().length, 0);
    let notified = 0;
    const off = subscribeGuardLog(() => notified++);
    const a = rec("About 1,240 trips.");
    const b = rec("About 15 trips and 16 homes.");
    const c = guardWithoutModel({ feature: "f", at: AT, reason: "unavailable" });
    eq("recordGuard says whether a record was added", [recordGuard(a), recordGuard(undefined), recordGuard({ nope: true }), recordGuard(b), recordGuard(c)], [true, false, false, true, true]);
    eq("subscribers are told once per record added, not for rejected input", notified, 3);
    eq("newest first", getGuardLog().map((e) => [e.seq, e.figuresUnsupported, e.source]), [[3, 0, "code"], [2, 2, "code"], [1, 0, "model"]]);
    const snap = getGuardLog();
    check("the snapshot is the same array until the log changes", snap === getGuardLog());
    recordGuard(a);
    check("a change gives a new array and leaves the old one as it was", getGuardLog() !== snap && snap.length === 3 && getGuardLog().length === 4);
    eq("totals: figures, replaced texts, responses without model text", guardTotals(getGuardLog()), { checks: 4, figuresChecked: 4, figuresUnsupported: 2, replaced: 1, withoutModel: 1 });
    eq("totals of an empty log", guardTotals([]), { checks: 0, figuresChecked: 0, figuresUnsupported: 0, replaced: 0, withoutModel: 0 });

    off();
    recordGuard(a);
    eq("after unsubscribing, no more calls", notified, 4);

    clearGuardLog();
    for (let i = 0; i < GUARD_LOG_MAX + 25; i++) recordGuard(guardFromCheck({ feature: "f", at: AT, text: "", figuresChecked: i, check: { ok: true, unsupported: [] } }));
    const full = getGuardLog();
    eq("capped: the newest are kept and the oldest dropped", [full.length, full[0].figuresChecked, full[full.length - 1].figuresChecked], [GUARD_LOG_MAX, GUARD_LOG_MAX + 24, 25]);
    check("keys stay unique across the cap", new Set(full.map((e) => e.seq)).size === full.length);
    let cleared = 0;
    const off2 = subscribeGuardLog(() => cleared++);
    clearGuardLog();
    clearGuardLog();
    eq("clear empties the log and notifies once", [getGuardLog().length, cleared], [0, 1]);
    off2();
    const stored = { ...a, unsupported: [1, 2] };
    recordGuard(stored);
    stored.unsupported.push(3);
    eq("the log holds its own copy of a record", getGuardLog()[0].unsupported, [1, 2]);
    clearGuardLog();
  }

  // ------------------------------------------------------------------------------------------
  // The routes, end to end, with the model replaced by a stubbed fetch.
  console.log("== Routes return guard ==");
  const realFetch = globalThis.fetch;
  const saved = { key: process.env.GEMINI_API_KEY, proj: process.env.GOOGLE_CLOUD_PROJECT };
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_CLOUD_PROJECT; // must be unset before lib/gemini is loaded: these checks use API-key mode

  let calls = 0;
  let reply: () => Response = () => new Response("{}", { status: 500 });
  globalThis.fetch = (async () => {
    calls++;
    return reply();
  }) as typeof fetch;
  const says = (text: string) => () => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
  const post = (body: unknown) => new Request("http://local.test/api", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) as any;
  const isGuard = (g: any): g is GuardRecord => !!g && same(parseGuardRecord(g), g);
  const core = (g: GuardRecord) => [g.source, g.figuresChecked, g.figuresUnsupported, g.replaced, g.unsupported, g.reason ?? null];

  try {
    const townhall = (await import("../app/api/next/townhall/route")).POST;
    const briefing = (await import("../app/api/food/briefing/route")).POST;
    const askBuilding = (await import("../app/api/next/ask-building/route")).POST;
    const apply = (await import("../app/api/next/apply/route")).POST;
    const tour = (await import("../app/api/next/tour/route")).POST;
    const translate = (await import("../app/api/next/translate/route")).POST;

    // ---- Town hall
    const town = { personaId: "hawker", stance: "support", reason: "the walk is cooler", facts: [{ label: "Heat exposure falls by 12%", value: 12 }], planSummary: "A covered walkway.", fallback: "I support this plan. It makes the walk cooler by 12%." };
    let r: Response = await townhall(post(town));
    let j: any = await r.json();
    check("townhall, no model configured: code text, existing fields kept, guard says unavailable", r.status === 200 && j.source === "code" && typeof j.text === "string" && typeof j.note === "string" && isGuard(j.guard) && same(core(j.guard), ["code", 0, 0, false, [], "unavailable"]), JSON.stringify(j.guard));
    eq("townhall: the facts sent ride on the guard", j.guard.facts, [{ label: "Heat exposure falls by 12%", value: 12 }]);

    process.env.GEMINI_API_KEY = "fake-key-for-tests";
    reply = says("I support this plan because my queue gets shade. Heat exposure falls by 12%.");
    j = await (await townhall(post(town))).json();
    check("townhall, clean model text: used, 1 figure checked, not replaced", j.source === "gemini" && j.note === undefined && isGuard(j.guard) && same(core(j.guard), ["model", 1, 0, false, [], null]), JSON.stringify(j.guard));

    reply = says("I support this plan because my queue gets shade. Heat exposure falls by 12% and sales rise 40%.");
    j = await (await townhall(post(town))).json();
    check("townhall, one invented number: code text returned, guard lists 40", j.source === "code" && j.text === town.fallback && /40/.test(j.note) && same(core(j.guard), ["code", 2, 1, true, [40], "numbers"]), JSON.stringify(j.guard));

    reply = says("I oppose this plan. Heat exposure falls by 12%.");
    j = await (await townhall(post(town))).json();
    check("townhall, numbers fine but the stance changed: replaced, reason is the rule", j.source === "code" && same(core(j.guard), ["code", 1, 0, true, [], "rules"]), JSON.stringify(j.guard));

    reply = () => new Response("{}", { status: 503 });
    j = await (await townhall(post(town))).json();
    check("townhall, model request fails: code text, nothing replaced, reason error", j.source === "code" && same(core(j.guard), ["code", 0, 0, false, [], "error"]), JSON.stringify(j.guard));

    reply = () => {
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    };
    j = await (await townhall(post(town))).json();
    check("townhall, no answer in time: reason timeout", j.source === "code" && /40 seconds/.test(j.note) && same(core(j.guard), ["code", 0, 0, false, [], "timeout"]), JSON.stringify(j.guard));

    // ---- District briefing
    const brief = { lgd: 1, role: "officer", shock: { scenario: "elnino" }, decisions: [] };
    delete process.env.GEMINI_API_KEY;
    r = await briefing(post(brief));
    j = await r.json();
    check("briefing, no model configured: code briefing, facts kept, guard says unavailable", r.status === 200 && j.source === "code" && Array.isArray(j.facts) && j.facts.length > 0 && same(core(j.guard), ["code", 0, 0, false, [], "unavailable"]), JSON.stringify(j.guard));
    const facts: { label: string; value: number; unit: string; basis: string }[] = j.facts;
    check("briefing: guard facts are the route's own fact list (label, value, unit, basis)", same(j.guard.facts, facts.slice(0, GUARD_MAX_FACTS).map((f) => ({ label: f.label, value: f.value, ...(f.unit ? { unit: f.unit } : {}), basis: f.basis }))), `${j.guard.facts?.length} facts`);

    process.env.GEMINI_API_KEY = "fake-key-for-tests";
    const big = facts.find((f) => f.value >= 10_000) ?? facts.find((f) => f.value > 3)!;
    const indian = big.value.toLocaleString("en-IN");
    reply = says(`These are model results with assumed costs. The model expects ${indian} ${big.unit}.`);
    j = await (await briefing(post(brief))).json();
    check("briefing, clean model text with Indian digit grouping: used, counted as one figure", j.source === "gemini" && same(core(j.guard), ["model", 1, 0, false, [], null]), `${indian} → ${JSON.stringify(j.guard && core(j.guard))}`);

    reply = says(`These are model results. The model expects ${indian} ${big.unit}, and 987,654,321 more next year.`);
    j = await (await briefing(post(brief))).json();
    check("briefing, one invented number: code briefing returned, guard lists it", j.source === "code" && /987654321/.test(j.note) && same(core(j.guard), ["code", 2, 1, true, [987654321], "numbers"]), JSON.stringify(j.guard && core(j.guard)));

    // ---- Ask a building
    const ask = { question: "How tall is it and how big is the roof?", building: { lng: 103.85, lat: 1.3, height: 42, footprintM2: 1500, hdb: true, areaName: "Bedok" } };
    delete process.env.GEMINI_API_KEY;
    j = await (await askBuilding(post(ask))).json();
    check("ask-building, no model configured: facts answer, existing fields kept, guard says unavailable", j.source === "facts" && j.check?.ok === true && Array.isArray(j.facts) && same(core(j.guard), ["code", 0, 0, false, [], "unavailable"]), JSON.stringify(j.guard && core(j.guard)));
    const numeric = (j.facts as any[]).filter((f) => typeof f.value === "number");
    check("ask-building: guard facts are the numeric building facts, labels unchanged", j.guard.facts?.length === Math.min(numeric.length, GUARD_MAX_FACTS) && j.guard.facts.every((f: any, i: number) => f.label === numeric[i].label && f.value === numeric[i].value), `${j.guard.facts?.length} of ${numeric.length}`);
    const height = numeric.find((f) => f.value === 42) ?? numeric[0];

    process.env.GEMINI_API_KEY = "fake-key-for-tests";
    reply = says(JSON.stringify({ answer: `It is ${height.value} ${height.unit ?? ""} (${height.label}).`, fieldsUsed: [height.field] }));
    j = await (await askBuilding(post(ask))).json();
    check("ask-building, clean answer: model answer used", j.source === "gemini" && j.check.ok === true && j.guard.source === "model" && j.guard.replaced === false && j.guard.figuresUnsupported === 0 && j.guard.figuresChecked >= 1, JSON.stringify(j.guard && core(j.guard)));

    reply = says(JSON.stringify({ answer: `It is ${height.value} ${height.unit ?? ""} and was built for 98,765 residents.`, fieldsUsed: [height.field] }));
    j = await (await askBuilding(post(ask))).json();
    check("ask-building, one invented number: facts answer returned, guard lists it", j.source === "facts" && j.check.ok === false && j.guard.replaced === true && same(j.guard.unsupported, [98765]) && j.guard.reason === "numbers", JSON.stringify(j.guard && core(j.guard)));

    reply = says("not json at all");
    j = await (await askBuilding(post(ask))).json();
    check("ask-building, unreadable reply: facts answer, nothing replaced, reason format", j.source === "facts" && same(core(j.guard), ["code", 0, 0, false, [], "format"]), JSON.stringify(j.guard && core(j.guard)));

    // ---- Concept proposal
    const farmReq = { farmInput: { roofAreaM2: 800 }, site: { name: "Test roof", address: "1 Test Road" }, applicant: { company: "Test Farms", contact: "A. Tester" } };
    r = await apply(post({ ...farmReq, tidy: false }));
    j = await r.json();
    check("apply, wording pass not asked for: no guard, existing fields kept", r.status === 200 && Array.isArray(j.steps) && j.proposal?.source === "code" && !("guard" in j));
    const codeText: string = j.proposal.text;

    delete process.env.GEMINI_API_KEY;
    j = await (await apply(post(farmReq))).json();
    check("apply, no model configured: code paragraph, guard says unavailable", j.proposal.source === "code" && typeof j.proposal.note === "string" && same(core(j.guard), ["code", 0, 0, false, [], "unavailable"]), JSON.stringify(j.guard && core(j.guard)));

    process.env.GEMINI_API_KEY = "fake-key-for-tests";
    reply = says(codeText);
    j = await (await apply(post(farmReq))).json();
    check("apply, wording keeps every figure: model paragraph used, all its figures counted", j.proposal.source === "gemini" && j.proposal.text === codeText && j.guard.source === "model" && j.guard.replaced === false && j.guard.figuresUnsupported === 0 && j.guard.figuresChecked === countFigures(codeText) && j.guard.figuresChecked > 5, JSON.stringify(j.guard && core(j.guard)));

    reply = says(`${codeText} It also saves 987,654 litres of diesel.`);
    j = await (await apply(post(farmReq))).json();
    check("apply, one invented number: code paragraph kept, guard lists it", j.proposal.source === "code" && j.proposal.text === codeText && same([j.guard.source, j.guard.replaced, j.guard.unsupported, j.guard.reason], ["code", true, [987654], "numbers"]) && j.guard.figuresChecked === countFigures(codeText) + 1, JSON.stringify(j.guard && core(j.guard)));

    reply = says(codeText.replace(/estimate/gi, "figure"));
    j = await (await apply(post(farmReq))).json();
    check("apply, figures fine but required wording dropped: replaced, reason is the rule", j.proposal.source === "code" && same([j.guard.source, j.guard.replaced, j.guard.figuresUnsupported, j.guard.reason], ["code", true, 0, "rules"]), JSON.stringify(j.guard && core(j.guard)));

    // ---- Tour captions
    const tourReq = {
      areaName: "Bedok",
      areaView: { longitude: 103.93, latitude: 1.32, zoom: 14, pitch: 45, bearing: 0 },
      modifiers: [{ id: "m1", label: "Covered walkway", kind: "covered_walkway", geometry: { type: "Point", coordinates: [103.93, 1.32] }, effects: {}, economics: { capexUsd: 250_000, annualOpexUsd: 0, lifetimeYears: 20 }, metadata: { builtYear: 2027 } }],
      summary: { tripsShiftedPerDay: 1240 },
    };
    const shots = (caption: string) => JSON.stringify({
      title: "A cooler walk in Bedok",
      shots: [
        { target: { type: "overview" }, move: "orbit", durationSec: 8, year: 2026, caption: "Bedok today, before the plan." },
        { target: { type: "change", modifierId: "m1" }, move: "orbit", durationSec: 8, year: 2027, caption },
        { target: { type: "overview" }, move: "rise", durationSec: 8, year: 2036, caption: "About 1,240 trips a day shift (modelled)." },
      ],
    });
    delete process.env.GEMINI_API_KEY;
    j = await (await tour(post(tourReq))).json();
    check("tour, no model configured: standard tour, guard says unavailable", j.script?.source === "recipe" && typeof j.note === "string" && Array.isArray(j.problems) && same(core(j.guard), ["code", 0, 0, false, [], "unavailable"]), JSON.stringify(j.guard && core(j.guard)));

    process.env.GEMINI_API_KEY = "fake-key-for-tests";
    reply = says(shots("A covered walkway, built in 2027."));
    j = await (await tour(post(tourReq))).json();
    check("tour, clean captions: model script used, figures counted (2027 and 1,240)", j.script?.source === "gemini" && j.note === undefined && same(core(j.guard), ["model", 2, 0, false, [], null]), JSON.stringify(j.guard && core(j.guard)) + JSON.stringify(j.problems));

    reply = says(shots("A covered walkway used by 55,555 people, built in 2027."));
    j = await (await tour(post(tourReq))).json();
    check("tour, one caption with an invented number: script kept, that caption rewritten by code, guard lists the value", j.script?.source === "gemini" && !/55,555/.test(JSON.stringify(j.script)) && same(core(j.guard), ["model", 3, 1, true, [55555], "numbers"]), JSON.stringify(j.guard && core(j.guard)));

    reply = says(JSON.stringify({ title: "Nothing", shots: [] }));
    j = await (await tour(post(tourReq))).json();
    check("tour, unusable script: standard tour returned, replaced, reason is the rule", j.script?.source === "recipe" && same(core(j.guard), ["code", 0, 0, true, [], "rules"]), JSON.stringify(j.guard && core(j.guard)));

    // ---- Translation
    const SRC = "By 2030 the plan shifts about 1,240 trips a day and cuts heat exposure by 12%.";
    j = await (await translate(post({ text: SRC, lang: "en" }))).json();
    check("translate, English: returned unchanged, no model text so no guard", j.translation === SRC && !("guard" in j));

    reply = says(JSON.stringify({ translation: "Đến năm 2030, kế hoạch chuyển khoảng 1.240 chuyến mỗi ngày và giảm 12% nhiệt." }));
    r = await translate(post({ text: SRC, lang: "vi" }));
    j = await r.json();
    check("translate, Vietnamese notation: check passes, guard counts 3 figures", r.status === 200 && j.check.ok === true && j.lang === "vi" && j.retried === false && j.cached === false && same(core(j.guard), ["model", 3, 0, false, [], null]) && j.guard.detail === "Vietnamese", JSON.stringify(j.guard));
    calls = 0;
    j = await (await translate(post({ text: SRC, lang: "vi" }))).json();
    check("translate, served from the cache: guard still present, no model call", j.cached === true && calls === 0 && same(core(j.guard), ["model", 3, 0, false, [], null]));

    reply = says(JSON.stringify({ translation: "ภายในปี ๒๐๓๐ ประมาณ ๑,๔๒๐ เที่ยวต่อวัน ลดความร้อน ๑๒%" }));
    j = await (await translate(post({ text: SRC, lang: "th" }))).json();
    check("translate, Thai with a changed number: still returned, flagged, guard lists the changed and the missing value", j.check.ok === false && j.retried === true && same(core(j.guard), ["model", 3, 1, false, [1420], "numbers"]) && same(j.guard.missing, [1240]) && j.guard.detail === "Thai", JSON.stringify(j.guard));

    check("every guard returned by a route reads back as a clean record", [j.guard].every(isGuard));
  } finally {
    globalThis.fetch = realFetch;
    if (saved.key === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved.key;
    if (saved.proj !== undefined) process.env.GOOGLE_CLOUD_PROJECT = saved.proj;
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
