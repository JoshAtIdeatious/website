// The camera path: smooth curves through the region file's keyframes, then softened so
// the camera never visibly changes gear.
const LAT = v => Math.asinh(Math.tan(v * Math.PI / 180)), UNLAT = v => Math.atan(Math.sinh(v)) * 180 / Math.PI;
export const frameCount = R => Math.round((R.seconds + 0) * R.fps);

function curve(T, V) {          // monotone cubic: no overshoot past a keyframe
  const n = T.length, d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((V[i + 1] - V[i]) / (T[i + 1] - T[i]));
  for (let i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i]));
  return t => {
    t = Math.max(T[0], Math.min(T[n - 1], t));
    let i = 0; while (i < n - 2 && t > T[i + 1]) i++;
    const h = T[i + 1] - T[i], s = (t - T[i]) / h, s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * V[i] + (s3 - 2 * s2 + s) * h * m[i] + (-2 * s3 + 3 * s2) * V[i + 1] + (s3 - s2) * h * m[i + 1];
  };
}
const made = new WeakMap();
export function cameraAt(R, t) {
  if (!made.has(R)) {
    const K = R.path, T = K.map(k => k.t), f = g => curve(T, K.map(g));
    made.set(R, [f(k => k.at[0]), f(k => LAT(k.at[1])), f(k => k.height || 0), f(k => k.zoom), f(k => k.pitch || 0), f(k => k.bearing || 0)]);
  }
  const soft = g => { let s = 0, w = 0; for (let i = -10; i <= 10; i++) { const k = Math.exp(-i * i / 40); s += k * g(t + i * .09); w += k; } return s / w; };
  const [x, y, height, zoom, pitch, bearing] = made.get(R).map(soft);
  return { at: [x, UNLAT(y)], height, zoom, pitch, bearing };
}
