import * as THREE from "three";
import type { Doc, SceneNode, Vec3 } from "../model.ts";
import { KINDS, findNode } from "../model.ts";
import { previewGeometry } from "./preview.ts";
import { localMatrix, pathTo, worldMatrix } from "./xform.ts";
import type { SnapHit } from "./snap.ts";
import { contrastAccent, edgeMaterial, edgeMaterialHole, surfaceMaterial } from "./materials.ts";
import type { MaterialId } from "../model.ts";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";

/** A push/pull handle: sits on a face (local frame) and changes one parameter when dragged along `dir`. */
interface HandleDef {
  pos: Vec3;
  dir: Vec3;
  label: string;
  key: string;
  /** Parameter change per mm dragged (1 = one face moves, 2 = symmetric diameter). */
  rate: number;
  /** How the node's origin moves (local frame) per mm of parameter change, so the opposite face stays put. */
  shift: Vec3;
  min?: number;
  max?: number;
}

/** A handle's current value: a size parameter, or the fillet/chamfer size ("edgeSize"). */
export function valueOf(n: SceneNode, key: string): number {
  return key === "edgeSize" ? n.edge.size : n.params[key];
}

/**
 * The fillet / chamfer handle: it sits on the rounded (or bevelled) edge and slides along the corner's bisector,
 * so dragging it into the part makes the edge bigger. Placed where the curve actually is, and it follows the cursor.
 */
function edgeHandle(n: SceneNode): HandleDef | null {
  if (n.edge.type === "none" || n.edge.size <= 0) return null;
  const p = n.params, size = n.edge.size, top = n.edge.which !== "bottom";
  const k = n.edge.type === "fillet" ? Math.SQRT2 - 1 : Math.SQRT1_2; // corner → middle of the curve/bevel, per mm
  const s2 = Math.SQRT1_2;
  let corner: Vec3, dir: Vec3, max: number;
  switch (n.kind) {
    case "box": {
      const w = p.width, d = p.depth, H = p.height;
      max = 0.49 * Math.min(w, d, H);
      if (n.edge.which === "vertical") { corner = [w / 2, -d / 2, H / 2]; dir = [-s2, s2, 0]; }
      else { corner = [0, -d / 2, top ? H : 0]; dir = [0, s2, top ? -s2 : s2]; }
      break;
    }
    case "cylinder": case "tube": case "prism": {
      const r = p.diameter / 2, H = p.height;
      max = 0.49 * Math.min(n.kind === "tube" ? p.wall * 2 : r * 2, H);
      corner = [r, 0, top ? H : 0]; dir = [-s2, 0, top ? -s2 : s2];
      break;
    }
    case "slot": {
      const w = p.width, H = p.height;
      max = 0.49 * Math.min(w, H);
      corner = [0, -w / 2, top ? H : 0]; dir = [0, s2, top ? -s2 : s2];
      break;
    }
    default:
      return null;
  }
  const pos = corner.map((c, i) => c + dir[i] * size * k) as Vec3;
  return { key: "edgeSize", label: n.edge.type === "fillet" ? "Fillet radius" : "Chamfer", pos, dir, shift: [0, 0, 0], rate: 1 / k, min: 0.1, max: Math.max(0.2, max) };
}

function handleDefs(n: SceneNode): HandleDef[] {
  const e = edgeHandle(n);
  const defs = sizeHandleDefs(n);
  return e ? [...defs, e] : defs;
}

function sizeHandleDefs(n: SceneNode): HandleDef[] {
  const p = n.params;
  const min = (key: string) => KINDS[n.kind].params.find((d) => d.key === key)?.min ?? 0.01;
  const h = (key: string, label: string, pos: Vec3, dir: Vec3, shift: Vec3, rate = 1): HandleDef => ({ key, label, pos, dir, shift, rate, min: min(key) });
  const heightPair = (H: number, x = 0): HandleDef[] => [
    h("height", "Height", [x, 0, H], [0, 0, 1], [0, 0, 0]),
    h("height", "Height", [x, 0, 0], [0, 0, -1], [0, 0, -1]),
  ];
  switch (n.kind) {
    case "box":
    case "wedge": {
      const w = p.width, d = p.depth, H = p.height;
      return [
        h("width", "Width", [w / 2, 0, H / 2 * (n.kind === "wedge" ? 0.5 : 1)], [1, 0, 0], [0.5, 0, 0]),
        h("width", "Width", [-w / 2, 0, H / 2], [-1, 0, 0], [-0.5, 0, 0]),
        h("depth", "Depth", [0, d / 2, H / 2 * (n.kind === "wedge" ? 0.5 : 1)], [0, 1, 0], [0, 0.5, 0]),
        h("depth", "Depth", [0, -d / 2, H / 2 * (n.kind === "wedge" ? 0.5 : 1)], [0, -1, 0], [0, -0.5, 0]),
        ...heightPair(H, n.kind === "wedge" ? -w / 2 : 0),
      ];
    }
    case "slot": {
      const L = p.length, w = p.width, H = p.height;
      return [
        h("length", "Length", [L / 2, 0, H / 2], [1, 0, 0], [0.5, 0, 0]),
        h("length", "Length", [-L / 2, 0, H / 2], [-1, 0, 0], [-0.5, 0, 0]),
        h("width", "Width", [0, w / 2, H / 2], [0, 1, 0], [0, 0.5, 0]),
        h("width", "Width", [0, -w / 2, H / 2], [0, -1, 0], [0, -0.5, 0]),
        ...heightPair(H),
      ];
    }
    case "cylinder":
    case "tube":
    case "prism": {
      const r = p.diameter / 2, H = p.height;
      // Round shapes grow evenly from their centre: dragging a rim handle 1 mm adds 2 mm of diameter.
      return [
        h("diameter", "Diameter", [r, 0, H / 2], [1, 0, 0], [0, 0, 0], 2),
        h("diameter", "Diameter", [-r, 0, H / 2], [-1, 0, 0], [0, 0, 0], 2),
        h("diameter", "Diameter", [0, r, H / 2], [0, 1, 0], [0, 0, 0], 2),
        h("diameter", "Diameter", [0, -r, H / 2], [0, -1, 0], [0, 0, 0], 2),
        ...heightPair(H),
      ];
    }
    case "cone": {
      const rb = (p.bottom ?? 0) / 2, rt = (p.top ?? 0) / 2, H = p.height;
      return [
        h("bottom", "Bottom ⌀", [rb, 0, 0], [1, 0, 0], [0, 0, 0], 2),
        h("top", "Top ⌀", [rt, 0, H], [1, 0, 0], [0, 0, 0], 2),
        ...heightPair(H),
      ];
    }
    case "sphere": {
      const r = p.diameter / 2;
      return [
        h("diameter", "Diameter", [0, 0, 2 * r], [0, 0, 1], [0, 0, -0.5], 2),
        h("diameter", "Diameter", [r, 0, r], [1, 0, 0], [0, 0, -0.5], 2),
        h("diameter", "Diameter", [-r, 0, r], [-1, 0, 0], [0, 0, -0.5], 2),
      ];
    }
    case "torus": {
      const D = p.diameter, t = p.thickness;
      return [
        h("diameter", "Diameter", [D / 2, 0, t / 2], [1, 0, 0], [0, 0, 0], 2),
        h("diameter", "Diameter", [-D / 2, 0, t / 2], [-1, 0, 0], [0, 0, 0], 2),
        h("thickness", "Thickness", [0, 0, t], [0, 0, 1], [0, 0, 0]),
      ];
    }
    case "profile":
      return heightPair(p.height);
    default:
      return [];
  }
}

export interface FeatureEvents {
  preview: (id: string, params: Record<string, number>, position: Vec3) => void;
  commit: () => void;
}

interface Ctx {
  overlay: THREE.Scene;
  /** The main (lit, shadowed) scene, for replay stand-ins that should look like real parts. */
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  canvas: HTMLCanvasElement;
  raycaster: THREE.Raycaster;
  snap: () => number;
  invalidate: () => void;
  setOrbit: (on: boolean) => void;
  /** Start / query / stop object snapping for a drag. */
  beginSnap: (excludeTopIds: string[]) => void;
  snapAt: (ev: PointerEvent) => SnapHit | null;
  endSnap: () => void;
}

/**
 * Overlay for editing features directly in the viewport:
 * - a see-through highlight of the selected feature (so a hole inside a part is visible),
 * - push/pull handles on its faces (crisp HTML knobs that track the 3D face),
 * - a guide line and size readout while dragging,
 * - the ghost preview while dragging a new shape in from the catalog.
 */
export class FeatureTool {
  private ghost = new THREE.Group();
  private dropGhost = new THREE.Group();
  private guide: THREE.Line;
  private layer: HTMLDivElement;
  private readout: HTMLDivElement;
  private handles: { def: HandleDef; el: HTMLDivElement; world: THREE.Vector3; dir: THREE.Vector3 }[] = [];
  private nodeId: string | null = null;
  private drag: {
    index: number; start: SceneNode; origin: THREE.Vector3; axis: THREE.Vector3; t0: number; rot: THREE.Matrix3; pointerId: number;
  } | null = null;
  private doc: Doc | null = null;
  private accent = "#2f7bff";

  constructor(private ctx: Ctx, private events: FeatureEvents) {
    ctx.overlay.add(this.ghost, this.dropGhost);
    this.guide = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({ color: "#3d7bff", dashSize: 1.2, gapSize: 0.9, depthTest: false, transparent: true, opacity: 0.9 }),
    );
    this.guide.renderOrder = 25;
    this.guide.visible = false;
    this.guide.frustumCulled = false;
    ctx.overlay.add(this.guide);
    const host = ctx.canvas.parentElement!;
    this.layer = document.createElement("div");
    this.layer.className = "pp-layer";
    this.readout = document.createElement("div");
    this.readout.className = "pp-readout";
    host.append(this.layer, this.readout);
  }

  get dragging() {
    return !!this.drag;
  }

  /** Hide the push/pull knobs (e.g. while the Move arrows are showing, so they can't be clicked by accident). */
  setSuppressed(on: boolean) {
    this.layer.style.display = on ? "none" : "";
  }

  /** Rebuild highlight + handles for the current selection. */
  update(doc: Doc, selection: string[]) {
    this.doc = doc;
    clear(this.ghost);
    const n = selection.length === 1 ? findNode(doc.nodes, selection[0]) : undefined;
    if (!n || !n.visible) {
      this.setHandles([], null);
      return;
    }
    const path = pathTo(doc.nodes, n.id)!;
    const isChild = path.length > 1;
    const world = worldMatrix(doc.nodes, n.id);
    // Highlights use a colour that contrasts with the part, so the selected feature always stands out.
    const accent = contrastAccent(path[0].color);
    this.layer.style.setProperty("--pp-accent", accent);
    this.accent = accent;

    // Highlight features inside a part (holes especially), and anything being resized.
    const geo = previewGeometry(n);
    // Top-level simple shapes resize live as real solids (see Viewport.showStandIn), so they need no ghost.
    if (geo && (isChild || (this.drag && (n.mirror || n.kind === "profile")))) this.ghost.add(ghostMesh(geo, world, n.hole, 1, false, accent));
    // Show sibling holes faintly so you can see what else is cut into the part.
    if (isChild) {
      const top = path[0];
      const walk = (list: SceneNode[], m: THREE.Matrix4) => {
        for (const c of list) {
          const cm = m.clone().multiply(localMatrix(c));
          if (c.id !== n.id && c.hole && c.visible) {
            const g = previewGeometry(c);
            if (g) this.ghost.add(ghostMesh(g, cm, true, 0.35, false, accent));
          }
          if (c.children) walk(c.children, cm);
        }
      };
      walk(top.children ?? [], localMatrix(top));
    }

    // A light wash of the axis colours over the selected shape's flat faces, matching its handles
    if (geo && !this.drag) this.ghost.add(axisTint(geo, world));

    const defs = handleDefs(n).map((def) => ({
      def,
      world: new THREE.Vector3(...def.pos).applyMatrix4(world),
      dir: new THREE.Vector3(...def.dir).transformDirection(world), // correct for mirrored parts too
    }));
    this.setHandles(defs, n);
    this.scale();
  }

  private setHandles(defs: { def: HandleDef; world: THREE.Vector3; dir: THREE.Vector3 }[], n: SceneNode | null) {
    const sameNode = this.nodeId === (n?.id ?? null) && this.handles.length === defs.length;
    this.nodeId = n?.id ?? null;
    if (!sameNode) {
      this.layer.replaceChildren();
      this.handles = defs.map((d, i) => ({ ...d, el: this.makeHandle(i) }));
    } else {
      defs.forEach((d, i) => Object.assign(this.handles[i], d));
    }
    if (n) this.handles.forEach((h) => {
      const edge = h.def.key === "edgeSize";
      h.el.classList.toggle("pp-edge", edge);
      // Coloured by the shape's own axis the handle moves along (red X, green Y, blue Z), so they can be told apart
      const ax = edge ? -1 : axisOf(h.def.dir);
      h.el.classList.toggle("pp-x", ax === 0); h.el.classList.toggle("pp-y", ax === 1); h.el.classList.toggle("pp-z", ax === 2);
      h.el.title = "";
      h.el.dataset.label = `${h.def.label} · ${fmt(valueOf(n, h.def.key))} mm`;
    });
  }

  private makeHandle(index: number): HTMLDivElement {
    const el = document.createElement("div");
    el.className = "pp-handle";
    el.innerHTML = `<div class="pp-knob"><svg viewBox="0 0 24 24" class="pp-arrow"><path d="M8 12h8M13 8l4 4-4 4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>`;
    el.addEventListener("pointerdown", (ev) => this.pointerDown(ev, index));
    el.addEventListener("pointermove", (ev) => this.pointerMove(ev));
    el.addEventListener("pointerup", () => this.pointerUp());
    el.addEventListener("pointercancel", () => this.pointerUp());
    this.layer.appendChild(el);
    return el;
  }

  /** Place the knobs over their faces; hide ones that would overlap on small or distant features. */
  scale() {
    const w = this.ctx.canvas.clientWidth, hgt = this.ctx.canvas.clientHeight;
    const cam = this.ctx.camera;
    const shown: [number, number][] = [];
    // Most useful first: top, then outward X/Y, then the rest.
    // Most useful first: the fillet/chamfer handle (never hidden by the others), then top, outward X/Y, the rest.
    const rank = (d: HandleDef) => (d.key === "edgeSize" ? -1 : d.dir[2] > 0.5 ? 0 : d.dir[0] > 0.5 ? 1 : d.dir[1] > 0.5 ? 2 : d.dir[2] < -0.5 ? 5 : 3);
    const order = this.handles.map((_, i) => i).sort((a, b) => rank(this.handles[a].def) - rank(this.handles[b].def));
    const viewDir = new THREE.Vector3();
    cam.getWorldDirection(viewDir);
    for (const i of order) {
      const h = this.handles[i];
      const v = h.world.clone().project(cam);
      const sx = ((v.x + 1) / 2) * w, sy = ((1 - v.y) / 2) * hgt;
      // Screen direction of the drag axis, for the arrow.
      const tip = h.world.clone().add(h.dir).project(cam);
      const ang = Math.atan2(-(tip.y - v.y) * hgt, (tip.x - v.x) * w);
      const endOn = Math.abs(h.dir.dot(viewDir)) > 0.97; // axis points straight at the camera
      const facing = h.dir.dot(viewDir) < 0.25;
      const crowded = shown.some(([x, y]) => Math.hypot(x - sx, y - sy) < 30);
      const visible = v.z < 1 && (this.drag ? this.drag.index === i : !crowded);
      h.el.style.display = visible ? "block" : "none";
      if (!visible) continue;
      shown.push([sx, sy]);
      h.el.style.transform = `translate(${sx}px, ${sy}px)`;
      h.el.style.setProperty("--ang", `${ang}rad`);
      h.el.classList.toggle("end-on", endOn);
      h.el.classList.toggle("behind", !facing);
    }
  }

  private setRay(ev: PointerEvent) {
    const r = this.ctx.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    this.ctx.raycaster.setFromCamera(ndc, this.ctx.camera);
  }

  /** Distance along the drag axis closest to the mouse ray. */
  private axisParam(origin: THREE.Vector3, axis: THREE.Vector3): number | null {
    const ray = this.ctx.raycaster.ray;
    const w0 = origin.clone().sub(ray.origin);
    const b = axis.dot(ray.direction), d = axis.dot(w0), e = ray.direction.dot(w0);
    const denom = 1 - b * b;
    if (Math.abs(denom) < 1e-4) return null;
    return (b * e - d) / denom;
  }

  private pointerDown(ev: PointerEvent, index: number) {
    if (ev.button !== 0 || !this.doc || !this.nodeId) return;
    ev.preventDefault();
    ev.stopPropagation();
    const start = findNode(this.doc.nodes, this.nodeId);
    if (!start) return;
    const h = this.handles[index];
    this.setRay(ev);
    const t0 = this.axisParam(h.world, h.dir) ?? 0;
    const rot = new THREE.Matrix3().setFromMatrix4(localMatrix(start));
    this.drag = { index, start: structuredClone(start), origin: h.world.clone(), axis: h.dir.clone(), t0, rot, pointerId: ev.pointerId };
    h.el.setPointerCapture(ev.pointerId);
    h.el.classList.add("dragging");
    document.body.classList.add("pp-dragging");
    this.ctx.setOrbit(false);
    this.ctx.beginSnap([]);
    // Dashed guide along the drag axis
    const a = h.world.clone().addScaledVector(h.dir, -2000), b = h.world.clone().addScaledVector(h.dir, 2000);
    this.guide.geometry.dispose();
    this.guide.geometry = new THREE.BufferGeometry().setFromPoints([a, b]);
    this.guide.computeLineDistances();
    (this.guide.material as THREE.LineDashedMaterial).color.set(this.accent);
    this.guide.visible = true;
    this.showReadout(ev, h.def.label, valueOf(start, h.def.key));
    this.ctx.invalidate();
  }

  private pointerMove(ev: PointerEvent) {
    if (!this.drag || ev.pointerId !== this.drag.pointerId) return;
    this.setRay(ev);
    const t = this.axisParam(this.drag.origin, this.drag.axis);
    if (t === null) return;
    const def = handleDefs(this.drag.start)[this.drag.index];
    const s = this.drag.start;
    const startVal = valueOf(s, def.key);
    // Object snap: move the face exactly onto a corner, midpoint, centre or edge. Otherwise use the grid.
    const hit = this.ctx.snapAt(ev);
    let next: number;
    if (hit) {
      next = startVal + hit.point.clone().sub(this.drag.origin).dot(this.drag.axis) * def.rate;
    } else {
      next = startVal + (t - this.drag.t0) * def.rate;
      const snap = this.ctx.snap();
      if (snap > 0) next = Math.round(next / snap) * snap;
    }
    next = Math.max(def.min ?? 0.01, Math.round(next * 1000) / 1000);
    if (def.max !== undefined) next = Math.min(def.max, next);
    const change = next - startVal;
    const shift = new THREE.Vector3(...def.shift).multiplyScalar(change).applyMatrix3(this.drag.rot);
    const position: Vec3 = [r3(s.position[0] + shift.x), r3(s.position[1] + shift.y), r3(s.position[2] + shift.z)];
    this.events.preview(s.id, { [def.key]: next }, position);
    this.showReadout(ev, def.label, next, change);
  }

  private pointerUp() {
    if (!this.drag) return;
    const h = this.handles[this.drag.index];
    h?.el.classList.remove("dragging");
    this.drag = null;
    document.body.classList.remove("pp-dragging");
    this.guide.visible = false;
    this.readout.classList.remove("show");
    this.ctx.endSnap();
    this.ctx.setOrbit(true);
    this.events.commit();
    this.ctx.invalidate();
  }

  private showReadout(ev: PointerEvent, label: string, value: number, change = 0) {
    const r = this.ctx.canvas.getBoundingClientRect();
    this.readout.innerHTML = `<span class="pp-r-label">${label}</span><span class="pp-r-value">${fmt(value)}<small>mm</small></span>` +
      (change ? `<span class="pp-r-delta">${change > 0 ? "+" : "−"}${fmt(Math.abs(change))}</span>` : "");
    this.readout.style.transform = `translate(${ev.clientX - r.left + 18}px, ${ev.clientY - r.top - 44}px)`;
    this.readout.classList.add("show");
  }

  // ---------------------------------------------------------------- scripted use (build replays)

  /**
   * Drive a push/pull handle as if someone were dragging it: same guide line, readout and size changes.
   * `cursor` gets the handle's screen position each frame so a virtual cursor can hold onto it.
   */
  async scriptedPushPull(key: string, to: number, ms: number, cursor: (x: number, y: number) => void, prefer: "top" | "side" = "top"): Promise<boolean> {
    if (!this.doc || !this.nodeId) return false;
    const idx = this.pickHandle(key, prefer);
    if (idx < 0) return false;
    const start = findNode(this.doc.nodes, this.nodeId);
    if (!start) return false;
    const h = this.handles[idx];
    const def = h.def;
    const rot = new THREE.Matrix3().setFromMatrix4(localMatrix(start));
    this.drag = { index: idx, start: structuredClone(start), origin: h.world.clone(), axis: h.dir.clone(), t0: 0, rot, pointerId: -1 };
    h.el.classList.add("dragging");
    this.guide.geometry.dispose();
    this.guide.geometry = new THREE.BufferGeometry().setFromPoints([h.world.clone().addScaledVector(h.dir, -2000), h.world.clone().addScaledVector(h.dir, 2000)]);
    this.guide.computeLineDistances();
    (this.guide.material as THREE.LineDashedMaterial).color.set(this.accent);
    this.guide.visible = true;
    const s = this.drag.start, startVal = valueOf(s, key);
    const t0 = performance.now();
    for (;;) {
      const k = Math.min(1, (performance.now() - t0) / ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      const next = Math.round((startVal + (to - startVal) * e) * 1000) / 1000;
      const change = next - startVal;
      const shift = new THREE.Vector3(...def.shift).multiplyScalar(change).applyMatrix3(rot);
      this.events.preview(s.id, { [key]: next }, [r3(s.position[0] + shift.x), r3(s.position[1] + shift.y), r3(s.position[2] + shift.z)]);
      const hh = this.handles[idx];
      if (hh) {
        const [x, y] = this.handleClient(hh.el);
        cursor(x, y);
        this.showReadoutAt(x, y, def.label, next, change);
      }
      if (k >= 1) break;
      await new Promise((r) => requestAnimationFrame(r));
    }
    this.handles[idx]?.el.classList.remove("dragging");
    this.drag = null;
    this.guide.visible = false;
    this.readout.classList.remove("show");
    this.events.commit();
    return true;
  }

  private pickHandle(key: string, prefer: "top" | "side"): number {
    let best = -1, bestScore = -Infinity;
    this.handles.forEach((h, i) => {
      if (h.def.key !== key || h.el.style.display === "none") return;
      const score = prefer === "top" ? h.dir.z * 2 + h.dir.x * 0.5 - h.dir.y * 0.3 : h.dir.x + Math.abs(h.dir.z) * -0.5 - h.dir.y * 0.4;
      if (score > bestScore) { bestScore = score; best = i; }
    });
    if (best < 0) best = this.handles.findIndex((h) => h.def.key === key);
    return best;
  }

  /** Screen (client) position of a handle for key, or null. */
  handlePosition(key: string, prefer: "top" | "side" = "top"): [number, number] | null {
    const i = this.pickHandle(key, prefer);
    return i >= 0 ? this.handleClient(this.handles[i].el) : null;
  }

  private handleClient(el: HTMLElement): [number, number] {
    const r = this.ctx.canvas.getBoundingClientRect();
    const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform);
    return m ? [r.left + parseFloat(m[1]), r.top + parseFloat(m[2])] : [r.left + r.width / 2, r.top + r.height / 2];
  }

  private showReadoutAt(clientX: number, clientY: number, label: string, value: number, change: number) {
    const r = this.ctx.canvas.getBoundingClientRect();
    this.readout.innerHTML = `<span class="pp-r-label">${label}</span><span class="pp-r-value">${fmt(value)}<small>mm</small></span>` +
      (change ? `<span class="pp-r-delta">${change > 0 ? "+" : "−"}${fmt(Math.abs(change))}</span>` : "");
    this.readout.style.transform = `translate(${clientX - r.left + 18}px, ${clientY - r.top - 44}px)`;
    this.readout.classList.add("show");
  }

  private replayGhosts = new THREE.Group();
  private traceGroup = new THREE.Group();

  /** How replay stand-ins look (the finish the part has at that moment of the build); grey if unset. */
  replayLook: ((n: SceneNode) => { material: MaterialId; color: string }) | null = null;

  /**
   * Stand-in for a feature that was just added in a replay, shown until the kernel's solid arrives. It's drawn
   * like the real part (lit, shaded, casting shadows, in the part's finish), so the build looks like someone
   * building it rather than a see-through preview that turns solid later.
   */
  addReplayGhost(node: SceneNode, world: THREE.Matrix4) {
    const g = previewGeometry(node);
    if (!g) return;
    const ghost = this.standIn(g, world, node);
    ghost.userData.born = performance.now();
    this.replayGhosts.add(ghost);
    this.ctx.invalidate();
  }

  private standIn(geo: THREE.BufferGeometry, world: THREE.Matrix4, node: SceneNode): THREE.Group {
    if (!this.replayGhosts.parent) this.ctx.scene.add(this.replayGhosts);
    if (!this.traceGroup.parent) this.ctx.overlay.add(this.traceGroup);
    const look = this.replayLook?.(node) ?? { material: "cast" as MaterialId, color: "#9aa0a8" };
    const mesh = new THREE.Mesh(geo, surfaceMaterial(look.material, look.color, node.hole, false));
    mesh.castShadow = !node.hole && look.material !== "glass" && look.material !== "resin";
    mesh.receiveShadow = !node.hole;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), node.hole ? edgeMaterialHole : edgeMaterial);
    const grp = new THREE.Group();
    grp.add(mesh, edges);
    grp.matrixAutoUpdate = false;
    grp.matrix.copy(world);
    grp.userData.standIn = true;
    grp.raycast = () => {}; mesh.raycast = () => {}; edges.raycast = () => {};
    return grp;
  }

  private edgeLines: LineSegments2 | null = null;

  /**
   * While dragging a fillet / chamfer: trace the edges it will round, as thick accent lines on the shape.
   * `which` picks the edges the same way the kernel does (top rim, bottom rim, vertical edges, or all).
   */
  showEdgePreview(node: SceneNode | null, which: "all" | "top" | "bottom" | "vertical", world?: THREE.Matrix4, partColor = "#7f848c") {
    if (this.edgeLines) {
      this.ctx.overlay.remove(this.edgeLines);
      this.edgeLines.geometry.dispose();
      (this.edgeLines.material as THREE.Material).dispose();
      this.edgeLines = null;
    }
    if (node && world) {
      const g = previewGeometry(node);
      if (g) {
        g.computeBoundingBox();
        const zMin = g.boundingBox!.min.z, zMax = g.boundingBox!.max.z, tol = Math.max(1e-3, (zMax - zMin) * 0.002);
        const e = new THREE.EdgesGeometry(g, 25);
        const src = e.getAttribute("position").array as Float32Array;
        const keep: number[] = [];
        const a = new THREE.Vector3(), b = new THREE.Vector3();
        for (let i = 0; i < src.length; i += 6) {
          a.set(src[i], src[i + 1], src[i + 2]);
          b.set(src[i + 3], src[i + 4], src[i + 5]);
          const top = Math.abs(a.z - zMax) < tol && Math.abs(b.z - zMax) < tol;
          const bottom = Math.abs(a.z - zMin) < tol && Math.abs(b.z - zMin) < tol;
          const vertical = Math.abs(a.z - b.z) > (zMax - zMin) * 0.5;
          const ok = which === "all" ? top || bottom || vertical : which === "top" ? top : which === "bottom" ? bottom : vertical;
          if (!ok) continue;
          a.applyMatrix4(world); b.applyMatrix4(world);
          keep.push(a.x, a.y, a.z, b.x, b.y, b.z);
        }
        e.dispose(); g.dispose();
        if (keep.length) {
          const geo = new LineSegmentsGeometry();
          geo.setPositions(keep);
          const mat = new LineMaterial({ color: new THREE.Color(contrastAccent(partColor)).getHex(), linewidth: 5, transparent: true, opacity: 0.95, depthTest: false });
          mat.resolution.set(this.ctx.canvas.clientWidth, this.ctx.canvas.clientHeight);
          this.edgeLines = new LineSegments2(geo, mat);
          this.edgeLines.renderOrder = 30;
          this.ctx.overlay.add(this.edgeLines);
        }
      }
    }
    this.ctx.invalidate();
  }

  /** Draw attention to a handle (e.g. the fillet handle right after a drop): it pulses for a moment. */
  highlightHandle(key: string) {
    for (const h of this.handles) {
      if (h.def.key !== key) continue;
      h.el.classList.remove("pp-attention");
      void h.el.offsetWidth;
      h.el.classList.add("pp-attention");
      setTimeout(() => h.el.classList.remove("pp-attention"), 3200);
    }
  }

  /** A replay ghost that glides (and flips, for mirror copies) from one placement to another. */
  async glideGhost(geo: THREE.BufferGeometry, from: THREE.Matrix4, to: THREE.Matrix4, node: SceneNode, ms: number, delay = 0) {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const ghost = this.standIn(geo.clone(), from, node);
    this.replayGhosts.add(ghost);
    const p0 = new THREE.Vector3(), q0 = new THREE.Quaternion(), s0 = new THREE.Vector3();
    const p1 = new THREE.Vector3(), q1 = new THREE.Quaternion(), s1 = new THREE.Vector3();
    from.decompose(p0, q0, s0);
    to.decompose(p1, q1, s1);
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), m = new THREE.Matrix4();
    const t0 = performance.now();
    for (;;) {
      const k = Math.min(1, (performance.now() - t0) / ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      p.lerpVectors(p0, p1, e); q.slerpQuaternions(q0, q1, e); sc.lerpVectors(s0, s1, e);
      m.compose(p, q, sc);
      ghost.matrix.copy(m);
      ghost.matrixAutoUpdate = false;
      ghost.matrixWorldNeedsUpdate = true;
      this.ctx.invalidate();
      if (k >= 1) break;
      await new Promise((r) => requestAnimationFrame(r));
    }
    ghost.userData.born = performance.now();
  }

  /** Fade out replay ghosts older than `olderThan` ms (call once the kernel has caught up). */
  async fadeReplayGhosts(olderThan = 0, ms = 450) {
    const now = performance.now();
    const items = [...this.replayGhosts.children].filter((o) => !o.userData.fading && now - (o.userData.born ?? 0) >= olderThan);
    items.forEach((o) => { o.userData.fading = true; });
    if (!items.length) return;
    const stand = items.filter((o) => o.userData.standIn);
    stand.forEach((o) => { this.replayGhosts.remove(o); o.traverse((c) => { const x = c as THREE.Mesh; if (x.isMesh || (c as THREE.LineSegments).isLineSegments) x.geometry?.dispose(); }); });
    items.splice(0, items.length, ...items.filter((o) => !o.userData.standIn));
    this.ctx.invalidate();
    if (!items.length) return;
    const mats = new Set<THREE.Material>();
    items.forEach((o) => o.traverse((c) => { const m = (c as THREE.Mesh).material as THREE.Material | undefined; if (m) mats.add(m); }));
    const clones = new Map<THREE.Material, THREE.Material>();
    items.forEach((o) => o.traverse((c) => {
      const mesh = c as THREE.Mesh;
      if (!mesh.material) return;
      const m = mesh.material as THREE.Material;
      if (!clones.has(m)) clones.set(m, m.clone());
      mesh.material = clones.get(m)!;
    }));
    const base = new Map([...clones.values()].map((m) => [m, (m as any).opacity ?? 1]));
    const t0 = performance.now();
    for (;;) {
      const k = Math.min(1, (performance.now() - t0) / ms);
      clones.forEach((m) => { (m as any).opacity = base.get(m)! * (1 - k); });
      this.ctx.invalidate();
      if (k >= 1) break;
      await new Promise((r) => requestAnimationFrame(r));
    }
    items.forEach((o) => { this.replayGhosts.remove(o); o.traverse((c) => (c as THREE.Mesh).geometry?.dispose()); });
    clones.forEach((m) => m.dispose());
    this.ctx.invalidate();
  }

  /** Progressively draw outlines (sketch profiles, loft sections) in the accent colour. */
  async trace(loops: THREE.Vector3[][], ms: number, onTip: (p: THREE.Vector3) => void) {
    if (!this.traceGroup.parent) this.ctx.overlay.add(this.traceGroup);
    const mat = new THREE.LineBasicMaterial({ color: this.accent, depthTest: false, transparent: true });
    const total = loops.reduce((a, l) => a + l.length, 0);
    const t0 = performance.now();
    let drawn = 0;
    const lines = loops.map(() => { const l = new THREE.Line(new THREE.BufferGeometry(), mat); l.renderOrder = 50; l.frustumCulled = false; this.traceGroup.add(l); return l; });
    while (drawn < total) {
      const k = Math.min(1, (performance.now() - t0) / ms);
      const target = Math.max(1, Math.floor(total * k));
      let left = target, tip: THREE.Vector3 | null = null;
      loops.forEach((loop, i) => {
        const n = Math.min(loop.length, left);
        left -= n;
        if (n > 0) { lines[i].geometry.dispose(); lines[i].geometry = new THREE.BufferGeometry().setFromPoints(loop.slice(0, n)); tip = loop[n - 1]; }
      });
      drawn = target;
      if (tip) onTip(tip);
      this.ctx.invalidate();
      if (k >= 1) break;
      await new Promise((r) => requestAnimationFrame(r));
    }
  }

  clearTrace() {
    for (const c of [...this.traceGroup.children]) { this.traceGroup.remove(c); (c as THREE.Line).geometry.dispose(); }
    this.ctx.invalidate();
  }

  private patternGhosts = new THREE.Group();

  /** Live preview of pattern copies. Features use their preview shape; whole parts reuse their solid's mesh. */
  showPatternGhosts(items: { node: SceneNode; world: THREE.Matrix4 }[], entryGeometry: (id: string) => THREE.BufferGeometry | null) {
    if (!this.patternGhosts.parent) this.ctx.overlay.add(this.patternGhosts);
    for (const c of [...this.patternGhosts.children]) {
      this.patternGhosts.remove(c);
      c.traverse((o) => { if (!(o as any).userData?.shared) (o as THREE.Mesh).geometry?.dispose(); });
    }
    for (const { node, world } of items) {
      let g = previewGeometry(node);
      let w = world;
      if (!g) {
        const eg = entryGeometry(node.id);
        if (!eg) continue;
        g = eg.clone();
        // The part's mesh already includes its mirroring, so drop it from the placement.
        if (node.mirror) w = world.clone().multiply(new THREE.Matrix4().makeScale(-1, 1, 1));
      }
      this.patternGhosts.add(ghostMesh(g, w, node.hole, 1, false, this.accent));
    }
    this.ctx.invalidate();
  }

  /** Ghost shown while dragging a new shape in from the catalog. */
  private dropGhostSource: THREE.BufferGeometry | null = null;
  showDropGhost(node: SceneNode | null, world?: THREE.Matrix4, geometry?: THREE.BufferGeometry) {
    // A saved part's mesh can be big: build its ghost once per drag and only move it after that.
    if (geometry && world && node && geometry === this.dropGhostSource && this.dropGhost.children.length) {
      const o = this.dropGhost.children[0] as THREE.Object3D;
      o.matrix.copy(world);
      o.matrixWorldNeedsUpdate = true;
      this.ctx.invalidate();
      return;
    }
    this.dropGhostSource = geometry && node && world ? geometry : null;
    clear(this.dropGhost);
    if (node && world) {
      const g = geometry ? geometry.clone() : previewGeometry(node);
      if (g) this.dropGhost.add(ghostMesh(g, world, node.hole, 1, true));
    }
    this.ctx.invalidate();
  }
}

function fmt(v: number) {
  const r = Math.round(v * 100) / 100;
  return (Object.is(r, -0) ? 0 : r).toString();
}

function r3(v: number) {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function clear(g: THREE.Group) {
  for (const c of [...g.children]) {
    g.remove(c);
    c.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
    });
  }
}

const ghostMats = {
  hole: new THREE.MeshBasicMaterial({ color: "#5f7ba8", transparent: true, opacity: 0.22, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
  solid: new THREE.MeshBasicMaterial({ color: "#3d7bff", transparent: true, opacity: 0.16, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
  holeEdge: new THREE.LineBasicMaterial({ color: "#2f6bff", transparent: true, opacity: 0.9, depthTest: false }),
  solidEdge: new THREE.LineBasicMaterial({ color: "#2f6bff", transparent: true, opacity: 0.9, depthTest: false }),
  faint: new THREE.LineBasicMaterial({ color: "#2f6bff", transparent: true, opacity: 0.3, depthTest: false }),
  drop: new THREE.MeshBasicMaterial({ color: "#3d7bff", transparent: true, opacity: 0.35, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
  dropHole: new THREE.MeshBasicMaterial({ color: "#1d2a44", transparent: true, opacity: 0.35, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
};

const accentMats = new Map<string, { fill: THREE.MeshBasicMaterial; edge: THREE.LineBasicMaterial; faint: THREE.LineBasicMaterial }>();
function accentMaterials(color: string) {
  let m = accentMats.get(color);
  if (!m) {
    m = {
      fill: new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.2, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
      edge: new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95, depthTest: false }),
      faint: new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.35, depthTest: false }),
    };
    accentMats.set(color, m);
  }
  return m;
}

/** Which of the shape's own axes a direction runs along (0 X, 1 Y, 2 Z), or -1 if it's well off all three. */
function axisOf(d: ArrayLike<number>): number {
  const a = [Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2])];
  const m = Math.max(a[0], a[1], a[2]);
  return m < 0.9 * Math.hypot(a[0], a[1], a[2]) ? -1 : a.indexOf(m);
}

const AXIS_COLORS = ["#e5534b", "#3fb950", "#4c8dff"].map((c) => new THREE.Color(c)); // --x, --y, --z in style.css
const axisTintMat = new THREE.MeshBasicMaterial({
  vertexColors: true, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.FrontSide, // front faces only: the far side must not show through
  polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
});

/** The faces of a shape that square up to its X, Y or Z axis, each tinted with that axis's colour. */
function axisTint(geo: THREE.BufferGeometry, world: THREE.Matrix4): THREE.Mesh {
  const src = geo.index ? geo.toNonIndexed() : geo;
  const p = src.getAttribute("position");
  const pos: number[] = [], col: number[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i + 2 < p.count; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
    n.copy(b).sub(a).cross(c.clone().sub(a));
    if (n.lengthSq() < 1e-18) continue;
    const ax = axisOf(n.normalize().toArray());
    // Only truly flat, square-on faces: a round side would come out in stripes
    if (ax < 0 || Math.abs(n.getComponent(ax)) < 0.999) continue;
    const k = AXIS_COLORS[ax];
    for (const v of [a, b, c]) { pos.push(v.x, v.y, v.z); col.push(k.r, k.g, k.b); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  const mesh = new THREE.Mesh(g, axisTintMat);
  mesh.renderOrder = 19;
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(world);
  mesh.raycast = () => {};
  return mesh;
}

function ghostMesh(geo: THREE.BufferGeometry, world: THREE.Matrix4, hole: boolean, strength: number, drop = false, accent?: string): THREE.Group {
  const g = new THREE.Group();
  const acc = accent ? accentMaterials(accent) : null;
  const fill = drop ? (hole ? ghostMats.dropHole : ghostMats.drop) : acc ? acc.fill : hole ? ghostMats.hole : ghostMats.solid;
  const mesh = new THREE.Mesh(geo, fill);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), strength < 1 ? (acc ? acc.faint : ghostMats.faint) : acc ? acc.edge : hole ? ghostMats.holeEdge : ghostMats.solidEdge);
  mesh.renderOrder = 20;
  edges.renderOrder = 21;
  if (strength < 1) mesh.visible = false;
  g.add(mesh, edges);
  g.matrixAutoUpdate = false;
  g.matrix.copy(world);
  g.raycast = () => {};
  mesh.raycast = () => {};
  edges.raycast = () => {};
  return g;
}
