import { ALERTS_KEY_HEADER, ApiError, NOT_AVAILABLE_TEXT, createApi, errorFromStatus, errorText, normaliseBaseUrl, type FetchLike } from "../src/lib/api";

type Call = { url: string; init: Parameters<FetchLike>[1] };

function fakeFetch(answer: { status?: number; body?: unknown; type?: string; bytes?: Uint8Array } | Error) {
  const calls: Call[] = [];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    if (answer instanceof Error) throw answer;
    const status = answer.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? answer.type ?? "application/json" : null) },
      json: async () => {
        if (answer.body === undefined) throw new Error("no json");
        return answer.body;
      },
      text: async () => JSON.stringify(answer.body),
      arrayBuffer: async () => (answer.bytes ?? new Uint8Array(0)).buffer as ArrayBuffer,
    };
  };
  return { impl, calls };
}

const report = { id: "r1", at: "t", kind: "flood", lat: 1, lng: 2, status: "accepted", reading: { summary: "s", quotes: [], dropped: [] } };
const body = { kind: "flood" as const, lat: 1, lng: 2, capturedAt: "2026-11-30T00:00:00Z", clientId: "c" };

describe("normaliseBaseUrl", () => {
  it("keeps a full address and removes a trailing slash", () => {
    expect(normaliseBaseUrl(" https://Helios.Example.org/ ")).toBe("https://helios.example.org");
    expect(normaliseBaseUrl("https://x.org/base/")).toBe("https://x.org/base");
  });
  it("adds http for a local network address and https otherwise", () => {
    expect(normaliseBaseUrl("192.168.1.20:3000")).toBe("http://192.168.1.20:3000");
    expect(normaliseBaseUrl("localhost:3000")).toBe("http://localhost:3000");
    expect(normaliseBaseUrl("helios.example.org")).toBe("https://helios.example.org");
  });
  it("refuses things that are not web addresses", () => {
    expect(normaliseBaseUrl("")).toBeNull();
    expect(normaliseBaseUrl("ftp://x.org")).toBeNull();
    expect(normaliseBaseUrl("https://x.org/?a=1")).toBeNull();
    expect(normaliseBaseUrl("not an address")).toBeNull();
  });
});

describe("errorFromStatus", () => {
  it("maps each status family and keeps the server's reason", () => {
    expect(errorFromStatus(404, "whatever")).toMatchObject({ kind: "not_available", message: NOT_AVAILABLE_TEXT, retryable: true });
    expect(errorFromStatus(400, "text required")).toMatchObject({ kind: "rejected", message: "text required", retryable: false });
    expect(errorFromStatus(422, null)).toMatchObject({ kind: "rejected", retryable: false });
    expect(errorFromStatus(413, "photo is too large")).toMatchObject({ kind: "too_large", retryable: false });
    expect(errorFromStatus(429, null)).toMatchObject({ kind: "busy", retryable: true });
    expect(errorFromStatus(401, "This server needs the alerts access key.")).toMatchObject({ kind: "unauthorised", retryable: false });
    expect(errorFromStatus(503, "voice needs Gemini")).toMatchObject({ kind: "server", message: "voice needs Gemini", retryable: true });
  });
});

describe("api client", () => {
  it("posts a report as JSON to the reports route and returns the validated report", async () => {
    const f = fakeFetch({ body: { report } });
    const out = await createApi({ baseUrl: "https://h.example/", fetchImpl: f.impl }).sendReport(body);
    expect(out.id).toBe("r1");
    expect(f.calls[0].url).toBe("https://h.example/api/next/reports");
    expect(f.calls[0].init?.method).toBe("POST");
    expect(f.calls[0].init?.headers?.["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(f.calls[0].init?.body ?? "{}"))).toEqual(body);
  });

  it("says the route is not available on a 404", async () => {
    const f = fakeFetch({ status: 404, body: undefined });
    await expect(createApi({ baseUrl: "https://h.example", fetchImpl: f.impl }).voice({ text: "hi" })).rejects.toMatchObject({ kind: "not_available", message: NOT_AVAILABLE_TEXT });
  });

  it("passes on the server's own error text", async () => {
    const f = fakeFetch({ status: 422, body: { error: "The report could not be read." } });
    await expect(createApi({ baseUrl: "https://h.example", fetchImpl: f.impl }).sendReport(body)).rejects.toMatchObject({ kind: "rejected", status: 422, message: "The report could not be read." });
  });

  it("reports a network failure as offline and retryable", async () => {
    const f = fakeFetch(new TypeError("Network request failed"));
    const err = await createApi({ baseUrl: "https://h.example", fetchImpl: f.impl }).sendReport(body).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ kind: "offline", retryable: true });
  });

  it("gives up after the time limit and says so", async () => {
    const impl: FetchLike = (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const err = await createApi({ baseUrl: "https://h.example", fetchImpl: impl, timeoutMs: 20 }).earth("hat_yai").catch((e) => e);
    expect(err).toMatchObject({ kind: "timeout", retryable: true });
    expect(errorText(err)).toContain("did not answer");
  });

  it("refuses an answer of the wrong shape and names the field", async () => {
    const f = fakeFetch({ body: { report: { ...report, reading: { summary: 5 } } } });
    const err = await createApi({ baseUrl: "https://h.example", fetchImpl: f.impl }).sendReport(body).catch((e) => e);
    expect(err).toMatchObject({ kind: "invalid_response", retryable: false });
    expect(err.message).toContain("report.reading.summary");
  });

  it("refuses to call anything when the address is not valid", async () => {
    const f = fakeFetch({ body: {} });
    await expect(createApi({ baseUrl: "nonsense address", fetchImpl: f.impl }).earth("x")).rejects.toMatchObject({ kind: "bad_address" });
    expect(f.calls).toHaveLength(0);
  });

  it("asks for alerts with the area and role, and sends the access key only as a header", async () => {
    const f = fakeFetch({ body: { alerts: [] } });
    await createApi({ baseUrl: "https://h.example", fetchImpl: f.impl, alertsKey: "k-1" }).alerts("in-572", "officer");
    expect(f.calls[0].url).toBe("https://h.example/api/next/alerts?area=in-572&role=officer");
    expect(f.calls[0].init?.headers?.[ALERTS_KEY_HEADER]).toBe("k-1");
    expect(f.calls[0].url).not.toContain("k-1");
  });

  it("builds the reports query from a rectangle", async () => {
    const f = fakeFetch({ body: { reports: [] } });
    await createApi({ baseUrl: "https://h.example", fetchImpl: f.impl }).reportsIn([100.35, 6.915, 100.56, 7.2], "flood");
    expect(f.calls[0].url).toBe("https://h.example/api/next/reports?bbox=100.35%2C6.915%2C100.56%2C7.2&kind=flood&sinceHours=48");
  });

  it("always asks for the two-reader site check", async () => {
    const single = { result: { verdict: "built", seen: [], reason: "", photoProblems: [] }, importance: "low", importanceReason: "", summary: "", expected: { kindLabel: "k", items: [], photoTip: "" }, disclaimer: "" };
    const f = fakeFetch({ body: single });
    await createApi({ baseUrl: "https://h.example", fetchImpl: f.impl }).siteCheck({ modifier: {}, year: 2026, imageBase64: "AA==", mimeType: "image/jpeg", capture: { capturedAt: "t" } });
    expect(JSON.parse(String(f.calls[0].init?.body ?? "{}")).dual).toBe(true);
  });

  it("returns voice clip bytes and refuses a non-audio answer", async () => {
    const wav = new Uint8Array(100).fill(7);
    const ok = fakeFetch({ type: "audio/wav", bytes: wav });
    expect((await createApi({ baseUrl: "https://h.example", fetchImpl: ok.impl }).speech("hello", "en")).length).toBe(100);
    const bad = fakeFetch({ type: "application/json", body: {} });
    await expect(createApi({ baseUrl: "https://h.example", fetchImpl: bad.impl }).speech("hello", "en")).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("ping returns the status even when the route answers with an error", async () => {
    expect(await createApi({ baseUrl: "https://h.example", fetchImpl: fakeFetch({ status: 404 }).impl }).ping()).toBe(404);
    await expect(createApi({ baseUrl: "https://h.example", fetchImpl: fakeFetch(new Error("down")).impl }).ping()).rejects.toMatchObject({ kind: "offline" });
  });
});
