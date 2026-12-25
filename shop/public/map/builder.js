// The map builder's workings: visitors frame a place, choose a style, and add a marker and a
// title. app/design/ has its page, and takes over once there's a map to hang. The map on screen is the print sheet itself, laid out at its
// nominal size and shrunk to fit, so line widths, labels and names land in the same spots.
import {
  SIZES, LIMITS, TRAIL_COLOURS, DEFAULT_DESIGN, SHEET,
  autoOutline, outlineName, cleanDesign, designGeometry, designToState, designTopo, MOSAIC, SEAMLESS, looksSoft, loadTrails, loadPhoto, drawDesign, loadDesignFonts, sheetLayout,
  zoomForKm, kmForZoom, turnOf, sheetBox, coordText, packDesign, unpackDesign,
} from './js/design.js';
import { buildStyle, attachIcons } from './js/style.js';
import { baseSource, getKey, loadTopoStyle } from './js/linz.js';
import { register as registerPmtiles } from './js/data.js';
import { registerNet } from './js/net.js';
import { registerFx, setFxKey } from './js/looks.js';
import { surveysFor } from './js/surveys.js';

const STORE = 'tm.builder.v2';
const clone = o => structuredClone(o);

// Starting points: [name, slug, centre, km across].
const REGIONS = [
  ['Queenstown', 'queenstown', [168.6626, -45.0112], 16], ['Wānaka', 'wanaka', [169.09, -44.67], 24],
  ['Rotorua', 'rotorua', [176.28, -38.165], 14], ['Nelson', 'nelson', [173.30, -41.31], 18],
  ['Taupō', 'taupo', [176.05, -38.69], 24], ['Christchurch', 'christchurch', [172.69, -43.595], 20],
  ['Wellington', 'wellington', [174.75, -41.295], 16], ['Tongariro', 'tongariro', [175.62, -39.16], 32],
  ['Abel Tasman', 'abel-tasman', [172.97, -40.89], 32], ['Aoraki / Mt Cook', 'aoraki', [170.13, -43.65], 30],
  ['Fiordland', 'fiordland', [167.85, -44.85], 75], ['Aotearoa', 'nz', [172.6, -41.05], 1290],
];

// ---- State -----------------------------------------------------------------------------------

registerNet(); registerFx(); registerPmtiles();

// Brings the page inside root to life. onHang({ design, art }) is called with a finished design and its
// pictures (see picturesOf). Returns { stop, link, reopen }.
export async function startBuilder(root, { onHang, signal }) {
const $ = s => root.querySelector(s);
const $$ = s => [...root.querySelectorAll(s)];
let design = clone(DEFAULT_DESIGN);
// The place's name is only offered as a hint in an empty title box: maps start with the shop's small title.
let place = 'Queenstown';
const params = new URLSearchParams(location.search), order = params.get('order');

async function startingDesign() {
  // An order's own design, from the link in its email. Looking at it leaves the visitor's own saved one alone.
  if (order) {
    try {
      const res = await fetch(`/api/custom-design?order=${encodeURIComponent(order)}`);
      design = cleanDesign((await res.json()).design); return;
    } catch { toast('That order’s design couldn’t be opened.'); }
  }
  const linked = new URLSearchParams(location.hash.slice(1)).get('d');
  if (linked) {
    try { design = await unpackDesign(linked); history.replaceState(null, '', location.pathname + location.search); return; }
    catch { toast('That link couldn’t be opened.'); }
  }
  const want = (params.get('region') || '').toLowerCase();
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE)); } catch { /* start fresh */ }
  if (saved && (!want || saved.region === want)) {
    try { design = cleanDesign(saved.design); place = saved.place || place; return; } catch { /* start fresh */ }
  }
  if (!want) return;
  const r = REGIONS.find(x => x[1] === want);
  if (r) Object.assign(design, { at: r[2], km: r[3] }), place = r[0];
  else {
    const p = (await loadPlaces()).find(x => fold(x[0]).replace(/[^a-z0-9]+/g, '-') === want);
    if (p) Object.assign(design, { at: [p[2], p[3]], km: kmFor(p) }), place = p[0];
  }
}

let saveTimer;
function save() {
  if (order) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(STORE, JSON.stringify({ design, place, region: params.get('region')?.toLowerCase() })); } catch { /* private mode or full */ }
  }, 300);
}

let toastTimer;
function toast(msg, ms = 5000) {
  $('#toast').textContent = msg; $('#toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').hidden = true; }, ms);
}

// ---- Map ---------------------------------------------------------------------------------------

await startingDesign();
if (signal.aborted) return null;
const key = getKey();
setFxKey(key);
let map = null, topo = null, scale = 1;
const dpr = () => Math.min(2.5, window.devicePixelRatio || 1);

function styleNow(pr) {
  // Photo tiles to suit the pixels actually on screen, not the full print's worth.
  const tileScale = Math.max(-2, Math.min(3, Math.ceil(Math.log2(pr) - 0.05)));
  const st = designToState(design);
  const style = buildStyle(st, { key, topo, tileScale });
  // Close in, a calm green-grey shows while photos load, not the sea colour the print uses for gaps.
  if (design.look === 'satellite' && design.km <= MOSAIC) style.layers[0].paint['background-color'] = '#93a08f';
  return style;
}

function layoutSheet() {
  const { w, h } = sheetLayout(design), stage = $('#stage');
  const small = innerWidth <= 860, padX = small ? 20 : 96, padY = small ? 34 : 72;
  scale = Math.max(0.05, Math.min((stage.clientWidth - padX) / w, (stage.clientHeight - padY) / h));
  const sw = w * scale, sh = h * scale, el = $('#sheet').style;
  el.width = `${sw}px`; el.height = `${sh}px`;
  el.left = `${(stage.clientWidth - sw) / 2}px`; el.top = `${(stage.clientHeight - sh) / 2 - (small ? 6 : 4)}px`;
  Object.assign($('#map').style, { width: `${w}px`, height: `${h}px`, transform: `scale(${scale})` });
  const over = $('#over'); over.width = Math.round(sw * dpr()); over.height = Math.round(sh * dpr());
  if (map) { map.setPixelRatio(scale * dpr()); map.resize(); }
  drawOver();
}

// Puts the map where the design says.
function frameMap() {
  map.jumpTo({ center: design.at, zoom: zoomForKm(design.km, design.at[1]), bearing: design.turn });
}

function startMap() {
  layoutSheet();
  try {
    map = new maplibregl.Map({
      container: $('#map'), style: styleNow(scale * dpr()), center: design.at, zoom: zoomForKm(design.km, design.at[1]), bearing: design.turn,
      // It turns (right drag, or two fingers) but never tilts.
      pixelRatio: scale * dpr(), attributionControl: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0,
      fadeDuration: 0, keyboard: true, doubleClickZoom: true,
      // Limits at the latitude where they're tightest, so a view can never be outside what a design allows.
      minZoom: zoomForKm(LIMITS.maxKm, -34), maxZoom: zoomForKm(LIMITS.minKm, -47.5),
    });
  } catch {
    $('#busy').textContent = 'This browser can’t show the map. Try a different browser.'; $('#busy').classList.add('on');
    return;
  }
  attachIcons(map);
  frameMap();
  map.on('move', () => { design.turn = turnOf(map.getBearing()); syncTurn(); requestAnimationFrame(drawOver); });
  map.on('moveend', readMap);
  map.on('dataloading', () => $('#busy').classList.add('on'));
  map.on('idle', () => $('#busy').classList.remove('on'));
  map.on('click', onMapClick);
  map.on('error', e => {
    if ([401, 403].includes(e?.error?.status)) toast('The map isn’t loading. Try again in a few minutes.');
    else console.warn(e?.error?.message || e);
  });
  // Contours need LINZ's own styling, which arrives separately.
  map.once('load', () => { if (designToState(design).terrain.contours) restyle(); });
  $('#attrib-eox').hidden = ![SEAMLESS, 'blend'].includes(designToState(design).imagery.base);
  shownKm = design.km;
  checkPhoto();
}

let shownKm = null;
function readMap() {
  const c = map.getCenter();
  design.at = [+c.lng.toFixed(5), +c.lat.toFixed(5)];
  design.turn = turnOf(map.getBearing());
  design.km = +kmForZoom(map.getZoom(), c.lat).toFixed(3);
  // Line widths and detail follow the area covered.
  if (shownKm !== design.km) restyle();
  syncControls(); drawOver(); save(); checkPhoto(); checkTrails();
}
// The "4WD access" words and the finer lines follow what's in view.
function checkTrails() { loadTrails(design).then(moved => { if (moved) { restyle(); drawOver(); } }).catch(err => console.warn(err)); }

function restyle() {
  shownKm = design.km;
  if (!map) return;
  const st = designToState(design);
  if (st.terrain.contours && !topo) loadTopoStyle().then(s => { topo = designTopo(s); restyle(); }).catch(() => toast('Contours didn’t load. Try again.'));
  map.setStyle(styleNow(scale * dpr()), { diff: true });
  $('#attrib-eox').hidden = ![SEAMLESS, 'blend'].includes(st.imagery.base);
}

let fontsFor = '';
function drawOver() {
  const c = $('#over'), ctx = c.getContext('2d');
  const geo = designGeometry(design, { dpi: scale * dpr() * SHEET * 25.4 / SIZES.A1[0] });
  ctx.clearRect(0, 0, c.width, c.height);
  drawDesign(ctx, { design }, { ...geo, devW: c.width, devH: c.height });
  // Fetch any lettering this text still needs, then draw once more with it.
  const need = [design.look, design.font, design.title, design.subtitle].join('|');
  if (need !== fontsFor) { fontsFor = need; loadDesignFonts(design).then(drawOver); }
}

// After any change made in the panel.
function changed({ style = true, layout = false } = {}) {
  if (layout) { layoutSheet(); if (map) { frameMap(); checkPhoto(); } }
  if (style) { restyle(); checkTrails(); }
  if (style && !layout) checkPhoto();
  syncControls(); drawOver(); save();
}

$('#zoom-in').onclick = () => map?.zoomIn();
$('#zoom-out').onclick = () => map?.zoomOut();

// The slider runs the way the map turns on screen, which is the opposite of a bearing. It catches on north.
$('#turn').oninput = e => { const v = +e.target.value; map?.jumpTo({ bearing: Math.abs(v) < 4 ? 0 : -v }); };
$('#north').onclick = $('#north-up').onclick = () => map?.easeTo({ bearing: 0, duration: 300 });
function syncTurn() {
  const v = -design.turn || 0;
  if (Math.abs(+$('#turn').value - v) >= 1) $('#turn').value = v;
  const words = v ? `${Math.round(Math.abs(v))}° ${v > 0 ? 'right' : 'left'}` : 'North is up';
  $('#turn-now').textContent = words; $('#turn').setAttribute('aria-valuetext', words);
  $('#north-up').hidden = !v;
  $('#north svg').style.transform = `rotate(${v}deg)`;
}
let sizeTimer;
const watching = new ResizeObserver(() => {
  if (!$('#stage').clientWidth) return;               // hidden while the map hangs on the wall
  clearTimeout(sizeTimer); sizeTimer = setTimeout(() => { layoutSheet(); if (map) frameMap(); }, 80); });
watching.observe($('#stage'));

// ---- Steps ---------------------------------------------------------------------------------------

const STEPS = ['place', 'look', 'trails', 'marker', 'title'];
let step = 0;
function go(i, focus = false) {
  if (placing) endPlacing();
  step = Math.max(0, Math.min(STEPS.length - 1, i));
  STEPS.forEach((s, n) => {
    $(`#s-${s}`).hidden = n !== step;
    $(`#t-${s}`).setAttribute('aria-selected', n === step);
    $(`#t-${s}`).tabIndex = n === step ? 0 : -1;
  });
  if (focus) $(`#t-${STEPS[step]}`).focus();
  $('.body').scrollTop = 0;
  $('#back').hidden = step === 0;
  $('#next').textContent = step < STEPS.length - 1 ? `Next: ${$(`#t-${STEPS[step + 1]}`).textContent.toLowerCase()}` : 'Preview and order';
}
STEPS.forEach((s, i) => { $(`#t-${s}`).onclick = () => go(i); });
$('.steps').onkeydown = e => { if (e.key === 'ArrowRight') go(step + 1, true); else if (e.key === 'ArrowLeft') go(step - 1, true); };
$('#next').onclick = () => (step < STEPS.length - 1 ? go(step + 1) : hang());
$('#back').onclick = () => go(step - 1);

// ---- Simple controls: data-group="path" buttons and data-check="path" boxes -----------------------------

// The outline button shows what's drawn; choosing the one that reads best goes back to following the style.
const read = path => path === 'trails.outline' ? outlineName(design) : path.split('.').reduce((o, k) => o[k], design);
const write = (path, v) => {
  if (path === 'trails.outline' && v === autoOutline(design)) v = 'auto';
  const ks = path.split('.'), last = ks.pop();
  ks.reduce((o, k) => o[k], design)[last] = v;
};

$('#trail-colours').innerHTML = Object.entries(TRAIL_COLOURS).map(([k, c]) => `<button type="button" data-v="${k}"><svg viewBox="0 0 80 52"><rect width="80" height="52" fill="#81927c"/>
  ${[['walk', 'M8 19C26 6 40 32 72 14'], ['bike', 'M8 40C30 26 46 50 72 34']].map(([w, p]) => `<path d="${p}" fill="none" stroke="${c.casing}" stroke-width="7" stroke-linecap="round"/><path d="${p}" fill="none" stroke="${c[w]}" stroke-width="4.4" stroke-linecap="round"/>`).join('')}</svg>${c.label}</button>`).join('');

$$('[data-group]').forEach(g => g.addEventListener('click', e => {
  const b = e.target.closest('[data-v]');
  if (!b || read(g.dataset.group) === b.dataset.v) return;
  write(g.dataset.group, b.dataset.v);
  changed({ style: !['font', 'shape'].includes(g.dataset.group), layout: g.dataset.group === 'shape' });
}));
$$('[data-check]').forEach(c => c.addEventListener('change', () => { write(c.dataset.check, c.checked); changed({ style: c.dataset.check !== 'key' }); }));

function syncControls() {
  syncTurn();
  renderPhotos();
  $$('[data-group]').forEach(g => g.querySelectorAll('[data-v]').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === read(g.dataset.group))));
  $$('[data-check]').forEach(c => { c.checked = read(c.dataset.check); });
  $('#trail-style').hidden = design.trails.show === 'none';
  $('#contour-note').hidden = design.km <= 60;
  for (const k of ['title', 'subtitle']) if (document.activeElement !== $(`#${k}`)) $(`#${k}`).value = design[k];
  $('#title').placeholder = place.slice(0, LIMITS.title); $('#subtitle').placeholder = coordText(design.at);
  $('#tone').hidden = design.look !== 'blank';
  $('#lettering').hidden = !design.title.trim();
  $('#place-marker').textContent = design.marker ? 'Move marker' : 'Place marker';
  $('#remove-marker').hidden = !design.marker;
}

for (const k of ['title', 'subtitle']) $(`#${k}`).addEventListener('input', e => { design[k] = e.target.value; changed({ style: false }); });

// ---- Which photo ------------------------------------------------------------------------------------
// Finds the surveys that cover this spot. Keeps the current one while it still does, otherwise moves to
// the newest. `photoReady` settles once the choice is made, and ordering waits for it. The even satellite
// picture is always on offer, and stays chosen wherever the map goes.
let photoReady = Promise.resolve(), photoNo = 0, surveys = [];
function checkPhoto() {
  const no = ++photoNo;
  renderPhotos();
  if (design.look !== 'satellite') return;
  photoReady = (async () => {
    await new Promise(r => setTimeout(r, 350));
    if (no !== photoNo) return;
    try {
      const { list, pick } = design.km > MOSAIC ? { list: [], pick: design.photo } : await surveysFor(sheetBox(design));
      if (no !== photoNo) return;
      // One for each year, and the one in use.
      surveys = list.filter((s, i) => s.id === design.photo || !list.some((o, j) => o.years === s.years && (o.id === design.photo || o.cover > s.cover || (o.cover === s.cover && j < i)))).slice(0, 6);
      const keep = design.photo === SEAMLESS || design.km > MOSAIC || list.some(s => s.id === design.photo);
      if (!keep) design.photo = pick;
      if (list.some(s => s.id === design.photo) && !surveys.some(s => s.id === design.photo)) surveys.push(list.find(s => s.id === design.photo));
      if (await loadPhoto(design) || !keep) { restyle(); drawOver(); save(); }
    } catch (err) { console.warn(err); return; }      // keep what's showing
    if (no === photoNo) renderPhotos();
  })();
}

const photoOpen = () => !$('#photo-menu').hidden;
function closePhotos({ focus = false } = {}) {
  $('#photo-menu').hidden = true; $('#change-photo').setAttribute('aria-expanded', false); $('#change-photo span').textContent = 'Change photo';
  if (focus) $('#change-photo').focus();
}
// One tile from the middle of the map, so people can see what they'd get.
function photoThumb(id) {
  const z = Math.max(6, Math.min(15, Math.round(zoomForKm(design.km, design.at[1])) + 1)), N = 2 ** z, [lng, lat] = design.at;
  const x = Math.floor((lng + 180) / 360 * N), y = Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * N);
  return baseSource(id, key, 256).tiles[0].replace('{z}', z).replace('{x}', x).replace('{y}', y);
}
function renderPhotos() {
  const even = design.km > MOSAIC || !design.photo || design.photo === SEAMLESS;
  $('#photo').hidden = design.look !== 'satellite';
  if (design.look !== 'satellite') closePhotos();
  $('#soft').hidden = !looksSoft(design);
  const now = even ? SEAMLESS : design.photo;
  const options = [
    { id: SEAMLESS, name: 'Satellite, 2016', about: design.km > MOSAIC ? 'Zoom in for aerial photos' : 'No joins, softer close up' },
    ...(design.km > MOSAIC ? [] : surveys.map(s => ({ id: s.id, name: `Aerial, ${s.years}`, about: 'Sharp close up' }))),
  ];
  const sign = JSON.stringify([options, now, photoThumb(SEAMLESS)]);
  if (!photoOpen() || $('#photos').dataset.sign === sign) return;
  $('#photos').dataset.sign = sign;
  const had = $('#photos').contains(document.activeElement);
  $('#photos').replaceChildren(...options.map(o => {
    const b = document.createElement('button'), i = document.createElement('img'), t = document.createElement('span'), a = document.createElement('small');
    b.type = 'button'; b.setAttribute('aria-pressed', o.id === now);
    i.src = photoThumb(o.id); i.alt = ''; t.textContent = o.name; a.textContent = o.about; t.append(a); b.append(i, t);
    b.onclick = () => {
      design.photo = o.id; photoNo++; changed({ style: false });
      photoReady = loadPhoto(design).catch(() => {}).then(() => { restyle(); drawOver(); });
    };
    return b;
  }));
  if (had) $('#photos [aria-pressed=true]')?.focus();
}
$('#change-photo').onclick = () => {
  if (photoOpen()) return closePhotos();
  $('#photo-menu').hidden = false; $('#change-photo').setAttribute('aria-expanded', true); $('#change-photo span').textContent = 'Done';
  renderPhotos();
};
$('#photo').addEventListener('keydown', e => { if (e.key === 'Escape' && photoOpen()) { e.stopPropagation(); closePhotos({ focus: true }); } });

// ---- Place search ----------------------------------------------------------------------------------------

const KINDS = { t: 'Town', p: 'Place', m: 'Peak', h: 'Hut', r: 'Trail', w: 'Trail' };
const fold = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
let places = null;
function loadPlaces() {
  places ||= fetch('/map/places.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(j => j.places.map(p => [...p, fold(p[0])]));
  places.catch(() => { places = null; });
  return places;
}
const kmFor = p => (p[1] === 't' ? 14 : p[1] === 'r' || p[1] === 'w' ? Math.max(4, Math.min(LIMITS.maxKm * 0.8, p[4] * 1.05)) : 9);
const dist = (a, b) => Math.hypot((a[2] - b[2]) * 82, (a[3] - b[3]) * 111);

let found = [], pick = -1, searchNo = 0;
async function search() {
  const q = fold($('#q').value.trim()), ul = $('#results'), no = ++searchNo;
  if (q.length < 2) { closeSearch(); return; }
  let all;
  try { all = await loadPlaces(); } catch { all = null; }
  if (no !== searchNo) return;                         // they've typed more since
  if (!all) { ul.innerHTML = '<li>Search isn’t working. Drag the map instead.</li>'; ul.hidden = false; return; }
  const hits = [];
  all.forEach((p, i) => {
    const at = p[5].indexOf(q);
    if (at < 0) return;
    const start = at === 0 ? 0 : /[\s/(-]/.test(p[5][at - 1]) ? 1 : 2;
    hits.push([p[5] === q ? -1 : start, i]);           // the list already runs towns, routes, places, peaks…
  });
  found = hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 7).map(h => all[h[1]]);
  const towns = all.filter(p => p[1] === 't');
  ul.textContent = '';
  found.forEach((p, i) => {
    const li = document.createElement('li'), sm = document.createElement('small');
    const near = towns.reduce((a, b) => (dist(p, b) < dist(p, a) ? b : a));
    li.id = `r${i}`; li.setAttribute('role', 'option'); li.textContent = p[0];
    sm.textContent = KINDS[p[1]] + (near[0] !== p[0] && p[4] < 120 ? ` near ${near[0]}` : '');
    li.append(sm); li.onpointerdown = e => { e.preventDefault(); choose(i); };
    ul.append(li);
  });
  if (!found.length) ul.innerHTML = '<li>No results. Try a nearby town.</li>';
  ul.hidden = false; $('#q').setAttribute('aria-expanded', 'true');
  mark(found.length ? 0 : -1);
}
function mark(i) {
  pick = i;
  $$('#results [role=option]').forEach((li, n) => li.setAttribute('aria-selected', n === i));
  if (i >= 0) $('#q').setAttribute('aria-activedescendant', `r${i}`); else $('#q').removeAttribute('aria-activedescendant');
}
function closeSearch() { searchNo++; $('#results').hidden = true; $('#q').setAttribute('aria-expanded', 'false'); mark(-1); }
function choose(i) { const p = found[i]; closeSearch(); $('#q').value = p[0]; $('#q').blur(); moveTo(p[0], [p[2], p[3]], kmFor(p)); }
function moveTo(name, at, km) {
  Object.assign(design, { at, km });
  place = name;
  if (map) { frameMap(); readMap(); } else changed();
}
$('#q').onfocus = () => { loadPlaces().catch(() => {}); if ($('#q').value) search(); };
$('#q').oninput = search;
$('#q').onblur = closeSearch;
$('#q').onkeydown = e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (found.length) mark((pick + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length); }
  else if (e.key === 'Enter' && pick >= 0) choose(pick);
  else if (e.key === 'Escape') closeSearch();
};
REGIONS.forEach(([name, , at, km]) => {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = name; b.onclick = () => moveTo(name, at, km);
  $('#regions').append(b);
});

// ---- Marker ---------------------------------------------------------------------------------------------------

let placing = false;
$('#place-marker').onclick = () => {
  if (!map) return;
  placing = true;
  $('#hint').hidden = false; $('#stage').classList.add('placing');
  map.doubleClickZoom.disable();
};
function endPlacing() {
  placing = false;
  $('#hint').hidden = true; $('#stage').classList.remove('placing');
  map.doubleClickZoom.enable();
}
function onMapClick(e) {
  if (!placing) return;
  design.marker = [+e.lngLat.lng.toFixed(5), +e.lngLat.lat.toFixed(5)];
  endPlacing(); changed({ style: false });
}
$('#remove-marker').onclick = () => { design.marker = null; changed({ style: false }); };
$('#hint-cancel').onclick = endPlacing;
document.addEventListener('keydown', e => { if (e.key === 'Escape' && placing) endPlacing(); }, { signal });

// ---- Up close ------------------------------------------------------------------------------------------------------

let closeMap = null;
$('#closeup').onclick = () => {
  if (!map) return;
  const dlg = $('#close-dlg'), host = $('#close-map');
  dlg.showModal();
  const k = SIZES.A1[0] / 25.4 * 96 / SHEET;             // nominal sheet px → real CSS px on an A1
  const inner = document.createElement('div');
  Object.assign(inner.style, { width: `${host.clientWidth / k}px`, height: `${host.clientHeight / k}px`, transform: `scale(${k})` });
  host.replaceChildren(inner);
  closeMap = new maplibregl.Map({ container: inner, style: styleNow(k * dpr()), center: design.at, zoom: map.getZoom(), bearing: design.turn, pixelRatio: k * dpr(),
    attributionControl: false, dragRotate: false, touchPitch: false, scrollZoom: false, doubleClickZoom: false, touchZoomRotate: false, boxZoom: false, keyboard: false, fadeDuration: 0 });
  attachIcons(closeMap);
};
$('#close-x').onclick = () => $('#close-dlg').close();
$('#close-dlg').addEventListener('close', () => { closeMap?.remove(); closeMap = null; $('#close-map').replaceChildren(); });

// ---- On the wall ------------------------------------------------------------------------------------------------------

// The pictures the shop's size and material step needs (app/picker): the sheet with 5 cm more map all
// round, its top left corner in detail, and the sheet as it's cut. MARGIN and CORNER are lib/pictures.ts's, in cm.
const MARGIN = 5, CORNER = { width: 53, height: 49, perCm: 40 }, SHEET_PX = 1400;
async function picturesOf() {
  const [short] = SIZES.A1, perMm = SHEET / short, geo = dpi => designGeometry(design, { dpi, bleed: MARGIN * 10 });
  const { W, H } = geo(1).paper;
  const draw = async (w, h, pxPerMm) => {              // the top left w × h mm of the sheet and its margin
    const host = document.createElement('div');
    Object.assign(host.style, { position: 'fixed', left: '-99999px', top: '0', width: `${w * perMm}px`, height: `${h * perMm}px` });
    document.body.append(host);
    const zoom = zoomForKm(design.km, design.at[1]), pr = pxPerMm / perMm;
    const m = new maplibregl.Map({ container: host, style: styleNow(pr), center: design.at, zoom, bearing: design.turn, pixelRatio: pr, preserveDrawingBuffer: true, interactive: false, attributionControl: false, fadeDuration: 0, maxCanvasSize: [8192, 8192] });
    try {
      attachIcons(m);
      m.jumpTo({ center: m.unproject([(w - W / 2) * perMm, (h - H / 2) * perMm]) });
      await new Promise((ok, no) => { m.once('idle', ok); setTimeout(() => no(new Error('the map took too long')), 90_000); });
      const c = document.createElement('canvas'), ctx = c.getContext('2d'), g = geo(pxPerMm * 25.4);
      c.width = Math.round(w * pxPerMm); c.height = Math.round(h * pxPerMm);
      ctx.drawImage(m.getCanvas(), 0, 0, c.width, c.height);
      drawDesign(ctx, { design }, g);
      return c;
    } finally { m.remove(); host.remove(); }
  };
  const url = c => new Promise((ok, no) => c.toBlob(b => (b ? ok(URL.createObjectURL(b)) : no(new Error('no picture'))), 'image/jpeg', 0.92));
  await loadDesignFonts(design);
  const [sheet, corner] = await Promise.all([draw(W, H, SHEET_PX / W), draw(CORNER.width * 10, CORNER.height * 10, CORNER.perCm / 10)]);
  const cut = document.createElement('canvas'), edge = MARGIN * 10 * SHEET_PX / W;
  cut.width = Math.round(sheet.width - edge * 2); cut.height = Math.round(sheet.height - edge * 2);
  cut.getContext('2d').drawImage(sheet, -edge, -edge);
  const [a, b, d] = await Promise.all([sheet, corner, cut].map(url));
  return { sheet: a, corner: b, whole: d, orientation: design.shape };
}

let hanging = false;
async function hang() {
  if (hanging || !map) return;
  if (placing) endPlacing();
  hanging = true; root.inert = true; $('#hanging').hidden = false;
  try {
    await photoReady;
    await Promise.all([loadTrails(design), loadPhoto(design)]);
    restyle();
    const done = cleanDesign(design), art = await picturesOf();
    if (!signal.aborted) onHang({ design: done, art, soft: looksSoft(done) });
  } catch (err) { console.error(err); toast('The preview didn’t load. Check your connection and try again.'); }
  hanging = false; root.inert = false; $('#hanging').hidden = true;
}

const link = async () => `${location.origin}${location.pathname}#d=${await packDesign(design)}`;
$('#restart').onclick = () => {
  if (placing) endPlacing();
  const before = { design, place };
  design = clone(DEFAULT_DESIGN); place = 'Queenstown';
  changed({ layout: true }); go(0);
  // Undo beats an "are you sure?".
  const t = $('#toast'), b = document.createElement('button');
  toast('Design cleared. ', 9000);
  b.type = 'button'; b.className = 'link'; b.style.color = '#fff'; b.textContent = 'Undo';
  b.onclick = () => { ({ design, place } = before); changed({ layout: true }); t.hidden = true; };
  t.append(b);
};

// ---- Go --------------------------------------------------------------------------------------------------------------------

go(params.has('wall') || order ? STEPS.length - 1 : 0); syncControls();
startMap();
checkTrails();
if (params.has('wall') || order) hang();             // back from the payment page, or looking at an order
if (params.has('wall')) history.replaceState(history.state, '', location.pathname);     // once is enough: a reload goes back to designing
return {
  link,
  stop() { watching.disconnect(); map?.remove(); closeMap?.remove(); map = null; },
  get design() { return design; }, get map() { return map; },      // for tests
};
}
