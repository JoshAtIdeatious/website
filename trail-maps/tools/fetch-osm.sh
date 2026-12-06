#!/usr/bin/env bash
# Gets an up-to-date NZ OpenStreetMap extract as nz.osm.pbf.
#  1. Try the extract mirrors once (Geofabrik etc.). They often refuse cloud servers.
#  2. Otherwise start from the last copy we had (Actions cache, or the `osm-seed`
#     release asset) and bring it up to date with OpenStreetMap's own daily change
#     files from planet.openstreetmap.org, then trim back to New Zealand.
# On success, cache/.fresh marks the result for saving (cache + release asset).
set -uo pipefail
OUT=${1:-nz.osm.pbf}
UA="trail-map-studio-data-build/1.0"
NZ_BBOX="165.8,-47.4,178.9,-34.1"     # mainland + Stewart Island
REPL="https://planet.openstreetmap.org/replication/day/"
CURL=(curl -L --fail --connect-timeout 30 --speed-limit 50000 --speed-time 60 --max-time 600 -A "$UA")

done_ok() { mkdir -p cache && cp "$OUT" cache/nz.osm.pbf && touch cache/.fresh; osmium fileinfo -e -g data.timestamp.last "$OUT" | sed 's/^/Data up to: /'; exit 0; }

find_pbf() {   # index-url base-url: find an NZ .pbf link (mirrors rename files)
  local page f
  page=$(curl -sL --fail --connect-timeout 30 --max-time 60 -A "$UA" "$1") || { echo "  ($1 unreachable)" >&2; return 1; }
  f=$(grep -oiE 'href="[^"]*new[-_ ]?zealand[^"]*\.pbf"' <<<"$page" | head -1 | sed 's/^href="//I;s/"$//')
  [ -z "$f" ] && { echo "  (no NZ file listed at $1)" >&2; return 1; }
  case "$f" in http*) echo "$f" ;; /*) echo "$(sed -E 's#(https?://[^/]+).*#\1#' <<<"$2")$f" ;; *) echo "$2$f" ;; esac
}

echo "::group::OpenStreetMap update server"
curl -s --max-time 30 -A "$UA" "${REPL}state.txt" && echo "(reachable)" || echo "(NOT reachable)"
echo "::endgroup::"

# 1. Mirrors, one quick try each.
for url in https://download.geofabrik.de/australia-oceania/new-zealand-latest.osm.pbf \
           $(find_pbf https://osmtoday.com/oceania.html https://osmtoday.com/ || true); do
  echo "Trying $url"
  if "${CURL[@]}" -o "$OUT" "$url" && osmium fileinfo "$OUT" >/dev/null 2>&1; then done_ok; fi
  rm -f "$OUT"
done

# 2. Last known copy, brought up to date.
if [ -s cache/nz.osm.pbf ]; then
  echo "Starting from the cached copy"; cp cache/nz.osm.pbf "$OUT"
else
  echo "Starting from the osm-seed release"
  asset=$(curl -s -H "Authorization: Bearer ${GH_TOKEN:-}" "https://api.github.com/repos/${GITHUB_REPOSITORY}/releases/tags/osm-seed" \
          | python3 -c 'import json,sys; a=[x for x in json.load(sys.stdin).get("assets",[]) if x["name"].endswith(".pbf")]; print(a[0]["url"] if a else "")' 2>/dev/null)
  if [ -z "$asset" ]; then
    echo "::error::No starting copy yet. Upload new-zealand-latest.osm.pbf (from download.geofabrik.de) to the osm-seed release."
    exit 1
  fi
  curl -L --fail -H "Authorization: Bearer ${GH_TOKEN}" -H "Accept: application/octet-stream" -o "$OUT" "$asset" || exit 1
fi
osmium fileinfo -e -g data.timestamp.last "$OUT" | sed 's/^/Starting copy is up to: /'

# Apply daily changes until current. Exit 1 = more to fetch, 0 = up to date, other = error.
for i in $(seq 1 20); do
  pyosmium-up-to-date -v --ignore-osmosis-headers --server "$REPL" -s 2000 "$OUT"; rc=$?
  [ $rc -eq 0 ] && break
  [ $rc -ne 1 ] && { echo "::error::Updating from OpenStreetMap failed (code $rc)"; exit 1; }
done
# Change files are worldwide: trim back to NZ.
osmium extract -b "$NZ_BBOX" -s smart "$OUT" -o nz-trim.osm.pbf --overwrite && mv nz-trim.osm.pbf "$OUT"
done_ok
