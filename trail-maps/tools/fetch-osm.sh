#!/usr/bin/env bash
# Gets the NZ OpenStreetMap extract as nz.osm.pbf.
# Geofabrik sometimes refuses connections from GitHub's runners, so we retry both
# extract mirrors for up to ~30 minutes. If they all fail, the build fails and the
# site keeps last week's published data (the twice-weekly schedule catches up).
# (Querying all of NZ via the shared Overpass servers takes hours and isn't fair use.)
set -uo pipefail
OUT=${1:-nz.osm.pbf}
UA="trail-map-studio-data-build/1.0"
# Abort a transfer that stalls (<50 KB/s for 60 s) or runs past 20 minutes.
CURL=(curl -L --fail --connect-timeout 30 --speed-limit 50000 --speed-time 60 --max-time 1200 -A "$UA")

# Find an NZ .pbf link on an index page (mirrors rename files, so don't hard-code them).
find_pbf() {   # index-url base-url
  local page
  page=$(curl -sL --fail --connect-timeout 30 --max-time 60 -A "$UA" "$1") || { echo "  ($1 unreachable)" >&2; return 1; }
  local f
  f=$(grep -oiE 'href="[^"]*new[-_ ]?zealand[^"]*\.osm\.pbf"|href="[^"]*new[-_ ]?zealand[^"]*\.pbf"' <<<"$page" | head -1 | sed 's/^href="//I;s/"$//')
  [ -z "$f" ] && { echo "  (no NZ file listed at $1)" >&2; return 1; }
  case "$f" in http*) echo "$f" ;; /*) echo "$(sed -E 's#(https?://[^/]+).*#\1#' <<<"$2")$f" ;; *) echo "$2$f" ;; esac
}

sources() {
  echo https://download.geofabrik.de/australia-oceania/new-zealand-latest.osm.pbf
  find_pbf https://osmtoday.com/oceania.html https://osmtoday.com/ || true          # daily extracts
  find_pbf https://download.openstreetmap.fr/extracts/oceania/ https://download.openstreetmap.fr/extracts/oceania/ || true
  find_pbf https://download.openstreetmap.fr/extracts/australia-oceania/ https://download.openstreetmap.fr/extracts/australia-oceania/ || true
}

for attempt in 1 2 3 4 5 6; do
  for url in $(sources); do
    echo "Attempt $attempt: $url"
    if "${CURL[@]}" -o "$OUT" "$url" && osmium fileinfo "$OUT" >/dev/null 2>&1; then
      osmium fileinfo "$OUT" | grep -E 'Size|Timestamp|osmosis_replication_timestamp' || true
      mkdir -p cache && cp "$OUT" cache/nz.osm.pbf && touch cache/.fresh   # refresh the cache
      exit 0
    fi
    rm -f "$OUT"
  done
  [ $attempt -lt 6 ] && { echo "No source worked; waiting 5 minutes"; sleep 300; }
done
# Fall back to the last extract we downloaded successfully (kept in the Actions cache).
if [ -s cache/nz.osm.pbf ]; then
  echo "::warning::Download failed; rebuilding from the cached extract ($(osmium fileinfo -g header.option.timestamp cache/nz.osm.pbf 2>/dev/null || echo 'unknown date'))."
  cp cache/nz.osm.pbf "$OUT" && exit 0
fi
echo "Could not download the NZ extract; keeping the previously published data."
exit 1
