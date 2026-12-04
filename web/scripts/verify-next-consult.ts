// verify-next-consult.ts: checks for resident voting on a shared plan (rules, store, cookie, routes).
//
// Run: npx tsx scripts/verify-next-consult.ts
// No server and no browser: the store writes to a temporary folder and the route handlers are called directly.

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

const econ = { capexUsd: 1000, annualOpexUsd: 10, lifetimeYears: 20 };
const meta = { createdBy: "user", confidence: "calibrated proxy", builtYear: 2030 };
const trees = { id: "m-trees", label: "Trees on Elm Street", kind: "trees", geometry: { type: "LineString", coordinates: [[103.8, 1.3], [103.803, 1.3]] }, effects: { shadeDelta: 0.3 }, economics: econ, metadata: meta };
const farm = { id: "m-farm", label: "Carpark roof farm", kind: "rooftop_farm", geometry: { type: "Polygon", coordinates: [[[103.8, 1.3], [103.8005, 1.3], [103.8005, 1.3005], [103.8, 1.3005], [103.8, 1.3]]] }, effects: {}, economics: econ, metadata: meta };
const hub = { id: "m-hub", label: "<b>Charging</b>\u0007 hub‮", geometry: { type: "Point", coordinates: [103.81, 1.31] }, effects: { chargingCapacityKWDelta: 50 }, economics: econ, metadata: meta };
const plan = { areaId: "tampines", areaName: "Tampines\u0000 Central", year: 2030, modifiers: [trees, farm, hub] };

async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "helios-consult-"));
  process.env.CONSULT_DATA_DIR = tmp;
  delete process.env.CONSULT_SECRET;

  const rules = await import("../lib/next/consult/rules");
  const store = await import("../lib/next/consult/store");
  const http = await import("../lib/next/consult/http");

  console.log("Cleaning");
  check("control and direction characters are removed", rules.cleanComment("too\u0000 loud‮ at\n night\u0007") === "too loud at night");
  check("markup characters are removed", !/[<>`]/.test(rules.cleanComment("<script>alert(1)</script> `x`")));
  const long = rules.cleanComment("a".repeat(500));
  check("a comment is cut to 200 characters", long.length === rules.MAX_COMMENT && rules.MAX_COMMENT === 200, `${long.length}`);
  check("a comment that is not text becomes empty", rules.cleanComment({ a: 1 }) === "" && rules.cleanComment(undefined) === "");

  console.log("Snapshot");
  const snap = rules.snapshotPlan(plan.modifiers);
  check("each change keeps its id and gets a kind label", snap.length === 3 && snap[0].id === "m-trees" && snap[0].kindLabel === "Tree planting" && snap[1].kind === "rooftop_farm");
  check("the kind is derived when it is not saved", snap[2].kind === "ev_charging", snap[2].kind);
  check("the plain line says what it is and how big", /shade trees/.test(snap[0].line) && /About \d+ m long\./.test(snap[0].line) && /square metres/.test(snap[1].line), snap[0].line);
  check("the centre is inside the shape", Math.abs(snap[0].lon - 103.8015) < 1e-4 && Math.abs(snap[0].lat - 1.3) < 1e-6 && snap[2].lon === 103.81 && snap[2].lat === 1.31);
  check("labels are cleaned", snap[2].label === "bCharging/b hub", JSON.stringify(snap[2].label));
  check("a change without a valid location is left out", rules.snapshotChange({ ...trees, geometry: { type: "Point", coordinates: [999, 1] } }) === null && rules.snapshotChange({ ...trees, id: "../x y" }) === null);
  check("an empty plan is refused", await throws(() => rules.snapshotPlan([])) && await throws(() => rules.snapshotPlan("nope")));
  const many = Array.from({ length: 31 }, (_, i) => ({ ...trees, id: `m-${i}` }));
  check("more than 30 changes are refused", await throws(() => rules.snapshotPlan(many)) && rules.snapshotPlan(many.slice(0, 30)).length === 30);
  check("a repeated id is kept once", rules.snapshotPlan([trees, trees]).length === 1);

  console.log("Voting rules");
  const changes = snap;
  let votes = rules.applyVote([], changes, { voterId: "v1", changeId: "m-trees", stance: "support" }, { at: "2030-01-01T00:00:00.000Z" });
  votes = rules.applyVote(votes, changes, { voterId: "v1", changeId: "m-farm", stance: "oppose", comment: "The smell will be awful" }, { at: "2030-01-01T00:00:01.000Z" });
  votes = rules.applyVote(votes, changes, { voterId: "v2", changeId: "m-farm", stance: "oppose", comment: "noisy pumps at night and the smell" }, { at: "2030-01-01T00:00:02.000Z" });
  votes = rules.applyVote(votes, changes, { voterId: "v3", changeId: "m-farm", stance: "support", comment: "Fresh food, less noise than cars" }, { at: "2030-01-01T00:00:03.000Z" });
  check("one vote per voter per change", votes.length === 4 && votes.filter((v) => v.voterId === "v1").length === 2);
  const again = rules.applyVote(votes, changes, { voterId: "v1", changeId: "m-farm", stance: "support", comment: "" }, { at: "2030-01-01T00:00:04.000Z" });
  const v1farm = again.filter((v) => v.voterId === "v1" && v.changeId === "m-farm");
  check("a later vote replaces the earlier one", again.length === 4 && v1farm.length === 1 && v1farm[0].stance === "support" && v1farm[0].comment === "");
  check("the earlier list is not changed in place", votes.find((v) => v.voterId === "v1" && v.changeId === "m-farm")?.stance === "oppose");
  check("an unknown change is refused", await throws(() => rules.applyVote(votes, changes, { voterId: "v1", changeId: "m-nope", stance: "support" }), 404) && await throws(() => rules.applyVote(votes, changes, { voterId: "v1", changeId: { $ne: 1 }, stance: "support" }), 404));
  check("a stance other than support or oppose is refused", await throws(() => rules.applyVote(votes, changes, { voterId: "v1", changeId: "m-trees", stance: "maybe" }), 400));
  check("a vote with no voter id is refused", await throws(() => rules.applyVote(votes, changes, { voterId: "", changeId: "m-trees", stance: "support" })));
  check("a new voter beyond the cap is refused", await throws(() => rules.applyVote(votes, changes, { voterId: "v4", changeId: "m-trees", stance: "support" }, { maxVoters: 3 }), 429));
  check("a known voter can still vote at the cap", rules.applyVote(votes, changes, { voterId: "v2", changeId: "m-trees", stance: "oppose" }, { maxVoters: 3 }).length === 5);
  check("the voter cap is 2000", rules.MAX_VOTERS === 2000);

  console.log("Tallies");
  const t = rules.tally(changes, votes);
  const tf = t.changes.find((c) => c.changeId === "m-farm")!, tt = t.changes.find((c) => c.changeId === "m-trees")!, th = t.changes.find((c) => c.changeId === "m-hub")!;
  check("counts add up", tf.support === 1 && tf.oppose === 2 && tt.support === 1 && tt.oppose === 0 && th.support + th.oppose === 0 && t.changes.reduce((s, c) => s + c.support + c.oppose, 0) === votes.length);
  check("share is support over all votes on the change", Math.abs(tf.supportShare - 1 / 3) < 1e-9 && tt.supportShare === 1 && th.supportShare === 0);
  check("distinct voters are counted once", t.voters === 3);
  check("comments are newest first", tf.comments.length === 3 && tf.comments[0].text.startsWith("Fresh food") && tf.comments[2].text.startsWith("The smell"));
  const smell = tf.concerns.find((c) => c.id === "smell"), noise = tf.concerns.find((c) => c.id === "noise");
  check("concerns come from oppose comments only", smell?.count === 2 && noise?.count === 1 && tf.concerns[0].id === "smell", JSON.stringify(tf.concerns));
  let lots = votes;
  for (let i = 0; i < 30; i++) lots = rules.applyVote(lots, changes, { voterId: `x${i}`, changeId: "m-hub", stance: "oppose", comment: `comment ${i}` }, { at: new Date(Date.UTC(2030, 0, 2, 0, 0, i)).toISOString() });
  const lh = rules.tally(changes, lots).changes.find((c) => c.changeId === "m-hub")!;
  check("only the latest 20 comments are returned", lh.comments.length === 20 && lh.comments[0].text === "comment 29" && lh.oppose === 30);
  check("comments that match no keyword count as other", lh.concerns.length === 1 && lh.concerns[0].id === "other" && lh.concerns[0].count === 30);

  console.log("Concern buckets");
  const one = (s: string) => rules.concernsOf(s).join(",");
  check("noise", one("It will be so LOUD") === "noise" && one("too noisy") === "noise");
  check("smell", one("compost odour") === "smell");
  check("cost", one("who pays? too expensive") === "cost" && one("it costs too much") === "cost");
  check("safety", one("dangerous for children") === "safety");
  check("traffic", one("more traffic and no parking") === "traffic");
  check("shade and heat", one("we lose the shade") === "heat" && one("it gets hotter") === "heat");
  check("access", one("blocks wheelchair access") === "access");
  check("whole words only", one("I care about the hotel") === "other" && one("costume shop") === "other");
  check("one comment can raise two concerns", one("noise and traffic") === "noise,traffic");
  check("an empty comment raises none", rules.concernsOf("  ").length === 0 && rules.bucketConcerns(["", " "]).length === 0);
  const b = rules.bucketConcerns(["noise", "loud and smelly", "ugly", "the smell", "smells"]);
  check("buckets are sorted by count", b[0].id === "smell" && b[0].count === 3 && b[1].id === "noise" && b[1].count === 2 && b[2].id === "other" && b[2].label === "Other");

  console.log("Store");
  const t0 = Date.UTC(2030, 0, 1);
  const made = await store.createConsult(plan, { now: t0 });
  check("create returns an id and an owner key", store.isConsultId(made.id) && /^[a-f0-9]{36}$/.test(made.ownerKey));
  check("the file is written in the chosen folder", (await fs.readdir(tmp)).includes(`${made.id}.json`));
  const saved = (await store.load(made.id))!;
  check("the saved plan has cleaned text and the snapshot", saved.areaName === "Tampines Central" && saved.changes.length === 3 && saved.year === 2030);
  check("it ends 14 days after sharing", Date.parse(saved.expiresAt) - Date.parse(saved.createdAt) === 14 * 24 * 60 * 60 * 1000);
  check("a bad year is refused", await throws(() => store.createConsult({ ...plan, year: "soon" }, { now: t0 }), 400));
  check("more than 30 changes are refused by create", await throws(() => store.createConsult({ ...plan, modifiers: many }, { now: t0 }), 400));

  await store.vote(made.id, { voterId: "a", changeId: "m-farm", stance: "oppose", comment: "noise\u0000 at night " + "z".repeat(400) }, { now: t0 + 1000 });
  await store.vote(made.id, { voterId: "a", changeId: "m-trees", stance: "support" }, { now: t0 + 2000 });
  await store.vote(made.id, { voterId: "b", changeId: "m-farm", stance: "support" }, { now: t0 + 3000 });
  let st = await store.tallies(made.id, { now: t0 + 4000 });
  let sf = st.changes.find((c) => c.changeId === "m-farm")!;
  check("votes are saved and counted", st.voters === 2 && sf.support === 1 && sf.oppose === 1 && sf.supportShare === 0.5);
  check("a stored comment is cleaned and capped", sf.comments[0].text.length === 200 && sf.comments[0].text.startsWith("noise at night"));
  await store.vote(made.id, { voterId: "a", changeId: "m-farm", stance: "support", comment: "changed my mind" }, { now: t0 + 5000 });
  st = await store.tallies(made.id, { now: t0 + 6000 });
  sf = st.changes.find((c) => c.changeId === "m-farm")!;
  check("voting again replaces the vote in the store", st.voters === 2 && sf.support === 2 && sf.oppose === 0 && sf.comments.length === 1 && sf.comments[0].text === "changed my mind" && sf.concerns.length === 0);
  check("an unknown change is refused by the store", await throws(() => store.vote(made.id, { voterId: "a", changeId: "m-nope", stance: "support" }, { now: t0 + 7000 }), 404));
  check("an unknown vote id is refused", await throws(() => store.vote("0".repeat(24), { voterId: "a", changeId: "m-farm", stance: "support" }), 404) && await throws(() => store.tallies("../../etc/passwd"), 404));
  check("the store enforces the voter cap", await throws(() => store.vote(made.id, { voterId: "c", changeId: "m-farm", stance: "support" }, { now: t0 + 8000, maxVoters: 2 }), 429));

  await Promise.all(Array.from({ length: 25 }, (_, i) => store.vote(made.id, { voterId: `p${i}`, changeId: "m-hub", stance: i % 2 ? "support" : "oppose" }, { now: t0 + 9000 + i })));
  st = await store.tallies(made.id, { now: t0 + 10_000 });
  const sh = st.changes.find((c) => c.changeId === "m-hub")!;
  check("votes arriving together are all kept", sh.support === 12 && sh.oppose === 13 && st.voters === 27, `${sh.support}/${sh.oppose}/${st.voters}`);

  console.log("Public view");
  const pv = await store.view(made.id, "a", { now: t0 + 11_000 });
  const pvText = JSON.stringify(pv);
  check("the owner key is never in the public view", !pvText.includes(made.ownerKey) && !("ownerKey" in pv) && !pvText.includes("ownerKey"));
  check("voter ids are never in the public view", !pvText.includes("voterId") && !("votes" in pv));
  check("the view carries the asking phone's own votes", pv.mine["m-farm"]?.stance === "support" && pv.mine["m-trees"]?.stance === "support" && Object.keys((await store.view(made.id, null, { now: t0 + 11_000 })).mine).length === 0);

  console.log("Closing and expiry");
  check("only the owner key closes the vote", await throws(() => store.closeConsult(made.id, "wrong", { now: t0 + 12_000 }), 403) && await throws(() => store.closeConsult(made.id, undefined, { now: t0 + 12_000 }), 403));
  const closed = await store.closeConsult(made.id, made.ownerKey, { now: t0 + 12_000 });
  check("a closed vote takes no more votes but keeps its tallies", !!closed.closedAt && await throws(() => store.vote(made.id, { voterId: "a", changeId: "m-farm", stance: "oppose" }, { now: t0 + 13_000 }), 409) && (await store.view(made.id, null, { now: t0 + 13_000 })).closed === true);

  const second = await store.createConsult(plan, { now: t0 });
  const justBefore = t0 + rules.CONSULT_TTL_MS - 1, justAfter = t0 + rules.CONSULT_TTL_MS;
  check("a vote is accepted just before 14 days", (await store.vote(second.id, { voterId: "a", changeId: "m-farm", stance: "support" }, { now: justBefore })).votes.length === 1);
  check("votes are refused after 14 days", await throws(() => store.vote(second.id, { voterId: "b", changeId: "m-farm", stance: "support" }, { now: justAfter }), 410));
  check("the view and tallies are refused after 14 days", await throws(() => store.view(second.id, null, { now: justAfter }), 410) && await throws(() => store.tallies(second.id, { now: justAfter }), 410));
  check("isExpired treats a broken date as ended", rules.isExpired({ expiresAt: "not a date" }) && !rules.isExpired({ expiresAt: new Date(Date.now() + 1000).toISOString() }));
  await store.createConsult(plan, { now: justAfter });
  check("ended votes are removed when a new plan is shared", (await store.load(second.id)) === null && (await store.load(made.id)) === null);

  console.log("Voter cookie");
  const id = http.newVoterId();
  const cookie = http.signVoter(id);
  check("a signed cookie reads back as the same id", http.readVoter(cookie) === id && /^[a-f0-9]{32}$/.test(id));
  check("two ids differ", http.newVoterId() !== id);
  const otherId = http.newVoterId();
  check("a swapped id is rejected", http.readVoter(`${otherId}.${cookie.split(".")[1]}`) === null);
  const sig = cookie.split(".")[1];
  check("a changed signature is rejected", http.readVoter(`${id}.${sig.slice(0, -1)}${sig.endsWith("0") ? "1" : "0"}`) === null && http.readVoter(`${id}.${sig.slice(0, -2)}`) === null);
  check("a cookie with no signature is rejected", http.readVoter(id) === null && http.readVoter(`${id}.`) === null && http.readVoter("") === null && http.readVoter(null) === null);
  check("an id of the wrong shape is rejected", http.readVoter(http.signVoter("../../etc")) === null);
  check("a cookie signed with another secret is rejected", http.readVoter(http.signVoter(id, "secret-one"), "secret-two") === null && http.readVoter(http.signVoter(id, "secret-one"), "secret-one") === id);
  process.env.CONSULT_SECRET = "from-the-environment";
  check("CONSULT_SECRET is used when set", http.voterSecret() === "from-the-environment" && http.readVoter(cookie) === null && http.readVoter(http.signVoter(id)) === id);
  delete process.env.CONSULT_SECRET;
  check("without it the per-process secret is stable", http.readVoter(cookie) === id && http.voterSecret().length === 64);
  check("the cookie is found in a Cookie header", http.cookieFrom(`a=1; ${http.VOTER_COOKIE}=${cookie}; b=2`, http.VOTER_COOKIE) === cookie && http.cookieFrom("a=1", http.VOTER_COOKIE) === null && http.cookieFrom(null, http.VOTER_COOKIE) === null);

  console.log("Routes");
  const createRoute = await import("../app/api/next/consult/route");
  const idRoute = await import("../app/api/next/consult/[id]/route");
  const post = (url: string, body: unknown, headers: Record<string, string> = {}) => new Request(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const base = "http://localhost:3000/api/next/consult";

  const cr = await createRoute.POST(post(base, plan));
  const cj = await cr.json();
  check("POST create answers with only the id and the owner key", cr.status === 200 && store.isConsultId(cj.id) && typeof cj.ownerKey === "string" && Object.keys(cj).sort().join(",") === "id,ownerKey");
  check("POST create refuses a body that is not JSON", (await createRoute.POST(post(base, "not json"))).status === 400);
  check("POST create refuses an oversized body", (await createRoute.POST(post(base, { ...plan, pad: "x".repeat(http.MAX_CREATE_BODY_BYTES) }))).status === 413);

  const ctx = { params: { id: cj.id as string } };
  const gr = await idRoute.GET(new Request(`${base}/${cj.id}`), ctx);
  const gj = await gr.json();
  check("GET answers with changes and tallies and no owner key", gr.status === 200 && gj.consult.changes.length === 3 && gj.consult.tallies.voters === 0 && !JSON.stringify(gj).includes(cj.ownerKey) && !JSON.stringify(gj).includes("ownerKey"));
  check("GET sets no cookie", gr.headers.get("set-cookie") === null);
  check("GET of an unknown id is 404", (await idRoute.GET(new Request(`${base}/${"0".repeat(24)}`), { params: { id: "0".repeat(24) } })).status === 404);

  const v1 = await idRoute.POST(post(`${base}/${cj.id}`, { action: "vote", changeId: "m-farm", stance: "oppose", comment: "noise" }), ctx);
  const set = v1.headers.get("set-cookie") ?? "";
  const v1j = await v1.json();
  check("the first vote sets a signed httpOnly cookie", v1.status === 200 && set.startsWith(`${http.VOTER_COOKIE}=`) && /HttpOnly/i.test(set) && /SameSite=lax/i.test(set) && !/Secure/i.test(set), set);
  const cookiePair = set.split(";")[0];
  check("the cookie value verifies", http.readVoter(cookiePair.slice(http.VOTER_COOKIE.length + 1)) !== null);
  check("the vote answer shows the phone's own choice", v1j.consult.mine["m-farm"]?.stance === "oppose" && v1j.consult.tallies.voters === 1 && !JSON.stringify(v1j).includes(cj.ownerKey));
  check("an https request gets a Secure cookie", /Secure/i.test((await idRoute.POST(post(`${base}/${cj.id}`, { action: "vote", changeId: "m-hub", stance: "support" }, { "x-forwarded-proto": "https" }), ctx)).headers.get("set-cookie") ?? ""));

  const v2 = await idRoute.POST(post(`${base}/${cj.id}`, { action: "vote", changeId: "m-farm", stance: "support" }, { cookie: cookiePair }), ctx);
  const v2j = await v2.json();
  const f2 = v2j.consult.tallies.changes.find((c: any) => c.changeId === "m-farm");
  check("the same phone voting again replaces its vote and gets no new cookie", v2.status === 200 && v2.headers.get("set-cookie") === null && f2.support === 1 && f2.oppose === 0 && v2j.consult.tallies.voters === 2);
  const g2 = await (await idRoute.GET(new Request(`${base}/${cj.id}`, { headers: { cookie: cookiePair } }), ctx)).json();
  check("GET with the cookie shows the saved choice", g2.consult.mine["m-farm"]?.stance === "support");

  const forged = `${http.VOTER_COOKIE}=${http.newVoterId()}.${"0".repeat(64)}`;
  const v3 = await idRoute.POST(post(`${base}/${cj.id}`, { action: "vote", changeId: "m-farm", stance: "oppose" }, { cookie: forged }), ctx);
  const v3set = v3.headers.get("set-cookie") ?? "";
  check("a forged cookie is ignored and replaced", v3.status === 200 && v3set.startsWith(`${http.VOTER_COOKIE}=`) && !v3set.includes(forged.split("=")[1]));
  const g3 = await (await idRoute.GET(new Request(`${base}/${cj.id}`, { headers: { cookie: forged } }), ctx)).json();
  check("a forged cookie sees no votes of its own", Object.keys(g3.consult.mine).length === 0);

  check("a vote on an unknown change is 404", (await idRoute.POST(post(`${base}/${cj.id}`, { action: "vote", changeId: "m-nope", stance: "support" }, { cookie: cookiePair }), ctx)).status === 404);
  check("an unknown action is 400", (await idRoute.POST(post(`${base}/${cj.id}`, { action: "erase" }), ctx)).status === 400);
  check("a vote body over 20 KB is refused", http.MAX_VOTE_BODY_BYTES === 20_000 && (await idRoute.POST(post(`${base}/${cj.id}`, { action: "vote", changeId: "m-farm", stance: "support", comment: "x".repeat(21_000) }, { cookie: cookiePair }), ctx)).status === 413);
  check("close needs the owner key", (await idRoute.POST(post(`${base}/${cj.id}`, { action: "close", ownerKey: "nope" }), ctx)).status === 403 && (await idRoute.POST(post(`${base}/${cj.id}`, { action: "close", ownerKey: cj.ownerKey }), ctx)).status === 200);
  check("a closed vote answers 409", (await idRoute.POST(post(`${base}/${cj.id}`, { action: "vote", changeId: "m-farm", stance: "support" }, { cookie: cookiePair }), ctx)).status === 409);

  await fs.rm(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
