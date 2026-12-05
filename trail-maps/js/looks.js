// Map "looks": stylised renderings of the imagery and vectors.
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
async function seaMask(z, x, y, w, h, signal) {
  const [w0, n0] = tileLonLat(z, x, y), [e0, s0] = tileLonLat(z, x + 1, y + 1);
  const inNZ = (e0 > 165 && w0 < 179.5 && n0 > -48.5 && s0 < -33.5) || (e0 > -177.5 && w0 < -175.5 && n0 > -44.5 && s0 < -43.5);
  if (!inNZ || !fxKey) return null;
  const dz = Math.max(0, z - 15), zz = z - dz, n = 2 ** dz;
  const px = Math.floor(x / n), py = Math.floor(y / n);
  try {
    const r = await fetch(`https://basemaps.linz.govt.nz/v1/tiles/elevation/WebMercatorQuad/${zz}/${px}/${py}.png?pipeline=terrain-rgb&api=${fxKey}`, { signal });
    if (!r.ok) return null;
    const bmp = await createImageBitmap(await r.blob());
    const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = false;
    const sw = bmp.width / n, sh = bmp.height / n;
    g.drawImage(bmp, (x - px * n) * sw, (y - py * n) * sh, sw, sh, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, m = new Uint8Array(w * h);
    let any = false;
    for (let i = 0, p = 0; p < m.length; i += 4, p++) {
      const el = -10000 + (d[i] * 65536 + d[i + 1] * 256 + d[i + 2]) * 0.1;
      if (d[i + 3] > 0 && el <= 0.05) { m[p] = 1; any = true; }
    }
    return any ? m : null;
  } catch { return null; }
}

export function registerFx() {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol('fx', async (params, abort) => {
    // fx://<mode>/<strength>/<z>/<x>/<y>@<real tile url>
    const m = params.url.match(/^fx:\/\/(\w+)\/([\d.]+)\/(\d+)\/(\d+)\/(\d+)@(.+)$/);
    if (!m) throw new Error('bad fx url');
    const [, mode, strength, z, x, y, src] = m;
    const res = await fetch(src, { signal: abort.signal });
    if (!res.ok) throw new Error(`tile ${res.status}`);
    const srcBlob = await res.blob();
    if (res.status === 204 || !srcBlob.size) return { data: await emptyTile() };   // no imagery here
    const bmp = await createImageBitmap(srcBlob);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const im = g.getImageData(0, 0, c.width, c.height);
    const ctx = { z: +z, x: +x, y: +y, k: parseFloat(strength), sea: await seaMask(+z, +x, +y, c.width, c.height, abort.signal) };
    if (mode === 'poster') poster(im, ctx);
    else if (mode === 'watercolour') watercolour(im, ctx);
    g.putImageData(im, 0, 0);
    const blob = await c.convertToBlob({ type: 'image/png' });
    return { data: await blob.arrayBuffer() };
  });
}

let emptyPng = null;
async function emptyTile() {
  if (!emptyPng) emptyPng = await (await new OffscreenCanvas(1, 1).convertToBlob({ type: 'image/png' })).arrayBuffer();
  return emptyPng.slice(0);
}

export function fxTiles(tiles, mode, strength) {
  if (mode !== 'poster' && mode !== 'watercolour') return tiles;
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
