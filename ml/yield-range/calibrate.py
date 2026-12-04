"""Calibrate the range around each district yield forecast, and measure how often it holds.

Run (from this folder):
    uv venv --python 3.11 && uv pip install numpy
    .venv/bin/python calibrate.py

Input:  ../../web/data/food/backtest.json    forecasts made with earlier years only, and outcomes
        ../../web/data/food/districts.json   district to state
Output: model_card.json                            every method tried, coverage and width, all measured here
        fixture.json                               cases and expected ranges for the TypeScript check
        ../../web/data/food/yield_range.json the numbers the app needs to draw a range

Method: split conformal prediction on the stored forward-test residuals. Nothing is trained; the
forecast model is left as it is. For a held-out year Y the range is calibrated on forecast years
before Y only and then scored on Y (rolling origin, one fold per year). Four score functions are
compared against the range the app already shows:

  shipped    the stored low-high range (quantile model widened by past errors), 80% only
  global     |outcome - forecast|, one width for every district
  district   |outcome - forecast| / the district's own past swing around trend (shrunk), so
             volatile districts get wider ranges and steady ones narrower
  state      |outcome - forecast|, one width per state (falls back to global for thin states)
  band       distance outside the stored low-high range, added to both ends

each with two calibration windows: every earlier forecast year, or the five most recent.

Which method is exported is decided by a fixed rule on the first half of the held-out years
(SELECT_YEARS); the second half (CONFIRM_YEARS) plays no part in the choice and is the figure the
app quotes.
"""

from __future__ import annotations

import datetime as dt
import json
import math
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
DATA = HERE.parent.parent / "web" / "data" / "food"
OUT_APP = DATA / "yield_range.json"

LEVELS = (0.5, 0.8, 0.9)
REPORT_LEVELS = (0.8, 0.9)
MIN_CAL_YEARS = 5                       # a held-out year needs this many earlier forecast years
SELECT_YEARS = range(2013, 2019)        # the method is chosen on these held-out years
CONFIRM_YEARS = range(2019, 2025)       # and reported on these, which the choice never saw
WINDOWS = {"all": None, "last5": 5}     # calibration years: every earlier one, or the latest five
SHRINK_YEARS = 5.0                      # a district's own swing counts as much as this many pooled years
MIN_STATE_ROWS = 100                    # below this a state borrows the global width
DROUGHT_RAIN_PCT = -20.0                # main-season rain this far below normal (IMD "deficient")
TOLERANCE = 0.03                        # a method qualifies if coverage is within this of the target
MIN_CHANGE_PCT = -100.0                 # a harvest cannot fall by more than all of it
SEED = 7
METHODS = ("global", "district", "state", "band")


def load():
    back = json.loads((DATA / "backtest.json").read_text())
    districts = json.loads((DATA / "districts.json").read_text())
    state_of = {d["lgd"]: d["state"] for d in districts}
    rows = []
    for y in back:
        for r in y["rows"]:
            rows.append((r["lgd"], y["year"], r["pred"], r["lo"], r["hi"], r["actual"], r["rain"], y["phase"]))
    nan = float("nan")
    f = lambda v: nan if v is None else float(v)
    R = dict(
        lgd=np.array([r[0] for r in rows]), year=np.array([r[1] for r in rows]),
        pred=np.array([f(r[2]) for r in rows]), lo=np.array([f(r[3]) for r in rows]), hi=np.array([f(r[4]) for r in rows]),
        actual=np.array([f(r[5]) for r in rows]), rain=np.array([f(r[6]) for r in rows]),
        phase=np.array([r[7] for r in rows]), state=np.array([state_of[r[0]] for r in rows]),
    )
    return R, districts


def conformal_quantile(scores: np.ndarray, level: float) -> float:
    """The ceil((n+1)·level)-th smallest score: the finite-sample split-conformal quantile."""
    n = scores.size
    k = math.ceil((n + 1) * level)
    if n == 0 or k > n:
        return float("inf")
    return float(np.partition(scores, k - 1)[k - 1])


def district_scales(R, before_year: int):
    """Each district's past swing around trend (root mean square of outcomes before `before_year`),
    shrunk towards the pooled figure. Returns ({lgd: scale}, pooled scale)."""
    past = (R["year"] < before_year) & np.isfinite(R["actual"])
    sq = R["actual"][past] ** 2
    pooled_ms = float(sq.mean())
    lgds, inv = np.unique(R["lgd"][past], return_inverse=True)
    ss = np.bincount(inv, weights=sq)
    n = np.bincount(inv)
    scale = np.sqrt((ss + SHRINK_YEARS * pooled_ms) / (n + SHRINK_YEARS))
    return dict(zip(lgds.tolist(), scale.tolist())), math.sqrt(pooled_ms)


def attach_scales(R):
    """For every row, the district scale as it would have been known before that row's year."""
    out = np.full(R["lgd"].size, np.nan)
    for y in np.unique(R["year"]):
        m = R["year"] == y
        if (R["year"] < y).sum() == 0:
            continue
        table, pooled = district_scales(R, int(y))
        out[m] = [table.get(int(l), pooled) for l in R["lgd"][m]]
    return out


def scores_for(method: str, R, idx):
    a, p = R["actual"][idx], R["pred"][idx]
    if method == "district":
        return np.abs(a - p) / R["scale"][idx]
    if method == "band":
        return np.maximum(R["lo"][idx] - a, a - R["hi"][idx])
    return np.abs(a - p)


def interval(method: str, R, idx, q):
    """Low and high ends for rows `idx`, given the calibrated quantile(s) `q` (a number, or one per row)."""
    p = R["pred"][idx]
    if method == "district":
        lo, hi = p - q * R["scale"][idx], p + q * R["scale"][idx]
    elif method == "band":
        lo, hi = R["lo"][idx] - q, R["hi"][idx] + q
    else:
        lo, hi = p - q, p + q
    return np.maximum(lo, MIN_CHANGE_PCT), hi


def calibrate(method: str, R, cal_idx, level: float):
    """Returns (global quantile, {state: quantile}) from calibration rows."""
    s = scores_for(method, R, cal_idx)
    q = conformal_quantile(s, level)
    by_state = {}
    if method == "state":
        st = R["state"][cal_idx]
        for name in np.unique(st):
            m = st == name
            if m.sum() >= MIN_STATE_ROWS:
                by_state[str(name)] = conformal_quantile(s[m], level)
    return q, by_state


def row_quantiles(R, idx, q, by_state):
    if not by_state:
        return q
    return np.array([by_state.get(str(s), q) for s in R["state"][idx]])


def summarise(inside: np.ndarray, width: np.ndarray):
    n = int(inside.size)
    return dict(n=n, inside=int(inside.sum()), coverage=None if n == 0 else round(float(inside.mean()), 4), meanWidthPp=None if n == 0 else round(float(width.mean()), 2))


def breakdown(R, idx, inside, width, rng):
    yr, st, rain, ph = R["year"][idx], R["state"][idx], R["rain"][idx], R["phase"][idx]
    out = summarise(inside, width)
    years = np.unique(yr)
    out["byYear"] = {str(int(y)): summarise(inside[yr == y], width[yr == y]) for y in years}
    # Outcomes within a year move together, so the uncertainty of the pooled figure comes from the
    # number of years, not the number of district-years: resample whole years.
    per_year = [(inside[yr == y].sum(), (yr == y).sum()) for y in years]
    boots = []
    for _ in range(2000):
        pick = rng.integers(0, len(per_year), len(per_year))
        boots.append(sum(per_year[i][0] for i in pick) / sum(per_year[i][1] for i in pick))
    out["coverageCi90ByYear"] = [round(float(np.percentile(boots, 5)), 4), round(float(np.percentile(boots, 95)), 4)]
    out["selection"] = summarise(inside[np.isin(yr, list(SELECT_YEARS))], width[np.isin(yr, list(SELECT_YEARS))])
    out["confirmation"] = summarise(inside[np.isin(yr, list(CONFIRM_YEARS))], width[np.isin(yr, list(CONFIRM_YEARS))])
    out["byState"] = {str(s): summarise(inside[st == s], width[st == s]) for s in np.unique(st)}
    dry = rain <= DROUGHT_RAIN_PCT
    known = np.isfinite(rain)
    out["byRain"] = {"drought": summarise(inside[dry], width[dry]), "notDrought": summarise(inside[known & ~dry], width[known & ~dry]), "rainUnknown": summarise(inside[~known], width[~known])}
    out["byPhase"] = {str(p): summarise(inside[ph == p], width[ph == p]) for p in np.unique(ph)}
    return out


def evaluate(R, test_years):
    """Rolling origin: for each held-out year, calibrate on earlier forecast years only."""
    has = np.isfinite(R["pred"])
    results = {}
    # The range the app shows today. Each year's widening came from earlier years (food-pipeline/build.py).
    idx = np.where(has & np.isin(R["year"], test_years))[0]
    a = R["actual"][idx]
    results["shipped"] = {"all": {"0.8": breakdown(R, idx, (a >= R["lo"][idx]) & (a <= R["hi"][idx]), R["hi"][idx] - R["lo"][idx], np.random.default_rng(SEED))}}
    for method in METHODS:
        results[method] = {}
        for wname, w in WINDOWS.items():
            results[method][wname] = {}
            for level in LEVELS:
                ins, wid, keep = [], [], []
                for Y in test_years:
                    first = min(R["year"][has]) if w is None else Y - w
                    cal = np.where(has & (R["year"] < Y) & (R["year"] >= first))[0]
                    te = np.where(has & (R["year"] == Y))[0]
                    q, by_state = calibrate(method, R, cal, level)
                    lo, hi = interval(method, R, te, row_quantiles(R, te, q, by_state))
                    ins.append((R["actual"][te] >= lo) & (R["actual"][te] <= hi)); wid.append(hi - lo); keep.append(te)
                results[method][wname][str(level)] = breakdown(R, np.concatenate(keep), np.concatenate(ins), np.concatenate(wid), np.random.default_rng(SEED))
    return results


def choose(results):
    """Fixed rule, applied to the selection years only: among methods within TOLERANCE of the target
    at every reported level, the narrowest on average; if none qualifies, the smallest worst miss."""
    cands = []
    for method in METHODS:
        for wname in WINDOWS:
            block = [results[method][wname][str(l)]["selection"] for l in REPORT_LEVELS]
            miss = max(abs(b["coverage"] - l) for b, l in zip(block, REPORT_LEVELS))
            cands.append(dict(method=method, window=wname, worstMiss=round(miss, 4), meanWidthPp=round(float(np.mean([b["meanWidthPp"] for b in block])), 2)))
    ok = [c for c in cands if c["worstMiss"] <= TOLERANCE]
    best = min(ok, key=lambda c: c["meanWidthPp"]) if ok else min(cands, key=lambda c: c["worstMiss"])
    return best, cands


def range_for(p50, level_entry, scale, method, state=None, p10=None, p90=None, prod_t=None):
    """The reference for web/lib/food/yieldRange.ts: same arithmetic, same order."""
    q = level_entry["quantile"]
    if method == "state":
        q = level_entry.get("quantileByState", {}).get(state, q)
    if method == "district":
        lo, hi = p50 - q * scale, p50 + q * scale
    elif method == "band":
        lo, hi = p10 - q, p90 + q
    else:
        lo, hi = p50 - q, p50 + q
    lo = max(lo, MIN_CHANGE_PCT)
    out = dict(lowPct=lo, likelyPct=p50, highPct=hi)
    if prod_t is not None:
        out.update(lowT=max(0.0, prod_t * (1 + lo / 100)), likelyT=max(0.0, prod_t * (1 + p50 / 100)), highT=max(0.0, prod_t * (1 + hi / 100)))
    return out


def main():
    R, districts = load()
    R["scale"] = attach_scales(R)
    has = np.isfinite(R["pred"])
    fc_years = sorted(int(y) for y in np.unique(R["year"][has]))
    test_years = [y for y in fc_years if sum(1 for c in fc_years if c < y) >= MIN_CAL_YEARS]
    assert test_years == list(SELECT_YEARS) + list(CONFIRM_YEARS), test_years
    results = evaluate(R, test_years)
    best, cands = choose(results)
    method, wname = best["method"], best["window"]

    # ---- print the comparison ---------------------------------------------------------------------
    def line(label, r):
        return f"{label:<22}" + "".join(f" {r[k]['coverage']:.3f}/{r[k]['meanWidthPp']:5.1f}" for k in ("selection", "confirmation")) + f"  all {r['coverage']:.3f}/{r['meanWidthPp']:5.1f} n={r['n']} ci90 {r['coverageCi90ByYear']}" \
            + f"  drought {r['byRain']['drought']['coverage']:.3f}/{r['byRain']['drought']['meanWidthPp']:.1f} (n={r['byRain']['drought']['n']}) not {r['byRain']['notDrought']['coverage']:.3f}/{r['byRain']['notDrought']['meanWidthPp']:.1f}"
    for level in REPORT_LEVELS:
        print(f"\nTarget {level}: coverage/width, selection years | confirmation years | all held-out years")
        if level == 0.8:
            print(line("shipped", results["shipped"]["all"]["0.8"]))
        for m in METHODS:
            for w in WINDOWS:
                print(line(f"{m} ({w})", results[m][w][str(level)]))
    print("\nchosen on selection years:", best)

    # ---- final calibration for the coming season: the chosen method on its window ending at the last year
    last = fc_years[-1]
    first = fc_years[0] if WINDOWS[wname] is None else last + 1 - WINDOWS[wname]
    cal = np.where(has & (R["year"] >= first) & (R["year"] <= last))[0]
    table, pooled = district_scales(R, last + 1)
    levels = {}
    for level in LEVELS:
        q, by_state = calibrate(method, R, cal, level)
        r = results[method][wname][str(level)]
        entry = dict(level=level, quantile=q, heldOut={k: r[k] for k in ("n", "inside", "coverage", "meanWidthPp", "coverageCi90ByYear")}, selection=r["selection"], confirmation=r["confirmation"],
                     byRain=r["byRain"], byPhase=r["byPhase"], byState=r["byState"], byYear=r["byYear"])
        if by_state:
            entry["quantileByState"] = by_state
        levels[str(level)] = entry
    built = dt.date.today().isoformat()
    shipped = results["shipped"]["all"]["0.8"]
    app = dict(
        builtAt=built, method=method, window=wname,
        target="Foodgrain yield change (%) versus the district's own 10-year trend",
        calibrationYears=[int(first), int(last)], calibrationRows=int(cal.size),
        heldOutYears=[test_years[0], test_years[-1]], selectionYears=[SELECT_YEARS[0], SELECT_YEARS[-1]], confirmationYears=[CONFIRM_YEARS[0], CONFIRM_YEARS[-1]],
        minChangePct=MIN_CHANGE_PCT, droughtRainPct=DROUGHT_RAIN_PCT,
        pooledScale=pooled, scales={str(k): round(v, 4) for k, v in sorted(table.items())} if method == "district" else {},
        levels=levels,
        shippedRange=dict(level=0.8, **{k: shipped[k] for k in ("n", "inside", "coverage", "meanWidthPp")}, confirmation=shipped["confirmation"], byRain=shipped["byRain"]),
        caveats=[
            "Coverage was measured on forecasts made with that season's weather already known. Before a season the weather is a scenario, so the range answers 'if the season turns out like this'.",
            "Outcomes in one year move together across districts. The held-out figure rests on %d years, not on %d independent cases." % (len(test_years), results[method][wname]["0.8"]["n"]),
            "The range is right on average across districts and years. For one state or for drought years alone it can be too narrow or too wide; the breakdown is in this file.",
        ],
    )
    OUT_APP.write_text(json.dumps(app, indent=1, ensure_ascii=False) + "\n")

    # ---- fixture for the TypeScript check ---------------------------------------------------------
    rng = np.random.default_rng(SEED)
    known = [d for d in districts if d["shock"]["neutral"]]
    cases = []
    for i in rng.choice(len(known), 120, replace=False):
        d = known[int(i)]
        for scn in ("neutral", "elnino_strong"):
            s = d["shock"][scn]
            for level in LEVELS:
                scale = app["scales"].get(str(d["lgd"]), pooled) if method == "district" else 1.0
                exp = range_for(s["p50"], levels[str(level)], scale, method, d["state"], s["p10"], s["p90"], d["prodT"])
                cases.append(dict(lgd=d["lgd"], state=d["state"], scenario=scn, level=level, p10=s["p10"], p50=s["p50"], p90=s["p90"], prodT=d["prodT"], expected=exp))
    # Edge cases: a district with no history of its own, and a forecast deep enough to hit the floor.
    for level in LEVELS:
        for p50, prod in ((-3.0, 1000.0), (-95.0, 1000.0), (-95.0, None)):
            exp = range_for(p50, levels[str(level)], pooled if method == "district" else 1.0, method, "No Such State", p50 - 10, p50 + 10, prod)
            cases.append(dict(lgd=-1, state="No Such State", scenario="neutral", level=level, p10=p50 - 10, p50=p50, p90=p50 + 10, prodT=prod, expected=exp))
    (HERE / "fixture.json").write_text(json.dumps(dict(builtAt=built, method=method, cases=cases), separators=(",", ":")) + "\n")

    # ---- model card -------------------------------------------------------------------------------
    slim = lambda r: {k: r[k] for k in ("n", "inside", "coverage", "meanWidthPp", "coverageCi90ByYear", "selection", "confirmation", "byRain", "byPhase")}
    card = dict(
        name="HELIOS calibrated yield ranges",
        purpose="Puts a range around each district yield forecast whose hit rate was measured on years the calibration had not seen.",
        builtAt=built,
        label="Every figure below is measured: computed by calibrate.py on the stored forward test.",
        data=dict(source="web/data/food/backtest.json", forecastYears=[fc_years[0], fc_years[-1]], forecastRows=int(has.sum()), districts=int(np.unique(R["lgd"][has]).size),
                  heldOutYears=[test_years[0], test_years[-1]], heldOutRows=int((has & np.isin(R["year"], test_years)).sum()),
                  droughtRule=f"main-season rain {DROUGHT_RAIN_PCT:.0f}% or more below normal"),
        method=dict(type="split conformal prediction, rolling origin by year", minCalibrationYears=MIN_CAL_YEARS, windows={k: ("every earlier forecast year" if v is None else f"latest {v} forecast years") for k, v in WINDOWS.items()},
                    districtScale=f"root mean square of the district's past outcomes around trend, shrunk towards the pooled value with weight {SHRINK_YEARS:g} years",
                    stateFallback=f"states with fewer than {MIN_STATE_ROWS} calibration rows use the global width",
                    choiceRule=f"On {SELECT_YEARS[0]}-{SELECT_YEARS[-1]} only: narrowest method within {TOLERANCE} of the target at {', '.join(str(l) for l in REPORT_LEVELS)}; otherwise the smallest worst miss.",
                    chosen=best, candidates=cands),
        results={m: {w: {l: slim(r) for l, r in lv.items()} for w, lv in ws.items()} for m, ws in results.items()},
        chosenByState={l: results[method][wname][l]["byState"] for l in (str(x) for x in REPORT_LEVELS)},
        chosenByYear={l: results[method][wname][l]["byYear"] for l in (str(x) for x in REPORT_LEVELS)},
        caveats=app["caveats"] + [
            "The stored range for 2008 was widened with a figure computed from all years; 2008 is a calibration year here, never a held-out one.",
            "Forecast error fell after 2016, so widths calibrated on every earlier year run wide in recent years.",
        ],
    )
    (HERE / "model_card.json").write_text(json.dumps(card, indent=1, ensure_ascii=False) + "\n")
    for f in (OUT_APP, HERE / "fixture.json", HERE / "model_card.json"):
        print(f.name, round(f.stat().st_size / 1024, 1), "KB")


if __name__ == "__main__":
    main()
