"""Flood history for HELIOS flood places, from two public satellite records in Earth Engine.

Run where Google Cloud credentials exist (Cloud Shell):
    python3 history.py > history_out.json

    events     Global Flood Database v1 (MODIS, 250 m): large flood events 2000 to 2018, mapped one
               by one. For each place: which events touched it, how often each pixel was under
               water across them, and the residents living where water was mapped at least once.
    occurrence JRC Global Surface Water v1.4 (Landsat, 30 m, 1984 to 2021): land that is water in
               some months but not most.

Both records miss floods under cloud and floods that last under a day or two, and the 250 m one
misses narrow street flooding. They show where water has been seen, not where it cannot go.
"""
from __future__ import annotations

import json
import os
import subprocess

import ee
import google.oauth2.credentials

# The Google Cloud project Earth Engine bills to: set GOOGLE_CLOUD_PROJECT before running.
PROJECT = os.environ["GOOGLE_CLOUD_PROJECT"]
PLACES = [
    {"id": "hat_yai", "bbox": [100.35, 6.915, 100.56, 7.2]},
    {"id": "periyar", "bbox": [76.20, 10.02, 76.50, 10.25]},
]
BIG = 1e10


def stat(image, region, scale, reducer=None):
    return image.reduceRegion(reducer=reducer or ee.Reducer.sum(), geometry=region, scale=scale, maxPixels=BIG, bestEffort=True).getInfo()


def events(region):
    col = ee.ImageCollection("GLOBAL_FLOOD_DB/MODIS_EVENTS/V1").filterBounds(region)
    pop = ee.Image("JRC/GHSL/P2023A/GHS_POP/2020").select("population_count")

    def wet_of(img):
        return img.select("flooded").And(img.select("jrc_perm_water").Not()).rename("wet").unmask(0)

    def per_event(img):
        wet = wet_of(img)
        km2 = ee.Number(wet.multiply(ee.Image.pixelArea()).reduceRegion(ee.Reducer.sum(), region, 250, maxPixels=BIG).get("wet")).divide(1e6)
        return ee.Feature(None, {"id": img.get("system:index"), "began": ee.Date(img.get("system:time_start")).format("YYYY-MM-dd"), "ended": ee.Date(img.get("system:time_end")).format("YYYY-MM-dd"),
                                 "cause": img.get("dfo_main_cause"), "country": img.get("dfo_country"), "km2": km2})

    rows = [f["properties"] for f in ee.FeatureCollection(col.map(per_event)).getInfo()["features"]]
    rows = sorted((r for r in rows if (r.get("km2") or 0) >= 0.5), key=lambda r: str(r.get("began") or ""))
    for r in rows:
        r["km2"] = round(r["km2"], 2)
    count = col.map(wet_of).sum().rename("times")
    ever = count.gte(1)
    twice = count.gte(2)
    ever_km2 = (stat(ever.multiply(ee.Image.pixelArea()), region, 250).get("times") or 0) / 1e6
    twice_km2 = (stat(twice.multiply(ee.Image.pixelArea()), region, 250).get("times") or 0) / 1e6
    people = stat(pop.updateMask(ever), region, 100).get("population_count") or 0
    people_twice = stat(pop.updateMask(twice), region, 100).get("population_count") or 0
    most = stat(count, region, 250, ee.Reducer.max()).get("times") or 0
    out = {"source": "GLOBAL_FLOOD_DB/MODIS_EVENTS/V1 (Tellman et al. 2021), permanent water removed", "years": [2000, 2018], "resolution_m": 250,
           "events_in_record": col.size().getInfo(), "events_with_mapped_water": len(rows), "events": rows,
           "flooded_at_least_once_km2": round(ever_km2, 2), "flooded_twice_or_more_km2": round(twice_km2, 2), "most_times_one_place_flooded": int(most),
           "residents_where_flooded_at_least_once": int(round(people)), "residents_where_flooded_twice_or_more": int(round(people_twice)),
           "residents_source": "JRC/GHSL/P2023A/GHS_POP/2020"}
    return out, count


def occurrence(region):
    occ = ee.Image("JRC/GSW1_4/GlobalSurfaceWater").select("occurrence").unmask(0)
    sometimes = occ.gte(1).And(occ.lt(50)).rename("s")
    km2 = (stat(sometimes.multiply(ee.Image.pixelArea()), region, 30).get("s") or 0) / 1e6
    return {"source": "JRC/GSW1_4/GlobalSurfaceWater occurrence", "years": [1984, 2021], "resolution_m": 30,
            "rule": "water in at least 1% and under 50% of clear observations", "sometimes_water_km2": round(km2, 2)}, sometimes


def thumb(image, region, vis):
    return image.visualize(**vis).getThumbURL({"region": region, "dimensions": 1024, "format": "png", "crs": "EPSG:4326"})


def main():
    token = subprocess.run(["gcloud", "auth", "print-access-token"], capture_output=True, text=True, check=True).stdout.strip()
    ee.Initialize(google.oauth2.credentials.Credentials(token), project=PROJECT)
    out = {"places": []}
    for p in PLACES:
        w, s, e, n = p["bbox"]
        region = ee.Geometry.Rectangle([w, s, e, n], None, False)
        rec = {"id": p["id"], "bbox": p["bbox"], "layers": {}, "overlays": {}, "errors": {}}
        try:
            rec["layers"]["flood_events"], count = events(region)
            rec["overlays"]["flood_events"] = thumb(count.updateMask(count.gte(1)), region, {"min": 1, "max": 4, "palette": ["9ecae1", "4292c6", "08519c", "08306b"]})
        except Exception as ex:  # noqa: BLE001
            rec["errors"]["flood_events"] = str(ex)[:300]
        try:
            rec["layers"]["water_occurrence"], some = occurrence(region)
            rec["overlays"]["water_occurrence"] = thumb(some.selfMask(), region, {"palette": ["2b8cbe"]})
        except Exception as ex:  # noqa: BLE001
            rec["errors"]["water_occurrence"] = str(ex)[:300]
        out["places"].append(rec)
    print(json.dumps(out))


if __name__ == "__main__":
    main()
