#!/usr/bin/env python3
"""Build everything the Radius site reads, from GeoNames.

    python3 pipeline/build.py --geonames CACHE/geonames

Inputs (download them with pipeline/fetch.sh):
  GeoNames  cities1000.zip, alternateNamesV2.zip (optional), admin1CodesASCII.txt,
            countryInfo.txt                      CC BY 4.0, https://www.geonames.org
  data/config.json, data/targets-include.txt, data/targets-exclude.txt
  data/schedule-<mode>.json (kept and extended; days already played never change)

Outputs (in site/data/):
  meta.json                 build info, epoch, mode settings
  schedule-<mode>.json      target id for each day, from the epoch
  t/<id>.json               one pack per target: the place and the 100 nearest
                            reference cities (100,000+ people), with distances
  refs.json                 every reference city's position, for Relay hops
  names/manifest.json       autocomplete shard list
  names/<key>.json          autocomplete shards
  regions.json              admin-1 and country names (English, Hindi)
"""
import argparse
import datetime as dt
import io
import json
import math
import os
import random
import re
import sys
import unicodedata
import zipfile
from collections import defaultdict

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import geo  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Populated-place codes that are not places a player should name:
# PPLX = section of a city (Karol Bagh, Andheri), PPLH/PPLQ/PPLW/PPLCH = historical,
# abandoned or destroyed.
EXCLUDED_CODES = {"PPLX", "PPLH", "PPLQ", "PPLW", "PPLCH"}

NEAR_INDIA_KM = 200    # India modes also take foreign places this close to India
NEAREST = 100          # reference cities kept per target; rank 100+ scores nothing
REF_POP = 100000       # a reference city has at least this many people
SCHEDULE_DAYS = 730


# ------------------------------------------------------------ normalising
# Must match normName() in site/app.js.
_SPECIAL = str.maketrans({"ß": "ss", "ø": "o", "Ø": "o", "æ": "ae", "Æ": "ae", "œ": "oe",
                          "Œ": "oe", "đ": "d", "Đ": "d", "ł": "l", "Ł": "l", "ı": "i",
                          "þ": "th", "ð": "d", "ħ": "h"})
_STRIP = re.compile("[̀-़ͯ]")
_KEEP = re.compile("[^a-z0-9ऀ-ॿ]")


def norm_name(s):
    s = unicodedata.normalize("NFKD", s.translate(_SPECIAL))
    s = _STRIP.sub("", s).lower()
    return _KEEP.sub("", s)


_LATIN_OR_DEVA = re.compile(r"^[A-Za-zÀ-ɏḀ-ỿऀ-ॿ'’ .,()\-]+$")


def usable_alt(a):
    if not (2 <= len(a) <= 40):
        return False
    if any(ch.isdigit() for ch in a):
        return False
    if a.isupper() and len(a) <= 4:  # airport and other codes
        return False
    return bool(_LATIN_OR_DEVA.match(a))


def is_devanagari(s):
    return any("ऀ" <= ch <= "ॿ" for ch in s)


# ------------------------------------------------------------ reading

def open_maybe_zip(path, member):
    if path.endswith(".zip"):
        z = zipfile.ZipFile(path)
        return io.TextIOWrapper(z.open(member), encoding="utf-8")
    return open(path, encoding="utf-8")


def find(dirpath, *names):
    for n in names:
        p = os.path.join(dirpath, n)
        if os.path.exists(p):
            return p
    return None


def read_cities(gdir):
    path = find(gdir, "cities1000.zip", "cities1000.txt")
    if not path:
        sys.exit("cities1000.zip not found in " + gdir)
    rows = []
    with open_maybe_zip(path, "cities1000.txt") as f:
        for line in f:
            c = line.rstrip("\n").split("\t")
            if len(c) < 15 or c[6] != "P":
                continue
            rows.append({
                "id": int(c[0]), "name": c[1], "ascii": c[2], "alts": c[3],
                "lat": float(c[4]), "lon": float(c[5]), "code": c[7], "cc": c[8],
                "a1": c[10], "pop": int(c[14] or 0),
            })
    return rows


def read_admin1(gdir):
    out = {}
    path = find(gdir, "admin1CodesASCII.txt")
    if not path:
        return out
    with open(path, encoding="utf-8") as f:
        for line in f:
            c = line.rstrip("\n").split("\t")
            if len(c) >= 4:
                out[c[0]] = {"name": c[1], "gid": int(c[3]) if c[3].isdigit() else None}
    return out


def read_countries(gdir):
    out = {}
    path = find(gdir, "countryInfo.txt")
    if not path:
        return out
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.startswith("#"):
                continue
            c = line.rstrip("\n").split("\t")
            if len(c) >= 17:
                out[c[0]] = {"name": c[4], "gid": int(c[16]) if c[16].isdigit() else None}
    return out


def read_hindi(gdir, wanted):
    """Hindi names (isolanguage 'hi') for the given geonameids."""
    path = find(gdir, "alternateNamesV2.zip", "alternateNamesV2.txt", "alternateNames.zip")
    best = {}
    if not path:
        print("  no alternateNames file: Hindi names will fall back to Devanagari alternates")
        return best
    member = "alternateNamesV2.txt" if "V2" in path else "alternateNames.txt"
    with open_maybe_zip(path, member) as f:
        for line in f:
            c = line.rstrip("\n").split("\t")
            if len(c) < 4 or c[2] != "hi":
                continue
            gid = int(c[1])
            if gid not in wanted:
                continue
            historic = len(c) > 7 and c[7] == "1"
            colloquial = len(c) > 6 and c[6] == "1"
            if historic or colloquial:
                continue
            rank = 0 if (len(c) > 4 and c[4] == "1") else 1
            if gid not in best or rank < best[gid][0]:
                best[gid] = (rank, c[3])
    return {k: v[1] for k, v in best.items()}


def read_list(path):
    """targets-include/exclude: one geonameid per line; '#' starts a comment."""
    ids = set()
    if not os.path.exists(path):
        return ids
    with open(path, encoding="utf-8") as f:
        for line in f:
            s = line.split("#", 1)[0].strip()
            if s.isdigit():
                ids.add(int(s))
    return ids


# ------------------------------------------------------------ schedule

def ist_today_index(epoch):
    now = dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=5, minutes=30)
    return (now.date() - dt.date.fromisoformat(epoch)).days


def extend_schedule(path, eligible, seed, today_idx):
    old = []
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    lock = max(0, min(len(old), today_idx + 2))  # today and tomorrow never change
    sched = list(old[:lock])
    pool = sorted(eligible)
    if not pool:
        return sched
    cycle = 0
    recent = set(sched[-(len(pool) - 1):]) if len(pool) > 1 else set()
    while len(sched) < SCHEDULE_DAYS:
        rng = random.Random("%s|%d|%d" % (seed, len(sched), cycle))
        batch = [i for i in pool if i not in recent]
        if not batch:
            batch = list(pool)
        rng.shuffle(batch)
        sched.extend(batch)
        recent = set()
        cycle += 1
    return sched[:max(SCHEDULE_DAYS, lock)]


# ------------------------------------------------------------ main

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--geonames", required=True, help="folder with the GeoNames files")
    ap.add_argument("--ne", help=argparse.SUPPRESS)  # accepted and ignored: the chart no longer draws land
    ap.add_argument("--shard-max", type=int, default=2500, help="split a name shard above this many entries")
    ap.add_argument("--shard-prefix", type=int, default=2, help="first shard key length")
    ap.add_argument("--out", default=os.path.join(ROOT, "site", "data"))
    ap.add_argument("--data", default=os.path.join(ROOT, "data"))
    ap.add_argument("--limit", type=int, default=0, help="build only this many target packs (testing)")
    ap.add_argument("--today", type=int, default=None, help="override today's day index (testing)")
    args = ap.parse_args()

    with open(os.path.join(args.data, "config.json"), encoding="utf-8") as f:
        cfg = json.load(f)

    print("Reading GeoNames ...")
    rows = read_cities(args.geonames)
    places = [r for r in rows if r["code"] not in EXCLUDED_CODES]
    print("  %d populated places, %d after removing city sections and historical places"
          % (len(rows), len(places)))
    pool = india_pool(places)
    for i, r in enumerate(places):
        r["india"] = 1 if i in pool else 0
    print("  %d places in India or within %d km of it" % (len(pool), NEAR_INDIA_KM))
    admin1 = read_admin1(args.geonames)
    countries = read_countries(args.geonames)

    include = read_list(os.path.join(args.data, "targets-include.txt"))
    exclude = read_list(os.path.join(args.data, "targets-exclude.txt"))
    by_id = {r["id"]: r for r in places}

    modes = cfg["modes"]
    eligible = {}
    for mode, m in modes.items():
        ids = set()
        for r in places:
            if m.get("country") and r["cc"] != m["country"]:
                continue
            if r["pop"] >= m["minPopulation"] or (m.get("capitals") and r["code"] == "PPLC"):
                ids.add(r["id"])
        for i in include:
            r = by_id.get(i)
            if r and (not m.get("country") or r["cc"] == m["country"]):
                ids.add(i)
        ids -= exclude
        eligible[mode] = ids
        print("  %s: %d targets" % (mode, len(ids)))

    wanted = {r["id"] for r in places}
    wanted |= {v["gid"] for v in admin1.values() if v["gid"]}
    wanted |= {v["gid"] for v in countries.values() if v["gid"]}
    print("Reading Hindi names ...")
    hindi = read_hindi(args.geonames, wanted)
    print("  %d Hindi names" % len(hindi))

    def hi_of(r):
        h = hindi.get(r["id"])
        if h:
            return h
        for a in r["alts"].split(","):
            if a and is_devanagari(a) and len(a) <= 40:
                return a
        return ""

    os.makedirs(args.out, exist_ok=True)

    # regions.json: admin-1 and countries, English and Hindi
    regions = {"a": {}, "c": {}}
    used_a1 = {r["cc"] + "." + r["a1"] for r in places}
    for k, v in admin1.items():
        if k in used_a1:
            regions["a"][k] = [v["name"], hindi.get(v["gid"], "")] if hindi.get(v["gid"]) else [v["name"]]
    for k, v in countries.items():
        regions["c"][k] = [v["name"], hindi.get(v["gid"], "")] if hindi.get(v["gid"]) else [v["name"]]
    write_json(os.path.join(args.out, "regions.json"), regions)

    # ---- schedule
    today_idx = args.today if args.today is not None else ist_today_index(cfg["epoch"])
    schedules = {}
    for mode in modes:
        sp = os.path.join(args.data, "schedule-%s.json" % mode)
        sched = extend_schedule(sp, eligible[mode], cfg.get("seed", "radius") + "|" + mode, today_idx)
        with open(sp, "w", encoding="utf-8") as f:
            json.dump(sched, f)
        schedules[mode] = sched
        write_json(os.path.join(args.out, "schedule-%s.json" % mode), sched)

    # ---- target packs
    lats = np.array([r["lat"] for r in places])
    lons = np.array([r["lon"] for r in places])
    ids_arr = np.array([r["id"] for r in places])
    targets = set()
    for mode in modes:
        targets |= eligible[mode]
        targets |= set(schedules[mode])
    targets = sorted(t for t in targets if t in by_id)
    if args.limit:
        first = []
        for mode in modes:
            first += schedules[mode][: max(1, args.limit // len(modes))]
        targets = sorted(set(first) & set(by_id))
    ref_pop = min([cfg.get("referencePopulation", REF_POP)] +
                  [m.get("rankPopulation", REF_POP) for m in modes.values()])
    is_ref = np.array([r["pop"] >= ref_pop for r in places])
    ref_idx = np.nonzero(is_ref)[0]
    print("  %d reference cities of %d+ people" % (len(ref_idx), ref_pop))
    rlats, rlons, rids = lats[ref_idx], lons[ref_idx], ids_arr[ref_idx]
    rin = np.array([places[int(i)]["india"] == 1 for i in ref_idx])
    india_targets = set()
    for mode, m in modes.items():
        if m.get("country") == "IN":
            india_targets |= eligible[mode] | set(schedules[mode])

    def nearest(r, tid, mask=None):
        d = geo.distances_km(r["lat"], r["lon"], rlats, rlons)
        d[rids == tid] = np.inf
        if mask is not None:
            d[~mask] = np.inf
        k = min(NEAREST, int(np.isfinite(d).sum()))
        order = np.argpartition(d, k)[: k + 1] if k < len(d) else np.arange(len(d))
        order = order[np.argsort(d[order])][:k]
        out = []
        for i in order:
            p = places[int(ref_idx[int(i)])]
            out.append([p["id"], p["name"], hi_of(p), p["cc"] + "." + p["a1"],
                        round(p["lat"], 5), round(p["lon"], 5), round(float(d[i]), 2)])
        return out

    tdir = os.path.join(args.out, "t")
    os.makedirs(tdir, exist_ok=True)
    for old in os.listdir(tdir):
        os.remove(os.path.join(tdir, old))
    print("Building %d target packs ..." % len(targets))
    for n, tid in enumerate(targets):
        r = by_id[tid]
        near = nearest(r, tid)
        pack = {
            "id": tid, "name": r["name"], "hi": hi_of(r), "a1": r["cc"] + "." + r["a1"], "cc": r["cc"],
            "lat": round(r["lat"], 5), "lon": round(r["lon"], 5), "pop": r["pop"],
            "near": near,
        }
        # India modes rank only against cities in India or close to it
        if tid in india_targets and r["cc"] == "IN":
            pack["nearIN"] = nearest(r, tid, rin)
        write_json(os.path.join(tdir, "%d.json" % tid), pack)
        if (n + 1) % 100 == 0:
            print("  %d / %d" % (n + 1, len(targets)))

    # ---- autocomplete shards
    print("Building name index ...")
    build_names(places, hi_of, os.path.join(args.out, "names"), args.shard_max, args.shard_prefix)

    # ---- reference cities for Relay: positions only, as flat arrays
    write_json(os.path.join(args.out, "refs.json"), {
        "pop": ref_pop,
        "id": [int(x) for x in rids],
        "lat": [round(float(x), 4) for x in rlats],
        "lon": [round(float(x), 4) for x in rlons],
        "people": [int(places[int(i)]["pop"]) for i in ref_idx],
        "india": [int(x) for x in rin],
    })

    meta = {
        "built": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "epoch": cfg["epoch"],
        "modes": {m: {"targets": len(eligible[m]), "days": len(schedules[m])} for m in modes},
        "places": len(places),
        "nearest": NEAREST,
        "referencePopulation": ref_pop,
        "games": {m: modes[m].get("game", "radius") for m in modes},
        "rankPopulation": {m: modes[m].get("rankPopulation", ref_pop) for m in modes},
    }
    write_json(os.path.join(args.out, "meta.json"), meta)
    print("Done.")


def india_pool(places, km=NEAR_INDIA_KM):
    """Indexes of places in India or within `km` of an Indian place.

    GeoNames has no borders, but Indian towns and villages line the border
    closely, so the distance to the nearest Indian place stands in for the
    distance to India."""
    pool = {i for i, r in enumerate(places) if r["cc"] == "IN"}
    cells = {(round(r["lat"], 1), round(r["lon"], 1)) for r in places if r["cc"] == "IN"}
    if not cells:
        return pool
    ilat = np.radians(np.array([c[0] for c in cells]))
    ilon = np.radians(np.array([c[1] for c in cells]))
    pad = km / 111.0 + 1
    lo_lat, hi_lat = np.degrees(ilat.min()) - pad, np.degrees(ilat.max()) + pad
    lo_lon, hi_lon = np.degrees(ilon.min()) - pad - 2, np.degrees(ilon.max()) + pad + 2
    cand = [i for i, r in enumerate(places) if r["cc"] != "IN"
            and lo_lat <= r["lat"] <= hi_lat and lo_lon <= r["lon"] <= hi_lon]
    for start in range(0, len(cand), 500):
        chunk = cand[start:start + 500]
        p = np.radians(np.array([places[i]["lat"] for i in chunk]))[:, None]
        l = np.radians(np.array([places[i]["lon"] for i in chunk]))[:, None]
        cosc = np.sin(p) * np.sin(ilat) + np.cos(p) * np.cos(ilat) * np.cos(l - ilon)
        dmin = geo.R_KM * np.arccos(np.clip(cosc.max(axis=1), -1.0, 1.0))
        pool.update(i for i, d in zip(chunk, dmin) if d <= km)
    return pool


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


SHARD_MAX = 2500
TOP_IN_PARENT = 60


def build_names(places, hi_of, outdir, shard_max=2500, prefix=2):
    """Prefix shards for autocomplete.

    Each entry is [normalised name, shown name or "" if it is the main name, place index].
    Each shard carries its own place table: [id, name, hindi, admin1 key, lat, lon, population,
    1 if the place is in India or within NEAR_INDIA_KM of it].
    A shard bigger than SHARD_MAX is split one character deeper; the parent keeps the
    entries too short to split plus the most populous matches, so short queries still work.
    """
    entries = []
    for pi, r in enumerate(places):
        seen = set()
        names = [(r["name"], "")]
        if r["ascii"] and r["ascii"] != r["name"]:
            names.append((r["ascii"], ""))
        hi = hi_of(r)
        if hi:
            names.append((hi, hi))
        extra = 0
        for a in r["alts"].split(","):
            a = a.strip()
            if extra >= 8 or not a or not usable_alt(a):
                continue
            names.append((a, a))
            extra += 1
        for shown_src, shown in names:
            k = norm_name(shown_src)
            if len(k) < 1 or k in seen:
                continue
            seen.add(k)
            entries.append((k, shown, pi))
    print("  %d names for %d places" % (len(entries), len(places)))

    if os.path.isdir(outdir):
        for old in os.listdir(outdir):
            os.remove(os.path.join(outdir, old))
    os.makedirs(outdir, exist_ok=True)
    manifest = {}

    def emit(key, items):
        pidx = {}
        table = []
        rows = []
        for k, shown, pi in items:
            if pi not in pidx:
                r = places[pi]
                pidx[pi] = len(table)
                table.append([r["id"], r["name"], hi_of(r), r["cc"] + "." + r["a1"],
                              round(r["lat"], 4), round(r["lon"], 4), r["pop"], r.get("india", 0)])
            rows.append([k, shown, pidx[pi]])
        fname = "%d.json" % len(manifest)
        manifest[key] = fname
        write_json(os.path.join(outdir, fname), {"p": table, "e": rows})

    def split(key, items, depth):
        if len(items) <= shard_max or depth >= 6:
            emit(key, items)
            return
        children = defaultdict(list)
        short = []
        for it in items:
            if len(it[0]) <= depth:
                short.append(it)
            else:
                children[it[0][: depth + 1]].append(it)
        top = sorted(items, key=lambda it: -places[it[2]]["pop"])[:TOP_IN_PARENT]
        # and the most populous India-mode places, so short queries work there too
        top += sorted((it for it in items if places[it[2]].get("india")), key=lambda it: -places[it[2]]["pop"])[:TOP_IN_PARENT]
        keep = {id(x) for x in short}
        parent = list(short)
        for t in top:
            if id(t) not in keep:
                keep.add(id(t)); parent.append(t)
        emit(key, parent)
        for ck, citems in children.items():
            split(ck, citems, depth + 1)

    groups = defaultdict(list)
    for e in entries:
        groups[e[0][:prefix]].append(e)
    for key, items in groups.items():
        split(key, items, prefix)
    write_json(os.path.join(outdir, "manifest.json"), manifest)
    print("  %d shards" % len(manifest))


if __name__ == "__main__":
    main()
