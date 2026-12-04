// verify-next-replay.ts — checks for record and replay of model calls (lib/replay.ts).
//
// Run: npx tsx scripts/verify-next-replay.ts
// No server, no browser and no model: global fetch is replaced by a stub that counts calls, and
// files go to a temporary directory that is removed at the end.

import { promises as fs } from "fs";
import os from "os";
import path from "path";

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

// Made-up credentials, long enough to be treated as secrets by the scan.
const TEST_KEY = "test-gemini-key-0123456789-abcdefghij";
const TEST_LLM_KEY = "test-hosted-llm-key-0123456789-klmnop";

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await filesUnder(p)));
    else out.push(p);
  }
  return out;
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "helios-replay-check-"));
  process.env.HELIOS_REPLAY_DIR = root;
  delete process.env.GOOGLE_CLOUD_PROJECT; // API-key transport, whatever the shell has set
  delete process.env.HELIOS_REPLAY;
  process.env.GEMINI_API_KEY = TEST_KEY;
  process.env.LLM_API_KEY = TEST_LLM_KEY;
  process.env.LLM_MODEL = "gemini-3.8-flash";
  process.env.LLM_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";

  const replay = await import("../lib/replay");
  const { geminiFetch, geminiConfigured } = await import("../lib/gemini");
  const { gemmaChat } = await import("../lib/compass/llm/gemma");
  const { parseGuardRecord, guardWithRecorded, guardWithoutModel } = await import("../lib/next/guard");

  // The stub: answers every upstream request, remembers what it was sent.
  let calls = 0;
  let lastHeaders: Record<string, string> = {};
  let answer = (n: number): Response => Response.json({ candidates: [{ content: { parts: [{ text: `live answer ${n}` }] } }] });
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    calls++;
    lastHeaders = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    return answer(calls);
  }) as typeof fetch;

  const body = (prompt: string) => ({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.1, thinkingConfig: { thinkingLevel: "low" } } });
  // `null` makes the call without naming a feature, as callers that are not covered by replay do.
  const ask = (prompt: string, feature: string | null = "check.text") => geminiFetch("gemini-3.8-flash", "generateContent", body(prompt), { key: TEST_KEY, ...(feature ? { replay: feature } : {}) });
  const textOf = async (res: Response) => (await res.json())?.candidates?.[0]?.content?.parts?.[0]?.text as string;

  try {
    console.log("\nKey");
    const k = (b: unknown, model = "gemini-3.8-flash") => replay.replayKey({ provider: "gemini", model, method: "generateContent", body: b });
    const a = { contents: [{ role: "user", parts: [{ text: "How tall is it?" }] }], generationConfig: { temperature: 0.1, responseMimeType: "application/json" } };
    const reordered = { generationConfig: { responseMimeType: "application/json", temperature: 0.1 }, contents: [{ parts: [{ text: "How tall is it?" }], role: "user" }] };
    check("the key is 64 hex characters", /^[0-9a-f]{64}$/.test(k(a)));
    check("the key is the same when JSON keys are in another order", k(a) === k(reordered));
    check("the key changes when the prompt changes by one character", k(a) !== k({ ...a, contents: [{ role: "user", parts: [{ text: "How tall is it" }] }] }));
    check("the key changes with the model", k(a) !== k(a, "gemini-3.5-flash"));
    check("the key changes with a generation setting", k(a) !== k({ ...a, generationConfig: { ...a.generationConfig, temperature: 0.2 } }));
    check("the key changes when the order of turns changes", k({ contents: [{ parts: [{ text: "a" }] }, { parts: [{ text: "b" }] }] }) !== k({ contents: [{ parts: [{ text: "b" }] }, { parts: [{ text: "a" }] }] }));
    check("top-level credentials and request ids are not part of the key", k(a) === k({ ...a, key: "anything", request_id: "r-1", timestamp: 1 }));
    check("the same names deeper in the body stay in the key", k(a) !== k({ ...a, tools: [{ timestamp: 1 }] }));
    check("canonical JSON sorts keys at every depth", replay.canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } }) === '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}');

    console.log("\nOff (HELIOS_REPLAY unset)");
    calls = 0;
    const off1 = await ask("What is planted here?");
    const off2 = await ask("What is planted here?");
    check("both calls go upstream", calls === 2, `calls=${calls}`);
    check("the live answers are returned as they are", (await textOf(off1)) === "live answer 1" && (await textOf(off2)) === "live answer 2");
    check("no marker on a live response", off1.headers.get(replay.REPLAY_HEADER) === null && replay.recordedFrom(off1) === undefined);
    check("nothing is written", (await filesUnder(root)).length === 0);
    process.env.HELIOS_REPLAY = "off";
    await ask("What is planted here?");
    check("off behaves the same as unset", calls === 3 && (await filesUnder(root)).length === 0);
    check("an unknown value is treated as off", ((process.env.HELIOS_REPLAY = "sometimes"), replay.replayMode()) === "off");
    check("Gemini is reported as configured from the key", geminiConfigured(TEST_KEY) && !geminiConfigured(""));

    console.log("\nRecord");
    process.env.HELIOS_REPLAY = "record";
    calls = 0;
    const rec = await ask("What is planted here?");
    check("the call goes upstream with the key in a header", calls === 1 && lastHeaders["x-goog-api-key"] === TEST_KEY);
    check("the live answer is returned, with no marker", (await textOf(rec)) === "live answer 1" && replay.recordedFrom(rec) === undefined);
    let files = await filesUnder(root);
    check("one file is written, under the feature's directory", files.length === 1 && path.basename(path.dirname(files[0])) === "check.text", files.map((f) => path.relative(root, f)).join(", "));
    const raw = files[0] ? await fs.readFile(files[0], "utf8") : "";
    const saved = replay.parseReplayRecord(raw);
    check("the file is a well-formed record named by its key", !!saved && path.basename(files[0]) === `${saved.key}.json` && saved.key === replay.replayKey({ provider: "gemini", model: "gemini-3.8-flash", method: "generateContent", body: body("What is planted here?") }));
    check("it carries feature, model, time, status, latency and a prompt summary", !!saved && saved.feature === "check.text" && saved.model === "gemini-3.8-flash" && !Number.isNaN(new Date(saved.recordedAt).getTime()) && saved.upstreamStatus === 200 && saved.latencyMs >= 0 && saved.requestSummary === "What is planted here?");
    check("the body is stored as text", saved?.encoding === "utf8" && JSON.parse(saved.body).candidates[0].content.parts[0].text === "live answer 1");
    check("the file holds no key, token or authorization header", !raw.includes(TEST_KEY) && !/x-goog-api-key|authorization|Bearer /i.test(raw) && replay.secretFindings(raw).length === 0);
    check("no temporary file is left behind", files.every((f) => f.endsWith(".json")));

    answer = () => Response.json({ error: { message: "overloaded" } }, { status: 400 });
    const failedCall = await ask("A request the model refuses");
    check("an unsuccessful response is returned but not recorded", failedCall.status === 400 && (await filesUnder(root)).length === 1);
    answer = () => Response.json({ candidates: [{ content: { parts: [{ text: `the key is ${TEST_KEY}` }] } }] });
    const leaky = await ask("A response that repeats a credential");
    check("a response containing a configured secret is returned but not recorded", leaky.ok && (await filesUnder(root)).length === 1);
    answer = (n) => Response.json({ candidates: [{ content: { parts: [{ text: `live answer ${n}` }] } }] });
    const longPrompt = `Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789 ${"x".repeat(400)}`;
    check("a prompt summary is at most 200 characters with credentials removed", replay.requestSummary(body(longPrompt)).length <= 200 && !replay.requestSummary(body(longPrompt)).includes("abcdefghijklmnopqrstuvwxyz0123456789"));
    check("a call that names no feature is not recorded", (await ask("No feature named", null)).ok && (await filesUnder(root)).length === 1);

    console.log("\nReplay");
    process.env.HELIOS_REPLAY = "replay";
    replay.clearReplayCache();
    calls = 0;
    const t0 = Date.now();
    const hit = await ask("What is planted here?");
    const elapsed = Date.now() - t0;
    check("the recorded response is served without calling upstream", calls === 0 && (await textOf(hit)) === "live answer 1");
    check("it carries the marker with the time it was recorded", hit.headers.get(replay.REPLAY_HEADER) === `recorded; at=${saved?.recordedAt}` && replay.recordedFrom(hit)?.at === saved?.recordedAt);
    check("it returns promptly (no added delay)", elapsed < 500, `${elapsed} ms`);
    const hitAgain = await ask("What is planted here?");
    check("a second identical request is served the same way", calls === 0 && replay.recordedFrom(hitAgain)?.at === saved?.recordedAt);
    const miss = await ask("What is planted here"); // one character shorter
    check("a different body is a miss and goes upstream", calls === 1 && (await textOf(miss)).startsWith("live answer"));
    check("the live answer on a miss has no marker", replay.recordedFrom(miss) === undefined && !replay.isReplayMiss(miss));
    check("a miss in replay mode saves nothing", (await filesUnder(root)).length === 1);
    await ask("What is planted here?", null);
    check("a call that names no feature is always live", calls === 2);
    await ask("What is planted here?", "check.other");
    check("another feature does not see this feature's file", calls === 3);

    console.log("\nReplay only");
    process.env.HELIOS_REPLAY = "replay-only";
    calls = 0;
    const only = await ask("What is planted here?");
    check("a recorded response is served", calls === 0 && replay.recordedFrom(only)?.at === saved?.recordedAt);
    const none = await ask("Never asked before");
    const noneBody = await none.json();
    check("a miss returns 503 REPLAY_MISS without calling upstream", calls === 0 && none.status === replay.REPLAY_MISS_STATUS && noneBody?.error?.status === replay.REPLAY_MISS_CODE && replay.isReplayMiss(none), `status=${none.status} calls=${calls}`);
    check("the miss says the model was not called and is not marked recorded", /not called/.test(noneBody?.error?.message ?? "") && replay.recordedFrom(none) === undefined);
    check("with no key, Gemini still counts as configured in this mode only", geminiConfigured("") && ((process.env.HELIOS_REPLAY = "replay"), !geminiConfigured("")));

    console.log("\nAudio and other binary bodies");
    const audio = new Uint8Array(4096);
    for (let i = 0; i < audio.length; i++) audio[i] = (i * 197 + 13) % 256; // every byte value, including 0x00 and 0xff
    const audioRequest = { feature: "check.audio", provider: "gemini", model: "tts-model", method: "generateContent", body: { contents: [{ parts: [{ text: "Say this." }] }] } };
    let audioCalls = 0;
    const liveAudio = async () => (audioCalls++, new Response(audio, { status: 200, headers: { "Content-Type": "audio/wav" } }));
    process.env.HELIOS_REPLAY = "record";
    const liveBytes = new Uint8Array(await (await replay.replayFetch(audioRequest, liveAudio)).arrayBuffer());
    const audioFile = (await filesUnder(path.join(root, "check.audio")))[0];
    const audioRecord = audioFile ? replay.parseReplayRecord(await fs.readFile(audioFile, "utf8")) : null;
    check("an audio body is stored as base64 with its content type", audioRecord?.encoding === "base64" && audioRecord.contentType === "audio/wav");
    process.env.HELIOS_REPLAY = "replay-only";
    replay.clearReplayCache();
    const replayed = await replay.replayFetch(audioRequest, liveAudio);
    const replayedBytes = new Uint8Array(await replayed.arrayBuffer());
    const same = (x: Uint8Array, y: Uint8Array) => x.length === y.length && x.every((v, i) => v === y[i]);
    check("the audio is replayed byte for byte", audioCalls === 1 && same(liveBytes, audio) && same(replayedBytes, audio), `${replayedBytes.length} bytes`);
    check("the replayed audio keeps its content type and carries the marker", replayed.headers.get("Content-Type") === "audio/wav" && !!replay.recordedFrom(replayed));

    console.log("\nChat-completions client");
    answer = (n) => Response.json({ choices: [{ finish_reason: "stop", message: { content: `chat answer ${n}` } }], usage: { completion_tokens: 3 } });
    const messages = [{ role: "system" as const, content: "Answer briefly." }, { role: "user" as const, content: "Who lives here?" }];
    delete process.env.HELIOS_REPLAY;
    calls = 0;
    const chatOff = await gemmaChat(messages, { replay: "check.chat" });
    check("off: the call goes upstream and is not marked", calls === 1 && chatOff.text === "chat answer 1" && chatOff.recorded === undefined && (await filesUnder(path.join(root, "check.chat"))).length === 0);
    process.env.HELIOS_REPLAY = "record";
    const chatRec = await gemmaChat(messages, { replay: "check.chat" });
    const chatFiles = await filesUnder(path.join(root, "check.chat"));
    const chatRaw = chatFiles[0] ? await fs.readFile(chatFiles[0], "utf8") : "";
    check("record: the bearer token is sent upstream but not written", calls === 2 && lastHeaders.authorization === `Bearer ${TEST_LLM_KEY}` && chatFiles.length === 1 && !chatRaw.includes(TEST_LLM_KEY) && !/Bearer /.test(chatRaw));
    check("record: the summary is the user turn", replay.parseReplayRecord(chatRaw)?.requestSummary === "Who lives here?" && chatRec.recorded === undefined);
    process.env.HELIOS_REPLAY = "replay";
    replay.clearReplayCache();
    const chatHit = await gemmaChat(messages, { replay: "check.chat" });
    check("replay: served without calling upstream, and marked", calls === 2 && chatHit.text === "chat answer 2" && !!chatHit.recorded?.at);
    const chatMiss = await gemmaChat([{ role: "user", content: "Who works here?" }], { replay: "check.chat" });
    check("replay: a different conversation goes upstream and is not marked", calls === 3 && chatMiss.recorded === undefined);
    await gemmaChat(messages);
    check("a call that names no feature is always live", calls === 4);

    console.log("\nThe recorded mark on a guard record");
    const mark = { at: "2026-11-20T08:30:00.000Z" };
    const plain = guardWithoutModel({ feature: "tour.script", reason: "empty" });
    check("a live response leaves the record unchanged", guardWithRecorded(plain, undefined) === plain && !("recorded" in plain));
    const marked = guardWithRecorded(plain, mark);
    check("a recorded response adds recorded.at", marked.recorded?.at === mark.at && marked.feature === plain.feature);
    check("the mark survives the wire", parseGuardRecord(JSON.parse(JSON.stringify(marked)))?.recorded?.at === mark.at);
    check("a malformed mark is dropped", parseGuardRecord({ ...plain, recorded: { at: "not a time" } })?.recorded === undefined && parseGuardRecord({ ...plain, recorded: true })?.recorded === undefined);

    console.log("\nSecret scan");
    check("finds a configured value by name, without returning it", replay.secretFindings(`x ${TEST_KEY} y`).some((s) => s === "value of GEMINI_API_KEY") && !replay.secretFindings(`x ${TEST_KEY} y`).join(" ").includes(TEST_KEY));
    check("finds a bearer token and a key= parameter", replay.secretFindings("Authorization: Bearer abcdefghijklmnop0123").includes("bearer token") && replay.secretFindings("https://example.test/v1?key=abcdefgh1234").includes("key= parameter"));
    check("ordinary model text and base64 audio are clean", replay.secretFindings(`The bearer of the key said 42. ${Buffer.from(audio).toString("base64")}`).length === 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
