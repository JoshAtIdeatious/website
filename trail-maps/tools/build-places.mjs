// Builds shop/public/map/places.json: the place and trail names the map builder's search box uses.
// It comes from our own pre-built trail data, so search works as you type without sending
// anything to a geocoder (OpenStreetMap's public one doesn't allow search-as-you-type).
//
//   npm i --no-save pmtiles@3 @mapbox/vector-tile@1 pbf@3
//   node trail-maps/tools/build-places.mjs path/to/nz-trails.pmtiles
//
// Output rows: [name, kind, lon, lat, km], biggest first within each kind.
// kind: t town, p locality, m peak, h hut, r named route, w trail. km: rough extent.
import { openSync, readSync, writeFileSync } from 'node:fs';
import { PMTiles } from 'pmtiles';
import vt from '@mapbox/vector-tile';
import Pbf from 'pbf';

const file = process.argv[2];
if (!file) { console.error('usage: build-places.mjs <nz-trails.pmtiles>'); process.exit(1); }
const fd = openSync(file);
const tiles = new PMTiles({
  getKey: () => file,
  getBytes: async (offset, length) => {
    const b = Buffer.alloc(length);
    readSync(fd, b, 0, length, offset);
    return { data: b.buffer.slice(b.byteOffset, b.byteOffset + length) };
  },
});

const Z = 10, N = 2 ** Z;
const tx = lon => Math.floor((lon + 180) / 360 * N);
const ty = lat => Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * N);
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.3 * Math.cos((a[1] + b[1]) / 2 * Math.PI / 180), (a[1] - b[1]) * 111.3);

const points = new Map();     // "kind|name" → [{ at, pop }]
const lines = new Map();      // "kind|name" → [[w, s, e, n]]
const addPoint = (kind, name, at, pop = 0) => {
  const k = `${kind}|${name}`, list = points.get(k) || [];
  if (list.some(p => km(p.at, at) < 3)) return;          // the same place from two sources or tiles
  list.push({ at, pop }); points.set(k, list);
};
const addLine = (kind, name, bb) => { const k = `${kind}|${name}`; if (!lines.has(k)) lines.set(k, []); lines.get(k).push(bb); };

const ranges = [[tx(166), tx(179.99)], [0, tx(-175)]];     // the second one is the Chathams
for (const [x0, x1] of ranges) for (let x = x0; x <= x1; x++) for (let y = ty(-33.9); y <= ty(-47.6); y++) {
  const t = await tiles.getZxy(Z, x, y);
  if (!t) continue;
  const layers = new vt.VectorTile(new Pbf(new Uint8Array(t.data))).layers;
  const each = (id, fn) => { const L = layers[id]; if (L) for (let i = 0; i < L.length; i++) { const f = L.feature(i); if (f.properties.name) fn(f.properties, f.toGeoJSON(x, y, Z).geometry); } };
  each('towns', (p, g) => addPoint('t', p.name, g.coordinates, p.population || 0));
  each('pois', (p, g) => { const k = { place: 'p', peak: 'm', hut: 'h' }[p.poi]; if (k) addPoint(k, p.name, g.coordinates); });
  each('doc_huts', (p, g) => addPoint('h', p.name, g.coordinates));
  const bbox = g => {
    const bb = [180, 90, -180, -90];
    for (const c of g.type === 'LineString' ? g.coordinates : g.coordinates.flat()) { bb[0] = Math.min(bb[0], c[0]); bb[1] = Math.min(bb[1], c[1]); bb[2] = Math.max(bb[2], c[0]); bb[3] = Math.max(bb[3], c[1]); }
    return bb;
  };
  each('routes', (p, g) => addLine('r', p.name, bbox(g)));
  each('trails', (p, g) => { if (!p._road) addLine('w', p.name, bbox(g)); });
}

const out = [];
for (const [k, list] of points) for (const p of list) out.push([k.slice(2), k[0], ...p.at, k[0] === 't' ? 12 : 8, p.pop]);
for (const [k, boxes] of lines) {
  // Pieces of one trail sit close together; the same name far away is another trail.
  const gap = k[0] === 'r' ? 1e9 : 6, groups = [];
  for (const b of boxes) {
    let into = null;
    for (let i = groups.length - 1; i >= 0; i--) {
      const g = groups[i];
      const dx = Math.max(0, b[0] - g[2], g[0] - b[2]) * 80, dy = Math.max(0, b[1] - g[3], g[1] - b[3]) * 111;
      if (Math.hypot(dx, dy) > gap) continue;
      if (!into) { into = g; g[0] = Math.min(g[0], b[0]); g[1] = Math.min(g[1], b[1]); g[2] = Math.max(g[2], b[2]); g[3] = Math.max(g[3], b[3]); }
      else { into[0] = Math.min(into[0], g[0]); into[1] = Math.min(into[1], g[1]); into[2] = Math.max(into[2], g[2]); into[3] = Math.max(into[3], g[3]); groups.splice(i, 1); }
    }
    if (!into) groups.push([...b]);
  }
  for (const g of groups) {
    const size = km([g[0], g[1]], [g[2], g[3]]);
    if (k[0] === 'w' && (size < 0.4 || lines.has(`r|${k.slice(2)}`))) continue;
    out.push([k.slice(2), k[0], (g[0] + g[2]) / 2, (g[1] + g[3]) / 2, size, size]);
  }
}
const order = 'trpmhw';
out.sort((a, b) => order.indexOf(a[1]) - order.indexOf(b[1]) || b[5] - a[5] || a[0].localeCompare(b[0]));
const rows = out.map(r => [r[0], r[1], +r[2].toFixed(4), +r[3].toFixed(4), +r[4].toFixed(1)]);
writeFileSync(new URL('../../shop/public/map/places.json', import.meta.url), JSON.stringify({
  licence: '© OpenStreetMap contributors, ODbL 1.0 (openstreetmap.org/copyright). Huts also from the Department of Conservation, CC BY 4.0.',
  places: rows,
}).replaceAll('],[', '],\n['));
console.log(rows.length, 'names');
