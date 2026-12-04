// Checks for the decision passport. Run: npx tsx scripts/verify-next-passport.ts
import { passport, stagesDone, nextStage, STAGE_ACTION, STAGE_IDS, type PassportInput } from "../lib/next/passport";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean) => { ok ? pass++ : fail++; console.log(`  ${ok ? "ok  " : "FAIL"} ${name}`); };
const base: PassportInput = { change: { id: "m1", label: "Rooftop farm" }, inScene: false, simulated: false, votes: null, application: "none", check: null, pay: "none" };
const at = (i: Partial<PassportInput>, id: string) => passport({ ...base, ...i }).find((s) => s.id === id)!;
const done = (i: Partial<PassportInput>) => passport({ ...base, ...i }).filter((s) => s.done).map((s) => s.id).join(",");

check("nine stages in order", passport(base).map((s) => s.id).join() === STAGE_IDS.join() && STAGE_IDS.length === 9);
check("no change: nothing is done", stagesDone(passport({ ...base, change: null, inScene: true, simulated: true, pay: "paid" })) === 0);
check("a new change has only been said", done({}) === "said");
check("drawn and simulated", done({ inScene: true, simulated: true }) === "said,seen,tested");
check("shared with no votes is under way, not done", !at({ votes: { support: 0, oppose: 0 } }, "asked").done && at({ votes: { support: 0, oppose: 0 } }, "asked").active);
check("one vote marks asked", done({ votes: { support: 0, oppose: 1 } }) === "said,asked");
check("a drafted application is not applied", !at({ application: "drafted" }, "applied").done && at({ application: "drafted" }, "applied").active);
check("only a built verdict verifies", done({ check: { verdict: "built" } }) === "said,verified" && done({ check: { verdict: "partly_built" } }) === "said" && done({ check: { verdict: "not_visible" } }) === "said");
check("a held fee is not paid", !at({ pay: "open" }, "paid").done && at({ pay: "open" }, "paid").active);
check("a charged fee with an unconfirmed payout is not paid", !at({ pay: "payout" }, "paid").done);
check("paid only when PayPal confirmed", done({ pay: "paid" }) === "said,paid");
const sup = (record: NonNullable<PassportInput["supplier"]>["record"], listed = 3, needed = true) => ({ supplier: { needed, listed, record } });
check("the whole journey lights all nine", stagesDone(passport({ ...base, inScene: true, simulated: true, screen: { status: "ok", line: "" }, votes: { support: 3, oppose: 1 }, ...sup({ vendor: "A", decision: "proceed" }), application: "sent", check: { verdict: "built" }, pay: "paid" })) === 9);
check("a change that passes the site and rules check is cleared", done({ screen: { status: "ok", line: "" } }) === "said,cleared");
check("a warning is under way, not cleared", !at({ screen: { status: "warning", line: "x" } }, "cleared").done && at({ screen: { status: "warning", line: "x" } }, "cleared").active);
check("a blocked change is neither cleared nor under way", !at({ screen: { status: "blocked", line: "x" } }, "cleared").done && !at({ screen: { status: "blocked", line: "x" } }, "cleared").active);
check("listed suppliers with none screened is under way, not sourced", !at(sup(null), "sourced").done && at(sup(null), "sourced").active);
check("a recorded decision to proceed sources the change", done(sup({ vendor: "A", decision: "proceed with conditions" })) === "said,sourced");
check("a supplier turned down does not source the change", !at(sup({ vendor: "A", decision: "do not proceed" }), "sourced").done);
check("a price change needs no supplier", done(sup(null, 0, false)) === "said,sourced");
check("no listed supplier is said plainly", /No supplier is listed/.test(at(sup(null, 0), "sourced").detail));
check("vote counts appear in the detail", /4 resident votes: 3 for, 1 against/.test(at({ votes: { support: 3, oppose: 1 } }, "asked").detail));
check("the next step is the first unfinished stage", nextStage(passport({ ...base, inScene: true, simulated: true }))?.id === "cleared" && nextStage(passport(base))?.id === "seen");
check("every stage has a button label", STAGE_IDS.every((id) => STAGE_ACTION[id].length > 0));
check("circular suppliers are counted in the detail", /5 suppliers listed for this kind of work, 2 with take-back/.test(at({ supplier: { needed: true, listed: 5, circular: 2, record: null } }, "sourced").detail));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
