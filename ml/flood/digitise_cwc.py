"""Read the Neeleeswaram discharge and stage hydrographs out of the CWC report.

Source: Central Water Commission, Hydrology (S) Directorate, "Study Report:
Kerala Floods of August 2018" (September 2018),
https://reliefweb.int/sites/reliefweb.int/files/resources/Rev-0.pdf

Fig. 3 (report page 9) plots 6-hourly discharge at the Neeleeswaram G&D site,
14-20 Aug 2018; Annex-I (report page 37) plots hourly water level. Both charts
are vector graphics in the PDF, so marker and line coordinates are read
directly from the page drawing commands and mapped to data units with the
chart frame and gridlines. No values are estimated by eye.

Checks against the report text: peak "about 8800 cumec on 16th August 2018 at
14:00 hours"; the 15 Aug 08:00 value equals the INDOFLOODS daily value 6166.43.

Usage: .venv/bin/python digitise_cwc.py
Writes work/periyar_2018/cwc_neeleeswaram_discharge.csv and ..._stage.csv
"""
from __future__ import annotations

import csv
from datetime import datetime, timedelta

import numpy as np
import pymupdf

from cases import PERIYAR

PDF = PERIYAR.raw / "cwc" / "cwc_kerala_floods_2018.pdf"


def _close(c, ref, tol=2e-3):
    return c is not None and all(abs(a - b) < tol for a, b in zip(c, ref))


def discharge(doc) -> list[tuple[datetime, float]]:
    page = next(p for p in doc if "Fig.3: Discharge data of Periyar" in p.get_text())
    dr = page.get_drawings()
    markers = [d["rect"] for d in dr if _close(d.get("fill"), (0.752941, 0.313725, 0.301961))]
    markers.sort(key=lambda r: r.x0)
    grid = [d["rect"] for d in dr if _close(d.get("fill"), (0.525429, 0.525505, 0.525414))]
    # horizontal gridlines 1000..10000 share one path; the x axis (0) is its own thin rect
    gl = next(r for r in grid if r.height > 100 and r.width > 300 and r.y1 < 600)
    axis = next(r for r in grid if r.height < 1.0 and r.width > 300)
    y0 = 0.5 * (axis.y0 + axis.y1)  # Q = 0
    line_w = axis.y1 - axis.y0
    y10k = gl.y0 + 0.5 * line_w  # Q = 10000
    scale = 10000.0 / (y0 - y10k)
    t0 = datetime(2018, 8, 14, 2, 0)
    out = []
    for k, r in enumerate(markers):
        out.append((t0 + timedelta(hours=6 * k), round((y0 - 0.5 * (r.y0 + r.y1)) * scale, 0)))
    assert len(out) == 28, len(out)
    return out


def stage(doc) -> list[tuple[datetime, float]]:
    page = next(p for p in doc if "Water level of  river Periyar at Nelleswaram" in p.get_text())
    dr = page.get_drawings()
    frames = [d["rect"] for d in dr if _close(d.get("fill"), (0.525429, 0.525505, 0.525414)) and d["rect"].y1 < 340 and d["rect"].width > 300]
    grid = next(r for r in frames if r.height > 100 and r.y1 < 300)  # gridlines 2 m .. 14 m
    axis = next(r for r in frames if r.height < 1.0)  # 0 m
    lw = axis.y1 - axis.y0
    y0 = 0.5 * (axis.y0 + axis.y1)
    y14 = grid.y0 + 0.5 * lw
    m_per_pt = 14.0 / (y0 - y14)
    x0, x1 = grid.x0, grid.x1  # 14 Aug 00:00 .. 21 Aug 00:00
    h_per_pt = 7 * 24.0 / (x1 - x0)
    pts = []
    for d in dr:
        f = d.get("fill")
        if f is None or not (0.28 < f[0] < 0.32 and 0.49 < f[1] < 0.51 and f[2] > 0.72):
            continue
        r = d["rect"]
        if r.y1 > y0 or r.y0 < y14 - 5 or r.x0 < x0 - 3 or r.x1 > x1 + 3:
            continue  # legend sample and anything outside the plot frame
        for it in d["items"]:
            for p in it[1:]:
                if hasattr(p, "x"):
                    pts.append((p.x, p.y))
    pts = np.array(pts)
    hours = (pts[:, 0] - x0) * h_per_pt
    level = (y0 - pts[:, 1]) * m_per_pt
    out = []
    for hr in range(0, 7 * 24 + 1):
        sel = np.abs(hours - hr) <= 0.5
        if sel.sum() >= 4:  # hours with no drawn line (the gauge gap on 17 Aug) are left out
            out.append((datetime(2018, 8, 14) + timedelta(hours=hr), round(float(np.median(level[sel])), 2)))
    return out


def main() -> None:
    PERIYAR.work.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open(PDF)
    q = discharge(doc)
    s = stage(doc)
    for name, rows, col in (("discharge", q, "discharge_m3s"), ("stage", s, "level_m")):
        with open(PERIYAR.work / f"cwc_neeleeswaram_{name}.csv", "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["local_time", col])
            w.writerows([(t.strftime("%Y-%m-%d %H:%M"), v) for t, v in rows])
    qmax = max(q, key=lambda r: r[1])
    smax = max(s, key=lambda r: r[1])
    vol = sum(0.5 * (a[1] + b[1]) * 6 * 3600 for a, b in zip(q, q[1:]) if datetime(2018, 8, 15) <= a[0] < datetime(2018, 8, 18)) / 1e9
    print(f"discharge: {len(q)} points, peak {qmax[1]:.0f} m3/s at {qmax[0]}, 15 Aug 08:00 = {dict(q)[datetime(2018, 8, 15, 8)]:.0f}")
    print(f"           15-17 Aug volume {vol:.2f} BCM (report: about 1.93 BCM)")
    print(f"stage: {len(s)} hourly points, peak {smax[1]:.2f} m at {smax[0]}, first {s[0]}, last {s[-1]}")


if __name__ == "__main__":
    main()
