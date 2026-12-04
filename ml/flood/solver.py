"""Two-dimensional local-inertial shallow-water solver on a regular grid.

Implements the explicit scheme of Bates, Horritt and Fewtrell (2010), "A simple
inertial formulation of the shallow water equations for efficient
two-dimensional flood inundation modelling", Journal of Hydrology 387, 33-45,
doi:10.1016/j.jhydrol.2010.03.027.

For each cell face the unit-width discharge q (m2/s) is advanced with (their eq. 11)

    q_new = (q - g * h_f * dt * dEta/dx) / (1 + g * dt * n^2 * |q| / h_f^(7/3))

where h_f = max(eta_L, eta_R) - max(z_L, z_R) is the flow depth at the face and
eta = z + h. Depths are then updated from the flux divergence (eq. 12). The time
step follows the CFL-type condition dt = alpha * dx / sqrt(g * h_max) (eq. 14).

Additions around the published scheme, all standard and all documented in the
README: (0) optionally, the q-centred weighting of de Almeida, Bates, Freer and
Souvignet (2012, Water Resources Research 48, W05528), in which the old
discharge in the numerator becomes theta*q_i + (1-theta)/2*(q_(i-1) + q_(i+1)).
theta = 1 is exactly the 2010 scheme. Here a neighbour face takes part only if
its flow depth is more than half that of the face being updated; otherwise the
face's own discharge is used in its place. Without that restriction the
weighting bleeds momentum from a one-cell channel into the thin rain-fed sheet
flow beside every bend and acts as a brake. theta is set per case in cases.py;
run_case.py reports a water-surface roughness diagnostic so that cell-to-cell
oscillation, the known weakness of the 2010 scheme in deep low-friction water,
is visible if it occurs; (1) a
Froude-number cap on face discharge and (2) a per-cell outflow limiter so a cell
can never be drained below zero, both needed for thin rain-on-grid sheet flow on
steep ground; (3) source terms: rain, infiltration
with finite soil storage, point inflows, prescribed-level cells, and
normal-depth outflow on open edges. Every volume added or removed is accumulated
so that the mass balance can be closed to round-off.

Written for this project; no code from other flood models is used.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import numba
from numba import njit, prange

G = 9.81
# The kernels are memory-bound; more than eight threads does not help on the machines tested.
numba.set_num_threads(min(8, numba.config.NUMBA_NUM_THREADS))


@njit(parallel=True, cache=True, fastmath=False)
def _step(h, z, n, qx_old, qy_old, qx, qy, lim, dx, dy, dt, depth_tol, froude_max, theta):
    """Advance face discharges from (qx_old, qy_old) into (qx, qy), then limit outflow."""
    ny, nx = h.shape
    w = 0.5 * (1.0 - theta)
    # --- momentum: x faces (between column i-1 and i) ---
    for j in prange(ny):
        for i in range(1, nx):
            zl = z[j, i - 1]
            zr = z[j, i]
            el = zl + h[j, i - 1]
            er = zr + h[j, i]
            hf = max(el, er) - max(zl, zr)
            if hf > depth_tol:
                nf = 0.5 * (n[j, i - 1] + n[j, i])
                q0 = qx_old[j, i]
                qc = q0
                if w > 0.0:
                    # average only with in-line neighbour faces of comparable flow depth, so a deep
                    # channel is never averaged with the thin sheet flow on the bank beside a bend
                    ql = q0
                    qr = q0
                    if i >= 2:
                        za = z[j, i - 2]
                        ha = max(za + h[j, i - 2], el) - max(za, zl)
                        if ha > 0.5 * hf:
                            ql = qx_old[j, i - 1]
                    if i <= nx - 2:
                        zb = z[j, i + 1]
                        hb = max(er, zb + h[j, i + 1]) - max(zr, zb)
                        if hb > 0.5 * hf:
                            qr = qx_old[j, i + 1]
                    qc = theta * q0 + w * (ql + qr)
                q = (qc - G * hf * dt * (er - el) / dx) / (1.0 + G * dt * nf * nf * abs(q0) / (hf * hf * np.cbrt(hf)))
                qmax = froude_max * hf * np.sqrt(G * hf)
                if q > qmax:
                    q = qmax
                elif q < -qmax:
                    q = -qmax
                qx[j, i] = q
            else:
                qx[j, i] = 0.0
    # --- momentum: y faces (between row j-1 and j) ---
    for j in prange(1, ny):
        for i in range(nx):
            zl = z[j - 1, i]
            zr = z[j, i]
            el = zl + h[j - 1, i]
            er = zr + h[j, i]
            hf = max(el, er) - max(zl, zr)
            if hf > depth_tol:
                nf = 0.5 * (n[j - 1, i] + n[j, i])
                q0 = qy_old[j, i]
                qc = q0
                if w > 0.0:
                    ql = q0
                    qr = q0
                    if j >= 2:
                        za = z[j - 2, i]
                        ha = max(za + h[j - 2, i], el) - max(za, zl)
                        if ha > 0.5 * hf:
                            ql = qy_old[j - 1, i]
                    if j <= ny - 2:
                        zb = z[j + 1, i]
                        hb = max(er, zb + h[j + 1, i]) - max(zr, zb)
                        if hb > 0.5 * hf:
                            qr = qy_old[j + 1, i]
                    qc = theta * q0 + w * (ql + qr)
                q = (qc - G * hf * dt * (er - el) / dy) / (1.0 + G * dt * nf * nf * abs(q0) / (hf * hf * np.cbrt(hf)))
                qmax = froude_max * hf * np.sqrt(G * hf)
                if q > qmax:
                    q = qmax
                elif q < -qmax:
                    q = -qmax
                qy[j, i] = q
            else:
                qy[j, i] = 0.0
    # --- outflow limiter: fraction of the requested outflow each cell can supply ---
    area = dx * dy
    for j in prange(ny):
        for i in range(nx):
            out = 0.0
            q = qx[j, i]
            if q < 0.0:
                out -= q * dy
            q = qx[j, i + 1]
            if q > 0.0:
                out += q * dy
            q = qy[j, i]
            if q < 0.0:
                out -= q * dx
            q = qy[j + 1, i]
            if q > 0.0:
                out += q * dx
            vol = h[j, i] * area
            if out * dt > vol and out > 0.0:
                lim[j, i] = vol / (out * dt)
            else:
                lim[j, i] = 1.0
    for j in prange(ny):
        for i in range(1, nx):
            q = qx[j, i]
            if q > 0.0:
                qx[j, i] = q * lim[j, i - 1]
            elif q < 0.0:
                qx[j, i] = q * lim[j, i]
    for j in prange(1, ny):
        for i in range(nx):
            q = qy[j, i]
            if q > 0.0:
                qy[j, i] = q * lim[j - 1, i]
            elif q < 0.0:
                qy[j, i] = q * lim[j, i]


@njit(parallel=True, cache=True)
def _continuity(h, qx, qy, dx, dy, dt, rain, rain_w, f_cap, f_sat, f_store, f_cum, hmax_out):
    """Update depth; returns (rain volume, infiltrated volume, clipped volume, max depth)."""
    ny, nx = h.shape
    area = dx * dy
    acc = np.zeros((ny, 4))  # per-row sums: rain, infiltration, clipped, max depth
    for j in prange(ny):
        row_rain = 0.0
        row_inf = 0.0
        row_clip = 0.0
        row_hm = 0.0
        for i in range(nx):
            r = rain * rain_w[j, i] * dt
            hn = h[j, i] + dt * ((qx[j, i] - qx[j, i + 1]) / dx + (qy[j, i] - qy[j + 1, i]) / dy) + r
            row_rain += r
            if hn < 0.0:
                row_clip -= hn
                hn = 0.0
            if hn > 0.0:
                cap = f_cap[j, i] if f_cum[j, i] < f_store[j, i] else f_sat[j, i]
                f = cap * dt
                if f > hn:
                    f = hn
                hn -= f
                f_cum[j, i] += f
                row_inf += f
            h[j, i] = hn
            if hn > hmax_out[j, i]:
                hmax_out[j, i] = hn
            if hn > row_hm:
                row_hm = hn
        acc[j, 0] = row_rain
        acc[j, 1] = row_inf
        acc[j, 2] = row_clip
        acc[j, 3] = row_hm
    return acc[:, 0].sum() * area, acc[:, 1].sum() * area, acc[:, 2].sum() * area, acc[:, 3].max()


@njit(cache=True)
def _edge_outflow(h, n, open_edge_j, open_edge_i, slope, dx, dy, dt):
    """Normal-depth (Manning) outflow through open boundary cells; returns volume removed."""
    vol = 0.0
    for k in range(open_edge_j.size):
        j = open_edge_j[k]
        i = open_edge_i[k]
        d = h[j, i]
        if d > 1e-3:
            q = d ** (5.0 / 3.0) * np.sqrt(slope) / n[j, i]  # m2/s across one cell edge
            dh = q * dt / dx
            if dh > d:
                dh = d
            h[j, i] = d - dh
            vol += dh
    return vol * dx * dy


@njit(cache=True)
def _set_level(h, z, fj, fi, level):
    """Impose a water-surface level on the prescribed cells; returns volume removed (m of depth summed)."""
    removed = 0.0
    for k in range(fj.size):
        j = fj[k]
        i = fi[k]
        new = level - z[j, i]
        if new < 0.0:
            new = 0.0
        removed += h[j, i] - new
        h[j, i] = new
    return removed


@dataclass
class Forcing:
    """Time-varying boundary data, all tabulated on `t` (seconds from run start)."""

    t: np.ndarray
    rain: np.ndarray  # domain reference rain rate, m/s (multiplied by rain_w per cell)
    inflow: np.ndarray  # shape (n_inflows, len(t)), m3/s
    level: np.ndarray  # prescribed water-surface level of the downstream water body, m


@dataclass
class Result:
    snapshots: dict
    hmax: np.ndarray
    probes_t: np.ndarray
    probes_eta: np.ndarray
    probes_h: np.ndarray
    mass: dict
    steps: int
    wall_s: float
    f_cum: np.ndarray


def run(z, n, f_cap, f_sat, f_store, rain_w, forcing: Forcing, inflow_cells, fixed_mask, open_edge, dx, dy,
        t_end, snapshot_times, probe_cells, *, h0=None, alpha=0.7, theta=0.9, dt_max=20.0, depth_tol=1e-3,
        froude_max=1.0, edge_slope=0.002, probe_dt=600.0, progress=None) -> Result:
    """Run the model. Units: metres, seconds. Arrays are (ny, nx), row 0 = north.

    inflow_cells: list of (rows, cols) index arrays, one entry per inflow series.
    fixed_mask:   cells whose water surface is prescribed (lake / sea).
    open_edge:    boolean mask of boundary cells that drain at normal depth.
    """
    import time

    ny, nx = z.shape
    z = np.ascontiguousarray(z, dtype=np.float64)
    n = np.ascontiguousarray(n, dtype=np.float64)
    h = np.zeros((ny, nx)) if h0 is None else np.ascontiguousarray(h0, dtype=np.float64).copy()
    qx = np.zeros((ny, nx + 1))
    qy = np.zeros((ny + 1, nx))
    qx_new = np.zeros((ny, nx + 1))
    qy_new = np.zeros((ny + 1, nx))
    lim = np.ones((ny, nx))
    hmax = h.copy()
    f_cum = np.zeros((ny, nx))
    f_cap = np.ascontiguousarray(f_cap, dtype=np.float64)
    f_sat = np.ascontiguousarray(f_sat, dtype=np.float64)
    f_store = np.ascontiguousarray(f_store, dtype=np.float64)
    rain_w = np.ascontiguousarray(rain_w, dtype=np.float64)
    area = dx * dy
    fj, fi = np.nonzero(fixed_mask)
    fj = fj.astype(np.int64)
    fi = fi.astype(np.int64)
    oj, oi = np.nonzero(open_edge & ~fixed_mask)
    oj = oj.astype(np.int64)
    oi = oi.astype(np.int64)

    level0 = float(np.interp(0.0, forcing.t, forcing.level))
    _set_level(h, z, fj, fi, level0)
    v0 = h.sum() * area
    mass = dict(rain=0.0, infiltration=0.0, inflow=0.0, boundary_level_net_out=0.0, edge_out=0.0, clipped=0.0)

    snaps = {}
    snap_list = sorted(set(float(s) for s in snapshot_times))
    si = 0
    pj = np.array([c[0] for c in probe_cells], dtype=np.int64)
    pi = np.array([c[1] for c in probe_cells], dtype=np.int64)
    pt, peta, ph = [], [], []
    next_probe = 0.0

    t = 0.0
    steps = 0
    h_max_now = max(float(h.max()), 0.01)
    wall0 = time.time()
    next_report = 0.0
    while t < t_end - 1e-9:
        while si < len(snap_list) and snap_list[si] <= t + 1e-9:
            snaps[snap_list[si]] = h.astype(np.float32)
            si += 1
        if t >= next_probe - 1e-9:
            pt.append(t)
            ph.append(h[pj, pi].copy())
            peta.append(h[pj, pi] + z[pj, pi])
            next_probe += probe_dt
        dt = min(alpha * min(dx, dy) / np.sqrt(G * max(h_max_now, 0.01)), dt_max, t_end - t)
        if si < len(snap_list):
            dt = min(dt, max(snap_list[si] - t, 1e-6))
        tm = t + 0.5 * dt
        _step(h, z, n, qx, qy, qx_new, qy_new, lim, dx, dy, dt, depth_tol, froude_max, theta)
        qx, qx_new = qx_new, qx
        qy, qy_new = qy_new, qy
        rain = float(np.interp(tm, forcing.t, forcing.rain))
        v_rain, v_inf, v_clip, h_max_now = _continuity(h, qx, qy, dx, dy, dt, rain, rain_w, f_cap, f_sat, f_store, f_cum, hmax)
        mass["rain"] += v_rain
        mass["infiltration"] += v_inf
        mass["clipped"] += v_clip
        for k, (rj, ri) in enumerate(inflow_cells):
            q = float(np.interp(tm, forcing.t, forcing.inflow[k]))
            if q > 0.0:
                h[rj, ri] += q * dt / (area * rj.size)
                mass["inflow"] += q * dt
        if oj.size:
            mass["edge_out"] += _edge_outflow(h, n, oj, oi, edge_slope, dx, dy, dt)
        level = float(np.interp(t + dt, forcing.t, forcing.level))
        mass["boundary_level_net_out"] += _set_level(h, z, fj, fi, level) * area
        t += dt
        steps += 1
        if progress and time.time() >= next_report:
            progress(t, t_end, steps, dt, h_max_now)
            next_report = time.time() + 20.0
    while si < len(snap_list):
        snaps[snap_list[si]] = h.astype(np.float32)
        si += 1
    pt.append(t)
    ph.append(h[pj, pi].copy())
    peta.append(h[pj, pi] + z[pj, pi])
    np.maximum(hmax, h, out=hmax)

    v1 = h.sum() * area
    added = mass["rain"] + mass["inflow"] + mass["clipped"]
    removed = mass["infiltration"] + mass["boundary_level_net_out"] + mass["edge_out"]
    err = (v1 - v0) - (added - removed)
    mass.update(
        initial_storage=v0, final_storage=v1, error_m3=err,
        error_pct_of_input=100.0 * err / max(mass["rain"] + mass["inflow"], 1.0),
    )
    return Result(snaps, hmax.astype(np.float32), np.array(pt), np.array(peta), np.array(ph),
                  {k: float(v) for k, v in mass.items()}, steps, time.time() - wall0, f_cum.astype(np.float32))
