"""Fetch Sentinel-2 surface-reflectance windows over Singapore for two periods.

Run (from this folder):
    .venv/bin/python -I fetch.py

Source: Sentinel-2 Level-2A, Collection 1 (processing baseline 05.x for every scene, so the two
periods are radiometrically comparable), as cloud-optimised GeoTIFFs in the AWS Open Data bucket
indexed by the Element 84 Earth Search STAC API (collection sentinel-2-c1-l2a). Public HTTPS, no
account, no key. Only the window covering Singapore is read from each band, by HTTP range request,
and written unchanged in value to a local GeoTIFF.

Scenes are pinned by id. They are the least cloudy scenes of tile 48NUG the catalogue lists for
2018 (the earliest year the collection holds for this tile) and for 2021 (the year after the 2020
building listing that supplies the labels).

Every file is written to its own new folder under raw/ (git-ignored). Nothing fetched is executed.
Files already present are kept. SOURCES.md is rewritten from raw/manifest.json at the end.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

import rasterio
from rasterio.warp import transform_bounds
from rasterio.windows import from_bounds

HERE = Path(__file__).resolve().parent
RAW = HERE / "raw"
MANIFEST = RAW / "manifest.json"

STAC = "https://earth-search.aws.element84.com/v1/collections/sentinel-2-c1-l2a/items/"
SCENES = {
    "before": ["S2B_T48NUG_20180131T033649_L2A", "S2B_T48NUG_20180210T033204_L2A"],
    "after": ["S2B_T48NUG_20210425T033040_L2A", "S2A_T48NUG_20210510T033022_L2A"],
}
# asset key -> ground sample distance in metres
BANDS = {"blue": 10, "green": 10, "red": 10, "nir": 10, "swir16": 20, "swir22": 20, "scl": 20}
BBOX = (103.60, 1.22, 104.05, 1.475)   # west, south, east, north: main island of Singapore
GRID_M = 20                            # window edges snapped to this, so 10 m and 20 m bands align
USER_AGENT = "data-fetch-script/1.0"
BUDGET_BYTES = 400 * 1024 * 1024

GDAL_ENV = dict(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
                GDAL_HTTP_MAX_RETRY="4", GDAL_HTTP_RETRY_DELAY="2", AWS_NO_SIGN_REQUEST="YES")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def record(manifest: dict, path: Path, url: str, **extra) -> None:
    manifest[str(path.relative_to(HERE))] = {"url": url, "fetched": dt.date.today().isoformat(), "bytes": path.stat().st_size, "sha256": sha256(path), **extra}
    MANIFEST.write_text(json.dumps(manifest, indent=1))


def fetch_item(scene: str, manifest: dict) -> dict:
    path = RAW / f"{scene}_item" / "item.json"
    if not path.exists():
        path.parent.mkdir(parents=True)
        req = urllib.request.Request(STAC + scene, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=60) as r:
            path.write_bytes(r.read())
        record(manifest, path, STAC + scene, kind="catalogue record")
    return json.loads(path.read_text())


def fetch_band(scene: str, period: str, key: str, item: dict, manifest: dict) -> None:
    path = RAW / f"{scene}_{key}" / f"{key}.tif"
    if path.exists():
        return
    asset = item["assets"][key]
    href = asset["href"]
    if not href.startswith("https://"):
        raise SystemExit(f"unexpected asset address for {scene}/{key}: {href}")
    with rasterio.open(href) as src:
        w, s, e, n = transform_bounds("EPSG:4326", src.crs, *BBOX)
        snap = lambda v, up: (int(v // GRID_M) + (1 if up else 0)) * GRID_M
        win = from_bounds(snap(w, False), snap(s, False), snap(e, True), snap(n, True), src.transform).round_offsets().round_lengths()
        data = src.read(1, window=win)
        profile = dict(driver="GTiff", height=data.shape[0], width=data.shape[1], count=1, dtype=data.dtype, crs=src.crs,
                       transform=src.window_transform(win), nodata=src.nodata, compress="deflate", predictor=2, tiled=True)
    path.parent.mkdir(parents=True)
    with rasterio.open(path, "w", **profile) as dst:
        dst.write(data, 1)
    band = (asset.get("raster:bands") or [{}])[0]
    record(manifest, path, href, kind="band window", scene=scene, period=period, band=key, datetime=item["properties"]["datetime"],
           cloudCoverPct=item["properties"].get("eo:cloud_cover"), baseline=item["properties"].get("s2:processing_baseline"),
           scale=band.get("scale"), offset=band.get("offset"), gsdM=BANDS[key],
           window={"colOff": int(win.col_off), "rowOff": int(win.row_off), "width": int(win.width), "height": int(win.height)}, crs=str(profile["crs"]))


def write_sources(manifest: dict) -> None:
    files = sorted(manifest.items())
    total = sum(v["bytes"] for _, v in files)
    lines = [
        "# Sources for the roof-state study", "",
        "Written by `fetch.py` from `raw/manifest.json`. The files themselves are in `raw/` (git-ignored), one folder per file.", "",
        "## Sentinel-2 Level-2A surface reflectance (Collection 1)", "",
        "- Product: Copernicus Sentinel-2 MSI Level-2A, tile 48NUG, processing baseline 05.x, as cloud-optimised GeoTIFFs in the AWS Open Data registry, indexed by the Element 84 Earth Search STAC API (`sentinel-2-c1-l2a`).",
        "- Access: public HTTPS, no account or key. The catalogue record of each scene is one GET. Each band file is the window over Singapore "
        f"(longitude {BBOX[0]} to {BBOX[2]}, latitude {BBOX[1]} to {BBOX[3]}) read by range request and saved with the pixel values unchanged; the SHA-256 is of the saved window, not of the full tile.",
        "- Resolution: blue, green, red and near infrared at 10 m; short-wave infrared (swir16, swir22) and the scene classification (scl) at 20 m.",
        "- Scenes: " + "; ".join(f"{p}: " + ", ".join(s) for p, s in SCENES.items()) + ".",
        "- Terms: Copernicus Sentinel data are free, full and open for any use, including commercial, under the Copernicus Sentinel data legal notice "
        "(https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice). Required notice: \"Contains modified Copernicus Sentinel data 2018, 2021\". "
        "Earth Search is a public catalogue run by Element 84 (https://element84.com/earth-search/); the bucket is listed in the Registry of Open Data on AWS (https://registry.opendata.aws/sentinel-2-l2a-cogs/).",
        f"- Files: {len(files)}, {total:,} bytes in total.", "",
        "| File | Fetched | Bytes | SHA-256 | URL |", "|---|---|---:|---|---|",
    ]
    lines += [f"| `{name}` | {v['fetched']} | {v['bytes']:,} | `{v['sha256']}` | {v['url']} |" for name, v in files]
    lines += ["", "## Already in the repo (not fetched here)", "",
              "- Labels: `web/data/sg/buildings.json`, field `solar_pv`, from the BCA Listing of Building Energy Performance Data 2020 (data.gov.sg, Singapore Open Data Licence), built by `ingest/sg_buildings.py`.",
              "- Roof outlines: `web/data/district_vector.json` and `web/data/areas/<id>/vector.json.gz`, OpenStreetMap building polygons (© OpenStreetMap contributors, ODbL).", ""]
    (HERE / "SOURCES.md").write_text("\n".join(lines))


def main() -> None:
    RAW.mkdir(exist_ok=True)
    manifest = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {}
    with rasterio.Env(**GDAL_ENV):
        for period, scenes in SCENES.items():
            for scene in scenes:
                item = fetch_item(scene, manifest)
                for key in BANDS:
                    fetch_band(scene, period, key, item, manifest)
                    total = sum(v["bytes"] for v in manifest.values())
                    print(f"{scene} {key}: total {total / 1e6:.1f} MB", flush=True)
                    if total > BUDGET_BYTES:  # checked after each file; the pinned scene list is sized to stay under it
                        sys.exit("size budget reached; stopping")
    write_sources(manifest)


if __name__ == "__main__":
    main()
