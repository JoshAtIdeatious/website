// "My parts": the user's own catalog. Parts and features saved from a design, kept in this browser
// (IndexedDB), with a thumbnail and the mesh used for the drop preview.

import * as THREE from "three";
import type { SceneNode, Vec3 } from "../model.ts";
import { cloneNode, newId, sanitizeDoc } from "../model.ts";

export interface MyPart {
  id: string;
  name: string;
  node: SceneNode; // position [0,0,0]; its rotation as it was in the design
  /** Bottom-centre of the shape relative to the node's origin, before and after its rotation. */
  anchor: Vec3;
  anchorRotated: Vec3;
  mesh?: Float32Array; // triangle soup in the node's own (unrotated) frame, for the drop preview
  thumb: string; // PNG data URL
  created: number;
}

const DB = "makin-stuff";
const STORE = "my-parts";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => { resolve(r.result); db.close(); };
    t.onerror = () => { reject(t.error); db.close(); };
    t.onabort = () => { reject(t.error); db.close(); };
  });
}

/** The library, cached in memory, mirrored to IndexedDB (or memory only, if the browser refuses storage). */
export class MyParts {
  items: MyPart[] = [];
  persistent = true;
  private listeners = new Set<() => void>();

  async load() {
    try {
      const all = await tx("readonly", (s) => s.getAll() as IDBRequest<MyPart[]>);
      this.items = all.filter((p) => p && p.node && p.id).sort((a, b) => a.created - b.created);
    } catch {
      this.persistent = false;
    }
    this.emit();
  }

  on(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit() { this.listeners.forEach((f) => f()); }

  get(id: string) { return this.items.find((p) => p.id === id); }

  async add(p: MyPart) {
    this.items.push(p);
    this.emit();
    await this.save(p);
  }

  async rename(id: string, name: string) {
    const p = this.get(id);
    if (!p) return;
    p.name = name;
    p.node = { ...p.node, name };
    this.emit();
    await this.save(p);
  }

  async remove(id: string) {
    this.items = this.items.filter((p) => p.id !== id);
    this.emit();
    if (this.persistent) { try { await tx("readwrite", (s) => s.delete(id)); } catch { /* ignore */ } }
  }

  private async save(p: MyPart) {
    if (!this.persistent) return;
    try { await tx("readwrite", (s) => s.put(p)); }
    catch (e) { this.persistent = false; throw e; }
  }

  /** A backup / sharing file of the whole library. */
  exportJson(): string {
    return JSON.stringify({
      kind: "makin-stuff-parts", version: 1,
      parts: this.items.map((p) => ({ ...p, mesh: p.mesh ? b64(p.mesh) : undefined })),
    });
  }

  /** Add the parts from a library file. Returns how many were added. */
  async importJson(text: string): Promise<number> {
    const data = JSON.parse(text);
    if (!data || data.kind !== "makin-stuff-parts" || !Array.isArray(data.parts)) throw new Error("Not a Makin' Stuff parts library");
    let n = 0;
    for (const raw of data.parts) {
      if (!raw?.node || typeof raw.name !== "string") continue;
      const node = validNode(raw.node);
      if (!node) continue;
      await this.add({
        id: newId(), name: raw.name.slice(0, 80), node,
        anchor: vec(raw.anchor), anchorRotated: vec(raw.anchorRotated),
        mesh: typeof raw.mesh === "string" ? safe(() => unb64(raw.mesh)) : undefined,
        thumb: typeof raw.thumb === "string" && raw.thumb.startsWith("data:image/") ? raw.thumb : "",
        created: Date.now() + n,
      });
      n++;
    }
    return n;
  }
}

function safe<T>(f: () => T): T | undefined { try { return f(); } catch { return undefined; } }

function vec(v: unknown): Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? [v[0], v[1], v[2]] : [0, 0, 0];
}

function validNode(n: any): SceneNode | null {
  return sanitizeDoc({ nodes: [n] })?.nodes[0] ?? null;
}

function b64(a: Float32Array): string {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s: string): Float32Array {
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 36) * 9); // whole triangles only
}

/** A saved copy of a node: fresh ids, fresh link ids (so it never edits the original), placed at the origin. */
export function libraryNode(n: SceneNode, name: string): SceneNode {
  const c = cloneNode(n, true);
  const links = new Map<string, string>();
  const relink = (x: SceneNode) => {
    if (x.linkId) { if (!links.has(x.linkId)) links.set(x.linkId, newId()); x.linkId = links.get(x.linkId); }
    x.children?.forEach(relink);
  };
  relink(c);
  c.name = name;
  c.position = [0, 0, 0];
  c.visible = true;
  return c;
}

/** A fresh copy of a library part to place in the design. */
export function placeableNode(p: MyPart, name: string): SceneNode {
  const c = libraryNode(p.node, name);
  return c;
}

let thumbRenderer: THREE.WebGLRenderer | null = null;

/** A small picture of a shape for the catalog button. */
export function thumbnail(geometry: THREE.BufferGeometry, color: string, rotation: THREE.Matrix4, hole = false): string {
  const size = 112;
  try {
    if (!thumbRenderer) {
      thumbRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      thumbRenderer.setPixelRatio(1);
      thumbRenderer.setSize(size, size);
      thumbRenderer.outputColorSpace = THREE.SRGBColorSpace;
    }
    const scene = new THREE.Scene();
    const mat = new THREE.MeshStandardMaterial({ color: hole ? "#9aa4b1" : color, roughness: 0.55, metalness: 0.15, transparent: hole, opacity: hole ? 0.55 : 1 });
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.applyMatrix4(rotation);
    scene.add(mesh);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), new THREE.LineBasicMaterial({ color: "#1b1f27", transparent: true, opacity: 0.35 }));
    edges.applyMatrix4(rotation);
    scene.add(edges);
    scene.add(new THREE.HemisphereLight("#ffffff", "#5b6472", 2.2));
    const sun = new THREE.DirectionalLight("#ffffff", 2.4);
    sun.position.set(2, -3, 4);
    scene.add(sun);
    const box = new THREE.Box3().setFromObject(mesh);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const cam = new THREE.PerspectiveCamera(30, 1, sphere.radius * 0.05, sphere.radius * 20);
    cam.up.set(0, 0, 1);
    const dir = new THREE.Vector3(1, -1.25, 0.95).normalize();
    cam.position.copy(sphere.center).addScaledVector(dir, sphere.radius / Math.sin((15 * Math.PI) / 180) * 1.02);
    cam.lookAt(sphere.center);
    thumbRenderer.setClearColor(0x000000, 0);
    thumbRenderer.render(scene, cam);
    const url = thumbRenderer.domElement.toDataURL("image/png");
    mat.dispose();
    edges.geometry.dispose();
    (edges.material as THREE.Material).dispose();
    return url;
  } catch {
    return "";
  }
}
