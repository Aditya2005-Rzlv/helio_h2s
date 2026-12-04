// Checks the Decisions API helpers (lib/next/decisions.ts) with the network replaced.
import { decide, decidePhoto, NOT_AN_EDIT, parseAnswers, photoDecisionFrom, photoDisagreement, photoQuestions, toolDecisionFrom, toolDisagreement, toolQuestion, type DecisionQuestion } from "../lib/next/decisions";
import { TOOL_DECLARATIONS } from "../lib/next/chat";

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) pass++;
  else {
    fail++;
    console.log(`FAIL ${name} ${detail}`);
  }
};
const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

async function main() {
  const q = toolQuestion(TOOL_DECLARATIONS);
  check("one option per tool plus not-an-edit", q.type === "choice" && Object.keys(q.criteria).length === TOOL_DECLARATIONS.length + 1 && NOT_AN_EDIT in q.criteria);
  check("option keys are valid for the API", q.type === "choice" && Object.keys(q.criteria).every((k) => /^[A-Za-z0-9_ -]{1,128}$/.test(k)));
  check("2 to 255 options", q.type === "choice" && Object.keys(q.criteria).length >= 2 && Object.keys(q.criteria).length <= 255);

  const qs: Record<string, DecisionQuestion> = { tool: q, yes: { type: "noul", instructions: "x?" } };
  const good = parseAnswers({ answers: { tool: { type: "choice", choice: "add_change", probabilities: { add_change: 0.97, undo: 0.01, invented: 0.5 }, confidence: 0.97 }, yes: { type: "noul", noul: 0.8, confidence: 0.8 } } }, qs);
  check("well-formed answers are kept", good.tool?.type === "choice" && good.tool.choice === "add_change" && good.yes?.type === "noul" && good.yes.noul === 0.8);
  check("probabilities for unknown options are dropped", good.tool?.type === "choice" && !("invented" in good.tool.probabilities));
  check("a choice that was not offered is dropped", !parseAnswers({ answers: { tool: { type: "choice", choice: "delete_everything", probabilities: {}, confidence: 0.9 } } }, qs).tool);
  check("a probability outside 0..1 is dropped", !parseAnswers({ answers: { yes: { type: "noul", noul: 1.4, confidence: 0.9 } } }, qs).yes);
  check("the wrong answer type is dropped", !parseAnswers({ answers: { yes: { type: "choice", choice: "a", confidence: 0.9 } } }, qs).yes);
  check("junk gives nothing", Object.keys(parseAnswers("nope", qs)).length === 0 && Object.keys(parseAnswers(null, qs)).length === 0);

  const ok = await decide("add a bus stop", { tool: q }, { key: "k", fetchImpl: reply({ answers: { tool: { type: "choice", choice: "add_change", probabilities: { add_change: 0.96 }, confidence: 0.96 } }, usage: { total_input_tokens: 120 } }) });
  const d = toolDecisionFrom(ok);
  check("tool decision read", ok.ok && d?.tool === "add_change" && d.probability === 0.96 && ok.inputTokens === 120);
  check("no key means not configured, no call", (await decide("x", { tool: q }, { key: "", fetchImpl: (() => { throw new Error("called"); }) as any })).ok === false);
  check("an HTTP error is reported", (await decide("x", { tool: q }, { key: "k", fetchImpl: reply({}, 429) })).ok === false);
  check("an empty answer is reported", (await decide("x", { tool: q }, { key: "k", fetchImpl: reply({ answers: {} }) })).ok === false);
  check("a network failure is reported, not thrown", (await decide("x", { tool: q }, { key: "k", fetchImpl: (async () => { throw new Error("down"); }) as any })).ok === false);

  check("agreement says nothing", toolDisagreement(d, "add_change") === null);
  check("a firm disagreement is stated", /read this as "remove change" \(95%\)/.test(toolDisagreement({ tool: "remove_change", probability: 0.95, ms: 1, model: "gemini-decision-1" }, "add_change") ?? ""));
  check("an unsure disagreement says nothing", toolDisagreement({ tool: "remove_change", probability: 0.6, ms: 1, model: "gemini-decision-1" }, "add_change") === null);
  check("firm 'not an edit' against a call is stated", /not an edit/.test(toolDisagreement({ tool: NOT_AN_EDIT, probability: 0.97, ms: 1, model: "gemini-decision-1" }, "add_change") ?? ""));
  check("no decision says nothing", toolDisagreement(null, "add_change") === null);

  const items = ["A row of young trees", "Tree guards"];
  const pq = photoQuestions(items);
  check("one yes/no question per item", Object.keys(pq).length === 2 && pq.item_0.type === "noul" && pq.item_0.instructions.includes("A row of young trees"));
  check("at most twelve questions", Object.keys(photoQuestions(Array.from({ length: 30 }, (_, i) => `item ${i}`))).length === 12);
  let sent: any = null;
  const photo = await decidePhoto(items, new Uint8Array([255, 216, 255, 1, 2]), "image/jpeg", { key: "k", fetchImpl: (async (_u: any, init: any) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ answers: { item_0: { type: "noul", noul: 0.93, confidence: 0.93 } } })); }) as any });
  check("the photo goes as base64 with its type", sent?.model === "gemini-decision-1" && sent.input[1].type === "image" && sent.input[1].mime_type === "image/jpeg" && sent.input[1].data === Buffer.from([255, 216, 255, 1, 2]).toString("base64"));
  check("probabilities line up with items; a missing answer is null", photo?.items[0].pYes === 0.93 && photo.items[1].pYes === null && photo.items[1].item === "Tree guards");
  check("a failed call gives no decision", photoDecisionFrom(items, { ok: false, error: "x" }) === null);
  check("no items, no call", (await decidePhoto([], new Uint8Array(), "image/jpeg", { key: "k", fetchImpl: (() => { throw new Error("called"); }) as any })) === null);
  const low = { model: "gemini-decision-1" as const, ms: 1, items: [{ item: "A row of young trees", pYes: 0.2 }] };
  check("readers pass but the model doubts: stated", /puts it at 20%/.test(photoDisagreement(low, true) ?? ""));
  check("readers did not pass: nothing to add", photoDisagreement(low, false) === null);
  check("the model agrees: nothing to add", photoDisagreement(photo, true) === null);

  console.log(`${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}
main();
