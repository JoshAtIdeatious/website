// Builds a MapLibre style from app state. Used for both the live map and the print renderer.
import { GLYPHS, tileUrl, demUrl, topoVectorUrl, baseSource } from './linz.js';
import { GRADES, PRESETS } from './sources.js';
import { TILES_URL, ROADS_URL } from './data.js';
import { trailLines, trailDots, dotSource, roundDots } from './trail-lines.js';
import { applyLook, fxTiles, fadeTiles, HILLS, SEA_DEFAULT } from './looks.js';
import { applyWinter, isWinter } from './season.js';

const EMPTY = { type: 'FeatureCollection', features: [] };

export const DASHES = {
  solid: null,
  dash: [3, 2],
  longdash: [6, 3],
  dot: [0.01, 2],
  dashdot: [4, 2, 0.01, 2],
};

export const FONTS = ['Open Sans Bold', 'Open Sans Regular', 'Open Sans Italic', 'Roboto Bold', 'Roboto Regular', 'Roboto Light', 'Roboto Black', 'Roboto Italic'];

function gradeColor(fallback) {
  const m = ['match', ['get', '_grade']];
  for (const g of GRADES) m.push(g.id, g.color);
  m.push(fallback);
  return m;
}

// Bike-friendly stripe geometry, shared by the map, the legend and the layer swatch.
// Width is set by the user (default ~⅔ of the trail); gap and halo scale with it.
export function bikeStripe(s) {
  const bw = s.bikeWidth ?? Math.round(s.width * 0.65 * 10) / 10;
  const gap = s.casing ? Math.min(s.casingWidth, Math.max(0.3, bw * 0.6)) : Math.max(0.2, bw * 0.3);
  return { bw, off: s.width / 2 + gap + bw / 2, halo: s.casing ? Math.max(0.3, bw * 0.5) : 0 };
}

const LONG_ROUTE_KM = 120;
// Mix a #rrggbb colour toward black by f (0..1).
const darken = (hex, f) => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - f)).toString(16).padStart(2, '0')).join('');
const halo = s => Math.min(1.6, Math.max(0.8, s.labelSize * 0.18));     // thinner halos keep tiny text crisp
const labelSpacing = s => Math.round(Math.max(40, s.labelSize * (s.labelDense ? 12 : 30)));

// Trails most people have heard of (names as in the routes data), beyond the Great Walks.
export const FAMOUS_ROUTES = [
  'Alps to Ocean Cycle Trail', 'Around the Mountains Cycle Trail', 'Otago Central Rail Trail', 'West Coast Wilderness Trail',
  'Clutha Gold Trail', 'Twin Coast Cycle Trail', 'The Timber Trail', 'Great Taste Trail', 'Queen Charlotte Track',
  'Old Ghost Road', 'Great Lake Trails', 'Lake Dunstan Cycle Trail', 'Remutaka Rail Trail', 'Roxburgh Gorge Trail',
  'St James Cycle Trail', 'Little River Rail Trail', 'The Whale Trail', 'Te Ara Ahi – Thermal by Bike', 'Mangapurua Track',
  'Tongariro Alpine Crossing', 'Hollyford Track', 'Rees-Dart Track', 'Hillary Trail', 'Travers-Sabine Circuit',
  'Round The Mountain Track', 'Gillespie Pass Circuit', 'Dusky Track', 'Rakiura North West Circuit', 'Greenstone Track',
  'Heaphy Track', 'Hump Ridge Track',
];

// The dots don't change between the parts of a print, so they are only worked out once.
const dotted = new WeakMap();
function dotsOf(s, shown, roadWidth) {
  const { dotted: { features, deg }, ...rest } = s, key = JSON.stringify([rest, deg, shown, roadWidth]);
  if (dotted.get(features)?.key !== key) dotted.set(features, { key, data: trailDots(shown, s, roadWidth) });
  return dotted.get(features).data;
}

function lineLayers(L, srcProps, roads) {
  const s = L.style;
  const id = `u-${L.id}`;
  const osm = L.source === 'osm' || L.source === 'file';
  const bikeMode = osm ? (s.bike || 'none') : 'none';
  let color = s.colorBy === 'grade' ? gradeColor(s.color) : s.color;
  if (bikeMode === 'color') color = ['case', ['==', ['get', '_bike'], true], s.bikeColor, color];
  const geomFilter = srcProps['source-layer'] ? null : ['match', ['geometry-type'], ['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'], true, false];
  const parts = [srcProps.filter, geomFilter].filter(Boolean);
  if (osm && bikeMode !== 'uses') parts.push(['!=', ['get', '_4wd_road'], true]);
  if (osm && s.show === 'bike') parts.push(['==', ['get', '_bike'], true]);
  if (osm && s.show === 'walk') parts.push(['==', ['get', '_walk'], true]);
  if (osm && s.hideRoads) parts.push(['!=', ['get', '_road'], true]);
  // Unnamed 4WD / farm / forestry tracks that aren't part of a route: noise at country scale.
  if (osm && s.hideTracks) parts.push(['!', ['all', ['==', ['get', 'highway'], 'track'], ['!', ['has', 'name']], ['!', ['has', '_rtypes']], ['!', ['has', 'mtb:scale']]]]);
  const filter = parts.length > 1 ? ['all', ...parts] : parts[0];
  const base = { source: srcProps.source, ...(srcProps['source-layer'] ? { 'source-layer': srcProps['source-layer'] } : {}), ...(filter ? { filter } : {}) };
  const round = s.dash === 'dot' || s.dash === 'dashdot';
  const out = [];
  if (bikeMode === 'uses') {
    const { filter: shown, ...from } = base, roadWidth = roads ? roadWidthOf(roads.style) : 0;
    out.push(...trailLines(id, from, shown, s, roadWidth));
    if (s.dotted) out.dots = dotsOf(s, shown, roadWidth);
  }
  if (s.casing && bikeMode !== 'uses') {
    out.push({
      id: `${id}-casing`, type: 'line', ...base,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': s.casingColor, 'line-width': s.width + s.casingWidth * 2, 'line-opacity': s.opacity * 0.9 },
    });
  }
  const paint = { 'line-color': color, 'line-width': s.width, 'line-opacity': s.opacity };
  if (DASHES[s.dash]) paint['line-dasharray'] = DASHES[s.dash];
  if (bikeMode !== 'uses') out.push({ id: `${id}-line`, type: 'line', ...base, layout: { 'line-cap': round ? 'round' : 'butt', 'line-join': 'round' }, paint });
  if (bikeMode === 'side') {
    // A parallel stripe beside bike-friendly trails (sits just outside the halo).
    const { bw, off, halo } = bikeStripe(s);
    const bf = ['all', ...(filter ? [filter] : []), ['==', ['get', '_bike'], true]];
    if (s.casing) {
      out.push({ id: `${id}-bike-casing`, type: 'line', ...base, filter: bf, layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': s.casingColor, 'line-width': bw + halo * 2, 'line-offset': off, 'line-opacity': s.opacity * 0.9 } });
    }
    out.push({ id: `${id}-bike`, type: 'line', ...base, filter: bf, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': s.bikeColor, 'line-width': bw, 'line-offset': off, 'line-opacity': s.opacity } });
  }
  // Great Walks drawn over the trails in their own colour, from the pre-built routes layer.
  const great = s.great && srcProps.source === 'nzt' && s.show !== 'bike';
  if (great) {
    const gw = { source: 'nzt', 'source-layer': 'routes', filter: ['==', ['get', 'rank'], 0] };
    const w = s.width * 2.2;
    if (s.casing) out.push({ id: `${id}-great-casing`, type: 'line', ...gw, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': s.casingColor, 'line-width': w + s.casingWidth * 2, 'line-opacity': s.opacity * 0.9 } });
    out.push({ id: `${id}-great`, type: 'line', ...gw, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': s.greatColor || '#2fa8ff', 'line-width': w, 'line-opacity': s.opacity } });
  }
  if (s.labels) {
    // "Major routes": one clean name per Great Walk / Great Ride / Te Araroa etc., from
    // the pre-built routes layer, so country-scale maps aren't buried in path names.
    const routes = (s.labelWhat === 'routes' || s.labelWhat === 'famous') && srcProps.source === 'nzt';
    // OSM's network tags are a poor guide to fame (a 16 km local loop can be "national"),
    // so "well-known only" names Great Walks, Te Araroa and a hand-picked list.
    const FAM = ['any', ['<=', ['get', 'rank'], 1], ['in', ['get', 'name'], ['literal', FAMOUS_ROUTES]]];
    const famOnly = routes && s.labelWhat === 'famous' ? [FAM] : [];
    const kindFilter = s.show === 'bike' ? ['==', ['get', 'kind'], 'ride'] : s.show === 'walk' ? ['==', ['get', 'kind'], 'walk'] : null;
    // Long routes carry their name along the line; shorter ones (most Great Walks are
    // barely longer than their name at country scale) get a level label beside the trail.
    // In "well-known" mode only Te Araroa runs its name along the line; the rest sit flat
    // beside the trail, which reads better and doesn't vanish on wiggly routes.
    const LONG = s.labelWhat === 'famous' ? ['all', ['>=', ['get', 'km'], LONG_ROUTE_KM], ['==', ['get', 'rank'], 1]] : ['>=', ['get', 'km'], LONG_ROUTE_KM];
    // Great Walk names take a deep shade of the highlight colour, so name and line pair up.
    // Route names sized by fame: Great Walks biggest, then Te Araroa and the well-known list,
    // then the rest at the slider size. Bigger names win collisions (lower sort key).
    const ts = routes ? ['case', ['==', ['get', 'rank'], 0], s.labelSize * 1.5, FAM, s.labelSize * 1.15, s.labelSize] : s.labelSize;
    const sk = ['case', ['==', ['get', 'rank'], 0], 0, FAM, 1, ['+', 2, ['get', 'rank']]];
    const tc = great && routes ? ['case', ['==', ['get', 'rank'], 0], darken(s.greatColor || '#2fa8ff', 0.45), s.labelColor] : s.labelColor;
    const where = routes ? { source: 'nzt', 'source-layer': 'routes', filter: ['all', LONG, ...famOnly, ...(kindFilter ? [kindFilter] : [])] } : base;
    if (routes) {
      out.push({
        id: `${id}-label-pt`, type: 'symbol', source: 'nzt', 'source-layer': 'route_pts',
        filter: ['all', ['!', LONG], ...famOnly, ...(kindFilter ? [kindFilter] : [])],
        layout: {
          'text-field': ['get', 'name'], 'text-font': [s.labelFont || 'Open Sans Bold'], 'text-size': ts,
          'text-variable-anchor': ['left', 'right', 'top', 'bottom', 'top-left', 'bottom-right'], 'text-radial-offset': 0.5,
          'text-justify': 'auto', 'text-max-width': 7, 'symbol-sort-key': sk, 'text-padding': Math.max(1, s.labelSize * 0.25),
        },
        paint: { 'text-color': tc, 'text-halo-color': 'rgba(255,255,255,0.92)', 'text-halo-width': halo(s), 'text-opacity': s.opacity },
      });
    }
    out.push({
      id: `${id}-label`, type: 'symbol', ...where,
      layout: {
        'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name'], ''], 'text-font': [s.labelFont || 'Open Sans Bold'],
        // Spacing and padding scale with text size, so tiny print labels repeat densely.
        'text-size': ts, 'symbol-spacing': routes ? Math.max(labelSpacing(s), s.labelSize * 40) : labelSpacing(s), 'text-max-angle': routes ? 50 : 35,
        'text-padding': s.labelDense ? 0 : Math.max(1, s.labelSize * 0.3), 'text-offset': [0, -0.9],
        ...(routes ? { 'symbol-sort-key': sk, 'text-letter-spacing': 0.03 } : {}),
      },
      paint: { 'text-color': tc, 'text-halo-color': 'rgba(255,255,255,0.92)', 'text-halo-width': halo(s), 'text-opacity': s.opacity },
    });
  }
  return out;
}

function pointLayers(L, srcProps) {
  const s = L.style;
  const id = `u-${L.id}`;
  const geom = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false];
  const base = { source: srcProps.source, ...(srcProps['source-layer'] ? { 'source-layer': srcProps['source-layer'] } : {}),
    filter: srcProps.filter ? ['all', srcProps.filter, geom] : geom };
  // Optional thinning for whole-country maps: cities, towns over minPop, and named keepers.
  if (s.minPop) base.filter = ['all', base.filter, ['any', ['==', ['get', 'place'], 'city'],
    ['>=', ['coalesce', ['get', 'population'], 0], s.minPop], ['in', ['get', 'name'], ['literal', s.keepTowns || []]]]];
  const out = [];
  if (s.icon === 'circle' || !s.icon) {
    out.push({
      id: `${id}-pt`, type: 'circle', ...base,
      paint: {
        'circle-radius': s.size, 'circle-color': s.color, 'circle-opacity': s.opacity,
        'circle-stroke-color': s.casingColor, 'circle-stroke-width': s.casing ? 1.5 : 0, 'circle-stroke-opacity': s.opacity,
      },
    });
  } else {
    out.push({
      id: `${id}-pt`, type: 'symbol', ...base,
      layout: {
        'icon-image': `tm|${s.icon}|${s.color}|${s.casing ? s.casingColor : 'none'}`, 'icon-size': s.size / 8,
        'icon-allow-overlap': true, 'icon-ignore-placement': true,
      },
      paint: { 'icon-opacity': s.opacity },
    });
  }
  if (s.labels) {
    out.push({
      id: `${id}-label`, type: 'symbol', ...base,
      layout: {
        'text-field': ['coalesce', ['get', s.labelField || 'name'], ['get', 'name'], ''], 'text-font': [s.labelFont || 'Open Sans Bold'],
        'text-size': ['match', ['get', 'place'], 'city', s.labelSize * 1.3, s.labelSize], 'text-anchor': 'top', 'text-offset': [0, Math.max(0.8, s.size / 8)], 'text-optional': true,
        'text-max-width': 9, 'symbol-sort-key': ['-', 0, ['coalesce', ['get', 'population'], 0]],   // biggest towns win
      },
      paint: { 'text-color': s.labelColor, 'text-halo-color': 'rgba(255,255,255,0.92)', 'text-halo-width': halo(s), 'text-opacity': s.opacity },
    });
  }
  return out;
}

// ---- Roads (LINZ topographic vector tiles) -------------------------------------------
const GRAVEL = ['in', ['coalesce', ['get', 'surface'], ''], ['literal', ['metalled', 'unmetalled']]];
// Same classes from OpenStreetMap tags (used when a Roads layer's data is set to OSM).
const OSM_UNPAVED = ['in', ['coalesce', ['get', 'surface'], ''], ['literal', ['unpaved', 'gravel', 'fine_gravel', 'compacted', 'dirt', 'ground', 'earth', 'pebblestone']]];
const hw = list => ['in', ['coalesce', ['get', 'highway'], ''], ['literal', list]];
export const OSM_ROAD_FILTERS = {
  rail: ['==', ['get', 'railway'], 'rail'],
  // The only service roads in our tiles go to ski fields (tools/ski-roads.py).
  gravel: ['all', hw(['secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service']), OSM_UNPAVED],
  local: ['all', hw(['unclassified', 'residential', 'living_street', 'service']), ['!', OSM_UNPAVED]],
  main: ['all', hw(['secondary', 'secondary_link', 'tertiary', 'tertiary_link']), ['!', OSM_UNPAVED]],
  highway: hw(['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link']),
};
export const OSM_ROADS_QUERY = '(way["highway"~"^(motorway|trunk|primary|secondary|tertiary)(_link)?$"]({{bbox}});way["highway"~"^(unclassified|residential|living_street)$"]({{bbox}});way["railway"="rail"]({{bbox}}););out tags geom;';

export const ROAD_CLASSES = [
  { k: 'rail', label: 'Railway', filter: ['==', ['get', 'class'], 'rail'], w: 0.7 },
  { k: 'gravel', label: 'Gravel roads', filter: ['all', ['==', ['get', 'class'], 'secondary'], GRAVEL], w: 1 },
  { k: 'local', label: 'Local roads', filter: ['all', ['==', ['get', 'class'], 'secondary'], ['!', GRAVEL]], w: 1 },
  { k: 'main', label: 'Main roads', filter: ['==', ['get', 'class'], 'primary'], w: 1.25 },
  { k: 'highway', label: 'State highways', filter: ['==', ['get', 'class'], 'motorway'], w: 1.5 },
];

export function roadLook(s, c) {
  if (c.k === 'rail') return { color: '#3a3a3a', dash: [2.5, 2], width: Math.max(1, s.width * c.w), casing: false };
  return {
    color: c.k === 'highway' ? s.hwyColor : c.k === 'gravel' ? s.gravelColor : s.color,
    dash: c.k === 'gravel' && s.gravelDash ? [3, 1.5] : null,
    width: s.width * c.w, casing: s.casing,
  };
}

// Town streets are drawn finer than the roads between places, or a town becomes one white patch.
const STREET = hw(['residential', 'living_street']);
const roadWidth = (s, c, outline = 0) => {
  const w = roadLook(s, c).width;
  return s.streets && (c.k === 'local' || c.k === 'gravel')
    ? ['case', STREET, w * s.streets + outline * Math.min(1, s.streets * 1.2), w + outline] : w + outline;
};

// How wide the road under a trail is drawn, outline included (0 where it isn't a drawn road).
function roadWidthOf(s) {
  const out = ['case'];
  for (const c of ROAD_CLASSES) if (c.k !== 'rail' && s.classes?.[c.k]) out.push(OSM_ROAD_FILTERS[c.k], roadWidth(s, c, s.casing ? s.casingWidth * 2 : 0));
  return out.length > 1 ? [...out, 0] : 0;
}

function roadLayers(L) {
  const s = L.style;
  const id = `u-${L.id}`;
  const osm = L.source === 'osm';
  const pre = osm && L.mode === 'tiles';          // pre-built OSM roads, all of NZ at every zoom
  const base = pre ? { source: 'nzr', 'source-layer': 'roads' } : osm ? { source: `u-${L.id}` } : { source: 'linz', 'source-layer': 'transportation' };
  const on = ROAD_CLASSES.filter(c => s.classes?.[c.k]).map(c => osm ? { ...c, filter: OSM_ROAD_FILTERS[c.k] } : c);
  const lines = [], labels = [];
  // All casings first, then fills, so junctions merge cleanly.
  for (const c of on) {
    const look = roadLook(s, c);
    if (look.casing) lines.push({ id: `${id}-${c.k}-casing`, type: 'line', ...base, filter: c.filter,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': s.casingColor, 'line-width': roadWidth(s, c, s.casingWidth * 2), 'line-opacity': s.opacity } });
  }
  for (const c of on) {
    const look = roadLook(s, c);
    const paint = { 'line-color': look.color, 'line-width': roadWidth(s, c), 'line-opacity': s.opacity };
    if (look.dash) paint['line-dasharray'] = look.dash;
    lines.push({ id: `${id}-${c.k}`, type: 'line', ...base, filter: c.filter, layout: { 'line-cap': look.dash ? 'butt' : 'round', 'line-join': 'round' }, paint });
  }
  if (s.labels && on.length) {
    labels.push({ id: `${id}-label`, type: 'symbol', ...base, filter: ['all', ['has', 'name'], ['any', ...on.map(c => c.filter)]],
      layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': [s.labelFont || 'Open Sans Regular'],
        'text-size': s.labelSize, 'symbol-spacing': labelSpacing(s), 'text-max-angle': 30, 'text-padding': s.labelDense ? 0 : Math.max(1, s.labelSize * 0.3) },
      paint: { 'text-color': s.labelColor, 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.4, 'text-opacity': s.opacity } });
  }
  return { lines, labels };
}

// ---- Place labels (LINZ gazetteer names in the topographic tiles) ----------------------
const has = (k, v) => ['all', ['has', k], ['!=', ['get', k], '0'], ...(v ? [['in', ['get', k], ['literal', v]]] : [])];
export const PLACE_CATS = [
  { k: 'city', label: 'Cities & large towns', filter: ['all', ['==', ['get', 'class'], 'city'], ['!', has('natural')]] },
  { k: 'town', label: 'Towns', filter: ['==', ['get', 'class'], 'town'] },
  { k: 'suburb', label: 'Suburbs & villages', filter: ['in', ['get', 'place'], ['literal', ['suburb', 'village', 'hamlet', 'locality']]] },
  { k: 'water', label: 'Lakes, bays & sounds', filter: ['any', ['==', ['get', 'place'], 'lake'], has('water')] },
  { k: 'peak', label: 'Peaks & landforms', filter: has('natural') },
  { k: 'island', label: 'Islands', filter: ['in', ['get', 'place'], ['literal', ['island', 'archipelago']]] },
];

function placeLabels(P) {
  return PLACE_CATS.filter(c => P.cats[c.k]?.on).map(c => {
    const st = P.cats[c.k];
    return {
      id: `place-${c.k}`, type: 'symbol', source: 'linz', 'source-layer': 'place', filter: c.filter,
      layout: {
        'text-field': st.caps ? ['upcase', ['get', 'name']] : ['get', 'name'], 'text-font': [st.font],
        'text-size': st.size, 'text-letter-spacing': st.caps ? 0.1 : 0.02, 'text-max-width': 8, 'text-padding': 3,
      },
      paint: { 'text-color': st.color, 'text-halo-color': P.halo, 'text-halo-width': P.haloWidth, 'text-halo-blur': 0.4 },
    };
  });
}

// Posterised / Watercolour only make sense on photos: a scanned topo map stays as printed.
export function seaActive(state) {
  return !!state.sea?.natural && effectiveLook(state).mode === 'photo' && !/topo\d/.test(state.imagery.base);
}

export function effectiveLook(state) {
  const look = state.look || { mode: 'photo' };
  if (look.mode !== 'illustrated' && /topo\d/.test(state.imagery.base)) return { ...look, mode: 'photo' };
  return look;
}

function brightness(b) {
  return b >= 0 ? { 'raster-brightness-min': b, 'raster-brightness-max': 1 } : { 'raster-brightness-min': 0, 'raster-brightness-max': 1 + b };
}

// opts.tileScale: render raster tiles at 2^k higher zoom (for high-DPI print rendering).
export function buildStyle(state, { key, topo = null, tileScale = 0 } = {}) {
  const ts = 256 / Math.pow(2, tileScale);
  const img = state.imagery;
  const blank = img.base === 'none';                  // no imagery at all, only the colour img.paper
  const sources = blank ? {} : { base: baseSource(img.base, key, ts, img) };
  const layers = [{ id: 'bg', type: 'background', paint: { 'background-color': blank ? img.paper : '#e8e4da' } }];

  // img.fill picks the photos that fill the gaps (LINZ's latest aerials unless set). img.fillPaint (raster paint
  // settings) tones them to match the chosen set, so the join doesn't show.
  if (img.fillGaps && img.base !== 'aerial' && img.base !== 'blend' && !img.base.startsWith('eox')) {
    sources.fill = img.fill ? baseSource(img.fill, key, ts, img) : { type: 'raster', tiles: [tileUrl('aerial', key)], tileSize: ts, maxzoom: 22 };
    layers.push({ id: 'fill', type: 'raster', source: 'fill', paint: { 'raster-opacity': img.opacity, 'raster-saturation': img.saturation, 'raster-contrast': img.contrast, ...brightness(img.brightness), 'raster-fade-duration': 0, ...img.fillPaint } });
  }
  if (!blank) layers.push({
    id: 'base', type: 'raster', source: 'base',
    paint: { 'raster-opacity': img.opacity, 'raster-saturation': img.saturation, 'raster-contrast': img.contrast, ...brightness(img.brightness), 'raster-fade-duration': 0, 'raster-resampling': 'linear' },
  });

  const t = state.terrain;
  const look = effectiveLook(state);
  const lookMode = look.mode;
  // Natural sea: repaint the depth-shaded / silty sea in photos as calm open ocean.
  if (seaActive(state)) {
    const colour = state.sea.colour || SEA_DEFAULT;
    for (const id of ['base', 'fill']) {
      if (sources[id]?.tiles) sources[id] = { ...sources[id], tiles: fxTiles(sources[id].tiles, `sea_${colour.slice(1)}`, state.sea.glow ?? 0.45) };
    }
    layers[0].paint['background-color'] = colour;
  }
  if (img.fade && sources.fill) sources.base = { ...sources.base, tiles: fadeTiles(sources.base.tiles, img.fade) };
  // Flat-colour looks need relief to read as terrain, so they always get hillshade.
  const shade = t.hillshade || lookMode === 'illustrated' || lookMode === 'poster';
  const shadeStrength = t.hillshade ? t.hillshadeStrength : 0.35;
  if (shade) {
    // The illustrated look wants smooth, even hills: see HILLS.
    sources.dem = lookMode === 'illustrated' ? { ...HILLS, tileSize: ts }
      : { type: 'raster-dem', tiles: [demUrl(key)], tileSize: ts, maxzoom: 18, encoding: 'mapbox' };
    layers.push({
      id: 'hillshade', type: 'hillshade', source: 'dem',
      paint: {
        'hillshade-exaggeration': shadeStrength, 'hillshade-shadow-color': '#1d1a14',
        'hillshade-highlight-color': 'rgba(255,255,255,0.25)', 'hillshade-accent-color': '#1d1a14',
        'hillshade-illumination-direction': 315,
      },
    });
  }

  const needVector = t.contours || t.labels || lookMode !== 'photo' || state.layers.some(l => l.source === 'linz' && l.visible);
  if (needVector) sources.linz = { type: 'vector', url: topoVectorUrl(key) };

  if (t.contours && topo) {
    for (const l of topo.layers.filter(l => l.id.startsWith('Contours'))) {
      const c = { ...l, source: 'linz', paint: { ...l.paint }, layout: { ...(l.layout || {}), visibility: 'visible' } };
      if (c.type === 'line') { c.paint['line-color'] = t.contourColor; c.paint['line-opacity'] = t.contourOpacity; }
      else { c.paint['text-color'] = t.contourColor; c.paint['text-opacity'] = Math.min(1, t.contourOpacity + 0.2); }
      layers.push(c);
    }
  }

  // User layers: first in the list draws on top, so iterate backwards. Lines under points.
  const visible = state.layers.filter(l => l.visible).slice().reverse();
  const pointLs = [];
  const osmRoads = visible.find(l => l.kind === 'roads' && l.source === 'osm');
  for (const L of visible) {
    let src;
    if (L.kind === 'roads') {
      if (L.source === 'osm' && L.mode === 'tiles') sources.nzr ||= { type: 'vector', url: ROADS_URL };
      else if (L.source === 'osm') sources[`u-${L.id}`] = { type: 'geojson', data: L.data || EMPTY };
      else if (!sources.linz) continue;
      const r = roadLayers(L);
      layers.push(...r.lines); pointLs.push(...r.labels);
      continue;
    }
    if (L.mode === 'tiles' && PRESETS[L.preset]?.tiles) {
      // Pre-built NZ-wide tiles: instant, no loading.
      const t = PRESETS[L.preset].tiles;
      sources.nzt ||= { type: 'vector', url: TILES_URL };
      src = { source: 'nzt', 'source-layer': t.layer, filter: t.filter };
    } else if (L.source === 'linz') {
      if (!sources.linz) continue;
      src = { source: 'linz', 'source-layer': 'transportation', filter: PRESETS[L.preset]?.filter };
    } else {
      sources[`u-${L.id}`] = { type: 'geojson', data: L.data || EMPTY };
      src = { source: `u-${L.id}` };
    }
    if (L.kind === 'point') pointLs.push(...pointLayers(L, src));
    else {
      const ls = lineLayers(L, src, osmRoads);
      if (ls.dots) sources[dotSource(`u-${L.id}`)] = { type: 'geojson', data: ls.dots };
      layers.push(...ls.filter(x => x.type !== 'symbol'));
      pointLs.push(...ls.filter(x => x.type === 'symbol'));
      // Uploaded files can mix tracks and waypoints: show the waypoints too.
      if (L.source === 'file') pointLs.unshift(...pointLayers({ ...L, id: `${L.id}-wp`, style: { ...L.style, size: 4, icon: 'circle' } }, src));
    }
  }

  if (t.labels && state.places) layers.push(...placeLabels(state.places));
  // Hand-placed names (islands, lakes, peaks the basemap drops at country scale), each styled
  // like its place category (cat: island | water | peak).
  const extra = t.labels && state.places?.extra;
  if (extra?.length) {
    const P = state.places;
    sources['extra-labels'] = { type: 'geojson', data: { type: 'FeatureCollection', features: extra.map(e =>
      ({ type: 'Feature', geometry: { type: 'Point', coordinates: e.at }, properties: { name: e.name, cat: e.cat || 'island' } })) } };
    for (const cat of new Set(extra.map(e => e.cat || 'island'))) {
      const st = P.cats[cat] || P.cats.island;
      layers.push({ id: `place-extra-${cat}`, type: 'symbol', source: 'extra-labels', filter: ['==', ['get', 'cat'], cat],
        layout: { 'text-field': ['get', 'name'], 'text-font': [st.font], 'text-size': st.size, 'text-max-width': 6, 'text-allow-overlap': true },
        paint: { 'text-color': st.color, 'text-halo-color': P.halo, 'text-halo-width': P.haloWidth, 'text-halo-blur': 0.4 } });
    }
  }
  layers.push(...pointLs);

  const style = applyLook({ version: 8, glyphs: GLYPHS, sources, layers }, look);
  if (!isWinter(state) || !['photo', 'illustrated'].includes(lookMode) || /topo\d/.test(img.base)) return style;
  const linzPhoto = img.base !== 's2' && !img.base.startsWith('eox');
  return applyWinter(style, { illustrated: lookMode === 'illustrated', aerial: linzPhoto ? [...new Set([img.base, 'aerial'])].map(b => tileUrl(b, key)) : null, tileSize: ts });
}

// ---- Icons -------------------------------------------------------------------------
// Point icons are drawn on demand (any colour, crisp at any pixel ratio).
export function attachIcons(map) {
  roundDots(map);
  map.on('styleimagemissing', e => {
    const id = e.id;
    if (!id.startsWith('tm|') || map.hasImage(id)) return;
    const [, shape, fill, stroke] = id.split('|');
    const pr = Math.max(1, Math.ceil(map.getPixelRatio ? map.getPixelRatio() : window.devicePixelRatio || 1));
    const S = 32 * pr;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    g.lineJoin = 'round';
    g.beginPath();
    if (shape === 'peak') {
      g.moveTo(S * 0.5, S * 0.12); g.lineTo(S * 0.9, S * 0.84); g.lineTo(S * 0.1, S * 0.84); g.closePath();
    } else if (shape === 'hut') {
      g.moveTo(S * 0.5, S * 0.1); g.lineTo(S * 0.9, S * 0.46); g.lineTo(S * 0.78, S * 0.46); g.lineTo(S * 0.78, S * 0.88);
      g.lineTo(S * 0.22, S * 0.88); g.lineTo(S * 0.22, S * 0.46); g.lineTo(S * 0.1, S * 0.46); g.closePath();
    } else {
      g.arc(S / 2, S / 2, S * 0.38, 0, Math.PI * 2);
    }
    if (stroke !== 'none') { g.strokeStyle = stroke; g.lineWidth = S * 0.12; g.stroke(); }
    g.fillStyle = fill; g.fill();
    map.addImage(id, g.getImageData(0, 0, S, S), { pixelRatio: pr });
  });
}
