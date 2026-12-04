"""Does a 10 m satellite view separate roofs listed with solar from roofs listed without?

Run (from this folder):
    .venv/bin/python -I train.py

Reads work/features.json and writes model_card.json. The question is a state question ("is there
solar on this roof"), because the labels carry no install date; see README.md.

Protocol, fixed before any score was read:
    model       logistic regression on standardised features, classes weighted by frequency.
    reference   random forest on the same features (scored only).
    hold-out    spatial blocks: roofs are grouped by BLOCK_M grid cell and whole cells are held out
                (5 folds, stratified by label). Repeated over REPEATS fold assignments.
    score       area under the ROC curve (AUC) of the pooled held-out scores, averaged over repeats;
                0.5 is chance. Balanced accuracy at probability 0.5 alongside.
    chance      the same procedure with the labels shuffled, PERMUTATIONS times.
    control     roof size alone (log of the pixel count). The listing covers large commercial and
                institutional buildings, and larger ones report solar more often, so a spectral
                model has to beat size to show it sees anything on the roof.
    pass rule   the best spectral feature set must reach AUC >= MIN_AUC, exceed the 95th percentile
                of the shuffled-label AUCs, and beat the size control by >= MIN_GAIN_OVER_SIZE.

Added after the first run, which passed the rule above with the 2021 state features: two further
controls that can only make the rule stricter. "building type" is the listing's category (office,
retail, ...), no imagery at all. "surroundings 2021" is the state features computed on the pixels
around the roof instead of on it. "state 2018" is the roof three years before the listing. If the
surroundings or the type score as well as the roof, the score is not evidence about the roof.
A bootstrap over whole spatial blocks gives 90% intervals for the AUC and for its lead over each
control; with this few roofs with solar, the point estimates alone decide nothing, so the lead
over every control must stay above zero across that interval for the study to pass.
"""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import balanced_accuracy_score, roc_auc_score
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

HERE = Path(__file__).resolve().parent
BLOCK_M = 3000
FOLDS = 5
REPEATS = 20
PERMUTATIONS = 200
BOOTSTRAP = 2000
MIN_AUC = 0.70
MIN_GAIN_OVER_SIZE = 0.05


def logistic():
    return make_pipeline(StandardScaler(), LogisticRegression(C=1.0, class_weight="balanced", max_iter=2000))


def forest():
    return RandomForestClassifier(n_estimators=300, min_samples_leaf=3, class_weight="balanced", random_state=0, n_jobs=1)


def held_out_scores(make, X, y, groups, seed):
    out = np.full(len(y), np.nan)
    for train, test in StratifiedGroupKFold(n_splits=FOLDS, shuffle=True, random_state=seed).split(X, y, groups):
        out[test] = make().fit(X[train], y[train]).predict_proba(X[test])[:, 1]
    return out


def evaluate(make, X, y, groups, repeats=REPEATS):
    aucs, bals, hits, alarms = [], [], 0, 0
    for seed in range(repeats):
        p = held_out_scores(make, X, y, groups, seed)
        aucs.append(roc_auc_score(y, p))
        bals.append(balanced_accuracy_score(y, p >= 0.5))
        hits += int(((p >= 0.5) & (y == 1)).sum())
        alarms += int(((p >= 0.5) & (y == 0)).sum())
    return {"auc": round(float(np.mean(aucs)), 4), "aucMin": round(float(np.min(aucs)), 4), "aucMax": round(float(np.max(aucs)), 4),
            "balancedAccuracy": round(float(np.mean(bals)), 4),
            "recall": round(hits / (repeats * int(y.sum())), 4), "precision": round(hits / max(1, hits + alarms), 4)}


def block_bootstrap(y, groups, scores: dict, draws=BOOTSTRAP):
    """90% intervals from resampling whole spatial blocks: AUC of each score, and the first score's AUC minus each other's."""
    names = list(scores)
    members = [np.flatnonzero(groups == g) for g in sorted(set(groups))]
    rng = np.random.default_rng(1)
    aucs = {n: [] for n in names}
    while len(aucs[names[0]]) < draws:
        idx = np.concatenate([members[i] for i in rng.integers(0, len(members), len(members))])
        if 0 < y[idx].sum() < len(idx):
            for n in names:
                aucs[n].append(roc_auc_score(y[idx], scores[n][idx]))
    aucs = {n: np.array(v) for n, v in aucs.items()}
    ci = lambda v: [round(float(q), 4) for q in np.percentile(v, [5, 95])]
    return {"aucCi90": {n: ci(aucs[n]) for n in names},
            "gainCi90": {n: ci(aucs[names[0]] - aucs[n]) for n in names[1:]},
            "shareOfDrawsAhead": {n: round(float((aucs[names[0]] > aucs[n]).mean()), 4) for n in names[1:]}}


def main() -> None:
    spec = json.loads((HERE / "work" / "features.json").read_text())
    rows = spec["rows"]
    y = np.array([r["solar"] for r in rows], dtype=int)
    groups = np.array([f"{int(r['x'] // BLOCK_M)}_{int(r['y'] // BLOCK_M)}" for r in rows])
    col = lambda names: np.array([[r["features"][k] for k in names] for r in rows])
    size = np.log(np.array([[r["pixels"]] for r in rows], dtype=float))
    kinds = sorted({r["type"] for r in rows})
    sets = {
        "size": size,
        "building type": np.array([[float(r["type"] == k) for k in kinds] for r in rows]),
        "surroundings 2021": col([f"ring_{k}" for k in spec["state"]]),
        "state 2018": col([f"before_{k}" for k in spec["state"]]),
        "state": col(spec["state"]),
        "change": col(spec["change"]),
        "state+change": col(spec["state"] + spec["change"]),
        "state+change+size": np.hstack([col(spec["state"] + spec["change"]), size]),
    }

    results = {name: {"logistic": evaluate(logistic, X, y, groups), "forest": evaluate(forest, X, y, groups, repeats=5)} for name, X in sets.items()}
    spectral = ("state", "change", "state+change")
    best = max(spectral, key=lambda n: results[n]["logistic"]["auc"])

    rng = np.random.default_rng(0)
    null = np.array([roc_auc_score(ys, held_out_scores(logistic, sets[best], ys, groups, i))
                     for i, ys in enumerate(rng.permutation(y) for _ in range(PERMUTATIONS))])
    best_auc, size_auc = results[best]["logistic"]["auc"], results["size"]["logistic"]["auc"]
    null95 = float(np.percentile(null, 95))
    control_names = ("size", "building type", "surroundings 2021")
    controls = {n: results[n]["logistic"]["auc"] for n in control_names}
    mean_scores = lambda n: np.mean([held_out_scores(logistic, sets[n], y, groups, seed) for seed in range(REPEATS)], axis=0)
    boot = block_bootstrap(y, groups, {n: mean_scores(n) for n in (best,) + control_names})
    checks = {
        f"AUC >= {MIN_AUC}": bool(best_auc >= MIN_AUC),
        "above the 95th percentile of shuffled labels": bool(best_auc > null95),
        f"beats roof size alone by >= {MIN_GAIN_OVER_SIZE}": bool(best_auc - size_auc >= MIN_GAIN_OVER_SIZE),
        f"beats every control (size, building type, surroundings) by >= {MIN_GAIN_OVER_SIZE}": bool(best_auc - max(controls.values()) >= MIN_GAIN_OVER_SIZE),
        "lead over every control stays above zero across the 90% block-bootstrap interval": bool(min(lo for lo, _ in boot["gainCi90"].values()) > 0),
    }

    card = {
        "name": "HELIOS roof state from Sentinel-2 (feasibility study)",
        "purpose": "Measures whether 10 m satellite reflectance separates roofs listed with solar from roofs listed without, as a precondition for a before/after roof-change check.",
        "builtAt": dt.date.today().isoformat(),
        "label": "Every figure below is measured: computed by train.py on the matched roofs and the fetched scenes.",
        "data": {
            "labels": "solar_pv flag, BCA Listing of Building Energy Performance Data 2020 (state only: no install date, capacity or roof share)",
            "outlines": "OpenStreetMap building polygons in the repo",
            "imagery": "Sentinel-2 L2A Collection 1, tile 48NUG; 2 scenes from 2018 and 2 from 2021; see SOURCES.md",
            "pixelSizeM": 10,
            "roofs": len(rows), "withSolar": int(y.sum()), "withoutSolar": int((1 - y).sum()),
            "matchedRoofs": spec["matchedRoofs"], "droppedAtFeatures": spec["dropped"],
            "pixelsPerRoofQuartiles": [int(v) for v in np.percentile([r["pixels"] for r in rows], [0, 25, 50, 75, 100])],
            "spatialBlocks": int(len(set(groups))), "blocksWithSolar": int(len(set(groups[y == 1]))),
        },
        "method": {"blockM": BLOCK_M, "folds": FOLDS, "repeats": REPEATS, "permutations": PERMUTATIONS,
                   "stateFeatures": spec["state"], "changeFeatures": spec["change"],
                   "passRule": {"minAuc": MIN_AUC, "minGainOverSize": MIN_GAIN_OVER_SIZE, "aboveShuffled95": True}},
        "results": results,
        "bestSpectralSet": best,
        "controls": controls,
        "blockBootstrap": {"draws": BOOTSTRAP, "of": best, **boot},
        "shuffledLabels": {"featureSet": best, "aucMean": round(float(null.mean()), 4), "auc95": round(null95, 4),
                           "shareAtOrAboveObserved": round(float((null >= best_auc).mean()), 4)},
        "checks": checks,
        "passed": all(checks.values()),
        "exported": None,
        "caveats": [
            "The label says a building reported solar for the 2020 listing. It does not say when it was installed, how large it is, or how much of the roof it covers.",
            "No roof in the repo has a known before-and-after change, so nothing here measures change detection.",
            "The listing covers large commercial and institutional buildings only; housing blocks and small roofs are not represented.",
            "Two scenes per period; pixels under cloud in both scenes of a period are missing.",
        ],
    }
    (HERE / "model_card.json").write_text(json.dumps(card, indent=1) + "\n")
    for name, r in results.items():
        print(f"{name:20s} logistic AUC {r['logistic']['auc']:.3f} [{r['logistic']['aucMin']:.3f}, {r['logistic']['aucMax']:.3f}] bal.acc {r['logistic']['balancedAccuracy']:.3f} | forest AUC {r['forest']['auc']:.3f}")
    print(f"shuffled labels ({best}): mean {null.mean():.3f}, 95th percentile {null95:.3f}")
    print("block bootstrap:", json.dumps(boot))
    print("checks:", checks, "passed:", card["passed"])


if __name__ == "__main__":
    main()
