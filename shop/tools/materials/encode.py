"""Packs scene.py's renders into what lib/pictures.ts reads: public/materials/<name>-shine.webp
(everything but the ink), <name>-light.webp (light on the ink, halved) and <name>-seen.bin.

  pip install numpy scipy pillow OpenEXR; python3 encode.py <renders folder> <shop/public/materials> paper canvas ...
"""
import os, sys
import numpy as np
import OpenEXR
from PIL import Image
from scipy.ndimage import distance_transform_edt

src, out = sys.argv[1:3]
EXPOSURE, STEP = 0.72, 8                        # one point of the map for every STEP pixels
os.makedirs(out, exist_ok=True)


def read(path):
    c = OpenEXR.File(path).channels()
    return next(iter(c.values())).pixels[..., :3] if len(c) < 3 else np.stack([c[x].pixels for x in 'RGB'], -1)


def save(name, light):
    v = np.clip(light, 0, 1) ** (1 / 2.2) * 255
    v += np.random.default_rng(1).uniform(-0.5, 0.5, v.shape[:2])[..., None]      # hides banding on the smooth wall
    Image.fromarray(np.clip(v + 0.5, 0, 255).astype('uint8')).save(f'{out}/{name}.webp', quality=88, method=6)


for kind in sys.argv[3:]:
    white, black, uv = (read(f'{src}/{kind}/{n}.exr') for n in ('white', 'black', 'uv'))
    save(f'{kind}-shine', black * EXPOSURE)
    save(f'{kind}-light', np.maximum(white - black, 0) * EXPOSURE / 2)
    on = uv[..., 0] > 0.5
    far, near = distance_transform_edt(~on, return_indices=True)
    uv = uv[near[0], near[1]] - 20
    o = STEP // 2
    u, v, m = uv[o::STEP, o::STEP, 0], uv[o::STEP, o::STEP, 1], far[o::STEP, o::STEP] < STEP * 1.5
    print(kind, 'reaches', u.max().round(1), 'x', v.max().round(1), 'cm into the map')
    rows, cols = u.shape
    planes = [np.diff(np.round(p * 200).astype(np.int32), axis=1, prepend=0) for p in (u, v)] + [m.astype(np.int32)]
    np.concatenate([[cols, rows], *[p.ravel() for p in planes]]).astype('<i2').tofile(f'{out}/{kind}-seen.bin')
