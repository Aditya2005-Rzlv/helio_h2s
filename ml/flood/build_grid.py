"""Build the model grid for one case from the files in raw/<case_id>/.

Usage: .venv/bin/python build_grid.py <case_id>
Writes work/<case_id>/grid.npz and grid_info.json.

Grid: regular longitude/latitude, row 0 at the north edge, cell size given in
cases.py. Across these domains (under 0.4 degrees of latitude) the east-west
cell width varies by less than 0.1 %, so one dx is used for the whole grid.
"""
from __future__ import annotations

import csv
import heapq
import json
import sys

import numpy as np
import rasterio
from PIL import Image
from rasterio import features
from rasterio.warp import Resampling, reproject
from scipy import ndimage as ndi
from shapely.geometry import LineString

from cases import (CASES, CHANNEL_MANNING, LANDCOVER, OPEN_WATER_DEPTH, SECONDARY_WATERWAYS, Case)

Image.MAX_IMAGE_PIXELS = None
BUILDING_CONFIDENCE = 0.70
DSM_OPEN_WINDOW = 9  # 30 m pixels; see ground_estimate()
# A cell belongs to a wide river when at least this fraction of it is WorldCover water. A quarter
# (rather than half) keeps bank cells, so a river drawn diagonally across the grid stays connected
# through cell faces at close to its true width; fluxes only cross faces, never corners.
WIDE_RIVER_WATER_FRACTION = 0.25
ROAD_CLASSES_MAJOR = {"motorway", "trunk", "primary", "secondary", "tertiary", "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link"}


def warp(path, grid, resampling, band=1, dtype="float32", src_nodata=None, dst_nodata=np.nan):
    out = np.full((grid.ny, grid.nx), dst_nodata, dtype=dtype)
    with rasterio.open(path) as src:
        reproject(rasterio.band(src, band), out, dst_transform=grid.transform(), dst_crs="EPSG:4326",
                  resampling=resampling, src_nodata=src_nodata if src_nodata is not None else src.nodata, dst_nodata=dst_nodata)
    return out


def class_fraction(path, grid, value) -> np.ndarray:
    """Fraction of each model cell covered by one WorldCover class."""
    with rasterio.open(path) as src:
        a = (src.read(1) == value).astype("float32")
        out = np.zeros((grid.ny, grid.nx), dtype="float32")
        reproject(a, out, src_transform=src.transform, src_crs=src.crs, dst_transform=grid.transform(), dst_crs="EPSG:4326", resampling=Resampling.average)
    return out


def ground_estimate(dem_path, wc_path, grid):
    """Aggregate GLO-30 to the model grid after a simple object filter.

    GLO-30 is a surface model: roofs and tree crowns sit above the ground. On the
    30 m pixels that WorldCover maps as built-up or tree cover, the elevation is
    replaced by its grey-scale morphological opening with a DSM_OPEN_WINDOW pixel
    window (9 pixels = 270 m), which removes raised objects narrower than the
    window and leaves slopes and wider landforms unchanged. Other pixels are
    untouched. The result is block-averaged to the model grid.

    The window was chosen from {1, 5, 9, 13, 17} pixels as the one whose filtered
    elevations best match the six bank levels surveyed at the Hat Yai gauges
    (run `build_grid.py hatyai_2025 --dsm-check` for the table). It was fixed
    before any hydraulic run and is not fitted to flood extent or stage. The same
    window is used for the Periyar, where no surveyed bank levels are open.
    """
    with rasterio.open(dem_path) as src:
        z30 = src.read(1).astype("float32")
        tr, crs = src.transform, src.crs
    lc30 = np.zeros(z30.shape, dtype="uint8")
    with rasterio.open(wc_path) as w:
        reproject(rasterio.band(w, 1), lc30, dst_transform=tr, dst_crs=crs, resampling=Resampling.mode)
    obj = (lc30 == 50) | (lc30 == 10)
    opened = ndi.grey_opening(z30, size=(DSM_OPEN_WINDOW, DSM_OPEN_WINDOW))
    z_adj = np.where(obj, opened, z30)
    out = np.zeros((grid.ny, grid.nx), dtype="float32")
    reproject(z_adj, out, src_transform=tr, src_crs=crs, dst_transform=grid.transform(), dst_crs="EPSG:4326", resampling=Resampling.average)
    diff = (z30 - z_adj)[obj]
    stats = {"window_pixels": DSM_OPEN_WINDOW, "pixels_adjusted_fraction": float(obj.mean()), "mean_lowering_m_on_adjusted_pixels": float(diff.mean()), "p90_lowering_m": float(np.percentile(diff, 90))}
    return out.astype("float64"), stats


def rasterize_lines(lines, grid) -> np.ndarray:
    if not lines:
        return np.zeros((grid.ny, grid.nx), dtype=bool)
    return features.rasterize([(l, 1) for l in lines], out_shape=(grid.ny, grid.nx), transform=grid.transform(), all_touched=True, dtype="uint8").astype(bool)


def carve(bed: np.ndarray, chan: np.ndarray, outlet: np.ndarray) -> np.ndarray:
    """Make channel beds fall monotonically towards an outlet.

    The surface model shows bridges, embankments and tree crowns as dams across
    narrow channels. A priority flood over channel cells only (seeded at outlets)
    gives every channel cell a downstream neighbour; walking that tree from the
    outlets upstream, each cell's bed is capped at ... its own value, and each
    downstream cell is lowered to the lowest bed found upstream of it.
    """
    ny, nx = bed.shape
    parent = -np.ones(bed.size, dtype=np.int64)
    order = []
    seen = np.zeros(bed.size, dtype=bool)
    flat = bed.ravel()
    lab, nlab = ndi.label(chan, structure=np.ones((3, 3)))
    heap = []
    has_outlet = np.zeros(nlab + 1, dtype=bool)
    for idx in np.flatnonzero((chan & outlet).ravel()):
        heapq.heappush(heap, (flat[idx], idx))
        seen[idx] = True
        has_outlet[lab.ravel()[idx]] = True
    # components that reach no outlet drain to their own lowest cell
    labf = lab.ravel()
    if nlab:
        lowest = ndi.minimum_position(bed, lab, index=np.arange(1, nlab + 1))
        for k, pos in enumerate(lowest, start=1):
            if not has_outlet[k]:
                idx = pos[0] * nx + pos[1]
                heapq.heappush(heap, (flat[idx], idx))
                seen[idx] = True
    chanf = chan.ravel()
    while heap:
        _, idx = heapq.heappop(heap)
        order.append(idx)
        j, i = divmod(idx, nx)
        for dj in (-1, 0, 1):
            for di in (-1, 0, 1):
                jj, ii = j + dj, i + di
                if (dj or di) and 0 <= jj < ny and 0 <= ii < nx:
                    k = jj * nx + ii
                    if chanf[k] and not seen[k]:
                        seen[k] = True
                        parent[k] = idx
                        heapq.heappush(heap, (flat[k], k))
    out = flat.copy()
    for idx in reversed(order):  # upstream cells first
        p = parent[idx]
        if p >= 0 and out[p] > out[idx]:
            out[p] = out[idx]
    return out.reshape(bed.shape)


def load_waterways(case: Case):
    data = json.loads((case.raw / "osm_waterways.json").read_text())
    main = {k: [] for k in case.main_rivers}
    second = {k: [] for k in SECONDARY_WATERWAYS}
    for el in data["elements"]:
        geom = el.get("geometry") or []
        if len(geom) < 2:
            continue
        tags = el.get("tags", {})
        if tags.get("tunnel") in ("yes", "culvert") and tags.get("waterway") in ("drain", "ditch"):
            continue
        line = LineString([(p["lon"], p["lat"]) for p in geom])
        names = " | ".join(str(tags.get(k, "")) for k in ("name", "name:en", "name:th", "name:ml", "alt_name"))
        hit = None
        for key, spec in case.main_rivers.items():
            if any(x in names.lower() for x in spec.get("exclude", ())):
                continue
            if el.get("id") in spec.get("way_ids", ()) or any(m.lower() in names.lower() for m in spec["match"]):
                hit = key
                break
        if hit:
            main[hit].append(line)
        elif tags.get("waterway") in second:
            second[tags["waterway"]].append(line)
    return main, second


def road_lengths(case: Case):
    """Road length (m) per cell, all listed classes and major classes only."""
    g = case.grid
    total = np.zeros((g.ny, g.nx), dtype="float32")
    major = np.zeros((g.ny, g.nx), dtype="float32")
    p = case.raw / "osm_roads.json"
    if not p.exists():
        return None, None, 0
    data = json.loads(p.read_text())
    mx = 111320.0 * np.cos(np.radians(0.5 * (g.south + g.north)))
    n = 0
    for el in data["elements"]:
        geom = el.get("geometry") or []
        if len(geom) < 2:
            continue
        n += 1
        lon = np.array([q["lon"] for q in geom])
        lat = np.array([q["lat"] for q in geom])
        seg = np.hypot(np.diff(lon) * mx, np.diff(lat) * 110574.0)
        is_major = el.get("tags", {}).get("highway") in ROAD_CLASSES_MAJOR
        for k in range(len(seg)):
            m = max(int(np.ceil(seg[k] / (0.25 * g.dx))), 1)
            f = (np.arange(m) + 0.5) / m
            x = lon[k] + f * (lon[k + 1] - lon[k])
            y = lat[k] + f * (lat[k + 1] - lat[k])
            i = ((x - g.west) / g.dlon).astype(int)
            j = ((g.north - y) / g.dlat).astype(int)
            ok = (i >= 0) & (i < g.nx) & (j >= 0) & (j < g.ny)
            np.add.at(total, (j[ok], i[ok]), seg[k] / m)
            if is_major:
                np.add.at(major, (j[ok], i[ok]), seg[k] / m)
    return total, major, n


def buildings(case: Case):
    g = case.grid
    cnt = np.zeros((g.ny, g.nx), dtype="float32")
    p = case.raw / "open_buildings_points.csv"
    if not p.exists():
        return None, 0
    n = 0
    with open(p) as f:
        for r in csv.DictReader(f):
            if float(r["confidence"]) < BUILDING_CONFIDENCE:
                continue
            j, i = g.cell(float(r["longitude"]), float(r["latitude"]))
            cnt[j, i] += 1
            n += 1
    return cnt, n


def block_fraction(mask_hi: np.ndarray, grid, k: int) -> np.ndarray:
    return mask_hi.reshape(grid.ny, k, grid.nx, k).mean(axis=(1, 3)).astype("float32")


def satellite_masks(case: Case, out: dict, info: dict) -> None:
    from fetch_data import GFM_SUBSAMPLE as K

    g = case.grid
    for sid, sat in case.satellite.items():
        if sat["kind"] == "eos_rs":
            tif = next((case.raw / "eos_rs" / "unzipped").glob("*.tif"))
            with rasterio.open(tif) as src:
                alpha = (src.read(4, window=rasterio.windows.from_bounds(g.west - 0.01, g.south - 0.01, g.east + 0.01, g.north + 0.01, src.transform)) > 0).astype("float32")
                tr = src.window_transform(rasterio.windows.from_bounds(g.west - 0.01, g.south - 0.01, g.east + 0.01, g.north + 0.01, src.transform))
                frac = np.zeros((g.ny, g.nx), dtype="float32")
                reproject(alpha, frac, src_transform=tr, src_crs=src.crs, dst_transform=g.transform(), dst_crs="EPSG:4326", resampling=Resampling.average)
            out[f"obs_{sid}"] = frac
            out[f"obsvalid_{sid}"] = np.ones((g.ny, g.nx), dtype=bool)
            info["satellite"][sid] = {"flooded_fraction_of_domain": float((frac >= 0.5).mean())}
        else:
            t = sat["wms_time"]
            def rd(name):
                p = case.raw / "gfm" / f"{name}_{t}.png"
                if not p.exists():
                    return None
                a = np.array(Image.open(p).convert("RGBA"))
                return a[..., 3] > 0
            fl = rd("flood")
            if fl is None:
                continue
            frac = block_fraction(fl, g, K)
            valid = np.ones((g.ny, g.nx), dtype=bool)
            ex = rd("exclusion")
            if ex is not None:
                valid &= block_fraction(ex, g, K) < 0.5
                out[f"obsexcl_{sid}"] = block_fraction(ex, g, K) >= 0.5
            rw = rd("refwater")
            if rw is not None:
                out[f"obsrefwater_{sid}"] = block_fraction(rw, g, K) >= 0.5
            wt = rd("water")
            info["satellite"].setdefault(sid, {})["scene_has_water_pixels"] = bool(wt is not None and wt.any())
            out[f"obs_{sid}"] = frac
            out[f"obsvalid_{sid}"] = valid
            info["satellite"].setdefault(sid, {}).update(flooded_fraction_of_domain=float((frac >= 0.5).mean()), excluded_fraction=float((~valid).mean()))


def build(case: Case) -> None:
    g = case.grid
    info: dict = {"grid": {"west": g.west, "south": g.south, "east": g.east, "north": g.north, "nx": g.nx, "ny": g.ny,
                           "dx_m": g.dx_m, "dy_m": g.dy_m, "cells": g.nx * g.ny}, "satellite": {}}
    dem = case.raw / "dem_glo30.tif"
    wc = case.raw / "worldcover.tif"
    z_raw, dsm_stats = ground_estimate(dem, wc, g)
    info["dsm_correction"] = dsm_stats
    lc = warp(wc, g, Resampling.mode, dtype="uint8", dst_nodata=0)
    lc[lc == 0] = 80  # WorldCover has no data over open sea
    water_frac = class_fraction(wc, g, 80)
    with rasterio.open(wc) as src:
        nodata_frac = np.zeros((g.ny, g.nx), dtype="float32")
        reproject((src.read(1) == 0).astype("float32"), nodata_frac, src_transform=src.transform, src_crs=src.crs, dst_transform=g.transform(), dst_crs="EPSG:4326", resampling=Resampling.average)
    perm_water = (water_frac + nodata_frac) >= 0.5
    # ---- channels ----
    main, second = load_waterways(case)
    bank = ndi.percentile_filter(z_raw, 30, size=5)  # robust local bank level
    burn = np.zeros_like(z_raw)
    chan = np.zeros(z_raw.shape, dtype=bool)
    main_id = np.zeros(z_raw.shape, dtype="uint8")
    sec_cells = {}
    for kind, (w, d) in SECONDARY_WATERWAYS.items():
        m = rasterize_lines(second[kind], g)
        d_eff = d * (w / g.dx) ** 0.6  # same bankfull conveyance as a w-wide channel in a dx-wide cell
        burn = np.where(m, np.maximum(burn, d_eff), burn)
        chan |= m
        sec_cells[kind] = int(m.sum())
    info["main_rivers"] = {}
    for k, (name, spec) in enumerate(case.main_rivers.items(), start=1):
        line = rasterize_lines(main[name], g)
        m = line.copy()
        if spec["width"] > 1.5 * g.dx:
            # wide river: add permanent-water cells lying within half the stated width of the centreline
            r = int(np.ceil(0.5 * spec["width"] / g.dx)) + 1
            near = ndi.binary_dilation(line, structure=np.ones((3, 3)), iterations=r)
            m |= near & (water_frac >= WIDE_RIVER_WATER_FRACTION)
        main_id[m] = k
        chan |= m
        info["main_rivers"][name] = {"osm_ways": len(main[name]), "cells": int(m.sum()), "width_m": spec["width"]}
    info["secondary_waterway_cells"] = sec_cells

    # ---- prescribed-level water body (lake / sea): wide permanent water touching the stated edge ----
    wide = ndi.binary_opening(perm_water & (z_raw <= 1.5), structure=np.ones((7, 7)))
    lab, _ = ndi.label(wide, structure=np.ones((3, 3)))
    edge = case.downstream["edge"]
    edge_cells = {"north": lab[0, :], "south": lab[-1, :], "west": lab[:, 0], "east": lab[:, -1]}[edge]
    ids = np.unique(edge_cells[edge_cells > 0])
    fixed = np.isin(lab, ids) & (main_id == 0)
    info["fixed_level_cells"] = int(fixed.sum())

    # Wide rivers are not fully named in OSM. Permanent water that is connected to a wide main
    # river (and is not part of the prescribed-level sea or lake) is the same river system:
    # distributaries, unnamed reaches, tidal channels. It takes the depth of the nearest main river.
    wide_ids = [k for k, spec in enumerate(case.main_rivers.values(), start=1) if spec["width"] > 1.5 * g.dx]
    if wide_ids:
        comp, _ = ndi.label(((water_frac + nodata_frac) >= WIDE_RIVER_WATER_FRACTION) & ~fixed, structure=np.ones((3, 3)))
        touching = np.unique(comp[np.isin(main_id, wide_ids) & (comp > 0)])
        extra = np.isin(comp, touching) & (main_id == 0)
        if extra.any():
            _, (ij, ii) = ndi.distance_transform_edt(~np.isin(main_id, wide_ids), return_indices=True)
            main_id[extra] = main_id[ij[extra], ii[extra]]
            chan |= extra
        info["connected_water_cells_added_to_main_rivers"] = int(extra.sum())
        # WorldCover maps the dry-season water line; the bankfull channel of a sand-bed river also
        # takes in the bars beside it. Grow each wide river by one cell on every side (assumption).
        is_wide = np.isin(main_id, wide_ids)
        grown = ndi.binary_dilation(is_wide, structure=np.ones((3, 3))) & ~is_wide & ~fixed & (main_id == 0)
        _, (ij, ii) = ndi.distance_transform_edt(~is_wide, return_indices=True)
        main_id[grown] = main_id[ij[grown], ii[grown]]
        chan |= grown
        info["bank_cells_added_to_wide_rivers"] = int(grown.sum())

    open_water = perm_water & (main_id == 0)

    np.savez_compressed(case.work / "grid_static.npz", z_raw=z_raw.astype("float32"), lc=lc, water_frac=water_frac, bank=bank.astype("float32"),
                        burn_secondary=burn.astype("float32"), chan=chan, main_id=main_id, perm_water=perm_water, open_water=open_water, fixed=fixed)

    out = dict(z_raw=z_raw.astype("float32"), lc=lc, bank=bank.astype("float32"), burn_secondary=burn.astype("float32"), chan=chan, main_id=main_id,
               perm_water=perm_water, open_water=open_water, fixed=fixed)

    # ---- exposure ----
    bcount, nb = buildings(case)
    if bcount is not None:
        out["buildings"] = bcount
    info["buildings"] = {"source": "Google Open Buildings v3", "min_confidence": BUILDING_CONFIDENCE, "count_in_domain": nb}
    rl, rmaj, nr = road_lengths(case)
    if rl is not None:
        out["road_m"] = rl
        out["road_major_m"] = rmaj
    info["roads"] = {"osm_ways": nr, "km_in_domain": None if rl is None else float(rl.sum() / 1000), "km_major": None if rl is None else float(rmaj.sum() / 1000)}
    wp = case.raw / "worldpop.tif"
    if wp.exists():
        pop = warp(wp, g, Resampling.sum, dst_nodata=0.0)
        pop[~np.isfinite(pop) | (pop < 0)] = 0
        out["pop"] = pop
        info["population_in_domain"] = float(pop.sum())
    else:
        info["population_in_domain"] = None

    satellite_masks(case, out, info)

    # ---- gauges ----
    info["gauges"] = {}
    names = list(case.main_rivers)
    for name, gz in case.gauges.items():
        j0, i0 = g.cell(gz["lon"], gz["lat"])
        inside = g.south <= gz["lat"] <= g.north and g.west <= gz["lon"] <= g.east
        cell = None
        if inside:
            target = (main_id == names.index(gz["river"]) + 1) if gz.get("river") in names else chan
            jj, ii = np.nonzero(target)
            if jj.size:
                d2 = ((jj - j0) * g.dy_m) ** 2 + ((ii - i0) * g.dx_m) ** 2
                k = int(np.argmin(d2))
                if d2[k] ** 0.5 <= 2000.0:
                    cell = (int(jj[k]), int(ii[k]), float(d2[k] ** 0.5))
            if cell is None:
                cell = (j0, i0, 0.0)
        info["gauges"][name] = {"inside_domain": bool(inside), "cell": cell[:2] if cell else None, "snap_distance_m": cell[2] if cell else None,
                                "ground_at_cell_m": float(z_raw[cell[0], cell[1]]) if cell else None}

    np.savez_compressed(case.work / "grid.npz", **out)
    (case.work / "grid_info.json").write_text(json.dumps(info, indent=1))
    print(json.dumps(info, indent=1))
    print("z_raw range", float(z_raw.min()), float(z_raw.max()), "perm water", float(perm_water.mean()), "chan cells", int(chan.sum()))


def dsm_check(case: Case) -> dict:
    """Median filtered elevation within 210 m of each gauge against its surveyed bank level."""
    with rasterio.open(case.raw / "dem_glo30.tif") as src:
        z30 = src.read(1).astype("float32")
        tr, crs = src.transform, src.crs
    lc30 = np.zeros(z30.shape, dtype="uint8")
    with rasterio.open(case.raw / "worldcover.tif") as w:
        reproject(rasterio.band(w, 1), lc30, dst_transform=tr, dst_crs=crs, resampling=Resampling.mode)
    obj = (lc30 == 50) | (lc30 == 10)
    gz = {n: v for n, v in case.gauges.items() if "bank" in v and case.grid.south < v["lat"] < case.grid.north}
    table = {}
    for win in (1, 5, 9, 13, 17):
        za = np.where(obj, ndi.grey_opening(z30, size=(win, win)), z30) if win > 1 else z30
        diffs = {}
        for n, v in gz.items():
            r, c_ = rasterio.transform.rowcol(tr, v["lon"], v["lat"])
            diffs[n] = round(float(np.median(za[r - 7:r + 8, c_ - 7:c_ + 8])) - v["bank"], 2)
        table[win] = {"median_minus_bank_m": diffs, "mean_bias_m": round(float(np.mean(list(diffs.values()))), 2),
                      "mean_abs_bias_m": round(float(np.mean(np.abs(list(diffs.values())))), 2)}
        print(win, table[win])
    (case.work / "dsm_filter_check.json").write_text(json.dumps(table, indent=1))
    return table


if __name__ == "__main__":
    c = CASES[sys.argv[1]]
    c.work.mkdir(parents=True, exist_ok=True)
    if "--dsm-check" in sys.argv:
        dsm_check(c)
    else:
        build(c)
