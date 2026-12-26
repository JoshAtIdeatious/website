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
- `trails`: `name` exactly as in OpenStreetMap, `at` a point on the trail for the label, `from` where drawing starts, `draw` [start, finish] seconds, `tag`. The tag colours the label: yellow if it contains "bike", pink for "4WD", otherwise orange. `join` [west, south, east, north] adds the unnamed paths in that box to the end of the trail, so a loop closes in one go. `file` takes the line from a checked file such as `scenes/4wd.json` instead of the trail tiles, which do not say where vehicles may go. `quiet` hides the label. Optional: `until` hides the label early, `drawTall` and `untilTall` give phones their own timing.
- `reach` (optional): [west, south, east, north], to load trails and roads that only come into view as the camera pulls back.
- `menu` (optional): share of the picture's height, for `wide` and `tall`, that the page's menu covers. Trail labels and place names fade out before they reach it. `under` on a trail (`true`, or `"tall"` for one shape) hangs its label below the line instead of above.
- `look`: brightness (`gamma`, lower is brighter), `saturation`, `fill` for deep shadows and `detail` for close-up texture.
- `places`: towns, water (`"water": true`) and peaks (`"peak": true`). `"below": true` puts the name under its dot.

- `wall` (optional): the ending. From `pull[0]` to `pull[1]` seconds the camera pulls straight back until a printed map hangs as a canvas in a room photo; `paper` and `room` are when each fades in. `print`, `at` and `metres` are the map picture, its centre and the width of land it covers. `hang` has, for each shape, the room photo with the canvas already in it and the canvas's four corners in that photo; during `turn` the map swings from lying flat to the wall's angle. `wide` and `tall` say where the canvas ends up (centre and width, as shares of the frame). `flight` is when the camera reaches the end of `path`. `print` is bare imagery: the trails, roads, title with its triangle marker, `credit` and `notes` are drawn on it here, in the same style as the flight.

The canvas shows `scenes/lake-wakatipu.jpg`, made from the Studio project beside it with `shop/tools/render.cjs preview scenes/lake-wakatipu.tmap.json scenes/lake-wakatipu.jpg 130` (see `shop/README.md`). The room is a photo by [Raphael (Ajani Kamali Akio)](https://unsplash.com/photos/5h_LuBDilto) under the free Unsplash License. A painting hung there; the map takes its place, with the photo's own light, edge and shadow. `scenes/home-wide.jpg` and `home-tall.jpg` have the finished canvas in them, made by `scenes/hang/hang.py bright` and then `scenes/hang/plate.py` with the arguments `"[0.9,1.145,0.97,0.4364,0,130]" "[0.79,1.08,0.85,0.56,2572,521]"` (needs Python with numpy and Pillow; `HANG_DIR` is the working folder). If only the print changes, save the flat print before and after with `render.mjs queenstown-milford --print 1 --out <folder>`, then run `scenes/hang/reprint.py <old> <new> <folder>`: it swaps the map inside both room pictures and needs nothing else.

The title (Barlow Condensed capitals, loaded from Google Fonts) and the white trail outlines follow the shop's maps: `drawMarkedTitle` and `TRAIL_STYLE` in `../js/trail-lines.js`, and the outline widths in `shop/tools/render.cjs`. The flight's trails use the same outline, so nothing changes when the print fades in.

`check.mjs` fails if a label is off its trail (and prints the nearest point on it), if a "Bike-friendly" trail isn't at least 95% open to bikes, or if a "Great Walk" isn't one. `render.mjs` lists any labels that overlap, and when.

## Imagery and credit

Colour comes from EOX's 2016 Sentinel-2 cloudless mosaic, which looks natural. Use the 2016 edition only: later ones are not free for commercial use. LINZ's 10 m satellite mosaic lightens the deep shadows, and LINZ aerial photos add fine texture. Commercial use is fine with this credit near the video:

> EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017), CC BY 4.0. Imagery: Toitū Te Whenua LINZ, CC BY 4.0, contains modified Copernicus Sentinel data. Trails © OpenStreetMap contributors.

## Lines

Walking is pastel orange, bikes yellow, 4WD pastel pink. A trail open to several gets its lines side by side, and a trail on a road runs beside it. Roads are white with a thin black outline, on top; residential streets are left out. Colours are in `C` at the top of `render.js`.

4WD tracks are every OpenStreetMap `highway=track` in the area not marked private, closed to vehicles, for forestry, farm or residents only, or set aside for bikes or walkers (ids in `scenes/4wd.json`, fetched 25 December 2026). OpenStreetMap marks Macetown Road as closed to vehicles, but DOC lists it as open to 4WDs with a paid permit, so it is drawn from the same file. A new region needs its own ids. The title font is Libre Caslon Text (SIL Open Font License).

Finished files for the site live in `video/<region>/`: `wide` (1920x1080) and `tall` (900x1500, for phones), each as 60 fps H.264 and a still that matches its first frame.
