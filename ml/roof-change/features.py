"""Per-roof features from the fetched Sentinel-2 windows.

Run (from this folder):
    .venv/bin/python -I features.py

For each matched roof (work/roofs.json) the pixels whose centre falls inside the outline are read
from every band of every scene. A pixel counts in a scene when the scene classification (20 m)
does not mark it as cloud, cloud shadow, cirrus, saturated or missing. "Dark area" pixels are kept:
solar panels are dark, and dropping them would remove the thing being looked for. A period's value
for a pixel is the mean over that period's scenes in which the pixel counts.

Features (reflectance is digital number x scale + offset from the catalogue record):
    state  (2021):   mean of each band; within-roof standard deviation of the 10 m bands; NDVI;
                     blue / near-infrared; NDBI; swir22 / swir16; visible brightness and its
                     10th percentile within the roof.
    change (2021 minus 2018): difference of each band mean, of NDVI, of blue / near-infrared and
                     of brightness.
    size:            number of 10 m pixel centres inside the outline.
    controls:        the state features computed on the 2018 pixels (before_*), and on the 2021
                     pixels around the roof but outside it (ring_*: the outline's bounding box
                     padded by RING_M, minus the roof). Used by train.py to test whether a score
                     comes from the roof or from the kind of building and its neighbourhood.

Roofs with fewer than MIN_PIXELS usable pixels in either period are dropped and counted.
Writes work/features.json.
"""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

import numpy as np
import rasterio
from rasterio.features import geometry_mask
from rasterio.warp import transform_geom
from rasterio.windows import from_bounds

HERE = Path(__file__).resolve().parent
RAW = HERE / "raw"
MIN_PIXELS = 4
RING_M = 50                        # surroundings: the outline's bounding box padded by this, minus the roof
TEN_M = ("blue", "green", "red", "nir")
TWENTY_M = ("swir16", "swir22")
BANDS = TEN_M + TWENTY_M
SCL_REJECT = (0, 1, 3, 8, 9, 10)   # missing, saturated, cloud shadow, cloud (medium, high), cirrus

STATE = [f"{b}_mean" for b in BANDS] + [f"{b}_sd" for b in TEN_M] + ["ndvi", "blue_nir", "ndbi", "swir_ratio", "bright", "bright_p10"]
CHANGE = [f"d_{b}" for b in BANDS] + ["d_ndvi", "d_blue_nir", "d_bright"]


def load_scenes():
    manifest = json.loads((RAW / "manifest.json").read_text())
    scenes: dict[str, dict] = {}
    for name, v in manifest.items():
        if v.get("kind") == "band window":
            s = scenes.setdefault(v["scene"], {"period": v["period"], "bands": {}})
            s["bands"][v["band"]] = (HERE / name, v["scale"], v["offset"])
    return scenes


def period_stack(scenes, period):
    """Mean reflectance per pixel over the period's usable scenes: array [band, row, col], NaN where none."""
    total = count = None
    grid = None
    for scene in sorted(k for k, v in scenes.items() if v["period"] == period):
        bands = scenes[scene]["bands"]
        with rasterio.open(bands["scl"][0]) as src:
            scl = np.repeat(np.repeat(src.read(1), 2, axis=0), 2, axis=1)
        raw = {}
        for b in BANDS:
            with rasterio.open(bands[b][0]) as src:
                dn = src.read(1)
                if b in TWENTY_M:
                    dn = np.repeat(np.repeat(dn, 2, axis=0), 2, axis=1)
                elif grid is None:
                    grid = (src.transform, src.crs, dn.shape)
            raw[b] = dn
        ok = ~np.isin(scl, SCL_REJECT)
        for dn in raw.values():
            ok &= dn != 0
        if total is None:
            total, count = np.zeros((len(BANDS),) + scl.shape, dtype=np.float32), np.zeros(scl.shape, dtype=np.int16)
        for i, b in enumerate(BANDS):
            _, scale, offset = bands[b]
            total[i] += np.where(ok, raw[b].astype(np.float32) * np.float32(scale) + np.float32(offset), np.float32(0))
        count += ok
        del raw
    with np.errstate(invalid="ignore", divide="ignore"):
        total /= count
    total[:, count == 0] = np.nan
    return total, grid


def ratio(a, b):
    return float(a / b) if abs(b) > 1e-6 else 0.0


def describe(px: np.ndarray) -> dict:
    """px: [band, n] reflectance of the roof's usable pixels in one period."""
    m = dict(zip(BANDS, px.mean(axis=1).astype(float)))
    bright = px[:3].mean(axis=0)
    out = {f"{b}_mean": m[b] for b in BANDS}
    out.update({f"{b}_sd": float(px[i].std()) for i, b in enumerate(TEN_M)})
    out["ndvi"] = ratio(m["nir"] - m["red"], m["nir"] + m["red"])
    out["blue_nir"] = ratio(m["blue"], m["nir"])
    out["ndbi"] = ratio(m["swir16"] - m["nir"], m["swir16"] + m["nir"])
    out["swir_ratio"] = ratio(m["swir22"], m["swir16"])
    out["bright"] = float(bright.mean())
    out["bright_p10"] = float(np.percentile(bright, 10))
    return out


def main() -> None:
    scenes = load_scenes()
    before, grid = period_stack(scenes, "before")
    after, _ = period_stack(scenes, "after")
    transform, crs, shape = grid
    spec = json.loads((HERE / "work" / "roofs.json").read_text())
    listing = json.loads((HERE.parent.parent / "web" / "data" / "sg" / "buildings.json").read_text())["buildings"]
    kinds = {b["id"]: b.get("building_type") or "unknown" for b in listing}
    rows, dropped = [], Counter()
    for roof in spec["roofs"]:
        geom = transform_geom("EPSG:4326", crs, {"type": "Polygon", "coordinates": [roof["ring"]]})
        xs, ys = zip(*geom["coordinates"][0])
        win = from_bounds(min(xs) - RING_M, min(ys) - RING_M, max(xs) + RING_M, max(ys) + RING_M, transform).round_offsets().round_lengths()
        r0, c0, h, w = int(win.row_off), int(win.col_off), int(win.height), int(win.width)
        if r0 < 0 or c0 < 0 or r0 + h > shape[0] or c0 + w > shape[1]:
            dropped["outside the fetched window"] += 1
            continue
        inside = geometry_mask([geom], out_shape=(h, w), transform=rasterio.windows.transform(win, transform), invert=True)
        a, b = after[:, r0:r0 + h, c0:c0 + w][:, inside], before[:, r0:r0 + h, c0:c0 + w][:, inside]
        ring = after[:, r0:r0 + h, c0:c0 + w][:, ~inside]
        a, b, ring = (v[:, ~np.isnan(v).any(axis=0)] for v in (a, b, ring))
        n_inside = int(inside.sum())
        if n_inside < MIN_PIXELS:
            dropped[f"outline holds fewer than {MIN_PIXELS} pixel centres"] += 1
            continue
        if a.shape[1] < MIN_PIXELS or b.shape[1] < MIN_PIXELS:
            dropped[f"fewer than {MIN_PIXELS} cloud-free pixels in one period"] += 1
            continue
        fa, fb = describe(a), describe(b)
        feats = dict(fa)
        feats.update({f"before_{k}": v for k, v in fb.items()})
        feats.update({f"ring_{k}": v for k, v in (describe(ring) if ring.shape[1] >= MIN_PIXELS else fa).items()})
        feats.update({f"d_{k}": fa[f"{k}_mean"] - fb[f"{k}_mean"] for k in BANDS})
        feats.update({"d_ndvi": fa["ndvi"] - fb["ndvi"], "d_blue_nir": fa["blue_nir"] - fb["blue_nir"], "d_bright": fa["bright"] - fb["bright"]})
        cx, cy = float(np.mean(xs)), float(np.mean(ys))
        rows.append({"id": roof["id"], "area": roof["area"], "solar": bool(roof["solar"]), "type": kinds.get(roof["id"], "unknown"), "x": cx, "y": cy, "pixels": n_inside,
                     "clearAfter": int(a.shape[1]), "clearBefore": int(b.shape[1]), "features": {k: round(v, 6) for k, v in feats.items()}})
    (HERE / "work" / "features.json").write_text(json.dumps({"state": STATE, "change": CHANGE, "ringM": RING_M, "minPixels": MIN_PIXELS, "matchedRoofs": len(spec["roofs"]), "dropped": dict(dropped), "rows": rows}))
    pos = sum(r["solar"] for r in rows)
    px = sorted(r["pixels"] for r in rows)
    print(f"roofs with features: {len(rows)} ({pos} with solar, {len(rows) - pos} without); dropped: {dict(dropped)}")
    print("pixels per roof quartiles:", [px[int(q * (len(px) - 1))] for q in (0, .25, .5, .75, 1)])


if __name__ == "__main__":
    main()
