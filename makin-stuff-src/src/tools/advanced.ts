// Advanced modelling tools (the thin toolbar under the top bar): Plane, 3D Curve, Sweep, Loft, Boolean and Trim.
// Every tool works the same way: a small guided panel with numbered steps, each lit up as you complete it,
// live previews in the view, then Apply (Enter) or Cancel (Esc). What you pick comes from clicking in the view or
// the parts list, just like normal selection.
import * as THREE from "three";
import type { SceneNode, Vec3 } from "../model.ts";
import { findNode, makeNode, newId, topLevelOf, uniqueName, cloneNode, KINDS } from "../model.ts";
import type { Store } from "../store.ts";
import type { Viewport } from "../viewport/viewport.ts";
import { decompose, localMatrix, toLocal, worldMatrix } from "../viewport/xform.ts";
import { sketchShapes } from "../viewport/preview.ts";
import { h, icon, numField, segmented, toast } from "../ui/dom.ts";
import { toolIcon } from "../ui/toolIcons.ts";

export interface AdvHost {
  store: Store;
  vp: Viewport;
  /** The viewport's host element (panels float over it). */
  host: HTMLElement;
  expand(id: string): void;
}

type ToolId = "plane" | "curve" | "sweep" | "loft" | "boolean" | "trim";

interface Step { label: string; done: () => boolean; value?: () => string; active?: boolean }

interface ToolImpl {
  title: string;
  help: string;
  steps: () => Step[];
  options?: () => HTMLElement | null;
  /** Raw clicks in the view (for placing points / planes). Return true when used. */
  click?: (ev: MouseEvent) => boolean;
  move?: (ev: PointerEvent) => void;
  dblclick?: () => boolean;
  /** Something was selected (a click in the view or the parts list) while this tool is open. */
  picked?: (ids: string[]) => void;
  ready: () => boolean;
  apply: () => void;
  cleanup?: () => void;
  applyLabel?: string;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const Z = new THREE.Vector3(0, 0, 1);

/** A right-handed frame whose Z is `n`, with X kept horizontal where possible. */
function frameFor(origin: THREE.Vector3, n: THREE.Vector3): THREE.Matrix4 {
  const z = n.clone().normalize();
  const x = Math.abs(z.z) < 0.99 ? new THREE.Vector3().crossVectors(Z, z).normalize() : new THREE.Vector3(1, 0, 0);
  const y = new THREE.Vector3().crossVectors(z, x);
  return new THREE.Matrix4().makeBasis(x, y, z).setPosition(origin);
}

/** Snap an almost axis-aligned normal exactly onto the axis (faces of boxes etc. come out clean). */
function tidyNormal(n: THREE.Vector3): THREE.Vector3 {
  const a = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)];
  const i = a.indexOf(Math.max(...a));
  if (a[i] > 0.999) { const v = new THREE.Vector3(); v.setComponent(i, Math.sign(n.getComponent(i))); return v; }
  return n.clone().normalize();
}

const ghostMat = (color: string, opacity: number) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide });

export class AdvancedTools {
  readonly bar: HTMLElement;
  private panel: HTMLElement | null = null;
  private activeId: ToolId | null = null;
  private tool: ToolImpl | null = null;
  private preview = new THREE.Group();
  private buttons = new Map<ToolId, HTMLButtonElement>();

  constructor(private host: AdvHost) {
    const items: [ToolId, string, string][] = [
      ["plane", "Plane", "Make a construction plane on a face or an axis, to sketch on or trim with"],
      ["curve", "3D Curve", "Draw a smooth 3D curve by clicking points on parts or the ground"],
      ["sweep", "Sweep", "Carry a profile (circle, rectangle or sketch) along a 3D curve"],
      ["loft", "Loft", "Blend a smooth solid through two or more sketches"],
      ["boolean", "Boolean", "Join, cut or intersect parts"],
      ["trim", "Trim", "Cut a part with a plane and keep one side"],
    ];
    this.bar = h("div", { class: "adv-bar", role: "toolbar", "aria-label": "Modelling tools" },
      items.map(([id, label, title]) => {
        const b = h("button", { class: "adv-btn", title, onclick: () => this.open(id) },
          h("span", { class: "adv-icon", html: toolIcon(id) }), h("span", {}, label)) as HTMLButtonElement;
        this.buttons.set(id, b);
        return b;
      }));
    host.vp.overlay.add(this.preview);
    host.store.on((reason) => {
      if (reason === "selection" && this.tool?.picked && host.store.selection.length) this.tool.picked([...host.store.selection]);
    });
    window.addEventListener("keydown", (e) => {
      if (!this.tool) return;
      const typing = (e.target as HTMLElement)?.closest?.("input, textarea");
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.close(); }
      else if (e.key === "Enter" && !typing) { e.preventDefault(); e.stopPropagation(); this.tryApply(); }
    }, true);
  }

  get active(): boolean { return !!this.tool; }

  open(id: ToolId) {
    if (this.host.vp.sketch.active) { toast("Finish or cancel the sketch first."); return; }
    if (this.activeId === id) { this.close(); return; }
    this.close();
    const t = this.make(id);
    this.activeId = id;
    this.tool = t;
    this.buttons.get(id)?.classList.add("active");
    this.host.vp.tool = {
      click: (ev) => t.click?.(ev) ?? false,
      move: (ev) => t.move?.(ev),
      dblclick: () => t.dblclick?.() ?? false,
    };
    // Whatever was selected when the tool opened counts as the first pick.
    const sel = [...this.host.store.selection];
    if (sel.length && t.picked) t.picked(sel);
    this.render();
  }

  close() {
    this.tool?.cleanup?.();
    this.clearPreview();
    this.panel?.remove();
    this.panel = null;
    if (this.activeId) this.buttons.get(this.activeId)?.classList.remove("active");
    this.activeId = null;
    if (this.host.vp.tool === this.tool) this.host.vp.tool = null;
    this.tool = null;
    this.host.vp.invalidate();
  }

  private tryApply() {
    const t = this.tool;
    if (!t) return;
    if (!t.ready()) { toast("Finish the highlighted step first."); return; }
    t.apply();
    this.close();
  }

  /** Redraw the panel (steps light up as they're completed). */
  private render() {
    const t = this.tool;
    if (!t) return;
    const steps = t.steps();
    const firstOpen = steps.findIndex((s) => !s.done());
    const panel = h("div", { class: "adv-panel", role: "dialog", "aria-label": t.title },
      h("div", { class: "adv-head" },
        h("span", { class: "adv-icon", html: toolIcon(this.activeId!) }),
        h("strong", {}, t.title),
        h("span", { class: "spacer" }),
        h("button", { class: "adv-x", title: "Cancel (Esc)", onclick: () => this.close() }, icon("x"))),
      h("p", { class: "adv-help" }, t.help),
      h("ol", { class: "adv-steps" }, steps.map((s, i) => h("li", { class: "adv-step" + (s.done() ? " done" : i === firstOpen ? " current" : "") },
        h("span", { class: "adv-num" }, s.done() ? "✓" : String(i + 1)),
        h("span", { class: "adv-step-label" }, s.label),
        s.value ? h("span", { class: "adv-chip" }, s.value()) : null))),
      t.options?.() ?? null,
      h("div", { class: "adv-foot" },
        h("span", { class: "muted small" }, "Enter to apply · Esc to cancel"),
        h("span", { class: "spacer" }),
        h("button", { class: "btn ghost small", onclick: () => this.close() }, "Cancel"),
        h("button", { class: "btn primary small", disabled: !t.ready(), onclick: () => this.tryApply() }, t.applyLabel ?? "Apply")));
    if (this.panel) this.panel.replaceWith(panel);
    else this.host.host.append(panel);
    this.panel = panel;
  }

  private clearPreview() {
    for (const c of [...this.preview.children]) {
      this.preview.remove(c);
      c.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); });
    }
    this.host.vp.invalidate();
  }

  private addPreview(o: THREE.Object3D) {
    o.renderOrder = 25;
    o.traverse((c) => { c.renderOrder = 25; });
    this.preview.add(o);
    this.host.vp.invalidate();
  }

  // ======================================================================= the tools

  private make(id: ToolId): ToolImpl {
    switch (id) {
      case "plane": return this.planeTool();
      case "curve": return this.curveTool();
      case "sweep": return this.sweepTool();
      case "loft": return this.loftTool();
      case "boolean": return this.booleanTool();
      case "trim": return this.trimTool();
    }
  }

  // ---------------------------------------------------------------- Plane
  private planeTool(): ToolImpl {
    const st = { base: null as THREE.Matrix4 | null, baseName: "", offset: 0, size: 60 };
    const place = () => {
      this.clearPreview();
      if (!st.base) return;
      const m = st.base.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, st.offset));
      const g = new THREE.Group();
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(st.size, st.size), ghostMat("#5b8cff", 0.22));
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(st.size, st.size)), new THREE.LineBasicMaterial({ color: "#5b8cff" }));
      const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), st.size * 0.25, 0x5b8cff, st.size * 0.06, st.size * 0.04);
      g.add(mesh, edge, arrow);
      g.matrixAutoUpdate = false;
      g.matrix.copy(m);
      this.addPreview(g);
    };
    const setBase = (m: THREE.Matrix4, name: string) => { st.base = m; st.baseName = name; place(); this.render(); };
    const axisBase = (which: "XY" | "XZ" | "YZ") => {
      const n = which === "XY" ? new THREE.Vector3(0, 0, 1) : which === "XZ" ? new THREE.Vector3(0, -1, 0) : new THREE.Vector3(1, 0, 0);
      setBase(frameFor(new THREE.Vector3(), n), `${which} plane`);
    };
    return {
      title: "Plane",
      help: "A construction plane to sketch on or trim with. Click a face of a part (or pick an axis plane), then set how far out it sits.",
      steps: () => [{ label: "Click a face, or pick XY / XZ / YZ", done: () => !!st.base, value: () => st.baseName || "…" }],
      options: () => h("div", { class: "adv-opts" },
        h("div", { class: "adv-row" }, h("span", { class: "muted small" }, "Base"),
          ...(["XY", "XZ", "YZ"] as const).map((a) => h("button", { class: "chip", onclick: () => axisBase(a) }, a))),
        numField("Offset", st.offset, (v) => { st.offset = v; place(); }, (v) => { st.offset = v; place(); }, { unit: "mm", step: 1 }),
        numField("Size", st.size, (v) => { st.size = Math.max(5, v); place(); }, (v) => { st.size = Math.max(5, v); place(); }, { unit: "mm", min: 5 })),
      click: (ev) => {
        const hit = this.host.vp.surfacePoint(ev);
        if (!hit || !hit.id) { toast("Click a face of a part, or pick XY / XZ / YZ below."); return true; }
        const n = tidyNormal(hit.normal);
        const p = hit.point;
        setBase(frameFor(new THREE.Vector3(r3(p.x), r3(p.y), r3(p.z)), n), "face");
        return true;
      },
      ready: () => !!st.base,
      apply: () => {
        const m = st.base!.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, st.offset));
        const d = decompose(m);
        const node = makeNode("plane", { name: uniqueName(this.host.store.doc.nodes, "Plane"), position: d.position, rotation: d.rotation, params: { size: st.size } });
        this.host.store.commit((doc) => doc.nodes.push(node));
        this.host.store.select([node.id]);
        toast("Plane added. With it selected, click Sketch to draw on it, or use it in Trim.", "success", 5000);
      },
    };
  }

  // ---------------------------------------------------------------- 3D Curve
  private curveTool(): ToolImpl {
    const st = { pts: [] as THREE.Vector3[], hover: null as THREE.Vector3 | null, lift: 0, smooth: true };
    const pointAt = (ev: MouseEvent) => {
      const hit = this.host.vp.surfacePoint(ev);
      if (!hit) return null;
      const p = hit.point.clone().addScaledVector(hit.normal, st.lift);
      return new THREE.Vector3(r3(p.x), r3(p.y), r3(p.z));
    };
    const draw = () => {
      this.clearPreview();
      const pts = [...st.pts, ...(st.hover ? [st.hover] : [])];
      const g = new THREE.Group();
      for (const p of st.pts) {
        const dot = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: "#ff8a1f", depthTest: false }));
        dot.position.copy(p);
        dot.scale.setScalar(Math.max(0.6, this.host.vp.camera.position.distanceTo(p) * 0.006));
        g.add(dot);
      }
      if (pts.length >= 2) {
        const curve = st.smooth && pts.length > 2 ? new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.5) : null;
        const line = curve ? curve.getPoints(Math.max(24, pts.length * 20)) : pts;
        g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(line), new THREE.LineBasicMaterial({ color: "#ff8a1f", depthTest: false })));
      }
      this.addPreview(g);
    };
    const finish = () => { if (st.pts.length >= 2) { this.tryApply(); return true; } return false; };
    return {
      title: "3D Curve",
      help: "Click points on parts or on the ground; the curve passes through each one. Lift raises points off the surface. Double-click or press Enter to finish.",
      steps: () => [{ label: "Click at least two points", done: () => st.pts.length >= 2, value: () => `${st.pts.length} point${st.pts.length === 1 ? "" : "s"}` }],
      options: () => h("div", { class: "adv-opts" },
        h("div", { class: "adv-row" }, h("span", { class: "muted small" }, "Shape"),
          segmented([{ value: "smooth", label: "Smooth" }, { value: "straight", label: "Straight" }], st.smooth ? "smooth" : "straight", (v) => { st.smooth = v === "smooth"; draw(); this.render(); })),
        numField("Lift", st.lift, (v) => { st.lift = v; }, (v) => { st.lift = v; }, { unit: "mm", step: 1, title: "How far above the surface new points go" }),
        h("div", { class: "adv-row" }, h("button", { class: "btn ghost small", disabled: !st.pts.length, onclick: () => { st.pts.pop(); draw(); this.render(); } }, "Undo last point"))),
      click: (ev) => { const p = pointAt(ev); if (p) { st.pts.push(p); draw(); this.render(); } return true; },
      move: (ev) => { st.hover = pointAt(ev as MouseEvent); draw(); },
      dblclick: () => finish(),
      ready: () => st.pts.length >= 2,
      applyLabel: "Finish curve",
      apply: () => {
        // The double-click that finishes also lands a click: drop a duplicate last point.
        const pts = st.pts.filter((p, i) => i === 0 || p.distanceTo(st.pts[i - 1]) > 1e-3);
        const node = makeNode("curve", {
          name: uniqueName(this.host.store.doc.nodes, "3D curve"),
          path: pts.map((p) => [p.x, p.y, p.z] as Vec3),
          params: { smooth: st.smooth ? 1 : 0 },
        });
        this.host.store.commit((d) => d.nodes.push(node));
        this.host.store.select([node.id]);
        toast("Curve added. Use it as the path for a Sweep.", "success", 4200);
      },
    };
  }

  // ---------------------------------------------------------------- Sweep
  private sweepTool(): ToolImpl {
    const st = { shape: "circle" as "circle" | "rect" | "sketch", sketchId: "", diameter: 6, width: 8, height: 4, pathId: "", step: 0 };
    const doc = () => this.host.store.doc;
    const worldPath = (id: string): Vec3[] => {
      const n = findNode(doc().nodes, id);
      if (!n?.path) return [];
      const m = worldMatrix(doc().nodes, id);
      return n.path.map((p) => { const v = new THREE.Vector3(...p).applyMatrix4(m); return [r3(v.x), r3(v.y), r3(v.z)] as Vec3; });
    };
    const draw = () => {
      this.clearPreview();
      const pts = st.pathId ? worldPath(st.pathId).map((p) => new THREE.Vector3(...p)) : [];
      if (pts.length < 2) return;
      const n = findNode(doc().nodes, st.pathId)!;
      const curve: THREE.Curve<THREE.Vector3> = n.params.smooth === 0 || pts.length === 2
        ? (() => { const c = new THREE.CurvePath<THREE.Vector3>(); pts.slice(1).forEach((p, i) => c.add(new THREE.LineCurve3(pts[i], p))); return c; })()
        : new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.5);
      let geo: THREE.BufferGeometry | null = null;
      const steps = Math.max(40, pts.length * 30);
      if (st.shape === "circle") geo = new THREE.TubeGeometry(curve, steps, st.diameter / 2, 24, false);
      else {
        let shapes: THREE.Shape[] = [];
        if (st.shape === "rect") {
          const w = st.width / 2, hh = st.height / 2;
          shapes = [new THREE.Shape([new THREE.Vector2(-w, -hh), new THREE.Vector2(w, -hh), new THREE.Vector2(w, hh), new THREE.Vector2(-w, hh)])];
        } else if (st.sketchId) {
          const s = findNode(doc().nodes, st.sketchId);
          if (s?.sketch) shapes = sketchShapes(s.sketch);
        }
        if (shapes.length) geo = new THREE.ExtrudeGeometry(shapes, { steps, bevelEnabled: false, extrudePath: curve });
      }
      if (geo) this.addPreview(new THREE.Mesh(geo, ghostMat("#2f7bff", 0.35)));
    };
    return {
      title: "Sweep",
      help: "Carries a profile along a 3D curve. Choose the profile, then click the curve (make one with 3D Curve first).",
      steps: () => [
        { label: st.shape === "sketch" ? "Click a sketch to use as the profile" : "Profile", done: () => st.shape !== "sketch" || !!st.sketchId, value: () => st.shape === "circle" ? `Circle ⌀${st.diameter}` : st.shape === "rect" ? `${st.width} × ${st.height}` : st.sketchId ? findNode(doc().nodes, st.sketchId)?.name ?? "" : "…" },
        { label: "Click the path (a 3D curve)", done: () => !!st.pathId, value: () => st.pathId ? findNode(doc().nodes, st.pathId)?.name ?? "" : "…" },
      ],
      options: () => h("div", { class: "adv-opts" },
        h("div", { class: "adv-row" }, h("span", { class: "muted small" }, "Profile"),
          segmented([{ value: "circle", label: "Circle" }, { value: "rect", label: "Rectangle" }, { value: "sketch", label: "Sketch" }], st.shape, (v) => { st.shape = v as typeof st.shape; draw(); this.render(); })),
        st.shape === "circle" ? numField("Diameter", st.diameter, (v) => { st.diameter = Math.max(0.1, v); draw(); }, (v) => { st.diameter = Math.max(0.1, v); draw(); this.render(); }, { unit: "mm", min: 0.1 }) : null,
        st.shape === "rect" ? numField("Width", st.width, (v) => { st.width = Math.max(0.1, v); draw(); }, (v) => { st.width = Math.max(0.1, v); draw(); this.render(); }, { unit: "mm", min: 0.1 }) : null,
        st.shape === "rect" ? numField("Height", st.height, (v) => { st.height = Math.max(0.1, v); draw(); }, (v) => { st.height = Math.max(0.1, v); draw(); this.render(); }, { unit: "mm", min: 0.1 }) : null),
      picked: (ids) => {
        for (const id of ids) {
          const n = findNode(doc().nodes, id);
          if (!n) continue;
          if (n.kind === "curve" || n.kind === "pipe") st.pathId = id;
          else if (n.kind === "profile" && n.sketch) { st.sketchId = id; st.shape = "sketch"; }
          else toast("Pick a 3D curve for the path, or a sketch for the profile.");
        }
        draw();
        this.render();
      },
      ready: () => !!st.pathId && (st.shape !== "sketch" || !!st.sketchId),
      apply: () => {
        const path = worldPath(st.pathId);
        const sk = st.shape === "sketch" ? findNode(doc().nodes, st.sketchId) : undefined;
        const node = makeNode("sweep", {
          name: uniqueName(doc().nodes, "Sweep"),
          path,
          sketch: sk?.sketch ? structuredClone(sk.sketch) : undefined,
          params: { shape: st.shape === "circle" ? 0 : st.shape === "rect" ? 1 : 2, diameter: st.diameter, width: st.width, height: st.height },
        });
        const hide = [st.pathId, ...(sk ? [sk.id] : [])];
        this.host.store.commit((d) => {
          d.nodes.push(node);
          for (const id of hide) { const n = findNode(d.nodes, id); if (n) n.visible = false; }
        });
        this.host.store.select([node.id]);
        toast("Sweep made. The path and profile are hidden in the parts list if you need them again.", "success", 4800);
      },
    };
  }

  // ---------------------------------------------------------------- Loft
  private loftTool(): ToolImpl {
    const st = { ids: [] as string[], ruled: false };
    const doc = () => this.host.store.doc;
    const outline = () => {
      this.clearPreview();
      const g = new THREE.Group();
      st.ids.forEach((id, i) => {
        const n = findNode(doc().nodes, id);
        if (!n?.sketch) return;
        const m = worldMatrix(doc().nodes, id);
        for (const shape of sketchShapes(n.sketch)) {
          const pts = shape.getPoints(48).map((p) => new THREE.Vector3(p.x, p.y, 0).applyMatrix4(m));
          pts.push(pts[0]);
          g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: i === 0 ? "#12b3a0" : "#2f7bff", depthTest: false })));
        }
      });
      this.addPreview(g);
    };
    return {
      title: "Loft",
      help: "Blends a smooth solid through two or more sketches, in the order you click them. Sketch the shapes on different planes first (e.g. a square on the ground and a circle on a plane above it).",
      steps: () => [
        { label: "Click the first sketch", done: () => st.ids.length >= 1, value: () => st.ids[0] ? findNode(doc().nodes, st.ids[0])?.name ?? "" : "…" },
        { label: "Click the next sketch(es), in order", done: () => st.ids.length >= 2, value: () => st.ids.length > 1 ? st.ids.slice(1).map((id) => findNode(doc().nodes, id)?.name).join(" → ") : "…" },
      ],
      options: () => h("div", { class: "adv-opts" },
        h("div", { class: "adv-row" }, h("span", { class: "muted small" }, "Blend"),
          segmented([{ value: "smooth", label: "Smooth" }, { value: "ruled", label: "Straight" }], st.ruled ? "ruled" : "smooth", (v) => { st.ruled = v === "ruled"; this.render(); })),
        h("div", { class: "adv-row" }, h("button", { class: "btn ghost small", disabled: !st.ids.length, onclick: () => { st.ids = []; outline(); this.render(); } }, "Start over"))),
      picked: (ids) => {
        for (const id of ids) {
          const n = findNode(doc().nodes, id);
          if (!n) continue;
          if (n.kind !== "profile" || !n.sketch) { toast("Loft needs sketches: click a sketch shape."); continue; }
          if (!st.ids.includes(id)) st.ids.push(id);
        }
        outline();
        this.render();
      },
      ready: () => st.ids.length >= 2,
      apply: () => {
        const profiles = st.ids.map((id) => ({ sketch: structuredClone(findNode(doc().nodes, id)!.sketch!), matrix: [...worldMatrix(doc().nodes, id).elements] }));
        const node = makeNode("skin", { name: uniqueName(doc().nodes, "Loft"), profiles, params: { ruled: st.ruled ? 1 : 0 } });
        this.host.store.commit((d) => {
          d.nodes.push(node);
          for (const id of st.ids) { const n = findNode(d.nodes, id); if (n) n.visible = false; }
        });
        this.host.store.select([node.id]);
        toast("Loft made. The sketches are hidden in the parts list if you want to change them.", "success", 4800);
      },
    };
  }

  // ---------------------------------------------------------------- Boolean
  private booleanTool(): ToolImpl {
    const st = { mode: "join" as "join" | "cut" | "intersect", target: "", tools: [] as string[] };
    const doc = () => this.host.store.doc;
    const words = { join: "join to it", cut: "cut away from it", intersect: "intersect with it" };
    const topOf = (id: string) => topLevelOf(doc().nodes, id);
    return {
      title: "Boolean",
      help: "Join parts into one, cut one part away from another, or keep only where they overlap. The result stays editable: every part is still inside it.",
      steps: () => [
        { label: "Click the part to keep", done: () => !!st.target, value: () => st.target ? topOf(st.target)?.name ?? "" : "…" },
        { label: `Click the part(s) to ${words[st.mode]}`, done: () => st.tools.length > 0, value: () => st.tools.length ? st.tools.map((id) => topOf(id)?.name).join(", ") : "…" },
      ],
      options: () => h("div", { class: "adv-opts" },
        h("div", { class: "adv-row" }, h("span", { class: "muted small" }, "Operation"),
          segmented([{ value: "join", label: "Join" }, { value: "cut", label: "Cut" }, { value: "intersect", label: "Intersect" }], st.mode, (v) => { st.mode = v as typeof st.mode; this.render(); }))),
      picked: (ids) => {
        for (const id of ids) {
          const top = topOf(id);
          if (!top || top.kind === "plane" || top.kind === "curve") continue;
          if (!st.target) st.target = top.id;
          else if (top.id !== st.target && !st.tools.includes(top.id)) st.tools.push(top.id);
        }
        this.render();
      },
      ready: () => !!st.target && st.tools.length > 0,
      apply: () => {
        const target = topOf(st.target)!;
        let gid = "";
        this.host.store.commit((d) => {
          const take = (id: string) => { const i = d.nodes.findIndex((n) => n.id === id); return i >= 0 ? d.nodes.splice(i, 1)[0] : null; };
          const keep = take(target.id);
          if (!keep) return;
          const others = st.tools.map(take).filter((n): n is SceneNode => !!n);
          if (st.mode === "cut") others.forEach((o) => { o.hole = true; });
          const g = makeNode("group", {
            name: keep.name, color: keep.color, material: keep.material,
            children: [keep, ...others],
            params: st.mode === "intersect" ? { intersect: 1 } : {},
          });
          d.nodes.push(g);
          gid = g.id;
        });
        this.host.store.select([gid]);
        this.host.expand(gid);
        toast(`${st.mode === "join" ? "Joined" : st.mode === "cut" ? "Cut" : "Intersected"}. The parts are still inside and can be moved or edited.`, "success", 4200);
      },
    };
  }

  // ---------------------------------------------------------------- Trim
  private trimTool(): ToolImpl {
    const st = { partId: "", planeId: "", axis: "" as "" | "XY" | "XZ" | "YZ", offset: 0, flip: false };
    const doc = () => this.host.store.doc;
    const partBox = () => this.host.vp.worldBox([st.partId]);
    /** The cutting plane in world space: a construction plane, or an axis plane through the part's centre. */
    const cutPlane = (): THREE.Matrix4 | null => {
      if (st.planeId) {
        const m = worldMatrix(doc().nodes, st.planeId);
        return m.multiply(new THREE.Matrix4().makeTranslation(0, 0, st.offset));
      }
      if (!st.axis || !st.partId) return null;
      const c = partBox().getCenter(new THREE.Vector3());
      const n = st.axis === "XY" ? new THREE.Vector3(0, 0, 1) : st.axis === "XZ" ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
      return frameFor(c.addScaledVector(n, st.offset), n);
    };
    /** The half-space box that gets removed (a hole), in world space. */
    const cutter = () => {
      const m = cutPlane();
      if (!m || !st.partId) return null;
      const box = partBox();
      const size = Math.max(10, box.getSize(new THREE.Vector3()).length() * 2.2);
      const side = st.flip ? -1 : 1;
      // Box centred on the plane in X/Y, extending `size` along ±Z (the removed side)
      const world = m.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, side < 0 ? -size : 0));
      return { world, size };
    };
    const draw = () => {
      this.clearPreview();
      const c = cutter();
      if (!c) return;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(c.size, c.size, c.size).translate(0, 0, c.size / 2), ghostMat("#ef5b5b", 0.07));
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(c.world);
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(c.size * 0.5, c.size * 0.5), ghostMat("#ef5b5b", 0.3));
      plane.matrixAutoUpdate = false;
      plane.matrix.copy(cutPlane()!);
      this.addPreview(mesh);
      this.addPreview(plane);
    };
    return {
      title: "Trim",
      help: "Cuts a part with a plane and keeps one side. The red side is removed; Flip swaps it. It's an ordinary cut you can move or delete later.",
      steps: () => [
        { label: "Click the part to trim", done: () => !!st.partId, value: () => st.partId ? findNode(doc().nodes, st.partId)?.name ?? "" : "…" },
        { label: "Click a plane, or pick XY / XZ / YZ", done: () => !!(st.planeId || st.axis), value: () => st.planeId ? findNode(doc().nodes, st.planeId)?.name ?? "" : st.axis ? `${st.axis} through the part` : "…" },
      ],
      options: () => h("div", { class: "adv-opts" },
        h("div", { class: "adv-row" }, h("span", { class: "muted small" }, "Axis plane"),
          ...(["XY", "XZ", "YZ"] as const).map((a) => h("button", { class: "chip" + (st.axis === a ? " active" : ""), onclick: () => { st.axis = a; st.planeId = ""; draw(); this.render(); } }, a))),
        numField("Offset", st.offset, (v) => { st.offset = v; draw(); }, (v) => { st.offset = v; draw(); }, { unit: "mm", step: 1 }),
        h("div", { class: "adv-row" }, h("button", { class: "btn ghost small", onclick: () => { st.flip = !st.flip; draw(); } }, "⇅ Flip side"))),
      picked: (ids) => {
        for (const id of ids) {
          const n = findNode(doc().nodes, id);
          if (!n) continue;
          if (n.kind === "plane") { st.planeId = id; st.axis = ""; }
          else { const top = topLevelOf(doc().nodes, id); if (top && top.kind !== "curve") st.partId = top.id; }
        }
        draw();
        this.render();
      },
      ready: () => !!st.partId && !!(st.planeId || st.axis),
      apply: () => {
        const c = cutter()!;
        this.host.store.commit((d) => {
          const idx = d.nodes.findIndex((n) => n.id === st.partId);
          if (idx < 0) return;
          let part = d.nodes[idx];
          if (part.kind !== "group") {
            const inner = cloneNode(part);
            inner.id = newId();
            inner.name = KINDS[part.kind].label;
            inner.position = [0, 0, 0];
            inner.rotation = [0, 0, 0];
            inner.mirror = undefined;
            part = makeNode("group", { id: part.id, name: part.name, color: part.color, material: part.material, position: part.position, rotation: part.rotation, children: [inner] });
            d.nodes[idx] = part;
          }
          // The cutter is a hole box, positioned in the part's own frame.
          const world = c.world.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, 0));
          const local = toLocal(localMatrix(part), world.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, 0)));
          const hole = makeNode("box", { name: "Trim", hole: true, params: { width: r3(c.size), depth: r3(c.size), height: r3(c.size) }, position: local.position, rotation: local.rotation });
          part.children!.push(hole);
          if (st.planeId) { const pl = findNode(d.nodes, st.planeId); if (pl) pl.visible = false; }
        });
        this.host.expand(st.partId);
        this.host.store.select([st.partId]);
        toast("Trimmed. The cut is listed in the part as “Trim”; select it to move it, or delete it to undo the trim.", "success", 5000);
      },
    };
  }
}
