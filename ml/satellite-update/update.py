"""Measure how much an in-season greenness reading would have corrected the district yield forecast.

Run (from this folder, after fetch.py and features.py):
    uv venv --python 3.11 && uv pip install numpy scikit-learn
    .venv/bin/python -I update.py

Input:  work/ndvi_district.json                      mean NDVI per district, year and season month (features.py)
        ../../web/data/food/backtest.json      forecasts made with earlier years only, and outcomes
        ../../web/data/food/districts.json     district to state, irrigated share
        ../../web/data/food/yield_range.json   district scales the app already uses for its ranges
Output: model_card.json                              every candidate, error and range width, all measured here
        fixture.json                                 cases and expected results for the TypeScript check
        ../../web/data/food/season_update.json the numbers the app needs

Question: at the end of month 1, 2 and 3 of the kharif season (June, July, August), does knowing how
green the district is, against its own earlier years, improve the stored forecast?

Anomaly: 100 x (this year's NDVI - mean of the same month in every earlier year) / that mean, with at
least MIN_HISTORY_YEARS earlier years, clipped to +/-ANOM_CLIP. Only earlier years enter the mean.

Update: forecast + correction, where the correction is fitted to the forecast's past errors
(outcome - forecast) by ridge regression through the origin, so a zero anomaly changes nothing.
Rolling origin: the correction for year Y is fitted on forecast years before Y only.

Candidates (chosen by a fixed rule on SELECT_YEARS; CONFIRM_YEARS play no part in the choice):
  feature  latest   the anomaly of the month just ended
           todate   the mean anomaly of the season's months so far
  shape    linear   one slope
           twoslope one slope below normal, another above
A gradient-boosted correction with more inputs is scored alongside as a reference; it is not exported.

Ranges: split conformal prediction with the district-scaled score, re-used from
../yield-range/calibrate.py (conformal_quantile, district_scales, attach_scales, load). For year Y the
width is calibrated on the out-of-sample errors of years before Y, for the stored forecast and for
the updated one on identical rows, so the two widths can be compared.
"""

from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "yield-range"))     # -I leaves script folders off the path
import calibrate as yr  # noqa: E402  (ml/yield-range/calibrate.py: the conformal scoring used by the app's ranges)

DATA = HERE.parent.parent / "web" / "data" / "food"
OUT_APP = DATA / "season_update.json"

MONTHS = (1, 2, 3)
MONTH_NAME = {1: "June", 2: "July", 3: "August"}
MIN_HISTORY_YEARS = 5                   # earlier years of NDVI before an anomaly is defined
ANOM_CLIP = 40.0                        # anomalies beyond this (%) are treated as this
MIN_TRAIN_YEARS = 3                     # forecast years before the first corrected year
MIN_CAL_YEARS = yr.MIN_CAL_YEARS        # corrected years before the first calibrated range
RIDGE_ALPHA = 1.0
FEATURES = ("latest", "todate")
SHAPES = ("linear", "twoslope")
LEVELS = (0.8, 0.9)
BOOT = 2000
SEED = 7


def load():
    R, districts = yr.load()
    R["scale"] = yr.attach_scales(R)
    sat = json.loads((HERE / "work" / "ndvi_district.json").read_text())
    years = list(range(sat["years"][0], sat["years"][1] + 1))
    lgds = sorted(int(k) for k in sat["ndvi"])
    V = np.array([[[np.nan if v is None else v for v in sat["ndvi"][str(l)][str(y)]] for y in years] for l in lgds])   # district, year, month
    anom = np.full(V.shape, np.nan)
    for yi in range(len(years)):
        past = V[:, :yi]
        n = np.isfinite(past).sum(axis=1)
        mu = np.where(n >= MIN_HISTORY_YEARS, np.nansum(past, axis=1) / np.maximum(n, 1), np.nan)
        anom[:, yi] = np.clip(100 * (V[:, yi] - mu) / mu, -ANOM_CLIP, ANOM_CLIP)
    row = {l: i for i, l in enumerate(lgds)}
    col = {y: i for i, y in enumerate(years)}
    A = np.full((R["lgd"].size, 3), np.nan)
    for k, (l, y) in enumerate(zip(R["lgd"].tolist(), R["year"].tolist())):
        if l in row and y in col:
            A[k] = anom[row[l], col[y]]
    R["latest"] = A
    R["todate"] = np.stack([A[:, :m].mean(axis=1) for m in MONTHS], axis=1)          # NaN until every month so far is known
    irr = {d["lgd"]: d.get("irrigated") for d in districts}
    pos = {d["lgd"]: (d["lat"], d["lon"]) for d in districts}
    R["irrigated"] = np.array([np.nan if irr.get(l) is None else irr[l] for l in R["lgd"].tolist()])
    R["lat"] = np.array([pos[l][0] for l in R["lgd"].tolist()])
    R["lon"] = np.array([pos[l][1] for l in R["lgd"].tolist()])
    normals = {str(l): [None if not np.isfinite(v) else round(float(v), 4) for v in np.nanmean(V[row[l]], axis=0)] for l in lgds if np.isfinite(V[row[l]]).any()}
    return R, districts, sat, normals


def design(a: np.ndarray, shape: str) -> np.ndarray:
    return a[:, None] if shape == "linear" else np.stack([np.minimum(a, 0.0), np.maximum(a, 0.0)], axis=1)


def ridge_origin(X: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Ridge regression with no intercept: (X'X + alpha I)^-1 X'y."""
    return np.linalg.solve(X.T @ X + RIDGE_ALPHA * np.eye(X.shape[1]), X.T @ y)


def correction(coef, anomaly: float) -> float:
    """The reference for web/lib/food/seasonUpdate.ts: same arithmetic, same order."""
    a = min(max(anomaly, -ANOM_CLIP), ANOM_CLIP)
    if len(coef) == 1:
        return coef[0] * a
    return coef[0] * min(a, 0.0) + coef[1] * max(a, 0.0)


def update_for(baseline, anomaly, coef, q_update, q_base, scale, prod_t=None):
    """Reference for seasonUpdate(): the updated forecast and both ranges."""
    upd = min(max(baseline + correction(coef, anomaly), yr.MIN_CHANGE_PCT), 100.0)
    out = dict(correctionPp=upd - baseline, updatedPct=upd,
               before=dict(lowPct=max(baseline - q_base * scale, yr.MIN_CHANGE_PCT), highPct=baseline + q_base * scale),
               after=dict(lowPct=max(upd - q_update * scale, yr.MIN_CHANGE_PCT), highPct=upd + q_update * scale))
    if prod_t is not None:
        out["updatedT"] = max(0.0, prod_t * (1 + upd / 100))
    return out


def year_boot(per_year: list[tuple[float, float]], rng) -> list[float]:
    """90% interval for sum(a)/sum(b) when whole years are resampled: outcomes within a year move together."""
    a, b = np.array([p[0] for p in per_year]), np.array([p[1] for p in per_year])
    pick = rng.integers(0, a.size, (BOOT, a.size))
    r = a[pick].sum(axis=1) / b[pick].sum(axis=1)
    return [round(float(np.percentile(r, 5)), 3), round(float(np.percentile(r, 95)), 3)]


def mae_block(R, idx, upd, years):
    """Error of the stored and the updated forecast on rows idx, with the gain and its year-block interval."""
    y, a, p = R["year"][idx], R["actual"][idx], R["pred"][idx]
    eb, eu = np.abs(a - p), np.abs(a - upd[idx])
    m = np.isin(y, years)
    per_year = [(float((eb - eu)[y == Y].sum()), float((y == Y).sum())) for Y in years]
    better = int(sum(1 for g, _ in per_year if g > 0))
    return dict(n=int(m.sum()), baselineMae=round(float(eb[m].mean()), 3), updateMae=round(float(eu[m].mean()), 3),
                gainPp=round(float((eb[m] - eu[m]).mean()), 3), gainCi90ByYear=year_boot(per_year, np.random.default_rng(SEED)),
                yearsBetter=better, years=len(years))


def main():
    R, districts, sat, normals = load()
    has = np.isfinite(R["pred"]) & np.isfinite(R["actual"])
    fc_years = sorted(int(y) for y in np.unique(R["year"][has]))
    upd_years = [y for y in fc_years if sum(1 for c in fc_years if c < y) >= MIN_TRAIN_YEARS]
    half = len(upd_years) // 2
    select_years, confirm_years = upd_years[:half], upd_years[half:]
    range_years = upd_years[MIN_CAL_YEARS:]
    # One set of rows for every month and candidate: the forecast, the outcome and all three anomalies are known.
    use = has & np.isfinite(R["latest"]).all(axis=1)
    resid = R["actual"] - R["pred"]

    # ---- rolling-origin corrections ---------------------------------------------------------------
    upd = {}                                                 # (feature, shape, month) -> updated forecast per row
    for feat in FEATURES:
        for shape in SHAPES:
            for m in MONTHS:
                a = R[feat][:, m - 1]
                u = np.full(a.size, np.nan)
                for Y in upd_years:
                    tr, te = use & (R["year"] < Y), use & (R["year"] == Y)
                    coef = ridge_origin(design(a[tr], shape), resid[tr])
                    u[te] = np.clip(R["pred"][te] + design(a[te], shape) @ coef, yr.MIN_CHANGE_PCT, 100.0)
                upd[(feat, shape, m)] = u
    # Reference only: boosted trees on every anomaly known so far plus rain, irrigation and position.
    for m in MONTHS:
        X = np.column_stack([R["latest"][:, :m], R["rain"], R["irrigated"], R["lat"], R["lon"], R["pred"]])
        u = np.full(R["pred"].size, np.nan)
        for Y in upd_years:
            tr, te = use & (R["year"] < Y), use & (R["year"] == Y)
            g = HistGradientBoostingRegressor(max_iter=200, learning_rate=0.05, max_depth=3, min_samples_leaf=40, random_state=SEED).fit(X[tr], resid[tr])
            u[te] = np.clip(R["pred"][te] + g.predict(X[te]), yr.MIN_CHANGE_PCT, 100.0)
        upd[("boosted", "trees", m)] = u

    idx = np.where(use & np.isin(R["year"], upd_years))[0]
    results = {}
    for (feat, shape, m), u in upd.items():
        results.setdefault(f"{feat}/{shape}", {})[str(m)] = dict(all=mae_block(R, idx, u, upd_years), selection=mae_block(R, idx, u, select_years), confirmation=mae_block(R, idx, u, confirm_years))

    # ---- choice: lowest mean error over the three months, selection years only ----------------------
    cands = [dict(feature=f, shape=s, selectionMae=round(float(np.mean([results[f"{f}/{s}"][str(m)]["selection"]["updateMae"] for m in MONTHS])), 4)) for f in FEATURES for s in SHAPES]
    best = min(cands, key=lambda c: c["selectionMae"])
    feat, shape = best["feature"], best["shape"]

    # ---- ranges: stored against updated forecast, identical rows, calibrated on earlier years only --
    def range_block(m: int, level: float):
        u = upd[(feat, shape, m)]
        rows = []
        for Y in range_years:
            cal = use & (R["year"] < Y) & (R["year"] >= upd_years[0])
            te = np.where(use & (R["year"] == Y))[0]
            sc, a = R["scale"][te], R["actual"][te]
            row = dict(year=Y, n=int(te.size))
            for name, f in (("baseline", R["pred"]), ("update", u)):
                q = yr.conformal_quantile(np.abs(R["actual"][cal] - f[cal]) / R["scale"][cal], level)
                lo, hi = np.maximum(f[te] - q * sc, yr.MIN_CHANGE_PCT), f[te] + q * sc
                row[name] = (int(((a >= lo) & (a <= hi)).sum()), float((hi - lo).sum()))
            rows.append(row)
        n = sum(r["n"] for r in rows)
        out = dict(n=n, years=[range_years[0], range_years[-1]])
        for name in ("baseline", "update"):
            out[name] = dict(inside=sum(r[name][0] for r in rows), coverage=round(sum(r[name][0] for r in rows) / n, 4), meanWidthPp=round(sum(r[name][1] for r in rows) / n, 2))
        out["widthChangePp"] = round(out["update"]["meanWidthPp"] - out["baseline"]["meanWidthPp"], 2)
        out["widthChangeCi90ByYear"] = year_boot([(r["update"][1] - r["baseline"][1], r["n"]) for r in rows], np.random.default_rng(SEED))
        out["yearsNarrower"] = int(sum(1 for r in rows if r["update"][1] < r["baseline"][1]))
        return out

    ranges = {str(m): {str(l): range_block(m, l) for l in LEVELS} for m in MONTHS}

    # ---- print ------------------------------------------------------------------------------------
    print(f"rows {idx.size} | corrected years {upd_years[0]}-{upd_years[-1]} | selection {select_years[0]}-{select_years[-1]} | confirmation {confirm_years[0]}-{confirm_years[-1]} | ranges {range_years[0]}-{range_years[-1]}")
    for name, by_m in results.items():
        for m in MONTHS:
            r = by_m[str(m)]
            print(f"{name:<18} month {m}  sel {r['selection']['baselineMae']:.3f}->{r['selection']['updateMae']:.3f}  conf {r['confirmation']['baselineMae']:.3f}->{r['confirmation']['updateMae']:.3f}"
                  f"  gain {r['confirmation']['gainPp']:+.3f} ci90 {r['confirmation']['gainCi90ByYear']} better {r['confirmation']['yearsBetter']}/{r['confirmation']['years']}  all gain {r['all']['gainPp']:+.3f} ci90 {r['all']['gainCi90ByYear']}")
    print("chosen on selection years:", best)
    for m in MONTHS:
        for l in LEVELS:
            b = ranges[str(m)][str(l)]
            print(f"month {m} level {l}: baseline {b['baseline']['coverage']:.3f}/{b['baseline']['meanWidthPp']:.2f}  update {b['update']['coverage']:.3f}/{b['update']['meanWidthPp']:.2f}  change {b['widthChangePp']:+.2f} ci90 {b['widthChangeCi90ByYear']} narrower in {b['yearsNarrower']}/{len(range_years)} years")

    # ---- final fit for the coming season: every forecast year; widths from the out-of-sample errors --
    built = dt.date.today().isoformat()
    final_cal = use & np.isin(R["year"], upd_years)
    months = {}
    for m in MONTHS:
        a = R[feat][:, m - 1]
        coef = ridge_origin(design(a[use], shape), resid[use])
        u = upd[(feat, shape, m)]
        levels = {}
        for l in LEVELS:
            levels[str(l)] = dict(
                level=l,
                baselineQuantile=yr.conformal_quantile(np.abs(R["actual"][final_cal] - R["pred"][final_cal]) / R["scale"][final_cal], l),
                updateQuantile=yr.conformal_quantile(np.abs(R["actual"][final_cal] - u[final_cal]) / R["scale"][final_cal], l),
                heldOut=ranges[str(m)][str(l)])
        r = results[f"{feat}/{shape}"][str(m)]
        months[str(m)] = dict(month=m, name=MONTH_NAME[m], coef=[float(c) for c in coef], fitRows=int(use.sum()), error=r, levels=levels)

    app_scales = json.loads((DATA / "yield_range.json").read_text())
    app = dict(
        builtAt=built,
        target="Foodgrain yield change (%) versus the district's own 10-year trend",
        signal=dict(
            name="NDVI (satellite greenness)", product="MODIS/Terra MOD13A3 monthly 1 km, read from NASA GIBS layer " + sat["layer"],
            anomaly=f"100 x (NDVI this month - the district's mean NDVI for the same month in earlier years) / that mean; at least {MIN_HISTORY_YEARS} earlier years",
            district=f"mean of valid pixels in a box of +/-{sat['boxDeg']} degrees around the district centre; not clipped to the boundary, not masked to cropland",
            ndviYears=sat["years"], clipPct=ANOM_CLIP),
        season="kharif (June to September); month 1 = June, 2 = July, 3 = August",
        feature=feat, shape=shape, ridgeAlpha=RIDGE_ALPHA,
        forecastYears=[fc_years[0], fc_years[-1]], correctedYears=[upd_years[0], upd_years[-1]],
        selectionYears=[select_years[0], select_years[-1]], confirmationYears=[confirm_years[0], confirm_years[-1]], rangeYears=[range_years[0], range_years[-1]],
        rows=int(idx.size), districts=int(np.unique(R["lgd"][idx]).size),
        minChangePct=yr.MIN_CHANGE_PCT, maxChangePct=100.0,
        scaleSource="yield_range.json", pooledScale=app_scales["pooledScale"], scalesBuiltAt=app_scales["builtAt"],
        months=months,
        normals=normals,
        sources=[dict(name="NASA GIBS, MODIS_Terra_L3_NDVI_Monthly (MOD13A3)", url="https://gibs.earthdata.nasa.gov/", terms="NASA open data policy; acknowledgement of GIBS/ESDIS requested", record="ml/satellite-update/SOURCES.md"),
                 dict(name="HELIOS forward test", url="web/data/food/backtest.json", terms="see data/food/model_card.json", record="food-pipeline/build.py")],
        caveats=[
            "The stored forecast already knew the whole season's rain as it turned out. The figures here are what greenness adds on top of that, not on top of a pre-season forecast.",
            "Outcomes in one year move together across districts. The gain rests on %d years, not on %d independent cases." % (len(upd_years), idx.size),
            "Greenness is read from a box around the district centre, including forest, towns and fallow, and monsoon cloud hides part of July and August.",
            "The target is the whole crop year's foodgrain yield, which includes the winter (rabi) crop that a kharif-season reading does not see.",
            "HELIOS does not fetch this season's greenness. The anomaly is entered by hand.",
        ],
    )
    OUT_APP.write_text(json.dumps(app, indent=1, ensure_ascii=False) + "\n")

    # ---- fixture for the TypeScript check -----------------------------------------------------------
    rng = np.random.default_rng(SEED)
    known = [d for d in districts if d["shock"]["neutral"]]
    cases = []
    def add(lgd, m, level, baseline, anomaly, prod):
        e = months[str(m)]
        scale = app_scales["scales"].get(str(lgd), app_scales["pooledScale"])
        exp = update_for(baseline, anomaly, e["coef"], e["levels"][str(level)]["updateQuantile"], e["levels"][str(level)]["baselineQuantile"], scale, prod)
        cases.append(dict(lgd=lgd, month=m, level=level, baselinePct=baseline, anomalyPct=anomaly, prodT=prod, expected=exp))
    for i in rng.choice(len(known), 60, replace=False):
        d = known[int(i)]
        for m in MONTHS:
            for l in LEVELS:
                add(d["lgd"], m, l, d["shock"]["neutral"]["p50"], round(float(rng.uniform(-ANOM_CLIP - 10, ANOM_CLIP + 10)), 1), d["prodT"])
    for m in MONTHS:
        for l in LEVELS:
            for baseline, anomaly, prod in ((-3.0, 0.0, 1000.0), (-98.0, -40.0, 1000.0), (97.0, 40.0, None), (4.0, 400.0, 500.0), (4.0, -400.0, 500.0)):
                add(-1, m, l, baseline, anomaly, prod)
    (HERE / "fixture.json").write_text(json.dumps(dict(builtAt=built, feature=feat, shape=shape, cases=cases), separators=(",", ":")) + "\n")

    # ---- model card -----------------------------------------------------------------------------------
    card = dict(
        name="HELIOS mid-season satellite update",
        purpose="Measures how much a greenness reading at the end of June, July or August would have corrected the stored district yield forecast, on years the correction had not seen.",
        builtAt=built,
        label="Every figure below is measured: computed by update.py on the stored forward test and the fetched NDVI maps.",
        data=dict(forecast="web/data/food/backtest.json", signal=app["signal"], sources="SOURCES.md", rows=int(idx.size), districts=app["districts"],
                  rowsWithoutSignal=int((has & np.isin(R["year"], upd_years) & ~use).sum())),
        method=dict(type="ridge regression through the origin on the forecast's past errors, rolling origin by year", ridgeAlpha=RIDGE_ALPHA, minTrainYears=MIN_TRAIN_YEARS,
                    minHistoryYears=MIN_HISTORY_YEARS, clipPct=ANOM_CLIP, correctedYears=app["correctedYears"], selectionYears=app["selectionYears"], confirmationYears=app["confirmationYears"],
                    choiceRule="lowest mean absolute error averaged over the three months, on the selection years only", chosen=best, candidates=cands,
                    ranges=f"split conformal, district-scaled score, from ml/yield-range/calibrate.py; at least {MIN_CAL_YEARS} corrected years before a held-out year; stored and updated forecast calibrated on identical rows",
                    reference="boosted/trees: HistGradientBoostingRegressor on every anomaly so far, season rain, irrigated share, position and the forecast; scored only, not exported"),
        results=results, ranges=ranges,
        exported={str(m): dict(coef=months[str(m)]["coef"], quantiles={l: {k: v[k] for k in ("baselineQuantile", "updateQuantile")} for l, v in months[str(m)]["levels"].items()}) for m in MONTHS},
        caveats=app["caveats"],
    )
    (HERE / "model_card.json").write_text(json.dumps(card, indent=1, ensure_ascii=False) + "\n")
    for f in (OUT_APP, HERE / "fixture.json", HERE / "model_card.json"):
        print(f.name, round(f.stat().st_size / 1024, 1), "KB")


if __name__ == "__main__":
    main()
