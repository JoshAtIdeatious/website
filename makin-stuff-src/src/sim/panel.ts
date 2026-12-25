// "Simulate" panel: stress test (FEA) and generative design (topology optimisation) for one part.
// The user clicks the faces the part is held by and the faces that carry load, then runs it.

import * as THREE from "three";
import { h, put, button, numField, segmented, toast } from "../ui/dom.ts";
import type { Viewport, ActiveTool } from "../viewport/viewport.ts";
import type { FaceRef, FeaSetup, MaterialId, SavedTest } from "../model.ts";
import { ENG_MATERIALS, engById, engFor } from "./materials.ts";
import type { EngMaterial } from "./materials.ts";
import { FaceIndex, meshBounds, nearestTriangle } from "./voxel.ts";
import { FaceMarker } from "./markers.ts";
import type { SimRequest, SimResponse } from "./protocol.ts";
import { buildWorkings, fmtMass, fmtNum, fmtSf, GRID_ROUGH, workingsText } from "./workings.ts";
import type { Assessment, Section } from "./workings.ts";
import { curvePoints } from "./curve.ts";
import type { Material } from "./fe.ts";

export type SimMode = "test" | "design";

/** What the panel needs from the app. */
export interface SimHost {
  vp: Viewport;
  host: HTMLElement; // where the floating panel goes
  /** The top-level part that's selected (or that a clicked feature belongs to). */
  selectedPart(): { id: string; name: string; material: MaterialId } | null;
  partInfo(id: string): { name: string; material: MaterialId } | null;
  /** Changes whenever the part's shape or placement changes. */
  partKey(id: string): string;
  /** Add a generated shape (world-space triangles) to the design, optionally hiding the original part. */
  addGenerated(name: string, tris: Float32Array, fromId: string, hideOriginal: boolean): void;
  /** Switch to the motion simulation panel. */
  openMotion?(): void;
  /** Save a stress test's setup with the design (a new saved test if `testId` is null). Returns its id. */
  saveFea?(setup: FeaSetup, testId: string | null): string;
  /** Tell the app which saved test is showing (for the tabs). */
  setActiveTest?(id: string | null): void;
}

type Dir = "push" | "pull" | "-z" | "+z" | "+x" | "-x" | "+y" | "-y";
const DIRS: { value: Dir; label: string }[] = [
  { value: "push", label: "Push into the face" },
  { value: "pull", label: "Pull away from the face" },
  { value: "-z", label: "Down (−Z)" },
  { value: "+z", label: "Up (+Z)" },
  { value: "+x", label: "+X" },
  { value: "-x", label: "−X" },
  { value: "+y", label: "+Y" },
  { value: "-y", label: "−Y" },
];

interface Face {
  tris: Float32Array; // world
  ids: Int32Array; // triangles of the part
  marker: FaceMarker; // tint, outline, symbols and label in the view
  ref: FaceRef; // how to find this face again when the test is reopened
}
interface LoadFace extends Face { newtons: number; dir: Dir }

type Detail = "draft" | "normal" | "fine";
const TARGET: Record<SimMode, Record<Detail, number>> = {
  test: { draft: 25000, normal: 100000, fine: 250000 },
  design: { draft: 8000, normal: 20000, fine: 50000 },
};
/** Rough run times on a typical laptop, shown under the detail switch. */
const TIME: Record<SimMode, Record<Detail, string>> = {
  test: { draft: "about a second", normal: "a few seconds", fine: "about 10 seconds" },
  design: { draft: "about 20 seconds", normal: "about a minute", fine: "2 to 3 minutes" },
};

/** Blue → cyan → green → yellow → red. */
function heat(t: number, out: THREE.Color): THREE.Color {
  t = Math.min(1, Math.max(0, t));
  const stops = [[0.18, 0.33, 0.85], [0.1, 0.75, 0.9], [0.25, 0.8, 0.35], [0.98, 0.84, 0.15], [0.9, 0.2, 0.15]];
  const x = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  // Same colours as the legend's CSS gradient
  return out.setRGB(stops[i][0] + (stops[i + 1][0] - stops[i][0]) * f, stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f, stops[i][2] + (stops[i + 1][2] - stops[i][2]) * f, THREE.SRGBColorSpace);
}

export class SimPanel {
  el: HTMLElement;
  mode: SimMode;
  private partId: string | null = null;
  private partTris: Float32Array | null = null;
  private partKey = "";
  private size = 50; // the part's diagonal, mm (fixed while results hide the part)
  private mat: EngMaterial = ENG_MATERIALS[0];
  private strength: number | null = null; // the user's own strength for the material, MPa (null = handbook value)
  private needSf = 2; // the safety factor the user is aiming for
  private advOpen = false;
  private advTab: "simple" | "detailed" = "simple";
  private supports: Face[] = [];
  private loads: LoadFace[] = [];
  private picking: "support" | "load" | null = null;
  private detail: Detail = "normal";
  private keep = 0.3;
  private worker: Worker | null = null;
  private running = false;
  private progress = { stage: "", frac: 0 };
  private overlay = new THREE.Group();
  private resultMesh: THREE.Mesh | null = null;
  private result: Extract<SimResponse, { type: "static" }> | null = null;
  private design: { surface: Float32Array; massBefore: number; massAfter: number; warnings: string[]; partial: boolean } | null = null;
  private deform = 0.5; // share of the "visible" exaggeration
  private prevTool: ActiveTool | null = null;
  private tool: ActiveTool;
  private lastPreview: Float32Array | null = null;
  private faceIndex: FaceIndex | null = null;
  private faceIndexOf = "";
  private hover: { marker: FaceMarker; ids: Int32Array; kind: "support" | "load" } | null = null;
  private hoverFrame = 0;
  private layer: HTMLElement; // labels and the stress readout, over the view
  private probe: HTMLElement;
  private frameHook = () => this.placeLabels();
  private undeformed: Float32Array | null = null;

  constructor(private app: SimHost, mode: SimMode) {
    this.mode = mode;
    this.el = h("div", { class: "sim-panel", role: "dialog", "aria-label": "Simulate" });
    app.host.appendChild(this.el);
    app.vp.scene.add(this.overlay);
    this.layer = h("div", { class: "sim-tags" });
    this.probe = h("div", { class: "sim-probe" });
    this.layer.append(this.probe);
    app.vp.renderer.domElement.parentElement?.appendChild(this.layer);
    app.vp.frameHooks.add(this.frameHook);
    this.tool = { click: (ev) => this.onClick(ev), move: (ev) => this.onMove(ev) };
    this.prevTool = app.vp.tool;
    app.vp.tool = this.tool;
    const sel = app.selectedPart();
    if (sel) this.setPart(sel.id, sel.material);
    this.render();
  }

  get isOpen() { return this.el.isConnected; }

  setMode(mode: SimMode) {
    if (this.running) return;
    this.mode = mode;
    this.clearResults();
    this.render();
  }

  /** Called when the design changes: picked faces and results for a changed part are out of date. */
  docChanged() {
    if (!this.partId || this.running) return;
    if (!this.app.partInfo(this.partId)) { this.setPart(null); this.render(); return; }
    const key = this.app.partKey(this.partId);
    if (key === this.partKey) return;
    this.partKey = key;
    this.faceIndex = null;
    this.partTris = this.app.vp.worldTriangles(this.partId);
    this.measure();
    if (this.supports.length || this.loads.length || this.result || this.design) {
      this.clearResults();
      this.clearFaces();
      this.picking = "support";
      toast("The part changed, so pick its held and loaded faces again.");
      this.render();
    }
  }

  close() {
    this.stop(false);
    this.clearResults();
    this.clearFaces();
    if (this.hoverFrame) { cancelAnimationFrame(this.hoverFrame); this.hoverFrame = 0; }
    this.clearHover();
    this.app.setActiveTest?.(null);
    this.app.vp.scene.remove(this.overlay);
    this.app.vp.frameHooks.delete(this.frameHook);
    this.layer.remove();
    if (this.app.vp.tool === this.tool) this.app.vp.tool = this.prevTool;
    this.app.vp.renderer.domElement.style.cursor = "";
    this.app.vp.invalidate();
    this.el.remove();
  }

  private setPart(id: string | null, material?: MaterialId) {
    if (id !== this.partId) { this.testId = null; this.app.setActiveTest?.(null); }
    this.clearResults();
    this.clearFaces();
    this.partId = id;
    this.faceIndex = null;
    this.clearHover();
    this.partTris = id ? this.app.vp.worldTriangles(id) : null;
    this.partKey = id ? this.app.partKey(id) : "";
    this.measure();
    if (material) { this.mat = engFor(material); this.strength = null; }
    this.picking = id ? "support" : null;
  }

  private clearFaces() {
    for (const f of [...this.supports, ...this.loads]) this.disposeFace(f);
    this.supports = [];
    this.loads = [];
  }

  private disposeFace(f: Face) {
    f.marker.dispose();
    this.app.vp.invalidate();
  }

  /** Labels on the picked faces: what's held and what's loaded, with the force. */
  private refreshLabels() {
    this.supports.forEach((f, i) => f.marker.setLabel(this.supports.length > 1 ? `Held ${i + 1}` : "Held"));
    this.loads.forEach((l, i) => l.marker.setLabel(`${this.loads.length > 1 ? `Load ${i + 1} · ` : ""}${fmtNum(l.newtons)} N ${DIR_SHORT[l.dir]}`));
    this.app.vp.invalidate();
  }

  private placeLabels() {
    const el = this.app.vp.renderer.domElement;
    const w = el.clientWidth, hh = el.clientHeight;
    for (const f of [...this.supports, ...this.loads]) f.marker.place(this.app.vp.camera, w, hh);
  }

  private clearResults() {
    if (this.resultMesh) {
      this.overlay.remove(this.resultMesh);
      this.resultMesh.geometry.dispose();
      (this.resultMesh.material as THREE.Material).dispose();
      this.resultMesh = null;
    }
    this.result = null;
    this.design = null;
    this.lastPreview = null;
    this.undeformed = null;
    this.probe.style.display = "none";
    for (const f of [...this.supports, ...this.loads]) f.marker.setTint(true);
    this.app.vp.setSimHidden([]);
    this.app.vp.invalidate();
  }

  // ------------------------------------------------------------------ picking

  private onClick(ev: MouseEvent): boolean {
    if (this.running) return true;
    if (!this.partId) {
      const hit = this.app.vp.hitTest(ev, (id) => this.app.vp.isSolidPart(id));
      if (!hit) return true;
      const info = this.app.partInfo(hit.id);
      if (!info) return true;
      this.setPart(hit.id, info.material);
      this.render();
      return true;
    }
    if (!this.picking) return false; // let ordinary selection happen
    if (this.result || this.design) { this.clearResults(); }
    const hit = this.app.vp.hitTest(ev, (id) => id === this.partId);
    if (!hit) { toast("Click a face of the part being tested."); return true; }
    const found = this.faceAt(hit);
    if (!found) { toast("The part is still being built. Try again in a moment."); return true; }
    const { ids, tris, orient } = found;
    this.clearHover();
    const kind = this.picking;
    // Clicking a face that's already picked removes it
    const list: Face[] = kind === "support" ? this.supports : this.loads;
    const existing = list.findIndex((f) => sameIds(f.ids, ids));
    if (existing >= 0) {
      this.disposeFace(list[existing]);
      list.splice(existing, 1);
      this.refreshLabels();
      this.render();
      return true;
    }
    const other: Face[] = kind === "support" ? this.loads : this.supports;
    if (other.some((f) => sameIds(f.ids, ids))) {
      toast(kind === "load" ? "That face is held, so a load there can't move it. Pick another face." : "That face is loaded. Remove the load first to hold it instead.");
      return true;
    }
    const marker = new FaceMarker(tris, kind, this.partSize(), false, this.layer, orient, hit.normal);
    this.overlay.add(marker.group);
    // A point on the face (the middle of its first triangle) is enough to find the same face again later
    const face: Face = { tris, ids, marker, ref: { near: [(tris[0] + tris[3] + tris[6]) / 3, (tris[1] + tris[4] + tris[7]) / 3, (tris[2] + tris[5] + tris[8]) / 3] } };
    if (kind === "support") this.supports.push(face);
    else {
      const lf: LoadFace = { ...face, newtons: this.loads.at(-1)?.newtons ?? 100, dir: this.loads.at(-1)?.dir ?? "push" };
      this.loads.push(lf);
      this.updateArrow(lf);
    }
    this.refreshLabels();
    // Picking stays on held faces until the user moves on, so several can be picked in a row
    this.render();
    return true;
  }

  /** The face (patch of triangles) under a hit on the part, and which way its triangles wind. */
  private faceAt(hit: { point: THREE.Vector3; normal: THREE.Vector3; faceIndex: number; mesh: THREE.Mesh }): { ids: Int32Array; tris: Float32Array; orient: 1 | -1 } | null {
    // The shown shape can change under the same design (the exact solid replacing its quick stand-in)
    if (this.faceIndexOf !== hit.mesh.geometry.uuid) this.faceIndex = null;
    if (!this.faceIndex) {
      this.faceIndexOf = hit.mesh.geometry.uuid;
      this.partTris = this.app.vp.worldTriangles(this.partId!) ?? this.partTris;
      if (!this.partTris?.length) return null;
      this.measure();
      this.faceIndex = new FaceIndex(this.partTris);
    }
    const fi = this.faceIndex;
    const seed = hit.faceIndex >= 0 && hit.faceIndex < fi.count ? hit.faceIndex : nearestTriangle(fi.tris, [hit.point.x, hit.point.y, hit.point.z]);
    const { ids, tris } = fi.patch(seed, 25);
    const t = fi.tris, o = seed * 9;
    const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2];
    const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2];
    const wind = (uy * vz - uz * vy) * hit.normal.x + (uz * vx - ux * vz) * hit.normal.y + (ux * vy - uy * vx) * hit.normal.z;
    return { ids, tris, orient: wind >= 0 ? 1 : -1 };
  }

  // Hover: while picking, light up the face under the pointer; with results, read out the stress there.
  private onMove(ev: PointerEvent) {
    if (ev.buttons) return; // orbiting
    if (this.hoverFrame) cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = requestAnimationFrame(() => {
      this.hoverFrame = 0;
      if (this.running || !this.isOpen) return;
      if (this.result && this.resultMesh) { this.readStress(ev); return; }
      this.hoverFace(ev);
    });
  }

  private hoverFace(ev: PointerEvent) {
    const canvas = this.app.vp.renderer.domElement;
    if (!this.partId || !this.picking || this.result || this.design) {
      this.clearHover();
      if (canvas.style.cursor === "pointer") canvas.style.cursor = "";
      return;
    }
    const hit = this.app.vp.hitTest(ev, (id) => id === this.partId);
    if (!hit) { this.clearHover(); canvas.style.cursor = ""; return; }
    canvas.style.cursor = "pointer";
    const kind = this.picking;
    const cur = this.hover;
    if (cur && cur.kind === kind && hit.faceIndex >= 0 && binaryHas(cur.ids, hit.faceIndex)) return; // same face
    const found = this.faceAt(hit);
    if (!found) return;
    this.clearHover();
    const marker = new FaceMarker(found.tris, kind, this.partSize(), true, null, found.orient, hit.normal);
    this.overlay.add(marker.group);
    this.hover = { marker, ids: found.ids, kind };
    this.app.vp.invalidate();
  }

  private clearHover() {
    if (!this.hover) return;
    this.hover.marker.dispose();
    this.hover = null;
    this.app.vp.invalidate();
  }

  /** Stress and movement under the pointer, read from the result surface. */
  private readStress(ev: PointerEvent) {
    const mesh = this.resultMesh!, r = this.result!;
    const canvas = this.app.vp.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1), this.app.vp.camera);
    (ray as any).firstHitOnly = true;
    const g = mesh.geometry as any;
    if (!g.boundsTree) g.computeBoundsTree();
    const hit = ray.intersectObject(mesh, false)[0];
    if (!hit?.face) { this.probe.style.display = "none"; return; }
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const { a, b, c } = hit.face;
    const bary = new THREE.Triangle(
      new THREE.Vector3().fromBufferAttribute(pos, a), new THREE.Vector3().fromBufferAttribute(pos, b), new THREE.Vector3().fromBufferAttribute(pos, c),
    ).getBarycoord(hit.point, new THREE.Vector3());
    if (!bary) return;
    const mix = (arr: Float32Array, w: number, i: number) => arr[a * w + i] * bary.x + arr[b * w + i] * bary.y + arr[c * w + i] * bary.z;
    const stress = mix(r.stress, 1, 0);
    const move = Math.hypot(mix(r.disp, 3, 0), mix(r.disp, 3, 1), mix(r.disp, 3, 2));
    const sf = stress > 0 ? this.strengthNow() / stress : Infinity;
    this.probe.textContent = `${fmtNum(stress)} MPa · moves ${fmtNum(move)} mm${Number.isFinite(sf) && sf < 100 ? ` · safety ${fmtSf(sf)} here` : ""}`;
    this.probe.style.display = "block";
    this.probe.style.transform = `translate(${ev.clientX - rect.left + 14}px, ${ev.clientY - rect.top + 14}px)`;
  }

  private forceVector(l: LoadFace): THREE.Vector3 {
    const v = new THREE.Vector3();
    switch (l.dir) {
      case "push": v.copy(l.marker.normal).negate(); break;
      case "pull": v.copy(l.marker.normal); break;
      case "+x": v.set(1, 0, 0); break; case "-x": v.set(-1, 0, 0); break;
      case "+y": v.set(0, 1, 0); break; case "-y": v.set(0, -1, 0); break;
      case "+z": v.set(0, 0, 1); break; case "-z": v.set(0, 0, -1); break;
    }
    return v.normalize().multiplyScalar(l.newtons);
  }

  private strengthNow(): number {
    return this.strength ?? this.mat.yield;
  }

  /** The material as the solver needs it, with the user's own strength if they set one. */
  private solverMaterial(): Material {
    const { E, nu, density, criterion } = this.mat;
    return { E, nu, density, criterion, yield: this.strengthNow() };
  }

  private measure() {
    if (!this.partTris?.length) return;
    const b = meshBounds(this.partTris);
    this.size = Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) || 50;
  }

  private partSize(): number {
    return this.size;
  }

  private updateArrow(l: LoadFace) {
    l.marker.setForce(l.newtons ? this.forceVector(l).normalize() : null);
    this.refreshLabels();
  }

  // ------------------------------------------------------------------ running

  private ready(): string | null {
    if (!this.partId) return "Click the part you want to test.";
    if (!this.supports.length) return "Pick at least one face it's held by.";
    if (!this.loads.length) return "Pick at least one face that's loaded.";
    if (this.loads.every((l) => !l.newtons)) return "Give the load a force.";
    return null;
  }

  private newWorker(): Worker {
    this.worker?.terminate();
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    return this.worker;
  }

  run(on?: Float32Array) {
    const why = this.ready();
    if (why) { toast(why); return; }
    const tris = on ?? this.app.vp.worldTriangles(this.partId!);
    if (!tris) { toast("The part is still being built. Try again in a moment."); return; }
    const testing = this.mode === "test" || !!on;
    const req: SimRequest = testing
      ? { type: "static", tris, target: TARGET.test[this.detail], material: this.solverMaterial(), supports: this.supports.map((s) => ({ tris: s.tris })), loads: this.loads.map((l) => ({ tris: l.tris, force: this.forceVector(l).toArray() as [number, number, number] })), display: on ? undefined : this.app.vp.worldMesh(this.partId!) ?? undefined }
      : { type: "optimise", tris, target: TARGET.design[this.detail], material: this.solverMaterial(), supports: this.supports.map((s) => ({ tris: s.tris })), loads: this.loads.map((l) => ({ tris: l.tris, force: this.forceVector(l).toArray() as [number, number, number] })), keep: this.keep, iterations: this.detail === "fine" ? 50 : 40 };
    const keepDesign = on ? this.design : null;
    this.clearResults();
    this.design = keepDesign;
    this.running = true;
    this.picking = null;
    this.clearHover();
    this.progress = { stage: "Starting…", frac: 0 };
    const w = this.newWorker();
    w.onmessage = (ev: MessageEvent<SimResponse>) => this.onMessage(ev.data, !!on);
    w.onerror = (e) => {
      this.scripted?.({ ok: false, text: `The simulation stopped: ${e.message || "out of memory"}. Try draft detail.` }); this.scripted = null;
      this.finish();
      if (keepDesign) this.showSurface(keepDesign.surface, false);
      toast(`The simulation stopped: ${e.message || "out of memory"}. Try Draft detail.`, "error", 6000);
      this.render();
    };
    w.postMessage(req, []);
    this.render();
  }

  /** Stop a run. In generative design the latest preview shape is kept as the result. */
  stop(keepPreview = true) {
    if (!this.running) return;
    this.scripted?.({ ok: false, text: "The test was stopped." }); this.scripted = null;
    this.worker?.terminate();
    this.worker = null;
    const preview = this.lastPreview;
    this.finish();
    if (this.design && !this.result) this.showSurface(this.design.surface, false); // a stopped "Test it"
    else if (keepPreview && this.mode === "design" && preview && this.partId) {
      this.design = { surface: preview, massBefore: 0, massAfter: 0, warnings: [], partial: true };
      this.showSurface(preview, false);
    }
    this.render();
  }

  private finish() {
    this.running = false;
    this.worker?.terminate();
    this.worker = null;
  }

  /** The saved test this run belongs to (null: the next run is saved as a new one). */
  testId: string | null = null;

  /** Open a saved stress test: set it up as it was and run it again. */
  async openSaved(t: SavedTest): Promise<void> {
    if (!t.fea) return;
    const r = await this.runScripted({ ...t.fea, testId: t.id });
    if (!r.ok) toast(r.text, "error", 6000);
  }

  /** Keep this run's setup with the design, so it shows as a tab and can be opened again. */
  private saveTest() {
    if (!this.app.saveFea || !this.partId || !this.supports.length || !this.loads.length) return;
    const setup: FeaSetup = {
      partId: this.partId, material: this.mat.id, strength: this.strength ?? undefined, aimFor: this.needSf, detail: this.detail,
      held: this.supports.map((f) => f.ref),
      loads: this.loads.map((l) => ({ ...l.ref, newtons: l.newtons, direction: l.dir })),
    };
    this.testId = this.app.saveFea(setup, this.testId);
    this.app.setActiveTest?.(this.testId);
  }

  /** Set while a scripted test (run by the AI) waits for its result. */
  private scripted: ((r: { ok: boolean; text: string }) => void) | null = null;

  /**
   * Set up and run a stress test without clicking: the part, the faces it's held by and loaded on (each named by
   * the side of the part it's on, or a point near it), and the forces. The panel shows the result as usual.
   * Resolves with a plain-text summary of the result (or of what went wrong).
   */
  async runScripted(spec: {
    partId: string; material?: string; strength?: number; aimFor?: number; detail?: Detail; testId?: string | null;
    held: FaceSpec[]; loads: (FaceSpec & { newtons: number; direction?: string })[];
  }): Promise<{ ok: boolean; text: string }> {
    if (this.running) return { ok: false, text: "A test is already running." };
    const info = this.app.partInfo(spec.partId);
    if (!info || !this.app.vp.isSolidPart(spec.partId)) return { ok: false, text: `No solid top-level part with id ${spec.partId}. Stress tests run on a whole top-level part (a group or a shape), not on a feature inside one.` };
    this.mode = "test";
    // A saved test being reopened keeps its tab; a fresh run on the same part updates the test already showing
    const keep = spec.testId !== undefined ? spec.testId : this.partId === spec.partId ? this.testId : null;
    this.setPart(spec.partId, info.material);
    this.testId = keep;
    this.app.setActiveTest?.(keep);
    if (spec.material) {
      const m = ENG_MATERIALS.find((x) => x.id === spec.material);
      if (!m) return { ok: false, text: `Unknown material "${spec.material}". Use one of: ${ENG_MATERIALS.map((x) => x.id).join(", ")}.` };
      this.mat = m; this.strength = null;
    }
    if (spec.strength && spec.strength > 0) this.strength = spec.strength;
    if (spec.aimFor && spec.aimFor >= 1) this.needSf = spec.aimFor;
    if (spec.detail) this.detail = spec.detail;
    const tris = this.app.vp.worldTriangles(spec.partId);
    if (!tris?.length) return { ok: false, text: "The part hasn't finished building. Call check_design first, then try again." };
    this.partTris = tris;
    this.measure();
    this.faceIndex = new FaceIndex(tris);
    this.faceIndexOf = "";
    const b = meshBounds(tris);
    const add = (kind: "support" | "load", f: FaceSpec): Face | string => {
      const found = pickFace(this.faceIndex!, b, f);
      if (typeof found === "string") return found;
      const all = [...this.supports, ...this.loads];
      if (all.some((x) => sameIds(x.ids, found.ids))) return `The face ${describeSpec(f)} is already ${this.supports.some((x) => sameIds(x.ids, found.ids)) ? "held" : "loaded"}. A face can't be both held and loaded, or used twice.`;
      const marker = new FaceMarker(found.tris, kind, this.partSize(), false, this.layer, found.orient, found.normal);
      this.overlay.add(marker.group);
      return { tris: found.tris, ids: found.ids, marker, ref: f.side ? { side: f.side } : { near: f.near! } };
    };
    for (const f of spec.held) {
      const r = add("support", f);
      if (typeof r === "string") { this.clearFaces(); this.render(); return { ok: false, text: r }; }
      this.supports.push(r);
    }
    for (const l of spec.loads) {
      const r = add("load", l);
      if (typeof r === "string") { this.clearFaces(); this.render(); return { ok: false, text: r }; }
      const dir = DIR_WORDS[(l.direction ?? "push").toLowerCase()];
      if (!dir) { this.disposeFace(r); this.clearFaces(); this.render(); return { ok: false, text: `Unknown direction "${l.direction}". Use one of: ${Object.keys(DIR_WORDS).join(", ")}.` }; }
      if (!(l.newtons > 0)) { this.disposeFace(r); this.clearFaces(); this.render(); return { ok: false, text: "Each load needs newtons: a force above 0 (1 kg of weight is about 9.8 N)." }; }
      const lf: LoadFace = { ...r, newtons: l.newtons, dir };
      this.loads.push(lf);
      this.updateArrow(lf);
    }
    this.refreshLabels();
    const why = this.ready();
    if (why) { this.render(); return { ok: false, text: why }; }
    const done = new Promise<{ ok: boolean; text: string }>((res) => { this.scripted = res; });
    this.advOpen = false;
    this.run();
    return done;
  }

  /** The result in words, for the AI to read back to the user. */
  private resultText(): string {
    const r = this.result!;
    const part = this.partId ? this.app.partInfo(this.partId) : null;
    const w = { ...r.workings, material: { ...r.workings.material, yield: this.strengthNow() } };
    const built = buildWorkings(w, {
      partName: part?.name ?? "Part", materialLabel: this.mat.label, strengthName: this.mat.strengthName, strengthEdited: this.strength !== null,
      caution: this.mat.caution, requiredSf: this.needSf, curve: { kind: this.mat.curve, ultimate: this.mat.ultimate, breakStrain: this.mat.breakStrain }, detail: this.detail,
    });
    const a = built.assessment;
    return JSON.stringify({
      material: this.mat.label,
      result: a.stateLabel || undefined,
      verdict: a.headline,
      safety_factor: Number.isFinite(a.sf) ? Math.round(a.sf * 100) / 100 : null,
      safety_factor_aimed_for: this.needSf,
      stress_used_MPa: Math.round(a.stress * 100) / 100,
      strength_MPa: a.strength,
      moves_at_most_mm: Number(r.maxDisp.toPrecision(3)),
      mass_g: Math.round(r.mass * 1e5) / 100,
      stress_next_to_held_faces: a.nearHeld ?? undefined,
      warnings: [...r.warnings, ...(this.mat.caution ? [this.mat.caution] : [])],
      note: "The stress colours and these numbers are now showing in the Simulate panel. This covers only the forces given, applied steadily; it is an estimate. Tell the user the safety factor, what it means for their target, and every warning.",
    });
  }

  private onMessage(m: SimResponse, testingDesign: boolean) {
    if (m.type === "progress") {
      this.progress = { stage: m.stage, frac: m.frac };
      if (m.surface) { this.lastPreview = m.surface; this.showSurface(m.surface, true); }
      this.renderProgress();
      return;
    }
    this.finish();
    if (m.type === "error") {
      if (this.design && testingDesign) this.showSurface(this.design.surface, false);
      toast(m.message, "error", 6000);
      this.render();
      this.scripted?.({ ok: false, text: m.message }); this.scripted = null;
      return;
    }
    if (m.type === "static") {
      this.result = m;
      this.showStress(testingDesign);
      if (!testingDesign) this.saveTest();
      this.scripted?.({ ok: true, text: this.resultText() }); this.scripted = null;
    } else if (m.type === "optimised") {
      this.design = { surface: m.surface, massBefore: m.massBefore, massAfter: m.massAfter, warnings: m.warnings, partial: false };
      this.showSurface(m.surface, false);
    }
    this.render();
  }

  // ------------------------------------------------------------------ results in the view

  private setResultMesh(g: THREE.BufferGeometry, mat: THREE.Material) {
    if (this.resultMesh) {
      this.overlay.remove(this.resultMesh);
      this.resultMesh.geometry.dispose();
      (this.resultMesh.material as THREE.Material).dispose();
    }
    this.resultMesh = new THREE.Mesh(g, mat);
    this.overlay.add(this.resultMesh);
    for (const f of [...this.supports, ...this.loads]) f.marker.setTint(false);
    if (this.partId) this.app.vp.setSimHidden([this.partId]);
    this.app.vp.invalidate();
  }

  private showSurface(tris: Float32Array, preview: boolean) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(tris, 3));
    g.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: preview ? "#8fb4ff" : "#c9ced6", roughness: 0.45, metalness: 0.1, transparent: preview, opacity: preview ? 0.85 : 1 });
    this.setResultMesh(g, mat);
  }

  /** Exaggeration that makes the biggest movement about 6% of the part's size. */
  private autoScale(): number {
    const r = this.result!;
    return r.maxDisp > 0 ? (this.partSize() * 0.06) / r.maxDisp : 0;
  }

  private showStress(_onDesign: boolean) {
    const r = this.result!;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(r.positions.slice(), 3));
    g.setAttribute("normal", new THREE.BufferAttribute(r.normals.slice(), 3));
    g.setIndex(new THREE.BufferAttribute(r.index, 1));
    this.undeformed = r.positions;
    const colors = new Float32Array(r.positions.length);
    const c = new THREE.Color();
    const top = r.peakStress || 1;
    for (let v = 0; v < r.stress.length; v++) {
      heat(r.stress[v] / top, c);
      colors[v * 3] = c.r; colors[v * 3 + 1] = c.g; colors[v * 3 + 2] = c.b;
    }
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    // Smooth shading on the part's own surface, a little shine so its form still reads
    this.setResultMesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0, envMapIntensity: 0.6 }));
    this.applyDeform();
    // Index the surface for the hover readout now, rather than on the first hover
    window.setTimeout(() => { if (this.resultMesh?.geometry === g && !(g as any).boundsTree) { (g as any).computeBoundsTree(); (g as any).boundsTree?.refit(); } }, 300);
  }

  private deformFrame = 0;
  private applyDeform() {
    const r = this.result;
    if (!r || !this.resultMesh || !this.undeformed) return;
    const s = this.autoScale() * this.deform;
    const g = this.resultMesh.geometry;
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const arr = pos.array as Float32Array, base = this.undeformed;
    for (let i = 0; i < arr.length; i++) arr[i] = base[i] + r.disp[i] * s;
    pos.needsUpdate = true;
    g.computeBoundingSphere();
    g.computeBoundingBox();
    (g as any).boundsTree?.refit();
    // Shading follows the bend, recomputed once the slider rests (big surfaces)
    if (this.deformFrame) clearTimeout(this.deformFrame);
    this.deformFrame = window.setTimeout(() => {
      this.deformFrame = 0;
      if (this.resultMesh?.geometry !== g) return;
      if (s === 0) (g.getAttribute("normal") as THREE.BufferAttribute).copyArray(r.normals);
      else g.computeVertexNormals();
      g.getAttribute("normal").needsUpdate = true;
      this.app.vp.invalidate();
    }, 120);
    this.app.vp.invalidate();
  }

  // ------------------------------------------------------------------ panel

  private renderProgress() {
    const bar = this.el.querySelector<HTMLElement>(".sim-progress-fill");
    const label = this.el.querySelector<HTMLElement>(".sim-progress-label");
    if (bar) bar.style.width = `${Math.round(this.progress.frac * 100)}%`;
    if (label) label.textContent = this.progress.stage;
  }

  render() {
    const part = this.partId ? this.app.partInfo(this.partId) : null;
    const design = this.mode === "design";
    const step = (n: number, title: string, ...body: (Node | null | false)[]) =>
      h("div", { class: "sim-step" }, h("div", { class: "sim-step-head" }, h("span", { class: "sim-num" }, String(n)), h("strong", {}, title)), ...body);

    const pickBtn = (kind: "support" | "load", label: string) => {
      const on = this.picking === kind;
      return h("button", {
        class: "chip sim-pick" + (on ? " active" : ""), "aria-pressed": String(on), disabled: !this.partId || this.running,
        onclick: () => { this.picking = on ? null : kind; this.render(); },
      }, on ? "Click faces in the view…" : label);
    };
    const faceChip = (f: Face, i: number, kind: "support" | "load") =>
      h("span", { class: "sim-face " + kind },
        h("span", {}, `${kind === "support" ? "Held face" : "Loaded face"} ${i + 1}`),
        h("button", { class: "sim-x", title: "Remove", "aria-label": "Remove face", disabled: this.running, onclick: () => {
          const list = kind === "support" ? this.supports : this.loads;
          this.disposeFace(list[i]); list.splice(i, 1); this.clearResults(); this.refreshLabels(); this.render();
        } }, "×"));

    const matSelect = h("select", { class: "sim-select", disabled: this.running, "aria-label": "Material" },
      ENG_MATERIALS.map((m) => h("option", { value: m.id, selected: m.id === this.mat.id }, m.label)));
    // Swapping the material with a result showing runs the test again straight away, so the two can be compared
    matSelect.addEventListener("change", () => { const again = !!this.result && !this.ready(); this.mat = engById(matSelect.value); this.strength = null; this.clearResults(); if (again) this.run(); else this.render(); });

    const loadRows = this.loads.map((l, i) => {
      const dir = h("select", { class: "sim-select small", disabled: this.running, "aria-label": `Direction of load ${i + 1}` },
        DIRS.map((d) => h("option", { value: d.value, selected: d.value === l.dir }, d.label)));
      dir.addEventListener("change", () => { l.dir = dir.value as Dir; this.clearResults(); this.updateArrow(l); this.render(); });
      return h("div", { class: "sim-load-row" },
        faceChip(l, i, "load"),
        numField("Force", l.newtons, (v) => { l.newtons = v; }, (v) => { l.newtons = v; this.clearResults(); this.updateArrow(l); this.render(); }, { unit: "N", min: 0, step: 10, title: "Total force on this face. 1 kg of weight is about 9.8 N." }),
        dir);
    });

    const body: (Node | null | false)[] = [
      step(1, "Part", part
        ? h("div", { class: "sim-row" }, h("span", { class: "sim-part" }, part.name), button("Change", null, () => { this.setPart(null); this.render(); }, { cls: "ghost small", disabled: this.running }))
        : h("p", { class: "sim-hint" }, "Click the part in the view.")),
      step(2, "Material", h("div", { class: "sim-row" }, matSelect),
        h("div", { class: "sim-pair" },
          numField("Strength", this.strengthNow(), () => {}, (v) => { this.strength = v > 0 && Math.abs(v - this.mat.yield) > 1e-9 ? v : null; this.render(); }, { unit: "MPa", min: 0.01, step: 5, title: `The ${this.mat.strengthName} the safety factor is measured against. Typical value for ${this.mat.label}: ${fmtNum(this.mat.yield)} MPa. Change it if you know your material's.` }),
          numField("Aim for", this.needSf, () => {}, (v) => { this.needSf = v; this.render(); }, { min: 1, max: 100, step: 0.5, title: "The safety factor you want this part to have. The test can't know what the part is for, so you choose: around 1.5 to 2 for well-understood steady loads, 3 or more where loads are uncertain, sudden or repeated, more again where a failure could hurt someone." })),
        h("p", { class: "sim-hint" }, `Stiffness ${fmtNum(this.mat.E / 1000)} GPa · ${this.mat.strengthName} ${fmtNum(this.strengthNow())} MPa${this.strength === null ? " (typical)" : " (yours)"} · aim for safety factor ${fmtSf(this.needSf)}`),
        this.mat.caution ? h("p", { class: "sim-warn" }, this.mat.caution) : null),
      step(3, "Held here", h("div", { class: "sim-faces" }, this.supports.map((f, i) => faceChip(f, i, "support")), pickBtn("support", this.supports.length ? "Add face" : "Pick faces")),
        this.picking === "support" && !this.running ? h("div", { class: "sim-row" },
          h("p", { class: "sim-hint sim-grow" }, this.supports.length ? "Click more faces to hold, or click one again to remove it." : "Click every face the part is held by."),
          this.supports.length ? button(this.loads.length ? "Done" : "Next: loaded faces", null, () => { this.picking = this.loads.length ? null : "load"; this.clearHover(); this.render(); }, { cls: "primary small" }) : null) : null),
      step(4, "Loaded here", h("div", { class: "sim-loads" }, loadRows, pickBtn("load", this.loads.length ? "Add face" : "Pick faces")),
        this.loads.length ? h("p", { class: "sim-hint" }, "1 kg of weight ≈ 9.8 N. The force is spread over the face.") : null),
      design ? step(5, "Keep", h("div", { class: "sim-row" },
        (() => {
          const r = h("input", { type: "range", min: "10", max: "70", step: "5", value: String(Math.round(this.keep * 100)), disabled: this.running, "aria-label": "Share of material to keep" });
          const out = h("span", { class: "sim-keep" }, `${Math.round(this.keep * 100)}%`);
          r.addEventListener("input", () => { this.keep = Number(r.value) / 100; out.textContent = `${r.value}%`; });
          r.addEventListener("change", () => { if (this.result || this.design) { this.clearResults(); this.render(); } });
          return [r, out];
        })()),
        h("p", { class: "sim-hint" }, "Of the part's material. Its whole shape is the space the design can use.")) : null,
      h("div", { class: "sim-row sim-detail" }, h("span", { class: "sim-label" }, "Detail"),
        segmented([{ value: "draft", label: "Draft" }, { value: "normal", label: "Normal" }, { value: "fine", label: "Fine" }], this.detail, (v) => { this.detail = v; this.render(); })),
      h("p", { class: "sim-hint" }, `${Math.round(TARGET[this.mode][this.detail] / 1000)}k cubes, ${TIME[this.mode][this.detail]}.`),
    ];

    const actions = this.running
      ? h("div", { class: "sim-running" },
        h("div", { class: "sim-progress" }, h("div", { class: "sim-progress-fill" })),
        h("div", { class: "sim-row" }, h("span", { class: "sim-progress-label" }), h("span", { class: "spacer" }),
          button(design ? "Stop here" : "Stop", "stop", () => this.stop(true), { cls: "ghost small", title: design ? "Stop and keep the shape so far" : "Stop" })))
      : h("div", { class: "sim-foot" },
        h("span", { class: "sim-hint" }, this.ready() ?? ""),
        button(design ? "Generate" : "Run test", design ? "sparkle" : "play", () => this.run(), { cls: "primary small", disabled: !!this.ready() }));

    this.el.replaceChildren();
    put(this.el,
      h("div", { class: "sim-head" },
        segmented([{ value: "test", label: "Stress test" }, { value: "design", label: "Generative" }, { value: "motion", label: "Motion" }], this.mode as string, (m) => { if (m === "motion") { if (!this.running) { this.close(); this.app.openMotion?.(); } } else this.setMode(m as SimMode); }, "sim-modes"),
        h("span", { class: "spacer" }),
        button(null, "x", () => this.close(), { cls: "ghost tiny", title: "Close (Esc)" })),
      h("div", { class: "sim-body" }, ...body),
      this.renderResults(),
      actions,
    );
    this.renderProgress();
  }

  private renderResults(): HTMLElement | null {
    const blocks = [this.renderStress(), this.renderDesign()].filter((b): b is HTMLElement => !!b);
    return blocks.length ? h("div", { class: "sim-results-wrap" }, blocks) : null;
  }

  private renderStress(): HTMLElement | null {
    if (this.result) {
      const r = this.result;
      const part = this.partId ? this.app.partInfo(this.partId) : null;
      // The stresses don't depend on the strength or the target, so changing those re-reads the same result
      const w = { ...r.workings, material: { ...r.workings.material, yield: this.strengthNow() } };
      const built = buildWorkings(w, {
        partName: part?.name ?? "Part", materialLabel: this.mat.label, strengthName: this.mat.strengthName, strengthEdited: this.strength !== null,
        caution: this.mat.caution, requiredSf: this.needSf, curve: { kind: this.mat.curve, ultimate: this.mat.ultimate, breakStrain: this.mat.breakStrain }, detail: `${this.detail[0].toUpperCase()}${this.detail.slice(1)}`,
      });
      const a = built.assessment;
      const slider = h("input", { type: "range", min: "0", max: "1", step: "0.01", value: String(this.deform), "aria-label": "Exaggerate the movement" });
      slider.addEventListener("input", () => { this.deform = Number(slider.value); this.applyDeform(); });
      const rough = a.gridShift !== null && Math.abs(a.gridShift) > GRID_ROUGH;
      return h("div", { class: "sim-results" },
        h("div", { class: "sim-stats" },
          stat("Safety factor", fmtSf(a.sf), a.verdict, `${this.mat.strengthName} ÷ highest stress = ${fmtNum(a.strength)} ÷ ${fmtNum(a.stress)}. Aiming for ${fmtSf(this.needSf)}.`),
          stat(r.workings.criterion === "maxPrincipal" ? "Pulling stress used" : "Stress used", `${fmtNum(a.stress)} MPa`, "", `The highest stress in the part, leaving out the edges of held faces. ${this.mat.strengthName} of ${this.mat.label}: ${fmtNum(a.strength)} MPa`),
          stat("Moves at most", `${fmtNum(r.maxDisp)} mm`, ""),
          stat("Mass", fmtMass(r.mass), "")),
        a.stateLabel ? h("p", { class: "sim-state " + (a.state === "elastic" ? "ok" : a.state === "permanent" ? "warn" : "bad") }, a.stateLabel) : null,
        h("p", { class: "sim-verdict " + (a.state === "permanent" ? "warn" : a.verdict) }, a.headline),
        h("p", { class: "sim-hint" }, "Only for the forces you entered, applied steadily. The test doesn't know what the part is for."),
        a.nearHeld ? h("p", { class: "sim-warn" }, a.nearHeld) : null,
        rough ? h("p", { class: "sim-warn" }, `The stress changed by ${Math.round(Math.abs(a.gridShift!) * 100)}% when the grid was made finer, so the safety factor is rough. A sharp corner or small feature is probably setting it. Try Fine detail.`) : null,
        this.legend(r.peakStress),
        h("p", { class: "sim-hint" }, "Point at the part to read the stress there."),
        h("label", { class: "sim-row sim-deform" }, h("span", { class: "sim-label" }, "Exaggerate"), slider),
        ...r.warnings.map((x) => h("p", { class: "sim-warn" }, x)),
        curveChart(a),
        this.renderAdvanced(built.simple, built.detailed),
        this.testId ? h("div", { class: "sim-row" },
          h("p", { class: "sim-hint sim-grow" }, "Saved with the design. Find it in the tabs above the view."),
          button("New test", "plus", () => { this.testId = null; this.app.setActiveTest?.(null); toast("The next run will be saved as a new test."); this.render(); }, { cls: "ghost small", title: "Keep this test as it is, and save the next run as a separate one" })) : null,
        h("p", { class: "sim-note" }, `Estimate from ${r.cubes.toLocaleString()} cubes of ${fmtNum(r.cubeSize)} mm. Good for comparing designs and finding weak spots. Have anything safety-critical checked by an engineer.`),
      );
    }
    return null;
  }

  /** "Advanced details": how the answer was reached, in a short form and in full, and a button to copy it out. */
  private renderAdvanced(simple: Section[], detailed: Section[]): HTMLElement {
    const sections = this.advTab === "simple" ? simple : detailed;
    const box = h("details", { class: "sim-adv", open: this.advOpen },
      h("summary", {}, "Advanced details"),
      h("div", { class: "sim-row" },
        segmented([{ value: "simple", label: "Simple" }, { value: "detailed", label: "Detailed" }], this.advTab, (v) => { this.advTab = v; this.render(); }),
        button("Copy", null, () => {
          const text = `Makin' Stuff stress test workings\n\n${workingsText(sections)}`;
          navigator.clipboard.writeText(text).then(() => toast("Workings copied.", "success"), () => toast("Couldn't copy. Select the text instead.", "error"));
        }, { cls: "ghost small", title: "Copy these workings as text" })),
      h("div", { class: "sim-adv-body" }, sections.map((sec) => h("section", {},
        h("h4", {}, sec.title),
        sec.lines.map((l) => typeof l === "string" ? h("p", {}, l) : h("div", { class: "sim-kv" }, h("span", {}, l[0]), h("span", {}, l[1])))))));
    box.addEventListener("toggle", () => { this.advOpen = box.open; });
    return box;
  }

  /** Colour scale with values, and where the material starts to yield if that's on the scale. */
  private legend(peak: number): HTMLElement {
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => h("span", { class: "sim-tick", style: { left: `${t * 100}%` } }, fmtNum(peak * t)));
    const y = this.strengthNow() / (peak || 1);
    const yieldMark = y <= 1
      ? h("span", { class: "sim-yield", style: { left: `${y * 100}%` }, title: `${this.mat.strengthName} of ${this.mat.label}: ${fmtNum(this.strengthNow())} MPa` }, "strength")
      : null;
    return h("div", { class: "sim-legend" },
      h("div", { class: "sim-ramp-wrap" }, h("div", { class: "sim-ramp" }), yieldMark, h("div", { class: "sim-ticks" }, ticks)),
      h("span", { class: "sim-unit" }, "MPa"));
  }

  private renderDesign(): HTMLElement | null {
    if (this.design) {
      const d = this.design;
      const hide = h("input", { type: "checkbox", checked: true });
      return h("div", { class: "sim-results" },
        d.partial ? h("p", { class: "sim-hint" }, "Stopped early: this is the shape so far.") : h("div", { class: "sim-stats" },
          stat("Mass before", fmtMass(d.massBefore), ""),
          stat("Mass after", fmtMass(d.massAfter), "ok"),
          stat("Saved", d.massBefore ? `${Math.round((1 - d.massAfter / d.massBefore) * 100)}%` : "–", "ok")),
        ...d.warnings.map((w) => h("p", { class: "sim-warn" }, w)),
        h("label", { class: "pattern-check" }, hide, h("span", {}, "Hide the original part")),
        h("div", { class: "sim-row" },
          ...(this.result ? [] : [button("Test it", "play", () => this.run(d.surface), { cls: "ghost small", title: "Run a stress test on the generated shape with the same supports and loads" })]),
          h("span", { class: "spacer" }),
          button("Add to design", "plus", () => {
            const info = this.partId ? this.app.partInfo(this.partId) : null;
            this.app.addGenerated(`${info?.name ?? "Part"} (generated)`, d.surface, this.partId!, hide.checked);
            toast("Added as a mesh part. Export it as STL or 3MF, or use it as a guide to model over.", "success", 5000);
            this.close();
          }, { cls: "primary small" })),
      );
    }
    return null;
  }
}

const SVG = "http://www.w3.org/2000/svg";
function svg(tag: string, attrs: Record<string, string | number>, ...children: (Node | string)[]): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
}

/**
 * The material's typical stress–strain curve with the test's highest stress marked on it. Strain up to twice the
 * yield point takes the left 40% of the width (magnified), so the springy part of the curve can be seen.
 */
function curveChart(a: Assessment): HTMLElement | null {
  const c = curvePoints(a.curve);
  if (!c) return null;
  const cv = a.curve;
  const W = 306, H = 168, L = 34, R = 8, T = 10, B = 26;
  const ey = cv.strength / cv.E;
  const knee = ey * 2, wide = c.maxStrain > knee * 1.05;
  const xMax = Math.max(c.maxStrain, a.strain * 1.08, knee);
  const X = (e: number) => L + (W - L - R) * (!wide ? e / xMax : e <= knee ? 0.4 * (e / knee) : 0.4 + 0.6 * ((e - knee) / (xMax - knee)));
  const yMax = Math.max(c.maxStress, a.stress) * 1.12;
  const Y = (s: number) => T + (H - T - B) * (1 - s / yMax);
  const path = (pts: [number, number][]) => pts.map(([e, s], i) => `${i ? "L" : "M"}${X(e).toFixed(1)} ${Y(s).toFixed(1)}`).join(" ");
  const band = (from: number, to: number, cls: string) => svg("rect", { x: L, y: Y(to), width: W - L - R, height: Math.max(0, Y(from) - Y(to)), class: cls });
  const ult = cv.kind === "metal" && cv.ultimate !== undefined ? cv.ultimate : cv.strength;
  const g = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "sim-curve", role: "img", "aria-label": `Stress–strain curve for the material. The test reaches ${fmtNum(a.stress)} MPa: ${a.stateLabel}.` });
  g.append(
    band(0, cv.strength, "zone ok"),
    ...(ult > cv.strength ? [band(cv.strength, ult, "zone warn")] : []),
    band(ult, yMax, "zone bad"),
    svg("line", { x1: L, y1: T, x2: L, y2: H - B, class: "axis" }), svg("line", { x1: L, y1: H - B, x2: W - R, y2: H - B, class: "axis" }),
    // what the test assumes: a straight (springy) line for ever
    svg("line", { x1: X(0), y1: Y(0), x2: X(Math.min(xMax, yMax / cv.E)), y2: Y(Math.min(xMax, yMax / cv.E) * cv.E), class: "assumed" }),
    svg("path", { d: path(c.solid), class: "curve" }),
    ...(c.dashed.length ? [svg("path", { d: path(c.dashed), class: "curve dashed" })] : []),
  );
  const tickY = (v: number, label: string, cls = "") => g.append(svg("line", { x1: L - 3, y1: Y(v), x2: W - R, y2: Y(v), class: "tick " + cls }), svg("text", { x: L - 5, y: Y(v) + 3, "text-anchor": "end", class: cls }, label));
  tickY(cv.strength, fmtNum(cv.strength));
  if (ult > cv.strength && Y(cv.strength) - Y(ult) > 9) tickY(ult, fmtNum(ult));
  g.append(svg("text", { x: L - 5, y: Y(0) + 3, "text-anchor": "end" }, "0"));
  const pctText = (e: number) => `${fmtNum(e * 100)}%`;
  g.append(svg("text", { x: X(ey), y: H - B + 11, "text-anchor": "middle" }, pctText(ey)));
  if (wide) g.append(svg("text", { x: X(xMax), y: H - B + 11, "text-anchor": "end" }, pctText(xMax)), svg("text", { x: X(knee) , y: H - B + 3, "text-anchor": "middle", class: "break" }, "//"));
  g.append(svg("text", { x: (L + W - R) / 2, y: H - 3, "text-anchor": "middle", class: "label" }, "Stretch (strain)"), svg("text", { x: 9, y: (T + H - B) / 2, "text-anchor": "middle", transform: `rotate(-90 9 ${(T + H - B) / 2})`, class: "label" }, "Stress, MPa"));
  // zone names, where there is room
  const zone = (from: number, to: number, text: string) => { if (Y(from) - Y(to) > 11) g.append(svg("text", { x: W - R - 4, y: (Y(from) + Y(to)) / 2 + 3, "text-anchor": "end", class: "zone-name" }, text)); };
  zone(0, cv.strength, "springs back");
  if (ult > cv.strength) zone(cv.strength, ult, "stays bent");
  zone(ult, yMax, cv.kind === "plastic" ? "yields or breaks" : "breaks");
  // the test's point, on the straight line it assumes
  const px = X(Math.min(a.strain, xMax)), py = Y(a.stress);
  g.append(svg("line", { x1: L, y1: py, x2: px, y2: py, class: "reach" }), svg("circle", { cx: px, cy: py, r: 4.5, class: "point " + (a.state === "elastic" ? "ok" : a.state === "permanent" ? "warn" : "bad") }));
  return h("div", { class: "sim-curve-wrap" },
    h("div", { class: "sim-curve-head" }, h("strong", {}, "Stress–strain curve"), h("span", {}, `test reaches ${fmtNum(a.stress)} MPa`)),
    g as unknown as HTMLElement,
    h("p", { class: "sim-note" }, `Typical curve for the material, not test data. Dashed grey: the springy behaviour the test assumes.${wide ? " The stretch axis is magnified left of the // mark." : ""}`));
}

function stat(label: string, value: string, cls: string, title?: string) {
  return h("div", { class: "sim-stat " + cls, title }, h("span", { class: "sim-stat-value" }, value), h("span", { class: "sim-stat-label" }, label));
}

/** A face named without clicking: the outer face on one side of the part, or the face nearest a point (mm, world). */
export interface FaceSpec { side?: string; near?: [number, number, number] }

const SIDES: Record<string, [number, number, number]> = {
  top: [0, 0, 1], bottom: [0, 0, -1], right: [1, 0, 0], left: [-1, 0, 0], back: [0, 1, 0], front: [0, -1, 0],
  "+z": [0, 0, 1], "-z": [0, 0, -1], "+x": [1, 0, 0], "-x": [-1, 0, 0], "+y": [0, 1, 0], "-y": [0, -1, 0],
};
const DIR_WORDS: Record<string, Dir> = {
  push: "push", pull: "pull", down: "-z", up: "+z", "-z": "-z", "+z": "+z", "+x": "+x", "-x": "-x", "+y": "+y", "-y": "-y",
  right: "+x", left: "-x", back: "+y", front: "-y",
};

const describeSpec = (f: FaceSpec) => (f.side ? `on the ${f.side}` : f.near ? `near [${f.near.join(", ")}]` : "(not given)");

/** Find the face a spec names. Returns a message for the AI if it can't. */
function pickFace(fi: FaceIndex, b: { min: number[]; max: number[] }, f: FaceSpec): { ids: Int32Array; tris: Float32Array; orient: 1 | -1; normal: THREE.Vector3 } | string {
  const t = fi.tris;
  const normalOf = (i: number) => {
    const o = i * 9;
    return new THREE.Vector3(t[o + 3] - t[o], t[o + 4] - t[o + 1], t[o + 5] - t[o + 2]).cross(new THREE.Vector3(t[o + 6] - t[o], t[o + 7] - t[o + 1], t[o + 8] - t[o + 2]));
  };
  let seed = -1, orient: 1 | -1 = 1;
  let normal = new THREE.Vector3(0, 0, 1);
  if (typeof f.side === "string") {
    const d = SIDES[f.side.toLowerCase()];
    if (!d) return `Unknown side "${f.side}". Use one of: top, bottom, left, right, front, back (left/right are −X/+X, front/back are −Y/+Y), or give "near": [x, y, z].`;
    const axis = d.findIndex((v) => v !== 0), sign = d[axis];
    const extreme = sign > 0 ? b.max[axis] : b.min[axis];
    const span = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
    // The largest flat triangle lying on that side of the part's bounding box
    let best = 0;
    for (let i = 0; i < fi.count; i++) {
      const o = i * 9;
      if (Math.abs(t[o + axis] - extreme) > span * 1e-3 || Math.abs(t[o + 3 + axis] - extreme) > span * 1e-3 || Math.abs(t[o + 6 + axis] - extreme) > span * 1e-3) continue;
      const area = normalOf(i).length();
      if (area > best) { best = area; seed = i; }
    }
    if (seed < 0) return `The part has no flat face on its ${f.side} side (it is rounded or pointed there). Name the face with "near": [x, y, z] instead, a point on the face you mean.`;
    normal = new THREE.Vector3(d[0], d[1], d[2]);
    orient = normalOf(seed).dot(normal) >= 0 ? 1 : -1;
  } else if (Array.isArray(f.near) && f.near.length === 3 && f.near.every((v) => typeof v === "number" && Number.isFinite(v))) {
    seed = nearestTriangle(t, f.near);
    if (seed < 0) return "Couldn't find a face near that point.";
    normal = normalOf(seed).normalize();
  } else return 'Name each face with "side" (top, bottom, left, right, front or back) or "near": [x, y, z].';
  const { ids, tris } = fi.patch(seed, 25);
  return { ids, tris, orient, normal };
}

const DIR_SHORT: Record<Dir, string> = { push: "push", pull: "pull", "-z": "down", "+z": "up", "+x": "+X", "-x": "−X", "+y": "+Y", "-y": "−Y" };

function sameIds(a: Int32Array, b: Int32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Is `v` in the sorted list? */
function binaryHas(list: Int32Array, v: number): boolean {
  let lo = 0, hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] === v) return true;
    if (list[mid] < v) lo = mid + 1; else hi = mid - 1;
  }
  return false;
}
