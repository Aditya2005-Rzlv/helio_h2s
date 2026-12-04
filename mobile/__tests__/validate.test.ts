import { ValidationError, array, bool, check, nullable, num, object, oneOf, optional, record, str } from "../src/lib/validate";
import { builtCheckResponse, reportResponse, reportsListResponse, voiceResponse, alertsResponse, warningPayload, earthResponse, translateResponse } from "../src/lib/schemas";

describe("validators", () => {
  it("accepts matching primitives and rejects others with the field path", () => {
    expect(str("a")).toBe("a");
    expect(num(3)).toBe(3);
    expect(bool(false)).toBe(false);
    expect(() => num("3", "lat")).toThrow("lat: expected a number, got string");
    expect(() => num(NaN)).toThrow(ValidationError);
    expect(() => num(Infinity)).toThrow(ValidationError);
  });

  it("handles optional and nullable fields differently", () => {
    expect(optional(str)(undefined)).toBeUndefined();
    expect(() => optional(str)(null)).toThrow();
    expect(nullable(str)(null)).toBeNull();
    expect(nullable(str)(undefined)).toBeNull();
  });

  it("checks lists item by item and names the failing index", () => {
    expect(array(num)([1, 2])).toEqual([1, 2]);
    expect(() => array(num)([1, "x"], "values")).toThrow("values[1]");
    expect(() => array(num)({})).toThrow("a list");
  });

  it("checks objects, drops unknown fields and names nested paths", () => {
    const v = object({ a: str, b: optional(num), c: object({ d: oneOf(["x", "y"] as const) }) });
    expect(v({ a: "1", c: { d: "x" }, extra: true })).toEqual({ a: "1", c: { d: "x" } });
    expect(() => v({ a: "1", c: { d: "z" } })).toThrow("c.d: expected one of x, y");
    expect(() => v(null)).toThrow("an object");
    expect(() => v([])).toThrow("an object");
  });

  it("checks records value by value", () => {
    expect(record(num)({ a: 1 })).toEqual({ a: 1 });
    expect(() => record(num)({ a: "1" }, "byLang")).toThrow("byLang.a");
  });

  it("check() reports instead of throwing", () => {
    expect(check(num, 2)).toEqual({ ok: true, value: 2 });
    expect(check(num, "2").ok).toBe(false);
  });
});

describe("server response shapes", () => {
  const report = { id: "r1", at: "2026-11-30T05:00:00Z", kind: "flood", lat: 1.33, lng: 103.74, status: "accepted", reading: { summary: "Water on the road.", waterDepthCm: 30, roadBlocked: true, quotes: ["knee deep"], dropped: [] } };

  it("reads a report answer, with and without the optional parts", () => {
    expect(reportResponse({ report }).report.reading.waterDepthCm).toBe(30);
    expect(reportResponse({ report: { ...report, transcript: "knee deep water", screen: { state: "clear" } } }).report.transcript).toBe("knee deep water");
  });

  it("refuses a report answer with an unknown status or no quotes list", () => {
    expect(() => reportResponse({ report: { ...report, status: "maybe" } })).toThrow("report.status");
    expect(() => reportResponse({ report: { ...report, reading: { summary: "x", dropped: [] } } })).toThrow("report.reading.quotes");
    expect(() => reportResponse({ error: "nope" })).toThrow("report");
  });

  it("reads the list of nearby reports", () => {
    expect(reportsListResponse({ reports: [{ id: "a", at: "t", kind: "heat", lat: 1, lng: 2, status: "needs_review", summary: "Hot" }] }).reports).toHaveLength(1);
    expect(() => reportsListResponse({ reports: [{ id: "a" }] })).toThrow("reports[0]");
  });

  it("reads a voice answer and requires the answer text", () => {
    expect(voiceResponse({ answer: "Yes." })).toEqual({ answer: "Yes." });
    expect(voiceResponse({ answer: "Yes.", sources: [{ title: "PUB", url: "https://x" }], audioBase64: "AAAA", audioMimeType: "audio/wav" }).sources).toHaveLength(1);
    expect(() => voiceResponse({ transcript: "hi" })).toThrow("answer");
  });

  it("reads alerts and keeps only what the app shows", () => {
    const alert = { id: "a1", createdAt: "c", updatedAt: "u", state: "sent", stateWords: "Sent", areaId: "sg", areaName: "Singapore", role: "resident", issuer: { name: "N", office: "O", contact: "C" }, english: "Text 5.", texts: { ta: { text: "T", ok: true, missing: [], extra: [], origin: "translated", note: null } }, sent: { at: "s", counts: {}, deliveries: [] }, ownerKey: "never" };
    const out = alertsResponse({ connection: {}, audience: {}, alerts: [alert], reports: [] }).alerts[0];
    expect(out.texts.ta.ok).toBe(true);
    expect(out.sent).toEqual({ at: "s" });
    expect("ownerKey" in out).toBe(false);
    expect(() => alertsResponse({ alerts: [{ ...alert, state: "published" }] })).toThrow("alerts[0].state");
  });

  it("reads a translation with its number check", () => {
    expect(translateResponse({ translation: "x", lang: "ta", check: { ok: false, missing: ["5"], extra: [] }, retried: true, cached: false }).check.ok).toBe(false);
  });

  it("reads a two-reader site check and a single-reader one", () => {
    const single = { result: { verdict: "built", seen: ["trees"], evidence: [], reason: "r", photoProblems: [] }, importance: "low", importanceReason: "x", summary: "s", expected: { kind: "trees", kindLabel: "Tree planting", items: ["a row of trees"], photoTip: "t" }, disclaimer: "Visual check, not an inspection." };
    expect(builtCheckResponse(single).dual).toBeUndefined();
    const dual = { ...single, dual: { outcome: "pass", outcomeWords: "Both agree", items: [{ item: "a row of trees", a: "present", b: "present", agreed: "present" }], readers: [{ id: "A", label: "Reader A", model: "m", ok: true, verdict: "built", reason: "r" }, { id: "B", label: "Reader B", model: "m", ok: false, verdict: null, reason: "no answer" }], triggers: [], independentModels: true, independenceNote: "n" }, coverage: { items: [{ item: "a row of trees", evidenced: true, photos: [1] }], evidenced: [], missing: [], complete: true, request: null }, integrity: [{ id: "capture_time", label: "Capture time", result: "pass", reason: "ok", blocks: false }] };
    const out = builtCheckResponse(dual);
    expect(out.dual?.readers[1].verdict).toBeNull();
    expect(out.integrity?.[0].result).toBe("pass");
    expect(() => builtCheckResponse({ ...dual, integrity: [{ id: "x", label: "l", result: "maybe", reason: "r" }] })).toThrow("integrity[0].result");
  });

  it("reads the early warning grid and the Earth facts", () => {
    const cell = { id: "r0c0", row: 0, col: 0, lat: 12.9, lng: 77.5, bounds: { north: 13, south: 12.8, east: 77.6, west: 77.4 }, sampleId: "s", elevationM: 900, lowLying: false, likelyWater: false, days: [{ date: "2026-12-01", tMax: 30, apparentMax: 33, rainMm: 0, rainProb: null }], heat: { band: "Low", level: 0, score: 32, peakDate: "2026-12-01", peakValue: 33 }, rain: { band: "Low", level: 0, score: 0, peak24hMm: 0, peak72hMm: 0, peakDate: null, lowLying: false }, combined: { score: 22, level: 0 }, rank: 1 };
    const payload = { city: { id: "bengaluru", name: "Bengaluru", bounds: cell.bounds }, scenario: "forecast", scenarioNote: "", generatedAt: "g", source: { name: "n", kind: "forecast model", urls: [], note: "note" }, grid: {}, lowLyingCutoffM: 1, cells: [cell], thresholds: {}, caveats: ["c"] };
    expect(warningPayload(payload).cells[0].heat.peakValue).toBe(33);
    expect(() => warningPayload({ ...payload, cells: [{ ...cell, heat: { band: "Low" } }] })).toThrow("cells[0].heat.level");
    expect(earthResponse({ computedAt: "2026-11-01", method: "m", place: { id: "hat_yai", name: "Hat Yai", country: "Thailand", layers: {} }, facts: [{ label: "Residents", value: "400,000", source: "WorldPop" }] }).facts[0].value).toBe("400,000");
  });
});
