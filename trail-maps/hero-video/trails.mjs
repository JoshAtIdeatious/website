// Reads named trails for an area out of the pre-built NZ trail data (PMTiles).
// Used to pick label positions and to check that every label and tag is true.
import { open } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { gunzipSync } from 'node:zlib';

const here = new URL('./', import.meta.url);
const ctx = vm.createContext({ console, TextDecoder, TextEncoder, URL, Response, DecompressionStream, setTimeout, AbortController, Headers });
vm.runInContext(readFileSync(new URL('.cache/lib/pmtiles.js', here), 'utf8'), ctx);
const { PMTiles } = vm.runInContext('pmtiles', ctx);

class FileSource {
  constructor(path) { this.path = path; }
  getKey() { return 'nz'; }
  async getBytes(offset, length) {
    this.fh ??= await open(this.path);
    const data = new ArrayBuffer(length);
    await this.fh.read(new Uint8Array(data), 0, length, offset);
    return { data };
  }
}

// Just enough of the Mapbox Vector Tile format to read lines and points.
function pbf(buf) {
  let p = 0;
  const varint = () => { let r = 0, m = 1, b; do { b = buf[p++]; r += (b & 127) * m; m *= 128; } while (b > 127); return r; };
  return { more: () => p < buf.length, varint, field() { const t = varint(); return [t >> 3, t & 7]; },
    bytes() { const n = varint(); return buf.subarray(p, p += n); },
    double() { const d = new DataView(buf.buffer, buf.byteOffset + p, 8).getFloat64(0, true); p += 8; return d; },
    float() { const d = new DataView(buf.buffer, buf.byteOffset + p, 4).getFloat32(0, true); p += 4; return d; },
    skip(w) { if (w === 0) varint(); else if (w === 1) p += 8; else if (w === 2) p += varint(); else p += 4; } };
}
const txt = b => new TextDecoder().decode(b);
const packed = b => { const r = pbf(b), out = []; while (r.more()) out.push(r.varint()); return out; };
function decode(buf, wanted) {
  const out = [], r = pbf(buf);
  while (r.more()) {
    const [f, w] = r.field();
    if (f !== 3) { r.skip(w); continue; }
    const l = pbf(r.bytes()), layer = { keys: [], vals: [], feats: [], extent: 4096 };
    while (l.more()) {
      const [g, x] = l.field();
      if (g === 1) layer.name = txt(l.bytes());
      else if (g === 2) layer.feats.push(l.bytes());
      else if (g === 3) layer.keys.push(txt(l.bytes()));
      else if (g === 4) {
        const v = pbf(l.bytes()); let val;
        while (v.more()) { const [k, q] = v.field(); val = k === 1 ? txt(v.bytes()) : k === 2 ? v.float() : k === 3 ? v.double() : k === 7 ? !!v.varint() : k === 6 ? (z => z % 2 ? -(z + 1) / 2 : z / 2)(v.varint()) : (q === 0 ? v.varint() : v.skip(q)); }
        layer.vals.push(val);
      } else if (g === 5) layer.extent = l.varint();
      else l.skip(x);
    }
    if (wanted.includes(layer.name)) for (const fb of layer.feats) {
      const q = pbf(fb), feat = { layer: layer.name, props: {}, lines: [] }; let geom = [];
      while (q.more()) {
        const [k, x] = q.field();
        if (k === 2) { const t = packed(q.bytes()); for (let i = 0; i < t.length; i += 2) feat.props[layer.keys[t[i]]] = layer.vals[t[i + 1]]; }
        else if (k === 4) geom = packed(q.bytes());
        else q.skip(x);
      }
      let x = 0, y = 0, cur;
      const zz = n => (n % 2 ? -(n + 1) / 2 : n / 2);
      for (let i = 0; i < geom.length;) {
        const cmd = geom[i] & 7, n = geom[i++] >> 3;
        if (cmd === 7) continue;
        for (let j = 0; j < n; j++) { x += zz(geom[i++]); y += zz(geom[i++]); if (cmd === 1) feat.lines.push(cur = []); cur.push([x / layer.extent, y / layer.extent]); }
      }
      out.push(feat);
    }
  }
  return out;
}

export async function readArea([w, s, e, n], layers = ['trails', 'routes', 'pois', 'doc_tracks', 'doc_huts'], z = 11, tiles = 'nz-trails') {
  const file = new FileSource(new URL(`.cache/${tiles}.pmtiles`, here)), pm = new PMTiles(file);
  const X = lon => (lon + 180) / 360 * 2 ** z;
  const Y = lat => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
  const out = [];
  for (let x = Math.floor(X(w)); x <= X(e); x++) for (let y = Math.floor(Y(n)); y <= Y(s); y++) {
    const t = await pm.getZxy(z, x, y);
    if (!t) continue;
    let b = Buffer.from(t.data); if (b[0] === 0x1f) b = gunzipSync(b);
    for (const f of decode(b, layers)) {
      f.lines = f.lines.map(l => l.map(([u, v]) => [(x + u) / 2 ** z * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + v) / 2 ** z))) * 180 / Math.PI]));
      f.tile = [x, y];
      out.push(f);
    }
  }
  await file.fh?.close();
  return out;
}
export const metres = (a, b) => Math.hypot((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), b[1] - a[1]) * 111200;

if (process.argv[1]?.endsWith('trails.mjs')) {     // node trails.mjs w,s,e,n : list named trails, longest first
  const feats = await readArea(process.argv[2].split(',').map(Number));
  const by = new Map();
  for (const f of feats) {
    const name = f.props.name; if (!name) continue;
    const k = `${f.layer}|${name}`, g = by.get(k) || { km: 0, bike: 0, pts: [], props: f.props };
    for (const l of f.lines) for (let i = 0; i < l.length; i++) { if (i) { const d = metres(l[i - 1], l[i]) / 1000; g.km += d; if (f.props._bike) g.bike += d; } g.pts.push(l[i]); }
    by.set(k, g);
  }
  for (const [k, g] of [...by].sort((a, b) => b[1].km - a[1].km)) if (g.km > 3 || /hut/.test(k)) {
    const m = g.pts[g.pts.length >> 1];
    console.log(k.padEnd(60), g.km.toFixed(1).padStart(6), 'km bike', (g.km ? Math.round(100 * g.bike / g.km) : 0) + '%', m.map(v => v.toFixed(4)).join(','), g.props._routes || '');
  }
}
