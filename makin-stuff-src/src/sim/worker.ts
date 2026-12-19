// Simulation worker: stress tests (FEA) and generative design run here, so the view stays smooth.

import type { Grid, Material } from "./fe.ts";
import { nodeCount, optimise, elementNodes } from "./fe.ts";
import { densitySurface } from "./voxel.ts";
import { upsampleDensity } from "./surface.ts";
import { setupJob, staticJob } from "./job.ts";
import type { SimRequest, SimResponse } from "./protocol.ts";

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

function runStatic(req: Extract<SimRequest, { type: "static" }>) {
  const r = staticJob(req, (stage, frac) => post({ type: "progress", stage, frac }));
  post({ type: "static", ...r }, [r.positions.buffer, r.normals.buffer, r.index.buffer, r.disp.buffer, r.stress.buffer]);
}

function runOptimise(req: Extract<SimRequest, { type: "optimise" }>) {
  post({ type: "progress", stage: "Building the design space…", frac: 0.02 });
  const { grid, loads, warnings, meshVol } = setupJob(req.tris, req.target, req.supports, req.loads);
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
