import { BACKOFF_DEFAULTS, MAX_AUTO_ATTEMPTS, backoffMs } from "../src/lib/backoff";
import { EMPTY_QUEUE, MAX_SENT_KEPT, dueItems, filesOf, nextWakeAt, queueCounts, queueReducer, withoutPosition, type QueueItem, type QueueState, type ReportDraft } from "../src/lib/queue";
import type { ServerReport } from "../src/lib/schemas";

const draft: ReportDraft = { kind: "flood", text: "knee deep", lang: "ta", lat: 13.08, lng: 80.27, accuracyM: 12, capturedAt: "2026-11-30T05:00:00Z", photoUri: "file:///outbox/a.jpg", audioUri: "file:///outbox/a.m4a", audioMimeType: "audio/mp4" };
const result: ServerReport = { id: "srv-1", at: "2026-11-30T05:00:05Z", kind: "flood", lat: 13.08, lng: 80.27, status: "accepted", reading: { summary: "Knee-deep water.", quotes: ["knee deep"], dropped: [] } };
const T0 = Date.parse("2026-11-30T05:00:00Z");

const add = (state: QueueState, id: string, now = T0) => queueReducer(state, { type: "enqueue", localId: id, draft, now });
const item = (state: QueueState, id: string) => state.items.find((it) => it.localId === id) as QueueItem;

describe("backoff", () => {
  it("doubles from 5 seconds and stops at 10 minutes", () => {
    expect(backoffMs(1)).toBe(5_000);
    expect(backoffMs(2)).toBe(10_000);
    expect(backoffMs(4)).toBe(40_000);
    expect(backoffMs(20)).toBe(BACKOFF_DEFAULTS.maxMs);
    expect(backoffMs(1000)).toBe(BACKOFF_DEFAULTS.maxMs);
  });
  it("treats zero or negative attempts as the first", () => {
    expect(backoffMs(0)).toBe(5_000);
    expect(backoffMs(-3)).toBe(5_000);
  });
  it("spreads the wait between 75% and 100% when given a random source", () => {
    expect(backoffMs(2, { random: () => 0 })).toBe(7_500);
    expect(backoffMs(2, { random: () => 1 })).toBe(10_000);
    expect(backoffMs(2, { random: () => 5 })).toBe(10_000);
  });
});

describe("report outbox", () => {
  it("queues a new report, newest first, and ignores a repeated id", () => {
    let s = add(EMPTY_QUEUE, "a");
    s = add(s, "b", T0 + 1000);
    s = add(s, "a", T0 + 2000);
    expect(s.items.map((it) => it.localId)).toEqual(["b", "a"]);
    expect(item(s, "a")).toMatchObject({ status: "queued", attempts: 0, hadPhoto: true, hadAudio: true, kind: "flood" });
  });

  it("sends nothing while offline and the oldest first when online", () => {
    let s = add(EMPTY_QUEUE, "a");
    s = add(s, "b", T0 + 1000);
    expect(dueItems(s, T0 + 5000, false)).toEqual([]);
    expect(dueItems(s, T0 + 5000, true).map((it) => it.localId)).toEqual(["a", "b"]);
  });

  it("marks a report as sending, then sent, and drops the draft and the position", () => {
    let s = add(EMPTY_QUEUE, "a");
    s = queueReducer(s, { type: "start", localId: "a" });
    expect(item(s, "a").status).toBe("sending");
    expect(dueItems(s, T0 + 5000, true)).toEqual([]);
    s = queueReducer(s, { type: "succeed", localId: "a", result, now: T0 + 6000 });
    const sent = item(s, "a");
    expect(sent.status).toBe("sent");
    expect(sent.draft).toBeUndefined();
    expect(sent.result?.reading.quotes).toEqual(["knee deep"]);
    expect(JSON.stringify(sent)).not.toContain("13.08");
    expect(filesOf(sent)).toEqual([]);
  });

  it("removes the position from a server report", () => {
    expect(withoutPosition(result)).not.toHaveProperty("lat");
    expect(withoutPosition(result)).toHaveProperty("id", "srv-1");
  });

  it("queues a retryable failure again with a growing wait", () => {
    let s = add(EMPTY_QUEUE, "a");
    s = queueReducer(queueReducer(s, { type: "start", localId: "a" }), { type: "fail", localId: "a", error: "offline", retryable: true, now: T0 });
    expect(item(s, "a")).toMatchObject({ status: "queued", attempts: 1, lastError: "offline", nextAttemptAt: T0 + 5_000 });
    expect(dueItems(s, T0 + 4_999, true)).toEqual([]);
    expect(dueItems(s, T0 + 5_000, true)).toHaveLength(1);
    expect(nextWakeAt(s)).toBe(T0 + 5_000);
    s = queueReducer(queueReducer(s, { type: "start", localId: "a" }), { type: "fail", localId: "a", error: "offline", retryable: true, now: T0 + 5_000 });
    expect(item(s, "a").nextAttemptAt).toBe(T0 + 15_000);
  });

  it("stops at once when the server refused the report itself", () => {
    let s = add(EMPTY_QUEUE, "a");
    s = queueReducer(s, { type: "fail", localId: "a", error: "text too long", retryable: false, now: T0 });
    expect(item(s, "a")).toMatchObject({ status: "failed", canRetry: false, lastError: "text too long" });
    expect(dueItems(s, T0 + 1e9, true)).toEqual([]);
    expect(nextWakeAt(s)).toBeNull();
  });

  it("stops retrying by itself after the attempt limit, and a manual retry queues it again", () => {
    let s = add(EMPTY_QUEUE, "a");
    for (let i = 0; i < MAX_AUTO_ATTEMPTS; i++) s = queueReducer(s, { type: "fail", localId: "a", error: "offline", retryable: true, now: T0 });
    expect(item(s, "a")).toMatchObject({ status: "failed", attempts: MAX_AUTO_ATTEMPTS, canRetry: true });
    s = queueReducer(s, { type: "retry", localId: "a", now: T0 + 99 });
    expect(item(s, "a")).toMatchObject({ status: "queued", nextAttemptAt: T0 + 99 });
    expect(item(s, "a").draft).toBeDefined();
  });

  it("puts a report that was mid-send back in the queue when the app restarts", () => {
    let s = queueReducer(add(EMPTY_QUEUE, "a"), { type: "start", localId: "a" });
    s = queueReducer(EMPTY_QUEUE, { type: "hydrate", items: s.items });
    expect(item(s, "a")).toMatchObject({ status: "queued", nextAttemptAt: 0 });
  });

  it("lists the files of an unsent report so they can be deleted with it", () => {
    const s = add(EMPTY_QUEUE, "a");
    expect(filesOf(item(s, "a"))).toEqual(["file:///outbox/a.jpg", "file:///outbox/a.m4a"]);
    expect(queueReducer(s, { type: "remove", localId: "a" }).items).toEqual([]);
  });

  it("keeps every unsent report but only the newest sent ones", () => {
    let s = EMPTY_QUEUE;
    for (let i = 0; i < MAX_SENT_KEPT + 5; i++) {
      s = add(s, `s${i}`, T0 + i);
      s = queueReducer(s, { type: "succeed", localId: `s${i}`, result, now: T0 + 1000 + i * 1000 });
    }
    s = add(s, "waiting", T0);
    const counts = queueCounts(s);
    expect(counts.sent).toBe(MAX_SENT_KEPT);
    expect(counts.queued).toBe(1);
    expect(s.items.some((it) => it.localId === "s0")).toBe(false);
    expect(s.items.some((it) => it.localId === `s${MAX_SENT_KEPT + 4}`)).toBe(true);
  });

  it("counts reports by state", () => {
    let s = add(add(add(EMPTY_QUEUE, "a"), "b"), "c");
    s = queueReducer(s, { type: "start", localId: "a" });
    s = queueReducer(s, { type: "fail", localId: "b", error: "x", retryable: false, now: T0 });
    expect(queueCounts(s)).toEqual({ queued: 1, sending: 1, sent: 0, failed: 1 });
  });
});
