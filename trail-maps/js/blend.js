// Joins aerial surveys without a visible line. One survey rarely covers a whole map, so where the
// chosen one stops, others carry on, and the even satellite picture fills whatever is left.
//
// Three things hide each join: every photo fades out before its real edge, follows its true outline
// and not its listed rectangle, and is toned to match its neighbours. Both come from small copies of
// the photos over the whole sheet, so every tile, in the preview or in print, agrees with the next.
import { loadCatalog, tileUrl, getKey, intersects, EXTERNAL } from './linz.js';
import { fetchRetry } from './net.js';
import { linzHeights } from './looks.js';

export const SEAMLESS = 'eox-s2-2016';              // one even picture of the whole country, 10 m a pixel
const CELLS = 128, TONE = 32;                      // cells per overview tile, for outlines and for colour
const FADE = 26;                                   // how far a photo fades, in outline cells: about 8% of the sheet
const FILLERS = 3, FILL_RES = 0.5;                 // other surveys to use at most, and the coarsest (metres a pixel)
const RAD = Math.PI / 180;

// ---- The area worked out as one -----------------------------------------------------------------

// Overview tiles that hold the box and one more all round: 'z/x0/y0/x1/y1'.
export function blendRegion([w, s, e, n]) {
  const mx = lon => (lon + 180) / 360, my = lat => (1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2;
  const x0 = mx(w), x1 = mx(e), y0 = my(n), y1 = my(s), z = Math.max(5, Math.min(14, Math.round(Math.log2(2.5 / Math.max(x1 - x0, y1 - y0))))), N = 2 ** z;
  return [z, Math.floor(x0 * N) - 1, Math.floor(y0 * N) - 1, Math.floor(x1 * N) + 1, Math.floor(y1 * N) + 1].join('/');
}
const lonLat = (z, x, y) => [x / 2 ** z * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) / RAD];

const address = (id, z, x, y) => (EXTERNAL[id]?.tiles || tileUrl(id, getKey())).replace('{z}', z).replace('{x}', x).replace('{y}', y);
async function fetchTile(id, z, x, y, signal) {
  const r = await fetchRetry(address(id, z, x, y), { signal });
  if (r.status === 204 || r.status === 404) return null;
  if (!r.ok) throw new Error(`tile ${r.status}`);
  const blob = await r.blob();
  return blob.size ? blob : null;
}

// A small copy of one photo over the region: where it really has pictures (ok), and its average colour (rgb, with n = share covered).
const overviews = new Map();
export function overview(id, region) {
  const name = `${id} ${region}`;
  if (!overviews.has(name)) {
    if (overviews.size > 60) overviews.delete(overviews.keys().next().value);
    const job = (async () => {
      const [z, x0, y0, x1, y1] = region.split('/').map(Number), W = (x1 - x0 + 1) * CELLS, H = (y1 - y0 + 1) * CELLS;
      const ok = new Uint8Array(W * H), w = W / CELLS * TONE, h = H / CELLS * TONE, rgb = new Float32Array(w * h * 3), n = new Float32Array(w * h);
      const jobs = [];
      for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) jobs.push((async () => {
        const blob = await fetchTile(id, z, tx, ty);
        if (!blob) return;
        const S = CELLS * 2, c = new OffscreenCanvas(S, S), g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(await createImageBitmap(blob), 0, 0, S, S);
        const d = g.getImageData(0, 0, S, S).data, ox = (tx - x0) * CELLS, oy = (ty - y0) * CELLS, k = CELLS / TONE;
        for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) {
          let a = 255; const p = (j * 2 * S + i * 2) * 4;
          for (const q of [p, p + 4, p + S * 4, p + S * 4 + 4]) a = Math.min(a, d[q + 3]);
          if (a < 250) continue;
          ok[(oy + j) * W + ox + i] = 1;
          const t = Math.floor((oy + j) / k) * w + Math.floor((ox + i) / k);
          for (let b = 0; b < 3; b++) rgb[t * 3 + b] += (d[p + b] + d[p + 4 + b] + d[p + S * 4 + b] + d[p + S * 4 + 4 + b]) / 4;
          n[t]++;
        }
      })());
      await Promise.all(jobs);
      closeSeams(ok, W, H);
      const full = (CELLS / TONE) ** 2;
      for (let i = 0; i < n.length; i++) { if (n[i]) for (let b = 0; b < 3; b++) rgb[i * 3 + b] /= n[i]; n[i] /= full; }
      return { W, H, ok, w, h, rgb, n };
    })();
    overviews.set(name, job);
    job.catch(() => overviews.delete(name));
  }
  return overviews.get(name);
}

// Whether a survey has pictures at each 4th outline cell, from a few zoomed-out tiles: enough to choose by.
export async function rough(id, region) {
  const [z, x0, y0, x1, y1] = region.split('/').map(Number), w = (x1 - x0 + 1) * CELLS / 4, h = (y1 - y0 + 1) * CELLS / 4, ok = new Uint8Array(w * h), jobs = [];
  for (let ty = y0 >> 2; ty <= y1 >> 2; ty++) for (let tx = x0 >> 2; tx <= x1 >> 2; tx++) jobs.push((async () => {
    const blob = await fetchTile(id, z - 2, tx, ty);
    if (!blob) return;
    const S = CELLS, c = new OffscreenCanvas(S, S), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(await createImageBitmap(blob), 0, 0, S, S);
    const d = g.getImageData(0, 0, S, S).data, ox = (tx * 4 - x0) * CELLS / 4, oy = (ty * 4 - y0) * CELLS / 4;
    for (let j = Math.max(0, -oy); j < S && oy + j < h; j++) for (let i = Math.max(0, -ox); i < S && ox + i < w; i++) ok[(oy + j) * w + ox + i] = d[(j * S + i) * 4 + 3] > 200;
  })());
  await Promise.all(jobs);
  closeSeams(ok, w, h);
  return ok;
}

// Some surveys' tiles have a see-through edge, which would read as a thin gap in the photos at every tile. Gaps of one or two cells aren't real.
function closeSeams(ok, W, H) {
  for (const [step, at, end] of [[1, i => i % W, W], [W, i => i / W | 0, H]]) {
    const had = ok.slice();
    for (let i = 0; i < ok.length; i++) if (!had[i]) {
      const a = at(i), back = a > 0 && had[i - step] ? 1 : a > 1 && had[i - 2 * step] ? 2 : 0, on = a < end - 1 && had[i + step] ? 1 : a < end - 2 && had[i + 2 * step] ? 2 : 0;
      if (back && on && back + on < 4) ok[i] = 1;
    }
  }
}

// Which outline cells are sea, and a little of the shore. Surveys stop at the coast, and that edge needs no fade.
export async function seaCells(region) {
  const [z, x0, y0, x1, y1] = region.split('/').map(Number), W = (x1 - x0 + 1) * CELLS, H = (y1 - y0 + 1) * CELLS, raw = new Uint8Array(W * H), sea = new Uint8Array(W * H), jobs = [];
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) jobs.push(linzHeights(z, tx, ty, CELLS, CELLS).then(el => {
    el?.forEach((m, i) => { if (m <= 0.05) raw[((ty - y0) * CELLS + (i / CELLS | 0)) * W + (tx - x0) * CELLS + i % CELLS] = 1; });
  }));
  await Promise.all(jobs);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (raw[y * W + x]) for (let j = Math.max(0, y - 2); j <= Math.min(H - 1, y + 2); j++) for (let i = Math.max(0, x - 2); i <= Math.min(W - 1, x + 2); i++) sea[j * W + i] = 1;
  return sea;
}

// 0 at a photo's edge, rising smoothly to 1 a fade's width inside it.
function fadeIn({ W, H, ok }, sea) {
  const d = new Float32Array(W * H), D = Math.SQRT2, big = 1e6;
  for (let i = 0; i < d.length; i++) d[i] = ok[i] || sea[i] ? big : 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; let v = d[i]; if (!v) continue;
    if (x) v = Math.min(v, d[i - 1] + 1);
    if (y) { v = Math.min(v, d[i - W] + 1); if (x) v = Math.min(v, d[i - W - 1] + D); if (x < W - 1) v = Math.min(v, d[i - W + 1] + D); }
    d[i] = v;
  }
  for (let y = H; y--;) for (let x = W; x--;) {
    const i = y * W + x; let v = d[i]; if (!v) continue;
    if (x < W - 1) v = Math.min(v, d[i + 1] + 1);
    if (y < H - 1) { v = Math.min(v, d[i + W] + 1); if (x < W - 1) v = Math.min(v, d[i + W + 1] + D); if (x) v = Math.min(v, d[i + W - 1] + D); }
    d[i] = v;
  }
  for (let i = 0; i < d.length; i++) { const t = Math.min(1, Math.max(0, (d[i] - 1.5) / FADE)); d[i] = t * t * (3 - 2 * t); }
  return d;
}

// Smooths values where there are any (weight n) and carries them on past the edge.
function spread(v, n, w, h, r) {
  const num = new Float32Array(w * h * 3), den = Float32Array.from(n);
  for (let i = 0; i < n.length; i++) for (let b = 0; b < 3; b++) num[i * 3 + b] = v[i * 3 + b] * n[i];
  const box = (a, ch) => {
    const t = new Float32Array(Math.max(w, h));
    const run = (o, step, len) => {
      let s = 0;
      for (let i = -r; i < len; i++) {
        if (i + r < len) s += a[o + (i + r) * step];
        if (i - r - 1 >= 0) s -= a[o + (i - r - 1) * step];
        if (i >= 0) t[i] = s / (2 * r + 1);
      }
      for (let i = 0; i < len; i++) a[o + i * step] = t[i];
    };
    for (let b = 0; b < ch; b++) for (let k = 0; k < 3; k++) {
      for (let y = 0; y < h; y++) run((y * w) * ch + b, ch, w);
      for (let x = 0; x < w; x++) run(x * ch + b, w * ch, h);
    }
  };
  box(num, 3); box(den, 1);
  return { num, den };
}

const plans = new Map();
export function blendPlan(photo, region) {
  const name = `${photo} ${region}`;
  if (!plans.has(name)) {
    if (plans.size > 20) plans.delete(plans.keys().next().value);
    const job = makePlan(photo, region);
    plans.set(name, job);
    job.catch(() => plans.delete(name));
  }
  return plans.get(name);
}
async function makePlan(photo, region) {
  const [z, x0, y0, x1, y1] = region.split('/').map(Number);
  const [w, n] = lonLat(z, x0 + 1, y0 + 1), [e, s] = lonLat(z, x1, y1), box = [w, s, e, n];
  const [top, even, sea, catalog] = await Promise.all([overview(photo, region), overview(SEAMLESS, region), seaCells(region), loadCatalog()]);
  const { W, H } = top;

  // Which other surveys fill the most of what's missing. Closer in years looks more alike.
  const year = c => c.yearEnd || c.year, own = year(catalog.find(c => c.id === photo) || {}) || 2020;
  const near = catalog.filter(c => c.category === 'Rural Aerial Photos' && !c.draft && c.id !== photo && c.res && c.res <= FILL_RES && c.year && intersects(box, c.bbox))
    .sort((a, b) => Math.abs(year(a) - own) - Math.abs(year(b) - own)).slice(0, 14);
  const views = (await Promise.all(near.map(async c => ({ id: c.id, off: Math.abs(year(c) - own), ok: await rough(c.id, region).catch(() => null) })))).filter(c => c.ok);
  const layers = [{ id: photo, view: top, fade: fadeIn(top, sea) }], inner = [], qw = W / 4;
  for (let y = CELLS / 4; y < (H - CELLS) / 4; y++) for (let x = CELLS / 4; x < (W - CELLS) / 4; x++) inner.push(y * qw + x);
  const full = i => (i / qw | 0) * 4 * W + i % qw * 4, left = new Float32Array(W * H / 16);   // how much is still missing
  for (const i of inner) left[i] = sea[full(i)] ? 0 : 1 - layers[0].fade[full(i)];
  while (layers.length <= FILLERS) {
    let best = null;
    for (const c of views) {
      if (layers.some(l => l.id === c.id)) continue;
      let gain = 0; for (const i of inner) gain += left[i] * c.ok[i];
      c.score = gain / inner.length - 0.004 * c.off;
      if (gain / inner.length > 0.02 && (!best || c.score > best.score)) best = c;
    }
    if (!best) break;
    const view = await overview(best.id, region), fade = fadeIn(view, sea);
    layers.push({ id: best.id, view, fade });
    for (const i of inner) left[i] *= 1 - fade[full(i)] * view.ok[full(i)];
  }
  layers.push({ id: SEAMLESS, view: even, fade: null });

  // The colour each part of the sheet should have: the even picture, put into the chosen photo's tone, then
  // pulled to the photo's own colours near it. Every other photo is stretched to the same contrast and shifted,
  // broadly, to match. (Shifting, not multiplying, because haze adds light.) Sea is left out: it gets repainted.
  const tw = top.w, th = top.h, cells = tw * th, k = CELLS / TONE, land = new Float32Array(cells);
  for (let i = 0; i < cells; i++) land[i] = even.n[i] * (sea[(i / tw | 0) * k * W + i % tw * k] ? 0 : 1);
  const stats = (v, m) => {                          // mean of each colour, and one spread for brightness
    const mean = [0, 0, 0]; let t = 0, dev = 0;
    for (let i = 0; i < cells; i++) { t += m[i]; for (let b = 0; b < 3; b++) mean[b] += v[i * 3 + b] * m[i]; }
    for (let b = 0; b < 3; b++) mean[b] /= t || 1;
    for (let i = 0; i < cells; i++) if (m[i]) for (let b = 0; b < 3; b++) dev += m[i] * (v[i * 3 + b] - mean[b]) ** 2;
    return { mean, dev: Math.sqrt(dev / 3 / (t || 1)), t };
  };
  const stretch = (to, from) => from.t && from.dev > 1 ? Math.min(1.5, Math.max(0.55, to.dev / from.dev)) : 1;
  const both = land.map((v, i) => v * top.n[i]), st = stats(top.rgb, both), se = stats(even.rgb, both), kk = stretch(st, se);
  const target = Float32Array.from(even.rgb, (v, q) => se.t ? (v - se.mean[q % 3]) * kk + st.mean[q % 3] : v);
  const seen = spread(top.rgb, both, tw, th, 5), base = spread(target, both, tw, th, 5);
  for (let q = 0; q < target.length; q++) target[q] += (seen.num[q] - base.num[q]) / (seen.den[q / 3 | 0] + 0.02);
  for (const l of layers.slice(1)) {
    const m = land.map((v, i) => v * l.view.n[i]), g = stretch(stats(target, m), stats(l.view.rgb, m));
    const want = spread(target, m, tw, th, 3), has = spread(l.view.rgb, m, tw, th, 3);
    l.stretch = g;
    l.shift = Float32Array.from(want.num, (v, q) => { const den = has.den[q / 3 | 0]; return den > 1e-4 ? (v - g * has.num[q]) / den : 0; });
  }
  return { z, x0, y0, W, H, tw, th, layers: layers.map(({ id, fade, stretch, shift }) => ({ id, fade, stretch, shift })) };
}

// True when the photo reaches past every part of the box, so there's nothing to blend.
export async function coversAll(photo, [w, s, e, n], region) {
  const v = await overview(photo, region), [z, x0, y0] = region.split('/').map(Number), N = 2 ** z;
  const px = lon => ((lon + 180) / 360 * N - x0) * CELLS, py = lat => ((1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2 * N - y0) * CELLS;
  for (let y = Math.floor(py(n)); y <= Math.floor(py(s)); y++) for (let x = Math.floor(px(w)); x <= Math.floor(px(e)); x++) if (!v.ok[y * v.W + x]) return false;
  return true;
}

// ---- Tiles --------------------------------------------------------------------------------------

// blend://<survey>/<region>/<z>/<x>/<y>, made by baseSource in linz.js from imagery.blend = { photo, region }.
// One photo's tile as pixels. Past its closest zoom it is enlarged from the last one it has.
async function pixels(id, z, x, y, S, signal) {
  const dz = Math.max(0, z - (EXTERNAL[id]?.maxzoom ?? 22)), k = 2 ** dz, X = Math.floor(x / k), Y = Math.floor(y / k);
  const blob = await fetchTile(id, z - dz, X, Y, signal);
  if (!blob) return null;
  const bmp = await createImageBitmap(blob), size = S || bmp.width, c = new OffscreenCanvas(size, size), g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  const q = bmp.width / k, m = dz ? 2 : 0, f = size / q;   // a little more than needed, so neighbouring tiles meet
  g.drawImage(bmp, (x - X * k) * q - m, (y - Y * k) * q - m, q + 2 * m, q + 2 * m, -m * f, -m * f, (q + 2 * m) * f, (q + 2 * m) * f);
  return { blob, size, plain: !dz, data: g.getImageData(0, 0, size, size).data };
}

// Resolves to a Blob when the chosen photo needs nothing done, otherwise to an ImageBitmap.
export async function blendTile(url, signal) {
  const m = url.match(/^blend:\/\/([a-z0-9.-]+)\/(\d+(?:\/\d+){4})\/(\d+)\/(\d+)\/(\d+)$/);
  if (!m) throw new Error('bad blend url');
  const p = await blendPlan(m[1], m[2]), [z, x, y] = [+m[3], +m[4], +m[5]], k = 2 ** (p.z - z);
  const cx = (x * k - p.x0), cy = (y * k - p.y0);     // the tile's corner, in overview tiles
  let S = 0, out, acc;
  // Bilinear positions along one side: [cell, next cell, share of the next].
  const along = (from, per, len) => Array.from({ length: S }, (_, i) => {
    const v = Math.min(len - 1, Math.max(0, (from + (i + 0.5) / S * k) * per - 0.5)), a = Math.floor(v);
    return [a, Math.min(len - 1, a + 1), v - a];
  });
  const solid = f => {                              // is the photo at full strength all over this tile?
    for (let j = Math.floor(cy * CELLS) - 1; j <= Math.ceil((cy + k) * CELLS); j++) for (let i = Math.floor(cx * CELLS) - 1; i <= Math.ceil((cx + k) * CELLS); i++)
      if (f[Math.min(p.H - 1, Math.max(0, j)) * p.W + Math.min(p.W - 1, Math.max(0, i))] < 1) return false;
    return true;
  };
  for (const l of p.layers) {
    const t = await pixels(l.id, z, x, y, S, signal);
    if (!t) continue;
    if (!S) { S = t.size; out = new Float32Array(S * S * 3); acc = new Float32Array(S * S); }
    const d = t.data;
    if (l === p.layers[0] && solid(l.fade)) {
      let whole = true; for (let i = 3; i < d.length; i += 4) if (d[i] < 255) { whole = false; break; }
      if (whole) return t.blob;
    }
    const fx = along(cx, CELLS, p.W), fy = along(cy, CELLS, p.H), gx = along(cx, TONE, p.tw), gy = along(cy, TONE, p.th);
    let open = false;
    for (let j = 0, i = 0; j < S; j++) {
      const [a0, a1, av] = fy[j], [g0, g1, gv] = gy[j];
      for (let e = 0; e < S; e++, i++) {
        const room = 1 - acc[i]; if (room <= 0.002) continue;
        let w = d[i * 4 + 3] / 255; if (w < 0.9) w = 0;
        if (l.fade) { const [b0, b1, bv] = fx[e], f = l.fade; w *= (f[a0 * p.W + b0] * (1 - bv) + f[a0 * p.W + b1] * bv) * (1 - av) + (f[a1 * p.W + b0] * (1 - bv) + f[a1 * p.W + b1] * bv) * av; }
        if (w > 0) {
          const [h0, h1, hv] = gx[e];
          for (let b = 0; b < 3; b++) {
            const G = l.shift, add = G ? (G[(g0 * p.tw + h0) * 3 + b] * (1 - hv) + G[(g0 * p.tw + h1) * 3 + b] * hv) * (1 - gv) + (G[(g1 * p.tw + h0) * 3 + b] * (1 - hv) + G[(g1 * p.tw + h1) * 3 + b] * hv) * gv : 0;
            out[i * 3 + b] += room * w * Math.min(255, Math.max(0, d[i * 4 + b] * (G ? l.stretch : 1) + add));
          }
          acc[i] += room * w;
        }
        if (acc[i] < 0.998) open = true;
      }
    }
    if (!open) break;
  }
  if (!S) return null;
  const im = new ImageData(S, S);
  for (let i = 0; i < acc.length; i++) { const a = acc[i]; if (!a) continue; for (let b = 0; b < 3; b++) im.data[i * 4 + b] = out[i * 3 + b] / a; im.data[i * 4 + 3] = a * 255; }
  return createImageBitmap(im);
}

let registered = false;
export function registerBlend(emptyTile) {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol('blend', async ({ url }, abort) => {
    const t = await blendTile(url, abort.signal);
    return { data: !t ? await emptyTile() : t instanceof Blob ? await t.arrayBuffer() : t };
  });
}
