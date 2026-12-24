// Mass, centre of mass and rotational inertia of a solid from its surface triangles (exact for a closed mesh).
// Pure maths, no DOM: used by the motion simulation and its tests.

export interface MassProps {
  volume: number; // in the mesh's length unit cubed
  com: [number, number, number];
  /** Inertia about the centre of mass for unit density: [xx, yy, zz, xy, xz, yz] with the usual signs (Ixy = −∫xy). */
  inertia: [number, number, number, number, number, number];
}

/**
 * Integrals over the solid enclosed by a triangle soup, by summing signed tetrahedra from the origin.
 * Works whichever way the triangles wind, as long as they are consistent.
 */
export function massProps(tris: ArrayLike<number>): MassProps {
  let vol = 0, cx = 0, cy = 0, cz = 0;
  let xx = 0, yy = 0, zz = 0, xy = 0, xz = 0, yz = 0; // second moments ∫x², ∫xy … about the origin
  for (let o = 0; o + 8 < tris.length; o += 9) {
    const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
    const bx = tris[o + 3], by = tris[o + 4], bz = tris[o + 5];
    const dx = tris[o + 6], dy = tris[o + 7], dz = tris[o + 8];
    const det = ax * (by * dz - bz * dy) - ay * (bx * dz - bz * dx) + az * (bx * dy - by * dx); // 6 × tetra volume
    vol += det / 6;
    cx += det * (ax + bx + dx) / 24; cy += det * (ay + by + dy) / 24; cz += det * (az + bz + dz) / 24;
    // ∫ p q dV over a tetra with one corner at the origin = det/120 · (Σ p_i q_i + Σ p_i · Σ q_i)
    const m2 = (p0: number, p1: number, p2: number, q0: number, q1: number, q2: number) => (det / 120) * (p0 * q0 + p1 * q1 + p2 * q2 + (p0 + p1 + p2) * (q0 + q1 + q2));
    xx += m2(ax, bx, dx, ax, bx, dx); yy += m2(ay, by, dy, ay, by, dy); zz += m2(az, bz, dz, az, bz, dz);
    xy += m2(ax, bx, dx, ay, by, dy); xz += m2(ax, bx, dx, az, bz, dz); yz += m2(ay, by, dy, az, bz, dz);
  }
  if (vol < 0) { vol = -vol; cx = -cx; cy = -cy; cz = -cz; xx = -xx; yy = -yy; zz = -zz; xy = -xy; xz = -xz; yz = -yz; }
  if (!(vol > 0)) return { volume: 0, com: [0, 0, 0], inertia: [0, 0, 0, 0, 0, 0] };
  const com: [number, number, number] = [cx / vol, cy / vol, cz / vol];
  // Shift the second moments to the centre of mass (parallel axes), then form the inertia tensor
  const sxx = xx - vol * com[0] * com[0], syy = yy - vol * com[1] * com[1], szz = zz - vol * com[2] * com[2];
  const sxy = xy - vol * com[0] * com[1], sxz = xz - vol * com[0] * com[2], syz = yz - vol * com[1] * com[2];
  return { volume: vol, com, inertia: [syy + szz, sxx + szz, sxx + syy, -sxy, -sxz, -syz] };
}

/** Eigenvalues and eigenvectors (as columns of a rotation) of a symmetric 3 × 3 matrix [xx, yy, zz, xy, xz, yz], by Jacobi sweeps. */
export function eigenSym3(s: ArrayLike<number>): { values: [number, number, number]; vectors: number[][] } {
  const a = [[s[0], s[3], s[4]], [s[3], s[1], s[5]], [s[4], s[5], s[2]]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 32; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-14 * (Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2]) + 1e-300)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), sn = t * c;
      for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - sn * akq; a[k][q] = sn * akp + c * akq; }
      for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - sn * aqk; a[q][k] = sn * apk + c * aqk; }
      for (let k = 0; k < 3; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c * vkp - sn * vkq; v[k][q] = sn * vkp + c * vkq; }
    }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors: v };
}

/** Unit quaternion [x, y, z, w] of a rotation matrix given as columns `m[row][col]` (made right-handed first). */
export function quatFromColumns(m: number[][]): [number, number, number, number] {
  const c = m.map((r) => r.slice());
  const det = c[0][0] * (c[1][1] * c[2][2] - c[1][2] * c[2][1]) - c[0][1] * (c[1][0] * c[2][2] - c[1][2] * c[2][0]) + c[0][2] * (c[1][0] * c[2][1] - c[1][1] * c[2][0]);
  if (det < 0) for (let k = 0; k < 3; k++) c[k][2] = -c[k][2];
  const tr = c[0][0] + c[1][1] + c[2][2];
  let x: number, y: number, z: number, w: number;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; w = s / 4; x = (c[2][1] - c[1][2]) / s; y = (c[0][2] - c[2][0]) / s; z = (c[1][0] - c[0][1]) / s; }
  else if (c[0][0] > c[1][1] && c[0][0] > c[2][2]) { const s = Math.sqrt(1 + c[0][0] - c[1][1] - c[2][2]) * 2; w = (c[2][1] - c[1][2]) / s; x = s / 4; y = (c[0][1] + c[1][0]) / s; z = (c[0][2] + c[2][0]) / s; }
  else if (c[1][1] > c[2][2]) { const s = Math.sqrt(1 + c[1][1] - c[0][0] - c[2][2]) * 2; w = (c[0][2] - c[2][0]) / s; x = (c[0][1] + c[1][0]) / s; y = s / 4; z = (c[1][2] + c[2][1]) / s; }
  else { const s = Math.sqrt(1 + c[2][2] - c[0][0] - c[1][1]) * 2; w = (c[1][0] - c[0][1]) / s; x = (c[0][2] + c[2][0]) / s; y = (c[1][2] + c[2][1]) / s; z = s / 4; }
  const n = Math.hypot(x, y, z, w) || 1;
  return [x / n, y / n, z / n, w / n];
}
