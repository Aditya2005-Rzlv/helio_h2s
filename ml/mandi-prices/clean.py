"""Clean the downloaded cereal price file into one tidy monthly table.

Run (from this folder):
    uv venv --python 3.11 && uv pip install numpy pandas scikit-learn
    .venv/bin/python -I clean.py

Input:  raw/wfp_food_prices_ind/wfp_food_prices_ind.csv   see SOURCES.md
        raw/wfp_markets_ind/wfp_markets_ind.csv
        ../../web/data/food/districts.json          state names used by the app
Output: work/prices_monthly.csv   one row per reporting centre, cereal, price type and month (INR per kg)
        work/clean_report.json    what was kept and what was dropped, with counts

The raw file is untrusted input: it is parsed as text, every field is checked, and nothing in it
is executed. Rows that fail a check are dropped and counted, never repaired by guesswork.
"""

from __future__ import annotations

import csv
import json
import math
from collections import Counter
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
RAW_PRICES = HERE / "raw" / "wfp_food_prices_ind" / "wfp_food_prices_ind.csv"
RAW_MARKETS = HERE / "raw" / "wfp_markets_ind" / "wfp_markets_ind.csv"
DISTRICTS = HERE.parent.parent / "web" / "data" / "food" / "districts.json"
WORK = HERE / "work"

CEREALS = ("Rice", "Wheat")
PRICE_TYPES = ("Retail", "Wholesale")
# Kilograms in each unit the file uses for these cereals.
UNIT_KG = {"KG": 1.0, "100 KG": 100.0}
# Source spellings that differ from the app's state names.
STATE_ALIASES = {
    "Orissa": "Odisha",
    "Andaman and Nicobar": "Andaman & Nicobar",
    "Jammu and Kashmir": "Jammu & Kashmir",
    "Dadra and Nagar Haveli and Daman and Diu": "Dadra,Nagar Haveli,Daman & Diu",
}
# Plausible retail or wholesale cereal price, INR per kg, 1994 onwards. Outside this is a unit or typing error.
PRICE_BOUNDS = (1.0, 400.0)
# A month is dropped when it is more than this factor away from the median of the centre's
# neighbouring months (six either side): a typing or unit slip, not a market move.
SPIKE_FACTOR = 2.0
SPIKE_WINDOW = 13


def read_rows(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    # Some exports of this file carry a second header row of tags that start with '#'.
    return [r for r in rows if not (r.get("date") or "").startswith("#")]


def main() -> None:
    WORK.mkdir(exist_ok=True)
    app_states = {d["state"] for d in json.loads(DISTRICTS.read_text())}
    market_state = {r["market_id"]: r["admin1"] for r in read_rows(RAW_MARKETS)}

    dropped: Counter[str] = Counter()
    kept = []
    raw = read_rows(RAW_PRICES)
    for r in raw:
        if r.get("commodity") not in CEREALS:
            continue
        if r.get("pricetype") not in PRICE_TYPES:
            dropped["price type not retail or wholesale"] += 1
            continue
        if r.get("currency") != "INR" or r.get("priceflag") != "actual":
            dropped["not an actual INR price"] += 1
            continue
        kg = UNIT_KG.get(r.get("unit", ""))
        if kg is None:
            dropped["unit not recognised"] += 1
            continue
        try:
            price = float(r["price"]) / kg
            year, month = int(r["date"][0:4]), int(r["date"][5:7])
        except (KeyError, ValueError):
            dropped["price or date not readable"] += 1
            continue
        if not math.isfinite(price) or not (PRICE_BOUNDS[0] <= price <= PRICE_BOUNDS[1]) or not (1990 <= year <= 2100 and 1 <= month <= 12):
            dropped["price or date out of bounds"] += 1
            continue
        state = (r.get("admin1") or "").strip() or (market_state.get(r.get("market_id", ""), "") or "").strip()
        state = STATE_ALIASES.get(state, state)
        if state not in app_states:
            dropped["state not known to the app"] += 1
            continue
        kept.append(dict(
            state=state, district=(r.get("admin2") or "").strip(), market_id=str(r.get("market_id", "")).strip(),
            market=(r.get("market") or "").strip(), commodity=r["commodity"], pricetype=r["pricetype"],
            year=year, month=month, price_inr_kg=price,
        ))

    df = pd.DataFrame(kept)
    # One price per centre, cereal, type and month.
    keys = ["state", "district", "market_id", "market", "commodity", "pricetype", "year", "month"]
    before = len(df)
    df = df.groupby(keys, as_index=False)["price_inr_kg"].mean()
    dropped["duplicate month merged"] += before - len(df)

    # Spike filter against the centre's own neighbouring months.
    df = df.sort_values(["market_id", "commodity", "pricetype", "year", "month"]).reset_index(drop=True)
    med = df.groupby(["market_id", "commodity", "pricetype"])["price_inr_kg"].transform(
        lambda s: s.rolling(SPIKE_WINDOW, center=True, min_periods=4).median())
    ratio = df["price_inr_kg"] / med
    spike = ratio.notna() & ((ratio > SPIKE_FACTOR) | (ratio < 1 / SPIKE_FACTOR))
    dropped["spike against neighbouring months"] += int(spike.sum())
    df = df[~spike].reset_index(drop=True)
    df["price_inr_kg"] = df["price_inr_kg"].round(4)
    df.to_csv(WORK / "prices_monthly.csv", index=False)

    cover = {}
    for (c, t), g in df.groupby(["commodity", "pricetype"]):
        per_year = g.groupby("year")["market_id"].nunique()
        cover[f"{c} {t}"] = dict(
            rows=int(len(g)), centres=int(g["market_id"].nunique()), states=int(g["state"].nunique()),
            first=f"{int(g['year'].min())}-{int(g.loc[g['year'] == g['year'].min(), 'month'].min()):02d}",
            last=f"{int(g['year'].max())}-{int(g.loc[g['year'] == g['year'].max(), 'month'].max()):02d}",
            centresByYear={str(int(y)): int(n) for y, n in per_year.items()},
        )
    report = dict(
        rawRows=len(raw), cerealRowsKept=int(len(df)), dropped=dict(sorted(dropped.items())),
        rules=dict(priceBoundsInrKg=PRICE_BOUNDS, spikeFactor=SPIKE_FACTOR, spikeWindowMonths=SPIKE_WINDOW),
        coverage=cover,
        medianPriceInrKg={f"{c} {t}": float(np.round(g["price_inr_kg"].median(), 2)) for (c, t), g in df.groupby(["commodity", "pricetype"])},
    )
    (WORK / "clean_report.json").write_text(json.dumps(report, indent=1) + "\n")
    print(f"raw rows {len(raw)}; cereal rows kept {len(df)}")
    for k, v in sorted(dropped.items()):
        print(f"  dropped: {k}: {v}")
    for k, v in cover.items():
        print(f"  {k}: {v['rows']} rows, {v['centres']} centres, {v['states']} states, {v['first']} to {v['last']}")


if __name__ == "__main__":
    main()
