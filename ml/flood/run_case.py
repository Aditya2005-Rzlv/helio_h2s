"""Calibrate, simulate, validate and run the what-if scenarios for one case.

Usage:
    .venv/bin/python run_case.py <case_id> calibrate   # short runs, writes work/<case>/calibration.json
    .venv/bin/python run_case.py <case_id> run         # baseline + three what-if runs, scores, flat-fill baseline
    .venv/bin/python run_case.py <case_id> all         # both

Results go to work/<case_id>/ (results.json, runs/*.npz); export_app.py turns
them into the files the web app reads.
"""
from __future__ import annotations

import csv
import json
import sys
from datetime import datetime, timedelta

import numpy as np
from scipy import ndimage as ndi

import forcing as forcing_mod
import solver
from build_grid import carve
from cases import (CASES, CHANNEL_MANNING, FLOOD_DEPTH_THRESHOLD, LANDCOVER, OPEN_WATER_DEPTH, Case)

SAR_VISIBLE_CLASSES = (30, 40, 60, 90)  # grass, crop, bare, herbaceous wetland: open ground a C-band radar can see water on
FRAME_HOURS = 12.0

# Calibration design (fixed before the validation runs; see README "What was tuned").
CALIBRATION = {
    "hatyai_2025": {
        "gauge": "X.44",
        "window": (datetime(2025, 11, 19, 0), datetime(2025, 11, 21, 12)),
        "run_until": datetime(2025, 11, 21, 12),
        "depth_river": "U-Tapao",
        "depths": [4.0, 5.5, 7.0, 8.5],
        "manning": [0.030, 0.040],
        "why": "X.44 stage while the U-Tapao was still inside its banks (below 7.15 m MSL), before any overbank flow",
    },
    "periyar_2018": {
        "gauge": "Neeleeswaram",
        "window": (datetime(2018, 8, 14, 0), datetime(2018, 8, 15, 0)),
        "run_until": datetime(2018, 8, 15, 0),
        "depth_river": "Periyar",
        "depths": [2.0, 3.0, 4.0, 6.0],
        "manning": [0.025, 0.035],
        "why": "Neeleeswaram stage on 14 Aug 2018, the day before the main flood wave, from the CWC hourly chart",
    },
}


# ----------------------------------------------------------------------------
# observations
# ----------------------------------------------------------------------------
def observed_stage(case: Case, gauge: str):
    """(times, level) of the recorded stage at a gauge, or None."""
    gz = case.gauges[gauge]
    if "thaiwater_id" in gz:
        t, lev, _, _ = forcing_mod.load_thaiwater_level(case, gz["thaiwater_id"])
        ok = np.isfinite(lev)
        return [tt for tt, o in zip(t, ok) if o], lev[ok]
    if gauge == "Neeleeswaram":
        rows = list(csv.DictReader(open(case.work / "cwc_neeleeswaram_stage.csv")))
        return [datetime.strptime(r["local_time"], "%Y-%m-%d %H:%M") for r in rows], np.array([float(r["level_m"]) for r in rows])
    return None


# ----------------------------------------------------------------------------
# model set-up
# ----------------------------------------------------------------------------
def box_mask(case: Case, bbox) -> np.ndarray:
    g = case.grid
    w, s, e, n = bbox
    lon = g.west + (np.arange(g.nx) + 0.5) * g.dlon
    lat = g.north - (np.arange(g.ny) + 0.5) * g.dlat
    return ((lat[:, None] >= s) & (lat[:, None] <= n)) & ((lon[None, :] >= w) & (lon[None, :] <= e))


def prepare(case: Case, grid: dict, params: dict, scenario: str | None = None) -> dict:
    g = case.grid
    z_ground = grid["z_raw"].astype("float64")
    lc = grid["lc"]
    chan = grid["chan"].copy()
    main_id = grid["main_id"].copy()
    bank = grid["bank"].astype("float64")
    perm_water = grid["perm_water"]
    fixed = grid["fixed"]
    open_water = grid["open_water"]
    names = list(case.main_rivers)
    scen = case.scenarios.get(scenario) if scenario else None
    notes = {}

    bed = z_ground.copy()
    sec = grid["burn_secondary"] > 0
    bed[sec] = np.minimum(z_ground[sec], bank[sec] - grid["burn_secondary"][sec])
    for k, name in enumerate(names, start=1):
        spec = case.main_rivers[name]
        d = params["main_depth"].get(name, spec["depth"])
        d_eff = d * (spec["width"] / g.dx) ** 0.6 if spec["width"] <= 1.5 * g.dx else d
        m = main_id == k
        if spec["width"] > 1.5 * g.dx:
            # wide river: the DEM over the river is the water surface, so the reference level is the
            # lowest ground value within one cell (bank cells added to the river take the water level beside them)
            ref = ndi.minimum_filter(np.where(m, z_ground, np.inf), size=3)
            bed[m] = ref[m] - d_eff
        else:
            bed[m] = np.minimum(z_ground[m], bank[m] - d_eff)

    widened = np.zeros_like(chan)
    if scen and scenario == "channel":
        k = names.index(scen["river"]) + 1
        reach = main_id == k
        if "reach_bbox" in scen:
            reach &= box_mask(case, scen["reach_bbox"])
        bed[reach] -= scen["deepen_m"]
        if scen.get("widen_cells", 0):
            grown = ndi.binary_dilation(reach, structure=np.ones((3, 3)), iterations=scen["widen_cells"]) & ~reach & ~fixed & ~open_water & (main_id == 0)
            _, (ij, ii) = ndi.distance_transform_edt(~reach, return_indices=True)
            bed[grown] = np.minimum(bed[grown], bed[ij[grown], ii[grown]])
            widened = grown
            chan |= grown
            main_id[grown] = k
        notes = {"reach_cells": int(reach.sum()), "reach_length_km": float(reach.sum() * g.dx / 1000 / max(1.0, case.main_rivers[scen["river"]]["width"] / g.dx if case.main_rivers[scen["river"]]["width"] > 1.5 * g.dx else 1.0)),
                 "cells_added_by_widening": int(grown.sum()) if scen.get("widen_cells", 0) else 0, "deepen_m": scen["deepen_m"]}

    # inflow cells: the named river's cells nearest the stated coordinates
    inflow_cells = []
    near_inflow = np.zeros_like(chan)
    for spec in case.inflows.values():
        k = names.index(spec["river"]) + 1
        jj, ii = np.nonzero(grid["main_id"] == k)
        j0, i0 = g.cell(spec["lon"], spec["lat"])
        d2 = ((jj - j0) * g.dy_m) ** 2 + ((ii - i0) * g.dx_m) ** 2
        order = np.argsort(d2)[:4]
        order = order[d2[order] <= d2[order[0]] + (2.5 * g.dx) ** 2]
        inflow_cells.append((jj[order].astype(np.int64), ii[order].astype(np.int64)))
        cj, ci = jj[order[0]], ii[order[0]]
        yy, xx = np.ogrid[:g.ny, :g.nx]
        near_inflow |= ((yy - cj) * g.dy_m) ** 2 + ((xx - ci) * g.dx_m) ** 2 <= 4000.0 ** 2

    edge = np.zeros_like(chan)
    edge[0, :] = edge[-1, :] = edge[:, 0] = edge[:, -1] = True
    outlet = (ndi.binary_dilation(open_water | fixed, structure=np.ones((3, 3))) | (edge & ~near_inflow))
    carved = carve(np.where(chan, bed, np.inf), chan, outlet)
    z = z_ground.copy()
    z[chan] = np.minimum(z_ground[chan], carved[chan])
    z[open_water] = z_ground[open_water] - OPEN_WATER_DEPTH

    if scen and scenario == "detention":
        # the basin is the building-free low ground inside the rectangle, not the whole rectangle
        pond = box_mask(case, scen["bbox"]) & ~chan & ~perm_water & (lc != 50) & (grid["buildings"] == 0) & (z_ground <= scen["max_ground_m"])
        z[pond] -= scen["depth_m"]
        notes = {"pond_cells": int(pond.sum()), "pond_area_km2": float(pond.sum() * g.dx_m * g.dy_m / 1e6),
                 "pond_volume_million_m3": float(pond.sum() * g.dx_m * g.dy_m * scen["depth_m"] / 1e6), "excavation_depth_m": scen["depth_m"], "ground_level_limit_m": scen["max_ground_m"],
                 "mean_ground_level_m": float(z_ground[pond].mean()) if pond.any() else None}

    n = np.zeros_like(z)
    f_cap = np.zeros_like(z)
    f_sat = np.zeros_like(z)
    f_store = np.zeros_like(z)
    for cls, (_, mn, cap, store, sat) in LANDCOVER.items():
        m = lc == cls
        n[m] = mn
        f_cap[m] = cap / 1000.0 / 3600.0
        f_store[m] = store / 1000.0
        f_sat[m] = sat / 1000.0 / 3600.0
    n[n == 0] = 0.04
    if scen and scenario == "permeable":
        pm = box_mask(case, scen["bbox"]) & (lc == 50) & ~chan & ~perm_water
        f_cap[pm] = scen["infil_mm_h"] / 1000.0 / 3600.0
        f_store[pm] = scen["storage_mm"] / 1000.0
        notes = {"cells_changed": int(pm.sum()), "area_km2": float(pm.sum() * g.dx_m * g.dy_m / 1e6), "infiltration_mm_h": scen["infil_mm_h"], "storage_mm": scen["storage_mm"],
                 "added_storage_million_m3": float(pm.sum() * g.dx_m * g.dy_m * (scen["storage_mm"] - LANDCOVER[50][3]) / 1000.0 / 1e6)}
    wet = chan | perm_water
    n[chan] = params["channel_n"]
    f_cap[wet] = 0.0
    f_sat[wet] = 0.0
    f_store[wet] = 0.0

    # water bodies start full to the surface the DEM recorded; burned channels start empty
    # (capped at the assumed channel depth, so a river cell whose DEM value is a tree crown does not start as a column of water)
    cap = np.where(open_water, OPEN_WATER_DEPTH, grid["burn_secondary"])
    for k, name in enumerate(names, start=1):
        cap = np.where(grid["main_id"] == k, params["main_depth"].get(name, case.main_rivers[name]["depth"]), cap)
    h0 = np.where(perm_water, np.clip(z_ground - z, 0.0, cap), 0.0)
    # open (normal-depth) edges: not beside an inflow, and not on or beside the lake / sea, which has its own level boundary
    open_edge = edge & ~near_inflow & ~perm_water & (main_id == 0) & ~ndi.binary_dilation(fixed, structure=np.ones((3, 3)), iterations=3)

    probes = {}
    info = json.loads((case.work / "grid_info.json").read_text())
    for name, gi in info["gauges"].items():
        if gi["cell"]:
            probes[name] = tuple(gi["cell"])
    return dict(z=z, z_ground=z_ground, n=n, f_cap=f_cap, f_sat=f_sat, f_store=f_store, h0=h0, inflow_cells=inflow_cells, fixed=fixed,
                open_edge=open_edge, probes=probes, chan=chan, notes=notes, perm_water=perm_water)


def simulate(case: Case, grid: dict, params: dict, scenario: str | None, t_end: datetime, snapshot_times: list[datetime], label: str = "") -> tuple[solver.Result, dict]:
    fr, rain_w, _ = forcing_mod.build(case)
    m = prepare(case, grid, params, scenario)
    g = case.grid

    def progress(t, tend, steps, dt, hmax):
        print(f"    [{label}] t={t / 3600:6.1f} h of {tend / 3600:.0f} h  steps={steps}  dt={dt:.2f} s  hmax={hmax:.2f} m", flush=True)

    res = solver.run(m["z"], m["n"], m["f_cap"], m["f_sat"], m["f_store"], rain_w, fr, m["inflow_cells"], m["fixed"], m["open_edge"],
                     g.dx_m, g.dy_m, case.seconds(t_end), [case.seconds(t) for t in snapshot_times], list(m["probes"].values()),
                     h0=m["h0"], theta=case.theta, progress=progress)
    return res, m


def ground_depth(h: np.ndarray, m: dict) -> np.ndarray:
    """Water depth above the original ground surface (0 inside burned channels, ponds and water bodies until they overtop)."""
    return np.maximum(h.astype("float64") + m["z"] - m["z_ground"], 0.0)


# ----------------------------------------------------------------------------
# validation
# ----------------------------------------------------------------------------
def contingency(sim: np.ndarray, obs: np.ndarray, mask: np.ndarray, cell_km2: float) -> dict:
    hits = int((sim & obs & mask).sum())
    miss = int((~sim & obs & mask).sum())
    fa = int((sim & ~obs & mask).sum())
    return {
        "hits": hits, "misses": miss, "false_alarms": fa,
        "hit_rate": round(hits / (hits + miss), 3) if hits + miss else None,
        "false_alarm_ratio": round(fa / (hits + fa), 3) if hits + fa else None,
        "critical_success_index": round(hits / (hits + miss + fa), 3) if hits + miss + fa else None,
        "bias_ratio": round((hits + fa) / (hits + miss), 3) if hits + miss else None,
        "observed_km2": round((hits + miss) * cell_km2, 2), "predicted_km2": round((hits + fa) * cell_km2, 2), "mask_km2": round(int(mask.sum()) * cell_km2, 2),
    }


def flat_fill(z_ground: np.ndarray, level: float, seed: tuple[int, int]) -> np.ndarray:
    """Depth of a horizontal water surface at `level`, kept only where connected to the gauge cell."""
    below = z_ground < level
    below[seed] = True
    lab, _ = ndi.label(below, structure=np.ones((3, 3)))
    return np.where(lab == lab[seed], np.maximum(level - z_ground, 0.0), 0.0)


def stage_at(case: Case, gauge: str, when: datetime) -> tuple[float, str]:
    """Recorded water-surface elevation at a gauge at a given local time."""
    t, lev = observed_stage(case, gauge)
    s = np.array([(x - case.t_start).total_seconds() for x in t])
    w = case.seconds(when)
    if s[0] <= w <= s[-1]:
        return float(np.interp(w, s, lev)), "interpolated from the recorded series"
    k = int(np.argmin(np.abs(s - w)))
    return float(lev[k]), f"nearest recorded value ({t[k]:%d %b %H:%M}); the record does not cover the satellite time"


def extent_scores(case: Case, grid: dict, m: dict, res: solver.Result) -> dict:
    g = case.grid
    cell_km2 = g.dx_m * g.dy_m / 1e6
    out = {}
    thr = FLOOD_DEPTH_THRESHOLD
    info = json.loads((case.work / "grid_info.json").read_text())
    ref_gauge = CALIBRATION[case.id]["gauge"]
    seed = tuple(info["gauges"][ref_gauge]["cell"])
    for sid, sat in case.satellite.items():
        if f"obs_{sid}" not in grid:
            out[sid] = {"status": "satellite product not available", "label": sat["label"]}
            continue
        when = case.utc_to_local(sat["utc"])
        obs = grid[f"obs_{sid}"] >= 0.5
        mask = grid[f"obsvalid_{sid}"] & ~grid["perm_water"] & ~grid["fixed"]
        if f"obsrefwater_{sid}" in grid:
            mask &= ~grid[f"obsrefwater_{sid}"]
        sim_depth = ground_depth(res.snapshots[case.seconds(when)], m)
        if case.id == "periyar_2018" and sid == "gfm_2018-08-09":
            ev = {r["EventID"]: r for r in csv.DictReader(open(case.raw / "indofloods" / "floodevents_indofloods.csv"))}
            # The CWC hourly chart starts on 14 Aug, so the only recorded level for 9 Aug is the INDOFLOODS one.
            # INDOFLOODS levels sit above the CWC chart levels (16 Aug peak: 15.26 m against 12.40 m), so the same
            # difference is taken off; the flat fill at the level as recorded is scored as well.
            recorded = float(ev["INDOFLOODS-gauge-420-11"]["Peak Flood Level (m)"])
            offset = float(ev["INDOFLOODS-gauge-420-12"]["Peak Flood Level (m)"]) - float(observed_stage(case, ref_gauge)[1].max())
            level = recorded - offset
            alt_level = recorded
            how = (f"INDOFLOODS level for the 9 Aug 2018 event ({recorded:.2f} m) minus {offset:.2f} m, the difference between the INDOFLOODS "
                   f"and CWC peak levels on 16 Aug; flat_fill_level_as_recorded scores the unadjusted level")
        else:
            level, how = stage_at(case, ref_gauge, when)
            alt_level = None
        ff = flat_fill(m["z_ground"], level, seed)
        vis = np.isin(grid["lc"], SAR_VISIBLE_CLASSES)
        entry = {
            "label": sat["label"], "primary": sat["primary"], "satellite_time_local": when.strftime("%Y-%m-%d %H:%M"),
            "flood_depth_threshold_m": thr,
            "mask": "cells inside the satellite product, not flagged by its exclusion mask, not permanent water (ESA WorldCover water, GFM reference water where available, prescribed-level lake/sea cells)",
            "flat_fill_level_m": round(level, 2), "flat_fill_level_source": f"{ref_gauge}: {how}",
            "simulation": contingency(sim_depth >= thr, obs, mask, cell_km2),
            "flat_fill": contingency(ff >= thr, obs, mask, cell_km2),
            "flat_fill_any_depth": contingency(ff > 0, obs, mask, cell_km2),
            "open_ground_only": {
                "note": "same scores restricted to grassland, cropland, bare ground and herbaceous wetland, where C-band radar can see standing water; built-up and tree-covered cells are left out",
                "simulation": contingency(sim_depth >= thr, obs, mask & vis, cell_km2),
                "flat_fill": contingency(ff >= thr, obs, mask & vis, cell_km2),
            },
        }
        if alt_level is not None:
            entry["flat_fill_level_as_recorded"] = {"level_m": round(alt_level, 2), **contingency(flat_fill(m["z_ground"], alt_level, seed) >= thr, obs, mask, cell_km2)}
        out[sid] = entry
        np.savez_compressed(case.work / "runs" / f"extent_{sid}.npz", sim=sim_depth.astype("float32"), flat=ff.astype("float32"), obs=obs, mask=mask)
    return out


def gauge_scores(case: Case, res: solver.Result, m: dict) -> dict:
    out = {}
    names = list(m["probes"])
    for k, name in enumerate(names):
        ob = observed_stage(case, name)
        if ob is None:
            continue
        t_obs, lev = ob
        s_obs = np.array([case.seconds(t) for t in t_obs])
        sel = (s_obs >= 0) & (s_obs <= res.probes_t[-1])
        if sel.sum() < 5:
            continue
        sim = np.interp(s_obs[sel], res.probes_t, res.probes_eta[:, k])
        wet = np.interp(s_obs[sel], res.probes_t, res.probes_h[:, k]) > 0.05
        o = lev[sel]
        t_sel = [t for t, q in zip(t_obs, sel) if q]
        ko = int(np.argmax(o))
        ks = int(np.argmax(res.probes_eta[:, k]))
        t_sim_peak = case.t_start + timedelta(seconds=float(res.probes_t[ks]))
        gz = case.gauges[name]
        entry = {
            "role": gz.get("role"),
            "observed_peak_m": round(float(o[ko]), 2), "observed_peak_time": t_sel[ko].strftime("%Y-%m-%d %H:%M"),
            "simulated_peak_m": round(float(res.probes_eta[ks, k]), 2), "simulated_peak_time": t_sim_peak.strftime("%Y-%m-%d %H:%M"),
            "peak_error_m": round(float(res.probes_eta[ks, k] - o[ko]), 2),
            "peak_timing_error_h": round((t_sim_peak - t_sel[ko]).total_seconds() / 3600.0, 1),
            "rmse_m": round(float(np.sqrt(np.mean((sim[wet] - o[wet]) ** 2))), 2) if wet.any() else None,
            "mean_error_m": round(float(np.mean(sim[wet] - o[wet])), 2) if wet.any() else None,
            "n_compared": int(wet.sum()),
            "model_bed_level_m": round(float(m["z"][m["probes"][name]]), 2),
            "model_ground_level_m": round(float(m["z_ground"][m["probes"][name]]), 2),
        }
        if "bank" in gz:
            entry["bank_level_m"] = gz["bank"]
            entry["observed_peak_over_bank_m"] = round(float(o[ko]) - gz["bank"], 2)
            entry["simulated_peak_over_bank_m"] = round(float(res.probes_eta[ks, k]) - gz["bank"], 2)
        out[name] = entry
    return out


def exposure(case: Case, grid: dict, depth_max: np.ndarray, m: dict) -> dict:
    g = case.grid
    cell_km2 = g.dx_m * g.dy_m / 1e6
    land = ~grid["perm_water"] & ~grid["fixed"]
    f03 = (depth_max >= 0.3) & land
    f10 = (depth_max >= 1.0) & land
    out = {
        "flooded_area_km2": round(float(f03.sum() * cell_km2), 2),
        "flooded_area_over_1m_km2": round(float(f10.sum() * cell_km2), 2),
        "flood_volume_on_land_million_m3": round(float(depth_max[land].sum() * g.dx_m * g.dy_m / 1e6), 2),
    }
    if "buildings" in grid:
        out["buildings_over_0p3m"] = int(grid["buildings"][f03].sum())
        out["buildings_over_1p0m"] = int(grid["buildings"][f10].sum())
    if "road_m" in grid:
        out["road_km_cut"] = round(float(grid["road_m"][f03].sum() / 1000.0), 1)
        out["major_road_km_cut"] = round(float(grid["road_major_m"][f03].sum() / 1000.0), 1)
    if "pop" in grid:
        out["people_in_water_over_0p3m"] = int(round(float(grid["pop"][f03].sum()), -2))
    return out


# ----------------------------------------------------------------------------
# drivers
# ----------------------------------------------------------------------------
def load_grid(case: Case) -> dict:
    return dict(np.load(case.work / "grid.npz"))


def default_params(case: Case) -> dict:
    return {"main_depth": {k: v["depth"] for k, v in case.main_rivers.items()}, "channel_n": CHANNEL_MANNING}


def calibrate(case: Case) -> dict:
    cal = CALIBRATION[case.id]
    grid = load_grid(case)
    t_obs, lev = observed_stage(case, cal["gauge"])
    s_obs = np.array([case.seconds(t) for t in t_obs])
    w0, w1 = (case.seconds(t) for t in cal["window"])
    sel = (s_obs >= w0) & (s_obs <= w1)
    trials = []
    for d in cal["depths"]:
        for mn in cal["manning"]:
            p = default_params(case)
            p["main_depth"][cal["depth_river"]] = d
            p["channel_n"] = mn
            res, m = simulate(case, grid, p, None, cal["run_until"], [], label=f"cal d={d} n={mn}")
            k = list(m["probes"]).index(cal["gauge"])
            sim = np.interp(s_obs[sel], res.probes_t, res.probes_eta[:, k])
            rmse = float(np.sqrt(np.mean((sim - lev[sel]) ** 2)))
            bias = float(np.mean(sim - lev[sel]))
            trials.append({"depth_m": d, "channel_n": mn, "rmse_m": round(rmse, 3), "mean_error_m": round(bias, 3), "wall_s": round(res.wall_s, 1)})
            print(f"  calibration trial depth={d} n={mn}: RMSE {rmse:.2f} m, mean error {bias:+.2f} m ({res.wall_s:.0f} s)", flush=True)
    best = min(trials, key=lambda r: r["rmse_m"])
    params = default_params(case)
    params["main_depth"][cal["depth_river"]] = best["depth_m"]
    params["channel_n"] = best["channel_n"]
    out = {
        "what_was_tuned": f"Two numbers: the assumed bankfull depth of the {cal['depth_river']} channel below the local bank level, and one Manning coefficient applied to all channel cells.",
        "tuned_against": cal["why"],
        "window_local": [t.strftime("%Y-%m-%d %H:%M") for t in cal["window"]],
        "n_observations": int(sel.sum()),
        "not_used_for_tuning": "satellite flood extent; any stage after the window (including the flood peak and its timing); all other gauges",
        "trials": trials, "chosen": best, "params": params,
    }
    (case.work / "calibration.json").write_text(json.dumps(out, indent=1))
    return out


def frame_times(case: Case) -> list[datetime]:
    t0 = case.t_start if case.id == "hatyai_2025" else datetime(2018, 8, 10, 0)
    out = []
    t = t0
    while t <= case.t_end:
        out.append(t)
        t += timedelta(hours=FRAME_HOURS)
    return out


def run_all(case: Case, only: list[str] | None = None) -> None:
    grid = load_grid(case)
    cal = json.loads((case.work / "calibration.json").read_text())
    params = cal["params"]
    (case.work / "runs").mkdir(exist_ok=True)
    frames = frame_times(case)
    sat_times = [case.utc_to_local(s["utc"]) for s in case.satellite.values()]
    _, _, prov = forcing_mod.build(case)
    results = {"case": case.id, "params": params, "forcing": prov, "frame_times": [t.strftime("%Y-%m-%d %H:%M") for t in frames], "scenarios": {}}
    if only:  # re-run a subset of scenarios and merge them into the stored results
        results = json.loads((case.work / "results.json").read_text())
        if results["params"] != params:
            raise SystemExit("calibration changed since the stored results were written; run every scenario again")
    for scen in (None, "detention", "channel", "permeable"):
        key = scen or "baseline"
        if only and key not in only:
            continue
        print(f"  running {key}", flush=True)
        res, m = simulate(case, grid, params, scen, case.t_end, frames + (sat_times if scen is None else []), label=key)
        depth_max = np.maximum(res.hmax.astype("float64") + m["z"] - m["z_ground"], 0.0)
        entry = {"mass_balance": res.mass, "steps": res.steps, "wall_s": round(res.wall_s, 1), "exposure": exposure(case, grid, depth_max, m), "design": m["notes"]}
        save = {"depth_max": depth_max.astype("float32"), "probes_t": res.probes_t, "probes_eta": res.probes_eta, "probes_h": res.probes_h}
        if scen is None:
            for t in frames:
                save[f"frame_{t:%Y%m%d%H%M}"] = ground_depth(res.snapshots[case.seconds(t)], m).astype("float32")
            # oscillation check: how far each main-river cell's water surface sits from the mean of its 3 x 3 neighbourhood
            river = grid["main_id"] > 0
            rough = []
            for t in frames:
                hh = res.snapshots[case.seconds(t)].astype("float64")
                wet = river & (hh > 1.0)
                if wet.sum() < 50:
                    continue
                eta = hh + m["z"]
                cnt = ndi.uniform_filter(wet.astype("float64"), 3)
                mean = ndi.uniform_filter(np.where(wet, eta, 0.0), 3) / np.maximum(cnt, 1e-9)
                rough.append(float(np.percentile(np.abs(eta - mean)[wet], 95)))
            entry["channel_surface_roughness_p95_m"] = {"max_over_frames": round(max(rough), 3), "median_over_frames": round(float(np.median(rough)), 3),
                                                        "note": "95th percentile, over main-river cells deeper than 1 m, of |water level - mean of the 3 x 3 neighbourhood|; values of a few centimetres mean no cell-to-cell oscillation"}
            save["z"] = m["z"].astype("float32")
            save["probe_names"] = np.array(list(m["probes"]))
            results["extent"] = extent_scores(case, grid, m, res)
            results["gauges"] = gauge_scores(case, res, m)
        np.savez_compressed(case.work / "runs" / f"{key}.npz", **save)
        results["scenarios"][key] = entry
        mb = res.mass
        print(f"    done in {res.wall_s:.0f} s, {res.steps} steps; mass-balance error {mb['error_m3']:.3g} m3 ({mb['error_pct_of_input']:.2e} % of input)", flush=True)
        print("    exposure:", entry["exposure"], flush=True)
        (case.work / "results.json").write_text(json.dumps(results, indent=1))
    print(json.dumps(results["extent"], indent=1))
    print(json.dumps(results["gauges"], indent=1))


if __name__ == "__main__":
    c = CASES[sys.argv[1]]
    mode = sys.argv[2] if len(sys.argv) > 2 else "all"
    if mode in ("calibrate", "all"):
        calibrate(c)
    if mode in ("run", "all"):
        run_all(c, sys.argv[3:] or None)
