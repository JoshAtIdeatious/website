import * as THREE from "three";
import type { SceneNode, Vec3 } from "../model.ts";

const DEG = Math.PI / 180;

/**
 * A node's transform relative to its parent (Euler "XYZ", degrees — same convention as the kernel).
 * A mirrored node flips its local X before rotating (the kernel mirrors the solid the same way).
 */
export function localMatrix(n: Pick<SceneNode, "position" | "rotation"> & { mirror?: boolean }): THREE.Matrix4 {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(n.rotation[0] * DEG, n.rotation[1] * DEG, n.rotation[2] * DEG, "XYZ"));
  return new THREE.Matrix4().compose(new THREE.Vector3(...n.position), q, new THREE.Vector3(n.mirror ? -1 : 1, 1, 1));
}

/** Path of nodes from the top level down to `id` (inclusive). */
export function pathTo(nodes: SceneNode[], id: string): SceneNode[] | null {
  for (const n of nodes) {
    if (n.id === id) return [n];
    if (n.children) {
      const p = pathTo(n.children, id);
      if (p) return [n, ...p];
    }
  }
  return null;
}

export function worldMatrix(nodes: SceneNode[], id: string): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  for (const n of pathTo(nodes, id) ?? []) m.multiply(localMatrix(n));
  return m;
}

export function parentWorldMatrix(nodes: SceneNode[], id: string): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  const path = pathTo(nodes, id) ?? [];
  for (const n of path.slice(0, -1)) m.multiply(localMatrix(n));
  return m;
}

const r3 = (v: number) => { const r = Math.round(v * 1000) / 1000; return Object.is(r, -0) ? 0 : r; };
const r2 = (v: number) => { const r = Math.round(v * 100) / 100; return Object.is(r, -0) ? 0 : r; };

/** Position, rotation and whether it's mirrored (a transform with a reflection in it). */
export function decompose(m: THREE.Matrix4): { position: Vec3; rotation: Vec3; mirror: boolean } {
  const mirror = m.determinant() < 0;
  // Strip the local X flip so what's left is a proper rotation.
  const mm = mirror ? m.clone().multiply(new THREE.Matrix4().makeScale(-1, 1, 1)) : m;
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  mm.decompose(p, q, s);
  const e = new THREE.Euler().setFromQuaternion(q, "XYZ");
  return { position: [r3(p.x), r3(p.y), r3(p.z)], rotation: [r2(e.x / DEG), r2(e.y / DEG), r2(e.z / DEG)], mirror };
}

/** Express a world transform in the frame of `parentWorld`. */
export function toLocal(parentWorld: THREE.Matrix4, world: THREE.Matrix4) {
  return decompose(parentWorld.clone().invert().multiply(world));
}
