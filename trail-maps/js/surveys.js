// Picks one aerial survey for a map, so a print is as near as it can be to one light and season.
//
// LINZ's combined "aerial" layer is a patchwork: from tile zoom 14 in, town photos are laid
// over the regional ones with hard, visible edges. Single regional surveys mostly aren't.
import { loadCatalog, tileUrl, getKey, coverage, intersects } from './linz.js';

const MAX_RES = 0.4;                               // metres per pixel: coarser surveys go soft on a wall
const RAD = Math.PI / 180;
const tiles = new Map();

// Alpha of one tile as a 16×16 grid, 0 where the survey has no photo.
function tileAlpha(id, z, x, y) {
  const url = tileUrl(id, getKey()).replace('{z}', z).replace('{x}', x).replace('{y}', y);
  if (!tiles.has(url)) {
    tiles.set(url, (async () => {
      const r = await fetch(url);
      if (r.status === 204 || r.status === 404) return null;
      if (!r.ok) throw new Error(`tile ${r.status}`);
      const bmp = await createImageBitmap(await r.blob()), c = new OffscreenCanvas(16, 16), g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(bmp, 0, 0, 16, 16);
      return g.getImageData(0, 0, 16, 16).data;
    })());
    tiles.get(url).catch(() => tiles.delete(url));
  }
  return tiles.get(url);
}

// Share of the box (w, s, e, n) the survey really has photos for. Its listed bounds are only a rectangle.
async function photoCover(id, [w, s, e, n]) {
  const z = Math.max(5, Math.min(15, Math.floor(Math.log2(360 / (e - w)) + 0.6))), N = 2 ** z;
  const tx = lon => (lon + 180) / 360 * N, ty = lat => (1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2 * N;
  const x0 = tx(w), x1 = tx(e), y0 = ty(n), y1 = ty(s), G = 20;
  let hit = 0;
  const jobs = [];
  for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) {
    const x = x0 + (x1 - x0) * (i + 0.5) / G, y = y0 + (y1 - y0) * (j + 0.5) / G;
    jobs.push(tileAlpha(id, z, Math.floor(x), Math.floor(y)).then(a => {
      if (a && a[(Math.floor((y % 1) * 16) * 16 + Math.floor((x % 1) * 16)) * 4 + 3] > 200) hit++;
    }));
  }
  await Promise.all(jobs);
  return hit / (G * G);
}

// Surveys worth offering for a box, newest first, and which to start with: { list: [{ id, years, cover }], pick }.
// One that stops part way is still offered, because blend.js carries it on. Sea has no photos, so "good" is judged
// against the best survey there. With no survey worth using, pick is ''.
export async function surveysFor(box) {
  const near = (await loadCatalog()).filter(c => c.category === 'Rural Aerial Photos' && !c.draft && c.res && c.res <= MAX_RES && c.year
    && intersects(box, c.bbox) && coverage(box, c.bbox) > 0.25);
  const all = await Promise.all(near.map(async c => ({
    id: c.id, year: c.yearEnd || c.year, res: c.res, cover: await photoCover(c.id, box),
    years: c.yearEnd && c.yearEnd !== c.year ? `${c.year}–${String(c.yearEnd).slice(2)}` : `${c.year}`,
  })));
  const best = Math.max(0, ...all.map(c => c.cover));
  if (best < 0.3) return { list: [], pick: '' };
  const list = all.filter(c => c.cover >= best * 0.75).sort((a, b) => b.year - a.year || a.res - b.res);
  return { list, pick: list.find(c => c.cover >= best - 0.04).id };
}
