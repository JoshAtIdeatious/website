import * as THREE from "three";
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from "three-mesh-bvh";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import type { Doc, SceneNode, Vec3 } from "../model.ts";
import { findNode, geometryKey } from "../model.ts";
import { FeatureTool } from "./features.ts";
import { SnapMarker, SnapSet } from "./snap.ts";
import type { SnapHit } from "./snap.ts";
import { localMatrix, parentWorldMatrix, pathTo, toLocal, worldMatrix } from "./xform.ts";
import { previewGeometry } from "./preview.ts";
import type { MeshData } from "../kernel/build.ts";
import { edgeMaterial, edgeMaterialFor, edgeMaterialHole, setMaxAnisotropy, setTextureListener, studioEnvironment, surfaceMaterial } from "./materials.ts";
import type { EnvPreset } from "./materials.ts";
import { Grid } from "./grid.ts";
import { decodeMesh } from "../io/meshcodec.ts";
import { SketchTool } from "./sketch.ts";
import type { SketchResult } from "./sketch.ts";

// Fast ray tests (picking, snapping, hidden-point checks) on dense meshes: a bounding-volume tree per geometry.
(THREE.BufferGeometry.prototype as any).computeBoundsTree = computeBoundsTree;
(THREE.BufferGeometry.prototype as any).disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const DEG = Math.PI / 180;
/** Camera azimuth of the default view; the lamp is designed to look right from here. */
const HOME_AZIMUTH = Math.atan2(-190, 140);

interface Entry {
  root: THREE.Group;
  mesh: THREE.Mesh;
  edges: THREE.LineSegments;
  key: string | null; // geometry key currently displayed
  /** Key of the quick stand-in shape shown while the exact solid is being rebuilt (simple shapes only). */
  tempKey?: string | null;
  error?: string;
  snapSrc: { lines: Float32Array; groups: Uint32Array | null } | null;
}

/** Where a shape dragged in from the catalog would land. */
export interface DropPlacement {
  targetId: string | null; // top-level part it lands on, or null for the ground
  world: THREE.Matrix4;
  params: Record<string, number>; // e.g. through-hole depth
}

export interface ViewportEvents {
  onPick: (id: string | null, additive: boolean) => void;
  onTransformPreview: (updates: { id: string; position: Vec3; rotation: Vec3 }[]) => void;
  onTransformCommit: () => void;
  onSketchDone: (result: SketchResult) => void;
  onSketchCancel: () => void;
  onSketchChanged: () => void;
  onEditSketch: (id: string) => void;
  onContextMenu: (x: number, y: number, id: string | null) => void;
  onHover: (info: string) => void;
  onFeaturePreview: (id: string, params: Record<string, number>, position: Vec3) => void;
  onFeatureCommit: () => void;
  /** While a part is dragged out of the view: true if it's over somewhere that takes it (the catalog). On drop the move is cancelled. */
  onSlideOutside?: (id: string, ev: PointerEvent, drop: boolean) => boolean;
  onTransformCancel?: () => void;
}

export type GizmoMode = "translate" | "rotate";

const refMats = {
  plane: new THREE.MeshBasicMaterial({ color: "#5b8cff", transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }),
  planeSel: new THREE.MeshBasicMaterial({ color: "#5b8cff", transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false }),
  curve: new THREE.MeshStandardMaterial({ color: "#ff8a1f", roughness: 0.4, emissive: "#ff8a1f", emissiveIntensity: 0.35 }),
  curveSel: new THREE.MeshStandardMaterial({ color: "#ffb347", roughness: 0.4, emissive: "#ff8a1f", emissiveIntensity: 0.7 }),
};
function refMaterial(kind: string, selected: boolean): THREE.Material {
  return kind === "plane" ? (selected ? refMats.planeSel : refMats.plane) : (selected ? refMats.curveSel : refMats.curve);
}
const refEdgeMaterial = new THREE.LineBasicMaterial({ color: "#5b8cff", transparent: true, opacity: 0.8 });

/** An advanced tool (plane, 3D curve, sweep, loft…) that takes over clicks and hovering while it's active. */
export interface ActiveTool {
  click(ev: MouseEvent): boolean;
  move?(ev: PointerEvent): void;
  dblclick?(): boolean;
}

const REF_KINDS = new Set(["plane", "curve"]);

export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  tool: ActiveTool | null = null;
  readonly overlay = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private gizmo: TransformControls;
  private pivot = new THREE.Object3D();
  private composer: EffectComposer;
  private gtao: GTAOPass;
  private grid = new Grid();
  private shadowCatcher: THREE.Mesh;
  private sun: THREE.DirectionalLight;
  private fill!: THREE.DirectionalLight;
  private rim!: THREE.DirectionalLight;
  private entries = new Map<string, Entry>();
  private needsRender = true;
  private selection: string[] = [];
  private doc: Doc | null = null;
  private raycaster = new THREE.Raycaster();
  private down: { x: number; y: number; t: number } | null = null;
  private dragStart: { id: string; matrix: THREE.Matrix4; parentInv: THREE.Matrix4 }[] = [];
  readonly features: FeatureTool;
  private snapSet: SnapSet | null = null;
  private marker: SnapMarker;
  private lastPointer = { x: 0, y: 0, alt: false };
  private dropTarget: string | null = null;
  objectSnap = true;
  lightFollowsView = true;
  private lightCenter = new THREE.Vector3();
  private lightRadius = 50;
  private pill!: HTMLDivElement;
  private pillAnchor: THREE.Vector3 | null = null;
  private gizmoShown = false;
  private lastSelKey = "";
  /** Grab-and-slide of the selected part/feature in its own plane. */
  private slide: {
    id: string; pointerId: number; plane: THREE.Plane; grab: THREE.Vector3; origin: THREE.Vector3; normal: THREE.Vector3;
    world: THREE.Matrix4; parentInv: THREE.Matrix4; moved: boolean; downX: number; downY: number; shift: boolean;
  } | null = null;
  private pivotStart = new THREE.Matrix4();
  private hemi!: THREE.HemisphereLight;
  private designBg: THREE.Texture;
  private photoBg: THREE.Texture;
  private photoBgs: Record<EnvPreset, THREE.Texture> = {} as Record<EnvPreset, THREE.Texture>;
  private envs = new Map<EnvPreset, THREE.Texture>();
  envPreset: EnvPreset = "studio";
  /** Show the environment itself behind the design in Photo view (so glass has something to refract). */
  envBackdrop = false;
  readonly sketch: SketchTool;

  snap = 1;
  rotateSnap = 15;
  showEdges = true;
  photoMode = false;
  gizmoMode: GizmoMode = "translate";

  constructor(private host: HTMLElement, private events: ViewportEvents) {
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    // Shadows are redrawn by draw(): every frame when still, every few frames while the view moves.
    r.shadowMap.autoUpdate = false;
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1.0;
    host.appendChild(r.domElement);
    r.domElement.classList.add("viewport-canvas");

    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    const cam = (this.camera = new THREE.PerspectiveCamera(32, 1, 0.5, 50000));
    cam.up.set(0, 0, 1);
    cam.position.set(140, -190, 130);

    this.scene.environment = studioEnvironment(r);
    setMaxAnisotropy(r.capabilities.getMaxAnisotropy());
    setTextureListener(() => this.invalidate());
    this.scene.environmentIntensity = 1.0;
    // Pre-toned: this is how #f4f6f9 → #d9dee6 looked through the old tone-mapping pass
    this.designBg = gradientTexture("#e9ebee", "#d3d9e1");
    // Photo view keeps a soft light-grey studio backdrop whatever the lighting: the environment only changes what
    // shiny surfaces reflect (like a product shot on white).
    this.photoBg = gradientTexture("#f7f8fa", "#c9cdd3");
    this.photoBgs = { studio: this.photoBg, dark: this.photoBg, outdoor: this.photoBg };
    this.envs.set("studio", this.scene.environment!);
    this.scene.background = this.designBg;

    // Real lights that match the studio environment: warm key (casts the soft shadow), cool fill, bright rim.
    const hemi = (this.hemi = new THREE.HemisphereLight("#ffffff", "#c4cad4", 0.5));
    hemi.position.set(0, 0, 1);
    this.scene.add(hemi);
    this.fill = new THREE.DirectionalLight("#dbe6ff", 0.5);
    this.rim = new THREE.DirectionalLight("#ffffff", 0.9);
    this.scene.add(this.fill, this.fill.target, this.rim, this.rim.target);
    const sun = (this.sun = new THREE.DirectionalLight("#fff4e8", 2.3));
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.4;
    sun.shadow.radius = 4;
    this.scene.add(sun, sun.target);

    this.shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.26, depthWrite: false }));
    this.shadowCatcher.receiveShadow = true;
    this.shadowCatcher.renderOrder = -2;
    this.shadowCatcher.position.z = -0.02;
    this.scene.add(this.shadowCatcher, this.grid);

    const controls = (this.controls = new OrbitControls(cam, r.domElement));
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.screenSpacePanning = true;
    controls.zoomToCursor = true;
    // Left or middle drag turns the view (as in most CAD programs); with Shift, Ctrl or ⌘ held, or the right button, it pans
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };
    controls.target.set(0, 0, 10);
    // Turning the view is done here (bindOrbit) so it can carry on right over the top and underneath;
    // OrbitControls stops dead at straight above and straight below. It still does zoom and pan.
    controls.enableRotate = false;
    this.bindOrbit(r.domElement);
    controls.addEventListener("change", () => { this.lastViewMove = performance.now(); this.invalidate(); });
    controls.addEventListener("start", () => this.interactionStart());
    controls.addEventListener("end", () => this.interactionEnd());
    // OrbitControls never says "end" for a cancelled touch
    r.domElement.addEventListener("pointercancel", () => { if (this.orbiting) this.interactionEnd(); });

    const gizmo = (this.gizmo = new TransformControls(cam, r.domElement));
    gizmo.setSize(0.62);
    this.overlay.add(gizmo.getHelper());
    this.overlay.add(this.pivot);
    gizmo.addEventListener("dragging-changed", (e: any) => {
      controls.enabled = !e.value;
      if (e.value) this.beginDrag();
      else { this.settleSoon(); this.events.onTransformCommit(); }
    });
    gizmo.addEventListener("objectChange", () => this.onGizmoChange());
    gizmo.addEventListener("change", () => this.invalidate());

    this.marker = new SnapMarker(host);
    this.features = new FeatureTool(
      {
        overlay: this.overlay,
        scene: this.scene,
        camera: cam,
        canvas: r.domElement,
        raycaster: this.raycaster,
        snap: () => this.snap,
        invalidate: () => this.invalidate(),
        setOrbit: (on) => { controls.enabled = on; },
        beginSnap: (ex) => this.beginSnap(ex),
        snapAt: (ev) => this.snapAt(ev),
        endSnap: () => this.endSnap(),
      },
      {
        preview: (id, params, position) => this.events.onFeaturePreview(id, params, position),
        commit: () => this.events.onFeatureCommit(),
      },
    );
    // Capture phase on the host runs before OrbitControls/TransformControls see the event,
    // so grabbing a push/pull handle never starts an orbit or a gizmo drag.
    host.addEventListener("pointerdown", (ev) => {
      if (this.sketch.active) {
        if (ev.target === r.domElement && this.sketch.pointerDown(ev)) { ev.stopPropagation(); ev.preventDefault(); }
        return;
      }
      if (ev.target !== r.domElement) return;
      if (this.tool) return; // while a tool is open, dragging orbits instead of moving parts
      const axis = this.gizmo.object ? (this.gizmo as any).axis as string | null : null;
      // The centre of the Move tool drags the shape freely across its ground / face, with snapping.
      if (axis === "XYZ" && this.gizmoMode === "translate") {
        if (this.beginSlide(ev, true)) { ev.stopPropagation(); ev.preventDefault(); }
        return;
      }
      if (axis) return; // the move/rotate arrows take it
      if (this.beginSlide(ev)) { ev.stopPropagation(); ev.preventDefault(); }
    }, true);
    host.addEventListener("pointermove", (ev) => {
      this.lastPointer = { x: ev.clientX, y: ev.clientY, alt: ev.altKey };
      if (this.sketch.active) { if (ev.target === r.domElement) this.sketch.pointerMove(ev); return; }
      if (this.tool?.move && ev.target === r.domElement) this.tool.move(ev);
      if (this.slide) { this.moveSlide(ev); ev.stopPropagation(); return; }
      if (ev.buttons || this.interacting || ev.target !== r.domElement) return; // orbiting: no hover picking
      this.hoverEv = ev;
      if (!this.hoverFrame) this.hoverFrame = requestAnimationFrame(() => {
        this.hoverFrame = 0;
        const e = this.hoverEv;
        this.hoverEv = null;
        if (e && !this.gizmo.dragging && !this.sketch.active && !this.features.dragging) this.hoverCursor(e);
      });
    }, true);
    host.addEventListener("pointerup", (ev) => {
      if (this.sketch.active && this.sketch.pointerUp(ev)) { ev.stopPropagation(); this.down = null; return; }
      if (this.slide) { this.endSlide(ev); ev.stopPropagation(); this.down = null; }
    }, true);

    // Floating Move / Rotate pill above the selection. The arrows only appear when you ask for them,
    // so they never get in the way of the push/pull handles.
    this.pill = document.createElement("div");
    this.pill.className = "move-pill";
    const pillBtn = (mode: GizmoMode, label: string, svg: string) => {
      const b = document.createElement("button");
      b.dataset.mode = mode;
      b.title = mode === "translate" ? "Move with arrows (W)" : "Rotate (E)";
      b.innerHTML = svg + (label ? `<span>${label}</span>` : "");
      let dragged = false;
      b.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        dragged = false;
        if (mode !== "translate" || e.button !== 0) return;
        // Dragging the Move button slides the selection across its surface (a hole across the face it's on),
        // just like dragging the part or feature itself. A plain click still toggles the move arrows.
        const x0 = e.clientX, y0 = e.clientY;
        const move = (ev: PointerEvent) => {
          if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
          window.removeEventListener("pointermove", move, true);
          window.removeEventListener("pointerup", up, true);
          if (this.beginSlide(ev, "anchor")) { dragged = true; this.slide!.downX = x0 - 10; this.moveSlide(ev); }
        };
        const up = () => { window.removeEventListener("pointermove", move, true); window.removeEventListener("pointerup", up, true); };
        window.addEventListener("pointermove", move, true);
        window.addEventListener("pointerup", up, true);
      });
      b.addEventListener("click", () => { if (dragged) { dragged = false; return; } this.toggleGizmo(mode); });
      return b;
    };
    this.pill.append(
      pillBtn("translate", "Move", `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M3 12h18M12 3 9.5 5.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5"/></svg>`),
      pillBtn("rotate", "", `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>`),
    );
    host.appendChild(this.pill);

    // Post-processing: scene, ambient occlusion (photo mode), overlay (gizmo/sketch), tone mapping.
    const size = new THREE.Vector2(1, 1);
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(r, rt);
    this.composer.addPass(new RenderPass(this.scene, cam));
    this.gtao = new GTAOPass(this.scene, cam, 1, 1);
    this.gtao.updateGtaoMaterial({ radius: 6, distanceExponent: 1.2, thickness: 4, scale: 1, samples: 16 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
    this.gtao.blendIntensity = 0.9;
    this.gtao.enabled = false;
    this.composer.addPass(this.gtao);
    const overlayPass = new RenderPass(this.overlay, cam);
    overlayPass.clear = false;
    overlayPass.clearDepth = true;
    this.composer.addPass(overlayPass);
    this.composer.addPass(new OutputPass());

    this.sketch = new SketchTool(this, {
      done: (r) => this.events.onSketchDone(r),
      cancel: () => this.events.onSketchCancel(),
      changed: () => { this.updateGizmo(); this.events.onSketchChanged(); },
    });

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.bindPointer();
    const loop = (t: number) => {
      requestAnimationFrame(loop);
      this.controls.update();
      if (this.needsRender) {
        this.needsRender = false;
        this.trackFrame(t);
        this.frameUpdate();
        this.draw();
      } else this.lastFrame = 0;
    };
    requestAnimationFrame(loop);
  }

  /**
   * Drag to turn the view, with no stops: drag far enough up or down and the view carries on over the top or
   * underneath the part (the camera's "up" flips as it passes a pole, so the turn stays smooth).
   */
  private bindOrbit(el: HTMLCanvasElement) {
    const pointers = new Set<number>();
    let drag: { id: number; x: number; y: number; theta: number; pitch: number; radius: number; axis: THREE.Vector3; e1: THREE.Vector3; e2: THREE.Vector3; yaw: number } | null = null;
    const end = () => { if (drag) { drag = null; this.interactionEnd(); } };
    el.addEventListener("pointerdown", (ev) => {
      pointers.add(ev.pointerId);
      if (pointers.size > 1) { end(); return; } // second finger: pinch and pan belong to OrbitControls
      if (!this.controls.enabled || (ev.button !== 0 && ev.button !== 1) || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      const up = this.camera.up.clone().normalize();
      // Normally the world's Z; while sketching, whatever "up" the sketch view uses
      const axis = Math.abs(up.z) > 0.99 ? new THREE.Vector3(0, 0, 1) : up.clone();
      const flipped = up.dot(axis) < 0;
      const e1 = Math.abs(axis.z) > 0.99 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1).cross(axis).normalize();
      const e2 = axis.clone().cross(e1);
      const off = this.camera.position.clone().sub(this.controls.target);
      const radius = off.length();
      if (!(radius > 0)) return;
      const polar = Math.acos(Math.min(1, Math.max(-1, off.dot(axis) / radius)));
      const az = Math.atan2(off.dot(e2), off.dot(e1));
      drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, radius, axis, e1, e2, theta: flipped ? az + Math.PI : az, pitch: flipped ? -polar : polar, yaw: flipped ? -1 : 1 };
      this.camAnim = (this.camAnim ?? 0) + 1; // a view animation in flight stops here
      this.interactionStart();
    });
    el.addEventListener("pointermove", (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      if (!this.controls.enabled || !ev.buttons) { end(); return; }
      const k = (2 * Math.PI) / el.clientHeight;
      drag.theta -= (ev.clientX - drag.x) * k * drag.yaw;
      drag.pitch -= (ev.clientY - drag.y) * k;
      drag.x = ev.clientX; drag.y = ev.clientY;
      // Exactly on a pole the view has no "up": step a hair past it
      let s = Math.sin(drag.pitch);
      if (Math.abs(s) < 1e-3) { drag.pitch += 2e-3; s = Math.sin(drag.pitch); }
      const c = Math.cos(drag.pitch);
      this.camera.position.copy(this.controls.target)
        .addScaledVector(drag.e1, drag.radius * s * Math.cos(drag.theta))
        .addScaledVector(drag.e2, drag.radius * s * Math.sin(drag.theta))
        .addScaledVector(drag.axis, drag.radius * c);
      this.camera.up.copy(drag.axis).multiplyScalar(s < 0 ? -1 : 1);
      this.camera.lookAt(this.controls.target);
      this.lastViewMove = performance.now();
      this.invalidate();
    });
    // The middle button's own behaviour (auto-scroll) would fight the drag
    el.addEventListener("mousedown", (ev) => { if (ev.button === 1) ev.preventDefault(); });
    const up = (ev: PointerEvent) => { pointers.delete(ev.pointerId); if (drag && ev.pointerId === drag.id) end(); };
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  // ---------------------------------------------------------------- rendering speed

  private orbiting = false;
  private lastViewMove = 0;
  private idleTimer = 0;
  private frameNo = 0;
  private lastFrame = 0;
  private frameAvg = 16;
  /** Set once moving the view has been slow on this screen: later moves start at the lighter resolution. */
  private slowScreen = false;
  private lowRes = false;

  /** Something is moving the view or a part (orbit, zoom, gizmo, slide, handle drag). */
  get interacting(): boolean {
    return this.orbiting || performance.now() - this.lastViewMove < 120 || !!this.slide || this.features.dragging || this.gizmo.dragging;
  }

  interactionStart() {
    this.orbiting = true;
    window.clearTimeout(this.idleTimer);
    this.frameAvg = 16;
    if (this.slowScreen) this.setLowRes(true);
  }

  interactionEnd() {
    this.orbiting = false;
    this.settleSoon();
  }

  /** Once movement stops (an orbit coasts for a moment), draw one full-quality frame. */
  private settleSoon() {
    window.clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => {
      if (this.interacting) { this.settleSoon(); return; }
      this.setLowRes(false);
      this.invalidate();
    }, 220);
  }

  private trackFrame(t: number) {
    if (this.lastFrame && this.interacting) {
      const dt = Math.min(t - this.lastFrame, 100);
      this.frameAvg = this.frameAvg * 0.8 + dt * 0.2;
      // Below ~45 fps while moving on a sharp (high-DPI) screen: draw fewer pixels until the movement stops.
      if (this.frameAvg > 22 && !this.lowRes && window.devicePixelRatio > 1) { this.slowScreen = true; this.setLowRes(true); }
    }
    this.lastFrame = t;
  }

  private setLowRes(on: boolean) {
    if (this.lowRes === on) return;
    this.lowRes = on;
    const full = Math.min(window.devicePixelRatio, 2);
    const ratio = on ? Math.max(1, full * 0.5) : full;
    if (this.renderer.getPixelRatio() === ratio) return;
    this.renderer.setPixelRatio(ratio);
    this.resize();
  }

  private draw(force = false) {
    const r = this.renderer;
    const moving = !force && this.interacting;
    if (moving) this.settleSoon();
    // The key light turns with the view, so its shadow has to be redrawn as you orbit; every third frame is
    // plenty while moving, and every frame once still.
    r.shadowMap.needsUpdate = !moving || this.frameNo++ % 3 === 0;
    if (this.photoMode) { this.composer.render(); return; }
    // Design view: draw straight to the screen (the canvas has its own antialiasing). The post-processing chain
    // (half-float multisampled buffer + extra full-screen passes) is only needed for Photo view's ambient occlusion.
    r.autoClear = false;
    r.setRenderTarget(null);
    r.clear();
    r.render(this.scene, this.camera);
    r.clearDepth();
    r.render(this.overlay, this.camera);
    r.autoClear = true;
  }

  /**
   * Show parts moved from where the design has them, without changing the design: the motion simulation's
   * frame-by-frame poses. Each pose is a turn (quaternion x, y, z, w) about the world origin, then a shift in mm.
   * Pass null to put everything back.
   */
  private motionPosed = new Set<string>();
  setMotionPoses(poses: Map<string, { p: [number, number, number]; q: [number, number, number, number] }> | null) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), t = new THREE.Vector3();
    for (const id of this.motionPosed) {
      if (poses?.has(id)) continue;
      const e = this.entries.get(id);
      if (e) { e.root.matrixAutoUpdate = true; e.root.updateMatrix(); }
      this.motionPosed.delete(id);
    }
    if (poses) for (const [id, pose] of poses) {
      const e = this.entries.get(id);
      if (!e) continue;
      // The part's own placement first (as the design has it), then the simulation's movement on top
      e.root.matrixAutoUpdate = true;
      e.root.updateMatrix();
      m.compose(t.set(pose.p[0], pose.p[1], pose.p[2]), q.set(pose.q[0], pose.q[1], pose.q[2], pose.q[3]), one);
      e.root.matrix.premultiply(m);
      e.root.matrixAutoUpdate = false;
      e.root.matrixWorldNeedsUpdate = true;
      this.motionPosed.add(id);
    }
    this.lastViewMove = performance.now(); // keep frames coming at the lighter interactive quality while things move
    this.invalidate();
  }

  /** Parts hidden while simulation results are drawn in their place. */
  private simHidden = new Set<string>();
  setSimHidden(ids: string[]) {
    this.simHidden = new Set(ids);
    if (this.doc) for (const n of this.doc.nodes) {
      const e = this.entries.get(n.id);
      if (e) e.root.visible = n.visible && !this.simHidden.has(n.id);
    }
    this.invalidate();
  }

  invalidate() {
    this.needsRender = true;
  }

  private resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  private frameUpdate() {
    const dist = this.camera.position.distanceTo(this.controls.target);
    // Depth range follows the zoom: tiny parts up close and a 12 m yacht from afar both stay in view and crisp.
    const near = Math.max(0.02, dist * 0.002), far = Math.max(2000, dist * 60);
    if (Math.abs(this.camera.near - near) > near * 0.2 || Math.abs(this.camera.far - far) > far * 0.2) {
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
    this.grid.update(this.controls.target, dist, this.snap);
    this.gizmo.setTranslationSnap(this.snap > 0 ? this.snap : null);
    this.gizmo.setRotationSnap(this.rotateSnap > 0 ? this.rotateSnap * DEG : null);
    this.features.scale();
    this.placePill();
    this.sketch.frame();
    if (this.lightFollowsView) this.placeLight();
    for (const f of this.frameHooks) f();
  }

  /** Solid top-level part (something you can sketch on or drop features onto). */
  isSolidPart(id: string): boolean {
    const n = this.doc?.nodes.find((x) => x.id === id);
    return !!n && !n.hole && n.kind !== "mesh" && !REF_KINDS.has(n.kind);
  }

  /** Turn the camera to face a plane squarely (for sketching). */
  lookAtPlane(center: THREE.Vector3, normal: THREE.Vector3, up: THREE.Vector3, size: number) {
    const dist = this.fitDistance(size / 2);
    this.camera.up.copy(up);
    this.animateTo(center.clone(), center.clone().addScaledVector(normal, dist), true);
    // Restore Z-up orbiting once the sketch is done (see restoreUp).
  }

  restoreUp() {
    // Looking straight down with Z up is degenerate for orbiting, so nudge the camera slightly.
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    if (Math.abs(dir.z) > 0.999) this.camera.position.y -= 0.01 * this.camera.position.distanceTo(this.controls.target);
    this.camera.up.set(0, 0, 1);
    this.controls.update();
    this.invalidate();
  }

  /** Show the move/rotate arrows (or hide them if that mode is already showing). */
  toggleGizmo(mode: GizmoMode) {
    if (this.gizmoShown && this.gizmoMode === mode) this.gizmoShown = false;
    else { this.gizmoShown = true; this.setGizmoMode(mode); }
    this.features.setSuppressed(this.gizmoShown);
    this.updateGizmo();
    this.invalidate();
  }

  private placePill() {
    const busy = !this.pillAnchor || this.sketch.active || this.gizmo.dragging || !!this.slide || this.features.dragging;
    if (busy) { this.pill.style.display = "none"; return; }
    const v = this.pillAnchor!.clone().project(this.camera);
    const w = this.renderer.domElement.clientWidth, hgt = this.renderer.domElement.clientHeight;
    if (v.z > 1) { this.pill.style.display = "none"; return; }
    const x = Math.min(w - 70, Math.max(70, ((v.x + 1) / 2) * w));
    const y = Math.min(hgt - 20, Math.max(64, ((1 - v.y) / 2) * hgt - 34));
    this.pill.style.display = "flex";
    this.pill.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    this.pill.querySelectorAll("button").forEach((b) => b.classList.toggle("active", this.gizmoShown && b.dataset.mode === this.gizmoMode));
  }

  /** Top-centre of the selection, where the Move pill floats. */
  private computePillAnchor(): THREE.Vector3 | null {
    if (!this.doc || !this.selection.length) return null;
    const box = new THREE.Box3();
    for (const id of this.selection) {
      const path = pathTo(this.doc.nodes, id);
      if (!path || !path.every((n) => n.visible)) continue;
      if (path.length === 1 && this.entries.has(id)) box.union(this.worldBox([id], false));
      else {
        const g = previewGeometry(path[path.length - 1]);
        if (g) { g.computeBoundingBox(); box.union(g.boundingBox!.clone().applyMatrix4(worldMatrix(this.doc.nodes, id))); g.dispose(); }
        else box.expandByPoint(new THREE.Vector3().setFromMatrixPosition(worldMatrix(this.doc.nodes, id)));
      }
    }
    if (box.isEmpty()) return null;
    const c = box.getCenter(new THREE.Vector3());
    return new THREE.Vector3(c.x, c.y, box.max.z);
  }

  // ---------------------------------------------------------------- sync

  /** Update objects to match the document. Returns top-level nodes whose geometry must be (re)built. */
  sync(doc: Doc, selection: string[]): SceneNode[] {
    this.doc = doc;
    this.selection = selection;
    const seen = new Set<string>();
    const toBuild: SceneNode[] = [];
    for (const n of doc.nodes) {
      seen.add(n.id);
      let e = this.entries.get(n.id);
      if (!e) {
        e = this.createEntry(n);
        this.entries.set(n.id, e);
      }
      e.root.visible = n.visible && !this.simHidden.has(n.id);
      e.root.position.set(...n.position);
      e.root.rotation.set(n.rotation[0] * DEG, n.rotation[1] * DEG, n.rotation[2] * DEG, "XYZ");
      this.styleEntry(e, n);
      if (n.kind === "mesh") {
        const key = geometryKey(n);
        if (e.key !== key && n.data) {
          this.setGeometry(n.id, key, decodeMesh(n.data));
        }
      } else if (REF_KINDS.has(n.kind)) {
        // Planes and 3D curves are reference geometry: drawn here, never built into solids
        const key = geometryKey(n);
        if (e.key !== key) this.showReference(e, n, key);
      } else if (n.visible) {
        const key = geometryKey(n);
        if (e.key !== key) {
          toBuild.push(n);
          // Simple shapes change size live: show an instant stand-in in the real material until the exact
          // CAD solid arrives, so resizing never lags behind or jumps back to the old size.
          if (e.tempKey !== key) this.showStandIn(e, n, key);
        }
      }
    }
    for (const [id, e] of this.entries) {
      if (!seen.has(id)) {
        this.scene.remove(e.root);
        e.mesh.geometry.dispose();
        e.edges.geometry.dispose();
        this.entries.delete(id);
        this.boxCache.delete(id);
      }
    }
    this.updateGizmo();
    this.features.update(doc, selection);
    this.updateShadowBounds();
    this.invalidate();
    return toBuild;
  }

  /** Materials and edge lines for a part (depends on selection, colour, material and the view mode). */
  private styleEntry(e: Entry, n: SceneNode) {
    const selected = this.selection.includes(n.id) || this.dropTarget === n.id;
    if (REF_KINDS.has(n.kind)) {
      e.mesh.material = refMaterial(n.kind, selected);
      e.mesh.castShadow = false;
      e.mesh.receiveShadow = false;
      e.mesh.renderOrder = 5;
      e.edges.material = selected ? edgeMaterialFor("#7f848c") : refEdgeMaterial;
      e.edges.visible = true;
      return;
    }
    const isHole = n.hole;
    e.mesh.material = surfaceMaterial(n.material, n.color, isHole, selected);
    e.mesh.castShadow = !isHole && n.material !== "resin" && n.material !== "glass";
    e.mesh.receiveShadow = !isHole;
    e.mesh.renderOrder = isHole ? 2 : 0;
    e.edges.material = selected ? edgeMaterialFor(n.color) : isHole ? edgeMaterialHole : edgeMaterial;
    e.edges.visible = selected || isHole || (this.showEdges && !this.photoMode);
  }

  /**
   * Selection changed but the design didn't: restyle the parts and move the handles, without re-checking any
   * geometry (sync hashes every part's shape, which is slow on big imported meshes).
   */
  setSelection(doc: Doc, selection: string[]) {
    this.doc = doc;
    this.selection = selection;
    for (const n of doc.nodes) {
      const e = this.entries.get(n.id);
      if (e) this.styleEntry(e, n);
    }
    this.updateGizmo();
    this.features.update(doc, selection);
    this.invalidate();
  }

  /** Where the pointer hits a part (with the surface normal), else the ground; for tools that place points. */
  surfacePoint(ev: MouseEvent): { point: THREE.Vector3; normal: THREE.Vector3; id: string | null } | null {
    const hit = this.hitTest(ev, (id) => this.isSolidPart(id));
    if (hit) return { point: hit.point.clone(), normal: hit.normal.clone(), id: hit.id };
    const g = this.groundPoint(ev);
    return g ? { point: g, normal: new THREE.Vector3(0, 0, 1), id: null } : null;
  }

  /** A construction plane (translucent panel with a border) or a 3D curve (thin tube with point dots). */
  private showReference(e: Entry, n: SceneNode, key: string) {
    let g: THREE.BufferGeometry, lines: Float32Array;
    if (n.kind === "plane") {
      const sz = Math.max(n.params.size || 60, 1);
      g = new THREE.PlaneGeometry(sz, sz);
      const h = sz / 2;
      const c = [[-h, -h], [h, -h], [h, h], [-h, h]];
      lines = Float32Array.from(c.flatMap((p, i) => [p[0], p[1], 0, c[(i + 1) % 4][0], c[(i + 1) % 4][1], 0]));
    } else {
      const pts = (n.path ?? []).map((p) => new THREE.Vector3(...p));
      if (pts.length < 2) { e.key = key; return; }
      const len = pts.slice(1).reduce((s, p, i) => s + p.distanceTo(pts[i]), 0);
      const r = Math.max(0.25, Math.min(1.2, len * 0.006));
      const curve = n.params.smooth === 0 ? new THREE.CurvePath<THREE.Vector3>() : new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.5);
      if (curve instanceof THREE.CurvePath) pts.slice(1).forEach((p, i) => curve.add(new THREE.LineCurve3(pts[i], p)));
      g = new THREE.TubeGeometry(curve as THREE.Curve<THREE.Vector3>, Math.max(16, pts.length * 24), r, 10, false);
      lines = new Float32Array(0);
    }
    g.computeBoundingBox();
    g.computeBoundingSphere();
    (e.mesh.geometry as any).disposeBoundsTree?.();
    e.mesh.geometry.dispose();
    e.mesh.geometry = g;
    const lg = new THREE.BufferGeometry();
    lg.setAttribute("position", new THREE.BufferAttribute(lines, 3));
    e.edges.geometry.dispose();
    e.edges.geometry = lg;
    e.key = key;
    e.tempKey = null;
    e.snapSrc = null;
  }

  private showStandIn(e: Entry, n: SceneNode, key: string) {
    if (n.children || n.mirror || n.kind === "profile") return;
    const g = n.kind === "cylinder"
      ? new THREE.CylinderGeometry(Math.max(n.params.diameter, 0.01) / 2, Math.max(n.params.diameter, 0.01) / 2, Math.max(n.params.height, 0.01), 128)
        .rotateX(Math.PI / 2).translate(0, 0, Math.max(n.params.height, 0.01) / 2)
      : previewGeometry(n);
    if (!g) return;
    g.computeBoundingBox();
    g.computeBoundingSphere();
    (e.mesh.geometry as any).disposeBoundsTree?.();
    e.mesh.geometry.dispose();
    e.mesh.geometry = g;
    const eg = new THREE.EdgesGeometry(g, 25);
    e.edges.geometry.dispose();
    e.edges.geometry = eg;
    e.tempKey = key;
    this.updateShadowBounds();
  }

  private createEntry(n: SceneNode): Entry {
    const root = new THREE.Group();
    root.userData.id = n.id;
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), surfaceMaterial(n.material, n.color, n.hole, false));
    mesh.userData.id = n.id;
    const edges = new THREE.LineSegments(new THREE.BufferGeometry(), edgeMaterial);
    edges.raycast = () => {};
    root.add(mesh, edges);
    this.scene.add(root);
    return { root, mesh, edges, key: null, snapSrc: null };
  }

  /** Accepts kernel output, or a plain triangle soup for imported meshes. */
  setGeometry(id: string, key: string, data: MeshData | Float32Array | null, error?: string) {
    const e = this.entries.get(id);
    if (!e) return;
    e.key = key;
    e.error = error;
    if (!data) { this.invalidate(); return; }
    const g = new THREE.BufferGeometry();
    let edgePositions: Float32Array;
    let groups: Uint32Array | null = null;
    if (data instanceof Float32Array) {
      g.setAttribute("position", new THREE.BufferAttribute(data, 3));
      g.computeVertexNormals();
      const eg = new THREE.EdgesGeometry(g, 30);
      edgePositions = eg.getAttribute("position").array as Float32Array;
      eg.dispose();
    } else {
      g.setAttribute("position", new THREE.BufferAttribute(data.vertices, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(data.normals, 3));
      g.setIndex(new THREE.BufferAttribute(data.triangles, 1));
      edgePositions = data.edges;
      groups = data.edgeGroups;
    }
    e.snapSrc = { lines: edgePositions, groups };
    g.computeBoundingBox();
    g.computeBoundingSphere();
    (g as any).computeBoundsTree();
    (e.mesh.geometry as any).disposeBoundsTree?.();
    e.mesh.geometry.dispose();
    e.mesh.geometry = g;
    e.tempKey = null;
    const lg = new THREE.BufferGeometry();
    lg.setAttribute("position", new THREE.BufferAttribute(edgePositions, 3));
    e.edges.geometry.dispose();
    e.edges.geometry = lg;
    this.updateShadowBounds();
    this.updateGizmo();
    this.invalidate();
  }

  /** The displayed (kernel) geometry of a top-level part, in its own frame. */
  entryGeometry(id: string): THREE.BufferGeometry | null {
    const e = this.entries.get(id);
    return e && e.mesh.geometry.getAttribute("position") ? e.mesh.geometry : null;
  }

  hasGeometry(id: string): boolean {
    const e = this.entries.get(id);
    return !!e && !!e.mesh.geometry.getAttribute("position");
  }

  errorFor(id: string): string | undefined {
    return this.entries.get(id)?.error;
  }

  /** World-space triangle soup for an object (used for mesh export of imported meshes). */
  worldTriangles(id: string): Float32Array | null {
    const e = this.entries.get(id);
    if (!e || !e.mesh.geometry.getAttribute("position")) return null;
    const g = e.mesh.geometry.index ? e.mesh.geometry.toNonIndexed() : e.mesh.geometry.clone();
    e.root.updateMatrixWorld(true);
    g.applyMatrix4(e.root.matrixWorld);
    const arr = g.getAttribute("position").array as Float32Array;
    g.dispose();
    return arr;
  }

  /** Bounds of parts in world space. `precise` walks every vertex (slow on big parts: only for framing the view). */
  /** The displayed surface of a part in world space, with its shared corners (null for an unindexed mesh). */
  worldMesh(id: string): { positions: Float32Array; normals: Float32Array; index: Uint32Array } | null {
    const e = this.entries.get(id);
    const g = e?.mesh.geometry;
    if (!e || !g || !g.index || !g.getAttribute("position") || !g.getAttribute("normal")) return null;
    e.root.updateMatrixWorld(true);
    const m = e.mesh.matrixWorld;
    const nm = new THREE.Matrix3().getNormalMatrix(m);
    const p = g.getAttribute("position"), n = g.getAttribute("normal");
    const positions = new Float32Array(p.count * 3), normals = new Float32Array(p.count * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m).toArray(positions, i * 3);
      v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize().toArray(normals, i * 3);
    }
    const index = Uint32Array.from(g.index.array as ArrayLike<number>);
    // A mirrored part turns its triangles inside out: flip them back so they face outwards
    if (m.determinant() < 0) for (let t = 0; t < index.length; t += 3) { const a = index[t + 1]; index[t + 1] = index[t + 2]; index[t + 2] = a; }
    return { positions, normals, index };
  }

  /** Called on every drawn frame (for labels that follow parts on screen). */
  readonly frameHooks = new Set<() => void>();

  /** Exact world bounds per part, kept until its shape or placement changes (walking every vertex is slow). */
  private boxCache = new Map<string, { geo: string; m: number[]; box: THREE.Box3 }>();
  /** Bounds of parts in world space: exact by default, or the quick box (looser for rotated parts). */
  worldBox(ids: string[], precise = true): THREE.Box3 {
    const box = new THREE.Box3();
    for (const id of ids) {
      const e = this.entries.get(id);
      if (!e || !e.root.visible || !e.mesh.geometry.getAttribute("position")) continue;
      e.root.updateMatrixWorld(true);
      if (!precise) { box.expandByObject(e.mesh, false); continue; }
      const m = e.mesh.matrixWorld.elements, geo = e.mesh.geometry.uuid;
      let c = this.boxCache.get(id);
      if (!c || c.geo !== geo || c.m.some((v, i) => v !== m[i])) {
        c = { geo, m: [...m], box: new THREE.Box3().expandByObject(e.mesh, true) };
        this.boxCache.set(id, c);
      }
      box.union(c.box);
    }
    return box;
  }

  private updateShadowBounds() {
    const box = this.worldBox([...this.entries.keys()], false);
    if (box.isEmpty()) box.set(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 30));
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length() * 0.6, 30);
    this.lightCenter.copy(c);
    this.lightRadius = r;
    this.placeLight();
    const sc = this.sun.shadow.camera;
    sc.left = -r * 1.4; sc.right = r * 1.4; sc.top = r * 1.4; sc.bottom = -r * 1.4;
    sc.near = 0.1; sc.far = r * 8;
    sc.updateProjectionMatrix();
    this.shadowCatcher.scale.set(r * 12, r * 12, 1);
    this.shadowCatcher.position.x = c.x;
    this.shadowCatcher.position.y = c.y;
    this.gtao.setSceneClipBox(box.clone().expandByScalar(r));
  }

  /**
   * Key light position. With `lightFollowsView`, the lamp and the studio reflections turn with the camera,
   * so orbiting feels like turning the part in your hand under a fixed lamp: shadows sweep across the floor.
   */
  private placeLight() {
    const c = this.lightCenter, r = this.lightRadius;
    let dx = -r * 1.5, dy = -r * 0.7;
    let turn = 0;
    if (this.lightFollowsView) {
      const cam = this.camera.position, t = this.controls.target;
      const az = Math.atan2(cam.y - t.y, cam.x - t.x);
      turn = az - HOME_AZIMUTH;
      const cs = Math.cos(turn), sn = Math.sin(turn);
      [dx, dy] = [dx * cs - dy * sn, dx * sn + dy * cs];
    }
    this.sun.position.set(c.x + dx, c.y + dy, c.z + r * 1.9);
    this.sun.target.position.copy(c);
    // Fill from the front-right and rim from behind, turning with the key.
    const rot = (x: number, y: number): [number, number] => [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
    const [fx, fy] = rot(r * 1.4, -r * 1.1), [bx, by] = rot(r * 0.6, r * 1.6);
    this.fill.position.set(c.x + fx, c.y + fy, c.z + r * 0.5);
    this.fill.target.position.copy(c);
    this.rim.position.set(c.x + bx, c.y + by, c.z + r * 0.9);
    this.rim.target.position.copy(c);
    this.scene.environmentRotation.set(0, 0, turn);
    this.scene.backgroundRotation.set(0, 0, turn);
  }

  setLightFollowsView(on: boolean) {
    this.lightFollowsView = on;
    this.placeLight();
    this.invalidate();
  }

  // ---------------------------------------------------------------- modes

  /** Pick the lighting environment (what shiny surfaces reflect). */
  setEnvironment(preset: EnvPreset) {
    this.envPreset = preset;
    let env = this.envs.get(preset);
    if (!env) { env = studioEnvironment(this.renderer, preset); this.envs.set(preset, env); }
    this.scene.environment = env;
    // Real lights balanced to each environment
    const dark = preset === "dark", out = preset === "outdoor";
    this.hemi.intensity = dark ? 0.18 : out ? 0.6 : 0.5;
    this.hemi.color.set(out ? "#dbe8ff" : "#ffffff");
    this.fill.intensity = dark ? 0.2 : out ? 0.35 : 0.5;
    this.sun.intensity = out ? 3.0 : dark ? 2.0 : 2.3;
    this.sun.color.set(out ? "#fff1dc" : "#fff4e8");
    this.applyBackground();
    this.invalidate();
  }

  setEnvBackdrop(on: boolean) {
    this.envBackdrop = on;
    this.applyBackground();
    this.invalidate();
  }

  private applyBackground() {
    if (!this.photoMode) { this.scene.background = this.designBg; this.scene.backgroundBlurriness = 0; return; }
    if (this.envBackdrop) {
      this.scene.background = this.scene.environment;
      this.scene.backgroundBlurriness = 0.12;
      this.scene.backgroundIntensity = this.envPreset === "dark" ? 1 : 0.9;
    } else {
      this.scene.background = this.photoBgs[this.envPreset];
      this.scene.backgroundBlurriness = 0;
      this.scene.backgroundIntensity = 1;
    }
  }

  setPhotoMode(on: boolean) {
    this.photoMode = on;
    this.grid.visible = !on;
    this.applyBackground();
    this.gtao.enabled = on;
    (this.shadowCatcher.material as THREE.ShadowMaterial).opacity = on ? 0.45 : 0.26;
    this.renderer.toneMappingExposure = on ? 1.05 : 1.0;
    if (this.doc) this.sync(this.doc, this.selection);
  }

  setShowEdges(on: boolean) {
    this.showEdges = on;
    if (this.doc) this.sync(this.doc, this.selection);
  }

  setGizmoMode(mode: GizmoMode) {
    this.gizmoMode = mode;
    this.gizmo.setMode(mode);
    this.invalidate();
  }

  // ---------------------------------------------------------------- gizmo

  private updateGizmo() {
    if (this.gizmo.dragging || !this.doc) return;
    const doc = this.doc;
    const key = this.selection.join(",");
    if (key !== this.lastSelKey) { this.lastSelKey = key; this.gizmoShown = false; this.features.setSuppressed(false); }
    this.pillAnchor = this.sketch.active ? null : this.computePillAnchor();
    if (!this.gizmoShown) { this.gizmo.detach(); return; }
    const ids = this.selection.filter((id) => pathTo(doc.nodes, id)?.every((n) => n.visible));
    if (!ids.length || this.sketch.active) {
      this.gizmo.detach();
      return;
    }
    if (ids.length === 1) {
      const m = worldMatrix(doc.nodes, ids[0]);
      m.decompose(this.pivot.position, this.pivot.quaternion, new THREE.Vector3());
    } else {
      const box = this.worldBox(ids.filter((id) => this.entries.has(id)));
      if (!box.isEmpty()) {
        box.getCenter(this.pivot.position);
        this.pivot.position.z = box.min.z;
      } else {
        this.pivot.position.set(0, 0, 0);
        for (const id of ids) this.pivot.position.add(new THREE.Vector3().setFromMatrixPosition(worldMatrix(doc.nodes, id)));
        this.pivot.position.divideScalar(ids.length);
      }
      this.pivot.quaternion.identity();
    }
    this.pivot.updateMatrixWorld(true);
    this.gizmo.attach(this.pivot);
  }

  private beginDrag() {
    if (!this.doc) return;
    const doc = this.doc;
    this.pivot.updateMatrixWorld(true);
    this.pivotStart.copy(this.pivot.matrixWorld);
    this.dragStart = this.selection
      .filter((id) => !!findNode(doc.nodes, id))
      .map((id) => ({ id, matrix: worldMatrix(doc.nodes, id), parentInv: parentWorldMatrix(doc.nodes, id).invert() }));
    this.beginSnap(this.selection.filter((id) => this.entries.has(id)));
  }

  private onGizmoChange() {
    // Object snap: pull the moving feature's origin onto a nearby corner, midpoint, centre or edge,
    // while respecting the axis or plane the gizmo is constrained to.
    const axis = (this.gizmo as any).axis as string | null;
    if (this.gizmoMode === "translate" && axis) {
      const hit = this.snapAtPointer(this.lastPointer.x, this.lastPointer.y, this.lastPointer.alt);
      if (hit) {
        const start = new THREE.Vector3().setFromMatrixPosition(this.pivotStart);
        const rel = hit.point.clone().sub(start);
        const dirs: Record<string, THREE.Vector3> = { X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) };
        const out = start.clone();
        for (const a of ["X", "Y", "Z"]) if (axis.includes(a)) out.addScaledVector(dirs[a], rel.dot(dirs[a]));
        this.pivot.position.copy(out);
      } else {
        this.marker.hide();
      }
    }
    this.pivot.updateMatrixWorld(true);
    const delta = this.pivot.matrixWorld.clone().multiply(this.pivotStart.clone().invert());
    const updates: { id: string; position: Vec3; rotation: Vec3 }[] = [];
    for (const d of this.dragStart) {
      const world = delta.clone().multiply(d.matrix);
      const local = toLocal(d.parentInv.clone().invert(), world);
      updates.push({ id: d.id, position: local.position, rotation: local.rotation });
    }
    this.events.onTransformPreview(updates);
  }

  // ---------------------------------------------------------------- grab & slide

  /** If the press lands on the selected part (or selected feature), start sliding it. */
  private beginSlide(ev: PointerEvent, fromPivot: boolean | "anchor" = false): boolean {
    if (ev.button !== 0 || !this.doc || this.selection.length !== 1 || ev.shiftKey || ev.metaKey || ev.ctrlKey) return false;
    const id = this.selection[0];
    const path = pathTo(this.doc.nodes, id);
    if (!path) return false;
    const top = path[0];
    let hit: { point: THREE.Vector3 } | null = null;
    if (fromPivot === "anchor") {
      // From the Move button: grab where the cursor meets the sliding plane through the part / feature itself.
      const wm = worldMatrix(this.doc.nodes, id);
      const nrm = path.length > 1 ? new THREE.Vector3(0, 0, 1).transformDirection(wm).normalize() : new THREE.Vector3(0, 0, 1);
      const at = new THREE.Vector3().setFromMatrixPosition(wm);
      this.raycaster.setFromCamera(this.ndc(ev), this.camera);
      const gp = this.raycaster.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(nrm, at), new THREE.Vector3());
      if (gp) hit = { point: gp };
    } else if (fromPivot) {
      // Grab point: where the cursor meets the sliding plane through the gizmo centre.
      this.pivot.updateMatrixWorld(true);
      const pv = new THREE.Vector3().setFromMatrixPosition(this.pivot.matrixWorld);
      const wm = worldMatrix(this.doc.nodes, id);
      const nrm = path.length > 1 ? new THREE.Vector3(0, 0, 1).transformDirection(wm).normalize() : new THREE.Vector3(0, 0, 1);
      this.raycaster.setFromCamera(this.ndc(ev), this.camera);
      const gp = this.raycaster.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(nrm, pv), new THREE.Vector3());
      if (gp) hit = { point: gp };
    } else if (path.length > 1) {
      hit = this.hitFeature(ev, top, path[1].id); // grab the feature by its own shape, even inside a hole
    } else {
      const h = this.hitTest(ev);
      if (h && h.id === top.id) hit = h;
    }
    if (!hit) return false;
    const world = worldMatrix(this.doc.nodes, id);
    // Parts slide across the ground; features slide across the face they sit on.
    const normal = path.length > 1 ? new THREE.Vector3(0, 0, 1).transformDirection(world).normalize() : new THREE.Vector3(0, 0, 1);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, hit.point);
    this.slide = {
      id, pointerId: ev.pointerId, plane, grab: hit.point.clone(), origin: new THREE.Vector3().setFromMatrixPosition(world), normal,
      world, parentInv: parentWorldMatrix(this.doc.nodes, id).invert(), moved: false, downX: ev.clientX, downY: ev.clientY, shift: ev.shiftKey,
    };
    this.renderer.domElement.setPointerCapture(ev.pointerId);
    this.controls.enabled = false;
    return true;
  }

  private moveSlide(ev: PointerEvent) {
    const sl = this.slide!;
    if (!sl.moved) {
      if (Math.hypot(ev.clientX - sl.downX, ev.clientY - sl.downY) < 4) return;
      sl.moved = true;
      this.beginSnap(this.entries.has(sl.id) ? [sl.id] : []);
      this.renderer.domElement.style.cursor = "grabbing";
    }
    if (this.events.onSlideOutside?.(sl.id, ev, false)) return; // over the catalog: leave the part where it is
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const p = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(sl.plane, p)) return;
    let delta = p.sub(sl.grab);
    const hit = this.snapAt(ev);
    if (hit) {
      // Put the feature's axis/origin right on the snap point (within its sliding plane).
      const rel = hit.point.clone().sub(sl.origin);
      delta = rel.addScaledVector(sl.normal, -rel.dot(sl.normal));
    } else if (this.snap > 0) {
      for (const k of ["x", "y", "z"] as const) {
        if (Math.abs(sl.normal[k]) < 1e-3) {
          const target = Math.round((sl.origin[k] + delta[k]) / this.snap) * this.snap;
          delta[k] = target - sl.origin[k];
        }
      }
    }
    const world = new THREE.Matrix4().makeTranslation(delta.x, delta.y, delta.z).multiply(sl.world);
    const local = toLocal(sl.parentInv.clone().invert(), world);
    this.events.onTransformPreview([{ id: sl.id, position: local.position, rotation: local.rotation }]);
  }

  private endSlide(ev: PointerEvent) {
    const sl = this.slide!;
    this.slide = null;
    this.controls.enabled = true;
    this.renderer.domElement.style.cursor = "";
    if (sl.moved) {
      this.endSnap();
      if (this.events.onSlideOutside?.(sl.id, ev, true)) { this.events.onTransformCancel?.(); return; }
      this.events.onTransformCommit();
      return;
    }
    // A plain click on the selection: behave like a normal click (so clicking again drills into features).
    this.clickAt(ev);
  }

  private hoverEv: PointerEvent | null = null;
  private hoverFrame = 0;
  private hoverCursor(ev: PointerEvent) {
    const el = this.renderer.domElement;
    if (el.style.cursor === "grab" && !this.features.dragging) el.style.cursor = "";
    if (!this.doc || this.selection.length !== 1 || el.style.cursor) return;
    const path = pathTo(this.doc.nodes, this.selection[0]);
    if (!path) return;
    const over = path.length > 1 ? !!this.hitFeature(ev, path[0], path[1].id) : this.hitTest(ev)?.id === path[0].id;
    if (over) el.style.cursor = "move";
    else if (el.style.cursor === "move") el.style.cursor = "";
  }

  // ---------------------------------------------------------------- object snapping

  beginSnap(excludeTopIds: string[]) {
    const sources = [];
    for (const [id, e] of this.entries) {
      if (!e.root.visible || !e.snapSrc || excludeTopIds.includes(id)) continue;
      e.root.updateMatrixWorld(true);
      sources.push({ ...e.snapSrc, matrix: e.root.matrixWorld.clone() });
    }
    this.snapSet = new SnapSet(sources);
  }

  endSnap() {
    this.snapSet = null;
    this.marker.hide();
    this.invalidate();
  }

  private snapAt(ev: PointerEvent): SnapHit | null {
    return this.snapAtPointer(ev.clientX, ev.clientY, ev.altKey);
  }

  snapAtPointer(x: number, y: number, alt: boolean, showMarker = true): SnapHit | null {
    if (!this.snapSet || !this.objectSnap || alt) { this.marker.hide(); return null; }
    const el = this.renderer.domElement;
    const r = el.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), this.camera);
    const hit = this.snapSet.query(this.raycaster.ray, this.camera, r.width, r.height, x - r.left, y - r.top, 10, 4, (p) => this.pointVisible(p));
    if (hit && showMarker) this.marker.show(hit, this.camera, el);
    else this.marker.hide();
    return hit;
  }

  /** Is a world point visible from the camera, or hidden behind a solid part? */
  private visRay = new THREE.Raycaster();
  pointVisible(p: THREE.Vector3): boolean {
    const origin = this.camera.position;
    const dir = p.clone().sub(origin);
    const dist = dir.length();
    dir.divideScalar(dist);
    this.visRay.set(origin, dir);
    this.visRay.far = dist;
    (this.visRay as any).firstHitOnly = true;
    const occluders = [...this.entries.entries()].filter(([id, e]) => e.root.visible && !this.doc?.nodes.find((n) => n.id === id)?.hole).map(([, e]) => e.mesh);
    const hit = this.visRay.intersectObjects(occluders, false)[0];
    // Points on the surface itself count as visible (small tolerance for tessellation).
    return !hit || hit.distance >= dist - Math.max(0.15, dist * 0.004);
  }

  // ---------------------------------------------------------------- picking

  private bindPointer() {
    const el = this.renderer.domElement;
    el.addEventListener("pointerdown", (ev) => {
      this.down = { x: ev.clientX, y: ev.clientY, t: performance.now() };
    });
    el.addEventListener("pointerup", (ev) => {
      const d = this.down;
      this.down = null;
      // Right-click without dragging (right-drag pans) opens the context menu
      if (d && ev.button === 2 && !this.sketch.active && Math.hypot(ev.clientX - d.x, ev.clientY - d.y) <= 4) {
        const hit = this.hitTest(ev);
        this.events.onContextMenu(ev.clientX, ev.clientY, hit?.id ?? null);
        return;
      }
      if (!d || ev.button !== 0 || this.gizmo.dragging) return;
      if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 4) return;
      if (this.sketch.active) {
        this.sketch.click(ev);
        return;
      }
      if (this.tool && this.tool.click(ev)) return; // tools that place things take the click; pickers let it select
      if ((this.gizmo as any).axis) return; // clicked on the gizmo
      this.clickAt(ev);
    });
    el.addEventListener("dblclick", (ev) => {
      if (this.sketch.active) { this.sketch.dblclick(); return; }
      if (this.tool?.dblclick?.()) return;
      // Double-click a sketch feature to edit its sketch; anything else zooms to it.
      if (this.doc && this.selection.length === 1) {
        const n = findNode(this.doc.nodes, this.selection[0]);
        if (n && n.kind === "profile") { this.events.onEditSketch(n.id); return; }
      }
      const id = this.pick(ev);
      if (id) this.focus([id]);
    });
    el.addEventListener("contextmenu", (ev) => ev.preventDefault());
  }

  private clickAt(ev: MouseEvent) {
    const additive = ev.shiftKey || ev.metaKey || ev.ctrlKey;
      const hit = this.hitTest(ev);
      // While working inside a part, clicking inside a hole (empty space) still selects that hole.
      const selPath = this.doc && this.selection.length === 1 ? pathTo(this.doc.nodes, this.selection[0]) : null;
      if (!additive && selPath && selPath[0].kind === "group" && (!hit || hit.id === selPath[0].id)) {
        const f = this.hitFeature(ev, selPath[0]);
        if (f && (!hit || f.distance <= hit.distance + 0.5 || this.pickChild(selPath[0], hit.distance) === null)) {
          this.events.onPick(f.id, false);
          return;
        }
      }
      if (!hit) { this.events.onPick(null, additive); return; }
      // Click a part once to select it; click again to select the feature (hole, boss…) under the cursor.
      const top = this.doc && findNode(this.doc.nodes, hit.id);
      const sel = this.selection;
      const inside = !!top && top.kind === "group" && sel.length === 1 && (sel[0] === top.id || !!pathTo(top.children ?? [], sel[0]));
      if (!additive && inside) {
        this.events.onPick(this.pickChild(top!, hit.distance) ?? top!.id, false);
      } else {
        this.events.onPick(hit.id, additive);
      }
  }

  private ndc(ev: MouseEvent): THREE.Vector2 {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  }

  /** Nearest visible part under the cursor, with the face normal pointing back at the camera. */
  hitTest(ev: MouseEvent, filter?: (id: string) => boolean): { id: string; point: THREE.Vector3; normal: THREE.Vector3; distance: number; mesh: THREE.Mesh; faceIndex: number } | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const meshes = [...this.entries.entries()]
      .filter(([id, e]) => e.root.visible && (!filter || filter(id)))
      .map(([, e]) => e.mesh);
    const hit = this.raycaster.intersectObjects(meshes, false)[0];
    if (!hit || !hit.face) return null;
    const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
    if (normal.dot(this.raycaster.ray.direction) > 0) normal.negate();
    return { id: hit.object.userData.id, point: hit.point.clone(), normal, distance: hit.distance, mesh: hit.object as THREE.Mesh, faceIndex: hit.faceIndex ?? -1 };
  }

  /** Which direct child of a group owns the surface at this depth along the current ray. */
  private pickChild(top: SceneNode, distance: number): string | null {
    let best: string | null = null, bestErr = Math.max(0.3, distance * 0.003);
    const tmp = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const test = (node: SceneNode, m: THREE.Matrix4, owner: string) => {
      if (!node.visible) return;
      if (node.children) {
        for (const c of node.children) test(c, m.clone().multiply(localMatrix(c)), owner);
        return;
      }
      const g = previewGeometry(node);
      if (!g) return;
      const mesh = new THREE.Mesh(g, tmp);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(m);
      mesh.matrixWorld.copy(m);
      for (const h of this.raycaster.intersectObject(mesh, false)) {
        const err = Math.abs(h.distance - distance);
        if (err < bestErr) { bestErr = err; best = owner; }
      }
      g.dispose();
    };
    const base = localMatrix(top);
    for (const c of top.children ?? []) test(c, base.clone().multiply(localMatrix(c)), c.id);
    tmp.dispose();
    return best;
  }

  /** Ray-test a group's features by their own shape (so the inside of a hole counts as the hole). */
  private hitFeature(ev: MouseEvent, top: SceneNode, onlyId?: string): { id: string; point: THREE.Vector3; distance: number } | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const tmp = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    let best: { id: string; point: THREE.Vector3; distance: number } | null = null;
    const test = (node: SceneNode, m: THREE.Matrix4, owner: string) => {
      if (!node.visible) return;
      if (node.children) { for (const c of node.children) test(c, m.clone().multiply(localMatrix(c)), owner); return; }
      const g = previewGeometry(node);
      if (!g) return;
      const mesh = new THREE.Mesh(g, tmp);
      mesh.matrixAutoUpdate = false;
      mesh.matrixWorld.copy(m);
      const h = this.raycaster.intersectObject(mesh, false)[0];
      if (h && (!best || h.distance < best.distance)) best = { id: owner, point: h.point.clone(), distance: h.distance };
      g.dispose();
    };
    const base = localMatrix(top);
    for (const c of top.children ?? []) if (!onlyId || c.id === onlyId) test(c, base.clone().multiply(localMatrix(c)), c.id);
    tmp.dispose();
    return best;
  }

  /** Thickness of a part behind a surface point (for through-holes). */
  private thicknessAt(mesh: THREE.Mesh, point: THREE.Vector3, normal: THREE.Vector3): number {
    const mat = mesh.material as THREE.Material;
    const side = mat.side;
    mat.side = THREE.DoubleSide;
    const rc = new THREE.Raycaster(point.clone().addScaledVector(normal, -0.01), normal.clone().negate());
    const hits = rc.intersectObject(mesh, false);
    mat.side = side;
    return hits.length ? hits[0].distance + 0.01 : 10;
  }

  // ---------------------------------------------------------------- catalog drag & drop

  beginDrop() {
    this.beginSnap([]);
  }

  /** Work out where `node` would land under the cursor, and show a ghost there. */
  dropMove(ev: PointerEvent, node: SceneNode, ghost?: (p: DropPlacement) => { geometry: THREE.BufferGeometry; world: THREE.Matrix4 } | null): DropPlacement | null {
    const solidIds = new Set(this.doc?.nodes.filter((n) => !n.hole && n.kind !== "mesh").map((n) => n.id));
    const hit = this.hitTest(ev, (id) => solidIds.has(id));
    let placement: DropPlacement | null = null;
    if (hit) {
      const n = hit.normal;
      let p = hit.point.clone();
      const sp = this.snapAt(ev);
      if (sp) {
        p = sp.point.clone().addScaledVector(n, -sp.point.clone().sub(hit.point).dot(n)); // keep it on the face
      } else if (this.snap > 0) {
        // Snap along axis-aligned faces only, so the point stays on the face.
        for (const k of ["x", "y", "z"] as const) if (Math.abs(n[k]) < 1e-3) p[k] = Math.round(p[k] / this.snap) * this.snap;
      }
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      if (n.z < -0.9999) q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
      const params: Record<string, number> = {};
      let base = p.clone();
      if (node.hole) {
        const t = this.thicknessAt(hit.mesh, hit.point, n);
        if ("height" in node.params) {
          params.height = Math.round((t + 2) * 1000) / 1000; // through-hole with 1 mm clearance each side
          base = p.clone().addScaledVector(n, -(t + 1));
        } else if (node.kind === "sphere") {
          base = p.clone().addScaledVector(n, -(node.params.diameter ?? 10) / 2);
        } else if (node.kind === "torus") {
          base = p.clone().addScaledVector(n, -(node.params.thickness ?? 6) / 2);
        }
      }
      placement = { targetId: hit.id, world: new THREE.Matrix4().compose(base, q, new THREE.Vector3(1, 1, 1)), params };
    } else {
      this.marker.hide();
      const g = this.groundPoint(ev);
      if (g) {
        const s = this.snap > 0 ? this.snap : 0.001;
        g.set(Math.round(g.x / s) * s, Math.round(g.y / s) * s, 0);
        placement = { targetId: null, world: new THREE.Matrix4().makeTranslation(g.x, g.y, 0), params: {} };
      }
    }
    if (placement?.targetId !== this.dropTarget) {
      this.dropTarget = placement?.targetId ?? null;
      if (this.doc) this.sync(this.doc, this.selection);
    }
    const custom = placement && ghost ? ghost(placement) : null;
    if (custom) this.features.showDropGhost(node, custom.world, custom.geometry);
    else this.features.showDropGhost(placement ? { ...node, params: { ...node.params, ...placement.params } } : null, placement?.world);
    return placement;
  }

  /** Highlight a part as the target of a drag (materials, shapes). */
  setDropTarget(id: string | null) {
    if (id === this.dropTarget) return;
    this.dropTarget = id;
    if (this.doc) this.sync(this.doc, this.selection);
  }

  endDrop() {
    this.features.showDropGhost(null);
    this.endSnap();
    if (this.dropTarget) {
      this.dropTarget = null;
      if (this.doc) this.sync(this.doc, this.selection);
    }
  }

  pick(ev: MouseEvent): string | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const meshes = [...this.entries.values()].filter((e) => e.root.visible).map((e) => e.mesh);
    const hits = this.raycaster.intersectObjects(meshes, false);
    // Prefer solids over translucent holes when both are under the cursor at similar depth.
    const hit = hits[0];
    return hit ? (hit.object.userData.id as string) : null;
  }

  groundPoint(ev: MouseEvent): THREE.Vector3 | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const out = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(plane, out) ? out : null;
  }

  // ---------------------------------------------------------------- camera

  /** Frame an arbitrary world-space box (e.g. where a design will end up). */
  frameBox(box: THREE.Box3, animate = true, pad = 1, dur = 420) {
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 5);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.animateTo(center, center.clone().add(dir.multiplyScalar(this.fitDistance(radius) * pad)), animate, dur);
  }

  focus(ids?: string[], animate = true, pad = 1, dur = 420) {
    const list = ids && ids.length ? ids : [...this.entries.keys()];
    const box = this.worldBox(list);
    if (box.isEmpty()) {
      // Parts exist but aren't built yet (a big model still computing): keep the current view rather than
      // jumping to a tiny default box that would put the camera inside the model.
      if (list.some((id) => this.entries.has(id))) return;
      box.set(new THREE.Vector3(-30, -30, 0), new THREE.Vector3(30, 30, 20));
    }
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 5);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const dist = this.fitDistance(radius) * pad;
    this.animateTo(center, center.clone().add(dir.multiplyScalar(dist)), animate, dur);
  }

  /**
   * Where focus() would put the camera, without moving it: lets callers skip tiny reframes.
   */
  focusTarget(ids: string[], pad = 1): { target: THREE.Vector3; distance: number } | null {
    const box = this.worldBox(ids);
    if (box.isEmpty()) return null;
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 5);
    return { target: box.getCenter(new THREE.Vector3()), distance: this.fitDistance(radius) * pad };
  }

  view(name: "iso" | "top" | "front" | "right" | "back" | "left" | "bottom") {
    const dirs: Record<string, [number, number, number]> = {
      iso: [0.55, -0.75, 0.55], top: [0, -0.0001, 1], bottom: [0, 0.0001, -1], front: [0, -1, 0],
      back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0],
    };
    const box = this.worldBox([...this.entries.keys()]);
    if (box.isEmpty()) box.set(new THREE.Vector3(-30, -30, 0), new THREE.Vector3(30, 30, 20));
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 5);
    const dist = this.fitDistance(radius);
    const d = new THREE.Vector3(...dirs[name]).normalize();
    if (this.camera.up.z < -0.99) this.camera.up.set(0, 0, 1); // a named view is always the right way up
    this.animateTo(center, center.clone().add(d.multiplyScalar(dist)), true);
  }

  /** Camera distance at which a sphere of this radius fills the view, whichever of width/height is tighter. */
  fitDistance(radius: number) {
    const vHalf = (this.camera.fov * DEG) / 2;
    const hHalf = Math.atan(Math.tan(vHalf) * this.camera.aspect);
    return (radius / Math.sin(Math.min(vHalf, hHalf))) * 1.08;
  }

  private camAnim?: number;

  private animateTo(target: THREE.Vector3, position: THREE.Vector3, animate: boolean, dur = 420) {
    const t0 = this.controls.target.clone(), p0 = this.camera.position.clone();
    if (!animate) {
      this.controls.target.copy(target); this.camera.position.copy(position); this.invalidate();
      return;
    }
    const start = performance.now();
    const token = (this.camAnim = (this.camAnim ?? 0) + 1); // a newer move takes over smoothly from here
    const step = () => {
      if (token !== this.camAnim) return;
      const k = Math.min(1, (performance.now() - start) / dur);
      // Quick moves ease out; long cinematic moves ease in and out.
      const e = dur > 600 ? (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2) : 1 - Math.pow(1 - k, 3);
      this.controls.target.lerpVectors(t0, target, e);
      this.camera.position.lerpVectors(p0, position, e);
      this.invalidate();
      if (k < 1) requestAnimationFrame(step);
    };
    step();
  }

  /** A good spot for a new shape: where the view is looking, snapped to the grid. */
  dropPoint(): Vec3 {
    const t = this.controls.target;
    const s = this.snap > 0 ? Math.max(this.snap, 1) : 1;
    return [Math.round(t.x / s) * s, Math.round(t.y / s) * s, 0];
  }

  screenshot(): string {
    this.frameUpdate();
    const g = this.gizmo.getHelper().visible;
    this.gizmo.getHelper().visible = false;
    this.setLowRes(false);
    this.renderer.shadowMap.needsUpdate = true;
    if (this.photoMode) this.composer.render(); else this.draw(true);
    const url = this.renderer.domElement.toDataURL("image/png");
    this.gizmo.getHelper().visible = g;
    this.invalidate();
    return url;
  }
}

function gradientTexture(top: string, bottom: string): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = 4; c.height = 512;
  const ctx = c.getContext("2d")!;
  const g = ctx.createLinearGradient(0, 0, 0, 512);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, 512);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
