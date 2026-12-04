// Checks the guided run's step rules (lib/next/walkthrough.ts).
import { hrefOf, moveStep, parseWalkState, readSaved, WALK_STEPS } from "../lib/next/walkthrough";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) pass++;
  else {
    fail++;
    console.log(`FAIL ${name} ${detail}`);
  }
};
const store = (o: Record<string, string>) => ({ length: Object.keys(o).length, key: (i: number) => Object.keys(o)[i] ?? null, getItem: (k: string) => o[k] ?? null });

check("steps have unique ids", new Set(WALK_STEPS.map((s) => s.id)).size === WALK_STEPS.length);
check("every step has a chapter, a title, an action and words to say", WALK_STEPS.every((s) => s.chapter && s.title && s.place && s.doing.length >= 1 && s.say.length > 20));
check("the run never returns to a country it has left", WALK_STEPS.map((s) => s.place.split(", ").pop()).filter((c, i, a) => c !== a[i - 1]).every((c, i, a) => a.indexOf(c) === i));
check("moving is held at the ends", moveStep(0, -1) === 0 && moveStep(WALK_STEPS.length - 1, 1) === WALK_STEPS.length - 1 && moveStep(0, 1) === 1);
check("state parses", parseWalkState('{"on":true,"index":2}').index === 2 && parseWalkState('{"on":true,"index":2}').on);
for (const bad of [null, "", "x", '{"on":true,"index":99}', '{"on":true,"index":-1}', '{"on":"yes","index":1}', '{"on":true,"index":1.5}']) check(`bad state ${bad} is off`, !parseWalkState(bad).on);

const none = readSaved(store({}));
check("nothing saved", none.consultId === null && none.checkId === null);
const resident = { id: "r", chapter: "c", title: "t", place: "p", doing: ["d"], say: "s", href: (v: { consultId: string | null }) => (v.consultId ? `/consult/${v.consultId}` : null), fallback: "/sg" };
check("a step with nothing saved falls back", hrefOf(resident, none).missing && hrefOf(resident, none).href === "/sg");
const saved = readSaved(store({ "helios-consult:jurong_east": '{"id":"abc123def456","ownerKey":"k"}', "helios-pay-keys": '[{"id":"0123456789abcdef","key":"k"}]', other: "{" }));
check("saved vote and check are found", saved.consultId === "abc123def456" && saved.checkId === "0123456789abcdef");
check("a step opens the saved vote", hrefOf(resident, saved).href === "/consult/abc123def456" && !hrefOf(resident, saved).missing);
const evil = readSaved(store({ "helios-consult:x": '{"id":"../../api/x?y","ownerKey":"k"}', "helios-pay-keys": '[{"id":"//evil.example","key":"k"}]' }));
check("ids that are not ids never reach a link", evil.consultId === null && evil.checkId === null);
check("every link stays on this site", WALK_STEPS.every((s) => hrefOf(s, saved).href.startsWith("/") && !hrefOf(s, saved).href.startsWith("//")));
check("malformed storage does not throw", readSaved(store({ "helios-pay-keys": "nope" })).checkId === null);

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
