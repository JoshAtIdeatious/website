// Map "looks": stylised renderings of the imagery and vectors.
import { fetchRetry, unwrapNet } from './net.js';
import { blendTile, registerBlend } from './blend.js';
//  - illustrated: LINZ vector land cover instead of the photo (crisp at any size)
//  - poster:      the photo simplified into flat map colours (keeps seasonal snow)
//  - watercolour: the photo as pastel washes, pigment-pooled edges, paper grain
// Raster effects run per tile through a custom `fx://` protocol. Texture is keyed to
// world pixel position, so tiles join seamlessly and prints match the screen.

export const LOOKS = {
  photo: { label: 'Photo' },
  illustrated: { label: 'Illustrated' },
  poster: { label: 'Posterised photo' },
  watercolour: { label: 'Watercolour' },
};

export const PAPER = '#f4ecdc';
export const INK = '#3d3428';

// ---- Tile effects ----------------------------------------------------------------

let registered = false;
let fxKey = '';
export function setFxKey(k) { fxKey = k; }

// Sea mask from LINZ elevation: the sea is exactly 0 m (or just below), lakes sit at
// their real height. Only valid inside NZ (elsewhere the DEM is 0 everywhere).
function tileLonLat(z, x, y) {
  const n = 2 ** z, lon = x / n * 360 - 180;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
  return [lon, lat];
}
// LINZ's height in metres for each pixel of a tile (NaN where it has none), or null.
export async function linzHeights(z, x, y, w, h, signal) {
  const [w0, n0] = tileLonLat(z, x, y), [e0, s0] = tileLonLat(z, x + 1, y + 1);
  const inNZ = e0 > 165 && w0 < 179.5 && n0 > -48.5 && s0 < -33.5;   // not the Chathams: the DEM leaves them out
  if (!inNZ || !fxKey) return null;
  const dz = Math.max(0, z - 15), zz = z - dz, n = 2 ** dz;
  const px = Math.floor(x / n), py = Math.floor(y / n);
  try {
    const r = await fetchRetry(`https://basemaps.linz.govt.nz/v1/tiles/elevation/WebMercatorQuad/${zz}/${px}/${py}.png?pipeline=terrain-rgb&api=${fxKey}`, { signal });
    if (!r.ok) return null;
    const bmp = await createImageBitmap(await r.blob());
    const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = false;
    const sw = bmp.width / n, sh = bmp.height / n;
    g.drawImage(bmp, (x - px * n) * sw, (y - py * n) * sh, sw, sh, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, el = new Float32Array(w * h);
    for (let i = 0, p = 0; p < el.length; i += 4, p++) el[p] = d[i + 3] ? -10000 + (d[i] * 65536 + d[i + 1] * 256 + d[i + 2]) * 0.1 : NaN;
    return el;
  } catch { return null; }
}
async function seaMask(...tile) {
  const el = await linzHeights(...tile);
  if (!el?.some(h => h <= 0.05)) return null;
  return Uint8Array.from(el, h => h <= 0.05 ? 1 : 0);
}

export function registerFx() {
  if (registered) return;
  registered = true;
  registerFade();
  registerBlend(emptyTile);
  registerHills();
  maplibregl.addProtocol('fx', async (params, abort) => {
    // fx://<mode>/<strength>/<z>/<x>/<y>@<real tile url>
    const m = params.url.match(/^fx:\/\/(\w+)\/([\d.]+)\/(\d+)\/(\d+)\/(\d+)@(.+)$/);
    if (!m) throw new Error('bad fx url');
    const [, mode, strength, z, x, y, src] = m;
    let srcBlob;                                     // or an ImageBitmap, from a blended tile
    if (src.startsWith('blend://')) srcBlob = await blendTile(src, abort.signal);
    else {
      const res = await fetchRetry(unwrapNet(src), { signal: abort.signal });
      if (!res.ok) throw new Error(`tile ${res.status}`);
      if (res.status !== 204) srcBlob = await res.blob();
    }
    const empty = !srcBlob || srcBlob.size === 0;
    const seaMode = mode.startsWith('sea_');
    if (empty && !seaMode) return { data: await emptyTile() };   // no imagery here
    const bmp = empty ? null : await createImageBitmap(srcBlob);
    const c = new OffscreenCanvas(bmp?.width || 256, bmp?.height || 256);
    const g = c.getContext('2d', { willReadFrequently: true });
    if (bmp) g.drawImage(bmp, 0, 0);
    const im = g.getImageData(0, 0, c.width, c.height);
    if (seaMode) {
      const sea = await naturalSea(+z, +x, +y, c.width, c.height);
      const patched = bmp && /eox\.at/.test(src) && await patchFiordland(im, +z, +x, +y, sea?.alpha, abort.signal);
      if (!sea && !patched) { if (empty) return { data: await emptyTile() }; return { data: srcBlob instanceof Blob ? await srcBlob.arrayBuffer() : srcBlob }; }
      if (sea) paintSea(im, { z: +z, x: +x, y: +y, k: parseFloat(strength), colour: mode.slice(4), ...sea });
    } else {
      const ctx = { z: +z, x: +x, y: +y, k: parseFloat(strength), sea: await seaMask(+z, +x, +y, c.width, c.height, abort.signal) };
      if (mode === 'poster') poster(im, ctx);
      else if (mode === 'watercolour') watercolour(im, ctx);
    }
    g.putImageData(im, 0, 0);
    const blob = await c.convertToBlob({ type: 'image/png' });
    return { data: await blob.arrayBuffer() };
  });
}

// ---- Soft joins ----------------------------------------------------------------------
// Where a LINZ set stops part way across a sheet, fade it out over some kilometres instead of
// leaving a hard edge against the photos that fill the gap. fade = { from, to, km }: two
// [lon, lat] points along a straight edge, with the set on the right-hand side going from one to the other.
// For an edge that isn't straight, fade = { area, km }: the corners of a shape drawn just inside the
// set. Run it well past the sheet on the sides where the set carries on.
export const fadeTiles = (tiles, { from, to, area, km }) => tiles.map(t => `fade://${[...(area ? area.flat() : [...from, ...to]), km].join(',')}/{z}/{x}/{y}@${t}`);

// How many km inside the faded set a point is (negative = outside), for the numbers in a fade:// address.
function fadeDepth(p) {
  let mid = 0;
  for (let i = 1; i < p.length; i += 2) mid += p[i];
  const kx = 111.32 * Math.cos(mid / (p.length / 2) * Math.PI / 180), ky = 111.32;
  if (p.length === 4) {
    const dx = (p[2] - p[0]) * kx, dy = (p[3] - p[1]) * ky, d = Math.hypot(dx, dy);
    return (lon, lat) => ((p[3] - lat) * ky * dx - (p[2] - lon) * kx * dy) / d;
  }
  const c = [];
  for (let i = 0; i < p.length; i += 2) c.push([p[i] * kx, p[i + 1] * ky]);
  return (lon, lat) => {
    const X = lon * kx, Y = lat * ky;
    let best = Infinity, inside = false;
    for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
      const [ax, ay] = c[i], [bx, by] = c[j], dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((X - ax) * dx + (Y - ay) * dy) / (dx * dx + dy * dy)));
      best = Math.min(best, Math.hypot(X - ax - t * dx, Y - ay - t * dy));
      if (ay > Y !== by > Y && X < ax + (Y - ay) / dy * dx) inside = !inside;
    }
    return inside ? best : -best;
  };
}
function registerFade() {
  maplibregl.addProtocol('fade', async (params, abort) => {
    const m = params.url.match(/^fade:\/\/([-\d.,]+)\/(\d+)\/(\d+)\/(\d+)@(.+)$/);
    if (!m) throw new Error('bad fade url');
    const shape = m[1].split(',').map(Number), km = shape.pop(), [z, x, y] = [+m[2], +m[3], +m[4]];
    const depth = fadeDepth(shape), [w, n] = tileLonLat(z, x, y), [e, s] = tileLonLat(z, x + 1, y + 1);
    const mid = depth((w + e) / 2, (n + s) / 2), reach = Math.hypot((e - w) * 111.32 * Math.cos(n * Math.PI / 180), (n - s) * 111.32) / 2 * 1.02;
    if (mid + reach <= 0) return { data: await emptyTile() };
    const res = await fetchRetry(unwrapNet(m[5]), { signal: abort.signal });
    if (!res.ok) throw new Error(`tile ${res.status}`);
    const blob = await res.blob();
    if (res.status === 204 || !blob.size) return { data: await emptyTile() };
    if (mid - reach >= km) return { data: await blob.arrayBuffer() };
    const bmp = await createImageBitmap(blob), c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d');
    g.drawImage(bmp, 0, 0);
    const im = g.getImageData(0, 0, c.width, c.height);
    // Depth changes smoothly, so it is measured every 1/16 of a tile and filled in between.
    const N = 16, grid = [];
    for (let j = 0; j <= N; j++) for (let k = 0; k <= N; k++) grid.push(depth(w + (e - w) * k / N, n + (s - n) * j / N));
    for (let j = 0, i = 3; j < c.height; j++) {
      const v = (j + 0.5) / c.height * N, r = Math.floor(v), fv = v - r;
      for (let k = 0; k < c.width; k++, i += 4) {
        const u = (k + 0.5) / c.width * N, q = Math.floor(u), fu = u - q, o = r * (N + 1) + q;
        const d = (grid[o] * (1 - fu) + grid[o + 1] * fu) * (1 - fv) + (grid[o + N + 1] * (1 - fu) + grid[o + N + 2] * fu) * fv;
        const t = Math.min(1, Math.max(0, d / km));
        im.data[i] *= t * t * (3 - 2 * t);
      }
    }
    g.putImageData(im, 0, 0);
    return { data: await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer() };
  });
}

// ---- Even hills ----------------------------------------------------------------------
// Elevation for the illustrated look: AWS's open Terrain Tiles, which hold LINZ's single 8 m survey of the whole country
// (CC BY 4.0, covered by the LINZ credit). LINZ's own tiles join detailed surveys to coarse ones, and up close the joins
// print as straight dark lines. AWS's are wrong in the fiords though, with sea floor and false hills in the water, so
// ground below 20 m is LINZ's, changing smoothly to AWS's by 100 m. Finer than zoom 14 AWS's only repeat themselves.
export const HILLS = { type: 'raster-dem', tiles: ['hills://{z}/{x}/{y}'], maxzoom: 14, encoding: 'terrarium' };
function registerHills() {
  maplibregl.addProtocol('hills', async (params, abort) => {
    const res = await fetchRetry(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${params.url.slice(8)}.png`, { signal: abort.signal });
    if (!res.ok) throw new Error(`tile ${res.status}`);
    const blob = await res.blob(), bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const im = g.getImageData(0, 0, c.width, c.height), d = im.data;
    const height = i => d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768;
    let low = false;
    for (let i = 0; i < d.length && !low; i += 4) low = height(i) < 150;
    if (!low) return { data: await blob.arrayBuffer() };   // nowhere near the sea
    const [z, x, y] = params.url.slice(8).split('/').map(Number), linz = await linzHeights(z, x, y, c.width, c.height, abort.signal);
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      const l = linz?.[p] ?? NaN, t = Number.isNaN(l) ? 1 : Math.min(1, Math.max(0, (l - 20) / 80)), k = t * t * (3 - 2 * t);
      const v = Math.max(0, k === 1 ? height(i) : l * (1 - k) + height(i) * k) + 32768;
      d[i] = v >> 8; d[i + 1] = v & 255; d[i + 2] = (v % 1) * 256;
    }
    g.putImageData(im, 0, 0);
    return { data: await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer() };
  });
}

// ---- Natural sea ---------------------------------------------------------------------
// LINZ's aerial basemap fills the sea with shaded depth, and satellite mosaics show
// shallows and silt plumes. This repaints it as calm, even ocean: deep blue, a touch
// lighter inshore, faint world-anchored texture. The coastline comes from LINZ elevation
// (sea = 0 m), looked at with a tile of context on every side so tiles join seamlessly.
export const SEA_DEFAULT = '#0f3552';
const SEA_ZONE = [160, -56, 190, -28];                 // lon 0..360: where the DEM's 0 m means sea
const NO_DEM = [                                       // islands the DEM leaves out: trust the photo there
  [183, -44.7, 184.2, -43.3],                          // Chatham Islands
  [165.5, -51.1, 166.6, -50.3], [168.8, -52.8, 169.4, -52.3],   // Auckland, Campbell
  [178.3, -49.9, 179.3, -47.6], [181.3, -31.6, 182.6, -29],     // Bounty/Antipodes, Kermadecs
  [166.4, -48.2, 166.8, -47.9], [171.9, -34.3, 172.4, -34],     // Snares, Three Kings
];
const demCache = new Map();
function demSea(z, x, y) {                             // 256×256, 1 = sea; null if unavailable
  const n = 2 ** z;
  if (y < 0 || y >= n) return Promise.resolve(null);
  x = ((x % n) + n) % n;
  const key = `${z}/${x}/${y}`;
  if (demCache.has(key)) return demCache.get(key);
  const p = (async () => {
    const r = await fetch(`https://basemaps.linz.govt.nz/v1/tiles/elevation/WebMercatorQuad/${z}/${x}/${y}.png?pipeline=terrain-rgb&api=${fxKey}`);
    if (!r.ok) throw new Error(r.status);
    const bmp = await createImageBitmap(await r.blob());
    const c = new OffscreenCanvas(256, 256), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, 256, 256);
    const d = g.getImageData(0, 0, 256, 256).data, m = new Uint8Array(65536);
    for (let i = 0, q = 0; q < m.length; i += 4, q++) {
      m[q] = d[i + 3] > 0 && -10000 + (d[i] * 65536 + d[i + 1] * 256 + d[i + 2]) * 0.1 <= 0.05 ? 1 : 0;
    }
    return m;
  })().catch(() => { demCache.delete(key); return null; });
  demCache.set(key, p);
  if (demCache.size > 600) demCache.delete(demCache.keys().next().value);
  return p;
}
function box1(a, w, h, r) {                            // separable box blur, single channel
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) { s += a[y * w + i]; n++; }
    t[y * w + x] = s / n;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let i = Math.max(0, y - r); i <= Math.min(h - 1, y + r); i++) { s += t[i * w + x]; n++; }
    o[y * w + x] = s / n;
  }
  return o;
}
const inBox = (lon, lat, b) => lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];
async function naturalSea(z, x, y, w, h) {
  if (!fxKey) return null;
  const [w0, n0] = tileLonLat(z, x, y), [e0, s0] = tileLonLat(z, x + 1, y + 1);
  const lon = ((w0 + e0) / 2 + 360) % 360, lat = (n0 + s0) / 2;
  if (!inBox(lon, lat, SEA_ZONE)) return null;
  const lw = (w0 + 360) % 360, le = lw + (e0 - w0);
  const trustPhoto = NO_DEM.some(b => le >= b[0] && lw <= b[2] && n0 >= b[1] && s0 <= b[3]);
  const zz = Math.min(z, 15), dz = z - zz, sub = 2 ** dz;
  const cx = Math.floor(x / sub), cy = Math.floor(y / sub);
  const tiles = await Promise.all([-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => demSea(zz, cx + dx, cy + dy))));
  if (!tiles[4]) return null;
  if (!tiles.some(t => !t || t.includes(1))) return null;   // inland: skip the pixel work below, which would find nothing
  const M = new Float32Array(768 * 768);               // 3×3 tiles of context, 1 = sea
  tiles.forEach((t, i) => {
    const ox = (i % 3) * 256, oy = Math.floor(i / 3) * 256;
    for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++) M[(oy + r) * 768 + ox + c] = t ? t[r * 256 + c] : 1;
  });
  // Inshore glow: land fraction nearby, on a coarse grid (8 DEM px per cell).
  const G = 96, L = new Float32Array(G * G);
  for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) {
    let s = 0;
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) s += 1 - M[(gy * 8 + r) * 768 + gx * 8 + c];
    L[gy * G + gx] = s / 64;
  }
  const near = box1(box1(L, G, G, 3), G, G, 3);
  const band = box1(M, 768, 768, 2);                   // coast ± 2 DEM px, where the photo gets a say
  // Where in the 3×3 block this tile sits (a sub-rectangle when z > 15).
  const fx0 = 256 + (x - cx * sub) * 256 / sub, fy0 = 256 + (y - cy * sub) * 256 / sub, span = 256 / sub;
  const alpha = new Float32Array(w * h), glow = new Float32Array(w * h), coast = new Float32Array(w * h);
  const bil = (A, W, u, v) => {
    const x0 = Math.max(0, Math.min(W - 2, Math.floor(u))), y0 = Math.max(0, Math.min(W - 2, Math.floor(v)));
    const fx = Math.min(1, Math.max(0, u - x0)), fy = Math.min(1, Math.max(0, v - y0));
    const a = A[y0 * W + x0], b = A[y0 * W + x0 + 1], c = A[(y0 + 1) * W + x0], d = A[(y0 + 1) * W + x0 + 1];
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
  let any = false;
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const u = fx0 + (c + 0.5) / w * span - 0.5, v = fy0 + (r + 0.5) / h * span - 0.5;
    const a = bil(M, 768, u, v);
    const s = Math.max(0, Math.min(1, (a - 0.25) / 0.5));
    alpha[r * w + c] = s * s * (3 - 2 * s);
    coast[r * w + c] = bil(band, 768, u, v);
    if (coast[r * w + c] > 0) any = true;
    glow[r * w + c] = Math.min(1, bil(near, G, (u + 0.5) / 8 - 0.5, (v + 0.5) / 8 - 0.5) * 2.6);
  }
  return any ? { alpha, glow, coast, trustPhoto } : null;
}
// ---- Fiordland cloud patch (EOX 2016) ------------------------------------------------------
// EOX's 2016 mosaic covers the outer Fiordland coast with a cloudier pass, and its edge
// shows as a line from Milford Sound south. West of that line, swap in LINZ aerial imagery,
// recoloured to EOX's tones (per-channel fit over clean Fiordland forest where both overlap),
// faded in over 8 km so there's no new seam. Land only: the sea is painted afterwards.
const FIORD_EDGE = [[168.34, -43.93], [167.94, -44.33], [167.56, -44.72], [167.2, -45.19],
  [167.02, -45.58], [166.95, -45.92], [166.91, -46.3], [166.91, -46.7]];   // north → south
const FIORD_BOX = [166.2, -46.8, 168.4, -43.9];
const FIORD_FADE_KM = 8;
const LINZ_TO_EOX = [[0.701, 0.671, 0.635], [0.7, 6.7, 23.7]];          // gain, offset per channel
// Other EOX trouble spots (cloud-pass patchwork), as polygons faded in over FADE km inside.
// North-west South Island: Kahurangi, Buller and the Victoria / Lewis Pass ranges.
const PATCH_AREAS = [
  { fade: 10, poly: [[171.9, -40.45], [172.75, -40.5], [172.95, -41.2], [172.9, -41.9], [172.6, -42.55],
    [171.95, -42.6], [171.35, -42.05], [171.4, -41.6], [171.85, -41.2]] },
];
const KX = 111.2 * Math.cos(42 * Math.PI / 180), KY = 111.2;
function insideKm(poly, lon, lat) {               // signed distance into the polygon (negative = outside)
  let inside = false, best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [x1, y1] = poly[j], [x2, y2] = poly[i];
    if ((y2 > lat) !== (y1 > lat) && lon < (x1 - x2) * (lat - y2) / (y1 - y2) + x2) inside = !inside;
    const ax = (lon - x1) * KX, ay = (lat - y1) * KY, bx = (x2 - x1) * KX, by = (y2 - y1) * KY;
    const t = Math.max(0, Math.min(1, (ax * bx + ay * by) / (bx * bx + by * by)));
    best = Math.min(best, Math.hypot(ax - t * bx, ay - t * by));
  }
  return inside ? best : -best;
}

async function patchFiordland(im, z, x, y, seaAlpha, signal) {
  const [w0, n0] = tileLonLat(z, x, y), [e0, s0] = tileLonLat(z, x + 1, y + 1);
  if (!fxKey) return false;
  const kx = 111.2 * Math.cos(45 * Math.PI / 180), ky = 111.2;
  const westKm = (lon, lat) => {             // distance west of the edge (negative = east)
    let best = Infinity, sign = 0;
    for (let i = 1; i < FIORD_EDGE.length; i++) {
      const [x1, y1] = FIORD_EDGE[i - 1], [x2, y2] = FIORD_EDGE[i];
      const ax = (lon - x1) * kx, ay = (lat - y1) * ky, bx = (x2 - x1) * kx, by = (y2 - y1) * ky;
      const t = Math.max(0, Math.min(1, (ax * bx + ay * by) / (bx * bx + by * by)));
      const d = Math.hypot(ax - t * bx, ay - t * by);
      if (d < best) { best = d; sign = Math.sign(bx * ay - by * ax); }
    }
    return -best * sign;
  };
  const inFiord = !(e0 < FIORD_BOX[0] || w0 > FIORD_BOX[2] || n0 < FIORD_BOX[1] || s0 > FIORD_BOX[3])
    && Math.max(westKm(w0, n0), westKm(w0, s0), westKm(e0, n0), westKm(e0, s0)) > 0;
  const areas = PATCH_AREAS.filter(A => {
    const xs = A.poly.map(q => q[0]), ys = A.poly.map(q => q[1]);
    return !(e0 < Math.min(...xs) || w0 > Math.max(...xs) || n0 < Math.min(...ys) || s0 > Math.max(...ys));
  });
  if (!inFiord && !areas.length) return false;
  const weight = (lon, lat) => {
    let s = inFiord ? westKm(lon, lat) / FIORD_FADE_KM : 0;
    for (const A of areas) s = Math.max(s, insideKm(A.poly, lon, lat) / A.fade);
    return s;
  };
  const r = await fetch(`https://basemaps.linz.govt.nz/v1/tiles/aerial/WebMercatorQuad/${z}/${x}/${y}.webp?api=${fxKey}`, { signal }).catch(() => null);
  if (!r?.ok || r.status === 204) return false;
  const bmp = await createImageBitmap(await r.blob()).catch(() => null);
  if (!bmp) return false;
  const c = new OffscreenCanvas(im.width, im.height), g = c.getContext('2d', { willReadFrequently: true });
  const w = im.width, h = im.height, n = 2 ** z;
  g.drawImage(bmp, 0, 0, w, h);
  const L = g.getImageData(0, 0, w, h).data, d = im.data;
  const [gain, off] = LINZ_TO_EOX;
  for (let row = 0; row < h; row++) {
    const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + (row + 0.5) / h) / n))) * 180 / Math.PI;
    for (let col = 0; col < w; col++) {
      const lon = (x + (col + 0.5) / w) / n * 360 - 180;
      let s = weight(lon, lat);
      if (s <= 0) continue;
      s = Math.min(1, s); s = s * s * (3 - 2 * s);
      const p = row * w + col, i = p * 4;
      if (seaAlpha) s *= 1 - seaAlpha[p];
      if (!s || !L[i + 3]) continue;
      for (let ch = 0; ch < 3; ch++) d[i + ch] = d[i + ch] * (1 - s) + (L[i + ch] * gain[ch] + off[ch]) * s;
    }
  }
  return true;
}

const rgbOf = hx => [0, 2, 4].map(i => parseInt(hx.replace('#', '').slice(i, i + 2), 16));
function paintSea(im, { x, y, k, colour, alpha, glow, coast, trustPhoto }) {
  const w = im.width, h = im.height, d = im.data;
  const deep = rgbOf(/^[0-9a-f]{6}$/i.test(colour) ? colour : SEA_DEFAULT);
  const shallow = deep.map((v, i) => v + ([70, 150, 165][i] - v) * 0.45);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const p = r * w + c, i = p * 4;
    let a = alpha[p];
    if (!coast[p]) continue;
    const R = d[i], B = d[i + 2], hasPhoto = d[i + 3] > 0;
    const water = Math.max(0, Math.min(1, (B - R - 8) / 16));        // blue-dominant: looks like water
    // Where the DEM can't be trusted (outer islands), only replace pixels that look like water.
    if (trustPhoto && hasPhoto) a *= water;
    // Hug the shore: right at the coast, pixels the photo shows as water count as sea too.
    else if (hasPhoto && a < 1) a = Math.max(a, water * Math.min(1, coast[p] * 4));
    if (!a) continue;
    const wx = x * w + c, wy = y * h + r;
    const n = valueNoise(wx, wy, 110, 21) * 0.6 + valueNoise(wx, wy, 27, 5) * 0.4;
    const t = glow[p] * k, shade = 0.965 + n * 0.07;
    for (let ch = 0; ch < 3; ch++) {
      const sea = (deep[ch] + (shallow[ch] - deep[ch]) * t) * shade;
      d[i + ch] = hasPhoto ? d[i + ch] * (1 - a) + sea * a : sea;
    }
    d[i + 3] = hasPhoto ? d[i + 3] : Math.round(a * 255);
  }
}

let emptyPng = null;
async function emptyTile() {
  if (!emptyPng) {
    const c = new OffscreenCanvas(1, 1);
    c.getContext('2d');                                // convertToBlob throws on a canvas that never had a context
    emptyPng = await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer();
  }
  return emptyPng.slice(0);
}

export function fxTiles(tiles, mode, strength) {
  if (mode !== 'poster' && mode !== 'watercolour' && !mode.startsWith('sea_')) return tiles;
  return tiles.map(t => `fx://${mode}/${strength}/{z}/{x}/{y}@${t}`);
}

// Box blur (separable, edge-clamped) on an RGB float buffer.
function blur(src, w, h, r) {
  if (r < 1) return src;
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  const pass = (a, b, horiz) => {
    for (let j = 0; j < (horiz ? h : w); j++) {
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        const at = i => { const ii = Math.max(0, Math.min((horiz ? w : h) - 1, i)); return horiz ? (j * w + ii) * 3 + c : (ii * w + j) * 3 + c; };
        for (let i = -r; i <= r; i++) acc += a[at(i)];
        for (let i = 0; i < (horiz ? w : h); i++) {
          b[horiz ? (j * w + i) * 3 + c : (i * w + j) * 3 + c] = acc / (2 * r + 1);
          acc += a[at(i + r + 1)] - a[at(i - r)];
        }
      }
    }
  };
  pass(src, tmp, true); pass(tmp, out, false);
  return out;
}

function toFloat(im) {
  const d = im.data, f = new Float32Array(im.width * im.height * 3);
  for (let i = 0, j = 0; i < d.length; i += 4, j += 3) { f[j] = d[i]; f[j + 1] = d[i + 1]; f[j + 2] = d[i + 2]; }
  return f;
}

// Deterministic noise keyed to world pixel position at this zoom (seamless across tiles).
function hash(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function valueNoise(x, y, scale, s) {
  const gx = Math.floor(x / scale), gy = Math.floor(y / scale);
  const fx = x / scale - gx, fy = y / scale - gy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash(gx, gy, s), b = hash(gx + 1, gy, s), c = hash(gx, gy + 1, s), d = hash(gx + 1, gy + 1, s);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

// ---- Posterised photo: classify every pixel into a small map palette -------------
// Rules on hue / saturation / brightness rather than raw colour, so shadowed slopes
// keep their land-cover colour instead of turning grey (hillshade adds the relief back).
const PAL = {
  snow: [255, 255, 255], water: [126, 178, 214], forest: [86, 128, 78], scrub: [140, 168, 104],
  pasture: [172, 202, 132], tussock: [228, 212, 166], rock: [196, 190, 182], built: [221, 212, 201],
};
const KEYS = Object.keys(PAL);

// Colour keys for the printed legend.
const hex = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
export const LEGEND_KEYS = {
  illustrated: [
    ['Forest', '#8fb27e'], ['Grass & farmland', '#d9e4b4'], ['Tussock & open land', '#ece4cf'],
    ['Scree, rock & shingle', '#d4cec6'], ['Permanent snow & ice', '#ffffff'], ['Wetland', '#c6dbbf'],
    ['Water', '#a9cfe8'], ['Built-up', '#e3d9cc'],
  ],
  poster: [
    ['Snow & ice', hex(PAL.snow)], ['Forest', hex(PAL.forest)], ['Scrub', hex(PAL.scrub)], ['Pasture', hex(PAL.pasture)],
    ['Tussock & dry grass', hex(PAL.tussock)], ['Rock & scree', hex(PAL.rock)], ['Built-up', hex(PAL.built)], ['Water', hex(PAL.water)],
  ],
};
function classify(r, g, b) {
  b = Math.min(b, (r + g) / 2 + 4);          // remove the blue cast of shadows (water comes from LINZ vectors)
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const lum = 0.3 * r + 0.59 * g + 0.11 * b;
  const sat = max ? (max - min) / max : 0;
  if (lum > 196 && sat < 0.14) return 0;                                    // snow / ice
  if (g >= r && g >= b - 4) {                                                // greens
    if (lum < 62) return 2;                                                  // dark forest
    if (sat > 0.22 && lum < 110) return 3;                                   // scrub
    return 4;                                                                // pasture
  }
  if (sat < 0.1) return lum > 165 ? 7 : 6;                                   // grey: built-up / rock
  return 5;                                                                  // browns & golds: tussock
}
function poster(im, { k, sea }) {
  const w = im.width, h = im.height, d = im.data;
  const f = blur(toFloat(im), w, h, 2);
  const cls = new Uint8Array(w * h);
  for (let p = 0, j = 0; p < w * h; p++, j += 3) cls[p] = classify(f[j], f[j + 1], f[j + 2]);
  // Majority filter (3×3) removes speckle so areas read as clean shapes.
  const counts = new Uint8Array(KEYS.length);
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      counts.fill(0);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = Math.max(0, Math.min(w - 1, xx + dx)), Y = Math.max(0, Math.min(h - 1, yy + dy));
        counts[cls[Y * w + X]]++;
      }
      let best = cls[yy * w + xx], bc = 0;
      for (let c = 0; c < counts.length; c++) if (counts[c] > bc) { bc = counts[c]; best = c; }
      const o = sea && sea[yy * w + xx] ? PAL.water : PAL[KEYS[best]], i = (yy * w + xx) * 4, j = (yy * w + xx) * 3;
      // k blends from the photo (0) to fully flat (1).
      d[i] = o[0] * k + f[j] * (1 - k); d[i + 1] = o[1] * k + f[j + 1] * (1 - k); d[i + 2] = o[2] * k + f[j + 2] * (1 - k);
    }
  }
}

// ---- Watercolour ---------------------------------------------------------------------
// Transparent pigment over paper: out = paper − (paper − pigment) × opacity.
const PAPER_RGB = [246, 239, 225];
const SEA_WASH = [92, 150, 198];
function watercolour(im, { x, y, k, sea }) {
  const w = im.width, h = im.height, d = im.data;
  const soft = blur(toFloat(im), w, h, 3);
  // Livelier colour, then flatten tones into a few washes (luminance steps, hue kept).
  const q = new Float32Array(soft.length);
  for (let j = 0; j < soft.length; j += 3) {
    // Warm up the blue cast of shadows (halfway), so washes read as earth and foliage.
    soft[j + 2] = soft[j + 2] - Math.max(0, soft[j + 2] - (soft[j] + soft[j + 1]) / 2 - 4) * 0.6;
    const L = 0.3 * soft[j] + 0.59 * soft[j + 1] + 0.11 * soft[j + 2];
    const Lq = (Math.round(L / 255 * 5) / 5) * 255 * 0.55 + L * 0.45;
    for (let c = 0; c < 3; c++) q[j + c] = Math.max(0, Math.min(255, Lq + (soft[j + c] - L) * 2.1));
  }
  const washes = blur(q, w, h, 1);
  const lum = j => 0.3 * washes[j] + 0.59 * washes[j + 1] + 0.11 * washes[j + 2];
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const j = (yy * w + xx) * 3, i = (yy * w + xx) * 4;
      // Pigment pools at the edges of each wash (Sobel on luminance).
      const L = (X, Y) => lum((Math.max(0, Math.min(h - 1, Y)) * w + Math.max(0, Math.min(w - 1, X))) * 3);
      const gx = L(xx + 1, yy - 1) + 2 * L(xx + 1, yy) + L(xx + 1, yy + 1) - L(xx - 1, yy - 1) - 2 * L(xx - 1, yy) - L(xx - 1, yy + 1);
      const gy = L(xx - 1, yy + 1) + 2 * L(xx, yy + 1) + L(xx + 1, yy + 1) - L(xx - 1, yy - 1) - 2 * L(xx, yy - 1) - L(xx + 1, yy - 1);
      const edge = Math.min(1, Math.hypot(gx, gy) / 120);
      // World-anchored texture: blotchy pigment density + fine paper grain (seamless).
      const wx = x * 256 + xx, wy = y * 256 + yy;
      const blotch = valueNoise(wx, wy, 56, 7) * 0.65 + valueNoise(wx, wy, 15, 3) * 0.35;
      const grain = hash(wx, wy, 11);
      const opacity = 0.42 + 0.3 * (blotch - 0.5) + 0.28 * edge;                // thin washes, darker rims
      const isSea = sea && sea[yy * w + xx];
      for (let c = 0; c < 3; c++) {
        const pig = isSea ? SEA_WASH[c] : washes[j + c];
        let v = PAPER_RGB[c] - (PAPER_RGB[c] - pig) * (isSea ? opacity * 0.9 : opacity);
        v *= 0.975 + grain * 0.04;                                                // paper tooth
        d[i + c] = Math.max(0, Math.min(255, v * k + d[i + c] * (1 - k)));
      }
    }
  }
}

// ---- Illustrated: vector land cover from LINZ ------------------------------------------
export function illustratedLayers() {
  const S = { source: 'linz' };
  const lc = (cls, color, extra = {}) => ({ id: `ill-lc-${cls}`, type: 'fill', ...S, 'source-layer': 'landcover', filter: ['==', ['get', 'class'], cls], paint: { 'fill-color': color, 'fill-antialias': true, ...extra } });
  return [
    { id: 'ill-land', type: 'fill', ...S, 'source-layer': 'coastline', paint: { 'fill-color': '#ece4cf' } },
    lc('grass', '#d9e4b4'),
    lc('wetland', '#c6dbbf'),
    lc('sand', '#f1e6bf'),
    lc('mud', '#ddd3bf'),
    lc('shingle', '#e0dbd2'),
    lc('scree', '#d4cec6'),
    lc('moraine', '#cdc6bb'),
    lc('moraine_wall', '#c4bcae'),
    lc('wood', '#8fb27e'),
    { id: 'ill-lc-ice', type: 'fill', ...S, 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'ice'], paint: { 'fill-color': '#ffffff', 'fill-outline-color': '#b9cfe0' } },
    { id: 'ill-residential', type: 'fill', ...S, 'source-layer': 'landuse', filter: ['==', ['get', 'class'], 'residential'], paint: { 'fill-color': '#e3d9cc' } },
    { id: 'ill-water', type: 'fill', ...S, 'source-layer': 'water', paint: { 'fill-color': '#a9cfe8', 'fill-outline-color': '#7fb0d4' } },
    { id: 'ill-rivers', type: 'line', ...S, 'source-layer': 'waterway', filter: ['==', ['get', 'class'], 'river'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#7fb0d4', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 14, 1.4, 17, 3] } },
    { id: 'ill-coast', type: 'line', ...S, 'source-layer': 'coastline', paint: { 'line-color': '#7fb0d4', 'line-width': 0.8 } },
  ];
}

// ---- Apply a look to a built style ------------------------------------------------------
export function applyLook(style, look) {
  const mode = look?.mode || 'photo';
  if (mode === 'photo') return style;
  const k = look.strength ?? 1;
  const L = style.layers;

  if (mode === 'illustrated') {
    style.layers = L.filter(l => l.id !== 'base' && l.id !== 'fill');
    for (const id of ['base', 'fill']) delete style.sources[id];
    const bg = style.layers.find(l => l.id === 'bg');
    bg.paint['background-color'] = '#a9cfe8';       // sea; land is drawn on top
    style.layers.splice(1, 0, ...illustratedLayers());
    // Lakes go over the hill shading: elevation surveys disagree a little about a lake's level, and the shading
    // draws those joins as faint lines and squares across the water.
    const shade = style.layers.findIndex(l => l.id === 'hillshade');
    if (shade > 0) style.layers.splice(style.layers.findIndex(l => l.id === 'ill-water'), 0, ...style.layers.splice(shade, 1));
    return style;
  }

  for (const id of ['base', 'fill']) {
    if (style.sources[id]) style.sources[id] = { ...style.sources[id], tiles: fxTiles(style.sources[id].tiles, mode, k) };
  }
  // Water from LINZ's exact outlines (colour alone confuses lakes with shadowed slopes).
  if (style.sources.linz) {
    const wcol = mode === 'watercolour' ? 'rgba(96,158,204,0.55)' : '#7eb2d6';
    const at = style.layers.findIndex(l => l.id === 'base') + 1;
    style.layers.splice(at, 0,
      { id: 'fx-water', type: 'fill', source: 'linz', 'source-layer': 'water', paint: { 'fill-color': wcol, 'fill-opacity': k } },
      { id: 'fx-rivers', type: 'line', source: 'linz', 'source-layer': 'waterway', filter: ['==', ['get', 'class'], 'river'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': wcol, 'line-opacity': k, 'line-blur': mode === 'watercolour' ? 0.8 : 0,
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 14, 1.4, 17, 3] } });
  }
  if (mode === 'watercolour') {
    style.layers.find(l => l.id === 'bg').paint['background-color'] = PAPER;
    for (const l of style.layers) {
      const p = l.paint = { ...(l.paint || {}) };
      if (l.type === 'line' && l.id.startsWith('u-')) {
        // Painted strokes: soft edges, slightly transparent, paper-coloured halos.
        const w = typeof p['line-width'] === 'number' ? p['line-width'] : 2;
        p['line-blur'] = w * 0.35 * k;
        if (typeof p['line-opacity'] === 'number') p['line-opacity'] *= 1 - 0.18 * k;
        if (l.id.endsWith('-casing')) p['line-color'] = PAPER;
      }
      if (l.type === 'symbol' && (l.id.startsWith('place-') || l.id.endsWith('-label'))) {
        l.layout = { ...l.layout, 'text-font': [/Bold|Black/.test(l.layout?.['text-font']?.[0]) ? 'Open Sans Bold Italic' : 'Open Sans Italic'] };
        if (!String(p['text-color']).startsWith('#1d5f8c')) p['text-color'] = INK;
        p['text-halo-color'] = 'rgba(244,236,220,0.85)';
        p['text-halo-blur'] = 1.2;
      }
    }
  }
  return style;
}
