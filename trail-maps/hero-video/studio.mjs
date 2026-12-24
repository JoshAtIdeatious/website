// Serves the renderer, caches map tiles on disk and collects finished frames.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, open, stat, rename } from 'node:fs/promises';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
const ULID = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

// Same short-lived LINZ Basemaps key the map tool makes (see ../js/linz.js). Set LINZ_KEY to use your own.
function linzKey() {
  if (process.env.LINZ_KEY) return process.env.LINZ_KEY;
  let t = Date.now(), s = '';
  for (let i = 0; i < 10; i++) { s = ULID[t % 32] + s; t = Math.floor(t / 32); }
  for (const b of crypto.getRandomValues(new Uint8Array(16))) s += ULID[b % 32];
  return ('c' + s).toLowerCase();
}

export async function startStudio({ onFrame, onMessage } = {}) {
  const key = linzKey();
  const pending = new Map();
  async function tile(layer, z, x, y) {
    const file = join(HERE, '.cache/tiles', layer, z, x, y);
    try { return await readFile(file); } catch { /* not cached yet */ }
    if (pending.has(file)) return pending.get(file);
    const job = (async () => {
      const url = layer === 'eox-s2-2016' ? `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg` : `https://basemaps.linz.govt.nz/v1/tiles/${layer}/WebMercatorQuad/${z}/${x}/${y}.${layer === 'elevation' ? 'png?pipeline=terrain-rgb&' : 'webp?'}api=${key}`;
      for (let n = 0; ; n++) {
        try {
          const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
          if (r.status === 404 || r.status === 204) return null;
          if (!r.ok) throw new Error(`${layer} tile ${r.status}`);
          const b = Buffer.from(await r.arrayBuffer());
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file + '.part', b); await rename(file + '.part', file);
          return b;
        } catch (e) { if (n >= 5) throw e; await new Promise(r => setTimeout(r, 500 * 2 ** n)); }
      }
    })();
    pending.set(file, job);
    try { return await job; } finally { pending.delete(file); }
  }

  const server = createServer(async (q, s) => {
    try {
      const path = decodeURIComponent(new URL(q.url, 'http://x').pathname);
      if (q.method === 'POST') {
        const parts = []; for await (const c of q) parts.push(c);
        const body = Buffer.concat(parts);
        if (path.startsWith('/frame/')) await onFrame?.(+path.slice(7), body);
        else onMessage?.(JSON.parse(body));
        return s.end('ok');
      }
      const t = path.match(/^\/tiles\/([\w.-]+)\/(\d+)\/(\d+)\/(\d+)$/);
      if (t) {
        const b = await tile(...t.slice(1));
        if (!b) { s.statusCode = 404; return s.end(); }
        s.setHeader('Cache-Control', 'max-age=86400');
        return s.end(b);
      }
      const file = join(HERE, path);
      if (!file.startsWith(HERE)) { s.statusCode = 403; return s.end(); }
      const range = q.headers.range?.match(/bytes=(\d+)-(\d+)/);
      if (range) {
        const [a, b] = [+range[1], +range[2]], fh = await open(file), buf = Buffer.alloc(b - a + 1);
        const { bytesRead } = await fh.read(buf, 0, buf.length, a); await fh.close();
        s.writeHead(206, { 'Content-Range': `bytes ${a}-${a + bytesRead - 1}/${(await stat(file)).size}` });
        return s.end(buf.subarray(0, bytesRead));
      }
      s.setHeader('Content-Type', TYPES[extname(file)] || 'application/octet-stream');
      s.end(await readFile(file));
    } catch (e) { s.statusCode = e.code === 'ENOENT' ? 404 : 502; s.end(String(e.message)); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
