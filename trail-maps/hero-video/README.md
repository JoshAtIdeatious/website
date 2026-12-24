---
published: false   # GitHub Pages: don't publish this README as a web page
---
# Hero video

Renders a looping satellite flyover of a region's trails, with labels, for the shop's home page. The look is flat and north-up, like the printed maps. It draws the imagery and trails frame by frame in headless Chrome, so every run gives the same film.

```
./setup.sh                                                # once: map library + NZ trail data
node check.mjs queenstown-milford                         # labels sit on their trails, tags are true
node render.mjs queenstown-milford --out out/wide         # 1920x1080
node render.mjs queenstown-milford --layout tall --size 900x1500 --out out/tall   # phones
./encode.sh queenstown-milford wide out/wide              # AV1, H.264 and a still, in out/queenstown-milford/
./encode.sh queenstown-milford tall out/tall
```

Quick look first: `--size 960x540 --frames 0,240,480,720`. Needs Node 22+, ffmpeg and Google Chrome (set `CHROME` to use another build).

## A new region

Copy `regions/queenstown-milford.json` and change:

- `flat`: `true` for the 2D map look (what the shop uses). Without it the flight is 3D: give `exaggeration` for the terrain, and each keyframe a `height` (ground, in metres), `pitch` and `bearing`.
- `path`: camera keyframes. `t` seconds, `at` [lon, lat] looked at, `zoom`.
- `trails`: `name` exactly as in OpenStreetMap, `at` a point on the trail, `tag`, `show` [from, to] seconds. A tag containing "bike" turns the trail orange. `showTall` gives phones their own timing, `only` limits a label to `wide` or `tall`.
- `places`: towns, water (`"water": true`) and peaks (`"peak": true`).

`check.mjs` fails if a label is off its trail (and prints the nearest point on it), if a "Bike-friendly" trail isn't at least 95% open to bikes, or if a "Great Walk" isn't one. `render.mjs` lists any labels that overlap, and when.

## Imagery and credit

Colour comes from LINZ's 10 m satellite mosaic. Close up, only the fine texture of LINZ aerial photos is added on top, so the colour patches where surveys meet don't show. Commercial use is fine with this credit near the video:

> Imagery and elevation: Toitū Te Whenua LINZ, CC BY 4.0. Contains modified Copernicus Sentinel data. Trails © OpenStreetMap contributors.

Finished files for the site live in `video/<region>/`: `wide` (1920x1080) and `tall` (900x1500, for phones), each as AV1, H.264 and a still.
