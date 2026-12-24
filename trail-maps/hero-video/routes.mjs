// Turns the raw trail tiles into lines that can be drawn end to end.
// Named trails become a network measured from one end, so forks and loops grow outwards
// from the start; every other trail is a plain line.
import { readFile } from 'node:fs/promises';
import { readArea, metres } from './trails.mjs';

const Z = 14;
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

function network(lines, from) {
  const id = new Map(), P = [], E = [], node = c => { const k = c.map(v => v.toFixed(5)).join(); if (!id.has(k)) { id.set(k, P.length); P.push(c); E.push([]); } return id.get(k); };
  const paths = lines.map(l => l.map(node).filter((n, i, a) => n !== a[i - 1])).filter(p => p.length > 1);
  const link = (a, b) => { const d = metres(P[a], P[b]); E[a].push([b, d]); E[b].push([a, d]); };
  const seen = new Set(), chains = [];
  for (const p of paths) {                       // drop stretches that arrive twice
    let c = null;
    for (let i = 1; i < p.length; i++) {
      const k = p[i - 1] < p[i] ? `${p[i - 1]}_${p[i]}` : `${p[i]}_${p[i - 1]}`;
      if (seen.has(k)) { c = null; continue; }
      seen.add(k); link(p[i - 1], p[i]);
      if (!c) chains.push(c = [p[i - 1]]);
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
  return { length: Math.max(...D), lines: chains.map(c => c.map(i => [r(P[i][0]), r(P[i][1]), Math.round(D[i])])) };
}

export async function buildRoutes(R) {
  const lon = R.path.map(k => k.at[0]), lat = R.path.map(k => k.at[1]);
  const box = [Math.min(...lon) - .32, Math.min(...lat) - .28, Math.max(...lon) + .22, Math.max(...lat) + .16];
  const feats = await readArea(box, ['trails'], Z), n = 2 ** Z;
  const inTile = f => { const [x, y] = f.tile, la = v => Math.atan(Math.sinh(Math.PI * (1 - 2 * v / n))) * 180 / Math.PI; return [x / n * 360 - 180, la(y + 1), (x + 1) / n * 360 - 180, la(y)]; };
  const owner = f => R.trails.findIndex(t => f.props.name === t.name || (f.props._routes || '').split(', ').some(r => r.includes(t.name)));
  const named = R.trails.map(() => []), joined = R.trails.map(() => []), minor = [];
  for (const f of feats) {
    const parts = f.lines.flatMap(l => clip(l, inTile(f)));
    const k = owner(f);
    if (k >= 0) { named[k].push(...parts); continue; }
    if (f.props._road || (f.props.highway === 'track' && !f.props.name) || /^(footway|steps)$/.test(f.props.highway) && !f.props.name) continue;
    for (const p of parts) {
      const j = R.trails.findIndex(t => t.join && f.props.highway === 'path' && p.every(([x, y]) => x > t.join[0] && y > t.join[1] && x < t.join[2] && y < t.join[3]));
      if (j >= 0) joined[j].push(p); else minor.push({ bike: !!f.props._bike, line: p.map(c => c.map(v => +v.toFixed(5))) });
    }
  }
  const trails = [];
  for (const [i, t] of R.trails.entries()) {
    const lines = t.file ? JSON.parse(await readFile(new URL(t.file, import.meta.url))).lines[t.name] : named[i], net = network(lines, t.from || t.at);
    if (joined[i].length) {                      // unnamed paths that finish the walk ("join"): carry on from the far end
      const end = net.lines.flat().reduce((a, b) => (b[2] > a[2] ? b : a)), more = network(joined[i], end);
      net.lines.push(...more.lines.map(l => l.map(([x, y, d]) => [x, y, d + net.length]))); net.length += more.length;
    }
    trails.push(net);
  }
  return { trails, minor };
}
