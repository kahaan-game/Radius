"""Geometry helpers for the Radius data build.

Everything here works on a sphere (radius R_KM). Distances are great-circle
distances; the map uses an azimuthal equidistant projection centred on the
target, so a circle of radius r km on the map is exactly the set of places
r km from the target. The browser uses the same formulas (site/geo.js).
"""
import math

import numpy as np

R_KM = 6371.0088


def distances_km(lat0, lon0, lats, lons):
    """Great-circle distance from one point to many (arrays in degrees)."""
    p0 = math.radians(lat0)
    l0 = math.radians(lon0)
    p = np.radians(lats)
    l = np.radians(lons)
    cosc = math.sin(p0) * np.sin(p) + math.cos(p0) * np.cos(p) * np.cos(l - l0)
    return R_KM * np.arccos(np.clip(cosc, -1.0, 1.0))


def project(lat0, lon0, lats, lons):
    """Azimuthal equidistant projection in km, y pointing up (north)."""
    p0 = math.radians(lat0)
    l0 = math.radians(lon0)
    p = np.radians(np.asarray(lats, dtype=float))
    dl = np.radians(np.asarray(lons, dtype=float)) - l0
    cosc = np.clip(math.sin(p0) * np.sin(p) + math.cos(p0) * np.cos(p) * np.cos(dl), -1.0, 1.0)
    c = np.arccos(cosc)
    sinc = np.sin(c)
    k = np.where(sinc > 1e-12, c / np.where(sinc > 1e-12, sinc, 1.0), 1.0)
    x = R_KM * k * np.cos(p) * np.sin(dl)
    y = R_KM * k * (math.cos(p0) * np.sin(p) - math.sin(p0) * np.cos(p) * np.cos(dl))
    return np.stack([x, y], axis=1)


# ---------------------------------------------------------------- clipping

def _clip_halfplane(P, axis, val, keep_less):
    """One Sutherland-Hodgman pass of a closed ring (n,2) against x|y <= / >= val."""
    if len(P) == 0:
        return P
    a = P[:, axis]
    inside = a <= val if keep_less else a >= val
    Q = np.roll(P, -1, axis=0)
    qin = np.roll(inside, -1)
    qa = Q[:, axis]
    denom = qa - a
    t = np.where(np.abs(denom) > 1e-15, (val - a) / np.where(np.abs(denom) > 1e-15, denom, 1.0), 0.0)
    inter = P + t[:, None] * (Q - P)
    both = inside & qin
    cross = inside ^ qin
    v0 = np.where(both[:, None], Q, inter)
    m0 = both | cross
    m1 = (~inside) & qin
    out = np.stack([v0, Q], axis=1).reshape(-1, 2)
    mask = np.stack([m0, m1], axis=1).reshape(-1)
    return out[mask]


def clip_ring(P, h):
    """Clip a closed ring to the square [-h, h] x [-h, h]."""
    for axis, val, keep_less in ((0, h, True), (0, -h, False), (1, h, True), (1, -h, False)):
        P = _clip_halfplane(P, axis, val, keep_less)
        if len(P) < 3:
            return np.zeros((0, 2))
    return P


def clip_polyline(P, h):
    """Clip an open polyline to the square; returns a list of runs (each (m,2))."""
    if len(P) < 2:
        return []
    A = P[:-1]
    B = P[1:]
    d = B - A
    t0 = np.zeros(len(A))
    t1 = np.ones(len(A))
    ok = np.ones(len(A), dtype=bool)
    for axis in (0, 1):
        for sign in (-1.0, 1.0):
            # constraint: sign * (A + t d)[axis] <= h
            p = sign * d[:, axis]
            q = h - sign * A[:, axis]
            par = np.abs(p) < 1e-15
            ok &= ~(par & (q < 0))
            with np.errstate(divide="ignore", invalid="ignore"):
                r = np.where(par, 0.0, q / np.where(par, 1.0, p))
            enter = (~par) & (p < 0)
            leave = (~par) & (p > 0)
            t0 = np.where(enter, np.maximum(t0, r), t0)
            t1 = np.where(leave, np.minimum(t1, r), t1)
    vis = ok & (t0 < t1)
    idx = np.nonzero(vis)[0]
    runs = []
    cur = None
    last_i = -2
    for i in idx:
        s = A[i] + t0[i] * d[i]
        e = A[i] + t1[i] * d[i]
        if cur is not None and i == last_i + 1 and t0[i] <= 1e-12 and prev_full_end:
            cur.append(e)
        else:
            if cur is not None and len(cur) >= 2:
                runs.append(np.array(cur))
            cur = [s, e]
        prev_full_end = t1[i] >= 1 - 1e-12
        last_i = i
    if cur is not None and len(cur) >= 2:
        runs.append(np.array(cur))
    return runs


# ------------------------------------------------------------ simplifying

def simplify(P, tol, closed=False):
    """Ramer-Douglas-Peucker. Keeps endpoints (for rings, keeps point 0)."""
    n = len(P)
    if n <= 3 or tol <= 0:
        return P
    keep = np.zeros(n, dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        seg = P[j] - P[i]
        L = math.hypot(seg[0], seg[1])
        pts = P[i + 1:j] - P[i]
        if L < 1e-12:
            dist = np.hypot(pts[:, 0], pts[:, 1])
        else:
            dist = np.abs(pts[:, 0] * seg[1] - pts[:, 1] * seg[0]) / L
        k = int(np.argmax(dist))
        if dist[k] > tol:
            m = i + 1 + k
            keep[m] = True
            stack.append((i, m))
            stack.append((m, j))
    out = P[keep]
    if closed and len(out) < 3:
        return np.zeros((0, 2))
    return out


def path_d(parts, decimals, closed):
    """SVG path data in km with y flipped (SVG y grows downward)."""
    fmt = "%%.%df" % decimals
    chunks = []
    for P in parts:
        if len(P) < 2:
            continue
        coords = []
        last = None
        for x, y in P:
            pt = (fmt % x, fmt % (-y))
            if pt == last:
                continue
            coords.append(pt[0] + " " + pt[1])
            last = pt
        if len(coords) < 2:
            continue
        chunks.append("M" + " ".join(coords) + ("Z" if closed else ""))
    return "".join(chunks).replace("-0.", "-.").replace(" 0.", " .")
