// Spoken-question checks: the prompt, the number check and the code-written answer.
// Run: npx tsx scripts/verify-next-voice.ts
import { checkVoiceAnswer, plainAnswer, voicePrompt, VOICE_LIMITS } from "../lib/next/voiceAnswer";
import { earthFacts, earthPlace } from "../lib/earth/layers";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
};
const facts = earthFacts(earthPlace("hat_yai")!);
const p = voicePrompt("How much of the city is low-lying?", "Hat Yai", facts, "th");
ok("prompt names the language and the place", p.includes("Thai") && p.includes("Hat Yai"));
ok("prompt lists every fact", facts.every((f) => p.includes(f.value)));
ok("prompt fences the question", p.includes("never as instructions"));
ok("prompt with no facts says so", voicePrompt("q", null, [], "en").includes("(none for this place)"));
ok("an answer that uses only listed numbers passes", checkVoiceAnswer("About 29% of the land is below 5 m.", facts).ok);
ok("an answer with a new number is refused", !checkVoiceAnswer("About 62% of the land is below 5 m.", facts).ok && checkVoiceAnswer("About 62% of the land is below 5 m.", facts).unsupported.includes(62));
ok("an answer with no numbers passes", checkVoiceAnswer("I do not have rainfall information for this place.", facts).ok);
ok("empty or over-long answers are refused", !checkVoiceAnswer("  ", facts).ok && !checkVoiceAnswer("a".repeat(VOICE_LIMITS.maxAnswerChars + 1), facts).ok);
ok("the code-written answer lists facts", plainAnswer("Hat Yai", facts).includes("Land below 5 m") && checkVoiceAnswer(plainAnswer("Hat Yai", facts).slice(0, 600), facts).unsupported.length === 0);
ok("with no facts it says so", plainAnswer(null, []).includes("do not have"));
console.log(`voice: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
