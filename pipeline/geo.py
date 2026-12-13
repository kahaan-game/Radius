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

# ---------------------------------------------------------------- scoring
# Must match points() and hop() in site/geo.js.
HALF_RANK = 8      # a pick with 8 reference cities closer scores 50
LAST_RANK = 100    # 100 or more closer scores nothing


def points(rank):
    """Radius: points for a pick with `rank` reference cities closer to the target."""
    if rank >= LAST_RANK:
        return 0
    return int(math.floor(100.0 / (1.0 + (rank / HALF_RANK) ** 1.5) + 0.5))


def hop(rank):
    """Relay: points for one hop. Fewer than 10 closer: 10. 10 to 24: 5. 25 or more ends the run."""
    return 10 if rank < 10 else 5 if rank < 25 else 0
