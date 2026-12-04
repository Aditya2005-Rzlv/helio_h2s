"""Match each building in the BCA listing that carries a solar flag to a roof outline.

Run (from this folder):
    .venv/bin/python -I labels.py

Label: `solar_pv` in web/data/sg/buildings.json, taken by ingest/sg_buildings.py from the
field "installationofsolarpv" of the BCA Listing of Building Energy Performance Data 2020. It says
whether the owner reported a solar installation for the 2020 listing. It carries no install date,
no capacity and no share of the roof covered, so it labels a state ("has solar"), not a change.

Outline: OpenStreetMap building polygons already in the repo (data/district_vector.json for Jurong
East, data/areas/<id>/vector.json.gz elsewhere). A listed building is matched to the polygon that
contains its geocoded point; failing that, to the nearest polygon edge within MAX_SNAP_M. Buildings
with no polygon in reach are dropped and counted. Two listed buildings on one polygon keep the
polygon once, and only if their flags agree.

Writes work/roofs.json.
"""

from __future__ import annotations

import gzip
import json
import math
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA = HERE.parent.parent / "web" / "data"
OUT = HERE / "work" / "roofs.json"

MAX_SNAP_M = 25.0
LAT0 = math.radians(1.35)
KX = 111_320.0 * math.cos(LAT0)   # metres per degree of longitude at Singapore
KY = 110_574.0                    # metres per degree of latitude


def to_m(p):
    return (p[0] * KX, p[1] * KY)


def ring_area_m2(ring) -> float:
    pts = [to_m(p) for p in ring]
    return abs(sum(pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1] for i in range(len(pts) - 1))) / 2


def contains(ring, p) -> bool:
    x, y = p
    inside = False
    for i in range(len(ring) - 1):
        (x1, y1), (x2, y2) = ring[i], ring[i + 1]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def edge_distance_m(ring, p) -> float:
    px, py = to_m(p)
    best = math.inf
    for i in range(len(ring) - 1):
        (ax, ay), (bx, by) = to_m(ring[i]), to_m(ring[i + 1])
        dx, dy = bx - ax, by - ay
        t = 0.0 if dx == dy == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
        best = min(best, math.hypot(px - ax - t * dx, py - ay - t * dy))
    return best


def load_outlines(area: str):
    if area == "jurong_east":
        path = DATA / "district_vector.json"
        raw = json.loads(path.read_text()) if path.exists() else None
    else:
        path = DATA / "areas" / area / "vector.json.gz"
        raw = json.loads(gzip.open(path).read()) if path.exists() else None
    rings = []
    for b in (raw or {}).get("buildings", []):
        ring = b.get("polygon") or []
        if len(ring) >= 4:
            if ring[0] != ring[-1]:
                ring = ring + [ring[0]]
            xs, ys = [p[0] for p in ring], [p[1] for p in ring]
            rings.append((ring, (min(xs), min(ys), max(xs), max(ys))))
    return rings


def main() -> None:
    listing = json.loads((DATA / "sg" / "buildings.json").read_text())["buildings"]
    flagged = [b for b in listing if b.get("solar_pv") in (True, False)]
    by_area: dict[str, list] = {}
    for b in flagged:
        by_area.setdefault(b["area"], []).append(b)

    pad_x, pad_y = MAX_SNAP_M / KX, MAX_SNAP_M / KY
    dropped = Counter()
    matched: dict[tuple, dict] = {}
    for area, rows in sorted(by_area.items()):
        rings = load_outlines(area)
        if not rings:
            dropped["no outline file for the area"] += len(rows)
            continue
        for b in rows:
            p = (b["lng"], b["lat"])
            near = [(i, r) for i, (r, bb) in enumerate(rings) if bb[0] - pad_x <= p[0] <= bb[2] + pad_x and bb[1] - pad_y <= p[1] <= bb[3] + pad_y]
            hit = next(((i, r, "contains") for i, r in near if contains(r, p)), None)
            if hit is None and near:
                d, i, r = min((edge_distance_m(r, p), i, r) for i, r in near)
                hit = (i, r, "nearest") if d <= MAX_SNAP_M else None
            if hit is None:
                dropped["no outline within reach of the listed point"] += 1
                continue
            i, ring, how = hit
            key = (area, i)
            row = matched.get(key)
            if row is None:
                matched[key] = {"id": b["id"], "name": b["name"], "area": area, "solar": b["solar_pv"], "match": how,
                                "areaM2": round(ring_area_m2(ring), 1), "ring": ring, "listed": 1, "conflict": False}
            else:
                row["listed"] += 1
                row["conflict"] = row["conflict"] or row["solar"] != b["solar_pv"]

    roofs = [r for r in matched.values() if not r["conflict"]]
    dropped["listed buildings sharing an outline with a different flag"] += sum(r["listed"] for r in matched.values() if r["conflict"])
    shared = sum(r["listed"] - 1 for r in roofs)
    for r in roofs:
        del r["conflict"]
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps({
        "label": "solar_pv flag, BCA Listing of Building Energy Performance Data 2020 (state, no install date)",
        "outlines": "OpenStreetMap building polygons already in the repo (© OpenStreetMap contributors, ODbL)",
        "maxSnapM": MAX_SNAP_M,
        "listedWithFlag": len(flagged),
        "listedWithFlagTrue": sum(b["solar_pv"] for b in flagged),
        "dropped": dict(dropped),
        "listedMergedIntoSharedOutline": shared,
        "roofs": roofs,
    }))
    pos = sum(r["solar"] for r in roofs)
    print(f"listed with a flag: {len(flagged)} ({sum(b['solar_pv'] for b in flagged)} with solar)")
    print(f"roofs matched: {len(roofs)} ({pos} with solar, {len(roofs) - pos} without); dropped: {dict(dropped)}; merged: {shared}")
    areas = sorted(r["areaM2"] for r in roofs)
    print("outline area m2 quartiles:", [areas[int(q * (len(areas) - 1))] for q in (0, .25, .5, .75, 1)])
    print("match:", Counter(r["match"] for r in roofs), "areas:", len({r['area'] for r in roofs}))


if __name__ == "__main__":
    main()
