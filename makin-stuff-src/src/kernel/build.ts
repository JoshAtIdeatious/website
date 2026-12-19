// Turns SceneNodes into OpenCascade B-rep solids via replicad.
// Every function here returns a shape the caller owns (and must delete or keep).
import {
  assembleWire, draw, drawCircle, drawEllipse, drawPolysides, importSTEP, loft, makeBaseBox, makeBezierCurve, makeCircle, genericSweep, makeCompound, makeLine, makeThreePointArc, makeCylinder, makeSphere,
} from "replicad";
import { geometryKey } from "../model.ts";
import type { Shape3D } from "replicad";
import type { SceneNode, SketchEntity } from "../model.ts";
import { findLoops, loopDepths } from "../sketch/geom.ts";
import { isFancy, sectionPoints } from "../sketch/sections.ts";

export class BuildError extends Error {}

const stepCache = new Map<string, Shape3D>();

async function importStepCached(data: string): Promise<Shape3D> {
  let s = stepCache.get(data);
  if (!s) {
    const imported = await importSTEP(new Blob([data]));
    s = imported as Shape3D;
    stepCache.set(data, s);
  }
  return s.clone();
}

function pos(v: number, fallback: number): number {
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

type V3 = [number, number, number];
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A smooth wire through the points: a chain of cubic Béziers with Catmull-Rom tangents. */
function splineWire(q: number[][]) {
  const N = q.length, Q = (i: number) => q[Math.max(0, Math.min(N - 1, i))];
  const edges = [];
  for (let i = 0; i < N - 1; i++) {
    const a = Q(i - 1), b = Q(i), c = Q(i + 1), d = Q(i + 2);
    const ta = i === 0 ? [0, 1, 2].map((k) => 2 * (c[k] - b[k])) : [0, 1, 2].map((k) => c[k] - a[k]);
    const td = i === N - 2 ? [0, 1, 2].map((k) => 2 * (c[k] - b[k])) : [0, 1, 2].map((k) => d[k] - b[k]);
    edges.push(makeBezierCurve([
      b as V3, [b[0] + ta[0] / 6, b[1] + ta[1] / 6, b[2] + ta[2] / 6],
      [c[0] - td[0] / 6, c[1] - td[1] / 6, c[2] - td[2] / 6], c as V3,
    ]));
  }
  return assembleWire(edges);
}

/**
 * The outer outline of a sketch as a 3D wire: sketch (x, y) points are placed by `map`; `normal` is the plane's
 * normal (for full circles). Holes inside the outline are ignored (profiles for sweeps and lofts).
 */
function outlineWire(sketch: SketchEntity[], map: (x: number, y: number) => V3, normal: V3) {
  const loops = findLoops(sketch);
  if (!loops.length) throw new BuildError("The profile sketch has no closed outline");
  const size = (l: (typeof loops)[number]) => {
    if (l.kind === "circle") return Math.PI * l.r * l.r;
    let a = 0;
    for (const sg of l.segs) a += sg.a[0] * sg.b[1] - sg.b[0] * sg.a[1];
    return Math.abs(a / 2);
  };
  const outer = loops.reduce((a, b) => (size(b) > size(a) ? b : a));
  if (outer.kind === "circle") {
    const c = map(outer.c[0], outer.c[1]), e = map(outer.c[0] + outer.r, outer.c[1]);
    return assembleWire([makeCircle(Math.hypot(e[0] - c[0], e[1] - c[1], e[2] - c[2]), c, normal)]);
  }
  return assembleWire(outer.segs.map((sg) => sg.kind === "line"
    ? makeLine(map(sg.a[0], sg.a[1]), map(sg.b[0], sg.b[1]))
    : makeThreePointArc(map(sg.a[0], sg.a[1]), map(sg.m![0], sg.m![1]), map(sg.b[0], sg.b[1]))));
}

/** Builds a node in its own local frame (ignores its position/rotation). */
export async function buildLocal(n: SceneNode): Promise<Shape3D | null> {
  const p = n.params;
  let shape: Shape3D | null;
  switch (n.kind) {
    case "box":
      shape = makeBaseBox(pos(p.width, 20), pos(p.depth, 20), pos(p.height, 20));
      break;
    case "cylinder":
      shape = makeCylinder(pos(p.diameter, 20) / 2, pos(p.height, 20));
      break;
    case "tube": {
      const r = pos(p.diameter, 20) / 2;
      const h = pos(p.height, 20);
      const ri = r - pos(p.wall, 2);
      const outer = makeCylinder(r, h);
      if (ri <= 0.001) { shape = outer; break; }
      const inner = makeCylinder(ri, h + 2, [0, 0, -1]);
      shape = outer.cut(inner);
      outer.delete(); inner.delete();
      break;
    }
    case "sphere": {
      const r = pos(p.diameter, 20) / 2;
      shape = makeSphere(r).translate(0, 0, r);
      break;
    }
    case "cone": {
      const rb = Math.max(0, p.bottom ?? 20) / 2;
      const rt = Math.max(0, p.top ?? 0) / 2;
      const h = pos(p.height, 20);
      if (rb < 1e-4 && rt < 1e-4) throw new BuildError("Cone needs a top or bottom diameter");
      let pen = draw([0, 0]);
      if (rb > 1e-4) pen = pen.lineTo([rb, 0]);
      pen = pen.lineTo([rt > 1e-4 ? rt : 0, h]);
      if (rt > 1e-4) pen = pen.lineTo([0, h]);
      shape = pen.close().sketchOnPlane("XZ").revolve([0, 0, 1]) as Shape3D;
      break;
    }
    case "torus": {
      const d = pos(p.diameter, 30);
      const t = Math.min(pos(p.thickness, 6), d / 2 - 0.01);
      const r = t / 2;
      const R = (d - t) / 2;
      shape = (drawCircle(r).translate(R, 0).sketchOnPlane("XZ").revolve([0, 0, 1]) as Shape3D).translate(0, 0, r);
      break;
    }
    case "prism": {
      const sides = Math.max(3, Math.min(64, Math.round(p.sides || 6)));
      shape = drawPolysides(pos(p.diameter, 20) / 2, sides).sketchOnPlane("XY").extrude(pos(p.height, 10)) as Shape3D;
      break;
    }
    case "wedge": {
      const w = pos(p.width, 20), d = pos(p.depth, 20), h = pos(p.height, 20);
      shape = draw([-w / 2, 0]).lineTo([w / 2, 0]).lineTo([-w / 2, h]).close()
        .sketchOnPlane("XZ").extrude(d) as Shape3D;
      shape = recenterY(shape);
      break;
    }
    case "slot": {
      const w = pos(p.width, 10);
      const L = Math.max(pos(p.length, 30), w + 0.01);
      const r = w / 2, a = L / 2 - r;
      shape = draw([-a, -r]).lineTo([a, -r]).threePointsArcTo([a, r], [L / 2, 0])
        .lineTo([-a, r]).threePointsArcTo([-a, -r], [-L / 2, 0]).close()
        .sketchOnPlane("XY").extrude(pos(p.height, 10)) as Shape3D;
      break;
    }
    case "profile": {
      if (n.sketch) { shape = buildSketch(n.sketch, pos(p.height, 10)); break; }
      const pts = cleanPoints(n.points ?? []);
      if (pts.length < 3) throw new BuildError("Sketch needs at least 3 points");
      let pen = draw(pts[0]);
      for (let i = 1; i < pts.length; i++) pen = pen.lineTo(pts[i]);
      shape = pen.close().sketchOnPlane("XY").extrude(pos(p.height, 10)) as Shape3D;
      break;
    }
    case "loft": {
      const secs = n.sections ?? [];
      if (secs.length < 2) throw new BuildError("A loft needs at least two sections");
      if (secs.some(isFancy)) {
        // Shaped sections. Pointed ends become a tiny closing section.
        const all = [...secs];
        if (p.startTip > 0) all.unshift({ ...secs[0], z: secs[0].z - p.startTip, rx: 0.3, ry: 0.3, camber: 0, rot: 0 });
        if (p.endTip > 0) { const l = secs[secs.length - 1]; all.push({ ...l, z: l.z + p.endTip, rx: 0.3, ry: 0.3, camber: 0, rot: 0 }); }
        // Each outline is a closed chain of cubic Béziers through the points (Catmull-Rom tangents), built in 3D.
        // This gives valid faces and solids (so exports stay true solids) and reliable booleans.
        const wires = all.map((sc) => {
          const q = sectionPoints({ ...sc, rx: Math.max(sc.rx, 0.01), ry: Math.max(sc.ry, 0.01) }, 12);
          const N = q.length, Q = (i: number) => q[(i + N) % N];
          const edges = [];
          for (let i = 0; i < N; i++) {
            const a = Q(i - 1), b = Q(i), c = Q(i + 1), d = Q(i + 2);
            edges.push(makeBezierCurve([
              [b[0], b[1], sc.z],
              [b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, sc.z],
              [c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, sc.z],
              [c[0], c[1], sc.z],
            ]));
          }
          return assembleWire(edges);
        });
        shape = loft(wires, { ruled: false }) as Shape3D;
        break;
      }
      const cfg: any = { ruled: false };
      if (p.startTip > 0) cfg.startPoint = [secs[0].cx, secs[0].cy, secs[0].z - p.startTip];
      if (p.endTip > 0) { const l = secs[secs.length - 1]; cfg.endPoint = [l.cx, l.cy, l.z + p.endTip]; }
      const sketches = secs.map((sc) => {
        const rx = Math.max(sc.rx, 0.01), ry = Math.max(sc.ry, 0.01);
        let e = rx >= ry ? drawEllipse(rx, ry) : drawEllipse(ry, rx).rotate(90);
        if (sc.rot) e = e.rotate(sc.rot);
        return e.translate(sc.cx, sc.cy).sketchOnPlane("XY", sc.z) as any;
      });
      shape = sketches[0].loftWith(sketches.slice(1), cfg) as Shape3D;
      break;
    }
    case "pipe": {
      // A round bar swept along a smooth curve (Catmull-Rom Bézier chain) through the path points.
      const q = n.path ?? [];
      if (q.length < 2) throw new BuildError("A pipe needs at least two points");
      const spine = splineWire(q);
      const profile = assembleWire([makeCircle(pos(p.diameter, 4) / 2, spine.startPoint, spine.tangentAt(0))]);
      shape = genericSweep(profile, spine, { frenet: false, transitionMode: "round" }) as Shape3D;
      break;
    }
    case "sweep": {
      // A profile (circle, rectangle or a sketch outline) carried along a 3D curve, square to it at the start.
      const q = n.path ?? [];
      if (q.length < 2) throw new BuildError("A sweep needs a path with at least two points");
      const spine = q.length === 2 ? assembleWire([makeLine(q[0], q[1])]) : splineWire(q);
      const o = spine.startPoint, t0 = spine.tangentAt(0);
      const t: V3 = norm([t0.x, t0.y, t0.z]);
      const up: V3 = Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const u = norm(cross(up, t)), v = cross(t, u);
      const at = (x: number, y: number): V3 => [o.x + u[0] * x + v[0] * y, o.y + u[1] * x + v[1] * y, o.z + u[2] * x + v[2] * y];
      let wire;
      if (p.shape === 1) {
        const w = pos(p.width, 8) / 2, h = pos(p.height, 4) / 2;
        const c = [at(-w, -h), at(w, -h), at(w, h), at(-w, h)];
        wire = assembleWire(c.map((pt, i) => makeLine(pt, c[(i + 1) % 4])));
      } else if (p.shape === 2 && n.sketch?.length) {
        wire = outlineWire(n.sketch, (x, y) => at(x, y), t);
      } else {
        wire = assembleWire([makeCircle(pos(p.diameter, 6) / 2, [o.x, o.y, o.z], [t[0], t[1], t[2]])]);
      }
      shape = genericSweep(wire, spine, { frenet: false, transitionMode: "round" }) as Shape3D;
      break;
    }
    case "skin": {
      // Loft through profiles: each profile's outline, placed where it was sketched, joined by a smooth skin.
      const profs = n.profiles ?? [];
      if (profs.length < 2) throw new BuildError("A loft needs at least two profiles");
      const wires = profs.map((pr) => {
        const m = pr.matrix;
        const map = (x: number, y: number): V3 => [m[0] * x + m[4] * y + m[12], m[1] * x + m[5] * y + m[13], m[2] * x + m[6] * y + m[14]];
        return outlineWire(pr.sketch, map, norm([m[8], m[9], m[10]]));
      });
      shape = loft(wires, { ruled: !!p.ruled }) as Shape3D;
      break;
    }
    case "plane":
    case "curve":
      return null; // reference geometry: drawn by the viewport, never part of the solid
    case "step":
      if (!n.data) throw new BuildError("Missing STEP data");
      shape = await importStepCached(n.data);
      break;
    case "group":
      shape = await buildGroup(n);
      break;
    case "mesh":
      return null; // meshes are display-only; they never go through the kernel
    default:
      throw new BuildError(`Unknown shape: ${n.kind}`);
  }
  if (shape && n.edge.type !== "none" && n.edge.size > 0) shape = applyEdges(shape, n);
  if (shape && n.mirror) shape = shape.mirror("YZ", [0, 0, 0]) as Shape3D; // a true mirrored solid
  return shape;
}

/** Exact solid from sketch profiles: true lines, arcs and circles; loops inside loops become holes. */
function buildSketch(entities: SketchEntity[], height: number): Shape3D {
  const loops = loopDepths(findLoops(entities));
  if (!loops.length) throw new BuildError("This sketch has no closed shape to extrude. Close an outline, or draw a rectangle or circle.");
  const drawings = loops.map(({ loop, depth }) => {
    let d;
    if (loop.kind === "circle") d = drawCircle(loop.r).translate(loop.c[0], loop.c[1]);
    else {
      let pen = draw(loop.segs[0].a);
      for (const sg of loop.segs) pen = sg.kind === "line" ? pen.lineTo(sg.b) : pen.threePointsArcTo(sg.b, sg.m!);
      d = pen.close();
    }
    return { d, depth };
  }).sort((a, b) => a.depth - b.depth);
  let acc = drawings[0].d;
  for (let i = 1; i < drawings.length; i++) acc = drawings[i].depth % 2 === 0 ? acc.fuse(drawings[i].d) : acc.cut(drawings[i].d);
  return (acc.sketchOnPlane("XY") as any).extrude(height) as Shape3D;
}

function recenterY(s: Shape3D): Shape3D {
  const [[, y0], [, y1]] = s.boundingBox.bounds;
  return s.translate(0, -(y0 + y1) / 2, 0);
}

function cleanPoints(pts: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const q of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) > 1e-6) out.push([q[0], q[1]]);
  }
  if (out.length > 2) {
    const a = out[0], b = out[out.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) out.pop();
  }
  return out;
}

function applyEdges(shape: Shape3D, n: SceneNode): Shape3D {
  const { type, size, which } = n.edge;
  const [[, , z0], [, , z1]] = shape.boundingBox.bounds;
  // inPlane keeps only edges lying in the plane; a box test would also catch vertical edges that touch it.
  const filter =
    which === "top" ? (e: any) => e.inPlane("XY", z1)
    : which === "bottom" ? (e: any) => e.inPlane("XY", z0)
    : which === "vertical" ? (e: any) => e.inDirection("Z")
    : undefined;
  try {
    const out = type === "fillet" ? shape.fillet(size, filter) : shape.chamfer(size, filter);
    if (out !== shape) shape.delete();
    return out;
  } catch {
    shape.delete();
    throw new BuildError(`A ${size} mm ${type === "fillet" ? "round" : "chamfer"} doesn't fit these edges. Try a smaller size, or pick different edges.`);
  }
}

/** Applies the node's rotation (Z, then Y, then X, about world axes) and position. Consumes `s`. */
export function placeShape(s: Shape3D, n: SceneNode): Shape3D {
  const [rx, ry, rz] = n.rotation;
  if (rz) s = s.rotate(rz, [0, 0, 0], [0, 0, 1]);
  if (ry) s = s.rotate(ry, [0, 0, 0], [0, 1, 0]);
  if (rx) s = s.rotate(rx, [0, 0, 0], [1, 0, 0]);
  const [x, y, z] = n.position;
  if (x || y || z) s = s.translate(x, y, z);
  return s;
}

// Part-built groups, so a change near the end of a part doesn't redo everything before it. Dropping one more hole
// onto a detailed part then costs one cut, not a rebuild of every feature. Keyed by what went into each stage.
const stages = new Map<string, Shape3D>();
const MAX_STAGES = 12;

function stageGet(key: string): Shape3D | null {
  const hit = stages.get(key);
  if (!hit) return null;
  stages.delete(key); stages.set(key, hit); // most recently used last
  return hit.clone();
}

function stagePut(key: string, s: Shape3D) {
  if (stages.has(key)) return;
  stages.set(key, s.clone());
  while (stages.size > MAX_STAGES) {
    const first = stages.keys().next().value!;
    stages.get(first)?.delete();
    stages.delete(first);
  }
}

/** Everything about a child that affects the group's solid: its shape and where it sits. */
const childKey = (c: SceneNode) => `${geometryKey(c)}@${c.position.join(",")}/${c.rotation.join(",")}`;

async function buildGroup(g: SceneNode): Promise<Shape3D | null> {
  const kids = (g.children ?? []).filter((c) => c.visible && c.kind !== "mesh");
  const solidCount = kids.filter((c) => !c.hole).length;
  const intersect = !!g.params.intersect && solidCount > 1;
  // Detailed assemblies are kept as separate parts (see buildGroupWhole)
  const heavy = g.edge.type === "none" && (!!g.params.assembly || solidCount > 80 || kids.some((c) => c.kind === "loft" && !c.hole));
  if (solidCount > 0 && !intersect && !heavy) return buildGroupStaged(kids);
  return buildGroupWhole(g);
}

/** The usual group (solids fused, then each hole cut in turn), reusing the latest part-built stage it can. */
async function buildGroupStaged(kids: SceneNode[]): Promise<Shape3D | null> {
  const solidKids = kids.filter((c) => !c.hole), holeKids = kids.filter((c) => c.hole);
  const place = async (c: SceneNode) => { const local = await buildLocal(c); return local ? placeShape(local, c) : null; };
  // Stage keys: the fused solids, then that plus each hole in order
  const keys: string[] = ["S:" + solidKids.map(childKey).join("|")];
  for (const hk of holeKids) keys.push(keys[keys.length - 1] + "|H:" + childKey(hk));
  let body: Shape3D | null = null, done = -1; // `done` = index into keys of the stage `body` is at
  for (let i = keys.length - 1; i >= 0 && !body; i--) { body = stageGet(keys[i]); if (body) done = i; }
  if (!body) {
    for (const c of solidKids) {
      const s = await place(c);
      if (!s) continue;
      if (!body) { body = s; continue; }
      const next: Shape3D = body.fuse(s);
      body.delete(); s.delete();
      body = next;
    }
    if (!body) return null;
    done = 0;
    stagePut(keys[0], body);
  }
  // Cut holes one at a time: fusing many separate tools first (e.g. concentric rings) can break the boolean.
  for (let i = done; i < holeKids.length; i++) {
    const tool = await place(holeKids[i]);
    if (tool) {
      const cut: Shape3D = body.cut(tool);
      body.delete(); tool.delete();
      body = cut;
    }
    // Keep the last two stages: the whole part (for the next hole added) and the part before its last hole
    // (for when that hole is being dragged or resized)
    if (i + 1 >= holeKids.length - 1) stagePut(keys[i + 1], body);
  }
  try {
    return body.simplify();
  } catch {
    return body;
  }
}

async function buildGroupWhole(g: SceneNode): Promise<Shape3D | null> {
  const solids: Shape3D[] = [];
  const holes: Shape3D[] = [];
  for (const c of g.children ?? []) {
    if (!c.visible || c.kind === "mesh") continue;
    const local = await buildLocal(c);
    if (!local) continue;
    (c.hole ? holes : solids).push(placeShape(local, c));
  }
  const fuseAll = (list: Shape3D[]): Shape3D => {
    let acc = list[0];
    for (let i = 1; i < list.length; i++) {
      const next = acc.fuse(list[i]);
      acc.delete(); list[i].delete();
      acc = next;
    }
    return acc;
  };
  if (!solids.length) return holes.length ? fuseAll(holes) : null;
  // Boolean intersect: keep only the volume the solids share, then cut any holes.
  if (g.params.intersect && solids.length > 1) {
    let acc = solids[0];
    for (let i = 1; i < solids.length; i++) { const next = acc.intersect(solids[i]); acc.delete(); solids[i].delete(); acc = next; }
    for (const tool of holes) { const cut = acc.cut(tool); acc.delete(); tool.delete(); acc = cut; }
    return acc;
  }
  // Detailed assemblies (many parts, or curved lofts): don't merge everything into one solid, which is
  // very slow on complex surfaces. Keep the parts as an assembly and cut each hole only from parts it touches.
  const heavy = g.edge.type === "none" && (!!g.params.assembly || solids.length > 80 || (g.children ?? []).some((c) => c.kind === "loft" && !c.hole));
  if (heavy) {
    const overlaps = (a: Shape3D, b: Shape3D) => {
      const [[a0, a1, a2], [a3, a4, a5]] = a.boundingBox.bounds, [[b0, b1, b2], [b3, b4, b5]] = b.boundingBox.bounds;
      return a0 <= b3 && b0 <= a3 && a1 <= b4 && b1 <= a4 && a2 <= b5 && b2 <= a5;
    };
    for (const tool of holes) {
      for (let i = 0; i < solids.length; i++) {
        if (!overlaps(solids[i], tool)) continue;
        const cut = solids[i].cut(tool);
        solids[i].delete();
        solids[i] = cut;
      }
      tool.delete();
    }
    return solids.length === 1 ? solids[0] : (makeCompound(solids) as Shape3D);
  }
  let body = fuseAll(solids);
  // Cut holes one at a time: fusing many separate tools first (e.g. concentric rings) can break the boolean.
  for (const tool of holes) {
    const cut = body.cut(tool);
    body.delete(); tool.delete();
    body = cut;
  }
  try {
    const simple = body.simplify();
    return simple;
  } catch {
    return body;
  }
}

export interface MeshData {
  vertices: Float32Array;
  normals: Float32Array;
  triangles: Uint32Array;
  edges: Float32Array;
  /** Per-edge ranges into `edges` as [firstPoint, pointCount] pairs (points come in segment pairs). */
  edgeGroups: Uint32Array;
}

export function meshShape(s: Shape3D, tolerance: number, angularTolerance: number, withEdges = true): MeshData {
  const m = s.mesh({ tolerance, angularTolerance });
  const e = withEdges ? s.meshEdges({ tolerance, angularTolerance }) : { lines: [] as number[], edgeGroups: [] };
  return {
    vertices: Float32Array.from(m.vertices),
    normals: Float32Array.from(m.normals),
    triangles: Uint32Array.from(m.triangles),
    edges: Float32Array.from(e.lines),
    edgeGroups: Uint32Array.from(e.edgeGroups.flatMap((g) => [g.start, g.count])),
  };
}

/** A sensible chord tolerance for a shape of this size. */
export function toleranceFor(s: Shape3D, fine: boolean): number {
  const [[x0, y0, z0], [x1, y1, z1]] = s.boundingBox.bounds;
  const diag = Math.hypot(x1 - x0, y1 - y0, z1 - z0) || 1;
  return Math.max(fine ? 0.003 : 0.004, diag * (fine ? 0.00004 : 0.00006));
}

/**
 * Curves are kept smooth by the distance limit above (a fraction of the part's size). The angle limit is only
 * a backstop: a tight one explodes the triangle count on thin, sharply curved surfaces like wing edges.
 */
export const DISPLAY_ANGLE = 0.15;
