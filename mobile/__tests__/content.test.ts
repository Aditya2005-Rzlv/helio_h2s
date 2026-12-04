import { alertTextFor, alertTime, issuerLine, visibleAlerts } from "../src/lib/alerts";
import { accuracyText, coordText, durationText, timeAgo, yesNo } from "../src/lib/format";
import { LANGS, LANGS_NOT_ON_SERVER, clipForSpeech, isLangCode, langOf, pickLang } from "../src/lib/lang";
import { PLACES, alertAreaFor, distanceKm, isAreaCode, nearestPlace, placeById } from "../src/lib/places";
import type { AlertView, WarningCell, WarningPayload } from "../src/lib/schemas";
import { CHANGE_KINDS, modifierFor, parsePlannedChange } from "../src/lib/verify";
import { cellAt, dayText, levelWord, summariseWarning, warningLines } from "../src/lib/warning";

const alert = (over: Partial<AlertView>): AlertView => ({ id: "a", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z", state: "sent", stateWords: "Sent", areaId: "sg", areaName: "Singapore", role: "resident", issuer: { name: "A. Tan", office: "Food Agency", contact: "" }, english: "Rice stock covers 6 weeks.", texts: {}, sent: { at: "2026-11-03T00:00:00Z" }, ...over });

describe("languages", () => {
  it("offers only languages the server can translate into", () => {
    const serverCodes = ["en", "zh", "ms", "ta", "hi", "vi", "th"];
    for (const l of LANGS) expect(serverCodes).toContain(l.code);
    expect(LANGS.map((l) => l.code).sort()).toEqual(["en", "hi", "ms", "ta", "th", "zh"]);
    expect(LANGS_NOT_ON_SERVER).toEqual(["Kannada", "Malayalam", "Bengali"]);
  });
  it("picks the first phone language the app offers", () => {
    expect(pickLang(["kn-IN", "hi-IN", "en-IN"])).toBe("hi");
    expect(pickLang(["zh-Hans-SG"])).toBe("zh");
    expect(pickLang(["ta"])).toBe("ta");
    expect(pickLang(["TH_th"])).toBe("th");
  });
  it("falls back to English", () => {
    expect(pickLang([])).toBe("en");
    expect(pickLang([null, undefined, "bn-IN", "ml-IN"])).toBe("en");
    expect(isLangCode("vi")).toBe(false);
    expect(langOf("ms").bcp47).toBe("ms-MY");
  });
  it("cuts long text for speech at a sentence end", () => {
    expect(clipForSpeech("  Short   text. ")).toBe("Short text.");
    const long = `${"First sentence here. ".repeat(30)}Tail without end`;
    const clip = clipForSpeech(long, 100);
    expect(clip.length).toBeLessThanOrEqual(100);
    expect(clip.endsWith(".")).toBe(true);
    expect(clipForSpeech("word ".repeat(100), 22)).toBe("word word word word");
  });
});

describe("alerts", () => {
  it("shows residents only alerts sent to residents", () => {
    const list = [alert({ id: "draft", state: "draft", sent: null }), alert({ id: "officer", role: "officer" }), alert({ id: "ok" }), alert({ id: "cancelled", state: "cancelled" })];
    expect(visibleAlerts(list, "resident").map((a) => a.id)).toEqual(["ok"]);
  });
  it("shows officers everything: sent first, newest first, cancelled last", () => {
    const list = [
      alert({ id: "cancelled", state: "cancelled", sent: null, updatedAt: "2026-11-09T00:00:00Z" }),
      alert({ id: "old", sent: { at: "2026-11-01T00:00:00Z" } }),
      alert({ id: "draft", state: "draft", sent: null, updatedAt: "2026-11-08T00:00:00Z" }),
      alert({ id: "new", sent: { at: "2026-11-05T00:00:00Z" } }),
    ];
    expect(visibleAlerts(list, "officer").map((a) => a.id)).toEqual(["new", "old", "draft", "cancelled"]);
    expect(list.map((a) => a.id)[0]).toBe("cancelled");
  });
  it("uses the send time when there is one", () => {
    expect(alertTime(alert({}))).toBe("2026-11-03T00:00:00Z");
    expect(alertTime(alert({ sent: null }))).toBe("2026-11-02T00:00:00Z");
  });
  it("chooses the text for a language", () => {
    const a = alert({ texts: { ta: { text: "அரிசி 6 வாரங்கள்.", ok: true }, hi: { text: "चावल 8 सप्ताह।", ok: false }, th: { text: "  ", ok: true } } });
    expect(alertTextFor(a, "en")).toEqual({ text: a.english, lang: "en", source: "english" });
    expect(alertTextFor(a, "ta")).toEqual({ text: "அரிசி 6 வாரங்கள்.", lang: "ta", source: "server" });
    expect(alertTextFor(a, "hi")).toEqual({ text: a.english, lang: "en", source: "failed_check" });
    expect(alertTextFor(a, "th").source).toBe("needs_translation");
    expect(alertTextFor(a, "zh").source).toBe("needs_translation");
  });
  it("writes the issuer on one line without empty parts", () => {
    expect(issuerLine({ name: "A. Tan", office: " Food Agency ", contact: "" })).toBe("A. Tan · Food Agency");
  });
});

describe("places", () => {
  it("finds the place that holds a position, preferring the smaller one", () => {
    expect(nearestPlace(1.3329, 103.7436)).toMatchObject({ place: { id: "jurong_east" }, inside: true });
    expect(nearestPlace(12.97, 77.59)).toMatchObject({ place: { id: "bengaluru" }, inside: true });
    expect(nearestPlace(7.0084, 100.4747)).toMatchObject({ place: { id: "hat_yai" }, inside: true });
  });
  it("falls back to the nearest place within 150 km, else none", () => {
    expect(nearestPlace(1.29, 103.85)).toMatchObject({ place: { id: "jurong_east" }, inside: false });
    expect(nearestPlace(48.85, 2.35)).toBeNull();
  });
  it("measures distance on the globe", () => {
    expect(distanceKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111.2, 0);
    expect(distanceKm({ lat: 5, lng: 5 }, { lat: 5, lng: 5 })).toBe(0);
  });
  it("lets a typed area code win over the place's own", () => {
    expect(alertAreaFor(placeById("jurong_east"), "")).toBe("sg");
    expect(alertAreaFor(placeById("chennai"), null)).toBeNull();
    expect(alertAreaFor(placeById("chennai"), " IN-572 ")).toBe("in-572");
    expect(alertAreaFor(placeById("jurong_east"), "not a code!")).toBe("sg");
    expect(isAreaCode("in-572")).toBe(true);
    expect(isAreaCode("-x")).toBe(false);
  });
  it("covers Singapore, India and Thailand, and unknown ids fall back to the first place", () => {
    expect(new Set(PLACES.map((p) => p.country))).toEqual(new Set(["Singapore", "India", "Thailand"]));
    expect(placeById("nowhere").id).toBe(PLACES[0].id);
    for (const p of PLACES) expect(p.bbox[0] < p.bbox[2] && p.bbox[1] < p.bbox[3]).toBe(true);
  });
});

describe("early warning summary", () => {
  const cell = (id: string, west: number, heat: number, rainMm: number, over: Partial<WarningCell> = {}): WarningCell => ({
    id, lat: 12.9, lng: west + 0.05, bounds: { south: 12.8, north: 13, west, east: west + 0.1 }, elevationM: 900, lowLying: false, likelyWater: false, days: [],
    heat: { band: heat >= 40 ? "High" : "Low", level: heat >= 40 ? 2 : 0, score: heat, peakDate: "2026-12-03", peakValue: heat },
    rain: { band: rainMm >= 64.5 ? "Heavy" : "Low", level: rainMm >= 64.5 ? 2 : 0, score: rainMm / 3, peak24hMm: rainMm, peak72hMm: rainMm, peakDate: rainMm ? "2026-12-05" : null, lowLying: false },
    combined: { score: 1, level: 0 }, rank: 1, ...over,
  });
  const payload = (cells: WarningCell[]): WarningPayload => ({ city: { id: "bengaluru", name: "Bengaluru", bounds: { south: 12.75, north: 13.25, west: 77.35, east: 77.85 } }, scenario: "forecast", generatedAt: "2026-11-30T04:00:00Z", source: { name: "Open-Meteo", kind: "forecast model", note: "Model output." }, cells, caveats: ["Grid cells, not wards."] });

  it("finds the cell at a position", () => {
    const cells = [cell("a", 77.4, 30, 0), cell("b", 77.5, 41, 0)];
    expect(cellAt(cells, 12.9, 77.55)?.id).toBe("b");
    expect(cellAt(cells, 20, 77.55)).toBeNull();
  });
  it("uses the person's cell when the position is inside the grid", () => {
    const s = summariseWarning(payload([cell("a", 77.4, 30, 0), cell("b", 77.5, 41.26, 80)]), { lat: 12.9, lng: 77.45 });
    expect(s).toMatchObject({ scope: "cell", heat: { band: "Low", peakValueC: 30 }, rain: { band: "Low" }, landCells: 2, heatHighCells: 1, rainHeavyCells: 1 });
  });
  it("uses the worst cells of the city otherwise, ignoring water", () => {
    const s = summariseWarning(payload([cell("a", 77.4, 30, 90), cell("b", 77.5, 41.26, 0), cell("sea", 77.6, 60, 500, { likelyWater: true })]));
    expect(s).toMatchObject({ scope: "city", heat: { band: "High", peakValueC: 41.26 }, rain: { band: "Heavy", peak24hMm: 90 }, landCells: 2 });
    expect(summariseWarning(payload([cell("sea", 77.6, 60, 500, { likelyWater: true })]))).toBeNull();
  });
  it("writes sentences whose numbers are the server's, rounded to one decimal", () => {
    const s = summariseWarning(payload([cell("a", 77.4, 30, 90), cell("b", 77.5, 41.26, 0)]))!;
    const lines = warningLines(s);
    expect(lines[0]).toContain("not an official warning");
    expect(lines[1]).toBe("Heat: High. The feels-like temperature peaks at 41.3 °C on 3 December.");
    expect(lines[2]).toBe("Rain: Heavy. The wettest day brings 90 mm on 5 December.");
    expect(lines[3]).toBe("1 of 2 grid cells are at High heat or above, and 1 are at Heavy rain or above.");
  });
  it("says nothing about a rain peak when there is none, and marks a stale forecast", () => {
    const s = summariseWarning({ ...payload([cell("a", 77.4, 30, 0)]), stale: true, staleReason: "upstream down" }, { lat: 12.9, lng: 77.45 })!;
    expect(warningLines(s)).toEqual(["Bengaluru outlook for the grid cell at your position. This is weather-model output, not an official warning.", "Heat: Low. The feels-like temperature peaks at 30 °C on 3 December.", "Rain: Low."]);
    expect(s.stale).toBe(true);
    expect(s.staleReason).toBe("upstream down");
  });
  it("formats days and level words", () => {
    expect(dayText("2026-01-09")).toBe("9 January");
    expect(dayText("soon")).toBe("soon");
    expect(dayText(null)).toBe("");
    expect([0, 1, 2, 3, 4].map(levelWord)).toEqual(["No action needed", "Take care", "Be ready", "Act now", "Act now"]);
  });
});

describe("planned changes for a site check", () => {
  const form = { kind: "trees", label: "  Block 12   trees ", builtYear: "2026", capexUsd: "120,000", siteLat: "", siteLng: "" };
  it("reads a valid form", () => {
    expect(parsePlannedChange(form)).toEqual({ ok: true, value: { kind: "trees", label: "Block 12 trees", builtYear: 2026, capexUsd: 120000 } });
    expect(parsePlannedChange({ ...form, siteLat: "1.3329", siteLng: "103.7436" })).toMatchObject({ ok: true, value: { site: { lat: 1.3329, lng: 103.7436 } } });
  });
  it("lists every problem in words", () => {
    const out = parsePlannedChange({ kind: "castle", label: "x", builtYear: "1999", capexUsd: "", siteLat: "95", siteLng: "" });
    expect(out.ok).toBe(false);
    if (out.ok === false) expect(out.errors).toHaveLength(5);
    expect(parsePlannedChange({ ...form, capexUsd: "-5" }).ok).toBe(false);
    expect(parsePlannedChange({ ...form, builtYear: "2026.5" }).ok).toBe(false);
  });
  it("builds the modifier the server's check reads", () => {
    const m = modifierFor({ id: "p1", kind: "food:ration_shop_open", label: "Shop 4", builtYear: 2026, capexUsd: 0, site: { lat: 13.08, lng: 80.27 } });
    expect(m).toEqual({ id: "p1", label: "Shop 4", kind: "food:ration_shop_open", effects: {}, economics: { capexUsd: 0 }, metadata: { builtYear: 2026 }, geometry: { type: "Point", coordinates: [80.27, 13.08] } });
    expect(modifierFor({ id: "p2", kind: "solar", label: "Roof", builtYear: 2027, capexUsd: 5 })).not.toHaveProperty("geometry");
    expect(new Set(CHANGE_KINDS.map((k) => k.kind)).size).toBe(CHANGE_KINDS.length);
  });
});

describe("text helpers", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  it("says how long ago", () => {
    expect(timeAgo("2026-11-30T11:59:40Z", now)).toBe("just now");
    expect(timeAgo("2026-11-30T11:15:00Z", now)).toBe("45 min ago");
    expect(timeAgo("2026-11-30T07:00:00Z", now)).toBe("5 h ago");
    expect(timeAgo("2026-11-25T12:00:00Z", now)).toBe("5 days ago");
    expect(timeAgo("not a date", now)).toBe("at an unknown time");
  });
  it("describes accuracy, coordinates, durations and yes/no", () => {
    expect(accuracyText(4.26)).toBe("within 4.3 m");
    expect(accuracyText(35.6)).toBe("within 36 m");
    expect(accuracyText(null)).toBe("accuracy not reported by the phone");
    expect(coordText(1.3329, 103.7436)).toBe("1.33290° N, 103.74360° E");
    expect(coordText(-33.9, -70.6)).toBe("33.90000° S, 70.60000° W");
    expect(durationText(67.9)).toBe("1:07");
    expect([yesNo(true), yesNo(false), yesNo(null), yesNo(undefined)]).toEqual(["Yes", "No", "Not stated", "Not stated"]);
  });
});
