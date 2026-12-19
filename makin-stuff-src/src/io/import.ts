import * as THREE from "three";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { ThreeMFLoader } from "three/addons/loaders/3MFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";

export interface ImportedMesh {
  name: string;
  positions: Float32Array; // triangle soup, centred on XY and resting on Z=0
  color?: string;
}

/** Loads STL / 3MF / OBJ into one or more triangle soups. */
export async function loadMeshFile(file: File): Promise<ImportedMesh[]> {
  const ext = file.name.split(".").pop()!.toLowerCase();
  const base = file.name.replace(/\.[^.]+$/, "");
  const buf = await file.arrayBuffer();
  let root: THREE.Object3D;
  if (ext === "stl") {
    const g = new STLLoader().parse(buf);
    root = new THREE.Mesh(g);
  } else if (ext === "3mf") {
    root = new ThreeMFLoader().parse(buf);
  } else if (ext === "obj") {
    root = new OBJLoader().parse(new TextDecoder().decode(buf));
    root.rotation.x = Math.PI / 2; // OBJ is conventionally Y-up
  } else {
    throw new Error(`Unsupported file type .${ext}`);
  }
  root.updateMatrixWorld(true);
  const out: ImportedMesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    let g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    g.applyMatrix4(m.matrixWorld);
    const pos = g.getAttribute("position");
    const arr = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) { arr[i * 3] = pos.getX(i); arr[i * 3 + 1] = pos.getY(i); arr[i * 3 + 2] = pos.getZ(i); }
    g.dispose();
    const mat = Array.isArray(m.material) ? m.material[0] : m.material;
    const color = (mat as THREE.MeshStandardMaterial | undefined)?.color;
    out.push({ name: m.name || base, positions: arr, color: color ? "#" + color.getHexString() : undefined });
  });
  if (!out.length) throw new Error("No geometry found in file");
  // Merge into one mesh when the file has many tiny parts, to keep the scene tree tidy.
  const list = out.length > 12 ? [mergeAll(out, base)] : out;
  // Centre the whole import on XY and drop it onto the ground, keeping parts' relative placement.
  const box = new THREE.Box3();
  for (const m of list) for (let i = 0; i < m.positions.length; i += 3) box.expandByPoint(new THREE.Vector3(m.positions[i], m.positions[i + 1], m.positions[i + 2]));
  const c = box.getCenter(new THREE.Vector3());
  for (const m of list) {
    for (let i = 0; i < m.positions.length; i += 3) {
      m.positions[i] -= c.x; m.positions[i + 1] -= c.y; m.positions[i + 2] -= box.min.z;
    }
  }
  if (list.length === 1) list[0].name = base;
  return list;
}

function mergeAll(list: ImportedMesh[], name: string): ImportedMesh {
  const total = list.reduce((a, m) => a + m.positions.length, 0);
  const out = new Float32Array(total);
  let o = 0;
  for (const m of list) { out.set(m.positions, o); o += m.positions.length; }
  return { name, positions: out, color: list[0].color };
}
