// What the user sees on picked faces: a tint, a crisp outline, symbols spread over the face (blue clamps where
// it's held, orange arrows showing which way the force pushes) and a label that follows the face on screen.

import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { patchOutline } from "./voxel.ts";

export type MarkerKind = "support" | "load";
export const MARKER_COLOR: Record<MarkerKind, string> = { support: "#2f7cff", load: "#ff5a1f" };

/** Unit arrow along +Y: tail at 0, tip at 1. */
const ARROW = (() => {
  const shaft = new THREE.CylinderGeometry(0.055, 0.055, 0.66, 10).translate(0, 0.33, 0);
  const head = new THREE.ConeGeometry(0.17, 0.34, 16).translate(0, 0.83, 0);
  return mergeGeometries([shaft, head])!;
})();
/** Unit pin along +Y (a drawing pin): its point touches the face at 0, its round head sits at the top. Reads as "pinned in place". */
const CLAMP = (() => {
  const needle = new THREE.ConeGeometry(0.09, 0.7, 10).rotateX(Math.PI).translate(0, 0.35, 0);
  const head = new THREE.CylinderGeometry(0.34, 0.3, 0.2, 20).translate(0, 0.8, 0);
  const cap = new THREE.SphereGeometry(0.34, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.45, 1).translate(0, 0.9, 0);
  return mergeGeometries([needle, head, cap])!;
})();

const glyphMat = (kind: MarkerKind) => new THREE.MeshStandardMaterial({
  color: MARKER_COLOR[kind], emissive: MARKER_COLOR[kind], emissiveIntensity: 0.35, roughness: 0.45, metalness: 0,
});
const GLYPH_MAT: Record<MarkerKind, THREE.Material> = { support: glyphMat("support"), load: glyphMat("load") };

/** Deterministic random numbers, so the symbols don't jump about when the panel redraws. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** Points spread evenly over a triangle patch, with each point's outward normal. */
export function spreadPoints(tris: Float32Array, count: number): { p: THREE.Vector3; n: THREE.Vector3 }[] {
  const nt = tris.length / 9;
  const areas = new Float64Array(nt);
  let total = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < nt; t++) {
    a.fromArray(tris, t * 9); b.fromArray(tris, t * 9 + 3); c.fromArray(tris, t * 9 + 6);
    areas[t] = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
    total += areas[t];
  }
  if (!(total > 0)) return [];
  const rand = rng(nt * 7919 + Math.round(total));
  const cands: { p: THREE.Vector3; n: THREE.Vector3 }[] = [];
  const pick = () => {
    let r = rand() * total, t = 0;
    while (t < nt - 1 && r > areas[t]) { r -= areas[t]; t++; }
    a.fromArray(tris, t * 9); b.fromArray(tris, t * 9 + 3); c.fromArray(tris, t * 9 + 6);
    let u = rand(), v = rand();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const p = a.clone().addScaledVector(b.clone().sub(a), u).addScaledVector(c.clone().sub(a), v);
    const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    return { p, n };
  };
  for (let i = 0; i < count * 30; i++) cands.push(pick());
  // Keep candidates that are far enough from the ones already kept (farthest-point style, greedy)
  const spacing = Math.sqrt(total / count) * 0.75;
  const out: typeof cands = [];
  for (const cnd of cands) {
    if (out.length >= count) break;
    if (out.every((o) => o.p.distanceTo(cnd.p) >= spacing)) out.push(cnd);
  }
  return out.length ? out : cands.slice(0, 1);
}

export class FaceMarker {
  readonly group = new THREE.Group();
  readonly centre = new THREE.Vector3();
  readonly normal = new THREE.Vector3();
  private tint: THREE.Mesh;
  private outline: LineSegments2;
  private glyphs: THREE.InstancedMesh | null = null;
  private label: HTMLElement | null = null;
  private points: { p: THREE.Vector3; n: THREE.Vector3 }[] = [];
  private area = 0;
  private room = Infinity; // free space in front of the face, mm (the radius, for the wall of a hole)

  /**
   * `orient` is +1 when the triangles wind outwards (the usual case), −1 when they wind inwards (mirrored parts);
   * `fallbackNormal` is used for faces with no overall direction (a whole cylinder).
   */
  constructor(tris: Float32Array, private kind: MarkerKind, private size: number, hover: boolean, layer: HTMLElement | null, orient: 1 | -1, fallbackNormal: THREE.Vector3) {
    const color = MARKER_COLOR[kind];
    // Area-weighted centre and outward normal
    let area = 0;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let t = 0; t < tris.length; t += 9) {
      a.fromArray(tris, t); b.fromArray(tris, t + 3); c.fromArray(tris, t + 6);
      const n = b.clone().sub(a).cross(c.clone().sub(a)).multiplyScalar(orient);
      const ar = n.length() / 2;
      this.centre.addScaledVector(a.clone().add(b).add(c).divideScalar(3), ar);
      this.normal.add(n);
      area += ar;
    }
    this.centre.divideScalar(area || 1);
    const curled = this.normal.length() < area * 0.2; // curls right round (a hole's wall, a whole cylinder): no one direction
    if (curled) this.normal.copy(fallbackNormal);
    this.normal.normalize();
    this.area = area;

    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(tris.slice(), 3));
    this.tint = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: hover ? 0.22 : 0.38, side: THREE.DoubleSide, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
    this.tint.renderOrder = 6;
    this.tint.raycast = () => {};
    const lg = new LineSegmentsGeometry().setPositions(patchOutline(tris));
    const lm = new LineMaterial({ color, linewidth: hover ? 2 : 3, transparent: true, opacity: hover ? 0.8 : 1, depthWrite: false });
    lm.polygonOffset = true; lm.polygonOffsetFactor = -4; lm.polygonOffsetUnits = -4;
    this.outline = new LineSegments2(lg, lm);
    this.outline.renderOrder = 7;
    this.outline.raycast = () => {};
    this.group.add(this.tint, this.outline);
    if (!hover) {
      this.points = spreadPoints(tris, kind === "support" ? 8 : 9);
      if (orient < 0) for (const p of this.points) p.n.negate();
      // On the wall of a hole the symbols point at each other: leave them only the hole's radius to fit in
      if (curled && this.points.length) {
        let inward = 0, r = Infinity;
        const axis = this.axisOf(tris, orient);
        for (const { p, n } of this.points) {
          const d = this.centre.clone().sub(p);
          const radial = d.sub(d.clone().projectOnVector(axis));
          if (radial.dot(n) > 0) inward++;
          r = Math.min(r, radial.length());
        }
        if (inward > this.points.length / 2) this.room = r;
      }
      if (layer) {
        this.label = document.createElement("div");
        this.label.className = "sim-tag " + kind;
        layer.appendChild(this.label);
      }
      if (kind === "support") this.buildGlyphs(null);
    }
  }

  /** The direction a curled face wraps around: the one its normals are all square to (smallest spread). */
  private axisOf(tris: Float32Array, orient: number): THREE.Vector3 {
    // Sum of n·nᵀ weighted by area; the axis is the eigenvector with the smallest eigenvalue. Three candidate
    // directions from cross products of normals are enough here: take the average of consistent crosses.
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), first = new THREE.Vector3(), axis = new THREE.Vector3();
    for (let t = 0; t < tris.length; t += 9) {
      a.fromArray(tris, t); b.fromArray(tris, t + 3); c.fromArray(tris, t + 6);
      const n = b.clone().sub(a).cross(c.clone().sub(a)).multiplyScalar(orient);
      if (!first.lengthSq()) { first.copy(n).normalize(); continue; }
      const x = first.clone().cross(n);
      if (x.dot(axis) < 0) x.negate();
      axis.add(x);
    }
    return axis.lengthSq() ? axis.normalize() : new THREE.Vector3(0, 0, 1);
  }

  /** Symbol size: readable on a big face, but never crowding a small one or filling a hole. */
  private glyphLen() {
    const base = Math.max(0.6, this.size * 0.07);
    if (this.kind !== "support") return base;
    const perSymbol = Math.sqrt(this.area / Math.max(1, this.points.length));
    return Math.max(this.size * 0.008, Math.min(base, perSymbol * 1.1, this.room * 0.75));
  }

  /** For loads: arrows in the force direction (ending at the face when they push, starting there when they pull). */
  setForce(dir: THREE.Vector3 | null) { this.buildGlyphs(dir); }

  private buildGlyphs(dir: THREE.Vector3 | null) {
    if (this.glyphs) { this.group.remove(this.glyphs); this.glyphs.dispose(); this.glyphs = null; }
    if (!this.points.length) return;
    if (this.kind === "load" && (!dir || dir.lengthSq() === 0)) return;
    const geo = this.kind === "support" ? CLAMP : ARROW;
    const im = new THREE.InstancedMesh(geo, GLYPH_MAT[this.kind], this.points.length);
    const L = this.glyphLen();
    const q = new THREE.Quaternion(), m = new THREE.Matrix4(), up = new THREE.Vector3(0, 1, 0);
    const s = this.kind === "support" ? L * 0.55 : L;
    this.points.forEach(({ p, n }, i) => {
      let pos: THREE.Vector3;
      if (this.kind === "support") {
        q.setFromUnitVectors(up, n);
        pos = p.clone().addScaledVector(n, L * 0.01);
      } else {
        const d = dir!.clone().normalize();
        q.setFromUnitVectors(up, d);
        // Pushing: the tip touches the face. Pulling: the tail starts at the face.
        pos = d.dot(n) < 0 ? p.clone().addScaledVector(d, -s).addScaledVector(n, L * 0.02) : p.clone().addScaledVector(n, L * 0.02);
      }
      m.compose(pos, q, new THREE.Vector3(s, s, s));
      im.setMatrixAt(i, m);
    });
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    im.raycast = () => {};
    im.renderOrder = 7;
    this.glyphs = im;
    this.group.add(im);
  }

  setLabel(text: string) { if (this.label) this.label.textContent = text; }

  /**
   * While results are shown the tint would hide the stress colours, so loaded faces keep only their outline and
   * arrows. Held faces stay solid blue: they don't move, and the stress drawn on them is not used anyway.
   */
  setTint(on: boolean) {
    if (this.kind === "support") (this.tint.material as THREE.MeshBasicMaterial).opacity = on ? 0.38 : 0.8;
    else this.tint.visible = on;
  }

  /** Move the label to where the face is on screen. */
  place(camera: THREE.Camera, w: number, h: number) {
    if (!this.label) return;
    // A hole's label sits just above the hole on screen, so the hole itself stays in view
    const at = Number.isFinite(this.room)
      ? this.centre.clone().addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion), this.room * 2.1)
      : this.centre.clone().addScaledVector(this.normal, this.glyphLen() * 1.2);
    const v = at.project(camera);
    if (v.z > 1 || Math.abs(v.x) > 1.2 || Math.abs(v.y) > 1.2) { this.label.style.display = "none"; return; }
    this.label.style.display = "";
    this.label.style.transform = `translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px) translate(-50%, -50%)`;
  }

  dispose() {
    this.group.removeFromParent();
    this.tint.geometry.dispose();
    (this.tint.material as THREE.Material).dispose();
    this.outline.geometry.dispose();
    (this.outline.material as THREE.Material).dispose();
    if (this.glyphs) this.glyphs.dispose();
    this.label?.remove();
  }
}
