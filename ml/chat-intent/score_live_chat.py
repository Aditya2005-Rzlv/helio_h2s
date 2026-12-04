"""Score the deployed chat reader (Gemini, with the safety screen in front) on the 188 hard instructions.

    python3 score_live_chat.py https://<web app host> > work/hard_gemini_live.json

Each instruction is sent to POST /api/next/chat exactly as the app sends it (text plus the changes
already on the plan). The answer is scored with the same exact-match rule as every other reader
(common.score). No place list is sent, so place names must be read from the sentence alone.

The expected readings write place names in lower case. This reader keeps the capitals the person
typed, so two scores are reported: `exact` compares text arguments without regard to capitals,
`exactCaseSensitive` compares them as written. Raw answers are kept in work/hard_gemini_live_raw.jsonl.
"""
from __future__ import annotations

import json
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import common


def ask(base: str, row: dict) -> dict:
    body = json.dumps({"text": row["text"], "context": {"changes": row.get("changes") or []}}).encode()
    for attempt in range(3):
        try:
            req = urllib.request.Request(f"{base}/api/next/chat", data=body, headers={"Content-Type": "application/json"})
            t0 = time.time()
            with urllib.request.urlopen(req, timeout=60) as r:
                d = json.loads(r.read())
            return {"calls": d.get("calls") or [], "source": d.get("source"), "screen": (d.get("screen") or {}).get("state"), "ms": round((time.time() - t0) * 1000)}
        except Exception as e:  # noqa: BLE001
            err = str(e)[:120]
            time.sleep(2 + 3 * attempt)
    return {"calls": [], "source": "error", "error": err, "ms": None}


def lower(calls: list) -> list:
    return [{**c, "args": {k: v.lower() if isinstance(v, str) else v for k, v in (c.get("args") or {}).items()}} for c in calls if isinstance(c, dict)]


def main() -> None:
    base = sys.argv[1].rstrip("/")
    rows = common.load_hard()
    with ThreadPoolExecutor(max_workers=3) as pool:
        got = list(pool.map(lambda r: ask(base, r), rows))
    with open("work/hard_gemini_live_raw.jsonl", "w") as f:
        for r, g in zip(rows, got):
            f.write(json.dumps({"id": r.get("id"), "text": r["text"], **g}, ensure_ascii=False) + "\n")
    strict = common.score(rows, [g["calls"] for g in got])
    s = common.score(rows, [lower(g["calls"]) for g in got])
    sources: dict[str, int] = {}
    for g in got:
        sources[str(g["source"])] = sources.get(str(g["source"]), 0) + 1
    ms = sorted(g["ms"] for g in got if g["ms"] is not None)
    json.dump({"reader": "Deployed chat route (Gemini first)", "n": s["n"], "exact": s["exact"], "exactRate": s["exact_rate"], "exactCaseSensitive": strict["exact"], "answeredBy": sources,
               "screen": {k: sum(1 for g in got if g.get("screen") == k) for k in ("clear", "blocked", "skipped")},
               "medianMs": ms[len(ms) // 2] if ms else None, "byCategory": s.get("by_category"), "failures": s["failures"][:200]}, sys.stdout, indent=1)


if __name__ == "__main__":
    main()
