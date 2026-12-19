// Simulation worker: stress tests (FEA) and generative design run here, so the view stays smooth.

import type { Grid, Loads, Material } from "./fe.ts";
import { nodeCount, optimise, staticAnalysis, elementNodes } from "./fe.ts";
import { countSolid, densitySurface, elementToNodes, meshBounds, meshVolume, nodesNearFace, usedNodes, voxelizeTarget } from "./voxel.ts";
import { refineMesh, sampleNodal, upsampleDensity, weldSoup } from "./surface.ts";
import type { SimRequest, SimResponse, Support, Load } from "./protocol.ts";

const post = (m: SimResponse, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

// Jobs run start to finish; stopping one terminates the worker (the client keeps the last preview).
self.onmessage = (ev: MessageEvent<SimRequest>) => {
  const req = ev.data;
  try {
    if (req.type === "static") runStatic(req);
    else if (req.type === "optimise") runOptimise(req);
  } catch (e) {
    post({ type: "error", message: (e as Error).message || String(e) });
  }
};

/** Voxelise the part and turn picked faces into held nodes and nodal forces. */
function setup(tris: Float32Array, target: number, supports: Support[], loads: Load[]) {
  const grid = voxelizeTarget(tris, target);
  const solid = countSolid(grid);
  if (solid < 8) throw new Error("This part is too thin or too small to test at this detail. Try Fine detail.");
  const used = usedNodes(grid);
  const N = nodeCount(grid);
  const fixed = new Uint8Array(N);
  const force = new Float64Array(N * 3);
  let held = 0;
  for (const s of supports) {
    const nodes = nodesNearFace(grid, used, s.tris);
    for (const n of nodes) { if (!fixed[n]) held++; fixed[n] = 1; }
  }
  if (!held) throw new Error("Couldn't find the held face on the part. Pick it again.");
  const loadNodes: Int32Array[] = [];
  for (const l of loads) {
    // Force on a held node would vanish (held nodes can't move), so spread it over the free ones only.
    const nodes = nodesNearFace(grid, used, l.tris).filter((n) => !fixed[n]);
    if (!nodes.length) throw new Error("A loaded face is also held, so the load has nowhere to go. Pick a different face to hold or to load.");
    loadNodes.push(nodes);
    for (const n of nodes) for (let d = 0; d < 3; d++) force[n * 3 + d] += l.force[d] / nodes.length;
  }
  const meshVol = meshVolume(tris);
  const voxVol = solid * grid.h ** 3;
  const warnings: string[] = [];
  if (Math.abs(voxVol - meshVol) / meshVol > 0.15) {
    warnings.push(`Thin walls or small details don't fit the test grid well (its volume is ${Math.round((voxVol / meshVol) * 100)}% of the part's). Fine detail will be more accurate.`);
  }
  return { grid, used, loads: { fixed, force } as Loads, loadNodes, warnings, meshVol };
}

function runStatic(req: Extract<SimRequest, { type: "static" }>) {
  post({ type: "progress", stage: "Building the test grid…", frac: 0.02 });
  const { grid, loads, warnings, meshVol } = setup(req.tris, req.target, req.supports, req.loads);
  post({ type: "progress", stage: `Solving ${countSolid(grid).toLocaleString()} cubes…`, frac: 0.08 });
  const r = staticAnalysis(grid, req.material, loads, (f) => post({ type: "progress", stage: "Solving…", frac: 0.08 + f * 0.85 }));
  if (!r.converged && r.iterations > 0) warnings.push("The solver didn't fully settle; treat the numbers as rough.");
  if (!(r.maxDisp > 0)) throw new Error("The load didn't move the part at all. Check the loaded faces aren't also held.");
  post({ type: "progress", stage: "Mapping results onto the part…", frac: 0.95 });
  // Read the answers back onto the part's own surface, divided finely enough that colours change smoothly.
  const b = meshBounds(req.tris);
  const size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  const mesh = refineMesh(req.display ?? weldSoup(req.tris), Math.max(grid.h * 0.75, size / 500), 700_000);
  const used = usedNodes(grid);
  const disp = sampleNodal(grid, used, r.u, 3, mesh.positions);
  const stress = sampleNodal(grid, used, elementToNodes(grid, r.elems, r.stress), 1, mesh.positions);
  let maxDisp = 0;
  for (let v = 0; v < disp.length; v += 3) maxDisp = Math.max(maxDisp, Math.hypot(disp[v], disp[v + 1], disp[v + 2]));
  post({
    type: "static",
    positions: mesh.positions, normals: mesh.normals, index: mesh.index, disp, stress,
    peakStress: r.peakStress, maxStress: r.maxStress, maxDisp: Math.max(maxDisp, r.maxDisp),
    mass: (meshVol * req.material.density) / 1e9, // mm³ × kg/m³ → kg
    cubes: r.elems.length, cubeSize: grid.h, warnings,
  }, [mesh.positions.buffer, mesh.normals.buffer, mesh.index.buffer, disp.buffer, stress.buffer]);
}

function runOptimise(req: Extract<SimRequest, { type: "optimise" }>) {
  post({ type: "progress", stage: "Building the design space…", frac: 0.02 });
  const { grid, loads, warnings, meshVol } = setup(req.tris, req.target, req.supports, req.loads);
  // Keep a skin of material where it's held and loaded, so the result still bolts on and carries the load.
  const passive = new Uint8Array(grid.solid.length);
  const en = elementNodes(grid);
  const touched = new Uint8Array(nodeCount(grid));
  for (let n = 0; n < touched.length; n++) if (loads.fixed[n] || loads.force[n * 3] || loads.force[n * 3 + 1] || loads.force[n * 3 + 2]) touched[n] = 1;
  for (let e = 0; e < en.elems.length; e++) {
    for (let a = 0; a < 8; a++) if (touched[en.nodes[e * 8 + a]]) { passive[en.elems[e]] = 1; break; }
  }
  const maxIt = req.iterations;
  let lastShown = 0;
  const result = optimise(grid, req.material, loads, {
    volumeFraction: req.keep,
    maxIterations: maxIt,
    passive,
    onIteration: (it, density, compliance, change) => {
      const now = Date.now();
      const show = it === 1 || now - lastShown > 900;
      let surface: Float32Array | undefined;
      if (show) { surface = densitySurface(grid, density, 0.5, 2); lastShown = now; }
      post({ type: "progress", stage: `Shaping: step ${it} of up to ${maxIt}`, frac: Math.min(0.97, it / maxIt), surface, compliance, change }, surface ? [surface.buffer] : []);
    },
  });
  post({ type: "progress", stage: "Smoothing the shape…", frac: 0.98 });
  // Extract the final shape on a grid twice as fine (blended densities), so it comes out smooth, not blocky.
  const fine = grid.solid.length <= 400_000 ? upsampleDensity(grid, result.density, 2) : { grid, density: result.density };
  const surface = densitySurface(fine.grid, fine.density, 0.5, 8);
  let kept = 0, total = 0;
  for (let e = 0; e < grid.solid.length; e++) if (grid.solid[e]) { total++; if (result.density[e] >= 0.5) kept++; }
  const volume = total ? meshVol * (kept / total) : 0;
  post({
    type: "optimised", surface,
    keptShare: total ? kept / total : 0,
    massBefore: (meshVol * req.material.density) / 1e9,
    massAfter: (volume * req.material.density) / 1e9,
    iterations: result.iterations, warnings,
    cubes: total, cubeSize: grid.h,
  }, [surface.buffer]);
}

export type { Grid, Material };
