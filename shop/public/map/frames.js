// Josh's framing page (/frames, app/frames): pick one of the shop's maps, then move, resize and turn its print frame over
// the live map. Nothing here changes the shop. "Copy framings" gives text to paste into the project chat, and
// tools/set-frames.mjs puts it into the saved maps.
import { cleanDesign, designToState, designGeometry, drawDesign, loadDesignFonts, loadTrails, sheetLayout, turned, turnOf, SHEET, SIZES, SEAMLESS } from './js/design.js';
import { buildStyle, attachIcons } from './js/style.js';
import { getKey, loadCatalog, coverage } from './js/linz.js';
import { registerNet } from './js/net.js';
import { register as registerPmtiles } from './js/data.js';
import { registerFx, setFxKey } from './js/looks.js';
import { blendRegion, overview, rough, seaCells } from './js/blend.js';
import { frameLine } from './frame-text.js';

const EARTH = 40075016.686, RAD = Math.PI / 180, A1 = SIZES.A1[0], MARGIN = 50;   // MARGIN: mm of map shown past the sheet's edge, on canvas sides
const WINTER = [167.58, -45.54, 169.43, -44.36];       // where there is winter imagery: AREA in trail-maps/tools/build-season.py
const STORE = 'tm.frames.v1';
let registered = false;

export async function startFrames(root, { maps, signal }) {
const $ = s => root.querySelector(s);
if (!registered) { registered = true; registerNet(); registerFx(); registerPmtiles(); }
const key = getKey(); setFxKey(key);

// ---- The framings ---------------------------------------------------------------------------------
const FIELDS = ['at', 'scale', 'shape', 'turn', 'photo'];
const start = Object.fromEntries(maps.map(m => [m.id, m])), pickFields = f => Object.fromEntries(FIELDS.map(k => [k, structuredClone(f[k])]));
const same = (a, b) => JSON.stringify(pickFields(a)) === JSON.stringify(pickFields(b));
let kept = {}, id = maps[0].id, look = 'satellite', names = true;
try {
  const s = JSON.parse(localStorage.getItem(STORE)) || {};
  // A framing kept from before the shop's own changed is stale: it would undo that change.
  for (const [k, f] of Object.entries(s.kept || {})) if (start[k] && same(f.from, start[k])) kept[k] = f;
  if (start[s.id]) id = s.id;
} catch { /* start fresh */ }
const asked = new URLSearchParams(location.search).get('map');
if (asked) id = maps.find(m => m.id === asked || m.id.split('/')[1] === asked)?.id || id;
const save = () => { try { localStorage.setItem(STORE, JSON.stringify({ kept, id })); } catch { /* private mode */ } };
let f = pickFields(kept[id] || start[id]);
const changed = () => Object.keys(kept);
const kmOf = v => v.scale * A1 / 1e6;
const designOf = v => cleanDesign({ v: 1, at: v.at, km: kmOf(v), turn: v.turn, shape: v.shape, look, photo: v.photo, title: 'Adventure Trails' });

// ---- The map --------------------------------------------------------------------------------------
// Laid out at the print's own size and shrunk, as in the builder, so lines are as wide beside the frame as on the print.
const dpr = Math.min(2.5, devicePixelRatio || 1);
let S = 0.3, gap = null, joined = null, map;
const small = () => innerWidth <= 860;
function styleNow() {
  const d = designOf(f), st = designToState(d), sat = look === 'satellite';
  if (sat) st.imagery = { ...st.imagery, ...(f.photo === SEAMLESS ? { base: SEAMLESS } : joined ? { base: 'blend', blend: joined } : { base: f.photo, fillGaps: true, fill: SEAMLESS }) };
  const c = (on, color, size, font, caps = false) => ({ on, color, size: size / S, font, caps });
  if (names) Object.assign(st.places, { haloWidth: 1.5 / S, cats: {
    city: c(true, '#1b1b1b', 15, 'Roboto Bold', true), town: c(true, '#1b1b1b', 13, 'Roboto Bold'), suburb: c(true, '#333333', 11, 'Roboto Regular'),
    water: c(true, '#1d5f8c', 12, 'Open Sans Italic'), peak: c(true, '#4a3420', 11, 'Roboto Italic'), island: c(true, '#1b1b1b', 12, 'Roboto Regular') } }), st.terrain.labels = true;
  const style = buildStyle(st, { key, tileScale: Math.max(-2, Math.min(3, Math.ceil(Math.log2(S * dpr) - 0.05))) });
  if (sat) style.layers[0].paint['background-color'] = '#93a08f';
  if (gap && sat) {
    style.sources.gap = { type: 'image', url: gap.url, coordinates: gap.corners };
    style.layers.push({ id: 'gap', type: 'raster', source: 'gap', paint: { 'raster-opacity': 0.55, 'raster-fade-duration': 0, 'raster-resampling': 'nearest' } });
  }
  return style;
}
const restyle = () => map.setStyle(styleNow(), { diff: true });
// Screen px per metre on the ground at a latitude.
const perMetre = lat => 512 * 2 ** map.getZoom() * S / (EARTH * Math.cos(lat * RAD));
const toScreen = at => { const p = map.project(at); return [p.x * S, p.y * S]; };
const toMap = ([x, y]) => { const p = map.unproject([x / S, y / S]); return [p.lng, p.lat]; };
const sizeOf = v => { const { w, h } = sheetLayout({ shape: v.shape }), k = kmOf(v) * 1000 / SHEET * perMetre(v.at[1]); return [w * k, h * k]; };

function layout() {
  const stage = $('#stage');
  Object.assign($('#map').style, { width: `${stage.clientWidth / S}px`, height: `${stage.clientHeight / S}px`, transform: `scale(${S})` });
  if (map) { map.setPixelRatio(S * dpr); map.resize(); }
}
// Shows the whole frame with plenty of map around it.
function fit() {
  const stage = $('#stage'), { w, h } = sheetLayout({ shape: f.shape }), c = Math.abs(Math.cos(f.turn * RAD)), s = Math.abs(Math.sin(f.turn * RAD));
  const room = small() ? 0.8 : 0.66;
  S = Math.min(stage.clientWidth * room / (w * c + h * s), stage.clientHeight * room / (w * s + h * c));
  layout();
  map.jumpTo({ center: f.at, zoom: Math.log2(EARTH * Math.cos(f.at[1] * RAD) / (512 * kmOf(f) * 1000 / SHEET)) });
}

// ---- The frame ------------------------------------------------------------------------------------
const LEAST = 5000, MOST = 1.5e6;
let drag = null;
let sheetFor = '', under = false;
function place(el, v) {
  const [w, h] = sizeOf(v), [x, y] = toScreen(v.at);
  Object.assign(el.style, { width: `${w}px`, height: `${h}px`, transform: `translate(${x - w / 2}px, ${y - h / 2}px) rotate(${v.turn}deg)` });
  return w;
}
function drawFrame() {
  const w = place($('#frame'), f);
  // Near the top the turning handle would be out of reach, so it goes to the other end.
  if (!drag) { const [x, y] = toScreen(f.at), r = sizeOf(f)[1] / 2 + 30, a = f.turn * RAD, stage = $('#stage'); under = y - r * Math.cos(a) < 10 || x + r * Math.sin(a) < 10 || x + r * Math.sin(a) > stage.clientWidth - 10; $('#frame').classList.toggle('under', under); }
  $('#was').hidden = same(f, start[id]);
  if (!$('#was').hidden) place($('#was'), start[id]);
  // The title, key and credits as they print, to frame around.
  const d = designOf(f), px = Math.min(2400, Math.round(w * dpr)), sign = JSON.stringify([d, px]), c = $('#furniture');
  if (sign === sheetFor || px < 40) return;
  sheetFor = sign;
  const geo = designGeometry(d, { dpi: px * 25.4 / SIZES.A1[d.shape === 'landscape' ? 1 : 0] });
  c.width = geo.devW; c.height = geo.devH;
  drawDesign(c.getContext('2d'), { design: d }, geo);
}
function readout() {
  const { w, h } = sheetLayout({ shape: f.shape }), k = kmOf(f) / SHEET, n = v => v < 100 ? v.toFixed(1) : Math.round(v);
  $('#size').textContent = `${n(w * k)} × ${n(h * k)} km, 1:${Math.round(f.scale).toLocaleString('en-NZ')} on A1`;
  $('#angle').value = f.turn;
  $('#angle-now').textContent = f.turn ? `${Math.abs(f.turn)}° ${f.turn > 0 ? 'right' : 'left'}` : 'North is up';
  root.querySelectorAll('[data-shape]').forEach(b => b.setAttribute('aria-pressed', b.dataset.shape === f.shape));
  root.querySelectorAll('[data-look]').forEach(b => b.setAttribute('aria-pressed', b.dataset.look === look));
  $('#reset').hidden = !kept[id];
  const n2 = changed().length;
  $('#copy').disabled = !n2;
  $('#copy').textContent = n2 ? `Copy framings (${n2} changed)` : 'No changes to copy';
  for (const o of $('#which').options) { const m = start[o.value]; o.textContent = m.name + (kept[o.value] ? ' (changed)' : ''); }
  $('#which').value = id;
}
// Tidies the numbers to what gets printed, keeps the change and rechecks the photo.
function settle({ check = true } = {}) {
  f.at = f.at.map(v => +v.toFixed(5)); f.scale = Math.round(f.scale); f.turn = turnOf(f.turn);
  if (same(f, start[id])) delete kept[id]; else kept[id] = { ...pickFields(f), from: pickFields(start[id]) };
  drawFrame(); readout(); save();
  loadTrails(designOf(f)).then(moved => { if (moved && !signal.aborted) restyle(); }).catch(() => {});
  if (check) checkPhoto();
}

// ---- Moving it ------------------------------------------------------------------------------------
const local = ([x, y]) => { const [cx, cy] = toScreen(f.at); return turned([x - cx, y - cy], f.turn); };
const point = e => { const t = e.touches?.[0] || e.changedTouches?.[0] || e, r = $('#stage').getBoundingClientRect(); return [t.clientX - r.left, t.clientY - r.top]; };
function grab(e, kind) {
  if (e.button || (e.touches && e.touches.length > 1)) return;
  const p = point(e), [cx, cy] = toScreen(f.at), [w, h] = sizeOf(f);
  if (kind === 'move') { const [x, y] = local(p); if (Math.abs(x) > w / 2 || Math.abs(y) > h / 2) return; }
  e.stopPropagation(); if (e.cancelable) e.preventDefault();
  $('#frame').focus({ preventScroll: true });
  drag = { kind, off: [cx - p[0], cy - p[1]], before: pickFields(f) };
  if (Array.isArray(kind)) {                         // a corner: the opposite one stays where it is
    const back = ([x, y]) => { const [a, b] = turned([x, y], -f.turn); return [cx + a, cy + b]; };
    Object.assign(drag, { anchor: back([-kind[0] * w / 2, -kind[1] * h / 2]), w, h });
  }
  $('#stage').classList.add('dragging');
}
function move(e) {
  if (!drag) return;
  if (e.touches?.length > 1) { f = { ...drag.before }; drop(); return; }   // a second finger: they're zooming the map
  if (e.cancelable) e.preventDefault();
  const p = point(e);
  if (drag.kind === 'move') f.at = toMap([p[0] + drag.off[0], p[1] + drag.off[1]]);
  else if (drag.kind === 'turn') {
    const [cx, cy] = toScreen(f.at); let a = turnOf(Math.atan2(p[0] - cx, cy - p[1]) / RAD + (under ? 180 : 0));
    if (Math.abs(a) < 2) a = 0;                      // easy to get back to north
    f.turn = turnOf(Math.round(a));
  } else {
    const [sx, sy] = drag.kind, { w, h, anchor } = drag, [x, y] = turned([p[0] - anchor[0], p[1] - anchor[1]], f.turn);
    const k = Math.min(MOST / drag.before.scale, Math.max(LEAST / drag.before.scale, (x * sx * w + y * sy * h) / (w * w + h * h)));
    f.scale = drag.before.scale * k;
    const [mx, my] = turned([sx * w * k / 2, sy * h * k / 2], -f.turn);
    f.at = toMap([anchor[0] + mx, anchor[1] + my]);
  }
  drawFrame(); readout();
}
function drop() { if (!drag) return; drag = null; $('#stage').classList.remove('dragging'); settle(); }
const on = (el, type, fn, o) => el.addEventListener(type, fn, { signal, ...o });
for (const [down, mv, up] of [['mousedown', 'mousemove', 'mouseup'], ['touchstart', 'touchmove', 'touchend']]) {
  on($('#stage'), down, e => {
    const h = e.target.closest('[data-corner], [data-turn]');
    if (h) grab(e, h.dataset.corner ? h.dataset.corner.split(',').map(Number) : 'turn');
    else if (e.target.closest('#map')) grab(e, 'move');
  }, { capture: true, passive: false });
  on(window, mv, move, { passive: false }); on(window, up, drop);
}
on(window, 'touchcancel', drop);
on($('#frame'), 'keydown', e => {
  const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], step = e.shiftKey ? 20 : 2;
  if (way) { const [x, y] = toScreen(f.at); f.at = toMap([x + way[0] * step, y + way[1] * step]); }
  else if (e.key === '+' || e.key === '=') f.scale = Math.min(MOST, f.scale * 1.01);
  else if (e.key === '-') f.scale = Math.max(LEAST, f.scale / 1.01);
  else return;
  e.preventDefault(); settle();
});

// ---- Which photos the frame is on -----------------------------------------------------------------
let checkNo = 0, timer;
const say = (text, state) => { $('#photo-note').textContent = text; $('#photo-note').dataset.state = state; };
const years = c => c.yearEnd && c.yearEnd !== c.year ? `${c.year}–${String(c.yearEnd).slice(2)}` : `${c.year}`;
const label = c => `${c.title.split(/ \d/)[0]} ${years(c)}`;
function checkPhoto() {
  clearTimeout(timer);
  const no = ++checkNo;
  $('#photo-row').hidden = look !== 'satellite';
  if (look !== 'satellite') { if (gap || joined) { gap = joined = null; restyle(); } return; }
  say('Checking the photo…', 'wait');
  timer = setTimeout(() => inspect(no).catch(err => { console.warn(err); if (no === checkNo) say('The photo check didn’t load. Move the frame to try again.', 'warn'); }), 400);
}
async function inspect(no) {
  const v = pickFields(f), { w, h } = sheetLayout({ shape: v.shape }), m = MARGIN / A1 * SHEET;
  const k = kmOf(v) / SHEET, cos = Math.cos(v.at[1] * RAD), W = w / 2 + m, H = h / 2 + m;
  const deg = (x, y) => { const [a, b] = turned([x * k, y * k], -v.turn); return [v.at[0] + a / (111.32 * cos), v.at[1] - b / 111.2]; };
  const corners = [[-W, -H], [W, -H], [W, H], [-W, H]].map(p => deg(...p)), xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], region = blendRegion(box);
  const [z, x0, y0, x1, y1] = region.split('/').map(Number), N = 2 ** z, C = 128, cols = (x1 - x0 + 1) * C;
  const cell = ([lng, lat]) => [((lng + 180) / 360 * N - x0) * C, ((1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2 * N - y0) * C];
  // Every spot on the sheet and round its edge that needs a photo: land, that is.
  const G = 120, spots = [], sea = await seaCells(region);
  for (let i = 0; i <= G; i++) for (let j = 0; j <= G; j++) {
    const x = (i / G * 2 - 1) * W, y = (j / G * 2 - 1) * H, [cx, cy] = cell(deg(x, y)).map(Math.floor);
    if (!sea[cy * cols + cx]) spots.push({ i: cy * cols + cx, q: (cy >> 2) * cols / 4 + (cx >> 2), out: Math.abs(x) > w / 2 || Math.abs(y) > h / 2 });
  }
  const catalog = await loadCatalog(), own = catalog.find(c => c.id === v.photo), even = v.photo === SEAMLESS;
  const mine = even ? null : await overview(v.photo, region);
  if (no !== checkNo) return;
  const bare = even ? [] : spots.filter(s => !mine.ok[s.i]), inside = bare.filter(s => !s.out).length;
  const next = inside || bare.length > spots.length * 0.005 ? { photo: v.photo, region } : null;
  const drawn = next && tint(mine.ok, sea, cols, mine.H, lonLat(x0, y0, z), lonLat(x1 + 1, y1 + 1, z));
  if (kept[id]) { kept[id].joins = next ? 'yes' : 'no'; save(); }
  const again = JSON.stringify([next, !!drawn]) !== JSON.stringify([joined, !!gap]);
  joined = next; gap = drawn;
  if (again) restyle();

  // Other surveys that would do.
  const others = catalog.filter(c => c.category === 'Rural Aerial Photos' && !c.draft && c.res && c.res <= 0.4 && c.year && c.id !== v.photo && coverage(box, c.bbox) > 0.6);
  const found = (await Promise.all(others.map(async c => { const ok = await rough(c.id, region).catch(() => null); return ok && { c, share: spots.filter(s => ok[s.q]).length / (spots.length || 1) }; })))
    .filter(o => o && o.share > 0.5).sort((a, b) => (b.share > 0.998) - (a.share > 0.998) || (b.c.yearEnd || b.c.year) - (a.c.yearEnd || a.c.year));
  if (no !== checkNo) return;
  const whole = found.filter(o => o.share > 0.998), option = (value, text) => Object.assign(document.createElement('option'), { value, textContent: text });
  const share = 1 - bare.length / (spots.length || 1), part = q => q > 0.998 ? 'whole frame' : `${Math.min(99, Math.round(q * 100))}% of the land`;
  $('#photo').replaceChildren(...[
    ...(even ? [] : [option(v.photo, `${own ? label(own) : v.photo}: ${next ? part(Math.min(share, 0.99)) : 'whole frame'}`)]),
    ...found.map(o => option(o.c.id, `${label(o.c)}: ${part(o.share)}`)), option(SEAMLESS, 'Satellite 2016: no joins, softer close up')]);
  $('#photo').value = v.photo;
  const instead = whole.length ? ` ${whole.slice(0, 2).map(o => label(o.c)).join(' and ')} would cover all of it.` : ' No single survey here covers all of it.';
  const [w0, s0, e0, n0] = WINTER, cold = start[id].winter && (box[0] < w0 || box[1] < s0 || box[2] > e0 || box[3] > n0);
  $('#winter-note').hidden = !cold;
  if (even) say(kmOf(v) < 25 ? 'The satellite photo has no joins, but it will look soft in print at this size.' : 'The satellite photo has no joins.', kmOf(v) < 25 ? 'warn' : 'ok');
  else if (!next) say('One photo survey covers the whole frame, so there are no joins between surveys.', 'ok');
  else if (inside) say(`The frame runs past this photo survey (shaded orange), so other photos are blended in there.${instead}`, 'warn');
  else say(`The survey covers the sheet, but not the 5 cm round it that shows on canvas sides (shaded orange).${instead}`, 'warn');
}
const lonLat = (x, y, z) => [x / 2 ** z * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) / RAD];
// Orange stripes over the land this survey has no photos of.
function tint(ok, sea, W, H, [w, n], [e, s]) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), im = g.createImageData(W, H);
  for (let i = 0; i < ok.length; i++) if (!ok[i] && !sea[i] && (i % W + (i / W | 0)) % 10 < 4) im.data.set([255, 120, 20, 255], i * 4);
  g.putImageData(im, 0, 0);
  return { url: c.toDataURL(), corners: [[w, n], [e, n], [e, s], [w, s]] };
}

// ---- Controls -------------------------------------------------------------------------------------
function open(next) {
  id = next; f = pickFields(kept[id] || start[id]); gap = joined = null; sheetFor = '';
  fit(); restyle(); settle();
}
const step = n => open(maps[(maps.findIndex(m => m.id === id) + n + maps.length) % maps.length].id);
$('#which').replaceChildren(...maps.map(m => Object.assign(document.createElement('option'), { value: m.id })));
on($('#which'), 'change', e => open(e.target.value));
on($('#prev'), 'click', () => step(-1)); on($('#next'), 'click', () => step(1));
on($('#zoom-in'), 'click', () => map.zoomIn()); on($('#zoom-out'), 'click', () => map.zoomOut());
on($('#fit'), 'click', () => { fit(); restyle(); });
on($('#angle'), 'input', e => { f.turn = turnOf(+e.target.value); drawFrame(); readout(); });
on($('#angle'), 'change', () => settle());
root.querySelectorAll('[data-shape]').forEach(b => on(b, 'click', () => { if (f.shape !== b.dataset.shape) { f.shape = b.dataset.shape; settle(); } }));
root.querySelectorAll('[data-look]').forEach(b => on(b, 'click', () => { look = b.dataset.look; restyle(); readout(); drawFrame(); checkPhoto(); }));
on($('#names'), 'change', e => { names = e.target.checked; restyle(); });
on($('#photo'), 'change', e => { f.photo = e.target.value; gap = joined = null; restyle(); settle(); });
on($('#reset'), 'click', () => { delete kept[id]; open(id); });
on($('#copy'), 'click', async () => {
  const text = `Map framings\n${changed().map(k => frameLine({ ...kept[k], id: k, name: start[k].name })).join('\n')}`;
  $('#text').value = text;
  try { await navigator.clipboard.writeText(text); $('#copied').textContent = 'Copied. Paste it into the project chat and the maps will be redrawn.'; $('#text').hidden = true; }
  catch { $('#copied').textContent = 'Copy this text into the project chat.'; $('#text').hidden = false; $('#text').select(); }
});

// ---- Go -------------------------------------------------------------------------------------------
await loadDesignFonts(designOf(f));
if (signal.aborted) return;
layout();
map = new maplibregl.Map({ container: $('#map'), style: { version: 8, sources: {}, layers: [] }, center: f.at, zoom: 9, attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0, fadeDuration: 0, pixelRatio: S * dpr });
map.touchZoomRotate.disableRotation(); map.keyboard.disable();
attachIcons(map);
map.on('move', drawFrame);
map.on('dataloading', () => $('#busy').classList.add('on')); map.on('idle', () => $('#busy').classList.remove('on'));
map.on('error', e => console.warn(e?.error?.message || e));
on(window, 'resize', () => { layout(); drawFrame(); });
signal.addEventListener('abort', () => map.remove());
open(id);
globalThis.__frames = { get frame() { return pickFields(f); }, toScreen, map };
}
