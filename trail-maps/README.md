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

Style options: show everything / bike-friendly only / walkable only. Bike-friendly trails can get a **stripe alongside** or be **recoloured**. **Skip unnamed farm and forestry tracks** hides `highway=track` ways with no name, route or MTB grade (on a whole-country map they're mostly forestry roads, e.g. Kaingaroa).

Labels can name **every named trail**, or (pre-built data only) **major routes only**: Great Walks, Te Araroa, NZ Cycle Trail rides and other long, mostly off-road named routes, with tidied names ("GW - 05 Heaphy Track" → "Heaphy Track", Te Araroa sections → "Te Araroa"). Routes of 120 km or more are named along the line; shorter ones get a level label beside the trail, since at country scale most are barely longer than their own name.

## Pre-built NZ trail data (instant loading)

`.github/workflows/trail-data.yml` runs twice a week, or on demand from the Actions tab. It downloads the NZ OpenStreetMap extract (Geofabrik, or the OSM France mirror, with retries), filters it to trails, routes, huts, peaks and small places, then classifies each feature with the same code the app uses (`tools/build-data.mjs` imports `js/sources.js`). It also adds DOC tracks and huts and packs everything into one PMTiles file. The output is force-pushed to the `trail-data` branch as a single commit, so the repo doesn't keep growing. The app loads it from raw.githubusercontent.com with HTTP range requests.

Two files are published: `nz-trails.pmtiles` (trails, huts, peaks, villages, towns, DOC, major routes) and `nz-roads.pmtiles` (every OSM road and rail, plus the service roads that lead to ski fields, found by `tools/ski-roads.py`). Each is built in zoom bands and merged with `tile-join`. Trails: named routes at zoom 5, every trail (with only the fields styling needs) at zooms 6–7, everything from zoom 8. Roads: highways from 5, smaller classes as they fit, everything from 8. The `routes`, `route_pts` and `towns` layers (for country-scale labels) are at every zoom.

The NZ extract comes from Geofabrik when it lets GitHub's runners in. Usually it doesn't, so the build starts from the last copy (Actions cache, or the `osm-seed` release asset) and applies OpenStreetMap's own daily change files with `pyosmium-up-to-date`. Then it refreshes the seed. Per-feature `tippecanoe.minzoom` isn't used because tippecanoe 2.49 drops most lines when it is. If both download mirrors refuse the runner, the build reuses the last extract kept in the Actions cache.

When the data exists, new OSM and DOC layers default to **Pre-built NZ (instant)**. Any layer can be switched to **Live** to pull the latest edits for the current area from Overpass. The data branch carries its own ODbL notice.

## Satellite by date (Copernicus Sentinel-2)

On the Imagery tab, pick a season or date range and a cloud limit. The app registers a least-cloudy mosaic with Microsoft Planetary Computer (free, no key) and shows its tiles, with the latest LINZ aerial filling any gaps. The imagery is 10 m per pixel and appears from zoom 9 (about 1:600,000) in. It's good for seasonal looks like snow or autumn colour, and for big areas. Credit is added automatically: "Contains modified Copernicus Sentinel data [years]".

## Winter maps

A project with `"season": "winter"` in its state is drawn in winter, in the Photo or Illustrated look. Summer is the ordinary imagery. There's no button for it in the Studio: the shop sets it.

Run `python3 trail-maps/tools/build-season.py` first (needs `rasterio`, about 15 minutes). It makes the winter tiles in `trail-maps/season/winter/`, which aren't kept in git. They cover Milford Sound to Wānaka and the foot of Lake Wakatipu.

- **Photo** is a blend. Colour, snow and shadow come from Copernicus Sentinel-2 on real clear days (30 August 2019; 2 September west of Glenorchy; a few cloudy spots from 9 and 14 September). Sentinel-2 is 10 m per pixel, too soft for a print, so fine texture is added from the LINZ aerial photo chosen as the base, which was flown in summer. With EOX as the base there's no added texture. Don't describe it as a single winter photograph.
- **Illustrated** draws the same days' snow as a white shape over the land cover.

The credit "Contains modified Copernicus Sentinel data 2019" is added for you. For another region, choose its own clear days in `DAYS` (`--preview out.jpg` shows the result in one picture).

## Map looks (Imagery tab)

- **Photo**: the imagery as photographed. **Natural sea** (on by default) repaints the sea as calm open ocean: LINZ's aerial basemap fills the sea with shaded bathymetry, and satellite mosaics show shallows and silt. The coastline comes from LINZ elevation (sea = 0 m) with a tile of context on every side, so there are no seams, plus an optional lighter inshore glow and faint texture. The Chathams and sub-Antarctic islands aren't in the elevation data, so there it only replaces pixels that already look like water. With EOX 2016 it also patches the outer Fiordland coast, where the mosaic uses a cloudy pass: west of that edge it fades in LINZ aerial imagery recoloured to EOX tones (land only).
- **Illustrated**: LINZ vector land cover (forest, grass, scree, permanent snow and ice, water) plus hillshade. No photo, so it stays razor-sharp at any print size.
- **Posterised**: the chosen imagery simplified into flat map colours, so the snow present on the photo date shows as white. Lakes and rivers come from LINZ vectors.
- **Watercolour**: transparent washes over paper, pigment-darkened edges and world-anchored paper grain, so tiles join seamlessly. Trails get softened strokes, labels go to ink italics, and exports get a handwritten title and legend plus a paper texture.

The raster effects run per tile in the browser through a custom `fx://` MapLibre protocol (`js/looks.js`), so the screen and the print match.

## Saved designs

The shop's map setups are in `shop/content/regions/`; open one with Project > Open. `shop/README.md` says how to add one. Where a chosen LINZ set doesn't cover the whole sheet, `imagery.fillPaint` in the file tones the photos that fill the gap, and `imagery.fade` blends the two over a few kilometres, so the join doesn't show. `fade` is `{ from, to, km }` for a straight edge, or `{ area, km }` with the corners of a shape just inside the set. `imagery.fill` picks other photos for the gap: `eox-s2-2016` is even, where LINZ's own latest aerials can be a patchwork. `fade` needs `sea.natural` off.

## Templates (Print tab)

**Whole of NZ, every trail (A1)** sets up a country poster: EOX Sentinel-2 2016 (most natural colours; swap for LINZ aerial in the Imagery tab), natural sea, every trail (no unnamed farm tracks) with bike-friendly ones in yellow and the Great Walks in blue, major route names, OSM towns sized by population, faint state highways, no title, legend top-left, A1 portrait at 300 dpi, PDF under 100 MB, scale picked to fit the mainland (1:1,800,000).

## Export

- Paper A5–A0, Letter, Tabloid, DL or custom size. 150–600 dpi, bleed and crop marks.
- Fit-to-screen or a fixed scale (1:N, true at the centre of the sheet).
- PNG (DPI embedded), JPEG, or PDF at the exact page size. Optional world file (EPSG:3857) to take the image back into QGIS.
- Renders in a single GPU pass up to 8192 px a side, so the result is seamless. Bigger sheets render in overlapping equal-sized parts with deterministic label placement, so nothing is cut at the joins.

## Customer designs (the shop's map builder)

Visitors to the shop design their own map at `/design` (page and ordering: see "The map builder" in `shop/README.md`). It draws with the studio's sources, styles and exporter, from this folder.

- **A design** is a small JSON object. `js/design.js` checks it (`cleanDesign`), turns it into a studio state (`designToState`), works out the sheet (`designGeometry`) and draws the marker, credits and any words (`drawDesign`, the whole layout). Maps start clean: a small title top left, a small key bottom left and small credits bottom right, which the licences need. It runs in Node too, so a server can check an order with the same code. 
- **Preview and print match** because both lay out one nominal sheet and only change the pixel density. Every size of one design is the same picture.
- **Print file:** `node trail-maps/tools/render-design.cjs design.json out.pdf A1 300` (size, dpi). The map runs edge to edge, with 3 mm extra on every side for trimming, so an A1 file is 600 × 847 mm. A fifth value changes the bleed; a canvas needs 40. Set `LINZ_KEY` to our own key for anything sold. It exits with an error if any map tiles went missing. `tools/render-design.html` does the same by hand.
- **Search** uses `shop/public/map/places.json`, built from the trail data by `tools/build-places.mjs`. Rebuild it now and then.
- **Photos** start with one LINZ survey (`js/surveys.js` picks it, Change photo swaps it). LINZ's combined aerial layer has hard joins, so it isn't used. Where the chosen survey stops short, `js/blend.js` fades it into up to three others and then the even satellite picture (EOxCloudless 2016), all toned to match. It works for any place without setting anything, unlike `imagery.fade` above. Joins inside one survey, between its own flight days, are LINZ's and stay. The satellite picture is 10 m a pixel, so below 25 km across (`SOFT_KM`) customers are told it prints soft.
- **Lines** come from `js/trail-lines.js`, which the shop's maps use too: walking, bike-friendly and 4WD side by side, with white roads over them (town streets finer, by `streets` in `ROAD_STYLE`). 4WD tracks marked `_4wd_public` in the tiles are solid; the rest are dotted, which the key explains as "check access first". What counts as 4WD is `fourwd()` in `js/sources.js`. Most tracks carry no access tag, so a dotted line is no proof the public may drive there. Ski runs are left out. The "4WD access" words are placed from the trail tiles at one set zoom (`js/trail-tiles.js`), so the preview and the print agree.
- Areas wider than 45 km use the EOX satellite mosaic, because LINZ's aerial layer changes to different imagery when zoomed out and the preview wouldn't match the print.

## Deploying

Run `python3 trail-maps/tools/stamp-version.py` before committing changes. It versions every JS and CSS URL (with an import map), so browsers never mix cached old files with new ones.

## LINZ API key

On first load the app makes a temporary developer key, the same way basemaps.linz.govt.nz does. For a site you sell from, request a free permanent key from LINZ and paste it into Settings (for the map builder, set `LINZ_KEY` in the shop).

Shortcuts: `[` / `]` step through older/newer imagery for the area, `F` toggles the print frame.

## Public 4WD tracks

`tools/public-4wd.json` lists the 4WD tracks known to be public. `build-data.mjs` marks them `_4wd_public`,
and any 4WD track without that mark is unproven. To refresh the list, run `tools/public-4wd.py` on the
`trails.geojsonl` that `build-data.mjs` writes. Tracks checked by hand, with their sources, are in
`tools/public-4wd-checked.json`.
