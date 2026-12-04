"""Turn the fetched NDVI maps into one greenness figure per district, year and season month.

Run (from this folder, after fetch.py):
    .venv/bin/python -I features.py

Input:  raw/ndvi_YYYY-MM/ndvi_YYYY-MM.png          maps from fetch.py (untrusted bytes: parsed here, never executed)
        raw/colormap/MODIS_L3_NDVI.xml             colour to NDVI interval
        ../../web/data/food/districts.json   district centres
Output: work/ndvi_district.json                    {lgd: {year: [June, July, August]}} mean NDVI, null where unusable

A district's figure is the mean NDVI of the valid pixels in a box of +/-BOX_DEG degrees around its
centre. The repository holds district centres but not boundaries, so the box stands in for the
district: it is not clipped to the boundary and not masked to cropland. Cloud, water and fill
pixels are transparent in the map and are left out; a box with too few valid pixels gives no figure.
"""

from __future__ import annotations

import json
import re
import struct
import sys
import zlib
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))        # -I leaves the script folder off the path; fetch.py lives beside this file
import fetch  # noqa: E402

RAW = HERE / "raw"
WORK = HERE / "work"
DISTRICTS = HERE.parent.parent / "web" / "data" / "food" / "districts.json"

BOX_DEG = 0.25                # half-width of the box around a district centre
MIN_VALID_SHARE = 0.25        # of the box's pixels; below this the month is unusable for the district
MAX_UNKNOWN_SHARE = 0.001     # opaque pixels whose colour is not in the table, before the map is rejected
MAX_PIXELS = 4_000_000


def read_png_rgba(path: Path) -> np.ndarray:
    """Decode an 8-bit RGBA, non-interlaced PNG with the standard library. Returns (height, width, 4) uint8."""
    b = path.read_bytes()
    if b[:8] != fetch.PNG_MAGIC:
        raise ValueError(f"{path.name}: not a PNG")
    pos, idat, head = 8, [], None
    while pos + 8 <= len(b):
        n, kind = struct.unpack(">I4s", b[pos:pos + 8])
        data = b[pos + 8:pos + 8 + n]
        pos += 12 + n
        if kind == b"IHDR":
            head = struct.unpack(">IIBBBBB", data)
        elif kind == b"IDAT":
            idat.append(data)
        elif kind == b"IEND":
            break
    if head is None:
        raise ValueError(f"{path.name}: no header")
    w, h, depth, colour, _, _, interlace = head
    if (depth, colour, interlace) != (8, 6, 0) or w * h > MAX_PIXELS or (w, h) != (fetch.WIDTH, fetch.HEIGHT):
        raise ValueError(f"{path.name}: unexpected image layout {head}")
    stride = w * 4 + 1
    d = zlib.decompressobj()
    raw = d.decompress(b"".join(idat), h * stride + 1)
    if len(raw) != h * stride:
        raise ValueError(f"{path.name}: pixel data has the wrong length")
    rows = np.frombuffer(raw, dtype=np.uint8).reshape(h, stride)
    filt, px = rows[:, 0], rows[:, 1:].astype(np.uint8).copy()
    if not filt.any():
        return px.reshape(h, w, 4)
    prev = np.zeros(w * 4, dtype=np.uint8)
    for y in range(h):                                   # general PNG row filters; the service normally uses none
        f, line = int(filt[y]), px[y]
        if f == 1:
            line[:] = np.cumsum(line.reshape(w, 4), axis=0, dtype=np.uint64).astype(np.uint8).reshape(-1)
        elif f == 2:
            line += prev
        elif f in (3, 4):
            cur, up = line.tolist(), prev.tolist()
            for i in range(len(cur)):
                a = cur[i - 4] if i >= 4 else 0
                if f == 3:
                    cur[i] = (cur[i] + ((a + up[i]) >> 1)) & 255
                else:
                    c = up[i - 4] if i >= 4 else 0
                    p = a + up[i] - c
                    pa, pb, pc = abs(p - a), abs(p - up[i]), abs(p - c)
                    cur[i] = (cur[i] + (a if pa <= pb and pa <= pc else up[i] if pb <= pc else c)) & 255
            line[:] = cur
        elif f != 0:
            raise ValueError(f"{path.name}: unknown row filter {f}")
        prev = line
    return px.reshape(h, w, 4)


def colour_table(path: Path):
    """Sorted colour keys (r<<16 | g<<8 | b) and the middle of each colour's NDVI interval (NaN for no data)."""
    text = path.read_text()
    keys, vals = [], []
    for m in re.finditer(r"<ColorMapEntry\b([^>]*)/>", text):
        attr = dict(re.findall(r'(\w+)="([^"]*)"', m.group(1)))
        r, g, b = (int(x) for x in attr["rgb"].split(","))
        lo, hi = (float(x) for x in attr["value"].strip("[]()").split(","))
        usable = attr.get("nodata") != "true" and attr.get("transparent") != "true"
        keys.append((r << 16) | (g << 8) | b)
        vals.append((lo + hi) / 2 if usable else np.nan)
    order = np.argsort(keys)
    keys, vals = np.array(keys, dtype=np.int64)[order], np.array(vals)[order]
    if keys.size < 100 or np.unique(keys).size != keys.size:
        raise ValueError("colour table is incomplete or ambiguous")
    return keys, vals


def ndvi_grid(path: Path, keys, vals):
    """NDVI per pixel (NaN where transparent or no data) and the share of opaque pixels with an unknown colour."""
    px = read_png_rgba(path).astype(np.int64)
    key = (px[..., 0] << 16) | (px[..., 1] << 8) | px[..., 2]
    opaque = px[..., 3] == 255
    at = np.clip(np.searchsorted(keys, key), 0, keys.size - 1)
    known = keys[at] == key
    grid = np.where(opaque & known, vals[at], np.nan)
    unknown = float((opaque & ~known).sum() / max(1, opaque.sum()))
    return grid, unknown, float(opaque.mean())


def main():
    WORK.mkdir(exist_ok=True)
    districts = json.loads(DISTRICTS.read_text())
    keys, vals = colour_table(RAW / "colormap" / "MODIS_L3_NDVI.xml")
    half = round(BOX_DEG / fetch.DEG_PER_PX)
    boxes = []
    for d in districts:
        col = int((d["lon"] - fetch.LON[0]) / fetch.DEG_PER_PX)
        row = int((fetch.LAT[1] - d["lat"]) / fetch.DEG_PER_PX)      # row 0 is the northern edge
        inside = half <= col < fetch.WIDTH - half and half <= row < fetch.HEIGHT - half
        boxes.append((d["lgd"], row, col, inside))
    out = {str(lgd): {} for lgd, *_ in boxes}
    report = {}
    for year in fetch.YEARS:
        month_vals = []
        for month in fetch.MONTHS:
            name = f"ndvi_{year}-{month:02d}"
            path = RAW / name / f"{name}.png"
            if not path.exists():
                month_vals.append(None)
                report[name] = "missing"
                continue
            grid, unknown, opaque = ndvi_grid(path, keys, vals)
            if unknown > MAX_UNKNOWN_SHARE:
                raise SystemExit(f"{name}: {unknown:.2%} of opaque pixels have a colour that is not in the table")
            col_vals = {}
            for lgd, row, col, inside in boxes:
                if not inside:
                    continue
                box = grid[row - half:row + half, col - half:col + half]
                ok = np.isfinite(box)
                if ok.mean() >= MIN_VALID_SHARE:
                    col_vals[lgd] = round(float(box[ok].mean()), 4)
            month_vals.append(col_vals)
            report[name] = dict(districts=len(col_vals), opaqueShare=round(opaque, 3), unknownColourShare=round(unknown, 6))
        for lgd, *_ in boxes:
            out[str(lgd)][str(year)] = [None if mv is None else mv.get(lgd) for mv in month_vals]
    (WORK / "ndvi_district.json").write_text(json.dumps(dict(
        layer=fetch.LAYER, months=list(fetch.MONTHS), years=[fetch.YEARS[0], fetch.YEARS[-1]], boxDeg=BOX_DEG, degPerPixel=fetch.DEG_PER_PX,
        minValidShare=MIN_VALID_SHARE, maps=report, ndvi=out), separators=(",", ":")) + "\n")
    got = [r["districts"] for r in report.values() if isinstance(r, dict)]
    print(f"{len(got)} maps read, {len(report) - len(got)} missing; districts with a figure per map: min {min(got)}, median {int(np.median(got))}, of {len(boxes)}")
    print("largest unknown-colour share", max(r["unknownColourShare"] for r in report.values() if isinstance(r, dict)))


if __name__ == "__main__":
    main()
