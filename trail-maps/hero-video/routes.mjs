// Turns the raw trail tiles into lines that can be drawn end to end.
// Named trails become a network measured from one end, so forks and loops grow outwards
// from the start; every other trail is a plain line.
import { readFile } from 'node:fs/promises';
import { readArea, metres } from './trails.mjs';

const Z = 14, MAIN = /^(motorway|trunk|primary|secondary|tertiary|unclassified)(_link)?$/, size = p => (/^(motorway|trunk|primary)/.test(p.highway) ? 3 : /^(sec|ter)/.test(p.highway) ? 2 : 1);
// Keep only the part of a line inside its own map tile (tiles overlap a little at the edges).
function clip(line, [w, s, e, n]) {
  const out = []; let cur = null;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]]; let t0 = 0, t1 = 1, ok = true;
    for (const [p, q] of [[a[0] - b[0], a[0] - w], [b[0] - a[0], e - a[0]], [a[1] - b[1], a[1] - s], [b[1] - a[1], n - a[1]]]) {
      if (p === 0) { if (q < 0) ok = false; } else if (p < 0) t0 = Math.max(t0, q / p); else t1 = Math.min(t1, q / p);
    }
    if (!ok || t0 >= t1) { cur = null; continue; }
    const at = t => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    if (!cur || t0 > 0) out.push(cur = [at(t0)]);
    cur.push(at(t1));
    if (t1 < 1) cur = null;
  }
  return out;
}

// What a line is for, added up: a walk, a bike ride, open to 4WDs, and whether it runs on a road.
export const WALK = 1, BIKE = 2, JEEP = 4, ROAD = 8;
// Joins pieces that meet end to end and are for the same things, so a line drawn beside them runs on unbroken.
function chain(pieces) {
  const cell = 5 / 111200, grid = new Map(), ends = [];
  const node = ([x, y]) => {
    const i = Math.round(x / cell), j = Math.round(y / cell);
    for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (const n of grid.get(`${i + a},${j + b}`) || []) if (metres(n.at, [x, y]) < 4) return n;
    const n = { at: [x, y], on: [] }, k = `${i},${j}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(n); return n;
  };
  for (const p of pieces) { p.a = node(p.line[0]); p.b = node(p.line.at(-1)); p.a.on.push(p); p.b.on.push(p); }
  const next = (n, p) => n.on.length === 2 && n.on[0] !== n.on[1] && n.on[0].use === n.on[1].use && n.on[0].key === n.on[1].key ? n.on.find(q => q !== p) : null;
  const out = [], done = new Set();
  const walk = (p, n) => { const line = n === p.a ? [...p.line] : [...p.line].reverse(); let end = n === p.a ? p.b : p.a, q; done.add(p); while ((q = next(end, p)) && !done.has(q)) { line.push(...(end === q.a ? q.line : [...q.line].reverse()).slice(1)); end = end === q.a ? q.b : q.a; p = q; done.add(p); } out.push({ ...p, line, a: 0, b: 0 }); };
  for (const p of pieces) if (!done.has(p)) { if (!next(p.a, p)) walk(p, p.a); else if (!next(p.b, p)) walk(p, p.b); }
  for (const p of pieces) if (!done.has(p)) walk(p, p.a);   // closed loops
  return out;
}

function network(lines, from) {
  const id = new Map(), P = [], E = [], node = c => { const k = c.map(v => v.toFixed(5)).join(); if (!id.has(k)) { id.set(k, P.length); P.push(c); E.push([]); } return id.get(k); };
  const paths = lines.map(({ use, line }) => ({ use, p: line.map(node).filter((n, i, a) => n !== a[i - 1]) })).filter(({ p }) => p.length > 1);
  const link = (a, b) => { const d = metres(P[a], P[b]); E[a].push([b, d]); E[b].push([a, d]); };
  const seen = new Set(), chains = [];
  for (const { use, p } of paths) {                       // drop stretches that arrive twice
    let c = null;
    for (let i = 1; i < p.length; i++) {
      const k = p[i - 1] < p[i] ? `${p[i - 1]}_${p[i]}` : `${p[i]}_${p[i - 1]}`;
      if (seen.has(k)) { c = null; continue; }
      seen.add(k); link(p[i - 1], p[i]);
      if (!c) { chains.push(c = [p[i - 1]]); c.use = use; }
      c.push(p[i]);
    }
  }
  for (const c of chains) for (const end of [c[0], c.at(-1)]) {   // bridge hairline gaps at tile edges
    if (E[end].length > 1) continue;
    let best = [30, -1];
    const own = new Set(c);
    for (let i = 0; i < P.length; i++) if (!own.has(i)) { const d = metres(P[i], P[end]); if (d < best[0]) best = [d, i]; }
    if (best[1] >= 0) link(end, best[1]);
  }
  const D = new Array(P.length).fill(Infinity), nearest = to => P.reduce((b, c, i) => { const d = metres(c, to); return d < b[0] ? [d, i] : b; }, [Infinity, 0])[1];
  const spread = (start, d0) => {
    D[start] = d0; const open = new Set([start]);
    while (open.size) {
      let u, m = Infinity; for (const i of open) if (D[i] < m) { m = D[i]; u = i; }
      open.delete(u);
      for (const [v, d] of E[u]) if (m + d < D[v]) { D[v] = m + d; open.add(v); }
    }
  };
  const s0 = nearest(from);
  spread(s0, 0);
  for (;;) {                                     // a real gap (a road or a lake crossing): carry on from the nearest point
    let best = [Infinity];
    for (let i = 0; i < P.length; i++) if (D[i] === Infinity) for (let j = 0; j < P.length; j++) if (D[j] < Infinity) { const d = metres(P[i], P[j]); if (d < best[0]) best = [d, i, D[j] + d]; }
    if (best[0] === Infinity) break;
    spread(best[1], best[2]);
  }
  const r = v => +v.toFixed(5);
  return { length: Math.max(...D), lines: chain(chains.map(c => ({ use: c.use, line: c.map(i => [r(P[i][0]), r(P[i][1]), Math.round(D[i])]) })))
    .map(({ use, line }) => ({ use, line: line[0][2] > line.at(-1)[2] ? line.reverse() : line })) };
}

export async function buildRoutes(R) {
  const lon = R.path.map(k => k.at[0]), lat = R.path.map(k => k.at[1]);
  const box = [Math.min(...lon) - .32, Math.min(...lat) - .28, Math.max(...lon) + .22, Math.max(...lat) + .16];
  if (R.reach) for (const i of [0, 1]) { box[i] = Math.min(box[i], R.reach[i]); box[i + 2] = Math.max(box[i + 2], R.reach[i + 2]); }   // land that only comes into view as the camera pulls back
  if (R.wall) {                                  // the wall map shows its own area
    const [x, y] = R.wall.at, w = R.wall.metres / 2 / 111200 / Math.cos(y * Math.PI / 180) * 1.02, h = R.wall.metres / 2 / 111200 * .74;
    box.splice(0, 4, Math.min(box[0], x - w), Math.min(box[1], y - h), Math.max(box[2], x + w), Math.max(box[3], y + h));
  }
  const feats = await readArea(box, ['trails'], Z), n = 2 ** Z;
  const inTile = f => { const [x, y] = f.tile, la = v => Math.atan(Math.sinh(Math.PI * (1 - 2 * v / n))) * 180 / Math.PI; return [x / n * 360 - 180, la(y + 1), (x + 1) / n * 360 - 180, la(y)]; };
  const owner = f => R.trails.findIndex(t => !t.file && (f.props.name === t.name || (f.props._routes || '').split(', ').some(r => r.includes(t.name))));
  const named = R.trails.map(() => []), joined = R.trails.map(() => []), minor = [], roads = [];
  const checked = JSON.parse(await readFile(new URL('scenes/4wd.json', import.meta.url))), open = new Set(checked.ids.map(i => 'w' + i));
  const files = new Set(R.trails.filter(t => t.file).map(t => t.name));
  for (const f of feats) {
    const p = f.props, jeep = open.has(p._id), part = !!p.name;
    const use = (p._walk && (p.highway !== 'track' || part) ? WALK : 0) | (p._bike ? BIKE : 0) | (jeep ? JEEP : 0) | (p._road ? ROAD : 0);
    const parts = f.lines.flatMap(l => clip(l, inTile(f))).map(line => ({ use, line }));
    if (p._road && MAIN.test(p.highway)) roads.push(...parts.map(q => ({ use: 0, key: size(p), line: q.line })));
    const k = owner(f);
    if (k >= 0) { named[k].push(...parts); continue; }
    if (files.has(p.name) || !(use & ~ROAD) || (p.highway === 'track' && !jeep) || /^(footway|steps)$/.test(p.highway) && !p.name) continue;
    for (const q of parts) {
      const j = R.trails.findIndex(t => t.join && p.highway === 'path' && q.line.every(([x, y]) => x > t.join[0] && y > t.join[1] && x < t.join[2] && y < t.join[3]));
      (j >= 0 ? joined[j] : minor).push(q);
    }
  }
  for (const f of await readArea(box, ['roads'], Z, 'nz-roads')) if (MAIN.test(f.props.highway)) for (const line of f.lines.flatMap(l => clip(l, inTile(f)))) roads.push({ use: 0, key: size(f.props), line });
  const trails = [];
  for (const [i, t] of R.trails.entries()) {
    const lines = t.file ? checked.lines[t.name].map(line => ({ use: JEEP | ROAD, line })) : named[i], net = network(lines, t.from || t.at);
    if (t.file) roads.push(...lines.map(l => ({ use: 0, key: 1, line: l.line })));
    if (joined[i].length) {                      // unnamed paths that finish the walk ("join"): carry on from the far end
      const end = net.lines.flatMap(l => l.line).reduce((a, b) => (b[2] > a[2] ? b : a)), more = network(joined[i], end);
      net.lines.push(...more.lines.map(l => ({ ...l, line: l.line.map(([x, y, d]) => [x, y, d + net.length]) }))); net.length += more.length;
    }
    trails.push(net);
  }
  const tidy = list => chain(list.filter(l => l.line.length > 1)).map(({ use, key, line }) => ({ use, key, line: line.map(c => c.slice(0, 2).map(v => +v.toFixed(5))) }));
  return { trails, minor: tidy(minor), roads: tidy(roads) };
}
