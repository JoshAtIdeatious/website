---
published: false   # GitHub Pages: don't publish this README as a web page
---
# Trail Map Studio

Make print-ready trail maps from aerial imagery plus trail data. It's a static page that runs entirely in the browser (MapLibre GL, no build step). Open `trail-maps/index.html` through any web server.

## Sources (all OK for selling maps, with credit)

| Source | What | Licence |
|---|---|---|
| LINZ Basemaps | Latest aerial, ~800 regional/historic sets (1950s–2026), yearly Sentinel-2 10 m mosaics, Topo50/250, contours, hillshade, place names, Topo50 tracks | CC BY 4.0 |
| EOX Sentinel-2 cloudless 2016 | Worldwide 10 m satellite (Copernicus) | CC BY 4.0 (EOX's 2017+ years are non-commercial, so they're left out) |
| OpenStreetMap (Overpass) | Paths, MTB, cycleways, 4WD, huts, peaks, custom queries, plus **All trails (combined)** | ODbL: credit "© OpenStreetMap contributors" |
| DOC (ArcGIS open data) | Tracks, huts | CC BY 4.0 |
| Your files | GPX / KML / GeoJSON | yours |

The Print tab builds the credits line for you. Keep it switched on.

## All trails (combined)

This runs one OSM query for paths, footways, bridleways, cycleways, steps, tracks and every way in an MTB/cycle/hiking route relation. Each trail comes out once, tagged:

- `_bike`: cycleway, `bicycle=yes/designated/permissive`, has an MTB grade, or is in an MTB/cycle route (`bicycle=no` always wins)
- `_walk`: a path-type way, `foot=yes/...`, or is in a hiking route
- `_road`: a road section that's only included because it's part of a cycle route

Style options: show everything / bike-friendly only / walkable only. Bike-friendly trails can get a **stripe alongside** or be **recoloured**.

## Pre-built NZ trail data (instant loading)

`.github/workflows/trail-data.yml` runs twice a week, or on demand from the Actions tab. It downloads the NZ OpenStreetMap extract (Geofabrik, or the OSM France mirror, with retries), filters it to trails, routes, huts, peaks and small places, then classifies each feature with the same code the app uses (`tools/build-data.mjs` imports `js/sources.js`). It also adds DOC tracks and huts and packs everything into one PMTiles file. The output is force-pushed to the `trail-data` branch as a single commit, so the repo doesn't keep growing. The app loads it from raw.githubusercontent.com with HTTP range requests.

Two files are published: `nz-trails.pmtiles` (trails, huts, peaks, villages, DOC) and `nz-roads.pmtiles` (every OSM road and rail). Each is built in zoom bands and merged with `tile-join`: major routes and highways from zoom 5, everything from zoom 8 (about 1:1,000,000), with nothing thinned out. Per-feature `tippecanoe.minzoom` isn't used because tippecanoe 2.49 drops most lines when it is. If both download mirrors refuse the runner, the build reuses the last extract kept in the Actions cache.

When the data exists, new OSM and DOC layers default to **Pre-built NZ (instant)**. Any layer can be switched to **Live** to pull the latest edits for the current area from Overpass. The data branch carries its own ODbL notice.

## Satellite by date (Copernicus Sentinel-2)

On the Imagery tab, pick a season or date range and a cloud limit. The app registers a least-cloudy mosaic with Microsoft Planetary Computer (free, no key) and shows its tiles, with the latest LINZ aerial filling any gaps. The imagery is 10 m per pixel and appears from zoom 9 (about 1:600,000) in. It's good for seasonal looks like snow or autumn colour, and for big areas. Credit is added automatically: "Contains modified Copernicus Sentinel data [years]".

## Map looks (Imagery tab)

- **Photo**: the imagery as photographed.
- **Illustrated**: LINZ vector land cover (forest, grass, scree, permanent snow and ice, water) plus hillshade. No photo, so it stays razor-sharp at any print size.
- **Posterised**: the chosen imagery simplified into flat map colours, so the snow present on the photo date shows as white. Lakes and rivers come from LINZ vectors.
- **Watercolour**: transparent washes over paper, pigment-darkened edges and world-anchored paper grain, so tiles join seamlessly. Trails get softened strokes, labels go to ink italics, and exports get a handwritten title and legend plus a paper texture.

The raster effects run per tile in the browser through a custom `fx://` MapLibre protocol (`js/looks.js`), so the screen and the print match.

## Export

- Paper A5–A0, Letter, Tabloid, DL or custom size. 150–600 dpi, bleed and crop marks.
- Fit-to-screen or a fixed scale (1:N, true at the centre of the sheet).
- PNG (DPI embedded), JPEG, or PDF at the exact page size. Optional world file (EPSG:3857) to take the image back into QGIS.
- Renders in a single GPU pass up to 8192 px a side, so the result is seamless. Bigger sheets render in overlapping equal-sized parts with deterministic label placement, so nothing is cut at the joins.

## Deploying

Run `python3 trail-maps/tools/stamp-version.py` before committing changes. It versions every JS and CSS URL (with an import map), so browsers never mix cached old files with new ones.

## LINZ API key

On first load the app makes a temporary developer key, the same way basemaps.linz.govt.nz does. For a site you sell from, request a free permanent key from LINZ and paste it into Settings.

Shortcuts: `[` / `]` step through older/newer imagery for the area, `F` toggles the print frame.
