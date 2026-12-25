// "Motion" panel: set which parts are fixed, join the others with hinges and sliders (by clicking the hole or
// face they move on), then press play and watch it move under gravity, motors and your own pull.

import * as THREE from "three";
import { h, put, button, numField, segmented, toast } from "../ui/dom.ts";
import type { Viewport, ActiveTool } from "../viewport/viewport.ts";
import type { Store } from "../store.ts";
import type { MotionSetup, SceneNode } from "../model.ts";
import { geometryKey, newId, nextTestName } from "../model.ts";
import { engFor } from "../sim/materials.ts";
import { FaceIndex } from "../sim/voxel.ts";
import { fitRoundFace, guessHinges, roundFaces } from "./fit.ts";
import type { RoundFace } from "./fit.ts";
import { MotionWorld } from "./world.ts";
import type { JointKind, MotionJoint, Vec3 } from "./world.ts";

export interface MotionHost {
  vp: Viewport;
  host: HTMLElement;
  store: Store;
  /** Switch to the stress test or generative design panel. */
  openSim(mode: "test" | "design"): void;
  /** Tell the app which saved test is showing (for the tabs). */
  setActiveTest(id: string | null): void;
}

const EMPTY: MotionSetup = { anchored: [], joints: [], gravity: true, ground: true };
const JOINT_COLOR = "#b07cff";
const KIND_LABEL: Record<JointKind, string> = { hinge: "Hinge", slider: "Slider", weld: "Fixed together", ball: "Ball joint" };

/** What the user is in the middle of picking in the view. */
type Picking =
  | { what: "anchor" }
  | { what: "hinge" | "slider" | "weld" | "ball"; a?: { id: string; point: Vec3; axis: Vec3 } };

export class MotionPanel {
  el: HTMLElement;
  private picking: Picking | null = null;
  private world: MotionWorld | null = null;
  private playing = false;
  private raf = 0;
  private last = 0;
  private markers = new THREE.Group();
  private prevTool: ActiveTool | null;
  private tool: ActiveTool;
  private faceCache = new Map<string, { key: string; faces: RoundFace[]; index: FaceIndex }>();
  private grabPlane: THREE.Plane | null = null;
  private off: (() => void)[] = [];
  private starting = false;

  /** The saved test this panel is editing (null until the first change creates one). */
  testId: string | null;
  private signature = "";

  constructor(private app: MotionHost, testId: string | null = null) {
    this.testId = testId ?? app.store.doc.tests?.find((t) => t.kind === "motion")?.id ?? null;
    app.setActiveTest(this.testId);
    this.el = h("div", { class: "sim-panel motion-panel", role: "dialog", "aria-label": "Motion" });
    app.host.appendChild(this.el);
    app.vp.scene.add(this.markers);
    this.tool = { click: (ev) => this.onClick(ev), move: () => {} };
    this.prevTool = app.vp.tool;
    app.vp.tool = this.tool;
    this.bindGrab();
    this.render();
    this.drawMarkers();
    this.signature = this.sign();
  }

  get isOpen() { return this.el.isConnected; }

  close() {
    this.reset();
    this.off.forEach((f) => f());
    this.app.vp.scene.remove(this.markers);
    this.app.setActiveTest(null);
    if (this.app.vp.tool === this.tool) this.app.vp.tool = this.prevTool;
    this.app.vp.renderer.domElement.style.cursor = "";
    this.app.vp.invalidate();
    this.el.remove();
  }

  /** Everything a running simulation depends on: the parts' shapes and places, and this test's setup. */
  private sign(): string {
    return JSON.stringify([this.setup, this.app.store.doc.nodes.map((n) => [n.id, n.visible, n.position, n.rotation, n.material, geometryKey(n)])]);
  }

  /** The design changed. If that touched the parts or this test, a running simulation no longer matches it. */
  docChanged() {
    if (this.testId && !this.app.store.doc.tests?.some((t) => t.id === this.testId)) { this.testId = null; this.app.setActiveTest(null); }
    const sig = this.sign();
    if (sig === this.signature) return;
    this.signature = sig;
    if (this.world && !this.starting) this.reset();
    this.render();
    this.drawMarkers();
  }

  /** Show another saved motion test in this panel. */
  showTest(id: string) {
    if (id === this.testId) return;
    this.reset();
    this.testId = id;
    this.picking = null;
    this.app.setActiveTest(id);
    this.signature = this.sign();
    this.render();
    this.drawMarkers();
  }

  /** Start (or restart) the simulation from the beginning. */
  async restart() {
    this.reset();
    await this.play();
  }

  /**
   * Run the simulation quickly, out of sight, for `seconds` and say what happened to each moving part. Used by
   * the AI to check a mechanism does what was meant before showing it.
   */
  async dryRun(seconds: number): Promise<{ ok: boolean; text: string }> {
    const parts = this.parts(), s = this.setup;
    if (!parts.length) return { ok: false, text: "There are no parts to move." };
    let w: MotionWorld;
    try {
      w = await MotionWorld.create(parts.map((n) => ({ id: n.id, tris: this.app.vp.worldTriangles(n.id)!, density: engFor(n.material).density, anchored: s.anchored.includes(n.id) })), s.joints, { gravity: s.gravity, ground: s.ground, friction: 0.5, bounce: 0.1 });
    } catch (e) { return { ok: false, text: `The simulation couldn't start: ${String((e as Error)?.message ?? e).slice(0, 160)}` }; }
    w.advance(Math.min(10, Math.max(0.2, seconds)));
    const moved = w.bodies.filter((b) => !b.anchored).map((b) => {
      const p = w.pose(b.id)!, sp = w.speed(b.id)!;
      const turned = (2 * Math.acos(Math.min(1, Math.abs(p.q[3]))) * 180) / Math.PI;
      const dist = Math.hypot(p.p[0], p.p[1], p.p[2]);
      return { part: this.nameOf(b.id), mass_g: Math.round(b.mass * 1e4) / 10, turned_deg: Math.round(turned), origin_shift_mm: Math.round(dist * 10) / 10, speed_mm_s: Math.round(sp.linear), spin_turns_per_min: Math.round(sp.spin), ...(dist > 5000 ? { warning: "This part flew or fell a long way: it is probably not joined to anything, or nothing is fixed." } : {}) };
    });
    const warnings = [...w.warnings];
    w.free();
    return { ok: true, text: JSON.stringify({ simulated_seconds: Math.min(10, Math.max(0.2, seconds)), fixed: s.anchored.map((id) => this.nameOf(id)), joints: s.joints.map((j) => `${KIND_LABEL[j.kind]}: ${this.nameOf(j.a)} on ${this.nameOf(j.b)}${j.motor ? ` (motor ${j.motor})` : ""}`), parts: moved, warnings,
      note: "turned_deg is how far each part has rotated from its start (0 to 180); origin_shift_mm is how far the world origin point of the part has moved. The simulation is now playing in the view for the user. Tell them what moves and how, and that it shows how the mechanism moves rather than exact forces." }) };
  }

  // ------------------------------------------------------------------ the setup, kept in the design

  private get setup(): MotionSetup {
    const m = this.app.store.doc.tests?.find((t) => t.id === this.testId)?.motion ?? EMPTY;
    const ids = new Set(this.parts().map((n) => n.id));
    // Joints and fixed parts whose part has since been deleted are simply ignored
    return { ...m, anchored: m.anchored.filter((id) => ids.has(id)), joints: m.joints.filter((j) => ids.has(j.a) && (j.b === null || ids.has(j.b))) };
  }

  private change(fn: (m: MotionSetup) => MotionSetup) {
    const next = fn(this.setup);
    let id = this.testId;
    this.app.store.commit((d) => {
      const tests = [...(d.tests ?? [])];
      const at = tests.findIndex((t) => t.id === id);
      if (at >= 0) tests[at] = { ...tests[at], motion: next };
      else { id = newId(); tests.push({ id, name: nextTestName(d, "motion"), kind: "motion", motion: next }); }
      d.tests = tests;
    });
    if (id !== this.testId) { this.testId = id; this.app.setActiveTest(id); }
  }

  /** The parts that take part: visible top-level solids. */
  private parts(): SceneNode[] {
    return this.app.store.doc.nodes.filter((n) => n.visible && !n.hole && !!this.app.vp.worldTriangles(n.id)?.length);
  }

  private nameOf(id: string | null): string {
    if (id === null) return "the world";
    return this.app.store.doc.nodes.find((n) => n.id === id)?.name ?? "a part";
  }

  // ------------------------------------------------------------------ picking in the view

  private faces(id: string): { faces: RoundFace[]; index: FaceIndex } | null {
    const mesh = this.app.vp.worldTriangles(id);
    if (!mesh?.length) return null;
    // Rebuilt only when the part's mesh changes (its size and a few sample values stand in for the whole thing)
    const key = `${mesh.length}:${mesh[0]}:${mesh[mesh.length >> 1]}:${mesh[mesh.length - 1]}`;
    const hit = this.faceCache.get(id);
    if (hit && hit.key === key) return hit;
    const made = { key, faces: roundFaces(mesh), index: new FaceIndex(mesh) };
    this.faceCache.set(id, made);
    return made;
  }

  private onClick(ev: MouseEvent): boolean {
    if (this.world) return true; // while it runs, clicks are for grabbing
    const pick = this.picking;
    if (!pick) return false;
    const parts = new Set(this.parts().map((n) => n.id));
    const hit = this.app.vp.hitTest(ev, (id) => parts.has(id));
    if (pick.what === "anchor") {
      if (!hit) { this.picking = null; this.render(); return true; }
      this.change((m) => ({ ...m, anchored: m.anchored.includes(hit.id) ? m.anchored.filter((x) => x !== hit.id) : [...m.anchored, hit.id] }));
      return true;
    }
    // First click: the part and the place it moves on
    if (!pick.a) {
      if (!hit) { toast("Click on a part."); return true; }
      const at = this.placeFor(pick.what, hit);
      if (typeof at === "string") { toast(at); return true; }
      // A hinge on a hole or pin that another part shares: that part is the partner, no second click needed
      if (pick.what === "hinge") {
        const partner = this.partnerOn(hit.id, at.point, at.axis);
        if (partner) { this.addJoint("hinge", hit.id, partner, at.point, at.axis); return true; }
      }
      this.picking = { what: pick.what, a: { id: hit.id, ...at } };
      this.render();
      return true;
    }
    // Second click: what it's joined to (empty space = the world)
    if (hit && hit.id === pick.a.id) { toast("Click a different part, or empty space to join it to the world."); return true; }
    this.addJoint(pick.what, pick.a.id, hit ? hit.id : null, pick.a.point, pick.a.axis);
    return true;
  }

  /** Where a joint goes and which way it points, from the face that was clicked. */
  private placeFor(kind: JointKind, hit: { id: string; point: THREE.Vector3; normal: THREE.Vector3; faceIndex: number }): { point: Vec3; axis: Vec3 } | string {
    const f = this.faces(hit.id);
    if (!f) return "That part is still being built. Try again in a moment.";
    const seed = hit.faceIndex >= 0 && hit.faceIndex < f.index.count ? hit.faceIndex : -1;
    const patch = seed >= 0 ? f.index.patch(seed, 25) : null;
    const round = patch ? fitRoundFace(patch.tris) : null;
    if (kind === "hinge") {
      if (!round) return "A hinge turns about a hole or a round pin. Click one (the inside of a hole, or the side of a shaft).";
      return { point: round.point, axis: round.axis };
    }
    if (kind === "slider") {
      // Along a shaft or hole if that's what was clicked; otherwise square to the flat face
      if (round) return { point: round.point, axis: round.axis };
      return { point: hit.point.toArray() as Vec3, axis: hit.normal.clone().normalize().toArray() as Vec3 };
    }
    return { point: hit.point.toArray() as Vec3, axis: [0, 0, 1] };
  }

  /** Another part with a hole or pin on the same line: the thing this one pivots on. */
  private partnerOn(id: string, point: Vec3, axis: Vec3): string | null {
    for (const n of this.parts()) {
      if (n.id === id) continue;
      for (const r of this.faces(n.id)?.faces ?? []) {
        const d = [r.point[0] - point[0], r.point[1] - point[1], r.point[2] - point[2]];
        const along = d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2];
        const off = Math.hypot(d[0] - along * axis[0], d[1] - along * axis[1], d[2] - along * axis[2]);
        if (Math.abs(r.axis[0] * axis[0] + r.axis[1] * axis[1] + r.axis[2] * axis[2]) > 0.999 && off < 0.1 * r.radius + 1e-6 && Math.abs(along) < r.length + 5 * r.radius) return n.id;
      }
    }
    return null;
  }

  /** The moving part goes first ("Arm on Stand"), so a joint reads the way people say it. */
  private ordered(a: string, b: string | null): [string, string | null] {
    return b !== null && this.setup.anchored.includes(a) && !this.setup.anchored.includes(b) ? [b, a] : [a, b];
  }

  private addJoint(kind: JointKind, a0: string, b0: string | null, point: Vec3, axis: Vec3) {
    const [a, b] = this.ordered(a0, b0);
    const r = (v: number) => Math.round(v * 1000) / 1000;
    const joint: MotionJoint = { id: newId(), kind, a, b, point: point.map(r) as Vec3, axis: axis.map(r) as Vec3 };
    this.picking = null;
    this.change((m) => ({ ...m, joints: [...m.joints, joint] }));
    toast(`${KIND_LABEL[kind]}: ${this.nameOf(a)} on ${this.nameOf(b)}.`, "success");
  }

  /** Hinge every pin found sitting in a hole (and holes lined up for a shaft). `quiet`: no messages (the AI's use). */
  findJoints(quiet = false) {
    const parts = this.parts();
    const guesses = guessHinges(parts.map((n) => this.faces(n.id)?.faces ?? []));
    const have = this.setup.joints;
    const fresh = guesses.filter((g) => !have.some((j) => j.kind === "hinge" && ((j.a === parts[g.a].id && j.b === parts[g.b].id) || (j.a === parts[g.b].id && j.b === parts[g.a].id)) && Math.hypot(j.point[0] - g.point[0], j.point[1] - g.point[1], j.point[2] - g.point[2]) < g.radius * 4));
    if (!fresh.length) { if (!quiet) toast(guesses.length ? "No more joints found." : "No pins sitting in holes were found. Add a hinge by clicking the hole it turns on."); return; }
    const r = (v: number) => Math.round(v * 1000) / 1000;
    this.change((m) => ({ ...m, joints: [...m.joints, ...fresh.map((g): MotionJoint => { const [a, b] = this.ordered(parts[g.a].id, parts[g.b].id); return { id: newId(), kind: "hinge", a, b, point: g.point.map(r) as Vec3, axis: g.axis.map(r) as Vec3 }; })] }));
    if (!quiet) toast(`Found ${fresh.length} hinge${fresh.length === 1 ? "" : "s"} (${fresh[0].why}).`, "success");
  }

  // ------------------------------------------------------------------ running

  private async play() {
    if (this.world) { this.playing = true; this.loop(); this.render(); return; }
    const parts = this.parts();
    if (!parts.length) { toast("There's nothing to move yet. Add some parts."); return; }
    const s = this.setup;
    if (!s.anchored.length && !s.ground && s.gravity) toast("Nothing is fixed and there's no floor, so everything will just fall.");
    this.starting = true;
    this.picking = null;
    this.app.store.select([]);
    try {
      this.world = await MotionWorld.create(
        parts.map((n) => ({ id: n.id, tris: this.app.vp.worldTriangles(n.id)!, density: engFor(n.material).density, anchored: s.anchored.includes(n.id) })),
        s.joints, { gravity: s.gravity, ground: s.ground, friction: 0.5, bounce: 0.1 });
    } catch (e) {
      toast(`The simulation couldn't start: ${String((e as Error)?.message ?? e).slice(0, 120)}`, "error", 6000);
      this.world = null;
      return;
    } finally { this.starting = false; }
    this.playing = true;
    this.last = 0;
    this.loop();
    this.render();
  }

  private loop() {
    cancelAnimationFrame(this.raf);
    const tick = (now: number) => {
      if (!this.world || !this.playing || !this.isOpen) return;
      // Real time, but never more than a thirtieth of a second per frame (so a slow frame doesn't make it jump)
      const dt = this.last ? Math.min((now - this.last) / 1000, 1 / 30) : 1 / 60;
      this.last = now;
      this.world.advance(dt);
      this.show();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private show() {
    const w = this.world;
    if (!w) return;
    const poses = new Map<string, { p: Vec3; q: [number, number, number, number] }>();
    for (const b of w.bodies) { const p = w.pose(b.id); if (p) poses.set(b.id, p); }
    this.app.vp.setMotionPoses(poses);
    // Joint markers ride on the first part of their joint, and hide while it plays so the mechanism is in clear view
    this.markers.visible = !this.playing;
    const q = new THREE.Quaternion(), t = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    for (const g of this.markers.children) {
      const pose = poses.get(g.userData.part);
      if (!pose) continue;
      g.matrixAutoUpdate = false;
      g.matrix.compose(t.set(...pose.p), q.set(...pose.q), one);
      g.matrixWorldNeedsUpdate = true;
    }
    const clock = this.el.querySelector<HTMLElement>(".motion-clock");
    if (clock) clock.textContent = `${w.time.toFixed(1)} s`;
  }

  private pause() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.world?.release();
    this.markers.visible = true;
    this.app.vp.invalidate();
    this.render();
  }

  /** Stop and put every part back where the design has it. */
  private reset() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.world?.free();
    this.world = null;
    this.app.vp.setMotionPoses(null);
    this.markers.visible = true;
    for (const g of this.markers.children) { g.matrixAutoUpdate = true; g.matrix.identity(); g.position.set(0, 0, 0); g.quaternion.identity(); g.updateMatrix(); }
    this.app.vp.invalidate();
    if (this.isOpen) this.render();
  }

  /** While it runs: press on a moving part and drag to pull it about. */
  private bindGrab() {
    const el = this.app.vp.renderer.domElement, host = this.app.host;
    const ray = new THREE.Raycaster();
    const aim = (ev: PointerEvent) => {
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), this.app.vp.camera);
    };
    const down = (ev: PointerEvent) => {
      if (!this.world || !this.playing || ev.button !== 0 || ev.target !== el) return;
      const moving = new Set(this.world.bodies.filter((b) => !b.anchored).map((b) => b.id));
      const hit = this.app.vp.hitTest(ev, (id) => moving.has(id));
      if (!hit || !this.world.grabAt(hit.id, hit.point.toArray() as Vec3)) return;
      // Pull in the plane facing the camera, through the point that was grabbed
      this.grabPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.app.vp.camera.getWorldDirection(new THREE.Vector3()), hit.point);
      ev.stopPropagation(); ev.preventDefault();
      el.setPointerCapture(ev.pointerId);
      el.style.cursor = "grabbing";
    };
    const move = (ev: PointerEvent) => {
      if (!this.grabPlane || !this.world) return;
      aim(ev);
      const p = ray.ray.intersectPlane(this.grabPlane, new THREE.Vector3());
      if (p) this.world.dragTo(p.toArray() as Vec3);
      ev.stopPropagation();
    };
    const up = () => { if (!this.grabPlane) return; this.grabPlane = null; this.world?.release(); el.style.cursor = ""; };
    // Capture phase on the view's container: this runs before the view's own orbit and part-dragging
    host.addEventListener("pointerdown", down, true);
    host.addEventListener("pointermove", move, true);
    host.addEventListener("pointerup", up, true);
    host.addEventListener("pointercancel", up, true);
    this.off.push(() => { host.removeEventListener("pointerdown", down, true); host.removeEventListener("pointermove", move, true); host.removeEventListener("pointerup", up, true); host.removeEventListener("pointercancel", up, true); });
  }

  // ------------------------------------------------------------------ joint markers in the view

  private drawMarkers() {
    for (const g of [...this.markers.children]) { this.markers.remove(g); g.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); }); }
    const parts = this.parts();
    if (!parts.length) { this.app.vp.invalidate(); return; }
    const box = new THREE.Box3();
    for (const n of parts) { const b = this.app.vp.worldBox([n.id]); if (!b.isEmpty()) box.union(b); }
    const size = box.isEmpty() ? 50 : box.getSize(new THREE.Vector3()).length();
    const L = Math.max(4, size * 0.09);
    const mat = new THREE.MeshBasicMaterial({ color: JOINT_COLOR, depthTest: false, transparent: true, opacity: 0.95 });
    const up = new THREE.Vector3(0, 1, 0);
    for (const j of this.setup.joints) {
      const g = new THREE.Group();
      g.userData.part = j.a;
      const at = new THREE.Vector3(...j.point), axis = new THREE.Vector3(...j.axis).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(up, axis);
      const add = (geo: THREE.BufferGeometry, along = 0) => { const m = new THREE.Mesh(geo, mat); m.quaternion.copy(q); m.position.copy(at).addScaledVector(axis, along); m.renderOrder = 30; m.raycast = () => {}; g.add(m); };
      if (j.kind === "hinge") {
        add(new THREE.CylinderGeometry(L * 0.035, L * 0.035, L * 2, 8)); // the axis
        add(new THREE.TorusGeometry(L * 0.42, L * 0.05, 8, 40).rotateX(Math.PI / 2)); // a ring round it: it turns
      } else if (j.kind === "slider") {
        add(new THREE.CylinderGeometry(L * 0.035, L * 0.035, L * 1.6, 8));
        add(new THREE.ConeGeometry(L * 0.14, L * 0.3, 12), L * 0.9); // an arrow each way: it slides
        add(new THREE.ConeGeometry(L * 0.14, L * 0.3, 12).rotateX(Math.PI), -L * 0.9);
      } else add(new THREE.SphereGeometry(L * (j.kind === "ball" ? 0.22 : 0.14), 16, 12));
      this.markers.add(g);
    }
    this.app.vp.invalidate();
  }

  // ------------------------------------------------------------------ panel

  render() {
    const s = this.setup, running = !!this.world;
    const parts = this.parts();
    const step = (n: number, title: string, ...body: (Node | null | false)[]) =>
      h("div", { class: "sim-step" }, h("div", { class: "sim-step-head" }, h("span", { class: "sim-num" }, String(n)), h("strong", {}, title)), ...body);
    const pick = this.picking;
    const tool = (what: JointKind, label: string, title: string) =>
      h("button", { class: "chip sim-pick" + (pick?.what === what ? " active" : ""), disabled: running, title, onclick: () => { this.picking = pick?.what === what ? null : { what }; this.render(); } }, label);
    const hint = !pick ? null
      : pick.what === "anchor" ? "Click each part that stays still. Click it again to free it. Click empty space when done."
      : !pick.a ? (pick.what === "hinge" ? "Click the hole or round pin it turns on." : pick.what === "slider" ? "Click the flat face it slides square to, or the shaft it slides along." : pick.what === "ball" ? "Click the point it swivels about, on the part." : "Click the first part.")
      : `Now click the part ${this.nameOf(pick.a.id)} is joined to, or empty space to join it to the world.`;

    const jointRows = s.joints.map((j) => {
      const drive = j.kind === "hinge" || j.kind === "slider";
      return h("div", { class: "sim-load-row motion-joint" },
        h("span", { class: "sim-face motion-chip" },
          h("span", {}, (() => { const [a, b] = this.ordered(j.a, j.b); return `${KIND_LABEL[j.kind]}: ${this.nameOf(a)} on ${this.nameOf(b)}`; })()),
          h("button", { class: "sim-x", title: "Remove", "aria-label": "Remove joint", disabled: running, onclick: () => this.change((m) => ({ ...m, joints: m.joints.filter((x) => x.id !== j.id) })) }, "×")),
        drive ? numField("Motor", j.motor ?? 0, () => {}, (v) => this.change((m) => ({ ...m, joints: m.joints.map((x) => (x.id === j.id ? { ...x, motor: v || undefined } : x)) })),
          { unit: j.kind === "hinge" ? "turns/min" : "mm/s", step: j.kind === "hinge" ? 10 : 5, title: "0 leaves it free to move. A number drives it at that speed (negative for the other way)." }) : null);
    });

    this.el.replaceChildren();
    put(this.el,
      h("div", { class: "sim-head" },
        segmented([{ value: "test", label: "Stress test" }, { value: "design", label: "Generative" }, { value: "motion", label: "Motion" }], "motion", (m) => { if (m !== "motion") { this.close(); this.app.openSim(m as "test" | "design"); } }, "sim-modes"),
        h("span", { class: "spacer" }),
        button(null, "x", () => this.close(), { cls: "ghost tiny", title: "Close (Esc)" })),
      h("div", { class: "sim-body" },
        step(1, "Fixed in place",
          h("div", { class: "sim-faces" },
            s.anchored.map((id) => h("span", { class: "sim-face support" }, h("span", {}, this.nameOf(id)),
              h("button", { class: "sim-x", title: "Free it", "aria-label": "Free this part", disabled: running, onclick: () => this.change((m) => ({ ...m, anchored: m.anchored.filter((x) => x !== id) })) }, "×"))),
            h("button", { class: "chip sim-pick" + (pick?.what === "anchor" ? " active" : ""), disabled: running || !parts.length, onclick: () => { this.picking = pick?.what === "anchor" ? null : { what: "anchor" }; this.render(); } }, pick?.what === "anchor" ? "Click parts in the view…" : s.anchored.length ? "Change" : "Pick parts")),
          !s.anchored.length && !pick ? h("p", { class: "sim-hint" }, "The parts that don't move, like a base or frame. Everything else is free to move.") : null),
        step(2, "Joints",
          h("div", { class: "sim-loads" }, jointRows),
          h("div", { class: "sim-faces" },
            button("Find joints", "sparkle", () => this.findJoints(), { cls: "ghost small", disabled: running || parts.length < 2, title: "Look for pins sitting in holes, and holes lined up for a shaft, and hinge those parts together" }),
            tool("hinge", "Hinge", "Turns about a hole or pin"),
            tool("slider", "Slider", "Slides in a straight line"),
            tool("ball", "Ball", "Swivels freely about a point"),
            tool("weld", "Fix together", "Two parts locked as one")),
          hint ? h("p", { class: "sim-hint motion-hint" }, hint) : !s.joints.length ? h("p", { class: "sim-hint" }, "Join parts so they move the way they would when made. Parts with no joint are loose: they fall and bump into things.") : null),
        step(3, "World",
          h("label", { class: "pattern-check" }, check(s.gravity, running, (v) => this.change((m) => ({ ...m, gravity: v }))), h("span", {}, "Gravity (down is −Z)")),
          h("label", { class: "pattern-check" }, check(s.ground, running, (v) => this.change((m) => ({ ...m, ground: v }))), h("span", {}, "A floor at the grid")))),
      h("div", { class: "sim-foot motion-foot" },
        h("span", { class: "motion-clock" }, running ? `${this.world!.time.toFixed(1)} s` : ""),
        h("span", { class: "spacer" }),
        running ? button("Reset", "undo", () => this.reset(), { cls: "ghost small", title: "Stop and put everything back" }) : null,
        this.playing ? button("Pause", "pause", () => this.pause(), { cls: "primary small" })
          : button(running ? "Resume" : "Play", "play", () => this.play(), { cls: "primary small", disabled: !parts.length })),
      running ? h("p", { class: "sim-hint" }, "Drag a moving part to pull it about.") : null,
      ...(this.world?.warnings ?? []).map((w) => h("p", { class: "sim-warn" }, w)),
      h("p", { class: "sim-note" }, "Parts are rigid and weigh what their material and shape say. They bump into each other by their outline with hollows filled in, so a part can't drop into a pocket or pass through a hole. Friction is a typical guess. Good for seeing how a mechanism moves, not for exact forces or speeds."),
    );
    this.app.vp.renderer.domElement.style.cursor = pick ? "pointer" : "";
  }
}

function check(on: boolean, disabled: boolean, set: (v: boolean) => void): HTMLInputElement {
  const c = h("input", { type: "checkbox", checked: on, disabled }) as HTMLInputElement;
  c.addEventListener("change", () => set(c.checked));
  return c;
}
