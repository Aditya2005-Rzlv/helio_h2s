"""Write the stored results the web app reads, into web/data/flood/<case_id>/.

Usage: .venv/bin/python export_app.py <case_id> [<case_id> ...]
       .venv/bin/python export_app.py --index        # rewrite index.json only

File formats are documented in README.md ("Output format").
"""
from __future__ import annotations

import json
import shutil
import sys
from datetime import datetime, timedelta, timezone

import numpy as np
from PIL import Image

import forcing as forcing_mod
import run_case as rc
from build_grid import BUILDING_CONFIDENCE, DSM_OPEN_WINDOW
from cases import (APP_OUT, CASES, CHANNEL_MANNING, FLOOD_DEPTH_THRESHOLD, LANDCOVER, OPEN_WATER_DEPTH, SECONDARY_WATERWAYS, Case)

DEPTH_STEP = 0.05  # metres per count in the 8-bit depth PNGs
CHANGE_STEP = 0.02  # metres per count in the signed change PNGs (128 = no change)
MIN_SHOWN = 0.05  # depths below this are drawn transparent
# depth (m) -> RGBA, linearly interpolated between stops
RAMP = [(0.05, (190, 225, 250, 150)), (0.3, (120, 185, 240, 190)), (1.0, (50, 120, 215, 215)), (2.0, (25, 65, 170, 230)), (4.0, (15, 25, 95, 240))]


def colourise(depth: np.ndarray) -> np.ndarray:
    d = np.asarray(depth, dtype="float64")
    xs = [s[0] for s in RAMP]
    out = np.zeros(d.shape + (4,), dtype="uint8")
    for c in range(4):
        out[..., c] = np.interp(d, xs, [s[1][c] for s in RAMP]).astype("uint8")
    out[d < MIN_SHOWN] = 0
    return out


def save_depth(depth: np.ndarray, path_base) -> list[str]:
    """Writes <base>.png (RGBA, ready to draw) and <base>.data.png (8-bit, depth = value * DEPTH_STEP)."""
    Image.fromarray(colourise(depth), "RGBA").save(f"{path_base}.png", optimize=True)
    q = np.clip(np.round(depth / DEPTH_STEP), 0, 255).astype("uint8")
    q[depth < MIN_SHOWN] = 0
    Image.fromarray(q, "L").save(f"{path_base}.data.png", optimize=True)
    return [f"{path_base.name}.png", f"{path_base.name}.data.png"]


def save_change(delta: np.ndarray, path_base) -> None:
    """delta = scenario max depth minus baseline max depth (negative = shallower)."""
    rgba = np.zeros(delta.shape + (4,), dtype="uint8")
    less = delta <= -0.05
    more = delta >= 0.05
    a = np.clip(np.abs(delta) / 1.0, 0.25, 1.0)
    rgba[less] = np.stack([np.full(less.sum(), 20), np.full(less.sum(), 160), np.full(less.sum(), 110), (a[less] * 235).astype("uint8")], axis=1)
    rgba[more] = np.stack([np.full(more.sum(), 215), np.full(more.sum(), 70), np.full(more.sum(), 40), (a[more] * 235).astype("uint8")], axis=1)
    Image.fromarray(rgba, "RGBA").save(f"{path_base}.png", optimize=True)
    q = np.clip(np.round(delta / CHANGE_STEP) + 128, 0, 255).astype("uint8")
    Image.fromarray(q, "L").save(f"{path_base}.data.png", optimize=True)


def save_mask(mask: np.ndarray, rgba, path) -> None:
    out = np.zeros(mask.shape + (4,), dtype="uint8")
    out[mask] = rgba
    Image.fromarray(out, "RGBA").save(path, optimize=True)


def iso(case: Case, t: datetime) -> dict:
    tz = timezone(timedelta(hours=case.tz_hours))
    return {"local": t.strftime("%Y-%m-%dT%H:%M"), "utc": t.replace(tzinfo=tz).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")}


SOURCES = {
    "hatyai_2025": [
        {"key": "dem_glo30", "name": "Copernicus DEM GLO-30 (surface model)", "licence": "Copernicus DEM licence: free for any use with attribution (c) DLR e.V. 2010-2014 and (c) Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA", "use": "terrain"},
        {"key": "worldcover", "name": "ESA WorldCover 10 m 2021 v200", "licence": "CC BY 4.0", "use": "roughness, infiltration, permanent water mask"},
        {"key": "osm_waterways", "name": "OpenStreetMap waterways (Overpass API)", "licence": "ODbL 1.0, (c) OpenStreetMap contributors", "use": "channel network"},
        {"key": "osm_roads", "name": "OpenStreetMap roads (Overpass API)", "licence": "ODbL 1.0, (c) OpenStreetMap contributors", "use": "road length cut"},
        {"key": "open_buildings", "name": "Google Open Buildings v3 (points)", "licence": "CC BY 4.0 / ODbL 1.0", "use": "building counts"},
        {"key": "worldpop_country_file", "name": "WorldPop 2020 constrained population, 100 m (THA)", "licence": "CC BY 4.0", "use": "people affected"},
        {"key": "thaiwater_wl_X.90", "name": "ThaiWater / HII National Hydroinformatics Data Center: water level and discharge at RID and HII telemetry gauges", "licence": "no published terms found for these endpoints (unverified); credit Hydro-Informatics Institute (HII), thaiwater.net, and the Royal Irrigation Department", "use": "inflow (X.90), stage validation (X.44, X.181, ONE037, SLA007, X.174), lake level (SLA005)"},
        {"key": "thaiwater_rain_stations", "name": "ThaiWater daily station rainfall (TMD, HII, DWR stations)", "licence": "as above (unverified)", "use": "rain forcing"},
        {"key": "eos_rs_fpm", "name": "EOS-RS Flood Proxy Map, Hat Yai, Sentinel-1, 23 Nov 2025, v0.9 (via HDX)", "licence": "CC BY; Earth Observatory of Singapore - Remote Sensing Lab; contains modified Copernicus Sentinel data (2024-2025)", "use": "observed extent (primary)", "page": "https://data.humdata.org/dataset/eos-rs-thailand-hat-yai-floods-nov-2025"},
        {"key": "gfm_flood_2025-11-23", "name": "Copernicus Global Flood Monitoring (GFM) observed flood extent, WMS", "licence": "WMS advertises no fees or access constraints; data licence unverified", "use": "observed extent (secondary)"},
        {"key": "openmeteo_archive", "name": "Open-Meteo archive (ERA5-based)", "licence": "CC BY 4.0; free tier non-commercial", "use": "comparison only, not used as forcing"},
    ],
    "periyar_2018": [
        {"key": "dem_glo30", "name": "Copernicus DEM GLO-30 (surface model)", "licence": "Copernicus DEM licence: free for any use with attribution (c) DLR e.V. 2010-2014 and (c) Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA", "use": "terrain"},
        {"key": "worldcover", "name": "ESA WorldCover 10 m 2021 v200", "licence": "CC BY 4.0", "use": "roughness, infiltration, permanent water mask"},
        {"key": "osm_waterways", "name": "OpenStreetMap waterways (Overpass API)", "licence": "ODbL 1.0, (c) OpenStreetMap contributors", "use": "channel network"},
        {"key": "osm_roads", "name": "OpenStreetMap roads (Overpass API)", "licence": "ODbL 1.0, (c) OpenStreetMap contributors", "use": "road length cut"},
        {"key": "open_buildings", "name": "Google Open Buildings v3 (points)", "licence": "CC BY 4.0 / ODbL 1.0", "use": "building counts"},
        {"key": "worldpop_country_file", "name": "WorldPop 2020 constrained population, 100 m (IND)", "licence": "CC BY 4.0", "use": "people affected (2020 population, not 2018)"},
        {"key": "cwc_report", "name": "Central Water Commission, Study Report: Kerala Floods of August 2018 (Sept 2018)", "licence": "Government of India publication; reuse terms not stated (unverified). Only numbers read from two charts are stored.", "use": "Neeleeswaram 6-hourly discharge (inflow) and hourly stage (calibration and validation)", "page": "https://www.preventionweb.net/publications/view/61170"},
        {"key": "indofloods_floodevents_indofloods.csv", "name": "INDOFLOODS v1 (Kuntla and Saharia, IIT Delhi), Zenodo record 14584655", "licence": "CC BY 4.0", "use": "gauge metadata; 9-10 Aug daily discharge; Arangali discharge; recorded peak level", "page": "https://zenodo.org/records/14584655"},
        {"key": "imd_gridded_rain_2018", "name": "IMD 0.25 degree daily gridded rainfall, 2018 (Pai et al. 2014)", "licence": "terms of use not found (unverified); downloaded without an account from the IMD Pune grid-data page", "use": "rain forcing", "page": "https://www.imdpune.gov.in/cmpg/Griddata/Rainfall_25_NetCDF.html"},
        {"key": "gfm_flood_2018-08-21", "name": "Copernicus Global Flood Monitoring (GFM) observed flood extent, Sentinel-1A 9 and 21 Aug 2018, WMS", "licence": "WMS advertises no fees or access constraints; data licence unverified", "use": "observed extent"},
        {"key": "openmeteo_archive", "name": "Open-Meteo archive (ERA5-based)", "licence": "CC BY 4.0; free tier non-commercial", "use": "comparison only, not used as forcing"},
    ],
}

REPORTED = {
    "hatyai_2025": [
        {"statement": "RID gauge X.44 (Ban Hat Yai Nai) peaked at 9.97 m MSL at 10:00 on 25 Nov 2025, 2.82 m above its 7.15 m bank level.", "kind": "measured (gauge)",
         "url": "https://api-v3.thaiwater.net/api/v1/thaiwater30/public/waterlevel_graph?station_type=tele_waterlevel&station_id=2591&start_date=2025-11-16&end_date=2025-11-30"},
        {"statement": "GISTDA satellite map reported on 25 Nov 2025: over 50,000 rai (about 80 km2) flooded, more than 150,000 people affected, over 536 km of transport routes affected; worst zones 2-3 m deep, some places over 4 m.", "kind": "press report of an agency map, not surveyed",
         "url": "https://en.thairath.co.th/scoop/infographic/2897818"},
        {"statement": "Some areas of Hat Yai were under more than 3 m of water.", "kind": "press report", "url": "https://www.nationthailand.com/sustaination/40058760"},
    ],
    "periyar_2018": [
        {"statement": "CWC Neeleeswaram site: maximum discharge about 8,800 m3/s on 16 Aug 2018; maximum water level EL 12.4 m; previous highest flood level EL 11.105 m (27 July 1974).", "kind": "measured (gauge), official report",
         "url": "https://reliefweb.int/sites/reliefweb.int/files/resources/Rev-0.pdf"},
        {"statement": "INDOFLOODS records the same event at Neeleeswaram as peak level 15.26 m on 16 Aug 2018 and daily discharge 6,166 m3/s on 15 Aug 2018. The discharge equals the CWC 08:00 value for 15 Aug; the level is 2.86 m above the CWC figure, which points to a different gauge zero. The conflict is not resolved here.", "kind": "measured (gauge), open dataset",
         "url": "https://zenodo.org/records/14584655"},
        {"statement": "No surveyed or press-reported street-level flood depth for Aluva or Kochi with a citable source was located for this pipeline; none is used.", "kind": "gap", "url": None},
    ],
}


def assumptions(case: Case, results: dict, cal: dict, info: dict) -> list[dict]:
    g = case.grid
    p = results["params"]
    f = results["forcing"]
    out = [
        {"item": "Terrain elevation", "label": "measured, then adjusted (assumed)", "detail": f"Copernicus GLO-30 surface model, 30 m. On built-up and tree-cover pixels the surface is replaced by its morphological opening over {DSM_OPEN_WINDOW} x {DSM_OPEN_WINDOW} pixels to remove roofs and tree crowns; window chosen against six surveyed bank levels at Hat Yai gauges, then block-averaged to {g.dx:.0f} m."},
        {"item": "Vertical datum", "label": "assumed", "detail": "GLO-30 heights (EGM2008 geoid) are compared directly with gauge levels given above local mean sea level. No datum shift is applied; a constant offset of a few decimetres between the two is possible and unquantified."},
        {"item": "Grid", "label": "modelled", "detail": f"{g.nx} x {g.ny} cells of {g.dx_m:.1f} m x {g.dy_m:.1f} m on a regular longitude/latitude grid."},
        {"item": "Channel geometry", "label": "assumed; two numbers calibrated", "detail": "No surveyed cross-sections are open. Channel cells are OSM waterways; bed = local bank level (30th percentile of a 5 x 5 cell window) minus an assumed bankfull depth, made to fall monotonically downstream. " +
            "; ".join(f"{k}: {v['width']:.0f} m wide, {p['main_depth'][k]:.1f} m deep" for k, v in case.main_rivers.items()) +
            ". Other waterways (width m, depth m): " + ", ".join(f"{k} {w:.0f}/{d:.1f}" for k, (w, d) in SECONDARY_WATERWAYS.items()) +
            f". Channels narrower than a cell are given a shallower equivalent depth d x (w/dx)^0.6 that carries the same bankfull flow. Lakes, lagoons and sea are {OPEN_WATER_DEPTH:.0f} m deep."},
        {"item": "Calibration", "label": "calibrated", "detail": f"{cal['what_was_tuned']} Tuned against: {cal['tuned_against']} ({cal['window_local'][0]} to {cal['window_local'][1]}, {cal['n_observations']} readings). Chosen: depth {cal['chosen']['depth_m']} m, channel n {cal['chosen']['channel_n']}. Not used for tuning: {cal['not_used_for_tuning']}."},
        {"item": "Manning roughness", "label": "assumed", "detail": "By ESA WorldCover class: " + ", ".join(f"{v[0]} {v[1]:.3f}" for v in LANDCOVER.values()) + f"; channel cells {p['channel_n']:.3f} (calibrated)."},
        {"item": "Infiltration loss", "label": "assumed", "detail": "Constant infiltration capacity by land cover until a finite soil store is full, then a lower percolation rate. (capacity mm/h, store mm, percolation mm/h): " + ", ".join(f"{v[0]} {v[2]:g}/{v[3]:g}/{v[4]:g}" for v in LANDCOVER.values()) + ". Not calibrated."},
        {"item": "Rain", "label": f["rain"]["label"], "detail": f["rain"]["detail"]},
    ]
    for k, v in f["inflow"].items():
        out.append({"item": f"Inflow: {k}", "label": v["label"], "detail": v["detail"]})
    out += [
        {"item": "Downstream boundary", "label": f["downstream"]["label"], "detail": f["downstream"]["detail"]},
        {"item": "Other domain edges", "label": "assumed", "detail": "Dry-land edge cells drain at normal depth with a bed slope of 0.002. Rivers that cross the edge other than the listed inflows bring no water in, so tributaries from outside the domain are missing."},
        {"item": "Drainage network, bridges, culverts, pumps, gates", "label": "not represented", "detail": "No open data. Urban drains, culverts under roads, bridge openings and pump stations are absent; embankments narrower than a cell are smoothed out."},
        {"item": "Buildings", "label": "measured (model-derived footprints)", "detail": f"Google Open Buildings v3 points with confidence >= {BUILDING_CONFIDENCE}: {info['buildings']['count_in_domain']:,} in the domain. A building counts as flooded when the maximum depth in its cell reaches the threshold; floor levels are not known."},
        {"item": "Roads", "label": "measured", "detail": f"OSM highway classes motorway to residential: {info['roads']['km_in_domain']:.0f} km in the domain. Road length counts as cut where the cell's maximum depth is 0.3 m or more; road embankment heights are not known." if info["roads"]["km_in_domain"] else "OSM roads could not be fetched; road length cut is not reported."},
        {"item": "People", "label": "modelled (gridded estimate)", "detail": f"WorldPop 2020 constrained 100 m grid, {info['population_in_domain']:,.0f} people in the domain; people in cells whose maximum depth is 0.3 m or more." if info.get("population_in_domain") else "Population grid could not be fetched; people affected is not reported."},
        {"item": "Flooded threshold", "label": "assumed", "detail": f"A cell counts as flooded at {FLOOD_DEPTH_THRESHOLD} m or more above the original ground. Fixed before scoring."},
        {"item": "Water depth maps", "label": "modelled", "detail": "All depth frames, the maximum-depth map and every what-if number are model output."},
        {"item": "Observed flood extent", "label": "measured (satellite-derived, preliminary)", "detail": "Radar products miss water under roofs and tree canopy and can show false positives; they are a lower bound in built-up and vegetated areas."},
    ]
    return out


def export(case: Case) -> None:
    g = case.grid
    out = case.out
    if out.exists():
        shutil.rmtree(out)
    for sub in ("frames", "observed", "compare", "scenarios"):
        (out / sub).mkdir(parents=True)
    results = json.loads((case.work / "results.json").read_text())
    cal = json.loads((case.work / "calibration.json").read_text())
    info = json.loads((case.work / "grid_info.json").read_text())
    log = json.loads((case.raw / "fetch_log.json").read_text())
    grid = rc.load_grid(case)
    base = dict(np.load(case.work / "runs" / "baseline.npz"))
    land = ~grid["perm_water"] & ~grid["fixed"]
    water = grid["perm_water"] | grid["fixed"] | grid["open_water"]

    def shown(depth: np.ndarray) -> np.ndarray:
        """Depth as drawn: permanent water (lake, sea, mapped river surface) is left blank so a risen lake does not read as flooded land."""
        return np.where(water, 0.0, depth)

    # ---- frames ----
    frames = []
    for k, ts in enumerate(results["frame_times"]):
        t = datetime.strptime(ts, "%Y-%m-%d %H:%M")
        d = base[f"frame_{t:%Y%m%d%H%M}"]
        save_depth(shown(d), out / "frames" / f"depth_{k:02d}")
        frames.append({"index": k, **iso(case, t), "image": f"frames/depth_{k:02d}.png", "data": f"frames/depth_{k:02d}.data.png",
                       "flooded_km2": round(float(((d >= FLOOD_DEPTH_THRESHOLD) & land).sum() * g.dx_m * g.dy_m / 1e6), 2)})
    save_depth(shown(base["depth_max"]), out / "max_depth")

    # ---- observed extents and comparison layers ----
    observed = []
    for sid, sat in case.satellite.items():
        if f"obs_{sid}" not in grid:
            continue
        ex = dict(np.load(case.work / "runs" / f"extent_{sid}.npz"))
        save_mask(ex["obs"], (230, 60, 130, 210), out / "observed" / f"{sid}.png")
        save_mask(~ex["mask"], (120, 120, 120, 110), out / "observed" / f"{sid}_not_scored.png")
        thr = FLOOD_DEPTH_THRESHOLD
        save_depth(shown(ex["sim"]), out / "compare" / f"{sid}_simulation")
        save_depth(shown(ex["flat"]), out / "compare" / f"{sid}_flat_fill")
        for name, pred in (("simulation", ex["sim"] >= thr), ("flat_fill", ex["flat"] >= thr)):
            rgba = np.zeros(pred.shape + (4,), dtype="uint8")
            m = ex["mask"]
            rgba[pred & ex["obs"] & m] = (40, 160, 90, 220)  # hit
            rgba[~pred & ex["obs"] & m] = (235, 160, 30, 220)  # miss
            rgba[pred & ~ex["obs"] & m] = (200, 60, 60, 150)  # false alarm
            Image.fromarray(rgba, "RGBA").save(out / "compare" / f"{sid}_{name}_agreement.png", optimize=True)
        when = case.utc_to_local(sat["utc"])
        observed.append({"id": sid, "label": sat["label"], "primary": sat["primary"], **iso(case, when),
                         "image": f"observed/{sid}.png", "not_scored_image": f"observed/{sid}_not_scored.png",
                         "simulation_at_that_time": {"image": f"compare/{sid}_simulation.png", "data": f"compare/{sid}_simulation.data.png", "agreement_image": f"compare/{sid}_simulation_agreement.png"},
                         "flat_fill": {"image": f"compare/{sid}_flat_fill.png", "data": f"compare/{sid}_flat_fill.data.png", "agreement_image": f"compare/{sid}_flat_fill_agreement.png"}})

    # ---- scenarios ----
    scen_out = {"baseline_key": "baseline", "metrics_note": "Every row is a full re-run of the same event with the same rain, inflow and downstream level. Flooded means maximum depth of 0.3 m or more above the original ground, outside permanent water.", "scenarios": []}
    b_exp = results["scenarios"]["baseline"]["exposure"]
    for key, entry in results["scenarios"].items():
        d = dict(np.load(case.work / "runs" / f"{key}.npz"))["depth_max"]
        row = {"id": key, "label": "No change (the event as simulated)" if key == "baseline" else case.scenarios[key]["label"],
               "design": {**({} if key == "baseline" else {k: v for k, v in case.scenarios[key].items() if k != "label"}), **entry["design"]},
               "results": entry["exposure"],
               "change_from_baseline": {k: (round(v - b_exp[k], 2) if isinstance(v, float) else v - b_exp[k]) for k, v in entry["exposure"].items()},
               "mass_balance_error_pct_of_input": entry["mass_balance"]["error_pct_of_input"],
               "max_depth": {"image": f"scenarios/{key}_max_depth.png", "data": f"scenarios/{key}_max_depth.data.png"}}
        save_depth(shown(d), out / "scenarios" / f"{key}_max_depth")
        if key != "baseline":
            save_change(shown(d - base["depth_max"]), out / "scenarios" / f"{key}_change")
            row["change_map"] = {"image": f"scenarios/{key}_change.png", "data": f"scenarios/{key}_change.data.png"}
        scen_out["scenarios"].append(row)
    (out / "scenarios.json").write_text(json.dumps(scen_out, indent=1))

    # ---- gauges ----
    names = [str(n) for n in base["probe_names"]]
    pt = base["probes_t"]
    hourly = np.arange(0.0, pt[-1] + 1, 3600.0)
    gauges = []
    for k, name in enumerate(names):
        gz = case.gauges[name]
        ob = rc.observed_stage(case, name)
        sim = np.interp(hourly, pt, base["probes_eta"][:, k])
        simh = np.interp(hourly, pt, base["probes_h"][:, k])
        rec = {"id": name, "lat": gz["lat"], "lon": gz["lon"], "role": gz.get("role"), "river": gz.get("river"),
               "model_cell": info["gauges"][name]["cell"], "snap_distance_m": round(info["gauges"][name]["snap_distance_m"], 0),
               "bank_level_m": gz.get("bank"), "danger_level_m": gz.get("danger"), "warning_level_m": gz.get("warning"),
               "units": "m above mean sea level (model: above EGM2008)",
               "simulated": [[(case.t_start + timedelta(seconds=float(s))).strftime("%Y-%m-%dT%H:%M"), round(float(v), 2) if hh > 0.02 else None] for s, v, hh in zip(hourly, sim, simh)],
               "observed": [] if ob is None else [[t.strftime("%Y-%m-%dT%H:%M"), round(float(v), 2)] for t, v in zip(*ob) if case.t_start <= t <= case.t_end][:: (6 if ob is not None and len(ob[0]) > 1500 else 1)]}
        gauges.append(rec)
    fr, _, _ = forcing_mod.build(case)
    hrs = np.arange(0.0, case.seconds(case.t_end) + 1, 3600.0)
    forcing_series = {
        "time_local": [(case.t_start + timedelta(seconds=float(s))).strftime("%Y-%m-%dT%H:%M") for s in hrs],
        "inflow_m3s": {k: [round(float(v), 1) for v in np.interp(hrs, fr.t, fr.inflow[i])] for i, k in enumerate(case.inflows)},
        "downstream_level_m": [round(float(v), 2) for v in np.interp(hrs, fr.t, fr.level)],
        "rain_daily_mm": results["forcing"]["rain"]["daily_mm"],
    }
    (out / "gauges.json").write_text(json.dumps({"timezone_offset_hours": case.tz_hours, "gauges": gauges, "forcing": forcing_series}, separators=(",", ":")))

    # ---- scores ----
    scores = {
        "summary": "Extent skill is scored cell by cell against the satellite product on the satellite date, for the simulation and for the flat-fill baseline, on the same mask. Hit rate = hits / observed flooded; false-alarm ratio = false alarms / predicted flooded; critical success index = hits / (hits + misses + false alarms).",
        "extent": results["extent"],
        "gauges": results["gauges"],
        "reported_depths_and_impacts": REPORTED[case.id],
        "calibration": {k: cal[k] for k in ("what_was_tuned", "tuned_against", "window_local", "n_observations", "not_used_for_tuning", "trials", "chosen")},
        "mass_balance": {k: {kk: (round(vv, 1) if abs(vv) > 1 else vv) for kk, vv in v["mass_balance"].items()} for k, v in results["scenarios"].items()},
        "run_statistics": {k: {"time_steps": v["steps"], "wall_seconds": v["wall_s"], **({"channel_surface_roughness_p95_m": v["channel_surface_roughness_p95_m"]} if "channel_surface_roughness_p95_m" in v else {})}
                           for k, v in results["scenarios"].items()},
    }
    if case.id == "hatyai_2025":
        be = results["scenarios"]["baseline"]["exposure"]
        scores["comparison_with_reported_impacts"] = {
            "note": "The reported figures are for the whole event as mapped by GISTDA and are not limited to this model domain, so this is an order-of-magnitude check only.",
            "flooded_area_km2": {"simulated_over_0p3m_in_domain": be["flooded_area_km2"], "reported": 80.0},
            "people": {"simulated_in_water_over_0p3m": be.get("people_in_water_over_0p3m"), "reported_affected": 150000},
            "road_km": {"simulated_cut": be.get("road_km_cut"), "reported_affected": 536},
        }
    (out / "scores.json").write_text(json.dumps(scores, indent=1))

    # ---- meta ----
    sources = []
    for s in SOURCES[case.id]:
        e = log.get(s["key"], {})
        url = e.get("url")
        sources.append({"name": s["name"], "use": s["use"], "licence": s["licence"], "url": url if isinstance(url, str) else (url or [None])[0] if not s.get("page") else s["page"],
                        "request_url": url, "fetched_utc": e.get("fetched_utc"), "status": "ok" if e.get("status") == 200 else f"not fetched: {e.get('error', 'no log entry')}"})
    failures = [{"key": k, "error": v.get("error")} for k, v in log.items() if v.get("status") != 200]
    meta = {
        "id": case.id, "name": case.name, "country": case.country,
        "kind": "planning model output (not a warning service)",
        "bounds": [g.west, g.south, g.east, g.north],
        "grid": {"crs": "EPSG:4326", "nx": g.nx, "ny": g.ny, "cell_m": [round(g.dx_m, 2), round(g.dy_m, 2)], "row_order": "row 0 is the north edge", "pixel_is": "area"},
        "time": {"start": iso(case, case.t_start), "end": iso(case, case.t_end), "utc_offset_hours": case.tz_hours},
        "depth_encoding": {"image": "RGBA PNG, already coloured; transparent where depth < 0.05 m", "data": f"8-bit greyscale PNG, depth_m = value * {DEPTH_STEP}; 0 = dry; 255 = {255 * DEPTH_STEP} m or more",
                           "change_data": f"8-bit greyscale PNG, depth_change_m = (value - 128) * {CHANGE_STEP}", "depth_reference": "metres above the original ground surface; permanent water (ESA WorldCover water, lake and sea cells) is always 0 / transparent",
                           "colour_ramp": [{"depth_m": d, "rgba": list(c)} for d, c in RAMP]},
        "frames": frames, "max_depth": {"image": "max_depth.png", "data": "max_depth.data.png"},
        "observed": observed,
        "files": {"gauges": "gauges.json", "scores": "scores.json", "scenarios": "scenarios.json"},
        "method": {
            "hydraulics": f"Two-dimensional local-inertial shallow-water scheme of Bates, Horritt and Fewtrell (2010), Journal of Hydrology 387, 33-45, doi:10.1016/j.jhydrol.2010.03.027; own implementation (ml/flood/solver.py). Adaptive time step, alpha = 0.7. Old discharge blended with in-line neighbour faces of comparable depth (de Almeida et al. 2012, theta = {case.theta}). Face discharge capped at Froude 1; per-cell outflow limiter.",
            "rain_and_losses": "Rain on every cell; constant infiltration capacity by land cover with a finite soil store (not a curve number).",
            "boundaries": "Gauge discharge added at the river cells where the river enters; prescribed lake or sea level downstream; normal-depth outflow on other dry-land edges.",
            "baseline_for_comparison": "Flat fill: every cell lower than the gauge water level at the satellite time and connected to the gauge cell is flooded.",
            "flood_threshold_m": FLOOD_DEPTH_THRESHOLD,
        },
        "sources": sources,
        "fetch_failures": failures,
        "assumptions": assumptions(case, results, cal, info),
        "attribution": "Copernicus DEM GLO-30 (c) DLR/Airbus, provided under Copernicus by the EU and ESA; ESA WorldCover 2021 (CC BY 4.0); (c) OpenStreetMap contributors (ODbL); Google Open Buildings v3 (CC BY 4.0); WorldPop (CC BY 4.0); " +
                       ("Hydro-Informatics Institute (HII) thaiwater.net and Royal Irrigation Department; Earth Observatory of Singapore Remote Sensing Lab, contains modified Copernicus Sentinel data (CC BY); Copernicus GFM." if case.id == "hatyai_2025"
                        else "Central Water Commission (India); INDOFLOODS, Kuntla and Saharia, IIT Delhi (CC BY 4.0); India Meteorological Department gridded rainfall; Copernicus GFM, contains modified Copernicus Sentinel data."),
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=1, ensure_ascii=False))
    total = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
    biggest = max((p for p in out.rglob("*") if p.is_file()), key=lambda p: p.stat().st_size)
    print(f"{case.id}: wrote {sum(1 for _ in out.rglob('*'))} files, {total / 1e6:.2f} MB; largest {biggest.name} {biggest.stat().st_size / 1e3:.0f} kB")


def write_index() -> None:
    cases = []
    for cid, case in CASES.items():
        mp = case.out / "meta.json"
        if not mp.exists():
            cases.append({"id": cid, "name": case.name, "country": case.country, "status": "not built"})
            continue
        meta = json.loads(mp.read_text())
        scores = json.loads((case.out / "scores.json").read_text())
        prim = next((v for v in scores["extent"].values() if v.get("primary") and "simulation" in v), None)
        cases.append({
            "id": cid, "name": case.name, "country": case.country, "status": "ready", "path": f"{cid}/", "meta": f"{cid}/meta.json",
            "bounds": meta["bounds"], "centre": [round(0.5 * (meta["bounds"][0] + meta["bounds"][2]), 4), round(0.5 * (meta["bounds"][1] + meta["bounds"][3]), 4)],
            "time": meta["time"], "frame_count": len(meta["frames"]),
            "headline": None if prim is None else {"satellite": prim["label"], "simulation_csi": prim["simulation"]["critical_success_index"], "flat_fill_csi": prim["flat_fill"]["critical_success_index"]},
        })
    APP_OUT.mkdir(parents=True, exist_ok=True)
    (APP_OUT / "index.json").write_text(json.dumps({"version": 1, "kind": "planning model output (not a warning service)", "format_doc": "heliosv2/ml/flood/README.md", "cases": cases}, indent=1))


if __name__ == "__main__":
    for a in sys.argv[1:]:
        if a != "--index":
            export(CASES[a])
    write_index()
