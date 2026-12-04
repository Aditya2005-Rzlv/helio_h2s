// verify-next-contract.ts: checks for outcome contracts (shares, proof rules, and the money path).
//
// Run: npx tsx scripts/verify-next-contract.ts
// No server, no browser, no PayPal and no Gemini: the money path runs against the simulated PayPal
// client, the photo readers are stubs, and every store writes to a temporary folder.
// Photos are generated here (they have to decode, because every photo is fingerprinted); they are
// test images, not site photos.

import { promises as fs } from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";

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

/** A distinct, decodable JPEG per seed: large blocks of colour with a little noise. The stub readers never look at it. */
async function makePhoto(seed: number, w = 640, h = 480): Promise<Uint8Array> {
  let s = (seed * 2654435761) >>> 0;
  const next = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const cols = 6, rows = 5, cells = Array.from({ length: cols * rows * 3 }, () => Math.floor(next() * 256));
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = (Math.floor((y * rows) / h) * cols + Math.floor((x * cols) / w)) * 3, o = (y * w + x) * 3;
    for (let k = 0; k < 3; k++) px[o + k] = Math.max(0, Math.min(255, cells[c + k] + Math.floor((next() - 0.5) * 16)));
  }
  return new Uint8Array(await sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 88 }).toBuffer());
}
const PHOTOS = new Map<number, Uint8Array>();
/** The photo for a seed. Made before the checks run (see main). */
const jpeg = (seed: number): Uint8Array => {
  const p = PHOTOS.get(seed);
  if (!p) throw new Error(`photo ${seed} was not generated`);
  return p;
};

async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "helios-contract-"));
  const payDir = path.join(tmp, "pay"), consultDir = path.join(tmp, "consult"), contractDir = path.join(tmp, "contracts");
  process.env.PAY_DATA_DIR = payDir;
  process.env.CONSULT_DATA_DIR = consultDir;
  process.env.CONTRACT_DATA_DIR = contractDir;
  process.env.EVIDENCE_DATA_DIR = path.join(tmp, "evidence");
  for (const seed of [1, 2, 3, 4, 5, 9, 20, 21, 22, 30, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 60, 61, 62]) PHOTOS.set(seed, await makePhoto(seed));
  for (const k of ["GEMINI_API_KEY", "PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET", "PAYPAL_DEMO_VAULT_TOKEN", "PAYPAL_ENV"]) delete process.env[k];

  const rules = await import("../lib/next/pay/contractRules");
  const pp = await import("../lib/next/pay/paypal");
  const svc = await import("../lib/next/pay/service");
  const con = await import("../lib/next/pay/contract");
  const consult = await import("../lib/next/consult/store");
  const { createHash } = await import("crypto");

  // Every PayPal call in this script goes to the simulated client.
  class CountingPayPal extends pp.SimulatedPayPal {
    holdCalls = 0;
    /** Fail the hold with this running number (1-based), once. */
    failHold = 0;
    async createHoldOrder(input: { amountCents: number; customId: string; description: string }, requestId: string) {
      if (++this.holdCalls === this.failHold) throw new pp.PayPalError("simulated hold failure", 503);
      return super.createHoldOrder(input, requestId);
    }
  }
  const sim = new CountingPayPal();
  pp.setPayApi(sim);
  const count = (op: string) => sim.writes.filter((w) => w.op === op).length;

  // The photo readers: each photo is read by two (A and B). Both answer with whatever verdict the
  // script sets, unless the script gives one of them its own answer. `asked` records each photo once.
  type V = "built" | "partly_built" | "not_visible" | "cannot_judge";
  type Answer = { verdict?: V; items?: ("present" | "absent" | "unclear")[]; screen?: "yes" | "no" | "unsure"; fail?: string };
  let nextVerdict: V = "built";
  let override: { A?: Answer; B?: Answer } = {};
  const asked: { items: string[]; question?: string }[] = [];
  let readerCalls = 0;
  con.setInUseReader(async ({ expected, reader }) => {
    readerCalls++;
    const id = reader?.id ?? "A";
    if (id === "A") asked.push({ items: expected.items, question: expected.question });
    const a = override[id] ?? {};
    if (a.fail) return { ok: false, status: 502, error: a.fail };
    const verdict = a.verdict ?? nextVerdict;
    const items = a.items ?? expected.items.map(() => (verdict === "built" ? "present" : verdict === "not_visible" ? "absent" : "unclear"));
    return { ok: true, value: { result: { verdict, seen: ["beds"], evidence: [], reason: "stub reading", photoProblems: [] }, importance: "low", importanceReason: "", summary: "", expected, disclaimer: "", extras: { items, count: null, screenOrPrint: a.screen ?? "no" }, answeredBy: reader?.model } };
  });

  // ---- Shares ----
  console.log("\nShares (code)");
  let sumsOk = true, nonNegative = true;
  for (let total = rules.CONTRACT_AMOUNT.minCents; total <= rules.CONTRACT_AMOUNT.maxCents; total++) {
    const parts = rules.splitCents(total);
    if (parts.length !== 3 || parts.reduce((s, c) => s + c, 0) !== total) sumsOk = false;
    if (parts.some((c) => !Number.isInteger(c) || c <= 0)) nonNegative = false;
  }
  check("tranches add up to the total to the cent, for every allowed amount", sumsOk);
  check("every tranche is a whole positive number of cents", nonNegative);
  check("US$20.00 splits 5.00 / 10.00 / 5.00", JSON.stringify(rules.splitCents(2000)) === "[500,1000,500]");
  check("an odd total keeps the 25 / 50 / 25 shape", JSON.stringify(rules.splitCents(301)) === "[75,151,75]" && JSON.stringify(rules.splitCents(303)) === "[76,151,76]", `${rules.splitCents(301)} ${rules.splitCents(303)}`);
  check("shares are 25 / 50 / 25", rules.MILESTONES.map((m) => m.sharePct).join("/") === "25/50/25");
  check("amount limits are 300 to 5000 cents", rules.validTotal(300) && rules.validTotal(5000) && !rules.validTotal(299) && !rules.validTotal(5001) && !rules.validTotal(1000.5) && !rules.validTotal("1000"));

  // ---- Rules ----
  console.log("\nProof rules (code)");
  const STATES = ["pending", "proved", "released", "paid", "payout_failed", "voided"] as const;
  check("only a proved tranche can be released", STATES.every((s) => rules.canMoveMilestone(s, "released") === (s === "proved" || s === "payout_failed")));
  check("only a released tranche can become paid", STATES.every((s) => rules.canMoveMilestone(s, "paid") === (s === "released" || s === "payout_failed")));
  check("only an unproved tranche can be cancelled", STATES.every((s) => rules.canMoveMilestone(s, "voided") === (s === "pending")));
  check("paid and cancelled are final", STATES.every((s) => !rules.canMoveMilestone("paid", s) && !rules.canMoveMilestone("voided", s)));
  check("4 votes, all in support: too few votes", rules.acceptanceProof({ support: 4, oppose: 0 }).met === false);
  check("5 votes, 2 in support: too little support", rules.acceptanceProof({ support: 2, oppose: 3 }).met === false);
  check("6 votes, 3 in support: exactly half is enough", rules.acceptanceProof({ support: 3, oppose: 3 }).met === true);
  check("5 votes, 5 in support: accepted", rules.acceptanceProof({ support: 5, oppose: 0 }).met === true);
  check("a photo reading other than built proves nothing", (["partly_built", "not_visible", "cannot_judge"] as const).every((v) => !rules.photoProof("built", { verdict: v }).met) && !rules.photoProof("working", { verdict: null }).met && rules.photoProof("built", { verdict: "built" }).met);
  check("a photo that failed a check in code proves nothing", !rules.photoProof("built", { verdict: "built", gates: [{ label: "At the site", detail: "2 km away", result: "reject" }] }).met);
  const farmUse = rules.inUseEvidence({ kind: "rooftop_farm", effects: {} });
  check("a rooftop farm in use: crops, people, produce crates", /crops growing/.test(farmUse.items[0]) && farmUse.items.some((i) => /tending or harvesting/.test(i)) && farmUse.items.some((i) => /crates/.test(i)) && !!farmUse.question, farmUse.items.join(" | "));
  const genericUse = rules.inUseEvidence({ effects: {} });
  check("an unknown kind gets the general in-use list", genericUse.items.length >= 2 && /people using it/.test(genericUse.items[0]));
  check("the in-use list differs from kind to kind", rules.inUseEvidence({ kind: "ev_charging", effects: {} }).items[0] !== farmUse.items[0]);

  // ---- Fixtures ----
  const geometry = { type: "Polygon", coordinates: [[[103.742, 1.333], [103.7423, 1.333], [103.7423, 1.3333], [103.742, 1.3333], [103.742, 1.333]]] };
  const farm = { id: "m-farm", label: "Carpark roof farm", kind: "rooftop_farm", geometry, effects: {}, economics: { capexUsd: 250_000, annualOpexUsd: 9000, lifetimeYears: 15 }, metadata: { createdBy: "user", confidence: "calibrated proxy", builtYear: 2027 } };
  const other = { ...farm, id: "m-other", label: "Another farm" };
  const order = { areaId: "jurong_east", areaName: "Jurong East", year: 2028 };
  const passGates = [{ id: "session", label: "Taken now", result: "pass", detail: "" }, { id: "location", label: "At the site", result: "pass", detail: "" }];

  /** A paid site check with one stored photo and a stored reading, as the paid check feature leaves it. */
  async function siteCheck(modifier: any, verdict: string | null, seed: number, extra: Record<string, unknown> = {}) {
    const t = await svc.createTask({ ...order, modifier });
    const bytes = jpeg(seed);
    const photo = `${t.id}-1.jpg`;
    await fs.writeFile(path.join(payDir, photo), bytes);
    const stored = JSON.parse(await fs.readFile(path.join(payDir, `${t.id}.json`), "utf8"));
    stored.state = "review";
    stored.attempts = [{ n: 1, at: new Date().toISOString(), photo, sha256: createHash("sha256").update(bytes).digest("hex"), dhash: "0".repeat(16), widthPx: 1280, heightPx: 720, source: "camera", gps: null, gates: passGates, reading: verdict ? { verdict, reason: "stored reading", seen: [], photoProblems: [] } : null, modelNote: null, decision: { recommendation: "person", reasons: [], rules: "test" }, payeeEmail: "checker@example.com", ...extra }];
    await fs.writeFile(path.join(payDir, `${t.id}.json`), JSON.stringify(stored));
    return { id: t.id, key: t.ownerKey };
  }
  // The sections below, up to "Repeat visits", use a contract that needs ONE passing visit: three
  // tranches, as every contract had before repeat visits. New contracts default to two.
  const make = (totalCents = 2000, modifier: any = farm, terms: Record<string, unknown> = { requiredPasses: 1 }) => con.createContract({ ...order, modifier, totalCents, payeeEmail: "builder@example.com", ...terms });
  const ms = (c: { milestones: any[] }, n: number) => c.milestones.find((m) => m.n === n);

  // ---- Create ----
  console.log("\nCreate and hold (simulated PayPal)");
  const builtCheck = await siteCheck(farm, "built", 1);
  const ordersBefore = count("order");
  const c1 = await make(2000);
  check("three holds are placed up front, one per tranche (one required visit)", count("order") - ordersBefore === 3 && c1.funded && c1.milestones.every((m) => m.paypal.authorizationStatus === "CREATED" && m.state === "pending"));
  check("the holds add up to the total", c1.milestones.reduce((s, m) => s + (m.paypal.heldCents ?? 0), 0) === 2000 && c1.milestones.map((m) => m.cents).join("/") === "500/1000/500");
  check("the record says no PayPal call was made", c1.mode === "simulated");
  check("request ids are fixed by contract and tranche", [1, 2, 3].every((n) => sim.writes.some((w) => w.op === "order" && w.requestId === `oc-order-${c1.id}-${n}`)));
  check("an amount outside 300 to 5000 cents is refused", (await throws(() => make(299), 400)) && (await throws(() => make(5001), 400)) && (await throws(() => make(12.5), 400)));
  check("a payee that is not an email is refused", await throws(() => con.createContract({ ...order, modifier: farm, totalCents: 2000, payeeEmail: "nobody" }), 400));
  check("refused contracts placed no hold", count("order") - ordersBefore === 3);
  // A vendor screened "do not proceed" blocks the contract unless a named person records a reason.
  const refusedVendor = { vendor: "Example Vendor Pte Ltd", score: 20, band: "refer to a person", confidence: "medium", decision: "do not proceed", decidedAt: new Date().toISOString(), note: "" };
  const withVendor = (extra: Record<string, unknown>) => con.createContract({ ...order, modifier: farm, totalCents: 2000, payeeEmail: "builder@example.com", requiredPasses: 1, vendorCheck: refusedVendor, ...extra });
  const vendorShapeOk = (await import("../lib/next/vendorCheck")).parseVendorCheckRecord(refusedVendor) !== null;
  check("the vendor record used here has the stored shape", vendorShapeOk);
  if (vendorShapeOk) {
    check("a \"do not proceed\" vendor blocks the contract", await throws(() => withVendor({}), 400));
    check("an override with no reason is refused", await throws(() => withVendor({ vendorOverride: { name: "A. Officer", reason: "ok" } }), 400));
    check("an override with no name is refused", await throws(() => withVendor({ vendorOverride: { name: " ", reason: "The only licensed installer for this roof type." } }), 400));
    const overridden = await withVendor({ vendorOverride: { name: "A. Officer", reason: "The only licensed installer for this roof type." } });
    check("a named override with a reason makes the contract and is stored", overridden.vendorOverride?.name === "A. Officer" && typeof overridden.vendorOverride?.at === "string");
    check("the override is written to the contract's record", JSON.stringify(overridden).includes("Override recorded by A. Officer"));
  }

  sim.holdCalls = 0;
  sim.failHold = 2;
  const filesBefore = new Set(await fs.readdir(contractDir));
  check("a hold that fails stops the contract", await throws(() => make(1200), 502));
  sim.failHold = 0;
  const brokenFile = (await fs.readdir(contractDir)).find((f) => f.endsWith(".json") && !filesBefore.has(f));
  const broken = brokenFile ? JSON.parse(await fs.readFile(path.join(contractDir, brokenFile), "utf8")) : null;
  check("and the hold already placed is released", !!broken && broken.funded === false && !!broken.fundingError && broken.milestones.every((m: any) => m.state === "voided") && broken.milestones[0].paypal.authorizationStatus === "VOIDED" && !broken.milestones[2].paypal.authorizationId, JSON.stringify(broken?.milestones.map((m: any) => [m.state, m.paypal.authorizationStatus])));
  check("nothing can be attached to a contract that never started", !!broken && (await throws(() => con.attachEvidence(broken.id, broken.ownerKey, { milestone: 1, taskId: builtCheck.id, taskKey: builtCheck.key }), 409)));

  // ---- Approval needs proof ----
  console.log("\nApproval needs proof");
  const capsBefore = count("capture"), paysBefore = count("payout");
  check("a tranche cannot be approved before its proof", (await throws(() => con.approveMilestone(c1.id, c1.ownerKey, 1), 409)) && (await throws(() => con.approveMilestone(c1.id, c1.ownerKey, 2), 409)) && (await throws(() => con.approveMilestone(c1.id, c1.ownerKey, 3), 409)));
  check("and nothing was captured or paid", count("capture") === capsBefore && count("payout") === paysBefore);
  check("only the owner key can act", (await throws(() => con.approveMilestone(c1.id, "wrong", 1), 403)) && (await throws(() => con.attachEvidence(c1.id, "wrong", { milestone: 1, taskId: builtCheck.id, taskKey: builtCheck.key }), 403)) && (await throws(() => con.voidMilestones(c1.id, "wrong"), 403)) && (await throws(() => con.getContract(c1.id, "wrong"), 403)));

  // ---- The client cannot assert an outcome ----
  console.log("\nThe client cannot mark a milestone proved");
  const claim = { milestone: 1, proved: true, state: "proved", verdict: "built", evidence: { type: "site_check", verdict: "built" } } as any;
  check("a claim with no site check is refused", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, claim)));
  const notBuilt = await siteCheck(farm, "not_visible", 2);
  const unread = await siteCheck(farm, null, 3);
  const rejected = await siteCheck(farm, "built", 4, { person: { action: "rejected", at: new Date().toISOString() } });
  const elsewhere = await siteCheck(other, "built", 5);
  check("a check that reads not visible is refused, whatever the request says", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { ...claim, taskId: notBuilt.id, taskKey: notBuilt.key }), 409));
  check("a check no model read is refused", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 1, taskId: unread.id, taskKey: unread.key }), 409));
  check("a photo the planner rejected is refused", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 1, taskId: rejected.id, taskKey: rejected.key }), 409));
  check("a check on a different change is refused", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 1, taskId: elsewhere.id, taskKey: elsewhere.key }), 409));
  check("a check this browser does not own is refused", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 1, taskId: builtCheck.id, taskKey: "0".repeat(36) }), 403));
  check("an uploaded photo cannot prove Built", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 1, photo: { bytes: jpeg(9), mimeType: "image/jpeg" } }), 400));
  check("the milestone is still waiting for proof", ms(await con.getContract(c1.id, c1.ownerKey), 1).state === "pending");

  const route = await import("../app/api/next/pay/contracts/[id]/route");
  const post = (id: string, body: unknown) => route.POST(new Request(`http://localhost/api/next/pay/contracts/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: { id } });
  const viaRoute = await post(c1.id, { action: "evidence", key: c1.ownerKey, milestone: 1, state: "proved", proved: true, verdict: "built" });
  check("the route refuses a bare claim too", viaRoute.status >= 400 && ms(await con.getContract(c1.id, c1.ownerKey), 1).state === "pending", `HTTP ${viaRoute.status}`);
  const unknownAction = await post(c1.id, { action: "prove", key: c1.ownerKey, milestone: 1 });
  check("there is no action that sets a state directly", unknownAction.status === 400);

  // ---- Milestone 1 ----
  console.log("\nBuilt: proof, approval, capture, payout");
  check("Working cannot be proved before Built", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 2, photo: { bytes: jpeg(20), mimeType: "image/jpeg" } }), 409));
  let c = await con.attachEvidence(c1.id, c1.ownerKey, { milestone: 1, taskId: builtCheck.id, taskKey: builtCheck.key });
  check("a site check that reads built proves Built", ms(c, 1).state === "proved" && ms(c, 1).evidence?.type === "site_check" && ms(c, 1).evidence?.taskId === builtCheck.id);
  check("proof alone moves no money", count("capture") === capsBefore && count("payout") === paysBefore);
  c = await con.approveMilestone(c1.id, c1.ownerKey, 1);
  check("approval captures that tranche and pays it out", ms(c, 1).state === "paid" && ms(c, 1).paypal.capturedCents === 500 && ms(c, 1).paypal.payoutItemStatus === "SUCCESS" && count("capture") === capsBefore + 1 && count("payout") === paysBefore + 1);
  check("the other tranches are untouched", ms(c, 2).state === "pending" && ms(c, 3).state === "pending" && ms(c, 2).paypal.authorizationStatus === "CREATED" && !ms(c, 2).paypal.captureId && !ms(c, 3).paypal.captureId);
  c = await con.approveMilestone(c1.id, c1.ownerKey, 1);
  await con.approveMilestone(c1.id, c1.ownerKey, 1);
  check("approving again captures and pays nothing more", ms(c, 1).state === "paid" && count("capture") === capsBefore + 1 && count("payout") === paysBefore + 1);
  check("the capture and the payout carry the tranche's own ids", sim.writes.some((w) => w.op === "capture" && w.requestId === `oc-cap-${c1.id}-1`) && sim.writes.some((w) => w.op === "payout" && w.requestId === `oc_${c1.id}_1_1`));
  check("the proof cannot be replaced once recorded", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 1, taskId: builtCheck.id, taskKey: builtCheck.key }), 409));

  // ---- Milestone 2 ----
  console.log("\nWorking: a second photo, read against the in-use list");
  asked.length = 0;
  check("the photo that proved Built cannot also prove Working", (await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 2, taskId: builtCheck.id, taskKey: builtCheck.key }), 409)) && asked.length === 0);
  nextVerdict = "not_visible";
  check("a photo that does not show it in use is refused", (await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 2, photo: { bytes: jpeg(21), mimeType: "image/jpeg" } }), 409)) && ms(await con.getContract(c1.id, c1.ownerKey), 2).state === "pending");
  check("the reader was given the in-use list for a rooftop farm", asked.length === 1 && readerCalls === 2 && /crops growing/.test(asked[0].items[0]) && /in use/.test(asked[0].question ?? ""), JSON.stringify(asked[0]));
  check("a file that is not an image is refused", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 2, photo: { bytes: new Uint8Array([1, 2, 3, 4]), mimeType: "image/jpeg" } }), 415));
  nextVerdict = "built";
  const laterCheck = await siteCheck(farm, "not_visible", 22);
  c = await con.attachEvidence(c1.id, c1.ownerKey, { milestone: 2, taskId: laterCheck.id, taskKey: laterCheck.key });
  check("a second site check's photo, read as in use, proves Working", ms(c, 2).state === "proved" && ms(c, 2).evidence?.readAgainst === "in_use" && asked.length === 2);

  // ---- Failed payout ----
  console.log("\nA failed payout");
  sim.payoutOutcome = "FAILED";
  c = await con.approveMilestone(c1.id, c1.ownerKey, 2);
  check("a failed payout leaves that tranche not paid", ms(c, 2).state === "payout_failed" && !!ms(c, 2).paypal.payoutError && ms(c, 2).paypal.capturedCents === 1000);
  check("and the others untouched", ms(c, 1).state === "paid" && ms(c, 3).state === "pending" && ms(c, 3).paypal.authorizationStatus === "CREATED" && !ms(c, 3).paypal.captureId);
  check("the view counts only confirmed payouts as paid", con.contractView(c).paidCents === 500);
  sim.payoutOutcome = "SUCCESS";
  c = await con.approveMilestone(c1.id, c1.ownerKey, 2);
  check("sending again pays it with a new batch and no second capture", ms(c, 2).state === "paid" && ms(c, 2).paypal.payoutTry === 2 && count("capture") === capsBefore + 2 && count("payout") === paysBefore + 3 && sim.writes.some((w) => w.op === "payout" && w.requestId === `oc_${c1.id}_2_2`));

  // ---- Milestone 3 ----
  console.log("\nAccepted by residents: read from the vote on the server");
  const vote = await consult.createConsult({ ...order, modifiers: [farm, other] });
  const cast = (voter: string, stance: "support" | "oppose", changeId = farm.id) => consult.vote(vote.id, { voterId: voter, changeId, stance });
  for (const v of ["a", "b", "c", "d"]) await cast(v, "support");
  check("4 votes are too few, even all in support", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 3, consultId: vote.id }), 409));
  check("numbers sent by the client are ignored", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 3, consultId: vote.id, support: 99, oppose: 0, votes: 99, supportShare: 1 } as any), 409));
  check("a vote that does not exist is refused", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 3, consultId: "a".repeat(24) }), 404));
  for (const v of ["e", "f", "g", "h", "i"]) await cast(v, "oppose");
  check("9 votes with 44% support are refused", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 3, consultId: vote.id }), 409));
  for (const v of ["x1", "x2", "x3", "x4", "x5", "x6"]) await cast(v, "support", other.id);
  check("votes on another change do not count", await throws(() => con.attachEvidence(c1.id, c1.ownerKey, { milestone: 3, consultId: vote.id }), 409));
  await cast("e", "support");
  c = await con.attachEvidence(c1.id, c1.ownerKey, { milestone: 3, consultId: vote.id });
  check("9 votes with 56% support prove acceptance", ms(c, 3).state === "proved" && ms(c, 3).evidence?.support === 5 && ms(c, 3).evidence?.oppose === 4);
  await cast("e", "oppose");
  const capsMid = count("capture");
  check("if support falls before approval, the approval is refused", await throws(() => con.approveMilestone(c1.id, c1.ownerKey, 3), 409));
  c = await con.getContract(c1.id, c1.ownerKey);
  check("the tranche goes back to waiting and nothing is captured", ms(c, 3).state === "pending" && ms(c, 3).evidence === null && count("capture") === capsMid);
  await cast("e", "support");
  await con.attachEvidence(c1.id, c1.ownerKey, { milestone: 3, consultId: vote.id });
  sim.payoutOutcome = "PENDING";
  c = await con.approveMilestone(c1.id, c1.ownerKey, 3);
  check("an unconfirmed payout is released, not paid", ms(c, 3).state === "released" && con.contractView(c).paidCents === 1500);
  sim.settlePayout(ms(c, 3).paypal.payoutBatchId, "SUCCESS");
  c = await con.getContract(c1.id, c1.ownerKey);
  sim.payoutOutcome = "SUCCESS";
  check("it becomes paid only when PayPal confirms the payout", ms(c, 3).state === "paid" && con.contractView(c).paidCents === 2000);
  check("each tranche was captured once and paid once", [1, 2, 3].every((n) => sim.writes.filter((w) => w.op === "capture" && w.requestId === `oc-cap-${c1.id}-${n}`).length === 1) && count("capture") === capsBefore + 3);
  check("the amounts captured add up to the total", c.milestones.reduce((s, m) => s + (m.paypal.capturedCents ?? 0), 0) === 2000);

  // ---- Void ----
  console.log("\nCancel");
  const second = await siteCheck(farm, "built", 30);
  const c2 = await make(301);
  await con.attachEvidence(c2.id, c2.ownerKey, { milestone: 1, taskId: second.id, taskKey: second.key });
  const capsVoid = count("capture");
  check("a proved tranche cannot be cancelled", await throws(() => con.voidMilestones(c2.id, c2.ownerKey, 1), 409));
  c = await con.voidMilestones(c2.id, c2.ownerKey);
  check("cancelling releases the holds of the unproved tranches", ms(c, 2).state === "voided" && ms(c, 3).state === "voided" && ms(c, 2).paypal.authorizationStatus === "VOIDED" && ms(c, 3).paypal.authorizationStatus === "VOIDED");
  check("PayPal's own record says released", (await sim.getAuthorization(ms(c, 2).paypal.authorizationId)).status === "VOIDED" && (await sim.getAuthorization(ms(c, 3).paypal.authorizationId)).status === "VOIDED");
  check("the proved tranche keeps its hold", ms(c, 1).state === "proved" && (await sim.getAuthorization(ms(c, 1).paypal.authorizationId)).status === "CREATED");
  check("a cancelled tranche cannot be approved or proved", (await throws(() => con.approveMilestone(c2.id, c2.ownerKey, 2), 409)) && (await throws(() => con.attachEvidence(c2.id, c2.ownerKey, { milestone: 3, consultId: vote.id }), 409)) && count("capture") === capsVoid);
  check("cancelling again changes nothing", ms(await con.voidMilestones(c2.id, c2.ownerKey), 2).state === "voided" && ms(await con.voidMilestones(c2.id, c2.ownerKey, 2), 2).state === "voided");
  c = await con.approveMilestone(c2.id, c2.ownerKey, 1);
  check("the proved tranche can still be approved and paid", ms(c, 1).state === "paid" && ms(c, 1).paypal.capturedCents === 75);
  const c3 = await make(900);
  c = await con.voidMilestones(c3.id, c3.ownerKey, 3);
  check("one tranche can be cancelled on its own", ms(c, 3).state === "voided" && ms(c, 1).state === "pending" && ms(c, 2).state === "pending" && ms(c, 1).paypal.authorizationStatus === "CREATED");

  // ---- View and routes ----
  console.log("\nWhat the browser gets");
  const view = con.contractView(await con.getContract(c1.id, c1.ownerKey));
  const text = JSON.stringify(view);
  check("no owner key, no full payee email, no photo hash", !text.includes(c1.ownerKey) && !text.includes("builder@example.com") && !text.includes("photoSha256") && !("ownerKey" in view));
  check("each tranche says what proof it needs", view.milestones.every((m) => m.proofNeeded.length > 20 && m.stateWords.length > 3) && /crops growing/.test(view.milestones[1].proofNeeded));
  const getRoute = await route.GET(new Request(`http://localhost/api/next/pay/contracts/${c1.id}`), { params: { id: c1.id } });
  const getOwned = await route.GET(new Request(`http://localhost/api/next/pay/contracts/${c1.id}`, { headers: { "x-owner-key": c1.ownerKey } }), { params: { id: c1.id } });
  check("reading a contract needs its owner key", getRoute.status === 403 && getOwned.status === 200);
  const list = await import("../app/api/next/pay/contracts/route");
  const listed = await (await list.POST(new Request("http://localhost/api/next/pay/contracts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "list", pairs: [{ id: c1.id, key: c1.ownerKey }, { id: c2.id, key: "wrong" }] }) }))).json();
  check("the list returns only contracts whose key the browser holds", listed.contracts.length === 1 && listed.contracts[0].id === c1.id);
  check("every write in this script went to the simulated client", sim.mode === "simulated" && [c1, c2, c3].every((x) => x.mode === "simulated"));

  // ---- Repeat visits: rules ----
  console.log("\nRepeat visits: terms and tranche arithmetic (code)");
  const VR = rules.VISIT_RULES;
  check("a new contract defaults to 2 passing visits, 30 days apart", JSON.stringify(rules.parseVisitTerms({})) === JSON.stringify({ requiredPasses: 2, minDaysBetween: 30 }) && VR.requiredPasses.default === 2 && VR.minDaysBetween.default === 30);
  check("terms outside their bounds are refused", rules.parseVisitTerms({ requiredPasses: 0 }) === null && rules.parseVisitTerms({ requiredPasses: VR.requiredPasses.max + 1 }) === null && rules.parseVisitTerms({ requiredPasses: 2.5 }) === null && rules.parseVisitTerms({ minDaysBetween: VR.minDaysBetween.min - 1 }) === null && rules.parseVisitTerms({ minDaysBetween: VR.minDaysBetween.max + 1 }) === null && rules.parseVisitTerms({ requiredPasses: "many" }) === null);
  check("terms inside their bounds are kept", JSON.stringify(rules.parseVisitTerms({ requiredPasses: "3", minDaysBetween: 45 })) === JSON.stringify({ requiredPasses: 3, minDaysBetween: 45 }));
  check("a stored contract without the fields needs one visit and has no waiting period", JSON.stringify(rules.visitTerms({})) === JSON.stringify({ requiredPasses: 1, minDaysBetween: 0 }) && JSON.stringify(rules.visitTerms({ requiredPasses: 2, minDaysBetween: 30 })) === JSON.stringify({ requiredPasses: 2, minDaysBetween: 30 }));
  let planSums = true, planShape = true, planEqual = true, planSame = true;
  for (let total = rules.CONTRACT_AMOUNT.minCents; total <= rules.CONTRACT_AMOUNT.maxCents; total++) {
    const [b, w, a] = rules.splitCents(total);
    for (let passes = VR.requiredPasses.min; passes <= VR.requiredPasses.max; passes++) {
      const plan = rules.tranchePlan(total, passes);
      if (plan.reduce((sum, t) => sum + t.cents, 0) !== total) planSums = false;
      if (plan.length !== 2 + passes || plan.some((t, i) => t.n !== i + 1 || !Number.isInteger(t.cents) || t.cents <= 0) || plan[0].id !== "built" || plan[plan.length - 1].id !== "accepted") planShape = false;
      const visits = plan.filter((t) => t.id === "working").map((t) => t.cents);
      if (visits.length !== passes || Math.max(...visits) - Math.min(...visits) > 1 || visits.reduce((x, y) => x + y, 0) !== w || visits.some((c, i) => i > 0 && c > visits[i - 1])) planEqual = false;
      if (plan[0].cents !== b || plan[plan.length - 1].cents !== a) planSame = false;
    }
  }
  check("tranches add up to the contract amount to the cent, for every allowed amount and 1 to 4 visits", planSums);
  check("every tranche is numbered in order and is a whole positive number of cents", planShape);
  check("the Working share is split into equal visit tranches (at most 1 cent apart, spare cents to the earliest)", planEqual);
  check("Built and Accepted are the same whatever the number of visits", planSame);
  check("one required visit gives exactly the three tranches of before", JSON.stringify(rules.tranchePlan(2000, 1).map((t) => [t.n, t.id, t.title, t.cents])) === JSON.stringify([[1, "built", "Built", 500], [2, "working", "Working", 1000], [3, "accepted", "Accepted by residents", 500]]));
  check("US$20.00 with two visits: 5.00 / 5.00 / 5.00 / 5.00; US$3.01 with three: 0.75 / 0.51 / 0.50 / 0.50 / 0.75", rules.tranchePlan(2000, 2).map((t) => t.cents).join("/") === "500/500/500/500" && rules.tranchePlan(301, 3).map((t) => t.cents).join("/") === "75/51/50/50/75", rules.tranchePlan(301, 3).map((t) => t.cents).join("/"));
  check("equal split: 100 cents in 3 is 34 / 33 / 33", rules.splitEqual(100, 3).join("/") === "34/33/33" && rules.splitEqual(7, 4).join("/") === "2/2/2/1");
  const T = { requiredPasses: 2, minDaysBetween: 30 };
  const day0 = "2026-06-01T09:00:00.000Z";
  const plus = (days: number, base = day0) => new Date(Date.parse(base) + days * 86_400_000).toISOString();
  check("before the first pass a visit may come at any time", rules.nextEligibleVisit([], T, day0).eligible);
  check("29 days after a pass is too early; 30 days is not", !rules.nextEligibleVisit([day0], T, plus(29)).eligible && rules.nextEligibleVisit([day0], T, plus(30)).eligible && rules.nextEligibleVisit([day0], T, plus(29)).from === plus(30) && /2026-07-01/.test(rules.nextEligibleVisit([day0], T, plus(29)).reason));
  check("the waiting period runs from the latest pass", !rules.nextEligibleVisit([day0, plus(40)], T, plus(60)).eligible && rules.nextEligibleVisit([plus(40), day0], T, plus(70)).eligible);
  const prog = (v: { result: "open" | "pass" | "fail"; concludedAt?: string }[], now = plus(100)) => rules.contractProgress(v, T, now);
  check("open → first pass recorded → closed", prog([]).stage === "open" && prog([{ result: "pass", concludedAt: day0 }]).stage === "passes_recorded" && prog([{ result: "pass", concludedAt: day0 }, { result: "pass", concludedAt: plus(31) }]).stage === "closed");
  check("one pass does not close a two-visit contract", prog([{ result: "pass", concludedAt: day0 }]).passes === 1 && /1 of 2/.test(prog([{ result: "pass", concludedAt: day0 }]).words));
  const failedAfter = prog([{ result: "pass", concludedAt: day0 }, { result: "fail", concludedAt: plus(31) }]);
  check("a failed visit is counted, keeps the pass, and blocks closure", failedAfter.stage === "passes_recorded" && failedAfter.passes === 1 && failedAfter.failedVisits === 1 && failedAfter.blockedByFailedVisit && /cannot close/.test(failedAfter.words));
  check("a later pass after a failed visit closes it", prog([{ result: "pass", concludedAt: day0 }, { result: "fail", concludedAt: plus(31) }, { result: "pass", concludedAt: plus(35) }]).stage === "closed");
  check("an unfinished visit is neither a pass nor a failure", prog([{ result: "open" }]).stage === "open" && prog([{ result: "open" }]).failedVisits === 0);
  check("the next eligible date is given while a visit would be too early", prog([{ result: "pass", concludedAt: day0 }], plus(10)).nextEligibleFrom === plus(30) && prog([{ result: "pass", concludedAt: day0 }], plus(31)).nextEligibleFrom === null);

  // ---- Repeat visits: a contract through its visits ----
  console.log("\nRepeat visits: a contract through its visits (simulated PayPal, stubbed readers)");
  const allPresent = ["present", "present", "present"] as const, onlyCrops = ["present", "absent", "absent"] as const, peopleAndCrates = ["unclear", "present", "present"] as const;
  const both = (a: Answer) => ({ A: a, B: a });
  const upload = (id: string, key: string, milestone: number, seed: number, capture?: unknown) => con.attachEvidence(id, key, { milestone, photo: { bytes: jpeg(seed), mimeType: "image/jpeg", capture } });
  /** Move every recorded time of a contract's visits back by this many days, as if they had happened earlier. */
  async function ageVisits(id: string, days: number) {
    const f = path.join(contractDir, `${id}.json`);
    const stored = JSON.parse(await fs.readFile(f, "utf8"));
    const back = (t: string | null) => (t ? new Date(Date.parse(t) - days * 86_400_000).toISOString() : t);
    for (const v of stored.visits) {
      v.startedAt = back(v.startedAt);
      v.concludedAt = back(v.concludedAt);
      for (const p of v.photos) p.at = back(p.at);
    }
    await fs.writeFile(f, JSON.stringify(stored));
  }
  const holdsBefore = count("order");
  const rv = await con.createContract({ ...order, modifier: farm, totalCents: 2000, payeeEmail: "builder@example.com" });
  check("a new contract has four tranches and four holds: Built, two visits, Accepted", rv.requiredPasses === 2 && rv.minDaysBetween === 30 && rv.milestones.length === 4 && count("order") - holdsBefore === 4 && rv.milestones.map((m) => `${m.n}:${m.id}:${m.cents}`).join(" ") === "1:built:500 2:working:500 3:working:500 4:accepted:500", rv.milestones.map((m) => m.title).join(" | "));
  check("the holds add up to the contract amount", rv.milestones.reduce((sum, m) => sum + (m.paypal.heldCents ?? 0), 0) === 2000);
  check("terms outside their bounds stop the contract before any hold", (await throws(() => make(2000, farm, { requiredPasses: 9 }), 400)) && (await throws(() => make(2000, farm, { requiredPasses: 2, minDaysBetween: 1 }), 400)) && count("order") - holdsBefore === 4);
  const rvBuilt = await siteCheck(farm, "built", 40);
  await con.attachEvidence(rv.id, rv.ownerKey, { milestone: 1, taskId: rvBuilt.id, taskKey: rvBuilt.key });
  await con.approveMilestone(rv.id, rv.ownerKey, 1);
  nextVerdict = "built";
  check("visit 2's tranche cannot be proved before visit 1's", await throws(() => upload(rv.id, rv.ownerKey, 3, 41), 409));

  // Visit 1: two photos. The first shows one item of three.
  override = both({ verdict: "partly_built", items: [...onlyCrops] });
  c = await upload(rv.id, rv.ownerKey, 2, 41, { capturedAt: new Date().toISOString() });
  let v1 = c.visits![0];
  check("a photo showing one item of three is accepted, and the tranche stays unproved", ms(c, 2).state === "pending" && v1.result === "open" && v1.photos.length === 1 && v1.photos[0].outcome === "accepted");
  check("the visit asks for another photo showing the two items still missing", v1.coverage.request === `Take another photo showing: ${v1.coverage.missing.join("; ")}.` && v1.coverage.missing.length === 2 && /people tending/.test(v1.coverage.request ?? ""), v1.coverage.request ?? "");
  check("a partly shown visit cannot be approved", await throws(() => con.approveMilestone(rv.id, rv.ownerKey, 2), 409));
  override = both({ verdict: "partly_built", items: [...peopleAndCrates] });
  c = await upload(rv.id, rv.ownerKey, 2, 42);
  v1 = c.visits![0];
  check("a second photo showing the rest completes the visit and proves its tranche", ms(c, 2).state === "proved" && v1.result === "pass" && v1.coverage.complete && v1.coverage.request === null && v1.photos.length === 2 && c.visits!.length === 1 && ms(c, 2).evidence?.visit === 1);
  let view2 = con.contractView(c);
  check("one passing visit does not close the contract", view2.progress.stage === "passes_recorded" && view2.progress.passes === 1 && view2.progress.required === 2 && ms(c, 3).state === "pending", view2.progress.words);
  c = await con.approveMilestone(rv.id, rv.ownerKey, 2);
  check("approving releases that visit's tranche only", ms(c, 2).state === "paid" && ms(c, 2).paypal.capturedCents === 500 && ms(c, 3).state === "pending" && !ms(c, 3).paypal.captureId && con.contractView(c).visits[0].releasedCents === 500);

  // Too early for visit 2.
  override = {};
  let callsBefore = readerCalls;
  check("a second visit the same day is refused, and no reader is asked", (await throws(() => upload(rv.id, rv.ownerKey, 3, 43), 409)) && readerCalls === callsBefore);
  view2 = con.contractView(await con.getContract(rv.id, rv.ownerKey));
  check("the contract says when the next visit may be recorded", !!view2.progress.nextEligibleFrom && Math.abs(Date.parse(view2.progress.nextEligibleFrom!) - Date.parse(view2.visits[0].concludedAt!) - 30 * 86_400_000) < 1000, view2.progress.nextEligibleFrom ?? "");
  await ageVisits(rv.id, 29);
  check("29 days after the first pass is still too early", (await throws(() => upload(rv.id, rv.ownerKey, 3, 43), 409)) && readerCalls === callsBefore);
  await ageVisits(rv.id, 2);

  // A failed visit, 31 days after the first pass.
  nextVerdict = "not_visible";
  const paidBefore = con.contractView(await con.getContract(rv.id, rv.ownerKey)).paidCents, capsRv = count("capture");
  check("31 days on, a photo both readers say does not show it is refused", await throws(() => upload(rv.id, rv.ownerKey, 3, 43), 409));
  c = await con.getContract(rv.id, rv.ownerKey);
  view2 = con.contractView(c);
  check("the failed visit is recorded and blocks closure", c.visits!.length === 2 && c.visits![1].result === "fail" && view2.progress.failedVisits === 1 && view2.progress.blockedByFailedVisit && view2.progress.stage === "passes_recorded");
  check("it takes back nothing already paid", view2.paidCents === paidBefore && ms(c, 2).state === "paid" && ms(c, 1).state === "paid" && count("capture") === capsRv && ms(c, 3).state === "pending");

  // Photos that do not count.
  nextVerdict = "built";
  override = { B: { verdict: "not_visible", items: ["absent", "absent", "absent"] } };
  check("when the readers disagree the photo needs review by a person and proves nothing", (await throws(() => upload(rv.id, rv.ownerKey, 3, 44), 409)) && ms(await con.getContract(rv.id, rv.ownerKey), 3).state === "pending");
  c = await con.getContract(rv.id, rv.ownerKey);
  let lastPhoto = c.visits![c.visits!.length - 1].photos.slice(-1)[0];
  check("both readings are kept on the visit, with what triggered the review", lastPhoto.outcome === "needs_review" && lastPhoto.dual!.readers[0].verdict === "built" && lastPhoto.dual!.readers[1].verdict === "not_visible" && lastPhoto.triggers.some((t) => /disagree/.test(t)), lastPhoto.triggers[0]);
  override = { A: { fail: "HTTP 503" } };
  check("when one reader fails the photo needs review; it is never a pass", (await throws(() => upload(rv.id, rv.ownerKey, 3, 45), 409)) && ms(await con.getContract(rv.id, rv.ownerKey), 3).state === "pending");
  override = { B: { screen: "yes" } };
  check("a reader that says it is a photo of a screen sends it to a person", (await throws(() => upload(rv.id, rv.ownerKey, 3, 46), 409)) && (await con.getContract(rv.id, rv.ownerKey)).visits!.slice(-1)[0].photos.slice(-1)[0].integrity.find((i) => i.id === "recapture")!.result === "flag");
  override = {};
  callsBefore = readerCalls;
  check("the photo from visit 1 cannot be used again for a later visit, and no reader is asked", (await throws(() => upload(rv.id, rv.ownerKey, 3, 41), 409)) && readerCalls === callsBefore);
  c = await con.getContract(rv.id, rv.ownerKey);
  lastPhoto = c.visits![c.visits!.length - 1].photos.slice(-1)[0];
  check("it is recorded as rejected: an exact duplicate", lastPhoto.outcome === "rejected" && lastPhoto.dual === null && lastPhoto.integrity.find((i) => i.id === "exact_duplicate")!.result === "flag", lastPhoto.triggers[0]);
  const resizedCopy = new Uint8Array(await sharp(jpeg(42)).resize(480).jpeg({ quality: 60 }).toBuffer());
  check("a resized, re-encoded copy of a visit 1 photo is rejected as a near duplicate", (await throws(() => con.attachEvidence(rv.id, rv.ownerKey, { milestone: 3, photo: { bytes: resizedCopy, mimeType: "image/jpeg" } }), 409)) && readerCalls === callsBefore && (await con.getContract(rv.id, rv.ownerKey)).visits!.slice(-1)[0].photos.slice(-1)[0].integrity.find((i) => i.id === "near_duplicate")!.result === "flag");
  const otherBuilt = await siteCheck(farm, "built", 47);
  const rv2 = await con.createContract({ ...order, modifier: farm, totalCents: 1000, payeeEmail: "someone-else@example.com" });
  await con.attachEvidence(rv2.id, rv2.ownerKey, { milestone: 1, taskId: otherBuilt.id, taskKey: otherBuilt.key });
  check("a photo used on one contract cannot be used on another, by another payee", (await throws(() => upload(rv2.id, rv2.ownerKey, 2, 42), 409)) && readerCalls === callsBefore && ms(await con.getContract(rv2.id, rv2.ownerKey), 2).state === "pending");

  // The second passing visit closes it.
  c = await upload(rv.id, rv.ownerKey, 3, 48);
  view2 = con.contractView(c);
  check("a second passing visit, far enough from the first, proves the last visit tranche and closes the contract", ms(c, 3).state === "proved" && view2.progress.stage === "closed" && view2.progress.passes === 2 && !view2.progress.blockedByFailedVisit && view2.progress.nextEligibleFrom === null, view2.progress.words);
  check("closing is not paying: the tranche still needs approval", ms(c, 3).state === "proved" && count("capture") === capsRv);
  c = await con.approveMilestone(rv.id, rv.ownerKey, 3);
  check("no further visit can be recorded once every visit tranche is proved", await throws(() => upload(rv.id, rv.ownerKey, 3, 49), 409));
  view2 = con.contractView(await con.getContract(rv.id, rv.ownerKey));
  const passVisits = view2.visits.filter((v) => v.result === "pass");
  check("the timeline lists every visit with its date, result and amount released", view2.visits.length >= 3 && view2.visits.every((v) => !!v.startedAt && ["pass", "fail", "open"].includes(v.result) && typeof v.releasedCents === "number") && passVisits.length === 2 && passVisits.every((v) => v.releasedCents === 500 && v.payoutConfirmed) && view2.visits.filter((v) => v.result !== "pass").every((v) => v.releasedCents === 0));
  check("each photo in the timeline carries both readers' verdicts and its integrity checks", passVisits.every((v) => v.photos.filter((p) => p.outcome === "accepted").length > 0 && v.photos.filter((p) => p.outcome === "accepted").every((p) => p.dual!.readers.length === 2 && p.dual!.readers.every((r) => r.ok && r.items.length === 3))) && view2.visits.every((v) => v.photos.every((p) => p.outcomeWords.length > 3 && p.integrity.length >= 2 && p.integrity.every((i) => ["pass", "flag", "not_available"].includes(i.result) && i.reason.length > 5))));
  check("photos that did not count stay on the record of the visit they were sent for", view2.visits.some((v) => v.photos.some((p) => p.outcome === "needs_review")) && view2.visits.some((v) => v.photos.some((p) => p.outcome === "rejected" && p.dual === null)));
  check("the browser gets no photo hash from the timeline", !JSON.stringify(view2).includes("sha256") && !JSON.stringify(view2).includes("dhash") && !JSON.stringify(view2).includes("photoSha256"));
  check("the passing visits were at least 30 days apart", Date.parse(passVisits[1].concludedAt!) - Date.parse(passVisits[0].concludedAt!) >= 30 * 86_400_000);
  const vote2 = await consult.createConsult({ ...order, modifiers: [farm] });
  for (const v of ["p", "q", "r", "s", "t"]) await consult.vote(vote2.id, { voterId: v, changeId: farm.id, stance: "support" });
  await con.attachEvidence(rv.id, rv.ownerKey, { milestone: 4, consultId: vote2.id });
  c = await con.approveMilestone(rv.id, rv.ownerKey, 4);
  check("all four tranches released add up to the contract amount exactly", c.milestones.every((m) => m.state === "paid") && c.milestones.reduce((sum, m) => sum + (m.paypal.capturedCents ?? 0), 0) === 2000 && con.contractView(c).paidCents === 2000);
  check("each tranche has its own request ids", [1, 2, 3, 4].every((n) => sim.writes.filter((w) => w.op === "capture" && w.requestId === `oc-cap-${rv.id}-${n}`).length === 1));

  const routeUp = new FormData();
  routeUp.set("key", rv2.ownerKey);
  routeUp.set("milestone", "2");
  routeUp.set("capture", JSON.stringify({ capturedAt: new Date().toISOString(), gps: { lng: 103.74215, lat: 1.33315, accuracyM: 9 } }));
  routeUp.set("image", new Blob([new Uint8Array(jpeg(50))], { type: "image/jpeg" }), "site.jpg");
  const upRes = await route.POST(new Request(`http://localhost/api/next/pay/contracts/${rv2.id}`, { method: "POST", body: routeUp }), { params: { id: rv2.id } });
  const upBody = await upRes.json();
  const upChecks = upBody.contract?.visits?.[upBody.contract.visits.length - 1]?.photos?.slice(-1)[0]?.integrity ?? [];
  check("the upload route passes capture time and position to the checks", upRes.status === 200 && upChecks.find((i: any) => i.id === "capture_time")?.result === "pass" && upChecks.find((i: any) => i.id === "location")?.result === "pass" && upBody.contract.progress.passes === 1, `HTTP ${upRes.status} ${upChecks.map((i: any) => `${i.id}:${i.result}`).join(" ")}`);
  const far = await con.createContract({ ...order, modifier: farm, totalCents: 1000, payeeEmail: "builder@example.com" });
  const farBuilt = await siteCheck(farm, "built", 51);
  await con.attachEvidence(far.id, far.ownerKey, { milestone: 1, taskId: farBuilt.id, taskKey: farBuilt.key });
  check("a photo whose position is far from the change needs review by a person; it is not failed", (await throws(() => upload(far.id, far.ownerKey, 2, 52, { gps: { lng: 103.9, lat: 1.4, accuracyM: 10 } }), 409)) && (await con.getContract(far.id, far.ownerKey)).visits![0].result === "open" && (await con.getContract(far.id, far.ownerKey)).visits![0].photos[0].outcome === "needs_review");
  const listRoute = await import("../app/api/next/pay/contracts/route");
  const made = await (await listRoute.POST(new Request("http://localhost/api/next/pay/contracts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "create", ...order, modifier: farm, totalCents: 1200, payeeEmail: "builder@example.com", requiredPasses: 3, minDaysBetween: 14 }) }))).json();
  check("the create route takes the visit terms and returns the split", made.contract?.requiredPasses === 3 && made.contract?.minDaysBetween === 14 && made.contract?.milestones.map((m: any) => m.cents).join("/") === "300/200/200/200/300" && made.contract?.progress.stage === "open", made.contract?.milestones.map((m: any) => m.cents).join("/"));

  // ---- A contract stored before repeat visits ----
  console.log("\nA contract stored before repeat visits existed");
  const oldBuilt = await siteCheck(farm, "built", 60);
  const old = await make(2000);
  const oldFile = path.join(contractDir, `${old.id}.json`);
  const oldStored = JSON.parse(await fs.readFile(oldFile, "utf8"));
  for (const k of ["requiredPasses", "minDaysBetween", "visits", "site"]) delete oldStored[k];
  for (const m of oldStored.milestones) delete m.pass;
  await fs.writeFile(oldFile, JSON.stringify(oldStored));
  c = await con.getContract(old.id, old.ownerKey);
  let oldView = con.contractView(c);
  check("it loads, with three tranches and one required visit", c.requiredPasses === undefined && c.visits === undefined && oldView.requiredPasses === 1 && oldView.minDaysBetween === 0 && oldView.milestones.length === 3 && oldView.visits.length === 0 && oldView.progress.stage === "open" && oldView.milestones.map((m) => m.cents).join("/") === "500/1000/500");
  await con.attachEvidence(old.id, old.ownerKey, { milestone: 1, taskId: oldBuilt.id, taskKey: oldBuilt.key });
  nextVerdict = "built";
  override = {};
  c = await upload(old.id, old.ownerKey, 2, 61);
  oldView = con.contractView(c);
  check("one passing visit proves Working and closes it, as before", ms(c, 2).state === "proved" && oldView.progress.stage === "closed" && oldView.progress.passes === 1 && oldView.progress.required === 1);
  c = await con.approveMilestone(old.id, old.ownerKey, 2);
  check("and its whole Working tranche is released on approval", ms(c, 2).state === "paid" && ms(c, 2).paypal.capturedCents === 1000 && await throws(() => con.approveMilestone(old.id, old.ownerKey, 4), 400));
  const legacy = JSON.parse(await fs.readFile(oldFile, "utf8"));
  delete legacy.visits;
  delete legacy.milestones[1].evidence.visit;
  await fs.writeFile(oldFile, JSON.stringify(legacy));
  oldView = con.contractView(await con.getContract(old.id, old.ownerKey));
  check("a Working tranche proved before visits were recorded still counts as its one pass", oldView.visits.length === 0 && oldView.progress.stage === "closed" && oldView.progress.passes === 1);

  pp.setPayApi(null);
  con.setInUseReader(null);
  await fs.rm(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
