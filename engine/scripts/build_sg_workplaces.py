"""Workers by planning area of workplace, their usual mode, and where they live.

Reads the General Household Survey 2025 tables in engine/data/processed and writes
web/data/sg/workplaces.json. Run: python3 engine/scripts/build_sg_workplaces.py
"""
import csv
import json
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "engine" / "data" / "processed"
OUT = ROOT / "web" / "data" / "sg" / "workplaces.json"

MODE = {
    "Public Bus Only": "bus",
    "Private Chartered Bus/Van Only": "bus",
    "Rail (MRT/LRT) Only": "mrt",
    "Rail (MRT/LRT) & Public Bus Only": "mrt",
    "Combination of Rail (MRT/LRT) and/or Public Bus, with Other Modes": "mrt",
    "Taxi/Private Hire Car Only": "car",
    "Car Only": "car",
    "Lorry/Pickup Only": "car",
    "Motorcycle/Scooter Only": "car",
    "No Transport Required": "walk",
}


BAND_MID = {"Up to 15 mins": 8, "16 - 30 mins": 23, "31 - 45 mins": 38, "46 - 60 mins": 53, "More than 60 mins": 75}
PT_WALK_MIN = 10  # walking at the two ends of a public-transport trip (assumed)


def slug(name: str) -> str:
    return name.lower().replace("-", "_").replace(" ", "_")


def main() -> None:
    areas = json.loads((ROOT / "web" / "data" / "sg" / "areas.json").read_text())["areas"]
    ids = {a["id"] for a in areas}
    region_of = {a["id"]: a["region"] for a in areas}
    commuters = {a["id"]: a.get("commuters") or 0 for a in areas}
    region_commuters = defaultdict(float)
    for a in areas:
        region_commuters[a["region"]] += a.get("commuters") or 0

    workers = {}
    counts = defaultdict(lambda: defaultdict(float))
    with open(SRC / "mode_by_pa_work_2025.csv") as f:
        for r in csv.DictReader(f):
            if r["level"] != "2":
                continue
            i = slug(r["row"])
            if i not in ids:
                continue
            if r["col"] == "Total":
                workers[i] = float(r["value"])
            elif r["col"] in MODE:
                counts[i][MODE[r["col"]]] += float(r["value"])

    # Workers at each workplace by the region they live in.
    from_region = defaultdict(dict)
    with open(SRC / "work_pa_x_res_region_2025.csv") as f:
        for r in csv.DictReader(f):
            if r["level"] != "2" or not r["col"].endswith("|Total"):
                continue
            region = r["col"].split("|")[0]
            i = slug(r["row"])
            if region == "Total" or i not in ids:
                continue
            from_region[i][region] = float(r["value"])

    # Where each region's residents work, as shares over the listed workplaces.
    region_total = defaultdict(float)
    for i, by in from_region.items():
        for region, n in by.items():
            region_total[region] += n
    destinations = defaultdict(dict)
    for i, by in from_region.items():
        for region, n in by.items():
            if n > 0 and region_total[region] > 0:
                destinations[region][i] = round(n / region_total[region], 5)

    out = {}
    for i in sorted(workers):
        total = sum(counts[i].values())
        if workers[i] <= 0 or total <= 0:
            continue
        shares = {m: round(counts[i].get(m, 0) / total, 4) for m in ("car", "bus", "mrt", "walk")}
        shares["cycle"] = 0
        # Workers who also live in the area: those from the same region, split across the
        # region's areas in proportion to commuters. The survey gives home region only.
        same_region = from_region.get(i, {}).get(region_of[i], 0)
        share_home = commuters[i] / region_commuters[region_of[i]] if region_commuters[region_of[i]] else 0
        out[i] = {
            "workers": round(workers[i]),
            "shares": shares,
            "live_in_area_share": round(min(1.0, same_region * share_home / workers[i]), 4),
        }

    # Commute length by home area. The survey gives travel time in bands; distance is the length
    # at which the area's mix of car and public transport takes that long door to door.
    mc = json.loads((ROOT / "web" / "data" / "assumptions" / "mode_choice.json").read_text())
    speed, wait = mc["speed_kmh"], mc["access_wait_min"]
    pt_speed = 1 / (0.25 / speed["bus"] + 0.75 / speed["mrt"])  # most public-transport km are by rail
    pt_wait = 0.25 * wait["bus"] + 0.75 * wait["mrt"] + PT_WALK_MIN
    bands = defaultdict(dict)
    with open(SRC / "travel_time_by_pa_2025.csv") as f:
        for r in csv.DictReader(f):
            if r["level"] == "2" and r["col"] in BAND_MID:
                bands[slug(r["row"])][r["col"]] = float(r["value"])
    commute = {}
    for a in areas:
        b = bands.get(a["id"])
        if not b or sum(b.values()) <= 0:
            continue
        minutes = sum(BAND_MID[k] * v for k, v in b.items()) / sum(b.values())
        car = (a.get("car_share") or 0) + (a.get("taxi_share") or 0)
        pt = a.get("pt_share") or 0
        if car + pt <= 0:
            continue
        car, pt = car / (car + pt), pt / (car + pt)
        fixed = car * wait["car"] + pt * pt_wait
        per_km = 60 * (car / speed["car"] + pt / pt_speed)
        commute[a["id"]] = {"minutes": round(minutes, 1), "km": round(max(1.0, (minutes - fixed) / per_km), 2)}
    weights = {i: commuters[i] for i in commute}
    island_km = sum(commute[i]["km"] * weights[i] for i in commute) / max(1, sum(weights.values()))

    OUT.write_text(json.dumps({
        "_source": "General Household Survey 2025, Singapore Department of Statistics: employed residents by planning area of workplace and usual mode of transport to work; and by planning area of workplace and region of residence.",
        "_note": "live_in_area_share is estimated: workers from the same region are split across that region's areas in proportion to commuters, because the survey gives home region only.",
        "_commute_note": "commute.km is estimated from the survey's travel-time bands (midpoints 8, 23, 38, 53 and 75 minutes), the area's split between car and public transport, the engine's speeds and waits, and 10 minutes of walking at the two ends of a public-transport trip.",
        "areas": out,
        "commute": commute,
        "commute_km_island": round(island_km, 2),
        "destinations_by_home_region": destinations,
    }, indent=1))
    print(f"wrote {OUT} ({len(out)} areas)")


if __name__ == "__main__":
    main()
