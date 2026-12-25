#!/usr/bin/env python3
"""Builds the winter imagery the Studio draws with (trail-maps/season/winter/, not kept in git).

    pip install rasterio numpy pillow
    python3 trail-maps/tools/build-season.py                       everything, zooms 8 to 14
    python3 trail-maps/tools/build-season.py --bbox W,S,E,N        just that area (degrees)
    python3 trail-maps/tools/build-season.py --preview out.jpg     one picture of it all, to look for cloud

It reads Copernicus Sentinel-2 straight from the public "sentinel-cogs" bucket: free to use and sell with the
credit "Contains modified Copernicus Sentinel data 2019". The days in DAYS were picked by eye for clear sky, a
full winter snowpack and a sun high enough not to lose the valleys in shadow. For a new region, find its own days.

Two tile sets come out, both with a GUTTER of extra pixels all round so js/season.js can enlarge them seamlessly:
    photo/{z}/{x}/{y}.webp   the ground in winter, toned so snow keeps its detail
    mask/{z}/{x}/{y}.webp    red = snow, green = water (0 to 255)
"""
import argparse, json, math, os, threading
from concurrent.futures import ThreadPoolExecutor
import numpy as np
import rasterio, rasterio.warp
from PIL import Image, ImageFilter
from rasterio.enums import Resampling
from rasterio.transform import from_bounds
from rasterio.vrt import WarpedVRT

BUCKET = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs'
BANDS = ['B04', 'B03', 'B02', 'B08', 'B11']
AREA = (167.58, -45.54, 169.43, -44.36)      # Milford Sound to Wānaka and the foot of Lake Wakatipu, with room for bleed
GRID = ['59GLL', '58GGR', '58GGQ', '59GLK', '58GGS', '59GLM', '58GFR', '58GFQ', '58GFS']
DAYS = {
    'main': ('S2B', '20190830'),             # Queenstown, Wānaka and the lakes: a clear day all over
    'west': ('S2B', '20190902'),             # Milford and Fiordland, three days later, equally clear
    'sep9': ('S2B', '20190909'),             # these two only fill the places the main day had cloud
    'sep14': ('S2A', '20190914'),
}
WEST_EDGE = [                                # west day up to this line (lat, lon), main day beyond it. It reaches east past
    (-45.54, 168.47), (-45.15, 168.585), (-45.05, 168.30),                   # the main day's cloud south of the lake and
    (-44.78, 168.30), (-44.70, 168.73), (-44.36, 168.85),                    # up the Rees, but stays clear of Queenstown,
]                                                                            # where its darker shade would show
WEST_BLEND = 0.06                            # degrees over which one becomes the other
PATCHES = [                                  # (lon, lat, radius km, day): cloud on the main day, or its shadow
                                             # Where two overlap, the day listed first wins
    (168.268, -44.824, 1.5, 'west'), (168.500, -44.863, 1.5, 'west'),        # west of Glenorchy, and the Richardson Mountains
    (168.548, -45.119, 1.8, 'west'),                                         # south of the lake
    (168.890, -44.950, 2.7, 'sep9'), (168.984, -44.947, 2.2, 'sep9'),        # Crown Range, above Arrow Junction and the Kawarau
    (168.782, -44.924, 0.7, 'sep9'), (168.803, -44.906, 0.7, 'sep9'), (168.803, -44.938, 0.7, 'sep9'),   # Coronet Peak to Arrowtown
    (168.763, -44.902, 1.5, 'sep9'),
    (168.588, -45.148, 5.5, 'sep9'), (168.668, -45.087, 0.8, 'sep9'),        # south of the lake
]
BOXES = [                                    # (west, south, east, north, day): the same, for wider stretches
    (168.755, -45.115, 168.870, -45.015, 'sep9'),                            # The Remarkables
    (168.800, -45.540, 169.430, -45.150, 'sep9'),                            # the Nevis and the Garvie Mountains
]
EDGE_KM = 1.2                                # how softly a box's edges blend
ZOOMS, GUTTER, BLOCK = range(8, 15), 8, 6
R = 20037508.342789244
os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', GDAL_HTTP_MAX_RETRY='5', GDAL_HTTP_RETRY_DELAY='1', GDAL_CACHEMAX='900')

local = threading.local()
readers = ThreadPoolExecutor(20)             # one band of one tile each: nearly all waiting on the network


def scene(day, tile, band, level=None):
    """An open dataset for this thread (level: one of its smaller copies), or None if that day has no such tile."""
    cache = local.__dict__.setdefault('open', {})
    key = (day, tile, band, level)
    if key not in cache:
        sat, d = DAYS[day]
        url = f'{BUCKET}/{tile[:2]}/{tile[2]}/{tile[3:]}/{d[:4]}/{int(d[4:6])}/{sat}_{tile}_{d}_1_L2A/{band}.tif'
        try:
            cache[key] = rasterio.open(url) if level is None else rasterio.open(url, overview_level=level)
        except rasterio.errors.RasterioIOError as e:
            if '404' not in str(e):
                raise
            cache[key] = None
    return cache[key]


def merc(lon, lat):
    return R * lon / 180, R * math.asinh(math.tan(math.radians(lat))) / math.pi


def lonlat(x, y):
    return x / R * 180, np.degrees(np.arctan(np.sinh(y / R * math.pi)))


def src_size(band):
    return 20 if band == 'B11' else 10


def read_band(day, tile, band, box, w, h):
    """One band warped into the box, or None where that scene doesn't reach."""
    metres = (box[2] - box[0]) / w * 0.7       # warping ignores the smaller copies unless told which to use
    level = int(math.log2(metres / src_size(band))) - 1
    src = scene(day, tile, band, min(level, 2 if band == 'B11' else 3) if level >= 0 else None)
    if src is None:
        return None
    b = rasterio.warp.transform_bounds(src.crs, 'EPSG:3857', *src.bounds)
    if b[0] >= box[2] or b[2] <= box[0] or b[1] >= box[3] or b[3] <= box[1]:
        return None
    with WarpedVRT(src, crs='EPSG:3857', transform=from_bounds(*box, w, h), width=w, height=h,
                   resampling=Resampling.cubic, src_nodata=0, nodata=0) as v:
        return v.read(1).astype(np.float32)


def read_day(day, box, w, h):
    """Reflectance (bands, h, w) for one day and which pixels it covers."""
    out, have = np.zeros((len(BANDS), h, w), np.float32), np.zeros((h, w), bool)
    for tile in GRID:
        if have.all():
            break
        first = read_band(day, tile, BANDS[0], box, w, h)
        if first is None or not ((first > 0) & ~have).any():
            continue
        rest = [readers.submit(read_band, day, tile, band, box, w, h) for band in BANDS[1:]]
        a = np.stack([first] + [r.result() for r in rest])
        new = (a[:3] > 0).all(0) & ~have
        out[:, new] = a[:, new] / 10000
        have |= new
    return out, have


def ramp(v, a, b):
    t = np.clip((v - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def open_water(green, nir):
    return np.clip((green - nir) / (green + nir + 1e-4) / 0.2, 0, 1) * np.clip((0.06 - nir) / 0.02, 0, 1)


def ground(box, w, h):
    """The chosen days joined into one picture, and where there is any."""
    xs = np.linspace(box[0], box[2], w, endpoint=False) + (box[2] - box[0]) / w / 2
    ys = np.linspace(box[3], box[1], h, endpoint=False) - (box[3] - box[1]) / h / 2
    lon, lat = lonlat(xs, 0)[0], lonlat(0, ys)[1]
    edge = np.interp(lat, *zip(*WEST_EDGE))[:, None]
    main = ramp(lon[None], edge - WEST_BLEND, edge)
    out, weight = np.zeros((len(BANDS), h, w), np.float32), np.zeros((h, w), np.float32)

    def add(day, k):
        if k.max() <= 0:
            return
        a, have = read_day(day, box, w, h)
        k = k * have
        out[:] += a * k
        weight[:] += k
    patches = {}
    for plon, plat, km, day in PATCHES:
        dist = np.hypot((lon[None] - plon) * 111.32 * math.cos(math.radians(plat)), (lat[:, None] - plat) * 111.2)
        patches[day] = np.maximum(patches.get(day, 0), 1 - ramp(dist, km, km * 1.35))
    for west, south, east, north, day in BOXES:
        km = 111.32 * math.cos(math.radians((south + north) / 2))
        inside = np.minimum(np.minimum(lon[None] - west, east - lon[None]) * km,
                            np.minimum(lat[:, None] - south, north - lat[:, None]) * 111.2)
        patches[day] = np.maximum(patches.get(day, 0), ramp(inside, -EDGE_KM, 0))
    left = main.copy()
    if max(k.max() for k in patches.values()) > 0:      # lakes change colour from day to day, so patches stop at the shore
        a, _ = read_day('main', box, w, h)
        shore = 1 - open_water(a[1], a[3])
        patches = {day: k * shore for day, k in patches.items()}
    for day, k in patches.items():
        add(day, left * k)
        left = left * (1 - k)
    add('main', left)
    add('west', 1 - main)
    gap = weight < 0.02                      # a day's swath ended here: any day will do
    for day in DAYS:
        if gap.any():
            a, have = read_day(day, box, w, h)
            fill = gap & have
            out[:, fill], weight[fill] = a[:, fill], 1
            gap &= ~fill
    return out / np.maximum(weight, 1e-3), weight > 0


def tone(r):
    """Reflectance to screen colour. A long shoulder, so sunlit snow isn't one flat white."""
    x = np.clip(r - 0.003, 0, None) * 2.75
    y = np.clip(x / (1 + x * 0.62) / 1.27, 0, 1)
    return np.where(y < 0.0031308, 12.92 * y, 1.055 * np.power(np.maximum(y, 1e-6), 1 / 2.4) - 0.055)


def picture(a):
    """Two uint8 images from reflectance: the winter photo and the snow/water mask."""
    red, green, blue, nir, swir = a
    ndsi = (green - swir) / (green + swir + 1e-4)
    snow = np.clip((ndsi - 0.25) / 0.3, 0, 1) * np.clip((green - 0.09) / 0.10, 0, 1)
    water = open_water(green, nir) * (1 - snow)
    # Beside bright snow the satellite's own haze correction takes out too much blue, leaving a mustard rim. Put it back.
    blue = np.maximum(blue, np.where(snow < 0.5, 0.74 * green, 0))
    # The same correction drives deep shade to pure navy. Ease dark land (not lakes) towards a neutral, slightly lifted shade.
    light = 0.3 * red + 0.59 * green + 0.11 * blue
    deep = 0.55 * (1 - ramp(light, 0.012, 0.055)) * (1 - water) * (1 - snow)
    red, green, blue = (c + (light * t + 0.004 - c) * deep for c, t in ((red, 0.93), (green, 1.06), (blue, 0.98)))
    # Winter haze leaves bare ground slightly purple: ease it back towards tussock.
    bare = 1 - snow
    rgb = np.stack([tone(red), tone(green * (1 + 0.07 * bare)), tone(blue * (1 - 0.05 * bare))])
    mask = np.stack([snow, water, np.zeros_like(snow)])
    return [Image.fromarray((np.clip(x, 0, 1) * 255 + 0.5).astype(np.uint8).transpose(1, 2, 0)) for x in (rgb, mask)]


def tiles_of(bbox, z):
    n = 2 ** z
    (x0, y1), (x1, y0) = merc(bbox[0], bbox[1]), merc(bbox[2], bbox[3])
    f = lambda x: int((x + R) / (2 * R) * n)
    g = lambda y: int((R - y) / (2 * R) * n)
    return f(x0), g(y0), f(x1), g(y1)


def block(z, bx, by, bw, bh, out):
    s, px = 2 * R / 2 ** z, 2 * R / 2 ** z / 256
    west, north = -R + bx * s - GUTTER * px, R - by * s + GUTTER * px
    w, h = bw * 256 + 2 * GUTTER, bh * 256 + 2 * GUTTER
    a, have = ground((west, north - h * px, west + w * px, north), w, h)
    if not have.any():
        return 0
    photo, mask = picture(a)
    mask = mask.filter(ImageFilter.GaussianBlur(0.8))
    side = 256 + 2 * GUTTER
    for i in range(bw):
        for j in range(bh):
            cut = (i * 256, j * 256, i * 256 + side, j * 256 + side)
            for name, im, opts in (('photo', photo, {'quality': 92}), ('mask', mask, {'quality': 90})):
                p = os.path.join(out, name, str(z), str(bx + i))
                os.makedirs(p, exist_ok=True)
                im.crop(cut).save(os.path.join(p, f'{by + j}.webp'), method=2, **opts)
    return bw * bh


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--bbox', type=lambda s: tuple(map(float, s.split(','))), default=AREA)
    ap.add_argument('--out', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '../season/winter'))
    ap.add_argument('--preview')
    ap.add_argument('--threads', type=int, default=5)
    o = ap.parse_args()
    if o.preview:
        (x0, y0), (x1, y1) = merc(*o.bbox[:2]), merc(*o.bbox[2:])
        w = 1800
        a, _ = ground((x0, y0, x1, y1), w, round(w * (y1 - y0) / (x1 - x0)))
        picture(a)[0].save(o.preview, quality=92)
        raise SystemExit
    jobs = []
    for z in ZOOMS:
        x0, y0, x1, y1 = tiles_of(o.bbox, z)
        jobs += [(z, x, y, min(BLOCK, x1 - x + 1), min(BLOCK, y1 - y + 1), o.out) for x in range(x0, x1 + 1, BLOCK) for y in range(y0, y1 + 1, BLOCK)]
    done = 0
    area = os.path.join(o.out, 'area.json')       # written last: shop/tools/render.cjs won't draw winter without it
    whole = o.bbox
    if os.path.exists(area):
        with open(area) as f:
            old = json.load(f)['bbox']
        if old[0] <= whole[0] and old[1] <= whole[1] and old[2] >= whole[2] and old[3] >= whole[3]:
            whole = old                          # only redoing part of it
        os.remove(area)
    with ThreadPoolExecutor(o.threads) as ex:
        for i, n in enumerate(ex.map(lambda j: block(*j), jobs), 1):
            done += n
            if i % 20 == 0 or i == len(jobs):
                print(f'{i}/{len(jobs)} blocks, {done} tiles', flush=True)
    with open(area, 'w') as f:
        json.dump({'bbox': whole}, f)
