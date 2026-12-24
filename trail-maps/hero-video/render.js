// Draws the flight one frame at a time and posts each finished frame to studio.mjs.
// ?region=…&w=…&h=…&frames=0,30,60 (or from-to) &scale=supersampling &layout=wide|tall
import { cameraAt, frameCount } from './flight.js';
const Q = new URLSearchParams(location.search);
const say = m => fetch('/log', { method: 'POST', body: JSON.stringify(m) });
addEventListener('error', e => say({ error: e.message }));
addEventListener('unhandledrejection', e => say({ error: String(e.reason?.stack || e.reason) }));

const R = await (await fetch(`regions/${Q.get('region')}.json`)).json();
const layout = Q.get('layout') || 'wide', W = +Q.get('w'), H = +Q.get('h'), S = +(Q.get('scale') || 2);
// Everything is laid out in a 1080p-tall frame, so any output size looks the same.
const VH = layout === 'tall' ? 1000 : 1080, VW = Math.round(VH * W / H), U = H / VH;
const C = { bike: '#f08a4b', walk: '#fdf6e3', ink: '#22362c', paper: '#fafcf9', blue: '#cfe1ea' };

// ---- Imagery: colour from the 10 m satellite mosaic, fine detail from LINZ aerial photos.
// Only the aerial's texture is used (each pixel minus its blurred surroundings), so its
// survey-to-survey colour patches never show.
const N = 256, DETAIL_FROM = 13, SAT_MAX = 14;
const img = async (layer, z, x, y) => {
  const r = await fetch(`/tiles/${layer}/${z}/${x}/${y}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${layer} ${z}/${x}/${y}: ${r.status}`);
  return createImageBitmap(await r.blob());
};
const cv = (w, h = w) => { const c = new OffscreenCanvas(w, h); return c.getContext('2d', { willReadFrequently: true }); };
maplibregl.addProtocol('sat', async ({ url }) => {
  const [z, x, y] = url.slice(6).split('/').map(Number);
  const c = cv(N), k = Math.max(0, z - SAT_MAX), n = 2 ** k;
  const base = await img(R.imagery, z - k, x >> k, y >> k);
  if (base) { c.imageSmoothingQuality = 'high'; const s = base.width / n; c.drawImage(base, (x % n) * s, (y % n) * s, s, s, 0, 0, N, N); }
  if (z >= DETAIL_FROM && base) {
    const a = cv(N * 3), jobs = [];
    for (let i = 0; i < 9; i++) jobs.push(img('aerial', z, x + i % 3 - 1, y + (i / 3 | 0) - 1).then(b => b && a.drawImage(b, (i % 3) * N, (i / 3 | 0) * N, N, N)));
    await Promise.all(jobs);
    const b = cv(N * 3); b.filter = `blur(${2.2 * 2 ** (z - 13)}px)`; b.drawImage(a.canvas, 0, 0);
    const o = c.getImageData(0, 0, N, N), hi = a.getImageData(N, N, N, N).data, lo = b.getImageData(N, N, N, N).data, d = o.data;
    const gain = z === DETAIL_FROM ? .7 : 1;
    for (let i = 0; i < d.length; i += 4) {
      const v = (.3 * (hi[i] - lo[i]) + .59 * (hi[i + 1] - lo[i + 1]) + .11 * (hi[i + 2] - lo[i + 2])) * gain;
      const e = Math.max(-34, Math.min(34, v));
      d[i] += e; d[i + 1] += e; d[i + 2] += e;
    }
    c.putImageData(o, 0, 0);
  }
  if (base) {                                   // calm the neon greens and blues in steep shadow
    const o = c.getImageData(0, 0, N, N), d = o.data;
    for (let i = 0; i < d.length; i += 4) {
      const hi = Math.max(d[i], d[i + 1], d[i + 2]), sat = hi - Math.min(d[i], d[i + 1], d[i + 2]);
      if (sat <= 55) continue;
      const k = (55 + (sat - 55) * .35) / sat, m = .3 * d[i] + .59 * d[i + 1] + .11 * d[i + 2];
      for (let j = 0; j < 3; j++) d[i + j] = m + (d[i + j] - m) * k;
    }
    c.putImageData(o, 0, 0);
  }
  return { data: await (await c.canvas.convertToBlob({ type: 'image/png' })).arrayBuffer() };
});
maplibregl.addProtocol('pmtiles', new pmtiles.Protocol().tile);
maplibregl.setMaxParallelImageRequests(32);

// ---- Map
const names = R.trails.map(t => t.name);
const bikeNames = R.trails.filter(t => /bike/i.test(t.tag)).map(t => t.name);
const major = ['any', ['in', ['get', 'name'], ['literal', names]], ...names.map(n => ['in', n, ['coalesce', ['get', '_routes'], '']])];
const colour = ['case', ['any', ['in', ['get', 'name'], ['literal', bikeNames]], ...bikeNames.map(n => ['in', n, ['coalesce', ['get', '_routes'], '']])], C.bike, C.walk];
const w = (a, b, c) => ['interpolate', ['linear'], ['zoom'], 9, a, 11, b, 13, c];
const line = (id, filter, paint) => ({ id, type: 'line', source: 'nz', 'source-layer': 'trails', filter, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint });
const box = document.getElementById('map'); box.style.width = VW + 'px'; box.style.height = VH + 'px';
const map = new maplibregl.Map({
  container: 'map', interactive: false, attributionControl: false, fadeDuration: 0, maxPitch: 80, pixelRatio: U * S,
  maxCanvasSize: [8192, 8192], canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true }, centerClampedToGround: false, maxTileCacheSize: 400,
  style: {
    version: 8,
    sources: {
      sat: { type: 'raster', tiles: ['sat://{z}/{x}/{y}'], tileSize: 256, maxzoom: 15 },
      dem: { type: 'raster-dem', tiles: [location.origin + '/tiles/elevation/{z}/{x}/{y}'], tileSize: 256, maxzoom: 13, encoding: 'mapbox' },
      nz: { type: 'vector', url: `pmtiles://${location.origin}/.cache/nz-trails.pmtiles` },
    },
    ...(R.flat ? {} : { terrain: { source: 'dem', exaggeration: R.exaggeration } }),
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#12303f' } },
      { id: 'sat', type: 'raster', source: 'sat', paint: { 'raster-fade-duration': 0, 'raster-brightness-min': .045, 'raster-saturation': .02, 'raster-resampling': 'linear' } },
      line('minor', ['all', ['!', major], ['!=', ['get', '_road'], true], ['any', ['!=', ['get', 'highway'], 'track'], ['has', 'name']]],
        { 'line-color': ['case', ['==', ['get', '_bike'], true], '#f6b98f', '#f4efe0'], 'line-width': w(.5, 1, 1.8), 'line-opacity': ['interpolate', ['linear'], ['zoom'], 9.3, 0, 10.6, .45, 12, .6] }),
      line('major-case', major, { 'line-color': C.ink, 'line-width': w(3.4, 6, 8.5), 'line-opacity': .5, 'line-blur': 1.5 }),
      line('major', major, { 'line-color': colour, 'line-width': w(1.9, 3.4, 5) }),
    ],
  },
});
const ready = new Promise(r => map.once('load', r));      // now, not later: it can fire while labels are measured
map.on('error', e => say({ error: 'map: ' + (e.error?.message || e) }));

// ---- Labels, drawn over the finished map. Heights are fixed up front so nothing jitters.
async function ground([lon, lat]) {
  const z = 13, X = (lon + 180) / 360 * 2 ** z, Y = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
  const b = await img('elevation', z, X | 0, Y | 0); if (!b) return 0;
  const c = cv(b.width); c.drawImage(b, 0, 0);
  const [r, g, bl] = c.getImageData((X % 1) * b.width | 0, (Y % 1) * b.width | 0, 1, 1).data;
  return (r * 6553.6 + g * 25.6 + bl * .1 - 10000) * R.exaggeration;
}
const here = l => !l.only || l.only === layout;           // "only": "wide" or "tall" keeps a label to one shape
const labels = [...R.places.map(p => ({ ...p, kind: p.water ? 'water' : 'place' })), ...R.trails.map(t => ({ ...t, kind: 'trail' }))].filter(here).map(l => ({ ...l, show: (layout === 'tall' && l.showTall) || l.show }));
for (const l of labels) l.up = R.flat ? 0 : await ground(l.at);
const project = l => R.flat ? map.project(l.at) : map.transform.locationToScreenPoint(new maplibregl.LngLat(...l.at), { getElevationForLngLat: () => l.up, getElevationForLngLatZoom: () => l.up });
const ease = v => { v = Math.max(0, Math.min(1, v)); return v * v * (3 - 2 * v); };
const F = "'Avenir Next', 'Helvetica Neue', sans-serif";

// Distance haze: thicker the further each row of the picture is from the camera.
function drawHaze(c, cam, padding) {
  const rad = Math.PI / 180, f = VH / 2 / Math.tan(map.getVerticalFieldOfView() / 2 * rad), cy = (padding.top + VH - padding.bottom) / 2;
  const g = c.createLinearGradient(0, 0, 0, VH), cosP = Math.cos(cam.pitch * rad);
  for (let i = 0; i <= 60; i++) {
    const below = 90 - cam.pitch + Math.atan((i / 60 * VH - cy) / f) / rad;
    const far = below > .5 ? cosP / Math.sin(below * rad) : 99;        // 1 = as far as the point we look at
    g.addColorStop(i / 60, `rgba(214,227,232,${(.88 * (1 - Math.exp(-((Math.max(0, far - 1.15) / 1.5) ** 1.35)))).toFixed(3)})`);
  }
  c.fillStyle = g; c.fillRect(0, 0, VW, VH);
}

function drawLabels(c, t) {
  const drawn = [];
  for (const l of labels) {
    const [on, off] = l.show, end = off >= R.seconds ? Infinity : off;
    const p = project(l);
    // Labels fade as their spot nears the edge of the picture, and never hang off it.
    const alpha = ease((t - on) / .7) * ease((end - t) / .7) * ease(p.x / 70) * ease((VW - p.x) / 70) * ease((p.y - (l.kind === 'trail' ? 112 : 40)) / 50);
    if (alpha <= 0) continue;
    c.save(); c.globalAlpha = alpha; c.textBaseline = 'middle';
    if (l.kind === 'trail') {
      const bike = /bike/i.test(l.tag), up = (l.lift || 62) * ease((t - on) / .7);
      c.font = `600 25px ${F}`; const nw = c.measureText(l.name).width;
      c.font = `600 17px ${F}`; const tw = c.measureText(l.tag).width + 20;
      const pad = 15, bw = pad + nw + 12 + tw + 9, bh = 44, x = Math.max(16, Math.min(VW - bw - 16, p.x - bw / 2)), y = p.y - up - bh;
      c.strokeStyle = C.paper; c.lineWidth = 2; c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x, y + bh); c.stroke();
      c.fillStyle = bike ? C.bike : C.walk; c.strokeStyle = C.ink; c.beginPath(); c.arc(p.x, p.y, 6, 0, 7); c.fill(); c.stroke();
      c.shadowColor = '#22362c66'; c.shadowBlur = 14; c.shadowOffsetY = 3;
      c.fillStyle = C.paper; c.beginPath(); c.roundRect(x, y, bw, bh, 10); c.fill(); c.shadowColor = 'transparent';
      c.fillStyle = C.ink; c.font = `600 25px ${F}`; c.fillText(l.name, x + pad, y + bh / 2 + 1);
      c.fillStyle = bike ? C.bike : C.blue; c.beginPath(); c.roundRect(x + pad + nw + 12, y + 8, tw, bh - 16, 7); c.fill();
      c.fillStyle = C.ink; c.font = `600 17px ${F}`; c.fillText(l.tag, x + pad + nw + 22, y + bh / 2 + 1);
      drawn.push([l.name, x, y, x + bw, y + bh]);
    } else {
      const water = l.kind === 'water', y = water ? p.y : p.y - 22;
      c.textAlign = 'center'; c.font = `${water ? 'italic 500' : '700'} ${water ? 27 : 28}px ${F}`;
      const half = c.measureText(l.name).width / 2, tx = Math.max(16 + half, Math.min(VW - 16 - half, p.x));
      c.shadowColor = '#0f211acc'; c.shadowBlur = 8; c.fillStyle = water ? C.blue : '#fff';
      for (let i = 0; i < 2; i++) c.fillText(l.name, tx, y);
      if (!water) { c.beginPath(); if (l.peak) { c.moveTo(p.x, p.y - 8); c.lineTo(p.x + 7, p.y + 4); c.lineTo(p.x - 7, p.y + 4); } else c.arc(p.x, p.y, 5, 0, 7); c.fill(); }
      drawn.push([l.name, tx - half, y - 15, tx + half, y + 15]);
    }
    c.restore();
  }
  return drawn;
}

// ---- Frames
const total = frameCount(R), fr = Q.get('frames') || `0-${total - 1}`;
const list = fr.includes('-') ? (([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))(fr.split('-').map(Number)) : fr.split(',').map(Number);
const out = document.createElement('canvas'); out.width = W; out.height = H;
const o = out.getContext('2d'); o.imageSmoothingQuality = 'high';
const settled = () => new Promise(r => { map.once('idle', r); map.triggerRepaint(); });
await ready;
// A still map gets its imagery snapped to whole pixels, which stutters from frame to frame.
const paint = map.painter.render.bind(map.painter);
map.painter.render = (style, options) => paint(style, { ...options, moving: true });
for (const f of list) {
  const t = f / R.fps, cam = cameraAt(R, t);
  const padding = layout === 'tall' ? { top: 0, left: 0, right: 0, bottom: VH * .3 } : { top: VH * .06, left: VW * .2, right: 0, bottom: 0 };
  map.jumpTo({ center: cam.at, elevation: R.flat ? 0 : cam.height * R.exaggeration, zoom: cam.zoom + (layout === 'tall' ? -.75 : 0), pitch: cam.pitch, bearing: cam.bearing, padding });
  await settled();
  o.drawImage(map.getCanvas(), 0, 0, W, H);
  o.save(); o.scale(U, U); if (!R.flat) drawHaze(o, cam, padding); const drawn = drawLabels(o, t); o.restore();
  const clash = [];
  for (let i = 0; i < drawn.length; i++) for (let j = 0; j < i; j++) { const [a, ax, ay, bx, by] = drawn[i], [b, cx, cy, dx, dy] = drawn[j]; if (ax < dx && bx > cx && ay < dy && by > cy) clash.push(`${a} / ${b}`); }
  await fetch(`/frame/${f}`, { method: 'POST', body: await new Promise(r => out.toBlob(r, 'image/jpeg', .96)) });
  say({ frame: f, t: +t.toFixed(2), clash });
}
say({ done: true });
