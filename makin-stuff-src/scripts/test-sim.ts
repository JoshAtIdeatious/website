// Checks for the simulation code (no browser needed): node --experimental-strip-types scripts/test-sim.ts
// 1. A steel cantilever against beam theory. 2. Generative design gives a closed shape. 3. Typed-number parser.
import { staticAnalysis, optimise, nodeCount, principalStresses, vonMisesOf } from "../src/sim/fe.ts";
import { staticJob } from "../src/sim/job.ts";
import { curvePoints } from "../src/sim/curve.ts";
import { assess, buildWorkings, fmtNum, fmtSf, workingsText } from "../src/sim/workings.ts";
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
  const c = r.checks;
  check(c.residual < 1e-5, `cantilever leftover force ${c.residual.toExponential(1)} (independent of the solver)`);
  check(Math.abs(c.applied[2] + 100) < 1e-6 && Math.abs(c.reaction[2] - 100) < 0.01 && Math.abs(c.reaction[0]) < 0.01 && Math.abs(c.reaction[1]) < 0.01, `cantilever reactions balance the load (${c.reaction.map((v) => v.toFixed(3)).join(", ")} N)`);
  check(Math.abs(c.strainEnergy - c.work) / c.work < 1e-4, `cantilever stored energy ${c.strainEnergy.toFixed(3)} = work done ${c.work.toFixed(3)} N·mm`);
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

// The whole stress-test job on the same cantilever, and the workings it reports
{
  const t = box(100, 10, 10);
  const mat = { E: 200000, nu: 0.3, yield: 250, density: 7850 };
  const job = staticJob({ tris: t, target: 20000, material: mat, supports: [{ tris: facePatch(t, nearestTriangle(t, [0, 5, 5])) }], loads: [{ tris: facePatch(t, nearestTriangle(t, [100, 5, 5])), force: [0, 0, -100] }] });
  const w = job.workings;
  const away = w.stress.maxAwayFromHeld!;
  console.log(`     cantilever job: 99.5% level ${w.stress.typicalPeak.value.toFixed(1)}, away from held ${away.value.toFixed(1)}, anywhere ${w.stress.max.value.toFixed(1)} MPa (theory 60 at the root); grid check ${w.gridCheck?.typicalPeak.toFixed(1)} / ${w.gridCheck?.maxAwayFromHeld?.toFixed(1)}`);
  check(Math.abs(w.maxDisp - 0.2016) / 0.2016 < 0.03, `job deflection ${w.maxDisp.toFixed(4)} mm within 3% of 0.2016 mm (beam theory with shear)`);
  check(Math.abs(assess(w, 2).stress - 60) / 60 < 0.06, `stress used for the safety factor ${assess(w, 2).stress.toFixed(1)} MPa within 6% of 60 MPa`);
  check(Math.abs(w.grid.gridVolume / w.grid.partVolume - 1) < 0.01, "grid volume within 1% of the part's");
  check(Math.abs(w.loads[0].area - 100) < 1e-6 && Math.abs(w.loads[0].magnitude - 100) < 1e-9, "load face area 100 mm² and force 100 N reported");
  check(Math.abs(w.mass - 0.0785) < 1e-6, `mass ${w.mass.toFixed(4)} kg = 10 000 mm³ × 7850 kg/m³`);
  check(!!w.gridCheck && w.gridCheck.cubes < w.grid.cubes / 2, "a coarser grid was solved for comparison");
  for (const p of [w.stress.typicalPeak, away, w.stress.max]) {
    check(Math.abs(p.vonMises - vonMisesOf(p.tensor)) < 1e-9 && Math.abs(p.value - p.vonMises) < 1e-9, `stress state reproduces its von Mises value ${p.value.toFixed(2)} MPa`);
    check(Math.abs(p.principal[0] + p.principal[1] + p.principal[2] - (p.tensor[0] + p.tensor[1] + p.tensor[2])) < 1e-6, "principal stresses sum to the trace");
  }
  const steelCurve = { kind: "metal" as const, ultimate: 400, breakStrain: 0.2 };
  const built = buildWorkings(w, { partName: "Beam", materialLabel: "Mild steel", strengthName: "yield strength", strengthEdited: false, requiredSf: 2, detail: "Normal", curve: steelCurve });
  check(built.assessment.state === "elastic" && workingsText(built.simple).includes("No permanent deformation expected"), "58.8 MPa in steel (yield 250): no permanent deformation expected");
  // The same result judged against weaker strengths: between yield and ultimate, then past ultimate
  const weak = (y: number) => assess({ ...w, material: { ...w.material, yield: y } }, 2, { kind: "metal", ultimate: y * 1.6, breakStrain: 0.2 });
  check(weak(50).state === "permanent" && weak(50).verdict === "bad" && weak(30).state === "failure", "above yield: permanent deformation; above ultimate: failure likely");
  check(assess({ ...w, material: { ...w.material, yield: 50 } }, 2, { kind: "brittle" }).state === "failure" && assess(w, 2, { kind: "none" }).stateLabel === "", "brittle material past its strength: failure likely; rubber: no label");
  const cp = curvePoints({ kind: "metal", E: 200000, strength: 250, ultimate: 400, breakStrain: 0.2 })!;
  check(Math.abs(cp.solid[1][0] - 0.00125) < 1e-12 && cp.solid[1][1] === 250 && Math.abs(cp.solid.at(-1)![1] - 400) < 1e-9 && cp.solid.at(-1)![0] === 0.2 && cp.solid.every((q, i) => i === 0 || q[1] >= cp.solid[i - 1][1]), "steel curve: yield at 0.125% strain, rises to 400 MPa at 20%");
  const a = built.assessment;
  check(Math.abs(a.sf - 250 / a.stress) < 1e-12 && fmtSf(1.96) === "1.96" && fmtSf(0.996) === "1.00" && fmtSf(12.34) === "12.3", `safety factor ${fmtSf(a.sf)} = 250 ÷ ${fmtNum(a.stress)}`);
  const line = `${fmtNum(250)} MPa ÷ ${fmtNum(a.stress)} MPa = ${fmtSf(a.sf)}`;
  check(workingsText(built.simple).includes(line) && workingsText(built.detailed).includes(line), "simple and detailed workings show the same safety-factor sum");
  check(assess(w, 2).verdict === (a.sf >= 2 ? "ok" : a.sf >= 1 ? "warn" : "bad") && assess(w, 50).verdict !== "ok", "verdict follows the safety factor asked for");
}

// A bar pulled along its length: stress = F/A = 1000 N / 100 mm² = 10 MPa, stretch = FL/EA = 0.005 mm
{
  const t = box(100, 10, 10);
  const mat = { E: 200000, nu: 0.3, yield: 250, density: 7850 };
  const job = staticJob({ tris: t, target: 10000, material: mat, supports: [{ tris: facePatch(t, nearestTriangle(t, [0, 5, 5])) }], loads: [{ tris: facePatch(t, nearestTriangle(t, [100, 5, 5])), force: [1000, 0, 0] }] });
  const w = job.workings;
  console.log(`     bar job: 99.5% level ${w.stress.typicalPeak.value.toFixed(2)}, away from held ${w.stress.maxAwayFromHeld!.value.toFixed(2)}, anywhere ${w.stress.max.value.toFixed(2)} MPa (theory 10)`);
  check(Math.abs(w.maxDisp - 0.005) / 0.005 < 0.03, `bar stretch ${w.maxDisp.toFixed(5)} mm within 3% of 0.00500 mm`);
  check(Math.abs(assess(w, 2).stress - 10) / 10 < 0.08, `bar stress used for the safety factor ${assess(w, 2).stress.toFixed(2)} MPa within 8% of 10 MPa`);
  let fsum = 0;
  for (const l of w.loads) fsum += l.magnitude;
  check(Math.abs(Math.hypot(...w.checks.applied) - fsum) < 1e-6, "force put on the grid equals the force asked for");
  check(Math.abs(w.checks.reaction[0] + 1000) < 0.1, `bar reaction ${w.checks.reaction[0].toFixed(2)} N balances 1000 N`);
}

// A loaded piece that isn't joined to the held piece must be refused, never given a result
{
  const a1 = box(20, 10, 10), b1 = Float32Array.from(box(20, 10, 10), (v, i) => (i % 3 === 0 ? v + 40 : v));
  const both = new Float32Array(a1.length + b1.length); both.set(a1); both.set(b1, a1.length);
  let refused = false;
  try { staticJob({ tris: both, target: 4000, material: { E: 69000, nu: 0.33, yield: 276, density: 2700 }, supports: [{ tris: facePatch(a1, nearestTriangle(a1, [0, 5, 5])) }], loads: [{ tris: facePatch(b1, nearestTriangle(b1, [60, 5, 5])), force: [1000, 0, 0] }] }); }
  catch { refused = true; }
  check(refused, "a load on a piece that isn't joined to the held piece is refused");
}

// Glass squashed end-on: pulling stress is tiny, so it must not be given a pass
{
  const t2 = box(10, 10, 40);
  const glass = { E: 70000, nu: 0.22, yield: 40, density: 2500, criterion: "maxPrincipal" as const };
  const job = staticJob({ tris: t2, target: 8000, material: glass, supports: [{ tris: facePatch(t2, nearestTriangle(t2, [5, 5, 0])) }], loads: [{ tris: facePatch(t2, nearestTriangle(t2, [5, 5, 40])), force: [0, 0, -1000] }] });
  const a2 = assess(job.workings, 3, { kind: "brittle" });
  check(Math.abs(job.workings.stress.maxCrush - 10) < 1.5 && a2.verdict !== "ok" && a2.headline.startsWith("Not judged"), `squashed glass column (crush ${job.workings.stress.maxCrush.toFixed(1)} MPa): not judged, no pass`);
}

// Principal stresses: known cases
{
  const p1 = principalStresses([50, -20, 10, 0, 0, 0]);
  check(Math.abs(p1[0] - 50) < 1e-9 && Math.abs(p1[1] - 10) < 1e-9 && Math.abs(p1[2] + 20) < 1e-9, "principal stresses of a diagonal state");
  const p2 = principalStresses([0, 0, 0, 0, 0, 30]); // pure shear: ±30
  check(Math.abs(p2[0] - 30) < 1e-9 && Math.abs(p2[1]) < 1e-9 && Math.abs(p2[2] + 30) < 1e-9, "principal stresses of pure shear are ±τ");
  check(Math.abs(vonMisesOf([0, 0, 0, 0, 0, 30]) - 30 * Math.sqrt(3)) < 1e-9 && Math.abs(vonMisesOf([80, 0, 0, 0, 0, 0]) - 80) < 1e-9 && vonMisesOf([40, 40, 40, 0, 0, 0]) < 1e-9, "von Mises: pure shear √3·τ, one-way pull σ, equal squeeze 0");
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
