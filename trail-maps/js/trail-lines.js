// Trail lines by use: walking, bike-friendly and 4WD access, drawn side by side.
// Shared by the Studio, the shop's maps and the map builder, so they all match.

export const TRAIL_COLORS = { walk: '#ffb98a', bike: '#ffe15c', fourwd: '#f7a8d3' };
export const FOURWD_LABEL = '4WD access';

// The house style for a trail layer. Widths are in CSS px (1/96 inch on paper).
export const TRAIL_STYLE = {
  color: TRAIL_COLORS.walk, bikeColor: TRAIL_COLORS.bike, fourwdColor: TRAIL_COLORS.fourwd,
  width: 2.1, casing: true, casingColor: '#3a1a10', casingWidth: 0.45, opacity: 1, dash: 'solid',
  colorBy: 'single', bike: 'uses', show: 'all',
};

// Roads that go with it: white with a thin black outline, drawn over the trails.
export const ROAD_STYLE = {
  color: '#ffffff', hwyColor: '#ffffff', gravelColor: '#ffffff', gravelDash: false, width: 1.1, opacity: 1,
  casing: true, casingColor: '#000000', casingWidth: 0.25, labels: false, labelSize: 10, labelColor: '#1b1b1b',
  classes: { highway: true, main: true, local: true, gravel: true, rail: false },
};

// Distance between the middles of neighbouring lines: one outline's width shows between them.
export const linePitch = s => s.width + (s.casing ? s.casingWidth : Math.max(0.4, s.width * 0.25));

// MapLibre layers for one trail source. `base` is { source, 'source-layer'? }, `shown` an
// optional filter for the walking and biking lines (4WD roads always show). s.uses picks which
// lines to draw; without it, s.show does.
// The first use a trail has sits on the trail itself; the others run beside it. Where a trail
// follows a road that is drawn too, all of them run beside the road. roadWidth is that road's
// full width with its outline, as an expression (0 where there is none).
export function trailLines(id, base, shown, s, roadWidth = 0) {
  const is = k => ['==', ['get', k], true];
  const and = f => (shown ? ['all', shown, f] : f);
  const fourwd = ['has', '_4wd'];
  const walk = and(['all', ['!=', ['get', '_4wd_road'], true], ['any', is('_walk'), ['all', ['!', is('_bike')], ['!', fourwd]]]]);
  const bike = and(['all', ['!=', ['get', '_4wd_road'], true], is('_bike')]);
  const one = f => ['case', f, 1, 0];
  const pitch = linePitch(s);
  const on = s.uses || (s.show === 'bike' || s.show === 'walk' ? [s.show] : ['walk', 'bike', '4wd']);
  const beside = n => ['+', ['case', ['>', roadWidth, 0], ['+', ['/', roadWidth, 2], s.width / 2], 0], ['*', pitch, n]];
  const uses = [
    { k: 'walk', filter: walk, color: s.color, offset: beside(0) },
    { k: 'bike', filter: bike, color: s.bikeColor, offset: beside(on.includes('walk') ? one(walk) : 0) },
    { k: '4wd', filter: fourwd, color: s.fourwdColor || TRAIL_COLORS.fourwd, offset: beside(['+', on.includes('walk') ? one(walk) : 0, on.includes('bike') ? one(bike) : 0]) },
  ].filter(u => on.includes(u.k));
  const line = (u, name, color, width, opacity) => ({
    id: `${id}-${u.k}${name}`, type: 'line', ...base, filter: u.filter, layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-width': width, 'line-offset': u.offset, 'line-opacity': opacity },
  });
  return [
    ...(s.casing ? uses.map(u => line(u, '-casing', s.casingColor, s.width + s.casingWidth * 2, s.opacity)) : []),
    ...uses.slice().reverse().map(u => line(u, '', u.color, s.width, s.opacity)),
  ];
}

// The small title: the trails' orange with a white outline, and the triangle trail marker on its
// left. Set ctx.font first (ts is its size); x and y are the top left corner.
export function drawMarkedTitle(ctx, text, x, y, ts, color = TRAIL_COLORS.walk) {
  const h = ts * 0.92, tx = x + markerWidth(ts);
  ctx.save(); ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left'; ctx.lineJoin = 'round';
  const cap = ctx.measureText('A').actualBoundingBoxAscent, base = y + h / 2 + cap / 2;
  const marker = new Path2D(`M${x} ${y}L${x + h * 0.82} ${y + h / 2}L${x} ${y + h}Z`);
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = ts * 0.15;
  ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = ts * 0.25;
  ctx.stroke(marker); ctx.strokeText(text, tx, base);
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = color;
  ctx.strokeStyle = color; ctx.lineWidth = ts * 0.02;
  ctx.fill(marker); ctx.stroke(marker); ctx.fillText(text, tx, base);
  ctx.restore();
}
// The marker and the gap after it.
export const markerWidth = ts => ts * (0.92 * 0.82 + 0.42);

// Where to write "4WD access". Real tracks bend too tightly for words, so this returns short
// straightened lines beside a few of the longest, spread out over the sheet.
// mm: how many degrees of latitude one millimetre of paper covers.
export function fourwdWords(features, { mm, apart = 110, longest = 40, max = 14 }) {
  const R = Math.PI / 180;
  const lines = [];
  for (const f of features) {
    const yes = f.properties?._4wd === 'yes';
    if (!f.properties?._4wd) continue;
    for (const c of f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates]) lines.push({ c, yes });
  }
  const dist = (a, b) => Math.hypot((b[0] - a[0]) * Math.cos(a[1] * R), b[1] - a[1]) / mm;
  const spots = [];
  for (const { c, yes } of joinLines(lines)) {
    // Thin to a point about every 14 mm, then keep the straightest stretch long enough for the words.
    const pts = [c[0]];
    for (const p of c) if (dist(pts[pts.length - 1], p) > 14) pts.push(p);
    let best = null;
    for (let i = 0; i + 2 < pts.length; i++) {
      const s = pts.slice(i, i + Math.max(3, Math.ceil(longest / 14)));
      let len = 0;
      for (let j = 1; j < s.length; j++) len += dist(s[j - 1], s[j]);
      if (len < 28) continue;
      const straight = dist(s[0], s[s.length - 1]) / len;
      if (!best || straight > best.straight) best = { straight, line: s, mid: s[Math.floor(s.length / 2)] };
    }
    if (best && best.straight > 0.8) spots.push({ ...best, yes, km: pts.length });
  }
  spots.sort((a, b) => (b.yes - a.yes) || b.km - a.km);
  const chosen = [];
  for (const s of spots) if (chosen.length < max && chosen.every(o => dist(o.mid, s.mid) > apart)) chosen.push(s);
  return { type: 'FeatureCollection', features: chosen.map(s => ({ type: 'Feature', properties: { name: FOURWD_LABEL }, geometry: { type: 'LineString', coordinates: s.line } })) };
}

const key = p => `${p[0].toFixed(5)},${p[1].toFixed(5)}`;
function joinLines(lines) {
  const ends = new Map(), used = new Set(), out = [];
  lines.forEach((l, i) => { for (const p of [l.c[0], l.c[l.c.length - 1]]) { const k = key(p); if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); } });
  lines.forEach((l, i) => {
    if (used.has(i)) return;
    used.add(i);
    let c = l.c;
    for (let turn = 0; turn < 2; turn++) {
      for (;;) {
        const k = key(c[c.length - 1]);
        const j = (ends.get(k) || []).find(n => !used.has(n) && lines[n].yes === l.yes);
        if (j === undefined) break;
        used.add(j);
        const n = lines[j].c;
        c = c.concat((key(n[0]) === k ? n : n.slice().reverse()).slice(1));
      }
      c = c.slice().reverse();
    }
    out.push({ c, yes: l.yes });
  });
  return out;
}

// Turn neighbouring pieces of a trail the same way round. A line drawn beside a trail follows
// its direction, so without this it would hop from side to side wherever the pieces meet.
export function alignLines(features) {
  const items = [];
  for (const f of features) if (f.geometry?.type === 'LineString' && f.geometry.coordinates.length > 1) items.push(f);
  const ends = new Map();
  const at = (p, i, e) => { const k = key(p); if (!ends.has(k)) ends.set(k, []); ends.get(k).push([i, e]); };
  items.forEach((f, i) => { const c = f.geometry.coordinates; at(c[0], i, 0); at(c[c.length - 1], i, 1); });
  // Which way a piece leaves the junction at its start (e 0) or end (e 1).
  const away = (i, e) => {
    const c = items[i].geometry.coordinates, a = e ? c[c.length - 1] : c[0], b = e ? c[c.length - 2] : c[1];
    const x = (b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), y = b[1] - a[1], d = Math.hypot(x, y) || 1;
    return [x / d, y / d];
  };
  // At each junction, pair up the pieces that carry on most nearly straight.
  const next = new Map();
  for (const list of ends.values()) {
    if (list.length < 2 || list.length > 12) continue;
    const pairs = [];
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      if (list[a][0] === list[b][0]) continue;
      const u = away(...list[a]), v = away(...list[b]);
      pairs.push([u[0] * v[0] + u[1] * v[1], list[a], list[b]]);
    }
    const done = new Set();
    for (const [, a, b] of pairs.sort((p, q) => p[0] - q[0])) {
      if (done.has(a) || done.has(b)) continue;
      done.add(a); done.add(b);
      next.set(`${a[0]}:${a[1]}`, b); next.set(`${b[0]}:${b[1]}`, a);
    }
  }
  const flip = new Array(items.length).fill(null);
  for (let i = 0; i < items.length; i++) {
    if (flip[i] !== null) continue;
    flip[i] = false;
    for (const start of [1, 0]) {
      let cur = i, e = start;
      for (;;) {
        const n = next.get(`${cur}:${e}`);
        if (!n || flip[n[0]] !== null) break;
        // Two ends of the same kind meeting means one of the pieces runs backwards.
        flip[n[0]] = n[1] === e ? !flip[cur] : flip[cur];
        cur = n[0]; e = 1 - n[1];
      }
    }
  }
  items.forEach((f, i) => { if (flip[i]) f.geometry = { ...f.geometry, coordinates: f.geometry.coordinates.slice().reverse() }; });
  return features;
}

// The small title: the trails' orange with a black outline, and the triangle trail marker on its
// left, pointing up. Set ctx.font first (ts is its size); x and y are the top left corner.
export function drawMarkedTitle(ctx, text, x, y, ts, color = TRAIL_COLORS.walk) {
  const h = ts * 0.92, tx = x + markerWidth(ts);
  ctx.save(); ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left'; ctx.lineJoin = 'round';
  const cap = ctx.measureText('A').actualBoundingBoxAscent, base = y + h / 2 + cap / 2;
  const marker = new Path2D(`M${x} ${y + h * 0.91}L${x + h / 2} ${y + h * 0.09}L${x + h} ${y + h * 0.91}Z`);
  ctx.strokeStyle = '#000000'; ctx.lineWidth = ts * 0.15;
  ctx.stroke(marker); ctx.strokeText(text, tx, base);
  ctx.fillStyle = color;
  ctx.strokeStyle = color; ctx.lineWidth = ts * 0.02;
  ctx.fill(marker); ctx.stroke(marker); ctx.fillText(text, tx, base);
  ctx.restore();
}
// The marker and the gap after it.
export const markerWidth = ts => ts * (0.92 + 0.36);
