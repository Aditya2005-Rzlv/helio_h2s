"""Run the golden questions against a deployed engine. Writes evals/results_remote.json.

    python3 evals/run_remote.py https://<engine host>

For each question this checks two things from the service's own answer: that every tool the
question needs was called, and that the guardrail found no number in the answer that is missing
from the tool results. It does not check that a specific figure is mentioned (run_evals.py does,
and needs the engine installed locally).
"""
from __future__ import annotations

import datetime as dt
import json
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent


def ask(base: str, q: str) -> dict:
    req = urllib.request.Request(f"{base}/agent/chat", data=json.dumps({"question": q}).encode(), headers={"Content-Type": "application/json"})
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            out = json.loads(r.read())
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)[:160], "seconds": round(time.time() - t0, 1)}
    out["seconds"] = round(time.time() - t0, 1)
    return out


def main() -> None:
    base = sys.argv[1].rstrip("/")
    items = json.loads((HERE / "golden_questions.json").read_text())["items"]
    rows = []
    for it in items:
        out = ask(base, it["q"])
        calls = sorted({t.get("call") for t in out.get("trace") or [] if t.get("call")})
        guard = out.get("guard")
        rows.append({
            "q": it["q"],
            "answered": bool(out.get("answer")),
            "error": out.get("error"),
            "must_call": it["must_call"],
            "calls": calls,
            "tools_ok": bool(out.get("answer")) and all(c in calls for c in it["must_call"]),
            "guard_ok": None if guard is None else bool(guard.get("ok")),
            "unsupported_numbers": (guard or {}).get("unsupported_numbers", []),
            "flagged_words": (guard or {}).get("overclaims", []),
            "numbers_ok": None if guard is None else not (guard.get("unsupported_numbers") or []),
            "answer": (out.get("answer") or "")[:1200],
            "seconds": out.get("seconds"),
        })
        print(f"{'ok ' if rows[-1]['tools_ok'] else 'MISS'} {rows[-1]['seconds']}s {it['q'][:60]}", file=sys.stderr)
    n = len(rows)
    checked = [r for r in rows if r["guard_ok"] is not None]
    res = {
        "measuredAt": dt.date.today().isoformat(),
        "engine": base,
        "questions": n,
        "answered": sum(r["answered"] for r in rows),
        "tool_routing": sum(r["tools_ok"] for r in rows),
        "guardrail_checked": len(checked),
        "guardrail_pass": sum(1 for r in checked if r["guard_ok"]),
        "numbers_all_traced": sum(1 for r in checked if r["numbers_ok"]),
        "flagged_for_wording": sum(1 for r in checked if r["flagged_words"]),
        "median_seconds": sorted(r["seconds"] for r in rows)[n // 2],
        "rows": rows,
    }
    (HERE / "results_remote.json").write_text(json.dumps(res, indent=1))
    print(json.dumps({k: v for k, v in res.items() if k != "rows"}))


if __name__ == "__main__":
    main()
