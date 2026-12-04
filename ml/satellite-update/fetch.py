"""Fetch monthly vegetation greenness (NDVI) maps of India for the main-season months.

Run (from this folder):
    python3 -I fetch.py

Source: NASA Global Imagery Browse Services (GIBS), layer MODIS_Terra_L3_NDVI_Monthly (the MOD13A3
monthly 1 km vegetation index, drawn with a published colour table). Public, no account. Each map
is requested through the GIBS map service for a box around India at 0.025 degrees per pixel, so a
pixel is a sample of the 1 km product, not an average. The colour table that turns a pixel colour
back into an NDVI interval is fetched once.

Every file is written to its own new folder under raw/ (git-ignored). Nothing fetched is executed;
features.py reads the bytes with the standard library only. Files already present are kept, so a
re-run only fetches what is missing. SOURCES.md is rewritten from raw/manifest.json at the end.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
RAW = HERE / "raw"
MANIFEST = RAW / "manifest.json"

LAYER = "MODIS_Terra_L3_NDVI_Monthly"
WMS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi"
COLORMAP_URL = "https://gibs.earthdata.nasa.gov/colormaps/v1.3/MODIS_L3_NDVI.xml"
YEARS = range(2000, 2025)
MONTHS = (6, 7, 8)                      # June, July, August: months 1 to 3 of the kharif season
LAT = (6.0, 38.0)
LON = (67.0, 98.0)
DEG_PER_PX = 0.025
WIDTH = round((LON[1] - LON[0]) / DEG_PER_PX)
HEIGHT = round((LAT[1] - LAT[0]) / DEG_PER_PX)
MAX_BYTES = 20 * 1024 * 1024            # refuse anything far larger than a map of this size should be
PAUSE_S = 1.0
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def map_url(year: int, month: int) -> str:
    q = dict(SERVICE="WMS", REQUEST="GetMap", VERSION="1.3.0", LAYERS=LAYER, STYLES="", CRS="EPSG:4326",
             BBOX=f"{LAT[0]:g},{LON[0]:g},{LAT[1]:g},{LON[1]:g}", WIDTH=WIDTH, HEIGHT=HEIGHT, FORMAT="image/png", TIME=f"{year}-{month:02d}-01")
    return WMS + "?" + urllib.parse.urlencode(q)


def get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "data-fetch/1.0"})
    with urllib.request.urlopen(req, timeout=120) as r:
        body = r.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise RuntimeError(f"response larger than {MAX_BYTES} bytes")
    return body


def fetch(name: str, filename: str, url: str, manifest: dict, magic: bytes | None) -> None:
    folder = RAW / name
    target = folder / filename
    if target.exists() and name in manifest:
        return
    body = get(url)
    if magic is not None and not body.startswith(magic):
        raise RuntimeError(f"{name}: not the expected file type; first bytes {body[:60]!r}")
    folder.mkdir(parents=True, exist_ok=True)
    target.write_bytes(body)
    manifest[name] = dict(file=f"raw/{name}/{filename}", url=url, fetched=dt.date.today().isoformat(), bytes=len(body), sha256=hashlib.sha256(body).hexdigest())
    MANIFEST.write_text(json.dumps(manifest, indent=1) + "\n")
    print(f"{name:<22}{len(body):>10,} bytes")
    time.sleep(PAUSE_S)


def write_sources(manifest: dict) -> None:
    total = sum(m["bytes"] for m in manifest.values())
    lines = [
        "# Sources for the mid-season satellite update",
        "",
        "Written by `fetch.py` from `raw/manifest.json`. The files themselves are in `raw/` (git-ignored), one folder per file.",
        "",
        "## NASA GIBS: MODIS/Terra monthly vegetation index (NDVI)",
        "",
        f"- Layer: `{LAYER}` (MOD13A3, monthly, 1 km), served by NASA Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).",
        "- Access: public map service, no account or key. Fetched over HTTPS with a plain GET.",
        f"- Extent requested: latitude {LAT[0]:g} to {LAT[1]:g}, longitude {LON[0]:g} to {LON[1]:g}, {WIDTH} x {HEIGHT} pixels ({DEG_PER_PX} degrees per pixel), June, July and August of {YEARS[0]} to {YEARS[-1]}.",
        "- Form: an 8-bit colour picture. Each colour stands for an NDVI interval listed in the colour table below, so values are read back to the nearest 0.005 to 0.01.",
        "- Terms: NASA Earth science data are free and open under NASA's Earth Science Data and Information Policy; no restriction on reuse. GIBS asks for this acknowledgement: \"We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).\" Product citation: Didan, K. (2021), MODIS/Terra Vegetation Indices Monthly L3 Global 1km SIN Grid V061, NASA EOSDIS Land Processes DAAC, doi:10.5067/MODIS/MOD13A3.061.",
        f"- Files: {len(manifest)}, {total:,} bytes in total.",
        "",
        "| File | Fetched | Bytes | SHA-256 | URL |",
        "|---|---|---:|---|---|",
    ]
    for name in sorted(manifest):
        m = manifest[name]
        lines.append(f"| `{m['file']}` | {m['fetched']} | {m['bytes']:,} | `{m['sha256']}` | {m['url']} |")
    (HERE / "SOURCES.md").write_text("\n".join(lines) + "\n")


def main() -> int:
    RAW.mkdir(exist_ok=True)
    manifest = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {}
    fetch("colormap", "MODIS_L3_NDVI.xml", COLORMAP_URL, manifest, b"<?xml")
    failed = []
    for year in YEARS:
        for month in MONTHS:
            name = f"ndvi_{year}-{month:02d}"
            try:
                fetch(name, f"{name}.png", map_url(year, month), manifest, PNG_MAGIC)
            except Exception as e:  # one missing month must not lose the rest; it is listed and the run fails
                failed.append(f"{name}: {e}")
    write_sources(manifest)
    print(f"{len(manifest)} files, {sum(m['bytes'] for m in manifest.values()):,} bytes")
    for f in failed:
        print("FAILED", f)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
