// Paid site check from the builder's phone, against mocked answers in the shapes of
// web/app/api/next/pay/tasks/[id]/route.ts and .../photo/route.ts. No live call is made.

import { createApi, type FetchLike } from "../src/lib/api";
import { attemptOutcome, canShoot, checkIdFrom, headline, isWaiting, looksLikeEmail, multipartBody, payLine, usd } from "../src/lib/pay";
import { payTask } from "../src/lib/schemas";

const ID = "0123456789abcdef01234567";

/** A checker view as the site sends it, including the geometry the phone does not use. */
const site = (over: Record<string, unknown> = {}) => ({
  id: ID,
  state: "open",
  mode: "sandbox",
  areaName: "Jurong East",
  label: "EV charging hub at Jurong Gateway Road",
  kind: "ev_charging",
  geometry: { type: "Point", coordinates: [103.742, 1.333] },
  expected: { items: ["Charging posts with cables", "Parking bays marked for EVs"], photoTip: "Stand across the road so the whole row is in view." },
  payCents: 600,
  firstHalf: null,
  payeeFixed: false,
  deadline: "2026-12-20T00:00:00.000Z",
  attemptsLeft: 3,
  attempts: [],
  paid: null,
  payout: null,
  ...over,
});

const gates = [
  { id: "session", label: "Taken now", result: "pass", detail: "Sent 14 s after the session started." },
  { id: "location", label: "At the site", result: "pass", detail: "38 m from the planned change." },
  { id: "source", label: "From the in-app camera", result: "pass", detail: "In-app capture, 1440×1920." },
  { id: "reuse", label: "Not a reused photo", result: "pass", detail: "No earlier photo matches." },
];
const attempt = (over: Record<string, unknown> = {}) => ({ n: 1, at: "2026-12-04T03:00:00.000Z", gates, verdict: "built", reason: "Four posts and marked bays are visible.", modelNote: null, decision: { recommendation: "pay", reasons: [], rules: "r" }, person: null, coverageRequest: null, ...over });

type Call = { url: string; init: Parameters<FetchLike>[1] };
function fake(answers: { status?: number; body: unknown }[]) {
  const calls: Call[] = [];
  let i = 0;
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const a = answers[Math.min(i++, answers.length - 1)];
    const status = a.status ?? 200;
    return { ok: status < 400, status, headers: { get: () => null }, json: async () => a.body, text: async () => JSON.stringify(a.body), arrayBuffer: async () => new ArrayBuffer(0) };
  };
  return { calls, impl };
}

const ascii = (b: Uint8Array) => Array.from(b, (x) => String.fromCharCode(x)).join("");

describe("checkIdFrom", () => {
  it("reads the site's /check/<id> link, the app link and a bare id", () => {
    expect(checkIdFrom(`https://helios.example/check/${ID}`)).toBe(ID);
    expect(checkIdFrom(`https://helios.example/check/${ID.toUpperCase()}?from=qr`)).toBe(ID);
    expect(checkIdFrom(`heliosfield://job?id=${ID}`)).toBe(ID);
    expect(checkIdFrom(`  ${ID} `)).toBe(ID);
  });
  it("refuses a plan link and other text", () => {
    expect(checkIdFrom(`https://helios.example/consult/${ID}`)).toBeNull();
    expect(checkIdFrom("check/xyz")).toBeNull();
  });
});

describe("pay task schema", () => {
  it("reads the checker view and ignores fields the phone does not use", () => {
    const t = payTask(site({ attempts: [attempt()] }));
    expect(t.label).toContain("EV charging");
    expect(t.attempts[0].gates).toHaveLength(4);
  });
  it("refuses an unknown state", () => {
    expect(() => payTask(site({ state: "lost" as never }))).toThrow();
  });
});

describe("wording", () => {
  it("formats money like the site", () => {
    expect(usd(600)).toBe("US$6.00");
    expect(usd(1250)).toBe("US$12.50");
  });
  it("says the first half is paid and does not ask for an email when the payee is fixed", () => {
    const t = payTask(site({ payeeFixed: true, firstHalf: { cents: 600, status: "paid" } }));
    expect(payLine(t)).toBe("First half paid: US$6.00. The remaining US$6.00 goes to the same PayPal account when this photo is accepted.");
  });
  it("walks through the states the builder sees", () => {
    expect(headline(payTask(site()))).toBeNull();
    expect(canShoot(payTask(site()))).toBe(true);
    expect(headline(payTask(site({ state: "review" })))?.title).toBe("With the planner");
    expect(isWaiting(payTask(site({ state: "review" })))).toBe(true);
    const sending = headline(payTask(site({ state: "payout", payout: { cents: 600, status: "PENDING", failed: false } })));
    expect(sending).toEqual({ tone: "ok", title: "Photo accepted", text: "PayPal is sending US$6.00 (PayPal status: PENDING). This updates when it arrives." });
    expect(headline(payTask(site({ state: "payout", payout: { cents: 600, status: null, failed: true } })))?.tone).toBe("warn");
    expect(headline(payTask(site({ state: "paid", paid: { cents: 600, status: "SUCCESS" } })))?.text).toBe("PayPal confirmed US$6.00 to your account.");
    expect(isWaiting(payTask(site({ state: "paid", paid: { cents: 600, status: "SUCCESS" } })))).toBe(false);
    expect(canShoot(payTask(site({ attemptsLeft: 0 })))).toBe(false);
  });
  it("words each photo's outcome", () => {
    const t = payTask(site({ attempts: [attempt({ decision: { recommendation: "reject", reasons: ["Too far from the site"], rules: "r" } })] }));
    expect(attemptOutcome(t.attempts[0]).text).toBe("Not accepted. You can try again.");
    const ok = payTask(site({ attempts: [attempt({ person: { action: "approved" } })] }));
    expect(attemptOutcome(ok.attempts[0]).text).toBe("Accepted.");
  });
  it("checks an email loosely, as the site does", () => {
    expect(looksLikeEmail("builder@example.com")).toBe(true);
    expect(looksLikeEmail("builder@")).toBe(false);
  });
});

describe("multipartBody", () => {
  it("writes the fields and the JPEG part the photo route reads", () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const { body, contentType } = multipartBody({ nonce: "n1", source: "camera" }, { name: "image", filename: "capture.jpg", type: "image/jpeg", bytes: jpeg }, "B");
    expect(contentType).toBe("multipart/form-data; boundary=B");
    const text = ascii(body);
    expect(text.startsWith('--B\r\nContent-Disposition: form-data; name="nonce"\r\n\r\nn1\r\n')).toBe(true);
    expect(text).toContain('Content-Disposition: form-data; name="image"; filename="capture.jpg"\r\nContent-Type: image/jpeg\r\n\r\n');
    expect(text.endsWith("\r\n--B--\r\n")).toBe(true);
    const at = text.indexOf("Content-Type: image/jpeg\r\n\r\n") + "Content-Type: image/jpeg\r\n\r\n".length;
    expect(Array.from(body.subarray(at, at + jpeg.length))).toEqual(Array.from(jpeg));
  });
  it("can be read back by a standard form parser", async () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 9, 9]);
    const { body, contentType } = multipartBody({ nonce: "n1", gps: JSON.stringify({ lng: 103.7, lat: 1.33, accuracyM: 8 }) }, { name: "image", filename: "capture.jpg", type: "image/jpeg", bytes: jpeg });
    const form = (await new Response(body as never, { headers: { "Content-Type": contentType } }).formData()) as unknown as { get(k: string): unknown };
    expect(form.get("nonce")).toBe("n1");
    expect(JSON.parse(String(form.get("gps")))).toEqual({ lng: 103.7, lat: 1.33, accuracyM: 8 });
    const f = form.get("image") as Blob;
    expect(f.type).toBe("image/jpeg");
    expect(new Uint8Array(await f.arrayBuffer())).toEqual(jpeg);
  });
});

describe("paid job calls", () => {
  it("reads the check, starts the window, sends the photo, then sees it paid", async () => {
    const f = fake([
      { body: { task: site() } },
      { body: { nonce: "abc123", seconds: 120 } },
      { body: { task: site({ state: "payout", attemptsLeft: 2, attempts: [attempt({ person: { action: "approved" } })], payout: { cents: 600, status: "PENDING", failed: false } }) } },
      { body: { task: site({ state: "paid", attemptsLeft: 2, attempts: [attempt({ person: { action: "approved" } })], paid: { cents: 600, status: "SUCCESS" } }) } },
    ]);
    const api = createApi({ baseUrl: "https://helios.example", fetchImpl: f.impl });

    const t = await api.payTask(ID);
    expect(f.calls[0].url).toBe(`https://helios.example/api/next/pay/tasks/${ID}`);
    expect(f.calls[0].init?.method).toBe("GET");
    expect(canShoot(t)).toBe(true);

    const s = await api.paySession(ID);
    expect(s).toEqual({ nonce: "abc123", seconds: 120 });
    expect(f.calls[1].init?.method).toBe("POST");
    expect(JSON.parse(String(f.calls[1].init?.body))).toEqual({ action: "session" });

    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xdb, 7]);
    const after = await api.payPhoto(ID, { nonce: s.nonce, jpeg, gps: { lng: 103.742, lat: 1.333, accuracyM: 6 }, payeeEmail: "builder@example.com", boundary: "X" });
    const sent = f.calls[2];
    expect(sent.url).toBe(`https://helios.example/api/next/pay/tasks/${ID}/photo`);
    expect(sent.init?.headers?.["Content-Type"]).toBe("multipart/form-data; boundary=X");
    const text = ascii(sent.init?.body as Uint8Array);
    expect(text).toContain('name="nonce"\r\n\r\nabc123\r\n');
    expect(text).toContain('name="source"\r\n\r\ncamera\r\n');
    expect(text).toContain('name="gps"\r\n\r\n{"lng":103.742,"lat":1.333,"accuracyM":6}\r\n');
    expect(text).toContain('name="payeeEmail"\r\n\r\nbuilder@example.com\r\n');
    expect(headline(after)?.title).toBe("Photo accepted");

    const done = await api.payTask(ID);
    expect(headline(done)?.title).toBe("Paid");
  });

  it("sends no email when the payee was fixed at ordering, and an empty gps when there is no position", async () => {
    const f = fake([{ body: { task: site({ payeeFixed: true, firstHalf: { cents: 600, status: "paid" }, state: "review" }) } }]);
    await createApi({ baseUrl: "https://helios.example", fetchImpl: f.impl }).payPhoto(ID, { nonce: "n", jpeg: Uint8Array.from([0xff, 0xd8, 0xff]), gps: null, boundary: "Y" });
    const text = ascii(f.calls[0].init?.body as Uint8Array);
    expect(text).toContain('name="payeeEmail"\r\n\r\n\r\n');
    expect(text).toContain('name="gps"\r\n\r\n\r\n');
  });

  it("passes on the site's reason when it refuses", async () => {
    const f = fake([{ status: 409, body: { error: "A photo is already waiting for the planner." } }]);
    await expect(createApi({ baseUrl: "https://helios.example", fetchImpl: f.impl }).paySession(ID)).rejects.toThrow("A photo is already waiting for the planner.");
  });

  it("calls a missing check not available", async () => {
    const f = fake([{ status: 404, body: { error: "check not found" } }]);
    await expect(createApi({ baseUrl: "https://helios.example", fetchImpl: f.impl }).payTask(ID)).rejects.toMatchObject({ kind: "not_available" });
  });
});
