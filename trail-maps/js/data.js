// Pre-built NZ trail tiles (see .github/workflows/trail-data.yml).
// ?data=http://localhost:PORT tries a locally built copy (local addresses only).
const local = new URLSearchParams(location.search).get('data');
export const DATA_BASE = local && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(local) ? local
  : 'https://raw.githubusercontent.com/JoshAtIdeatious/website/trail-data';
export const TILES_URL = `pmtiles://${DATA_BASE}/nz-trails.pmtiles`;
export const ROADS_URL = `pmtiles://${DATA_BASE}/nz-roads.pmtiles`;

let registered = false;
// Must run before the map is created: saved layers may use pmtiles:// straight away.
export function register() {
  if (registered || !window.pmtiles) return;
  maplibregl.addProtocol('pmtiles', new pmtiles.Protocol().tile);
  registered = true;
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
