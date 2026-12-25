// Checks for the motion simulation: node --experimental-strip-types scripts/test-motion.ts
// Mass and inertia, finding round faces and hinges, then the physics itself against textbook answers
// (free fall, a pendulum's period, a motor's speed, a part at rest on the floor).
import { massProps } from "../src/motion/mass.ts";
import { fitRoundFace, guessHinges, roundFaces } from "../src/motion/fit.ts";
import { MotionWorld, DEFAULT_OPTIONS } from "../src/motion/world.ts";

let failed = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

/** A box from (x0, y0, z0) to (x1, y1, z1), outward-facing. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Float32Array {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return Float32Array.from(f.flatMap((t) => t.flatMap((i) => v[i])));
}
/** A closed cylinder along Y through (cx, ·, cz), from y0 to y1. `inward` flips it inside out (a hole's wall). */
function cylY(cx: number, cz: number, r: number, y0: number, y1: number, seg = 48, inward = false, caps = true): number[] {
  const out: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => (inward ? out.push(...a, ...c, ...b) : out.push(...a, ...b, ...c));
  for (let i = 0; i < seg; i++) {
    const a0 = (2 * Math.PI * i) / seg, a1 = (2 * Math.PI * (i + 1)) / seg;
    const p0 = [cx + r * Math.cos(a0), cz + r * Math.sin(a0)], p1 = [cx + r * Math.cos(a1), cz + r * Math.sin(a1)];
    // side (outward normal for a solid cylinder)
    tri([p0[0], y0, p0[1]], [p1[0], y1, p1[1]], [p1[0], y0, p1[1]]);
    tri([p0[0], y0, p0[1]], [p0[0], y1, p0[1]], [p1[0], y1, p1[1]]);
    if (caps) { tri([cx, y0, cz], [p0[0], y0, p0[1]], [p1[0], y0, p1[1]]); tri([cx, y1, cz], [p1[0], y1, p1[1]], [p0[0], y1, p0[1]]); }
  }
  return out;
}
const rotY = (t: Float32Array, deg: number, cx: number, cz: number) => {
  const o = Float32Array.from(t), c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  for (let i = 0; i < o.length; i += 3) { const x = t[i] - cx, z = t[i + 2] - cz; o[i] = cx + c * x + s * z; o[i + 2] = cz - s * x + c * z; }
  return o;
};

// ---- mass and inertia
{
  const m = massProps(box(10, 20, 30, 110, 220, 330)); // 100 × 200 × 300
  check(Math.abs(m.volume - 6e6) < 1 && Math.abs(m.com[0] - 60) < 1e-6 && Math.abs(m.com[1] - 120) < 1e-6 && Math.abs(m.com[2] - 180) < 1e-6, "box volume and balance point");
  const I = (a: number, b: number) => (6e6 * (a * a + b * b)) / 12;
  check(Math.abs(m.inertia[0] / I(200, 300) - 1) < 1e-9 && Math.abs(m.inertia[1] / I(100, 300) - 1) < 1e-9 && Math.abs(m.inertia[2] / I(100, 200) - 1) < 1e-9 && Math.abs(m.inertia[3]) < 1e-3, "box inertia = m(b² + c²)/12 about each axis");
  const c = massProps(Float32Array.from(cylY(0, 0, 10, 0, 40, 256)));
  check(Math.abs(c.volume / (Math.PI * 100 * 40) - 1) < 1e-3 && Math.abs(c.inertia[1] / (c.volume * 100 / 2) - 1) < 2e-3, "cylinder volume πr²h and inertia about its axis ½mr²");
}

// ---- round faces and hinges
{
  const side = Float32Array.from(cylY(5, 7, 4, 0, 20, 48, false, false));
  const f = fitRoundFace(side)!;
  check(!!f && Math.abs(Math.abs(f.axis[1]) - 1) < 1e-6 && Math.abs(f.radius - 4) < 0.02 && Math.abs(f.point[0] - 5) < 0.01 && Math.abs(f.point[2] - 7) < 0.01 && Math.abs(f.point[1] - 10) < 0.01 && !f.hole && f.sweep > 6, "a pin's side: axis, centre, radius, and that it faces outward");
  const hole = fitRoundFace(Float32Array.from(cylY(5, 7, 4, 0, 20, 48, true, false)))!;
  check(!!hole && hole.hole, "the same surface inside out is a hole");
  check(fitRoundFace(box(0, 0, 0, 10, 10, 10)) === null && fitRoundFace(box(0, 0, 0, 10, 10, 10).subarray(0, 18)) === null, "flat faces and whole boxes are not round");
  // A plate with a hole wall (as separate surfaces) and a pin through it
  const plate = Float32Array.from([...box(-20, 0, -20, 20, 5, 20), ...cylY(0, 0, 4, 0, 5, 48, true, false)]);
  const pin = Float32Array.from(cylY(0, 0, 3.9, -5, 10, 48));
  const faces = [roundFaces(plate), roundFaces(pin)];
  const g = guessHinges(faces);
  check(faces[0].length === 1 && faces[0][0].hole && faces[1].length === 1 && !faces[1][0].hole, "round faces found: one hole in the plate, one pin");
  check(g.length === 1 && g[0].a === 0 && g[0].b === 1 && Math.abs(Math.abs(g[0].axis[1]) - 1) < 1e-6 && Math.hypot(g[0].point[0], g[0].point[2]) < 0.05, `a pin in a hole is offered as a hinge (${g[0]?.why})`);
  const far = guessHinges([faces[0], roundFaces(Float32Array.from(cylY(30, 0, 3.9, -5, 10, 48)))]);
  check(far.length === 0, "a pin somewhere else is not");
}

// ---- physics
const noGround = { ...DEFAULT_OPTIONS, ground: false };
{
  // Free fall: ½·g·t² = 1226 mm after 0.5 s
  const w = await MotionWorld.create([{ id: "b", tris: box(0, 0, 1000, 20, 20, 1020), density: 2700, anchored: false }], [], noGround);
  w.advance(0.5);
  const d = -w.pose("b")!.p[2];
  check(Math.abs(d - 1226.25) / 1226.25 < 0.02, `free fall: ${d.toFixed(0)} mm in 0.5 s (½gt² = 1226 mm)`);
  check(Math.abs(w.bodies[0].mass - 0.0216) < 1e-6, `mass of a 20 mm aluminium cube: ${(w.bodies[0].mass * 1000).toFixed(1)} g`);
  w.free();
}
{
  // A bar hung from one end, swinging through a small angle: period T = 2π·√(I / (m·g·d))
  const L = 200, wd = 10;
  const bar = rotY(box(-wd / 2, -wd / 2, -L, wd / 2, wd / 2, 0), 8, 0, 0); // hanging from the origin, pulled 8° aside
  const w = await MotionWorld.create([{ id: "bar", tris: bar, density: 7850, anchored: false }], [{ id: "j", kind: "hinge", a: "bar", b: null, point: [0, 0, 0], axis: [0, 1, 0] }], noGround);
  const I = (L * L + wd * wd) / 12 + (L / 2) ** 2, T = 2 * Math.PI * Math.sqrt((I * 1e-6) / (9.81 * (L / 2) * 1e-3)) * (1 + (8 * Math.PI / 180) ** 2 / 16);
  // Time three full swings from the turning points of the swing angle
  const angle = () => { const q = w.pose("bar")!.q; return 2 * Math.atan2(q[1], q[3]); };
  let prev = angle(), dir = 0;
  const turns: number[] = [];
  for (let i = 0; i < 240 * 4 && turns.length < 7; i++) {
    w.advance(1 / 240);
    const a = angle(), nd = Math.sign(a - prev);
    if (dir && nd && nd !== dir) turns.push(w.time);
    if (nd) dir = nd;
    prev = a;
  }
  const measured = (turns[6] - turns[0]) / 3;
  check(turns.length === 7 && Math.abs(measured - T) / T < 0.02, `pendulum period ${measured.toFixed(3)} s (theory ${T.toFixed(3)} s)`);
  const p = w.pose("bar")!.p;
  check(Math.hypot(p[0], p[1], p[2]) < 0.5, `the hinge holds: its pivot has drifted ${Math.hypot(p[0], p[1], p[2]).toFixed(3)} mm`);
  w.free();
}
{
  // A motor at 60 turns per minute turns the part once a second
  const w = await MotionWorld.create([{ id: "arm", tris: box(-5, -5, 0, 5, 5, 60), density: 1240, anchored: false }], [{ id: "j", kind: "hinge", a: "arm", b: null, point: [0, 0, 0], axis: [0, 1, 0], motor: 60 }], noGround);
  w.advance(0.75);
  const s = w.speed("arm")!;
  const q = w.pose("arm")!.q, turned = Math.abs(2 * Math.atan2(Math.abs(q[1]), q[3])) * 180 / Math.PI;
  check(Math.abs(s.spin - 60) < 2, `motor speed ${s.spin.toFixed(1)} turns/min (asked 60)`);
  check(Math.abs(turned - 90) < 8 || Math.abs(turned - 270) < 8, `after 0.75 s it has turned about three-quarters of the way round`);
  w.free();
}
{
  // A slider only moves along its axis; a block on the floor stays put
  const w = await MotionWorld.create([
    { id: "slide", tris: box(0, 0, 100, 20, 20, 120), density: 2700, anchored: false },
    { id: "rest", tris: box(100, 0, 0, 140, 40, 40), density: 2700, anchored: false },
  ], [{ id: "j", kind: "slider", a: "slide", b: null, point: [10, 10, 110], axis: [1, 0, 0] }], DEFAULT_OPTIONS);
  w.advance(1);
  const a = w.pose("slide")!.p, b = w.pose("rest")!.p;
  check(Math.abs(a[2]) < 0.5 && Math.abs(a[1]) < 0.5, `a slider along X doesn't drop under gravity (moved ${a[2].toFixed(3)} mm down)`);
  check(Math.hypot(b[0], b[1], b[2]) < 0.5, `a block resting on the floor stays put (moved ${Math.hypot(b[0], b[1], b[2]).toFixed(3)} mm)`);
  w.free();
}

{
  // A universal joint: two shafts 25° apart joined through a cross, each shaft hinged to a fixed frame.
  // Driving one shaft at 30 turns/min must carry the other round with it, and nothing may drift apart.
  const d = [Math.cos(25 * Math.PI / 180), Math.sin(25 * Math.PI / 180), 0] as [number, number, number];
  const along = (t: Float32Array) => { const o = Float32Array.from(t); for (let i = 0; i < o.length; i += 3) { const x = t[i], y = t[i + 1]; o[i] = d[0] * x - d[1] * y; o[i + 1] = d[1] * x + d[0] * y; } return o; };
  const w = await MotionWorld.create([
    { id: "frame", tris: box(-80, -40, -60, 80, 60, -50), density: 7850, anchored: true },
    { id: "a", tris: box(-70, -6, -6, -8, 6, 6), density: 7850, anchored: false },
    { id: "cross", tris: box(-7, -7, -7, 7, 7, 7), density: 7850, anchored: false },
    { id: "b", tris: along(box(8, -6, -6, 70, 6, 6)), density: 7850, anchored: false },
  ], [
    { id: "1", kind: "hinge", a: "a", b: "frame", point: [-50, 0, 0], axis: [1, 0, 0], motor: 30 },
    { id: "2", kind: "hinge", a: "cross", b: "a", point: [0, 0, 0], axis: [0, 1, 0] },
    { id: "3", kind: "hinge", a: "b", b: "cross", point: [0, 0, 0], axis: [0, 0, 1] },
    { id: "4", kind: "hinge", a: "b", b: "frame", point: [50 * d[0], 50 * d[1], 0], axis: d },
  ], noGround); // it sits around z = 0, where the floor would be
  w.advance(4); // two turns of the driving shaft
  const turns = (id: string) => { const q = w.pose(id)!.q; return (2 * Math.acos(Math.min(1, Math.abs(q[3]))) * 180) / Math.PI; };
  // The driven shaft's speed swings between ω·cos β and ω/cos β each half turn (27.2 to 33.1 turns/min at 25°)
  let lo = Infinity, hi = 0;
  for (let i = 0; i < 480; i++) { w.advance(1 / 240); const v = w.speed("b")!.spin; lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const sa = w.speed("a")!.spin, drift = Math.hypot(...w.pose("cross")!.p);
  check(Math.abs(sa - 30) < 1 && Math.abs(lo - 30 * d[0]) < 1 && Math.abs(hi - 30 / d[0]) < 1, `universal joint at 25°: driven at ${sa.toFixed(1)} turns/min, the other shaft swings between ${lo.toFixed(1)} and ${hi.toFixed(1)} (theory 27.2 to 33.1)`);
  check(drift < 1.5, `its cross stays on centre (drifted ${drift.toFixed(2)} mm after two turns)`);
  void turns;
  // A hard pull by hand must not drag the joint apart, and the motor must take over again once it's let go
  w.grabAt("b", [30 * d[0], 30 * d[1], 6]);
  let worst = 0;
  for (let i = 0; i < 240; i++) { w.dragTo([30 + i, 150 * Math.sin(i / 20), 200]); w.advance(1 / 60); worst = Math.max(worst, Math.hypot(...w.pose("cross")!.p)); }
  w.release();
  w.advance(1);
  check(worst < 0.5, `a hard pull on a shaft doesn't drag the joint apart (cross moved at most ${worst.toFixed(2)} mm)`);
  check(Math.abs(w.speed("a")!.spin - 30) < 1, `after letting go the motor is back at ${w.speed("a")!.spin.toFixed(1)} turns/min`);
  w.free();
}

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("all passed");
