// Cinematic build replays: an AI cursor uses the real tools (catalog drag & drop, push/pull handles,
// sketch tracing, loft sections, material drag) to rebuild a design step by step.
import * as THREE from "three";
import type { Doc, MaterialId, SceneNode, ShapeKind } from "./model.ts";
import { DEFAULT_GREY, KINDS, MATERIALS, cloneNode, findNode } from "./model.ts";
import type { Store } from "./store.ts";
import type { Viewport } from "./viewport/viewport.ts";
import { localMatrix, worldMatrix } from "./viewport/xform.ts";
import { previewGeometry } from "./viewport/preview.ts";
import { entityPolyline } from "./viewport/sketch.ts";
import { sectionPoints } from "./sketch/sections.ts";
import { closeMenu } from "./ui/menu.ts";

export interface ReplayHost {
  store: Store;
  vp: Viewport;
  kernelIdle(): boolean;
  catalogButton(kind: ShapeKind, hole: boolean): HTMLElement | null;
  ensureCatalogVisible(kind: ShapeKind, hole: boolean): void;
  materialButton(id: MaterialId): HTMLElement | null;
  ensureMaterialsOpen(): void;
  applyMaterial(ids: string[], id: MaterialId): void;
  /** Open the app's real right-click menu for the current selection. */
  openContextMenu(x: number, y: number): void;
  /** Show a line of narration. `pace` < 1 types it faster (below ~0.4 it appears at once). */
  say(text: string, pace?: number): Promise<void>;
  progress(frac: number): void;
}

export interface ReplayControl { paused: boolean; stopped: boolean; skip: boolean; /** 1 = normal, 2 = double speed… */ speed?: number }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const baseName = (s: string) => s.replace(/\s+segment\s*\d*$/i, "").replace(/\s*\d+[a-z]?$/i, "").replace(/\s*\((in|out)\)$/i, "").replace(/\s+[LRPS]$/, "").replace(/\s*\d+[a-z]?$/i, "").replace(/\s+[LRPS]$/, "").trim();

// ---------------------------------------------------------------- the AI cursor

export class AiCursor {
  el: HTMLDivElement;
  x = 0;
  y = 0;
  constructor() {
    this.el = document.createElement("div");
    this.el.className = "ai-cursor";
    this.el.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 2.5 19.5 12l-7 1.6-3.4 6.9z" fill="#1b2230" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><span>AI</span>`;
    document.body.appendChild(this.el);
    const r = document.body.getBoundingClientRect();
    this.x = r.width * 0.6; this.y = r.height * 0.7;
    this.place();
  }
  private place() { this.el.style.transform = `translate(${this.x}px, ${this.y}px)`; }
  async moveTo(x: number, y: number, ms = 420, ctl?: ReplayControl) {
    const x0 = this.x, y0 = this.y, t0 = performance.now();
    // Slight arc, like a hand moving a mouse
    const bend = Math.min(80, Math.hypot(x - x0, y - y0) * 0.12);
    for (;;) {
      if (ctl?.skip || ctl?.stopped) { this.x = x; this.y = y; this.place(); return; }
      const k = Math.min(1, (performance.now() - t0) / ms), e = ease(k);
      this.x = x0 + (x - x0) * e;
      this.y = y0 + (y - y0) * e - Math.sin(Math.PI * e) * bend;
      this.place();
      if (k >= 1) return;
      await new Promise((r) => requestAnimationFrame(r));
    }
  }
  set(x: number, y: number) { this.x = x; this.y = y; this.place(); }
  press(on: boolean) { this.el.classList.toggle("pressed", on); }
  click() {
    const ring = document.createElement("div");
    ring.className = "ai-click";
    ring.style.transform = `translate(${this.x}px, ${this.y}px)`;
    document.body.appendChild(ring);
    setTimeout(() => ring.remove(), 600);
  }
  remove() { this.el.remove(); }
}

function centre(el: Element): [number, number] {
  const r = el.getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2];
}

// ---------------------------------------------------------------- the director

const CATALOG_SOLID = new Set<ShapeKind>(["box", "cylinder", "prism", "slot", "sphere", "cone", "wedge", "torus", "tube"]);
const CATALOG_HOLE = new Set<ShapeKind>(["box", "cylinder", "prism", "slot", "sphere", "cone", "wedge"]);

/** Which size gets pushed/pulled into place after a shape is dropped (and from what fraction). */
function growSpec(n: SceneNode): { key: string; from: number; prefer: "top" | "side" } | null {
  const has = (k: string) => typeof n.params[k] === "number";
  if (!n.hole) {
    if (["box", "cylinder", "prism", "slot", "tube", "wedge", "profile", "cone"].includes(n.kind) && has("height")) return { key: "height", from: 0.25, prefer: "top" };
    if (["sphere", "torus"].includes(n.kind) && has("diameter")) return { key: "diameter", from: 0.45, prefer: "side" };
    return null;
  }
  if (has("diameter") && n.kind !== "torus") return { key: "diameter", from: 0.45, prefer: "side" };
  if (n.kind === "box" && has("width")) return { key: "width", from: 0.45, prefer: "side" };
  if (n.kind === "slot" && has("length")) return { key: "length", from: 0.5, prefer: "side" };
  return null;
}

export class ReplayDirector {
  private cursor = new AiCursor();
  private final: Doc;
  private stepsDone = 0;
  private stepsTotal = 1;
  private autoRotate: boolean;

  constructor(private host: ReplayHost, finalDoc: Doc, private ctl: ReplayControl) {
    this.final = finalDoc;
    this.autoRotate = host.vp.controls.autoRotate;
  }

  /**
   * Time scale for every gesture: 1 for a small design, shrinking for big ones (a yacht with a hundred steps plays
   * about 3× faster than a bracket), times the speed picked in the replay panel.
   */
  private pace = 1;
  private ms(v: number) { return v * this.pace / (this.ctl.speed || 1); }
  private wait(v: number) { return sleep(this.ms(v)); }
  private say(text: string) { return this.host.say(text, this.ms(1)); }

  private get vp() { return this.host.vp; }
  private get store() { return this.host.store; }

  private async gate() {
    while (this.ctl.paused && !this.ctl.stopped) await sleep(80);
  }

  private tick() {
    this.stepsDone++;
    this.host.progress(Math.min(1, this.stepsDone / this.stepsTotal));
  }

  /** Let the kernel catch up (bounded), then fade the glowing previews into the real solids. */
  private async settle(maxMs = 1800) {
    // Don't hold the show up for the kernel: ghosts stand in for anything still building and fade out when it's done.
    maxMs = this.ms(maxMs);
    const t0 = performance.now();
    await sleep(60);
    while (!this.host.kernelIdle() && performance.now() - t0 < maxMs && !this.ctl.skip && !this.ctl.stopped) await sleep(60);
    // Fade previews once the solids are in. If the kernel is still catching up (a big part, or the first build
    // after loading), keep them until it has, so there's never an empty gap where a part should be.
    if (this.host.kernelIdle()) void this.vp.features.fadeReplayGhosts(0);
    else void this.fadeWhenBuilt();
  }

  private fading = false;
  private async fadeWhenBuilt() {
    if (this.fading) return;
    this.fading = true;
    const t0 = performance.now();
    while (!this.host.kernelIdle() && performance.now() - t0 < 60000) await sleep(150);
    this.fading = false;
    void this.vp.features.fadeReplayGhosts(0);
  }

  private screenOf(p: THREE.Vector3): [number, number] {
    const el = this.vp.renderer.domElement;
    const r = el.getBoundingClientRect();
    const v = p.clone().project(this.vp.camera);
    return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height];
  }

  /** World-space anchor of a node: the top centre of its preview (or its origin). */
  private anchor(n: SceneNode): THREE.Vector3 {
    const m = worldMatrix(this.final.nodes, n.id);
    const g = previewGeometry(n);
    if (g) {
      g.computeBoundingBox();
      const b = g.boundingBox!.clone().applyMatrix4(m);
      g.dispose();
      const c = b.getCenter(new THREE.Vector3());
      return new THREE.Vector3(c.x, c.y, b.max.z);
    }
    return new THREE.Vector3().setFromMatrixPosition(m);
  }

  private countSteps(nodes: SceneNode[]): number {
    let n = 0;
    for (const t of nodes) {
      if (t.kind === "group") n += this.batches(t.children ?? []).reduce((a, b) => a + (b[0].kind === "group" ? this.countSteps([b[0]]) : 1), 0) + 1;
      else n++;
    }
    return n;
  }

  /** Group similar features (e.g. all bolt holes) in order of first appearance, even if interleaved. */
  /** Rough size of some nodes (volume of their estimated extent), for building big things first. */
  private sizeOf(nodes: SceneNode[]): number {
    const b = this.estimateBox(nodes);
    if (b.isEmpty()) return 0;
    const v = b.getSize(new THREE.Vector3());
    return Math.max(v.x, 0.01) * Math.max(v.y, 0.01) * Math.max(v.z, 0.01);
  }

  private batches(list: SceneNode[]): SceneNode[][] {
    const out: SceneNode[][] = [];
    const byKey = new Map<string, SceneNode[]>();
    for (const k of list) {
      if (k.kind === "group") { out.push([k]); continue; }
      const key = `${baseName(k.name)}|${k.hole}|${k.kind}`;
      const b = byKey.get(key);
      if (b) b.push(k);
      else { const nb = [k]; byKey.set(key, nb); out.push(nb); }
    }
    return out;
  }

  // ---------------------------------------------------------------- run

  async run(intro?: string) {
    const vp = this.vp;
    this.stepsTotal = this.countSteps(this.final.nodes) + 1;
    this.pace = Math.max(0.3, Math.min(0.8, 0.8 * Math.sqrt(24 / this.stepsTotal)));
    this.store.loadDoc({ version: 1, name: this.final.name, nodes: [] });
    this.startLively();
    // Stand-ins wear the finish their part has right now (grey while a part is being built up).
    this.vp.features.replayLook = (n) => {
      const top = this.final.nodes.find((t) => t.id === n.id || (t.children && findNode(t.children, n.id)));
      const now = top && this.store.doc.nodes.find((t) => t.id === top.id);
      const src = now ?? (top && top.kind !== "group" ? top : null);
      return src ? { material: src.material, color: src.color } : { material: "cast", color: DEFAULT_GREY };
    };
    // Frame where the finished design will be, so big designs (a 12 m yacht) start in view, not from inside them.
    this.vp.frameBox(this.estimateBox(), false, 1.25);
    await this.say(intro ?? `Let's build ${lower(this.final.name)}, one feature at a time.`);
    try {
      // Build like a person would: the biggest parts first (the body before the head, the hull before the fittings).
      const order = [...this.final.nodes].sort((a, b) => Number(a.hole) - Number(b.hole) || this.sizeOf([b]) - this.sizeOf([a]));
      for (const top of order) {
        await this.gate();
        if (this.ctl.stopped) break;
        if (this.ctl.skip) break;
        await this.buildTop(top);
      }
      if (this.ctl.skip) this.store.commit((d) => { d.nodes = this.final.nodes.map((n) => cloneNode(n)); d.name = this.final.name; });
      await this.settle(8000);
      await this.vp.features.fadeReplayGhosts();
      if (!this.ctl.stopped) await this.say("Done. Click any part, then click again to explore and edit its features.");
    } finally {
      this.vp.features.clearTrace();
      this.vp.features.replayLook = null;
      this.lively = false;
      vp.controls.autoRotate = this.autoRotate;
      this.cursor.remove();
      this.host.progress(1);
      // Show everything that was built (all of it after Skip; what's there after Stop).
      const started = this.final.nodes.filter((t) => this.store.doc.nodes.some((n) => n.id === t.id));
      this.vp.frameBox(this.estimateBox(started.length ? started : this.final.nodes), true, 1.3, 1100);
    }
  }

  private lively = false;

  /**
   * Keep the view alive while building: a slow drift around the part with a gentle tilt and a slight
   * breathing zoom, like a turntable product shot. Small increments, so reframing still works on top.
   */
  private startLively() {
    this.lively = true;
    const vp = this.vp;
    const t0 = performance.now();
    let last = t0;
    const loop = () => {
      if (!this.lively) return;
      const now = performance.now();
      const dt = Math.min(0.05, (now - last) / 1000), t = (now - t0) / 1000;
      last = now;
      if (!this.ctl.paused) {
        const off = vp.camera.position.clone().sub(vp.controls.target);
        const r = off.length();
        let phi = Math.acos(Math.max(-1, Math.min(1, off.z / r)));
        let theta = Math.atan2(off.y, off.x);
        theta += (0.11 + 0.07 * Math.sin(t * 0.4)) * dt;
        phi = Math.max(0.45, Math.min(1.3, phi + 0.045 * Math.cos(t * 0.55) * dt));
        const rr = r * (1 + 0.02 * Math.cos(t * 0.35) * dt);
        off.set(rr * Math.sin(phi) * Math.cos(theta), rr * Math.sin(phi) * Math.sin(theta), rr * Math.cos(phi));
        vp.camera.position.copy(vp.controls.target).add(off);
        vp.invalidate();
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /** A quick estimate of the finished design's extent (no kernel needed): shape previews, loft sections, paths. */
  private estimateBox(nodes: SceneNode[] = this.final.nodes): THREE.Box3 {
    const box = new THREE.Box3();
    const walk = (list: SceneNode[]) => {
      for (const n of list) {
        if (n.children) { walk(n.children); continue; }
        if (n.hole || !n.visible) continue;
        const local = new THREE.Box3();
        if (n.kind === "loft" && n.sections) for (const q of n.sections) { local.expandByPoint(new THREE.Vector3(q.cx - q.rx, q.cy - q.ry, q.z)); local.expandByPoint(new THREE.Vector3(q.cx + q.rx, q.cy + q.ry, q.z)); }
        else if (n.kind === "pipe" && n.path) for (const p of n.path) local.expandByPoint(new THREE.Vector3(...p));
        else { const g = previewGeometry(n); if (g) { g.computeBoundingBox(); local.copy(g.boundingBox!); g.dispose(); } }
        if (!local.isEmpty()) box.union(local.applyMatrix4(worldMatrix(this.final.nodes, n.id)));
      }
    };
    walk(nodes);
    return box;
  }

  /**
   * Before building something, glide the camera so both what's built and where the new part will go are in
   * view (so nothing is built off-screen). Skips tiny adjustments to keep the view calm.
   */
  private async prepareView(nodes: SceneNode[], force = false) {
    if (this.ctl.skip || this.ctl.stopped) return;
    // Everything started so far (as it will be when finished) plus what's about to be built. Based on the design,
    // not on what the kernel has finished, so the view grows steadily instead of jumping in and out.
    const started = this.final.nodes.filter((t) => this.store.doc.nodes.some((n) => n.id === t.id));
    const box = this.estimateBox([...started, ...nodes]);
    if (box.isEmpty()) return;
    const cam = this.vp.camera.position, tgt = this.vp.controls.target;
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 5);
    const center = box.getCenter(new THREE.Vector3());
    const dist = cam.distanceTo(tgt);
    const v = center.clone().project(this.vp.camera);
    const fit = this.vp.fitDistance(radius) * 1.3;
    if (!force && Math.hypot(v.x, v.y) < 0.3 && dist > fit * 0.8 && dist < fit * 1.8) return;
    this.vp.frameBox(box, true, 1.3, Math.max(450, this.ms(1100)));
    await this.wait(500);
  }

  private frameFinal(animate: boolean, onlyIfNeeded = false) {
    if (!animate) { this.vp.frameBox(this.estimateBox(), false, 1.25); return; }
    void this.prepareView([], !onlyIfNeeded);
  }

  /** A top-level part: groups are started with their first feature, then built up; then the finish. */
  private async buildTop(top: SceneNode) {
    await this.prepareView(top.kind === "group" ? (top.children ?? []).slice(0, 1) : [top]);
    const heavy = (top.children?.length ?? 0) > 16;
    if (top.kind !== "group") {
      await this.addFeature(top, null, heavy);
      this.tick();
      this.frameFinal(true, true);
      return;
    }
    const shell = cloneNode(top);
    shell.children = [];
    const finalLook = { material: top.material, color: top.color };
    shell.material = "cast";
    shell.color = DEFAULT_GREY;
    this.store.commit((d) => d.nodes.push(shell));
    // Fine detail made of many tiny pieces (a printed face, lettering…) goes on in one step.
    const kids = top.children ?? [];
    const decorative = kids.length > 16 && kids.every((k) => ["sphere", "profile"].includes(k.kind) && !k.hole);
    if (decorative) {
      await this.say(`${/face/i.test(top.name) ? "Printing the face: eyes, brows and smile" : `Adding the ${lower(top.name)} (${kids.length} details)`}.`);
      this.store.commit((d) => { const g = d.nodes.find((x) => x.id === top.id); if (g) { g.children = kids.map((k) => cloneNode(k)); g.material = finalLook.material; g.color = finalLook.color; } });
      for (const k of kids) this.vp.features.addReplayGhost(k, worldMatrix(this.final.nodes, k.id));
      await this.settle();
      this.tick();
      return;
    }
    // Within a part: solid shapes before holes, and the largest first, so each part takes shape before it's cut.
    const bs = this.batches(kids).sort((a, b) => Number(a[0].hole) - Number(b[0].hole) || this.sizeOf(b) - this.sizeOf(a));
    for (let i = 0; i < bs.length; i++) {
      await this.gate();
      if (this.ctl.stopped || this.ctl.skip) return;
      await this.addBatch(bs[i], top.id, i === 0, heavy);
      this.tick();
      this.frameFinal(true, i > 0);
    }
    if (finalLook.material !== "cast" || finalLook.color !== DEFAULT_GREY) await this.applyFinish(top, finalLook.material, finalLook.color);
    this.tick();
  }

  private async addBatch(batch: SceneNode[], parentId: string, first: boolean, heavy: boolean) {
    await this.prepareView(batch);
    if (batch.length > 1 && batch.every((n) => n.linkId && n.linkId === batch[0].linkId) && !this.linkedSource(batch[0])) {
      const n0 = batch[0];
      const nm = baseName(n0.name) || n0.name;
      const pl = /[sxz]$|ch$|sh$/i.test(nm) ? nm + "es" : nm + "s";
      await this.say(`${n0.hole ? "Cutting" : "Adding"} ${batch.length} ${lower(pl)}: one by hand, then linked copies.`);
      await this.addFeature(n0, parentId, heavy);
      const built = findNode(this.store.doc.nodes, n0.id) ?? n0;
      await this.copyFeatures(built, batch.slice(1), parentId, heavy);
      await this.settle();
      return;
    }
    const n0 = batch[0];
    const name = baseName(n0.name) || n0.name;
    if (n0.kind === "group") {
      await this.say(`Building the ${lower(n0.name)}.`);
      await this.buildNested(n0, parentId);
      return;
    }
    if (batch.length === 1) {
      await this.say(first ? `Starting with the ${lower(n0.name)}.` : `${n0.hole ? "Cutting the" : "Adding the"} ${lower(n0.name)}.`);
      await this.addFeature(n0, parentId, heavy);
      return;
    }
    const plural = batch.length > 1 ? (/[sxz]$|ch$|sh$/i.test(name) ? name + "es" : name + "s") : name;
    await this.say(`${n0.hole ? "Cutting" : "Adding"} ${batch.length} ${lower(plural)}.`);
    // The first one is placed and sized by hand. Linked repeats of it are then copied (Copy & link / Mirror & link);
    // anything else in the batch follows quickly, then any remainder appears at once.
    await this.addFeature(n0, parentId, heavy);
    const built = findNode(this.store.doc.nodes, n0.id) ?? n0;
    const twins = n0.linkId ? batch.slice(1).filter((n) => n.linkId === n0.linkId) : [];
    if (twins.length) await this.copyFeatures(built, twins, parentId, heavy);
    batch = batch.filter((n, i) => i === 0 || !twins.includes(n));
    const quick = heavy ? [] : batch.slice(1, 6);
    for (const n of quick) {
      if (this.ctl.skip || this.ctl.stopped) return;
      const src = this.linkedSource(n);
      if (src) await this.copyFeatures(src, [n], parentId, heavy);
      else await this.dropFromCatalog(n, parentId, 230, true);
    }
    const rest = batch.slice(1 + quick.length);
    if (rest.length) {
      this.store.commit((d) => {
        const p = findNode(d.nodes, parentId);
        if (p) p.children!.push(...rest.map((r) => cloneNode(r)));
      });
      for (const r of rest) this.vp.features.addReplayGhost(r, worldMatrix(this.final.nodes, r.id));
    }
    await this.settle();
  }

  private async buildNested(g: SceneNode, parentId: string) {
    const shell = cloneNode(g);
    shell.children = [];
    this.store.commit((d) => { const p = findNode(d.nodes, parentId); if (p) p.children!.push(shell); });
    for (const b of this.batches(g.children ?? [])) {
      if (this.ctl.skip || this.ctl.stopped) return;
      if (b[0].kind === "group") await this.buildNested(b[0], g.id);
      else for (const n of b) await this.addFeature(n, g.id, true);
    }
  }

  /** A linked twin of `n` that's already in the design (so `n` should be copied from it, not rebuilt). */
  private linkedSource(n: SceneNode): SceneNode | null {
    if (!n.linkId) return null;
    let found: SceneNode | null = null;
    const walk = (list: SceneNode[]) => {
      for (const x of list) {
        if (found) return;
        if (x.linkId === n.linkId && x.id !== n.id) found = x;
        else if (x.children) walk(x.children);
      }
    };
    walk(this.store.doc.nodes);
    return found;
  }

  /**
   * Make linked copies of `src` the way a person would: right-click it, choose Copy & link (or Mirror & link),
   * and the copies glide from the original into their places.
   */
  private async copyFeatures(src: SceneNode, copies: SceneNode[], parentId: string | null, heavy: boolean) {
    const commit = () => this.store.commit((d) => {
      const list = parentId ? findNode(d.nodes, parentId)?.children : d.nodes;
      if (list) list.push(...copies.map((c) => cloneNode(c)));
    });
    // The copy gesture is cheap, so it plays even in big assemblies; only very large sets appear at once.
    void heavy;
    if (copies.length > 40 || this.ctl.skip || this.ctl.stopped) {
      commit();
      for (const c of copies) this.vp.features.addReplayGhost(c, worldMatrix(this.final.nodes, c.id));
      return;
    }
    const srcWorld = worldMatrix(this.store.doc.nodes, src.id);
    const geo = previewGeometry(src) ?? this.vp.entryGeometry(src.id)?.clone() ?? null;
    const mid = new THREE.Vector3();
    if (geo) { geo.computeBoundingBox(); geo.boundingBox!.getCenter(mid); }
    const at = mid.clone().applyMatrix4(srcWorld);
    const mirrored = copies.every((c) => !!c.mirror !== !!src.mirror);
    // Which axis the mirror goes across: the one the copy moved furthest along.
    const to = worldMatrix(this.final.nodes, copies[0].id);
    const d = mid.clone().applyMatrix4(to).sub(at);
    const axis = Math.abs(d.x) >= Math.abs(d.y) && Math.abs(d.x) >= Math.abs(d.z) ? 0 : Math.abs(d.y) >= Math.abs(d.z) ? 1 : 2;

    // Right-click the original and pick the command from the real menu.
    this.store.select([src.id]);
    const [sx, sy] = this.screenOf(at);
    await this.cursor.moveTo(sx, sy, this.ms(380), this.ctl);
    this.cursor.click();
    this.host.openContextMenu(sx + 6, sy + 6);
    await this.wait(280);
    const rows = [...document.querySelectorAll<HTMLElement>(".ctx-menu .ctx-row")];
    const row = rows.find((r) => r.querySelector(".ctx-label")?.textContent === (mirrored ? "Mirror & link" : "Copy & link"));
    if (row) {
      const target = mirrored ? row.querySelectorAll<HTMLElement>(".ctx-chip")[axis] ?? row : row;
      const [mx, my] = centre(target);
      await this.cursor.moveTo(mx, my, this.ms(320), this.ctl);
      target.classList.add("ai-hover");
      await this.wait(240);
      this.cursor.click();
      await this.wait(120);
    }
    closeMenu();
    if (geo) {
      // Copies fan out from the original, a little staggered, then settle into the real solids.
      await Promise.all(copies.map((c, i) => this.vp.features.glideGhost(geo, srcWorld, worldMatrix(this.final.nodes, c.id), c, this.ms(520), this.ms(i * Math.max(40, 260 / copies.length)))));
    }
    commit();
    this.store.select([]);
    await this.settle(1500);
  }

  /** Add one feature with the most fitting tool. */
  private async addFeature(n: SceneNode, parentId: string | null, heavy: boolean) {
    if (this.ctl.skip || this.ctl.stopped) return;
    // Repeats are made the CAD way: copy & link the one already built.
    const src = this.linkedSource(n);
    if (src) return this.copyFeatures(src, [n], parentId, heavy);
    // Traced sketches for real outlines; simple round bars (a single circle) just appear.
    const outline = n.kind === "profile" && n.sketch && n.sketch.length >= 3;
    if (outline && !heavy) return this.sketchAndExtrude(n, parentId);
    if (n.kind === "loft") return this.loftFeature(n, parentId, heavy);
    const inCatalog = n.hole ? CATALOG_HOLE.has(n.kind) : CATALOG_SOLID.has(n.kind);
    if (inCatalog && !heavy) return this.dropFromCatalog(n, parentId, 480, false);
    // Anything else appears as a glowing preview that settles into the solid.
    this.commitNode(n, parentId);
    this.vp.features.addReplayGhost(n, worldMatrix(this.final.nodes, n.id));
    await this.wait(heavy ? 140 : 380);
    if (!heavy) await this.settle(1500);
  }

  private commitNode(n: SceneNode, parentId: string | null, params?: Record<string, number>, withEdges = true) {
    const c = cloneNode(n);
    if (params) Object.assign(c.params, params);
    if (!withEdges) c.edge = { ...c.edge, type: "none" };
    this.store.commit((d) => {
      if (!parentId) d.nodes.push(c);
      else { const p = findNode(d.nodes, parentId); if (p) p.children!.push(c); }
    });
  }

  /** Drag the shape from the catalog onto the part, then push/pull it to size (and round its edges). */
  private async dropFromCatalog(n: SceneNode, parentId: string | null, ms: number, quick: boolean) {
    const host = this.host;
    host.ensureCatalogVisible(n.kind, n.hole);
    const btn = host.catalogButton(n.kind, n.hole);
    const world = worldMatrix(this.final.nodes, n.id);
    const grow = quick ? null : growSpec(n);
    const startParams = grow ? { [grow.key]: Math.max(0.5, Math.round(n.params[grow.key] * grow.from * 100) / 100) } : undefined;
    if (btn) {
      const [bx, by] = centre(btn);
      await this.cursor.moveTo(bx, by, this.ms(quick ? ms * 0.6 : ms), this.ctl);
      btn.classList.add("ai-pressed");
      this.cursor.press(true);
      await this.wait(quick ? 40 : 90);
      // Drag chip + 3D ghost follow the cursor to the drop point
      const chip = document.createElement("div");
      chip.className = "drag-chip ai";
      chip.innerHTML = btn.querySelector(".cat-icon")?.outerHTML + `<span>${btn.querySelector(".cat-label")?.textContent ?? KINDS[n.kind].label}</span>`;
      document.body.appendChild(chip);
      const ghostNode = { ...n, params: { ...n.params, ...startParams } };
      const target = this.screenOf(this.anchor(n));
      const t0 = performance.now(), x0 = this.cursor.x, y0 = this.cursor.y;
      const dur = this.ms(quick ? ms : ms * 1.1);
      for (;;) {
        const k = Math.min(1, (performance.now() - t0) / dur), e = ease(k);
        const x = x0 + (target[0] - x0) * e, y = y0 + (target[1] - y0) * e - Math.sin(Math.PI * e) * 60;
        this.cursor.set(x, y);
        chip.style.transform = `translate(${x + 12}px, ${y + 12}px)`;
        if (k > 0.55) this.vp.features.showDropGhost(ghostNode, world);
        if (k >= 1 || this.ctl.skip || this.ctl.stopped) break;
        await new Promise((r) => requestAnimationFrame(r));
      }
      chip.remove();
      btn.classList.remove("ai-pressed");
      this.cursor.press(false);
      this.cursor.click();
      this.vp.features.showDropGhost(null);
    }
    this.commitNode(n, parentId, startParams, false);
    this.vp.features.addReplayGhost({ ...n, params: { ...n.params, ...startParams } }, world);
    if (grow && !this.ctl.skip && !this.ctl.stopped) {
      this.store.select([n.id]);
      await this.wait(120);
      const pos = this.vp.features.handlePosition(grow.key, grow.prefer);
      if (pos) {
        await this.cursor.moveTo(pos[0], pos[1], this.ms(260), this.ctl);
        this.cursor.press(true);
        await this.vp.features.scriptedPushPull(grow.key, n.params[grow.key], this.ms(600), (x, y) => this.cursor.set(x, y), grow.prefer);
        this.cursor.press(false);
      } else {
        this.store.commit((d) => { const m = findNode(d.nodes, n.id); if (m) m.params[grow.key] = n.params[grow.key]; });
      }
    }
    if (n.edge.type !== "none" && !this.ctl.skip && !this.ctl.stopped) {
      await this.say(`${n.edge.type === "fillet" ? "Rounding" : "Chamfering"} the ${n.edge.which === "all" ? "" : n.edge.which + " "}edges (${n.edge.size} mm).`);
      this.store.commit((d) => { const m = findNode(d.nodes, n.id); if (m) m.edge = { ...n.edge }; });
    }
    this.store.select([]);
    await this.settle(quick ? 400 : 1800);
  }

  /** Trace the sketch profile on its plane, then pull it up to height. */
  private async sketchAndExtrude(n: SceneNode, parentId: string | null) {
    const m = worldMatrix(this.final.nodes, n.id);
    const loops = (n.sketch ?? []).map((e) => entityPolyline(e).map(([x, y]) => new THREE.Vector3(x, y, 0).applyMatrix4(m)));
    await this.say(`Sketching the ${lower(n.name)} outline.`);
    const first = loops[0]?.[0];
    if (first) { const [x, y] = this.screenOf(first); await this.cursor.moveTo(x, y, this.ms(500), this.ctl); }
    this.cursor.press(true);
    const ms = Math.min(1800, 350 + loops.length * 40);
    await this.vp.features.trace(loops, this.ctl.skip ? 1 : this.ms(ms), (p) => { const [x, y] = this.screenOf(p); this.cursor.set(x, y); });
    this.cursor.press(false);
    const h = n.params.height ?? 10;
    this.commitNode(n, parentId, { height: Math.max(0.3, h * 0.15) });
    this.vp.features.clearTrace();
    this.vp.features.addReplayGhost(n, m);
    this.store.select([n.id]);
    await this.wait(120);
    const pos = this.vp.features.handlePosition("height", "top");
    if (pos && !this.ctl.skip) {
      await this.say(`Extruding it ${h} mm.`);
      await this.cursor.moveTo(pos[0], pos[1], this.ms(260), this.ctl);
      this.cursor.press(true);
      await this.vp.features.scriptedPushPull("height", h, this.ms(600), (x, y) => this.cursor.set(x, y), "top");
      this.cursor.press(false);
    } else {
      this.store.commit((d) => { const k = findNode(d.nodes, n.id); if (k) k.params.height = h; });
    }
    this.store.select([]);
    await this.settle();
  }

  /** Draw each loft section in space, then skin the surface through them. */
  private async loftFeature(n: SceneNode, parentId: string | null, heavy: boolean) {
    const m = worldMatrix(this.final.nodes, n.id);
    const loops = (n.sections ?? []).map((s) => {
      const pts = sectionPoints(s, 36).map(([x, y]) => new THREE.Vector3(x, y, s.z).applyMatrix4(m));
      pts.push(pts[0].clone());
      return pts;
    });
    if (!heavy) await this.say(`Lofting the ${lower(n.name)} through ${loops.length} sections.`);
    const [x, y] = this.screenOf(loops[0][0]);
    await this.cursor.moveTo(x, y, this.ms(heavy ? 250 : 450), this.ctl);
    await this.vp.features.trace(loops, this.ctl.skip ? 1 : this.ms(heavy ? 320 : 750), (p) => { const [sx, sy] = this.screenOf(p); this.cursor.set(sx, sy); });
    this.commitNode(n, parentId);
    this.vp.features.addReplayGhost(n, m);
    await this.wait(heavy ? 150 : 350);
    this.vp.features.clearTrace();
    if (!heavy) await this.settle(3000);
  }

  /** Open Materials, drag the finish onto the part. */
  private async applyFinish(top: SceneNode, material: MaterialId, color: string) {
    await this.say(`Finishing it in ${lower(MATERIALS[material].label)}.`);
    this.host.ensureMaterialsOpen();
    await this.wait(160);
    const btn = this.host.materialButton(material);
    if (btn && !this.ctl.skip) {
      btn.scrollIntoView({ block: "nearest" });
      const [bx, by] = centre(btn);
      await this.cursor.moveTo(bx, by, this.ms(600), this.ctl);
      this.cursor.press(true);
      btn.classList.add("ai-pressed");
      const chip = document.createElement("div");
      chip.className = "drag-chip ai";
      chip.innerHTML = (btn.querySelector("img")?.outerHTML ?? "") + `<span>${MATERIALS[material].label}</span>`;
      chip.querySelector("img")?.classList.add("chip-mat");
      document.body.appendChild(chip);
      const [tx, ty] = this.screenOf(this.anchor(top.children?.[0] ?? top));
      const t0 = performance.now(), x0 = this.cursor.x, y0 = this.cursor.y;
      for (;;) {
        const k = Math.min(1, (performance.now() - t0) / this.ms(600)), e = ease(k);
        const x = x0 + (tx - x0) * e, y = y0 + (ty - y0) * e - Math.sin(Math.PI * e) * 50;
        this.cursor.set(x, y);
        chip.style.transform = `translate(${x + 12}px, ${y + 12}px)`;
        if (k > 0.6) this.vp.setDropTarget(top.id);
        if (k >= 1 || this.ctl.skip) break;
        await new Promise((r) => requestAnimationFrame(r));
      }
      chip.remove();
      btn.classList.remove("ai-pressed");
      this.cursor.press(false);
      this.cursor.click();
      this.vp.setDropTarget(null);
    }
    this.store.commit((d) => { const g = d.nodes.find((x) => x.id === top.id); if (g) { g.material = material; g.color = color; } });
    await this.wait(250);
  }
}

export function localOf(n: SceneNode) {
  return localMatrix(n);
}
