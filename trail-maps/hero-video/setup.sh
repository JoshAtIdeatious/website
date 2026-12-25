#!/usr/bin/env bash
# Fetches the map library and the pre-built NZ trail data into .cache/.
set -euo pipefail
cd "$(dirname "$0")"; mkdir -p .cache/lib
for f in maplibre-gl@5.24.2/dist/maplibre-gl.js maplibre-gl@5.24.2/dist/maplibre-gl.css pmtiles@3.2.1/dist/pmtiles.js; do
  curl -sfL -o ".cache/lib/$(basename "$f")" "https://unpkg.com/$f"
done
git fetch origin trail-data
for f in nz-trails nz-roads; do git show FETCH_HEAD:$f.pmtiles > .cache/$f.pmtiles; done
