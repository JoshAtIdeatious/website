// Checks for the simulation code (no browser needed): node --experimental-strip-types scripts/test-sim.ts
// 1. A steel cantilever against beam theory. 2. Generative design gives a closed shape. 3. Typed-number parser.
import { staticAnalysis, optimise, nodeCount } from "../src/sim/fe.ts";
import { voxelizeTarget, usedNodes, facePatch, nearestTriangle, nodesNearFace, densitySurface } from "../src/sim/voxel.ts";
import { evalNumber } from "../src/ui/dom.ts";
import { refineMesh, sampleNodal, weldSoup, upsampleDensity } from "../src/sim/surface.ts";

let failed = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

function box(x1: number, y1: number, z1: number): Float32Array {
  const v = [[0, 0, 0], [x1, 0, 0], [x1, y1, 0], [0, y1, 0], [0, 0, z1], [x1, 0, z1], [x1, y1, z1], [0, y1, z1]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return Float32Array.from(f.flatMap((t) => t.flatMap((i) => v[i])));
}
function setup(tris: Float32Array, target: number, fixAt: [number, number, number], loadAt: [number, number, number], fz: number) {
  const g = voxelizeTarget(tris, target);
  const used = usedNodes(g);
  const N = nodeCount(g);
  const fixed = new Uint8Array(N), force = new Float64Array(N * 3);
  for (const n of nodesNearFace(g, used, facePatch(tris, nearestTriangle(tris, fixAt)))) fixed[n] = 1;
  const ln = [...nodesNearFace(g, used, facePatch(tris, nearestTriangle(tris, loadAt)))].filter((n) => !fixed[n]);
  for (const n of ln) force[n * 3 + 2] = fz / ln.length;
  return { g, loads: { fixed, force } };
}

// 100 × 10 × 10 mm steel cantilever, 100 N at the free end: δ = FL³/3EI = 0.2 mm, σ = 60 MPa at the root
{
  const t = box(100, 10, 10);
  const { g, loads } = setup(t, 5000, [0, 5, 5], [100, 5, 5], -100);
  const r = staticAnalysis(g, { E: 200000, nu: 0.3, yield: 250, density: 7850 }, loads);
  check(r.converged, `cantilever solve converged (${r.iterations} iterations)`);
  check(Math.abs(r.maxDisp - 0.2) / 0.2 < 0.15, `cantilever deflection ${r.maxDisp.toFixed(3)} mm ≈ 0.200 mm`);
  check(Math.abs(r.peakStress - 60) / 60 < 0.2, `cantilever peak stress ${r.peakStress.toFixed(1)} MPa ≈ 60 MPa`);
  // Results read onto the real surface: finely divided, still closed, tip moves the same as the cubes say
  const m = refineMesh(weldSoup(t), g.h * 0.75);
  const edges = new Map<string, number>();
  for (let i = 0; i < m.index.length; i += 3) for (let e = 0; e < 3; e++) {
    const a = m.index[i + e], b = m.index[i + ((e + 1) % 3)];
    const k = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(k, (edges.get(k) ?? 0) + 1);
  }
  const open = [...edges.values()].filter((c) => c !== 2).length;
  check(m.index.length / 3 > 1000 && open === 0, `surface divided into ${m.index.length / 3} triangles, closed (${open} open edges)`);
  const d = sampleNodal(g, usedNodes(g), r.u, 3, m.positions);
  let tip = 0;
  for (let v = 0; v < d.length; v += 3) tip = Math.max(tip, Math.abs(d[v + 2]));
  check(Math.abs(tip - r.maxDisp) / r.maxDisp < 0.05, `surface tip movement ${tip.toFixed(3)} mm matches the solve`);
}

// Generative design on a 60 × 20 × 40 block: closed, outward-facing result using about the asked share
{
  const t = box(60, 20, 40);
  const { g, loads } = setup(t, 3000, [0, 10, 20], [60, 10, 20], -100);
  const o = optimise(g, { E: 70000, nu: 0.33, yield: 270, density: 2700 }, loads, { volumeFraction: 0.3, maxIterations: 15 });
  let kept = 0, total = 0;
  for (let e = 0; e < g.solid.length; e++) if (g.solid[e]) { total++; if (o.density[e] >= 0.5) kept++; }
  check(kept / total > 0.15 && kept / total < 0.45, `kept ${(100 * kept / total).toFixed(0)}% of the block (asked 30%)`);
  const fine = upsampleDensity(g, o.density, 2);
  const s = densitySurface(fine.grid, fine.density);
  const edges = new Map<string, number>();
  const key = (o: number) => `${s[o].toFixed(4)},${s[o + 1].toFixed(4)},${s[o + 2].toFixed(4)}`;
  let vol = 0;
  for (let i = 0; i < s.length; i += 9) {
    const ks = [key(i), key(i + 3), key(i + 6)];
    for (let e = 0; e < 3; e++) { const a = ks[e], b = ks[(e + 1) % 3]; const k = a < b ? a + "|" + b : b + "|" + a; edges.set(k, (edges.get(k) ?? 0) + 1); }
    vol += s[i] * (s[i + 4] * s[i + 8] - s[i + 5] * s[i + 7]) - s[i + 1] * (s[i + 3] * s[i + 8] - s[i + 5] * s[i + 6]) + s[i + 2] * (s[i + 3] * s[i + 7] - s[i + 4] * s[i + 6]);
  }
  const open = [...edges.values()].filter((c) => c !== 2).length;
  check(open === 0, `generated surface is closed (${open} open edges)`);
  check(vol > 0, "generated surface faces outward");
}

// Typed numbers (the page forbids eval, so this is a parser)
for (const [text, want] of [["25", 25], ["40/2 + 3", 23], ["-(10 - 4) * 1.5", -9], ["1,5", 1.5], ["abc", null], ["1/0", null]] as const) {
  check(evalNumber(text) === want, `"${text}" → ${want}`);
}

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("all passed");
