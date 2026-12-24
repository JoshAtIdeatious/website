---
published: false   # GitHub Pages: don't publish this README as a web page
---
# Hero video

Renders a satellite flyover of a region's trails, with labels, for the shop's home page. The look is flat and north-up, like the printed maps, and each trail draws itself end to end as the camera passes. It draws the imagery and trails frame by frame in headless Chrome, so every run gives the same film.

```
./setup.sh                                                # once: map library + NZ trail data
node check.mjs queenstown-milford                         # labels sit on their trails, tags are true
node render.mjs queenstown-milford --out out/wide         # 1920x1080
node render.mjs queenstown-milford --layout tall --size 900x1500 --out out/tall   # phones
./encode.sh queenstown-milford wide out/wide              # H.264 and a still, in out/queenstown-milford/
./encode.sh queenstown-milford tall out/tall
```

Quick look first: `--size 960x540 --frames 60,400,800,1200`. `node timing.mjs <region>` shows when each label is in clear view, to help pick draw times. Needs Node 22+, ffmpeg and Google Chrome (set `CHROME` to use another build).

## A new region

Copy `regions/queenstown-milford.json` and change:

- `path`: points the camera glides through, each `at` [lon, lat] and `zoom`. It flies one smooth curve at a steady speed over `seconds`. Keep `zoom` between 11.4 and 12.5 so the imagery stays sharp. With `loopFade` 0 the film plays once and stops on its last frame; above 0, that many seconds dissolve back into the start so it can loop.
- `trails`: `name` exactly as in OpenStreetMap, `at` a point on the trail for the label, `from` where drawing starts, `draw` [start, finish] seconds, `tag`. A tag containing "bike" turns the trail orange, and "4WD" turns it magenta (#e23fbf). `join` [west, south, east, north] adds the unnamed paths in that box to the end of the trail, so a loop closes in one go. `file` takes the line from a checked file such as `scenes/4wd.json` instead of the trail tiles, which do not say where vehicles may go. `quiet` hides the label. Optional: `until` hides the label early, `drawTall` and `untilTall` give phones their own timing.
- `look`: brightness (`gamma`, lower is brighter), `saturation`, `fill` for deep shadows and `detail` for close-up texture.
- `places`: towns, water (`"water": true`) and peaks (`"peak": true`). `"below": true` puts the name under its dot.

- `wall` (optional): the ending. From `pull[0]` to `pull[1]` seconds the camera pulls straight back until a printed map hangs as a canvas in a room photo; `paper` and `room` are when each fades in. `print`, `at` and `metres` are the map picture, its centre and the width of land it covers. `hang` holds the photo's measurements (as in `shop/tools/rooms.mjs`), and `wide` and `tall` say where the canvas ends up. `flight` is when the camera reaches the end of `path`. `title`, `credit` and `notes` are the only words added to the print, along with the 4WD roads.

The canvas shows `scenes/lake-wakatipu.jpg`, made from the Studio project beside it with `shop/tools/render.cjs preview scenes/lake-wakatipu.tmap.json scenes/lake-wakatipu.jpg 130` (see `shop/README.md`). The room is the shop's living room photo by [Julia](https://unsplash.com/photos/aX1TTOuq83M), mirrored, under the free Unsplash License.

`check.mjs` fails if a label is off its trail (and prints the nearest point on it), if a "Bike-friendly" trail isn't at least 95% open to bikes, or if a "Great Walk" isn't one. `render.mjs` lists any labels that overlap, and when.

## Imagery and credit

Colour comes from EOX's 2016 Sentinel-2 cloudless mosaic, which looks natural. Use the 2016 edition only: later ones are not free for commercial use. LINZ's 10 m satellite mosaic lightens the deep shadows, and LINZ aerial photos add fine texture. Commercial use is fine with this credit near the video:

> EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017), CC BY 4.0. Imagery: Toitū Te Whenua LINZ, CC BY 4.0, contains modified Copernicus Sentinel data. Trails © OpenStreetMap contributors.

Only tag a road "4WD access" when an official source says the public can drive it. Checked December 2026: Skippers Road is a public road, and Macetown Road is open to 4WDs with a paid online permit (DOC).

Finished files for the site live in `video/<region>/`: `wide` (1920x1080) and `tall` (900x1500, for phones), each as 60 fps H.264 and a still that matches its first frame.
