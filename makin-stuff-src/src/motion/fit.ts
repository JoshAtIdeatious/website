// Finding where parts can pivot: round faces (holes and pins), their axes, and pairs of parts that share one.
// Pure maths on triangle meshes, no DOM.

import { FaceIndex } from "../sim/voxel.ts";
import { eigenSym3 } from "./mass.ts";

export type Vec3 = [number, number, number];

export interface RoundFace {
  axis: Vec3; // unit
  point: Vec3; // on the axis, at the middle of the face's length
  radius: number;
  length: number; // along the axis
  hole: boolean; // true: the surface faces the axis (a hole); false: it faces away (a pin or shaft)
  sweep: number; // how far round it goes, radians (2π = all the way)
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/**
 * Is this patch of triangles (a smooth face) part of a cylinder? If so, its axis, radius and extent.
 * The axis is the direction every normal is square to; the radius comes from a circle fitted to the points seen
 * along that axis. Returns null for flat, conical, spherical or irregular faces.
 */
export function fitRoundFace(tris: ArrayLike<number>): RoundFace | null {
  const nt = Math.floor(tris.length / 9);
  if (nt < 6) return null;
  // Area-weighted spread of the normals
  const c = [0, 0, 0, 0, 0, 0];
  let area = 0;
  const normals: Vec3[] = [];
  for (let t = 0; t < nt; t++) {
    const o = t * 9;
    const n = cross(sub([tris[o + 3], tris[o + 4], tris[o + 5]], [tris[o], tris[o + 1], tris[o + 2]]), sub([tris[o + 6], tris[o + 7], tris[o + 8]], [tris[o], tris[o + 1], tris[o + 2]]));
    const a = Math.hypot(n[0], n[1], n[2]) / 2;
    if (!(a > 0)) { normals.push([0, 0, 0]); continue; }
    const u = norm(n);
    normals.push(u);
    area += a;
    c[0] += a * u[0] * u[0]; c[1] += a * u[1] * u[1]; c[2] += a * u[2] * u[2];
    c[3] += a * u[0] * u[1]; c[4] += a * u[0] * u[2]; c[5] += a * u[1] * u[2];
  }
  if (!(area > 0)) return null;
  const e = eigenSym3(c);
  const order = [0, 1, 2].sort((i, j) => e.values[i] - e.values[j]);
  const [l0, l1] = [e.values[order[0]] / area, e.values[order[1]] / area];
  // A cylinder's normals all lie in one plane: no spread along the axis, plenty in the other two directions
  if (l0 > 0.01 || l1 < 0.04) return null;
  const axis = norm([e.vectors[0][order[0]], e.vectors[1][order[0]], e.vectors[2][order[0]]]);
  const u = norm(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), v = cross(axis, u);
  // Circle through the points as seen along the axis (least squares: x² + y² + D·x + E·y + F = 0)
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0, n = 0, tmin = Infinity, tmax = -Infinity;
  const pts: [number, number][] = [];
  for (let i = 0; i + 2 < tris.length; i += 3) {
    const p = [tris[i], tris[i + 1], tris[i + 2]];
    const x = dot(p, u), y = dot(p, v), t = dot(p, axis), z = x * x + y * y;
    pts.push([x, y]);
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; sz += z; n++;
    if (t < tmin) tmin = t; if (t > tmax) tmax = t;
  }
  // Normal equations for [D, E, F]
  const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], B = [-sxz, -syz, -sz];
  const det3 = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det3(A);
  if (Math.abs(d) < 1e-12 * Math.max(1, sxx * syy * n)) return null;
  const col = (k: number) => A.map((row, i) => row.map((val, j) => (j === k ? B[i] : val)));
  const D = det3(col(0)) / d, E = det3(col(1)) / d, F = det3(col(2)) / d;
  const cx = -D / 2, cy = -E / 2, r2 = cx * cx + cy * cy - F;
  if (!(r2 > 0)) return null;
  const radius = Math.sqrt(r2);
  // Every point must sit on that circle (within 3%), or it's a cone, a blend or something freeform
  let worst = 0;
  for (const [x, y] of pts) worst = Math.max(worst, Math.abs(Math.hypot(x - cx, y - cy) - radius));
  if (worst > 0.03 * radius + 1e-6) return null;
  // Facing the axis (hole) or away from it (pin)? And how far round does it go?
  let facing = 0;
  const seen = new Uint8Array(72);
  for (let t = 0; t < nt; t++) {
    const o = t * 9;
    const mx = (tris[o] + tris[o + 3] + tris[o + 6]) / 3, my = (tris[o + 1] + tris[o + 4] + tris[o + 7]) / 3, mz = (tris[o + 2] + tris[o + 5] + tris[o + 8]) / 3;
    const x = dot([mx, my, mz], u) - cx, y = dot([mx, my, mz], v) - cy;
    facing += dot(normals[t], [u[0] * x + v[0] * y, u[1] * x + v[1] * y, u[2] * x + v[2] * y]);
    seen[Math.min(71, Math.floor(((Math.atan2(y, x) + Math.PI) / (2 * Math.PI)) * 72))] = 1;
  }
  let bins = 0;
  for (const s of seen) bins += s;
  const mid = (tmin + tmax) / 2;
  return {
    axis, radius, length: tmax - tmin, hole: facing < 0, sweep: (bins / 72) * 2 * Math.PI,
    point: [u[0] * cx + v[0] * cy + axis[0] * mid, u[1] * cx + v[1] * cy + axis[1] * mid, u[2] * cx + v[2] * cy + axis[2] * mid],
  };
}

/** Every round face of a part (holes and pins that go at least three-quarters of the way round). */
export function roundFaces(tris: Float32Array): RoundFace[] {
  const fi = new FaceIndex(tris);
  const done = new Uint8Array(fi.count);
  const out: RoundFace[] = [];
  for (let t = 0; t < fi.count; t++) {
    if (done[t]) continue;
    const patch = fi.patch(t, 25);
    for (const id of patch.ids) done[id] = 1;
    if (patch.ids.length < 6) continue;
    const f = fitRoundFace(patch.tris);
    if (f && f.sweep > 1.5 * Math.PI) out.push(f);
  }
  return out;
}

export interface JointGuess { a: number; b: number; point: Vec3; axis: Vec3; radius: number; why: string }

/**
 * Pairs of parts that look hinged together: a pin of one sitting in a hole of the other, or two holes lined up
 * (as for a bolt or shaft through both). `parts[i]` is part i's round faces.
 */
export function guessHinges(parts: RoundFace[][]): JointGuess[] {
  const out: JointGuess[] = [];
  const key = new Set<string>();
  for (let a = 0; a < parts.length; a++) for (let b = a + 1; b < parts.length; b++) {
    for (const fa of parts[a]) for (const fb of parts[b]) {
      if (Math.abs(dot(fa.axis, fb.axis)) < 0.999) continue; // not parallel
      const d = sub(fb.point, fa.point);
      const along = dot(d, fa.axis);
      const off = Math.hypot(d[0] - along * fa.axis[0], d[1] - along * fa.axis[1], d[2] - along * fa.axis[2]);
      const r = Math.min(fa.radius, fb.radius), R = Math.max(fa.radius, fb.radius);
      if (off > 0.1 * r + 1e-6) continue; // not on one line
      if (R > 1.25 * r) continue; // a loose fit isn't a pivot
      // Their lengths along the axis must overlap or at least meet
      if (Math.abs(along) > (fa.length + fb.length) / 2 + 0.5 * r) continue;
      const pinInHole = fa.hole !== fb.hole, twoHoles = fa.hole && fb.hole;
      if (!pinInHole && !twoHoles) continue; // two shafts end to end aren't a hinge
      // One guess per pair of parts per axis line
      const p: Vec3 = [fa.point[0] + fa.axis[0] * along / 2, fa.point[1] + fa.axis[1] * along / 2, fa.point[2] + fa.axis[2] * along / 2];
      const k = `${a}|${b}|${fa.axis.map((x) => Math.abs(Math.round(x * 100))).join(",")}|${p.map((x, i) => Math.round((x - fa.axis[i] * dot(p, fa.axis)) * 10)).join(",")}`;
      if (key.has(k)) continue;
      key.add(k);
      out.push({ a, b, point: p, axis: fa.axis, radius: r, why: pinInHole ? "a pin in a hole" : "two holes lined up" });
    }
  }
  return out;
}
