// Turning a part's triangle mesh into a voxel grid, marking faces on it, and turning grids back into surfaces.
// Pure TypeScript (no DOM), shared by the simulation worker and the tests.

import type { Grid } from "./fe.ts";
import { elemIndex, nodeCount, nodeIndex } from "./fe.ts";

/** Volume enclosed by a closed triangle soup (mm³), from the divergence theorem. */
export function meshVolume(tris: Float32Array): number {
  let v = 0;
  for (let t = 0; t < tris.length; t += 9) {
    const ax = tris[t], ay = tris[t + 1], az = tris[t + 2];
    const bx = tris[t + 3], by = tris[t + 4], bz = tris[t + 5];
    const cx = tris[t + 6], cy = tris[t + 7], cz = tris[t + 8];
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return Math.abs(v) / 6;
}

export interface Bounds { min: [number, number, number]; max: [number, number, number] }

export function meshBounds(tris: Float32Array): Bounds {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tris.length; i += 3) for (let d = 0; d < 3; d++) {
    const v = tris[i + d];
    if (v < min[d]) min[d] = v;
    if (v > max[d]) max[d] = v;
  }
  return { min, max };
}

/**
 * Fill a grid of cubes of side `h` with the inside of a closed mesh: for each column of cubes a ray is
 * cast along Z, and cubes whose centres lie between an odd number of crossings are solid.
 */
export function voxelize(tris: Float32Array, h: number, pad = 0): Grid {
  return voxelizeWhole(tris, h, pad);
}

function voxelizeWhole(tris: Float32Array, h: number, pad = 0): Grid {
  const b = meshBounds(tris);
  const origin: [number, number, number] = [b.min[0] - pad * h, b.min[1] - pad * h, b.min[2] - pad * h];
  const nx = Math.max(1, Math.ceil((b.max[0] - origin[0]) / h - 1e-6) + pad);
  const ny = Math.max(1, Math.ceil((b.max[1] - origin[1]) / h - 1e-6) + pad);
  const nz = Math.max(1, Math.ceil((b.max[2] - origin[2]) / h - 1e-6) + pad);
  const solid = new Uint8Array(nx * ny * nz);
  const cols: number[][] = Array.from({ length: nx * ny }, () => []);
  // Column centres are nudged off the exact half-cube so rays don't run along mesh edges.
  const ox = origin[0] + h * 0.5013, oy = origin[1] + h * 0.4987;
  for (let t = 0; t < tris.length; t += 9) {
    const ax = tris[t], ay = tris[t + 1], az = tris[t + 2];
    const bx = tris[t + 3], by = tris[t + 4], bz = tris[t + 5];
    const cx = tris[t + 6], cy = tris[t + 7], cz = tris[t + 8];
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(det) < 1e-14) continue; // edge-on to the ray
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - ox) / h));
    const i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - ox) / h));
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - oy) / h));
    const j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - oy) / h));
    for (let j = j0; j <= j1; j++) {
      const py = oy + j * h;
      for (let i = i0; i <= i1; i++) {
        const px = ox + i * h;
        const l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / det;
        const l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 < 0 || l2 < 0 || l3 < 0) continue;
        cols[i + nx * j].push(l1 * az + l2 * bz + l3 * cz);
      }
    }
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const zs = cols[i + nx * j];
    if (zs.length < 2) continue;
    zs.sort((a, b) => a - b);
    for (let p = 0; p + 1 < zs.length; p += 2) {
      const k0 = Math.max(0, Math.ceil((zs[p] - origin[2]) / h - 0.5));
      const k1 = Math.min(nz - 1, Math.floor((zs[p + 1] - origin[2]) / h - 0.5));
      for (let k = k0; k <= k1; k++) solid[elemIndex({ nx, ny } as Grid, i, j, k)] = 1;
    }
  }
  return { nx, ny, nz, h, origin, solid };
}

/** Cubes less full than this are left out of a part-filled grid (very soft cubes slow the solver for no gain). */
export const MIN_FILL = 0.05;

/**
 * Like `voxelize`, but each cube also knows how much of it lies inside the part (`fill`, 0 to 1), so cubes cut
 * by the surface count for their real share instead of all or nothing. `sub` × `sub` rays are cast down each
 * column of cubes; along the rays the share is exact.
 */
export function voxelizeFill(tris: Float32Array, h: number, sub = 8): Grid {
  const b = meshBounds(tris);
  const origin: [number, number, number] = [b.min[0], b.min[1], b.min[2]];
  const nx = Math.max(1, Math.ceil((b.max[0] - origin[0]) / h - 1e-6));
  const ny = Math.max(1, Math.ceil((b.max[1] - origin[1]) / h - 1e-6));
  const nz = Math.max(1, Math.ceil((b.max[2] - origin[2]) / h - 1e-6));
  const sx = nx * sub, sy = ny * sub, hs = h / sub;
  const cols: number[][] = Array.from({ length: sx * sy }, () => []);
  // Ray positions are nudged off the exact centres so rays don't run along mesh edges.
  const ox = origin[0] + hs * 0.5013, oy = origin[1] + hs * 0.4987;
  for (let t = 0; t < tris.length; t += 9) {
    const ax = tris[t], ay = tris[t + 1], az = tris[t + 2];
    const bx = tris[t + 3], by = tris[t + 4], bz = tris[t + 5];
    const cx = tris[t + 6], cy = tris[t + 7], cz = tris[t + 8];
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(det) < 1e-14) continue; // edge-on to the rays
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - ox) / hs));
    const i1 = Math.min(sx - 1, Math.floor((Math.max(ax, bx, cx) - ox) / hs));
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - oy) / hs));
    const j1 = Math.min(sy - 1, Math.floor((Math.max(ay, by, cy) - oy) / hs));
    for (let j = j0; j <= j1; j++) {
      const py = oy + j * hs;
      for (let i = i0; i <= i1; i++) {
        const px = ox + i * hs;
        const l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / det;
        const l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 < 0 || l2 < 0 || l3 < 0) continue;
        cols[i + sx * j].push(l1 * az + l2 * bz + l3 * cz);
      }
    }
  }
  const fill = new Float32Array(nx * ny * nz);
  const share = 1 / (sub * sub * h);
  for (let j = 0; j < sy; j++) for (let i = 0; i < sx; i++) {
    const zs = cols[i + sx * j];
    if (zs.length < 2) continue;
    zs.sort((a, b) => a - b);
    const ci = Math.floor(i / sub), cj = Math.floor(j / sub);
    for (let p = 0; p + 1 < zs.length; p += 2) {
      const z0 = zs[p] - origin[2], z1 = zs[p + 1] - origin[2];
      const k0 = Math.max(0, Math.floor(z0 / h)), k1 = Math.min(nz - 1, Math.floor(z1 / h));
      for (let k = k0; k <= k1; k++) {
        const len = Math.min(z1, (k + 1) * h) - Math.max(z0, k * h);
        if (len > 0) fill[ci + nx * (cj + ny * k)] += len * share;
      }
    }
  }
  const solid = new Uint8Array(nx * ny * nz);
  for (let e = 0; e < fill.length; e++) {
    if (fill[e] >= MIN_FILL) { solid[e] = 1; if (fill[e] > 1) fill[e] = 1; } else fill[e] = 0;
  }
  return { nx, ny, nz, h, origin, solid, fill };
}

/**
 * Choose a cube size giving roughly `target` solid cubes, then voxelise. With `partFilled`, cubes cut by the
 * surface carry their real share of material (used by stress tests, where it makes stiffness much more accurate).
 */
export function voxelizeTarget(tris: Float32Array, target: number, partFilled = false): Grid {
  const voxelize = partFilled ? (t: Float32Array, hh: number) => voxelizeFill(t, hh) : voxelizeWhole;
  const vol = meshVolume(tris);
  const b = meshBounds(tris);
  const size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  let h = Math.cbrt(Math.max(vol, 1e-9) / target);
  h = Math.max(h, size / 400); // keep the grid a sensible size for very thin, spread-out parts
  // The solver works over every point of the grid's box, so cap the box too (memory, for hollow or spread-out parts)
  const boxVol = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
  const minH = Math.max(size / 400, Math.cbrt(boxVol / 2e6));
  h = Math.max(h, minH);
  let g = voxelize(tris, h);
  // Thin parts can lose too much: refine once if fewer than half the cubes we wanted came out.
  const count = countSolid(g);
  if (count < target * 0.5 && h > minH) g = voxelize(tris, Math.max(minH, h * Math.cbrt(count / target)));
  return g;
}

export function countSolid(g: Grid): number {
  let c = 0;
  for (let e = 0; e < g.solid.length; e++) c += g.solid[e];
  return c;
}

/** Nodes that belong to at least one solid cube. */
export function usedNodes(g: Grid): Uint8Array {
  const used = new Uint8Array(nodeCount(g));
  for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    if (!g.solid[elemIndex(g, i, j, k)]) continue;
    for (let dk = 0; dk < 2; dk++) for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) used[nodeIndex(g, i + di, j + dj, k + dk)] = 1;
  }
  return used;
}

function pointTriangleDist2(px: number, py: number, pz: number, t: Float32Array, o: number): number {
  // Ericson, Real-Time Collision Detection 5.1.5
  const ax = t[o], ay = t[o + 1], az = t[o + 2];
  const abx = t[o + 3] - ax, aby = t[o + 4] - ay, abz = t[o + 5] - az;
  const acx = t[o + 6] - ax, acy = t[o + 7] - ay, acz = t[o + 8] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  let qx: number, qy: number, qz: number;
  if (d1 <= 0 && d2 <= 0) { qx = ax; qy = ay; qz = az; }
  else {
    const bpx = px - t[o + 3], bpy = py - t[o + 4], bpz = pz - t[o + 5];
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    const cpx = px - t[o + 6], cpy = py - t[o + 7], cpz = pz - t[o + 8];
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) { qx = t[o + 3]; qy = t[o + 4]; qz = t[o + 5]; }
    else if (d6 >= 0 && d5 <= d6) { qx = t[o + 6]; qy = t[o + 7]; qz = t[o + 8]; }
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); qx = ax + v * abx; qy = ay + v * aby; qz = az + v * abz; }
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); qx = ax + w * acx; qy = ay + w * acy; qz = az + w * acz; }
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
      qx = t[o + 3] + w * (t[o + 6] - t[o + 3]); qy = t[o + 4] + w * (t[o + 7] - t[o + 4]); qz = t[o + 5] + w * (t[o + 8] - t[o + 5]);
    } else {
      const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
      qx = ax + abx * v + acx * w; qy = ay + aby * v + acy * w; qz = az + abz * v + acz * w;
    }
  }
  return (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
}

/**
 * Grid nodes on a picked face: nodes of solid cubes within `reach` cube sizes of the face's triangles.
 * Widens the reach if nothing was close enough (a face thinner than one cube).
 */
export function nodesNearFace(g: Grid, used: Uint8Array, faceTris: Float32Array, reach = 0.75): Int32Array {
  const fb = meshBounds(faceTris);
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = reach * g.h * (1 + attempt);
    const r2 = r * r;
    const lo = (d: number) => Math.max(0, Math.floor((fb.min[d] - r - g.origin[d]) / g.h));
    const hi = (d: number, n: number) => Math.min(n, Math.ceil((fb.max[d] + r - g.origin[d]) / g.h));
    const out: number[] = [];
    const nt = faceTris.length / 9;
    for (let k = lo(2); k <= hi(2, g.nz); k++) for (let j = lo(1); j <= hi(1, g.ny); j++) for (let i = lo(0); i <= hi(0, g.nx); i++) {
      const n = nodeIndex(g, i, j, k);
      if (!used[n]) continue;
      const px = g.origin[0] + i * g.h, py = g.origin[1] + j * g.h, pz = g.origin[2] + k * g.h;
      for (let t = 0; t < nt; t++) {
        const o = t * 9;
        // quick reject on the triangle's bounding box
        if (px < Math.min(faceTris[o], faceTris[o + 3], faceTris[o + 6]) - r || px > Math.max(faceTris[o], faceTris[o + 3], faceTris[o + 6]) + r) continue;
        if (py < Math.min(faceTris[o + 1], faceTris[o + 4], faceTris[o + 7]) - r || py > Math.max(faceTris[o + 1], faceTris[o + 4], faceTris[o + 7]) + r) continue;
        if (pz < Math.min(faceTris[o + 2], faceTris[o + 5], faceTris[o + 8]) - r || pz > Math.max(faceTris[o + 2], faceTris[o + 5], faceTris[o + 8]) + r) continue;
        if (pointTriangleDist2(px, py, pz, faceTris, o) <= r2) { out.push(n); break; }
      }
    }
    if (out.length) return Int32Array.from(out);
  }
  return new Int32Array(0);
}

/**
 * The connected, smoothly-joined patch of triangles around triangle `seed`: neighbours that share an edge
 * and bend by less than `maxBend` degrees. A flat face stops at its sharp edges; a cylinder's curved face
 * is taken whole, like picking a face in a CAD program.
 */
export function facePatch(tris: Float32Array, seed: number, maxBend = 25): Float32Array {
  return new FaceIndex(tris).patch(seed, maxBend).tris;
}

/**
 * Triangle neighbours of a part, built once so picking (and the hover preview while picking) is instant.
 * A "face" is the patch of triangles reachable from a seed without crossing a fold sharper than `maxBend`.
 */
export class FaceIndex {
  readonly count: number;
  readonly tris: Float32Array;
  private normals: Float32Array;
  private adj: Int32Array; // 3 neighbours per triangle (-1 = none or more than one)

  constructor(tris: Float32Array) {
    this.tris = tris;
    const nt = (this.count = tris.length / 9);
    const q = (v: number) => Math.round(v * 1e3);
    const vkey = (o: number) => `${q(tris[o])},${q(tris[o + 1])},${q(tris[o + 2])}`;
    const ids = new Map<string, number>();
    const vid = new Int32Array(nt * 3);
    for (let i = 0; i < nt * 3; i++) {
      const k = vkey(i * 3);
      let id = ids.get(k);
      if (id === undefined) { id = ids.size; ids.set(k, id); }
      vid[i] = id;
    }
    const nvert = ids.size;
    this.normals = new Float32Array(nt * 3);
    for (let t = 0; t < nt; t++) {
      const o = t * 9;
      const ux = tris[o + 3] - tris[o], uy = tris[o + 4] - tris[o + 1], uz = tris[o + 5] - tris[o + 2];
      const vx = tris[o + 6] - tris[o], vy = tris[o + 7] - tris[o + 1], vz = tris[o + 8] - tris[o + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      this.normals[t * 3] = nx / l; this.normals[t * 3 + 1] = ny / l; this.normals[t * 3 + 2] = nz / l;
    }
    const first = new Map<number, number>(); // edge → first triangle edge slot (t*3+e), or -2 when shared by 3+
    this.adj = new Int32Array(nt * 3).fill(-1);
    for (let t = 0; t < nt; t++) for (let e = 0; e < 3; e++) {
      const a = vid[t * 3 + e], b = vid[t * 3 + ((e + 1) % 3)];
      if (a === b) continue;
      const key = a < b ? a * nvert + b : b * nvert + a;
      const f = first.get(key);
      if (f === undefined) first.set(key, t * 3 + e);
      else if (f >= 0) {
        const u = (f / 3) | 0;
        this.adj[t * 3 + e] = u;
        this.adj[f] = t;
        first.set(key, -2 - f); // remember it's paired
      }
    }
  }

  /** Triangles of the face around `seed`: their indices, and their corners as a soup. */
  patch(seed: number, maxBend = 25): { ids: Int32Array; tris: Float32Array } {
    const nt = this.count, N = this.normals, adj = this.adj;
    if (seed < 0 || seed >= nt) return { ids: new Int32Array(0), tris: new Float32Array(0) };
    const cosMax = Math.cos((maxBend * Math.PI) / 180);
    const seen = new Uint8Array(nt);
    const stack = [seed];
    seen[seed] = 1;
    const out: number[] = [];
    while (stack.length) {
      const t = stack.pop()!;
      out.push(t);
      for (let e = 0; e < 3; e++) {
        const u = adj[t * 3 + e];
        if (u < 0 || seen[u]) continue;
        const c = N[t * 3] * N[u * 3] + N[t * 3 + 1] * N[u * 3 + 1] + N[t * 3 + 2] * N[u * 3 + 2];
        if (c < cosMax) continue;
        seen[u] = 1;
        stack.push(u);
      }
    }
    out.sort((a, b) => a - b);
    const ids = Int32Array.from(out);
    const res = new Float32Array(out.length * 9);
    out.forEach((t, i) => res.set(this.tris.subarray(t * 9, t * 9 + 9), i * 9));
    return { ids, tris: res };
  }
}

/** Outline of a triangle patch: the edges used by only one of its triangles (pairs of points, for line drawing). */
export function patchOutline(tris: Float32Array): Float32Array {
  const q = (v: number) => Math.round(v * 1e3);
  const vkey = (o: number) => `${q(tris[o])},${q(tris[o + 1])},${q(tris[o + 2])}`;
  const count = new Map<string, { n: number; a: number; b: number }>();
  for (let o = 0; o < tris.length; o += 9) {
    const ks = [vkey(o), vkey(o + 3), vkey(o + 6)];
    for (let e = 0; e < 3; e++) {
      const ka = ks[e], kb = ks[(e + 1) % 3];
      if (ka === kb) continue;
      const key = ka < kb ? ka + "|" + kb : kb + "|" + ka;
      const c = count.get(key);
      if (c) c.n++; else count.set(key, { n: 1, a: o + e * 3, b: o + ((e + 1) % 3) * 3 });
    }
  }
  const out: number[] = [];
  for (const c of count.values()) if (c.n === 1) out.push(tris[c.a], tris[c.a + 1], tris[c.a + 2], tris[c.b], tris[c.b + 1], tris[c.b + 2]);
  return Float32Array.from(out);
}

/** The triangle of a soup closest to a point (for turning a click into a face). */
export function nearestTriangle(tris: Float32Array, p: [number, number, number]): number {
  let best = -1, bestD = Infinity;
  for (let t = 0; t < tris.length / 9; t++) {
    const d = pointTriangleDist2(p[0], p[1], p[2], tris, t * 9);
    if (d < bestD) { bestD = d; best = t; }
  }
  return best;
}

/**
 * The outer faces of the solid cubes, as triangles for display. Each vertex carries its grid node
 * (so results can move it by that node's displacement).
 */
export function boundaryFaces(g: Grid): { positions: Float32Array; nodes: Int32Array } {
  const pos: number[] = [];
  const nodes: number[] = [];
  const solidAt = (i: number, j: number, k: number) => i >= 0 && j >= 0 && k >= 0 && i < g.nx && j < g.ny && k < g.nz && g.solid[elemIndex(g, i, j, k)] === 1;
  // For each of the 6 directions: neighbour offset and the face's 4 corners (as cube corner offsets), outward winding.
  const FACES: { d: [number, number, number]; c: [number, number, number][] }[] = [
    { d: [-1, 0, 0], c: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
    { d: [1, 0, 0], c: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
    { d: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
    { d: [0, 1, 0], c: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
    { d: [0, 0, -1], c: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },
    { d: [0, 0, 1], c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  ];
  for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    if (!g.solid[elemIndex(g, i, j, k)]) continue;
    for (const f of FACES) {
      if (solidAt(i + f.d[0], j + f.d[1], k + f.d[2])) continue;
      const corner = f.c.map(([a, b, c]) => [i + a, j + b, k + c]);
      for (const idx of [0, 1, 2, 0, 2, 3]) {
        const [ci, cj, ck] = corner[idx];
        pos.push(g.origin[0] + ci * g.h, g.origin[1] + cj * g.h, g.origin[2] + ck * g.h);
        nodes.push(nodeIndex(g, ci, cj, ck));
      }
    }
  }
  return { positions: Float32Array.from(pos), nodes: Int32Array.from(nodes) };
}

/** Average an element value onto the grid nodes (for smooth colouring of results). */
export function elementToNodes(g: Grid, elems: Int32Array, values: ArrayLike<number>): Float32Array {
  const sum = new Float32Array(nodeCount(g));
  const cnt = new Uint8Array(nodeCount(g));
  for (let n = 0; n < elems.length; n++) {
    const e = elems[n];
    const i = e % g.nx, j = Math.floor(e / g.nx) % g.ny, k = Math.floor(e / (g.nx * g.ny));
    for (let dk = 0; dk < 2; dk++) for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
      const node = nodeIndex(g, i + di, j + dj, k + dk);
      sum[node] += values[n];
      cnt[node]++;
    }
  }
  for (let i = 0; i < sum.length; i++) if (cnt[i]) sum[i] /= cnt[i];
  return sum;
}

/**
 * A smooth closed surface through density 0.5 of a voxel density field (naive surface nets on the cube
 * centres, then a few passes of volume-preserving smoothing). Returns a world-space triangle soup.
 */
export function densitySurface(g: Grid, density: Float32Array, iso = 0.5, smoothPasses = 6): Float32Array {
  // Sample points are cube centres, with a ring of empty samples around so the surface closes.
  const sx = g.nx + 2, sy = g.ny + 2, sz = g.nz + 2;
  const val = new Float32Array(sx * sy * sz);
  for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    val[(i + 1) + sx * ((j + 1) + sy * (k + 1))] = density[elemIndex(g, i, j, k)];
  }
  const S = (i: number, j: number, k: number) => val[i + sx * (j + sy * k)];
  // One vertex per sample cell (between 8 samples) that the surface passes through
  const cx = sx - 1, cy = sy - 1, cz = sz - 1;
  const vid = new Int32Array(cx * cy * cz).fill(-1);
  const verts: number[] = [];
  for (let k = 0; k < cz; k++) for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) {
    let inside = 0;
    const v: number[] = [];
    for (let c = 0; c < 8; c++) {
      const s = S(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1));
      v.push(s);
      if (s >= iso) inside++;
    }
    if (inside === 0 || inside === 8) continue;
    // Average of the points where the cell's 12 edges cross the iso level
    let ax = 0, ay = 0, az = 0, n = 0;
    for (let a = 0; a < 8; a++) for (const bit of [1, 2, 4]) {
      const b = a | bit;
      if (b === a) continue;
      const va = v[a], vb = v[b];
      if ((va >= iso) === (vb >= iso)) continue;
      const t = (iso - va) / (vb - va);
      const pa = [a & 1, (a >> 1) & 1, (a >> 2) & 1], pb = [b & 1, (b >> 1) & 1, (b >> 2) & 1];
      ax += pa[0] + t * (pb[0] - pa[0]); ay += pa[1] + t * (pb[1] - pa[1]); az += pa[2] + t * (pb[2] - pa[2]);
      n++;
    }
    vid[i + cx * (j + cy * k)] = verts.length / 3;
    // Sample (i, j, k) of the padded grid is the centre of cube (i-1, j-1, k-1)
    verts.push(g.origin[0] + (i - 0.5 + ax / n) * g.h, g.origin[1] + (j - 0.5 + ay / n) * g.h, g.origin[2] + (k - 0.5 + az / n) * g.h);
  }
  // Quads across every sample edge where the field crosses the level
  const quads: number[] = [];
  const cell = (i: number, j: number, k: number) => vid[i + cx * (j + cy * k)];
  for (let k = 0; k < sz; k++) for (let j = 0; j < sy; j++) for (let i = 0; i < sx; i++) {
    const a = S(i, j, k) >= iso;
    // +x edge: cells sharing it are (i, j-1..j, k-1..k)
    if (j >= 1 && k >= 1 && j < sy - 1 && k < sz - 1 && i + 1 < sx && a !== (S(i + 1, j, k) >= iso)) {
      const q = [cell(i, j - 1, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i, j - 1, k)];
      pushQuad(quads, q, a);
    }
    if (i >= 1 && k >= 1 && i < sx - 1 && k < sz - 1 && j + 1 < sy && a !== (S(i, j + 1, k) >= iso)) {
      const q = [cell(i - 1, j, k - 1), cell(i - 1, j, k), cell(i, j, k), cell(i, j, k - 1)];
      pushQuad(quads, q, a);
    }
    if (i >= 1 && j >= 1 && i < sx - 1 && j < sy - 1 && k + 1 < sz && a !== (S(i, j, k + 1) >= iso)) {
      const q = [cell(i - 1, j - 1, k), cell(i, j - 1, k), cell(i, j, k), cell(i - 1, j, k)];
      pushQuad(quads, q, a);
    }
  }
  const P = Float64Array.from(verts);
  // Taubin smoothing (shrink, then inflate) so the voxel steps melt into a smooth shape without losing volume
  const nv = P.length / 3;
  const nbrs: Set<number>[] = Array.from({ length: nv }, () => new Set());
  for (let q = 0; q < quads.length; q += 4) for (let e = 0; e < 4; e++) {
    const a = quads[q + e], b = quads[q + ((e + 1) % 4)];
    nbrs[a].add(b); nbrs[b].add(a);
  }
  const tmp = new Float64Array(P.length);
  for (let pass = 0; pass < smoothPasses * 2; pass++) {
    const lambda = pass % 2 === 0 ? 0.5 : -0.53;
    for (let v = 0; v < nv; v++) {
      const nb = nbrs[v];
      if (!nb.size) { tmp[v * 3] = P[v * 3]; tmp[v * 3 + 1] = P[v * 3 + 1]; tmp[v * 3 + 2] = P[v * 3 + 2]; continue; }
      let mx = 0, my = 0, mz = 0;
      for (const u of nb) { mx += P[u * 3]; my += P[u * 3 + 1]; mz += P[u * 3 + 2]; }
      mx /= nb.size; my /= nb.size; mz /= nb.size;
      tmp[v * 3] = P[v * 3] + lambda * (mx - P[v * 3]);
      tmp[v * 3 + 1] = P[v * 3 + 1] + lambda * (my - P[v * 3 + 1]);
      tmp[v * 3 + 2] = P[v * 3 + 2] + lambda * (mz - P[v * 3 + 2]);
    }
    P.set(tmp);
  }
  const out = new Float32Array((quads.length / 4) * 18);
  let o = 0;
  for (let q = 0; q < quads.length; q += 4) {
    for (const idx of [0, 1, 2, 0, 2, 3]) {
      const v = quads[q + idx];
      out[o++] = P[v * 3]; out[o++] = P[v * 3 + 1]; out[o++] = P[v * 3 + 2];
    }
  }
  return out;
}

function pushQuad(out: number[], q: number[], insideFirst: boolean) {
  if (q.some((v) => v === undefined || v < 0)) return;
  if (insideFirst) out.push(q[0], q[1], q[2], q[3]);
  else out.push(q[3], q[2], q[1], q[0]);
}
