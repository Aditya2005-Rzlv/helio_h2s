// verify-next-evidence.ts: checks for the evidence integrity checks, the two-reader rule, coverage
// and the quantity rule, and for both running inside a paid site check.
//
// Run: npx tsx scripts/verify-next-evidence.ts
// No server, no browser, no PayPal and no Gemini: the photo readers are stubs, the money path runs
// against the simulated PayPal client and every store writes to a temporary folder.
//
// Photos: any JPEG, PNG or WebP files in data/next/built_check_photos/ are used for the hash
// measurements. None ship with the repo, so the script also generates its own test images and
// says which set each printed distance comes from. Generated images are not site photos.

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

/** A seeded generator, so every run measures the same images. */
function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A made-up outdoor-like scene: a sky-to-ground gradient, a few large blocks, soft shading and sensor-like noise. */
function scene(seed: number, w = 960, h = 720): { data: Buffer; w: number; h: number } {
  const r = rng(seed);
  const horizon = 0.3 + r() * 0.4;
  const sky = [120 + r() * 100, 140 + r() * 90, 170 + r() * 80], ground = [60 + r() * 90, 70 + r() * 90, 40 + r() * 70];
  const blocks = Array.from({ length: 5 + Math.floor(r() * 5) }, () => ({ x: r() * w, y: r() * h, bw: 40 + r() * w * 0.3, bh: 40 + r() * h * 0.4, c: [r() * 255, r() * 255, r() * 255] }));
  const waves = Array.from({ length: 3 }, () => ({ fx: r() * 0.02, fy: r() * 0.02, p: r() * 6.28, a: 10 + r() * 25 }));
  const data = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const base = y / h < horizon ? sky : ground;
    let c = [base[0], base[1], base[2]];
    for (const b of blocks) if (x >= b.x && x < b.x + b.bw && y >= b.y && y < b.y + b.bh) c = b.c;
    let shade = 0;
    for (const v of waves) shade += v.a * Math.sin(x * v.fx + y * v.fy + v.p);
    const o = (y * w + x) * 3;
    for (let k = 0; k < 3; k++) data[o + k] = Math.max(0, Math.min(255, Math.round(c[k] + shade + (r() - 0.5) * 14)));
  }
  return { data, w, h };
}
const jpegOf = async (s: { data: Buffer; w: number; h: number }, quality = 90) => new Uint8Array(await sharp(s.data, { raw: { width: s.w, height: s.h, channels: 3 } }).jpeg({ quality }).toBuffer());

async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "helios-evidence-"));
  process.env.PAY_DATA_DIR = path.join(tmp, "pay");
  process.env.EVIDENCE_DATA_DIR = path.join(tmp, "evidence");
  process.env.CONTRACT_DATA_DIR = path.join(tmp, "contracts");
  for (const k of ["GEMINI_API_KEY", "GOOGLE_CLOUD_PROJECT", "HELIOS_REPLAY", "PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET", "PAYPAL_DEMO_VAULT_TOKEN", "PAYPAL_ENV"]) delete process.env[k];

  const ev = await import("../lib/next/evidence");
  const evs = await import("../lib/next/evidenceServer");
  const dr = await import("../lib/next/dualRead");
  const run = await import("../lib/next/builtCheckRun");
  const rules = await import("../lib/next/pay/contractRules");
  const visitsLib = await import("../lib/next/pay/contractVisits");
  const { expectedEvidence } = await import("../lib/next/builtCheck");
  const E = ev.EVIDENCE;

  // ---- Hashes: measured distances ----
  console.log("\nDuplicate and near-duplicate detection (measured)");
  const photoDir = path.join(process.cwd(), "data", "next", "built_check_photos");
  const realFiles = (await fs.readdir(photoDir).catch(() => [] as string[])).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
  const originals: { name: string; bytes: Uint8Array }[] = [];
  for (const f of realFiles) originals.push({ name: f, bytes: new Uint8Array(await fs.readFile(path.join(photoDir, f))) });
  const usingReal = originals.length >= 2;
  if (!usingReal) {
    originals.length = 0;
    for (let i = 1; i <= 10; i++) originals.push({ name: `generated-${i}`, bytes: await jpegOf(scene(i)) });
  }
  console.log(`  note  ${usingReal ? `${originals.length} sample photos from data/next/built_check_photos/` : `no sample photos in data/next/built_check_photos/ (${realFiles.length} image files), so ${originals.length} generated test images are used; these are not site photos`}`);

  const analysed = [] as Awaited<ReturnType<typeof evs.analysePhoto>>[];
  for (const o of originals) analysed.push(await evs.analysePhoto(o.bytes));
  const first = originals[0], firstA = analysed[0];
  const again = await evs.analysePhoto(first.bytes);
  check("the same file twice has the same SHA-256 and a hash distance of 0", again.sha256 === firstA.sha256 && ev.hashHamming(again.dhash, firstA.dhash) === 0 && /^[0-9a-f]{64}$/.test(firstA.sha256) && /^[0-9a-f]{16}$/.test(firstA.dhash), `sha256 ${firstA.sha256.slice(0, 12)}…, dhash ${firstA.dhash}`);
  check("SHA-256 from Web Crypto matches Node's", (await ev.sha256Hex(first.bytes)) === firstA.sha256);

  // Copies of each original: re-encoded, resized, and lightly cropped. Generated here, from the originals.
  const variants: { kind: string; make: (b: Uint8Array) => Promise<Buffer> }[] = [
    { kind: "re-encoded at JPEG quality 55", make: (b) => sharp(b).jpeg({ quality: 55 }).toBuffer() },
    { kind: "resized to half size", make: async (b) => { const m = await sharp(b).metadata(); return sharp(b).resize(Math.round((m.width ?? 2) / 2)).jpeg({ quality: 85 }).toBuffer(); } },
    { kind: "resized to 1600 px and re-encoded as WebP", make: (b) => sharp(b).resize(1600).webp({ quality: 80 }).toBuffer() },
    { kind: "cropped by 2% on every side", make: async (b) => { const m = await sharp(b).metadata(); const w = m.width ?? 100, h = m.height ?? 100, dx = Math.round(w * 0.02), dy = Math.round(h * 0.02); return sharp(b).extract({ left: dx, top: dy, width: w - 2 * dx, height: h - 2 * dy }).jpeg({ quality: 88 }).toBuffer(); } },
  ];
  let nearMax = 0, exactCopies = 0;
  for (const v of variants) {
    let worst = 0;
    for (let i = 0; i < originals.length; i++) {
      const copy = await evs.analysePhoto(new Uint8Array(await v.make(originals[i].bytes)));
      if (copy.sha256 === analysed[i].sha256) exactCopies++;
      worst = Math.max(worst, ev.hashHamming(copy.dhash, analysed[i].dhash));
    }
    nearMax = Math.max(nearMax, worst);
    console.log(`  note  ${v.kind}: largest distance to its original over ${originals.length} images = ${worst} of 64 bits`);
  }
  let diffMin = Infinity, pairs = 0;
  const all: number[] = [];
  for (let i = 0; i < analysed.length; i++) for (let j = i + 1; j < analysed.length; j++) {
    const d = ev.hashHamming(analysed[i].dhash, analysed[j].dhash);
    all.push(d);
    diffMin = Math.min(diffMin, d);
    pairs++;
  }
  all.sort((a, b) => a - b);
  console.log(`  note  different images: ${pairs} pairs, distances from ${all[0]} to ${all[all.length - 1]} (median ${all[Math.floor(all.length / 2)]}) of 64 bits`);
  console.log(`  note  threshold in use: ${E.nearDuplicateMaxDistance} (copies measured up to ${nearMax}; different images from ${diffMin})`);
  check("no generated copy has the same bytes as its original (they are near copies, not exact ones)", exactCopies === 0);
  check("every re-encoded, resized or cropped copy is within the threshold of its original", nearMax <= E.nearDuplicateMaxDistance, `largest ${nearMax}, threshold ${E.nearDuplicateMaxDistance}`);
  check("every pair of different images is beyond the threshold", diffMin > E.nearDuplicateMaxDistance, `smallest ${diffMin}, threshold ${E.nearDuplicateMaxDistance}`);
  check("the threshold sits strictly between the two measured groups", nearMax < E.nearDuplicateMaxDistance && E.nearDuplicateMaxDistance < diffMin);

  // The pure hash, from pixels alone (as the browser computes it from a canvas), agrees with the server's.
  const raw = await sharp(first.bytes).resize(E.analysisMaxSidePx, E.analysisMaxSidePx, { fit: "inside", withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  check("the hash from RGBA pixels (canvas shape) matches the hash from RGB pixels", ev.differenceHash({ width: raw.info.width, height: raw.info.height, channels: 4, data: new Uint8Array(raw.data) }) === firstA.dhash);
  check("no pixels gives no hash, and a missing hash is never a match", ev.differenceHash({ width: 0, height: 0, channels: 3, data: new Uint8Array(0) }) === "" && ev.hashHamming("", firstA.dhash) === Infinity);

  console.log("\nReuse checks against the hash record");
  const rec = (a: { sha256: string; dhash: string }, scope: string, visit?: number, by?: string) => ({ sha256: a.sha256, dhash: a.dhash, scope, visit, by, at: "2026-11-01T00:00:00.000Z", ref: "x" });
  const ctx = { scope: "contract:aaa", visit: 2, by: "builder" };
  const find = (list: { id: string }[], id: string) => list.find((c) => c.id === id) as any;
  let rc = ev.reuseChecks(firstA, [], ctx);
  check("nothing recorded: both reuse checks pass", find(rc, "exact_duplicate").result === "pass" && find(rc, "near_duplicate").result === "pass");
  rc = ev.reuseChecks(firstA, [rec(firstA, "contract:aaa", 1, "builder")], ctx);
  check("the same file for a different visit is an exact duplicate, and it blocks", find(rc, "exact_duplicate").result === "flag" && find(rc, "exact_duplicate").blocks && /visit 1/.test(find(rc, "exact_duplicate").reason), find(rc, "exact_duplicate").reason);
  const nearCopy = await evs.analysePhoto(new Uint8Array(await variants[1].make(first.bytes)));
  rc = ev.reuseChecks(nearCopy, [rec(firstA, "check:bbb", undefined, "someone-else")], ctx);
  check("a resized copy sent by a different submitter for a different check is a near duplicate, and it blocks", find(rc, "exact_duplicate").result === "pass" && find(rc, "near_duplicate").result === "flag" && find(rc, "near_duplicate").blocks && /different contract or check by a different submitter/.test(find(rc, "near_duplicate").reason), find(rc, "near_duplicate").reason);
  rc = ev.reuseChecks(analysed[1], [rec(firstA, "contract:aaa", 1)], ctx);
  check("a different photo is not a duplicate", rc.every((c) => c.result === "pass") && ev.blockingChecks(rc).length === 0, find(rc, "near_duplicate").reason);
  rc = ev.reuseChecks(firstA, [rec(firstA, "check:ccc")], { ...ctx, ignore: (r) => r.scope === "check:ccc" });
  check("a photo's own earlier record can be left out", rc.every((c) => c.result === "pass"));
  rc = ev.reuseChecks({ sha256: "f".repeat(64), dhash: "" }, [rec(firstA, "contract:aaa", 1)], ctx);
  check("a picture that cannot be decoded: appearance check is not available, never a pass", find(rc, "near_duplicate").result === "not_available");

  await evs.recordHash({ ...rec(firstA, "contract:aaa", 1), ref: "visit:1:photo:1" });
  await evs.recordHash({ ...rec(firstA, "contract:aaa", 1), ref: "visit:1:photo:1" });
  await evs.recordHash({ ...rec(analysed[1], "check:bbb"), ref: "attempt:1" });
  const stored = await evs.hashRecords();
  const storedText = await fs.readFile(path.join(process.env.EVIDENCE_DATA_DIR!, "hashes.json"), "utf8");
  check("the hash record keeps one line per photo and place, and survives a reload", stored.length === 2 && stored[0].scope === "contract:aaa" && stored[1].ref === "attempt:1");
  check("the hash record holds hashes only: no image bytes, no email address", !/@/.test(storedText) && storedText.length < 600 && evs.submitterTag("Builder@Example.com") === evs.submitterTag(" builder@example.com ") && !evs.submitterTag("builder@example.com").includes("builder"));

  // ---- Context ----
  console.log("\nCapture-context checks");
  const now = "2026-11-29T10:00:00.000Z";
  const site = { type: "Point" as const, coordinates: [103.742, 1.333] as [number, number] };
  const zone = { type: "Polygon" as const, coordinates: [[[103.742, 1.333], [103.744, 1.333], [103.744, 1.335], [103.742, 1.335], [103.742, 1.333]] as [number, number][]] };
  const res = (c: Parameters<typeof ev.contextChecks>[0], id: string) => find(ev.contextChecks(c), id);
  check("taken 2 hours before sending: pass", res({ submittedAt: now, capturedAt: "2026-11-29T08:00:00Z" }, "capture_time").result === "pass");
  check(`taken ${E.captureWindowHours + 1} hours before sending: flag, with the figures in the reason`, res({ submittedAt: now, capturedAt: "2026-11-28T09:00:00Z" }, "capture_time").result === "flag" && /24 h/.test(res({ submittedAt: now, capturedAt: "2026-11-28T09:00:00Z" }, "capture_time").reason));
  check("taken an hour after it was sent: flag", res({ submittedAt: now, capturedAt: "2026-11-29T11:00:00Z" }, "capture_time").result === "flag");
  check("a few minutes of clock drift is tolerated", res({ submittedAt: now, capturedAt: "2026-11-29T10:05:00Z" }, "capture_time").result === "pass");
  check("no capture time: not available, not a flag", res({ submittedAt: now }, "capture_time").result === "not_available" && res({ submittedAt: now, capturedAt: "soon" }, "capture_time").result === "not_available");
  check("an EXIF time without a zone gets the time-zone allowance", res({ submittedAt: now, capturedAt: "2026-11-28T00:00:00", capturedAtSource: "exif" }, "capture_time").result === "pass" && res({ submittedAt: now, capturedAt: "2026-11-27T19:00:00", capturedAtSource: "exif" }, "capture_time").result === "flag");
  check("a position 50 m from the change: pass", res({ submittedAt: now, gps: { lng: 103.74245, lat: 1.333, accuracyM: 10 }, geometry: site }, "location").result === "pass", res({ submittedAt: now, gps: { lng: 103.74245, lat: 1.333, accuracyM: 10 }, geometry: site }, "location").reason);
  check(`a position 1 km away: flag (tolerance ${E.gpsToleranceM} m)`, res({ submittedAt: now, gps: { lng: 103.751, lat: 1.333, accuracyM: 10 }, geometry: site }, "location").result === "flag", res({ submittedAt: now, gps: { lng: 103.751, lat: 1.333, accuracyM: 10 }, geometry: site }, "location").reason);
  check("a position inside a zone is 0 m from it", ev.distanceToGeometryM([103.743, 1.334], zone) === 0 && Math.abs(ev.distanceToGeometryM([103.7411, 1.334], zone) - 100) < 2, `${ev.distanceToGeometryM([103.7411, 1.334], zone).toFixed(1)} m outside`);
  check("no position, no geometry, or a coarse position: not available", res({ submittedAt: now, geometry: site }, "location").result === "not_available" && res({ submittedAt: now, gps: { lng: 103.742, lat: 1.333 } }, "location").result === "not_available" && res({ submittedAt: now, gps: { lng: 103.742, lat: 1.333, accuracyM: 900 }, geometry: site }, "location").result === "not_available");
  check("EXIF present is a pass; EXIF absent is never a flag", res({ submittedAt: now, exifPresent: true }, "exif").result === "pass" && res({ submittedAt: now, exifPresent: false }, "exif").result === "not_available" && res({ submittedAt: now, exifPresent: null }, "exif").result === "not_available");
  check("no context check can block a photo", ev.contextChecks({ submittedAt: now, capturedAt: "2020-01-01T00:00:00Z", gps: { lng: 0, lat: 50, accuracyM: 5 }, geometry: site, exifPresent: false }).every((c) => !c.blocks));

  const withExif = new Uint8Array(await sharp(scene(3, 320, 240).data, { raw: { width: 320, height: 240, channels: 3 } }).jpeg().withExif({ IFD0: { Make: "PhoneCo" }, IFD2: { DateTimeOriginal: "2026:11:29 09:30:00" } } as any).toBuffer());
  const exif = ev.readExif(withExif);
  check("the EXIF reader finds the capture time in a JPEG", exif.present && exif.capturedAt === "2026-11-29T09:30:00", JSON.stringify(exif));
  check("a JPEG without EXIF, a PNG and junk bytes read as no EXIF", !ev.readExif(first.bytes).present && !ev.readExif(new Uint8Array([0x89, 0x50, 0x4e, 0x47])).present && !ev.readExif(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1, 2])).present);
  const ctxFromExif = ev.captureContext({ submittedAt: now, meta: ev.parseCaptureMeta({ capturedAt: "2020-01-01T00:00:00Z", gps: { lng: 103.742, lat: 1.333, accuracyM: 12 } }), exif, geometry: site });
  check("the file's own time is used ahead of the time the device reported", ctxFromExif.capturedAtSource === "exif" && ctxFromExif.capturedAt === "2026-11-29T09:30:00" && ctxFromExif.gpsSource === "device");
  check("malformed capture details are dropped", ev.parseCaptureMeta({ capturedAt: "x".repeat(99), gps: { lng: 999, lat: 1 } }).capturedAt === null && ev.parseCaptureMeta("nonsense").gps === null && ev.parseCaptureMeta({ gps: { lng: 999, lat: 1 } }).gps === null);

  // ---- Recapture ----
  console.log("\nRecapture signals (heuristic; generated images only)");
  const plain = scene(7, 512, 384);
  const plainSig = ev.recaptureSignals({ width: plain.w, height: plain.h, channels: 3, data: new Uint8Array(plain.data) });
  // The same scene as it might look on a screen: a regular fine grid over it, inside a dark bezel.
  const screen = Buffer.from(plain.data);
  for (let y = 0; y < plain.h; y++) for (let x = 0; x < plain.w; x++) {
    const o = (y * plain.w + x) * 3;
    const bezel = x < 30 || x >= plain.w - 30 || y < 24 || y >= plain.h - 24;
    for (let k = 0; k < 3; k++) screen[o + k] = bezel ? 8 : Math.max(0, screen[o + k] - (x % 4 === 0 || y % 4 === 0 ? 45 : 0));
  }
  const screenSig = ev.recaptureSignals({ width: plain.w, height: plain.h, channels: 3, data: new Uint8Array(screen) });
  console.log(`  note  plain generated scene: score ${plainSig.score} (${plainSig.signals.map((s) => `${s.id} ${s.value}${s.fired ? "*" : ""}`).join(", ")})`);
  console.log(`  note  same scene with a 4-pixel grid and a dark border: score ${screenSig.score} (${screenSig.signals.map((s) => `${s.id} ${s.value}${s.fired ? "*" : ""}`).join(", ")})`);
  check("a plain generated scene is not flagged", plainSig.score < E.recapture.flagScore && ev.recaptureCheck(plainSig, ["no", "no"]).result === "pass");
  check("a gridded, bordered copy is flagged", screenSig.score >= E.recapture.flagScore && screenSig.signals.find((s) => s.id === "pattern")!.fired && screenSig.signals.find((s) => s.id === "border")!.fired && ev.recaptureCheck(screenSig, ["no", "no"]).result === "flag");
  check("the flag is labelled heuristic and can never block", [ev.recaptureCheck(screenSig, []), ev.recaptureCheck(plainSig, ["yes", "no"]), ev.recaptureCheck(null, [])].every((c) => c.heuristic === true && c.blocks === false && /^Heuristic/.test(c.reason)));
  check("one reader saying it is a screen or print raises the flag, whatever the pixels say", ev.recaptureCheck(plainSig, ["no", "yes"]).result === "flag" && ev.recaptureCheck(plainSig, ["unsure", "no"]).result === "pass");
  check("no pixels and no readers: not available", ev.recaptureCheck(null, []).result === "not_available");
  const big = await evs.analysePhoto(await jpegOf(scene(11, 1280, 720)));
  const bigSig = ev.recaptureSignals(big.pixels, big.detail), resizedOnly = ev.recaptureSignals(big.pixels);
  console.log(`  note  a 1280x720 generated scene: pattern ${bigSig.signals[0].value} read from unresized pixels, ${resizedOnly.signals[0].value} read from the resized copy`);
  check("a larger generated scene is not flagged when the pattern is read from unresized pixels", bigSig.score < E.recapture.flagScore && big.detail.width === E.analysisMaxSidePx);
  check("a flat picture fires no pattern or border signal", (() => { const flat = ev.recaptureSignals({ width: 200, height: 200, channels: 3, data: new Uint8Array(200 * 200 * 3).fill(120) }); return !flat.signals.find((s) => s.id === "pattern")!.fired && !flat.signals.find((s) => s.id === "border")!.fired; })());
  const full = ev.integrityChecks({ fingerprint: firstA, pixels: firstA.pixels, detail: firstA.detail, context: { submittedAt: now }, earlier: [], reuse: ctx, screenAnswers: ["no", "no"] });
  check("one call returns every check, each pass / flag / not available with a reason", full.map((c) => c.id).join(",") === "exact_duplicate,near_duplicate,capture_time,location,exif,recapture" && full.every((c) => ["pass", "flag", "not_available"].includes(c.result) && c.reason.length > 10 && c.label.length > 3));

  // ---- Two readers ----
  console.log("\nTwo readers must agree (stubbed readers)");
  const modifier = run.pickModifier({ id: "m-solar", label: "Depot solar canopy", kind: "solar", effects: {}, economics: { capexUsd: 900_000, annualOpexUsd: 0, lifetimeYears: 20 }, metadata: { builtYear: 2026 } })!;
  const expected = expectedEvidence(modifier);
  const nItems = expected.items.length;
  type Stub = { verdict?: string; items?: string[]; screen?: string; count?: number | null; fail?: string; throws?: boolean; answeredBy?: string; noExtras?: boolean };
  const stub = (a: Stub, b: Stub): import("../lib/next/builtCheckRun").PhotoReader => async (input) => {
    const s = input.reader.id === "A" ? a : b;
    if (s.throws) throw new Error("timed out");
    if (s.fail) return { ok: false, status: 502, error: s.fail };
    const result = { verdict: (s.verdict ?? "built") as any, seen: ["something"], evidence: [], reason: `${input.reader.label} stub`, photoProblems: [] };
    const extras = s.noExtras ? undefined : dr.coerceReaderExtras({ items: s.items ?? Array(nItems).fill("present"), count: s.count ?? null, screenOrPrint: s.screen ?? "no" }, nItems);
    return { ok: true, value: { ...run.assemble(input.modifier, input.year, result, input.expected), extras, answeredBy: s.answeredBy ?? `${input.reader.model}-001` } };
  };
  const photoIn = { modifier, year: 2027, expected, bytes: first.bytes, mimeType: "image/jpeg" as const };
  const outcome = async (a: Stub, b: Stub) => (await run.dualRead(photoIn, { read: stub(a, b) })).dual;
  const present = Array(nItems).fill("present"), absent = Array(nItems).fill("absent");

  const table: [string, Stub, Stub, string][] = [
    ["both say every item is present", {}, {}, "pass"],
    ["both say every item is absent", { verdict: "not_visible", items: absent }, { verdict: "not_visible", items: absent }, "fail"],
    ["they disagree on one item", { items: present }, { items: ["present", ...Array(nItems - 1).fill("absent")], verdict: "partly_built" }, "needs_review"],
    ["one says built, the other not visible", {}, { verdict: "not_visible", items: absent }, "needs_review"],
    ["reader A fails", { fail: "HTTP 503" }, {}, "needs_review"],
    ["reader B times out", {}, { throws: true }, "needs_review"],
    ["both fail", { fail: "HTTP 503" }, { throws: true }, "needs_review"],
    ["both say present, one says it is a photo of a screen", {}, { screen: "yes" }, "needs_review"],
    ["both say present, but the same model answered both", { answeredBy: "gemini-3.5-flash-001" }, { answeredBy: "gemini-3.5-flash" }, "needs_review"],
    ["both say only the first item is present", { verdict: "partly_built", items: ["present", ...Array(nItems - 1).fill("absent")] }, { verdict: "partly_built", items: ["present", ...Array(nItems - 1).fill("absent")] }, "partial"],
    ["both cannot judge", { verdict: "cannot_judge" }, { verdict: "cannot_judge" }, "unreadable"],
    ["a reader that did not answer the item questions", {}, { noExtras: true }, "needs_review"],
  ];
  for (const [name, a, b, want] of table) {
    const d = await outcome(a, b);
    check(`${name} → ${want}`, d.outcome === want, d.outcome === want ? (d.triggers[0] ?? "") : `got ${d.outcome}; ${d.triggers.join(" ")}`);
  }
  const agree = await outcome({ count: 12 }, { count: 9 });
  check("an item is present only when both readers say so", agree.items.every((i) => i.agreed === "present") && (await outcome({}, { items: ["unclear", ...present.slice(1)] })).items[0].agreed !== "present");
  check("a pass maps to built, a review to no verdict at all", agree.verdict === "built" && (await outcome({ fail: "x" }, {})).verdict === null && (await outcome({ verdict: "not_visible", items: absent }, { verdict: "not_visible", items: absent })).verdict === "not_visible");
  check("the smaller of the two readers' counts is kept, with both on record", agree.count.a === 12 && agree.count.b === 9 && agree.count.smaller === 9 && (await outcome({ count: 5 }, {})).count.smaller === null);
  check("a failed reader never yields a pass, whatever the other says", (await Promise.all([outcome({ fail: "x" }, {}), outcome({}, { fail: "x" }), outcome({ throws: true }, {}), outcome({}, { throws: true })])).every((d) => d.outcome === "needs_review" && d.triggers.length > 0 && !d.independentModels));
  const dis = await outcome({ items: present }, { items: ["absent", ...present.slice(1)], verdict: "partly_built" });
  check("a disagreement keeps both readings and says which item", dis.readers[0].ok && dis.readers[1].ok && dis.items[0].a === "present" && dis.items[0].b === "absent" && dis.items[0].agreed === "disagree" && dis.triggers.some((t) => t.includes(expected.items[0])), dis.triggers[0]);
  check("the two readers are different models, and the result says how independent they are", dr.READERS[0].model !== dr.READERS[1].model && agree.independentModels && /one vendor/.test(agree.independenceNote), agree.independenceNote);
  const same = await outcome({ answeredBy: "gemini-3.5-flash" }, { answeredBy: "models/gemini-3.5-flash-002" });
  check("when one model answered both, the result says plainly they are not independent", !same.independentModels && /not independent/.test(same.independenceNote) && same.triggers.includes(same.independenceNote), same.independenceNote);
  const pa = run.readerPrompt(modifier, expected, dr.READERS[0]), pb = run.readerPrompt(modifier, expected, dr.READERS[1]);
  check("both readers are asked for per-item verdicts, a count and the screen-or-print question, in different words", [pa, pb].every((p) => p.includes('"items"') && p.includes('"screenOrPrint"') && p.includes('"count"') && expected.items.every((i) => p.includes(i))) && pa !== pb && pb.includes("second, independent reviewer") && !pa.includes("second, independent reviewer"));
  check("a reply without the extra answers is read cautiously: unclear items, unsure about a screen", JSON.stringify(dr.coerceReaderExtras({}, 2)) === JSON.stringify({ items: ["unclear", "unclear"], count: null, screenOrPrint: "unsure" }) && dr.coerceReaderExtras({ items: ["PRESENT", "maybe", "absent"], count: "7", screenOrPrint: "YES" }, 2).items.join() === "present,unclear" && dr.coerceReaderExtras({ count: -3 }, 1).count === null);
  const parsed = run.parseReaderReply('```json\n{"verdict":"built","seen":["panels"],"evidence":[],"reason":"ok","photoProblems":[],"items":["present","absent"],"count":4,"screenOrPrint":"no","importance":"low"}\n```', 2);
  check("a reader's reply is validated like the single-read form, with unknown keys dropped", !!parsed && parsed.result.verdict === "built" && !("importance" in parsed.result) && parsed.extras.items.join() === "present,absent" && parsed.extras.count === 4 && run.parseReaderReply("looks fine to me", 2) === null);

  const dualOut = await run.runDualBuiltCheck({ modifier, year: 2027, bytes: first.bytes, mimeType: "image/jpeg" }, { read: stub({}, {}) });
  const singleKeys = ["result", "importance", "importanceReason", "summary", "expected", "disclaimer"];
  check("the dual response keeps every field of the single read and adds dual and coverage", dualOut.ok && singleKeys.every((k) => k in dualOut.value) && dualOut.value.dual.outcome === "pass" && dualOut.value.coverage.complete && dualOut.value.result.verdict === "built");
  const dualReview = await run.runDualBuiltCheck({ modifier, year: 2027, bytes: first.bytes, mimeType: "image/jpeg" }, { read: stub({}, { fail: "HTTP 500" }) });
  check("with one reader down, the response is 'needs review' and its verdict is not 'built'", dualReview.ok && dualReview.value.dual.outcome === "needs_review" && dualReview.value.result.verdict === "cannot_judge" && !dualReview.value.coverage.complete);
  const dualNone = await run.runDualBuiltCheck({ modifier, year: 2027, bytes: first.bytes, mimeType: "image/jpeg" }, { read: stub({ fail: "a" }, { fail: "b" }) });
  check("with both readers down there is no result at all", dualNone.ok === false && dualNone.status === 502);
  check("the single-read function is still exported and unchanged in shape", typeof run.runBuiltCheck === "function" && run.BUILT_CHECK_MODEL === dr.READERS[0].model);

  // ---- Coverage ----
  console.log("\nCoverage across photos");
  const three = ["crops", "people", "crates"];
  const P = (n: number, ...v: string[]) => ({ n, items: v.map((agreed) => ({ agreed: agreed as any })) });
  let cov = dr.coverageSummary(three, [P(1, "present", "absent", "absent")]);
  check("one photo showing one of three items asks for the other two", !cov.complete && cov.evidenced.join() === "crops" && cov.missing.join() === "people,crates" && cov.request === "Take another photo showing: people; crates.", cov.request ?? "");
  cov = dr.coverageSummary(three, [P(1, "present", "absent", "absent"), P(2, "unclear", "present", "disagree")]);
  check("a second photo adds its items; a disagreed item is not evidenced", cov.evidenced.join() === "crops,people" && cov.request === "Take another photo showing: crates." && cov.items[1].photos.join() === "2");
  cov = dr.coverageSummary(three, [P(1, "present", "absent", "absent"), P(2, "absent", "present", "absent"), P(3, "absent", "absent", "present")]);
  check("three photos that each show one item complete the coverage", cov.complete && cov.request === null && cov.missing.length === 0);
  check("no photos: nothing evidenced, everything requested", dr.coverageSummary(three, []).missing.length === 3 && !dr.coverageSummary(three, []).complete && !dr.coverageSummary([], []).complete);
  const accepted = (o: string) => visitsLib.photoOutcome([], { outcome: o as any, triggers: o === "needs_review" ? ["why"] : [] }).outcome;
  check("only photos the readers agree on count towards coverage", accepted("pass") === "accepted" && accepted("partial") === "accepted" && accepted("needs_review") === "needs_review" && accepted("fail") === "not_shown" && accepted("unreadable") === "unreadable" && visitsLib.photoOutcome([], null).outcome === "needs_review");
  const flagOnly = [{ id: "recapture", label: "x", result: "flag", reason: "y", blocks: false, heuristic: true }] as any;
  const dupOnly = [{ id: "exact_duplicate", label: "x", result: "flag", reason: "y", blocks: true }] as any;
  check("a recapture flag sends an agreed photo to a person; it does not fail it", visitsLib.photoOutcome(flagOnly, { outcome: "pass", triggers: [] }).outcome === "needs_review");
  check("a duplicate is rejected before any reading counts", visitsLib.photoOutcome(dupOnly, { outcome: "pass", triggers: [] }).outcome === "rejected");

  // ---- Quantity ----
  console.log("\nPayout on quantity (rule only; not wired to a payment)");
  const q = (contracted: number, declared: number | null, counted: number | null) => rules.payableQuantity({ contracted, declared, counted });
  check("declared 10, counted 8 of 12 contracted: pays on 8, both figures recorded", q(12, 10, 8).payable === 8 && q(12, 10, 8).declared === 10 && q(12, 10, 8).counted === 8 && q(12, 10, 8).basis === "counted");
  check("declared 6, counted 9: pays on the declared 6", q(12, 6, 9).payable === 6 && q(12, 6, 9).basis === "declared");
  check("declared 20, counted 15 of 12 contracted: capped at 12", q(12, 20, 15).payable === 12 && q(12, 20, 15).basis === "contracted");
  check("no declaration or no count: nothing is payable on quantity", q(12, null, 9).payable === 0 && q(12, 9, null).payable === 0 && q(0, 5, 5).payable === 0);
  check("the tranche is paid in proportion, rounded down, never above the tranche", rules.quantityPayoutCents(1000, q(12, 10, 8)) === 666 && rules.quantityPayoutCents(1000, q(12, 20, 15)) === 1000 && rules.quantityPayoutCents(1000, q(12, null, 8)) === 0 && rules.quantityPayoutCents(999, q(3, 1, 1)) === 333);
  let neverOver = true;
  for (let c = 1; c <= 20; c++) for (let d = 0; d <= 25; d++) for (let k = 0; k <= 25; k++) {
    const r = q(c, d, k), cents = rules.quantityPayoutCents(777, r);
    if (r.payable > Math.min(c, d, k) || r.payable !== Math.min(c, d, k) || cents > 777 || cents < 0) neverOver = false;
  }
  check("for every combination tried, payable = min(declared, counted, contracted)", neverOver);

  // ---- Inside a paid site check ----
  console.log("\nPaid site check with two readers (simulated PayPal, stubbed readers)");
  const pp = await import("../lib/next/pay/paypal");
  const svc = await import("../lib/next/pay/service");
  const payRules = await import("../lib/next/pay/rules");
  const sim = new pp.SimulatedPayPal();
  pp.setPayApi(sim);
  process.env.GEMINI_API_KEY = "stub-key-no-network"; // lets the service ask a reader; the reader is the stub below
  const realFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = (async () => {
    networkCalls++;
    throw new Error("network is not allowed in this script");
  }) as typeof fetch;

  const geometry = { type: "Point", coordinates: [103.742, 1.333] };
  const solar = { id: "m-solar", label: "Depot solar canopy", kind: "solar", geometry, effects: {}, economics: { capexUsd: 900_000, annualOpexUsd: 0, lifetimeYears: 20 }, metadata: { createdBy: "user", confidence: "calibrated proxy", builtYear: 2026 } };
  const gps = { lng: 103.742, lat: 1.333, accuracyM: 8 };
  const shot = async (seed: number) => jpegOf(scene(seed, 1280, 720));
  const submit = async (a: Stub, b: Stub, bytes: Uint8Array, email = "checker@example.com") => {
    run.setPhotoReader(stub(a, b));
    const t = await svc.createTask({ areaId: "jurong_east", areaName: "Jurong East", year: 2027, modifier: solar });
    const s = await svc.startSession(t.id);
    return svc.submitPhoto(t.id, { nonce: s.nonce, bytes, mimeType: "image/jpeg", source: "camera", gps, payeeEmail: email });
  };
  let t = await submit({}, {}, await shot(101));
  let a = t.attempts[0];
  check("both readers agree it is built → the rules recommend pay, and a person still approves", a.decision.recommendation === "pay" && t.state === "review" && a.reading?.verdict === "built" && a.dual?.outcome === "pass" && sim.writes.filter((w) => w.op === "capture").length === 0, a.decision.reasons.join(" "));
  check("the attempt records both readers' verdicts and the integrity checks", a.dual!.readers.length === 2 && a.dual!.readers.every((r) => r.ok && r.items.length === nItems) && a.integrity!.some((c) => c.id === "location" && c.result === "pass") && a.integrity!.some((c) => c.id === "recapture"));
  t = await submit({}, { verdict: "not_visible", items: absent }, await shot(102));
  a = t.attempts[0];
  check("the readers disagree → a person must decide, never pay", a.decision.recommendation === "person" && a.reading === null && a.dual?.outcome === "needs_review" && a.decision.reasons.some((r) => /Needs review by a person/.test(r)), a.decision.reasons[0]);
  t = await submit({ fail: "HTTP 503" }, {}, await shot(103));
  a = t.attempts[0];
  check("one reader fails → a person must decide, never pay", a.decision.recommendation === "person" && a.reading === null && a.dual?.outcome === "needs_review");
  t = await submit({ fail: "HTTP 503" }, { throws: true }, await shot(104));
  check("both readers fail → a person must decide, never pay", t.attempts[0].decision.recommendation === "person" && t.attempts[0].reading === null);
  t = await submit({ verdict: "not_visible", items: absent }, { verdict: "not_visible", items: absent }, await shot(105));
  check("both readers agree it is not there → rejected, nothing charged", t.attempts[0].decision.recommendation === "reject" && t.state === "open");
  const partial = ["present", ...Array(nItems - 1).fill("absent")];
  t = await submit({ verdict: "partly_built", items: partial }, { verdict: "partly_built", items: partial }, await shot(106));
  a = t.attempts[0];
  check("both readers see only part → a person, with the request for another photo", a.decision.recommendation === "person" && a.decision.reasons.some((r) => r.startsWith("Take another photo showing: ")) && svc.checkerView(t).attempts[0].coverageRequest === a.coverage!.request, a.coverage!.request ?? "");
  t = await submit({}, { screen: "yes" }, await shot(107));
  check("a reader says it is a photo of a screen → a person, with the recapture flag set", t.attempts[0].decision.recommendation === "person" && t.attempts[0].integrity!.find((c) => c.id === "recapture")!.result === "flag");

  const reused = await shot(101);
  t = await submit({}, {}, reused, "other@example.com");
  check("the photo from the first check, sent for another check by another checker, is rejected as reused", t.attempts[0].decision.recommendation === "reject" && t.attempts[0].gates.find((g) => g.id === "reuse")!.result === "reject" && t.attempts[0].dual === null);
  const resized = new Uint8Array(await sharp(await shot(102)).resize(1100).jpeg({ quality: 70 }).toBuffer());
  t = await submit({}, {}, resized);
  const reuseGate = t.attempts[0].gates.find((g) => g.id === "reuse")!;
  check("a resized, re-encoded copy of an earlier photo does not pass the reuse gate", reuseGate.result !== "pass" && t.attempts[0].decision.recommendation !== "pay", `${reuseGate.result}: ${reuseGate.detail}`);
  const planner = JSON.stringify(svc.plannerView(t));
  check("the planner's view carries the readings and checks but no photo hash", planner.includes('"integrity"') && planner.includes('"dual"') && !planner.includes('"sha256"') && !planner.includes('"dhash"'));
  check("decide: an unsettled reading can only reach a person", payRules.decide([], null, { unsettled: "Needs review by a person: x" }).recommendation === "person" && payRules.decide([], "built", { doubts: ["flag"] }).recommendation === "person" && payRules.decide([], "built").recommendation === "pay");
  check("every photo sent is in the hash record under its own check", (await evs.hashRecords()).filter((r) => r.scope.startsWith("check:")).length >= 9);
  check("no network call was made and every PayPal write was simulated", networkCalls === 0 && sim.mode === "simulated");

  console.log("\nThe built-check route with two readers (stubbed readers)");
  const builtRoute = (await import("../app/api/next/built-check/route")).POST;
  const postBuilt = (body: unknown) => builtRoute(new Request("http://localhost/api/next/built-check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  const b64 = Buffer.from(await shot(120)).toString("base64");
  run.setPhotoReader(stub({}, {}));
  const callsBeforeRoute = networkCalls;
  let rr = await postBuilt({ modifier: solar, year: 2027, imageBase64: b64, mimeType: "image/jpeg", dual: true, capture: { capturedAt: new Date().toISOString(), gps } });
  let rj = await rr.json();
  check("dual: true adds both readings, coverage and the integrity checks, and loses no field", rr.status === 200 && singleKeys.every((k) => k in rj) && rj.dual.outcome === "pass" && rj.dual.readers.length === 2 && rj.coverage.complete === true && Array.isArray(rj.integrity) && rj.integrity.find((c: any) => c.id === "location").result === "pass" && rj.integrity.find((c: any) => c.id === "capture_time").result === "pass" && networkCalls === callsBeforeRoute, `HTTP ${rr.status}`);
  check("the route keeps no hash of the photo", !rj.integrity.some((c: any) => c.id === "exact_duplicate" || c.id === "near_duplicate") && !JSON.stringify(rj).includes("sha256") && !(await evs.hashRecords()).some((r) => r.scope.startsWith("built")));
  run.setPhotoReader(stub({}, { verdict: "not_visible", items: absent }));
  rr = await postBuilt({ modifier: solar, year: 2027, imageBase64: b64, mimeType: "image/jpeg", dual: true });
  rj = await rr.json();
  check("readers that disagree answer 200 with 'needs review', both readings and the trigger", rr.status === 200 && rj.dual.outcome === "needs_review" && rj.dual.triggers.length > 0 && rj.result.verdict === "cannot_judge" && rj.dual.readers[0].verdict === "built" && rj.dual.readers[1].verdict === "not_visible" && rj.integrity.find((c: any) => c.id === "location").result === "not_available");
  rr = await postBuilt({ modifier: solar, year: 2027, imageBase64: b64, mimeType: "image/jpeg" });
  check("without dual the route makes the single read as before (here: one attempt to reach the model, which this script blocks)", rr.status === 502 && networkCalls > callsBeforeRoute && !("dual" in (await rr.json())));

  globalThis.fetch = realFetch;
  run.setPhotoReader(null);
  pp.setPayApi(null);
  delete process.env.GEMINI_API_KEY;
  await fs.rm(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
