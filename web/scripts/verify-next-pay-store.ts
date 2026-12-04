// Checks the shared payment store (lib/next/pay/store.ts) against an in-memory stand-in for
// Firestore's REST API, and the file store in a temporary folder.
//   npx tsx scripts/verify-next-pay-store.ts
import os from "os";
import path from "path";
import { promises as fs } from "fs";
import { blobStore, recordStore, StoreConflict } from "../lib/next/pay/store";
import { fromFields } from "../lib/next/firestore";

let passed = 0;
let failed = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) passed++;
  else failed++;
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

/** The parts of the Firestore REST API the store uses: get, conditional patch, runQuery. */
function fakeFirestore() {
  const docs = new Map<string, { fields: any; updateTime: string }>();
  let tick = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const fetchImpl = (async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    const m = /\/documents\/?(.*)$/.exec(url.pathname)!;
    const rest = decodeURIComponent(m[1]);
    if (rest === ":runQuery" || url.pathname.endsWith(":runQuery")) {
      const q = JSON.parse(init.body).structuredQuery;
      const col = q.from[0].collectionId;
      const field = q.where.fieldFilter.field.fieldPath;
      const from = q.where.fieldFilter.value.stringValue;
      const rows = [...docs.entries()].filter(([k]) => k.startsWith(`${col}/`)).map(([, d]) => d).filter((d) => (fromFields(d.fields)[field] as string) >= from);
      rows.sort((a, b) => ((fromFields(a.fields)[field] as string) < (fromFields(b.fields)[field] as string) ? 1 : -1));
      return json(200, rows.slice(0, q.limit).map((d) => ({ document: d })));
    }
    const cur = docs.get(rest);
    if ((init.method ?? "GET") === "GET") return cur ? json(200, cur) : json(404, {});
    if (init.method === "PATCH") {
      const exists = url.searchParams.get("currentDocument.exists");
      const at = url.searchParams.get("currentDocument.updateTime");
      if (exists === "false" && cur) return json(409, {});
      if (at !== null && (!cur || cur.updateTime !== at)) return json(412, {});
      docs.set(rest, { fields: JSON.parse(init.body).fields, updateTime: `t${++tick}` });
      return json(200, {});
    }
    return json(400, {});
  }) as typeof fetch;
  return { docs, o: { config: { project: "p", database: "(default)" }, fetchImpl, tokenImpl: async () => "token" } };
}

interface Rec { id: string; createdAt: string; state: string; n: number }

async function main() {
  console.log("Shared store");
  const f = fakeFirestore();
  const a = recordStore<Rec>("pay_tasks", () => "/nonexistent", f.o);
  const b = recordStore<Rec>("pay_tasks", () => "/nonexistent", f.o); // a second instance of the service
  ok("the store reports that it is shared", a.kind() === "firestore");
  const rec: Rec = { id: "aaaaaaaaaaaaaaaaaaaaaaaa", createdAt: "2026-12-03T00:00:00.000Z", state: "open", n: 1 };
  await a.save(rec);
  const seenByB = await b.load(rec.id);
  ok("a record saved by one instance is read by another", seenByB?.state === "open");
  ok("a missing record reads as null", (await b.load("bbbbbbbbbbbbbbbbbbbbbbbb")) === null);
  rec.state = "funded";
  await a.save(rec);
  ok("the same object can be saved again in one request", (await b.load(rec.id))?.state === "funded");
  let conflict = false;
  try {
    await a.save({ ...rec, state: "duplicate" });
  } catch (e) {
    conflict = e instanceof StoreConflict;
  }
  ok("a new record cannot overwrite an existing one", conflict);
  const one = (await a.load(rec.id))!;
  const two = (await b.load(rec.id))!;
  one.state = "review";
  await a.save(one);
  two.state = "voided";
  conflict = false;
  try {
    await b.save(two);
  } catch (e) {
    conflict = e instanceof StoreConflict;
  }
  ok("a write from a stale read is refused", conflict);
  ok("and the accepted write stands", (await b.load(rec.id))?.state === "review");
  await a.save({ id: "cccccccccccccccccccccccc", createdAt: "2026-11-01T00:00:00.000Z", state: "old", n: 2 });
  const recent = await a.since("2026-12-01T00:00:00.000Z");
  ok("listing returns only records from the given time on", recent.length === 1 && recent[0].id === rec.id);

  console.log("Photos in the shared store");
  const blobs = blobStore("pay_photos", () => "/nonexistent", f.o);
  const big = new Uint8Array(1_900_000).map((_, i) => (i * 31) % 251);
  await blobs.save("abc-1.jpg", big);
  const parts = [...f.docs.keys()].filter((k) => k.startsWith("pay_photos/abc-1_jpg_")).length;
  ok("a photo larger than one document is stored in parts", parts === 3, `${parts} parts`);
  const back = await blobStore("pay_photos", () => "/nonexistent", f.o).load("abc-1.jpg");
  ok("and reads back byte for byte", !!back && back.length === big.length && back.every((v, i) => v === big[i]));
  ok("a missing photo reads as null", (await blobs.load("nope.jpg")) === null);
  const longest = Math.max(...[...f.docs.values()].map((d) => JSON.stringify(d.fields).length));
  ok("no document exceeds Firestore's size limit", longest < 1_000_000, `${longest} characters`);

  console.log("File store");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pay-store-"));
  const files = recordStore<Rec>("pay_tasks", () => dir, { config: null });
  ok("the store reports that it uses files", files.kind() === "files");
  await files.save(rec);
  ok("a record round-trips", (await files.load(rec.id))?.id === rec.id);
  ok("listing works", (await files.since("2026-01-01T00:00:00.000Z")).length === 1);
  const fb = blobStore("pay_photos", () => dir, { config: null });
  await fb.save("x-1.jpg", big.subarray(0, 1000));
  ok("a photo round-trips", (await fb.load("x-1.jpg"))?.length === 1000);
  await fs.rm(dir, { recursive: true, force: true });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
main();
