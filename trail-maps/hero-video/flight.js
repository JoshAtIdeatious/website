// The camera path: one smooth curve through the region file's points, flown at a steady
// speed on screen, so the picture never stops, starts or races.
const RAD = Math.PI / 180, Y = lat => (1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2, X = lon => (lon + 180) / 360;
export const toWorld = ([lon, lat]) => [X(lon), Y(lat)];
export const frameCount = R => Math.round(R.seconds * R.fps);

function spline(V) {              // natural cubic spline: position, speed and acceleration all continuous
  const n = V.length - 1, a = new Array(n + 1).fill(0), l = [1], m = [0], z = [0];
  for (let i = 1; i < n; i++) { l[i] = 4 - m[i - 1]; m[i] = 1 / l[i]; z[i] = (3 * (V[i + 1] - 2 * V[i] + V[i - 1]) - z[i - 1]) / l[i]; }
  for (let i = n - 1; i > 0; i--) a[i] = z[i] - m[i] * a[i + 1];
  return u => { const i = Math.min(n - 1, Math.floor(u)), t = u - i, b = V[i + 1] - V[i] - (a[i + 1] + 2 * a[i]) / 3; return V[i] + t * (b + t * (a[i] + t * (a[i + 1] - a[i]) / 3)); };
}
const made = new WeakMap();
function plan(R) {
  if (made.has(R)) return made.get(R);
  const W = R.path.map(k => toWorld(k.at)), f = [spline(W.map(w => w[0])), spline(W.map(w => w[1])), spline(R.path.map(k => k.zoom))];
  const at = u => f.map(g => g(u)), N = 6000, S = [0]; let p = at(0);
  for (let i = 1; i <= N; i++) {
    const q = at(i / N * (W.length - 1)), px = 512 * 2 ** ((p[2] + q[2]) / 2);
    S.push(S[i - 1] + Math.hypot((q[0] - p[0]) * px, (q[1] - p[1]) * px, (q[2] - p[2]) * 500)); p = q;   // zooming counts as movement too
  }
  const P = { at, N, S, span: W.length - 1 }; made.set(R, P); return P;
}
// Share of the flight done after share u of the time: leaves gently, holds one speed, arrives gently.
function pace(u, seconds, slowB) {
  const a = 6 / seconds, b = 4 / seconds, slowA = .6;       // seconds of easing, and how much slower at each end
  const ramp = v => { v = Math.max(0, Math.min(1, v)); return v ** 3 - v ** 4 / 2; };  // integral of smoothstep
  const f = v => v - slowA * (Math.min(v, a) - a * ramp(v / a)) - slowB * b * ramp((v - 1 + b) / b);
  return f(u) / f(1);
}
function flightAt(R, t) {
  const { at, N, S, span } = plan(R), T = R.wall?.flight || R.seconds, want = pace(Math.max(0, Math.min(1, t / T)), T, R.wall ? 1 : .4) * S[N];
  let a = 0, b = N; while (b - a > 1) { const m = (a + b) >> 1; if (S[m] <= want) a = m; else b = m; }
  const [x, y, zoom] = at((a + (want - S[a]) / (S[b] - S[a])) / N * span);
  return { x, y, zoom, at: [x * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / RAD] };
}
// Picture size and framing for each shape, in layout pixels. The camera looks right of centre
// on wide screens and above centre on phones, to leave room for the headline card.
export function frame(layout, aspect) {
  const h = layout === 'tall' ? 1000 : 1080, w = Math.round(h * aspect);
  return layout === 'tall' ? { layout, w, h, cx: w / 2, cy: h * .35, zoom: -.75 } : { layout, w, h, cx: w * .6, cy: h * .53, zoom: 0 };
}
export function project(cam, F, [x, y]) { const s = 512 * 2 ** (cam.zoom + F.zoom); return [F.cx + (x - cam.x) * s, F.cy + (y - cam.y) * s]; }

// The ending: pull straight back from wherever the flight is, until the map (R.wall) hangs on the wall.
const smoother = v => { v = Math.max(0, Math.min(1, v)); return v ** 3 * (v * (6 * v - 15) + 10); };
export const wallSize = w => w.metres / (40075016.686 * Math.cos(w.at[1] * RAD));     // the printed map's width, in world units
export function cameraAt(R, t, F) {
  const a = flightAt(R, t), w = R.wall;
  if (!w || t <= w.pull[0]) return a;
  const end = w[F.layout], size = wallSize(w), k = smoother((t - w.pull[0]) / (w.pull[1] - w.pull[0]));
  const zb = Math.log2(end.width * F.w / size / 512) - F.zoom, zoom = a.zoom + (zb - a.zoom) * k, sb = 512 * 2 ** (zb + F.zoom);
  const [cx, cy] = toWorld(w.at), bx = cx - (end.x * F.w - F.cx) / sb, by = cy - (end.y * F.h - F.cy) / sb;
  const m = (2 ** (a.zoom - zoom) - 1) / (2 ** (a.zoom - zb) - 1), x = a.x + (bx - a.x) * m, y = a.y + (by - a.y) * m;   // everything moves out from one still point
  return { x, y, zoom, at: [x * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / RAD] };
}
