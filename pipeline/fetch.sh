#!/usr/bin/env bash
# Download the source data into a cache folder (default .cache/).
#   bash pipeline/fetch.sh [cache-dir]
# GeoNames (CC BY 4.0): https://download.geonames.org/export/dump/
# Natural Earth 10m (public domain), GeoJSON copy kept by its maintainers on GitHub.
set -euo pipefail
CACHE="${1:-.cache}"
mkdir -p "$CACHE/geonames" "$CACHE/ne"
GN=https://download.geonames.org/export/dump
NE=https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson

get() { # url file: skip when already downloaded today
  if [ -s "$2" ] && [ -n "$(find "$2" -mtime -1 2>/dev/null)" ]; then echo "have $2"; return; fi
  echo "get $1"
  curl -fsSL --retry 4 --retry-delay 5 -o "$2.part" "$1"
  mv "$2.part" "$2"
}

get "$GN/cities1000.zip"          "$CACHE/geonames/cities1000.zip"
get "$GN/alternateNamesV2.zip"    "$CACHE/geonames/alternateNamesV2.zip"
get "$GN/admin1CodesASCII.txt"    "$CACHE/geonames/admin1CodesASCII.txt"
get "$GN/countryInfo.txt"         "$CACHE/geonames/countryInfo.txt"
for f in land lakes rivers_lake_centerlines; do
  get "$NE/ne_10m_$f.geojson" "$CACHE/ne/ne_10m_$f.geojson"
done
