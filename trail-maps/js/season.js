// Winter versions of the map. Summer is the ordinary imagery, so it needs nothing from here.
//   Photo:       Copernicus Sentinel-2 from a real clear winter day gives the colour, the snow and the shadows.
//                It is 10 m a pixel, too soft for a close-up print, so the fine texture (roads, trees, rock) is
//                lifted from LINZ's sharper aerial photo of the same place, which was flown in summer.
//   Illustrated: the same day's snow, drawn as a crisp white shape over the land cover.
// The winter tiles are made by tools/build-season.py, which also says which days they come from.
import { fetchRetry, unwrapNet } from './net.js';
import { linzHeights } from './looks.js';

export const SEASONS = ['summer', 'winter'];
export const isWinter = state => state.season === 'winter';
export const WINTER_CREDIT = 'Contains modified Copernicus Sentinel data 2019';

const TILES = new URL('../season/winter/', import.meta.url).href;
const SIDE = 256, GUTTER = 8, MAX = 14;      // as written by build-season.py
const SOFT = 13;                             // the aerial zoom about as soft as Sentinel-2: detail is what's finer than this

const cache = new Map();
function pixels(url, signal) {               // decoded once, shared by the many small tiles cut from it
  if (!cache.has(url)) {
    const p = (async () => {
      const r = await fetchRetry(url);
      if (r.status === 404 || r.status === 204) return null;
      if (!r.ok) throw new Error(`tile ${r.status}`);
      const blob = await r.blob();
      return blob.size ? createImageBitmap(blob) : null;
    })();
    p.catch(() => cache.delete(url));
    cache.set(url, p);
    if (cache.size > 400) cache.delete(cache.keys().next().value);
  }
  return cache.get(url);
}

const canvas = (w, h = w) => new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });

// The part of a winter tile (or its parent, past the deepest zoom) that covers z/x/y, at `size` pixels.
async function winterPart(kind, z, x, y, size) {
  const up = Math.max(0, z - MAX), n = 2 ** up, zz = z - up, px = Math.floor(x / n), py = Math.floor(y / n);
  const bmp = await pixels(`${TILES}${kind}/${zz}/${px}/${py}.webp`);
  if (!bmp) return null;
  const s = SIDE / n, g = canvas(size);
  g.imageSmoothingQuality = 'high';
  // Draw a little more than needed, so the smoothing at the edges sees the neighbouring pixels.
  const k = size / s, m = Math.min(GUTTER, 4);
  g.drawImage(bmp, GUTTER + (x - px * n) * s - m, GUTTER + (y - py * n) * s - m, s + 2 * m, s + 2 * m, -m * k, -m * k, size + 2 * m * k, size + 2 * m * k);
  return g.getImageData(0, 0, size, size).data;
}

// One aerial tile. Where the chosen photo set doesn't reach, the latest aerial is laid underneath.
async function aerialTile(templates, z, x, y) {
  let g = null;
  for (const t of templates) {
    const b = await pixels(t.replace('{z}', z).replace('{x}', x).replace('{y}', y));
    if (!b) continue;
    if (!g) { g = canvas(b.width, b.height); g.drawImage(b, 0, 0); } else {
      g.globalCompositeOperation = 'destination-over';
      g.drawImage(b, 0, 0, g.canvas.width, g.canvas.height);
    }
    const d = g.getImageData(0, 0, g.canvas.width, g.canvas.height).data;
    let whole = true;
    for (let i = 3; i < d.length && whole; i += 4) whole = d[i] === 255;
    if (whole) break;
  }
  return g?.canvas || null;
}

// The soft version of the aerial photo under z/x/y, with its neighbours so there are no seams.
async function softPart(templates, z, x, y, size) {
  const n = 2 ** (z - SOFT), px = Math.floor(x / n), py = Math.floor(y / n), s = SIDE / n, g = canvas(size), k = size / s;
  const ox = (x - px * n) * s, oy = (y - py * n) * s;
  const mosaic = canvas(SIDE + 8);
  await Promise.all([-1, 0, 1].flatMap(i => [-1, 0, 1].map(async j => {
    if ((i < 0 && ox > 4) || (j < 0 && oy > 4) || (i > 0 && ox + s < SIDE - 4) || (j > 0 && oy + s < SIDE - 4)) return;
    const b = await aerialTile(templates, SOFT, px + i, py + j);
    if (b) mosaic.drawImage(b, 4 + i * SIDE, 4 + j * SIDE, SIDE, SIDE);
  })));
  g.imageSmoothingQuality = 'high';
  g.drawImage(mosaic.canvas, ox, oy, s + 8, s + 8, -4 * k, -4 * k, size + 8 * k, size + 8 * k);
  return g.getImageData(0, 0, size, size).data;
}

const luma = (d, i) => 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
const ease = (v, a, b) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const png = async g => ({ data: await (await g.canvas.convertToBlob({ type: 'image/png' })).arrayBuffer() });
let blank;
const nothing = async () => { blank ||= (await png(canvas(1))).data; return { data: blank.slice(0) }; };

async function photoTile(z, x, y, aerial) {
  const sharp = z > SOFT && aerial.length ? await aerialTile(aerial, z, x, y) : null;
  const size = sharp?.width || SIDE;
  const [win, mask, soft] = await Promise.all([
    winterPart('photo', z, x, y, size), winterPart('mask', z, x, y, size), sharp && softPart(aerial, z, x, y, size)]);
  if (!win) return nothing();
  const g = canvas(size), out = g.createImageData(size, size), o = out.data;
  let a = null;
  if (sharp) { const c = canvas(size); c.drawImage(sharp, 0, 0); a = c.getImageData(0, 0, size, size).data; }
  for (let i = 0; i < o.length; i += 4) {
    let k = 1;
    if (a && a[i + 3] && soft[i + 3]) {
      // Snow hides most of the ground's texture, and lakes should stay calm.
      const amount = (1 - 0.72 * mask[i] / 255) * (1 - 0.95 * mask[i + 1] / 255);
      const r = (luma(a, i) + 14) / (luma(soft, i) + 14);
      k = Math.max(0.45, Math.min(1.9, r)) ** amount;
    }
    o[i] = win[i] * k; o[i + 1] = win[i + 1] * k; o[i + 2] = win[i + 2] * k; o[i + 3] = 255;
  }
  g.putImageData(out, 0, 0);
  return png(g);
}

async function snowTile(z, x, y) {
  // 512 px tiles: a print needs four times fewer of them. Up to the deepest zoom that's the four tiles below this one.
  const size = 512, g = canvas(size), deep = z >= MAX;
  const parts = await Promise.all(deep ? [winterPart('mask', z, x, y, size)]
    : [0, 1, 2, 3].map(q => winterPart('mask', z + 1, 2 * x + q % 2, 2 * y + (q >> 1), SIDE)));
  if (parts.every(p => !p || !p.some((v, i) => i % 4 === 0 && v > 60))) return nothing();   // no snow here
  // The mask is smooth, so cutting it at one level gives a clean drawn edge at any size. Its slope is
  // gentler the further it is enlarged, so the cut has to be steeper to stay sharp.
  const half = Math.max(0.02, 0.16 / 2 ** Math.max(0, z - MAX + 2)), side = deep ? size : SIDE;
  parts.forEach((mask, q) => {
    if (!mask) return;
    const out = g.createImageData(side, side), o = out.data;
    for (let i = 0; i < o.length; i += 4) {
      o[i] = 253; o[i + 1] = 254; o[i + 2] = 255;
      o[i + 3] = 255 * ease(mask[i] / 255, 0.5 - half, 0.5 + half);
    }
    g.putImageData(out, (q % 2) * SIDE, (q >> 1) * SIDE);
  });
  // From space, surf, beaches and boats are as white as snow, so none is drawn at sea or within 10 m of its level.
  const heights = await linzHeights(z, x, y, size, size);
  if (heights?.some(h => h < 10)) {
    const all = g.getImageData(0, 0, size, size);
    heights.forEach((h, i) => { if (h < 10) all.data[4 * i + 3] = 0; });
    g.putImageData(all, 0, 0);
  }
  return png(g);
}

let registered = false;
export function registerSeason() {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol('season', async ({ url }) => {
    // season://<photo|snow>/<z>/<x>/<y>@<aerial tile templates, if any>
    const [, kind, z, x, y, aerial] = url.match(/^season:\/\/(\w+)\/(\d+)\/(\d+)\/(\d+)@(.*)$/);
    return kind === 'snow' ? snowTile(+z, +x, +y) : photoTile(+z, +x, +y, aerial ? decodeURIComponent(aerial).split(' ') : []);
  });
}

// Turns a finished style into its winter self. `aerial` is the photos to take fine detail from, best first (null for none).
export function applyWinter(style, { illustrated, aerial, tileSize }) {
  if (illustrated) {
    style.sources.snow = { type: 'raster', tiles: ['season://snow/{z}/{x}/{y}@'], tileSize: tileSize * 2, minzoom: 7, maxzoom: 16 };
    // Above the land cover, below towns, water and the hill shading.
    const at = style.layers.findIndex(l => l.id === 'ill-residential');
    style.layers.splice(at, 0, { id: 'snow', type: 'raster', source: 'snow', paint: { 'raster-fade-duration': 0 } });
    // Hill shading turns white to grey, so a second, thinner coat goes over it: still shaped, but clearly snow.
    const over = style.layers.findIndex(l => l.id === 'hillshade');
    if (over > 0) style.layers.splice(over + 1, 0, { id: 'snow-top', type: 'raster', source: 'snow', paint: { 'raster-opacity': 0.5, 'raster-fade-duration': 0 } });
    const cool = { 'ill-land': '#e6dcc6', 'ill-lc-grass': '#d8dab8', 'ill-lc-wood': '#86a57d' };   // winter grass
    for (const l of style.layers) if (cool[l.id]) l.paint = { ...l.paint, 'fill-color': cool[l.id] };
    return style;
  }
  // MapLibre fills in {z}, {x} and {y} wherever it finds them, so the aerial address goes in encoded.
  const from = aerial ? encodeURIComponent(aerial.map(unwrapNet).join(' ')) : '';
  style.sources.base = { type: 'raster', tiles: [`season://photo/{z}/{x}/{y}@${from}`], tileSize, minzoom: 8, maxzoom: aerial ? 20 : MAX };
  style.layers = style.layers.filter(l => l.id !== 'fill');
  delete style.sources.fill;
  return style;
}
