import { consultIdFrom, createApi, voterCookieFrom, type FetchLike } from "../src/lib/api";

const view = { id: "a".repeat(24), areaName: "Jurong East", year: 2030, createdAt: "t", expiresAt: "t", closed: false, changes: [], tallies: { voters: 0, changes: [] }, mine: {} };

describe("consultIdFrom", () => {
  it("reads the id from a site link or takes a bare id", () => {
    expect(consultIdFrom("https://helios.example/consult/0123456789abcdef01234567")).toBe("0123456789abcdef01234567");
    expect(consultIdFrom("https://helios.example/consult/0123456789ABCDEF01234567?x=1")).toBe("0123456789abcdef01234567");
    expect(consultIdFrom(" 0123456789abcdef01234567 ")).toBe("0123456789abcdef01234567");
  });
  it("refuses other links", () => {
    expect(consultIdFrom("https://helios.example/check/0123456789abcdef01234567")).toBeNull();
    expect(consultIdFrom("hello")).toBeNull();
  });
});

describe("voterCookieFrom", () => {
  it("keeps only the voter cookie's name and value", () => {
    expect(voterCookieFrom("helios_voter=abc.def; Path=/api/next/consult; HttpOnly; Secure")).toBe("helios_voter=abc.def");
    expect(voterCookieFrom("other=1, helios_voter=x.y; Path=/")).toBe("helios_voter=x.y");
    expect(voterCookieFrom("other=1")).toBeNull();
    expect(voterCookieFrom(null)).toBeNull();
  });
});

describe("vote", () => {
  it("posts the site's vote body, sends the kept cookie and keeps a new one", async () => {
    const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
    let kept: string | null = "helios_voter=old.sig";
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, headers: { get: (n) => (n === "set-cookie" ? "helios_voter=new.sig; Path=/api/next/consult; HttpOnly" : null) }, json: async () => ({ consult: view }), text: async () => "", arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const api = createApi({ baseUrl: "https://helios.example", fetchImpl, voterCookie: { get: () => kept, set: (v) => (kept = v) } });
    await api.vote(view.id, "c1", "support", "  ");
    expect(calls[0].url).toBe(`https://helios.example/api/next/consult/${view.id}`);
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body ?? "{}"))).toEqual({ action: "vote", changeId: "c1", stance: "support" });
    expect(calls[0].init?.headers?.Cookie).toBe("helios_voter=old.sig");
    expect(calls[0].init?.credentials).toBe("include");
    expect(kept).toBe("helios_voter=new.sig");
  });
});
