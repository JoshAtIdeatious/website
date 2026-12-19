// "Simulate" panel: stress test (FEA) and generative design (topology optimisation) for one part.
// The user clicks the faces the part is held by and the faces that carry load, then runs it.

import * as THREE from "three";
import { h, put, button, numField, segmented, toast } from "../ui/dom.ts";
import type { Viewport, ActiveTool } from "../viewport/viewport.ts";
import type { MaterialId } from "../model.ts";
import { ENG_MATERIALS, engById, engFor } from "./materials.ts";
import type { EngMaterial } from "./materials.ts";
import { facePatch, meshBounds, nearestTriangle } from "./voxel.ts";
import type { SimRequest, SimResponse } from "./protocol.ts";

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
  centre: THREE.Vector3;
  normal: THREE.Vector3; // outward
  mesh: THREE.Mesh;
  arrow?: THREE.ArrowHelper;
}
interface LoadFace extends Face { newtons: number; dir: Dir }

type Detail = "draft" | "normal" | "fine";
const TARGET: Record<SimMode, Record<Detail, number>> = {
  test: { draft: 6000, normal: 20000, fine: 60000 },
  design: { draft: 4000, normal: 9000, fine: 20000 },
};

const supportMat = new THREE.MeshBasicMaterial({ color: "#3d9bff", transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
const loadMat = new THREE.MeshBasicMaterial({ color: "#ff7a2f", transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });

/** Blue → cyan → green → yellow → red. */
function heat(t: number, out: THREE.Color): THREE.Color {
  t = Math.min(1, Math.max(0, t));
  const stops = [[0.18, 0.33, 0.85], [0.1, 0.75, 0.9], [0.25, 0.8, 0.35], [0.98, 0.84, 0.15], [0.9, 0.2, 0.15]];
  const x = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  return out.setRGB(stops[i][0] + (stops[i + 1][0] - stops[i][0]) * f, stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f, stops[i][2] + (stops[i + 1][2] - stops[i][2]) * f);
}

export class SimPanel {
  el: HTMLElement;
  mode: SimMode;
  private partId: string | null = null;
  private partTris: Float32Array | null = null;
  private partKey = "";
  private size = 50; // the part's diagonal, mm (fixed while results hide the part)
  private mat: EngMaterial = ENG_MATERIALS[0];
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

  constructor(private app: SimHost, mode: SimMode) {
    this.mode = mode;
    this.el = h("div", { class: "sim-panel", role: "dialog", "aria-label": "Simulate" });
    app.host.appendChild(this.el);
    app.vp.scene.add(this.overlay);
    this.tool = { click: (ev) => this.onClick(ev) };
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
    this.app.vp.scene.remove(this.overlay);
    if (this.app.vp.tool === this.tool) this.app.vp.tool = this.prevTool;
    this.app.vp.invalidate();
    this.el.remove();
  }

  private setPart(id: string | null, material?: MaterialId) {
    this.clearResults();
    this.clearFaces();
    this.partId = id;
    this.partTris = id ? this.app.vp.worldTriangles(id) : null;
    this.partKey = id ? this.app.partKey(id) : "";
    this.measure();
    if (material) this.mat = engFor(material);
    this.picking = id ? "support" : null;
  }

  private clearFaces() {
    for (const f of [...this.supports, ...this.loads]) this.disposeFace(f);
    this.supports = [];
    this.loads = [];
  }

  private disposeFace(f: Face) {
    this.overlay.remove(f.mesh);
    f.mesh.geometry.dispose();
    if (f.arrow) { this.overlay.remove(f.arrow); f.arrow.dispose(); }
    this.app.vp.invalidate();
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
    this.partTris = this.app.vp.worldTriangles(this.partId) ?? this.partTris;
    if (!this.partTris) { toast("The part is still being built. Try again in a moment."); return true; }
    this.measure();
    const seed = nearestTriangle(this.partTris, [hit.point.x, hit.point.y, hit.point.z]);
    const tris = facePatch(this.partTris, seed, 25);
    // Clicking a face that's already picked removes it
    const list: Face[] = this.picking === "support" ? this.supports : this.loads;
    const existing = list.findIndex((f) => f.tris.length === tris.length && f.tris[0] === tris[0] && f.tris[1] === tris[1] && f.tris[2] === tris[2]);
    if (existing >= 0) {
      this.disposeFace(list[existing]);
      list.splice(existing, 1);
      this.render();
      return true;
    }
    const centre = new THREE.Vector3();
    let area = 0;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let t = 0; t < tris.length; t += 9) {
      a.fromArray(tris, t); b.fromArray(tris, t + 3); c.fromArray(tris, t + 6);
      const ar = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
      centre.addScaledVector(a.add(b).add(c).divideScalar(3), ar);
      area += ar;
    }
    centre.divideScalar(area || 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(tris.slice(), 3));
    const mesh = new THREE.Mesh(g, this.picking === "support" ? supportMat : loadMat);
    mesh.renderOrder = 6;
    this.overlay.add(mesh);
    const face: Face = { tris, centre, normal: hit.normal.clone(), mesh };
    if (this.picking === "support") this.supports.push(face);
    else {
      const lf: LoadFace = { ...face, newtons: this.loads.at(-1)?.newtons ?? 100, dir: this.loads.at(-1)?.dir ?? "push" };
      this.loads.push(lf);
      this.updateArrow(lf);
    }
    this.app.vp.invalidate();
    // After the first held face, move straight on to picking where it's loaded
    if (this.picking === "support" && this.supports.length === 1 && !this.loads.length) this.picking = "load";
    this.render();
    return true;
  }

  private forceVector(l: LoadFace): THREE.Vector3 {
    const v = new THREE.Vector3();
    switch (l.dir) {
      case "push": v.copy(l.normal).negate(); break;
      case "pull": v.copy(l.normal); break;
      case "+x": v.set(1, 0, 0); break; case "-x": v.set(-1, 0, 0); break;
      case "+y": v.set(0, 1, 0); break; case "-y": v.set(0, -1, 0); break;
      case "+z": v.set(0, 0, 1); break; case "-z": v.set(0, 0, -1); break;
    }
    return v.normalize().multiplyScalar(l.newtons);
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
    if (l.arrow) { this.overlay.remove(l.arrow); l.arrow.dispose(); }
    const dir = this.forceVector(l).normalize();
    const len = this.partSize() * 0.22;
    // Arrows that push end at the face; arrows that pull start from it
    const towards = dir.dot(l.normal) < 0;
    const origin = towards ? l.centre.clone().addScaledVector(dir, -len) : l.centre.clone();
    l.arrow = new THREE.ArrowHelper(dir, origin, len, 0xff7a2f, len * 0.28, len * 0.16);
    l.arrow.renderOrder = 7;
    (l.arrow.line.material as THREE.Material).depthTest = false;
    (l.arrow.cone.material as THREE.Material).depthTest = false;
    this.overlay.add(l.arrow);
    this.app.vp.invalidate();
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
      ? { type: "static", tris, target: TARGET.test[this.detail], material: this.mat, supports: this.supports.map((s) => ({ tris: s.tris })), loads: this.loads.map((l) => ({ tris: l.tris, force: this.forceVector(l).toArray() as [number, number, number] })) }
      : { type: "optimise", tris, target: TARGET.design[this.detail], material: this.mat, supports: this.supports.map((s) => ({ tris: s.tris })), loads: this.loads.map((l) => ({ tris: l.tris, force: this.forceVector(l).toArray() as [number, number, number] })), keep: this.keep, iterations: this.detail === "fine" ? 60 : 40 };
    const keepDesign = on ? this.design : null;
    this.clearResults();
    this.design = keepDesign;
    this.running = true;
    this.picking = null;
    this.progress = { stage: "Starting…", frac: 0 };
    const w = this.newWorker();
    w.onmessage = (ev: MessageEvent<SimResponse>) => this.onMessage(ev.data, !!on);
    w.onerror = (e) => {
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
      return;
    }
    if (m.type === "static") {
      this.result = m;
      this.showStress(testingDesign);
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
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(r.positions.length), 3));
    const colors = new Float32Array(r.positions.length);
    const c = new THREE.Color();
    const top = r.peakStress || 1;
    for (let v = 0; v < r.stress.length; v++) {
      heat(r.stress[v] / top, c);
      colors[v * 3] = c.r; colors[v * 3 + 1] = c.g; colors[v * 3 + 2] = c.b;
    }
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    this.setResultMesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
    this.applyDeform();
  }

  private applyDeform() {
    const r = this.result;
    if (!r || !this.resultMesh) return;
    const s = this.autoScale() * this.deform;
    const pos = this.resultMesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < arr.length; i++) arr[i] = r.positions[i] + r.disp[i] * s;
    pos.needsUpdate = true;
    this.resultMesh.geometry.computeVertexNormals();
    this.resultMesh.geometry.computeBoundingSphere();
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
          this.disposeFace(list[i]); list.splice(i, 1); this.clearResults(); this.render();
        } }, "×"));

    const matSelect = h("select", { class: "sim-select", disabled: this.running, "aria-label": "Material" },
      ENG_MATERIALS.map((m) => h("option", { value: m.id, selected: m.id === this.mat.id }, m.label)));
    matSelect.addEventListener("change", () => { this.mat = engById(matSelect.value); this.clearResults(); this.render(); });

    const loadRows = this.loads.map((l, i) => {
      const dir = h("select", { class: "sim-select small", disabled: this.running, "aria-label": `Direction of load ${i + 1}` },
        DIRS.map((d) => h("option", { value: d.value, selected: d.value === l.dir }, d.label)));
      dir.addEventListener("change", () => { l.dir = dir.value as Dir; this.clearResults(); this.updateArrow(l); this.render(); });
      return h("div", { class: "sim-load-row" },
        faceChip(l, i, "load"),
        numField("Force", l.newtons, (v) => { l.newtons = v; }, (v) => { l.newtons = v; this.clearResults(); this.render(); }, { unit: "N", min: 0, step: 10, title: "Total force on this face. 1 kg of weight is about 9.8 N." }),
        dir);
    });

    const body: (Node | null | false)[] = [
      step(1, "Part", part
        ? h("div", { class: "sim-row" }, h("span", { class: "sim-part" }, part.name), button("Change", null, () => { this.setPart(null); this.render(); }, { cls: "ghost tiny", disabled: this.running }))
        : h("p", { class: "sim-hint" }, "Click the part in the view.")),
      step(2, "Material", h("div", { class: "sim-row" }, matSelect),
        h("p", { class: "sim-hint" }, `Stiffness ${fmtNum(this.mat.E / 1000)} GPa · strength ${fmtNum(this.mat.yield)} MPa`)),
      step(3, "Held here", h("div", { class: "sim-faces" }, this.supports.map((f, i) => faceChip(f, i, "support")), pickBtn("support", this.supports.length ? "Add face" : "Pick faces"))),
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
        segmented([{ value: "test", label: "Stress test" }, { value: "design", label: "Generative design" }], this.mode, (m) => this.setMode(m), "sim-modes"),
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
      const sf = r.peakStress > 0 ? this.mat.yield / r.peakStress : Infinity;
      const sfClass = sf >= 2 ? "ok" : sf >= 1 ? "warn" : "bad";
      const sfText = !Number.isFinite(sf) ? "–" : sf >= 100 ? ">100" : sf.toFixed(1);
      const slider = h("input", { type: "range", min: "0", max: "1", step: "0.01", value: String(this.deform), "aria-label": "Exaggerate the movement" });
      slider.addEventListener("input", () => { this.deform = Number(slider.value); this.applyDeform(); });
      const verdict = sf >= 2 ? "Comfortably strong enough." : sf >= 1 ? "Holds, but with little margin." : "Likely to bend permanently or break.";
      return h("div", { class: "sim-results" },
        h("div", { class: "sim-stats" },
          stat("Safety factor", sfText, sfClass, "Strength ÷ peak stress. 2 or more is a sensible margin."),
          stat("Peak stress", `${fmtNum(r.peakStress)} MPa`, "", `Strength of ${this.mat.label}: ${fmtNum(this.mat.yield)} MPa`),
          stat("Moves at most", `${fmtNum(r.maxDisp)} mm`, ""),
          stat("Mass", fmtMass(r.mass), "")),
        h("p", { class: "sim-verdict " + sfClass }, verdict),
        h("div", { class: "sim-legend" }, h("span", {}, "0"), h("div", { class: "sim-ramp" }), h("span", {}, `${fmtNum(r.peakStress)} MPa`)),
        h("label", { class: "sim-row sim-deform" }, h("span", { class: "sim-label" }, "Exaggerate"), slider),
        ...r.warnings.map((w) => h("p", { class: "sim-warn" }, w)),
        h("p", { class: "sim-note" }, `Estimate from ${r.cubes.toLocaleString()} cubes of ${fmtNum(r.cubeSize)} mm. Good for comparing designs and finding weak spots; check critical parts with a full FEA package.`),
      );
    }
    return null;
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

function stat(label: string, value: string, cls: string, title?: string) {
  return h("div", { class: "sim-stat " + cls, title }, h("span", { class: "sim-stat-value" }, value), h("span", { class: "sim-stat-label" }, label));
}

function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return "–";
  const a = Math.abs(v);
  if (a >= 100) return Math.round(v).toLocaleString();
  if (a >= 10) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2);
  if (a >= 0.01) return v.toFixed(3);
  return v.toExponential(1);
}

function fmtMass(kg: number): string {
  if (!(kg > 0)) return "–";
  return kg >= 1 ? `${fmtNum(kg)} kg` : `${fmtNum(kg * 1000)} g`;
}

