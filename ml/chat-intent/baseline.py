"""Classic baseline for the plan chat: TF-IDF + logistic regression choose the tool, the change
kind and the event; rules fill the other arguments (see intent_core.py).

Trains on data/train.jsonl, scores on the 72 held-out instructions with the rule from
web/scripts/verify-next-chat.ts (re-implemented in common.py), compares with the keyword
reader, then exports a pruned model for the browser:
  web/data/next/intent_baseline.json   (read by web/lib/next/intentBaseline.ts)

Run:  .venv/bin/python baseline.py [--features 1500] [--no-keyword]
"""
from __future__ import annotations

import argparse
import datetime
import json
import re
import statistics
import subprocess
import time

import numpy as np
from sklearn.feature_extraction import DictVectorizer
from sklearn.feature_extraction.text import TfidfTransformer
from sklearn.linear_model import LogisticRegression

from common import DATA_DIR, FRONTEND, WORK_DIR, keyword_predictions, load_eval, load_vocab, print_score, score
from intent_core import RULES, Predictor

EXPORT_PATH = FRONTEND / "data" / "next" / "intent_baseline.json"
SCALE = 100  # weights are stored as integers: weight * SCALE


def skeleton(vocab: dict) -> dict:
    return {"rules": RULES, "kindWords": vocab["kindWords"], "kindCaps": vocab["kindCaps"], "defaultShape": vocab["defaultShape"], "models": {}}


def clause_rows(rows: list[dict], p: Predictor) -> tuple[list[dict], int]:
    """Pair each clause with its call. Rows where the clause count and call count differ are
    skipped (the splitter is a rule and does not always agree with the labels)."""
    out, skipped = [], 0
    for r in rows:
        clauses = p.split(r["instruction"])
        calls = r["calls"]
        if not calls and len(clauses) == 1:
            out.append({"counts": p.features(clauses[0], r["changes"]), "tool": "none"})
        elif calls and len(clauses) == len(calls):
            for c, call in zip(clauses, calls):
                a = call["args"]
                out.append({"counts": p.features(c, r["changes"]), "tool": call["name"], "kind": a.get("kind"), "shock": a.get("type") if call["name"] in ("add_shock", "remove_shock") else None})
        else:
            skipped += 1
    return out, skipped


def fit(rows: list[dict], target: str, keep: int | None, C: float) -> dict:
    """One linear model. With `keep`, fit once on everything, keep the features with the largest
    weights, and fit again on those alone."""
    rows = [r for r in rows if r.get(target)]
    y = [r[target] for r in rows]

    def once(feature_filter):
        dicts = [{k: v for k, v in r["counts"].items() if feature_filter is None or k in feature_filter} for r in rows]
        dv = DictVectorizer(sparse=True)
        X = dv.fit_transform(dicts)
        if feature_filter is None:  # drop features seen in one clause only
            df = np.asarray((X > 0).sum(axis=0)).ravel()
            names = [n for n, d in zip(dv.get_feature_names_out(), df) if d >= 2]
            return once(set(names))
        tf = TfidfTransformer(sublinear_tf=True)
        Xt = tf.fit_transform(X)
        lr = LogisticRegression(C=C, max_iter=3000)
        lr.fit(Xt, y)
        return dv, tf, lr

    dv, tf, lr = once(None)
    n_full = len(dv.get_feature_names_out())
    if keep and keep < n_full:
        strength = np.abs(lr.coef_).max(axis=0) * tf.idf_
        top = np.argsort(-strength)[:keep]
        names = dv.get_feature_names_out()
        dv, tf, lr = once({names[i] for i in top})
    coef, bias = lr.coef_, lr.intercept_
    if coef.shape[0] == 1:  # two classes: sklearn keeps one row
        coef, bias = np.vstack([-coef[0], coef[0]]), np.array([-bias[0], bias[0]])
    return {
        "classes": [str(c) for c in lr.classes_],
        "features": [str(n) for n in dv.get_feature_names_out()],
        "idf": [round(float(v), 4) for v in tf.idf_],
        "weights": [[int(round(float(w) * SCALE)) for w in row] for row in coef],
        "bias": [round(float(b), 4) for b in bias],
        "scale": SCALE,
        "trainedOn": len(rows),
        "featuresBeforePruning": n_full,
    }


def build(vocab: dict, rows: list[dict], keep: dict[str, int | None]) -> dict:
    model = skeleton(vocab)
    model["models"] = {"tool": fit(rows, "tool", keep["tool"], 20.0), "kind": fit(rows, "kind", keep["kind"], 20.0), "shock": fit(rows, "shock", keep["shock"], 20.0)}
    return model


def predict_all(p: Predictor, cases: list[dict], text_key: str) -> list[list[dict]]:
    return [p.predict(c[text_key], c.get("changes") or []) for c in cases]


def median_ms(p: Predictor, cases: list[dict], repeats: int = 30) -> float:
    times = []
    for _ in range(repeats):
        for c in cases:
            t = time.perf_counter()
            p.predict(c["text"], c.get("changes") or [])
            times.append((time.perf_counter() - t) * 1000)
    return statistics.median(times)


def keyword_on_test() -> tuple[int, int] | None:
    """Run the app's own check script and read the keyword reader's score from its output."""
    try:
        out = subprocess.run(["npx", "tsx", "scripts/verify-next-chat.ts"], cwd=FRONTEND, capture_output=True, text=True, timeout=300).stdout
    except Exception as e:  # noqa: BLE001
        print(f"could not run verify-next-chat.ts: {e}")
        return None
    m = re.search(r"Keyword reader: (\d+)/(\d+)", out)
    return (int(m.group(1)), int(m.group(2))) if m else None


def as_cases(rows: list[dict]) -> list[dict]:
    return [{"text": r["instruction"], "changes": r["changes"], "expect": r["calls"]} for r in rows]


def brief(s: dict) -> dict:
    return {"exact": s["exact"], "n": s["n"], "byTool": {k: f"{v[0]}/{v[1]}" for k, v in sorted(s["by_tool"].items())}, "byArgument": {k: f"{v[0]}/{v[1]}" for k, v in sorted(s["by_arg"].items())}}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--features", type=int, default=1500, help="features kept per model in the exported file")
    ap.add_argument("--no-keyword", action="store_true", help="skip the keyword-reader comparison (needs node)")
    ap.add_argument("--no-export", action="store_true")
    a = ap.parse_args()

    vocab = load_vocab()
    read = lambda n: [json.loads(l) for l in open(DATA_DIR / f"{n}.jsonl")]
    train, val = read("train"), read("val")
    test = load_eval()
    val_cases = as_cases(val)

    base = Predictor(skeleton(vocab))
    t0 = time.perf_counter()
    rows, skipped = clause_rows(train, base)
    print(f"train: {len(train)} instructions -> {len(rows)} clauses ({skipped} instructions skipped: clause count did not match call count)")

    full = build(vocab, rows, {"tool": None, "kind": None, "shock": None})
    pruned = build(vocab, rows, {"tool": a.features, "kind": a.features, "shock": min(a.features, 300)})
    print(f"fitted in {time.perf_counter() - t0:.1f} s")
    size = lambda m: len(json.dumps(m, separators=(",", ":"), ensure_ascii=False).encode())
    for name, m in (("full", full), ("pruned", pruned)):
        print(f"  {name}: " + ", ".join(f"{k} {len(v['features'])} features x {len(v['classes'])} classes" for k, v in m["models"].items()) + f"; {size(m) / 1024:.0f} KB as JSON")

    results = {}
    for name, m in (("full", full), ("pruned", pruned)):
        p = Predictor(json.loads(json.dumps(m)))  # score the exported form, integer weights included
        results[name] = {"test": score(test, predict_all(p, test, "text")), "val": score(val_cases, predict_all(p, val_cases, "text")), "ms": median_ms(p, test)}
        print_score(f"Baseline ({name}) on the 72 held-out instructions", results[name]["test"], show_failures=30)
        print_score(f"Baseline ({name}) on synthetic validation", results[name]["val"], show_failures=0)
        print(f"  median prediction time (Python, 72 held-out instructions x 30): {results[name]['ms']:.3f} ms")
    typo = [c for c, r in zip(val_cases, val) if r["typos"]]
    clean = [c for c, r in zip(val_cases, val) if not r["typos"]]
    pp = Predictor(json.loads(json.dumps(pruned)))
    s_typo, s_clean = score(typo, predict_all(pp, typo, "text")), score(clean, predict_all(pp, clean, "text"))
    print(f"\nBaseline (pruned) on validation with typos: {s_typo['exact']}/{s_typo['n']}; without: {s_clean['exact']}/{s_clean['n']}")

    kw = {}
    if not a.no_keyword:
        kt = keyword_on_test()
        if kt:
            print(f"\nKeyword reader on the 72 held-out instructions (from verify-next-chat.ts): {kt[0]}/{kt[1]}")
            kw["test"] = {"exact": kt[0], "n": kt[1]}
        kp = keyword_predictions(test, "test")
        if kp:
            print_score("Keyword reader on the 72 held-out instructions (scored here by the Python port)", score(test, kp))
        kv = keyword_predictions(val_cases, "val")
        if kv:
            sv = score(val_cases, kv)
            print_score("Keyword reader on synthetic validation", sv)
            kt2, kc2 = score(typo, [k for k, r in zip(kv, val) if r["typos"]]), score(clean, [k for k, r in zip(kv, val) if not r["typos"]])
            print(f"  with typos: {kt2['exact']}/{kt2['n']}; without: {kc2['exact']}/{kc2['n']}")
            kw["val"] = {"exact": sv["exact"], "n": sv["n"], "withTypos": f"{kt2['exact']}/{kt2['n']}", "withoutTypos": f"{kc2['exact']}/{kc2['n']}"}

    if a.no_export:
        return
    out = dict(pruned)
    out["about"] = {
        "what": "Classic baseline for the plan chat: TF-IDF + logistic regression pick the tool, change kind and event; rules fill the other arguments.",
        "trainedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "trainedBy": "ml/chat-intent/baseline.py",
        "trainingData": f"{len(train)} synthetic instructions ({len(rows)} clauses); see ml/chat-intent/DATASET_CARD.md",
        "measured": {
            "heldOut72": brief(results["pruned"]["test"]),
            "heldOut72BeforePruning": {"exact": results["full"]["test"]["exact"], "n": results["full"]["test"]["n"]},
            "syntheticValidation": {"exact": results["pruned"]["val"]["exact"], "n": results["pruned"]["val"]["n"], "beforePruning": results["full"]["val"]["exact"]},
            "keywordReader": kw,
        },
    }
    # What Python predicts for each labelled instruction, in file order: the TypeScript check
    # compares its own predictions with these.
    out["parity"] = predict_all(pp, test, "text")
    EXPORT_PATH.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    WORK_DIR.mkdir(exist_ok=True)
    with open(WORK_DIR / "val_predictions.jsonl", "w") as f:
        for c, calls in zip(val_cases, predict_all(pp, val_cases, "text")):
            f.write(json.dumps({"text": c["text"], "changes": c["changes"], "calls": calls}, ensure_ascii=False) + "\n")
    (WORK_DIR / "baseline_full.json").write_text(json.dumps(full, separators=(",", ":"), ensure_ascii=False))
    print(f"\nexported {EXPORT_PATH} ({EXPORT_PATH.stat().st_size / 1024:.0f} KB); wrote work/val_predictions.jsonl for the TypeScript parity check")


if __name__ == "__main__":
    main()
