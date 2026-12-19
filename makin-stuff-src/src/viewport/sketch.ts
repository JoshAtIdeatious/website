import * as THREE from "three";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import type { Pt2, SketchEntity } from "../model.ts";
import { arcMidpoint, arcPoints, circleFrom3, findLoops, same } from "../sketch/geom.ts";
import { sketchShapes } from "./preview.ts";
import type { Viewport } from "./viewport.ts";
import { evalNumber } from "../ui/dom.ts";

export type SketchToolName = "line" | "rect" | "circle" | "arc" | "polygon" | "slot" | "select";

export interface SketchResult {
  entities: SketchEntity[];
  plane: THREE.Matrix4; // sketch plane in world space (local XY = sketch plane)
  targetId: string | null; // part the sketch sits on (features are added to it)
  editId: string | null; // existing sketch feature being edited
  hole: boolean;
}

interface Callbacks {
  done: (r: SketchResult) => void;
  cancel: () => void;
  changed: () => void; // tool / state changed: refresh toolbar and hint
}

type SnapKind = "end" | "mid" | "center" | "edge" | "grid" | null;

const TOOL_HELP: Record<SketchToolName, string[]> = {
  line: ["Click to start a line", "Click the next point · type a length, Tab for angle · click the first point to close · Esc to stop"],
  rect: ["Click the first corner", "Click the opposite corner · type width, Tab for height"],
  circle: ["Click the centre", "Click to set the size · or type a diameter"],
  arc: ["Click the start of the arc", "Click the end of the arc", "Move to bend the arc, then click"],
  polygon: ["Click the centre", "Click to set size and rotation · or type a diameter"],
  slot: ["Click the first end centre", "Click the second end centre · type a length", "Move to set the width, then click · or type it"],
  select: ["Click a line to select it · drag a point to move it · Delete removes · X toggles construction", ""],
};

/**
 * Sketch mode, modelled on how Fusion 360 / Onshape / SolidWorks sketchers behave:
 * pick a plane, draw with lines, rectangles, circles, arcs, polygons and slots, snap to points and
 * alignment guides, type exact sizes while drawing, and see closed profiles shade in before extruding.
 */
export class SketchTool {
  phase: "off" | "pick" | "draw" = "off";
  tool: SketchToolName = "line";
  sides = 6;
  hole = false;
  entities: SketchEntity[] = [];
  selected = new Set<number>();

  private undoStack: SketchEntity[][] = [];
  private redoStack: SketchEntity[][] = [];
  private clicks: Pt2[] = [];
  private chainStart: Pt2 | null = null;
  private cursor: Pt2 | null = null;
  private snapKind: SnapKind = null;
  private guides: [Pt2, Pt2][] = [];
  private locks: Record<string, number | null> = {};
  private hover: number | null = null;
  private drag: { from: Pt2; pointerId: number; before: SketchEntity[] } | null = null;
  private lastEv: PointerEvent | null = null;

  private plane = new THREE.Matrix4();
  private planeInv = new THREE.Matrix4();
  private targetId: string | null = null;
  private editId: string | null = null;
  private pickHit: { matrix: THREE.Matrix4; targetId: string | null } | null = null;

  private root = new THREE.Group();
  private gridMinor: THREE.LineSegments;
  private gridMajor: THREE.LineSegments;
  private axes: THREE.LineSegments;
  private fill: THREE.Mesh;
  private lines: LineSegments2;
  private construction: LineSegments2;
  private highlight: LineSegments2;
  private preview: LineSegments2;
  private guideLines: LineSegments2;
  private dots: THREE.Points;
  private pickPlane: THREE.Mesh;
  private hud: HTMLDivElement;
  private marker: HTMLDivElement;
  private ray = new THREE.Raycaster();

  constructor(private vp: Viewport, private cb: Callbacks) {
    const lm = (color: string, width: number, extra: Partial<THREE.MaterialParameters & { dashed: boolean; dashSize: number; gapSize: number }> = {}) =>
      new LineMaterial({ color, linewidth: width, depthTest: false, transparent: true, worldUnits: false, ...extra } as any);
    const seg = (m: LineMaterial, order: number) => { const l = new LineSegments2(new LineSegmentsGeometry(), m); l.renderOrder = order; l.frustumCulled = false; return l; };
    this.lines = seg(lm("#1d5bff", 2.4), 42);
    this.construction = seg(lm("#f08c2b", 1.6, { dashed: true, dashSize: 2.2, gapSize: 1.6 }), 41);
    this.highlight = seg(lm("#ff8a1f", 3.6), 43);
    this.preview = seg(lm("#3d7bff", 2, { opacity: 0.85 }), 44);
    this.guideLines = seg(lm("#8a94a6", 1.2, { dashed: true, dashSize: 1.4, gapSize: 1.4, opacity: 0.9 }), 40);
    this.dots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: "#1d5bff", size: 7, sizeAttenuation: false, depthTest: false }));
    this.dots.renderOrder = 45;
    this.dots.frustumCulled = false;
    this.fill = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: "#3d7bff", transparent: true, opacity: 0.16, depthTest: false, side: THREE.DoubleSide }));
    this.fill.renderOrder = 39;
    this.gridMinor = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: "#7d8899", transparent: true, opacity: 0.18, depthTest: false }));
    this.gridMajor = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: "#6b7689", transparent: true, opacity: 0.38, depthTest: false }));
    this.axes = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-400, 0, 0), new THREE.Vector3(400, 0, 0), new THREE.Vector3(0, -400, 0), new THREE.Vector3(0, 400, 0)]),
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthTest: false }),
    );
    this.axes.geometry.setAttribute("color", new THREE.Float32BufferAttribute([0.86, 0.23, 0.2, 0.86, 0.23, 0.2, 0.2, 0.68, 0.3, 0.2, 0.68, 0.3], 3));
    for (const o of [this.gridMinor, this.gridMajor, this.axes]) { o.renderOrder = 38; o.frustumCulled = false; }
    this.root.add(this.gridMinor, this.gridMajor, this.axes, this.fill, this.guideLines, this.construction, this.lines, this.highlight, this.preview, this.dots);
    this.root.matrixAutoUpdate = false;
    this.root.visible = false;
    this.pickPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(40, 40),
      new THREE.MeshBasicMaterial({ color: "#3d7bff", transparent: true, opacity: 0.22, depthTest: false, side: THREE.DoubleSide }),
    );
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(this.pickPlane.geometry), new THREE.LineBasicMaterial({ color: "#2f6bff", depthTest: false }));
    this.pickPlane.add(edge);
    this.pickPlane.matrixAutoUpdate = false;
    this.pickPlane.visible = false;
    this.pickPlane.renderOrder = 46;
    vp.overlay.add(this.root, this.pickPlane);

    const host = vp.renderer.domElement.parentElement!;
    this.hud = document.createElement("div");
    this.hud.className = "sketch-hud";
    this.marker = document.createElement("div");
    this.marker.className = "sketch-snap";
    host.append(this.hud, this.marker);
    this.hideHud();
  }

  get active() {
    return this.phase !== "off";
  }

  get busy() {
    return this.clicks.length > 0 || !!this.drag;
  }

  help(): string {
    if (this.phase === "pick") return "Click a flat face of a part, or anywhere on the ground, to choose where to sketch · Enter sketches on the ground";
    const steps = TOOL_HELP[this.tool];
    return steps[Math.min(this.clicks.length, steps.length - 1)] || steps[0];
  }

  // ---------------------------------------------------------------- lifecycle

  /** New sketch: ask for a plane first. Or edit an existing sketch in place. */
  start(opts: { edit?: { id: string; plane: THREE.Matrix4; entities: SketchEntity[]; hole: boolean }; onPlane?: THREE.Matrix4 } = {}) {
    this.reset();
    if (opts.onPlane) {
      this.enterPlane(opts.onPlane, null); // straight onto a construction plane
    } else if (opts.edit) {
      this.editId = opts.edit.id;
      this.entities = structuredClone(opts.edit.entities);
      this.hole = opts.edit.hole;
      this.enterPlane(opts.edit.plane, null);
    } else {
      this.phase = "pick";
      this.cb.changed();
    }
  }

  private reset() {
    this.entities = [];
    this.undoStack = [];
    this.redoStack = [];
    this.selected.clear();
    this.clicks = [];
    this.chainStart = null;
    this.locks = {};
    this.editId = null;
    this.targetId = null;
    this.hole = false;
    this.tool = "line";
  }

  private enterPlane(m: THREE.Matrix4, targetId: string | null) {
    this.plane.copy(m);
    this.planeInv.copy(m).invert();
    this.targetId = targetId;
    this.phase = "draw";
    this.pickPlane.visible = false;
    this.root.visible = true;
    this.root.matrix.copy(m).multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.04));
    this.root.matrixWorldNeedsUpdate = true;
    this.buildGrid();
    const origin = new THREE.Vector3().setFromMatrixPosition(m);
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(m);
    const up = new THREE.Vector3(0, 1, 0).transformDirection(m);
    // Frame whatever is already drawn, else a comfortable default area.
    const b = this.bounds();
    const centre = b ? new THREE.Vector3((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, 0).applyMatrix4(m) : origin;
    const size = b ? Math.max(b[2] - b[0], b[3] - b[1]) : 60;
    this.vp.lookAtPlane(centre, normal, up, Math.max(40, size * 1.6));
    this.vp.beginSnap([]);
    this.redraw();
    this.cb.changed();
  }

  finish(): boolean {
    if (this.phase !== "draw") return false;
    this.cancelOp();
    if (!findLoops(this.entities).length) {
      this.flash("Nothing to extrude yet: close an outline, or draw a rectangle, circle, polygon or slot.");
      return false;
    }
    const result: SketchResult = { entities: structuredClone(this.entities), plane: this.plane.clone(), targetId: this.targetId, editId: this.editId, hole: this.hole };
    this.stop();
    this.cb.done(result);
    return true;
  }

  cancel() {
    this.stop();
    this.cb.cancel();
  }

  private stop() {
    this.phase = "off";
    this.root.visible = false;
    this.pickPlane.visible = false;
    this.hideHud();
    this.marker.style.display = "none";
    this.vp.endSnap();
    this.vp.invalidate();
    this.cb.changed();
  }

  setTool(t: SketchToolName) {
    this.cancelOp();
    this.tool = t;
    if (t !== "select") this.selected.clear();
    this.redraw();
    this.cb.changed();
  }

  // ---------------------------------------------------------------- history

  private commitEntities(mut: (list: SketchEntity[]) => void) {
    this.undoStack.push(structuredClone(this.entities));
    this.redoStack = [];
    mut(this.entities);
    this.redraw();
    this.cb.changed();
  }

  undo() {
    if (this.busy) { this.cancelOp(); return; }
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(this.entities);
    this.entities = prev;
    this.selected.clear();
    this.redraw();
    this.cb.changed();
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.entities);
    this.entities = next;
    this.redraw();
    this.cb.changed();
  }

  get canUndo() { return this.undoStack.length > 0 || this.busy; }
  get canRedo() { return this.redoStack.length > 0; }

  deleteSelected() {
    if (!this.selected.size) return;
    const del = this.selected;
    this.commitEntities((list) => {
      const keep = list.filter((_, i) => !del.has(i));
      list.length = 0;
      list.push(...keep);
    });
    this.selected = new Set();
    this.redraw();
  }

  toggleConstruction() {
    if (!this.selected.size) { this.flash("Select lines first (Select tool), then press X to make them construction lines."); return; }
    const sel = this.selected;
    this.commitEntities((list) => {
      const to = !list[[...sel][0]].construction;
      sel.forEach((i) => { list[i].construction = to || undefined; });
    });
  }

  private cancelOp() {
    this.clicks = [];
    this.chainStart = null;
    this.locks = {};
    this.hideHud();
    this.redraw();
  }

  // ---------------------------------------------------------------- input

  key(e: KeyboardEvent): boolean {
    if (this.phase === "pick") {
      if (e.key === "Escape") { this.cancel(); return true; }
      if (e.key === "Enter") { this.enterPlane(new THREE.Matrix4(), null); return true; }
      return false;
    }
    if (this.phase !== "draw") return false;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (mod && k === "z") { e.shiftKey ? this.redo() : this.undo(); return true; }
    if (mod) return false;
    if (e.key === "Escape") {
      if (this.busy) this.cancelOp();
      else if (this.tool !== "select") this.setTool("select");
      else this.selected.clear();
      this.redraw();
      return true;
    }
    if (e.key === "Enter") {
      if (this.busy && this.lastEv) this.click(this.lastEv);
      else this.finish();
      return true;
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      if (this.selected.size) this.deleteSelected();
      else if (this.tool === "line" && this.busy) this.undo();
      return true;
    }
    // Start typing a number while drawing: jumps into the size box, like Fusion's heads-up input.
    if (/^[0-9.]$/.test(e.key) && this.busy) {
      const first = this.hud.querySelector<HTMLInputElement>("input");
      if (first) { first.focus(); first.value = e.key; first.dispatchEvent(new Event("input")); return true; }
    }
    const tools: Record<string, SketchToolName> = { l: "line", r: "rect", c: "circle", a: "arc", p: "polygon", s: "slot", v: "select" };
    if (tools[k]) { this.setTool(tools[k]); return true; }
    if (k === "x") { this.toggleConstruction(); return true; }
    return false;
  }

  /** Returns true when the sketch takes the press (dragging a point), so the camera shouldn't orbit. */
  pointerDown(ev: PointerEvent): boolean {
    if (this.phase !== "draw" || this.tool !== "select" || ev.button !== 0) return false;
    const p = this.nearestPoint(ev, 9);
    if (!p) return false;
    this.drag = { from: p, pointerId: ev.pointerId, before: structuredClone(this.entities) };
    this.vp.renderer.domElement.setPointerCapture(ev.pointerId);
    return true;
  }

  pointerMove(ev: PointerEvent) {
    this.lastEv = ev;
    if (this.phase === "pick") { this.hoverPlane(ev); return; }
    if (this.phase !== "draw") return;
    const local = this.toLocal(ev);
    if (!local) return;
    if (this.drag) {
      const to = this.snapCursor(ev, local, this.drag.from);
      this.moveCoincident(this.drag.from, to);
      this.drag.from = to;
      this.redraw();
      return;
    }
    if (this.tool === "select") {
      const h = this.pickEntity(ev);
      if (h !== this.hover) { this.hover = h; this.redraw(); }
      this.vp.renderer.domElement.style.cursor = this.nearestPoint(ev, 9) ? "grab" : h !== null ? "pointer" : "";
      this.marker.style.display = "none";
      return;
    }
    this.cursor = this.snapCursor(ev, local, null);
    this.updatePreview(ev);
  }

  pointerUp(ev: PointerEvent): boolean {
    if (!this.drag) return false;
    const before = this.drag.before;
    this.drag = null;
    this.vp.renderer.domElement.releasePointerCapture(ev.pointerId);
    this.undoStack.push(before);
    this.redoStack = [];
    this.cb.changed();
    return true;
  }

  click(ev: PointerEvent | MouseEvent) {
    if (this.phase === "pick") {
      this.hoverPlane(ev as PointerEvent);
      const hit = this.pickHit;
      this.enterPlane(hit?.matrix ?? new THREE.Matrix4(), hit?.targetId ?? null);
      return;
    }
    if (this.phase !== "draw") return;
    if (this.tool === "select") {
      const h = this.pickEntity(ev);
      if (h === null) this.selected.clear();
      else if (ev.shiftKey || ev.metaKey) this.selected.has(h) ? this.selected.delete(h) : this.selected.add(h);
      else this.selected = new Set([h]);
      this.redraw();
      this.cb.changed();
      return;
    }
    const local = this.toLocal(ev);
    if (!local) return;
    const p = this.resolve(this.snapCursor(ev, local, null));
    this.place(p);
  }

  dblclick() {
    if (this.tool === "line" && this.busy) { this.cancelOp(); this.cb.changed(); }
  }

  // ---------------------------------------------------------------- drawing

  /** Apply typed sizes (locks) to the cursor for the current tool. */
  private resolve(c: Pt2): Pt2 {
    const L = this.locks;
    const last = this.clicks[this.clicks.length - 1];
    if (!last) return c;
    if (this.tool === "line" || (this.tool === "slot" && this.clicks.length === 1)) {
      let len = Math.hypot(c[0] - last[0], c[1] - last[1]);
      let ang = Math.atan2(c[1] - last[1], c[0] - last[0]);
      if (L.length != null) len = L.length;
      if (L.angle != null) ang = (L.angle * Math.PI) / 180;
      return [r4(last[0] + len * Math.cos(ang)), r4(last[1] + len * Math.sin(ang))];
    }
    if (this.tool === "rect") {
      let w = c[0] - last[0], h = c[1] - last[1];
      if (L.width != null) w = Math.sign(w || 1) * L.width;
      if (L.height != null) h = Math.sign(h || 1) * L.height;
      return [r4(last[0] + w), r4(last[1] + h)];
    }
    if (this.tool === "circle" || this.tool === "polygon") {
      if (L.diameter == null) return c;
      const ang = Math.atan2(c[1] - last[1], c[0] - last[0]) || 0;
      return [r4(last[0] + (L.diameter / 2) * Math.cos(ang)), r4(last[1] + (L.diameter / 2) * Math.sin(ang))];
    }
    if (this.tool === "slot" && this.clicks.length === 2 && L.width != null) {
      const [a, b] = this.clicks;
      const d = norm2([b[0] - a[0], b[1] - a[1]]);
      const n: Pt2 = [-d[1], d[0]];
      const side = Math.sign((c[0] - a[0]) * n[0] + (c[1] - a[1]) * n[1]) || 1;
      return [a[0] + n[0] * side * (L.width / 2), a[1] + n[1] * side * (L.width / 2)];
    }
    return c;
  }

  private place(p: Pt2) {
    const c = this.clicks;
    switch (this.tool) {
      case "line": {
        if (!c.length) { this.clicks = [p]; this.chainStart = p; break; }
        const last = c[c.length - 1];
        if (same(p, last)) break;
        const closing = !!this.chainStart && same(p, this.chainStart);
        this.commitEntities((l) => l.push({ t: "line", a: last, b: closing ? this.chainStart! : p }));
        if (closing) { this.clicks = []; this.chainStart = null; }
        else this.clicks = [p];
        break;
      }
      case "rect": {
        if (!c.length) { this.clicks = [p]; break; }
        const a = c[0];
        if (Math.abs(p[0] - a[0]) < 1e-6 || Math.abs(p[1] - a[1]) < 1e-6) break;
        const q1: Pt2 = [p[0], a[1]], q3: Pt2 = [a[0], p[1]];
        this.commitEntities((l) => l.push({ t: "line", a, b: q1 }, { t: "line", a: q1, b: p }, { t: "line", a: p, b: q3 }, { t: "line", a: q3, b: a }));
        this.clicks = [];
        break;
      }
      case "circle": {
        if (!c.length) { this.clicks = [p]; break; }
        const r = Math.hypot(p[0] - c[0][0], p[1] - c[0][1]);
        if (r < 1e-4) break;
        this.commitEntities((l) => l.push({ t: "circle", c: c[0], r: r4(r) }));
        this.clicks = [];
        break;
      }
      case "polygon": {
        if (!c.length) { this.clicks = [p]; break; }
        const pts = polygonPoints(c[0], p, this.sides);
        if (!pts) break;
        this.commitEntities((l) => pts.forEach((q, i) => l.push({ t: "line", a: q, b: pts[(i + 1) % pts.length] })));
        this.clicks = [];
        break;
      }
      case "arc": {
        if (c.length < 2) { if (!c.length || !same(p, c[0])) this.clicks = [...c, p]; break; }
        if (!circleFrom3(c[0], p, c[1])) break;
        this.commitEntities((l) => l.push({ t: "arc", a: c[0], b: c[1], m: p }));
        this.clicks = [];
        break;
      }
      case "slot": {
        if (c.length < 2) { if (!c.length || !same(p, c[0])) this.clicks = [...c, p]; break; }
        const ents = slotEntities(c[0], c[1], p);
        if (!ents) break;
        this.commitEntities((l) => l.push(...ents));
        this.clicks = [];
        break;
      }
    }
    this.locks = {};
    this.updatePreview(this.lastEv);
    this.cb.changed();
  }

  // ---------------------------------------------------------------- snapping & inference

  private toLocal(ev: MouseEvent): Pt2 | null {
    const r = this.vp.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), this.vp.camera);
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(this.plane);
    const origin = new THREE.Vector3().setFromMatrixPosition(this.plane);
    const hit = this.ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin), new THREE.Vector3());
    if (!hit) return null;
    hit.applyMatrix4(this.planeInv);
    return [hit.x, hit.y];
  }

  private screen(p: Pt2): [number, number] {
    const v = new THREE.Vector3(p[0], p[1], 0).applyMatrix4(this.plane).project(this.vp.camera);
    const el = this.vp.renderer.domElement;
    return [((v.x + 1) / 2) * el.clientWidth, ((1 - v.y) / 2) * el.clientHeight];
  }

  private mouse(ev: MouseEvent): [number, number] {
    const r = this.vp.renderer.domElement.getBoundingClientRect();
    return [ev.clientX - r.left, ev.clientY - r.top];
  }

  /** Every point worth snapping to in the sketch: ends, centres, midpoints. */
  private sketchPoints(exclude: Pt2 | null): { p: Pt2; kind: SnapKind }[] {
    const out: { p: Pt2; kind: SnapKind }[] = [];
    const add = (p: Pt2, kind: SnapKind) => { if (!exclude || !same(p, exclude)) out.push({ p, kind }); };
    for (const e of this.entities) {
      if (e.t === "circle") { add(e.c, "center"); continue; }
      add(e.a, "end"); add(e.b, "end");
      add(e.t === "line" ? [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2] : arcMidpoint(e.a, e.m, e.b), "mid");
      if (e.t === "arc") { const c = circleFrom3(e.a, e.m, e.b); if (c) add(c.c, "center"); }
    }
    for (const p of this.clicks) add(p, "end");
    add([0, 0], "end"); // sketch origin
    return out;
  }

  /** Snap order: sketch points → model edges → horizontal/vertical & alignment inference → grid. */
  private snapCursor(ev: MouseEvent, raw: Pt2, dragging: Pt2 | null): Pt2 {
    this.guides = [];
    this.snapKind = null;
    const noSnap = ev.altKey;
    const m = this.mouse(ev);
    if (!noSnap) {
      let best: { p: Pt2; kind: SnapKind; d: number } | null = null;
      for (const c of this.sketchPoints(dragging)) {
        const s = this.screen(c.p);
        const d = Math.hypot(s[0] - m[0], s[1] - m[1]) + (c.kind === "mid" ? 2 : 0);
        if (d < 10 && (!best || d < best.d)) best = { ...c, d };
      }
      if (best) { this.snapKind = best.kind; this.showMarker(best.p, best.kind); return best.p; }
      const hit = this.vp.snapAtPointer(ev.clientX, ev.clientY, false, false);
      if (hit) {
        const l = hit.point.clone().applyMatrix4(this.planeInv);
        this.snapKind = hit.kind === "edge" ? "edge" : hit.kind === "center" ? "center" : hit.kind === "mid" ? "mid" : "end";
        const p: Pt2 = [r4(l.x), r4(l.y)];
        this.showMarker(p, this.snapKind);
        return p;
      }
    }
    this.marker.style.display = "none";
    let [x, y] = raw;
    let lockX = false, lockY = false;
    const last = dragging ? null : this.clicks[this.clicks.length - 1];
    if (!noSnap) {
      // Horizontal / vertical from the previous point.
      if (last && (this.tool === "line" || this.tool === "slot") && this.clicks.length === 1) {
        const ang = Math.abs((Math.atan2(y - last[1], x - last[0]) * 180) / Math.PI);
        if (ang < 4 || ang > 176) { y = last[1]; lockY = true; this.guides.push([[last[0] - 1e4, y], [last[0] + 1e4, y]]); }
        else if (Math.abs(ang - 90) < 4) { x = last[0]; lockX = true; this.guides.push([[x, last[1] - 1e4], [x, last[1] + 1e4]]); }
      }
      // Line up with existing points (dotted guides).
      for (const c of this.sketchPoints(dragging)) {
        const s = this.screen(c.p), here = this.screen([x, y]);
        if (!lockX && Math.abs(s[0] - here[0]) < 6 && Math.abs(s[1] - here[1]) > 12) { x = c.p[0]; lockX = true; this.guides.push([c.p, [x, y]]); }
        if (!lockY && Math.abs(s[1] - here[1]) < 6 && Math.abs(s[0] - here[0]) > 12) { y = c.p[1]; lockY = true; this.guides.push([c.p, [x, y]]); }
      }
    }
    const g = this.vp.snap;
    if (g > 0 && !noSnap) {
      if (!lockX) x = Math.round(x / g) * g;
      if (!lockY) y = Math.round(y / g) * g;
    }
    // Guides end at the final cursor position.
    this.guides = this.guides.map(([a, b]) => (Math.abs(b[0] - a[0]) > 1e3 || Math.abs(b[1] - a[1]) > 1e3 ? [a, b] : [a, [x, y]]));
    return [r4(x), r4(y)];
  }

  private showMarker(p: Pt2, kind: SnapKind) {
    const [sx, sy] = this.screen(p);
    this.marker.style.display = "block";
    this.marker.style.transform = `translate(${sx}px, ${sy}px)`;
    this.marker.dataset.kind = kind ?? "";
  }

  private nearestPoint(ev: MouseEvent, px: number): Pt2 | null {
    const m = this.mouse(ev);
    let best: Pt2 | null = null, bd = px;
    for (const c of this.sketchPoints(null)) {
      if (c.kind === "mid" || (c.p[0] === 0 && c.p[1] === 0 && !this.entities.some((e) => (e.t === "circle" ? same(e.c, c.p) : same(e.a, c.p) || same(e.b, c.p))))) continue;
      const s = this.screen(c.p);
      const d = Math.hypot(s[0] - m[0], s[1] - m[1]);
      if (d < bd) { bd = d; best = c.p; }
    }
    return best;
  }

  private pickEntity(ev: MouseEvent): number | null {
    const m = this.mouse(ev);
    let best: number | null = null, bd = 7;
    this.entities.forEach((e, i) => {
      const pts = entityPolyline(e).map((p) => this.screen(p));
      for (let k = 0; k < pts.length - 1; k++) {
        const d = distToSeg(m, pts[k], pts[k + 1]);
        if (d < bd) { bd = d; best = i; }
      }
    });
    return best;
  }

  /** Move every endpoint/centre sitting at `from` to `to` (keeps connected lines connected). */
  private moveCoincident(from: Pt2, to: Pt2) {
    for (const e of this.entities) {
      if (e.t === "circle") { if (same(e.c, from)) e.c = to; continue; }
      if (same(e.a, from)) e.a = to;
      if (same(e.b, from)) e.b = to;
      if (e.t === "arc" && same(e.m, from)) e.m = to;
    }
  }

  // ---------------------------------------------------------------- plane picking

  private hoverPlane(ev: PointerEvent) {
    const hit = this.vp.hitTest(ev, (id) => this.vp.isSolidPart(id));
    let m: THREE.Matrix4;
    let targetId: string | null = null;
    if (hit) {
      const n = hit.normal.clone().normalize();
      const p = hit.point.clone();
      const g = this.vp.snap > 0 ? this.vp.snap : 0;
      if (g) for (const k of ["x", "y", "z"] as const) if (Math.abs(n[k]) < 1e-3) p[k] = Math.round(p[k] / g) * g;
      const u = Math.abs(n.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1).cross(n).normalize();
      if (Math.abs(n.z) > 0.9 && n.z < 0) u.set(-1, 0, 0);
      const v = n.clone().cross(u).normalize();
      m = new THREE.Matrix4().makeBasis(u, v, n).setPosition(p);
      targetId = hit.id;
    } else {
      const r = this.vp.renderer.domElement.getBoundingClientRect();
      this.ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), this.vp.camera);
      const gp = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3());
      m = new THREE.Matrix4();
      if (gp) this.pickPlane.matrix.makeTranslation(gp.x, gp.y, 0.05);
      this.pickHit = { matrix: m, targetId: null };
      this.pickPlane.visible = !!gp;
      this.vp.invalidate();
      return;
    }
    this.pickHit = { matrix: m, targetId };
    this.pickPlane.matrix.copy(m).multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.05));
    this.pickPlane.visible = true;
    this.vp.invalidate();
  }

  // ---------------------------------------------------------------- display

  private bounds(): [number, number, number, number] | null {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const e of this.entities) for (const p of entityPolyline(e)) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    return x0 < Infinity ? [x0, y0, x1, y1] : null;
  }

  private buildGrid() {
    const g = this.vp.snap >= 1 ? this.vp.snap : 1;
    const ext = 200;
    const minor: number[] = [], major: number[] = [];
    for (let i = -ext; i <= ext; i += g) {
      const list = Math.abs(Math.round(i / g)) % 10 === 0 ? major : minor;
      if (i === 0) continue;
      list.push(i, -ext, 0, i, ext, 0, -ext, i, 0, ext, i, 0);
    }
    this.gridMinor.geometry.dispose();
    this.gridMinor.geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(minor, 3));
    this.gridMajor.geometry.dispose();
    this.gridMajor.geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(major, 3));
  }

  private setSegs(obj: LineSegments2, segs: [Pt2, Pt2][]) {
    const arr: number[] = [];
    for (const [a, b] of segs) arr.push(a[0], a[1], 0, b[0], b[1], 0);
    obj.geometry.dispose();
    const g = new LineSegmentsGeometry();
    if (arr.length) g.setPositions(arr);
    obj.geometry = g;
    obj.visible = arr.length > 0;
    if ((obj.material as LineMaterial).dashed && arr.length) obj.computeLineDistances();
    const el = this.vp.renderer.domElement;
    (obj.material as LineMaterial).resolution.set(el.clientWidth, el.clientHeight);
  }

  redraw() {
    if (this.phase !== "draw") { this.vp.invalidate(); return; }
    const normal: [Pt2, Pt2][] = [], cons: [Pt2, Pt2][] = [], hi: [Pt2, Pt2][] = [];
    const pts: THREE.Vector3[] = [];
    this.entities.forEach((e, i) => {
      const poly = entityPolyline(e);
      const target = e.construction ? cons : normal;
      for (let k = 0; k < poly.length - 1; k++) {
        target.push([poly[k], poly[k + 1]]);
        if (this.selected.has(i) || this.hover === i) hi.push([poly[k], poly[k + 1]]);
      }
      if (e.t === "circle") pts.push(new THREE.Vector3(e.c[0], e.c[1], 0));
      else pts.push(new THREE.Vector3(e.a[0], e.a[1], 0), new THREE.Vector3(e.b[0], e.b[1], 0));
    });
    for (const c of this.clicks) pts.push(new THREE.Vector3(c[0], c[1], 0));
    this.setSegs(this.lines, normal);
    this.setSegs(this.construction, cons);
    this.setSegs(this.highlight, hi);
    (this.highlight.material as LineMaterial).color.set(this.selected.size ? "#ff8a1f" : "#6f9dff");
    this.dots.geometry.dispose();
    this.dots.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    // Closed profiles shade in: exactly what will be extruded.
    this.fill.geometry.dispose();
    const shapes = sketchShapes(this.entities);
    this.fill.geometry = shapes.length ? new THREE.ShapeGeometry(shapes, 32) : new THREE.BufferGeometry();
    this.fill.material = this.fill.material as THREE.MeshBasicMaterial;
    (this.fill.material as THREE.MeshBasicMaterial).color.set(this.hole ? "#5f6b80" : "#3d7bff");
    this.updatePreview(this.lastEv);
  }

  private updatePreview(ev: PointerEvent | null) {
    const segs: [Pt2, Pt2][] = [];
    const c = this.clicks;
    const cur = this.cursor ? this.resolve(this.cursor) : null;
    if (cur && c.length && this.tool !== "select") {
      const a = c[0];
      switch (this.tool) {
        case "line": segs.push([c[c.length - 1], cur]); break;
        case "rect": {
          const q1: Pt2 = [cur[0], a[1]], q3: Pt2 = [a[0], cur[1]];
          segs.push([a, q1], [q1, cur], [cur, q3], [q3, a]);
          break;
        }
        case "circle": pushPoly(segs, entityPolyline({ t: "circle", c: a, r: Math.hypot(cur[0] - a[0], cur[1] - a[1]) })); segs.push([a, cur]); break;
        case "polygon": { const p = polygonPoints(a, cur, this.sides); if (p) pushPoly(segs, [...p, p[0]]); break; }
        case "arc":
          if (c.length === 1) segs.push([a, cur]);
          else if (circleFrom3(c[0], cur, c[1])) pushPoly(segs, arcPoints(c[0], cur, c[1]));
          else segs.push([c[0], c[1]]);
          break;
        case "slot":
          if (c.length === 1) segs.push([a, cur]);
          else { const e = slotEntities(c[0], c[1], cur); if (e) for (const x of e) pushPoly(segs, entityPolyline(x)); }
          break;
      }
    }
    this.setSegs(this.preview, segs);
    this.setSegs(this.guideLines, this.guides);
    this.updateHud(ev, cur);
    this.vp.invalidate();
  }

  // ---------------------------------------------------------------- heads-up size input

  private hudFields(): { key: string; label: string; unit: string; value: number }[] {
    const c = this.clicks;
    const cur = this.cursor ? this.resolve(this.cursor) : null;
    if (!cur || !c.length) return [];
    const a = c[c.length - 1];
    const dist = Math.hypot(cur[0] - a[0], cur[1] - a[1]);
    const ang = (Math.atan2(cur[1] - a[1], cur[0] - a[0]) * 180) / Math.PI;
    switch (this.tool) {
      case "line": return [{ key: "length", label: "Length", unit: "mm", value: dist }, { key: "angle", label: "Angle", unit: "°", value: ang }];
      case "rect": return [{ key: "width", label: "Width", unit: "mm", value: Math.abs(cur[0] - c[0][0]) }, { key: "height", label: "Height", unit: "mm", value: Math.abs(cur[1] - c[0][1]) }];
      case "circle": case "polygon": return [{ key: "diameter", label: "Diameter", unit: "mm", value: dist * 2 }];
      case "slot":
        if (c.length === 1) return [{ key: "length", label: "Length", unit: "mm", value: dist }, { key: "angle", label: "Angle", unit: "°", value: ang }];
        { const w = slotWidth(c[0], c[1], cur); return [{ key: "width", label: "Width", unit: "mm", value: w }]; }
      default: return [];
    }
  }

  private updateHud(ev: PointerEvent | null, cur: Pt2 | null) {
    const fields = this.hudFields();
    if (!fields.length || !cur) { this.hideHud(); return; }
    const sig = this.tool + ":" + this.clicks.length + ":" + fields.map((f) => f.key).join(",");
    if (this.hud.dataset.sig !== sig) {
      this.hud.dataset.sig = sig;
      this.hud.innerHTML = "";
      fields.forEach((f, i) => {
        const wrap = document.createElement("label");
        wrap.className = "hud-field";
        wrap.innerHTML = `<span>${f.label}</span>`;
        const input = document.createElement("input");
        input.type = "text";
        input.inputMode = "decimal";
        input.dataset.key = f.key;
        input.addEventListener("input", () => {
          const v = evalNumber(input.value);
          this.locks[f.key] = v;
          input.classList.toggle("locked", v != null);
          this.updatePreview(this.lastEv);
        });
        input.addEventListener("keydown", (e) => {
          e.stopPropagation();
          if (e.key === "Tab") {
            e.preventDefault();
            const all = [...this.hud.querySelectorAll<HTMLInputElement>("input")];
            all[(i + (e.shiftKey ? all.length - 1 : 1)) % all.length].focus();
          } else if (e.key === "Enter") {
            e.preventDefault();
            input.blur();
            if (this.cursor) this.place(this.resolve(this.cursor));
          } else if (e.key === "Escape") {
            this.locks = {};
            input.blur();
            this.updatePreview(this.lastEv);
          }
        });
        input.addEventListener("focus", () => input.select());
        const unit = document.createElement("em");
        unit.textContent = f.unit;
        wrap.append(input, unit);
        this.hud.appendChild(wrap);
      });
    }
    fields.forEach((f) => {
      const input = this.hud.querySelector<HTMLInputElement>(`input[data-key="${f.key}"]`);
      if (input && document.activeElement !== input && this.locks[f.key] == null) input.value = fmt(f.value);
    });
    const anchor = this.screen(cur);
    const x = ev ? this.mouse(ev)[0] : anchor[0], y = ev ? this.mouse(ev)[1] : anchor[1];
    if (!this.hud.contains(document.activeElement)) this.hud.style.transform = `translate(${x + 18}px, ${y + 18}px)`;
    this.hud.style.display = "flex";
  }

  private hideHud() {
    this.hud.style.display = "none";
    this.hud.dataset.sig = "";
  }

  private flash(text: string) {
    this.hud.dataset.sig = "";
    this.hud.innerHTML = `<div class="hud-msg">${text}</div>`;
    const el = this.vp.renderer.domElement;
    this.hud.style.transform = `translate(${el.clientWidth / 2 - 180}px, ${el.clientHeight / 2 - 30}px)`;
    this.hud.style.display = "flex";
    setTimeout(() => { if (this.hud.querySelector(".hud-msg")) this.hideHud(); }, 2600);
  }

  /** Keep screen-space line widths right after a resize. */
  frame() {
    if (this.phase !== "draw") return;
    const el = this.vp.renderer.domElement;
    for (const l of [this.lines, this.construction, this.highlight, this.preview, this.guideLines]) (l.material as LineMaterial).resolution.set(el.clientWidth, el.clientHeight);
  }
}

// ---------------------------------------------------------------- helpers

function r4(v: number) {
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
}

function fmt(v: number) {
  const r = Math.round(v * 100) / 100;
  return (Object.is(r, -0) ? 0 : r).toString();
}

function norm2(v: Pt2): Pt2 {
  const l = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / l, v[1] / l];
}

function pushPoly(out: [Pt2, Pt2][], pts: Pt2[]) {
  for (let i = 0; i < pts.length - 1; i++) out.push([pts[i], pts[i + 1]]);
}

export function entityPolyline(e: SketchEntity): Pt2[] {
  if (e.t === "line") return [e.a, e.b];
  if (e.t === "arc") return arcPoints(e.a, e.m, e.b, 48);
  const n = 96;
  return Array.from({ length: n + 1 }, (_, i) => [e.c[0] + e.r * Math.cos((i / n) * 2 * Math.PI), e.c[1] + e.r * Math.sin((i / n) * 2 * Math.PI)] as Pt2);
}

function polygonPoints(c: Pt2, v: Pt2, sides: number): Pt2[] | null {
  const r = Math.hypot(v[0] - c[0], v[1] - c[1]);
  if (r < 1e-4) return null;
  const a0 = Math.atan2(v[1] - c[1], v[0] - c[0]);
  return Array.from({ length: sides }, (_, i) => [r4(c[0] + r * Math.cos(a0 + (i * 2 * Math.PI) / sides)), r4(c[1] + r * Math.sin(a0 + (i * 2 * Math.PI) / sides))] as Pt2);
}

function slotWidth(a: Pt2, b: Pt2, p: Pt2) {
  const d = norm2([b[0] - a[0], b[1] - a[1]]);
  return Math.abs((p[0] - a[0]) * -d[1] + (p[1] - a[1]) * d[0]) * 2;
}

function slotEntities(a: Pt2, b: Pt2, p: Pt2): SketchEntity[] | null {
  if (same(a, b)) return null;
  const r = slotWidth(a, b, p) / 2;
  if (r < 1e-3) return null;
  const d = norm2([b[0] - a[0], b[1] - a[1]]);
  const n: Pt2 = [-d[1] * r, d[0] * r];
  const P = (q: Pt2, s: number, t: Pt2 = [0, 0]): Pt2 => [r4(q[0] + n[0] * s + t[0]), r4(q[1] + n[1] * s + t[1])];
  const a1 = P(a, 1), b1 = P(b, 1), b2 = P(b, -1), a2 = P(a, -1);
  return [
    { t: "line", a: a1, b: b1 },
    { t: "arc", a: b1, b: b2, m: [r4(b[0] + d[0] * r), r4(b[1] + d[1] * r)] },
    { t: "line", a: b2, b: a2 },
    { t: "arc", a: a2, b: a1, m: [r4(a[0] - d[0] * r), r4(a[1] - d[1] * r)] },
  ];
}

function distToSeg(p: [number, number], a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
