import * as THREE from "three";
import type { SceneNode, SketchEntity } from "../model.ts";
import { findLoops, loopDepths } from "../sketch/geom.ts";

/**
 * Fast three.js stand-ins for primitive shapes, matching the kernel's local-frame conventions
 * (base on Z=0, centred on XY). Used for drag previews and feature highlights while the exact
 * B-rep is being rebuilt. Returns null for shapes without a cheap preview (groups, imports).
 */
export function previewGeometry(n: SceneNode): THREE.BufferGeometry | null {
  const p = n.params;
  const pos = (v: number, f: number) => (Number.isFinite(v) && v > 0 ? v : f);
  const lathe = (pts: [number, number][]) => {
    const g = new THREE.LatheGeometry(pts.map(([r, z]) => new THREE.Vector2(r, z)), 64);
    g.rotateX(Math.PI / 2);
    return g;
  };
  switch (n.kind) {
    case "box": {
      const w = pos(p.width, 20), d = pos(p.depth, 20), h = pos(p.height, 20);
      return new THREE.BoxGeometry(w, d, h).translate(0, 0, h / 2);
    }
    case "cylinder": {
      const r = pos(p.diameter, 20) / 2, h = pos(p.height, 20);
      return lathe([[0, 0], [r, 0], [r, h], [0, h]]);
    }
    case "tube": {
      const r = pos(p.diameter, 20) / 2, h = pos(p.height, 20), ri = Math.max(0.001, r - pos(p.wall, 2));
      return lathe([[ri, 0], [r, 0], [r, h], [ri, h], [ri, 0]]);
    }
    case "cone": {
      const rb = Math.max(0, p.bottom ?? 20) / 2, rt = Math.max(0, p.top ?? 0) / 2, h = pos(p.height, 20);
      return lathe([[0, 0], [Math.max(rb, 0.001), 0], [Math.max(rt, 0.001), h], [0, h]]);
    }
    case "sphere": {
      const r = pos(p.diameter, 20) / 2;
      return new THREE.SphereGeometry(r, 48, 24).translate(0, 0, r);
    }
    case "torus": {
      const d = pos(p.diameter, 30), t = Math.min(pos(p.thickness, 6), d / 2 - 0.01);
      return new THREE.TorusGeometry((d - t) / 2, t / 2, 24, 64).translate(0, 0, t / 2);
    }
    case "prism": {
      const sides = Math.max(3, Math.min(64, Math.round(p.sides || 6)));
      const r = pos(p.diameter, 20) / 2, h = pos(p.height, 10);
      const g = new THREE.CylinderGeometry(r, r, h, sides);
      g.rotateX(Math.PI / 2);
      return g.translate(0, 0, h / 2);
    }
    case "wedge": {
      const w = pos(p.width, 20), d = pos(p.depth, 20), h = pos(p.height, 20);
      const s = new THREE.Shape([new THREE.Vector2(-w / 2, 0), new THREE.Vector2(w / 2, 0), new THREE.Vector2(-w / 2, h)]);
      const g = new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false });
      g.rotateX(Math.PI / 2);
      return g.translate(0, d / 2, 0);
    }
    case "slot": {
      const w = pos(p.width, 10), L = Math.max(pos(p.length, 30), w + 0.01), h = pos(p.height, 10);
      const r = w / 2, a = L / 2 - r;
      const s = new THREE.Shape();
      s.moveTo(-a, -r); s.lineTo(a, -r); s.absarc(a, 0, r, -Math.PI / 2, Math.PI / 2, false);
      s.lineTo(-a, r); s.absarc(-a, 0, r, Math.PI / 2, Math.PI * 1.5, false);
      return new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: false, curveSegments: 24 });
    }
    case "profile": {
      if (n.sketch) return sketchGeometry(n.sketch, pos(p.height, 10));
      const pts = n.points ?? [];
      if (pts.length < 3) return null;
      const s = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
      return new THREE.ExtrudeGeometry(s, { depth: pos(p.height, 10), bevelEnabled: false });
    }
    case "pipe": {
      const q = n.path ?? [];
      if (q.length < 2) return null;
      const curve = new THREE.CatmullRomCurve3(q.map(([x, y, z]) => new THREE.Vector3(x, y, z)), false, "catmullrom", 0.5);
      return new THREE.TubeGeometry(curve, q.length * 12, pos(p.diameter, 4) / 2, 20, false);
    }
    default:
      return null;
  }
}

/** Filled sketch profiles as three.js shapes: even-depth loops are material, odd-depth loops are holes in them. */
export function sketchShapes(entities: SketchEntity[]): THREE.Shape[] {
  const loops = loopDepths(findLoops(entities));
  const shapes: { shape: THREE.Shape; poly: [number, number][]; depth: number }[] = [];
  for (const l of loops.filter((l) => l.depth % 2 === 0).sort((a, b) => a.depth - b.depth)) {
    shapes.push({ shape: new THREE.Shape(l.poly.map(([x, y]) => new THREE.Vector2(x, y))), poly: l.poly, depth: l.depth });
  }
  for (const h of loops.filter((l) => l.depth % 2 === 1)) {
    // Attach each hole to the deepest material loop that contains it.
    const owner = shapes.filter((s) => s.depth === h.depth - 1 && inside(h.poly[0], s.poly)).pop();
    if (owner) owner.shape.holes.push(new THREE.Path(h.poly.map(([x, y]) => new THREE.Vector2(x, y))));
  }
  return shapes.map((s) => s.shape);
}

function inside(p: [number, number], poly: [number, number][]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function sketchGeometry(entities: SketchEntity[], height: number): THREE.BufferGeometry | null {
  const shapes = sketchShapes(entities);
  return shapes.length ? new THREE.ExtrudeGeometry(shapes, { depth: height, bevelEnabled: false, curveSegments: 24 }) : null;
}
