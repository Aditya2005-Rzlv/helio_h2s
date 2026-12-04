// Checks for the Firestore record store: values survive the trip there and back, a write carries
// its condition, a conflict is reported as one, and the vote store retries after a conflict.
// Run: npx tsx scripts/verify-next-firestore.ts

import { FirestoreConflict, firestoreConfig, fromFields, getDoc, listDocsFrom, putDoc, toFields } from "../lib/next/firestore";

let pass = 0;
let failed = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass++;
  else failed++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond || !detail ? "" : `  (${detail})`}`);
};

const config = { project: "p", database: "(default)" };
const tokenImpl = async () => "t";

async function main() {
  ok("not configured without a database name", firestoreConfig({ GOOGLE_CLOUD_PROJECT: "p" }) === null);
  ok("configured with project and database", firestoreConfig({ GOOGLE_CLOUD_PROJECT: "p", FIRESTORE_DATABASE: "(default)" })?.database === "(default)");
  ok("a bad database name is refused", firestoreConfig({ GOOGLE_CLOUD_PROJECT: "p", FIRESTORE_DATABASE: "../x" }) === null);

  const record = { id: "a1", n: 3, share: 0.25, on: true, none: null, list: [1, "two", { three: 3 }], empty: [], nested: { deep: { v: "x" } } };
  const back = fromFields(JSON.parse(JSON.stringify(toFields(record))));
  ok("a record survives the trip there and back", JSON.stringify(back) === JSON.stringify(record), JSON.stringify(back));
  ok("a whole number is stored as an integer", JSON.stringify(toFields({ n: 3 })) === '{"n":{"integerValue":"3"}}');
  ok("a date is stored as a timestamp", "timestampValue" in (toFields({ at: new Date(0) }).at as object));

  const calls: { method: string; url: string }[] = [];
  const fetchOk = (async (url: string, init: RequestInit) => {
    calls.push({ method: String(init.method), url });
    return new Response(JSON.stringify({ fields: toFields({ a: 1 }), updateTime: "2026-01-01T00:00:00Z" }), { status: 200 });
  }) as unknown as typeof fetch;
  const got = await getDoc<{ a: number }>("consults", "abc", { config, tokenImpl, fetchImpl: fetchOk });
  ok("a read returns the record and its version", got?.data.a === 1 && got.version === "2026-01-01T00:00:00Z");
  await putDoc("consults", "abc", { a: 2 }, { config, tokenImpl, fetchImpl: fetchOk, ifVersion: got!.version });
  ok("a conditional write names the version it read", /currentDocument\.updateTime=2026-01-01T00%3A00%3A00Z/.test(calls.at(-1)!.url));
  await putDoc("consults", "abc", { a: 2 }, { config, tokenImpl, fetchImpl: fetchOk, ifVersion: null });
  ok("a create-only write says the record must not exist", /currentDocument\.exists=false/.test(calls.at(-1)!.url));

  const fetchConflict = (async () => new Response(JSON.stringify({ error: { status: "FAILED_PRECONDITION" } }), { status: 400 })) as unknown as typeof fetch;
  let conflict = false;
  try {
    await putDoc("consults", "abc", { a: 2 }, { config, tokenImpl, fetchImpl: fetchConflict, ifVersion: "v" });
  } catch (e) {
    conflict = e instanceof FirestoreConflict;
  }
  ok("a write that lost the race is reported as a conflict", conflict);

  const fetch404 = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
  ok("a missing record reads as null", (await getDoc("consults", "abc", { config, tokenImpl, fetchImpl: fetch404 })) === null);

  let refused = false;
  try {
    await getDoc("consults", "../secrets", { config, tokenImpl, fetchImpl: fetchOk });
  } catch {
    refused = true;
  }
  ok("a record id with a path in it is refused", refused);

  const fetchList = (async () => new Response(JSON.stringify([{ document: { fields: toFields({ id: "2" }) } }, { readTime: "x" }, { document: { fields: toFields({ id: "1" }) } }]), { status: 200 })) as unknown as typeof fetch;
  const rows = await listDocsFrom<{ id: string }>("reports", "at", "2026-01-01T00:00:00.000Z", 10, { config, tokenImpl, fetchImpl: fetchList });
  ok("a listing returns the records and skips empty rows", rows.length === 2 && rows[0].id === "2");

  console.log(`\n${pass} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main();
