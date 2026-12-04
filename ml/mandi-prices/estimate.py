"""Measure how cereal prices in a state move with that state's harvest.

Run (from this folder, after clean.py):
    .venv/bin/python -I estimate.py

Input:  work/prices_monthly.csv                       written by clean.py
        ../../web/data/food/backtest.json       district yield change versus trend, by crop year
        ../../web/data/food/districts.json      district to state, and production weights
Output: model_card.json                               every specification tried, all measured here
        fixture.json                                  cases and expected answers for the TypeScript check
        ../../web/data/food/price_response.json the numbers the app reads

What is estimated. For each state, cereal (rice, wheat) and crop year Y (July Y to June Y+1):

  price change   mean over the months October Y to September Y+1 of 100 x (log price that month
                 minus log price in the same month a year earlier), averaged over the state's
                 reporting centres. Retail prices, INR per kg.
  yield change   production-weighted mean of the districts' foodgrain yield change (%) versus
                 their own trend, from backtest.json.

Primary model (fixed before any estimate was looked at):

  price change[s, c, Y] = effect[c, Y] + beta x (yield change[s, Y] - yield change[s, Y-1]) + error

The cereal-by-year effects absorb everything common to all states in a year: general inflation,
support prices, export policy, world prices. beta is therefore a within-year, between-state
response. The pass-through the app uses is -beta: percent price rise per one percent of yield
lost. The interval is a year-block bootstrap (whole crop years resampled with replacement).

Out of time: beta fitted on crop years up to FIT_LAST is scored on the later years against two
fixed alternatives, "no response" (0) and the app's assumed constant.

Nothing here is tuned towards or away from the assumed constant. The window, the split year, the
sample rules and the verdict rules are constants below and were not changed after the first run.
"""

from __future__ import annotations

import datetime as dt
import json
import math
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingRegressor

HERE = Path(__file__).resolve().parent
DATA = HERE.parent.parent / "web" / "data" / "food"
OUT_APP = DATA / "price_response.json"

ASSUMED_PASS_THROUGH = 0.8  # lib/food/params.ts shocks.pricePassThrough, compared against, never fitted to
WINDOW_MONTHS = [(10, 0), (11, 0), (12, 0), (1, 1), (2, 1), (3, 1), (4, 1), (5, 1), (6, 1), (7, 1), (8, 1), (9, 1)]  # (month, year offset from Y)
MIN_MONTHS = 6          # months with a year-on-year pair needed for a centre-year to count
MIN_LEVEL_MONTHS = 9    # months needed for a centre-year price level
FIT_LAST = 2015         # out of time: fit on crop years up to here, score on later ones
BOOT = 4000
SEED = 20261129
INTERVAL = 0.90
MIN_STATE_YEARS = 8     # a state needs this many crop years in the sample for "measured" to apply to it
LARGE_STATE_SHARE = 0.02
ZONE_WORD = "Zone"      # zone averages in the source are not reporting centres


def r(x: float, d: int = 4) -> float:
    return float(round(float(x), d))


# ---- data ------------------------------------------------------------------------------------------

def load_yield() -> tuple[pd.DataFrame, pd.DataFrame]:
    """District and state yield change (%) versus trend, by crop year."""
    districts = json.loads((DATA / "districts.json").read_text())
    meta = {d["lgd"]: d for d in districts}
    rows = []
    for y in json.loads((DATA / "backtest.json").read_text()):
        for row in y["rows"]:
            d = meta.get(row["lgd"])
            if d is None or row["actual"] is None:
                continue
            w = d.get("prodT")
            rows.append(dict(year=int(y["year"]), lgd=row["lgd"], state=d["state"], name=d["name"], ydev=float(row["actual"]), w=float(w) if w and w > 0 else np.nan))
    dist = pd.DataFrame(rows)
    g = dist.dropna(subset=["w"]).copy()
    g["wy"] = g["w"] * g["ydev"]
    state = g.groupby(["state", "year"], as_index=False).agg(wy=("wy", "sum"), w=("w", "sum"), districts=("lgd", "nunique"))
    state["ydev"] = state["wy"] / state["w"]
    return dist, state[["state", "year", "ydev", "districts"]]


def centre_years(prices: pd.DataFrame, window=WINDOW_MONTHS) -> pd.DataFrame:
    """One row per centre, cereal and crop year: year-on-year price change and mean log level."""
    p = prices.copy()
    p["lp"] = np.log(p["price_inr_kg"])
    key = ["market_id", "commodity"]
    prev = p[key + ["year", "month", "lp"]].copy()
    prev["year"] += 1
    p = p.merge(prev.rename(columns={"lp": "lp_prev"}), on=key + ["year", "month"], how="left")
    p["yoy"] = 100 * (p["lp"] - p["lp_prev"])
    off = pd.DataFrame(window, columns=["month", "offset"])
    p = p.merge(off, on="month", how="inner")
    p["crop_year"] = p["year"] - p["offset"]
    out = p.groupby(["state", "district", "market_id", "market", "commodity", "crop_year"], as_index=False).agg(
        dlp=("yoy", "mean"), pairs=("yoy", "count"), level=("lp", "mean"), months=("lp", "count"))
    out.loc[out["pairs"] < MIN_MONTHS, "dlp"] = np.nan
    out.loc[out["months"] < MIN_LEVEL_MONTHS, "level"] = np.nan
    out["level"] = 100 * out["level"]
    return out.rename(columns={"crop_year": "year"})


def state_cells(cy: pd.DataFrame, state_y: pd.DataFrame) -> pd.DataFrame:
    """State x cereal x crop year cells with this year's and last year's yield change."""
    c = cy.groupby(["state", "commodity", "year"], as_index=False).agg(dlp=("dlp", "mean"), level=("level", "mean"), centres=("market_id", "nunique"))
    prev = state_y[["state", "year", "ydev"]].copy()
    prev["year"] += 1
    c = c.merge(state_y[["state", "year", "ydev"]], on=["state", "year"], how="inner").merge(prev.rename(columns={"ydev": "ydev_prev"}), on=["state", "year"], how="left")
    c["d_ydev"] = c["ydev"] - c["ydev_prev"]
    return c


# ---- estimation ------------------------------------------------------------------------------------

def ols(df: pd.DataFrame, y: str, xs: list[str], fes: list[list[str]]) -> np.ndarray:
    """Least squares of y on xs with one set of dummies per entry of fes. Returns the xs coefficients."""
    cols = [df[x].to_numpy(float) for x in xs]
    blocks = []
    for i, fe in enumerate(fes):
        codes = df.groupby(fe, sort=False).ngroup().to_numpy()
        dummies = np.zeros((len(df), codes.max() + 1))
        dummies[np.arange(len(df)), codes] = 1.0
        blocks.append(dummies if i == 0 else dummies[:, 1:])
    X = np.column_stack(cols + blocks) if blocks else np.column_stack(cols + [np.ones(len(df))])
    coef, *_ = np.linalg.lstsq(X, df[y].to_numpy(float), rcond=None)
    return coef[: len(xs)]


def year_bootstrap(df: pd.DataFrame, y: str, xs: list[str], fes: list[list[str]], rng: np.random.Generator, reps: int = BOOT) -> np.ndarray:
    """Resample whole crop years with replacement; each draw of a year gets its own label."""
    years = np.sort(df["year"].unique())
    parts = {yr: g for yr, g in df.groupby("year")}
    draws = np.empty((reps, len(xs)))
    for b in range(reps):
        pick = rng.choice(years, size=len(years), replace=True)
        boot = pd.concat([parts[yr].assign(year=i) for i, yr in enumerate(pick)], ignore_index=True)
        draws[b] = ols(boot, y, xs, fes)
    return draws


def interval(draws: np.ndarray, level: float) -> list[float]:
    a = (1 - level) / 2
    return [r(np.quantile(draws, a)), r(np.quantile(draws, 1 - a))]


def spec(name: str, what: str, df: pd.DataFrame, y: str, xs: list[str], fes: list[list[str]], rng: np.random.Generator, reps: int = BOOT) -> dict:
    """Fit one specification. Reported as pass-through: minus the yield coefficient."""
    d = df.dropna(subset=[y] + xs).reset_index(drop=True)
    out = dict(name=name, what=what, n=int(len(d)), years=[int(d["year"].min()), int(d["year"].max())] if len(d) else None,
               nYears=int(d["year"].nunique()), states=int(d["state"].nunique()))
    if len(d) < 30 or d["year"].nunique() < 5:
        out["skipped"] = "too few rows or years"
        return out
    coef = ols(d, y, xs, fes)
    draws = year_bootstrap(d, y, xs, fes, rng, reps)
    out["terms"] = {x: dict(passThrough=r(-coef[i]), ci90=sorted(-v for v in interval(draws[:, i], 0.90)), ci95=sorted(-v for v in interval(draws[:, i], 0.95)), bootstrapSe=r(draws[:, i].std(ddof=1))) for i, x in enumerate(xs)}
    return out


def demean(df: pd.DataFrame, col: str, by: list[str]) -> np.ndarray:
    return (df[col] - df.groupby(by)[col].transform("mean")).to_numpy(float)


def out_of_time(cells: pd.DataFrame) -> dict:
    """Fit on crop years up to FIT_LAST, score on later years, all within cereal-by-year."""
    d = cells.dropna(subset=["dlp", "d_ydev"]).reset_index(drop=True)
    fit, test = d[d["year"] <= FIT_LAST].reset_index(drop=True), d[d["year"] > FIT_LAST].reset_index(drop=True)
    by = ["commodity", "year"]
    beta = float(ols(fit, "dlp", ["d_ydev"], [by])[0])
    yt, xt = demean(test, "dlp", by), demean(test, "d_ydev", by)
    rmse = lambda b: float(np.sqrt(np.mean((yt - b * xt) ** 2)))
    base = rmse(0.0)
    beta_test = float(np.sum(xt * yt) / np.sum(xt * xt))

    # A flexible comparison: gradient-boosted trees on the same information, fitted on the same years.
    feats = ["d_ydev", "ydev", "ydev_prev", "is_rice"]
    f2, t2 = fit.assign(is_rice=(fit["commodity"] == "Rice").astype(float)), test.assign(is_rice=(test["commodity"] == "Rice").astype(float))
    gbm = GradientBoostingRegressor(n_estimators=150, max_depth=2, learning_rate=0.05, subsample=0.8, random_state=SEED)
    gbm.fit(f2[feats].to_numpy(float), demean(f2, "dlp", by))
    pred = pd.Series(gbm.predict(t2[feats].to_numpy(float)))
    pred = (pred - pred.groupby([t2["commodity"], t2["year"]]).transform("mean")).to_numpy(float)
    rmse_gbm = float(np.sqrt(np.mean((yt - pred) ** 2)))

    per_year = []
    for yr, g in test.groupby("year"):
        gy, gx = demean(g, "dlp", ["commodity"]), demean(g, "d_ydev", ["commodity"])
        e = lambda b: float(np.sqrt(np.mean((gy - b * gx) ** 2)))
        per_year.append(dict(year=int(yr), n=int(len(g)), rmseNoResponse=r(e(0.0), 3), rmseMeasured=r(e(beta), 3), rmseAssumed=r(e(-ASSUMED_PASS_THROUGH), 3)))
    better = lambda k: int(sum(1 for p in per_year if p[k] < p["rmseNoResponse"]))
    return dict(
        fitYears=[int(fit["year"].min()), int(fit["year"].max())], testYears=[int(test["year"].min()), int(test["year"].max())],
        nFit=int(len(fit)), nTest=int(len(test)),
        passThroughFit=r(-beta), passThroughOnTestYearsAlone=r(-beta_test),
        unit="root mean square error of the price change, percentage points, within cereal and year",
        rmseNoResponse=r(base, 3), rmseMeasured=r(rmse(beta), 3), rmseAssumed=r(rmse(-ASSUMED_PASS_THROUGH), 3), rmseBoostedTrees=r(rmse_gbm, 3),
        skillMeasured=r(1 - (rmse(beta) / base) ** 2), skillAssumed=r(1 - (rmse(-ASSUMED_PASS_THROUGH) / base) ** 2), skillBoostedTrees=r(1 - (rmse_gbm / base) ** 2),
        skillNote="1 minus squared error over the squared error of 'no response'. Above 0 beats assuming prices do not respond; below 0 is worse.",
        testYearsMeasuredBeatsNoResponse=better("rmseMeasured"), testYearsAssumedBeatsNoResponse=better("rmseAssumed"), testYearCount=len(per_year),
        perYear=per_year,
    )


# ---- the answer the app gives (mirrored in lib/food/priceResponse.ts) -------------------------------

def price_rise(app: dict, yield_change_pct, state) -> dict:
    """Price rise (%) for a yield change (%), with its basis. Must stay in step with priceRise() in TypeScript."""
    if not isinstance(yield_change_pct, (int, float)) or isinstance(yield_change_pct, bool) or not math.isfinite(yield_change_pct):
        return dict(ok=False, reason="bad_yield_change")
    if yield_change_pct < -100 or yield_change_pct > 100:
        return dict(ok=False, reason="yield_change_out_of_bounds")
    loss = max(0.0, -float(yield_change_pct))
    m, a = app["measured"], app["assumed"]
    supported = state in app["supportedStates"] and m["yieldChangeRangePct"][0] <= yield_change_pct <= m["yieldChangeRangePct"][1]
    if supported:
        per, lo, hi = max(0.0, m["passThrough"]), max(0.0, m["interval"][0]), max(0.0, m["interval"][1])
        return dict(ok=True, basis="measured", priceRisePct=round(per * loss, 2), lowPct=round(lo * loss, 2), highPct=round(hi * loss, 2), passThrough=per)
    per = a["passThrough"]
    return dict(ok=True, basis="assumed", priceRisePct=round(per * loss, 2), lowPct=None, highPct=None, passThrough=per)


# ---- recent prices ---------------------------------------------------------------------------------

def recent_prices(prices: pd.DataFrame) -> dict:
    retail = prices[prices["pricetype"] == "Retail"].copy()
    retail["ym"] = retail["year"] * 100 + retail["month"]
    zone = retail["market"].str.contains(ZONE_WORD)
    states: dict = {}
    for (state, com), g in retail[~zone].groupby(["state", "commodity"]):
        last = g[g["ym"] == g["ym"].max()]
        before = g[g["ym"] == g["ym"].max() - 100]
        states.setdefault(state, {})[com.lower()] = dict(
            inrPerKg=r(last["price_inr_kg"].mean(), 2), month=f"{int(last['year'].iloc[0])}-{int(last['month'].iloc[0]):02d}", centres=int(last["market_id"].nunique()),
            yearAgoInrPerKg=r(before["price_inr_kg"].mean(), 2) if len(before) else None)
    zones: dict = {}
    for (name, com), g in retail[zone].groupby(["market", "commodity"]):
        last = g[g["ym"] == g["ym"].max()]
        before = g[g["ym"] == g["ym"].max() - 100]
        zones.setdefault(name, {})[com.lower()] = dict(
            inrPerKg=r(last["price_inr_kg"].mean(), 2), month=f"{int(last['year'].iloc[0])}-{int(last['month'].iloc[0]):02d}",
            yearAgoInrPerKg=r(before["price_inr_kg"].mean(), 2) if len(before) else None)
    return dict(priceType="retail", unit="INR per kg", states=dict(sorted(states.items())), zones=dict(sorted(zones.items())))


# ---- main ------------------------------------------------------------------------------------------

def main() -> None:
    rng = np.random.default_rng(SEED)
    built = dt.date.today().isoformat()
    prices = pd.read_csv(HERE / "work" / "prices_monthly.csv", dtype={"market_id": str})
    dist_y, state_y = load_yield()
    centres = prices[~prices["market"].str.contains(ZONE_WORD)]
    retail, wholesale = centres[centres["pricetype"] == "Retail"], centres[centres["pricetype"] == "Wholesale"]

    cy = centre_years(retail)
    cells = state_cells(cy, state_y)
    CY = [["commodity", "year"]]
    sample = cells.dropna(subset=["dlp", "d_ydev"]).reset_index(drop=True)

    # Primary.
    primary = spec("primary", "Year-on-year retail price change on the change in state yield versus trend, cereal-by-year effects.", cells, "dlp", ["d_ydev"], CY, rng)
    pt = primary["terms"]["d_ydev"]

    # Other specifications. None of them replaces the primary; they show how far the answer moves.
    others = [
        spec("levels_two_way", "Log price level on state yield versus trend, state-by-cereal and cereal-by-year effects.", cells, "level", ["ydev"], [["state", "commodity"], ["commodity", "year"]], rng, 1000),
        spec("change_on_level", "Year-on-year price change on this year's state yield versus trend, cereal-by-year effects.", cells, "dlp", ["ydev"], CY, rng),
        spec("rice_only", "Primary, rice.", cells[cells["commodity"] == "Rice"], "dlp", ["d_ydev"], CY, rng),
        spec("wheat_only", "Primary, wheat.", cells[cells["commodity"] == "Wheat"], "dlp", ["d_ydev"], CY, rng),
        spec("fit_years_only", f"Primary, crop years up to {FIT_LAST}.", cells[cells["year"] <= FIT_LAST], "dlp", ["d_ydev"], CY, rng),
        spec("later_years_only", f"Primary, crop years after {FIT_LAST}.", cells[cells["year"] > FIT_LAST], "dlp", ["d_ydev"], CY, rng),
        spec("no_year_effects", "Year-on-year price change on the change in state yield, cereal effects only: nation-wide price moves are left in, so inflation and policy years are mixed with the harvest.", cells, "dlp", ["d_ydev"], [["commodity"]], rng),
    ]
    # Loss and gain sides separately.
    asym = cells.assign(loss_side=np.minimum(cells["ydev"], 0.0), gain_side=np.maximum(cells["ydev"], 0.0))
    others.append(spec("loss_and_gain_sides", "Year-on-year price change on the below-trend and above-trend parts of state yield, cereal-by-year effects.", asym, "dlp", ["loss_side", "gain_side"], CY, rng))
    # Calendar-year window after the harvest.
    cal = state_cells(centre_years(retail, [(m, 1) for m in range(1, 13)]), state_y)
    others.append(spec("calendar_window", "Primary, with the price window January to December of the year after sowing.", cal, "dlp", ["d_ydev"], CY, rng))
    # Each centre against its own district's yield.
    dkey = dist_y.assign(k=dist_y["state"].str.casefold() + "|" + dist_y["name"].str.casefold().str.strip())
    prev = dkey[["k", "year", "ydev"]].assign(year=dkey["year"] + 1).rename(columns={"ydev": "ydev_prev"})
    own = cy.assign(k=cy["state"].str.casefold() + "|" + cy["district"].str.casefold().str.strip())
    own = own.merge(dkey[["k", "year", "ydev"]], on=["k", "year"], how="inner").merge(prev, on=["k", "year"], how="left")
    own["d_ydev"] = own["ydev"] - own["ydev_prev"]
    own_spec = spec("own_district", "Each reporting centre's price change on the change in its own district's yield versus trend, cereal-by-year effects.", own, "dlp", ["d_ydev"], CY, rng)
    own_spec["centresMatchedToADistrict"] = int(own["market_id"].nunique())
    own_spec["centresInTheFile"] = int(cy["market_id"].nunique())
    others.append(own_spec)
    # Wholesale, the four centres that have it.
    wcells = state_cells(centre_years(wholesale), state_y)
    wspec = spec("wholesale_four_centres", "Primary on wholesale prices. Only four centres report them, so this is a check on direction, not an estimate.", wcells, "dlp", ["d_ydev"], CY, rng)
    wspec["centres"] = sorted(wholesale["market"].unique().tolist())
    others.append(wspec)

    # States that grow a material share of the country's grain (small states have noisy yield figures).
    districts = json.loads((DATA / "districts.json").read_text())
    prod = pd.Series({d["lgd"]: d.get("prodT") or 0.0 for d in districts}).groupby(pd.Series({d["lgd"]: d["state"] for d in districts})).sum()
    large = set(prod[prod / prod.sum() >= LARGE_STATE_SHARE].index)
    large_spec = spec("large_states", f"Primary, states with at least {int(LARGE_STATE_SHARE * 100)}% of national foodgrain production.", cells[cells["state"].isin(large)], "dlp", ["d_ydev"], CY, rng)
    large_spec["statesIncluded"] = sorted(large)
    others.append(large_spec)
    # The country as one series: national mean price change on the national yield change.
    w = dist_y.dropna(subset=["w"])
    nat_y = (w["w"] * w["ydev"]).groupby(w["year"]).sum() / w["w"].groupby(w["year"]).sum()
    nat = sample.groupby(["commodity", "year"], as_index=False)["dlp"].mean().assign(state="India")
    nat["d_ydev"] = nat["year"].map(nat_y) - nat["year"].map(nat_y.shift(1))
    others.append(spec("national_series", "National mean year-on-year price change on the change in national yield versus trend, cereal effects only. Prices are not deflated, so inflation and policy years are mixed in; two cereals times the crop years is all the data there is.", nat, "dlp", ["d_ydev"], [["commodity"]], rng))

    oot = out_of_time(cells)

    national = next(o for o in others if o["name"] == "national_series")

    # Verdict, by fixed rules on the primary interval.
    lo, hi = pt["ci90"]
    distinguishable = bool(lo > 0 or hi < 0)
    contains_assumed = bool(lo <= ASSUMED_PASS_THROUGH <= hi)
    if distinguishable and pt["passThrough"] > 0:
        finding = "price_rises_with_loss"
    elif distinguishable:
        finding = "price_falls_with_loss"
    else:
        finding = "not_distinguishable_from_zero"

    state_years = sample.groupby("state")["year"].nunique()
    supported = sorted(state_years[state_years >= MIN_STATE_YEARS].index.tolist())
    yr_lo, yr_hi = np.quantile(sample["ydev"], [0.01, 0.99])
    sd_d = float(sample["d_ydev"].std(ddof=1))

    app = dict(
        builtAt=built,
        scope="Retail rice and wheat prices at government price reporting centres, averaged by state; within-year differences between states.",
        priceKind="retail",
        measured=dict(
            passThrough=pt["passThrough"], interval=pt["ci90"], intervalLevel=INTERVAL, interval95=pt["ci95"],
            unit="percent price rise per percent of yield lost",
            n=primary["n"], states=primary["states"], years=primary["years"], nYears=primary["nYears"],
            yieldChangeRangePct=[r(yr_lo, 1), r(yr_hi, 1)],
            yieldChangeSdPp=r(sd_d, 2),
        ),
        assumed=dict(passThrough=ASSUMED_PASS_THROUGH, unit="percent price rise per percent of yield lost", source="lib/food/params.ts shocks.pricePassThrough"),
        finding=finding,
        distinguishableFromZero=distinguishable,
        intervalContainsAssumed=contains_assumed,
        supportedStates=supported,
        method=dict(
            model="Year-on-year change in the state's mean retail price (October to September after sowing) on the change in the state's yield versus trend, with cereal-by-year effects.",
            interval=f"Year-block bootstrap, {BOOT} resamples of whole crop years, percentile {int(INTERVAL * 100)}%.",
            outOfTime=f"Fitted on crop years up to {FIT_LAST}, scored on later years.",
        ),
        outOfTime={k: oot[k] for k in ("fitYears", "testYears", "nFit", "nTest", "passThroughFit", "passThroughOnTestYearsAlone", "rmseNoResponse", "rmseMeasured", "rmseAssumed", "skillMeasured", "skillAssumed", "testYearsMeasuredBeatsNoResponse", "testYearsAssumedBeatsNoResponse", "testYearCount")},
        nationwide=dict(
            passThrough=national["terms"]["d_ydev"]["passThrough"], interval=national["terms"]["d_ydev"]["ci90"], intervalLevel=INTERVAL,
            n=national["n"], years=national["years"], nYears=national["nYears"],
            note="The country as one series: national mean price change on the national yield change. Prices are not deflated, so inflation, support prices and trade policy are mixed in. Read it as a rough bound, not a cause.",
        ),
        caveats=[
            "These are retail prices at city reporting centres, not mandi (wholesale yard) prices. The wholesale series in the source covers four cities only.",
            "The estimate compares states within the same year. A shortfall that hits the whole country at once moves the national price, which the year effects absorb; this figure does not measure that.",
            "Yield is all foodgrains for the state; prices are rice and wheat. The match is loose, and noise in the yield figure pulls the estimate towards zero.",
            "Rice and wheat are procured, stocked and rationed by government, and move freely between states. Both flatten the local price response.",
            f"Reporting centres rise from under 20 before 2011 to over 150 after 2020; centre data in the source stop in {int(retail['year'].max())}-{int(retail.loc[retail['year'] == retail['year'].max(), 'month'].max()):02d}.",
        ],
        sources=[
            dict(name="India - Food Prices (WFP, via Humanitarian Data Exchange)", origin="Department of Consumer Affairs, Price Monitoring Division, Government of India; via FAO GIEWS FPMA", url="https://data.humdata.org/dataset/wfp-food-prices-for-india", licence="CC BY-IGO 3.0", fetched=built),
            dict(name="HELIOS district yield back-test", origin="web/data/food/backtest.json", url=None, licence="see data/food/model_card.json", fetched=None),
        ],
        recentPrices=recent_prices(prices),
    )
    OUT_APP.write_text(json.dumps(app, indent=1, ensure_ascii=False) + "\n")

    # ---- fixture for the TypeScript check ----------------------------------------------------------
    some = supported[:: max(1, len(supported) // 6)][:6]
    y_lo, y_hi = app["measured"]["yieldChangeRangePct"]
    cases = []
    for st in some + ["No Such State", None]:
        for yc in (0, -1, -5.5, -12, y_lo, y_lo - 0.1, y_hi, y_hi + 0.1, 8, -40, -100, 100):
            cases.append(dict(state=st, yieldChangePct=yc, expected=price_rise(app, yc, st)))
    refusals = [dict(state=some[0], yieldChangePct=v, reason=price_rise(app, x, some[0])["reason"]) for v, x in (("NaN", float("nan")), ("Infinity", float("inf")), (-100.5, -100.5), (250, 250))]
    (HERE / "fixture.json").write_text(json.dumps(dict(builtAt=built, cases=cases, refusals=refusals), separators=(",", ":")) + "\n")

    card = dict(
        name="HELIOS measured cereal price response",
        purpose="Measures how far retail rice and wheat prices in a state move when that state's harvest moves against trend, to check the assumed pass-through the food engine uses.",
        builtAt=built,
        label="Every figure below is measured: computed by estimate.py from the files listed in SOURCES.md and the stored yield back-test.",
        data=dict(
            prices="work/prices_monthly.csv (clean.py)", yields="web/data/food/backtest.json actuals, weighted to state by district production",
            cells=primary["n"], states=primary["states"], cropYears=primary["years"],
            centresWithACellByYear={str(int(k)): int(v) for k, v in cy.dropna(subset=["dlp"]).groupby("year")["market_id"].nunique().items() if k in set(sample["year"])},
            priceChangeSdPp=r(sample["dlp"].std(ddof=1), 2), priceChangeWithinYearSdPp=r(float(np.std(demean(sample, "dlp", ["commodity", "year"]), ddof=1)), 2),
            yieldChangeDiffSdPp=r(sd_d, 2), yieldChangeWithinYearSdPp=r(float(np.std(demean(sample, "d_ydev", ["commodity", "year"]), ddof=1)), 2),
        ),
        fixedInAdvance=dict(window="October of the sowing year to September of the next", minMonths=MIN_MONTHS, fitLast=FIT_LAST, bootstrapResamples=BOOT, seed=SEED, intervalLevel=INTERVAL,
                            verdictRule="'Distinguishable from zero' means the 90% year-block interval excludes zero. 'Contains the assumed value' means it includes 0.8."),
        assumed=ASSUMED_PASS_THROUGH,
        primary=primary,
        verdict=dict(finding=finding, distinguishableFromZero=distinguishable, intervalContainsAssumed=contains_assumed),
        outOfTime=oot,
        otherSpecifications=others,
        caveats=app["caveats"],
        sources=app["sources"],
    )
    (HERE / "model_card.json").write_text(json.dumps(card, indent=1, ensure_ascii=False) + "\n")

    print(f"primary: pass-through {pt['passThrough']} (90% {pt['ci90']}, 95% {pt['ci95']}), n={primary['n']}, states={primary['states']}, years={primary['years']}")
    print(f"verdict: {finding}; interval contains assumed {ASSUMED_PASS_THROUGH}: {contains_assumed}")
    print(f"out of time: fit {oot['fitYears']} -> test {oot['testYears']}: rmse none {oot['rmseNoResponse']}, measured {oot['rmseMeasured']}, assumed {oot['rmseAssumed']}, trees {oot['rmseBoostedTrees']}")
    for o in others:
        if "terms" in o:
            print(f"  {o['name']}: " + "; ".join(f"{k} {v['passThrough']} {v['ci90']}" for k, v in o["terms"].items()) + f" (n={o['n']}, years={o['nYears']})")
        else:
            print(f"  {o['name']}: skipped ({o['skipped']}, n={o['n']})")
    print(f"supported states: {len(supported)}; yield change range {app['measured']['yieldChangeRangePct']}")
    for f in (OUT_APP, HERE / "fixture.json", HERE / "model_card.json"):
        print(f"wrote {f} ({f.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
