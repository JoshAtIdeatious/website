// Reads the trails in an area straight from the trail tiles, without needing a map on screen.
import { trailTile } from './data.js';

const cache = new Map();

const WANT = ['_id', '_walk', '_bike', '_4wd', '_4wd_road', '_4wd_public', '_road', '_rtypes', 'highway', 'surface', 'name', 'mtb:scale'];
// → GeoJSON-style [{ properties, geometry }], cut at tile edges, with only the properties in WANT.
export async function trailsIn([w, s, e, n], z) {
  const N = 2 ** z, X = lng => Math.floor((lng + 180) / 360 * N);
  const Y = lat => { const v = Math.sin(lat * Math.PI / 180); return Math.floor((0.5 - Math.log((1 + v) / (1 - v)) / (4 * Math.PI)) * N); };
  const jobs = [];
  for (let x = X(w); x <= X(e); x++) for (let y = Y(n); y <= Y(s); y++) jobs.push(load(z, (x % N + N) % N, y));
  return (await Promise.all(jobs)).flat();
}

// The 4WD tracks in an area that are drawn as dots, for a print to place the dots one by one. See trailDots in trail-lines.js.
export const dottedTracks = async box => (await trailsIn(box, 12)).filter(({ properties: p }) => p._4wd && p._4wd_public !== true);

function load(z, x, y) {
  const k = `${z}/${x}/${y}`;
  if (!cache.has(k)) {
    if (cache.size > 600) cache.clear();
    const p = trailTile(z, x, y).then(data => (data ? read(data, z, x, y) : []));
    p.catch(() => cache.delete(k));
    cache.set(k, p);
  }
  return cache.get(k);
}

// A small reader for Mapbox Vector Tiles: just the lines in `trails`.
function* fields(b, i = 0, end = b.length) {
  const varint = () => { let v = 0, m = 1, c; do { c = b[i++]; v += (c & 127) * m; m *= 128; } while (c & 128); return v; };
  while (i < end) {
    const tag = varint(), type = tag & 7, id = tag >> 3;
    if (type === 0) yield [id, varint()];
    else if (type === 2) { const n = varint(); yield [id, b.subarray(i, i += n)]; }
    else i += type === 1 ? 8 : 4;                    // numbers we have no use for
  }
}
function numbers(b) {
  const out = [];
  for (let i = 0; i < b.length;) { let v = 0, m = 1, c; do { c = b[i++]; v += (c & 127) * m; m *= 128; } while (c & 128); out.push(v); }
  return out;
}
const text = b => new TextDecoder().decode(b);

function read(tile, z, x, y) {
  const out = [];
  for (const [id, layer] of fields(tile)) {
    if (id !== 3) continue;
    let name = '', extent = 4096; const keys = [], values = [], features = [];
    for (const [f, v] of fields(layer)) {
      if (f === 1) name = text(v);
      else if (f === 2) features.push(v);
      else if (f === 3) keys.push(text(v));
      else if (f === 4) values.push([...fields(v)].map(([t, s]) => (t === 1 ? text(s) : t === 7 ? s === 1 : null))[0] ?? null);
      else if (f === 5) extent = v;
    }
    if (name !== 'trails') continue;
    const N = 2 ** z;
    const at = (px, py) => [(x + px / extent) / N * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + py / extent) / N))) * 180 / Math.PI];
    for (const f of features) {
      let tags = [], geom = null;
      for (const [k, v] of fields(f)) { if (k === 2) tags = numbers(v); else if (k === 4) geom = v; }
      if (!geom) continue;
      const properties = {};
      for (let i = 0; i < tags.length; i += 2) if (WANT.includes(keys[tags[i]])) properties[keys[tags[i]]] = values[tags[i + 1]];
      const g = numbers(geom), lines = []; let px = 0, py = 0;
      const step = v => (v >>> 1) ^ -(v & 1);
      for (let i = 0; i < g.length;) {
        const cmd = g[i] & 7, n = g[i++] >> 3;
        if (cmd === 7) continue;
        for (let j = 0; j < n; j++) {
          px += step(g[i++]); py += step(g[i++]);
          if (cmd === 1) lines.push([]);
          lines[lines.length - 1].push(at(px, py));
        }
      }
      const coordinates = lines.filter(l => l.length > 1);
      if (coordinates.length) out.push({ properties, geometry: { type: 'MultiLineString', coordinates } });
    }
  }
  return out;
}
