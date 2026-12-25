// Draws the flight one frame at a time and posts each finished frame to studio.mjs.
// ?region=…&w=…&h=…&frames=0,30,60 (or from-to) &scale=supersampling &layout=wide|tall
import { cameraAt, frameCount, frame, project, toWorld, wallSize } from './flight.js';
const Q = new URLSearchParams(location.search);
const say = m => fetch('/log', { method: 'POST', body: JSON.stringify(m) });
addEventListener('error', e => say({ error: e.message }));
addEventListener('unhandledrejection', e => say({ error: String(e.reason?.stack || e.reason) }));

const R = await (await fetch(`regions/${Q.get('region')}.json`)).json();
const routes = await (await fetch(`.cache/routes-${Q.get('region')}.json`)).json();
const layout = Q.get('layout') || 'wide', W = +Q.get('w'), H = +Q.get('h'), S = +(Q.get('scale') || 2);
const F = frame(layout, W / H), VW = F.w, VH = F.h, U = H / VH;
const C = { walk: '#ffb98a', bike: '#ffe15c', jeep: '#f7a8d3', ink: '#22362c', paper: '#fafcf9', blue: '#cfe1ea' };
const ease = v => { v = Math.max(0, Math.min(1, v)); return v * v * (3 - 2 * v); };

// ---- Imagery: natural-colour satellite, with fine texture from LINZ aerial photos. Only the
// aerial's texture is used (each pixel minus its blurred surroundings), so its
// survey-to-survey colour patches never show. Deep shadow is lifted with a second,
// muted satellite mosaic, or whole valleys would be black.
const N = 256, TILE_Z = 13;
const img = async (layer, z, x, y) => {
  const r = await fetch(`/tiles/${layer}/${z}/${x}/${y}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${layer} ${z}/${x}/${y}: ${r.status}`);
  return createImageBitmap(await r.blob());
};
const cv = (w, h = w) => new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
const pixels = b => { const c = cv(N); if (b) c.drawImage(b, 0, 0, N, N); return c.getImageData(0, 0, N, N); };
maplibregl.addProtocol('sat', async ({ url }) => {
  const [z, x, y] = url.slice(6).split('/').map(Number), a = cv(N * 3), jobs = [];
  for (let i = 0; i < 9; i++) jobs.push(img('aerial', z, x + i % 3 - 1, y + (i / 3 | 0) - 1).then(b => b && a.drawImage(b, (i % 3) * N, (i / 3 | 0) * N, N, N)));
  const [base, fill] = (await Promise.all([img('eox-s2-2016', z, x, y), img('new-zealand-2025-2026-10m', z, x, y), ...jobs])).map((b, i) => (i < 2 ? pixels(b) : 0));
  const b = cv(N * 3); b.filter = 'blur(2.2px)'; b.drawImage(a.canvas, 0, 0);
  const hi = a.getImageData(N, N, N, N).data, lo = b.getImageData(N, N, N, N).data, d = base.data, g = fill.data;
  const lum = (p, i) => .3 * p[i] + .59 * p[i + 1] + .11 * p[i + 2];
  const L = R.look;
  for (let i = 0; i < d.length; i += 4) {
    const l0 = lum(d, i), fl = lum(g, i), k = L.fill * (1 - ease((l0 - 12) / 75)), detail = Math.max(-26, Math.min(26, (lum(hi, i) - lum(lo, i)) * L.detail));
    for (let j = 0; j < 3; j++) {
      const muted = fl + (g[i + j] - fl) * .35, v = d[i + j] * (1 - k) + muted * .8 * k;
      d[i + j] = v;
    }
    const l1 = lum(d, i), up = 255 * (l1 / 255) ** L.gamma, gain = l1 > 1 ? up / l1 : 1;
    for (let j = 0; j < 3; j++) d[i + j] = up + (d[i + j] * gain - up) * L.saturation + detail;
  }
  const c = cv(N); c.putImageData(base, 0, 0);
  return { data: await (await c.canvas.convertToBlob({ type: 'image/png' })).arrayBuffer() };
});
maplibregl.setMaxParallelImageRequests(32);

// One tile level for the whole flight: a change of level mid-flight shows as a flicker. Pulling
// back to the wall needs a coarser one too, which is dissolved in.
const sat = maxzoom => ({ type: 'raster', tiles: ['sat://{z}/{x}/{y}'], tileSize: layout === 'tall' ? 64 : 128, maxzoom });
const box = document.getElementById('map'); box.style.width = VW + 'px'; box.style.height = VH + 'px';
const map = new maplibregl.Map({
  container: 'map', interactive: false, attributionControl: false, fadeDuration: 0, pixelRatio: U * S,
  maxCanvasSize: [8192, 8192], canvasContextAttributes: { preserveDrawingBuffer: true }, maxTileCacheSize: 600,
  style: { version: 8,
    sources: { sat: sat(TILE_Z), far: sat(TILE_Z - 1) },
    layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#1b3543' } }, { id: 'sat', type: 'raster', source: 'sat', paint: { 'raster-fade-duration': 0 } },
      { id: 'far', type: 'raster', source: 'far', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 0, 'raster-opacity': 0 } }] },
});
const ready = new Promise(r => map.once('load', r));
map.on('error', e => say({ error: 'map: ' + (e.error?.message || e) }));

// ---- Trails, drawn end to end
const cams = Array.from({ length: Math.ceil(R.seconds * 10) + 1 }, (_, i) => cameraAt(R, i / 10, F)).slice(0, R.wall ? R.wall.pull[0] * 10 : undefined);
const trails = R.trails.map((t, i) => ({ ...t, draw: (layout === 'tall' && t.drawTall) || t.draw, colour: /4wd/i.test(t.tag) ? C.jeep : /bike/i.test(t.tag) ? C.bike : C.walk, length: routes.trails[i].length, parts: routes.trails[i].lines.map(l => ({ use: l.use, line: l.line.map(([x, y, d]) => [...toWorld([x, y]), d]) })) }));
for (const t of trails) t.lines = t.parts.map(p => p.line);
for (const t of trails) {          // when the growing line reaches the label's spot
  const [x, y] = toWorld(t.at); let best = [Infinity, 0];
  for (const l of t.lines) for (const p of l) { const d = Math.hypot(p[0] - x, p[1] - y); if (d < best[0]) best = [d, p[2]]; }
  t.reach = best[1] / t.length;
}
const grown = (t, time) => { const v = Math.max(0, Math.min(1, (time - t.draw[0]) / (t.draw[1] - t.draw[0]))); return v < .5 ? 2 * v * v * (1.5 - v) + v * (1 - v) * .5 : 1 - (2 * (1 - v) ** 2 * (.5 + v) + v * (1 - v) * .5); };
// Smaller trails draw themselves too, each starting as it comes well into the picture.
const allMinor = routes.minor.map(m => ({ use: m.use, line: m.line.map(toWorld) }));
const minor = routes.minor.map((m, i) => {
  const line = m.line.map(toWorld), mid = line[line.length >> 1], len = [0];
  for (let k = 1; k < line.length; k++) len.push(len[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]));
  const k = cams.findIndex(c => { const [x, y] = project(c, F, mid); return x > VW * .04 && x < VW * .97 && y > VH * .04 && y < VH * .97; });
  return { ...m, line, len, start: k < 0 ? Infinity : k / 10 + ((i * 7919) % 97) / 97 * (k === 0 ? 2.6 : 1) };
}).filter(m => m.start < Infinity);
// A side trail that meets a named one waits for it and grows out from the junction; otherwise the
// same track seems to be drawn twice.
{
  const NEAR = 60 / 40075016.686 / Math.cos(R.path[0].at[1] * Math.PI / 180), key = (x, y) => `${Math.floor(x / NEAR)},${Math.floor(y / NEAR)}`, grid = new Map();
  for (const t of trails) for (const l of t.lines) for (let i = 1; i < l.length; i++) {
    const [a, b] = [l[i - 1], l[i]], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / NEAR * 2) || 1;
    for (let j = 0; j <= n; j++) { const p = [0, 1, 2].map(q => a[q] + (b[q] - a[q]) * j / n), k = key(p[0], p[1]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push([p, t]); }
  }
  const reached = (t, d) => { let v = t.draw[0]; while (v < t.draw[1] && grown(t, v) * t.length < d) v += .05; return v; };
  const meets = ([x, y]) => { let best = null; for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (const [p, t] of grid.get(key(x + i * NEAR, y + j * NEAR)) || []) if (Math.hypot(p[0] - x, p[1] - y) < NEAR) { const v = reached(t, p[2]); if (best === null || v < best) best = v; } return best; };
  for (const m of minor) {
    const a = meets(m.line[0]), b = meets(m.line.at(-1)), far = b !== null && (a === null || b < a), v = far ? b : a;
    if (v === null) continue;
    m.start = Math.max(m.start, v);
    if (far) { m.line.reverse(); const L = m.len.at(-1); m.len = m.len.map(d => L - d).reverse(); }
  }
}

// Each use gets its own line: walking in the middle, bikes and 4WDs beside it. On a road they all
// move to one side, so the road shows too. The side lines are worked out once, on the ground, so
// they never shiver from frame to frame.
const PX = 1 / (512 * 2 ** (11.5 + F.zoom)), ROADS = [0, 1.7, 2.2, 2.8], USES = [[1, C.walk], [2, C.bike], [4, C.jeep]];
function thinned(l, tol) {                       // drop points that hardly bend the line
  const keep = new Set([0, l.length - 1]), stack = [[0, l.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(), [ax, ay] = l[a], dx = l[b][0] - ax, dy = l[b][1] - ay, L = Math.hypot(dx, dy); let best = tol, k = -1;
    for (let i = a + 1; i < b; i++) { const d = L ? Math.abs((l[i][0] - ax) * dy - (l[i][1] - ay) * dx) / L : Math.hypot(l[i][0] - ax, l[i][1] - ay); if (d > best) { best = d; k = i; } }
    if (k > 0) { keep.add(k); stack.push([a, k], [k, b]); }
  }
  return l.filter((_, i) => keep.has(i));
}
function beside(l, by) {
  if (!by) return l;
  const n = []; for (let i = 1; i < l.length; i++) { const dx = l[i][0] - l[i - 1][0], dy = l[i][1] - l[i - 1][1], L = Math.hypot(dx, dy) || 1; n.push([-dy / L, dx / L]); }
  return l.map((p, i) => { const a = n[Math.max(0, i - 1)], b = n[Math.min(n.length - 1, i)], x = a[0] + b[0], y = a[1] + b[1], m = by / Math.max(1, (x * x + y * y) / 2); return [p[0] + x * m, p[1] + y * m, ...p.slice(2)]; });
}
function strands(use, line, w, gap, px = PX) {
  const base = thinned(line, .7 * px), on = USES.filter(([u]) => use & u), start = use & 8 ? 1.9 + w / 2 : 0;
  return on.map(([, colour], i) => ({ colour, line: beside(base, (start + i * gap) * px) }));
}
for (const t of trails) t.strands = t.parts.flatMap(p => strands(p.use, p.line, 4, 4.1));
const lanes = minor.flatMap(m => strands(m.use, m.line, 1.8, 2).map(s => {
  const len = [0]; for (let k = 1; k < s.line.length; k++) len.push(len[k - 1] + Math.hypot(s.line[k][0] - s.line[k - 1][0], s.line[k][1] - s.line[k - 1][1]));
  return { ...s, len, start: m.start, takes: Math.min(3.2, 1.1 + len.at(-1) / PX / 160) };
}));
const roads = routes.roads.map(r => ({ size: r.key, line: thinned(r.line.map(toWorld), .5 * PX) }));
const outside = p => p.every(q => q[0] < -9) || p.every(q => q[0] > VW + 9) || p.every(q => q[1] < -9) || p.every(q => q[1] > VH + 9);

function drawTrails(c, cam, t) {
  const thin = Math.min(1, 2 ** ((cam.zoom - 11.5) * .6)), ink = '#3a1a10';
  c.lineCap = c.lineJoin = 'round';
  const stroke = (path, colour, w, alpha) => { c.strokeStyle = colour; c.lineWidth = w * thin; c.globalAlpha = alpha; c.stroke(path); c.globalAlpha = 1; };
  const small = new Map(USES.map(([, k]) => [k, new Path2D()]));
  for (const m of lanes) {
    if (t < m.start) continue;
    const p = m.line.map(v => project(cam, F, v)); if (outside(p)) continue;
    const reach = Math.min(1, (t - m.start) / m.takes) * m.len.at(-1), path = small.get(m.colour);
    path.moveTo(...p[0]);
    for (let i = 1; i < p.length && m.len[i - 1] < reach; i++) { const f = Math.min(1, (reach - m.len[i - 1]) / (m.len[i] - m.len[i - 1] || 1)); path.lineTo(p[i - 1][0] + (p[i][0] - p[i - 1][0]) * f, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * f); }
  }
  for (const path of small.values()) stroke(path, ink, 3, .3);
  for (const [k, path] of small) stroke(path, k, 1.8, .9);
  const big = [];
  for (const tr of trails) {
    if (t <= tr.draw[0]) continue;
    const far = grown(tr, t) * tr.length, paths = new Map();
    for (const { colour, line: l } of tr.strands) {
      if (!paths.has(colour)) paths.set(colour, new Path2D());
      const path = paths.get(colour); let pen = false;
      for (let i = 1; i < l.length; i++) {
        let [a, b] = [l[i - 1], l[i]], back = a[2] > b[2]; if (back) [a, b] = [b, a];
        if (a[2] >= far) { pen = false; continue; }
        const p = project(cam, F, a), q0 = project(cam, F, b), f = Math.min(1, (far - a[2]) / Math.max(1, b[2] - a[2])), q = [p[0] + (q0[0] - p[0]) * f, p[1] + (q0[1] - p[1]) * f];
        if (f === 1) { const [s, e] = back ? [q, p] : [p, q]; if (!pen) path.moveTo(...s); path.lineTo(...e); pen = true; }
        else { path.moveTo(...p); path.lineTo(...q); pen = false; }
      }
    }
    big.push(paths);
  }
  for (const paths of big) for (const path of paths.values()) stroke(path, ink, 6.4, .5);
  for (const paths of big) for (const [k, path] of paths) stroke(path, k, 4, 1);
  const lines = [0, 1, 2, 3].map(() => new Path2D());       // roads go on top
  for (const r of roads) { const p = r.line.map(v => project(cam, F, v)); if (!outside(p)) p.forEach((q, i) => lines[r.size][i ? 'lineTo' : 'moveTo'](...q)); }
  lines.forEach((path, i) => i && stroke(path, '#000', ROADS[i] + 1.3, 1)); lines.forEach((path, i) => i && stroke(path, '#fff', ROADS[i], 1));
}

// ---- Labels. Each is painted once and then slid over the map as a picture: text drawn
// afresh every frame snaps to whole pixels, which makes it shiver.
const FONT = "'Avenir Next', 'Helvetica Neue', sans-serif", K = 3;
function picture(l) {
  const m = cv(8); m.font = `600 25px ${FONT}`; const nw = m.measureText(l.name).width; m.font = `600 17px ${FONT}`; const tw = l.tag ? m.measureText(l.tag).width + 20 : 0;
  m.font = `${l.water ? 'italic 500 27px' : '700 28px'} ${FONT}`; const pw = m.measureText(l.name).width;
  const w = l.tag ? 15 + nw + 12 + tw + 9 : pw, h = l.tag ? 44 : 34, pad = 24, c = cv(Math.ceil((w + 2 * pad) * K), (h + 2 * pad) * K);
  c.scale(K, K); c.translate(pad, pad); c.textBaseline = 'middle';
  if (l.tag) {
    c.shadowColor = '#22362c66'; c.shadowBlur = 14 * K; c.shadowOffsetY = 3 * K; c.fillStyle = C.paper; c.beginPath(); c.roundRect(0, 0, w, h, 10); c.fill(); c.shadowColor = 'transparent';
    c.fillStyle = C.ink; c.font = `600 25px ${FONT}`; c.fillText(l.name, 15, h / 2 + 1);
    c.fillStyle = l.colour; c.beginPath(); c.roundRect(27 + nw, 8, tw, h - 16, 7); c.fill();
    c.fillStyle = C.ink; c.font = `600 17px ${FONT}`; c.fillText(l.tag, 37 + nw, h / 2 + 1);
  } else {
    c.shadowColor = '#0f211acc'; c.shadowBlur = 8 * K; c.fillStyle = l.water ? C.blue : '#fff'; c.font = m.font;
    for (let i = 0; i < 2; i++) c.fillText(l.name, 0, h / 2);
  }
  return { w, h, pad, image: c.canvas.transferToImageBitmap() };
}
const labels = [...R.places, ...trails.filter(t => !t.quiet)].map(l => ({ ...l, world: toWorld(l.at), pic: picture(l) }));
for (const l of labels) if (l.tag) {
  let t = l.draw[0]; while (t < R.seconds && grown(l, t) < l.reach) t += .02;
  l.show = [Math.min(t, l.draw[1]), (layout === 'tall' && l.untilTall) || l.until || R.seconds + 9];
} else l.show = (layout === 'tall' && l.showTall) || l.show || [-9, R.seconds + 9];

function drawLabels(c, cam, t) {
  const drawn = [];
  for (const l of labels) {
    const [px, py] = project(cam, F, l.world), [on, off] = l.show, { w, h, pad, image } = l.pic, lift = l.tag ? 62 * ease((t - on) / .6) : 0;
    const alpha = (R.wall ? 1 - ease((t - R.wall.pull[0] - .7) / .8) : 1) * ease((t - on) / .5) * ease((off - t) / .5) * ease(px / 70) * ease((VW - px) / 70) * ease((py - (l.tag ? 112 : 40)) / 50) * ease((VH - py) / 40);
    if (alpha <= 0) continue;
    const x = Math.max(16, Math.min(VW - w - 16, px - w / 2)), y = l.tag ? py - lift - h : l.water ? py - h / 2 : py + (l.below ? 24 : -22) - h / 2;
    c.save(); c.globalAlpha = alpha;
    if (l.tag) {
      c.strokeStyle = C.paper; c.lineWidth = 2; c.beginPath(); c.moveTo(px, py); c.lineTo(px, y + h); c.stroke();
      c.fillStyle = l.colour; c.strokeStyle = C.ink; c.beginPath(); c.arc(px, py, 6, 0, 7); c.fill(); c.stroke();
    } else if (!l.water) { c.fillStyle = '#fff'; c.beginPath(); if (l.peak) { c.moveTo(px, py - 8); c.lineTo(px + 7, py + 4); c.lineTo(px - 7, py + 4); } else c.arc(px, py, 5, 0, 7); c.fill(); }
    c.drawImage(image, x - pad, y - pad, image.width / K, image.height / K);
    c.restore();
    if (alpha > .15) drawn.push([l.name, x, y, x + w, y + h]);
  }
  return drawn;
}

// ---- The ending: the printed map as a canvas on the wall of a real room. All in photo pixels.
const wall = R.wall && await (async () => {
  const load = async f => createImageBitmap(await (await fetch(f)).blob());
  const finished = b => {                        // the print's trails and roads, small title and see-through credits
    const c = cv(b.width, b.height), h = b.height, k = b.width / wallSize(R.wall), [cx, cy] = toWorld(R.wall.at); c.drawImage(b, 0, 0);
    const on = ([x, y]) => [b.width / 2 + (x - cx) * k, h / 2 + (y - cy) * k];
    c.lineCap = c.lineJoin = 'round';
    const z = h * .00118, px = z / k, stroke = (path, colour, width, alpha) => { c.strokeStyle = colour; c.lineWidth = width * z; c.globalAlpha = alpha; c.stroke(path); c.globalAlpha = 1; };   // z: one drawing unit
    const add = (path, line) => line.forEach((p, i) => path[i ? 'lineTo' : 'moveTo'](...on(p)));
    for (const [list, width] of [[allMinor, 1.8], [trails.flatMap(t => t.parts), 2.4]]) {
      const paths = new Map(USES.map(([, colour]) => [colour, new Path2D()]));
      for (const m of list) for (const s of strands(m.use, m.line, width, width + .1, px)) add(paths.get(s.colour), s.line);
      for (const path of paths.values()) stroke(path, '#3a1a10', width + 1.3, .45);
      for (const [colour, path] of paths) stroke(path, colour, width, 1);
    }
    const lines = [0, 1, 2, 3].map(() => new Path2D()); for (const r of routes.roads) add(lines[r.key], r.line.map(toWorld));
    lines.forEach((path, i) => i && stroke(path, '#000', ROADS[i] * .9 + .9, 1)); lines.forEach((path, i) => i && stroke(path, '#fff', ROADS[i] * .9, 1));
    // Title: trail orange with a black outline, and an upright triangle track marker beside it.
    const size = h * .036, x = h * .036, y = h * .064, mark = new Path2D(), tall = size * .8, wide = tall * .84, tx = x + wide + size * .32;
    mark.moveTo(x, y); mark.lineTo(x + wide / 2, y - tall); mark.lineTo(x + wide, y); mark.closePath();
    c.font = `700 ${size}px Title`; c.textAlign = 'left';
    c.strokeStyle = '#000'; c.lineWidth = size * .16; c.stroke(mark); c.strokeText(R.wall.title, tx, y);
    c.fillStyle = C.walk; c.fill(mark); c.fillText(R.wall.title, tx, y);
    const write = (text, size, x, y, align, colour) => { c.font = `600 ${size}px ${FONT}`; c.textAlign = align; c.fillStyle = colour; c.shadowColor = 'rgba(0,0,0,.75)'; c.shadowBlur = size * .35; c.fillText(text, x, y); };
    write(R.wall.credit, h * .0125, b.width - h * .02, h - h * .02, 'right', 'rgba(255,255,255,.85)');
    for (const n of R.wall.notes || []) write(n.text, h * .0145, ...on(toWorld(n.at)), n.align || 'left', C.jeep);
    return c.canvas.transferToImageBitmap();
  };
  document.fonts.add(await new FontFace('Title', 'url(scenes/LibreCaslonText-Bold.ttf)').load());
  const w = R.wall, [photo, print] = await Promise.all([load(w.photo), load(w.print).then(finished)]), PW = photo.width, PH = photo.height;
  const c = cv(PW, PH); if (w.mirror) { c.translate(PW, 0); c.scale(-1, 1); } c.drawImage(photo, 0, 0); c.setTransform(1, 0, 0, 1, 0, 0);
  const bare = c.canvas.transferToImageBitmap(); c.drawImage(bare, 0, 0);
  const [mx, my] = w.hang.at, bw = w.hang.cm[0] * w.hang.pxPerCm, bh = bw * print.height / print.width, D = w.hang.deep * w.hang.pxPerCm;
  const near = w.hang.away / (w.hang.away - w.hang.deep), [ex, ey] = w.hang.eye;   // the front stands off the wall, so it looks slightly bigger
  const front = { x: ex + (mx - bw / 2 - ex) * near, y: ey + (my - bh / 2 - ey) * near, w: bw * near, h: bh * near };
  for (const [reach, blur, dark] of [[1.6, 1.5, .15], [.7, .6, .17], [.12, .14, .36]]) {   // soft window light: a wide faint shadow, a closer one, and the dark line of contact
    c.save(); c.globalCompositeOperation = 'multiply'; c.filter = `blur(${blur * D}px)`; c.fillStyle = `rgba(44,42,42,${dark})`;
    c.fillRect(mx - bw / 2 + w.hang.shade[0] * reach * D, my - bh / 2 + w.hang.shade[1] * reach * D, bw, bh); c.restore();
  }
  c.drawImage(print, mx - bw / 2, my - bh / 2, bw, bh); c.fillStyle = 'rgba(20,20,26,.5)'; c.fillRect(mx - bw / 2, my, bw, bh / 2);   // the wrapped edges
  const plate = c.canvas.transferToImageBitmap();
  // The room's light on the canvas: the bare wall behind it, against what pure white would be.
  const l = cv(front.w | 0, front.h | 0); l.filter = 'blur(7px)'; l.drawImage(bare, -front.x, -front.y);
  const g = l.getImageData(0, 0, l.canvas.width, l.canvas.height), q = g.data;
  for (let i = 0; i < q.length; i += 4) { const m = (q[i] + q[i + 1] + q[i + 2]) / 3; for (let j = 0; j < 3; j++) q[i + j] = Math.min(255, (m + (q[i + j] - m) * .4) / w.hang.white * 255); q[i + 3] = 255; }
  // A matte print never reaches black in a bright room, and its weave catches the light a little.
  const mid = q.length / 8 * 4 | 0, haze = `rgb(${q[mid] * .9 | 0},${q[mid + 1] * .9 | 0},${q[mid + 2] * .9 | 0})`; let r = 7;
  for (let i = 0; i < q.length; i += 4) { r = (r * 16807) % 2147483647; const x = (i / 4) % l.canvas.width, y = i / 4 / l.canvas.width | 0, m = .985 + (r / 2147483647 - .5) * .05 + ((x + y) % 4 < 2 ? .008 : -.008); for (let j = 0; j < 3; j++) q[i + j] *= m; }
  l.filter = 'none'; l.putImageData(g, 0, 0);
  return { ...w, plate, print, front, light: l.canvas.transferToImageBitmap(), haze, PW, PH };
})();
function drawWall(c, cam, t) {
  const f = wall.front, k = wallSize(wall) * 512 * 2 ** (cam.zoom + F.zoom) / f.w, [x, y] = project(cam, F, toWorld(wall.at)), shown = ([a, b]) => ease((t - a) / (b - a));
  const room = shown(wall.room), paper = shown(wall.paper);
  c.save(); c.imageSmoothingQuality = 'high'; c.translate(x, y); c.scale(k, k); c.translate(-f.x - f.w / 2, -f.y - f.h / 2);
  if (room) { c.globalAlpha = room; c.drawImage(wall.plate, 0, 0); }
  if (paper) { c.globalAlpha = paper; c.drawImage(wall.print, f.x, f.y, f.w, f.h); if (room) { c.globalAlpha = room; c.globalCompositeOperation = 'multiply'; c.drawImage(wall.light, f.x, f.y, f.w, f.h); c.globalCompositeOperation = 'source-over'; c.globalAlpha = room * .09; c.fillStyle = wall.haze; c.fillRect(f.x, f.y, f.w, f.h); } }
  c.restore();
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
const padding = { left: Math.max(0, 2 * F.cx - VW), right: Math.max(0, VW - 2 * F.cx), top: Math.max(0, 2 * F.cy - VH), bottom: Math.max(0, VH - 2 * F.cy) };
async function draw(t) {
  const cam = cameraAt(R, t, F), gone = wall && t >= wall.room[1];       // once the room is all there, the land behind it needn't be drawn
  if (!gone) {
    const far = ease((11.35 - cam.zoom) / .5);
    map.setLayoutProperty('far', 'visibility', cam.zoom < 11.45 ? 'visible' : 'none'); map.setPaintProperty('far', 'raster-opacity', far);
    if (cam.zoom + F.zoom > (layout === 'tall' ? 9.5 : 10.5) || far < 1) map.setLayoutProperty('sat', 'visibility', 'visible'); else map.setLayoutProperty('sat', 'visibility', 'none');
    map.jumpTo({ center: cam.at, zoom: cam.zoom + F.zoom, padding });
    await settled();
    o.drawImage(map.getCanvas(), 0, 0, W, H);
  }
  o.save(); o.scale(U, U); if (!gone) drawTrails(o, cam, t); if (wall && t > wall.pull[0]) drawWall(o, cam, t); const drawn = drawLabels(o, cam, t); o.restore();
  return drawn;
}
// While pulling back, each frame blends a few moments, as a camera's shutter would.
const blend = document.createElement('canvas'); blend.width = W; blend.height = H; const bl = blend.getContext('2d');
for (const f of list) {
  const t = f / R.fps, moving = wall && t > wall.pull[0] && t < wall.pull[1], parts = moving ? 4 : 1; let drawn;
  for (let i = 0; i < parts; i++) { drawn = await draw(t + i / parts * .5 / R.fps); if (moving) { bl.globalAlpha = 1 / (i + 1); bl.drawImage(out, 0, 0); } }
  if (moving) o.drawImage(blend, 0, 0);
  const clash = [];
  for (let i = 0; i < drawn.length; i++) for (let j = 0; j < i; j++) { const [a, ax, ay, bx, by] = drawn[i], [b, cx, cy, dx, dy] = drawn[j]; if (ax < dx && bx > cx && ay < dy && by > cy) clash.push(`${a} / ${b}`); }
  await fetch(`/frame/${f}`, { method: 'POST', body: await new Promise(r => out.toBlob(r, 'image/jpeg', .96)) });
  say({ frame: f, t: +t.toFixed(2), clash });
}
const m = map.getCenter(), c0 = map.project(m), c1 = project({ x: toWorld([m.lng, m.lat])[0], y: toWorld([m.lng, m.lat])[1], zoom: map.getZoom() - F.zoom }, F, toWorld([m.lng, m.lat]));
say({ done: true, offset: wall && list.at(-1) / R.fps >= wall.room[1] ? 0 : Math.hypot(c0.x - c1[0], c0.y - c1[1]) });
