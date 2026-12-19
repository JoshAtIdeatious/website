// Stress-test accuracy against textbook answers, at the app's three detail levels.
// Run: node --experimental-strip-types scripts/bench-sim.ts [cubes,cubes,...]
// Prints the safety-factor stress the app would show next to the closed-form value. Not a pass/fail test
// (scripts/test-sim.ts is); this is the evidence behind the accuracy notes in the README.
import { staticJob } from "../src/sim/job.ts";
import { assess } from "../src/sim/workings.ts";

function box(x1: number, y1: number, z1: number): Float32Array {
  const v = [[0, 0, 0], [x1, 0, 0], [x1, y1, 0], [0, y1, 0], [0, 0, z1], [x1, 0, z1], [x1, y1, z1], [0, y1, z1]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return Float32Array.from(f.flatMap((t) => t.flatMap((i) => v[i])));
}
/** Rotate about the x axis through (y0, z0). */
function rotX(t: Float32Array, ang: number, y0: number, z0: number): Float32Array {
  const o = Float32Array.from(t), c = Math.cos(ang), s = Math.sin(ang);
  for (let i = 0; i < o.length; i += 3) { const y = t[i + 1] - y0, z = t[i + 2] - z0; o[i + 1] = y0 + c * y - s * z; o[i + 2] = z0 + s * y + c * z; }
  return o;
}
/** Plate (x 0..Lx, y 0..W, z 0..t) with a through hole of radius a at (xc, yc). */
function plateWithHole(Lx: number, W: number, t: number, xc: number, yc: number, a: number, nseg = 256): Float32Array {
  const angs: number[] = [];
  for (let i = 0; i < nseg; i++) angs.push((2 * Math.PI * i) / nseg);
  for (const [x, y] of [[Lx, W], [0, W], [0, 0], [Lx, 0]]) { let q = Math.atan2(y - yc, x - xc); if (q < 0) q += 2 * Math.PI; angs.push(q); }
  angs.sort((p, q) => p - q);
  const ray = (q: number) => {
    const dx = Math.cos(q), dy = Math.sin(q); let s = Infinity;
    if (dx > 1e-12) s = Math.min(s, (Lx - xc) / dx); if (dx < -1e-12) s = Math.min(s, -xc / dx);
    if (dy > 1e-12) s = Math.min(s, (W - yc) / dy); if (dy < -1e-12) s = Math.min(s, -yc / dy);
    return [xc + s * dx, yc + s * dy];
  };
  const P = angs.map(ray), C = angs.map((q) => [xc + a * Math.cos(q), yc + a * Math.sin(q)]);
  const out: number[] = [];
  const tri = (A: number[], B: number[], D: number[]) => out.push(...A, ...B, ...D);
  for (let i = 0; i < angs.length; i++) {
    const j = (i + 1) % angs.length, c0 = C[i], c1 = C[j], p0 = P[i], p1 = P[j];
    tri([c0[0], c0[1], 0], [c1[0], c1[1], 0], [p1[0], p1[1], 0]); tri([c0[0], c0[1], 0], [p1[0], p1[1], 0], [p0[0], p0[1], 0]);
    tri([c0[0], c0[1], t], [p1[0], p1[1], t], [c1[0], c1[1], t]); tri([c0[0], c0[1], t], [p0[0], p0[1], t], [p1[0], p1[1], t]);
    tri([p0[0], p0[1], 0], [p1[0], p1[1], 0], [p1[0], p1[1], t]); tri([p0[0], p0[1], 0], [p1[0], p1[1], t], [p0[0], p0[1], t]);
    tri([c0[0], c0[1], 0], [c1[0], c1[1], t], [c1[0], c1[1], 0]); tri([c0[0], c0[1], 0], [c0[0], c0[1], t], [c1[0], c1[1], t]);
  }
  return Float32Array.from(out);
}
/** Triangles whose three corners all have x = `x`. */
function faceAtX(t: Float32Array, x: number): Float32Array {
  const out: number[] = [];
  for (let o = 0; o < t.length; o += 9) if (Math.abs(t[o] - x) < 1e-4 && Math.abs(t[o + 3] - x) < 1e-4 && Math.abs(t[o + 6] - x) < 1e-4) out.push(...t.subarray(o, o + 9));
  return Float32Array.from(out);
}

const steel = { E: 200000, nu: 0.3, yield: 250, density: 7850 };
const pc = (got: number, want: number) => `${got.toFixed(2)} vs ${want.toFixed(2)} (${got >= want ? "+" : "−"}${Math.abs((got / want - 1) * 100).toFixed(1)}%)`;
const targets = (process.argv[2] ?? "25000,100000,250000").split(",").map(Number);

interface Case { name: string; tris: Float32Array; len: number; force: [number, number, number]; stress: number; disp: number | null; note: string }
const G = steel.E / (2 * (1 + steel.nu));
const zmax = 5 * (Math.cos(Math.PI / 6) + Math.sin(Math.PI / 6)), I = 10 ** 4 / 12;
const cases: Case[] = [
  { name: "Bar pulled along its length, 100 × 10 × 10 mm, 1000 N", tris: box(100, 10, 10), len: 100, force: [1000, 0, 0], stress: 10, disp: 0.005, note: "σ = F/A, δ = FL/EA" },
  { name: "Cantilever, 100 × 10 × 10 mm, 100 N at the end", tris: box(100, 10, 10), len: 100, force: [0, 0, -100], stress: 60, disp: 100 * 100 ** 3 / (3 * steel.E * I) + 100 * 100 / ((5 / 6) * G * 100), note: "σ = 6FL/bh² at the root, δ = FL³/3EI + shear" },
  { name: "Same cantilever turned 30° about its length (sloped, stepped sides)", tris: rotX(box(100, 10, 10), Math.PI / 6, 5, 5), len: 100, force: [0, 0, -100], stress: 100 * 100 * zmax / I, disp: 100 * 100 ** 3 / (3 * steel.E * I) + 100 * 100 / ((5 / 6) * G * 100), note: "σ = M·z/I at the root corner" },
  { name: "Plate 150 × 50 × 5 mm with a 10 mm hole, pulled with 1000 N", tris: plateWithHole(150, 50, 5, 75, 25, 5), len: 150, force: [1000, 0, 0], stress: (2 + (1 - 0.2) ** 3) * 1000 / (40 * 5), disp: null, note: "Heywood: Kt = 2 + (1 − d/W)³ on the net section, good to about ±5%" },
];
for (const c of cases) {
  console.log(`\n${c.name}\n  theory: ${c.note}`);
  for (const target of targets) {
    const t0 = Date.now();
    const job = staticJob({ tris: c.tris, target, material: steel, supports: [{ tris: faceAtX(c.tris, 0) }], loads: [{ tris: faceAtX(c.tris, c.len), force: c.force }] });
    const w = job.workings, a = assess(w, 2);
    console.log(`  ${String(w.grid.cubes).padStart(7)} cubes: stress used for safety factor ${pc(a.stress, c.stress)} [${a.basis}]`
      + ` | 99.5% level ${w.stress.typicalPeak.value.toFixed(2)} | anywhere ${w.stress.max.value.toFixed(2)}`
      + (c.disp ? ` | movement ${pc(w.maxDisp * 1000, c.disp * 1000)} µm` : "")
      + ` | grid shift ${a.gridShift === null ? "–" : (a.gridShift * 100).toFixed(1) + "%"} | volume ${((w.grid.gridVolume / w.grid.partVolume - 1) * 100).toFixed(2)}% | ${Date.now() - t0} ms`);
  }
}
