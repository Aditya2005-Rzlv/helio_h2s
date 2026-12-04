// verify-next-pay.ts — checks for paid site checks (price, gates, decision rules, and the money path).
//
// Run: npx tsx scripts/verify-next-pay.ts
// No server, no browser, no PayPal and no Gemini: the money path runs against the simulated PayPal
// client, which enforces idempotent writes, one capture per hold and no capture after a void.

import { promises as fs } from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
async function throws(fn: () => Promise<unknown>, status?: number): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (e: any) {
    return status == null || e?.status === status;
  }
}

/** A distinct noisy JPEG (so difference hashes differ between seeds). */
async function photo(seed: number, w = 1280, h = 720, exif = false): Promise<Uint8Array> {
  const px = Buffer.alloc(w * h * 3);
  let s = seed * 2654435761;
  // Large blocks of colour, so the 9×8 hash is driven by the seed and survives JPEG.
  const bw = Math.ceil(w / 9), bh = Math.ceil(h / 8);
  const blocks: number[] = [];
  for (let i = 0; i < 72; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    blocks.push(s % 256);
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = blocks[Math.floor(y / bh) * 9 + Math.floor(x / bw)];
    const o = (y * w + x) * 3;
    px[o] = v;
    px[o + 1] = v;
    px[o + 2] = v;
  }
  let img = sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 });
  if (exif) img = img.withExif({ IFD0: { Make: "PhoneCo", Model: "Camera App" } });
  return new Uint8Array(await img.toBuffer());
}

async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "helios-pay-"));
  process.env.PAY_DATA_DIR = tmp;
  process.env.EVIDENCE_DATA_DIR = path.join(tmp, "evidence-record"); // the shared photo hash record, kept out of the real data folder
  delete process.env.GEMINI_API_KEY; // no model in this script: the rules must then send photos to a person

  const rules = await import("../lib/next/pay/rules");
  const pp = await import("../lib/next/pay/paypal");
  const svc = await import("../lib/next/pay/service");
  const { parseFlags } = await import("../lib/next/flags");

  console.log("\nSwitch");
  check("paid check is off by default", parseFlags(undefined).paidCheck === false && parseFlags("chat").paidCheck === false);
  check("paid check turns on by name", parseFlags("paidCheck").paidCheck === true);

  // ---- Price ----
  console.log("\nPrice (code)");
  const point = { type: "Point", coordinates: [103.742, 1.333] } as any;
  const line = { type: "LineString", coordinates: [[103.740, 1.332], [103.744, 1.334]] } as any;
  const q1 = rules.quoteCheck({ geometry: point, economics: { capexUsd: 80_000 } as any });
  const q2 = rules.quoteCheck({ geometry: line, economics: { capexUsd: 2_000_000 } as any });
  check("a single spot costs the base fee", q1.feeCents === 600 && q1.checkerCents === 400, JSON.stringify(q1));
  check("a costly route costs more, within the cap", q2.feeCents === 1000 && q2.feeCents <= rules.PRICE.capCents && q2.checkerCents === 600, JSON.stringify(q2));
  check("the checker is never paid more than the fee", [q1, q2].every((q) => q.checkerCents <= q.feeCents));
  check("quote lines add up to the fee", [q1, q2].every((q) => q.lines.reduce((s, l) => s + l.cents, 0) === q.feeCents));

  // ---- Geometry ----
  console.log("\nDistance");
  const d0 = rules.distanceToChangeM([103.742, 1.333], point);
  const dLine = rules.distanceToChangeM([103.742, 1.333], line);
  const dFar = rules.distanceToChangeM([103.85, 1.29], line);
  check("zero at the point itself", d0 < 0.5, `${d0}`);
  check("mid-line point is on the line", dLine < 2, `${dLine.toFixed(2)} m`);
  check("a point across town is kilometres away", dFar > 10_000, `${Math.round(dFar)} m`);
  check("one degree of latitude is about 111 km", Math.abs(rules.haversineM([0, 0], [0, 1]) - 111_195) < 200);

  // ---- Gates ----
  console.log("\nGates (code)");
  const good = { sessionAgeMs: 20_000, sessionUsed: false, gps: { lng: 103.742, lat: 1.333, accuracyM: 12 }, geometry: point, source: "camera" as const, hasExif: false, widthPx: 1280, heightPx: 720, nearestHashDistance: Infinity, exactDuplicate: false };
  const res = (o: Partial<typeof good>, id: string) => rules.runGates({ ...good, ...o } as any).find((g) => g.id === id)!.result;
  check("a clean in-app photo passes every gate", rules.runGates(good).every((g) => g.result === "pass"));
  check("no session → rejected", res({ sessionAgeMs: null }, "session") === "reject");
  check("late upload → rejected", res({ sessionAgeMs: 121_000 }, "session") === "reject");
  check("used session → rejected", res({ sessionUsed: true }, "session") === "reject");
  check("too far away → rejected", res({ gps: { lng: 103.85, lat: 1.29, accuracyM: 10 } }, "location") === "reject");
  check("no location → a person", res({ gps: null }, "location") === "person");
  check("vague location → a person", res({ gps: { lng: 103.742, lat: 1.333, accuracyM: 400 } }, "location") === "person");
  check("small photo → rejected", res({ widthPx: 640, heightPx: 480 }, "source") === "reject");
  check("picked file → a person", res({ source: "file" as any }, "source") === "person");
  check("camera-app metadata → a person", res({ hasExif: true }, "source") === "person");
  check("same photo again → rejected", res({ exactDuplicate: true }, "reuse") === "reject" && res({ nearestHashDistance: 3 }, "reuse") === "reject");
  check("near-copy → a person", res({ nearestHashDistance: 9 }, "reuse") === "person");
  check("hash distance counts differing bits", rules.hashDistance("0000000000000000", "000000000000000f") === 4 && rules.hashDistance("ffff000000000000", "ffff000000000000") === 0);

  // ---- Decision ----
  console.log("\nDecision (code)");
  const pass = rules.runGates(good);
  const doubt = rules.runGates({ ...good, gps: null });
  const bad = rules.runGates({ ...good, sessionAgeMs: null });
  check("all gates pass + built → recommend pay", rules.decide(pass, "built").recommendation === "pay");
  check("partly built → a person", rules.decide(pass, "partly_built").recommendation === "person");
  check("not visible → reject", rules.decide(pass, "not_visible").recommendation === "reject");
  check("cannot judge → reject", rules.decide(pass, "cannot_judge").recommendation === "reject");
  check("no model → a person, never pay", rules.decide(pass, null).recommendation === "person");
  check("a doubtful gate + built → a person", rules.decide(doubt, "built").recommendation === "person");
  check("a rejected gate beats a 'built' reading", rules.decide(bad, "built").recommendation === "reject");
  const ALL = ["unfunded", "open", "review", "payout", "paid", "voided"] as const;
  check("only a confirmed payout can become paid", ALL.every((s) => rules.canMove(s, "paid") === (s === "payout")));
  check("only an approved photo reaches payout", ALL.every((s) => rules.canMove(s, "payout") === (s === "review")));
  check("paid and voided are final, and a charged check cannot be voided", ALL.every((s) => !rules.canMove("paid", s) && !rules.canMove("voided", s)) && !rules.canMove("payout", "voided") && !rules.canMove("payout", "open"));
  check("payout statuses map correctly", rules.payoutOutcome("SUCCESS", "SUCCESS") === "paid" && rules.payoutOutcome("PENDING", "PENDING") === "waiting" && rules.payoutOutcome("UNCLAIMED", "SUCCESS") === "waiting" && rules.payoutOutcome("FAILED", "DENIED") === "failed" && rules.payoutOutcome(undefined, "DENIED") === "failed" && rules.payoutOutcome("RETURNED", "SUCCESS") === "failed");

  // ---- PayPal client selection ----
  console.log("\nPayPal client");
  check("live mode is refused", (() => { try { pp.payApi({ PAYPAL_ENV: "live", PAYPAL_CLIENT_ID: "x", PAYPAL_CLIENT_SECRET: "y", PAYPAL_DEMO_VAULT_TOKEN: "z" }); return false; } catch { return true; } })());
  check("any other mode is refused", (() => { try { pp.payApi({ PAYPAL_ENV: "production" }); return false; } catch { return true; } })());

  // ---- Money path on the simulated PayPal ----
  console.log("\nAutomatic release");
  const payRec = { recommendation: "pay" as const }, personRec = { recommendation: "person" as const };
  const lim = { capCents: rules.AUTO_RELEASE_CAP_CENTS };
  check("released when chosen, within the limit, every check passed and both readers say built", rules.mayAutoRelease(lim, 600, payRec, "built"));
  check("not released when the planner did not choose it", !rules.mayAutoRelease(null, 600, payRec, "built"));
  check("not released above the limit", !rules.mayAutoRelease(lim, rules.AUTO_RELEASE_CAP_CENTS + 1, payRec, "built"));
  check("not released when a person must look", !rules.mayAutoRelease(lim, 600, personRec, "built"));
  check("not released when the readers do not both say built", !rules.mayAutoRelease(lim, 600, payRec, "partly_built") && !rules.mayAutoRelease(lim, 600, payRec, null));
  check("a limit above the ceiling is refused", !rules.mayAutoRelease({ capCents: rules.AUTO_RELEASE_CAP_CENTS * 10 }, 600, payRec, "built"));

  console.log("\nMoney path (simulated PayPal)");
  const sim = new pp.SimulatedPayPal();
  pp.setPayApi(sim);
  const count = (op: string) => sim.writes.filter((w) => w.op === op).length;
  const mod = { id: "m1", label: "New bus stop at the library", kind: "bus_stop", geometry: point, effects: { busWaitDeltaMin: -3 }, economics: { capexUsd: 80_000, annualOpexUsd: 1600, lifetimeYears: 20 }, metadata: { builtYear: 2027 } };
  const here = { lng: 103.742, lat: 1.333, accuracyM: 10 };
  const submit = async (id: string, bytes: Uint8Array, o: { nonce?: string; source?: string; gps?: any; email?: string } = {}) => {
    const nonce = o.nonce ?? (await svc.startSession(id)).nonce;
    return svc.submitPhoto(id, { nonce, bytes, mimeType: "image/jpeg", source: o.source ?? "camera", gps: "gps" in o ? o.gps : here, payeeEmail: o.email ?? "checker@personal.example.com" });
  };

  const tAuto = await svc.createTask({ areaId: "jurong_east", areaName: "Jurong East", year: 2028, modifier: mod, autoRelease: true });
  check("ordering with automatic release records the limit", tAuto.autoRelease?.capCents === rules.AUTO_RELEASE_CAP_CENTS);

  // Half now, half on proof.
  const half = rules.advanceSplit(tAuto.quote)!;
  const tHalf = await svc.createTask({ areaId: "jurong_east", areaName: "Jurong East", year: 2028, modifier: mod, autoRelease: true, advanceEmail: "builder@personal.example.com" });
  check("the first half is paid at ordering and read back", tHalf.advance?.status === "paid" && tHalf.advance.payCents === half.payCents && count("payout") === 1 && count("capture") === 1);
  check("the hold covers the remainder only", tHalf.state === "open" && tHalf.paypal.heldCents === tHalf.quote.feeCents - half.feeCents && svc.finalPayCents(tHalf) === tHalf.quote.checkerCents - half.payCents);
  check("the two halves add up to the whole", half.feeCents + svc.heldFeeCents(tHalf) === tHalf.quote.feeCents && half.payCents + svc.finalPayCents(tHalf) === tHalf.quote.checkerCents);
  check("the planner view masks the first-half payee", /•/.test(svc.plannerView(tHalf).advance?.payeeEmail ?? ""));
  check("the checker view shows the first half and no email", svc.checkerView(tHalf).firstHalf?.status === "paid" && svc.checkerView(tHalf).payeeFixed && !JSON.stringify(svc.checkerView(tHalf)).includes("builder@"));
  check("a bad first-half email is refused", await throws(() => svc.createTask({ areaId: "a", areaName: "A", year: 2028, modifier: mod, advanceEmail: "nope" }), 400));
  sim.failNext = "payout";
  const tFail = await svc.createTask({ areaId: "jurong_east", areaName: "Jurong East", year: 2028, modifier: mod, advanceEmail: "builder@personal.example.com" });
  check("a failed first half is recorded and the check stays open", tFail.advance?.status === "failed" && tFail.state === "open" && !!tFail.advance.error);
  const tRetry = await svc.retryFunding(tFail.id, tFail.ownerKey);
  check("retrying pays the first half once, without a second capture", tRetry.advance?.status === "paid" && sim.writes.filter((w) => w.requestId === `hl-adv-cap-${tFail.id}`).length === 1);
  await svc.voidTask(tAuto.id, tAuto.ownerKey);
  sim.writes.length = 0;

  const t1 = await svc.createTask({ areaId: "jurong_east", areaName: "Jurong East", year: 2028, modifier: mod });
  check("ordering a check places the hold and opens it", t1.state === "open" && t1.paypal.heldCents === 600 && t1.paypal.authorizationStatus === "CREATED" && t1.mode === "simulated", JSON.stringify(t1.paypal));
  check("one order was written, nothing captured", count("order") === 1 && count("capture") === 0 && count("payout") === 0);
  check("a change with no location is refused", await throws(() => svc.createTask({ areaId: "a", areaName: "A", year: 2028, modifier: { ...mod, geometry: null } }), 400));

  // A photo with no session: rejected by code, nothing charged, stays open.
  const a1 = await svc.submitPhoto(t1.id, { nonce: "not-a-session", bytes: await photo(1), mimeType: "image/jpeg", source: "camera", gps: here, payeeEmail: "checker@personal.example.com" });
  check("a photo with no session is rejected and charges nothing", a1.state === "open" && a1.attempts[0].decision.recommendation === "reject" && count("capture") === 0);
  check("a rejected photo is not sent to the model", a1.attempts[0].reading === null && /no model was asked/.test(a1.attempts[0].modelNote ?? ""));

  check("a bad payee email is refused", await throws(() => submit(t1.id, new Uint8Array(0), { email: "not-an-email" }), 400));
  check("a file that is not an image is refused", await throws(() => submit(t1.id, new TextEncoder().encode("hello, this is not a photo at all")), undefined));

  // A proper in-app photo at the site. No model is configured, so the rules send it to a person.
  const a2 = await submit(t1.id, await photo(2));
  const last2 = a2.attempts[a2.attempts.length - 1];
  check("a clean photo passes every gate", last2.gates.every((g) => g.result === "pass"), JSON.stringify(last2.gates.map((g) => [g.id, g.result])));
  check("with no model, the rules ask for a person and the check waits", a2.state === "review" && last2.decision.recommendation === "person" && count("capture") === 0);
  check("no new photo is accepted while one is in review", await throws(() => svc.startSession(t1.id), 409));

  check("approve needs the owner key", await throws(() => svc.approve(t1.id, "wrong-key"), 403) && await throws(() => svc.approve(t1.id, undefined), 403));
  check("reject and void need the owner key", await throws(() => svc.rejectPhoto(t1.id, "nope"), 403) && await throws(() => svc.voidTask(t1.id, "nope"), 403));
  check("still nothing captured after refused attempts", count("capture") === 0 && count("payout") === 0);

  // Payout fails after the capture: the retry must not capture twice.
  sim.failNext = "payout";
  check("a failed payout surfaces as an error", await throws(() => svc.approve(t1.id, t1.ownerKey), 502));
  const mid = (await svc.load(t1.id))!;
  check("after a failed payout request the check is charged but not paid", mid.state === "payout" && !!mid.paypal.captureId && count("capture") === 1 && count("payout") === 0);
  check("a captured check can no longer be rejected or voided", await throws(() => svc.rejectPhoto(t1.id, t1.ownerKey), 409) && await throws(() => svc.voidTask(t1.id, t1.ownerKey), undefined));
  const paid = await svc.approve(t1.id, t1.ownerKey);
  check("approving again completes the payment", paid.state === "paid" && paid.paypal.captureStatus === "COMPLETED" && paid.paypal.capturedCents === 600 && !!paid.paypal.payoutBatchId);
  check("exactly one capture and one payout were written", count("capture") === 1 && count("payout") === 1, JSON.stringify(sim.writes));
  await svc.approve(t1.id, t1.ownerKey);
  check("approving a paid check does nothing more", count("capture") === 1 && count("payout") === 1);
  const asked = await svc.askPayPal(t1.id);
  check("ask-PayPal reads the hold, capture and payout back", (asked.authorization as any)?.status === "CAPTURED" && (asked.capture as any)?.status === "COMPLETED" && (asked.payout as any)?.status === "SUCCESS", JSON.stringify(asked));

  // PayPal settles payouts later: "paid" must wait for PayPal's confirmation.
  const t5 = await svc.createTask({ areaId: "jurong_east", areaName: "Jurong East", year: 2028, modifier: { ...mod, id: "m5" } });
  await submit(t5.id, await photo(20));
  sim.payoutOutcome = "PENDING";
  const p1 = await svc.approve(t5.id, t5.ownerKey);
  check("a pending payout is not shown as paid", p1.state === "payout" && p1.paypal.payoutItemStatus === "PENDING" && !p1.paypal.payoutError);
  check("the checker is told the payment is on its way, not that it arrived", svc.checkerView(p1).paid === null && svc.checkerView(p1).payout?.failed === false);
  const payoutsBefore = count("payout");
  await svc.approve(t5.id, t5.ownerKey);
  check("checking a pending payout does not send a second one", count("payout") === payoutsBefore);
  sim.settlePayout(p1.paypal.payoutBatchId!, "FAILED");
  const p2 = await svc.getTask(t5.id);
  check("a payout PayPal fails is reported, and the check is not paid", p2.state === "payout" && !!p2.paypal.payoutError && svc.checkerView(p2).payout?.failed === true, p2.paypal.payoutError);
  sim.payoutOutcome = "SUCCESS";
  const p3 = await svc.approve(t5.id, t5.ownerKey);
  check("sending again uses a new batch and completes", p3.state === "paid" && count("payout") === payoutsBefore + 1 && p3.paypal.payoutBatchId !== p1.paypal.payoutBatchId && count("capture") === 2, JSON.stringify(p3.paypal));
  const t6 = await svc.createTask({ areaId: "jurong_east", areaName: "Jurong East", year: 2028, modifier: { ...mod, id: "m6" } });
  await submit(t6.id, await photo(21));
  sim.payoutOutcome = "PENDING";
  const p4 = await svc.approve(t6.id, t6.ownerKey);
  sim.settlePayout(p4.paypal.payoutBatchId!, "SUCCESS");
  sim.payoutOutcome = "SUCCESS";
  check("a pending payout becomes paid once PayPal confirms it", (await svc.getTask(t6.id)).state === "paid");

  // Views.
  const cv = JSON.stringify(svc.checkerView(paid)), pv = JSON.stringify(svc.plannerView(paid));
  check("the checker view carries no key, email or PayPal id", !cv.includes(paid.ownerKey) && !cv.includes("checker@personal") && !cv.includes(paid.paypal.authorizationId!) && !cv.includes(paid.paypal.captureId!));
  check("the planner view carries no key and masks the payee", !pv.includes(paid.ownerKey) && !pv.includes("checker@personal.example.com") && pv.includes("c•••@personal.example.com"));
  check("listing needs the right key", (await svc.listOwned([{ id: t1.id, key: t1.ownerKey }])).length === 1 && (await svc.listOwned([{ id: t1.id, key: "x".repeat(36) }])).length === 0);

  // Reuse: the photo that was just paid for cannot be used on another check.
  const t2 = await svc.createTask({ areaId: "jurong_east", areaName: "Jurong East", year: 2028, modifier: { ...mod, id: "m2", label: "Cycle lane to the MRT", kind: "cycle_lane", geometry: line, economics: { ...mod.economics, capexUsd: 2_000_000 } } });
  check("a costlier route holds the higher fee", t2.state === "open" && t2.paypal.heldCents === 1000);
  const r1 = await submit(t2.id, await photo(2));
  check("a reused photo is rejected", r1.state === "open" && r1.attempts[0].gates.find((g) => g.id === "reuse")!.result === "reject");
  const r2 = await submit(t2.id, await photo(3), { gps: { lng: 103.85, lat: 1.29, accuracyM: 10 } });
  check("a photo from across town is rejected", r2.state === "open" && r2.attempts[1].gates.find((g) => g.id === "location")!.result === "reject");
  const s3 = await svc.startSession(t2.id);
  const r3 = await submit(t2.id, await photo(4), { nonce: s3.nonce, source: "file", gps: null });
  check("a picked file with no location goes to a person", r3.state === "review" && r3.attempts[2].decision.recommendation === "person");
  const p5 = await photo(5);
  check("no photo is accepted while one is in review, even with the old session", await throws(() => submit(t2.id, p5, { nonce: s3.nonce }), 409));
  const back = await svc.rejectPhoto(t2.id, t2.ownerKey);
  check("the planner's rejection reopens the check and charges nothing", back.state === "open" && count("capture") === 3);
  check("the attempt limit is enforced", await throws(() => svc.startSession(t2.id), 409));
  const v = await svc.voidTask(t2.id, t2.ownerKey);
  check("cancelling releases the hold, read back as VOIDED", v.state === "voided" && v.paypal.authorizationStatus === "VOIDED" && count("void") === 1);
  check("a released check cannot be paid or photographed", await throws(() => svc.approve(t2.id, t2.ownerKey), 409) && await throws(() => svc.startSession(t2.id), 409));

  // A photo carrying camera-app metadata goes to a person.
  const t3 = await svc.createTask({ areaId: "jurong_east", areaName: "Jurong East", year: 2028, modifier: { ...mod, id: "m3" } });
  const e1 = await submit(t3.id, await photo(6, 1280, 720, true));
  check("camera-app metadata is detected", e1.attempts[0].gates.find((g) => g.id === "source")!.result === "person", JSON.stringify(e1.attempts[0].gates.find((g) => g.id === "source")));
  await svc.voidTask(t3.id, t3.ownerKey);

  // Funding failure: the check stays closed, and a retry funds it once.
  sim.failNext = "order";
  const t4 = await svc.createTask({ areaId: "jurong_east", areaName: "Jurong East", year: 2028, modifier: { ...mod, id: "m4" } });
  check("a failed hold leaves the check unfunded with the reason", t4.state === "unfunded" && !!t4.fundingError);
  check("an unfunded check takes no photos", await throws(() => svc.startSession(t4.id), 409));
  const ordersBefore = count("order");
  const t4b = await svc.retryFunding(t4.id, t4.ownerKey);
  check("retrying places the hold once", t4b.state === "open" && count("order") === ordersBefore + 1);

  // Deadline.
  const raw = JSON.parse(await fs.readFile(path.join(tmp, `${t4.id}.json`), "utf8"));
  raw.deadline = new Date(Date.now() - 1000).toISOString();
  await fs.writeFile(path.join(tmp, `${t4.id}.json`), JSON.stringify(raw));
  const expired = await svc.getTask(t4.id);
  check("a check past its deadline releases its hold", expired.state === "voided" && expired.paypal.authorizationStatus === "VOIDED");

  check("bad ids never reach the disk", (await svc.load("../../etc/passwd")) === null && !svc.isTaskId("abc") && !svc.isTaskId("../x"));

  await fs.rm(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
