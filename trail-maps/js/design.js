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
import { SEAMLESS, blendRegion, coversAll } from './blend.js';

export const SIZES = { A2: [420, 594], A1: [594, 841], A0: [841, 1189] };   // mm, portrait. The shop decides what's for sale.
export const BLEED = 3, SIDES = 40;                          // mm added to every side for trimming; printers want the picture to run past the cut. A canvas needs SIDES, to wrap round its frame
export const LIMITS = { bytes: 5000, title: 40, subtitle: 80, minKm: 2, maxKm: 1600 };

// The shop's two styles, and Blank: the trails on plain paper. No season: winter imagery only covers Milford to Wānaka (season.js).
export const LOOKS = { satellite: 'Satellite', illustrated: 'Illustrated', blank: 'Blank' };
export const TONES = { light: '#f7f7f5', dark: '#161616' };       // Blank's paper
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
// Every trail has a white or black outline. 'auto' is whichever reads best (Josh, 2026-12-26): white on dark maps, black on
// pale ones, and always the opposite of a colour set that is itself white or dark. People can still choose the other.
export const OUTLINES = { white: '#ffffff', black: '#000000' };
const PALE_TRAILS = ['snow'], DARK_TRAILS = ['forest', 'ink'];
export const autoOutline = d => PALE_TRAILS.includes(d.trails.colour) ? 'black' : DARK_TRAILS.includes(d.trails.colour) ? 'white'
  : d.look === 'satellite' || (d.look === 'blank' && d.tone === 'dark') ? 'white' : 'black';
export const outlineName = d => OUTLINES[d.trails.outline] ? d.trails.outline : autoOutline(d);
const OUTLINE_WIDTH = 0.85, OUTLINE_FINE = 0.4;      // beside TRAIL_STYLE's 0.45, and 0.22 where trails are packed
export const WEIGHTS = { fine: 0.7, regular: 1, bold: 1.45 };

// Clean, like every map in the shop: just the map and its trails. Names are there to switch on.
export const DEFAULT_DESIGN = {
  v: 1, at: [168.6626, -45.0112], km: 16, turn: 0, shape: 'portrait', look: 'satellite', tone: 'light', photo: 'otago-2017-2019-0.3m',
  trails: { show: 'all', colour: 'pastel', weight: 'regular', outline: 'auto', names: false },
  show: { places: false, peaks: false, huts: false, roads: true, contours: false, fourwd: true },
  title: 'Adventure Trails', subtitle: '', font: 'bold', key: true, marker: null,
};

// ---- Validation ---------------------------------------------------------------------------

const oneOf = (v, allowed, def) => (allowed.includes(v) ? v : def);
const text = (v, max) => [...String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')].slice(0, max).join('');
const lngLat = c => {
  if (!Array.isArray(c) || typeof c[0] !== 'number' || typeof c[1] !== 'number' || !isFinite(c[0]) || !isFinite(c[1])) return null;
  const lng = ((c[0] + 180) % 360 + 360) % 360 - 180;
  return Math.abs(c[1]) <= 85 ? [+lng.toFixed(5), +c[1].toFixed(5)] : null;
};
// Which way is up on the sheet, in degrees clockwise from north, -180 to 180. 0 is north up.
export const turnOf = v => +(((v + 180) % 360 + 360) % 360 - 180).toFixed(1) || 0;
const bool = (v, def) => (typeof v === 'boolean' ? v : def);

// Returns a clean copy holding only known fields with sane values, so it's safe to store and
// render whatever was sent. Throws an Error with a customer-readable message if it can't.
export function cleanDesign(input) {
  const D = DEFAULT_DESIGN, d = input && typeof input === 'object' ? input : {};
  if (d.v !== 1) throw new Error('This design is from a different version of the map builder.');
  const at = lngLat(d.at);
  if (!at || typeof d.km !== 'number' || !isFinite(d.km)) throw new Error('This design has no map area.');
  const t = d.trails || {}, s = d.show || {};
  const out = {
    v: 1, at, km: +Math.min(LIMITS.maxKm, Math.max(LIMITS.minKm, d.km)).toFixed(3),
    turn: turnOf(typeof d.turn === 'number' && isFinite(d.turn) ? d.turn : 0),
    shape: oneOf(d.shape, ['portrait', 'landscape'], D.shape),
    look: oneOf(d.look, Object.keys(LOOKS), D.look),
    tone: oneOf(d.tone, Object.keys(TONES), D.tone),
    photo: /^[a-z0-9][a-z0-9.-]{0,79}$/.test(d.photo) ? d.photo : '',      // a LINZ survey, or SEAMLESS, the even satellite picture, which '' prints too
    trails: {
      show: oneOf(t.show, ['all', 'walk', 'bike', 'none'], D.trails.show),
      colour: oneOf(t.colour, Object.keys(TRAIL_COLOURS), D.trails.colour),
      weight: oneOf(t.weight, Object.keys(WEIGHTS), D.trails.weight),
      outline: oneOf(t.outline, ['auto', ...Object.keys(OUTLINES)], D.trails.outline),
      names: bool(t.names, D.trails.names),
    },
    show: Object.fromEntries(Object.keys(D.show).map(k => [k, bool(s[k], D.show[k])])),
    title: text(d.title, LIMITS.title), subtitle: text(d.subtitle, LIMITS.subtitle),
    font: oneOf(d.font, Object.keys(TITLE_FONTS), D.font), key: bool(d.key, D.key), marker: lngLat(d.marker),
  };
  return out;
}

// ---- Sheet geometry ------------------------------------------------------------------------

const RAD = Math.PI / 180;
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

// The world, as the sheet sees it: x and y (y down, any flat unit) from the sheet's middle, turned to
// match its angle.
export const turned = ([x, y], turn) => {
  const a = turn * RAD, c = Math.cos(a), s = Math.sin(a);
  return [x * c + y * s, y * c - x * s];
};
// The box (w, s, e, n) that holds the whole sheet, whatever its angle.
export function sheetBox(design) {
  const { w, h } = sheetLayout(design), [lng, lat] = design.at, reach = design.km / SHEET / 2;
  const c = Math.abs(Math.cos(design.turn * RAD)), s = Math.abs(Math.sin(design.turn * RAD));
  const dx = reach * (w * c + h * s) / (111.32 * Math.cos(lat * RAD)), dy = reach * (w * s + h * c) / 111.2;
  return [lng - dx, lat - dy, lng + dx, lat + dy];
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
    paper: { w, h, W, H, bleed }, center: { lng: design.at[0], lat: design.at[1] }, exportZoom: zoomForKm(design.km, design.at[1]), bearing: design.turn,
    pr: (short / 25.4 * dpi) / SHEET, devW, devH, dpi, scale: design.km * 1e6 / short,
    groundW: design.km * 1000 * w / short, groundH: design.km * 1000 * h / short,
  };
}

// ---- Design → studio state --------------------------------------------------------------------

const WIDE = 150;                                  // km: from here on, use country-scale labels and data
// From here on, always the even satellite picture: no survey covers much more, and it's sharp enough.
export const MOSAIC = 45;
export { SEAMLESS };
// Its 10 m pixels start to show in print when the map covers less than this. Customers are told.
export const SOFT_KM = 25;
export const looksSoft = d => d.look === 'satellite' && d.photo === SEAMLESS && d.km < SOFT_KM;

// Whether the chosen survey stops short of the sheet, and so has to be blended into others (blend.js).
// Await loadPhoto before designToState, as with loadTrails; it resolves to true if anything changed.
let join = null, joinNo = 0;
export async function loadPhoto(design) {
  const no = ++joinNo, { photo } = design;
  let next = null;
  if (design.look === 'satellite' && photo && photo !== SEAMLESS && design.km <= MOSAIC) {
    const [w, s, e, n] = sheetBox(design), k = SIDES / SIZES.A2[0], dx = (e - w) * k, dy = (n - s) * k;   // a canvas shows its sides too
    const box = [w - dx, s - dy, e + dx, n + dy], region = blendRegion(box);
    if (!await coversAll(photo, box, region)) next = { photo, region };
  }
  if (no !== joinNo) return false;                   // a newer view asked since
  const changed = JSON.stringify(next) !== JSON.stringify(join);
  join = next;
  return changed;
}

const trailWeight = (T, km) => WEIGHTS[T.weight] * Math.min(2.4, Math.max(0.5, 1.8 * (10 / km) ** 0.22));     // close to the shop's own maps at every scale
const lineWidths = ({ trails, km, look }) => {
  const w = trailWeight(trails, km), k = w / TRAIL_STYLE.width, drawn = look === 'illustrated';
  return { width: w * (drawn ? DRAWN.widen : 1), casingWidth: k * (drawn ? DRAWN.casingWidth : TRAIL_STYLE.casingWidth) };
};
// Only the drawing uses this. Crowding is judged on the standard outline, so the same trails go fine whichever is chosen.
const outlineOf = design => {
  const k = trailWeight(design.trails, design.km) / TRAIL_STYLE.width;
  return { casingColor: OUTLINES[outlineName(design)], casingWidth: k * OUTLINE_WIDTH, fineCasing: OUTLINE_FINE };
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
    const trails = await trailsIn(sheetBox(design), Math.max(8, Math.min(12, Math.round(zoomForKm(design.km, lat)))));
    // Keep clear of the edges, where the title and credits are.
    const inside = ([x, y]) => {
      const [a, b] = turned([(x - lng) * 111.32 * Math.cos(lat * RAD), (lat - y) * 111.2], design.turn);
      return Math.abs(a) < reach * w * 0.9 && Math.abs(b) < reach * h * 0.88;
    };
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
  const { km, trails: T, show } = design, drawn = design.look === 'illustrated', blank = design.look === 'blank', pale = drawn || (blank && design.tone === 'light');
  const wide = km > WIDE, even = !drawn && !blank && (km > MOSAIC || !design.photo || design.photo === SEAMLESS);
  const joined = !drawn && !blank && !even && join?.photo === design.photo;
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
    hideRoads: !show.roads && T.show !== 'bike', hideTracks: true, ...lineWidths(design), ...outlineOf(design),
    labels: T.names && T.show !== 'none', labelWhat: km > 350 ? 'famous' : km > 45 ? 'routes' : 'names', labelSize: km > 350 ? 10 : 9.5,
    labelColor: '#22302a', labelFont: 'Open Sans Bold',
  });

  const cat = (on, color, size, font, caps = false) => ({ on, color, size, font, caps });
  return {
    imagery: { base: blank ? 'none' : drawn ? 'aerial' : even ? SEAMLESS : joined ? 'blend' : design.photo, blend: joined ? join : null, opacity: 1, brightness: 0, contrast: 0, saturation: 0, fillGaps: false, paper: TONES[design.tone], s2: {} },
    terrain: {
      hillshade: false, hillshadeStrength: 0.35, contours: show.contours && km <= 60,
      contourColor: blank ? '#808080' : drawn ? '#b5703a' : '#fff3dd', contourOpacity: pale ? 0.55 : 0.45, labels: show.places || show.peaks,
    },
    labelFont: 'Open Sans Bold',
    look: { mode: drawn ? 'illustrated' : 'photo', strength: 1 },
    sea: { natural: !blank, colour: SEA_DEFAULT, glow: 0.45 },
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
  const st = designToState(design), uses = src => st.layers.some(l => l.source === src), blend = st.imagery.base === 'blend', eox = blend || st.imagery.base === SEAMLESS;
  const linz = design.look !== 'satellite' || (eox && !blend) ? 'LINZ' : 'LINZ and partners';     // councils co-fund the aerial surveys
  const fromLinz = design.look !== 'blank' || st.terrain.contours || st.terrain.labels;
  return [
    eox && 'Sentinel-2 cloudless 2016 by EOX, s2maps.eu, contains modified Copernicus Sentinel data 2016 (CC BY 4.0)',
    (fromLinz || uses('doc')) && `© ${[fromLinz && linz, uses('doc') && 'DOC'].filter(Boolean).join(', ')} (CC BY 4.0)`,
    uses('osm') && '© OpenStreetMap contributors (ODbL, openstreetmap.org/copyright)',
    'Modified',
  ].filter(Boolean).join(' · ');
}

export const coordText = ([lng, lat]) => `${Math.abs(lat).toFixed(3)}° ${lat < 0 ? 'S' : 'N'}   ${Math.abs(lng).toFixed(3)}° ${lng < 0 ? 'W' : 'E'}`;

// ---- What goes on top of the map -----------------------------------------------------------

export async function loadDesignFonts(design) {
  const want = [`700 40px "${TITLE_FONTS[design.font]}"`, '700 40px "Libre Caslon Text"', '500 20px "Barlow"', '600 20px "Barlow"'];
  // Pass the text: Google serves macrons (ā ō ū) in a separate file, fetched only when asked for.
  const sample = `${design.title}${design.subtitle}Aūā°©· Walking Bike-friendly ${FOURWD_LABEL}`;
  await Promise.all(want.map(f => document.fonts.load(f, sample).catch(() => {})));
}

// One big marker, its point on the spot. h is its height.
function drawMarker(ctx, x, y, h) {
  const r = h * 0.34, cy = y - h + r, a = Math.acos(r / (h - r));     // where the sides leave the round top
  ctx.save(); ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, cy, r, Math.PI / 2 + a, Math.PI / 2 - a + Math.PI * 2); ctx.closePath();
  ctx.strokeStyle = '#000000'; ctx.lineWidth = h * 0.07; ctx.stroke();
  ctx.fillStyle = TRAIL_COLORS.walk; ctx.fill();
  ctx.beginPath(); ctx.arc(x, cy, r * 0.4, 0, Math.PI * 2); ctx.fillStyle = '#000000'; ctx.fill();
  ctx.restore();
}

// A very small compass, for maps that don't have north at the top. fs is the key's letter size.
function drawCompass(ctx, x, y, fs, turn) {
  const r = fs * 0.85, a = -turn * RAD, edge = fs * 0.2;
  const half = (dir, fill) => {
    ctx.beginPath(); ctx.moveTo(0, -r * dir); ctx.lineTo(r * 0.42, 0); ctx.lineTo(-r * 0.42, 0); ctx.closePath();
    ctx.fillStyle = fill; ctx.fill();
  };
  ctx.save(); ctx.lineJoin = 'round'; ctx.strokeStyle = '#000000'; ctx.lineWidth = edge;
  ctx.save(); ctx.translate(x, y); ctx.rotate(a);
  ctx.beginPath(); ctx.moveTo(0, -r); ctx.lineTo(r * 0.42, 0); ctx.lineTo(0, r); ctx.lineTo(-r * 0.42, 0); ctx.closePath(); ctx.stroke();
  half(1, TRAIL_COLORS.walk); half(-1, '#ffffff');
  ctx.restore();
  // The N goes round with the needle but stays upright.
  ctx.font = `700 ${fs * 0.8}px "Libre Caslon Text", "Times New Roman", serif`; ctx.textAlign = 'center';
  const cap = ctx.measureText('N').actualBoundingBoxAscent, nx = x + Math.sin(a) * (r + fs * 0.62), ny = y - Math.cos(a) * (r + fs * 0.62) + cap / 2;
  ctx.strokeText('N', nx, ny); ctx.fillStyle = TRAIL_COLORS.walk; ctx.fillText('N', nx, ny);
  ctx.restore();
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

// Draws the marker, a small title with its trail marker top left, the key bottom left and small credits bottom right. This is the whole layout,
// so a new one only has to replace this function. Same signature as the studio's drawFurniture, so
// renderPrint can use either. Call loadDesignFonts first. geo comes from designGeometry.
export function drawDesign(ctx, state, geo) {
  const d = state.design, { bleed, w, h } = geo.paper;
  const mm = v => v / 25.4 * geo.dpi, u = mm(Math.min(w, h) / 100);      // 1% of the short side
  const X = mm(bleed), Y = mm(bleed), tw = mm(w), th = mm(h), k = geo.pr;
  ctx.save();
  ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';

  if (d.marker) {
    const world = 512 * 2 ** geo.exportZoom, [ox, oy] = px([geo.center.lng, geo.center.lat], world), [wx, wy] = px(d.marker, world);
    const [dx, dy] = turned([wx - ox, wy - oy], d.turn);
    drawMarker(ctx, geo.devW / 2 + dx * k, geo.devH / 2 + dy * k, u * 9);
  }

  // Straight onto the map with a soft halo, no boxes: white on photos, ink on pale maps.
  const light = d.look === 'illustrated' || (d.look === 'blank' && d.tone === 'light'), fg = light ? '#22362c' : '#ffffff', edge = u * 3;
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
  const col = TRAIL_COLOURS[d.trails.colour], edgeOf = col.casing === '#ffffff' ? '#ffffff' : undefined, outline = OUTLINES[outlineName(d)];
  const colours = { walk: col.walk, bike: col.bike, '4wd': TRAIL_COLORS.fourwd }, rows = [];
  for (const use of usesOf(d)) {
    if (use === '4wd') { if (found.any4wd) rows.push([use, FOURWD_LABEL, undefined, outline]); } else rows.push([use, use === 'walk' ? 'Walking' : 'Bike-friendly', edgeOf, outline]);
  }
  const fs = u * 1.15;
  if (d.key && rows.length) {
    ctx.save(); ctx.font = `700 ${fs}px "Libre Caslon Text", "Times New Roman", serif`;
    drawTrailKey(ctx, left, Y + th - edge, fs, colours, rows);
    ctx.restore();
  }
  if (d.key && d.turn) drawCompass(ctx, left + fs * 1.6, Y + th - edge - fs * (rows.length * 1.65 + 2.1), fs, d.turn);
}
// ---- Share links ------------------------------------------------------------------------------------

async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
export async function packDesign(design) {
  const z = await pipe(new TextEncoder().encode(JSON.stringify(cleanDesign(design))), new CompressionStream('deflate-raw'));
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
  return cleanDesign(JSON.parse(out + dec.decode()));
}
