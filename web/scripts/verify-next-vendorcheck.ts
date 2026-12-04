// verify-next-vendorcheck.ts: checks for vendor screening (rules, the route, the contract field).
//
// Run: npx tsx scripts/verify-next-vendorcheck.ts
// No server, no browser, no PayPal and no Gemini: the route runs against a stubbed fetch, the money
// path against the simulated PayPal client, and every store writes to a temporary folder.
//
// Every vendor, statement and source in the stubbed data is synthetic. Where the route needs a name
// from the real directory, the stubbed statements are placeholders that say nothing about the company.

import { promises as fs } from "fs";
import os from "os";
import path from "path";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}
async function throws(fn: () => Promise<unknown> | unknown, status?: number): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (e: any) {
    return status == null || e?.status === status;
  }
}
const show = (v: unknown) => JSON.stringify(v);

async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "helios-vendorcheck-"));
  process.env.PAY_DATA_DIR = path.join(tmp, "pay");
  process.env.CONSULT_DATA_DIR = path.join(tmp, "consult");
  process.env.CONTRACT_DATA_DIR = path.join(tmp, "contracts");
  for (const k of ["GEMINI_API_KEY", "GOOGLE_CLOUD_PROJECT", "HELIOS_REPLAY", "PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET", "PAYPAL_DEMO_VAULT_TOKEN", "PAYPAL_ENV"]) delete process.env[k];

  const vc = await import("../lib/next/vendorCheck");
  const dirApi = await import("../lib/compass/act/vendors");
  type Vendor = import("../lib/compass/act/vendors").Vendor;
  type Finding = import("../lib/next/vendorCheck").VendorFinding;

  const NOW = new Date("2026-11-01T00:00:00Z");
  const synthetic = (over: Partial<Vendor> = {}): Vendor => ({
    name: "Synthetic Test Vendor A", city: "Singapore", website: "vendor-a.example.test", verification: "verified",
    offers: "Synthetic offer", limitations: "", scale: "Synthetic scale", circular: [], takeback: true, secondLife: false, recycledContent: false,
    certifications: "Synthetic Cert One; Synthetic Cert Two", reputation: "", rating: 0, publicSector: true, forKind: "solar", ...over,
  });
  let n = 0;
  const found = (over: Partial<Finding>): Finding => ({ id: `t${++n}`, category: "track_record", polarity: "positive", statement: "Synthetic statement about a completed project.", origin: "search", ...over });
  const src = (site: string, date?: string) => ({ sourceUrl: `https://${site}.example.test/article`, sourceTitle: `${site}.example.test`, ...(date ? { sourceDate: date } : {}) });
  const run = (v: Vendor, extra: Finding[] = []) => vc.scoreVendor(v, [...vc.directoryFindings(v), ...extra], { now: NOW });

  // ---- The table ----
  console.log("\nThe rules table");
  check("every weight is labelled assumed", vc.VENDOR_RULES.every((r) => r.basis === "assumed"));
  check("rule ids are unique and each has a label and a description", new Set(vc.VENDOR_RULES.map((r) => r.id)).size === vc.VENDOR_RULES.length && vc.VENDOR_RULES.every((r) => r.label && r.applies.length > 20));
  check("the verified tag is worth more than partial, and partial more than indicative", vc.vendorRule("directory_verified").points > vc.vendorRule("directory_partial").points && vc.vendorRule("directory_partial").points > vc.vendorRule("directory_indicative").points);
  check("adverse rules deduct, more for worse", vc.vendorRule("adverse_serious").points < vc.vendorRule("adverse_moderate").points && vc.vendorRule("adverse_moderate").points < vc.vendorRule("adverse_minor").points && vc.vendorRule("adverse_minor").points < 0);
  check("the limits say this is not a sanctions or legal check", /not a sanctions check, a legal check/.test(vc.VENDOR_CHECK_LIMITS[0]) && !vc.VENDOR_CHECK_LIMITS.some((l) => /sanctions list (is|was) checked|covers .* sanctions/i.test(l)));

  // ---- Directory record → findings ----
  console.log("\nDirectory record as findings");
  const a = synthetic();
  const fa = vc.directoryFindings(a);
  check("every directory finding has origin directory and the vendor's website as its source", fa.every((f) => f.origin === "directory" && f.sourceUrl === "https://vendor-a.example.test/"), show(fa.map((f) => f.sourceUrl)));
  check("a verified entry is not marked as the vendor's own claim", fa.every((f) => !f.ownClaim));
  check("certifications are split into named items", fa.filter((f) => f.category === "certification").length === 2 && vc.namedCertifications("[not found]").length === 0 && vc.namedCertifications("").length === 0);
  const ind = synthetic({ verification: "indicative" });
  const fi = vc.directoryFindings(ind);
  check("claims of an indicative entry are marked as the vendor's own claim, and say so", fi.filter((f) => f.category !== "identity").every((f) => f.ownClaim === true && /vendor's own claim/.test(f.statement)));
  const bareVendor = synthetic({ certifications: "[not found]", takeback: false, publicSector: false });
  check("no named certification gives a data gap finding with no source", vc.directoryFindings(bareVendor).some((f) => f.category === "data_gap" && !f.sourceUrl));

  // ---- Scoring ----
  console.log("\nScoring (code)");
  const base = run(a);
  const expected = 40 + 15 + 4 + 4 + 6 + 8;
  check("a verified synthetic vendor scores the sum of its lines", base.score === expected && base.lines.reduce((s, l) => s + l.points, 0) === expected, `score ${base.score}`);
  check("every line that has points names a rule in the table", base.lines.every((l) => vc.VENDOR_RULES.some((r) => r.id === l.ruleId)));
  check("every line with points other than the starting point has a source", base.lines.every((l) => l.ruleId === "base" || l.points === 0 || l.sources.length > 0));
  check("the same input gives the same result", show(run(a)) === show(base));
  check("it proceeds: 70 or more and no conditions", base.band === "proceed" && base.conditions.length === 0);

  const unsourced = found({ statement: "Synthetic unsourced praise." });
  const withUnsourced = run(a, [unsourced]);
  check("an unsourced finding adds nothing to the score", withUnsourced.score === base.score && !withUnsourced.lines.some((l) => l.findingIds.includes(unsourced.id)));
  check("it is returned as unscored, with a condition", withUnsourced.unscored.length === 1 && withUnsourced.unscored[0].id === unsourced.id && withUnsourced.conditions.some((c) => /no source/.test(c)));
  const unsourcedAdverse = run(a, [found({ category: "adverse_news", polarity: "negative", statement: "Synthetic unsourced claim of fraud." })]);
  check("an unsourced adverse claim deducts nothing and does not force a referral", unsourcedAdverse.score === base.score && unsourcedAdverse.band !== "refer to a person" && unsourcedAdverse.unscored.length === 1);
  check("a source that is not an http link counts as no source", run(a, [found({ sourceUrl: "javascript:alert(1)" })]).score === base.score && run(a, [found({ sourceUrl: "not a url" })]).unscored.length === 1);
  const noSite = run(synthetic({ website: "" }));
  check("a vendor with no website on record scores only the starting point", noSite.score === vc.vendorRule("base").points && noSite.unscored.length > 0);

  const seriousOne = found({ category: "adverse_news", polarity: "negative", statement: "Synthetic report: the company was convicted of fraud.", ...src("press-one", "2026-05-01") });
  const lifted = [found(src("press-two", "2026-06-01")), found(src("press-three", "2026-07-01")), found(src("press-four", "2026-08-01"))];
  const serious = run(a, [seriousOne, ...lifted]);
  check("a serious sourced adverse finding forces referral although the score is not below 50", serious.band === "refer to a person" && serious.score >= vc.VENDOR_BANDS.conditionsAt, `score ${serious.score}`);
  check("it deducts the serious weight and leads the conditions", serious.lines.some((l) => l.ruleId === "adverse_serious" && l.points === -30) && /serious adverse report/.test(serious.conditions[0]));
  const labelled = run(a, [found({ category: "adverse_news", polarity: "negative", statement: "Synthetic report with mild wording.", severity: "serious", ...src("press-one") })]);
  check("a finding labelled serious is treated as serious whatever its wording", labelled.band === "refer to a person");
  check("wording decides severity when there is no label", vc.adverseSeverity("placed under judicial management") === "serious" && vc.adverseSeverity("issued a stop-work order") === "serious" && vc.adverseSeverity("was fined after an accident") === "moderate" && vc.adverseSeverity("customers complained of delays") === "minor");
  const mislabelled = run(a, [found({ category: "adverse_news", polarity: "negative", statement: "Synthetic report: debarred from public tenders.", severity: "minor", ...src("press-one") })]);
  check("a label cannot make a serious report less than serious", mislabelled.band === "refer to a person");
  const moderate = run(a, [found({ category: "adverse_news", polarity: "negative", statement: "Synthetic report: the company was fined.", ...src("press-one") })]);
  check("a moderate adverse report deducts and adds a condition, without forcing referral", moderate.score === base.score - 12 && moderate.band === "proceed with conditions" && moderate.conditions.some((c) => /written account/.test(c)));

  const indScore = run(ind), verScore = run(a);
  check("the same record tagged indicative scores less than tagged verified", indScore.score < verScore.score, `${indScore.score} < ${verScore.score}`);
  const claimLine = (s: typeof indScore, id: string) => s.lines.find((l) => l.ruleId === id)!.points;
  check("each indicative claim weighs half of the verified one", claimLine(indScore, "takeback") === claimLine(verScore, "takeback") * vc.OWN_CLAIM_FACTOR && claimLine(indScore, "public_sector") === claimLine(verScore, "public_sector") * vc.OWN_CLAIM_FACTOR);
  check("an entry that is not verified carries a condition", indScore.conditions.some((c) => /tagged indicative/.test(c)) && run(synthetic({ verification: "partial" })).score < verScore.score);

  const manyCerts = run(synthetic({ certifications: "C1; C2; C3; C4; C5" }));
  check("certification points stop at the cap", manyCerts.lines.filter((l) => l.ruleId === "certification").reduce((s, l) => s + l.points, 0) === vc.vendorRule("certification").cap);
  const sameSite = run(a, [found(src("press-one")), found(src("press-one"))]);
  check("two confirmations from one site count once", sameSite.score === base.score + 4 && sameSite.lines.filter((l) => l.ruleId === "independent_confirmation" && l.points === 0).length === 1);
  const ownSite = run(a, [found({ sourceUrl: "https://www.vendor-a.example.test/news", sourceTitle: "vendor-a.example.test" })]);
  check("a search finding on the vendor's own site is not an independent confirmation", ownSite.score === base.score && ownSite.confidenceBasis.independentSources === 0);
  const redirect = run(a, [
    found({ sourceUrl: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/AAA", sourceTitle: "press-one.example.test" }),
    found({ sourceUrl: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/BBB", sourceTitle: "press-two.example.test" }),
  ]);
  check("redirect links of the search service are told apart by the publisher in the title", redirect.confidenceBasis.independentSources === 2 && redirect.score === base.score + 8);
  check("the score stays between 0 and 100", run(a, Array.from({ length: 6 }, (_, i) => found({ category: "adverse_news", polarity: "negative", statement: "Synthetic report of fraud.", ...src(`bad-${i}`) }))).score === 0 && run(a, lifted).score <= 100);
  check("a gap in registration is a line with 0 points and a condition, not a deduction", (() => { const r = run(bareVendor); const l = r.lines.find((x) => x.ruleId === "no_registration"); return !!l && l.points === 0 && r.conditions.some((c) => /registration or licence/.test(c)) && r.unscored.length === 0; })());

  // ---- Confidence ----
  console.log("\nConfidence (code, apart from the score)");
  check("the directory alone gives low confidence, whatever the score", base.confidence === "low" && base.score >= 70 && base.confidenceBasis.independentSources === 0);
  const recent = run(a, [found(src("p1", "2026-06-01")), found(src("p2", "2026-07-01")), found(src("p3", "2026-08"))]);
  const old = run(a, [found(src("p1", "2019-06-01")), found(src("p2", "2018")), found(src("p3"))]);
  check("the same findings with older dates: the same score, lower confidence", recent.score === old.score && recent.confidence === "high" && old.confidence === "medium", `${recent.score}/${recent.confidence} vs ${old.score}/${old.confidence}`);
  const badButSure = run(a, ["b1", "b2", "b3"].map((s) => found({ category: "adverse_news", polarity: "negative", statement: "Synthetic report of fraud.", ...src(s, "2026-09-01") })));
  check("a low score can come with high confidence", badButSure.score < 50 && badButSure.confidence === "high", `${badButSure.score}/${badButSure.confidence}`);
  const ownHeavy = run(ind, [found(src("p1", "2026-06-01"))]);
  check("a result resting mostly on the vendor's own claims is low confidence", ownHeavy.confidence === "low" && ownHeavy.confidenceBasis.ownClaimShare > 0.5, show(ownHeavy.confidenceBasis));
  check("a date in the future or not a date is not read as a date", vc.cleanDate("2031-01-01", NOW) === undefined && vc.cleanDate("last week", NOW) === undefined && vc.cleanDate("2026-13", NOW) === undefined && vc.cleanDate("2025-06", NOW) === "2025-06");

  // ---- Reading the model's answer ----
  console.log("\nReading the grounded answer (code)");
  const enc = new TextEncoder();
  const L1 = "FINDING | track_record | positive | none | 2026-03-10 | Placeholder statement one — used only by this check";
  const L2 = "FINDING | certification | positive | none | unknown | Placeholder statement two, used only by this check";
  const L3 = "FINDING | adverse_news | negative | minor | 2026-01 | Placeholder statement three with a link in prose https://invented.example.test/claim";
  const L4 = "FINDING | track_record | positive | none | 2031-01-01 | Placeholder statement four, used only by this check";
  const text = ["Preamble the parser ignores.", L1, L2, L3, L4, "Trailing prose that is not a finding."].join("\n");
  const range = (line: string) => { const start = enc.encode(text.slice(0, text.indexOf(line))).length; return { startIndex: start, endIndex: start + enc.encode(line).length, text: line }; };
  const meta = {
    webSearchQueries: ["synthetic query"],
    searchEntryPoint: { renderedContent: "<div>synthetic suggestions</div>" },
    groundingChunks: [
      { web: { uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/SYN1", title: "press-one.example.test" } },
      { web: { uri: "https://press-two.example.test/story", title: "Synthetic story" } },
      { web: { uri: "ftp://not-http.example.test/x", title: "bad" } },
    ],
    groundingSupports: [
      { segment: range(L1), groundingChunkIndices: [0, 1] },
      { segment: { text: "Placeholder statement two, used only by this check" }, groundingChunkIndices: [1] },
      { segment: range(L3), groundingChunkIndices: [2, 9] },
      { segment: range(L4), groundingChunkIndices: [1] },
    ],
  };
  const parsed = vc.parseGroundedFindings([text], meta, { name: "Synthetic Test Vendor A" }, NOW);
  check("four statements read, three kept, one dropped", parsed.produced === 4 && parsed.kept === 3 && parsed.droppedNoSource === 1, show({ produced: parsed.produced, kept: parsed.kept, dropped: parsed.droppedNoSource }));
  check("byte offsets tie a statement to its sources, past a multi-byte character", parsed.findings[0].sourceUrl === meta.groundingChunks[0].web.uri && parsed.findings[0].sourceTitle === "press-one.example.test" && parsed.findings[0].otherSources?.[0].url === "https://press-two.example.test/story");
  check("a support with no offsets is matched by its quoted text", parsed.findings[1].sourceUrl === "https://press-two.example.test/story");
  check("a statement whose only chunks are not http links, or do not exist, is dropped", !parsed.findings.some((f) => /statement three/.test(f.statement)));
  check("no URL from the model's prose is ever used or kept", !show(parsed.findings).includes("invented.example.test"));
  check("every kept source URL is one the grounding metadata returned", parsed.findings.every((f) => [f.sourceUrl, ...(f.otherSources ?? []).map((s) => s.url)].every((u) => meta.groundingChunks.some((c) => c.web.uri === u))));
  check("the date is kept when it is a real past date, and left out otherwise", parsed.findings[0].sourceDate === "2026-03-10" && parsed.findings[1].sourceDate === undefined && parsed.findings[2].sourceDate === undefined);
  check("with no grounding metadata everything is dropped", (() => { const p = vc.parseGroundedFindings([text], null, { name: "x" }, NOW); return p.kept === 0 && p.droppedNoSource === 4; })());
  check("supports for another part do not match", vc.parseGroundedFindings(["", text], meta, { name: "x" }, NOW).findings.length === 0);
  const prompt = vc.vendorCheckPrompt(a, NOW);
  check("the prompt names the company, asks for the line form and forbids URLs", prompt.includes(a.name) && /FINDING \| category/.test(prompt) && /Do not put URLs/.test(prompt) && /2026-11-01/.test(prompt));

  // ---- The directory ----
  console.log("\nThe real directory (shape only)");
  const all = dirApi.vendorsForKinds(["ev_charging", "solar", "cycling", "walkway", "greenery", "battery"]);
  const scores = all.map((v) => vc.scoreVendor(v, vc.directoryFindings(v), { now: NOW }));
  check("every directory vendor becomes findings and a score from 0 to 100", all.length > 20 && scores.every((s) => Number.isInteger(s.score) && s.score >= 0 && s.score <= 100));
  check("with the directory alone no vendor has more than low confidence", scores.every((s) => s.confidence === "low"));
  const known = all.find((v) => v.city === "Singapore")!;
  check("lookup is by exact name and city, case aside", vc.findDirectoryVendor(known.name.toUpperCase(), "singapore")?.name === known.name && vc.findDirectoryVendor(known.name, "Hanoi") === null && vc.findDirectoryVendor("Synthetic Test Vendor A", "Singapore") === null && vc.findDirectoryVendor(known.name, "Atlantis") === null && vc.findDirectoryVendor(42, "Singapore") === null);

  // ---- The route ----
  console.log("\nThe route (stubbed fetch)");
  const KEY = "synthetic-key-for-this-check-0001";
  const realFetch = globalThis.fetch;
  let calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  let respond: () => Response | Promise<Response> = () => new Response("{}", { status: 500 });
  globalThis.fetch = (async (input: any, init: any) => {
    calls.push({ url: String(input), headers: { ...(init?.headers ?? {}) }, body: init?.body ? JSON.parse(init.body) : null });
    return respond();
  }) as typeof fetch;
  const route = await import("../app/api/next/vendor-check/route");
  let ip = 0;
  const post = (body: unknown, from = `10.0.0.${++ip}`) => route.POST(new Request("http://localhost/api/next/vendor-check", { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": from }, body: typeof body === "string" ? body : JSON.stringify(body) }));
  const ask = { vendorName: known.name, city: "Singapore" };
  const grounded = () => Response.json({ candidates: [{ content: { parts: [{ text }] }, groundingMetadata: meta }] });

  process.env.GEMINI_API_KEY = KEY;
  respond = grounded;
  let res = await post(ask);
  let j = await res.json();
  check("a grounded answer gives a live result", res.status === 200 && j.mode === "live" && !j.reason, show({ status: res.status, mode: j.mode, reason: j.reason }));
  check("the request asks for Google Search grounding", calls.length === 1 && !!calls[0].body.tools?.[0]?.googleSearch && /:generateContent$/.test(calls[0].url) && calls[0].body.contents[0].parts[0].text.includes(known.name));
  check("the key travels in a header, not in the URL", calls[0].headers["x-goog-api-key"] === KEY && !calls[0].url.includes(KEY));
  const searchFindings = j.findings.filter((f: Finding) => f.origin === "search");
  check("statements with a grounding source are kept as findings", searchFindings.length === 3 && searchFindings.every((f: Finding) => meta.groundingChunks.some((c) => c.web.uri === f.sourceUrl)));
  check("the prose claim with no grounding source is dropped and counted", j.guard.statementsProduced === 4 && j.guard.statementsKept === 3 && j.guard.statementsDroppedNoSource === 1 && j.guard.source === "model" && !show(j).includes("invented.example.test"));
  check("the response carries score lines, band, confidence, sources, limits and the time", Number.isInteger(j.score) && typeof j.band === "string" && typeof j.confidence === "string" && j.lines.length > 1 && j.sources.some((s: any) => s.origin === "search") && Array.isArray(j.conditions) && /not a sanctions check/.test(j.limits[0]) && !Number.isNaN(new Date(j.checkedAt).getTime()) && j.searchQueries[0] === "synthetic query" && typeof j.searchSuggestionsHtml === "string");
  check("the score is the one the rules give for those findings", j.score === vc.scoreVendor(known, j.findings, { now: new Date(j.checkedAt) }).score);
  check("the key is not in the response", !show(j).includes(KEY));

  calls = [];
  respond = () => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
  j = await (await post(ask)).json();
  check("an answer with no search behind it is not used", j.mode === "directory-only" && /without running a search/.test(j.reason) && j.findings.every((f: Finding) => f.origin === "directory") && j.guard.statementsKept === 0 && j.guard.statementsDroppedNoSource === 4);

  respond = () => Response.json({ error: { message: `upstream text that repeats ${KEY}` } }, { status: 503 });
  j = await (await post(ask)).json();
  check("a failed model call gives the directory-only result with the status", j.mode === "directory-only" && /HTTP 503/.test(j.reason) && j.findings.every((f: Finding) => f.origin === "directory") && Number.isInteger(j.score));
  check("an upstream error body is not passed on", !show(j).includes(KEY) && !show(j).includes("upstream text"));

  respond = () => { throw new DOMException("The operation timed out.", "TimeoutError"); };
  j = await (await post(ask)).json();
  check("a timeout gives the directory-only result with a plain reason", j.mode === "directory-only" && /no answer within \d+ seconds/.test(j.reason));

  delete process.env.GEMINI_API_KEY;
  calls = [];
  res = await post(ask);
  j = await res.json();
  check("no key: directory-only with a reason, and no call is made", res.status === 200 && j.mode === "directory-only" && /No language model key/.test(j.reason) && calls.length === 0 && j.guard.source === "code" && j.guard.statementsProduced === 0);
  check("directory-only invents no search findings or sources", j.findings.every((f: Finding) => f.origin === "directory") && j.sources.every((s: any) => s.origin === "directory") && j.confidence === "low");

  process.env.GEMINI_API_KEY = KEY;
  calls = [];
  respond = grounded;
  res = await post({ vendorName: "Synthetic Unlisted Vendor Z", city: "Singapore" });
  check("an unknown vendor is a 404 and nothing is searched", res.status === 404 && calls.length === 0);
  check("a directory vendor asked for in another city is a 404", (await post({ vendorName: known.name, city: "Hanoi" })).status === 404 && calls.length === 0);
  check("a body that is not JSON, or lacks a field, is a 400", (await post("not json")).status === 400 && (await post({ vendorName: known.name })).status === 400 && calls.length === 0);

  delete process.env.GEMINI_API_KEY;
  const statuses: number[] = [];
  for (let i = 0; i < 8; i++) statuses.push((await post(ask, "10.9.9.9")).status);
  check("one address is limited after 6 screenings in a minute", statuses.slice(0, 6).every((s) => s === 200) && statuses.slice(6).every((s) => s === 429), statuses.join(","));
  check("another address is not affected", (await post(ask)).status === 200);
  globalThis.fetch = realFetch;

  // ---- The contract field ----
  console.log("\nThe contract field");
  const pp = await import("../lib/next/pay/paypal");
  const con = await import("../lib/next/pay/contract");
  pp.setPayApi(new pp.SimulatedPayPal());
  const farm = { id: "m-farm", label: "Carpark roof farm", kind: "rooftop_farm", geometry: { type: "Point", coordinates: [103.74, 1.33] }, effects: {}, economics: { capexUsd: 250_000, annualOpexUsd: 9000, lifetimeYears: 15 }, metadata: { createdBy: "user", confidence: "calibrated proxy", builtYear: 2027 } };
  const order = { areaId: "jurong_east", areaName: "Jurong East", year: 2028, modifier: farm, totalCents: 2000, payeeEmail: "builder@example.com" };
  const record = { vendor: "Synthetic Test Vendor A", score: 77, band: "proceed with conditions", confidence: "medium", decision: "proceed with conditions", decidedAt: "2026-11-01T09:30:00.000Z", note: "  Conditions  sent to the vendor.  " };
  const clean = { ...record, note: "Conditions sent to the vendor." };

  const plain = await con.createContract(order);
  check("a contract made without a screening is unchanged: no field, funded as before", !("vendorCheck" in plain) && plain.funded && !("vendorCheck" in con.contractView(plain)) && plain.milestones.length >= 3);
  const withCheck = await con.createContract({ ...order, vendorCheck: record });
  check("a contract can carry the screening and the decision", show(withCheck.vendorCheck) === show(clean) && withCheck.funded);
  const again = await con.getContract(withCheck.id, withCheck.ownerKey);
  check("it reads back from the store unchanged", show(again.vendorCheck) === show(clean) && show(con.contractView(again).vendorCheck) === show(clean));
  check("the record notes that a person decided", again.events.some((e) => /Decision recorded by a person: proceed with conditions/.test(e.text)));
  check("the money path does not depend on it", show(plain.milestones.map((m) => [m.cents, m.state])) === show(withCheck.milestones.map((m) => [m.cents, m.state])));
  const bad: unknown[] = [
    "yes", [], { ...record, score: 140 }, { ...record, score: 77.5 }, { ...record, band: "approved" }, { ...record, confidence: "certain" }, { ...record, decision: "auto" },
    { ...record, decidedAt: "not a date" }, { ...record, vendor: "" }, { ...record, note: "x".repeat(vc.VENDOR_NOTE_MAX + 1) }, { ...record, note: 5 },
  ];
  let refused = 0;
  for (const b of bad) if (await throws(() => con.createContract({ ...order, vendorCheck: b }), 400)) refused++;
  check("a record of the wrong shape is refused with a 400", refused === bad.length, `${refused} of ${bad.length}`);
  check("fields that are not part of the record are not stored", !("extra" in (vc.parseVendorCheckRecord({ ...record, extra: "x", ownerKey: "k" }) as object)) && vc.parseVendorCheckRecord({ ...record, note: undefined })?.note === "");
  const list = await import("../app/api/next/pay/contracts/route");
  const make = (body: unknown) => list.POST(new Request("http://localhost/api/next/pay/contracts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  const viaRoute = await make({ action: "create", ...order, vendorCheck: record });
  const viaJson = await viaRoute.json();
  check("the create route stores and returns it", viaRoute.status === 200 && show(viaJson.contract.vendorCheck) === show(clean) && typeof viaJson.ownerKey === "string");
  const noField = await (await make({ action: "create", ...order })).json();
  check("the create route without it answers as before", !!noField.contract && !("vendorCheck" in noField.contract));
  check("the create route refuses a malformed record", (await make({ action: "create", ...order, vendorCheck: { ...record, band: "fine" } })).status === 400);

  pp.setPayApi(null);
  await fs.rm(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
