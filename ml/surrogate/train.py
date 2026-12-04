"""Train the fast model that stands in for the scenario engine when ranking options.

Run (from this folder):
    uv venv --python 3.11 && uv pip install scikit-learn pandas numpy
    .venv/bin/python train.py

Input:  work/runs.jsonl, work/meta.json, work/plans_sample.json
        (written by web/scripts/gen-surrogate-runs.ts from the engine's own runs)
Output: model_card.json                       held-out figures, all measured here
        fixture.json                          rows and predictions for the TypeScript check
        ../../web/data/next/surrogate.json   the trees, the area table and the error figures

One gradient-boosted regressor per metric. Each predicts the plan's change against the same years
with no plan (heat index points cut, tonnes of CO2 avoided). 80% of the sampled plans train the
models; every figure in the model card comes from the other 20%, or from the search sets, which
are never trained on.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import time
from pathlib import Path

import numpy as np
from scipy.stats import spearmanr
from sklearn.ensemble import GradientBoostingRegressor
from sklearn.inspection import permutation_importance
from sklearn.metrics import mean_absolute_error, r2_score

HERE = Path(__file__).resolve().parent
WORK = HERE / "work"
OUT_MODEL = HERE.parent.parent / "web" / "data" / "next" / "surrogate.json"

UNITS = {"heat": "index points", "heat_decade": "index points", "co2": "tonnes"}
SEED = 7


def load():
    meta = json.loads((WORK / "meta.json").read_text())
    rows = [json.loads(line) for line in (WORK / "runs.jsonl").read_text().splitlines() if line.strip()]
    return meta, rows


def fit(X, y, trees, depth):
    model = GradientBoostingRegressor(
        n_estimators=trees, max_depth=depth, learning_rate=0.06, subsample=0.8, min_samples_leaf=2, random_state=SEED
    )
    return model.fit(X, y)


def top5_hit_rate(truth, pred, rng, draws=2000, pool=50, keep=5):
    """Share of draws where the model's five best of 50 held-out plans include the engine's best."""
    hits = 0
    for _ in range(draws):
        idx = rng.choice(len(truth), size=pool, replace=False)
        best = idx[np.argmax(truth[idx])]
        hits += best in idx[np.argsort(-pred[idx])[:keep]]
    return hits / draws


def score(truth, pred, rng):
    err = np.abs(truth - pred)
    return {
        "r2": round(float(r2_score(truth, pred)), 4),
        "mae": round(float(mean_absolute_error(truth, pred)), 3),
        "p90AbsError": round(float(np.quantile(err, 0.9)), 3),
        "rankCorrelation": round(float(spearmanr(truth, pred).statistic), 4),
        "top5Of50HitRate": round(top5_hit_rate(truth, pred, rng), 4),
    }


def subset_score(truth, pred):
    """Fit on a slice of the held-out plans. `bias` is the mean of modelled minus engine."""
    return {
        "plans": int(len(truth)),
        "r2": round(float(r2_score(truth, pred)), 4),
        "mae": round(float(mean_absolute_error(truth, pred)), 3),
        "p90AbsError": round(float(np.quantile(np.abs(truth - pred), 0.9)), 3),
        "bias": round(float(np.mean(pred - truth)), 3),
        "rankCorrelation": round(float(spearmanr(truth, pred).statistic), 4),
    }


def search_sets(rows, models, metrics):
    """Each set is a plan and that plan with each candidate added: does the model pick the same next change?"""
    groups: dict[int, list[dict]] = {}
    for r in rows:
        groups.setdefault(r["group"], []).append(r)
    out = {}
    for m in metrics:
        top1 = top3 = top1_usd = top3_usd = 0
        rhos, regrets, used = [], [], 0
        for g in groups.values():
            base = next(r for r in g if r["cand"] is None)
            sibs = [r for r in g if r["cand"] is not None]
            if len(sibs) < 4:
                continue
            pred_base = models[m].predict(np.array([base["x"]]))[0]
            pred = models[m].predict(np.array([r["x"] for r in sibs])) - pred_base
            true = np.array([r["y"][m] for r in sibs]) - base["y"][m]
            cost = np.array([max(1.0, r["cost"]) for r in sibs])
            if np.ptp(true) < 1e-9:
                continue
            used += 1
            order = np.argsort(-pred)
            best = int(np.argmax(true))
            top1 += best == order[0]
            top3 += best in order[:3]
            regrets.append(float((true[best] - true[order[0]]) / max(1e-9, abs(true[best]))))
            order_usd = np.argsort(-(pred / cost))
            best_usd = int(np.argmax(true / cost))
            top1_usd += best_usd == order_usd[0]
            top3_usd += best_usd in order_usd[:3]
            rhos.append(float(spearmanr(true, pred).statistic))
        out[m] = {
            "sets": used,
            "candidatesPerSet": round(float(np.mean([len(g) - 1 for g in groups.values()])), 1),
            "top1HitRate": round(top1 / used, 4),
            "top3HitRate": round(top3 / used, 4),
            "top1HitRatePerDollar": round(top1_usd / used, 4),
            "top3HitRatePerDollar": round(top3_usd / used, 4),
            "meanRankCorrelation": round(float(np.nanmean(rhos)), 4),
            "meanShortfallOfTopPickPct": round(100 * float(np.mean(regrets)), 2),
        }
    return out


def floor32(t: float) -> np.float32:
    """Largest float32 not above t. The trees compare float32 inputs, so this keeps every split identical."""
    f = np.float32(t)
    return np.nextafter(f, np.float32(-np.inf)) if float(f) > t else f


def export_trees(model) -> str:
    """Flat pre-order arrays: feature (-1 for a leaf), threshold or leaf value, right-child index; left child is the next node."""
    lr = model.learning_rate
    feat, val, right, roots = [], [], [], []
    for est in model.estimators_[:, 0]:
        t = est.tree_
        roots.append(len(feat))

        def walk(node: int) -> None:
            me = len(feat)
            if t.children_left[node] == -1:
                feat.append(-1)
                val.append("%.10g" % (lr * t.value[node][0][0]))
                right.append(0)
                return
            feat.append(int(t.feature[node]))
            val.append(str(floor32(float(t.threshold[node]))))
            right.append(0)
            walk(int(t.children_left[node]))
            right[me] = len(feat)
            walk(int(t.children_right[node]))

        walk(0)
    base = float(model.init_.constant_[0][0])
    return '{"base":%r,"roots":%s,"f":%s,"v":[%s],"r":%s}' % (
        base, json.dumps(roots, separators=(",", ":")), json.dumps(feat, separators=(",", ":")), ",".join(val), json.dumps(right, separators=(",", ":")),
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--trees", type=int, default=300)
    ap.add_argument("--depth", type=int, default=4)
    ap.add_argument("--ref-trees", type=int, default=900, help="larger model, trained only to measure what the size cap costs")
    ap.add_argument("--ref-depth", type=int, default=6)
    args = ap.parse_args()

    meta, rows = load()
    names, metrics = meta["featureNames"], meta["metrics"]
    random_rows = [r for r in rows if r["set"] == "random"]
    group_rows = [r for r in rows if r["set"] == "group"]

    rng = np.random.default_rng(SEED)
    order = rng.permutation(len(random_rows))
    n_test = round(0.2 * len(random_rows))
    test_idx, train_idx = order[:n_test], order[n_test:]
    X = np.array([r["x"] for r in random_rows], dtype=np.float64)
    Y = {m: np.array([r["y"][m] for r in random_rows], dtype=np.float64) for m in metrics}

    # A new road has no effect the engine models, so plans holding one are scored on their own.
    road = X[test_idx][:, names.index("n_new_road")] > 0 if "n_new_road" in names else np.zeros(len(test_idx), dtype=bool)
    by_road = {"withNewRoad": {}, "withoutNewRoad": {}}
    models, held_out, cap_cost, importance = {}, {}, {}, {}
    t0 = time.time()
    for m in metrics:
        models[m] = fit(X[train_idx], Y[m][train_idx], args.trees, args.depth)
        pred = models[m].predict(X[test_idx])
        held_out[m] = {"unit": UNITS[m], **score(Y[m][test_idx], pred, np.random.default_rng(SEED)),
                       "targetMean": round(float(Y[m][test_idx].mean()), 2), "targetStd": round(float(Y[m][test_idx].std()), 2)}
        if road.sum() >= 10:
            by_road["withNewRoad"][m] = subset_score(Y[m][test_idx][road], pred[road])
            by_road["withoutNewRoad"][m] = subset_score(Y[m][test_idx][~road], pred[~road])
        ref = fit(X[train_idx], Y[m][train_idx], args.ref_trees, args.ref_depth)
        ref_pred = ref.predict(X[test_idx])
        cap_cost[m] = {
            "shippedR2": held_out[m]["r2"], "largerR2": round(float(r2_score(Y[m][test_idx], ref_pred)), 4),
            "shippedMae": held_out[m]["mae"], "largerMae": round(float(mean_absolute_error(Y[m][test_idx], ref_pred)), 3),
        }
        pi = permutation_importance(models[m], X[test_idx], Y[m][test_idx], n_repeats=10, random_state=SEED, scoring="r2")
        top = np.argsort(-pi.importances_mean)[:8]
        importance[m] = [{"feature": names[i], "r2Drop": round(float(pi.importances_mean[i]), 4)} for i in top if pi.importances_mean[i] > 0]
    train_seconds = round(time.time() - t0, 1)

    search = search_sets(group_rows, models, metrics) if group_rows else {}

    # ---- Model file for the browser ----
    trained_at = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    head = {
        "version": 1,
        "trainedAt": trained_at,
        "scope": meta["scope"],
        "trainingPlans": int(len(train_idx)),
        "heldOutPlans": int(len(test_idx)),
        "featureNames": names,
        "metrics": {m: {"unit": UNITS[m], "mae": held_out[m]["mae"], "p90AbsError": held_out[m]["p90AbsError"], "r2": held_out[m]["r2"]} for m in metrics},
        "shockPresets": meta["shockPresets"],
        "baselines": meta["baselines"],
        "area": meta["areaTable"],
    }
    body = json.dumps(head, separators=(",", ":"))
    trees = ",".join('"%s":%s' % (m, export_trees(models[m])) for m in metrics)
    OUT_MODEL.parent.mkdir(parents=True, exist_ok=True)
    OUT_MODEL.write_text(body[:-1] + ',"models":{' + trees + "}}\n")
    json.loads(OUT_MODEL.read_text())
    size_bytes = OUT_MODEL.stat().st_size

    # ---- Fixture for the TypeScript check ----
    fx_rows = [random_rows[i] for i in test_idx[:200]]
    fx_pred = {m: models[m].predict(np.array([r["x"] for r in fx_rows])).tolist() for m in metrics}
    plans = json.loads((WORK / "plans_sample.json").read_text())
    plan_pred = {m: models[m].predict(np.array([p["x"] for p in plans])).tolist() for m in metrics}
    fixture = {
        "note": "Rows held out of training, with the Python model's predictions. Used by web/scripts/verify-next-surrogate.ts.",
        "featureNames": names,
        "rows": [{"id": r["id"], "x": r["x"], "engine": r["y"], "python": {m: fx_pred[m][i] for m in metrics}} for i, r in enumerate(fx_rows)],
        "plans": [{"id": p["id"], "modifiers": p["modifiers"], "shocks": p["shocks"], "x": p["x"], "engine": p["y"], "python": {m: plan_pred[m][i] for m in metrics}} for i, p in enumerate(plans)],
    }
    (HERE / "fixture.json").write_text(json.dumps(fixture, separators=(",", ":")) + "\n")

    card = {
        "name": "HELIOS fast scenario model",
        "purpose": "Orders candidate changes before the engine is run. The engine still gives every final figure.",
        "trainedAt": trained_at,
        "label": "Every figure below is measured: computed by train.py on engine runs the models were not trained on.",
        "scope": {**meta["scope"], "note": "One area, one policy pathway, one EV setting, preset shocks at their default years, none to two at a time. Outside this the model is untested."},
        "data": {
            "source": "web/scripts/gen-surrogate-runs.ts (the engine called directly)",
            "generatedAt": meta["generatedAt"], "seed": meta["seed"],
            "sampledPlans": len(random_rows), "trainingPlans": int(len(train_idx)), "heldOutPlans": int(len(test_idx)),
            "searchSets": meta["counts"]["searchSets"], "searchSetRuns": len(group_rows),
            "engineRuns": meta["counts"]["engineRuns"], "engineMsPerRun": meta["engineMsPerRun"], "generationSeconds": meta["wallSeconds"],
        },
        "model": {
            "type": "sklearn GradientBoostingRegressor, one per metric", "trees": args.trees, "maxDepth": args.depth, "learningRate": 0.06, "subsample": 0.8,
            "features": len(names), "target": "change against the same years with no plan (index points cut, tonnes avoided)",
            "fileBytes": size_bytes, "trainSeconds": train_seconds,
        },
        "heldOut": {"label": "measured", "plans": int(len(test_idx)), "top5Of50": "2,000 draws of 50 held-out plans; chance is 0.10", "metrics": held_out},
        "heldOutByNewRoad": {"label": "measured", "what": "The same held-out plans, split by whether the plan holds a new road. A new road changes none of the three figures in the engine (its construction carbon is counted in net CO2, which this model does not predict), so the model has to learn to ignore it.", "trainingPlansWithNewRoad": int((X[train_idx][:, names.index("n_new_road")] > 0).sum()) if "n_new_road" in names else 0, **by_road},
        "searchSets": {"label": "measured", "what": "A starting plan plus each usable candidate in turn, never trained on. The model ranks the candidates by modelled gain; the engine's gains are the truth. Per-dollar rows rank by gain over cost, as the search does.", "metrics": search},
        "sizeCapCost": {"label": "measured", "what": f"Held-out fit of the shipped model against a larger one ({args.ref_trees} trees, depth {args.ref_depth}) that is not shipped.", "metrics": cap_cost},
        "permutationImportance": {"label": "measured", "what": "Drop in held-out R2 when one feature is shuffled (10 repeats). Top features per metric.", "metrics": importance},
    }
    (HERE / "model_card.json").write_text(json.dumps(card, indent=2) + "\n")

    print(f"trained on {len(train_idx)} plans, held out {len(test_idx)}; model file {size_bytes / 1e6:.2f} MB; {train_seconds}s")
    print(f"{'metric':12} {'R2':>7} {'MAE':>9} {'p90':>9} {'rank':>7} {'top5/50':>8}   larger model R2 / MAE")
    for m in metrics:
        h, c = held_out[m], cap_cost[m]
        print(f"{m:12} {h['r2']:7.4f} {h['mae']:9.3f} {h['p90AbsError']:9.3f} {h['rankCorrelation']:7.4f} {h['top5Of50HitRate']:8.4f}   {c['largerR2']:.4f} / {c['largerMae']:.3f}   (mean {h['targetMean']}, sd {h['targetStd']} {h['unit']})")
    for m in metrics:
        if m in by_road["withNewRoad"]:
            print(f"new road {m}: with {by_road['withNewRoad'][m]}  without {by_road['withoutNewRoad'][m]}")
    for m in metrics:
        if m in search:
            print(f"search sets {m}: {search[m]}")
    for m in metrics:
        print(f"importance {m}: " + ", ".join(f"{i['feature']} {i['r2Drop']}" for i in importance[m][:5]))


if __name__ == "__main__":
    main()
