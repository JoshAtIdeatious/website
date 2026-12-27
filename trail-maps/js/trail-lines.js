// Trail lines by use: walking, bike-friendly and 4WD access, drawn side by side.
// Shared by the Studio, the shop's maps and the map builder, so they all match.

export const TRAIL_COLORS = { walk: '#ff7a00', bike: '#ffe600', fourwd: '#e65cff' };
export const FOURWD_LABEL = '4WD access';
// 4WD tracks shown to be public (_4wd_public in the tiles) are solid lines. The rest are dotted: check access first.
export const ACCESS_CREDIT = 'Herenga ā Nuku';    // the Outdoor Access Commission, whose data (CC BY 4.0) says which
export const PUBLIC_4WD = ['==', ['get', '_4wd_public'], true];

// The house style for a trail layer. Widths are in CSS px (1/96 inch on paper).
export const TRAIL_STYLE = {
  color: TRAIL_COLORS.walk, bikeColor: TRAIL_COLORS.bike, fourwdColor: TRAIL_COLORS.fourwd,
  width: 2.4, casing: true, casingColor: '#000000', casingWidth: 0.85, opacity: 1, dash: 'solid',
  colorBy: 'single', bike: 'uses', show: 'all',
};

// Roads that go with it: white with a thin black outline, drawn over the trails.
export const ROAD_STYLE = {
  color: '#ffffff', hwyColor: '#ffffff', gravelColor: '#ffffff', gravelDash: false, width: 3, streets: 0.4, opacity: 1,
  casing: true, casingColor: '#000000', casingWidth: 0.9, labels: false, labelSize: 10, labelColor: '#1b1b1b',
  classes: { highway: true, main: true, local: true, gravel: true, rail: false },
};

// Distance between the middles of neighbouring lines: one outline's width shows between them.
export const linePitch = s => s.width + (s.casing ? s.casingWidth : Math.max(0.4, s.width * 0.25));

// Unproven 4WD lines are rows of round dots, a little bigger than a line is wide, their outlines just touching. `drawn` is the
// width of this pass: the line's own, or with its outline. MapLibre measures dashes in line widths; see roundDots.
// Dashes smear on tight bends, so maps with s.dotted get their dots placed one by one instead: see trailDots.
const DOT = 1.3;
const dotStep = (width, casing) => width * DOT + Math.max(casing * 1.7, width * 0.7);
const dotSize = (drawn, width) => drawn + width * (DOT - 1);
function dots(drawn, width, casing) {
  const size = dotSize(drawn, width);
  return { 'line-width': size, 'line-dasharray': [0.01, dotStep(width, casing) / size - 0.01] };
}

// MapLibre stretches dashes along the line between whole zoom levels, by up to double, which turns dots into sausages.
// It takes that stretch from tileZoom, which only patterns and 3D terrain use besides, so give it the exact zoom.
export function roundDots(map) {
  if (map.transform) Object.defineProperty(map.transform, 'tileZoom', { configurable: true, get() { return this.zoom; }, set() {} });
}

// MapLibre layers for one trail source. `base` is { source, 'source-layer'? }, `shown` an
// optional filter for the walking and biking lines (4WD roads always show). s.uses picks which
// lines to draw; without it, s.show does.
// The first use a trail has sits on the trail itself; the others run beside it. Where a trail
// follows a road that is drawn too, all of them run beside the road. roadWidth is that road's
// full width with its outline, as an expression (0 where there is none).
// s.fine lists trails (by _id) packed too tightly for that: see crowdedTrails.
export function trailLines(id, base, shown, s, roadWidth = 0) {
  const uses = usesOf(shown, s, roadWidth);
  const line = (u, name, color, width, opacity) => u.dotted && s.dotted ? dotLayer(`${id}-${u.k}-dots${name}`, id, false, color, dotSize(width, s.width), opacity) : ({
    id: `${id}-${u.k}${u.dotted ? '-dots' : ''}${name}`, type: 'line', ...base, filter: u.filter, layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-offset': u.offset, 'line-opacity': opacity,
      ...(u.dotted ? dots(width, s.width, s.casing ? s.casingWidth : 0) : { 'line-width': width }) },
  });
  const lines = [
    ...(s.casing ? uses.map(u => line(u, '-casing', s.casingColor, s.width + s.casingWidth * 2, s.opacity)) : []),
    ...uses.slice().reverse().map(u => line(u, '', u.color, s.width, s.opacity)),
  ];
  if (!s.fine?.length || !uses.length) return lines;
  const packed = packedIn(s);
  return [...lines.map(l => (l.type === 'circle' ? l : { ...l, filter: ['all', ['!', packed], l.filter] })), ...fineLines(id, base, packed, uses, s)];
}
const packedIn = s => ['in', ['get', '_id'], ['literal', s.fine || []]];
const dotLayer = (id, source, fine, color, size, opacity) => ({ id, type: 'circle', source: dotSource(source), filter: ['==', ['get', 'fine'], fine],
  paint: { 'circle-color': color, 'circle-radius': size / 2, 'circle-opacity': opacity } });
export const dotSource = id => `${id}-dots`;

// The lines to draw for each use, and how far beside the trail each one sits.
function usesOf(shown, s, roadWidth) {
  const is = k => ['==', ['get', k], true];
  const and = f => (shown ? ['all', shown, f] : f);
  const fourwd = ['has', '_4wd'];
  const walk = and(['all', ['!=', ['get', '_4wd_road'], true], ['any', is('_walk'), ['all', ['!', is('_bike')], ['!', fourwd]]]]);
  const bike = and(['all', ['!=', ['get', '_4wd_road'], true], is('_bike')]);
  const one = f => ['case', f, 1, 0];
  const pitch = linePitch(s);
  const on = s.uses || (s.show === 'bike' || s.show === 'walk' ? [s.show] : ['walk', 'bike', '4wd']);
  const beside = n => ['+', ['case', ['>', roadWidth, 0], ['+', ['/', roadWidth, 2], s.width / 2], 0], ['*', pitch, n]];
  const third = beside(['+', on.includes('walk') ? one(walk) : 0, on.includes('bike') ? one(bike) : 0]), pink = s.fourwdColor || TRAIL_COLORS.fourwd;
  return [
    { k: 'walk', filter: walk, color: s.color, offset: beside(0) },
    { k: 'bike', filter: bike, color: s.bikeColor, offset: beside(on.includes('walk') ? one(walk) : 0) },
    { k: '4wd', filter: ['all', fourwd, PUBLIC_4WD], color: pink, offset: third },
    { k: '4wd', dotted: true, filter: ['all', fourwd, ['!', PUBLIC_4WD]], color: pink, offset: third },
  ].filter(u => on.includes(u.k));
}

// The dots of the unproven 4WD lines, evenly spaced along each line and never closer than that to another, so a row of dots stays a
// row of dots round tight bends, over fords and where two tracks meet. s.dotted: { features: the sheet's 4WD tracks, deg: how many
// degrees of latitude one px of s.width covers }.
export function trailDots(shown, s, roadWidth = 0) {
  const R = Math.PI / 180, { features, deg } = s.dotted, out = [];
  const u = usesOf(shown, s, roadWidth).find(v => v.dotted);
  if (u && features.length) {
    const kx = Math.cos(features[0].geometry.coordinates.flat(2)[1] * R), scale = s.fineScale || 1, packed = packedIn(s);
    const pieces = [];
    for (const { properties: p, geometry: g } of features) {
      if (!value(u.filter, p)) continue;
      const fine = value(packed, p);
      if (fine && p._4wd_road) continue;                 // as in fineLines
      const offset = fine ? 0 : value(u.offset, p);
      for (const c of g.type === 'MultiLineString' ? g.coordinates : [g.coordinates]) if (c.length > 1) pieces.push({ fine, offset, line: c.map(([x, y]) => [x * kx / deg, y / deg]) });
    }
    const steps = [dotStep(s.width, s.casing ? s.casingWidth : 0), dotStep(FINE.width * scale, s.casing ? FINE.casing * scale : 0)];
    const cell = Math.max(...steps), placed = new Map();
    const free = (x, y, step) => {
      const a = Math.floor(x / cell), b = Math.floor(y / cell);
      for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) for (const q of placed.get(`${i},${j}`) || []) if (Math.hypot(q[0] - x, q[1] - y) < step) return false;
      const k = `${a},${b}`;
      if (!placed.has(k)) placed.set(k, []);
      placed.get(k).push([x, y]);
      return true;
    };
    for (const { fine, offset, line } of inOrder(pieces)) {
      const step = steps[+fine], at = [0];
      for (let i = 1; i < line.length; i++) at.push(at[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
      const total = at[at.length - 1];
      let i = 1;
      const point = d => {
        while (i > 1 && at[i - 1] > d) i--;
        while (i < line.length - 1 && at[i] < d) i++;
        const t = Math.min(1, Math.max(0, (d - at[i - 1]) / (at[i] - at[i - 1] || 1)));
        return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
      };
      for (let d = 0; d <= total; d += step / 10) {
        let [x, y] = point(d);
        if (offset) {                                    // beside the track, by its general direction here, so small kinks don't throw a dot out
          const a = point(Math.max(0, d - step)), b = point(Math.min(total, d + step)), len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          x += (b[1] - a[1]) / len * offset; y -= (b[0] - a[0]) / len * offset;
        }
        if (free(x, y, step)) out.push({ type: 'Feature', properties: { fine }, geometry: { type: 'Point', coordinates: [x * deg / kx, y * deg] } });
      }
    }
  }
  return { type: 'FeatureCollection', features: out };
}

// Pieces of track one after another where they meet, each walked away from the last, so the dots carry on evenly.
function inOrder(pieces) {
  const ends = new Map(), used = new Set(), out = [], k = p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`;
  pieces.forEach((p, i) => { for (const e of [p.line[0], p.line[p.line.length - 1]]) { if (!ends.has(k(e))) ends.set(k(e), []); ends.get(k(e)).push(i); } });
  pieces.forEach((_, first) => {
    for (let i = first, back = false; i !== undefined && !used.has(i);) {
      used.add(i);
      const p = pieces[i];
      out.push(back ? { ...p, line: p.line.slice().reverse(), offset: -p.offset } : p);
      const l = p.line, end = k(back ? l[0] : l[l.length - 1]);
      i = ends.get(end).find(n => !used.has(n));
      if (i !== undefined) back = k(pieces[i].line[0]) !== end;
    }
  });
  return out;
}

// Works out one of the map style expressions above for one trail.
function value(e, p) {
  if (!Array.isArray(e)) return e;
  const [op, ...a] = e, v = i => value(a[i], p);
  switch (op) {
    case 'literal': return a[0];
    case 'get': return p[a[0]] ?? null;
    case 'has': return a[0] in p;
    case 'coalesce': for (const x of a) { const r = value(x, p); if (r !== null) return r; } return null;
    case 'case': for (let i = 0; i + 1 < a.length; i += 2) if (v(i)) return v(i + 1); return v(a.length - 1);
    case 'all': return a.every(x => value(x, p));
    case 'any': return a.some(x => value(x, p));
    case '!': return !v(0);
    case '==': return v(0) === v(1);
    case '!=': return v(0) !== v(1);
    case 'in': return v(1).includes(v(0));
    case '>': return v(0) > v(1);
    case '+': return a.reduce((t, x) => t + value(x, p), 0);
    case '*': return a.reduce((t, x) => t * value(x, p), 1);
    case '/': return v(0) / v(1);
    default: throw new Error(`No rule for "${op}"`);
  }
}

// One thin line per trail, in the colour of its main use, so a bike park or a forest full of
// trails still shows its trails and not a solid patch. s.fineScale suits sheets that aren't laid out at paper size.
const FINE = { width: 1.1, casing: 0.4 };
function fineLines(id, base, packed, uses, s) {
  const k = s.fineScale || 1;
  const casing = s.casing ? FINE.casing * k : 0, width = FINE.width * k;
  const casings = [], lines = [], taken = [];
  for (const u of uses.slice().reverse()) {                      // 4WD, then biking, then walking: each trail takes the first it has
    const filter = ['all', packed, ['!=', ['get', '_4wd_road'], true], u.filter, ...taken.map(f => ['!', f])];
    const line = (name, c, w) => u.dotted && s.dotted ? dotLayer(`${id}-fine-${u.k}-dots${name}`, id, true, c, dotSize(w, width), s.opacity) : ({ id: `${id}-fine-${u.k}${u.dotted ? '-dots' : ''}${name}`, type: 'line', ...base, filter, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': c, 'line-opacity': s.opacity, ...(u.dotted ? dots(w, width, casing) : { 'line-width': w }) } });
    if (casing) casings.push(line('-casing', s.casingColor, width + casing * 2));
    lines.unshift(line('', u.color, width));
    taken.push(u.filter);
  }
  return [...casings, ...lines];
}

// Which trails are packed so tightly on this sheet that their lines would run together: the _ids
// of those lying mostly where trail lines of a moderate width (JUDGED) would cover more than `cover` of the paper.
// mm: how many degrees of latitude one millimetre of paper covers.
const JUDGED = 1.8;                              // px a line takes up, for a sheet drawn in the house width
export function crowdedTrails(features, s, { mm, cell = 6, cover = 0.3 }) {
  const px = 25.4 / 96, R = Math.PI / 180, lat0 = features[0]?.geometry.coordinates.flat(2)[1] ?? 0, kx = Math.cos(lat0 * R);
  const ink = new Map(), trails = new Map(), seen = new Set(), pitch = JUDGED * s.width / TRAIL_STYLE.width;
  for (const f of features) {
    const p = f.properties;
    if (!p._id || p._4wd_road) continue;
    const uses = Math.max(1, (p._walk === true) + (p._bike === true) + !!p._4wd), wide = (uses + 0.25) * pitch * px;
    for (const c of f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates]) {
      const k = `${p._id}:${c[0]}:${c[c.length - 1]}:${c.length}`;
      if (seen.has(k)) continue;                       // the same piece again, from the next tile's edge
      seen.add(k);
      for (let i = 1; i < c.length; i++) {
        const ax = c[i - 1][0] * kx / mm, ay = c[i - 1][1] / mm, dx = c[i][0] * kx / mm - ax, dy = c[i][1] / mm - ay, len = Math.hypot(dx, dy), n = Math.ceil(len) || 1;
        for (let j = 0; j < n; j++) {
          const x = Math.floor((ax + dx * (j + 0.5) / n) / cell), y = Math.floor((ay + dy * (j + 0.5) / n) / cell), key = `${x},${y}`;
          ink.set(key, (ink.get(key) || 0) + len / n * wide);
          if (!trails.has(p._id)) trails.set(p._id, []);
          trails.get(p._id).push([x, y, len / n]);
        }
      }
    }
  }
  const near = (x, y) => { let t = 0; for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) t += ink.get(`${x + a},${y + b}`) || 0; return t / (9 * cell * cell); };
  return [...trails].filter(([, at]) => {
    let all = 0, packed = 0;
    for (const [x, y, l] of at) { all += l; if (near(x, y) > cover) packed += l; }
    return packed > all / 2;
  }).map(([id]) => id);
}

// Where to write "4WD access": only beside tracks shown to be public. Real tracks bend too tightly for words, so this returns short
// straightened lines beside a few of the longest, spread out over the sheet.
// mm: how many degrees of latitude one millimetre of paper covers.
export function fourwdWords(features, { mm, apart = 110, longest = 40, max = 14 }) {
  const R = Math.PI / 180;
  const lines = [];
  for (const f of features) {
    const yes = f.properties?._4wd === 'yes';
    if (!f.properties?._4wd || !f.properties._4wd_public) continue;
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

// The key: what each line colour means, straight on the map with no panel behind it. Black outlines,
// like the title's, keep it readable on dark photos and pale drawn maps alike. Set ctx.font first
// (fs is its size) and load MARK_FONT; x and bottom are its bottom left corner. The shop's name is its last line. rows are [use, words, outline colour if not black, and the sample line's if different].
export const MARK = 'TrailMap.nz', MARK_FONT = 'Barlow Condensed';
export const TRAIL_KEY = [['walk', 'Walking'], ['bike', 'Bike-friendly'], ['fourwd', '4WD, public'], ['fourwdCheck', '4WD, check access first']];
const MARK_SIZE = 1.65, MARK_ROOM = 1.95;         // in key letters: the name's size, and the room it takes
// How tall the key is, in key letters.
export const keyHeight = rows => rows * 1.65 + MARK_ROOM;
export function drawTrailKey(ctx, x, bottom, fs, colors = TRAIL_COLORS, rows = TRAIL_KEY) {
  const row = fs * 1.65, len = fs * 1.9, thick = fs * 0.3, edge = fs * 0.09;
  ctx.save(); ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left'; ctx.lineJoin = ctx.lineCap = 'round';
  const ms = fs * MARK_SIZE, keyFont = ctx.font;
  ctx.font = `700 ${ms}px "${MARK_FONT}", sans-serif`; ctx.letterSpacing = `${ms * 0.04}px`;
  ctx.strokeStyle = '#000000'; ctx.lineWidth = ms * 0.15; ctx.strokeText(MARK, x, bottom - ms * 0.12);
  ctx.fillStyle = colors.walk || TRAIL_COLORS.walk; ctx.fillText(MARK, x, bottom - ms * 0.12);
  ctx.font = keyFont; ctx.letterSpacing = '0px';
  const cap = ctx.measureText('A').actualBoundingBoxAscent; bottom -= fs * MARK_ROOM;
  rows.forEach(([use, words, outline = '#000000', lineOutline], i) => {
    const y = bottom - row * (rows.length - i - 0.5), dotted = use === 'fourwdCheck', color = colors[use] || TRAIL_COLORS[use] || colors.fourwd || TRAIL_COLORS.fourwd;
    const wide = dotted ? thick * DOT : thick;
    const line = new Path2D(`M${x + thick / 2} ${y}L${x + len} ${y}`);
    ctx.save();
    if (dotted) ctx.setLineDash([0, (len - thick / 2) / 3 - 0.001]);     // four dots, one at each end
    ctx.strokeStyle = lineOutline || outline; ctx.lineWidth = wide + edge * (lineOutline ? 3 : 2); ctx.stroke(line);
    ctx.strokeStyle = color; ctx.lineWidth = wide; ctx.stroke(line);
    ctx.restore();
    ctx.strokeStyle = outline; ctx.lineWidth = edge * 2.2; ctx.strokeText(words, x + len + fs * 0.7, y + cap / 2);
    ctx.fillStyle = color; ctx.fillText(words, x + len + fs * 0.7, y + cap / 2);
  });
  ctx.restore();
}

// A very small compass, for maps that don't have north at the top. fs is the key's letter size.
export function drawCompass(ctx, x, y, fs, turn) {
  const r = fs * 0.85, a = -turn * Math.PI / 180, edge = fs * 0.2;
  const half = (dir, fill) => {
    ctx.beginPath(); ctx.moveTo(0, -r * dir); ctx.lineTo(r * 0.42, 0); ctx.lineTo(-r * 0.42, 0); ctx.closePath();
    ctx.fillStyle = fill; ctx.fill();
  };
  ctx.save(); ctx.lineJoin = 'round'; ctx.strokeStyle = '#000000'; ctx.lineWidth = edge;
  ctx.save(); ctx.translate(x, y); ctx.rotate(a);
  ctx.beginPath(); ctx.moveTo(0, -r); ctx.lineTo(r * 0.42, 0); ctx.lineTo(0, r); ctx.lineTo(-r * 0.42, 0); ctx.closePath(); ctx.stroke();
  half(1, TRAIL_COLORS.walk); half(-1, '#ffffff');
  ctx.restore();
  // The N goes round with the needle but stays upright.
  ctx.font = `700 ${fs * 0.8}px "Libre Caslon Text", "Times New Roman", serif`; ctx.textAlign = 'center';
  const cap = ctx.measureText('N').actualBoundingBoxAscent, nx = x + Math.sin(a) * (r + fs * 0.62), ny = y - Math.cos(a) * (r + fs * 0.62) + cap / 2;
  ctx.strokeText('N', nx, ny); ctx.fillStyle = TRAIL_COLORS.walk; ctx.fillText('N', nx, ny);
  ctx.restore();
}
