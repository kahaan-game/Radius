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
CLUSTER_KM = 15        # a target this close to a better-known place is that place's suburb or district
WELL_KNOWN = 25        # notability at which a target counts as well known (served first)
MIN_NOTE = 2           # targets below this notability are too obscure to serve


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
                out[c[0]] = {"name": c[4], "gid": int(c[16]) if c[16].isdigit() else None,
                             "pop": int(c[7]) if c[7].isdigit() else 0}
    return out


def read_hindi(gdir, wanted, wiki=None):
    """Hindi names (isolanguage 'hi') for the given geonameids. Also fills `wiki`
    with the ids that have an English Wikipedia link, a sign the place is well known."""
    path = find(gdir, "alternateNamesV2.zip", "alternateNamesV2.txt", "alternateNames.zip")
    best = {}
    if not path:
        print("  no alternateNames file: Hindi names will fall back to Devanagari alternates")
        return best
    member = "alternateNamesV2.txt" if "V2" in path else "alternateNames.txt"
    with open_maybe_zip(path, member) as f:
        for line in f:
            c = line.rstrip("\n").split("\t")
            if len(c) < 4:
                continue
            if c[2] == "link":
                if wiki is not None and "en.wikipedia.org" in c[3]:
                    wiki.add(int(c[1]))
                continue
            if c[2] != "hi":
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


def read_names(path):
    """names.txt: '<geonameid> <name>' per line, the name players know a place by."""
    out = {}
    if not os.path.exists(path):
        return out
    with open(path, encoding="utf-8") as f:
        for line in f:
            s = line.split("#", 1)[0].strip()
            parts = s.split(None, 1)
            if len(parts) == 2 and parts[0].isdigit():
                out[int(parts[0])] = parts[1].strip()
    return out


def haversine(lat1, lon1, lat2, lon2):
    p1, p2 = np.radians(lat1), np.radians(lat2)
    a = np.sin((p2 - p1) / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(np.radians(lon2 - lon1) / 2) ** 2
    return 2 * 6371.0 * np.arcsin(np.sqrt(np.minimum(1, a)))


# ------------------------------------------------------------ schedule

def ist_today_index(epoch):
    now = dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=5, minutes=30)
    return (now.date() - dt.date.fromisoformat(epoch)).days


def extend_schedule(path, eligible, seed, today_idx, first=()):
    """Keep the days already played; today and tomorrow keep their place unless it
    stopped being a target (then it is swapped and the old id returned, so a sheet
    someone already finished still opens). Later days are drawn again, with the
    well-known places (`first`) served before the rest in each round."""
    old = []
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    lock = max(0, min(len(old), today_idx + 2))
    sched = list(old[:lock])
    pool = sorted(eligible)
    swapped = {}
    if not pool:
        return sched, swapped
    for d in range(max(0, today_idx), lock):
        # today only if its target was dropped; tomorrow (not yet seen) also if it is not well known
        if sched[d] not in eligible or (d > today_idx and first and sched[d] not in first):
            rng = random.Random("%s|swap|%d" % (seed, d))
            taken = set(sched)
            choices = [i for i in pool if i in first and i not in taken] or [i for i in pool if i not in taken] or pool
            swapped[d] = sched[d]
            sched[d] = rng.choice(choices)
    cycle = 0
    recent = set(sched[-(len(pool) - 1):]) if len(pool) > 1 else set()
    while len(sched) < SCHEDULE_DAYS:
        rng = random.Random("%s|%d|%d" % (seed, len(sched), cycle))
        batch = [i for i in pool if i not in recent]
        if not batch:
            batch = list(pool)
        known = [i for i in batch if i in first]
        rest = [i for i in batch if i not in first]
        rng.shuffle(known)
        rng.shuffle(rest)
        sched.extend(known + rest)
        recent = set()
        cycle += 1
    return sched[:max(SCHEDULE_DAYS, lock)], swapped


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

    names = read_names(os.path.join(args.data, "names.txt"))
    for r in places:
        if r["id"] in names and names[r["id"]] != r["name"]:
            r["alts"] = r["name"] + ("," + r["alts"] if r["alts"] else "")  # the old name still finds it
            r["name"] = r["ascii"] = names[r["id"]]

    include = read_list(os.path.join(args.data, "targets-include.txt"))
    exclude = read_list(os.path.join(args.data, "targets-exclude.txt"))
    by_id = {r["id"]: r for r in places}

    wanted = {r["id"] for r in places}
    wanted |= {v["gid"] for v in admin1.values() if v["gid"]}
    wanted |= {v["gid"] for v in countries.values() if v["gid"]}
    print("Reading Hindi names and Wikipedia links ...")
    wiki = set()
    hindi = read_hindi(args.geonames, wanted, wiki)
    print("  %d Hindi names, %d places with an English Wikipedia article" % (len(hindi), len(wiki)))

    def note(r):
        """How well known a place is: its distinct alternate names, plus 10 for a Wikipedia article."""
        return len({a for a in r["alts"].split(",") if a}) + (10 if r["id"] in wiki else 0)

    plats = np.array([r["lat"] for r in places])
    plons = np.array([r["lon"] for r in places])
    ppop = np.array([r["pop"] for r in places])
    pnote = np.array([note(r) for r in places])
    index_of = {r["id"]: i for i, r in enumerate(places)}

    def better_neighbour(tid):
        """A clearly better-known place within CLUSTER_KM, if there is one: then this
        place is its suburb, twin or district (Kanayannur and Kochi, Howrah and Kolkata)."""
        i = index_of[tid]
        d = haversine(plats[i], plons[i], plats, plons)
        n, pop = pnote[i], ppop[i]
        # clearly better known, and either a real share of the people or far better known still
        cand = np.nonzero((d <= CLUSTER_KM) & (pnote >= n + 3) &
                          ((ppop >= pop * 0.5) | ((ppop >= pop * 0.25) & (pnote >= 2 * n + 10))))[0]
        cand = [int(j) for j in cand if j != i]
        if not cand:
            return None
        return max(cand, key=lambda j: (pnote[j], ppop[j]))

    modes = cfg["modes"]
    eligible = {}
    well_known = set()
    report = {}
    for mode, m in modes.items():
        ids = set()
        for r in places:
            if m.get("country") and r["cc"] != m["country"]:
                continue
            if r["pop"] >= m["minPopulation"] or (m.get("capitals") and r["code"] == "PPLC"):
                ids.add(r["id"])
        dropped = []
        for tid in sorted(ids):
            r = by_id[tid]
            if r["code"] == "PPLC":
                continue  # capitals always stay
            j = better_neighbour(tid)
            if j is not None:
                q = places[j]
                ids.discard(tid)
                dropped.append("%s -> %s" % (r["name"], q["name"]))
                same = not m.get("country") or q["cc"] == m["country"]
                if same and q["pop"] >= m["minPopulation"] * 0.5 and better_neighbour(q["id"]) is None:
                    ids.add(q["id"])  # the well-known place takes its suburb's slot
            elif pnote[index_of[tid]] < MIN_NOTE:
                ids.discard(tid)
                dropped.append("%s (little known: few names, no Wikipedia article)" % r["name"])
        cap_min = m.get("capitalCountryPopulation", 0)
        if cap_min:
            # capitals of small countries and territories (Mata-Utu, Tarawa) are too obscure
            for tid in sorted(ids):
                r = by_id[tid]
                if r["code"] == "PPLC" and countries.get(r["cc"], {}).get("pop", 0) < cap_min:
                    ids.discard(tid)
                    dropped.append("%s (capital of a country under %d people)" % (r["name"], cap_min))
        if m.get("topPerCountry"):
            # only each country's best-known cities: a third of its big cities, 3 to 10 of them
            by_cc = {}
            for tid in ids:
                if by_id[tid]["code"] != "PPLC":
                    by_cc.setdefault(by_id[tid]["cc"], []).append(tid)
            for cc, lst in by_cc.items():
                lst.sort(key=lambda t: (-pnote[index_of[t]], -by_id[t]["pop"]))
                k = min(m["topPerCountry"], max(3, -(-len(lst) // 3)))
                for tid in lst[k:]:
                    ids.discard(tid)
                    dropped.append("%s (not among %s's best-known cities)" % (by_id[tid]["name"], cc))
        for i in include:
            r = by_id.get(i)
            if r and (not m.get("country") or r["cc"] == m["country"]):
                ids.add(i)
        ids -= exclude
        eligible[mode] = ids
        well_known |= {t for t in ids if t in index_of and pnote[index_of[t]] >= WELL_KNOWN}
        report[mode] = dropped
        print("  %s: %d targets (%d well known); %d dropped as suburbs, districts or little known"
              % (mode, len(ids), len([t for t in ids if t in well_known]), len(dropped)))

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
    rp = os.path.join(args.data, "replaced.json")
    replaced = {}
    if os.path.exists(rp):
        with open(rp, encoding="utf-8") as f:
            replaced = json.load(f)
    for mode in modes:
        sp = os.path.join(args.data, "schedule-%s.json" % mode)
        sched, swapped = extend_schedule(sp, eligible[mode], cfg.get("seed", "radius") + "|" + mode,
                                         today_idx, well_known)
        for d, was in swapped.items():
            iso = (dt.date.fromisoformat(cfg["epoch"]) + dt.timedelta(days=d)).isoformat()
            replaced.setdefault(mode, {}).setdefault(iso, was)  # keep the first: that is what people played
            print("  %s day %d: %s replaced by %s" % (mode, d, by_id.get(was, {}).get("name", was),
                                                     by_id[sched[d]]["name"]))
        with open(sp, "w", encoding="utf-8") as f:
            json.dump(sched, f)
        schedules[mode] = sched
        write_json(os.path.join(args.out, "schedule-%s.json" % mode), sched)
        # a readable list of the coming sheets and of what was left out, kept in the repo
        epoch = dt.date.fromisoformat(cfg["epoch"])
        with open(os.path.join(args.data, "upcoming-%s.txt" % mode), "w", encoding="utf-8") as f:
            f.write("# Next 60 sheets for %s: date, GeoNames id, name, population, notability\n" % mode)
            for d in range(max(0, today_idx), min(len(sched), max(0, today_idx) + 60)):
                r = by_id.get(sched[d])
                if r:
                    f.write("%s\t%d\t%s\t%d\t%d\n" % ((epoch + dt.timedelta(days=d)).isoformat(), r["id"],
                                                     r["name"], r["pop"], pnote[index_of[r["id"]]]))
            f.write("\n# All %d targets, least known first: id, name, population, notability\n" % len(eligible[mode]))
            for t in sorted(eligible[mode], key=lambda t: (pnote[index_of[t]], by_id[t]["name"])):
                f.write("%d\t%s\t%d\t%d\n" % (t, by_id[t]["name"], by_id[t]["pop"], pnote[index_of[t]]))
            f.write("\n# Left out as targets (suburb or district -> the better-known place it belongs to)\n")
            for line in report[mode]:
                f.write(line + "\n")
    with open(rp, "w", encoding="utf-8") as f:
        json.dump(replaced, f, indent=1, sort_keys=True)
    write_json(os.path.join(args.out, "replaced.json"), replaced)

    # ---- target packs
    lats = np.array([r["lat"] for r in places])
    lons = np.array([r["lon"] for r in places])
    ids_arr = np.array([r["id"] for r in places])
    targets = set()
    for mode in modes:
        targets |= eligible[mode]
        targets |= set(schedules[mode])
        targets |= set(replaced.get(mode, {}).values())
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
