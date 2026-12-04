"""Build boundary forcing (inflow hydrographs, rain, downstream level) per case.

Everything returned carries a provenance record so that meta.json can label
each series measured / modelled / assumed.
"""
from __future__ import annotations

import csv
import json
from datetime import datetime, timedelta

import numpy as np

from cases import Case, Grid


# ----------------------------------------------------------------------------
# helpers
# ----------------------------------------------------------------------------
def _secs(case: Case, times) -> np.ndarray:
    return np.array([(t - case.t_start).total_seconds() for t in times])


def load_thaiwater_level(case: Case, station_id: int):
    """Returns (times, level m MSL, discharge m3/s) with NaN for missing values."""
    d = json.loads((case.raw / "thaiwater" / f"wl_{station_id}.json").read_text())["data"]
    t, v, q = [], [], []
    for r in d["graph_data"] or []:
        t.append(datetime.strptime(r["datetime"], "%Y-%m-%d %H:%M"))
        v.append(np.nan if r["value"] is None else float(r["value"]))
        q.append(np.nan if r.get("discharge") is None else float(r["discharge"]))
    return t, np.array(v), np.array(q), {k: d.get(k) for k in ("min_bank", "qmax")}


def idw(lons, lats, vals, grid: Grid, power: float = 2.0) -> np.ndarray:
    gx = grid.west + (np.arange(grid.nx) + 0.5) * grid.dlon
    gy = grid.north - (np.arange(grid.ny) + 0.5) * grid.dlat
    X, Y = np.meshgrid(gx, gy)
    num = np.zeros_like(X)
    den = np.zeros_like(X)
    for lo, la, v in zip(lons, lats, vals):
        d2 = ((X - lo) * np.cos(np.radians(la))) ** 2 + (Y - la) ** 2 + 1e-8
        w = d2 ** (-power / 2)
        num += w * v
        den += w
    return num / den


def daily_to_rate(case: Case, daily_mm: dict[datetime, float]):
    """Piecewise-constant rain rate (m/s): each daily total spread evenly over its day."""
    t, r = [], []
    day = case.t_start.replace(hour=0, minute=0)
    while day < case.t_end + timedelta(days=1):
        mm = daily_mm.get(day, 0.0)
        s0 = (day - case.t_start).total_seconds()
        t += [s0, s0 + 86400 - 1e-3]
        r += [mm / 1000.0 / 86400.0] * 2
        day += timedelta(days=1)
    return np.array(t), np.array(r)


# ----------------------------------------------------------------------------
# Hat Yai
# ----------------------------------------------------------------------------
def hatyai_forcing(case: Case):
    prov = {}
    # --- inflow: RID X.90 hourly discharge, gaps filled from its own stage record ---
    gz = case.gauges["X.90"]
    t, lev, q, attrs = load_thaiwater_level(case, gz["thaiwater_id"])
    ok = np.isfinite(lev) & np.isfinite(q) & (q > 0)
    # rating fit Q = a * (H - H0)^b on this station's own (level, discharge) pairs
    best = None
    for h0 in np.arange(np.nanmin(lev[ok]) - 6.0, np.nanmin(lev[ok]) - 0.05, 0.05):
        x = np.log(lev[ok] - h0)
        b, a = np.polyfit(x, np.log(q[ok]), 1)
        res = np.sqrt(np.mean((np.exp(a + b * x) - q[ok]) ** 2))
        if best is None or res < best[0]:
            best = (res, h0, np.exp(a), b)
    rmse, h0, a, b = best
    need = ~np.isfinite(q) & np.isfinite(lev)
    q_fill = q.copy()
    q_fill[need] = a * np.maximum(lev[need] - h0, 0.01) ** b
    n_rating = int(need.sum())
    s = _secs(case, t)
    good = np.isfinite(q_fill)
    n_interp = int((~good).sum())
    q_full = np.interp(s, s[good], q_fill[good])
    prov["inflow"] = {
        "U-Tapao at X.90": {
            "label": "measured (RID rating) with gaps filled",
            "detail": f"RID X.90 hourly discharge from ThaiWater. {int(ok.sum())} of {len(q)} hours reported; {n_rating} hours "
                      f"with a stage but no discharge filled with a power-law rating fitted to this station's own pairs "
                      f"(Q = {a:.2f} (H - {h0:.2f})^{b:.2f}, RMSE {rmse:.0f} m3/s); {n_interp} hours with neither were linearly interpolated. "
                      f"The station's rated maximum is {attrs['qmax']:.0f} m3/s, so every value above that, reported or filled, is an "
                      f"extrapolation of the rating beyond gauged flows.",
            "peak_m3s": float(np.nanmax(q_full)), "hours_reported": int(ok.sum()), "hours_rating_filled": n_rating, "hours_interpolated": n_interp,
        }
    }
    inflow_t, inflow_q = s, q_full

    # --- rain: station daily totals ---
    idx = json.loads((case.raw / "thaiwater" / "rain_station_index.json").read_text())
    days = [case.t_start + timedelta(days=k) for k in range((case.t_end - case.t_start).days + 1)]
    core = [datetime(2025, 11, d) for d in range(19, 25)]
    recs = []
    for st in idx:
        p = case.raw / "thaiwater" / f"rain_{st['id']}.json"
        if not p.exists():
            continue
        data = json.loads(p.read_text()).get("data") or []
        vals = {datetime.strptime(r["rainfall_datetime"][:10], "%Y-%m-%d"): r["rainfall_value"] for r in data}
        recs.append({**st, "vals": vals, "core": [vals.get(d) for d in core]})
    complete = [r for r in recs if all(v is not None for v in r["core"])]
    med = float(np.median([sum(r["core"]) for r in complete]))
    # quality rule fixed before any model run: a station is used if it reported on all six
    # days 19-24 Nov and its six-day total is at least a quarter of the median of such stations
    used = [r for r in complete if sum(r["core"]) >= 0.25 * med]
    dropped = [r["code"] for r in complete if r not in used]
    daily = {}
    for d in days:
        v = [r["vals"].get(d) for r in used if r["vals"].get(d) is not None]
        daily[d] = float(np.mean(v)) if v else 0.0
    totals = [sum(r["core"]) for r in used]
    field = idw([r["lon"] for r in used], [r["lat"] for r in used], totals, case.grid)
    rain_w = field / field.mean()
    rt, rr = daily_to_rate(case, daily)
    prov["rain"] = {
        "label": "measured (station daily totals), distribution in space and within the day assumed",
        "detail": f"ThaiWater daily rain at {len(used)} stations ({', '.join(str(r['code']) for r in used)}) that reported every day 19-24 Nov 2025; "
                  f"dropped as dead or blocked (six-day total under a quarter of the median): {dropped or 'none'}. Each day uses the mean of the stations reporting that day, "
                  f"spread evenly over 24 h. The spatial pattern is an inverse-distance interpolation of the 19-24 Nov station totals, held fixed in time.",
        "daily_mm": {d.strftime("%Y-%m-%d"): round(v, 1) for d, v in daily.items()},
        "event_total_mm": round(sum(daily.values()), 1),
        "stations": [{"code": r["code"], "lat": r["lat"], "lon": r["lon"], "total_19_24_mm": round(sum(r["core"]), 1)} for r in used],
    }

    # --- downstream: Songkhla Lake level ---
    # SLA005 (in the lake) has no readings before 24 Nov. ONE037, on the U-Tapao 3 km from the lake,
    # reports throughout and tracks SLA005 closely where both exist, so it fills the early period
    # after removing the mean difference over the overlap.
    lt, llev, _, _ = load_thaiwater_level(case, case.gauges["SLA005"]["thaiwater_id"])
    ot, olev, _, _ = load_thaiwater_level(case, case.gauges["ONE037"]["thaiwater_id"])
    ls, os_ = _secs(case, lt), _secs(case, ot)
    okl, oko = np.isfinite(llev), np.isfinite(olev)
    one_at_lake_times = np.interp(ls[okl], os_[oko], olev[oko])
    offset = float(np.mean(llev[okl] - one_at_lake_times))
    first = ls[okl][0]
    early = oko & (os_ < first)
    bt = np.concatenate([os_[early], ls[okl]])
    bl = np.concatenate([olev[early] + offset, llev[okl]])
    ls, lake = bt, bl
    prov["downstream"] = {
        "label": "measured from 24 Nov; inferred from a nearby gauge before that",
        "detail": f"Songkhla Lake level at HII SLA005 from its first reading on {lt[int(np.argmax(okl))]:%d %b %H:%M} ({int(okl.sum())} of {len(llev)} ten-minute readings in the "
                  f"window; gaps interpolated). Before that the level is taken from HII ONE037 (U-Tapao bridge, 3 km from the lake) plus {offset:+.2f} m, the mean SLA005 minus ONE037 "
                  f"difference where both report. Range used: {bl.min():.2f} to {bl.max():.2f} m MSL. ONE037 therefore is not an independent check before 24 Nov.",
    }
    return _assemble(case, [(inflow_t, inflow_q)], (rt, rr), (ls, lake)), rain_w, prov


# ----------------------------------------------------------------------------
# Periyar
# ----------------------------------------------------------------------------
IMD_LAT0, IMD_LON0, IMD_D, IMD_NLAT, IMD_NLON = 6.5, 66.5, 0.25, 129, 135


def read_imd_days(path, days: list[datetime]) -> np.ndarray:
    """IMD 0.25 degree daily gridded rainfall, yearly binary: float32 [day, lat, lon]."""
    n = IMD_NLAT * IMD_NLON
    raw = np.fromfile(path, dtype="<f4")
    assert raw.size % n == 0, "unexpected IMD file size"
    arr = raw.reshape(-1, IMD_NLAT, IMD_NLON)
    out = np.stack([arr[d.timetuple().tm_yday - 1] for d in days])
    out[out < -900] = np.nan
    return out


def periyar_forcing(case: Case):
    prov = {}
    q_rows = list(csv.DictReader(open(case.work / "cwc_neeleeswaram_discharge.csv")))
    ct = [datetime.strptime(r["local_time"], "%Y-%m-%d %H:%M") for r in q_rows]
    cq = [float(r["discharge_m3s"]) for r in q_rows]
    ev = {r["EventID"]: r for r in csv.DictReader(open(case.raw / "indofloods" / "floodevents_indofloods.csv"))}
    e11, e12 = ev["INDOFLOODS-gauge-420-11"], ev["INDOFLOODS-gauge-420-12"]
    q9 = float(e11["Peak Discharge Q (cumec)"])  # 9 Aug 2018
    q10 = float(e11["Flood Volume (cumec)"]) - q9  # the 2-day event volume minus the peak day
    assert abs(float(e12["Peak Discharge Q (cumec)"]) - dict(zip(ct, cq))[datetime(2018, 8, 15, 8)]) < 20, "INDOFLOODS and CWC series disagree"
    base = 1500.0
    pts = [
        (datetime(2018, 8, 8, 0), base),  # assumed: no observation located for 8 Aug
        (datetime(2018, 8, 9, 8), q9),  # INDOFLOODS daily value (08:00 observation, see README)
        (datetime(2018, 8, 10, 8), q10),
    ] + list(zip(ct, cq))
    # recession after the last CWC point: continue the last 24 h exponential decay
    k = np.log(cq[-5] / cq[-1]) / (24 * 3600.0)
    tt = ct[-1]
    while tt < case.t_end:
        tt += timedelta(hours=6)
        pts.append((tt, cq[-1] * np.exp(-k * (tt - ct[-1]).total_seconds())))
    pt = _secs(case, [p[0] for p in pts])
    pq = np.array([p[1] for p in pts])
    prov["inflow"] = {
        "Periyar at Neeleeswaram": {
            "label": "measured 14-20 Aug; measured daily anchors 9-10 Aug; assumed elsewhere",
            "detail": "14 Aug 02:00 to 20 Aug 20:00: CWC 6-hourly discharge at the Neeleeswaram G&D site, read from the vector chart (Fig. 3) of the CWC study "
                      f"report (peak {max(cq):.0f} m3/s, 16 Aug 14:00). 9 and 10 Aug: INDOFLOODS daily values ({q9:.0f} and {q10:.0f} m3/s; the second is the event volume "
                      f"minus the peak day), placed at 08:00. 8 Aug 00:00 ({base:.0f} m3/s), the straight line from 10 Aug to 14 Aug, and the exponential recession after "
                      "20 Aug 20:00 are assumptions: no observation was located for those hours.",
            "peak_m3s": float(max(cq)),
        }
    }
    # Chalakudy: only the INDOFLOODS event peak is open; shape borrowed from the Periyar
    a12 = ev.get("INDOFLOODS-gauge-430-") or None
    ar = [r for k_, r in ev.items() if k_.startswith("INDOFLOODS-gauge-430-") and r["Peak FL Date"].startswith("2018-08-1")]
    ar = max(ar, key=lambda r: float(r["Peak Flood Level (m)"]))
    q_ar = float(ar["Peak Discharge Q (cumec)"])
    ratio = q_ar / float(e12["Peak Discharge Q (cumec)"])
    prov["inflow"]["Chalakudy at Arangali"] = {
        "label": "assumed shape scaled to a measured value",
        "detail": f"Only the INDOFLOODS event summary is open for Arangali (peak level {ar['Peak Flood Level (m)']} m on {ar['Peak FL Date']}, daily discharge {q_ar:.0f} m3/s on "
                  f"{ar['Peak Discharge Date']}). The Chalakudy inflow is the Periyar hydrograph multiplied by {ratio:.3f}, the ratio of the two INDOFLOODS daily discharges. "
                  "Timing and shape are therefore assumed.",
        "peak_m3s": float(max(cq) * ratio),
    }

    # --- rain: IMD 0.25 degree daily grid ---
    days = [case.t_start + timedelta(days=k) for k in range((case.t_end - case.t_start).days + 1)]
    imd = read_imd_days(case.raw / "imd" / "rain_2018_025deg.grd", days)
    g = case.grid
    lat_c = IMD_LAT0 + IMD_D * np.arange(IMD_NLAT)
    lon_c = IMD_LON0 + IMD_D * np.arange(IMD_NLON)
    jj = np.where((lat_c >= g.south - 0.25) & (lat_c <= g.north + 0.25))[0]
    ii = np.where((lon_c >= g.west - 0.25) & (lon_c <= g.east + 0.25))[0]
    pts_lon, pts_lat, series = [], [], []
    for j in jj:
        for i in ii:
            s_ = imd[:, j, i]
            if np.all(np.isfinite(s_)):  # sea cells are missing in the IMD grid
                pts_lon.append(lon_c[i]); pts_lat.append(lat_c[j]); series.append(s_)
    series = np.array(series)
    w_field = idw(pts_lon, pts_lat, series.sum(axis=1), g)
    # daily domain mean = interpolated field mean for that day (weights from the event total pattern)
    daily = {}
    for k, d in enumerate(days):
        daily[d] = float(idw(pts_lon, pts_lat, series[:, k], g).mean())
    rain_w = w_field / w_field.mean()
    rt, rr = daily_to_rate(case, daily)
    om = json.loads((case.raw / "openmeteo_archive.json").read_text())["daily"]
    om_total = sum(v for t_, v in zip(om["time"], om["precipitation_sum"]) if "2018-08-08" <= t_ <= "2018-08-21")
    prov["rain"] = {
        "label": "measured (gridded gauge analysis), distribution within the day assumed",
        "detail": f"IMD 0.25 degree daily gridded rainfall for 2018 ({len(series)} land cells in or beside the domain), downloaded without an account from the IMD Pune "
                  "grid-data page; IMD's terms of use for this file were not found and are unverified. IMD daily totals end at 08:30 IST; they are applied to the calendar day. "
                  "Each day is spread evenly over 24 h; the spatial pattern is the event-total field, inverse-distance interpolated.",
        "daily_mm": {d.strftime("%Y-%m-%d"): round(v, 1) for d, v in daily.items()},
        "event_total_mm": round(sum(daily.values()), 1),
        "comparison_open_meteo_archive_mm_8_to_21_aug_at_aluva": round(om_total, 1),
    }
    lvl = case.downstream["level"]
    prov["downstream"] = {
        "label": "assumed",
        "detail": f"Constant sea and backwater level of {lvl} m above the DEM datum (EGM2008), roughly mean high water at Kochi. Tide and surge are not modelled.",
    }
    end = case.seconds(case.t_end)
    fr = _assemble(case, [(pt, pq), (pt, pq * ratio)], (rt, rr), (np.array([0.0, end]), np.array([lvl, lvl])))
    return fr, rain_w, prov


def _assemble(case: Case, inflows, rain, level):
    from solver import Forcing

    end = case.seconds(case.t_end)
    knots = [np.array([0.0, end]), rain[0], level[0]] + [i[0] for i in inflows]
    t = np.unique(np.clip(np.concatenate(knots), 0.0, end))
    return Forcing(
        t=t,
        rain=np.interp(t, rain[0], rain[1]),
        inflow=np.stack([np.interp(t, it, iq) for it, iq in inflows]),
        level=np.interp(t, level[0], level[1]),
    )


def build(case: Case):
    return hatyai_forcing(case) if case.id == "hatyai_2025" else periyar_forcing(case)
