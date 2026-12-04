"""Download every input for one case into raw/<case_id>/ and log each request.

Usage:  .venv/bin/python fetch_data.py hatyai_2025
        .venv/bin/python fetch_data.py periyar_2018

All sources are keyless. Each request is recorded in raw/<case_id>/fetch_log.json
with URL, UTC fetch time, HTTP status, byte count and any error text. Existing
files are kept (delete a file to re-fetch it). Downloaded files are treated as
data only: nothing here executes or imports them.
"""
from __future__ import annotations

import csv
import gzip
import io
import json
import sys
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import rasterio
import requests
from rasterio.merge import merge
from rasterio.windows import from_bounds

from cases import CASES, USER_AGENT, Case

HEADERS = {"User-Agent": USER_AGENT}
THAIWATER = "https://api-v3.thaiwater.net/api/v1/thaiwater30/public"
GFM_WMS = "https://geoserver.gfm.eodc.eu/geoserver/gfm/wms"
OVERPASS = [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
GFM_SUBSAMPLE = 3  # WMS pixels per model cell along each axis


class Log:
    def __init__(self, path: Path):
        self.path = path
        self.items = json.loads(path.read_text()) if path.exists() else {}

    def add(self, key: str, **kw) -> None:
        kw["fetched_utc"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.items[key] = kw
        self.path.write_text(json.dumps(self.items, indent=1, ensure_ascii=False))


def http(log: Log, key: str, url: str, dest: Path, *, method: str = "GET", data=None, params=None, timeout: int = 300, min_bytes: int = 1) -> bool:
    if dest.exists() and dest.stat().st_size >= min_bytes and log.items.get(key, {}).get("status") == 200:
        return True
    # a file with no log entry is fetched again so that its URL and fetch time are on record
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        r = requests.request(method, url, headers=HEADERS, data=data, params=params, timeout=timeout, stream=True)
        full_url = r.url
        if r.status_code != 200:
            log.add(key, url=full_url, status=r.status_code, error=r.text[:300])
            print(f"  FAILED {key}: HTTP {r.status_code}")
            return False
        tmp = dest.with_suffix(dest.suffix + ".part")
        n = 0
        with open(tmp, "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)
                n += len(chunk)
        tmp.replace(dest)
        log.add(key, url=full_url, status=200, bytes=n, file=str(dest.name))
        print(f"  ok {key}: {n:,} bytes")
        return True
    except Exception as e:  # network errors are recorded verbatim, never papered over
        log.add(key, url=url, status=None, error=f"{type(e).__name__}: {e}"[:400])
        print(f"  FAILED {key}: {e}")
        return False


def fetch_raster_window(log: Log, key: str, urls: list[str], dest: Path, bounds, pad: float = 0.01) -> bool:
    """Read only the bounding-box window of cloud-optimised GeoTIFFs by HTTP range."""
    if dest.exists():
        return True
    w, s, e, n = bounds[0] - pad, bounds[1] - pad, bounds[2] + pad, bounds[3] + pad
    try:
        srcs = [rasterio.open(u) for u in urls]
        arr, tr = merge(srcs, bounds=(w, s, e, n))
        prof = srcs[0].profile.copy()
        prof.update(driver="GTiff", height=arr.shape[1], width=arr.shape[2], transform=tr, compress="deflate", tiled=True, count=arr.shape[0])
        prof.pop("blockxsize", None), prof.pop("blockysize", None)
        with rasterio.open(dest, "w", **prof) as dst:
            dst.write(arr)
        for sds in srcs:
            sds.close()
        log.add(key, url=urls, status=200, bytes=dest.stat().st_size, file=dest.name, window=[w, s, e, n])
        print(f"  ok {key}: {arr.shape}")
        return True
    except Exception as e:
        log.add(key, url=urls, status=None, error=f"{type(e).__name__}: {e}"[:400])
        print(f"  FAILED {key}: {e}")
        return False


def fetch_overpass(log: Log, key: str, selector: str, dest: Path, grid, tiles: int = 3) -> bool:
    """Run one Overpass way query per tile of the domain and merge the ways by id.

    The public Overpass instances time out on a whole-domain road query, so the
    bounding box is split into tiles x tiles pieces; each piece is tried on every
    mirror in turn. `out geom` returns whole ways, so a way crossing several tiles
    arrives several times and is kept once.
    """
    if dest.exists():
        return True
    ways: dict[int, dict] = {}
    used = set()
    dlat = (grid.north - grid.south) / tiles
    dlon = (grid.east - grid.west) / tiles
    for a in range(tiles):
        for b in range(tiles):
            bbox = f"{grid.south + a * dlat},{grid.west + b * dlon},{grid.south + (a + 1) * dlat},{grid.west + (b + 1) * dlon}"
            query = f"[out:json][timeout:120];way{selector}({bbox});out tags geom;"
            got, last = None, ""
            for attempt in range(3):
                for ep in OVERPASS:
                    try:
                        r = requests.post(ep, data={"data": query}, headers=HEADERS, timeout=150)
                        if r.status_code == 200 and r.text.lstrip().startswith("{"):
                            got = r.json()
                            used.add(ep)
                            break
                        last = f"{ep}: HTTP {r.status_code}"
                    except Exception as e:
                        last = f"{ep}: {type(e).__name__}: {e}"[:200]
                if got is not None:
                    break
                time.sleep(15 * (attempt + 1))
            if got is None:
                log.add(key, url=OVERPASS, status=None, error=f"tile {a},{b} failed on every mirror; last error: {last}", query=query)
                print(f"  FAILED {key} tile {a},{b}: {last}")
                return False
            for el in got.get("elements", []):
                ways[el["id"]] = el
            print(f"  {key} tile {a + 1},{b + 1} of {tiles}x{tiles}: {len(got.get('elements', []))} ways", flush=True)
    dest.write_text(json.dumps({"elements": list(ways.values())}))
    log.add(key, url=sorted(used), status=200, bytes=dest.stat().st_size, file=dest.name, ways=len(ways),
            query=f"way{selector}(tile bbox);out tags geom;  [{tiles}x{tiles} tiles over the domain]")
    return True


def fetch_open_buildings(log: Log, case: Case) -> bool:
    """Stream the S2 level-4 points file and keep only rows inside the domain."""
    dest = case.raw / "open_buildings_points.csv"
    if dest.exists():
        return True
    g = case.grid
    url = f"https://storage.googleapis.com/open-buildings-data/v3/points_s2_level_4_gzip/{case.open_buildings_token}_buildings.csv.gz"
    try:
        r = requests.get(url, headers=HEADERS, stream=True, timeout=120)
        r.raise_for_status()
        n_in = n_out = 0
        tmp = dest.with_suffix(".part")
        with gzip.GzipFile(fileobj=r.raw) as gz, open(tmp, "w", newline="") as out:
            reader = csv.reader(io.TextIOWrapper(gz, encoding="utf-8"))
            header = next(reader)
            ilat, ilon = header.index("latitude"), header.index("longitude")
            iarea, iconf = header.index("area_in_meters"), header.index("confidence")
            wr = csv.writer(out)
            wr.writerow(["latitude", "longitude", "area_in_meters", "confidence"])
            for row in reader:
                n_in += 1
                lat, lon = float(row[ilat]), float(row[ilon])
                if g.south <= lat <= g.north and g.west <= lon <= g.east:
                    wr.writerow([row[ilat], row[ilon], row[iarea], row[iconf]])
                    n_out += 1
        tmp.rename(dest)
        log.add("open_buildings", url=url, status=200, rows_scanned=n_in, rows_kept=n_out, file=dest.name)
        print(f"  ok open_buildings: kept {n_out:,} of {n_in:,}")
        return True
    except Exception as e:
        log.add("open_buildings", url=url, status=None, error=f"{type(e).__name__}: {e}"[:400])
        print(f"  FAILED open_buildings: {e}")
        return False


def fetch_gfm(log: Log, case: Case) -> None:
    g = case.grid
    w, h = g.nx * GFM_SUBSAMPLE, g.ny * GFM_SUBSAMPLE
    layers = {
        "flood": "observed_flood_extent_group_layer",
        "water": "observed_water_extent_group_layer",
        "refwater": "reference_water_mask_group_layer",
        "exclusion": "exclusion_mask_group_layer",
    }
    for sid, sat in case.satellite.items():
        if "wms_time" not in sat:
            continue
        for lk, layer in layers.items():
            params = {
                "service": "WMS", "version": "1.3.0", "request": "GetMap", "layers": layer, "crs": "EPSG:4326",
                "bbox": f"{g.south},{g.west},{g.north},{g.east}", "width": w, "height": h,
                "format": "image/png", "transparent": "true", "time": sat["wms_time"],
            }
            http(log, f"gfm_{lk}_{sat['wms_time']}", GFM_WMS, case.raw / "gfm" / f"{lk}_{sat['wms_time']}.png", params=params, timeout=180, min_bytes=100)


def fetch_common(log: Log, case: Case) -> None:
    g = case.grid
    b = (g.west, g.south, g.east, g.north)
    fetch_raster_window(log, "dem_glo30", case.dem_tiles, case.raw / "dem_glo30.tif", b)
    fetch_raster_window(log, "worldcover", [case.worldcover_tile], case.raw / "worldcover.tif", b)
    # The WorldPop server refuses GDAL range reads, so the country file is downloaded
    # whole (THA 29 MB, IND 531 MB) and clipped locally.
    country_tif = case.raw.parent / "_shared" / Path(case.worldpop_url).name
    if http(log, "worldpop_country_file", case.worldpop_url, country_tif, timeout=1800, min_bytes=1_000_000):
        fetch_raster_window(log, "worldpop", [str(country_tif)], case.raw / "worldpop.tif", b)
    fetch_overpass(log, "osm_waterways", '["waterway"~"^(river|canal|stream|drain|ditch)$"]', case.raw / "osm_waterways.json", g, tiles=2)
    roads = "motorway|trunk|primary|secondary|tertiary|unclassified|residential|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link"
    fetch_overpass(log, "osm_roads", f'["highway"~"^({roads})$"]', case.raw / "osm_roads.json", g, tiles=4)
    fetch_open_buildings(log, case)
    fetch_gfm(log, case)


def fetch_hatyai(log: Log, case: Case) -> None:
    for name, gz in case.gauges.items():
        http(log, f"thaiwater_wl_{name}", f"{THAIWATER}/waterlevel_graph", case.raw / "thaiwater" / f"wl_{gz['thaiwater_id']}.json",
             params={"station_type": "tele_waterlevel", "station_id": gz["thaiwater_id"], "start_date": "2025-11-16", "end_date": "2025-11-30"})
    # station list (coordinates) for rain gauges, then daily November 2025 totals for those in or near the domain
    if http(log, "thaiwater_rain_stations", f"{THAIWATER}/rain_24h", case.raw / "thaiwater" / "rain_24h_stations.json"):
        g = case.grid
        data = json.loads((case.raw / "thaiwater" / "rain_24h_stations.json").read_text())
        rows = data["data"] if isinstance(data, dict) else data
        keep = []
        for r in rows:
            st = r.get("station") or {}
            try:
                lat, lon = float(st["tele_station_lat"]), float(st["tele_station_long"])
            except (KeyError, TypeError, ValueError):
                continue
            if g.south - 0.05 <= lat <= g.north + 0.05 and g.west - 0.05 <= lon <= g.east + 0.05:
                keep.append({"id": st["id"], "code": st.get("tele_station_oldcode"), "lat": lat, "lon": lon})
        (case.raw / "thaiwater" / "rain_station_index.json").write_text(json.dumps(keep, indent=1))
        for st in keep:
            http(log, f"thaiwater_rain_{st['id']}", f"{THAIWATER}/rain_monthly_graph", case.raw / "thaiwater" / f"rain_{st['id']}.json",
                 params={"station_id": st["id"], "year": 2025, "month": 11}, timeout=60)
            time.sleep(0.2)
    url = "https://data.humdata.org/dataset/a4734e79-12a5-4fc8-a989-5f12c5e7b881/resource/23fef46c-dc32-42cd-aa73-e9e8dd192c1b/download/eos-rs_20251123_fpm_s1_thailand_hat_yai_floods_v0.9.zip"
    z = case.raw / "eos_rs" / "eos_rs_20251123_fpm.zip"
    if http(log, "eos_rs_fpm", url, z, min_bytes=1000):
        out = case.raw / "eos_rs" / "unzipped"
        if not out.exists():
            out.mkdir(parents=True)
            with zipfile.ZipFile(z) as zf:
                for m in zf.infolist():  # extract by basename only: archive paths are untrusted
                    if m.is_dir():
                        continue
                    (out / Path(m.filename).name).write_bytes(zf.read(m))
    # press pages quoted for reported depths and impacts (text only is used, see export_app.REPORTED)
    for k, u in {"press_thairath_gistda_map": "https://en.thairath.co.th/scoop/infographic/2897818",
                 "press_nation_hat_yai": "https://www.nationthailand.com/sustaination/40058760"}.items():
        http(log, k, u, case.raw / "press" / f"{k}.html", timeout=60)
    http(log, "openmeteo_archive", "https://archive-api.open-meteo.com/v1/archive", case.raw / "openmeteo_archive.json",
         params={"latitude": 7.0086, "longitude": 100.4747, "start_date": "2025-11-17", "end_date": "2025-11-28", "daily": "precipitation_sum", "timezone": "Asia/Bangkok"})


def fetch_periyar(log: Log, case: Case) -> None:
    for f in ("floodevents_indofloods.csv", "metadata_indofloods.csv"):
        http(log, f"indofloods_{f}", f"https://zenodo.org/api/records/14584655/files/{f}/content", case.raw / "indofloods" / f)
    http(log, "cwc_report", "https://reliefweb.int/sites/reliefweb.int/files/resources/Rev-0.pdf", case.raw / "cwc" / "cwc_kerala_floods_2018.pdf", min_bytes=100000)
    http(log, "imd_gridded_rain_2018", "https://www.imdpune.gov.in/cmpg/Griddata/rainfall.php", case.raw / "imd" / "rain_2018_025deg.grd",
         method="POST", data={"rain": "2018"}, min_bytes=1000000)
    http(log, "openmeteo_archive", "https://archive-api.open-meteo.com/v1/archive", case.raw / "openmeteo_archive.json",
         params={"latitude": 10.11, "longitude": 76.35, "start_date": "2018-08-07", "end_date": "2018-08-21", "daily": "precipitation_sum", "timezone": "Asia/Kolkata"})


def main() -> None:
    case = CASES[sys.argv[1]]
    case.raw.mkdir(parents=True, exist_ok=True)
    log = Log(case.raw / "fetch_log.json")
    print(f"Fetching {case.id}")
    if case.id == "hatyai_2025":
        fetch_hatyai(log, case)
    else:
        fetch_periyar(log, case)
    fetch_common(log, case)
    failed = [k for k, v in log.items.items() if v.get("status") != 200]
    print("failed:", failed or "none")


if __name__ == "__main__":
    main()
