// A customer's map design: a small JSON object, and everything needed to turn it into a
// Trail Map Studio state, a sheet layout and the words around the map.
//
// The shop's map builder (shop/app/design), the print renderer (tools/render-design.html) and
// the shop's server all use this file, so what's on screen, what's paid for and what's printed agree.
// Importing it has no side effects and needs no browser.
//
// A design doesn't know its paper size. Every size is laid out on the same nominal sheet
// (SHEET CSS px on the short side) and only the pixel density changes, so every size
// of one design is the same picture, and matches the preview exactly.
import { PRESETS } from './sources.js';
import { SEA_DEFAULT } from './looks.js';
import { TRAIL_COLORS, TRAIL_STYLE, ROAD_STYLE, FOURWD_LABEL, fourwdWords, crowdedTrails, drawMarkedTitle, markerWidth, drawTrailKey } from './trail-lines.js';
import { trailsIn } from './trail-tiles.js';

export const SIZES = { A2: [420, 594], A1: [594, 841], A0: [841, 1189] };   // mm, portrait. The shop decides what's for sale.
export const BLEED = 3, SIDES = 40;                          // mm added to every side for trimming; printers want the picture to run past the cut. A canvas needs SIDES, to wrap round its frame
export const LIMITS = { bytes: 120_000, title: 40, subtitle: 80, name: 40, routes: 6, pins: 8, points: 4000, minKm: 2, maxKm: 1600 };

// The shop's two styles. No season: winter imagery only covers Milford to Wānaka (season.js).
export const LOOKS = { satellite: 'Satellite', illustrated: 'Illustrated' };
// Lines need more help to stand out on a drawn map. The same numbers as shop/content/looks/illustrated-summer.json.
const DRAWN = { widen: 1.35, casingWidth: 0.8 };
export const TITLE_FONTS = { bold: 'Barlow Condensed', classic: 'Libre Caslon Text', hand: 'Caveat' };
// The walking and bike-friendly lines have to stay apart for colour-blind eyes too. 4WD is always pink.
export const TRAIL_COLOURS = {
  pastel: { label: 'Pastel', walk: TRAIL_COLORS.walk, bike: TRAIL_COLORS.bike, casing: TRAIL_STYLE.casingColor },
  snow: { label: 'Snow', walk: '#ffffff', bike: '#ffb35c', casing: '#26332c' },
  forest: { label: 'Forest', walk: '#1f5a3d', bike: '#e08a55', casing: '#ffffff' },
  ink: { label: 'Ink', walk: '#22362c', bike: '#2f86b5', casing: '#ffffff' },
};
export const WEIGHTS = { fine: 0.7, regular: 1, bold: 1.45 };
// No pink here: that means 4WD.
export const ROUTE_COLOURS = ['#1477d4', '#7b3fe4', '#e8590c', '#12805c', '#111111'];
export const PIN_ICONS = ['heart', 'star', 'flag', 'dot'];

// Clean, like every map in the shop: just the map and its trails. Names are there to switch on.
export const DEFAULT_DESIGN = {
  v: 1, at: [168.6626, -45.0112], km: 16, shape: 'portrait', look: 'satellite', photo: 'otago-2017-2019-0.3m',
  trails: { show: 'all', colour: 'pastel', weight: 'regular', names: false },
  show: { places: false, peaks: false, huts: false, roads: true, contours: false, fourwd: true },
  title: 'Adventure Trails', subtitle: '', font: 'classic', key: true, routes: [], pins: [],
};

// ---- Validation ---------------------------------------------------------------------------

const oneOf = (v, allowed, def) => (allowed.includes(v) ? v : def);
const text = (v, max) => [...String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')].slice(0, max).join('');
const lngLat = c => {
  if (!Array.isArray(c) || typeof c[0] !== 'number' || typeof c[1] !== 'number' || !isFinite(c[0]) || !isFinite(c[1])) return null;
  const lng = ((c[0] + 180) % 360 + 360) % 360 - 180;
  return Math.abs(c[1]) <= 85 ? [+lng.toFixed(5), +c[1].toFixed(5)] : null;
};
const bool = (v, def) => (typeof v === 'boolean' ? v : def);

// Returns a clean copy holding only known fields with sane values, so it's safe to store and
// render whatever was sent. Throws an Error with a customer-readable message if it can't.
export function cleanDesign(input) {
  const D = DEFAULT_DESIGN, d = input && typeof input === 'object' ? input : {};
  if (d.v !== 1) throw new Error('This design was made with a different version of the map builder.');
  const at = lngLat(d.at);
  if (!at || typeof d.km !== 'number' || !isFinite(d.km)) throw new Error('This design has no map area.');
  const t = d.trails || {}, s = d.show || {};
  let left = LIMITS.points;
  const routes = (Array.isArray(d.routes) ? d.routes : []).slice(0, LIMITS.routes).map(r => ({
    name: text(r?.name, LIMITS.name).trim(),
    colour: oneOf(r?.colour, ROUTE_COLOURS, ROUTE_COLOURS[0]),
    lines: (Array.isArray(r?.lines) ? r.lines : []).map(l => {
      const pts = (Array.isArray(l) ? l : []).slice(0, left).map(lngLat).filter(Boolean);
      left -= pts.length;
      return pts;
    }).filter(l => l.length > 1),
  })).filter(r => r.lines.length);
  const pins = (Array.isArray(d.pins) ? d.pins : []).slice(0, LIMITS.pins).map(p => ({
    at: lngLat(p?.at), label: text(p?.label, LIMITS.name), icon: oneOf(p?.icon, PIN_ICONS, 'heart'),
  })).filter(p => p.at);
  const out = {
    v: 1, at, km: +Math.min(LIMITS.maxKm, Math.max(LIMITS.minKm, d.km)).toFixed(3),
    shape: oneOf(d.shape, ['portrait', 'landscape'], D.shape),
    look: oneOf(d.look, Object.keys(LOOKS), D.look),
    photo: /^[a-z0-9][a-z0-9.-]{0,79}$/.test(d.photo) ? d.photo : '',      // a LINZ survey, or 'mix' for their combined layer; '' is undecided and prints the mix
    trails: {
      show: oneOf(t.show, ['all', 'walk', 'bike', 'none'], D.trails.show),
      colour: oneOf(t.colour, Object.keys(TRAIL_COLOURS), D.trails.colour),
      weight: oneOf(t.weight, Object.keys(WEIGHTS), D.trails.weight),
      names: bool(t.names, D.trails.names),
    },
    show: Object.fromEntries(Object.keys(D.show).map(k => [k, bool(s[k], D.show[k])])),
    title: text(d.title, LIMITS.title), subtitle: text(d.subtitle, LIMITS.subtitle),
    font: oneOf(d.font, Object.keys(TITLE_FONTS), D.font), key: bool(d.key, D.key), routes, pins,
  };
  if (JSON.stringify(out).length > LIMITS.bytes) throw new Error('This design is too big. Try a shorter or simpler route.');
  return out;
}

// ---- Routes ------------------------------------------------------------------------------

const RAD = Math.PI / 180;
// Douglas–Peucker, tolerance in metres. Iterative, so a long recording can't overflow the stack.
export function simplifyLine(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const kx = 111320 * Math.cos(pts[0][1] * RAD), ky = 110540;
  const P = pts.map(p => [p[0] * kx, p[1] * ky]);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = P[a], dx = P[b][0] - ax, dy = P[b][1] - ay, len2 = dx * dx + dy * dy;
    let far = -1, max = tol * tol;
    for (let i = a + 1; i < b; i++) {
      const u = len2 ? Math.max(0, Math.min(1, ((P[i][0] - ax) * dx + (P[i][1] - ay) * dy) / len2)) : 0;
      const d2 = (P[i][0] - ax - u * dx) ** 2 + (P[i][1] - ay - u * dy) ** 2;
      if (d2 > max) { max = d2; far = i; }
    }
    if (far > 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// GeoJSON from the studio's GPX/KML/GeoJSON reader → lines small enough to keep in a design.
export function linesFromGeoJSON(fc, budget = 2500) {
  const raw = [];
  for (const { geometry: g } of fc.features) {
    if (g.type === 'LineString') raw.push(g.coordinates);
    else if (g.type === 'MultiLineString' || g.type === 'Polygon') raw.push(...g.coordinates);
    else if (g.type === 'MultiPolygon') raw.push(...g.coordinates.flat());
  }
  const clean = raw.map(l => l.map(lngLat).filter(Boolean)).filter(l => l.length > 1);
  for (let tol = 2; ; tol *= 1.6) {
    const out = clean.map(l => simplifyLine(l, tol));
    if (out.reduce((n, l) => n + l.length, 0) <= budget || tol > 5000) return out.slice(0, Math.floor(budget / 2));
  }
}

export function boundsOfLines(lines) {
  const b = [180, 90, -180, -90];
  for (const l of lines) for (const [x, y] of l) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
  return b;
}

// ---- Sheet geometry ------------------------------------------------------------------------

const EARTH = 40075016.686;
export const SHEET = 1587.4;                       // nominal CSS px across the short side (an A2 at 96 dpi)
const NOMINAL = SHEET / (SIZES.A1[0] / 25.4 * 96);  // nominal px per CSS px on an A1, the shop's yardstick
const px = ([lng, lat], world) => {
  const s = Math.sin(lat * RAD);
  return [(lng + 180) / 360 * world, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world];
};

// The nominal sheet in CSS px. The map fills it, edge to edge.
export function sheetLayout(design, [short, long] = SIZES.A1) {
  const L = SHEET * long / short, land = design.shape === 'landscape';
  const w = land ? L : SHEET, h = land ? SHEET : L;
  return { w, h };
}

// km across the short side ↔ MapLibre zoom on the nominal sheet.
export const zoomForKm = (km, lat) => Math.log2(EARTH * Math.cos(lat * RAD) / (512 * km * 1000 / SHEET));
export const kmForZoom = (zoom, lat) => EARTH * Math.cos(lat * RAD) / (512 * 2 ** zoom) * SHEET / 1000;

// What renderPrint (export.js) needs to draw a design at a paper size.
export function designGeometry(design, { size = 'A1', mm = SIZES[size], dpi = 300, bleed = 0 } = {}) {
  if (!mm) throw new Error(`Unknown size ${size}`);
  const [short, long] = mm, land = design.shape === 'landscape';
  const w = land ? long : short, h = land ? short : long, W = w + bleed * 2, H = h + bleed * 2;
  const devW = Math.round(W / 25.4 * dpi), devH = Math.round(H / 25.4 * dpi);
  return {
    paper: { w, h, W, H, bleed }, center: { lng: design.at[0], lat: design.at[1] }, exportZoom: zoomForKm(design.km, design.at[1]),
    pr: (short / 25.4 * dpi) / SHEET, devW, devH, dpi, scale: design.km * 1e6 / short,
    groundW: design.km * 1000 * w / short, groundH: design.km * 1000 * h / short,
  };
}

// ---- Design → studio state --------------------------------------------------------------------

const WIDE = 150;                                  // km: from here on, use country-scale labels and data
// From here on, use one satellite mosaic. LINZ's aerial layer turns into different, darker
// imagery at zoom 12 and below, which is all a wide preview can load, while the print would
// use the zoomed-in photos: people would order one picture and get another.
export const MOSAIC = 45;
export const AERIAL_MIN_ZOOM = 13;

const trailWeight = (T, km) => WEIGHTS[T.weight] * Math.min(2.4, Math.max(0.5, 1.8 * (10 / km) ** 0.22));     // close to the shop's own maps at every scale
const lineWidths = ({ trails, km, look }) => {
  const w = trailWeight(trails, km), k = w / TRAIL_STYLE.width, drawn = look === 'illustrated';
  return { width: w * (drawn ? DRAWN.widen : 1), casingWidth: k * (drawn ? DRAWN.casingWidth : TRAIL_STYLE.casingWidth) };
};
const usesOf = ({ trails: T, show, km }) => [...(T.show === 'all' ? ['walk', 'bike'] : T.show === 'none' ? [] : [T.show]), ...(show.fourwd && km <= WIDE ? ['4wd'] : [])];

// Two things depend on every trail on the sheet: where "4WD access" goes, and which trails are packed
// so tightly that they need finer lines. Both are worked out from the trail tiles at one set zoom, so
// the preview and the print agree. Await loadTrails before designToState; it resolves to true if
// anything changed.
const NONE = { any4wd: false, words: [], fine: [] };
let found = NONE, foundNo = 0;
export async function loadTrails(design) {
  const no = ++foundNo, uses = usesOf(design);
  let next = NONE;
  if (uses.length && design.km <= WIDE) {
    const { w, h } = sheetLayout(design), [lng, lat] = design.at, reach = design.km / SHEET / 2, mm = design.km * 1000 / SIZES.A1[0] / 111200;
    const dx = reach * w / (111.32 * Math.cos(lat * RAD)), dy = reach * h / 111.2;
    const trails = await trailsIn([lng - dx, lat - dy, lng + dx, lat + dy], Math.max(8, Math.min(12, Math.round(zoomForKm(design.km, lat)))));
    // Keep clear of the edges, where the title and credits are.
    const inside = ([x, y]) => Math.abs(x - lng) < dx * 0.9 && Math.abs(y - lat) < dy * 0.88;
    const roads = !uses.includes('4wd') ? [] : trails.filter(f => f.properties._4wd).flatMap(({ properties, geometry }) =>
      geometry.coordinates.flatMap(l => runs(l, inside)).map(coordinates => ({ properties, geometry: { type: 'LineString', coordinates } })));
    // Only the lines this design draws count towards the crowding, at their width on an A1.
    const drawn = trails.map(({ properties: p, geometry }) => ({ geometry, properties: { ...p, _walk: p._walk && uses.includes('walk'), _bike: p._bike && uses.includes('bike'), _4wd: uses.includes('4wd') && p._4wd } }))
      .filter(({ properties: p }) => p._walk || p._bike || p._4wd);
    const { width, casingWidth } = lineWidths(design);
    next = { any4wd: roads.length > 0, words: fourwdWords(roads, { mm }).features,
      fine: crowdedTrails(drawn, { ...TRAIL_STYLE, width: width / NOMINAL, casingWidth: casingWidth / NOMINAL }, { mm }).sort() };
  }
  if (no !== foundNo) return false;                  // a newer view asked since
  const changed = JSON.stringify(next) !== JSON.stringify(found);
  found = next;
  return changed;
}
function runs(line, keep) {
  const out = []; let cur = [];
  for (const p of line) { if (keep(p)) cur.push(p); else { if (cur.length > 1) out.push(cur); cur = []; } }
  return cur.length > 1 ? [...out, cur] : out;
}

export function designToState(design, { dpi = 300, format = 'pdf' } = {}) {
  const { km, trails: T, show } = design, drawn = design.look === 'illustrated';
  const wide = km > WIDE, mosaic = km > MOSAIC && !drawn;
  const col = TRAIL_COLOURS[T.colour];
  const weight = trailWeight(T, km);
  const layers = [];
  const add = (preset, name, style, extra = {}) => {
    const p = PRESETS[preset];
    layers.push({ id: `d${layers.length}`, preset, name, source: p.source, kind: p.kind, visible: true, mode: 'tiles', data: null, style: { ...p.style, ...style }, ...extra });
  };

  // First in the list draws on top.
  // DOC's huts: OpenStreetMap's list includes every bus shelter in town.
  if (show.huts && km <= 400) add('doc-huts', 'Huts', { color: '#b5521d', size: wide ? 2.5 : 5, labels: km <= 60, labelSize: 9.5 });
  if (show.peaks && km <= 80) add('osm-peaks', 'Peaks', { color: '#3b2a1c', size: 4.5, labelSize: 9.5, labelColor: '#3b2a1c' });
  if (show.places && wide) add('osm-towns', 'Towns', { size: 2.4, casingColor: '#222222', labelSize: 11, labelColor: '#111111', labelFont: 'Roboto Bold', ...(km > 400 ? { minPop: 5000 } : {}) });
  design.routes.forEach((r, i) => add('file', r.name || 'Your route', {
    color: r.colour, width: Math.max(3.4, weight * 2.2), casing: true, casingColor: '#ffffff', casingWidth: 1.6, bike: 'none', labels: false,
  }, {
    id: `route${i}`, mode: undefined,
    data: { type: 'FeatureCollection', features: [
      { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: r.lines } },
      ...[r.lines[0][0], r.lines.at(-1).at(-1)].map(c => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } })),
    ] },
  }));
  const uses = usesOf(design);
  if (uses.includes('4wd') && found.words.length) add('file', FOURWD_LABEL, {
    color: '#000000', width: 0, casing: false, bike: 'none', labels: true, labelSize: 8.5, labelColor: '#8f2a63', labelFont: 'Open Sans Bold',
  }, { mode: undefined, data: { type: 'FeatureCollection', features: found.words } });
  const k = weight / TRAIL_STYLE.width;              // outlines and roads keep their proportions to the trails
  if (show.roads) add('linz-roads', 'Roads', {
    ...ROAD_STYLE, classes: { highway: true, main: km <= 400, local: km <= 80, gravel: km <= 80, rail: false },
    width: ROAD_STYLE.width * k, casingWidth: ROAD_STYLE.casingWidth * k,
  }, { source: 'osm' });
  if (uses.length) add('osm-all', 'Trails', {
    ...TRAIL_STYLE, uses, fine: found.fine, fineScale: NOMINAL * WEIGHTS[T.weight], color: col.walk, bikeColor: col.bike, show: T.show === 'none' ? 'all' : T.show,
    // Trails that follow a road run beside it. With no roads drawn, those stretches would look like tracks.
    hideRoads: !show.roads && T.show !== 'bike', hideTracks: true, ...lineWidths(design), casingColor: col.casing,
    labels: T.names && T.show !== 'none', labelWhat: km > 350 ? 'famous' : km > 45 ? 'routes' : 'names', labelSize: km > 350 ? 10 : 9.5,
    labelColor: '#22302a', labelFont: 'Open Sans Bold',
  });

  const cat = (on, color, size, font, caps = false) => ({ on, color, size, font, caps });
  return {
    imagery: { base: mosaic ? 'eox-s2-2016' : (!drawn && design.photo !== 'mix' && design.photo) || 'aerial', opacity: 1, brightness: 0, contrast: 0, saturation: 0, fillGaps: true, s2: {} },
    terrain: {
      hillshade: false, hillshadeStrength: 0.35, contours: show.contours && km <= 60,
      contourColor: drawn ? '#b5703a' : '#fff3dd', contourOpacity: drawn ? 0.55 : 0.45, labels: show.places || show.peaks,
    },
    labelFont: 'Open Sans Bold',
    look: { mode: drawn ? 'illustrated' : 'photo', strength: 1 },
    sea: { natural: true, colour: SEA_DEFAULT, glow: 0.45 },
    places: {
      halo: '#ffffff', haloWidth: 1.5,
      cats: {
        city: cat(show.places && !wide, '#1b1b1b', 17, 'Roboto Bold', true), town: cat(show.places && !wide, '#1b1b1b', 14, 'Roboto Bold'),
        suburb: cat(show.places && km <= 60, '#333333', 10.5, 'Roboto Regular'), water: cat(show.places, '#1d5f8c', wide ? 9.5 : 12, 'Open Sans Italic'),
        peak: cat(show.peaks && km > 80 && km <= WIDE, '#4a3420', 10, 'Roboto Italic'), island: cat(show.places, '#1b1b1b', 11, 'Roboto Regular'),
      },
    },
    layers,
    print: { dpi, bleed: 0, imageDetail: 0, format, quality: '0.9', targetMB: 100, title: design.title },
    design,
  };
}

// LINZ's contour styling without the height labels, which turn into pale blobs over a photo.
export const designTopo = topo => topo && { ...topo, layers: topo.layers.filter(l => l.id !== 'Contours-Label') };

// Every source on the sheet, its licence, and that it was changed. CC BY and the ODbL ask for all
// three, and OpenStreetMap wants its web address on printed maps, so the builder never lets this go.
export function designCredits(design) {
  const st = designToState(design), uses = src => st.layers.some(l => l.source === src), eox = st.imagery.base.startsWith('eox');
  const linz = design.look === 'illustrated' || eox ? 'LINZ' : 'LINZ and partners';     // councils co-fund the aerial surveys
  return [
    eox && 'Sentinel-2 cloudless 2016 by EOX, s2maps.eu, contains modified Copernicus Sentinel data 2016 (CC BY 4.0)',
    `© ${linz}${uses('doc') ? ', DOC' : ''} (CC BY 4.0)`,
    uses('osm') && '© OpenStreetMap contributors (ODbL, openstreetmap.org/copyright)',
    'Modified',
  ].filter(Boolean).join(' · ');
}

export const coordText = ([lng, lat]) => `${Math.abs(lat).toFixed(3)}° ${lat < 0 ? 'S' : 'N'}   ${Math.abs(lng).toFixed(3)}° ${lng < 0 ? 'W' : 'E'}`;

// ---- What goes on top of the map -----------------------------------------------------------

export async function loadDesignFonts(design) {
  const want = [`700 40px "${TITLE_FONTS[design.font]}"`, '700 40px "Libre Caslon Text"', '500 20px "Barlow"', '600 20px "Barlow"'];
  // Pass the text: Google serves macrons (ā ō ū) in a separate file, fetched only when asked for.
  const sample = `${design.title}${design.subtitle}${design.pins.map(p => p.label).join('')}${design.routes.map(r => r.name).join('')}Aūā°©· Walking Bike-friendly ${FOURWD_LABEL}`;
  await Promise.all(want.map(f => document.fonts.load(f, sample).catch(() => {})));
}

function pinPath(ctx, icon, x, y, s) {
  ctx.beginPath();
  if (icon === 'heart') {
    ctx.moveTo(x, y + s * 0.85);
    ctx.bezierCurveTo(x - s * 1.5, y - s * 0.15, x - s * 0.8, y - s * 1.15, x, y - s * 0.4);
    ctx.bezierCurveTo(x + s * 0.8, y - s * 1.15, x + s * 1.5, y - s * 0.15, x, y + s * 0.85);
  } else if (icon === 'star') {
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? s * 0.45 : s; ctx[i ? 'lineTo' : 'moveTo'](x + r * Math.cos(a), y + r * Math.sin(a)); }
  } else if (icon === 'flag') {
    ctx.moveTo(x - s * 0.12, y); ctx.lineTo(x - s * 0.12, y - s * 2); ctx.lineTo(x + s * 1.3, y - s * 1.45); ctx.lineTo(x + s * 0.12, y - s * 0.95); ctx.lineTo(x + s * 0.12, y);
  } else ctx.arc(x, y, s * 0.62, 0, Math.PI * 2);
  ctx.closePath();
}

const spaced = (ctx, v) => { if ('letterSpacing' in ctx) ctx.letterSpacing = `${v}px`; };
// Largest size up to `size` at which the text fits.
function fitFont(ctx, str, weight, family, size, maxW, track = 0) {
  for (let s = size; ; s *= 0.94) {
    ctx.font = `${weight} ${s}px "${family}", sans-serif`; spaced(ctx, s * track);
    if (ctx.measureText(str).width <= maxW || s < size * 0.3) return s;
  }
}
function wrap(ctx, str, maxW) {
  const out = []; let cur = '';
  for (const w of str.split(' ')) { const t = cur ? `${cur} ${w}` : w; if (cur && ctx.measureText(t).width > maxW) { out.push(cur); cur = w; } else cur = t; }
  return cur ? [...out, cur] : out;
}

// Draws the pins, a small title with its trail marker top left, the key bottom left and small credits bottom right. This is the whole layout,
// so a new one only has to replace this function. Same signature as the studio's drawFurniture, so
// renderPrint can use either. Call loadDesignFonts first. geo comes from designGeometry.
export function drawDesign(ctx, state, geo) {
  const d = state.design, { bleed, w, h } = geo.paper;
  const mm = v => v / 25.4 * geo.dpi, u = mm(Math.min(w, h) / 100);      // 1% of the short side
  const X = mm(bleed), Y = mm(bleed), tw = mm(w), th = mm(h), k = geo.pr;
  ctx.save();
  ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';

  // Pins.
  const world = 512 * 2 ** geo.exportZoom, [ox, oy] = px([geo.center.lng, geo.center.lat], world);
  for (const p of d.pins) {
    const [wx, wy] = px(p.at, world), x = geo.devW / 2 + (wx - ox) * k, y = geo.devH / 2 + (wy - oy) * k, s = u * 1.15;
    pinPath(ctx, p.icon, x, y, s);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = u * 0.5; ctx.stroke();
    ctx.fillStyle = '#d6453d'; ctx.fill();
    if (p.label.trim()) {
      ctx.font = `600 ${u * 1.75}px "Barlow", sans-serif`; ctx.textAlign = 'center';
      ctx.strokeStyle = 'rgba(255,255,255,0.94)'; ctx.lineWidth = u * 0.5;
      ctx.strokeText(p.label.trim(), x, y + u * 3.1); ctx.fillStyle = '#22302a'; ctx.fillText(p.label.trim(), x, y + u * 3.1);
    }
  }

  // Straight onto the map with a soft halo, no boxes: white on photos, ink on pale maps.
  const light = d.look === 'illustrated', fg = light ? '#22362c' : '#ffffff', edge = u * 3;
  const halo = size => { ctx.shadowColor = light ? 'rgba(251,248,241,0.95)' : 'rgba(10,18,14,0.85)'; ctx.shadowBlur = size * 0.5; };
  ctx.fillStyle = fg; ctx.globalAlpha = light ? 0.8 : 0.85;

  const cs = u * 0.62;
  let y = Y + th - edge;
  ctx.font = `500 ${cs}px "Barlow", sans-serif`; ctx.textAlign = 'right'; halo(cs);
  for (const line of wrap(ctx, designCredits(d), u * 46).reverse()) { ctx.fillText(line, X + tw - edge, y); y -= cs * 1.35; }

  const left = X + edge, maxW = tw - edge * 2, sub = d.subtitle.trim(), title = d.title.trim();
  ctx.textAlign = 'left';
  y = Y + edge;
  if (title) {
    const caps = d.font === 'bold', str = caps ? title.toLocaleUpperCase('en-NZ') : title;
    const size = u * (d.font === 'hand' ? 3 : 2.2), s = fitFont(ctx, str, 700, TITLE_FONTS[d.font], size, maxW - markerWidth(size), caps ? 0.09 : 0.01);
    ctx.save(); ctx.globalAlpha = 1; drawMarkedTitle(ctx, str, left, y, s); ctx.restore();
    y += s * 0.92 + u * 0.9;
  }
  if (sub) {
    const s = fitFont(ctx, sub, 500, 'Barlow', u * 1.2, maxW, 0.03);
    halo(s); y += s * 0.75; ctx.fillText(sub, left, y); y += u * 1.1;
  }
  spaced(ctx, 0);
  ctx.restore();

  // The key, bottom left: a row for each kind of line on this map.
  const col = TRAIL_COLOURS[d.trails.colour], edgeOf = col.casing === '#ffffff' ? '#ffffff' : undefined;
  const colours = { walk: col.walk, bike: col.bike, '4wd': TRAIL_COLORS.fourwd }, rows = [];
  for (const use of usesOf(d)) {
    if (use === '4wd') { if (found.any4wd) rows.push([use, FOURWD_LABEL]); } else rows.push([use, use === 'walk' ? 'Walking' : 'Bike-friendly', edgeOf]);
  }
  d.routes.forEach((r, i) => { colours[`route${i}`] = r.colour; rows.push([`route${i}`, r.name || 'Our route', '#ffffff']); });
  if (d.key && rows.length) {
    ctx.save(); ctx.font = `700 ${u * 1.15}px "Libre Caslon Text", "Times New Roman", serif`;
    drawTrailKey(ctx, left, Y + th - edge, u * 1.15, colours, rows);
    ctx.restore();
  }
}
// ---- Share links ------------------------------------------------------------------------------------

async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
// Routes are most of a design, so each line is kept as the steps between its points (Google's polyline
// letters, 5 decimals). That is about a third the size, which is what lets an order's payment record hold it.
export function packLine(line) {
  let out = '', was = [0, 0];
  for (const p of line) {
    const at = p.map(v => Math.round(v * 1e5));
    at.forEach((v, i) => {
      let d = v - was[i];
      d = d < 0 ? -d * 2 - 1 : d * 2;
      for (; d >= 32; d = Math.floor(d / 32)) out += String.fromCharCode((d % 32 + 32) + 63);
      out += String.fromCharCode(d + 63);
    });
    was = at;
  }
  return out;
}
export function unpackLine(str) {
  const nums = []; let d = 0, unit = 1;
  for (const ch of str) {
    const v = ch.charCodeAt(0) - 63;
    d += (v % 32) * unit; unit *= 32;
    if (v < 32) { nums.push(d % 2 ? -(d + 1) / 2 : d / 2); d = 0; unit = 1; }
  }
  const out = [], at = [0, 0];
  for (let i = 0; i + 1 < nums.length; i += 2) { at[0] += nums[i]; at[1] += nums[i + 1]; out.push([at[0] / 1e5, at[1] / 1e5]); }
  return out;
}
export async function packDesign(design) {
  const d = cleanDesign(design);
  const small = { ...d, routes: d.routes.map(r => ({ ...r, lines: r.lines.map(packLine) })) };
  const z = await pipe(new TextEncoder().encode(JSON.stringify(small)), new CompressionStream('deflate-raw'));
  let s = '';
  for (let i = 0; i < z.length; i += 0x8000) s += String.fromCharCode(...z.subarray(i, i + 0x8000));
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export async function unpackDesign(packed) {
  if (packed.length > LIMITS.bytes) throw new Error('That link is too long.');
  const z = Uint8Array.from(atob(packed.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  // Stop reading past the size limit, so a tiny link can't unpack into gigabytes.
  const reader = new Blob([z]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const dec = new TextDecoder(); let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += dec.decode(value, { stream: true });
    if (out.length > LIMITS.bytes) { reader.cancel(); throw new Error('That design is too big.'); }
  }
  const d = JSON.parse(out + dec.decode());
  for (const r of Array.isArray(d?.routes) ? d.routes : []) if (Array.isArray(r?.lines)) r.lines = r.lines.map(l => (typeof l === 'string' ? unpackLine(l) : l));
  return cleanDesign(d);
}
