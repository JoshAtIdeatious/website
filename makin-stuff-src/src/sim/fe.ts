// Voxel finite-element solver: linear static analysis and SIMP topology optimisation.
// Units: mm, N, MPa (N/mm²). Pure TypeScript, no DOM, so it runs in a worker and in Node tests.
//
// The part is turned into a grid of equal cubes (8-node hexahedra). Every cube shares one element
// stiffness matrix, scaled by its density, so the solver never assembles a global matrix: it multiplies
// element by element inside a preconditioned conjugate-gradient loop.

import { elementMatvec } from "./kernel24.ts";
export interface Grid {
  nx: number; ny: number; nz: number;
  h: number; // cube size, mm
  origin: [number, number, number]; // world position of the grid's min corner
  solid: Uint8Array; // per element: 1 = material, 0 = empty (index i + nx*(j + ny*k))
  /** Per element: the share of the cube inside the part (cubes cut by the surface are softer by that share). Absent = all 1. */
  fill?: Float32Array;
}

export interface Material {
  E: number; // Young's modulus, MPa
  nu: number; // Poisson's ratio
  yield: number; // yield (or failure) strength, MPa
  density: number; // kg/m³
  criterion?: Criterion; // how stress is judged against the strength (von Mises unless set)
}

export interface Loads {
  fixed: Uint8Array; // per node: 1 = held in place (all three directions)
  force: Float64Array; // per node × 3, N
}

export const nodeIndex = (g: Grid, i: number, j: number, k: number) => i + (g.nx + 1) * (j + (g.ny + 1) * k);
export const elemIndex = (g: Grid, i: number, j: number, k: number) => i + g.nx * (j + g.ny * k);
export const nodeCount = (g: Grid) => (g.nx + 1) * (g.ny + 1) * (g.nz + 1);

// Natural coordinates of the 8 corners, in the order used everywhere below.
const CORNERS: [number, number, number][] = [
  [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
  [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
];
const CORNER_OFFSET: [number, number, number][] = CORNERS.map(([a, b, c]) => [(a + 1) / 2, (b + 1) / 2, (c + 1) / 2]);

/** Isotropic elasticity matrix (Voigt: xx yy zz yz xz xy, engineering shear) for E = 1. */
function elasticity(nu: number): number[][] {
  const lam = nu / ((1 + nu) * (1 - 2 * nu));
  const mu = 1 / (2 * (1 + nu));
  const a = lam + 2 * mu;
  return [
    [a, lam, lam, 0, 0, 0],
    [lam, a, lam, 0, 0, 0],
    [lam, lam, a, 0, 0, 0],
    [0, 0, 0, mu, 0, 0],
    [0, 0, 0, 0, mu, 0],
    [0, 0, 0, 0, 0, mu],
  ];
}

/** Strain-displacement matrix (6 × 24) at a point, for a unit cube (h = 1). */
function strainMatrix(xi: number, eta: number, zeta: number): number[][] {
  const B = Array.from({ length: 6 }, () => new Array(24).fill(0));
  for (let a = 0; a < 8; a++) {
    const [xa, ya, za] = CORNERS[a];
    // dN/dξ × dξ/dx, with dξ/dx = 2 for a unit cube
    const nx = 2 * (xa * (1 + ya * eta) * (1 + za * zeta)) / 8;
    const ny = 2 * (ya * (1 + xa * xi) * (1 + za * zeta)) / 8;
    const nz = 2 * (za * (1 + xa * xi) * (1 + ya * eta)) / 8;
    const c = 3 * a;
    B[0][c] = nx;
    B[1][c + 1] = ny;
    B[2][c + 2] = nz;
    B[3][c + 1] = nz; B[3][c + 2] = ny;
    B[4][c] = nz; B[4][c + 2] = nx;
    B[5][c] = ny; B[5][c + 1] = nx;
  }
  return B;
}

/** Element stiffness of a unit cube with E = 1 (24 × 24, row-major). Scale by E·h for a real element. */
export function unitStiffness(nu: number): Float64Array {
  const D = elasticity(nu);
  const K = new Float64Array(576);
  const g = 1 / Math.sqrt(3);
  const w = 1 / 8; // Gauss weight (1 each) × Jacobian determinant (1/2)³
  for (const xi of [-g, g]) for (const eta of [-g, g]) for (const zeta of [-g, g]) {
    const B = strainMatrix(xi, eta, zeta);
    // DB (6 × 24)
    const DB = D.map((row) => {
      const out = new Array(24).fill(0);
      for (let k = 0; k < 6; k++) if (row[k]) for (let c = 0; c < 24; c++) out[c] += row[k] * B[k][c];
      return out;
    });
    for (let r = 0; r < 24; r++) for (let c = 0; c < 24; c++) {
      let s = 0;
      for (let k = 0; k < 6; k++) s += B[k][r] * DB[k][c];
      K[r * 24 + c] += s * w;
    }
  }
  return K;
}

/** Strain matrices at the eight corners, for stress recovery (unit cube): matches beam theory at the surface. */
const CORNER_B = CORNERS.map(([a, b, c]) => strainMatrix(a, b, c));

/** Element → its 8 node indices, for the solid elements only. */
export function elementNodes(g: Grid): { elems: Int32Array; nodes: Int32Array } {
  let count = 0;
  for (let e = 0; e < g.solid.length; e++) if (g.solid[e]) count++;
  const elems = new Int32Array(count);
  const nodes = new Int32Array(count * 8);
  let n = 0;
  for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const e = elemIndex(g, i, j, k);
    if (!g.solid[e]) continue;
    elems[n] = e;
    for (let a = 0; a < 8; a++) {
      const [di, dj, dk] = CORNER_OFFSET[a];
      nodes[n * 8 + a] = nodeIndex(g, i + di, j + dj, k + dk);
    }
    n++;
  }
  return { elems, nodes };
}

export interface SolveOptions {
  tol?: number; // relative residual
  maxIter?: number;
  guess?: Float64Array; // warm start
  onProgress?: (iter: number, residual: number) => void;
}

/** One level of the multigrid hierarchy: a voxel grid with its own element scales and supports. */
interface Level {
  g: Grid;
  nodes: Int32Array; // 8 per element
  scale: Float64Array; // per element
  free: Uint8Array; // per dof
  inv: Float64Array; // Jacobi: 1 / diagonal (0 on held dofs)
  ndof: number;
  // Interpolation from the next coarser level, per axis: fine node index → (coarse index, weight of the next one)
  px?: { i0: Int32Array; t: Float64Array }[];
}

function makeLevel(g: Grid, nodes: Int32Array, scale: Float64Array, fixed: Uint8Array, Ke: Float64Array): Level {
  const ndof = nodeCount(g) * 3;
  const nEl = scale.length;
  const free = new Uint8Array(ndof);
  for (let n = 0; n < nEl; n++) for (let a = 0; a < 8; a++) {
    const node = nodes[n * 8 + a];
    if (!fixed[node]) { free[node * 3] = 1; free[node * 3 + 1] = 1; free[node * 3 + 2] = 1; }
  }
  const diag = new Float64Array(ndof);
  for (let n = 0; n < nEl; n++) {
    const s = scale[n];
    for (let a = 0; a < 8; a++) {
      const base = nodes[n * 8 + a] * 3;
      for (let d = 0; d < 3; d++) diag[base + d] += s * Ke[(3 * a + d) * 25];
    }
  }
  const inv = new Float64Array(ndof);
  for (let i = 0; i < ndof; i++) inv[i] = free[i] && diag[i] > 0 ? 1 / diag[i] : 0;
  return { g, nodes, scale, free, inv, ndof };
}

function matvec(L: Level, Ke: Float64Array, x: Float64Array, y: Float64Array) {
  elementMatvec(L.nodes, L.scale, Ke, x, y);
  const free = L.free;
  for (let i = 0; i < L.ndof; i++) if (!free[i]) y[i] = 0;
}

/** Halve the grid: a coarse cube holds 2×2×2 fine cubes, with their average stiffness (and twice the size). */
function coarsen(fine: Level, fixedFine: Uint8Array, Ke: Float64Array): { level: Level; fixed: Uint8Array } {
  const f = fine.g;
  const g: Grid = {
    nx: Math.ceil(f.nx / 2), ny: Math.ceil(f.ny / 2), nz: Math.ceil(f.nz / 2), h: f.h * 2, origin: f.origin,
    solid: new Uint8Array(Math.ceil(f.nx / 2) * Math.ceil(f.ny / 2) * Math.ceil(f.nz / 2)),
  };
  const sum = new Float64Array(g.solid.length);
  // Fine element positions are recovered from the fine node of corner 0
  for (let n = 0; n < fine.scale.length; n++) {
    const n0 = fine.nodes[n * 8];
    const i = n0 % (f.nx + 1), j = Math.floor(n0 / (f.nx + 1)) % (f.ny + 1), k = Math.floor(n0 / ((f.nx + 1) * (f.ny + 1)));
    const c = elemIndex(g, i >> 1, j >> 1, k >> 1);
    g.solid[c] = 1;
    sum[c] += fine.scale[n];
  }
  const en = elementNodes(g);
  const scale = new Float64Array(en.elems.length);
  for (let n = 0; n < scale.length; n++) scale[n] = (2 * sum[en.elems[n]]) / 8;
  // A coarse node is held if any fine node it interpolates to is held
  const fixed = new Uint8Array(nodeCount(g));
  for (let k = 0; k <= f.nz; k++) for (let j = 0; j <= f.ny; j++) for (let i = 0; i <= f.nx; i++) {
    if (!fixedFine[nodeIndex(f, i, j, k)]) continue;
    for (const ck of new Set([k >> 1, (k + 1) >> 1])) for (const cj of new Set([j >> 1, (j + 1) >> 1])) for (const ci of new Set([i >> 1, (i + 1) >> 1])) {
      if (ci <= g.nx && cj <= g.ny && ck <= g.nz) fixed[nodeIndex(g, ci, cj, ck)] = 1;
    }
  }
  const level = makeLevel(g, en.nodes, scale, fixed, Ke);
  const axis = (n: number) => {
    const i0 = new Int32Array(n + 1), t = new Float64Array(n + 1);
    for (let i = 0; i <= n; i++) { i0[i] = i >> 1; t[i] = i & 1 ? 0.5 : 0; }
    return { i0, t };
  };
  fine.px = [axis(f.nx), axis(f.ny), axis(f.nz)];
  return { level, fixed };
}

/** Coarse → fine (add into `fine`), and its transpose fine → coarse. */
function prolong(fine: Level, coarse: Level, uc: Float64Array, uf: Float64Array, transpose: boolean) {
  const f = fine.g, c = coarse.g;
  const [ax, ay, az] = fine.px!;
  if (transpose) uc.fill(0);
  for (let k = 0; k <= f.nz; k++) {
    const k0 = az.i0[k], tk = az.t[k];
    for (let j = 0; j <= f.ny; j++) {
      const j0 = ay.i0[j], tj = ay.t[j];
      for (let i = 0; i <= f.nx; i++) {
        const fi = nodeIndex(f, i, j, k) * 3;
        if (!fine.free[fi] && !fine.free[fi + 1] && !fine.free[fi + 2]) continue;
        const i0 = ax.i0[i], ti = ax.t[i];
        for (let dk = 0; dk <= (tk ? 1 : 0); dk++) for (let dj = 0; dj <= (tj ? 1 : 0); dj++) for (let di = 0; di <= (ti ? 1 : 0); di++) {
          const w = (dk ? tk : 1 - tk) * (dj ? tj : 1 - tj) * (di ? ti : 1 - ti);
          const ci = nodeIndex(c, i0 + di, j0 + dj, k0 + dk) * 3;
          for (let d = 0; d < 3; d++) {
            if (!fine.free[fi + d]) continue;
            if (transpose) uc[ci + d] += w * uf[fi + d];
            else uf[fi + d] += w * uc[ci + d];
          }
        }
      }
    }
  }
  if (transpose) for (let i = 0; i < coarse.ndof; i++) if (!coarse.free[i]) uc[i] = 0;
}

/** Build the multigrid hierarchy for a solve. */
function hierarchy(g: Grid, Ke: Float64Array, en: { nodes: Int32Array }, scale: Float64Array, fixed: Uint8Array): Level[] {
  const levels = [makeLevel(g, en.nodes, scale, fixed, Ke)];
  let fx = fixed;
  while (levels.length < 6) {
    const top = levels[levels.length - 1];
    if (top.scale.length < 400 || Math.min(top.g.nx, top.g.ny, top.g.nz) < 2) break;
    const { level, fixed: f } = coarsen(top, fx, Ke);
    levels.push(level);
    fx = f;
  }
  return levels;
}

/** Plain Jacobi-preconditioned CG, used on the coarsest level. */
function cgSolve(L: Level, Ke: Float64Array, b: Float64Array, x: Float64Array, tol: number, maxIter: number) {
  const n = L.ndof;
  const r = new Float64Array(n), z = new Float64Array(n), p = new Float64Array(n), q = new Float64Array(n);
  x.fill(0);
  let bn = 0;
  for (let i = 0; i < n; i++) { r[i] = L.free[i] ? b[i] : 0; bn += r[i] * r[i]; }
  bn = Math.sqrt(bn);
  if (!bn) return;
  for (let i = 0; i < n; i++) { z[i] = r[i] * L.inv[i]; p[i] = z[i]; }
  let rz = dot(r, z);
  for (let it = 0; it < maxIter; it++) {
    matvec(L, Ke, p, q);
    const pq = dot(p, q);
    if (!(pq > 0)) break;
    const a = rz / pq;
    let rr = 0;
    for (let i = 0; i < n; i++) { x[i] += a * p[i]; r[i] -= a * q[i]; rr += r[i] * r[i]; }
    if (Math.sqrt(rr) < tol * bn) break;
    let rzNew = 0;
    for (let i = 0; i < n; i++) { z[i] = r[i] * L.inv[i]; rzNew += r[i] * z[i]; }
    const beta = rzNew / rz;
    rz = rzNew;
    for (let i = 0; i < n; i++) p[i] = z[i] + beta * p[i];
  }
}

/** One V-cycle: z ≈ K⁻¹ r. Damped Jacobi smoothing, coarse grids by halving. */
function vcycle(levels: Level[], Ke: Float64Array, l: number, r: Float64Array, z: Float64Array, work: Float64Array[][]) {
  const L = levels[l];
  if (l === levels.length - 1) { cgSolve(L, Ke, r, z, 1e-6, 2000); return; }
  const [Az, res, rc, zc] = work[l];
  const omega = 0.5, sweeps = 3;
  z.fill(0);
  for (let s = 0; s < sweeps; s++) {
    if (s === 0) { for (let i = 0; i < L.ndof; i++) z[i] = omega * L.inv[i] * r[i]; continue; }
    matvec(L, Ke, z, Az);
    for (let i = 0; i < L.ndof; i++) z[i] += omega * L.inv[i] * (r[i] - Az[i]);
  }
  matvec(L, Ke, z, Az);
  for (let i = 0; i < L.ndof; i++) res[i] = L.free[i] ? r[i] - Az[i] : 0;
  prolong(L, levels[l + 1], rc, res, true);
  vcycle(levels, Ke, l + 1, rc, zc, work);
  prolong(L, levels[l + 1], zc, z, false);
  for (let s = 0; s < sweeps; s++) {
    matvec(L, Ke, z, Az);
    for (let i = 0; i < L.ndof; i++) z[i] += omega * L.inv[i] * (r[i] - Az[i]);
  }
}

/**
 * Solve K u = f with conjugate gradients preconditioned by a geometric multigrid V-cycle, matrix-free.
 * `scale[n]` multiplies the n-th solid element's stiffness (E·h·density^p).
 */
export function solve(
  g: Grid, Ke: Float64Array, en: { nodes: Int32Array }, scale: Float64Array, loads: Loads, opts: SolveOptions = {},
): { u: Float64Array; iterations: number; residual: number; converged: boolean } {
  const levels = hierarchy(g, Ke, en, scale, loads.fixed);
  const L = levels[0];
  const ndof = L.ndof;
  const work = levels.map((lv, i) => i < levels.length - 1
    ? [new Float64Array(lv.ndof), new Float64Array(lv.ndof), new Float64Array(levels[i + 1].ndof), new Float64Array(levels[i + 1].ndof)]
    : []);
  const u = opts.guess ? Float64Array.from(opts.guess) : new Float64Array(ndof);
  for (let i = 0; i < ndof; i++) if (!L.free[i]) u[i] = 0;
  const r = new Float64Array(ndof), z = new Float64Array(ndof), p = new Float64Array(ndof), q = new Float64Array(ndof), rOld = new Float64Array(ndof);
  matvec(L, Ke, u, q);
  let fnorm = 0;
  for (let i = 0; i < ndof; i++) {
    const f = L.free[i] ? loads.force[i] : 0;
    r[i] = f - q[i];
    fnorm += f * f;
  }
  fnorm = Math.sqrt(fnorm) || 1;
  const tol = opts.tol ?? 1e-5;
  const maxIter = opts.maxIter ?? 500;
  let res = Math.sqrt(dot(r, r)) / fnorm;
  let iter = 0;
  if (res <= tol) return { u, iterations: 0, residual: res, converged: true };
  vcycle(levels, Ke, 0, r, z, work);
  p.set(z);
  let rz = dot(r, z);
  while (res > tol && iter < maxIter) {
    matvec(L, Ke, p, q);
    const pq = dot(p, q);
    if (!(pq > 0)) break; // not positive definite: something isn't held in place
    const alpha = rz / pq;
    rOld.set(r);
    for (let i = 0; i < ndof; i++) { u[i] += alpha * p[i]; r[i] -= alpha * q[i]; }
    iter++;
    res = Math.sqrt(dot(r, r)) / fnorm;
    if (opts.onProgress && iter % 5 === 0) opts.onProgress(iter, res);
    if (res <= tol) break;
    vcycle(levels, Ke, 0, r, z, work);
    // Flexible (Polak-Ribière) beta: robust when the preconditioner varies slightly between calls
    let num = 0;
    for (let i = 0; i < ndof; i++) num += z[i] * (r[i] - rOld[i]);
    const beta = Math.max(0, num / rz);
    rz = dot(r, z);
    for (let i = 0; i < ndof; i++) p[i] = z[i] + beta * p[i];
  }
  return { u, iterations: iter, residual: res, converged: res <= tol };
}

function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** How a material is judged: ductile metals and plastics by von Mises stress, brittle ones by their largest pulling stress. */
export type Criterion = "vonMises" | "maxPrincipal";

/** Von Mises stress of a stress state [xx, yy, zz, yz, xz, xy]. */
export function vonMisesOf(s: ArrayLike<number>): number {
  return Math.sqrt(0.5 * ((s[0] - s[1]) ** 2 + (s[1] - s[2]) ** 2 + (s[2] - s[0]) ** 2) + 3 * (s[3] * s[3] + s[4] * s[4] + s[5] * s[5]));
}

/** Principal stresses of [xx, yy, zz, yz, xz, xy], largest first (closed form for a symmetric 3 × 3 matrix). */
export function principalStresses(s: ArrayLike<number>): [number, number, number] {
  const m = (s[0] + s[1] + s[2]) / 3;
  const a = s[0] - m, b = s[1] - m, c = s[2] - m;
  const p2 = (a * a + b * b + c * c + 2 * (s[3] * s[3] + s[4] * s[4] + s[5] * s[5])) / 6;
  const p = Math.sqrt(p2);
  if (!(p > 1e-300)) return [m, m, m];
  // det of the deviator / p³, halved
  const det = a * (b * c - s[3] * s[3]) - s[5] * (s[5] * c - s[3] * s[4]) + s[4] * (s[5] * s[3] - b * s[4]);
  const r = Math.min(1, Math.max(-1, det / (2 * p * p2)));
  const phi = Math.acos(r) / 3;
  const e1 = m + 2 * p * Math.cos(phi);
  const e3 = m + 2 * p * Math.cos(phi + (2 * Math.PI) / 3);
  return [e1, 3 * m - e1 - e3, e3];
}

/** The number a stress state is judged by: von Mises, or the largest pulling (tensile) principal stress. */
export function governing(s: ArrayLike<number>, criterion: Criterion): number {
  return criterion === "maxPrincipal" ? Math.max(0, principalStresses(s)[0]) : vonMisesOf(s);
}

/** Stress [xx, yy, zz, yz, xz, xy] (MPa) at the 8 corners of solid element `n`: 48 numbers. */
export function cornerStresses(en: { nodes: Int32Array }, u: Float64Array, E: number, nu: number, h: number, n: number, out = new Float64Array(48)): Float64Array {
  const D = elasticity(nu);
  const ue = new Float64Array(24);
  const eps = new Float64Array(6);
  for (let a = 0; a < 8; a++) {
    const b = en.nodes[n * 8 + a] * 3;
    ue[3 * a] = u[b]; ue[3 * a + 1] = u[b + 1]; ue[3 * a + 2] = u[b + 2];
  }
  for (let q = 0; q < 8; q++) {
    const B = CORNER_B[q];
    for (let r = 0; r < 6; r++) {
      let t = 0;
      const row = B[r];
      for (let c = 0; c < 24; c++) t += row[c] * ue[c];
      eps[r] = t / h; // strain scales with 1/h
    }
    const o = q * 6;
    out[o] = E * (D[0][0] * eps[0] + D[0][1] * eps[1] + D[0][2] * eps[2]);
    out[o + 1] = E * (D[1][0] * eps[0] + D[1][1] * eps[1] + D[1][2] * eps[2]);
    out[o + 2] = E * (D[2][0] * eps[0] + D[2][1] * eps[1] + D[2][2] * eps[2]);
    out[o + 3] = E * D[3][3] * eps[3];
    out[o + 4] = E * D[4][4] * eps[4];
    out[o + 5] = E * D[5][5] * eps[5];
  }
  return out;
}

/**
 * Stress [xx, yy, zz, yz, xz, xy] (MPa) at every grid point: the average of what the cubes meeting there say,
 * each weighted by how full it is. Averaging is the usual way to read stress from this kind of element; it
 * evens out the jumps from cube to cube. 6 numbers per grid point (zeros where no cube touches).
 */
export function nodalStress(g: Grid, en: { nodes: Int32Array; elems: Int32Array }, u: Float64Array, E: number, nu: number): { tensor: Float32Array; weight: Float32Array } {
  const N = nodeCount(g);
  const sum = new Float64Array(N * 6);
  const wsum = new Float32Array(N);
  const nEl = en.nodes.length / 8;
  const cs = new Float64Array(48);
  for (let n = 0; n < nEl; n++) {
    cornerStresses(en, u, E, nu, g.h, n, cs);
    const w = g.fill ? g.fill[en.elems[n]] : 1;
    for (let q = 0; q < 8; q++) {
      const node = en.nodes[n * 8 + q];
      wsum[node] += w;
      for (let c = 0; c < 6; c++) sum[node * 6 + c] += w * cs[q * 6 + c];
    }
  }
  const out = new Float32Array(N * 6);
  for (let node = 0; node < N; node++) if (wsum[node] > 0) for (let c = 0; c < 6; c++) out[node * 6 + c] = sum[node * 6 + c] / wsum[node];
  return { tensor: out, weight: wsum };
}

/** The value below which `frac` of the entries lie (e.g. 0.995 for a peak that ignores a few spikes). */
export function percentile(values: ArrayLike<number>, frac: number): number {
  const arr = Float32Array.from(values as ArrayLike<number>).sort();
  if (!arr.length) return 0;
  return arr[Math.min(arr.length - 1, Math.max(0, Math.floor(frac * (arr.length - 1))))];
}

/**
 * Grid points with less material than this around them (in cubes) are not searched for the peak stress: they sit
 * on slivers of cut cubes, mostly outside the real surface, where the stress is an extrapolation.
 */
export const MIN_STRESS_WEIGHT = 0.5;

/** Independent checks on a solve, worked out from the answer itself rather than taken from the solver. */
export interface SolveChecks {
  applied: [number, number, number]; // sum of the forces put on the part, N
  reaction: [number, number, number]; // sum of the forces the held nodes push back with, N (should be −applied)
  residual: number; // |f − K·u| over the free points ÷ |f| (0 = exact)
  work: number; // ½ u·f, N·mm
  strainEnergy: number; // ½ u·K·u, N·mm (should equal the work)
}

export interface StaticResult {
  u: Float64Array;
  stress: Float32Array; // per grid point, MPa: the governing stress for the material's criterion (0 where no cube touches)
  tensor: Float32Array; // per grid point × 6: xx yy zz yz xz xy, MPa
  weight: Float32Array; // per grid point: how many cubes' worth of material meet there (8 inside the part, less at its surface)
  elems: Int32Array; // grid index of each solid element
  nodes: Int32Array; // 8 per solid element
  maxDisp: number; // mm
  maxStress: number; // MPa, the largest at any grid point
  compliance: number; // N·mm (work done by the loads; lower = stiffer)
  converged: boolean;
  iterations: number;
  tol: number;
  checks: SolveChecks;
}

export function staticAnalysis(g: Grid, mat: Material, loads: Loads, onProgress?: (frac: number) => void): StaticResult {
  const Ke = unitStiffness(mat.nu);
  const en = elementNodes(g);
  const scale = new Float64Array(en.elems.length).fill(mat.E * g.h);
  if (g.fill) for (let n = 0; n < scale.length; n++) scale[n] *= g.fill[en.elems[n]];
  const tol = 1e-6;
  const sol = solve(g, Ke, en, scale, loads, {
    tol, maxIter: 600,
    onProgress: onProgress && ((_it, res) => onProgress(Math.min(0.95, Math.max(0, Math.log10(res) / -6)))),
  });
  const { tensor, weight } = nodalStress(g, en, sol.u, mat.E, mat.nu);
  const stress = new Float32Array(tensor.length / 6);
  for (let n = 0; n < stress.length; n++) stress[n] = governing(tensor.subarray(n * 6, n * 6 + 6), mat.criterion ?? "vonMises");
  let maxDisp = 0;
  for (let i = 0; i < sol.u.length; i += 3) maxDisp = Math.max(maxDisp, Math.hypot(sol.u[i], sol.u[i + 1], sol.u[i + 2]));
  let maxStress = 0;
  for (let n = 0; n < stress.length; n++) if (weight[n] >= MIN_STRESS_WEIGHT) maxStress = Math.max(maxStress, stress[n]);
  // K·u everywhere (no masking): at free points it should equal the applied force, at held points it is the reaction
  const Ku = new Float64Array(sol.u.length);
  elementMatvec(en.nodes, scale, Ke, sol.u, Ku);
  const applied: [number, number, number] = [0, 0, 0], reaction: [number, number, number] = [0, 0, 0];
  let r2 = 0, f2 = 0;
  for (let n = 0; n < loads.fixed.length; n++) for (let d = 0; d < 3; d++) {
    const i = n * 3 + d;
    if (loads.fixed[n]) { reaction[d] += Ku[i]; continue; }
    applied[d] += loads.force[i];
    r2 += (loads.force[i] - Ku[i]) ** 2;
    f2 += loads.force[i] ** 2;
  }
  return {
    u: sol.u, stress, tensor, weight, elems: en.elems, nodes: en.nodes, maxDisp, maxStress,
    compliance: dot(sol.u, loads.force),
    converged: sol.converged, iterations: sol.iterations, tol,
    checks: { applied, reaction, residual: Math.sqrt(r2) / (Math.sqrt(f2) || 1), work: 0.5 * dot(sol.u, loads.force), strainEnergy: 0.5 * dot(sol.u, Ku) },
  };
}

export interface OptimiseOptions {
  volumeFraction: number; // share of the design space to keep, 0..1
  penal?: number; // SIMP penalty
  filterRadius?: number; // in cubes
  maxIterations?: number;
  passive?: Uint8Array; // per element: 1 = must stay solid (faces that carry loads or supports)
  onIteration?: (it: number, density: Float32Array, compliance: number, change: number) => boolean | void; // return false to stop
}

/**
 * SIMP topology optimisation (minimum compliance for a given amount of material), with a sensitivity
 * filter and optimality-criteria updates, as in Sigmund's 99-line code extended to 3D.
 * Returns the density of every grid element (0 for elements outside the design space).
 */
export function optimise(g: Grid, mat: Material, loads: Loads, opts: OptimiseOptions): { density: Float32Array; compliance: number; iterations: number } {
  const penal = opts.penal ?? 3;
  const rmin = opts.filterRadius ?? 1.5;
  const maxIt = opts.maxIterations ?? 60;
  const Ke = unitStiffness(mat.nu);
  const en = elementNodes(g);
  const nEl = en.elems.length;
  const vf = Math.min(0.95, Math.max(0.05, opts.volumeFraction));
  const passive = new Uint8Array(nEl);
  if (opts.passive) for (let n = 0; n < nEl; n++) passive[n] = opts.passive[en.elems[n]];
  let designCount = 0;
  for (let n = 0; n < nEl; n++) if (!passive[n]) designCount++;
  const passiveCount = nEl - designCount;
  // Target average density over the design elements so the whole part uses vf of its volume
  const target = Math.max(0.02, Math.min(1, (vf * nEl - passiveCount) / Math.max(1, designCount)));
  const x = new Float64Array(nEl);
  for (let n = 0; n < nEl; n++) x[n] = passive[n] ? 1 : target;

  // Filter neighbourhoods (in grid space), built once
  const slot = new Int32Array(g.solid.length).fill(-1);
  for (let n = 0; n < nEl; n++) slot[en.elems[n]] = n;
  const R = Math.ceil(rmin);
  const nbStart = new Int32Array(nEl + 1);
  const nbIdx: number[] = [];
  const nbW: number[] = [];
  for (let n = 0; n < nEl; n++) {
    const e = en.elems[n];
    const i = e % g.nx, j = Math.floor(e / g.nx) % g.ny, k = Math.floor(e / (g.nx * g.ny));
    nbStart[n] = nbIdx.length;
    for (let dk = -R; dk <= R; dk++) for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) {
      const ii = i + di, jj = j + dj, kk = k + dk;
      if (ii < 0 || jj < 0 || kk < 0 || ii >= g.nx || jj >= g.ny || kk >= g.nz) continue;
      const m = slot[elemIndex(g, ii, jj, kk)];
      if (m < 0) continue;
      const w = rmin - Math.sqrt(di * di + dj * dj + dk * dk);
      if (w <= 0) continue;
      nbIdx.push(m); nbW.push(w);
    }
  }
  nbStart[nEl] = nbIdx.length;
  const nb = Int32Array.from(nbIdx);
  const nbw = Float64Array.from(nbW);

  const Emin = 1e-4; // void stiffness; much lower makes the iterative solver crawl
  const scale = new Float64Array(nEl);
  const dc = new Float64Array(nEl);
  const dcf = new Float64Array(nEl);
  const ue = new Float64Array(24);
  let u: Float64Array | undefined;
  let compliance = 0;
  let it = 0;
  for (; it < maxIt; it++) {
    for (let n = 0; n < nEl; n++) scale[n] = mat.E * g.h * (Emin + (1 - Emin) * Math.pow(x[n], penal));
    const sol = solve(g, Ke, en, scale, loads, { tol: 1e-3, maxIter: 25, guess: u });
    u = sol.u;
    compliance = 0;
    for (let n = 0; n < nEl; n++) {
      for (let a = 0; a < 8; a++) {
        const b = en.nodes[n * 8 + a] * 3;
        ue[3 * a] = u[b]; ue[3 * a + 1] = u[b + 1]; ue[3 * a + 2] = u[b + 2];
      }
      let ce = 0;
      for (let r = 0; r < 24; r++) {
        let s = 0;
        const row = r * 24;
        for (let c = 0; c < 24; c++) s += Ke[row + c] * ue[c];
        ce += ue[r] * s;
      }
      ce *= mat.E * g.h;
      compliance += (Emin + (1 - Emin) * Math.pow(x[n], penal)) * ce;
      dc[n] = -penal * (1 - Emin) * Math.pow(x[n], penal - 1) * ce;
    }
    // Sensitivity filter
    for (let n = 0; n < nEl; n++) {
      let s = 0, ws = 0;
      for (let t = nbStart[n]; t < nbStart[n + 1]; t++) {
        const m = nb[t];
        s += nbw[t] * x[m] * dc[m];
        ws += nbw[t];
      }
      dcf[n] = s / (Math.max(1e-3, x[n]) * ws);
    }
    // Optimality criteria with bisection on the Lagrange multiplier
    let l1 = 0, l2 = 1e9;
    const move = 0.2;
    const xnew = new Float64Array(nEl);
    while ((l2 - l1) / (l1 + l2) > 1e-4) {
      const lmid = 0.5 * (l1 + l2);
      let vol = 0;
      for (let n = 0; n < nEl; n++) {
        if (passive[n]) { xnew[n] = 1; continue; }
        const be = Math.sqrt(Math.max(0, -dcf[n]) / lmid);
        xnew[n] = Math.max(0.001, Math.max(x[n] - move, Math.min(1, Math.min(x[n] + move, x[n] * be))));
        vol += xnew[n];
      }
      if (vol > target * designCount) l1 = lmid; else l2 = lmid;
    }
    let change = 0;
    for (let n = 0; n < nEl; n++) { change = Math.max(change, Math.abs(xnew[n] - x[n])); x[n] = xnew[n]; }
    if (opts.onIteration) {
      const snap = new Float32Array(g.solid.length);
      for (let n = 0; n < nEl; n++) snap[en.elems[n]] = x[n];
      if (opts.onIteration(it + 1, snap, compliance, change) === false) { it++; break; }
    }
    if (it > 8 && change < 0.01) { it++; break; }
  }
  const density = new Float32Array(g.solid.length);
  for (let n = 0; n < nEl; n++) density[en.elems[n]] = x[n];
  return { density, compliance, iterations: it };
}
