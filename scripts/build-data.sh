#!/bin/bash
# Downloads curated landmark-year world border GeoJSON from the Historical Basemaps
# project (CC-BY-SA, github.com/aourednik/historical-basemaps), simplifies each with
# mapshaper, and writes lean per-year files to data/years/.
set -e
cd "$(dirname "$0")/.."

YEARS=(bc3000 bc2000 bc1000 bc500 bc323 bc200 bc1 100 400 600 800 1000 1279 1492 1600 1715 1815 1914 1945 2010)
BASE="https://raw.githubusercontent.com/aourednik/historical-basemaps/master/geojson"

mkdir -p data/raw data/years

# Local mapshaper install (cached after first run)
if [ ! -x "./node_modules/.bin/mapshaper" ]; then
  echo "Installing mapshaper locally..."
  [ -f package.json ] || npm init -y >/dev/null 2>&1
  npm i mapshaper >/dev/null 2>&1
fi
MS="./node_modules/.bin/mapshaper"

echo "== Downloading =="
for y in "${YEARS[@]}"; do
  f="data/raw/world_${y}.geojson"
  if [ ! -s "$f" ]; then
    curl -s --max-time 120 "$BASE/world_${y}.geojson" -o "$f"
    echo "  got $y ($(wc -c < "$f") bytes)"
  else
    echo "  cached $y"
  fi
done

echo "== Simplifying =="
for y in "${YEARS[@]}"; do
  $MS "data/raw/world_${y}.geojson" \
    -simplify 7% keep-shapes \
    -filter-fields NAME,SUBJECTO \
    -clean \
    -o precision=0.02 format=geojson "data/years/${y}.geojson" 2>/dev/null
  echo "  simplified $y -> $(wc -c < "data/years/${y}.geojson") bytes"
done

echo "== Done. $(ls data/years | wc -l | tr -d ' ') year files written. =="
