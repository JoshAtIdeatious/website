// A stress test from start to finish, with no browser needed: the worker runs this, and so do the tests.
// Besides the results it returns the "workings": every number that went in and came out, so the panel can
// show how the answer was reached.

import type { Criterion, Grid, Loads, Material, StaticResult } from "./fe.ts";
import { elemIndex, governing, MIN_STRESS_WEIGHT, nodeCount, nodeIndex, percentile, principalStresses, staticAnalysis, vonMisesOf } from "./fe.ts";
import { countSolid, meshBounds, meshVolume, nodesNearFace, usedNodes, voxelizeTarget } from "./voxel.ts";
import { refineMesh, sampleNodal, weldSoup } from "./surface.ts";
import type { SurfaceMesh } from "./surface.ts";
import type { Load, Support } from "./protocol.ts";

/** Share of cubes at or below the "typical peak" stress: the top 0.5% are left out as possible spikes. */
export const PEAK_SHARE = 0.995;
/**
 * Cubes this close to a held face (in cube layers) are left out of the "away from held faces" peak. The coarser
 * check grid has cubes about 1.6 times the size, so it leaves out 2 layers: the same distance.
 */
export const HELD_LAYERS = 3;
const HELD_LAYERS_COARSE = 2;
/** Grid points within this many cube sizes of a held face are fixed: just over half picks the one nearest layer. */
export const HELD_REACH = 0.55;

export interface LoadWorkings {
  force: [number, number, number]; // N, as asked
  magnitude: number; // N
  area: number; // mm², of the picked face
  nodes: number; // grid points the force is shared between
  wraps: boolean; // the face curls round (a hole's wall, a pin or a whole cylinder)
}

export interface StressPoint {
  value: number; // MPa, the governing stress here
  position: [number, number, number]; // mm, world
  tensor: [number, number, number, number, number, number]; // xx yy zz yz xz xy, MPa
  principal: [number, number, number]; // MPa, largest first
  vonMises: number; // MPa
}

/** Everything a reader needs to check the answer by hand. */
export interface Workings {
  material: Material;
  criterion: Criterion;
  grid: { h: number; nx: number; ny: number; nz: number; cubes: number; points: number; unknowns: number; partVolume: number; gridVolume: number };
  heldPoints: number;
  heldFaces: number;
  heldWraps: number; // how many held faces curl round (holes, pins)
  heldLayers: number; // cube layers next to held faces left out of the "away from held faces" peak
  loads: LoadWorkings[];
  solver: { iterations: number; tolerance: number; converged: boolean };
  checks: StaticResult["checks"];
  stress: {
    typicalPeak: StressPoint; // the 99.5% level
    max: StressPoint; // the single highest cube anywhere
    maxAwayFromHeld: StressPoint | null; // the highest cube not next to a held face (null if every cube is next to one)
    pointsAboveTypical: number;
    maxCrush: number; // MPa: the largest squashing (most negative principal) stress away from held faces, as a positive number
  };
  maxDisp: number; // mm
  mass: number; // kg
  /** The same test on a coarser grid, to show how much the answers depend on the grid. */
  gridCheck: { cubes: number; h: number; typicalPeak: number; maxAwayFromHeld: number | null; maxDisp: number } | null;
}

export interface JobSetup {
  grid: Grid; used: Uint8Array; loads: Loads; warnings: string[]; meshVol: number; voxVol: number;
  heldPoints: number; loadInfo: LoadWorkings[];
}

/** Does a face curl round on itself (a hole's wall, a pin, a whole cylinder)? Its triangle normals then mostly cancel out. */
export function wrapsRound(t: Float32Array): boolean {
  let sx = 0, sy = 0, sz = 0, a = 0;
  for (let o = 0; o < t.length; o += 9) {
    const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2];
    const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    sx += nx; sy += ny; sz += nz; a += Math.hypot(nx, ny, nz);
  }
  return a > 0 && Math.hypot(sx, sy, sz) < 0.5 * a;
}

function triArea(t: Float32Array): number {
  let a = 0;
  for (let o = 0; o < t.length; o += 9) {
    const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2];
    const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2];
    a += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return a;
}

/**
 * Share of a face's force that each grid point carries, for an even pressure over the face. Points are spread
 * over the face by area; each one's share goes to the 8 corners of the cube it sits in, by the cube's own shape
 * functions (the standard "consistent" load of the finite-element method). Shares add up to 1.
 */
export function faceShares(g: Grid, faceTris: Float32Array): Map<number, number> {
  const out = new Map<number, number>();
  const solidAt = (i: number, j: number, k: number) => i >= 0 && j >= 0 && k >= 0 && i < g.nx && j < g.ny && k < g.nz && g.solid[elemIndex(g, i, j, k)] === 1;
  let total = 0;
  const add = (px: number, py: number, pz: number, w: number, n2: [number, number, number]) => {
    const gx = (px - g.origin[0]) / g.h, gy = (py - g.origin[1]) / g.h, gz = (pz - g.origin[2]) / g.h;
    const ci = Math.min(g.nx - 1, Math.max(0, Math.floor(gx))), cj = Math.min(g.ny - 1, Math.max(0, Math.floor(gy))), ck = Math.min(g.nz - 1, Math.max(0, Math.floor(gz)));
    // The solid cube the point is in, or failing that the nearest solid cube around it
    let bi = -1, bj = 0, bk = 0, bd = Infinity;
    for (let reach = 0; reach <= 3 && bi < 0; reach++) {
      for (let k = ck - reach; k <= ck + reach; k++) for (let j = cj - reach; j <= cj + reach; j++) for (let i = ci - reach; i <= ci + reach; i++) {
        if (!solidAt(i, j, k)) continue;
        const dx = Math.max(i - gx, 0, gx - i - 1), dy = Math.max(j - gy, 0, gy - j - 1), dz = Math.max(k - gz, 0, gz - k - 1);
        const d = dx * dx + dy * dy + dz * dz;
        if (d < bd) { bd = d; bi = i; bj = j; bk = k; }
      }
    }
    if (bi < 0) return;
    // Across the face the share is even over each cube (a cube cut by the part's edge is modelled as a softer
    // whole cube, so its load is spread over the whole cube too); along the face's normal the point's own place counts.
    const tx = n2[0] * Math.min(1, Math.max(0, gx - bi)) + (1 - n2[0]) * 0.5;
    const ty = n2[1] * Math.min(1, Math.max(0, gy - bj)) + (1 - n2[1]) * 0.5;
    const tz = n2[2] * Math.min(1, Math.max(0, gz - bk)) + (1 - n2[2]) * 0.5;
    for (let c = 0; c < 8; c++) {
      const di = c & 1, dj = (c >> 1) & 1, dk = (c >> 2) & 1;
      const share = w * (di ? tx : 1 - tx) * (dj ? ty : 1 - ty) * (dk ? tz : 1 - tz);
      if (share <= 0) continue;
      const n = nodeIndex(g, bi + di, bj + dj, bk + dk);
      out.set(n, (out.get(n) ?? 0) + share);
      total += share;
    }
  };
  // Cut every triangle along the grid planes, so each piece lies in one cube and its exact area counts
  for (let o = 0; o < faceTris.length; o += 9) {
    const ax = faceTris[o], ay = faceTris[o + 1], az = faceTris[o + 2];
    const ux = faceTris[o + 3] - ax, uy = faceTris[o + 4] - ay, uz = faceTris[o + 5] - az;
    const vx = faceTris[o + 6] - ax, vy = faceTris[o + 7] - ay, vz = faceTris[o + 8] - az;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const area = Math.hypot(cx, cy, cz) / 2;
    if (!(area > 0)) continue;
    const n2: [number, number, number] = [(cx * cx) / (4 * area * area), (cy * cy) / (4 * area * area), (cz * cz) / (4 * area * area)];
    let pieces: number[][] = [Array.from(faceTris.subarray(o, o + 9))];
    for (let axis = 0; axis < 3; axis++) {
      const next: number[][] = [];
      for (const poly of pieces) slicePolygon(poly, axis, g.origin[axis], g.h, next);
      pieces = next;
    }
    for (const poly of pieces) {
      // Area and centre of a flat convex polygon, as a fan of triangles from its first corner
      let pa = 0, mx = 0, my = 0, mz = 0;
      for (let q = 3; q + 5 < poly.length; q += 3) {
        const e1x = poly[q] - poly[0], e1y = poly[q + 1] - poly[1], e1z = poly[q + 2] - poly[2];
        const e2x = poly[q + 3] - poly[0], e2y = poly[q + 4] - poly[1], e2z = poly[q + 5] - poly[2];
        const ta = Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x) / 2;
        pa += ta;
        mx += ta * (poly[0] + poly[q] + poly[q + 3]) / 3; my += ta * (poly[1] + poly[q + 1] + poly[q + 4]) / 3; mz += ta * (poly[2] + poly[q + 2] + poly[q + 5]) / 3;
      }
      if (pa > 0) add(mx / pa, my / pa, mz / pa, pa, n2);
    }
  }
  if (total > 0) for (const [n, v] of out) out.set(n, v / total);
  return out;
}

/** Cut a convex polygon (x, y, z per corner) into the pieces that lie between consecutive grid planes along `axis`. */
function slicePolygon(poly: number[], axis: number, origin: number, h: number, out: number[][]) {
  let lo = Infinity, hi = -Infinity;
  for (let q = axis; q < poly.length; q += 3) { lo = Math.min(lo, poly[q]); hi = Math.max(hi, poly[q]); }
  const first = Math.floor((lo - origin) / h + 1e-9), last = Math.ceil((hi - origin) / h - 1e-9) - 1;
  if (last <= first) { out.push(poly); return; }
  let rest = poly;
  for (let c = first; c < last && rest.length >= 9; c++) {
    const plane = origin + (c + 1) * h;
    const below: number[] = [], above: number[] = [];
    const n = rest.length / 3;
    for (let q = 0; q < n; q++) {
      const a = q * 3, b = ((q + 1) % n) * 3;
      const da = rest[a + axis] - plane, db = rest[b + axis] - plane;
      if (da <= 0) below.push(rest[a], rest[a + 1], rest[a + 2]);
      if (da >= 0) above.push(rest[a], rest[a + 1], rest[a + 2]);
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
        const t = da / (da - db);
        const x = rest[a] + t * (rest[b] - rest[a]), y = rest[a + 1] + t * (rest[b + 1] - rest[a + 1]), z = rest[a + 2] + t * (rest[b + 2] - rest[a + 2]);
        below.push(x, y, z); above.push(x, y, z);
      }
    }
    if (below.length >= 9) out.push(below);
    rest = above;
  }
  if (rest.length >= 9) out.push(rest);
}

/**
 * Voxelise the part and turn picked faces into held nodes and nodal forces. `partFilled` (stress tests) lets
 * cubes cut by the surface count for their real share of material.
 */
export function setupJob(tris: Float32Array, target: number, supports: Support[], loads: Load[], partFilled = false): JobSetup {
  const grid = voxelizeTarget(tris, target, partFilled);
  const solid = countSolid(grid);
  if (solid < 8) throw new Error("This part is too thin or too small to test at this detail. Try Fine detail.");
  const used = usedNodes(grid);
  const N = nodeCount(grid);
  const fixed = new Uint8Array(N);
  const force = new Float64Array(N * 3);
  let held = 0;
  for (const s of supports) {
    const nodes = nodesNearFace(grid, used, s.tris, HELD_REACH);
    for (const n of nodes) { if (!fixed[n]) held++; fixed[n] = 1; }
  }
  if (!held) throw new Error("Couldn't find the held face on the part. Pick it again.");
  const loadInfo: LoadWorkings[] = [];
  for (const l of loads) {
    // Force on a held node would vanish (held nodes can't move), so it is shared between the free ones only.
    const shares = faceShares(grid, l.tris);
    let free = 0, count = 0;
    for (const [n, v] of shares) if (!fixed[n]) { free += v; count++; }
    if (!(free > 0)) throw new Error("A loaded face is also held, so the load has nowhere to go. Pick a different face to hold or to load.");
    for (const [n, v] of shares) if (!fixed[n]) for (let d = 0; d < 3; d++) force[n * 3 + d] += (l.force[d] * v) / free;
    loadInfo.push({ force: [l.force[0], l.force[1], l.force[2]], magnitude: Math.hypot(l.force[0], l.force[1], l.force[2]), area: triArea(l.tris), nodes: count, wraps: wrapsRound(l.tris) });
  }
  const meshVol = meshVolume(tris);
  let voxVol = 0;
  for (let e = 0; e < grid.solid.length; e++) if (grid.solid[e]) voxVol += (grid.fill ? grid.fill[e] : 1) * grid.h ** 3;
  const warnings: string[] = [];
  if (Math.abs(voxVol - meshVol) / meshVol > (partFilled ? 0.05 : 0.15)) {
    warnings.push(`Thin walls or small details don't fit the test grid well (its volume is ${Math.round((voxVol / meshVol) * 100)}% of the part's). Fine detail will be more accurate.`);
  }
  return { grid, used, loads: { fixed, force }, warnings, meshVol, voxVol, heldPoints: held, loadInfo };
}

/** Per grid point: 1 if it lies within `layers` cubes of a held point. */
function nearHeld(r: StaticResult, fixed: Uint8Array, layers: number): Uint8Array {
  const nEl = r.elems.length;
  let mark = Uint8Array.from(fixed);
  for (let pass = 0; pass < layers; pass++) {
    const next = Uint8Array.from(mark);
    for (let n = 0; n < nEl; n++) {
      let touch = false;
      for (let a = 0; a < 8; a++) if (mark[r.nodes[n * 8 + a]]) { touch = true; break; }
      if (touch) for (let a = 0; a < 8; a++) next[r.nodes[n * 8 + a]] = 1;
    }
    mark = next;
  }
  return mark;
}

/** The full stress state at grid point `node`. */
function stressPoint(g: Grid, r: StaticResult, criterion: Criterion, node: number): StressPoint {
  const t = Array.from(r.tensor.subarray(node * 6, node * 6 + 6)) as StressPoint["tensor"];
  const i = node % (g.nx + 1), j = Math.floor(node / (g.nx + 1)) % (g.ny + 1), k = Math.floor(node / ((g.nx + 1) * (g.ny + 1)));
  return {
    value: governing(t, criterion), tensor: t, principal: principalStresses(t), vonMises: vonMisesOf(t),
    position: [g.origin[0] + i * g.h, g.origin[1] + j * g.h, g.origin[2] + k * g.h],
  };
}

interface Peaks { typical: number; typicalAt: number; maxAt: number; awayAt: number; above: number }

function peaks(r: StaticResult, used: Uint8Array, fixed: Uint8Array, layers: number): Peaks {
  const vals: number[] = [];
  const ok = (n: number) => used[n] === 1 && r.weight[n] >= MIN_STRESS_WEIGHT;
  for (let n = 0; n < used.length; n++) if (ok(n)) vals.push(r.stress[n]);
  const typical = percentile(vals, PEAK_SHARE);
  const near = nearHeld(r, fixed, layers);
  let typicalAt = -1, gap = Infinity, maxAt = -1, awayAt = -1, above = 0;
  for (let n = 0; n < used.length; n++) {
    if (!ok(n)) continue;
    const s = r.stress[n];
    if (s > typical) above++;
    if (Math.abs(s - typical) < gap) { gap = Math.abs(s - typical); typicalAt = n; }
    if (maxAt < 0 || s > r.stress[maxAt]) maxAt = n;
    if (!near[n] && (awayAt < 0 || s > r.stress[awayAt])) awayAt = n;
  }
  return { typical, typicalAt, maxAt, awayAt, above };
}

export interface StaticJob {
  tris: Float32Array; target: number; material: Material; supports: Support[]; loads: Load[]; display?: SurfaceMesh;
  /** Skip the second, coarser solve (used where only the main numbers matter). */
  noGridCheck?: boolean;
}

export interface StaticJobResult {
  positions: Float32Array; normals: Float32Array; index: Uint32Array; disp: Float32Array; stress: Float32Array;
  peakStress: number; maxStress: number; maxDisp: number; mass: number; cubes: number; cubeSize: number;
  warnings: string[]; workings: Workings;
}

export function staticJob(req: StaticJob, progress: (stage: string, frac: number) => void = () => {}): StaticJobResult {
  const mat = req.material;
  const criterion: Criterion = mat.criterion ?? "vonMises";
  progress("Building the test grid…", 0.02);
  const { grid, used, loads, warnings, meshVol, voxVol, heldPoints, loadInfo } = setupJob(req.tris, req.target, req.supports, req.loads, true);
  const cubes = countSolid(grid);

  // The same test on a grid of about a quarter as many cubes, to see how far the answers move with the grid
  let gridCheck: Workings["gridCheck"] = null;
  if (!req.noGridCheck && cubes >= 2000) {
    progress("Checking on a coarser grid…", 0.04);
    try {
      const c = setupJob(req.tris, Math.round(cubes / 4), req.supports, req.loads, true);
      const rc = staticAnalysis(c.grid, mat, c.loads);
      if (rc.converged && rc.maxDisp > 0) {
        const pc = peaks(rc, c.used, c.loads.fixed, HELD_LAYERS_COARSE);
        gridCheck = { cubes: rc.elems.length, h: c.grid.h, typicalPeak: pc.typical, maxAwayFromHeld: pc.awayAt >= 0 ? rc.stress[pc.awayAt] : null, maxDisp: rc.maxDisp };
      }
    } catch { /* the coarse grid lost the part or a face: no check */ }
  }

  progress(`Solving ${cubes.toLocaleString()} cubes…`, 0.2);
  const r = staticAnalysis(grid, mat, loads, (f) => progress("Solving…", 0.2 + f * 0.73));
  // A solve that is far from settled means the part isn't properly held: its numbers would be nonsense
  if (!r.converged && r.iterations > 0 && !(r.checks.residual < 1e-3)) {
    throw new Error("The test couldn't be solved: the part is free to slide or spin on the faces it's held by. Hold a whole face (not just an edge or a thin strip), or more than one face.");
  }
  // The held faces must push back with the whole load, and nothing can move further than the part is big. If
  // not, a loaded piece isn't joined to a held one (or the part can swing freely) and the numbers mean nothing.
  {
    const c = r.checks, f = Math.hypot(...c.applied);
    const out = Math.hypot(c.applied[0] + c.reaction[0], c.applied[1] + c.reaction[1], c.applied[2] + c.reaction[2]);
    const bb = meshBounds(req.tris);
    const span = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
    if ((f > 0 && out > 0.01 * f) || r.maxDisp > span) {
      throw new Error("The test couldn't be solved: a loaded piece isn't joined to a held piece, or the part is free to slide or spin. Check the part is one solid piece and hold a whole face.");
    }
  }
  if (!r.converged && r.iterations > 0) warnings.push("The solver didn't fully settle; treat the numbers as rough.");
  if (req.supports.some((x) => wrapsRound(x.tris))) {
    warnings.push("A hole or round face is held rigidly all the way round. A real bolt or pin only presses on one side and lets the hole stretch, so the real stress beside the hole can be several times higher than shown. Treat the result next to that hole as unknown.");
  }
  if (loadInfo.some((l) => l.wraps)) {
    warnings.push("A force is on a hole or round face. It is spread evenly over the whole face, as if glued on. A real pin or bolt presses on one side only, so the real stress beside the hole can be about twice what is shown.");
  }
  // Typical wall thickness of the part (exact for a flat plate): twice its volume over its surface area
  const across = (2 * meshVol) / triArea(req.tris) / grid.h;
  if (across < 4) {
    warnings.push(`This part is thin for the test grid: only about ${across < 1.5 ? "1" : Math.round(across)} cube${across < 1.5 ? "" : "s"} through its thickness. Thin parts come out too stiff, so the real stress and movement are likely higher than shown (by 10% or more; much more with 1 or 2 cubes). Use Fine detail, and allow extra margin.`);
  }
  if (!(r.maxDisp > 0)) {
    throw new Error(r.iterations === 0 && !r.converged
      ? "The test couldn't be solved. Either the part is free to slide or spin on the faces it's held by (hold a whole face, not just an edge), or the loaded piece isn't joined to the held piece."
      : "The load didn't move the part at all. Check the loaded faces aren't also held.");
  }
  const pk = peaks(r, used, loads.fixed, HELD_LAYERS);

  progress("Mapping results onto the part…", 0.95);
  // Read the answers back onto the part's own surface, divided finely enough that colours change smoothly.
  const b = meshBounds(req.tris);
  const size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  const mesh = refineMesh(req.display ?? weldSoup(req.tris), Math.max(grid.h * 0.75, size / 500), 700_000);
  const disp = sampleNodal(grid, used, r.u, 3, mesh.positions);
  const stress = sampleNodal(grid, used, r.stress, 1, mesh.positions);
  const mass = (meshVol * mat.density) / 1e9; // mm³ × kg/m³ → kg

  // Largest squashing stress away from held faces (brittle materials are judged on pulling only, so this is shown beside it)
  let maxCrush = 0;
  {
    const near = nearHeld(r, loads.fixed, HELD_LAYERS);
    for (let n = 0; n < used.length; n++) {
      if (!used[n] || near[n] || r.weight[n] < MIN_STRESS_WEIGHT) continue;
      const p3 = principalStresses(r.tensor.subarray(n * 6, n * 6 + 6))[2];
      if (-p3 > maxCrush) maxCrush = -p3;
    }
  }
  const workings: Workings = {
    material: mat, criterion,
    grid: { h: grid.h, nx: grid.nx, ny: grid.ny, nz: grid.nz, cubes, points: countUsed(used), unknowns: 0, partVolume: meshVol, gridVolume: voxVol },
    heldPoints, heldFaces: req.supports.length, heldWraps: req.supports.filter((x) => wrapsRound(x.tris)).length, heldLayers: HELD_LAYERS, loads: loadInfo,
    solver: { iterations: r.iterations, tolerance: r.tol, converged: r.converged },
    checks: r.checks,
    stress: {
      typicalPeak: stressPoint(grid, r, criterion, pk.typicalAt),
      max: stressPoint(grid, r, criterion, pk.maxAt),
      maxAwayFromHeld: pk.awayAt >= 0 ? stressPoint(grid, r, criterion, pk.awayAt) : null,
      pointsAboveTypical: pk.above, maxCrush,
    },
    maxDisp: r.maxDisp, mass, gridCheck,
  };
  workings.grid.unknowns = (workings.grid.points - heldPoints) * 3;

  return {
    positions: mesh.positions, normals: mesh.normals, index: mesh.index, disp, stress,
    peakStress: workings.stress.typicalPeak.value, maxStress: workings.stress.max.value, maxDisp: r.maxDisp,
    mass, cubes, cubeSize: grid.h, warnings, workings,
  };
}

function countUsed(used: Uint8Array): number {
  let c = 0;
  for (let i = 0; i < used.length; i++) c += used[i];
  return c;
}
