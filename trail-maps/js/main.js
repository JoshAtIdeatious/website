import { getKey, setCustomKey, isCustomKey, loadCatalog, loadTopoStyle, FIXED_BASES, findBase, intersects, coverage, BASEMAPS, registerS2 } from './linz.js';
import { PRESETS, LICENCES, GRADES, fetchOSM, fetchDOC, parseFile, bboxOf } from './sources.js';
import { TRAIL_COLORS, ACCESS_CREDIT } from './trail-lines.js';
import { buildStyle, attachIcons, FONTS, DASHES, ROAD_CLASSES, PLACE_CATS, roadLook, OSM_ROADS_QUERY, bikeStripe } from './style.js';
import { checkData, register as registerPmtiles } from './data.js';
import { registerNet } from './net.js';
import { registerSeason, isWinter, WINTER_CREDIT } from './season.js';
import { registerFx, setFxKey, LOOKS, SEA_DEFAULT } from './looks.js';
import { printGeometry, boundsOf, niceScale, renderPrint, encode, pdfWriter, tileScaleFor, worldFile, download, paperSize } from './export.js';

const $ = s => document.querySelector(s);
const STORE = 'tm.state.v1';

// ---- State ------------------------------------------------------------------------

const DEFAULTS = {
  view: { center: [168.6626, -45.0312], zoom: 12.5 },
  imagery: { base: 'aerial', opacity: 1, brightness: 0, contrast: 0, saturation: 0, fillGaps: true, s2: { from: '', to: '', cloud: 20, label: '', searchid: null } },
  terrain: { hillshade: false, hillshadeStrength: 0.35, contours: false, contourColor: '#c8691a', contourOpacity: 0.7, labels: true },
  labelFont: 'Open Sans Bold',
  look: { mode: 'photo', strength: 1 },
  season: 'summer',                         // 'winter' needs the tiles tools/build-season.py makes
  sea: { natural: true, colour: SEA_DEFAULT, glow: 0.45 },
  places: {
    halo: '#ffffff', haloWidth: 1.6,
    cats: {
      city: { on: true, color: '#1b1b1b', size: 16, font: 'Roboto Bold', caps: true },
      town: { on: true, color: '#1b1b1b', size: 13, font: 'Roboto Bold', caps: false },
      suburb: { on: true, color: '#333333', size: 11, font: 'Roboto Regular', caps: false },
      water: { on: true, color: '#1d5f8c', size: 12, font: 'Open Sans Italic', caps: false },
      peak: { on: true, color: '#4a3420', size: 11, font: 'Roboto Italic', caps: false },
      island: { on: true, color: '#1b1b1b', size: 12, font: 'Roboto Regular', caps: false },
    },
  },
  layers: [],
  print: {
    paper: 'A3', orientation: 'portrait', customW: 500, customH: 700, dpi: 300, bleed: 0,
    scaleMode: 'fit', scale: 25000, title: '', subtitle: '', titleFont: 'Barlow Condensed',
    showTitle: true, showLegend: true, showScale: true, showNorth: true, showAttribution: true, showCropMarks: false,
    credits: '', creditsEdited: false, format: 'png', worldFile: false, frame: true,
    publisher: '', showFinePrint: true, safety: true, creditsPlacement: 'strip', legendPos: 'bottom', legendScale: '1', legendFooter: '',
    imageDetail: 0, quality: '0.9', targetMB: 100,
  },
};

const clone = o => JSON.parse(JSON.stringify(o));
function merge(def, saved) {
  if (!saved || typeof saved !== 'object' || Array.isArray(def)) return saved ?? def;
  const out = { ...def };
  for (const k of Object.keys(saved)) out[k] = (def[k] && typeof def[k] === 'object' && !Array.isArray(def[k])) ? merge(def[k], saved[k]) : saved[k];
  return out;
}

let state = clone(DEFAULTS);
try {
  const saved = JSON.parse(localStorage.getItem(STORE) || 'null');
  if (saved) state = merge(clone(DEFAULTS), saved);
} catch { /* ignore */ }
state.layers.forEach(l => { l.status = l.data ? 'ok' : 'empty'; l.error = null; });

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const c = map.getCenter();
    state.view = { center: [c.lng, c.lat], zoom: map.getZoom() };
    const strip = s => JSON.stringify({ ...s, layers: s.layers.map(({ status, error, ...l }) => l) });
    try { localStorage.setItem(STORE, strip(state)); }
    catch {
      try { localStorage.setItem(STORE, strip({ ...state, layers: state.layers.map(l => ({ ...l, data: null })) })); } catch { /* full */ }
    }
  }, 400);
}

let key = getKey();
let dataMeta = null;   // pre-built NZ trail tiles, if available
let catalog = null;
let topo = null;

// ---- Map ----------------------------------------------------------------------------

// Remember exactly what the map was created with: syncMap diffs against this, so
// state changes made before the map finishes loading are still applied.
registerNet();
registerFx();
registerSeason();
setFxKey(key);
registerPmtiles();
const initialStyle = buildStyle(state, { key });
const map = new maplibregl.Map({
  container: 'map',
  style: initialStyle,
  center: state.view.center,
  zoom: state.view.zoom,
  maxZoom: 21,
  dragRotate: false,
  pitchWithRotate: false,
  touchPitch: false,
  attributionControl: false,
  hash: false,
});
map.touchZoomRotate.disableRotation();
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
const attrib = new maplibregl.AttributionControl({ compact: true, customAttribution: '' });
map.addControl(attrib, 'bottom-right');
attachIcons(map);
window.__map = map;

// Apply a new style without tearing the map down: add/remove only what changed.
const applied = { sources: new Map(), layers: new Map(), data: new Map() };
function syncMap() {
  if (!map.isStyleLoaded() && !map._loaded) { map.once('load', syncMap); return; }
  const style = buildStyle(state, { key, topo });
  const srcKey = s => JSON.stringify({ ...s, data: undefined });

  const replace = new Set();
  for (const [id, s] of Object.entries(style.sources)) {
    if (applied.sources.has(id) && applied.sources.get(id) !== srcKey(s)) replace.add(id);
  }
  const newLayers = new Map(style.layers.map(l => [l.id, l]));
  for (const id of map.getLayersOrder()) {
    const nl = newLayers.get(id);
    if (!nl || JSON.stringify(nl) !== applied.layers.get(id) || replace.has(nl.source) || !style.sources[nl.source] && nl.source) {
      map.removeLayer(id); applied.layers.delete(id);
    }
  }
  for (const id of [...applied.sources.keys()]) {
    if (!style.sources[id] || replace.has(id)) {
      if (map.getSource(id)) map.removeSource(id);
      applied.sources.delete(id); applied.data.delete(id);
    }
  }
  for (const [id, s] of Object.entries(style.sources)) {
    if (!map.getSource(id)) {
      map.addSource(id, s); applied.sources.set(id, srcKey(s)); applied.data.set(id, s.data);
    } else if (s.type === 'geojson' && applied.data.get(id) !== s.data) {
      map.getSource(id).setData(s.data); applied.data.set(id, s.data);
    }
  }
  for (const l of style.layers) {
    if (!map.getLayer(l.id)) { map.addLayer(l); applied.layers.set(l.id, JSON.stringify(l)); }
  }
  const want = style.layers.map(l => l.id);
  const have = map.getLayersOrder();
  if (want.join() !== have.join()) want.forEach(id => map.moveLayer(id));
  updateAttribution();
  save();
}

map.on('load', () => {
  const init = initialStyle;
  for (const [id, src] of Object.entries(init.sources)) {
    applied.sources.set(id, JSON.stringify({ ...src, data: undefined }));
    applied.data.set(id, src.data);
  }
  for (const l of init.layers) applied.layers.set(l.id, JSON.stringify(l));
  loadTopoStyle().then(s => { topo = s; syncMap(); }).catch(err => toast(`Couldn’t load contours and labels: ${err.message}`));
  syncMap();
  updateFrame();
});
map.on('error', e => {
  const msg = e?.error?.message || '';
  if (/401|403/.test(msg) || e?.error?.status === 403) toast('LINZ didn’t accept the map key. Check Settings.');
});
map.on('move', updateFrame);
let liveTimer;
map.on('moveend', () => {
  renderImagery(); save();
  // Live layers follow the map: reload once the view goes beyond what they loaded.
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => {
    const need = fetchBbox();
    for (const L of state.layers) {
      if (!isLive(L) || !L.visible || L.status === 'loading' || !L.loadedBbox) continue;
      if (!inside(need, L.loadedBbox)) loadLayer(L);
    }
  }, 700);
});
window.addEventListener('resize', updateFrame);

// ---- Toast ------------------------------------------------------------------------------

let toastTimer;
function toast(msg, ms = 4200) {
  const el = $('#toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// ---- Tabs ------------------------------------------------------------------------------

document.querySelectorAll('.tabs [role=tab]').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.tabs [role=tab]').forEach(x => x.setAttribute('aria-selected', x === b));
  document.querySelectorAll('.tab').forEach(t => { t.hidden = t.id !== `tab-${b.dataset.tab}`; });
  if (b.dataset.tab === 'print') updateSummary();
}));

// ---- Imagery -----------------------------------------------------------------------------
// The tab asks three questions: what kind of map, when, and in what style.

function viewBbox() {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
}

function setsInView() {
  if (!catalog) return [];
  const v = viewBbox();
  return catalog
    .filter(c => intersects(v, c.bbox))
    .filter(c => c.category !== 'Topographic')
    .map(c => ({ ...c, cov: coverage(v, c.bbox) }))
    .filter(c => c.cov > 0.02);
}
const isAerialSet = c => c.category !== 'Satellite Imagery' && c.category !== 'Topographic';

const yearLabel = c => c.year ? (c.yearEnd && c.yearEnd !== c.year ? `${c.year}–${String(c.yearEnd).slice(2)}` : `${c.year}`) : '—';

function mapKind() {
  const id = state.imagery.base;
  if (state.look.mode === 'illustrated') return 'illustrated';
  if (id === 's2' || id.startsWith('eox')) return 'satellite';
  if (id.startsWith('nz-topo')) return 'topo';
  const c = catalog?.find(x => x.id === id);
  if (c?.category === 'Satellite Imagery') return 'satellite';
  if (c?.category === 'Topographic') return 'topo';
  return 'aerial';
}

// One entry per year: the set that covers most of the view, then the sharpest.
function yearOptions() {
  const scanned = $('#show-scanned').checked;
  const byYear = new Map();
  for (const c of setsInView().filter(isAerialSet)) {
    if (!scanned && c.category === 'Scanned Aerial Imagery') continue;
    const y = c.yearEnd || c.year;
    if (!y) continue;
    const cur = byYear.get(y);
    const score = x => (x.cov >= 0.6 ? 1 : 0) * 10 + x.cov - (x.res || 1) * 0.5 - (x.draft ? 2 : 0);
    if (!cur || score(c) > score(cur)) byYear.set(y, c);
  }
  return [...byYear.entries()].sort((a, b) => b[0] - a[0]).map(([y, c]) => ({ y, c }));
}

function renderImagery() {
  const kind = mapKind();
  document.querySelectorAll('#kinds [data-kind]').forEach(b => b.setAttribute('aria-pressed', b.dataset.kind === kind));
  for (const k of ['aerial', 'satellite', 'topo', 'illustrated']) $(`#panel-${k}`).hidden = k !== kind;
  $('#panel-style').hidden = kind === 'topo' || kind === 'illustrated';

  const b = findBase(catalog, state.imagery.base, state.imagery);
  const src = b.licence === 'copernicus' ? 'Copernicus Sentinel-2' : b.licence === 'eox' ? 'Sentinel-2 cloudless by EOX' : 'Toitū Te Whenua LINZ';
  $('#base-title').textContent = kind === 'illustrated' ? 'Illustrated map' : b.id === 'aerial' ? 'Latest aerial photos (best available)' : b.title;
  $('#base-meta').textContent = kind === 'illustrated' ? 'Source: LINZ topographic data' :
    [b.res ? `${b.res} m per pixel` : '', `Source: ${src}`].filter(Boolean).join(' · ');

  if (kind === 'aerial' && catalog) {
    const opts = yearOptions();
    const cur = state.imagery.base;
    $('#year-chips').innerHTML = `<button type="button" class="chip" data-id="aerial" aria-pressed="${cur === 'aerial'}" title="The newest photos everywhere, stitched together">Latest</button>` +
      opts.map(({ y, c }) => `<button type="button" class="chip ${c.cov < 0.9 ? 'partial' : ''}" data-id="${c.id}" aria-pressed="${c.id === cur}"
        title="${esc(c.title)} · ${c.res} m · covers ${Math.round(c.cov * 100)}% of view">${y}</button>`).join('');
    const sel = opts.find(o => o.c.id === cur)?.c || catalog.find(x => x.id === cur);
    $('#year-note').textContent = cur === 'aerial'
      ? `${opts.length} years of photos here. Dashed years only cover part of the view; the latest photos fill the gaps.`
      : sel ? `${sel.title} · ${sel.res} m · ${sel.cov != null ? `covers ${Math.round(sel.cov * 100)}% of view` : ''}` : '';
    renderImageryList();
  }
  if (kind === 'topo') {
    const grid = !state.imagery.base.endsWith('-gridless');
    $('#topo-grid').checked = grid;
    document.querySelectorAll('#topo-chips [data-topo]').forEach(x => x.setAttribute('aria-pressed', state.imagery.base.startsWith(x.dataset.topo)));
    document.querySelectorAll('#topo-chips .chip').forEach(x => x.classList.add('chip'));
  }
  if (kind === 'satellite') {
    renderS2Grid();
    document.querySelectorAll('#s2-presets [data-s2]').forEach(x => x.setAttribute('aria-pressed',
      x.dataset.s2 === 'eox' ? state.imagery.base.startsWith('eox') : state.imagery.base === 's2' && state.imagery.s2.preset === x.dataset.s2));
  }
  renderLook();
}

// The detailed list (in "All imagery sets") for anyone who wants a specific survey.
function renderImageryList() {
  const sets = setsInView().filter(isAerialSet).filter(c => $('#show-scanned').checked || c.category !== 'Scanned Aerial Imagery')
    .sort((a, b) => (b.yearEnd || 0) - (a.yearEnd || 0) || (a.res || 9) - (b.res || 9));
  $('#imagery-list').innerHTML = sets.map(c => `
    <li><button type="button" data-id="${c.id}" aria-current="${c.id === state.imagery.base}">
      <span class="yr">${yearLabel(c)}</span>
      <span><span class="t">${esc(c.title)}</span>
      <span class="m">${c.res ? `${c.res} m` : ''} <span class="cov" title="${Math.round(c.cov * 100)}% of view"><i style="width:${Math.round(c.cov * 100)}%"></i></span>
      ${c.draft ? '<span class="tag">Draft</span>' : ''}</span></span>
    </button></li>`).join('') || '<li class="muted small" style="padding:10px">No aerial photo sets here. Try zooming in over New Zealand.</li>';
}

function setBase(id) {
  state.imagery.base = id;
  if (state.look.mode === 'illustrated') state.look.mode = state.look.prevMode || 'photo';
  syncMap();
  renderImagery();
  refreshCredits();
}

function setKind(kind) {
  if (kind === 'illustrated') {
    if (state.look.mode !== 'illustrated') state.look.prevMode = state.look.mode;
    state.look.mode = 'illustrated';
    syncMap(); renderImagery(); refreshCredits();
    return;
  }
  if (state.look.mode === 'illustrated') state.look.mode = state.look.prevMode || 'photo';
  if (kind === 'aerial') setBase(state.imagery.lastAerial || 'aerial');
  else if (kind === 'topo') setBase('nz-topo50-new-zealand-mainland-gridless');
  else if (kind === 'satellite') {
    if (state.imagery.s2.searchid) setBase('s2');
    else pickS2((s2Options().find(o => o.k === 'win' && !o.label.includes('so far')) || s2Options()[0]).key);
  }
}

// Older/newer with [ and ] (aerial years for this area).
function step(dir) {
  if (mapKind() === 'satellite') { stepS2(dir); return; }
  if (mapKind() !== 'aerial') return;
  const ids = ['aerial', ...yearOptions().map(o => o.c.id)];   // newest → oldest
  let i = ids.indexOf(state.imagery.base);
  i = Math.max(0, Math.min(ids.length - 1, (i < 0 ? 0 : i) + (dir < 0 ? 1 : -1)));
  setBase(ids[i]);
}

$('#kinds').addEventListener('click', e => { const b = e.target.closest('[data-kind]'); if (b) setKind(b.dataset.kind); });
$('#year-chips').addEventListener('click', e => {
  const b = e.target.closest('[data-id]');
  if (!b) return;
  state.imagery.lastAerial = b.dataset.id;
  setBase(b.dataset.id);
});
$('#imagery-list').addEventListener('click', e => { const b = e.target.closest('button[data-id]'); if (b) { state.imagery.lastAerial = b.dataset.id; setBase(b.dataset.id); } });
$('#show-scanned').addEventListener('change', renderImagery);
$('#topo-chips').addEventListener('click', e => {
  const b = e.target.closest('[data-topo]');
  if (b) setBase(b.dataset.topo + ($('#topo-grid').checked ? '' : '-gridless'));
});
$('#topo-grid').addEventListener('change', () => setBase(state.imagery.base.replace(/-gridless$/, '') + ($('#topo-grid').checked ? '' : '-gridless')));

// ---- Sentinel-2 by date ----------------------------------------------------------------
const iso = d => d.toISOString().slice(0, 10);
function s2Preset(kind) {
  // Southern-hemisphere seasons; pick the most recent complete one.
  const now = new Date(), y = now.getUTCFullYear(), m = now.getUTCMonth() + 1;
  const season = (startM, endM, label) => {
    // most recent year where the season has ended
    let sy = y;
    const endDate = yy => new Date(Date.UTC(endM < startM ? yy + 1 : yy, endM, 0));
    while (endDate(sy) > now) sy--;
    return { from: iso(new Date(Date.UTC(sy, startM - 1, 1))), to: iso(endDate(sy)), label: `${label} ${endM < startM ? `${sy}–${String(sy + 1).slice(2)}` : sy}` };
  };
  if (kind === 'winter') return season(6, 8, 'Winter');
  if (kind === 'spring') return season(9, 11, 'Spring');
  if (kind === 'summer') return season(12, 2, 'Summer');
  if (kind === 'autumn') return season(3, 5, 'Autumn');
  const from = new Date(now); from.setUTCMonth(from.getUTCMonth() - 3);
  return { from: iso(from), to: iso(now), label: 'Last 3 months' };
}
// Every season back to 2018 (southern hemisphere), newest first, for the grid and ◀ ▶.
const SEASONS = [['sum', 'Summer', 12, 2], ['aut', 'Autumn', 3, 5], ['win', 'Winter', 6, 8], ['spr', 'Spring', 9, 11]];
function s2Options() {
  const now = new Date(), out = [];
  for (let y = now.getUTCFullYear(); y >= 2018; y--) {
    for (const [k, name, sm, em] of SEASONS) {
      const fromY = sm > em ? y - 1 : y;                         // summer starts in December of the year before
      const from = new Date(Date.UTC(fromY, sm - 1, 1)), to = new Date(Date.UTC(y, em, 0));
      if (from > now) continue;
      const partial = to > now;
      if (partial && now - from < 30 * 86400000) continue;      // under a month of imagery so far
      out.push({ key: `${y}-${k}`, y, k, from: iso(from), to: iso(partial ? now : to),
        label: `${name} ${k === 'sum' ? `${fromY}–${String(y).slice(2)}` : y}${partial ? ' (so far)' : ''}` });
    }
  }
  return out.sort((a, b) => b.from.localeCompare(a.from));
}
function renderS2Grid() {
  const opts = s2Options(), cur = state.imagery.base === 's2' ? state.imagery.s2.preset : null;
  const years = [...new Set(opts.map(o => o.y))];
  $('#s2-grid').innerHTML = '<span></span>' + SEASONS.map(([, n]) => `<span class="h">${n}</span>`).join('') +
    years.map(y => `<span class="y">${y}</span>` + SEASONS.map(([k]) => {
      const o = opts.find(x => x.key === `${y}-${k}`);
      return o ? `<button type="button" class="ssn-${k}" data-s2key="${o.key}" aria-pressed="${cur === o.key}" title="${o.label}: ${o.from} to ${o.to}">${k === 'sum' ? `’${String(y - 1).slice(2)}–${String(y).slice(2)}` : y}</button>` : '<span></span>';
    }).join('')).join('');
  const i = opts.findIndex(o => o.key === cur);
  $('#s2-pos').textContent = i >= 0 ? `${i + 1} / ${opts.length}` : `${opts.length} seasons`;
}
function pickS2(key) {
  const o = s2Options().find(x => x.key === key);
  if (!o) return;
  state.imagery.s2.preset = key;
  $('#s2-from').value = o.from; $('#s2-to').value = o.to;
  showS2(o.label);
}
function stepS2(dir) {   // dir −1 = older
  const opts = s2Options();
  let i = opts.findIndex(o => o.key === state.imagery.s2.preset);
  i = i < 0 ? 0 : Math.max(0, Math.min(opts.length - 1, i - dir));
  pickS2(opts[i].key);
}
$('#s2-grid').addEventListener('click', e => { const b = e.target.closest('[data-s2key]'); if (b) pickS2(b.dataset.s2key); });
$('#s2-prev').addEventListener('click', () => stepS2(-1));
$('#s2-next').addEventListener('click', () => stepS2(1));

function renderS2() {
  const s = state.imagery.s2;
  if (!s.from) Object.assign(s, s2Preset('winter'));
  $('#s2-from').value = s.from; $('#s2-to').value = s.to;
  $('#s2-cloud').value = s.cloud; $('#s2-cloud-v').textContent = `${s.cloud}%`;
}
let s2Req = 0;
async function showS2(label) {
  const s = state.imagery.s2;
  const want = { from: $('#s2-from').value, to: $('#s2-to').value, cloud: parseInt($('#s2-cloud').value, 10) };
  if (!want.from || !want.to || want.from > want.to) { toast('Pick a valid date range'); return; }
  want.label = label || `${want.from} → ${want.to}`;
  const req = ++s2Req;                       // only the newest request may change the map
  const st = $('#s2-status');
  st.innerHTML = '<i class="spin"></i> Finding the clearest images…';
  try {
    const id = await registerS2(want);
    if (req !== s2Req) return;
    Object.assign(s, want, { searchid: id });
    if (map.getZoom() < 9) map.easeTo({ zoom: 9.2 });
    setBase('s2');
    st.textContent = `${s.label}, up to ${s.cloud}% cloud. The clearest days are used, but small patches of cloud can slip through.`;
  } catch (err) {
    if (req === s2Req) st.textContent = `Couldn’t load satellite imagery: ${err.message}`;
  }
}
$('#s2-presets').addEventListener('click', e => {
  const b = e.target.closest('[data-s2]');
  if (!b) return;
  if (b.dataset.s2 === 'eox') { setBase('eox-s2-2016'); return; }
  state.imagery.s2.preset = b.dataset.s2;
  const p = s2Preset(b.dataset.s2);
  $('#s2-from').value = p.from; $('#s2-to').value = p.to;
  showS2(p.label);
});
$('#s2-cloud').addEventListener('input', e => { $('#s2-cloud-v').textContent = `${e.target.value}%`; });
$('#s2-show').addEventListener('click', () => { state.imagery.s2.preset = 'custom'; showS2(); });
renderS2();
if (state.imagery.base === 's2') showS2(state.imagery.s2.label);   // re-register on reload (ids are deterministic)

loadCatalog().then(c => { catalog = c; renderImagery(); refreshCredits(); })
  .catch(err => { $('#imagery-list').innerHTML = `<li class="muted small" style="padding:10px">Couldn’t load LINZ catalogue (${esc(err.message)}).</li>`; });

// Sliders and toggles bound straight to state.
function bind(sel, obj, prop, { num = false, check = false, after } = {}) {
  const el = $(sel);
  const get = () => (check ? el.checked : num ? parseFloat(el.value) : el.value);
  const set = () => { if (check) el.checked = !!obj()[prop]; else el.value = obj()[prop] ?? ''; };
  set();
  el.addEventListener(check || el.tagName === 'SELECT' ? 'change' : 'input', () => { obj()[prop] = get(); after ? after() : syncMap(); });
  return set;
}
const IMG = () => state.imagery, TER = () => state.terrain, PR = () => state.print;
const setters = [
  bind('#img-opacity', IMG, 'opacity', { num: true }),
  bind('#img-brightness', IMG, 'brightness', { num: true }),
  bind('#img-contrast', IMG, 'contrast', { num: true }),
  bind('#img-saturation', IMG, 'saturation', { num: true }),
  bind('#img-fill', IMG, 'fillGaps', { check: true }),
  bind('#t-hillshade', TER, 'hillshade', { check: true }),
  bind('#t-hillshade-strength', TER, 'hillshadeStrength', { num: true }),
  bind('#t-contours', TER, 'contours', { check: true }),
  bind('#t-contour-color', TER, 'contourColor'),
  bind('#t-contour-opacity', TER, 'contourOpacity', { num: true }),
  bind('#t-labels', TER, 'labels', { check: true }),
  bind('#sea-natural', () => state.sea, 'natural', { check: true, after: () => { renderLook(); syncMap(); } }),
  bind('#sea-colour', () => state.sea, 'colour', { after: () => { clearTimeout(lookTimer); lookTimer = setTimeout(syncMap, 250); } }),
  bind('#sea-glow', () => state.sea, 'glow', { num: true, after: () => { clearTimeout(lookTimer); lookTimer = setTimeout(syncMap, 250); } }),
];
// ---- Map look --------------------------------------------------------------------------
const LOOK_HINTS = {
  photo: 'As photographed.',
  illustrated: 'Clean shapes instead of a photo.',
  poster: 'Flat map colours from the photo. Snow on the day shows as white, so pick a winter image for snowy peaks.',
  watercolour: 'Painted washes on paper, soft trails and ink labels. Exports get a handwritten title.',
};
function renderLook() {
  const m = state.look.mode === 'illustrated' ? (state.look.prevMode || 'photo') : state.look.mode;
  document.querySelectorAll('#looks [data-look]').forEach(b => b.setAttribute('aria-pressed', b.dataset.look === m));
  $('#look-hint').textContent = LOOK_HINTS[m];
  $('#look-strength-row').hidden = m === 'photo' || m === 'illustrated';
  $('#look-strength').value = state.look.strength;
  // Natural sea only applies to photos (the other looks paint their own water).
  $('#sea-group').hidden = m !== 'photo' || /topo\d/.test(state.imagery.base);
  $('#sea-natural').closest('#sea-group').querySelectorAll('.indent').forEach(r => { r.hidden = !state.sea.natural; });
}
$('#looks').addEventListener('click', e => {
  const b = e.target.closest('[data-look]');
  if (!b) return;
  state.look.mode = b.dataset.look;
  renderImagery(); syncMap(); refreshCredits();
});
let lookTimer;
$('#look-strength').addEventListener('input', e => {
  state.look.strength = parseFloat(e.target.value);
  clearTimeout(lookTimer); lookTimer = setTimeout(syncMap, 250);   // re-processes tiles, so debounce
});

// ---- Place labels -----------------------------------------------------------------------
function renderPlaceEditor() {
  const P = state.places;
  const fontOpts = cur => FONTS.map(f => `<option ${f === cur ? 'selected' : ''}>${f}</option>`).join('');
  $('#place-cats').innerHTML = PLACE_CATS.map(c => {
    const st = P.cats[c.k];
    return `<div class="pcat ${st.on ? '' : 'off'}" data-cat="${c.k}">
      <label class="check"><input type="checkbox" data-p="on" ${st.on ? 'checked' : ''}> ${c.label}</label>
      <div class="pcat__row">
        <input type="color" data-p="color" value="${st.color}" title="Colour">
        <input type="number" data-p="size" min="2" max="40" step="0.25" value="${st.size}" title="Size (px)">
        <select data-p="font" title="Font">${fontOpts(st.font)}</select>
        <label class="caps" title="Capitals"><input type="checkbox" data-p="caps" ${st.caps ? 'checked' : ''}>AA</label>
      </div>
    </div>`;
  }).join('');
  $('#place-halo').value = P.halo;
  $('#place-halo-w').value = P.haloWidth;
}
$('#place-cats').addEventListener('input', e => {
  const el = e.target, row = el.closest('[data-cat]');
  if (!row || !el.dataset.p) return;
  const st = state.places.cats[row.dataset.cat];
  st[el.dataset.p] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (parseFloat(el.value) || st.size) : el.value;
  row.classList.toggle('off', !st.on);
  syncMap();
});
$('#place-halo').addEventListener('input', e => { state.places.halo = e.target.value; syncMap(); });
$('#place-halo-w').addEventListener('input', e => { state.places.haloWidth = parseFloat(e.target.value); syncMap(); });
$('#t-labels').addEventListener('change', () => { $('#place-editor').hidden = !state.terrain.labels; });

$('#img-reset').addEventListener('click', () => {
  Object.assign(state.imagery, { opacity: 1, brightness: 0, contrast: 0, saturation: 0 });
  setters.forEach(s => s()); syncMap();
});

// ---- Trail layers ------------------------------------------------------------------------

const uid = () => Math.random().toString(36).slice(2, 8);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function renderPresetGrid() {
  const groups = {};
  for (const [id, p] of Object.entries(PRESETS)) if (id !== 'file') (groups[p.group] ||= []).push([id, p]);
  $('#preset-grid').innerHTML = Object.entries(groups).map(([g, items]) => `
    <h3>${esc(g)} <span class="muted small" style="text-transform:none;letter-spacing:0">· ${[...new Set(items.map(([, p]) => LICENCES[p.source].licence))].join(' / ')}, commercial OK</span></h3>
    <div class="preset-grid">${items.map(([id, p]) => `
      <button type="button" class="preset" data-preset="${id}">
        <i style="background:${p.kind === 'roads' ? `linear-gradient(90deg,${p.style.hwyColor} 50%,#999 50%)` : p.style.colorBy === 'grade' ? `linear-gradient(90deg,${GRADES.slice(0, 4).map(g => g.color).join(',')})` : p.style.color};${p.style.color === '#ffffff' || p.style.color === '#f5f5f5' ? 'outline:1px solid #999' : ''}"></i>
        <span><b>${esc(p.name)}</b><span>${esc(p.desc)}</span></span>
      </button>`).join('')}</div>`).join('');
}
renderPresetGrid();

$('#btn-add-layer').addEventListener('click', () => $('#dlg-add').showModal());
$('#preset-grid').addEventListener('click', e => {
  const b = e.target.closest('[data-preset]');
  if (!b) return;
  $('#dlg-add').close();
  addLayer(b.dataset.preset);
});

function addLayer(presetId, extra = {}) {
  const p = PRESETS[presetId];
  const L = {
    id: uid(), preset: presetId, name: p.name, source: p.source, kind: p.kind, visible: true,
    style: { ...clone(p.style), labelFont: state.labelFont }, data: null, status: 'empty', expanded: false,
    query: p.custom ? p.query : undefined, attribution: '',
    mode: dataMeta && p.tiles ? 'tiles' : 'live', ...extra,
  };
  if (L.kind === 'roads') {
    L.style.labelFont = 'Open Sans Regular';
    if (hasRoadTiles()) { L.source = 'osm'; L.mode = 'tiles'; L.status = 'ok'; }
    state.layers.push(L);
  } else state.layers.unshift(L);
  renderLayers(); syncMap(); refreshCredits();
  if (isLive(L)) loadLayer(L);
  else if (L.source === 'linz' && L.kind !== 'roads') toast('LINZ tracks appear as you zoom in.');
  return L;
}

function fetchBbox() {
  let b = viewBbox();
  if (state.print.frame) {
    const f = boundsOf(map, printGeometry(map, state.print));
    b = [Math.min(b[0], f[0]), Math.min(b[1], f[1]), Math.max(b[2], f[2]), Math.max(b[3], f[3])];
  }
  return b;
}

const controllers = new Map();
function padBbox(b, f) {
  const dx = (b[2] - b[0]) * f, dy = (b[3] - b[1]) * f;
  return [b[0] - dx, b[1] - dy, b[2] + dx, b[3] + dy];
}
const inside = (a, b) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];

async function loadLayer(L) {
  const need = fetchBbox();
  if ((need[2] - need[0]) * (need[3] - need[1]) > 8) {
    L.status = 'error'; L.error = 'Too far out to load live. Zoom in, or switch to pre-built data.'; renderLayers(); return;
  }
  // Load a margin around the view so small pans don't trigger a reload.
  let b = padBbox(need, 0.35);
  if ((b[2] - b[0]) * (b[3] - b[1]) > 8) b = need;
  controllers.get(L.id)?.abort();
  const ctl = new AbortController();
  controllers.set(L.id, ctl);
  L.status = 'loading'; L.error = null; renderLayers();
  try {
    const p = PRESETS[L.preset];
    const data = L.source === 'osm' ? await fetchOSM(L.query || p.query, b, ctl.signal) : await fetchDOC(p.service, b, ctl.signal);
    L.data = data; L.status = 'ok'; L.loadedBbox = b;
    if (!data.features.length) toast(`${L.name}: nothing here`);
  } catch (err) {
    if (err.name === 'AbortError') return;
    L.status = 'error'; L.error = err.message;
  } finally {
    if (controllers.get(L.id) === ctl) controllers.delete(L.id);
  }
  renderLayers(); syncMap();
}

$('#btn-reload-all').addEventListener('click', () => state.layers.filter(isLive).forEach(loadLayer));

$('#file-input').addEventListener('change', async e => {
  for (const file of e.target.files) {
    try {
      const { data, kind } = await parseFile(file);
      const L = addLayer('file', { name: file.name.replace(/\.[^.]+$/, ''), kind, data, status: 'ok' });
      if (kind === 'point') L.style = { ...clone(PRESETS['osm-huts'].style), color: '#a020f0', icon: 'circle', labelFont: state.labelFont };
      syncMap(); renderLayers();
      const bb = bboxOf(data);
      if (bb) map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: 60, maxZoom: 15 });
    } catch (err) { toast(`${file.name}: ${err.message}`); }
  }
  e.target.value = '';
  $('#dlg-add').close();
});

const ICON = {
  eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.5 6.6A17.6 17.6 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h4M12 17h8" stroke="currentColor" stroke-width="1.8"/><circle cx="16" cy="7" r="2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="10" cy="17" r="2" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="1.8"/></svg>',
};

function swatch(L) {
  const s = L.style;
  if (L.kind === 'roads') return `<svg class="layer__sw" viewBox="0 0 26 14" style="background:#8a8f7a"><line x1="0" y1="7" x2="13" y2="7" stroke="${s.casingColor}" stroke-width="7"/><line x1="0" y1="7" x2="13" y2="7" stroke="${s.hwyColor}" stroke-width="5"/><line x1="13" y1="7" x2="26" y2="7" stroke="${s.casingColor}" stroke-width="5"/><line x1="13" y1="7" x2="26" y2="7" stroke="${s.color}" stroke-width="3"/></svg>`;
  if (L.kind === 'point') return `<span class="layer__sw" style="display:grid;place-items:center"><i style="width:12px;height:12px;border-radius:50%;background:${s.color};box-shadow:0 0 0 2px ${s.casing ? s.casingColor : 'transparent'},0 0 0 3px rgba(0,0,0,.2)"></i></span>`;
  const col = s.colorBy === 'grade' ? GRADES.slice(0, 4).map(g => g.color) : [s.color];
  const dash = DASHES[s.dash];
  const w = Math.min(6, s.width + 1);
  const da = dash ? `stroke-dasharray="${dash.map(v => Math.max(v, 0.3) * w).join(' ')}"` : '';
  const lines = col.map((c, i) => `<line x1="${i * 26 / col.length}" y1="7" x2="${(i + 1) * 26 / col.length}" y2="7" stroke="${c}" stroke-width="${w}" ${da} stroke-linecap="${dash && s.dash.includes('dot') ? 'round' : 'butt'}"/>`).join('');
  const bs = bikeStripe(s), k = w / s.width, sy = Math.min(13, 7 + bs.off * k);
  const stripe = (L.source === 'osm' || L.source === 'file') && s.bike === 'side' ? `<line x1="0" y1="${sy}" x2="26" y2="${sy}" stroke="${s.bikeColor}" stroke-width="${Math.max(0.6, Math.min(4, bs.bw * k))}"/>` : '';
  return `<svg class="layer__sw" viewBox="0 0 26 14" style="background:#8a8f7a">${s.casing ? `<line x1="0" y1="7" x2="26" y2="7" stroke="${s.casingColor}" stroke-width="${w + 3}"/>` : ''}${lines}${stripe}</svg>`;
}

const isLive = L => (L.source === 'osm' || L.source === 'doc') && L.mode !== 'tiles';
const hasRoadTiles = () => !!dataMeta?.counts?.roads;
const builtDate = () => dataMeta ? new Date(dataMeta.built).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

function statusText(L) {
  if (L.mode === 'tiles') return `<span>All of NZ · updated ${builtDate()}</span>`;
  if (L.status === 'loading') return '<span><i class="spin"></i> Loading…</span>';
  if (L.status === 'error') return `<span class="err">${esc(L.error)}</span>`;
  if (L.source === 'linz') return '<span>All of NZ</span>';
  if (L.data) return `<span>${L.data.features.length.toLocaleString()} features · ${LICENCES[L.source].name}</span>`;
  return '<span>Not loaded</span>';
}

function layerBody(L) {
  const s = L.style;
  const p = PRESETS[L.preset];
  const opt = (v, cur, label = v) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${label}</option>`;
  const mm = v => (v * 25.4 / 96).toFixed(2);
  let h = `<label class="row">Name <input type="text" data-k="name" value="${esc(L.name)}"></label>`;
  if (L.kind === 'roads') {
    const rsrc = L.source !== 'osm' ? 'linz' : L.mode === 'tiles' ? 'pre' : 'osm';
    h += `<label class="row">Data <select data-roadsrc>
        ${hasRoadTiles() ? `<option value="pre" ${rsrc === 'pre' ? 'selected' : ''}>OpenStreetMap, pre-built (all zooms)</option>` : ''}
        <option value="linz" ${rsrc === 'linz' ? 'selected' : ''}>LINZ (instant, all of NZ)</option>
        <option value="osm" ${rsrc === 'osm' ? 'selected' : ''}>OpenStreetMap, live (newest edits)</option></select></label>
      <p class="muted small" style="margin:0 0 8px">${rsrc === 'pre'
        ? 'Every road in NZ. Highways show from country scale, every street from about 1:1,000,000.'
        : rsrc === 'osm' ? 'Loads roads for the area on screen and follows you as you move.'
        : 'Small roads appear from about 1:150,000. Further out you’ll only see highways on screen, though exports still include them. Switch to OpenStreetMap to see every road.'}</p>
      <div class="row">Show <div class="road-classes">${ROAD_CLASSES.slice().reverse().map(c => `<label class="check"><input type="checkbox" data-c="${c.k}" ${s.classes[c.k] ? 'checked' : ''}> ${c.label}</label>`).join('')}</div></div>
      <div class="row">Highways <input type="color" data-s="hwyColor" value="${s.hwyColor}"></div>
      <div class="row">Roads <input type="color" data-s="color" value="${s.color}"></div>
      <div class="row">Gravel <div class="split"><input type="color" data-s="gravelColor" value="${s.gravelColor}"><label class="check"><input type="checkbox" data-s="gravelDash" ${s.gravelDash ? 'checked' : ''}> dashed</label></div></div>
      <label class="row">Width <span class="split"><input type="range" data-s="width" data-num min="0.4" max="6" step="0.1" value="${s.width}"><span class="muted small" data-mm>${mm(s.width)} mm</span></span></label>
      <div class="row">Casing <div class="split"><input type="checkbox" data-s="casing" ${s.casing ? 'checked' : ''}><input type="color" data-s="casingColor" value="${s.casingColor}"><input type="range" data-s="casingWidth" data-num min="0.25" max="3" step="0.25" value="${s.casingWidth}"></div></div>`;
  } else if (L.kind !== 'point') {
    h += `<div class="row">Colour <div class="split"><input type="color" data-s="color" value="${s.color}">
      ${p.grades || L.source === 'file' ? `<select data-s="colorBy">${opt('single', s.colorBy, 'Single colour')}${opt('grade', s.colorBy, 'By difficulty')}</select>` : ''}</div></div>
      <label class="row">Width <span class="split"><input type="range" data-s="width" data-num min="0.5" max="8" step="0.1" value="${s.width}"><span class="muted small" data-mm>${mm(s.width)} mm</span></span></label>
      <label class="row">Line <select data-s="dash">${Object.keys(DASHES).map(d => opt(d, s.dash, { solid: 'Solid', dash: 'Dashed', longdash: 'Long dash', dot: 'Dotted', dashdot: 'Dash-dot' }[d])).join('')}</select></label>
      <div class="row">Halo <div class="split"><input type="checkbox" data-s="casing" ${s.casing ? 'checked' : ''}><input type="color" data-s="casingColor" value="${s.casingColor}"><input type="range" data-s="casingWidth" data-num min="0.5" max="4" step="0.25" value="${s.casingWidth}"></div></div>`;
  } else {
    h += `<div class="row">Colour <div class="split"><input type="color" data-s="color" value="${s.color}">
      <select data-s="icon">${opt('circle', s.icon, 'Dot')}${opt('hut', s.icon, 'Hut')}${opt('peak', s.icon, 'Peak')}</select></div></div>
      <label class="row">Size <input type="range" data-s="size" data-num min="2" max="16" step="0.5" value="${s.size}"></label>
      <div class="row">Outline <div class="split"><input type="checkbox" data-s="casing" ${s.casing ? 'checked' : ''}><input type="color" data-s="casingColor" value="${s.casingColor}"></div></div>`;
  }
  if (L.kind === 'line' || L.kind === 'vector') {
    const roads = state.layers.find(r => r.kind === 'roads');
    h += `<label class="check"><input type="checkbox" data-roads ${roads?.visible ? 'checked' : ''}> Show roads underneath</label>`;
  }
  if (L.kind === 'line' && (L.source === 'osm' || L.source === 'file')) {
    h += `<label class="row">Show <select data-s="show">${opt('all', s.show || 'all', 'Everything')}${opt('bike', s.show, 'Bike-friendly only')}${opt('walk', s.show, 'Walkable only')}</select></label>
      <div class="row">Bike-friendly <div class="split"><select data-s="bike">${opt('none', s.bike || 'none', 'No highlight')}${opt('side', s.bike, 'Stripe alongside')}${opt('color', s.bike, 'Recolour trail')}${opt('uses', s.bike, 'Side by side, with 4WD')}</select><input type="color" data-s="bikeColor" value="${s.bikeColor || '#ffd400'}">${s.bike === 'uses' ? `<input type="color" data-s="fourwdColor" title="4WD access" value="${s.fourwdColor || TRAIL_COLORS.fourwd}">` : ''}</div></div>
      ${s.bike === 'side' ? `<label class="row">Stripe width <span class="split"><input type="range" data-s="bikeWidth" data-num min="0.3" max="6" step="0.1" value="${bikeStripe(s).bw}"><span class="muted small" data-mm>${mm(bikeStripe(s).bw)} mm</span></span></label>` : ''}
      ${L.mode === 'tiles' && L.source === 'osm' ? `<div class="row">Great Walks <div class="split"><input type="checkbox" data-s="great" ${s.great ? 'checked' : ''}><input type="color" data-s="greatColor" value="${s.greatColor || '#2fa8ff'}"></div></div>` : ''}
      ${p.combined ? `<label class="check"><input type="checkbox" data-s="hideRoads" ${s.hideRoads ? 'checked' : ''}> Hide road sections of cycle routes</label>
      <label class="check"><input type="checkbox" data-s="hideTracks" ${s.hideTracks ? 'checked' : ''}> Skip unnamed farm and forestry tracks</label>` : ''}`;
  }
  h += `<label class="row">Opacity <input type="range" data-s="opacity" data-num min="0.1" max="1" step="0.05" value="${s.opacity}"></label>
    <div class="row">Labels <div class="split"><input type="checkbox" data-s="labels" ${s.labels ? 'checked' : ''}><input type="color" data-s="labelColor" value="${s.labelColor}"></div></div>
    ${L.kind === 'line' && L.mode === 'tiles' && L.source === 'osm' ? `<label class="row">Name <select data-s="labelWhat">${opt('names', s.labelWhat || 'names', 'Every named trail')}${opt('routes', s.labelWhat, 'Major routes only')}${opt('famous', s.labelWhat, 'Well-known routes only')}</select></label>` : ''}
    <label class="row">Label size <span class="split"><input type="range" data-s="labelSize" data-num min="2" max="24" step="0.25" value="${s.labelSize}"><span class="muted small" data-pt>${(s.labelSize * 0.75).toFixed(1)} pt</span></span></label>
    <label class="check"><input type="checkbox" data-s="labelDense" ${s.labelDense ? 'checked' : ''}> Dense labels (repeat more, pack tighter: good for small print text)</label>`;
  if (L.source === 'osm' && p.custom) {
    h += `<label class="stack">Overpass query (use {{bbox}})<textarea data-k="query" rows="4">${esc(L.query)}</textarea></label>`;
  }
  if (L.source === 'file') {
    h += `<label class="stack">Credit for this data <input type="text" data-k="attribution" value="${esc(L.attribution)}" placeholder="e.g. GPS data © Your Name"></label>`;
  }
  if (p.tiles && dataMeta && !p.custom) {
    h += `<label class="row">Data <select data-k="mode"><option value="tiles" ${L.mode === 'tiles' ? 'selected' : ''}>Pre-built (instant, all of NZ)</option><option value="live" ${L.mode !== 'tiles' ? 'selected' : ''}>Live (newest edits, this area)</option></select></label>`;
  }
  const lic = LICENCES[L.source];
  h += `<p class="layer__src">${esc(lic.name)} · ${esc(lic.licence)}${isLive(L) ? ' · live' : ''}</p><div class="split" style="margin-top:8px">`;
  if (isLive(L)) h += `<button type="button" class="btn small" data-act="reload">Reload for this area</button>`;
  if (L.data && L.mode !== 'tiles') h += `<button type="button" class="btn ghost small" data-act="geojson" title="${L.source === 'osm' ? 'If you share or sell this file, it stays under the ODbL and must credit OpenStreetMap contributors' : 'Keep the source credit with the data'}">Download GeoJSON</button>`;
  h += '</div>';
  return h;
}

function renderLayers() {
  const ul = $('#layer-list');
  $('#layers-empty').hidden = state.layers.length > 0;
  const c = state.layers.length;
  $('#layer-count').hidden = !c; $('#layer-count').textContent = c;
  ul.innerHTML = state.layers.map((L, i) => `
    <li class="layer ${L.visible ? '' : 'off'}" data-id="${L.id}">
      <div class="layer__head">
        <button type="button" class="mini" data-act="vis" title="Show/hide">${L.visible ? ICON.eye : ICON.eyeOff}</button>
        ${swatch(L)}
        <div class="layer__name"><b>${esc(L.name)}</b>${statusText(L)}</div>
        <div class="layer__btns">
          <button type="button" class="mini" data-act="up" title="Move up" ${i === 0 ? 'disabled' : ''}>${ICON.up}</button>
          <button type="button" class="mini" data-act="down" title="Move down" ${i === c - 1 ? 'disabled' : ''}>${ICON.down}</button>
          <button type="button" class="mini" data-act="edit" title="Style">${ICON.gear}</button>
          <button type="button" class="mini" data-act="del" title="Remove">${ICON.x}</button>
        </div>
      </div>
      ${L.expanded ? `<div class="layer__body">${layerBody(L)}</div>` : ''}
    </li>`).join('');
}

const layerOf = el => state.layers.find(l => l.id === el.closest('.layer')?.dataset.id);

$('#layer-list').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const L = layerOf(b);
  const i = state.layers.indexOf(L);
  switch (b.dataset.act) {
    case 'vis': L.visible = !L.visible; break;
    case 'up': if (i > 0) [state.layers[i - 1], state.layers[i]] = [state.layers[i], state.layers[i - 1]]; break;
    case 'down': if (i < state.layers.length - 1) [state.layers[i + 1], state.layers[i]] = [state.layers[i], state.layers[i + 1]]; break;
    case 'edit': L.expanded = !L.expanded; renderLayers(); return;
    case 'del': controllers.get(L.id)?.abort(); state.layers.splice(i, 1); refreshCredits(); break;
    case 'reload': loadLayer(L); return;
    case 'geojson': download(new Blob([JSON.stringify(L.data)], { type: 'application/geo+json' }), `${L.name}.geojson`); return;
  }
  renderLayers(); syncMap();
});

$('#layer-list').addEventListener('input', e => {
  const el = e.target;
  const L = layerOf(el);
  if (!L) return;
  if (el.dataset.roadsrc != null) {
    if (el.value === 'pre') { L.source = 'osm'; L.mode = 'tiles'; L.data = null; L.status = 'ok'; L.error = null; L.loadedBbox = null; }
    else if (el.value === 'osm') { L.source = 'osm'; L.mode = 'live'; L.query = OSM_ROADS_QUERY; L.status = 'empty'; L.data = null; loadLayer(L); }
    else { L.source = 'linz'; L.mode = undefined; L.query = undefined; L.data = null; L.status = 'ok'; L.error = null; L.loadedBbox = null; }
    renderLayers(); syncMap(); refreshCredits();
    return;
  }
  if (el.dataset.roads != null) {
    const roads = state.layers.find(r => r.kind === 'roads');
    if (roads) { roads.visible = el.checked; renderLayers(); syncMap(); refreshCredits(); }
    else if (el.checked) addLayer('linz-roads');
    return;
  }
  if (el.dataset.k) {
    L[el.dataset.k] = el.value;
    if (el.dataset.k === 'name') el.closest('.layer').querySelector('.layer__name b').textContent = el.value;
    if (el.dataset.k === 'attribution') refreshCredits();
    if (el.dataset.k === 'mode') { L.modeChosen = true; if (isLive(L) && !L.data) loadLayer(L); renderLayers(); syncMap(); return; }
    save(); return;
  }
  if (el.dataset.c) { L.style.classes[el.dataset.c] = el.checked; el.closest('.layer').querySelector('.layer__sw').outerHTML = swatch(L); syncMap(); return; }
  const k = el.dataset.s;
  if (!k) return;
  L.style[k] = el.type === 'checkbox' ? el.checked : el.dataset.num != null ? parseFloat(el.value) : el.value;
  const ptLabel = el.parentElement.querySelector('[data-pt]');
  if (ptLabel) ptLabel.textContent = `${(L.style[k] * 0.75).toFixed(1)} pt`;
  const mmLabel = el.parentElement.querySelector('[data-mm]');
  if (mmLabel && el.dataset.num != null) mmLabel.textContent = `${(L.style[k] * 25.4 / 96).toFixed(2)} mm`;
  if (k === 'bike') { renderLayers(); syncMap(); return; }      // show or hide the stripe width slider
  el.closest('.layer').querySelector('.layer__sw').outerHTML = swatch(L);
  syncMap();
});
$('#layer-list').addEventListener('change', e => { if (e.target.dataset.k === 'query') { const L = layerOf(e.target); loadLayer(L); } });

// ---- Print frame & settings ----------------------------------------------------------------

function updateFrame() {
  const el = $('#frame');
  const shade = $('#shade');
  if (!state.print.frame) { el.hidden = true; shade.toggleAttribute('hidden', true); return; }
  const g = printGeometry(map, state.print);
  const f = g.frame;
  const bp = f.bleedPx;
  el.hidden = false; shade.toggleAttribute('hidden', false);
  const W = map.getContainer().clientWidth, H = map.getContainer().clientHeight;
  shade.querySelector('path').setAttribute('d', `M0 0H${W}V${H}H0Z M${f.x} ${f.y}h${f.w}v${f.h}h${-f.w}Z`);
  Object.assign(el.style, { left: `${f.x + bp}px`, top: `${f.y + bp}px`, width: `${f.w - bp * 2}px`, height: `${f.h - bp * 2}px` });
  const bl = el.querySelector('.frame__bleed');
  bl.hidden = !bp;
  Object.assign(bl.style, { left: `${-bp}px`, top: `${-bp}px`, right: `${-bp}px`, bottom: `${-bp}px` });
  const { w, h } = paperSize(state.print);
  el.querySelector('.frame__label').textContent = `${state.print.paper === 'custom' ? `${w}×${h} mm` : state.print.paper} ${state.print.orientation} · 1:${Math.round(g.scale).toLocaleString('en-NZ')}`;
  if (!$('#tab-print').hidden) updateSummary(g);
}

function updateSummary(g = printGeometry(map, state.print)) {
  const p = state.print;
  const mb = (g.devW * g.devH * 4 / 1e6);
  const warn = g.devW * g.devH > 1.5e9 ? '<div class="warn">Too big even as a PDF. Lower the DPI.</div>'
    : g.devW * g.devH > 250e6 && p.format !== 'pdf' ? '<div class="warn">Too big for one image. Choose PDF, or lower the DPI.</div>'
    : mb > 400 ? '<div class="warn">Big file. This can take a few minutes.</div>' : '';
  const base = findBase(catalog, state.imagery.base, state.imagery);
  const ground = (g.scale * 25.4 / p.dpi / 1000);
  const imgNote = base.res && ground < base.res * 0.5 ? `<div class="warn">The imagery is ${base.res} m per pixel but this print needs ${ground.toFixed(2)} m, so it may look soft. Zoom out or pick sharper imagery.</div>` : '';
  const ts = tileScaleFor(g.pr, p.imageDetail);
  const tileZ = Math.floor(g.exportZoom + 1 + ts);
  const tileRes = 40075016.686 * Math.cos(g.center.lat * Math.PI / 180) / (256 * 2 ** tileZ);
  const imgLine = `<br>Imagery from zoom ${tileZ} tiles (~${tileRes < 1 ? tileRes.toFixed(2) : tileRes.toFixed(1)} m per pixel)`;
  const big = g.devW * g.devH > 250e6;
  const fmtNote = big && p.format !== 'pdf' ? '' : big ? '<br>Rendered in pieces into the PDF.' : '';
  $('#p-summary').innerHTML = `
    <b>${g.devW.toLocaleString()} × ${g.devH.toLocaleString()} px</b> at ${p.dpi} dpi<br>
    Scale <b>1:${Math.round(g.scale).toLocaleString('en-NZ')}</b> · covers ${(g.groundW / 1000).toFixed(2)} × ${(g.groundH / 1000).toFixed(2)} km<br>
    Sheet ${g.paper.w}×${g.paper.h} mm${g.paper.bleed ? ` + ${g.paper.bleed} mm bleed` : ''}${imgLine}${fmtNote}${warn}${imgNote}`;
  $('#p-scale-hint').textContent = p.scaleMode === 'fit' ? `Zoom the map to change the scale (now 1:${Math.round(g.scale).toLocaleString('en-NZ')}).` : 'Drag the map to move the frame. 1 cm on paper = ' + (p.scale / 100000).toFixed(p.scale < 100000 ? 2 : 1) + ' km.';
}

const printSetters = [
  bind('#p-paper', PR, 'paper', { after: printChanged }),
  bind('#p-orientation', PR, 'orientation', { after: printChanged }),
  bind('#p-cw', PR, 'customW', { num: true, after: printChanged }),
  bind('#p-ch', PR, 'customH', { num: true, after: printChanged }),
  bind('#p-dpi', PR, 'dpi', { num: true, after: printChanged }),
  bind('#p-bleed', PR, 'bleed', { num: true, after: printChanged }),
  bind('#p-scale', PR, 'scale', { num: true, after: printChanged }),
  bind('#p-title', PR, 'title', { after: save }),
  bind('#p-subtitle', PR, 'subtitle', { after: save }),
  bind('#p-font', PR, 'titleFont', { after: save }),
  bind('#p-show-title', PR, 'showTitle', { check: true, after: save }),
  bind('#p-show-legend', PR, 'showLegend', { check: true, after: save }),
  bind('#p-show-scale', PR, 'showScale', { check: true, after: save }),
  bind('#p-show-north', PR, 'showNorth', { check: true, after: save }),
  bind('#p-show-attr', PR, 'showAttribution', { check: true, after: save }),
  bind('#p-show-crop', PR, 'showCropMarks', { check: true, after: save }),
  bind('#p-format', PR, 'format', { after: printChanged }),
  bind('#p-publisher', PR, 'publisher', { after: updateFinePreview }),
  bind('#p-credits-pos', PR, 'creditsPlacement', { after: save }),
  bind('#p-legend-pos', PR, 'legendPos', { after: save }),
  bind('#p-short-credits', PR, 'shortCredits', { check: true, after: () => { refreshCredits(); save(); } }),
  bind('#p-legend-size', PR, 'legendScale', { after: save }),
  bind('#p-legend-footer', PR, 'legendFooter', { after: save }),
  bind('#p-legend-clear', PR, 'legendClear', { check: true, after: save }),
  bind('#p-show-fine', PR, 'showFinePrint', { check: true, after: updateFinePreview }),
  bind('#p-safety', PR, 'safety', { check: true, after: updateFinePreview }),
  bind('#p-world', PR, 'worldFile', { check: true, after: save }),
  bind('#p-detail', PR, 'imageDetail', { num: true, after: printChanged }),
  bind('#p-quality', PR, 'quality', { after: printChanged }),
  bind('#p-target', PR, 'targetMB', { num: true, after: save }),
];
function printChanged() {
  $('#p-custom').hidden = state.print.paper !== 'custom';
  $('#p-scale-row').hidden = state.print.scaleMode !== 'fixed';
  document.querySelectorAll('[name=scale-mode]').forEach(r => { r.checked = r.value === state.print.scaleMode; });
  $('#btn-frame').setAttribute('aria-pressed', state.print.frame);
  $('#p-quality-wrap').hidden = state.print.format === 'png';
  $('#p-target-row').hidden = state.print.format === 'png' || state.print.quality !== 'target';
  if (state.print.scaleMode === 'fixed' && state.print.frame && map.loaded()) {
    // Keep the whole sheet on screen when its size/scale changes.
    const f = printGeometry(map, state.print).frame, el = map.getContainer();
    const tooBig = f.w > el.clientWidth - 80 || f.h > el.clientHeight - 80;
    const tooSmall = f.w < el.clientWidth * 0.3 && f.h < el.clientHeight * 0.3;
    if (tooBig || tooSmall) fitFrame();
  }
  updateFrame(); updateSummary(); save();
}
document.querySelectorAll('[name=scale-mode]').forEach(r => r.addEventListener('change', () => {
  if (r.value === 'fixed' && state.print.scaleMode === 'fit') {
    state.print.scale = niceScale(printGeometry(map, state.print).scale);
    $('#p-scale').value = state.print.scale;
  }
  state.print.scaleMode = r.value; printChanged();
}));
$('#p-lock').addEventListener('click', () => {
  state.print.scale = niceScale(printGeometry(map, state.print).scale);
  state.print.scaleMode = 'fixed';
  $('#p-scale').value = state.print.scale;
  printChanged();
});
function fitFrame() {
  const g = printGeometry(map, state.print);
  const el = map.getContainer();
  const k = Math.min((el.clientWidth - 112) / g.frame.w, (el.clientHeight - 112) / g.frame.h);
  map.easeTo({ zoom: Math.min(20, map.getZoom() + Math.log2(k)), duration: 300 });
}
$('#btn-frame').addEventListener('click', () => { state.print.frame = !state.print.frame; printChanged(); });
$('#btn-panel').addEventListener('click', () => { document.body.classList.toggle('panel-hidden'); setTimeout(() => { map.resize(); updateFrame(); }, 220); });
$('#p-credits').addEventListener('input', e => { state.print.credits = e.target.value; state.print.creditsEdited = true; save(); });
$('#p-credits-auto').addEventListener('click', () => { state.print.creditsEdited = false; refreshCredits(); });

// ---- Fine print -------------------------------------------------------------------------------
function finePrintText() {
  const p = state.print, img = state.imagery;
  if (!p.showFinePrint || p.shortCredits) return '';
  const adjusted = img.brightness || img.contrast || img.saturation || img.opacity < 1;
  const srcs = activeSources();
  const out = [];
  out.push(`${p.publisher ? `Map © ${new Date().getFullYear()} ${p.publisher}. ` : ''}Made from the sources credited, with changes (cropped, reprojected, restyled${adjusted ? ', recoloured' : ''}). None of them endorse this map. Licences: CC BY 4.0 creativecommons.org/licenses/by/4.0${srcs.includes('osm') ? ' · ODbL openstreetmap.org/copyright' : ''}.`);
  if (p.safety) out.push('Tracks and access change, so check DOC and local alerts before you go. Not for navigation; use at your own risk.');
  return out.join(' ');
}
function updateFinePreview() { $('#p-fine-preview').textContent = finePrintText(); save(); }

// ---- Credits / licences -------------------------------------------------------------------------

const providerCache = new Map();
async function imageryProviders(id) {
  if (providerCache.has(id)) return providerCache.get(id);
  if (id === 's2') return [];
  if (id.startsWith('eox')) return [];
  const p = fetch(`${BASEMAPS}/v1/tiles/${id}/WebMercatorQuad/attribution.json?api=${key}`)
    .then(r => r.ok ? r.json() : null)
    .then(j => {
      if (!j || id === 'aerial') return [];
      const names = new Set();
      for (const c of j.collections || []) for (const pr of c.providers || []) {
        if (pr.roles?.some(r => r === 'licensor' || r === 'producer') && !/Land Information New Zealand/.test(pr.name)) names.add(pr.name);
      }
      return [...names];
    }).catch(() => []);
  providerCache.set(id, p);
  return p;
}

const filledByEox = () => !!state.imagery.fillGaps && !!state.imagery.fill?.startsWith('eox');
function activeSources() {
  const s = new Set(['linz']);
  if ((state.imagery.base.startsWith('eox') || filledByEox()) && !isWinter(state)) s.add('eox');
  if (state.imagery.base === 's2') s.add('copernicus');
  for (const L of state.layers) if (L.visible) s.add(L.source);
  return [...s];
}

const draws4wd = () => state.layers.some(L => L.visible && L.source === 'osm' && L.style.bike === 'uses' && (L.style.show || 'all') === 'all');

// One short line for sheets where the credits should stay out of the way (still names
// every source and its licence, and says the data was modified, as CC BY and ODbL ask).
function shortCredits(base) {
  const srcs = activeSources(), names = ['LINZ'], out = [];
  if (state.look.mode !== 'illustrated') {
    if (isWinter(state)) { /* its own credit, below */ }
    else if (base.licence === 'eox' || filledByEox()) names.unshift('Sentinel-2 cloudless 2016 by EOX (Copernicus data)');
    else if (base.licence === 'copernicus') out.push('Contains modified Copernicus Sentinel data');
  }
  if (isWinter(state)) out.push(WINTER_CREDIT);
  if (srcs.includes('doc')) names.push('DOC');
  if (draws4wd()) names.push(ACCESS_CREDIT);
  out.push(`© ${names.join(', ')} (CC BY 4.0)`);
  // OpenStreetMap asks for its web address in full on anything printed.
  if (srcs.includes('osm')) out.push('© OpenStreetMap contributors (ODbL, openstreetmap.org/copyright)');
  for (const L of state.layers) if (L.visible && L.source === 'file' && L.attribution) out.push(L.attribution);
  return [...new Set(out), 'Modified'].join(' · ');
}

async function buildCredits() {
  const base = findBase(catalog, state.imagery.base, state.imagery);
  if (state.print.shortCredits) return shortCredits(base);
  const providers = await imageryProviders(state.imagery.base);
  const parts = [];
  const illustrated = state.look.mode === 'illustrated';
  if (illustrated) parts.push('Map data: Toitū Te Whenua LINZ topographic data, CC BY 4.0');
  else if (base.licence === 'eox') { if (!isWinter(state)) parts.push(LICENCES.eox.credit); }
  else if (base.licence === 'copernicus') {
    const s = state.imagery.s2, y1 = (s.from || '').slice(0, 4), y2 = (s.to || '').slice(0, 4);
    parts.push(`Satellite imagery: contains modified Copernicus Sentinel data ${y1 === y2 ? y1 : `${y1}–${y2}`}, via Microsoft Planetary Computer`);
    if (state.imagery.fillGaps) parts.push('Aerial imagery: Toitū Te Whenua LINZ, CC BY 4.0');
  } else {
  const imgName = base.id === 'aerial' ? 'LINZ aerial imagery basemap' : base.title;
  const isTopo = /topo\d/.test(base.id);
  parts.push(`${isTopo ? 'Topographic map' : 'Imagery'}: ${imgName}${providers.length ? ` (${providers.join(', ')})` : ''} – Toitū Te Whenua LINZ, CC BY 4.0`);
  }
  if (isWinter(state)) parts.push(WINTER_CREDIT);
  const srcs = activeSources();
  if (!illustrated && (state.terrain.contours || state.terrain.labels || state.terrain.hillshade || state.layers.some(l => l.visible && l.source === 'linz'))) parts.push('Topographic data: LINZ, CC BY 4.0');
  if (srcs.includes('osm')) parts.push('© OpenStreetMap contributors (ODbL)');
  if (srcs.includes('doc')) parts.push('Department of Conservation, CC BY 4.0');
  if (draws4wd()) parts.push(`4WD access: ${ACCESS_CREDIT}, CC BY 4.0`);
  for (const L of state.layers) if (L.visible && L.source === 'file' && L.attribution) parts.push(L.attribution);
  return parts.join(' · ');
}

let creditReq = 0;
async function refreshCredits() {
  const req = ++creditReq;
  const text = await buildCredits();
  if (req !== creditReq) return;                // a newer refresh is on its way
  if ($('#p-fine-preview')) $('#p-fine-preview').textContent = finePrintText();
  if (!state.print.creditsEdited) { state.print.credits = text; $('#p-credits').value = text; save(); }
  updateAttribution(text);
}

function updateAttribution(text) {
  const srcs = activeSources();
  const html = ['<a href="https://basemaps.linz.govt.nz" target="_blank" rel="noopener">© LINZ CC BY 4.0</a>'];
  if (srcs.includes('osm')) html.push('<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>');
  if (srcs.includes('doc')) html.push('DOC CC BY 4.0');
  if (srcs.includes('copernicus')) html.push('Contains modified Copernicus Sentinel data');
  if (srcs.includes('eox')) html.push('<a href="https://cloudless.eox.at" target="_blank" rel="noopener">Sentinel-2 cloudless 2016 by EOX (Copernicus data)</a>');
  attrib.options.customAttribution = html.join(' | ');
  attrib._updateAttributions?.();
}

$('#btn-credits').addEventListener('click', async () => {
  const srcs = new Set(activeSources());
  const credit = await buildCredits();
  const L = LICENCES;
  const card = (id, body) => `<div class="lic" style="${srcs.has(id) || !L[id] ? '' : 'opacity:.65'}">${body}</div>`;
  const head = id => `<b>${esc(L[id].name)}</b> <span class="tag">${esc(L[id].licence)}</span> ${id !== 'file' ? '<span class="ok">✓ OK to sell</span>' : ''} ${srcs.has(id) ? '<span class="tag">on your map</span>' : ''}`;
  $('#credits-body').innerHTML = `
    <p class="small">You can sell maps made with every source here, as long as you credit them. Keep the <b>credits</b> and <b>fine print</b> switched on in the Print tab and that's covered.</p>
    ${card('linz', `${head('linz')}<ul>
      <li>Credit LINZ and any council or partner named for the imagery (added for you), and name the licence.</li>
      <li>Say you changed the data. Cropping and restyling count, and the fine print says so.</li>
      <li>Don't use LINZ logos or suggest they endorse your map.</li>
      <li>Use your own free LINZ key for a public site (Settings). Keep official place-name spellings and macrons.</li></ul>
      <p><a href="https://www.linz.govt.nz/products-services/data/licensing-and-using-data/attributing-linz-data" target="_blank" rel="noopener">LINZ attribution</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a></p>`)}
    ${card('osm', `${head('osm')}<ul>
      <li>Show “© OpenStreetMap contributors” where people will see it.</li>
      <li>Selling prints is fine. Sharing or selling the trail <i>data</i> itself (like a GeoJSON file) means it has to stay under the ODbL.</li>
      <li>The live loading and place search use free community servers, so keep it light.</li></ul>
      <p><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OSM copyright</a> · <a href="https://osmfoundation.org/wiki/Licence/Attribution_Guidelines" target="_blank" rel="noopener">Attribution guidelines</a></p>`)}
    ${card('doc', `${head('doc')}<ul>
      <li>Credit the Department of Conservation. The data comes as-is.</li>
      <li>Tracks close and change often, so check before printing. Don't use DOC logos.</li></ul>`)}
    ${card('copernicus', `${head('copernicus')}<ul>
      <li>Free to use, including commercially. The credit “Contains modified Copernicus Sentinel data [year]” is added for you.</li></ul>`)}
    ${card('eox', `${head('eox')}<ul>
      <li>Only the 2016 mosaic is here, because it's the one you can sell. Newer years need a paid EOX licence.</li></ul>`)}
    ${card('file', `${head('file')}<ul>
      <li>Only upload data you made or have rights to. Strava, Trailforks, AllTrails and Google data don't count.</li></ul>`)}
    <h3>Credits for this map</h3>
    <p class="small" style="background:var(--soft);padding:10px;border-radius:8px">${esc(credit)}</p>
    <h3>Fine print for this map</h3>
    <p class="small" style="background:var(--soft);padding:10px;border-radius:8px">${esc(finePrintText() || '(Off in the Print tab)')}</p>
    <h3>Software &amp; fonts</h3>
    <p class="small muted">MapLibre GL JS (BSD-3), jsPDF (MIT), Open Sans and Roboto (Apache 2.0), Barlow, Inter, Caveat and Cormorant Garamond (SIL OFL). All fine for maps you sell.</p>
    <h3>Disclaimer</h3>
    <p class="small muted">No warranty on the tool or the data. This is a plain-English summary of each licence (checked November 2026), not legal advice. Licences change, so check the links before a big print run.</p>`;
  $('#dlg-credits').showModal();
});

// ---- Settings ------------------------------------------------------------------------------------

$('#s-font').innerHTML = FONTS.map(f => `<option>${f}</option>`).join('');
$('#btn-settings').addEventListener('click', () => {
  $('#s-key').value = isCustomKey() ? key : '';
  $('#s-font').value = state.labelFont;
  $('#dlg-settings').showModal();
});
$('#s-save').addEventListener('click', () => {
  setCustomKey($('#s-key').value.trim());
  const newKey = getKey();
  state.labelFont = $('#s-font').value;
  state.layers.forEach(l => { l.style.labelFont = state.labelFont; });
  if (newKey !== key) { save(); setTimeout(() => location.reload(), 450); return; }
  syncMap();
});

// ---- Project files --------------------------------------------------------------------------------

$('#btn-project').addEventListener('click', () => $('#dlg-project').showModal());
$('#proj-save').addEventListener('click', () => {
  const c = map.getCenter();
  state.view = { center: [c.lng, c.lat], zoom: map.getZoom() };
  const data = { app: 'trail-map-studio', version: 1, saved: new Date().toISOString(), state: { ...state, layers: state.layers.map(({ status, error, ...l }) => l) } };
  const name = (state.print.title || 'trail-map').replace(/[^\w-]+/g, '-').toLowerCase();
  download(new Blob([JSON.stringify(data)], { type: 'application/json' }), `${name}.tmap.json`);
});
$('#proj-open').addEventListener('change', async e => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (j.app !== 'trail-map-studio') throw new Error('Not a Trail Map Studio project');
    loadState(j.state);
    $('#dlg-project').close();
    toast('Project opened');
  } catch (err) { toast(err.message); }
  e.target.value = '';
});
$('#proj-new').addEventListener('click', () => {
  if (!confirm('Clear all layers and settings and start again?')) return;
  const view = state.view;
  loadState({ ...clone(DEFAULTS), view });
  $('#dlg-project').close();
});

function loadState(s) {
  state = merge(clone(DEFAULTS), s);
  state.layers.forEach(l => { l.status = l.data ? 'ok' : 'empty'; l.error = null; });
  map.jumpTo({ center: state.view.center, zoom: state.view.zoom });
  setters.forEach(x => x()); printSetters.forEach(x => x()); renderPlaceEditor(); renderS2(); renderImagery();
  if (state.imagery.base === 's2') showS2(state.imagery.s2.label);
  $('#place-editor').hidden = !state.terrain.labels;
  $('#p-credits').value = state.print.credits;
  renderLayers(); syncMap(); renderImagery(); printChanged(); refreshCredits();
}

// ---- Search (OSM Nominatim) -----------------------------------------------------------------------

let searchTimer;
$('#search').addEventListener('submit', e => { e.preventDefault(); doSearch(); });
$('#search-q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(doSearch, 600); });
async function doSearch() {
  const q = $('#search-q').value.trim();
  const ul = $('#search-results');
  if (q.length < 3) { ul.hidden = true; return; }
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=nz&q=${encodeURIComponent(q)}`);
    const res = await r.json();
    ul.innerHTML = res.map(x => `<li><button type="button" data-bb="${x.boundingbox.join(',')}">${esc(x.display_name)}</button></li>`).join('') || '<li class="muted small" style="padding:6px">No results</li>';
    ul.hidden = false;
  } catch { ul.hidden = true; }
}
$('#search-results').addEventListener('click', e => {
  const b = e.target.closest('[data-bb]');
  if (!b) return;
  const [s, n, w, ea] = b.dataset.bb.split(',').map(Number);
  map.fitBounds([[w, s], [ea, n]], { padding: 40, maxZoom: 14 });
  $('#search-results').hidden = true;
});
document.addEventListener('click', e => { if (!e.target.closest('#search')) $('#search-results').hidden = true; });

// ---- Export ------------------------------------------------------------------------------------------

let exportCtl = null;
async function runExport({ preview = false } = {}) {
  const geo = printGeometry(map, state.print);
  let st = state;
  if (preview) {
    // Same layout, low DPI, so it renders in seconds.
    const longIn = Math.max(geo.paper.W, geo.paper.H) / 25.4;
    const dpi = Math.max(30, Math.min(150, Math.floor(1400 / longIn)));
    st = { ...state, print: { ...state.print, dpi } };
  }
  const g = preview ? printGeometry(map, st.print) : geo;
  const prog = $('#export-progress');
  const bar = prog.querySelector('.progress__bar');
  const label = prog.querySelector('span');
  prog.hidden = false;
  $('#btn-export').disabled = $('#btn-preview').disabled = true;
  exportCtl = new AbortController();
  const t0 = performance.now();
  try {
    if (!state.print.creditsEdited) await refreshCredits();
    st = { ...st, print: { ...st.print, finePrint: finePrintText() } };
    const onProgress = (msg, f) => { label.textContent = msg; bar.style.setProperty('--p', `${Math.round(f * 100)}%`); };
    if (!preview && st.print.format === 'pdf') {
      // PDFs are assembled piece by piece: no single giant canvas, so no size ceiling.
      const pdf = await pdfWriter(st, g);
      await renderPrint({ state: st, key, topo, geo: g, signal: exportCtl.signal, onProgress, onChunk: (part, x, y, w, h) => pdf.add(part, x, y, w, h) });
      label.textContent = 'Writing the PDF…';
      const res = pdf.finish();
      finishExport(res, g, t0);
      return;
    }
    const canvas = await renderPrint({ state: st, key, topo, geo: g, signal: exportCtl.signal, onProgress });
    if (preview) {
      $('#preview-img').src = canvas.toDataURL('image/jpeg', 0.85);
      $('#dlg-preview').showModal();
    } else {
      label.textContent = 'Saving the file…';
      finishExport(await encode(canvas, st), g, t0);
    }
    canvas.width = canvas.height = 0;
  } catch (err) {
    if (err.name !== 'AbortError') { console.error(err); toast(`Export didn’t work: ${err.message}`, 7000); }
  } finally {
    prog.hidden = true;
    $('#btn-export').disabled = $('#btn-preview').disabled = false;
    exportCtl = null;
  }
}
function finishExport({ blob, ext, q, fits }, g, t0) {
  const p = state.print;
  const name = `${(p.title || 'trail-map').replace(/[^\w-]+/g, '-').toLowerCase()}-${p.paper}-${p.dpi}dpi`;
  download(blob, `${name}.${ext}`);
  if (p.worldFile && ext !== 'pdf') download(new Blob([worldFile(g)], { type: 'text/plain' }), `${name}.${ext === 'png' ? 'pgw' : 'jgw'}`);
  const mb = blob.size / 1e6, secs = ((performance.now() - t0) / 1000).toFixed(0);
  const qNote = q ? ` at ${Math.round(q * 100)}% quality` : '';
  if (p.quality === 'target' && ext !== 'png' && (!fits || mb > p.targetMB)) {
    toast(`Saved ${mb.toFixed(1)} MB${qNote}, over your ${p.targetMB} MB target. Lower the DPI to get it smaller.`, 8000);
  } else if (g.incomplete) {
    toast(`Saved ${mb.toFixed(1)} MB, but some imagery tiles never arrived, so check it for gaps before printing.`, 10000);
  } else toast(`Saved ${mb.toFixed(1)} MB${qNote} in ${secs} s`);
}
// ---- Templates ---------------------------------------------------------------------------
// The whole country on one sheet: aerial land, calm sea, every trail, major route names.
const NZ_BOUNDS = [166.2, -47.45, 178.75, -34.2];
function nzOverview() {
  const p = state.print;
  Object.assign(p, {
    paper: 'A1', orientation: 'portrait', dpi: 300, bleed: 0, format: 'pdf', quality: 'target', targetMB: 100, imageDetail: 0,
    title: 'Aotearoa New Zealand', subtitle: 'Walking and biking trails', showTitle: false, showLegend: true,
    showScale: false, showNorth: false, showAttribution: true, frame: true, creditsEdited: false,
    legendPos: 'right', legendScale: '0.55', legendClear: true, creditsPlacement: 'legend', showFinePrint: true, shortCredits: true,
  });
  state.imagery.base = 'eox-s2-2016';     // most natural colours at country scale; swap in the Imagery tab
  state.look = { ...state.look, mode: 'photo' };
  state.sea = { ...state.sea, natural: true };
  Object.assign(state.terrain, { labels: true, contours: false, hillshade: false });
  const C = state.places.cats;
  C.city.on = false; C.town.on = false;          // OSM towns below cover these at country scale
  Object.assign(C.water, { on: true, size: 8.5 });
  Object.assign(C.peak, { on: false });
  Object.assign(C.island, { on: true, size: 10 });
  Object.assign(C.peak, { size: 9.5, color: '#2a1a0c' });           // style for hand-placed peaks only (category stays off)
  state.places.extra = [
    { name: 'Waiheke Island', at: [175.06, -36.80] },
    { name: 'Lake Tekapo', at: [170.53, -43.88], cat: 'water' },
    { name: 'Aoraki / Mt Cook', at: [170.142, -43.595], cat: 'peak' },
    { name: 'Tititea / Mt Aspiring', at: [168.728, -44.384], cat: 'peak' },
  ];
  C.suburb.on = false;
  state.layers = [];
  const roads = addLayer('linz-roads');
  roads.name = 'Roads';
  Object.assign(roads.style, { classes: { highway: true, main: false, local: false, gravel: false, rail: false },
    hwyColor: '#f4e7cf', width: 0.45, opacity: 0.55, casing: false });
  const T = addLayer('osm-all');
  T.name = 'Walking trails';
  Object.assign(T.style, { great: true, greatColor: '#2fa8ff', hideTracks: true, color: '#ff5533', width: 0.65, casing: true, casingColor: '#3a1a10', casingWidth: 0.25, opacity: 0.95,
    bike: 'color', bikeColor: '#ffd21f', labels: true, labelWhat: 'famous', labelSize: 8, labelColor: '#2a1608',
    labelFont: 'Open Sans Bold Italic', labelDense: false });
  // Added last so it sits on top: town names win over route names where they collide.
  const towns = addLayer('osm-towns');
  // Cities, bigger towns, and the small ones people travel to for the trails.
  Object.assign(towns.style, { size: 2.2, casingColor: '#222222', labelSize: 9, labelColor: '#111111', labelFont: 'Roboto Bold', minPop: 5000, legendHide: true,
    keepTowns: ['Te Anau', 'Hokitika', 'Kaikōura', 'Paihia', 'Picton', 'Twizel', 'Tākaka', 'Westport', 'Greymouth',
      'Hanmer Springs', 'Ohakune', 'Tūrangi', 'Methven', 'Motueka', 'Whitianga', 'Coromandel'] });
  // Fit the mainland with a little sea around it (scale is true at the centre latitude).
  const [w, s, e, n] = NZ_BOUNDS, my = l => Math.log(Math.tan(Math.PI / 4 + l * Math.PI / 360));
  const yMid = (my(n) + my(s)) / 2, lat0 = Math.atan(Math.sinh(yMid)) * 180 / Math.PI;
  const k = 6378137 * Math.cos(lat0 * Math.PI / 180);
  const sheet = paperSize(p);
  const need = Math.max((e - w) * Math.PI / 180 * k * 1000 / sheet.w, (my(n) - my(s)) * k * 1000 / sheet.h);
  Object.assign(p, { scaleMode: 'fixed', scale: Math.ceil(need / 50000) * 50000 });
  map.fitBounds([[w, s], [e, n]], { padding: 70, duration: 0 });
  map.jumpTo({ center: [(w + e) / 2, lat0] });
  setters.forEach(x => x()); printSetters.forEach(x => x()); renderPlaceEditor();
  renderLayers(); renderImagery(); syncMap(); printChanged(); refreshCredits();
  toast('Whole-NZ A1 set up. Preview it on the Print tab, then export.');
}
$('#tpl-nz').addEventListener('click', nzOverview);

$('#btn-export').addEventListener('click', () => runExport());
$('#btn-preview').addEventListener('click', () => runExport({ preview: true }));
$('#btn-cancel').addEventListener('click', () => exportCtl?.abort());

// ---- Keyboard -------------------------------------------------------------------------------------------

document.addEventListener('keydown', e => {
  if (e.target.closest('input, textarea, select') || e.metaKey || e.ctrlKey) return;
  if (e.key === '[') step(-1);
  else if (e.key === ']') step(1);
  else if (e.key === 'f' || e.key === 'F') { state.print.frame = !state.print.frame; printChanged(); }
});

// ---- Init -------------------------------------------------------------------------------------------------

checkData().then(meta => {
  dataMeta = meta;
  if (meta) {
    // Layers added before the pre-built data existed were live-only: upgrade them,
    // unless the user deliberately picked Live.
    for (const L of state.layers) {
      if (PRESETS[L.preset]?.tiles && !PRESETS[L.preset].custom && L.mode !== 'tiles' && !L.modeChosen) {
        L.mode = 'tiles'; L.data = null; L.status = 'ok'; L.error = null; L.loadedBbox = null;
      }
    }
    syncMap();
  }
  $('#data-status').innerHTML = meta
    ? `Trail data for all of NZ, updated <b>${builtDate()}</b>. Layers show instantly. For edits since then, set a layer to <i>Live</i>.`
    : 'Pre-built trail data isn’t ready yet, so layers load live for the area on screen.';
  renderLayers(); renderPresetGrid();
});

$('#p-credits').value = state.print.credits;
renderPlaceEditor();
renderImagery();
$('#place-editor').hidden = !state.terrain.labels;
renderLayers();
updateFinePreview();
printChanged();
refreshCredits();
window.__tm = { get state() { return state; }, syncMap, runExport, addLayer, loadLayer, setBase };
