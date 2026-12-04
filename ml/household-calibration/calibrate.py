"""Check the household model's assumed parameters against published survey tables.

Run (from this folder):
    uv venv --python 3.11 && uv pip install numpy pypdf
    .venv/bin/python -I calibrate.py

Input:  raw/<source>/<file>                         published reports, fetched as listed in SOURCES.md
        ../../web/data/food/districts.json    district population, rural share, ration grain
        ../../web/data/food/backtest.json     district yield change by year (2009 is used)
Output: survey_table.csv                            every extracted figure: state, sector, indicator, source, page
        comparison.csv                              engine assumption against survey value, per parameter
        model_card.json                             what was done, the threshold fit and its held-out check
        fixture.json                                cases for the TypeScript parity check
        ../../web/data/food/household_calibration.json   the numbers the app reads

Every figure is read from a fetched file by the code below and carries the file, table and page it
came from. Each table is checked against itself (row totals, printed all-India lines, cross-table
identities) and the run stops if a check fails, so a misread page cannot reach the output. The
files under raw/ are untrusted input: they are parsed for text only and nothing in them is run.
Page numbers are 1-based positions in the file.

The engine values compared here are copied from web/lib/food/params.ts (ASSUMED below);
scripts/verify-food-calibration.ts checks the copy still matches.
"""

from __future__ import annotations

import csv
import datetime as dt
import html
import json
import logging
import math
import re
import sys
from pathlib import Path

import numpy as np
from pypdf import PdfReader

logging.getLogger("pypdf").setLevel(logging.CRITICAL)

HERE = Path(__file__).resolve().parent
RAW = HERE / "raw"
DATA = HERE.parent.parent / "web" / "data" / "food"
OUT_APP = DATA / "household_calibration.json"

# ---- Engine assumptions (web/lib/food/params.ts, food-params-2026-11-17) -------------------

ENGINE_PARAMS_VERSION = "food-params-2026-11-17"
GROUPS = ("small_farm", "large_farm", "rural_labour", "urban_poor", "urban_other")
RURAL_GROUPS = ("small_farm", "large_farm", "rural_labour")
URBAN_GROUPS = ("urban_poor", "urban_other")
ASSUMED = {
    "household.size": 4.8,
    "population.ruralShareFallback": 0.65,
    "population.farmShareOfRural": 0.55,
    "population.smallMarginalFallback": 0.85,
    "population.urbanPoorShare": 0.3,
    "groups.ownFoodShare": dict(small_farm=0.45, large_farm=0.85, rural_labour=0.05, urban_poor=0.0, urban_other=0.0),
    "groups.incomeFallPerYieldFall": dict(small_farm=0.3, large_farm=0.35, rural_labour=0.25, urban_poor=0.05, urban_other=0.0),
    "groups.rationUptake": dict(small_farm=0.75, large_farm=0.4, rural_labour=0.85, urban_poor=0.65, urban_other=0.2),
    "groups.stapleShareOfFoodBudget": dict(small_farm=0.4, large_farm=0.3, rural_labour=0.4, urban_poor=0.35, urban_other=0.2),
    "groups.cushion": dict(small_farm=0.05, large_farm=0.2, rural_labour=0.03, urban_poor=0.04, urban_other=0.3),
    "groups.monthlyFoodBudgetInr": dict(small_farm=6000, large_farm=9000, rural_labour=5000, urban_poor=6000, urban_other=12000),
    "groups.spread": 0.6,
    "ladder.thresholds": dict(cheaper_staples=0.02, rations=0.06, borrow_sell=0.12, cut_meals=0.25, migrate=0.4),
    "ration.fallbackKgPerPersonMonth": 5,
    "children.baseShareAtRisk": 0.5,
    "children.underweightFallbackPct": 32,
    "calendar.seasonalStress": [0.4, 0.4, 0.5, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.7, 1.4, 1.0],
    "shocks.pricePassThrough": 0.8,
}
NEED_T = 0.18                    # grain need, tonnes per person per year (FOOD_STANDARDS)
NEED_KG_MONTH = NEED_T * 1000 / 12

# ---- Choices made here ----------------------------------------------------------------------------

LAND_SMALL_MAX_HA = 2.0          # small and marginal: up to 2 hectares, as in the Agricultural Census
SHOCK_YEAR = 2009                # crop year matching the July 2009 - June 2010 food adequacy survey
THRESHOLD_GRID = np.round(np.arange(0.02, 1.2001, 0.005), 3)
MIN_HELD_OUT_RHO = 0.3           # the fitted threshold is adopted only if both tests below pass
FIXTURE_DISTRICTS = 40
ROUND_SHARE = 3
REVIEW_FIRST = {"groups.incomeFallPerYieldFall"}   # derived under a strong reading; offered, not recommended for the engine

SOURCES = {
    "hces2324": dict(
        title="Survey on Household Consumption Expenditure: 2023-24 (NSS Report no. 592)",
        publisher="National Sample Survey Office, Ministry of Statistics and Programme Implementation",
        url="https://mospi.gov.in/sites/default/files/publication_reports/Final_Report_HCES_2023-24L.pdf",
        file="raw/hces_2023_24_report/hces_2023_24_report.pdf", period="August 2023 - July 2024"),
    "nfhs5": dict(
        title="National Family Health Survey (NFHS-5), 2019-21: India report",
        publisher="International Institute for Population Sciences and ICF, for the Ministry of Health and Family Welfare",
        url="https://dhsprogram.com/pubs/pdf/FR375/FR375.pdf",
        file="raw/nfhs5_national_report/nfhs5_fr375.pdf", period="2019-21"),
    "nss587": dict(
        title="Situation Assessment of Agricultural Households and Land and Livestock Holdings of Households in Rural India, 2019 (NSS Report no. 587)",
        publisher="National Statistical Office, Ministry of Statistics and Programme Implementation",
        url="https://mospi.gov.in/sites/default/files/publication_reports/Report_587m_0.pdf",
        file="raw/nss77_report587/nss77_report587.pdf", period="July 2018 - June 2019"),
    "nss565": dict(
        title="Public Distribution System and Other Sources of Household Consumption, 2011-12 (NSS Report no. 565)",
        publisher="National Sample Survey Office, Ministry of Statistics and Programme Implementation",
        url="https://mospi.gov.in/sites/default/files/publication_reports/report_565_26june2015.pdf",
        file="raw/nss68_report565/nss68_report565.pdf", period="July 2011 - June 2012"),
    "nss547": dict(
        title="Perceived Adequacy of Food Consumption in Indian Households, 2009-10 (NSS Report no. 547)",
        publisher="National Sample Survey Office, Ministry of Statistics and Programme Implementation",
        url="https://mospi.gov.in/sites/default/files/publication_reports/nss_report_547.pdf",
        file="raw/nss66_report547/nss66_report547.pdf", period="July 2009 - June 2010"),
    "nfsa": dict(
        title="National Food Security Act portal, About NFSA: percentage coverage by State",
        publisher="Department of Food and Public Distribution, Government of India",
        url="https://www.nfsa.gov.in/portal/AboutUs",
        file="raw/nfsa_about_us/nfsa_about_us.html", period="coverage fixed under the Act from 2011-12 survey data; page as fetched"),
}

# Column order of the State-wise statements in the 2023-24 consumption report: six per page, then seven.
HCES_STATES = [
    "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Delhi",
    "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka",
    "Kerala", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram",
    "Nagaland", "Odisha", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu",
    "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal", "Andaman & Nicobar",
    "Chandigarh", "Dadra,Nagar Haveli,Daman & Diu", "Jammu & Kashmir", "Ladakh", "Lakshadweep", "Puducherry", "All-India",
]
HCES_PAGE_HEAD = ["Andhra", "Goa", "Kerala", "Nagaland", "Telangana", "Chandigarh"]
ALL_INDIA = "All-India"

ALIASES = {
    "allindia": ALL_INDIA, "india": ALL_INDIA,
    "nctofdelhi": "Delhi",
    "andamannisland": "Andaman & Nicobar", "andamannislands": "Andaman & Nicobar", "anislands": "Andaman & Nicobar",
    "andamannicobarislands": "Andaman & Nicobar", "andamannicobar": "Andaman & Nicobar",
    "dadranagarhaveli": None, "damandiu": None,          # resolved per source, see below
    "dadranagarhavelianddamandiu": "Dadra,Nagar Haveli,Daman & Diu",
}


class ExtractionError(RuntimeError):
    pass


def need(ok: bool, what: str) -> None:
    if not ok:
        raise ExtractionError(what)


def key(name: str) -> str:
    return re.sub(r"[^a-z]", "", name.lower())


def canon(name: str, known: dict[str, str]) -> str | None:
    k = key(name)
    if k in ALIASES and ALIASES[k]:
        return ALIASES[k]
    return known.get(k)


def num(tok: str) -> float | None:
    tok = tok.strip()
    if tok in ("-", "–", "—"):
        return None
    return float(tok.replace(",", ""))


NUM = r"-?\d[\d,]*(?:\.\d+)?"


class Pdf:
    """Text of chosen pages of one PDF, read lazily."""

    def __init__(self, source: str):
        self.source = source
        self.reader = PdfReader(str(HERE / SOURCES[source]["file"]))

    def page(self, n: int, layout: bool = True) -> str:
        p = self.reader.pages[n - 1]
        return (p.extract_text(extraction_mode="layout") if layout else p.extract_text()) or ""

    def lines(self, n: int, layout: bool = True) -> list[str]:
        return [ln.rstrip() for ln in self.page(n, layout).splitlines() if ln.strip()]


# ---- Extraction ----------------------------------------------------------------------------------

ROWS: list[dict] = []            # the tidy table


def record(state: str, sector: str, indicator: str, value: float, unit: str, source: str, table: str, page: int | str) -> None:
    ROWS.append(dict(state=state, sector=sector, indicator=indicator, value=value, unit=unit, source=source, table=table, page=page))


def hces_statement(pdf: Pdf, first_page: int, title: str, wanted: dict[int, str]) -> dict[str, dict[str, float | None]]:
    """A 'break-up over broad categories' statement: 32 numbered rows, States across six pages."""
    out: dict[str, dict[str, float | None]] = {s: {} for s in HCES_STATES}
    for k in range(6):
        lines = pdf.lines(first_page + k)
        text = "\n".join(lines)
        need(title in re.sub(r"\s+", " ", text), f"{pdf.source} p{first_page + k}: expected {title}")
        need(HCES_PAGE_HEAD[k] in text, f"{pdf.source} p{first_page + k}: expected column {HCES_PAGE_HEAD[k]}")
        states = HCES_STATES[k * 6: k * 6 + 6] if k < 5 else HCES_STATES[30:]
        got: dict[int, list[float | None]] = {}
        for ln in lines:
            m = re.match(r"^\s*(\d{1,2})\.\s+(\S.*)$", ln)
            if not m:
                continue
            toks = m.group(2).split()[-len(states):]
            if len(toks) != len(states) or not all(re.fullmatch(NUM, t) or t in ("-", "–") for t in toks):
                continue
            got[int(m.group(1))] = [num(t) for t in toks]
        need(set(range(1, 33)) - {24} <= set(got) | {24} and all(r in got for r in (*range(1, 16), 31, 32)), f"{pdf.source} p{first_page + k}: rows missing")
        for j, s in enumerate(states):
            items = sum((got[r][j] or 0.0) for r in range(1, 15))
            food, nonfood, total = got[15][j], got[31][j], got[32][j]
            need(food is not None and total is not None and nonfood is not None, f"{title} {s}: totals missing")
            tol = max(0.08, 0.0005 * total)
            need(abs(items - food) <= tol + 14 * 0.005 * (1 if total <= 100 else 100), f"{title} {s}: items {items:.2f} do not add to food {food}")
            need(abs(food + nonfood - total) <= max(tol, 1.5), f"{title} {s}: food + non-food != total")
            for r, name in wanted.items():
                out[s][name] = got[r][j]
    return out


def hces_named_rows(pdf: Pdf, page: int, title: str, ncols: int, known: dict[str, str]) -> dict[str, list[float]]:
    """A statement with one State per line followed by ncols numbers."""
    lines = pdf.lines(page)
    need(title in re.sub(r"\s+", " ", "\n".join(lines)), f"{pdf.source} p{page}: expected {title}")
    out: dict[str, list[float]] = {}
    pat = re.compile(r"^\s*([A-Za-z][A-Za-z&.\- ]*?)\s{2,}((?:" + NUM + r"\s+){" + str(ncols - 1) + r"}" + NUM + r")\s*$")
    for ln in lines:
        m = pat.match(ln)
        if not m:
            continue
        name = m.group(1).strip()
        state = canon(name, known) or (HCES_STATES[31] if key(name) == "dadranagarhaveli" else None)
        if state is None:
            continue
        out[state] = [float(t.replace(",", "")) for t in m.group(2).split()]
    need(len(out) == 37, f"{pdf.source} p{page}: {len(out)} of 37 rows read for {title}")
    return out


def extract_hces(known: dict[str, str]) -> dict:
    pdf = Pdf("hces2324")
    want = {1: "cereal", 2: "cereal_substitutes", 3: "gram", 4: "pulses", 15: "food", 32: "total"}
    pct = {"rural": hces_statement(pdf, 129, "Statement 11R", want), "urban": hces_statement(pdf, 135, "Statement 11U", want)}
    rs = {"rural": hces_statement(pdf, 117, "Statement 10R", want), "urban": hces_statement(pdf, 123, "Statement 10U", want)}
    by_type_r = hces_named_rows(pdf, 143, "Statement 13R", 8, known)
    by_type_u = hces_named_rows(pdf, 144, "Statement 13U", 5, known)
    fract_u = hces_named_rows(pdf, 82, "Statement 2U", 13, known)
    out: dict = {"rural": {}, "urban": {}}
    pages = {"rural": ("Statement 11R", 129, "Statement 10R", 117), "urban": ("Statement 11U", 135, "Statement 10U", 123)}
    for sector in ("rural", "urban"):
        t11, p11, t10, p10 = pages[sector]
        for i, s in enumerate(HCES_STATES):
            p, r = pct[sector][s], rs[sector][s]
            need(abs(100 * r["food"] / r["total"] - p["food"]) < 0.06, f"{s} {sector}: Statement 10 and 11 disagree on the food share")
            need(abs(p["total"] - 100) < 0.011, f"{s} {sector}: shares do not total 100")
            staple_pct = sum((p[k] or 0.0) for k in ("cereal", "cereal_substitutes", "gram", "pulses"))
            page11, page10 = p11 + min(i // 6, 5), p10 + min(i // 6, 5)
            record(s, sector, "food share of consumption spending", p["food"], "percent", "hces2324", t11 + " row 15", page11)
            record(s, sector, "cereals share of consumption spending", (p["cereal"] or 0.0) + (p["cereal_substitutes"] or 0.0), "percent", "hces2324", t11 + " rows 1-2", page11)
            record(s, sector, "pulses and gram share of consumption spending", (p["gram"] or 0.0) + (p["pulses"] or 0.0), "percent", "hces2324", t11 + " rows 3-4", page11)
            record(s, sector, "food spending per person per month", r["food"], "INR", "hces2324", t10 + " row 15", page10)
            record(s, sector, "consumption spending per person per month", r["total"], "INR", "hces2324", t10 + " row 32", page10)
            out[sector][s] = dict(foodSharePct=p["food"], stapleShareOfFood=staple_pct / p["food"], foodRs=r["food"], totalRs=r["total"])
        for s in HCES_STATES:
            total = out[sector][s]["totalRs"]
            printed = (by_type_r if sector == "rural" else by_type_u)[s][-1]
            need(abs(printed - total) <= 1.0, f"{s} {sector}: Statement 13 'all' {printed} != Statement 10 total {total}")
    for s in HCES_STATES:
        t = by_type_r[s]
        out["rural"][s]["farmRatio"] = t[0] / t[7]
        out["rural"][s]["labourRatio"] = t[4] / t[7]
        record(s, "rural", "spending per person, self-employed in agriculture", t[0], "INR per month", "hces2324", "Statement 13R col 2", 143)
        record(s, "rural", "spending per person, casual labour in agriculture", t[4], "INR per month", "hces2324", "Statement 13R col 6", 143)
        f = fract_u[s]
        widths = [5, 5, 10, 10, 10, 10, 10, 10, 10, 10, 5, 5]
        mean = sum(w * v for w, v in zip(widths, f[:12])) / 100
        need(abs(mean - f[12]) / f[12] < 0.015, f"{s}: Statement 2U classes average {mean:.0f}, printed {f[12]}")
        low = sum(w * v for w, v in zip(widths[:4], f[:4])) / 30
        high = sum(w * v for w, v in zip(widths[4:], f[4:12])) / 70
        out["urban"][s]["poorRatio"], out["urban"][s]["otherRatio"] = low / mean, high / mean
        record(s, "urban", "spending per person, lowest 30% of people", round(low, 1), "INR per month", "hces2324", "Statement 2U cols 2-5", 82)
        record(s, "urban", "spending per person, upper 70% of people", round(high, 1), "INR per month", "hces2324", "Statement 2U cols 6-13", 82)
    return out


def extract_nfhs(known: dict[str, str]) -> dict:
    pdf = Pdf("nfhs5")
    text = pdf.page(86)
    need("Table 2.14 Household composition" in re.sub(r"\s+", " ", text), "nfhs5 p86: expected Table 2.14")
    m = re.search(r"Mean household size\s+(\d\.\d)\s+(\d\.\d)\s+(\d\.\d)", text)
    need(m is not None, "nfhs5 p86: mean household size not found")
    size = dict(urban=float(m.group(1)), rural=float(m.group(2)), total=float(m.group(3)))
    need(size["urban"] <= size["total"] <= size["rural"], "nfhs5 Table 2.14: total is not between urban and rural")
    for sector, v in size.items():
        record(ALL_INDIA, sector, "mean household size", v, "people", "nfhs5", "Table 2.14", 86)
    under: dict[str, float] = {}
    pat = re.compile(r"^\s*([A-Za-z][A-Za-z& ]*?)\s+((?:" + NUM + r"\s+){10}" + NUM + r")\s*$")
    for page in (427, 428, 429):
        text = pdf.page(page, layout=False)
        need("Table 10.2 Nutritional status of children by state" in text, f"nfhs5 p{page}: expected Table 10.2")
        for ln in text.splitlines():
            m = pat.match(ln)
            if not m:
                continue
            name = m.group(1).strip()
            state = canon(name, known) or ("Dadra,Nagar Haveli,Daman & Diu" if key(name) == "damandiu" else None)
            v = [float(t) for t in m.group(2).split()]
            need(state is not None, f"nfhs5 Table 10.2: unknown State {name}")
            need(v[7] <= v[8] and v[0] <= v[1] and v[3] <= v[4], f"nfhs5 Table 10.2 {name}: severe exceeds total")
            if state not in under:
                under[state] = v[8]
                record(state, "all", "children under five underweight", v[8], "percent", "nfhs5", "Table 10.2, weight-for-age below -2 SD", page)
    need(len(under) == 37 and ALL_INDIA in under, f"nfhs5 Table 10.2: {len(under)} of 37 rows read")
    return dict(size=size, underweight=under)


def indian(tok: str) -> float:
    return float(tok.replace(",", ""))


def extract_nss587(known: dict[str, str]) -> dict:
    pdf = Pdf("nss587")
    # Statement 1.1.1: agricultural households as a share of rural households, by State.
    farm: dict[str, float] = {}
    lines = pdf.lines(130)
    need("Statement 1.1.1" in re.sub(r"\s+", " ", "\n".join(lines)), "nss587 p130: expected Statement 1.1.1")
    pat = re.compile(r"^\s*([A-Za-z][A-Za-z& ]*?)\s{2,}((?:" + NUM + r"\s+){5}" + NUM + r")\s*$")
    for ln in lines:
        m = pat.match(ln)
        if not m:
            continue
        name = m.group(1).strip()
        v = [indian(t) for t in m.group(2).split()]
        need(abs(v[0] + v[1] - v[2]) <= 2 and abs(100 * v[0] / v[2] - v[3]) < 0.06 and abs(v[3] + v[4] - 100) < 0.11, f"nss587 Statement 1.1.1 {name}: counts and shares disagree")
        state = canon(name, known)
        if state is None:
            continue                                  # grouped North-Eastern States and Union Territories
        farm[state] = v[3]
        record(state, "rural", "agricultural households among rural households", v[3], "percent", "nss587", "Statement 1.1.1 col 5", 130)
    need(len(farm) >= 29 and abs(farm[ALL_INDIA] - 54.0) < 1e-9, f"nss587 Statement 1.1.1: {len(farm)} rows, all-India {farm.get(ALL_INDIA)}")
    text = pdf.page(75)
    m = re.search(r"Percentage distribution\s+(\d+\.\d)\s+(\d+\.\d)\s+100\.0", text)
    need(m is not None and float(m.group(1)) == farm[ALL_INDIA], "nss587 Statement 1.1 (p75) does not repeat the all-India share")

    # Statement 1.3, all social groups: agricultural households by size class of land possessed.
    classes = ["< 0.01", "0.01 - 0.40", "0.40 - 1.00", "1.01 - 2.00", "2.01 - 4.00", "4.01 - 10.00", "10.00 +"]
    upper = [0.01, 0.40, 1.00, 2.00, 4.00, 10.00, math.inf]
    lines = pdf.lines(77)
    start = next((i for i, ln in enumerate(lines) if re.search(r"Social Group:\s*all", ln)), None)
    need(start is not None, "nss587 p77: Statement 1.3 'all' block not found")
    weights: list[float] = []
    for c, ln in zip(classes, lines[start + 1: start + 8]):
        m = re.match(r"^\s*" + re.escape(c).replace(r"\ ", r"\s*") + r"\s+(\d+\.\d)\s+(\d+\.\d)\s+(\d+\.\d)\s*$", ln)
        need(m is not None, f"nss587 Statement 1.3: row {c} not read")
        weights.append(float(m.group(1)))
    need(abs(sum(weights) - 100) <= 0.3, f"nss587 Statement 1.3: shares total {sum(weights)}")

    # Statement 5.1B: monthly income by source, by size class (net receipts after paid-out and imputed expenses).
    lines = pdf.lines(116)
    need("5.1B" in "\n".join(lines), "nss587 p116: expected Statement 5.1B")
    income: list[dict] = []
    for c in classes + ["all sizes"]:
        row = next((ln for ln in lines if re.match(r"^\s*" + re.escape(c).replace(r"\ ", r"\s*") + r"\s+\d", ln)), None)
        need(row is not None, f"nss587 Statement 5.1B: row {c} not found")
        v = [indian(t) for t in re.findall(NUM, row[row.index(c[-1], row.index(c[:3])) + 1:])][-6:]
        need(len(v) == 6 and abs(sum(v[:5]) - v[5]) <= 3, f"nss587 Statement 5.1B {c}: sources do not add to total ({v})")
        income.append(dict(cls=c, wages=v[0], crop=v[2], total=v[5]))
    all_row = income.pop()
    w_crop = sum(w * r["crop"] for w, r in zip(weights, income)) / sum(weights)
    w_total = sum(w * r["total"] for w, r in zip(weights, income)) / sum(weights)
    need(abs(w_total - all_row["total"]) / all_row["total"] < 0.02 and abs(w_crop - all_row["crop"]) / all_row["crop"] < 0.03,
         f"nss587: Statement 1.3 weights do not reproduce the 'all sizes' line of 5.1B ({w_crop:.0f}, {w_total:.0f})")

    def crop_share(small: bool) -> float:
        pick = [(w, r) for w, r, u in zip(weights, income, upper) if (u <= LAND_SMALL_MAX_HA) == small]
        return sum(w * r["crop"] for w, r in pick) / sum(w * r["total"] for w, r in pick)

    small, large = crop_share(True), crop_share(False)
    record(ALL_INDIA, "rural", "crop income share of income, agricultural households with up to 2 ha", round(100 * small, 1), "percent", "nss587", "Statement 5.1B cols 4 and 7, weighted by Statement 1.3", "116, 77")
    record(ALL_INDIA, "rural", "crop income share of income, agricultural households with over 2 ha", round(100 * large, 1), "percent", "nss587", "Statement 5.1B cols 4 and 7, weighted by Statement 1.3", "116, 77")
    record(ALL_INDIA, "rural", "crop income share of income, all agricultural households", round(100 * all_row["crop"] / all_row["total"], 1), "percent", "nss587", "Statement 5.1B, all sizes", 116)

    # Statement 2.9: operational holdings by size category, 2018-19.
    lines = pdf.lines(88)
    need("Statement 2.9" in "\n".join(lines), "nss587 p88: expected Statement 2.9")
    hold: dict[str, float] = {}
    for label in ("Marginal", "Small", "Semi-medium", "Medium", "Large"):
        row = next((ln for ln in lines if re.match(r"^\s*" + label + r"\s*\(", ln)), None)
        need(row is not None, f"nss587 Statement 2.9: row {label} not found")
        hold[label] = float(re.findall(r"\d+\.\d(?!\d)", row[row.index(")") + 1:])[0])
    need(abs(sum(hold.values()) - 100) <= 0.3, f"nss587 Statement 2.9: 2018-19 column totals {sum(hold.values())}")
    small_marginal = hold["Marginal"] + hold["Small"]
    record(ALL_INDIA, "rural", "operational holdings that are marginal or small (up to 2 ha)", round(small_marginal, 1), "percent", "nss587", "Statement 2.9 col 2", 88)
    return dict(farmSharePct=farm, cropShareSmall=small, cropShareLarge=large, smallMarginalPct=small_marginal)


def extract_nss565() -> dict:
    pdf = Pdf("nss565")
    lines = pdf.lines(36)
    need("7-A" in "\n".join(lines), "nss565 p36: expected Statement 7-A")
    out = {}
    for label, name in (("total cereals", "cereals"), ("total pulses", "pulses")):
        row = next((ln for ln in lines if re.match(r"^\s*" + label + r"\s", ln)), None)
        need(row is not None, f"nss565 Statement 7-A: row {label} not found")
        v = [float(t) for t in re.findall(r"\d+\.\d", row)]
        need(len(v) == 3 and 0 < v[1] < 100, f"nss565 Statement 7-A {label}: {v}")
        out[name] = v[1]
        record(ALL_INDIA, "rural", f"{name} consumed that came from home produce (quantity)", v[1], "percent", "nss565", "Statement 7-A col 3", 36)
    return out


def extract_nss547(known: dict[str, str]) -> dict:
    pdf = Pdf("nss547")
    lines = pdf.lines(23)
    need("Table S2" in "\n".join(lines), "nss547 p23: expected Table S2")
    out: dict[str, dict[str, float]] = {"rural": {}, "urban": {}}
    samples: dict[str, dict[str, int]] = {"rural": {}, "urban": {}}
    sector = "rural"
    pat = re.compile(r"^\s*(?:Rural|Urban)?\s*([A-Za-z][A-Za-z\- ]*?)\s{2,}(\d{3,4})\s+(\d{1,3})\s+(\d{1,3})\s+1000\s+(\d{3,6})\s*$")
    for ln in lines:
        m = pat.match(ln)
        if not m:
            continue
        state = canon(m.group(1).strip(), known)
        need(state is not None, f"nss547 Table S2: unknown State {m.group(1)}")
        if state in out[sector]:
            sector = "urban"
        full, some, never, n = int(m.group(2)), int(m.group(3)), int(m.group(4)), int(m.group(5))
        # The printed total of 1000 includes households whose status was not recorded.
        need(985 <= full + some + never <= 1003, f"nss547 Table S2 {state} {sector}: row totals {full + some + never}")
        out[sector][state] = (some + never) / 10
        samples[sector][state] = n
        record(state, sector, "households not getting two square meals a day in some or all months", (some + never) / 10, "percent", "nss547", "Table S2 cols 4-5", 23)
    need(len(out["rural"]) == 18 and len(out["urban"]) == 18, f"nss547 Table S2: {len(out['rural'])} rural and {len(out['urban'])} urban rows")
    need(out["rural"][ALL_INDIA] == 1.1 and out["urban"][ALL_INDIA] == 0.3, "nss547 Table S2: all-India lines differ from Table S1")
    return dict(pct=out, samples=samples)


def extract_nfsa(known: dict[str, str]) -> dict:
    raw = (HERE / SOURCES["nfsa"]["file"]).read_text(errors="replace")
    t = re.sub(r"\s+", " ", re.sub(r"(?is)<(script|style).*?</\1>", "", raw))
    t = re.sub(r"(?i)</t[dh]>", "|", t)
    t = re.sub(r"(?i)</tr>", "\n", t)
    t = html.unescape(re.sub(r"<[^>]+>", " ", t))
    need("Percentage coverage Based on 2011-12 NSSO data" in re.sub(r"\s+", " ", t), "nfsa: coverage table heading not found")
    out: dict[str, dict[str, float]] = {"rural": {}, "urban": {}}
    for row in t.split("\n"):
        cells = [c.strip() for c in re.sub(r"\s+", " ", row).split("|") if c.strip()]
        if len(cells) == 4 and cells[0].isdigit():
            cells = cells[1:]
        if len(cells) != 3 or not (re.fullmatch(NUM, cells[1]) and re.fullmatch(NUM, cells[2])):
            continue
        state = canon(cells[0], known)
        if state is None:
            continue                                  # the two former Union Territories are listed apart
        r, u = float(cells[1]), float(cells[2])
        need(0 < r <= 100 and 0 < u <= 100, f"nfsa {cells[0]}: coverage out of range")
        out["rural"][state], out["urban"][state] = r, u
        record(state, "rural", "people covered for subsidised grain under the Act", r, "percent", "nfsa", "Percentage coverage table", "About NFSA")
        record(state, "urban", "people covered for subsidised grain under the Act", u, "percent", "nfsa", "Percentage coverage table", "About NFSA")
    need(len(out["rural"]) >= 34 and out["rural"][ALL_INDIA] == 75 and out["urban"][ALL_INDIA] == 50, f"nfsa: {len(out['rural'])} rows read")
    return out


# ---- Calibrated values -----------------------------------------------------------------------------

def match_mean(values: dict[str, float], weights: dict[str, float], target: float) -> dict[str, float]:
    """Scale group values by one factor so their weighted mean is `target`; values stop at 1."""
    out = dict(values)
    free = set(values)
    for _ in range(len(values) + 1):
        fixed = sum(weights[g] * out[g] for g in values if g not in free)
        base = sum(weights[g] * values[g] for g in free)
        if base <= 0:
            break
        k = (target * sum(weights.values()) - fixed) / base
        over = [g for g in free if values[g] * k > 1]
        for g in free:
            out[g] = min(1.0, max(0.0, values[g] * k))
        if not over:
            break
        free -= set(over)
    return out


def rural_weights(farm: float, small: float) -> dict[str, float]:
    return dict(small_farm=farm * small, large_farm=farm * (1 - small), rural_labour=1 - farm)


def build_values(x: dict, states: list[str]) -> dict:
    """Calibrated values, national and by State, for every parameter with a survey counterpart."""
    hces, nfhs, n587, nfsa = x["hces"], x["nfhs"], x["nss587"], x["nfsa"]
    size = nfhs["size"]["total"]
    small_nat = round(n587["smallMarginalPct"] / 100, ROUND_SHARE)
    urban_w = dict(urban_poor=ASSUMED["population.urbanPoorShare"], urban_other=1 - ASSUMED["population.urbanPoorShare"])

    def staple(s: str) -> dict[str, float] | None:
        if s not in hces["rural"]:
            return None
        r, u = round(hces["rural"][s]["stapleShareOfFood"], ROUND_SHARE), round(hces["urban"][s]["stapleShareOfFood"], ROUND_SHARE)
        return dict(small_farm=r, large_farm=r, rural_labour=r, urban_poor=u, urban_other=u)

    def budget(s: str) -> dict[str, int] | None:
        if s not in hces["rural"]:
            return None
        r, u = hces["rural"][s], hces["urban"][s]
        per = dict(small_farm=r["foodRs"] * r["farmRatio"], large_farm=r["foodRs"] * r["farmRatio"], rural_labour=r["foodRs"] * r["labourRatio"],
                   urban_poor=u["foodRs"] * u["poorRatio"], urban_other=u["foodRs"] * u["otherRatio"])
        return {g: int(round(v * size / 10) * 10) for g, v in per.items()}

    def farm_share(s: str) -> float | None:
        v = n587["farmSharePct"].get(s)
        return None if v is None else round(v / 100, ROUND_SHARE)

    def uptake(s: str) -> dict[str, float] | None:
        if s not in nfsa["rural"]:
            return None
        farm = farm_share(s) if farm_share(s) is not None else farm_share(ALL_INDIA)
        a = ASSUMED["groups.rationUptake"]
        r = match_mean({g: a[g] for g in RURAL_GROUPS}, rural_weights(farm, small_nat), nfsa["rural"][s] / 100)
        u = match_mean({g: a[g] for g in URBAN_GROUPS}, urban_w, nfsa["urban"][s] / 100)
        return {g: round(v, ROUND_SHARE) for g, v in {**r, **u}.items()}

    income = dict(ASSUMED["groups.incomeFallPerYieldFall"])
    income["small_farm"], income["large_farm"] = round(n587["cropShareSmall"], 2), round(n587["cropShareLarge"], 2)

    def per_state(f) -> dict:
        return {s: v for s in states if (v := f(s)) is not None}

    return {
        "household.size": dict(national=size, byState={}),
        "population.farmShareOfRural": dict(national=farm_share(ALL_INDIA), byState=per_state(farm_share)),
        "population.smallMarginalFallback": dict(national=small_nat, byState={}),
        "groups.stapleShareOfFoodBudget": dict(national=staple(ALL_INDIA), byState=per_state(staple)),
        "groups.monthlyFoodBudgetInr": dict(national=budget(ALL_INDIA), byState=per_state(budget)),
        "groups.rationUptake": dict(national=uptake(ALL_INDIA), byState=per_state(uptake)),
        "groups.incomeFallPerYieldFall": dict(national=income, byState={}),
        "children.underweightFallbackPct": dict(national=nfhs["underweight"][ALL_INDIA], byState={s: nfhs["underweight"][s] for s in states if s in nfhs["underweight"]}),
    }


def param_set(values: dict | None, state: str | None) -> dict:
    """The parameter set the engine would run with: assumed, or the recommended calibrated values for a State with fall-backs."""
    p = json.loads(json.dumps(ASSUMED))
    if values is None:
        return p
    for pid, v in values.items():
        if pid in REVIEW_FIRST:
            continue
        got = v["byState"].get(state) if state else None
        p[pid] = json.loads(json.dumps(got if got is not None else v["national"]))
    return p


# ---- The engine's no-response case, in Python ------------------------------------------------------

def share_above(mean: float, bar: float, spread: float) -> float:
    if mean <= 0:
        return 1.0 if bar <= 0 else 0.0
    return min(1.0, max(0.0, (mean * (1 + spread) - bar) / (2 * mean * spread)))


def cutting_meals(d: dict, p: dict, yield_change_pct: float, cut_threshold: float | None = None) -> dict[str, float]:
    """People cutting meals or migrating in the worst month, by group, with no response and no supply cut.

    Mirrors householdGroups() and runCase() in web/lib/food/engine.ts for an empty plan.
    """
    pop = max(0.0, d["pop"] or 0.0)
    rural = min(1.0, max(0.0, d["rural"])) if isinstance(d["rural"], (int, float)) else p["population.ruralShareFallback"]
    small = min(1.0, max(0.0, d["smallMarginal"])) if isinstance(d["smallMarginal"], (int, float)) else p["population.smallMarginalFallback"]
    farm, poor = p["population.farmShareOfRural"], p["population.urbanPoorShare"]
    shares = dict(small_farm=rural * farm * small, large_farm=rural * farm * (1 - small), rural_labour=rural * (1 - farm),
                  urban_poor=(1 - rural) * poor, urban_other=(1 - rural) * (1 - poor))
    people = {g: pop * shares[g] for g in GROUPS}
    own, inc, upt, stp, cus = (p["groups." + k] for k in ("ownFoodShare", "incomeFallPerYieldFall", "rationUptake", "stapleShareOfFoodBudget", "cushion"))
    loss = min(1.0, max(0.0, -yield_change_pct / 100))
    price = p["shocks.pricePassThrough"] * loss
    benef = sum(people[g] * upt[g] for g in GROUPS)
    has_pds = isinstance(d["pdsT"], (int, float)) and d["pdsT"] >= 0
    base_kg = 0.0 if benef <= 0 else (d["pdsT"] * 1000 / 12 / benef if has_pds else p["ration.fallbackKgPerPersonMonth"])
    base_share = min(1.0, base_kg / NEED_KG_MONTH)
    has_prod = isinstance(d["prodT"], (int, float)) and d["prodT"] >= 0
    own_need = sum(people[g] * own[g] * NEED_T for g in GROUPS)
    own_scale = min(1.0, d["prodT"] / own_need) if has_prod and own_need > 0 else 1.0
    bar = p["ladder.thresholds"]["cut_meals"] if cut_threshold is None else cut_threshold
    season = max(p["calendar.seasonalStress"])
    out = {}
    for g in GROUPS:
        own_eff, own_lost = own[g] * own_scale * (1 - loss), own[g] * own_scale * loss
        bought = max(0.0, 1 - own_eff - upt[g] * base_share)
        s = season * (stp[g] * (bought * price + own_lost) + inc[g] * loss)
        out[g] = people[g] * share_above(s, bar + cus[g], p["groups.spread"])
    out["_rural_people"] = sum(people[g] for g in RURAL_GROUPS)
    out["_urban_people"] = sum(people[g] for g in URBAN_GROUPS)
    return out


# ---- The cut-meals threshold: an indirect fit -------------------------------------------------------

def spearman(a: list[float], b: list[float]) -> float | None:
    if len(a) < 3 or len(set(a)) < 2 or len(set(b)) < 2:
        return None

    def rank(v: list[float]) -> np.ndarray:
        order = np.argsort(v, kind="mergesort")
        r = np.empty(len(v))
        i = 0
        while i < len(v):
            j = i
            while j + 1 < len(v) and v[order[j + 1]] == v[order[i]]:
                j += 1
            r[order[i: j + 1]] = (i + j) / 2 + 1
            i = j + 1
        return r

    return float(np.corrcoef(rank(a), rank(b))[0, 1])


def threshold_fit(districts: list[dict], backtest: list[dict], values: dict, survey: dict) -> dict:
    """Fit the cut-meals threshold to the 2009-10 food adequacy survey on half the States; test on the rest."""
    year = next(y for y in backtest if y["year"] == SHOCK_YEAR)
    actual = {r["lgd"]: r["actual"] for r in year["rows"] if isinstance(r["actual"], (int, float))}
    points = []
    for state in sorted(s for s in survey["pct"]["rural"] if s != ALL_INDIA):
        ds = [d for d in districts if d["state"] == state and d["lgd"] in actual]
        if not ds:
            continue
        for sector in ("rural", "urban"):
            points.append(dict(state=state, sector=sector, observed=survey["pct"][sector][state], districts=ds, n=len(ds)))
    states = sorted({p["state"] for p in points})
    train_states = set(states[0::2])

    def modelled(point: dict, t: float, calibrated: bool) -> float:
        groups = RURAL_GROUPS if point["sector"] == "rural" else URBAN_GROUPS
        cut = people = 0.0
        for d in point["districts"]:
            p = param_set(values if calibrated else None, d["state"])
            r = cutting_meals(d, p, actual[d["lgd"]], t)
            cut += sum(r[g] for g in groups)
            people += r["_" + point["sector"] + "_people"]
        return 100 * cut / people if people > 0 else 0.0

    def run(calibrated: bool) -> dict:
        train = [p for p in points if p["state"] in train_states]
        test = [p for p in points if p["state"] not in train_states]
        sse = [sum((modelled(p, float(t), calibrated) - p["observed"]) ** 2 for p in train) for t in THRESHOLD_GRID]
        best = float(THRESHOLD_GRID[int(np.argmin(sse))])
        obs_tr, obs_te = [p["observed"] for p in train], [p["observed"] for p in test]
        mod_tr, mod_te = [modelled(p, best, calibrated) for p in train], [modelled(p, best, calibrated) for p in test]
        mean_tr = float(np.mean(obs_tr))
        mae = lambda a, b: float(np.mean(np.abs(np.array(a) - np.array(b))))
        current = ASSUMED["ladder.thresholds"]["cut_meals"]
        out = dict(
            fittedThreshold=best,
            atGridEdge=bool(best in (float(THRESHOLD_GRID[0]), float(THRESHOLD_GRID[-1]))),
            train=dict(points=len(train), maePp=round(mae(mod_tr, obs_tr), 3), rho=spearman(mod_tr, obs_tr)),
            heldOut=dict(points=len(test), maePp=round(mae(mod_te, obs_te), 3), rho=spearman(mod_te, obs_te),
                         baselineMaePp=round(mae([mean_tr] * len(test), obs_te), 3),
                         meanModelledPct=round(float(np.mean(mod_te)), 3), meanObservedPct=round(float(np.mean(obs_te)), 3)),
            atAssumedThreshold=dict(threshold=current, meanModelledPct=round(float(np.mean([modelled(p, current, calibrated) for p in points])), 3),
                                    meanObservedPct=round(float(np.mean([p["observed"] for p in points])), 3)),
            points=[dict(state=p["state"], sector=p["sector"], heldOut=p["state"] not in train_states, districts=p["n"], observedPct=p["observed"],
                         modelledPct=round(modelled(p, best, calibrated), 3), modelledAtAssumedPct=round(modelled(p, current, calibrated), 3)) for p in points],
        )
        for part in (out["train"], out["heldOut"]):
            part["rho"] = None if part["rho"] is None else round(part["rho"], 3)
        h = out["heldOut"]
        out["passes"] = bool(h["rho"] is not None and h["rho"] >= MIN_HELD_OUT_RHO and h["maePp"] < h["baselineMaePp"] and not out["atGridEdge"])
        return out

    with_cal, with_assumed = run(True), run(False)
    return dict(
        target="Share of households not getting two square meals a day in some or all months, July 2009 - June 2010, major States, rural and urban (NSS Report no. 547, Table S2, page 23).",
        model=f"The engine's no-response case run for every district with a {SHOCK_YEAR} crop-year outcome in the back-test file, using that year's measured yield change, summed to State and sector.",
        indirect="This is an indirect fit. The survey records what households said about a whole year; the engine counts people past a threshold in the worst month. District population and ration grain are today's, not 2009's. The survey's own text warns that proportions this small are estimated from very few sample households.",
        shockYear=SHOCK_YEAR,
        districtsUsed=sum(p["n"] for p in points) // 2,
        split=dict(rule="States in alphabetical order; every second one is held out.", train=sorted(train_states), heldOut=sorted(set(states) - train_states)),
        adoptionRule=f"Adopt only if, on held-out States, the rank correlation is at least {MIN_HELD_OUT_RHO}, the mean absolute error beats predicting the training mean, and the fitted value is not at the edge of the search grid.",
        grid=[float(THRESHOLD_GRID[0]), float(THRESHOLD_GRID[-1]), 0.005],
        withCalibratedParameters=with_cal,
        withAssumedParameters=with_assumed,
        adopted=bool(with_cal["passes"]),
    )


# ---- Output ----------------------------------------------------------------------------------------

def ref(source: str, table: str, page: int | str) -> dict:
    s = SOURCES[source]
    return dict(source=source, title=s["title"], publisher=s["publisher"], table=table, page=str(page), period=s["period"], url=s["url"])


def engine_mean(values: dict[str, float], weights: dict[str, float]) -> float:
    return sum(values[g] * weights[g] for g in weights) / sum(weights.values())


def parameters(x: dict, values: dict, fit: dict) -> list[dict]:
    hces, nfhs, n587, n565, nfsa = x["hces"], x["nfhs"], x["nss587"], x["nss565"], x["nfsa"]
    A = ASSUMED
    farm_nat, small_nat = values["population.farmShareOfRural"]["national"], values["population.smallMarginalFallback"]["national"]
    rw_assumed = rural_weights(A["population.farmShareOfRural"], A["population.smallMarginalFallback"])
    uw = dict(urban_poor=A["population.urbanPoorShare"], urban_other=1 - A["population.urbanPoorShare"])
    own_rural = engine_mean({g: A["groups.ownFoodShare"][g] for g in RURAL_GROUPS}, rw_assumed)
    upt_rural = engine_mean({g: A["groups.rationUptake"][g] for g in RURAL_GROUPS}, rw_assumed)
    upt_urban = engine_mean({g: A["groups.rationUptake"][g] for g in URBAN_GROUPS}, uw)
    stp_rural = engine_mean({g: A["groups.stapleShareOfFoodBudget"][g] for g in RURAL_GROUPS}, rw_assumed)
    stp_urban = engine_mean({g: A["groups.stapleShareOfFoodBudget"][g] for g in URBAN_GROUPS}, uw)
    hr, hu = hces["rural"][ALL_INDIA], hces["urban"][ALL_INDIA]
    cal = with_cal = fit["withCalibratedParameters"]
    h = with_cal["heldOut"]

    def P(pid, label, unit, status, basis, use, survey, note, sources, scope, date, gap=None, calibrated=True):
        v = values.get(pid) if calibrated else None
        return dict(id=pid, label=label, unit=unit, status=status, basis=basis, engineUse=use, assumed=A[pid],
                    calibrated=None if v is None else v["national"], byState=None if v is None or not v["byState"] else v["byState"],
                    survey=survey, gap=gap, note=note, sources=sources, scope=scope, date=date)

    return [
        P("groups.stapleShareOfFoodBudget", "Grain as a share of the food budget", "share of the food budget", "calibrated", "measured", True,
          [dict(label="Rural India: cereals, pulses and gram as a share of food spending", value=round(hr["stapleShareOfFood"], 3)),
           dict(label="Urban India: cereals, pulses and gram as a share of food spending", value=round(hu["stapleShareOfFood"], 3)),
           dict(label="Rural India: food as a share of all consumption spending", value=round(hr["foodSharePct"] / 100, 3)),
           dict(label="Urban India: food as a share of all consumption spending", value=round(hu["foodSharePct"] / 100, 3))],
          "Spending includes the survey's imputed value of home-grown food and of free ration grain, so the share is the value of all grain eaten over the value of all food eaten. The report gives this by State and sector, not by household type, so every rural group takes the rural figure and every urban group the urban figure.",
          [ref("hces2324", "Statements 11R and 11U, rows 1-4 and 15", "129-140")], "State by sector (36 States and Union Territories)", "2023-24",
          gap=dict(rural=round(hr["stapleShareOfFood"] - stp_rural, 3), urban=round(hu["stapleShareOfFood"] - stp_urban, 3), assumedRuralMean=round(stp_rural, 3), assumedUrbanMean=round(stp_urban, 3))),
        P("groups.monthlyFoodBudgetInr", "Monthly food budget per household", "INR per household per month", "calibrated", "modelled", True,
          [dict(label="Rural India: food spending per person per month (INR)", value=hr["foodRs"]),
           dict(label="Urban India: food spending per person per month (INR)", value=hu["foodRs"]),
           dict(label="Rural India: spending of farm households relative to all rural households", value=round(hr["farmRatio"], 3)),
           dict(label="Rural India: spending of farm-labour households relative to all rural households", value=round(hr["labourRatio"], 3)),
           dict(label="Urban India: spending of the lowest 30% of people relative to all urban people", value=round(hu["poorRatio"], 3))],
          "Food spending per person, scaled by how the group's total spending compares with its sector's average, times the household size. Farm groups use 'self-employed in agriculture', labour uses 'casual labour in agriculture', urban poor the lowest 30% of people by spending. The group's food share is taken as the sector's, which understates what poorer groups spend on food. Small and larger farm households are not separated in the report.",
          [ref("hces2324", "Statements 10R and 10U row 15; Statement 13R cols 2, 6, 9; Statement 2U", "117-128, 143, 82"), ref("nfhs5", "Table 2.14", 86)],
          "State by sector", "2023-24"),
        P("groups.rationUptake", "Share of each group drawing rations", "share of people in the group", "calibrated", "modelled", True,
          [dict(label="All India, rural: people covered under the Act", value=nfsa["rural"][ALL_INDIA] / 100),
           dict(label="All India, urban: people covered under the Act", value=nfsa["urban"][ALL_INDIA] / 100)],
          "The assumed pattern across groups is kept and scaled so that each State's rural and urban averages equal the coverage fixed for it under the National Food Security Act. This is entitlement, not measured use: a covered person is taken to draw rations.",
          [ref("nfsa", "Percentage coverage based on 2011-12 NSSO data", "About NFSA")], "State by sector (34 States and Union Territories)", "coverage under the 2013 Act",
          gap=dict(rural=round(nfsa["rural"][ALL_INDIA] / 100 - upt_rural, 3), urban=round(nfsa["urban"][ALL_INDIA] / 100 - upt_urban, 3), assumedRuralMean=round(upt_rural, 3), assumedUrbanMean=round(upt_urban, 3))),
        P("groups.incomeFallPerYieldFall", "Fall in the food budget per unit fall in yield", "share per unit share", "calibrated", "modelled", "groups.incomeFallPerYieldFall" not in REVIEW_FIRST,
          [dict(label="Crop income as a share of income, farm households with up to 2 ha", value=round(n587["cropShareSmall"], 3)),
           dict(label="Crop income as a share of income, farm households with over 2 ha", value=round(n587["cropShareLarge"], 3))],
          "Derived, not measured: the share of a farm household's income that comes from crops, on the reading that crop income falls in step with yield and food spending in step with income. Larger farms can draw on savings, which the cushion already represents, so the figure for them is an upper reading. No survey figure links labour or urban incomes to yield; those three stay assumed. Offered for review; not recommended for the engine without it.",
          [ref("nss587", "Statement 5.1B cols 4 and 7, weighted by Statement 1.3 (all social groups)", "116, 77")], "All India, two farm groups", "2018-19",
          gap=dict(small_farm=round(n587["cropShareSmall"] - A["groups.incomeFallPerYieldFall"]["small_farm"], 3), large_farm=round(n587["cropShareLarge"] - A["groups.incomeFallPerYieldFall"]["large_farm"], 3))),
        P("household.size", "People per household", "people per household", "calibrated", "measured", True,
          [dict(label="India: mean household size", value=nfhs["size"]["total"]), dict(label="Rural", value=nfhs["size"]["rural"]), dict(label="Urban", value=nfhs["size"]["urban"])],
          "The engine uses one household size for every group, so the national figure is used.",
          [ref("nfhs5", "Table 2.14", 86)], "All India", "2019-21", gap=round(nfhs["size"]["total"] - A["household.size"], 2)),
        P("population.farmShareOfRural", "Farm households among rural people", "share of rural people", "calibrated", "measured", True,
          [dict(label="India: agricultural households among rural households", value=farm_nat)],
          "The survey counts households, the engine people; the two are taken as equal.",
          [ref("nss587", "Statement 1.1.1 col 5 (all India also Statement 1.1)", "130, 75")], "State (28 States)", "2018-19", gap=round(farm_nat - A["population.farmShareOfRural"], 3)),
        P("population.smallMarginalFallback", "Small and marginal farms, where the district has no figure", "share of farm households", "calibrated", "measured", True,
          [dict(label="India: operational holdings of up to 2 ha", value=small_nat)],
          "Used only for districts with no Agricultural Census figure.",
          [ref("nss587", "Statement 2.9 col 2, marginal plus small", 88)], "All India", "2018-19", gap=round(small_nat - A["population.smallMarginalFallback"], 3)),
        P("children.underweightFallbackPct", "Children underweight, where the district has no figure", "percent of under-fives", "calibrated", "measured", True,
          [dict(label="India: children under five underweight (%)", value=nfhs["underweight"][ALL_INDIA])],
          "Used only for districts with no underweight rate of their own; the State's rate replaces the single national guess.",
          [ref("nfhs5", "Table 10.2, weight-for-age below -2 SD", "427-429")], "State (36 States and Union Territories)", "2019-21",
          gap=round(nfhs["underweight"][ALL_INDIA] - A["children.underweightFallbackPct"], 1)),
        P("groups.ownFoodShare", "Share of grain need grown by the household", "share of grain need", "checked", "assumed", False,
          [dict(label="Rural India: cereals eaten that came from home produce", value=round(n565["cereals"] / 100, 3)),
           dict(label="Rural India: pulses eaten that came from home produce", value=round(n565["pulses"] / 100, 3)),
           dict(label="Engine: average over rural groups at the assumed values", value=round(own_rural, 3))],
          "The survey gives one rural figure, not one per group. The assumed group values average to about the same share across rural people, so they are kept. The survey is from 2011-12.",
          [ref("nss565", "Statement 7-A col 3", 36)], "All India, rural", "2011-12", gap=round(n565["cereals"] / 100 - own_rural, 3), calibrated=False),
        P("ladder.thresholds", "Shortfall at which a household cuts meals (and the other rungs)", "uncovered share of the food budget", "assumed", "assumed", False,
          [dict(label="Fitted cut-meals threshold (calibrated parameters, training States)", value=with_cal["fittedThreshold"]),
           dict(label="Held-out States: rank correlation, modelled against survey", value=h["rho"]),
           dict(label="Held-out States: mean absolute error (points)", value=h["maePp"]),
           dict(label="Held-out States: error from predicting the training mean (points)", value=h["baselineMaePp"])],
          ("An indirect fit to the 2009-10 food adequacy survey passed its held-out check; the fitted cut-meals threshold is offered with the migrate rung moved in proportion."
           if fit["adopted"] else
           "An indirect fit to the 2009-10 food adequacy survey was tried and did not pass its held-out check, so the threshold stays assumed. "
           + ("The best fit sat at the edge of the search, which amounts to predicting that nobody cuts meals: the engine places the hardship in States with the largest 2009 harvest losses, the survey in Odisha and West Bengal. " if with_cal["atGridEdge"] else "")
           + fit["indirect"]),
          [ref("nss547", "Table S2 cols 4-5", 23)], "17 major States by sector", "2009-10", calibrated=False),
        P("ration.fallbackKgPerPersonMonth", "Ration per user, where the district has no offtake figure", "kg per ration user per month", "assumed", "assumed", False, [],
          "No fetched table states the entitlement per person; left as assumed.", [], "", "", calibrated=False),
        P("population.urbanPoorShare", "Urban people counted as poor", "share of urban people", "assumed", "assumed", False, [],
          "No published table read here defines an urban poor share that matches the engine's group; left as assumed.", [], "", "", calibrated=False),
        P("population.ruralShareFallback", "Rural share, where the district has no figure", "share of people", "assumed", "assumed", False, [],
          "The district file carries the Census share for all but a few districts; no survey table read here gives a population share; left as assumed.", [], "", "", calibrated=False),
        P("groups.cushion", "Shortfall absorbed before eating changes", "share of the food budget", "assumed", "assumed", False, [],
          "No survey counterpart in published tables; left as assumed.", [], "", "", calibrated=False),
        P("groups.spread", "Spread of stress within a group", "half-width as a share of the mean", "assumed", "assumed", False, [],
          "No survey counterpart in published tables; left as assumed.", [], "", "", calibrated=False),
        P("children.baseShareAtRisk", "Under-fives at risk in households cutting meals", "share of under-fives", "assumed", "assumed", False, [],
          "No survey counterpart in published tables; left as assumed.", [], "", "", calibrated=False),
    ]


def comparison_rows(params: list[dict]) -> list[dict]:
    rows = []
    for p in params:
        if isinstance(p["assumed"], dict):
            for g, a in p["assumed"].items():
                c = p["calibrated"][g] if isinstance(p["calibrated"], dict) else None
                rows.append(dict(parameter=p["id"], item=g, assumed=a, calibrated_national="" if c is None else c, gap="" if c is None else round(c - a, 3), status=p["status"], recommended_for_engine=p["engineUse"]))
        else:
            c = p["calibrated"]
            rows.append(dict(parameter=p["id"], item="", assumed=p["assumed"], calibrated_national="" if c is None else c, gap="" if c is None else round(c - p["assumed"], 3), status=p["status"], recommended_for_engine=p["engineUse"]))
    return rows


def write_csv(path: Path, rows: list[dict]) -> None:
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


def main() -> None:
    districts = json.loads((DATA / "districts.json").read_text())
    backtest = json.loads((DATA / "backtest.json").read_text())
    known = {key(s): s for s in {d["state"] for d in districts}}
    states = sorted(known.values())

    x = dict(hces=extract_hces(known), nfhs=extract_nfhs(known), nss587=extract_nss587(known), nss565=extract_nss565(),
             nss547=extract_nss547(known), nfsa=extract_nfsa(known))
    values = build_values(x, states)
    fit = threshold_fit(districts, backtest, values, x["nss547"])
    if fit["adopted"]:
        t = fit["withCalibratedParameters"]["fittedThreshold"]
        a = ASSUMED["ladder.thresholds"]
        ladder = dict(a, cut_meals=t, migrate=round(t * a["migrate"] / a["cut_meals"], 3))
        if ladder["cut_meals"] > a["borrow_sell"]:
            values["ladder.thresholds"] = dict(national=ladder, byState={})
        else:
            fit["adopted"] = False
    params = parameters(x, values, fit)
    if fit["adopted"]:
        for p in params:
            if p["id"] == "ladder.thresholds":
                p.update(status="calibrated", basis="modelled", calibrated=values["ladder.thresholds"]["national"])
    today = dt.date.today().isoformat()

    used = {s for p in params for s in (r["source"] for r in p["sources"])}
    artefact = dict(
        builtAt=today,
        engineParamsVersion=ENGINE_PARAMS_VERSION,
        groups=list(GROUPS),
        states=states,
        parameters=params,
        thresholdFit={k: v for k, v in fit.items() if k not in ("withAssumedParameters",)} | dict(
            withCalibratedParameters={k: v for k, v in fit["withCalibratedParameters"].items()},
            withAssumedParameters={k: v for k, v in fit["withAssumedParameters"].items() if k != "points"}),
        sources={k: dict(title=v["title"], publisher=v["publisher"], url=v["url"], period=v["period"]) for k, v in SOURCES.items() if k in used},
        caveats=[
            "Survey tables give averages for a State's rural or urban people, not for the engine's five household groups. Where a group value is set from a sector average, differences between groups inside the sector are lost.",
            "The surveys are from different years (2009-10 to 2023-24). Each parameter shows its own survey period.",
            "Ration coverage is the share of people entitled under the Act, not a measured count of people who collect grain.",
            "The thresholds of the coping ladder, the cushion and the spread within a group have no survey counterpart and remain assumed.",
        ],
    )
    OUT_APP.write_text(json.dumps(artefact, indent=1, ensure_ascii=False) + "\n")

    write_csv(HERE / "survey_table.csv", ROWS)
    write_csv(HERE / "comparison.csv", comparison_rows(params))

    # Parity cases for the TypeScript check: the engine's own count, with assumed and with calibrated values.
    modelled = [d for d in districts if d["shock"].get("elnino_strong")]
    step = max(1, len(modelled) // FIXTURE_DISTRICTS)
    cases = []
    for d in modelled[::step][:FIXTURE_DISTRICTS]:
        for scenario in ("elnino", "elnino_strong"):
            y = d["shock"][scenario]["p10"]
            for mode in ("assumed", "calibrated"):
                p = param_set(values if mode == "calibrated" else None, d["state"])
                r = cutting_meals(d, p, y)
                cases.append(dict(lgd=d["lgd"], state=d["state"], scenario=scenario, yieldChangePct=y, mode=mode,
                                  expected=dict(cutting=sum(r[g] for g in GROUPS), byGroup={g: r[g] for g in GROUPS})))
    (HERE / "fixture.json").write_text(json.dumps(dict(builtAt=today, engineParamsVersion=ENGINE_PARAMS_VERSION, assumed=ASSUMED, cases=cases), indent=1) + "\n")

    card = dict(
        name="HELIOS household model calibration",
        purpose="Checks each assumed household parameter of the food engine against a published survey table and proposes a replacement where one exists.",
        builtAt=today,
        label="Survey figures are measured by the surveys cited. Values built from them by a stated rule are modelled. Everything else is assumed.",
        engineParamsVersion=ENGINE_PARAMS_VERSION,
        extraction=dict(rows=len(ROWS), checks="Each table is checked against its own totals, printed all-India lines, or a second table; the run stops on any mismatch.",
                        indicators=sorted({r["indicator"] for r in ROWS})),
        parameters=[dict(id=p["id"], status=p["status"], basis=p["basis"], recommendedForEngine=p["engineUse"], assumed=p["assumed"], calibratedNational=p["calibrated"],
                         statesWithOwnValue=0 if not p["byState"] else len(p["byState"]), gap=p["gap"], sources=[f'{s["source"]}: {s["table"]}, p. {s["page"]}' for s in p["sources"]]) for p in params],
        thresholdFit=fit,
        sources=SOURCES,
    )
    (HERE / "model_card.json").write_text(json.dumps(card, indent=1, ensure_ascii=False) + "\n")

    print(f"{len(ROWS)} survey figures extracted; {sum(p['status'] == 'calibrated' for p in params)} parameters calibrated, "
          f"{sum(p['status'] == 'checked' for p in params)} checked and kept, {sum(p['status'] == 'assumed' for p in params)} left assumed")
    c = fit["withCalibratedParameters"]
    print(f"cut-meals threshold fit: {c['fittedThreshold']} (held-out rho {c['heldOut']['rho']}, MAE {c['heldOut']['maePp']} vs baseline {c['heldOut']['baselineMaePp']}); adopted: {fit['adopted']}")
    print(f"wrote {OUT_APP.relative_to(HERE.parent.parent)}")


if __name__ == "__main__":
    try:
        main()
    except ExtractionError as exc:
        print(f"extraction check failed: {exc}", file=sys.stderr)
        sys.exit(1)
