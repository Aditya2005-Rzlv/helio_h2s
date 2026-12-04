"""Pre-compute satellite layers for HELIOS places with Google Earth Engine.

Run where Google Cloud credentials exist (Cloud Shell):
    pip install --user earthengine-api
    python3 compute.py > ee_out.json

Earth Engine does the pixel work; this script only asks for regional statistics and small overlay
images, so the app can serve them as static files with no Earth Engine call at request time.

For each place:
    terrain       elevation statistics                      Copernicus GLO-30
    land_cover    share of each land-cover class            ESA WorldCover v200 (2021)
    population    residents                                 GHSL GHS-POP 2020 (100 m)
    built         built surface, km2                        GHSL GHS-BUILT-S 2020 (100 m)
    heat          land-surface temperature, hot months      Landsat 8/9 Collection 2 Level 2 (ST_B10)
    greenness     vegetation index, year against earlier    MODIS MOD13Q1
For flood cases, also:
    flood         open water that was not there before      Sentinel-1 radar (VV), before against during
                  with residents and built surface inside it

Every layer is computed on its own; one that fails is recorded with the error and the rest continue.
Output: one JSON document on stdout. Overlay images are given as Earth Engine thumbnail links,
which expire after a few hours and are fetched once by fetch_overlays.py.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys

import ee
import google.oauth2.credentials

# The Google Cloud project Earth Engine bills to: set GOOGLE_CLOUD_PROJECT before running.
PROJECT = os.environ["GOOGLE_CLOUD_PROJECT"]

PLACES = [
    {"id": "hat_yai", "name": "Hat Yai", "country": "Thailand", "bbox": [100.35, 6.915, 100.56, 7.2], "hot_months": [3, 4, 5],
     "flood": {"event": "November 2025 flood", "before": ["2025-09-01", "2025-11-10"], "during": ["2025-11-21", "2025-12-03"]}},
    {"id": "periyar", "name": "Lower Periyar (Aluva, Kochi)", "country": "India", "bbox": [76.20, 10.02, 76.50, 10.25], "hot_months": [3, 4, 5],
     "flood": {"event": "August 2018 Kerala flood", "before": ["2018-01-01", "2018-05-15"], "during": ["2018-08-15", "2018-08-27"]}},
    {"id": "jurong_east", "name": "Jurong East", "country": "Singapore", "bbox": [103.715, 1.305, 103.765, 1.355], "hot_months": [4, 5, 6]},
    {"id": "bengaluru", "name": "Bengaluru", "country": "India", "bbox": [77.45, 12.83, 77.78, 13.14], "hot_months": [3, 4, 5]},
]

WORLDCOVER = {10: "tree", 20: "shrub", 30: "grass", 40: "crop", 50: "built", 60: "bare", 70: "snow", 80: "water", 90: "wetland", 95: "mangrove", 100: "moss"}
BIG = 1e10


def rnd(v, n=2):
    return None if v is None else round(float(v), n)


def stats(image, region, scale, reducer):
    return image.reduceRegion(reducer=reducer, geometry=region, scale=scale, maxPixels=BIG, bestEffort=True).getInfo()


def elevation_image():
    try:
        img = ee.ImageCollection("COPERNICUS/DEM/GLO30_2024_1").select("DEM").mosaic()
        img.bandNames().getInfo()
        return img, "COPERNICUS/DEM/GLO30_2024_1"
    except Exception:  # noqa: BLE001
        return ee.ImageCollection("COPERNICUS/DEM/GLO30").select("DEM").mosaic(), "COPERNICUS/DEM/GLO30"


def terrain(region):
    dem, source = elevation_image()
    r = ee.Reducer.mean().combine(ee.Reducer.percentile([5, 50, 95]), sharedInputs=True).combine(ee.Reducer.minMax(), sharedInputs=True)
    s = stats(dem, region, 30, r)
    low = stats(dem.lt(5).rename("low"), region, 30, ee.Reducer.mean())
    return {"source": source, "mean_m": rnd(s.get("DEM_mean"), 1), "p5_m": rnd(s.get("DEM_p5"), 1), "median_m": rnd(s.get("DEM_p50"), 1), "p95_m": rnd(s.get("DEM_p95"), 1),
            "min_m": rnd(s.get("DEM_min"), 1), "max_m": rnd(s.get("DEM_max"), 1), "share_below_5m": rnd(low.get("low"), 4)}


def land_cover(region):
    hist = stats(ee.Image("ESA/WorldCover/v200/2021").select("Map"), region, 10, ee.Reducer.frequencyHistogram()).get("Map") or {}
    total = sum(hist.values()) or 1
    shares = {}
    for k, v in hist.items():
        name = WORLDCOVER.get(int(float(k)), f"class_{k}")
        shares[name] = round(shares.get(name, 0) + v / total, 4)
    return {"source": "ESA/WorldCover/v200 (2021)", "share": dict(sorted(shares.items(), key=lambda kv: -kv[1]))}


def pop_image():
    return ee.Image("JRC/GHSL/P2023A/GHS_POP/2020").select("population_count")


def built_image():
    return ee.Image("JRC/GHSL/P2023A/GHS_BUILT_S/2020").select("built_surface")


def population(region):
    s = stats(pop_image(), region, 100, ee.Reducer.sum())
    return {"source": "JRC/GHSL/P2023A/GHS_POP/2020", "residents": int(round(s.get("population_count") or 0))}


def built(region):
    s = stats(built_image(), region, 100, ee.Reducer.sum())
    return {"source": "JRC/GHSL/P2023A/GHS_BUILT_S/2020", "built_km2": rnd((s.get("built_surface") or 0) / 1e6, 2)}


def lst_image(region, months, years=(2023, 2025)):
    def prep(img):
        qa = img.select("QA_PIXEL")
        clear = qa.bitwiseAnd(1 << 3).eq(0).And(qa.bitwiseAnd(1 << 4).eq(0))
        return img.select("ST_B10").multiply(0.00341802).add(149.0).subtract(273.15).rename("lst_c").updateMask(clear)

    col = ee.ImageCollection("LANDSAT/LC08/C02/T1_L2").merge(ee.ImageCollection("LANDSAT/LC09/C02/T1_L2")).filterBounds(region)
    col = col.filter(ee.Filter.calendarRange(years[0], years[1], "year")).filter(ee.Filter.calendarRange(months[0], months[-1], "month")).filter(ee.Filter.lt("CLOUD_COVER", 60))
    return col.map(prep).median(), col.size()


def heat(region, months):
    lst, n = lst_image(region, months)
    r = ee.Reducer.mean().combine(ee.Reducer.percentile([10, 90]), sharedInputs=True)
    s = stats(lst, region, 30, r)
    wc = ee.Image("ESA/WorldCover/v200/2021").select("Map")
    by = {}
    for code, name in ((50, "built"), (10, "tree"), (40, "crop"), (80, "water")):
        v = stats(lst.updateMask(wc.eq(code)), region, 30, ee.Reducer.mean()).get("lst_c")
        if v is not None:
            by[name] = rnd(v, 1)
    out = {"source": "LANDSAT/LC08+LC09/C02/T1_L2 ST_B10, clear pixels, median", "months": months, "years": [2023, 2025], "scenes": n.getInfo(),
           "mean_c": rnd(s.get("lst_c_mean"), 1), "p10_c": rnd(s.get("lst_c_p10"), 1), "p90_c": rnd(s.get("lst_c_p90"), 1), "mean_c_by_land_cover": by}
    if "built" in by and "tree" in by:
        out["built_minus_tree_c"] = rnd(by["built"] - by["tree"], 1)
    return out, lst


def greenness(region):
    col = ee.ImageCollection("MODIS/061/MOD13Q1").select("NDVI")
    def mean_for(y0, y1):
        img = col.filter(ee.Filter.calendarRange(y0, y1, "year")).mean().multiply(0.0001)
        return stats(img, region, 250, ee.Reducer.mean()).get("NDVI")
    recent, earlier = mean_for(2024, 2025), mean_for(2014, 2018)
    return {"source": "MODIS/061/MOD13Q1 NDVI", "mean_2024_2025": rnd(recent, 3), "mean_2014_2018": rnd(earlier, 3), "change": rnd((recent or 0) - (earlier or 0), 3)}


def flood(region, spec):
    def vv(dates):
        col = (ee.ImageCollection("COPERNICUS/S1_GRD").filterBounds(region).filterDate(dates[0], dates[1])
               .filter(ee.Filter.eq("instrumentMode", "IW")).filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VV")).select("VV"))
        return col, col.size().getInfo()

    before_col, n_before = vv(spec["before"])
    during_col, n_during = vv(spec["during"])
    if not n_before or not n_during:
        return {"error": f"no radar scenes (before {n_before}, during {n_during})"}, None
    dates = sorted(set(ee.List(during_col.aggregate_array("system:time_start")).map(lambda t: ee.Date(t).format("YYYY-MM-dd")).getInfo()))
    before = before_col.median().focal_median(50, "circle", "meters")
    # The lowest backscatter in the window: water is dark to radar, so the minimum keeps the peak extent.
    during = during_col.min().focal_median(50, "circle", "meters")
    permanent = ee.Image("JRC/GSW1_4/GlobalSurfaceWater").select("occurrence").unmask(0).gte(50)
    dem, _ = elevation_image()
    steep = ee.Terrain.slope(dem).gt(5)
    wet = during.lt(-16).And(during.subtract(before).lt(-3)).And(permanent.Not()).And(steep.Not())
    # Drop specks: keep patches of at least 8 connected pixels.
    wet = wet.updateMask(wet).updateMask(wet.selfMask().connectedPixelCount(25).gte(8)).unmask(0).rename("flood")
    area = stats(wet.multiply(ee.Image.pixelArea()), region, 20, ee.Reducer.sum()).get("flood") or 0
    total = stats(ee.Image.pixelArea().rename("a"), region, 20, ee.Reducer.sum()).get("a") or 1
    people = stats(pop_image().updateMask(wet), region, 100, ee.Reducer.sum()).get("population_count") or 0
    built_m2 = stats(built_image().updateMask(wet), region, 100, ee.Reducer.sum()).get("built_surface") or 0
    out = {"source": "COPERNICUS/S1_GRD VV; permanent water from JRC/GSW1_4 removed; slopes over 5 degrees removed",
           "event": spec["event"], "before": spec["before"], "during": spec["during"], "scenes_before": n_before, "scenes_during": n_during, "scene_dates_during": dates,
           "rule": "during-window minimum VV below -16 dB and at least 3 dB darker than the before-window median",
           "flooded_km2": rnd(area / 1e6, 2), "flooded_share_of_area": rnd(area / total, 4), "residents_in_flooded_area": int(round(people)), "built_km2_in_flooded_area": rnd(built_m2 / 1e6, 3)}
    return out, wet


def thumb(image, region, vis):
    return image.visualize(**vis).getThumbURL({"region": region, "dimensions": 1024, "format": "png", "crs": "EPSG:4326"})


def main():
    token = subprocess.run(["gcloud", "auth", "print-access-token"], capture_output=True, text=True, check=True).stdout.strip()
    ee.Initialize(google.oauth2.credentials.Credentials(token), project=PROJECT)
    out = {"places": []}
    for p in PLACES:
        w, s, e, n = p["bbox"]
        region = ee.Geometry.Rectangle([w, s, e, n], None, False)
        rec = {"id": p["id"], "name": p["name"], "country": p["country"], "bbox": p["bbox"], "layers": {}, "overlays": {}, "errors": {}}
        lst = wet = None
        for key, fn in (("terrain", lambda: terrain(region)), ("land_cover", lambda: land_cover(region)), ("population", lambda: population(region)),
                        ("built", lambda: built(region)), ("greenness", lambda: greenness(region))):
            try:
                rec["layers"][key] = fn()
            except Exception as ex:  # noqa: BLE001
                rec["errors"][key] = str(ex)[:300]
        try:
            rec["layers"]["heat"], lst = heat(region, p["hot_months"])
        except Exception as ex:  # noqa: BLE001
            rec["errors"]["heat"] = str(ex)[:300]
        if p.get("flood"):
            try:
                rec["layers"]["flood"], wet = flood(region, p["flood"])
            except Exception as ex:  # noqa: BLE001
                rec["errors"]["flood"] = str(ex)[:300]
        try:
            if lst is not None:
                h = rec["layers"]["heat"]
                lo, hi = h["p10_c"] - 2, h["p90_c"] + 2
                rec["overlays"]["heat"] = {"url": thumb(lst, region, {"min": lo, "max": hi, "palette": ["2c7bb6", "abd9e9", "ffffbf", "fdae61", "d7191c"]}), "min_c": lo, "max_c": hi}
            if wet is not None:
                rec["overlays"]["flood"] = {"url": thumb(wet.selfMask(), region, {"palette": ["1d6fe8"]})}
        except Exception as ex:  # noqa: BLE001
            rec["errors"]["overlays"] = str(ex)[:300]
        out["places"].append(rec)
        print(f"done {p['id']} errors={list(rec['errors'])}", file=sys.stderr)
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
