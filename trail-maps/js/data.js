import { retryingPmtilesSource } from './net.js';

// Pre-built NZ trail tiles (see .github/workflows/trail-data.yml).
// A site can serve its own copy: set TM_CONFIG.dataBase (builder/config.js).
// ?data=http://localhost:PORT tries a locally built copy (local addresses only).
const local = new URLSearchParams(globalThis.location?.search).get('data');
export const DATA_BASE = local && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(local) ? local
  : globalThis.TM_CONFIG?.dataBase || 'https://raw.githubusercontent.com/JoshAtIdeatious/website/trail-data';
export const TILES_URL = `pmtiles://${DATA_BASE}/nz-trails.pmtiles`;
export const ROADS_URL = `pmtiles://${DATA_BASE}/nz-roads.pmtiles`;

const archives = {};
let registered = false;
// Must run before the map is created: saved layers may use pmtiles:// straight away.
export function register() {
  if (registered || !window.pmtiles) return;
  const protocol = new pmtiles.Protocol();
  for (const u of [TILES_URL, ROADS_URL]) protocol.add(archives[u] = new pmtiles.PMTiles(retryingPmtilesSource(u.slice('pmtiles://'.length))));
  maplibregl.addProtocol('pmtiles', protocol.tile);
  registered = true;
}

// One trail tile's raw vector data, or null where there are no trails. Call register first.
export async function trailTile(z, x, y) {
  const r = await archives[TILES_URL].getZxy(z, x, y);
  return r ? new Uint8Array(r.data) : null;
}

// Resolves to the build info, or null if the data hasn't been built yet.
export async function checkData() {
  try {
    const r = await fetch(`${DATA_BASE}/meta.json`, { cache: 'no-cache' });
    if (!r.ok) return null;
    const meta = await r.json();
    register();
    return meta;
  } catch { return null; }
}
