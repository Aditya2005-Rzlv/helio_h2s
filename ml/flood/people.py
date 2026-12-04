"""Write where people live in the flooded area and when the water reaches them.

Usage: .venv/bin/python people.py <case_id> [<case_id> ...]

Reads the population grid and the stored depth frames of the baseline run and writes
web/data/flood/<case_id>/people.json: one record per block of BLOCK x BLOCK grid cells that
holds people and floods to 0.3 m or more. Each record carries the people in it and the hour (from
the first frame) at which the water crosses 0.3 m, 0.5 m and 1.0 m and falls back below 0.3 m.
The web app turns these into what people do under a warning (lib/flood/people.ts).

Crossing times are interpolated linearly between stored frames, so they are no finer than the
frame spacing allows. Run after export_app.py, which clears the case folder.
"""
from __future__ import annotations

import json
import sys
from datetime import datetime

import numpy as np

import run_case as rc
from cases import APP_OUT, CASES

BLOCK = 4  # grid cells per block side
LEVELS = (0.3, 0.5, 1.0)  # metres: water at the door, too deep to walk through safely, ground floor unusable


def first_crossing(depths: np.ndarray, hours: np.ndarray, level: float) -> np.ndarray:
    """Hour at which each cell's depth first reaches `level` (NaN where it never does)."""
    out = np.full(depths.shape[1:], np.nan)
    if (depths[0] >= level).any():
        out[depths[0] >= level] = hours[0]
    for k in range(1, len(hours)):
        a, b = depths[k - 1], depths[k]
        hit = np.isnan(out) & (a < level) & (b >= level)
        frac = np.where(hit, (level - a) / np.maximum(b - a, 1e-9), 0.0)
        out[hit] = hours[k - 1] + frac[hit] * (hours[k] - hours[k - 1])
    return out


def last_fall(depths: np.ndarray, hours: np.ndarray, level: float) -> np.ndarray:
    """Hour at which each cell's depth last falls below `level` (NaN where it is still above at the end, or never reached it)."""
    out = np.full(depths.shape[1:], np.nan)
    for k in range(len(hours) - 1, 0, -1):
        a, b = depths[k - 1], depths[k]
        hit = np.isnan(out) & (a >= level) & (b < level)
        frac = np.where(hit, (a - level) / np.maximum(a - b, 1e-9), 0.0)
        out[hit] = hours[k - 1] + frac[hit] * (hours[k] - hours[k - 1])
    still = depths[-1] >= level
    out[still] = np.nan
    return out


def export(case) -> None:
    grid = rc.load_grid(case)
    if "pop" not in grid:
        print(f"{case.id}: no population grid, nothing written")
        return
    results = json.loads((case.work / "results.json").read_text())
    base = np.load(case.work / "runs" / "baseline.npz")
    times = [datetime.strptime(ts, "%Y-%m-%d %H:%M") for ts in results["frame_times"]]
    hours = np.array([(t - times[0]).total_seconds() / 3600 for t in times])
    water = grid["perm_water"] | grid["fixed"] | grid["open_water"]
    depths = np.stack([np.where(water, 0.0, base[f"frame_{t:%Y%m%d%H%M}"]) for t in times]).astype("float64")
    pop = np.where(water, 0.0, grid["pop"]).astype("float64")

    cross = {lv: first_crossing(depths, hours, lv) for lv in LEVELS}
    fall = last_fall(depths, hours, LEVELS[0])
    peak = depths.max(axis=0)
    wet = ~np.isnan(cross[0.3]) & (pop > 0)

    g = case.grid
    ny, nx = pop.shape
    blocks = []
    for j0 in range(0, ny, BLOCK):
        for i0 in range(0, nx, BLOCK):
            sl = (slice(j0, j0 + BLOCK), slice(i0, i0 + BLOCK))
            w = wet[sl]
            if not w.any():
                continue
            p = pop[sl] * w
            people = float(p.sum())
            if people < 1:
                continue

            def mean_hour(arr):
                a = arr[sl]
                ok = w & ~np.isnan(a)
                return (float((a[ok] * p[ok]).sum() / p[ok].sum()), float(p[ok].sum() / people)) if ok.any() and p[ok].sum() > 0 else (None, 0.0)

            t03, _ = mean_hour(cross[0.3])
            t05, s05 = mean_hour(cross[0.5])
            t10, s10 = mean_hour(cross[1.0])
            tf, sf = mean_hour(fall)
            # Means over different sets of cells can fall out of order; a block cannot be deep before it is wet.
            if t05 is not None:
                t05 = max(t05, t03)
            if t10 is not None:
                t10 = max(t10, t05 if t05 is not None else t03)
            # Row 0 of the grid is the northern edge.
            lat = g.north - (j0 + min(BLOCK, ny - j0) / 2) * (g.north - g.south) / ny
            lng = g.west + (i0 + min(BLOCK, nx - i0) / 2) * (g.east - g.west) / nx
            r1 = lambda x: None if x is None else round(x, 1)
            blocks.append([round(lng, 5), round(lat, 5), round(people), r1(t03), r1(t05), round(s05, 2), r1(t10), round(s10, 2), r1(tf) if sf > 0.5 else None, round(float((peak[sl] * p).sum() / people), 2)])

    out = {
        "kind": "modelled (gridded population estimate on simulated depths)",
        "block_m": round(BLOCK * (g.dx_m + g.dy_m) / 2),
        "frame_hours": [round(float(h), 2) for h in hours],
        "start_local": results["frame_times"][0],
        "people_in_domain": round(float(pop.sum())),
        "people_in_blocks": round(sum(b[2] for b in blocks)),
        "fields": ["lng", "lat", "people", "hour_0p3m", "hour_0p5m", "share_reaching_0p5m", "hour_1p0m", "share_reaching_1p0m", "hour_below_0p3m", "peak_depth_m"],
        "notes": [
            "People are those in grid cells whose depth reaches 0.3 m, summed over the block; hours are people-weighted means over those cells, counted from start_local.",
            "hour_below_0p3m is null where most of the block is still in water at the last frame.",
        ],
        "blocks": blocks,
    }
    path = APP_OUT / case.id / "people.json"
    path.write_text(json.dumps(out, separators=(",", ":")))
    print(f"{case.id}: {len(blocks)} blocks, {out['people_in_blocks']:,} people, {path.stat().st_size / 1024:.0f} kB")


if __name__ == "__main__":
    ids = sys.argv[1:]
    if not ids:
        sys.exit(__doc__)
    for cid in ids:
        export(CASES[cid])
