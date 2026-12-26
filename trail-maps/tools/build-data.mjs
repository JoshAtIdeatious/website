// Builds the NZ-wide trail datasets that Trail Map Studio loads instantly.
// Usage: node build-data.mjs <filtered.osm.pbf> <outDir> [ski-roads.geojsonl]
// Needs osmium-tool on PATH. Uses the app's own classification code so the
// pre-built data matches what live Overpass loading produces.
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createWriteStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { classify, osmGrade, fourwd, fetchDOC } from '../js/sources.js';
import { alignLines } from '../js/trail-lines.js';

const [pbf, outDir, skiRoads] = process.argv.slice(2);
if (!pbf || !outDir) { console.error('usage: build-data.mjs <pbf> <outDir> [ski-roads]'); process.exit(1); }
mkdirSync(outDir, { recursive: true });

// 4WD tracks known to be public (drawn solid; the rest are dotted), worked out by public-4wd.py.
const PUBLIC_4WD = new Set(JSON.parse(readFileSync(new URL('./public-4wd.json', import.meta.url), 'utf8')).ids);

const TRAIL = /^(path|footway|bridleway|cycleway|steps|track)$/;
const KEEP = ['name', 'ref', 'highway', 'surface', 'sac_scale', 'mtb:scale', 'mtb:scale:imba', 'bicycle', 'foot',
  'trail_visibility', 'ele', 'tourism', 'amenity', 'natural', 'place', 'operator', 'network', 'access'];

// Clean, printable names for well-known routes (OSM names carry section numbers and
// prefixes like "GW - 05 Heaphy Track" or "TA08a Boyle Village to Arthurs Pass").
// Road-based bikepacking tours are left out: their labels would sit on highways.
const GREAT_WALKS = /^(Lake Waikaremoana|Tongariro Northern Circuit|Abel Tasman Coast Track|Heaphy Track|Paparoa Track|Routeburn Track|Milford Track|Kepler Track|Rakiura Track|(Tuatapere )?Hump Ridge (Track|Trail))/i;
function routeLabel(tags) {
  let n = (tags.name || '').trim();
  if (!n) return null;
  const walk = /^(hiking|foot|walking)$/.test(tags.route);
  if (/tour aotearoa|kopiko|southern way|heartland|\bTA (alternate|cycleway)|\bTA$|links, alternates|link to|\bspur\b|option\b|alternat/i.test(n)) return null;
  const ta = /^(te araroa\b|TA ?\d|TA -)/i.test(n) || /te ara?raoa/i.test(tags.operator || '');
  const gw = /^GW\b/.test(n);
  if (ta) n = 'Te Araroa';
  n = n.replace(/^GW\s*-\s*(\d+\s*-?\s*)?(MTB\s+)?/i, '').replace(/^TAR\s*-\s*/, '')
    .replace(/^([A-Z]\d{2,}[a-z]|[A-Z]{2,4}-[a-z])\s+(?=[A-Z])/, '').replace(/\s*\((hiking|walking|cycling|mtb)\)$/i, '')
    .replace(/\s+-\s+\d+\s.*$/, '').replace(/\s*-\s*(cycling|walking|mtb|cycle|bike)$/i, '').replace(/\s+/g, ' ').trim();
  n = n.replace(/^(.*?\b(Track|Trail|Walkway|Circuit|Ride|Way))\s+[-–]\s+.*$/i, '$1');      // drop section names
  if (n === n.toLowerCase()) n = n.replace(/\b\w/g, c => c.toUpperCase());
  if (/^rakiura - /i.test(n)) n = n.replace(/^rakiura - /i, 'Rakiura ').replace(/\b\w/g, c => c.toUpperCase());
  n = n.replace(/^(Tuatapere )?Hump Ridge (Track|Trail)$/i, 'Hump Ridge Track');
  const great = gw || GREAT_WALKS.test(n);
  const rank = great ? 0 : ta ? 1 : /^(nwn|ncn)$/.test(tags.network || '') ? 2 : /^(rwn|rcn)$/.test(tags.network || '') ? 3 : 4;
  return { name: n, kind: walk ? 'walk' : 'ride', rank, great };
}

// ---- 1. Route relations: which ways belong to MTB / cycle / hiking routes ----
const decodeOpl = s => s.replace(/%([0-9a-fA-F]+)%/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
const routesOf = new Map();
const relations = new Map();      // candidate "major routes" for country-scale labels
const opl = execFileSync('osmium', ['cat', '-t', 'relation', '-f', 'opl', pbf], { maxBuffer: 1 << 30 }).toString();
for (const line of opl.split('\n')) {
  if (!line.startsWith('r')) continue;
  const fields = line.split(' ');
  const T = fields.find(f => f.startsWith('T'))?.slice(1) || '';
  const M = fields.find(f => f.startsWith('M'))?.slice(1) || '';
  const tags = Object.fromEntries(T.split(',').filter(Boolean).map(kv => { const i = kv.indexOf('='); return [decodeOpl(kv.slice(0, i)), decodeOpl(kv.slice(i + 1))]; }));
  if (!/^(mtb|bicycle|hiking|foot|walking)$/.test(tags.route || '')) continue;
  const rid = +fields[0].slice(1);
  const label = routeLabel(tags);
  if (label) relations.set(rid, { ...label, network: tags.network || '', ways: [] });
  for (const m of M.split(',')) {
    if (!m.startsWith('w')) continue;
    const id = +m.slice(1, m.indexOf('@'));
    if (!routesOf.has(id)) routesOf.set(id, []);
    routesOf.get(id).push({ route: tags.route, name: tags.name || '', rid });
  }
}
console.log(`route relations: ${routesOf.size} member ways`);

// ---- 2. Ways and nodes -> classified features ----
const out = name => { const s = createWriteStream(join(outDir, `${name}.geojsonl`)); return { s, n: 0 }; };
const files = {
  trails: out('trails'), trails_major: out('trails_major'), trails_lo: out('trails_lo'), pois: out('pois'), towns: out('towns'),
  roads: out('roads'), roads_z5: out('roads_z5'), roads_z6: out('roads_z6'), roads_z7: out('roads_z7'),
};

// Zoom each feature first appears at. Below z8 only major routes and roads show
// (at country scale every footpath would merge into a solid smear); from z8 everything.
// Written as one file per zoom band and merged with tile-join: tippecanoe 2.49 drops
// most lines when given per-feature "tippecanoe": {"minzoom"} settings.
const ROAD_Z = { motorway: 5, trunk: 5, primary: 5, motorway_link: 7, trunk_link: 7, primary_link: 7,
  secondary: 6, secondary_link: 8, tertiary: 7, tertiary_link: 8, unclassified: 8, residential: 8, living_street: 8 };
const ROAD = new RegExp(`^(${Object.keys(ROAD_Z).join('|')})$`);
const LO_KEEP = ['highway', 'name', 'mtb:scale', 'mtb:scale:imba', 'bicycle', '_grade', '_bike', '_walk', '_road', '_rtypes', '_4wd', '_4wd_road', '_4wd_public'];
const write = (f, feature) => { f.s.write(JSON.stringify(feature) + '\n'); f.n++; };

function poiKind(t) {
  if (/^(alpine_hut|wilderness_hut)$/.test(t.tourism || '')) return 'hut';
  if (t.amenity === 'shelter') return 'shelter';
  if (/^(peak|volcano)$/.test(t.natural || '') && t.name) return 'peak';
  if (/^(village|hamlet|locality|isolated_dwelling)$/.test(t.place || '') && t.name) return 'place';
  return null;
}

function centroid(geom) {
  const ring = geom.type === 'Polygon' ? geom.coordinates[0] : geom.type === 'MultiPolygon' ? geom.coordinates[0][0] : null;
  if (!ring) return null;
  const n = ring.length;
  return [ring.reduce((a, c) => a + c[0], 0) / n, ring.reduce((a, c) => a + c[1], 0) / n];
}

function pick(t) {
  const p = {};
  for (const k of KEEP) if (t[k] != null) p[k] = t[k];
  return p;
}

const trails = [];                  // kept until the end: alignLines needs neighbours
const exp = spawn('osmium', ['export', pbf, '-f', 'geojsonseq', '-a', 'type,id', '-x', 'print_record_separator=false', '--geometry-types', 'point,linestring,polygon', '-o', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
const rl = createInterface({ input: exp.stdout, crlfDelay: Infinity });
for await (const raw of rl) {
  const line = raw.replace(/^\x1e/, '').trim();
  if (!line) continue;
  const f = JSON.parse(line);
  const t = f.properties;
  const type = t['@type'], id = t['@id'];
  const g = f.geometry;

  // Towns and cities: country-scale place names (LINZ only labels cities that far out).
  if (/^(city|town)$/.test(t.place || '') && t.name && g.type === 'Point') {
    write(files.towns, { type: 'Feature', geometry: g, properties: { name: t.name, place: t.place, population: +t.population || 0 } });
    continue;
  }
  const poi = poiKind(t);
  if (poi) {
    const c = g.type === 'Point' ? g.coordinates : centroid(g);
    if (c) {
      const p = { ...pick(t), poi, _id: `${type[0]}${id}` };
      p.name_ele = t.name && t.ele ? `${t.name} ${Math.round(parseFloat(t.ele))} m` : (t.name || '');
      write(files.pois, { type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: p });
    }
    continue;
  }
  if (type !== 'way' || !/LineString/.test(g.type)) continue;
  const routes = routesOf.get(id) || [];
  for (const r of routes) {
    const rel = relations.get(r.rid);
    if (rel) rel.ways.push({ g, trail: TRAIL.test(t.highway || '') || t.highway === 'cycleway' });
  }

  // Roads and rail (their own file, so the trails file stays under GitHub's size limit).
  if (ROAD.test(t.highway || '') || t.railway === 'rail') {
    const minzoom = t.railway === 'rail' ? 6 : ROAD_Z[t.highway];
    const f = { type: 'Feature', geometry: g, properties: { ...pick(t), railway: t.railway, _id: `w${id}` } };
    write(files.roads, f);
    if (minzoom <= 5) write(files.roads_z5, f);
    if (minzoom <= 6) write(files.roads_z6, f);
    if (minzoom <= 7) write(files.roads_z7, f);
    if (!routes.length && !fourwd(t)) continue;      // roads on a route and 4WD roads go in the trails file too
  }
  if (!TRAIL.test(t.highway || '') && !routes.length && !fourwd(t)) continue;
  if (/^(private|no)$/.test(t.access || '')) continue;
  if (!t.highway || /^(proposed|construction|platform)$/.test(t.highway)) continue;   // ferries, gondolas etc. in routes
  if (/^(sidewalk|crossing)$/.test(t.footway || '') || t.cycleway === 'crossing' || t.path === 'sidewalk') continue;
  const p = { ...pick(t), _id: `w${id}`, _grade: osmGrade(t), ...classify(t, routes) };
  if (p._4wd && PUBLIC_4WD.has(p._id)) p._4wd_public = true;
  if (routes.length) {
    p._routes = [...new Set(routes.map(r => r.name).filter(Boolean))].join(', ');
    p._rtypes = [...new Set(routes.map(r => r.route))].join(',');
    if (!p.name && p._routes) p.name = p._routes;
  }
  trails.push({ type: 'Feature', geometry: g, properties: p });
}
await new Promise(r => exp.on('close', r));

// Named routes (Great Rides, Great Walks, MTB networks) show from z5, the rest from z8.
for (const feat of alignLines(trails)) {
  const { geometry: g, properties: p } = feat;
  write(files.trails, feat);
  if (p._rtypes) write(files.trails_major, feat);
  // Country-scale copy (z6-7): every trail, only the fields styling needs.
  const lo = {};
  for (const k of LO_KEEP) if (p[k] != null) lo[k] = p[k];
  write(files.trails_lo, { type: 'Feature', geometry: g, properties: lo });
}
// Ski field roads tagged as service roads, picked out by ski-roads.py.
if (skiRoads) for (const l of readFileSync(skiRoads, 'utf8').trim().split('\n')) {
  const f = JSON.parse(l);
  write(files.roads, f);
  write(files.roads_z7, f);
}
for (const f of Object.values(files)) await new Promise(r => f.s.end(r));
console.log(`4WD: ${trails.filter(f => f.properties._4wd === 'yes').length} tagged, ${trails.filter(f => f.properties._4wd === 'likely').length} likely, ${trails.filter(f => f.properties._4wd_public).length} public`);
console.log(`trails: ${files.trails.n}, pois: ${files.pois.n}, roads: ${files.roads.n}`);

// Major routes: one feature per route, for labels at country scale. Kept when it is
// mostly off-road and long enough to matter on a whole-country map.
const km = g => {
  let s = 0;
  const lines = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
  for (const c of lines) for (let i = 1; i < c.length; i++) {
    const [a, b] = [c[i - 1], c[i]];
    s += Math.hypot((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), b[1] - a[1]) * 111.2;
  }
  return s;
};
// Join a route's ways end to end: labels need one continuous line to sit on.
function mergeLines(lines) {
  const key = c => `${c[0].toFixed(6)},${c[1].toFixed(6)}`;
  const ends = new Map(), used = new Array(lines.length).fill(false), out = [];
  lines.forEach((l, i) => { for (const k of [key(l[0]), key(l[l.length - 1])]) { if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); } });
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let line = lines[i];
    for (const atEnd of [true, false]) {
      for (;;) {
        const k = key(atEnd ? line[line.length - 1] : line[0]);
        const j = (ends.get(k) || []).find(n => !used[n]);
        if (j === undefined) break;
        used[j] = true;
        let l = lines[j];
        if (atEnd) { if (key(l[0]) !== k) l = l.slice().reverse(); line = line.concat(l.slice(1)); }
        else { if (key(l[l.length - 1]) !== k) l = l.slice().reverse(); line = l.concat(line.slice(1)); }
      }
    }
    out.push(line);
  }
  return out;
}
const byName = new Map();          // sections and walk/bike duplicates of one route become one feature
for (const r of relations.values()) {
  let total = 0, off = 0;
  for (const w of r.ways) { const k = km(w.g); total += k; if (w.trail) off += k; }
  if (total < 5 || off < total * 0.5) continue;
  if (!(r.great || r.rank === 1 || (r.rank <= 3 && total >= 15) || total >= 25)) continue;
  const g = byName.get(r.name) || { name: r.name, kind: r.kind, rank: r.rank, km: 0, lines: [], seen: new Set() };
  g.rank = Math.min(g.rank, r.rank); g.km = Math.max(g.km, total);
  for (const w of r.ways) {
    const k = JSON.stringify(w.g.coordinates[0]) + w.g.coordinates.length;
    if (g.seen.has(k)) continue;
    g.seen.add(k);
    g.lines.push(...(w.g.type === 'LineString' ? [w.g.coordinates] : w.g.coordinates));
  }
  byName.set(r.name, g);
}
// Also one point per route (halfway along its longest stretch), for a horizontal label
// beside routes too short at country scale to carry their name along the line.
const lineKm = c => km({ type: 'LineString', coordinates: c });
function halfway(c) {
  let left = lineKm(c) / 2;
  for (let i = 1; i < c.length; i++) {
    const d = lineKm([c[i - 1], c[i]]);
    if (d >= left) { const f = d ? left / d : 0; return [c[i - 1][0] + (c[i][0] - c[i - 1][0]) * f, c[i - 1][1] + (c[i][1] - c[i - 1][1]) * f]; }
    left -= d;
  }
  return c[c.length - 1];
}
const routeFile = createWriteStream(join(outDir, 'routes.geojsonl'));
const ptFile = createWriteStream(join(outDir, 'route_pts.geojsonl'));
let nRoutes = 0;
for (const g of byName.values()) {
  const lines = mergeLines(g.lines);
  const props = { name: g.name, kind: g.kind, rank: g.rank, km: Math.round(g.km) };
  routeFile.write(JSON.stringify({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: lines }, properties: props }) + '\n');
  const longest = lines.reduce((a, b) => (lineKm(b) > lineKm(a) ? b : a));
  ptFile.write(JSON.stringify({ type: 'Feature', geometry: { type: 'Point', coordinates: halfway(longest) }, properties: props }) + '\n');
  nRoutes++;
}
await new Promise(r => ptFile.end(r));
await new Promise(r => routeFile.end(r));
console.log(`major routes: ${nRoutes}`);

// ---- 3. DOC tracks and huts (whole country) ----
const NZ = [165, -48, 179, -34];
const counts = { trails: files.trails.n, pois: files.pois.n, roads: files.roads.n, routes: nRoutes };
for (const [name, service] of [['doc_tracks', 'DOC_Tracks_Open_Data'], ['doc_huts', 'DOC_Huts_Open_Data']]) {
  let feats = [];
  if (!process.env.SKIP_DOC) {
    try { feats = (await fetchDOC(service, NZ)).features; }
    catch (err) { console.warn(`${name} failed, publishing without it: ${err.message}`); }
  }
  writeFileSync(join(outDir, `${name}.geojsonl`), feats.map(f => JSON.stringify(f)).join('\n') + (feats.length ? '\n' : ''));
  counts[name] = feats.length;
  console.log(`${name}: ${feats.length}`);
}

writeFileSync(join(outDir, 'meta.json'), JSON.stringify({ built: new Date().toISOString(), counts, sources: ['OpenStreetMap NZ data, © OpenStreetMap contributors, ODbL 1.0', 'Department of Conservation, CC BY 4.0', 'Herenga ā Nuku Aotearoa, the Outdoor Access Commission, CC BY 4.0'] }, null, 2));
