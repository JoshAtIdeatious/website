// Results on the real part: the stress test solves on cubes, then its answers are read back onto the part's
// own surface (finely subdivided), so colours are smooth and follow the true shape instead of cube steps.

import type { Grid } from "./fe.ts";
import { nodeIndex } from "./fe.ts";

export interface SurfaceMesh {
  positions: Float32Array; // xyz per vertex, world mm
  normals: Float32Array;
  index: Uint32Array;
}

/** Join a triangle soup into an indexed mesh (shared corners become one vertex), with smooth normals. */
export function weldSoup(tris: Float32Array): SurfaceMesh {
  const q = (v: number) => Math.round(v * 1e4);
  const ids = new Map<string, number>();
  const pos: number[] = [];
  const index = new Uint32Array(tris.length / 3);
  for (let i = 0; i < index.length; i++) {
    const o = i * 3;
    const k = `${q(tris[o])},${q(tris[o + 1])},${q(tris[o + 2])}`;
    let id = ids.get(k);
    if (id === undefined) { id = pos.length / 3; ids.set(k, id); pos.push(tris[o], tris[o + 1], tris[o + 2]); }
    index[i] = id;
  }
  const positions = Float32Array.from(pos);
  return { positions, normals: vertexNormals(positions, index), index };
}

export function vertexNormals(p: Float32Array, index: Uint32Array): Float32Array {
  const n = new Float32Array(p.length);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; // area-weighted
    for (const v of [a, b, c]) { n[v] += nx; n[v + 1] += ny; n[v + 2] += nz; }
  }
  for (let v = 0; v < n.length; v += 3) {
    const l = Math.hypot(n[v], n[v + 1], n[v + 2]) || 1;
    n[v] /= l; n[v + 1] /= l; n[v + 2] /= l;
  }
  return n;
}

/**
 * Split long edges until none is longer than `maxLen` (or the triangle budget is reached). Every triangle that
 * shares a split edge is split along it too, so the surface stays watertight when it's bent by the results.
 */
export function refineMesh(m: SurfaceMesh, maxLen: number, maxTris = 600_000): SurfaceMesh {
  const pos: number[] = Array.from(m.positions);
  const nrm: number[] = Array.from(m.normals);
  let idx: Uint32Array = m.index;
  const max2 = maxLen * maxLen;
  const len2 = (a: number, b: number) => {
    const dx = pos[a * 3] - pos[b * 3], dy = pos[a * 3 + 1] - pos[b * 3 + 1], dz = pos[a * 3 + 2] - pos[b * 3 + 2];
    return dx * dx + dy * dy + dz * dz;
  };
  for (let round = 0; round < 14; round++) {
    const nv = pos.length / 3;
    const key = (a: number, b: number) => (a < b ? a * nv + b : b * nv + a);
    const mid = new Map<number, number>();
    let extra = 0;
    for (let t = 0; t < idx.length; t += 3) {
      let marked = 0;
      for (let e = 0; e < 3; e++) {
        const a = idx[t + e], b = idx[t + ((e + 1) % 3)];
        if (len2(a, b) > max2) { marked++; if (!mid.has(key(a, b))) mid.set(key(a, b), -1); }
      }
      extra += marked;
    }
    if (!mid.size) break;
    if (idx.length / 3 + extra > maxTris) break; // over budget: keep what we have
    for (const k of mid.keys()) {
      const a = Math.floor(k / nv), b = k - a * nv;
      const v = pos.length / 3;
      pos.push((pos[a * 3] + pos[b * 3]) / 2, (pos[a * 3 + 1] + pos[b * 3 + 1]) / 2, (pos[a * 3 + 2] + pos[b * 3 + 2]) / 2);
      let nx = nrm[a * 3] + nrm[b * 3], ny = nrm[a * 3 + 1] + nrm[b * 3 + 1], nz = nrm[a * 3 + 2] + nrm[b * 3 + 2];
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      nrm.push(nx, ny, nz);
      mid.set(k, v);
    }
    const out: number[] = [];
    for (let t = 0; t < idx.length; t += 3) {
      const v = [idx[t], idx[t + 1], idx[t + 2]];
      const ms = [0, 1, 2].map((e) => mid.get(key(v[e], v[(e + 1) % 3])) ?? -1);
      const count = (ms[0] >= 0 ? 1 : 0) + (ms[1] >= 0 ? 1 : 0) + (ms[2] >= 0 ? 1 : 0);
      if (count === 0) { out.push(v[0], v[1], v[2]); continue; }
      if (count === 3) {
        const [m0, m1, m2] = ms; // m0 on v0-v1, m1 on v1-v2, m2 on v2-v0
        out.push(v[0], m0, m2, m0, v[1], m1, m2, m1, v[2], m0, m1, m2);
        continue;
      }
      // Rotate so the pattern starts at edge 0
      let r = 0;
      if (count === 1) r = ms.findIndex((x) => x >= 0);
      else r = ms.findIndex((x) => x < 0) === 0 ? 1 : ms.findIndex((x) => x < 0) === 1 ? 2 : 0; // first marked edge after the unmarked one
      const a = v[r], b = v[(r + 1) % 3], c = v[(r + 2) % 3];
      const mab = ms[r], mbc = ms[(r + 1) % 3];
      if (count === 1) out.push(a, mab, c, mab, b, c);
      else out.push(a, mab, c, mab, b, mbc, mab, mbc, c); // edges ab and bc split, ca kept
    }
    idx = Uint32Array.from(out);
  }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nrm), index: idx };
}

/**
 * Read a per-node value (or 3-vector) of the cube grid at points, blending the 8 surrounding nodes. Nodes that
 * aren't part of any solid cube don't count, so values near the surface aren't dragged towards zero.
 */
export function sampleNodal(g: Grid, used: Uint8Array, values: ArrayLike<number>, width: number, points: Float32Array): Float32Array {
  const np = points.length / 3;
  const out = new Float32Array(np * width);
  const acc = new Float64Array(width);
  for (let p = 0; p < np; p++) {
    const gx = (points[p * 3] - g.origin[0]) / g.h, gy = (points[p * 3 + 1] - g.origin[1]) / g.h, gz = (points[p * 3 + 2] - g.origin[2]) / g.h;
    let done = false;
    // Look further out only when nothing is near (a thin detail the cubes missed), so every point gets a value
    for (let reach = 0; reach <= 10 && !done; reach = reach < 2 ? reach + 1 : reach + 2) {
      const i0 = Math.min(g.nx - 1, Math.max(0, Math.floor(gx))), j0 = Math.min(g.ny - 1, Math.max(0, Math.floor(gy))), k0 = Math.min(g.nz - 1, Math.max(0, Math.floor(gz)));
      acc.fill(0);
      let wsum = 0;
      for (let k = k0 - reach; k <= k0 + 1 + reach; k++) {
        if (k < 0 || k > g.nz) continue;
        for (let j = j0 - reach; j <= j0 + 1 + reach; j++) {
          if (j < 0 || j > g.ny) continue;
          for (let i = i0 - reach; i <= i0 + 1 + reach; i++) {
            if (i < 0 || i > g.nx) continue;
            const n = nodeIndex(g, i, j, k);
            if (!used[n]) continue;
            // Trilinear weight inside the cell; beyond it, fall off with distance
            const w = reach === 0
              ? Math.max(0, 1 - Math.abs(gx - i)) * Math.max(0, 1 - Math.abs(gy - j)) * Math.max(0, 1 - Math.abs(gz - k)) + 1e-9
              : 1 / (1e-6 + (gx - i) ** 2 + (gy - j) ** 2 + (gz - k) ** 2);
            wsum += w;
            for (let d = 0; d < width; d++) acc[d] += w * values[n * width + d];
          }
        }
      }
      if (wsum > 0) {
        for (let d = 0; d < width; d++) out[p * width + d] = acc[d] / wsum;
        done = true;
      }
    }
  }
  return out;
}

/** The cube densities on a grid `f` times finer (blended between cube centres), for a smoother generated surface. */
export function upsampleDensity(g: Grid, density: Float32Array, f: number): { grid: Grid; density: Float32Array } {
  const nx = g.nx * f, ny = g.ny * f, nz = g.nz * f;
  const grid: Grid = { nx, ny, nz, h: g.h / f, origin: g.origin, solid: new Uint8Array(nx * ny * nz) };
  const out = new Float32Array(nx * ny * nz);
  const at = (i: number, j: number, k: number) =>
    i < 0 || j < 0 || k < 0 || i >= g.nx || j >= g.ny || k >= g.nz ? 0 : density[i + g.nx * (j + g.ny * k)];
  for (let k = 0; k < nz; k++) {
    const z = (k + 0.5) / f - 0.5, k0 = Math.floor(z), tz = z - k0;
    for (let j = 0; j < ny; j++) {
      const y = (j + 0.5) / f - 0.5, j0 = Math.floor(y), ty = y - j0;
      for (let i = 0; i < nx; i++) {
        const x = (i + 0.5) / f - 0.5, i0 = Math.floor(x), tx = x - i0;
        // Outside the part the field is empty: only blend inside cubes of the original part
        const ci = Math.floor(i / f), cj = Math.floor(j / f), ck = Math.floor(k / f);
        if (!g.solid[ci + g.nx * (cj + g.ny * ck)]) continue;
        let v = 0;
        for (let c = 0; c < 8; c++) {
          const di = c & 1, dj = (c >> 1) & 1, dk = (c >> 2) & 1;
          v += (di ? tx : 1 - tx) * (dj ? ty : 1 - ty) * (dk ? tz : 1 - tz) * at(i0 + di, j0 + dj, k0 + dk);
        }
        // Never thin out a kept cube (a one-cube strut would blend away): it stays at least just over half
        const own = density[ci + g.nx * (cj + g.ny * ck)];
        if (own >= 0.5) v = Math.max(v, 0.52);
        const e = i + nx * (j + ny * k);
        out[e] = v;
        grid.solid[e] = 1;
      }
    }
  }
  return { grid, density: out };
}
