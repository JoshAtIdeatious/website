import * as THREE from "three";
import { Store } from "./store.ts";
import type { Doc, EdgeWhich, MaterialId, SceneNode, ShapeKind, Vec3 } from "./model.ts";
import {
  KINDS, MATERIALS, PALETTE, colorForMaterial, DEFAULT_GREY, cloneNode, findNode, findParent, geometryKey, makeNode, newId, nextTestName, topLevelOf, uniqueName, containsKind, sanitizeDoc,
} from "./model.ts";
import { Kernel } from "./kernel/client.ts";
import { Viewport } from "./viewport/viewport.ts";
import { decompose, localMatrix, parentWorldMatrix, toLocal, worldMatrix } from "./viewport/xform.ts";
import { previewGeometry } from "./viewport/preview.ts";
import { linkedCount } from "./links.ts";
import { PatternPanel, patternMatrices } from "./ui/pattern.ts";
import type { PatternState } from "./ui/pattern.ts";
import { contextMenu } from "./ui/menu.ts";
import type { SketchResult, SketchToolName } from "./viewport/sketch.ts";
import { pointsToEntities } from "./sketch/geom.ts";
import { h, icon, button, numField, segmented, toast, modal, fmt, put, confirmDialog } from "./ui/dom.ts";
import { download, safeFilename, write3MF, writeBinarySTL } from "./io/export.ts";
import type { ExportMesh } from "./io/export.ts";
import { loadMeshFile } from "./io/import.ts";
import { encodeMesh } from "./io/meshcodec.ts";
import { EXAMPLES } from "./examples.ts";
import { AiPanel } from "./ai/panel.ts";
import { AdvancedTools } from "./tools/advanced.ts";
import { toolIcon } from "./ui/toolIcons.ts";
import { DEMOS, buildScript, scaledParams } from "./demo.ts";
import { ReplayDirector } from "./replay.ts";
import type { DemoDef } from "./demo.ts";
import { shapeIcon } from "./ui/shapeIcons.ts";
import { materialThumbnails } from "./viewport/materials.ts";
import { SimPanel } from "./sim/panel.ts";
import { MotionPanel } from "./motion/panel.ts";
import type { SimMode } from "./sim/panel.ts";
import { meshBounds } from "./sim/voxel.ts";
import { MyParts, libraryNode, placeableNode, thumbnail } from "./catalog/myparts.ts";
import type { MyPart } from "./catalog/myparts.ts";
import { contextMenu as menuAt } from "./ui/menu.ts";

/** The shape catalog: drag an item onto a part to add it there, or click to drop it in the middle of the view. */
interface CatalogItem { kind: ShapeKind; label: string; icon: string; hole: boolean; params?: Record<string, number> }
const solid = (kind: ShapeKind, label: string, params?: Record<string, number>): CatalogItem => ({ kind, label, icon: kind, hole: false, params });
const cut = (kind: ShapeKind, label: string, params: Record<string, number>): CatalogItem => ({ kind, label, icon: "hole-" + kind, hole: true, params });
/** Solid and hole versions side by side. */
const CATALOG_MAIN: [CatalogItem, CatalogItem][] = [
  [solid("box", "Block"), cut("box", "Hole Block", { width: 10, depth: 10, height: 20 })],
  [solid("cylinder", "Cylinder"), cut("cylinder", "Hole Cylinder", { diameter: 6, height: 20 })],
  [solid("prism", "Polygon"), cut("prism", "Hole Polygon", { sides: 6, diameter: 10, height: 20 })],
  [solid("slot", "Slot"), cut("slot", "Hole Slot", { length: 20, width: 6, height: 20 })],
];
const CATALOG_MORE: [CatalogItem, CatalogItem | null][] = [
  [solid("sphere", "Sphere"), cut("sphere", "Hole Sphere", { diameter: 10 })],
  [solid("cone", "Cone"), cut("cone", "Hole Cone", { bottom: 4, top: 9, height: 20 })],
  [solid("wedge", "Wedge"), cut("wedge", "Hole Wedge", { width: 10, depth: 10, height: 10 })],
  [solid("torus", "Torus"), solid("tube", "Tube")],
];

export class App {
  store = new Store();
  kernel = new Kernel();
  vp!: Viewport;
  private kernelReady = false;
  private building = false;
  private buildAgain = false;
  private buildTimer = 0; // pending rebuild while a drag is in progress
  private previewFrame = 0; // pending once-per-frame update for live (drag) changes
  private framed = false;
  private expanded = new Set<string>();
  private els!: {
    snapStatus: HTMLElement; tree: HTMLElement; inspector: HTMLElement; status: HTMLElement; kernelStatus: HTMLElement;
    undo: HTMLButtonElement; redo: HTMLButtonElement; docName: HTMLInputElement; toolbar: HTMLElement;
    hint: HTMLElement; palette: HTMLElement; topRight: HTMLElement; loading: HTMLElement;
  };

  myParts = new MyParts();

  constructor(private root: HTMLElement) {
    this.layout();
    this.myParts.on(() => this.renderPalette());
    this.store.onSaveError = (msg) => toast(msg, "error", 9000);
    this.kernel.onRestart = () => { toast("The CAD kernel ran out of memory and restarted. Rebuilding your design…", "error", 5000); this.scheduleBuild(); };
    void this.myParts.load();
    this.store.on((reason) => this.onChange(reason));
    this.kernel.onBusyChange = (busy) => this.els.kernelStatus.classList.toggle("busy", busy);
    this.kernel.init().then(
      () => {
        this.kernelReady = true;
        this.els.loading.classList.add("hidden");
        this.setKernelText("Kernel ready");
        this.scheduleBuild();
        // First time ever: open the weld-neck flange (its first opening plays the build replay).
        if (this.store.firstRun) this.openExample("flange");
      },
      (e) => {
        this.setKernelText("Kernel failed to start");
        this.els.loading.querySelector(".loading-text")!.textContent = "The CAD kernel failed to load: " + e.message;
      },
    );
    this.onChange("doc");
    requestAnimationFrame(() => this.vp.focus(undefined, false));
    this.bindKeys();
    this.bindDrop();
  }

  // =================================================================== layout

  private layout() {
    const fileInput = h("input", { type: "file", accept: ".step,.stp,.stl,.3mf,.obj,.json", multiple: true, style: { display: "none" } });
    fileInput.addEventListener("change", () => {
      if (fileInput.files) this.importFiles([...fileInput.files]);
      fileInput.value = "";
    });
    const docName = h("input", { class: "doc-name", value: this.store.doc.name, spellcheck: false, title: "Design name" });
    docName.addEventListener("change", () => this.store.commit((d) => { d.name = docName.value.trim() || "Untitled design"; }));
    docName.addEventListener("keydown", (e) => { if (e.key === "Enter") docName.blur(); });

    const undo = button(null, "undo", () => this.store.undo(), { title: "Undo (⌘Z)", cls: "ghost" });
    const redo = button(null, "redo", () => this.store.redo(), { title: "Redo (⇧⌘Z)", cls: "ghost" });

    const topbar = h(
      "header",
      { class: "topbar" },
      h("div", { class: "brand" }, icon("logo", "logo"), h("span", {}, "Makin' Stuff")),
      docName,
      h("div", { class: "tb-group" },
        button("New", "file", () => this.newDoc(), { cls: "ghost", title: "New design" }),
        button("Open", "open", () => fileInput.click(), { cls: "ghost", title: "Open a project, or import STEP / STL / 3MF / OBJ (⌘O)" }),
        button("Save", "save", () => this.saveProject(), { cls: "ghost", title: "Save project file (⌘S)" }),
        button("Examples", "sparkle", () => this.examplesDialog(), { cls: "ghost", title: "Open an example design" }),
        button("Simulate", "simulate", () => this.openSim("test"), { cls: "ghost", title: "Stress-test a part, or let it design its own shape (T)" }),
      ),
      h("div", { class: "tb-group" }, undo, redo),
      h("div", { class: "spacer" }),
      h("button", { class: "btn ghost help-btn icon3d", title: "Recentre: fit the view to the selection, or the whole design (F)", onclick: () => this.vp.focus(this.store.selection.length ? this.store.selectedTop.map((n) => n.id) : undefined) }, h("span", { class: "tb-icon3d", html: toolIcon("fit") })),
      this.viewsBtn = h("button", { class: "btn ghost help-btn icon3d", title: "Camera views: Iso, Top, Front, Right", onclick: () => this.toggleViewMenu("views") }, h("span", { class: "tb-icon3d", html: toolIcon("views") })) as HTMLButtonElement,
      this.displayBtn = h("button", { class: "btn ghost help-btn icon3d", title: "Display: Design or Photo view, edges, lighting, save image", onclick: () => this.toggleViewMenu("display") }, h("span", { class: "tb-icon3d", html: toolIcon("display") })) as HTMLButtonElement,
      button(null, "help", () => this.showHelp(), { cls: "ghost help-btn", title: "How Makin' Stuff works (?)" }),
      button(null, "panelRight", () => this.toggleRightPanel(), { cls: "ghost help-btn panel-toggle", title: "Show / hide the properties panel (\\)" }),
      h("div", { class: "tb-group" },
        button("Export", "export", () => this.exportDialog(), { cls: "primary", title: "Export STEP, STL or 3MF (⌘E)" }),
      ),
      fileInput,
    );

    const palette = h("div", { class: "palette" });
    const tree = h("div", { class: "tree" });
    const left = h(
      "aside",
      { class: "panel left" },
      h("div", { class: "panel-head" }, h("h3", {}, "Add shape")),
      palette,
      h("div", { class: "panel-head" }, h("h3", {}, "Design"), h("span", { class: "muted small tree-count" })),
      tree,
    );

    const inspector = h("div", { class: "inspector" });
    const right = h("aside", { class: "panel right" }, inspector);

    const host = h("main", { class: "viewport-host" });
    const toolbar = h("div", { class: "floating toolbar" });
    const topRight = h("div", { class: "floating views" });
    const hint = h("div", { class: "floating hint hidden" });
    const loading = h("div", { class: "loading" }, h("div", { class: "spinner" }), h("div", { class: "loading-text" }, "Starting the CAD kernel…"));
    // The gateway to designing with Claude.
    const askInput = h("input", { type: "text", placeholder: "What would you like to design?", spellcheck: false, "aria-label": "Ask Claude to design something" });
    const ask = h("form", { class: "ask", onsubmit: (e: Event) => { e.preventDefault(); this.askClaude(askInput.value.trim()); } },
      icon("sparkle", "ask-icon"), askInput,
      h("button", { type: "submit", class: "ask-send", title: "Send (Enter)" }, icon("send")),
    );
    askInput.addEventListener("keydown", (e) => { if (e.key === "Escape") askInput.blur(); });
    // Demo suggestions appear when you click into the prompt.
    const suggest = h("div", { class: "ask-suggest" },
      h("div", { class: "ask-suggest-head" }, h("span", {}, "Watch a recorded demo"), h("span", { class: "muted small" }, "no account needed")),
      DEMOS.map((d) => h("button", { class: "ask-chip", onpointerdown: (e: Event) => e.preventDefault(), onclick: () => this.playDemoPrompt(d) }, icon("sparkle"), h("span", {}, d.prompt))),
    );
    askInput.addEventListener("focus", () => { if (!this.demo) suggest.classList.add("show"); });
    askInput.addEventListener("blur", () => setTimeout(() => suggest.classList.remove("show"), 120));
    askInput.addEventListener("input", () => suggest.classList.toggle("show", !askInput.value && !this.demo));
    this.askInput = askInput;
    this.demoPanel = h("div", { class: "demo-panel" });
    void ask; void suggest; // the Claude prompt bar is hidden until a live AI connection exists
    const panelTab = h("button", { class: "panel-tab", title: "Show properties", "aria-expanded": "false", onclick: () => this.toggleRightPanel() }, icon("chevron"));
    host.append(panelTab);
    // Design with AI: Claude builds in this design using the user's own API key (kept in this browser only).
    const r1 = (v: number) => Math.round(v * 10) / 10;
    this.ai = new AiPanel({
      store: this.store,
      settle: async () => {
        const t0 = performance.now();
        await sleep(80);
        while ((this.building || this.buildTimer || this.previewFrame || this.kernel.busy > 0) && performance.now() - t0 < 90000) await sleep(100);
      },
      errorFor: (id) => this.vp.errorFor(id),
      worldBox: (ids) => {
        const b = this.vp.worldBox(ids);
        return b.isEmpty() ? null : { min: b.min.toArray().map(r1) as Vec3, max: b.max.toArray().map(r1) as Vec3 };
      },
      focus: (ids) => this.vp.focus(ids, true),
      audit: () => this.kernel.audit(structuredClone(this.store.doc.nodes)),
      busy: (on) => this.root.classList.toggle("ai-running", on),
      // The AI runs a stress test through the Simulate panel itself, so the user sees the result there
      stressTest: async (spec) => {
        if (!this.sim?.isOpen) this.openSim("test");
        return this.sim!.runScripted(spec);
      },
      // The AI sets up a motion test: it is saved with the design as a tab, checked out of sight, then played
      motionTest: async (spec) => {
        const id = newId();
        this.motion?.close();
        this.store.commit((d) => {
          d.tests = [...(d.tests ?? []), { id, name: spec.name?.trim().slice(0, 40) || nextTestName(d, "motion"), kind: "motion", motion: { anchored: spec.fixed, joints: spec.joints.map((j) => ({ ...j, id: newId() })), gravity: spec.gravity, ground: spec.floor } }];
        });
        this.openMotion(id);
        if (spec.findJoints) this.motion!.findJoints(true);
        const out = await this.motion!.dryRun(spec.seconds);
        if (out.ok) await this.motion!.restart();
        return out;
      },
    });
    host.append(toolbar, topRight, hint, loading, this.demoPanel, h("div", { class: "drop-zone" }, h("div", {}, icon("import"), h("span", {}, "Drop STEP, STL, 3MF, OBJ or a project file"))));
    host.append(this.ai.launcher, this.ai.el);

    const kernelStatus = h("span", { class: "kernel-status" }, h("span", { class: "dot" }), h("span", { class: "k-text" }, "Starting kernel…"));
    const status = h("span", { class: "status-main" });
    const snapStatus = h("div", { class: "status-snap" });
    const statusbar = h("footer", { class: "statusbar" }, status, h("div", { class: "spacer" }), snapStatus, kernelStatus);

    this.root.append(topbar, left, host, right, statusbar);
    this.els = { snapStatus, tree, inspector, status, kernelStatus, undo, redo, docName, toolbar, hint, palette, topRight, loading };

    this.vp = new Viewport(host, {
      onPick: (id, additive) => {
        if (this.vp.sketch.active) return;
        if (!id) { if (!additive) this.store.select([]); return; }
        if (additive) this.store.toggleSelect(id);
        else this.store.select([id]);
      },
      onTransformPreview: (updates) => {
        this.store.preview((d) => {
          for (const u of updates) {
            const n = findNode(d.nodes, u.id);
            if (n) { n.position = u.position; n.rotation = u.rotation; }
          }
        });
      },
      onTransformCommit: () => this.commitPreview(),
      onSketchDone: (r) => this.finishSketch(r),
      onSketchCancel: () => { this.vp.restoreUp(); this.renderToolbar(); },
      onSketchChanged: () => this.renderToolbar(),
      onEditSketch: (id) => this.editSketch(id),
      onContextMenu: (x, y, id) => {
        if (id) {
          const sel = this.store.selection;
          const top = id;
          const inSel = sel.some((sid) => sid === top || topLevelOf(this.store.doc.nodes, sid)?.id === top);
          if (!inSel) this.store.select([top]);
        }
        if (this.store.selection.length) this.showContextMenu(x, y);
      },
      onHover: () => {},
      onFeaturePreview: (id, params, position) => {
        this.store.preview((d) => {
          const n = findNode(d.nodes, id);
          if (!n) return;
          const { edgeSize, ...sizes } = params;
          if (edgeSize !== undefined) n.edge = { ...n.edge, size: edgeSize };
          Object.assign(n.params, sizes);
          n.position = position;
        });
      },
      onFeatureCommit: () => this.commitPreview(),
      onSlideOutside: (id, ev, drop) => {
        const over = !!document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".palette");
        this.els.palette.classList.toggle("drop-here", over && !drop);
        document.body.classList.toggle("saving-part", over && !drop);
        if (drop && over) this.saveToMyParts(id);
        return over;
      },
      onTransformCancel: () => this.store.cancelPreview(),
    });
    // Advanced modelling tools: the thin toolbar under the top bar
    this.adv = new AdvancedTools({ store: this.store, vp: this.vp, host, expand: (id) => { this.expanded.add(id); this.renderTree(); } });
    this.root.insertBefore(this.adv.bar, left);
    this.fileInput = fileInput;
    this.setRightHidden(true);
    // Photo mode by default (everything stays editable in it); remember the last choice.
    let photo = true;
    try { photo = localStorage.getItem("forge:view") !== "design"; } catch { /* storage unavailable */ }
    this.vp.setPhotoMode(photo);
    try { if (localStorage.getItem("forge:lamp") === "world") this.vp.setLightFollowsView(false); } catch { /* ignore */ }
    try {
      const env = localStorage.getItem("forge:env");
      if (env === "dark" || env === "outdoor") this.vp.setEnvironment(env);
      if (localStorage.getItem("forge:backdrop") === "1") this.vp.setEnvBackdrop(true);
    } catch { /* ignore */ }
    this.renderPalette();
    this.renderToolbar();
    this.renderViews();
  }
  private fileInput!: HTMLInputElement;

  private setKernelText(t: string) {
    this.els.kernelStatus.querySelector(".k-text")!.textContent = t;
  }

  private paletteTab: "shapes" | "mine" = (() => { try { return localStorage.getItem("forge:tab") === "mine" ? "mine" : "shapes"; } catch { return "shapes"; } })();

  private setPaletteTab(tab: "shapes" | "mine") {
    this.paletteTab = tab;
    try { localStorage.setItem("forge:tab", tab); } catch { /* ignore */ }
    this.renderPalette();
  }

  private renderPalette() {
    const p = this.els.palette;
    p.innerHTML = "";
    this.catalogButtons.clear();
    const tabs = h("div", { class: "cat-tabs", role: "tablist" },
      h("button", { class: "cat-tab" + (this.paletteTab === "shapes" ? " active" : ""), role: "tab", "aria-selected": String(this.paletteTab === "shapes"), onclick: () => this.setPaletteTab("shapes") }, "Shapes"),
      h("button", { class: "cat-tab" + (this.paletteTab === "mine" ? " active" : ""), role: "tab", "aria-selected": String(this.paletteTab === "mine"), title: "Your own parts: drag a part here from the view or the Design list to save it", onclick: () => this.setPaletteTab("mine") },
        "My parts", this.myParts.items.length ? h("span", { class: "cat-count" }, String(this.myParts.items.length)) : null),
    );
    p.append(tabs);
    if (this.paletteTab === "mine") { p.append(this.renderMyParts()); return; }
    const item = (it: CatalogItem | null) => {
      if (!it) return h("span");
      const b = h("button", { class: "cat-btn" + (it.hole ? " hole" : ""), title: `Drag onto a part, or click to add${it.hole ? " (cuts into the part)" : ""}` },
        h("span", { class: "cat-icon", html: shapeIcon(it.icon) }), h("span", { class: "cat-label" }, it.label));
      this.bindCatalogDrag(b, it);
      this.catalogButtons.set(`${it.kind}|${it.hole}`, b);
      return b;
    };
    const rows = (list: [CatalogItem, CatalogItem | null][]) => h("div", { class: "cat-grid" }, list.flatMap(([a, b]) => [item(a), item(b)]));
    let open = false;
    try { open = localStorage.getItem("forge:more") === "1"; } catch { /* ignore */ }
    const more = rows(CATALOG_MORE);
    more.classList.add("more");
    more.hidden = !open;
    const toggle = h("button", { class: "more-btn" + (open ? " open" : ""), "aria-expanded": String(open) }, h("span", {}, "More shapes"), icon("chevron"));
    this.openMore = () => { if (!open) toggle.click(); };
    toggle.addEventListener("click", () => {
      open = !open;
      more.hidden = !open;
      toggle.classList.toggle("open", open);
      toggle.setAttribute("aria-expanded", String(open));
      try { localStorage.setItem("forge:more", open ? "1" : "0"); } catch { /* ignore */ }
    });
    p.append(
      h("div", { class: "cat-head" }, h("span", {}, "Solid"), h("span", {}, "Hole")),
      rows(CATALOG_MAIN),
      h("div", { class: "cat-head" }, h("span", {}, "Edges")),
      h("div", { class: "cat-grid" }, (["fillet", "chamfer"] as const).map((t) => {
        const b = h("button", { class: "cat-btn", title: `Drag onto a face of a part to ${t === "fillet" ? "round" : "bevel"} its edges, then drag the handle to resize` },
          h("span", { class: "cat-icon", html: shapeIcon(t) }), h("span", { class: "cat-label" }, t === "fillet" ? "Fillet" : "Chamfer"));
        this.bindEdgeDrag(b, t);
        return b;
      })),
      toggle,
      more,
      h("button", { class: "sketch-btn", title: "Draw lines, rectangles, circles and arcs, then extrude them (S)", onclick: () => this.startSketch() }, icon("pen", "shape-icon"), h("span", {}, "Sketch")),
      this.renderMaterials(),
    );
  }

  /** Click adds the item at the view centre; dragging it onto the viewport places it on whatever face is under the cursor. */
  private bindCatalogDrag(btn: HTMLButtonElement, item: CatalogItem) {
    // Keyboard: Enter or Space adds the shape, like a click.
    btn.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.addShape(item); } });
    btn.addEventListener("pointerdown", (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      const node = this.catalogNode(item);
      let dragging = false;
      let placement: ReturnType<Viewport["dropMove"]> = null;
      const chip = h("div", { class: "drag-chip" + (item.hole ? " hole" : "") }, h("span", { class: "cat-icon", html: shapeIcon(item.icon) }), h("span", {}, item.label));
      const canvas = this.vp.renderer.domElement;
      const overCanvas = (ev: PointerEvent) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".viewport-host") === canvas.parentElement;
      const move = (ev: PointerEvent) => {
        if (!dragging) {
          if (Math.hypot(ev.clientX - down.clientX, ev.clientY - down.clientY) < 5) return;
          dragging = true;
          document.body.append(chip);
          document.body.classList.add("catalog-dragging");
          this.vp.beginDrop();
        }
        chip.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
        if (overCanvas(ev)) {
          placement = this.vp.dropMove(ev, node);
          chip.classList.toggle("on-part", !!placement?.targetId);
        } else {
          placement = null;
          this.vp.endDrop();
          this.vp.beginDrop();
        }
      };
      const up = (ev: PointerEvent) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        chip.remove();
        document.body.classList.remove("catalog-dragging");
        if (!dragging) { this.addShape(item); return; }
        this.vp.endDrop();
        if (placement && overCanvas(ev)) this.dropFeature(node, placement);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
  }

  /**
   * Fillet / chamfer: drag onto a face. The face picks the edges (top face → top edges, bottom face → bottom
   * edges, a side → the vertical edges), applied to the shape under the cursor. Then the edge handle resizes it.
   */
  private bindEdgeDrag(btn: HTMLButtonElement, type: "fillet" | "chamfer") {
    const name = type === "fillet" ? "Fillet" : "Chamfer";
    btn.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      const sel = this.store.selected[0];
      if (sel && KINDS[sel.kind].edges && sel.kind !== "group") this.applyEdge(sel.id, type, "top");
      else toast(`Select a shape first, or drag ${name} onto a face of a part.`);
    });
    btn.addEventListener("pointerdown", (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      let dragging = false;
      let target: { id: string; which: EdgeWhich } | null = null;
      const label = h("span", {}, name);
      const chip = h("div", { class: "drag-chip" }, h("span", { class: "cat-icon", html: shapeIcon(type) }), label);
      const canvas = this.vp.renderer.domElement;
      const overCanvas = (ev: PointerEvent) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".viewport-host") === canvas.parentElement;
      const move = (ev: PointerEvent) => {
        if (!dragging) {
          if (Math.hypot(ev.clientX - down.clientX, ev.clientY - down.clientY) < 5) return;
          dragging = true;
          document.body.append(chip);
          document.body.classList.add("catalog-dragging");
        }
        chip.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
        target = overCanvas(ev) ? this.edgeTarget(ev) : null;
        const top = target ? this.store.doc.nodes.find((n) => findNode([n], target!.id)) : undefined;
        this.vp.setDropTarget(top?.id ?? null);
        // Trace the edges it will round, so it's clear exactly where it's going
        const tn = target ? findNode(this.store.doc.nodes, target.id) : undefined;
        this.vp.features.showEdgePreview(tn ?? null, target?.which ?? "all", tn ? worldMatrix(this.store.doc.nodes, tn.id) : undefined, top?.color);
        chip.classList.toggle("on-part", !!target);
        label.textContent = target ? `${name} ${target.which === "vertical" ? "the side" : target.which} edges` : name;
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        chip.remove();
        document.body.classList.remove("catalog-dragging");
        this.vp.setDropTarget(null);
        this.vp.features.showEdgePreview(null, "all");
        if (!dragging) {
          // A click applies it to the selected shape's top edges.
          const sel = this.store.selected[0];
          if (sel && KINDS[sel.kind].edges && sel.kind !== "group") target = { id: sel.id, which: "top" };
          else { toast(`Drag ${name} onto a face of a part.`); return; }
        }
        if (target) this.applyEdge(target.id, type, target.which);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
  }

  /** The shape (a plain part, or the feature inside a part) under the cursor, and which of its edges that face picks. */
  private edgeTarget(ev: PointerEvent): { id: string; which: EdgeWhich } | null {
    const hit = this.vp.hitTest(ev, (id) => this.vp.isSolidPart(id));
    if (!hit) return null;
    const top = this.store.doc.nodes.find((n) => n.id === hit.id);
    if (!top) return null;
    const EDGE_KINDS = new Set(["box", "cylinder", "tube", "prism", "slot"]);
    let node: SceneNode | null = null;
    if (top.kind !== "group") node = EDGE_KINDS.has(top.kind) ? top : null;
    else {
      // The smallest solid feature whose shape contains the point that was hit.
      let best = Infinity;
      const walk = (list: SceneNode[]) => list.forEach((c) => {
        if (c.children) return walk(c.children);
        if (c.hole || !c.visible || !EDGE_KINDS.has(c.kind)) return;
        const g = previewGeometry(c);
        if (!g) return;
        g.computeBoundingBox();
        const box = g.boundingBox!.clone().applyMatrix4(worldMatrix(this.store.doc.nodes, c.id)).expandByScalar(0.3);
        g.dispose();
        if (!box.containsPoint(hit.point)) return;
        const v = box.getSize(new THREE.Vector3());
        if (v.x * v.y * v.z < best) { best = v.x * v.y * v.z; node = c; }
      });
      walk(top.children ?? []);
    }
    if (!node) return null;
    const n: SceneNode = node;
    // The hit face's direction in the shape's own frame decides the edges.
    const inv = new THREE.Matrix3().setFromMatrix4(worldMatrix(this.store.doc.nodes, n.id)).invert();
    const local = hit.normal.clone().applyMatrix3(inv).normalize();
    const round = n.kind !== "box" && n.kind !== "prism";
    const which: EdgeWhich = local.z > 0.6 ? "top" : local.z < -0.6 ? "bottom" : round ? "all" : "vertical";
    return { id: n.id, which };
  }

  private applyEdge(id: string, type: "fillet" | "chamfer", which: EdgeWhich) {
    const n = findNode(this.store.doc.nodes, id);
    if (!n) return;
    const p = n.params;
    const smallest = n.kind === "box" ? Math.min(p.width, p.depth, p.height) : n.kind === "slot" ? Math.min(p.width, p.height)
      : n.kind === "tube" ? Math.min(p.wall * 2, p.height) : Math.min(p.diameter, p.height);
    const size = Math.max(0.2, Math.round(Math.min(2, smallest * 0.15) * 2) / 2);
    this.store.commit((d) => { const m = findNode(d.nodes, id); if (m) m.edge = { type, size, which }; });
    this.store.select([id]);
    // Point out the push/pull arrow on the edge that resizes it
    setTimeout(() => this.vp.features.highlightHandle("edgeSize"), 80);
    const where = which === "vertical" ? "side" : which === "all" ? "" : which;
    toast(`${type === "fillet" ? "Fillet" : "Chamfer"} added to the ${where ? where + " " : ""}edges. Drag the handle on the edge to resize it.`, "success", 4200);
  }

  private catalogNode(item: CatalogItem): SceneNode {
    const def = KINDS[item.kind];
    return makeNode(item.kind, {
      name: uniqueName(this.store.doc.nodes, item.label),
      hole: item.hole,
      color: this.nextColor(),
      params: { ...def.defaults, ...item.params },
    });
  }

  /** Put a catalog shape where it was dropped: into the part under the cursor, or on the ground. */
  private dropFeature(node: SceneNode, placement: NonNullable<ReturnType<Viewport["dropMove"]>>) {
    Object.assign(node.params, placement.params);
    const target = placement.targetId ? this.store.doc.nodes.find((n) => n.id === placement.targetId) : undefined;
    if (!target) {
      node.position = decompose(placement.world).position;
      this.store.commit((d) => d.nodes.push(node));
      this.store.select([node.id]);
      return;
    }
    this.store.commit((d) => {
      const idx = d.nodes.findIndex((n) => n.id === target.id);
      let part = d.nodes[idx];
      if (part.kind !== "group") {
        // Turn a plain shape into a part that can hold features. It keeps its id, name and place.
        const inner = cloneNode(part);
        inner.id = newId();
        inner.name = KINDS[part.kind].label;
        inner.position = [0, 0, 0];
        inner.rotation = [0, 0, 0];
        part = makeNode("group", {
          id: part.id, name: part.name, color: part.color, material: part.material,
          position: part.position, rotation: part.rotation, children: [inner],
        });
        d.nodes[idx] = part;
      }
      const local = toLocal(localMatrix(part), placement.world);
      node.position = local.position;
      node.rotation = local.rotation;
      part.children!.push(node);
    });
    this.expanded.add(target.id);
    this.store.select([node.id]);
    toast(node.hole ? "Hole added. Drag the handles to resize it, or the arrows to move it." : "Added to the part. Drag the handles to resize it.", "success");
  }

  private renderToolbar() {
    const t = this.els.toolbar;
    t.innerHTML = "";
    const sk = this.vp.sketch;
    const sketching = sk.active;
    t.classList.toggle("sketch-bar", sketching);
    const snapSelect = () =>
      h("label", { class: "snap", title: "Grid snap for moving and sketching" }, icon("grid"),
        h("select", { onchange: (e: Event) => { this.vp.snap = parseFloat((e.target as HTMLSelectElement).value); this.vp.invalidate(); } },
          [0, 0.1, 0.5, 1, 2, 5, 10].map((v) => h("option", { value: String(v), selected: v === this.vp.snap }, v === 0 ? "Off" : `${v} mm`))));
    if (sketching && sk.phase === "draw") {
      const tool = (name: SketchToolName, ic: string, label: string, key: string) =>
        h("button", { class: "sk-tool" + (sk.tool === name ? " active" : ""), title: `${label} (${key})`, onclick: () => sk.setTool(name) }, icon(ic), h("span", {}, label));
      put(t,
        h("div", { class: "sk-group" },
          tool("line", "skLine", "Line", "L"), tool("rect", "skRect", "Rectangle", "R"), tool("circle", "skCircle", "Circle", "C"),
          tool("arc", "skArc", "Arc", "A"), tool("polygon", "skPolygon", "Polygon", "P"), tool("slot", "skSlot", "Slot", "S"),
        ),
        sk.tool === "polygon"
          ? h("label", { class: "sk-sides", title: "Number of sides" }, h("span", {}, "Sides"),
              (() => { const i = h("input", { type: "number", min: "3", max: "64", value: String(sk.sides) }); i.addEventListener("change", () => { sk.sides = Math.max(3, Math.min(64, Math.round(+i.value || 6))); sk.redraw(); }); return i; })())
          : null,
        h("div", { class: "sep" }),
        h("div", { class: "sk-group" },
          tool("select", "skSelect", "Select", "V"),
          h("button", { class: "sk-tool", title: "Toggle construction lines for the selection (X)", onclick: () => sk.toggleConstruction() }, icon("skConstruction"), h("span", {}, "Construction")),
          button(null, "undo", () => sk.undo(), { cls: "ghost", title: "Undo (⌘Z)", disabled: !sk.canUndo }),
          button(null, "redo", () => sk.redo(), { cls: "ghost", title: "Redo (⇧⌘Z)", disabled: !sk.canRedo }),
        ),
        h("div", { class: "sep" }),
        segmented([{ value: "solid", label: "Solid" }, { value: "hole", label: "Hole" }], sk.hole ? "hole" : "solid", (v) => { sk.hole = v === "hole"; sk.redraw(); this.renderToolbar(); }),
        snapSelect(),
        h("div", { class: "sep" }),
        button("Cancel", null, () => sk.cancel(), { cls: "ghost" }),
        button("Finish sketch", "check", () => sk.finish(), { cls: "primary", title: "Finish and extrude (Enter)" }),
      );
    } else if (sketching) {
      t.append(
        h("span", { class: "sk-pick" }, icon("pen"), "Choose where to sketch"),
        button("Ground", null, () => sk.key(new KeyboardEvent("keydown", { key: "Enter" })), { cls: "ghost", title: "Sketch on the ground plane (Enter)" }),
        button("Cancel", null, () => sk.cancel(), { cls: "ghost" }),
      );
    }
    // Outside sketch mode the viewport stays clean: snapping settings live quietly in the status bar.
    t.hidden = !sketching;
    const sn = this.els.snapStatus;
    sn.innerHTML = "";
    sn.append(
      h("button", { class: "status-toggle" + (this.vp.objectSnap ? " on" : ""), title: "Snap to corners, midpoints, centres and edges (hold ⌥ while dragging to skip)",
        onclick: () => { this.vp.objectSnap = !this.vp.objectSnap; this.renderToolbar(); } }, icon("magnet"), h("span", {}, "Snap to geometry")),
      h("label", { class: "status-select", title: "Grid step for moving, resizing and sketching" }, icon("grid"),
        h("select", { onchange: (e: Event) => { this.vp.snap = parseFloat((e.target as HTMLSelectElement).value); this.vp.invalidate(); } },
          [0, 0.1, 0.5, 1, 2, 5, 10].map((v) => h("option", { value: String(v), selected: v === this.vp.snap }, v === 0 ? "Grid off" : `${v} mm grid`)))),
    );
    this.els.hint.classList.toggle("hidden", !sketching);
    if (sketching) {
      this.els.hint.innerHTML = "";
      this.els.hint.append(h("strong", {}, sk.phase === "pick" ? "New sketch" : "Sketch"), h("span", {}, sk.help()));
    }
  }

  private viewsBtn!: HTMLButtonElement;
  private displayBtn!: HTMLButtonElement;
  private viewMenu: "views" | "display" | null = null;

  /** The camera-view and display toolbars open from their top-bar buttons, one at a time. */
  private toggleViewMenu(which: "views" | "display" | null) {
    this.viewMenu = this.viewMenu === which ? null : which;
    const t = this.els.topRight;
    t.classList.toggle("show-views", this.viewMenu === "views");
    t.classList.toggle("show-display", this.viewMenu === "display");
    this.viewsBtn.classList.toggle("active", this.viewMenu === "views");
    this.displayBtn.classList.toggle("active", this.viewMenu === "display");
    if (this.viewMenu && !this.viewMenuCloser) {
      this.viewMenuCloser = (ev: PointerEvent) => {
        const el = ev.target as Node;
        if (t.contains(el) || this.viewsBtn.contains(el) || this.displayBtn.contains(el)) return;
        this.toggleViewMenu(null);
      };
      window.addEventListener("pointerdown", this.viewMenuCloser, true);
    } else if (!this.viewMenu && this.viewMenuCloser) {
      window.removeEventListener("pointerdown", this.viewMenuCloser, true);
      this.viewMenuCloser = null;
    }
  }
  private viewMenuCloser: ((ev: PointerEvent) => void) | null = null;

  private renderViews() {
    const t = this.els.topRight;
    t.innerHTML = "";
    const v = (name: Parameters<Viewport["view"]>[0], label: string, key: string) =>
      h("button", { class: "view-btn", title: `${label} view (${key})`, onclick: () => this.vp.view(name) }, label);
    const photo = this.vp.photoMode;
    t.append(
      h("div", { class: "view-row views-row" },
        v("iso", "Iso", "0"), v("top", "Top", "7"), v("front", "Front", "1"), v("right", "Right", "3"),
        button(null, "focus", () => this.vp.focus(this.store.selection.length ? this.store.selectedTop.map((n) => n.id) : undefined), { title: "Zoom to fit (F)", cls: "view-btn" }),
      ),
      h("div", { class: "view-row display-row" },
        segmented(
          [
            { value: "design", label: "Design", icon: "grid", title: "Design view: grid and edges" },
            { value: "photo", label: "Photo", icon: "sun", title: "Photo view: studio lighting, soft shadows, ambient occlusion" },
          ],
          photo ? "photo" : "design",
          (m) => {
            this.vp.setPhotoMode(m === "photo");
            try { localStorage.setItem("forge:view", m); } catch { /* ignore */ }
            this.renderViews();
          },
        ),
        button(null, "edges", () => { this.vp.setShowEdges(!this.vp.showEdges); this.renderViews(); }, { title: "Show edges", cls: "view-btn", active: this.vp.showEdges && !photo }),
        button(null, "lamp", () => {
          this.vp.setLightFollowsView(!this.vp.lightFollowsView);
          try { localStorage.setItem("forge:lamp", this.vp.lightFollowsView ? "view" : "world"); } catch { /* ignore */ }
          toast(this.vp.lightFollowsView ? "Light follows your view: orbiting is like turning the part in your hand" : "Light fixed to the room: orbiting walks around the part", "info", 3600);
          this.renderViews();
        }, { title: "Light follows your view (like turning the part in your hand)", cls: "view-btn", active: this.vp.lightFollowsView }),
        button(null, "camera", () => this.saveImage(), { title: "Save image (PNG)", cls: "view-btn" }),
      ),
      // Lighting environment: what shiny surfaces reflect and glass refracts (Photo view)
      h("div", { class: "view-row display-row env-row" },
        h("span", { class: "view-row-label" }, "Lighting"),
        segmented(
          [
            { value: "studio", label: "Studio", title: "Bright studio: softboxes and strip lights" },
            { value: "dark", label: "Dark", title: "Dark studio: crisp panels for high-contrast reflections" },
            { value: "outdoor", label: "Outdoor", title: "Outdoor: sky, sun and ground" },
          ],
          this.vp.envPreset,
          (m) => {
            this.vp.setEnvironment(m as "studio" | "dark" | "outdoor");
            if (!this.vp.photoMode) { this.vp.setPhotoMode(true); try { localStorage.setItem("forge:view", "photo"); } catch { /* ignore */ } }
            try { localStorage.setItem("forge:env", m); } catch { /* ignore */ }
            this.renderViews();
          },
        ),
        button(null, "image", () => {
          this.vp.setEnvBackdrop(!this.vp.envBackdrop);
          if (!this.vp.photoMode) this.vp.setPhotoMode(true);
          try { localStorage.setItem("forge:backdrop", this.vp.envBackdrop ? "1" : "0"); } catch { /* ignore */ }
          this.renderViews();
        }, { title: "Show the environment behind the design (glass and chrome reflect and refract it)", cls: "view-btn", active: this.vp.envBackdrop && photo }),
      ),
    );
  }

  // =================================================================== change handling

  private onChange(reason: string) {
    // Live drags: pointer events can arrive faster than the screen refreshes, so apply them once per frame, and
    // rebuild the solid only when the pointer rests (the instant preview shape tracks the pointer meanwhile).
    // Rebuilding on every move made the solid trail behind the pointer, catching up in jumps.
    if (reason === "preview") {
      if (!this.previewFrame) this.previewFrame = requestAnimationFrame(() => {
        this.previewFrame = 0;
        this.vp.sync(this.store.doc, this.store.selection);
        this.renderStatus();
        window.clearTimeout(this.buildTimer);
        this.buildTimer = window.setTimeout(() => { this.buildTimer = 0; this.scheduleBuild(); }, 200);
      });
      return;
    }
    if (reason === "selection" && !this.previewFrame && !this.buildTimer) {
      // Only the selection changed: restyle parts, mark rows and redraw the inspector. No geometry checks or
      // rebuilds, and no full tree rebuild, so clicking parts stays instant on big designs.
      this.vp.setSelection(this.store.doc, this.store.selection);
      this.renderStatus();
      this.markTreeSelection();
      this.renderInspector();
      return;
    }
    if (this.previewFrame) { cancelAnimationFrame(this.previewFrame); this.previewFrame = 0; }
    if (this.buildTimer) { window.clearTimeout(this.buildTimer); this.buildTimer = 0; }
    const doc = this.store.doc;
    this.vp.sync(doc, this.store.selection);
    this.scheduleBuild();
    this.renderStatus();
    this.els.undo.disabled = !this.store.canUndo;
    this.els.redo.disabled = !this.store.canRedo;
    if (document.activeElement !== this.els.docName) this.els.docName.value = doc.name;
    document.title = `${doc.name} · Makin' Stuff`;
    this.renderTree();
    this.renderInspector();
    if (this.sim?.isOpen) this.sim.docChanged();
    if (this.motion?.isOpen) this.motion.docChanged();
    this.renderTests();
  }

  private scheduleBuild() {
    if (!this.kernelReady) return;
    if (this.building) { this.buildAgain = true; return; }
    this.building = true;
    (async () => {
      let anyError = false;
      do {
        this.buildAgain = false;
        const todo = this.vp.sync(this.store.doc, this.store.selection);
        if (!todo.length) break;
        this.setKernelText(`Computing ${todo.length === 1 ? todo[0].name : todo.length + " bodies"}…`);
        await this.kernel.build(todo, (id, key, mesh, error) => {
          // Skip results the design has already moved past (the next pass builds the current shape).
          const now = this.store.doc.nodes.find((n) => n.id === id);
          // Only while dragging: skip results the drag has already moved past (they'd make the solid trail
          // behind the pointer). Otherwise show every result: during replays and AI builds the design keeps
          // changing, and a slightly older solid is far better than none.
          if (this.store.previewing && now && geometryKey(now) !== key) return;
          this.vp.setGeometry(id, key, mesh, error);
          if (error) anyError = true;
        }).catch((e) => toast(e.message, "error"));
      } while (this.buildAgain);
      this.building = false;
      this.setKernelText("Kernel ready");
      if (!this.framed) { this.framed = true; this.vp.view("iso"); }
      this.renderStatus();
      if (anyError) { this.renderTree(); this.renderInspector(); }
      else if (this.els.tree.querySelector(".err")) this.renderTree();
    })();
  }

  private commitPreview() {
    this.store.commit(() => {});
  }

  private renderStatus() {
    const s = this.els.status;
    const sel = this.store.selectedTop;
    const box = this.vp.worldBox(sel.length ? sel.map((n) => n.id) : this.store.doc.nodes.filter((n) => !n.hole).map((n) => n.id));
    const dims = box.isEmpty() ? "" : (() => {
      const sz = box.getSize(new THREE.Vector3());
      return `${fmt(sz.x)} × ${fmt(sz.y)} × ${fmt(sz.z)} mm`;
    })();
    s.innerHTML = "";
    const label = sel.length ? (sel.length === 1 ? sel[0].name : `${sel.length} selected`) : "Whole design";
    put(s, h("span", { class: "muted" }, label), dims ? h("span", { class: "dims" }, dims) : null);
  }

  // =================================================================== tree

  /** Tick the selected rows without rebuilding the list (a selected child inside a closed group needs a rebuild). */
  private markTreeSelection() {
    const sel = new Set(this.store.selection);
    const rows = this.els.tree.querySelectorAll<HTMLElement>(".tree-row[data-id]");
    const shown = new Set<string>();
    rows.forEach((r) => { const id = r.dataset.id!; shown.add(id); r.classList.toggle("selected", sel.has(id)); });
    if ([...sel].some((id) => !shown.has(id))) this.renderTree();
  }

  private renderTree() {
    const tree = this.els.tree;
    const scroll = tree.scrollTop;
    tree.innerHTML = "";
    const nodes = this.store.doc.nodes;
    (this.root.querySelector(".tree-count") as HTMLElement).textContent = nodes.length ? `${nodes.length} ${nodes.length === 1 ? "body" : "bodies"}` : "";
    if (!nodes.length) {
      tree.append(h("div", { class: "empty" }, h("p", {}, "Your design is empty."), h("p", { class: "muted" }, "Add a shape above, sketch an outline, or drop a STEP / STL file anywhere.")));
      return;
    }
    const row = (n: SceneNode, depth: number, top: SceneNode) => {
      const selected = this.store.selection.includes(n.id);
      const hasKids = !!n.children?.length;
      const open = this.expanded.has(n.id);
      const err = depth === 0 ? this.vp.errorFor(n.id) : undefined;
      const r = h(
        "div",
        {
          class: `tree-row${selected ? " selected" : ""}${!n.visible ? " hidden-node" : ""}${n.hole ? " is-hole" : ""}`,
          "data-id": n.id,
          draggable: "true",
          ondragstart: (e: DragEvent) => {
            e.dataTransfer?.setData("application/x-makin-part", n.id);
            e.dataTransfer?.setData("text/plain", n.name);
            if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
          },
          style: { paddingLeft: `${8 + depth * 16}px` },
          onclick: (e: MouseEvent) => {
            if (e.shiftKey || e.metaKey || e.ctrlKey) this.store.toggleSelect(n.id);
            else this.store.select([n.id]);
          },
          ondblclick: () => this.vp.focus([top.id]),
          oncontextmenu: (e: MouseEvent) => {
            e.preventDefault();
            if (!this.store.selection.includes(n.id)) this.store.select([n.id]);
            this.showContextMenu(e.clientX, e.clientY);
          },
          title: err ?? "",
        },
        hasKids
          ? h("button", { class: `twisty${open ? " open" : ""}`, onclick: (e: MouseEvent) => { e.stopPropagation(); open ? this.expanded.delete(n.id) : this.expanded.add(n.id); this.renderTree(); } }, icon("chevron"))
          : h("span", { class: "twisty-space" }),
        h("span", { class: "swatch", style: { background: n.hole ? "transparent" : depth === 0 ? n.color : "var(--muted-2)" } }),
        icon(n.kind, "node-icon"),
        h("span", { class: "node-name" }, n.name),
        n.hole ? h("span", { class: "badge" }, "hole") : null,
        n.linkId && linkedCount(this.store.doc, n.linkId) > 1 ? h("span", { class: "badge link", title: "Linked copy: edits update all linked copies" }, icon("link")) : null,
        n.mirror ? h("span", { class: "badge", title: "Mirrored" }, "⇋") : null,
        err ? h("span", { class: "err", title: err }, "!") : null,
        h("button", {
          class: "eye", title: n.visible ? "Hide" : "Show",
          onclick: (e: MouseEvent) => { e.stopPropagation(); this.store.commit((d) => { const m = findNode(d.nodes, n.id); if (m) m.visible = !m.visible; }); },
        }, icon(n.visible ? "eye" : "eyeOff")),
      );
      tree.append(r);
      if (hasKids && open) n.children!.forEach((c) => row(c, depth + 1, top));
    };
    nodes.forEach((n) => row(n, 0, n));
    tree.scrollTop = scroll;
  }

  // =================================================================== inspector

  private renderInspector() {
    const el = this.els.inspector;
    const active = document.activeElement as HTMLElement | null;
    const focusKey = active?.closest<HTMLElement>("[data-field]")?.dataset.field;
    el.innerHTML = "";
    const sel = this.store.selected;
    if (sel.length === 0) el.append(this.inspectDoc());
    else if (sel.length === 1) el.append(this.inspectNode(sel[0]));
    else el.append(this.inspectMulti(sel));
    if (focusKey) {
      const input = el.querySelector<HTMLInputElement>(`[data-field="${focusKey}"] input`);
      if (input) { input.focus(); }
    }
  }

  private section(title: string, ...content: (Node | null | false)[]) {
    return h("section", { class: "insp-section" }, h("h4", {}, title), ...content.filter(Boolean) as Node[]);
  }

  private field(key: string, el: HTMLElement) {
    el.dataset.field = key;
    return el;
  }

  /** Edit a node live (preview) or as an undoable change. */
  private edit(id: string, fn: (n: SceneNode) => void, live = false) {
    const mut = (d: Doc) => { const n = findNode(d.nodes, id); if (n) fn(n); };
    if (live) this.store.preview(mut);
    else this.store.commit(mut);
  }

  /** Nothing selected: keep the panel quiet. Help lives behind the ? button. */
  private inspectDoc() {
    const d = this.store.doc;
    const solids = d.nodes.filter((n) => !n.hole && n.visible).length;
    return h("div", { class: "insp-empty" },
      h("div", { class: "empty-icon" }, icon("box")),
      h("p", {}, d.nodes.length ? "Click a part to edit it" : "Drag a shape from the left to start"),
      h("p", { class: "muted small" }, `${solids} ${solids === 1 ? "body" : "bodies"} · millimetres`),
      h("div", { class: "empty-actions" },
        button("Examples", "sparkle", () => this.examplesDialog(), { cls: "ghost small" }),
        button("How it works", "help", () => this.showHelp(), { cls: "ghost small" }),
      ),
      d.nodes.length ? h("div", { class: "empty-actions" },
        button("Check design", "check", () => this.checkDesign(), { cls: "ghost small", title: "Look for holes that cut nothing, floating or almost-touching parts, thin walls and lopsided copies" }),
        button("Simulate", "simulate", () => this.openSim("test"), { cls: "ghost small" }),
      ) : null,
    );
  }

  private checking = false;
  /** Run the design checks (the same ones Design with AI uses on its own work) and show what they find. */
  async checkDesign() {
    if (this.checking) return;
    if (!this.kernelReady) { toast("The CAD kernel is still starting, try again in a moment"); return; }
    this.checking = true;
    toast("Checking the design…", "info", 60000);
    try {
      const issues = (await this.kernel.audit(structuredClone(this.store.doc.nodes))).filter((t) => t.trim());
      if (!issues.length) { toast("No problems found.", "success"); return; }
      toast(`${issues.length} thing${issues.length === 1 ? "" : "s"} to look at`, "info", 1500);
      const close: () => void = modal("Design check", h("div", { class: "check-list" },
        h("p", { class: "muted small" }, "Things that often mean a part won't print or fit as intended. Some may be on purpose."),
        h("ul", {}, issues.map((t) => h("li", {}, t)))), [button("Close", null, () => close(), { cls: "primary" })]);
    } catch (e) {
      toast(`The check stopped: ${(e as Error).message}`, "error");
    } finally {
      this.checking = false;
    }
  }

  /** Entry point for Claude-driven design. Not connected yet: say so plainly rather than pretend. */
  private askClaude(text: string) {
    if (!text) return;
    const t = text.toLowerCase();
    const match = DEMOS.find((d) => d.prompt.toLowerCase() === t) ??
      DEMOS.find((d) => t.includes(d.exampleId) || (d.id === "organiser" && /organi[sz]er/.test(t)) || (d.id === "stand" && /phone|stand/.test(t)));
    if (match) { this.runDemo(match); return; }
    toast("Live AI design isn't connected yet. Click the prompt bar to watch one of the recorded demos.", "info", 5200);
    this.askInput.focus();
  }

  // =================================================================== recorded demos

  private askInput!: HTMLInputElement;
  private ai!: AiPanel;
  private adv!: AdvancedTools;
  private demoPanel!: HTMLElement;
  private demo: { paused: boolean; stopped: boolean; skip: boolean } | null = null;

  /** Type the demo's prompt into the bar, like a person would, then run it. */
  private async playDemoPrompt(d: DemoDef) {
    if (this.demo) return;
    const input = this.askInput;
    input.blur();
    input.value = "";
    for (const ch of d.prompt) { input.value += ch; await sleep(14); }
    await sleep(250);
    this.runDemo(d);
  }

  private async runDemo(def: DemoDef) {
    if (this.demo) return;
    if (this.vp.sketch.active) this.vp.sketch.cancel();
    let speed = 1;
    try { speed = Number(localStorage.getItem("forge:replaySpeed")) || 1; } catch { /* ignore */ }
    const ctl: { paused: boolean; stopped: boolean; skip: boolean; speed: number } = { paused: false, stopped: false, skip: false, speed };
    this.demo = ctl;
    const { doc: finalDoc, steps } = buildScript(def);
    const panel = this.demoPanel;
    const text = h("div", { class: "demo-text" });
    const bar = h("div", { class: "demo-progress" }, h("span"));
    const pauseBtn = button("Pause", null, () => { ctl.paused = !ctl.paused; pauseBtn.querySelector("span")!.textContent = ctl.paused ? "Resume" : "Pause"; panel.classList.toggle("paused", ctl.paused); }, { cls: "ghost small" });
    panel.replaceChildren(
      h("div", { class: "demo-head" },
        h("span", { class: "demo-avatar" }, icon("sparkle")),
        h("strong", {}, "Makin' Stuff AI"),
        h("span", { class: "demo-badge", title: "This is a pre-recorded build, not a live AI session" }, "Recorded demo"),
        h("span", { class: "spacer" }),
        pauseBtn,
        button("Skip to end", null, () => { ctl.skip = true; ctl.paused = false; }, { cls: "ghost small" }),
        button("Stop", null, () => { ctl.stopped = true; ctl.paused = false; }, { cls: "ghost small" }),
      ),
      h("div", { class: "demo-prompt" }, "“", def.prompt, "”"),
      text,
      bar,
    );
    panel.classList.add("show");
    this.askInput.value = "";
    this.store.loadDoc({ version: 1, name: finalDoc.name, nodes: [] });
    this.vp.view("iso");

    const waitIdle = async (min: number) => {
      const t0 = performance.now();
      await sleep(40);
      while (this.building || this.kernel.busy > 0 || performance.now() - t0 < min) await sleep(40);
    };
    const gate = async () => { while (ctl.paused && !ctl.stopped) await sleep(80); };
    const type = async (s: string) => {
      text.textContent = "";
      for (const ch of s) {
        if (ctl.skip || ctl.stopped) { text.textContent = s; return; }
        text.textContent += ch;
        await sleep(12);
      }
    };

    for (let i = 0; i < steps.length; i++) {
      await gate();
      if (ctl.stopped) break;
      if (ctl.skip) {
        this.store.commit((d) => { d.nodes = finalDoc.nodes; d.name = finalDoc.name; });
        break;
      }
      const st = steps[i];
      (bar.firstChild as HTMLElement).style.width = `${((i + 1) / steps.length) * 100}%`;
      await type(st.say);
      let added: string[] = [];
      this.store.commit((d) => { added = st.apply(d); });
      // Grow new features into place (skipped for heavy assemblies).
      if (def.granularity === "feature" && added.length) {
        const nodes = added.map((id) => findNode(this.store.doc.nodes, id)).filter((n): n is SceneNode => !!n && n.kind !== "group");
        if (nodes.length) {
          const finals = nodes.map((n) => ({ id: n.id, params: { ...n.params } }));
          for (const k of [0.35, 0.7]) {
            if (ctl.skip || ctl.stopped) break;
            this.store.preview((d) => finals.forEach((f) => { const n = findNode(d.nodes, f.id); if (n) n.params = scaledParams({ ...n, params: f.params }, k); }));
            await waitIdle(110);
          }
          this.store.cancelPreview();
        }
      }
      await waitIdle(i === 0 ? 900 : 380);
      if (st.focus) this.vp.focus(undefined, true);
    }
    text.textContent = ctl.stopped ? "Stopped. Everything built so far is yours to edit." : steps[steps.length - 1].say;
    (bar.firstChild as HTMLElement).style.width = "100%";
    this.demo = null;
    panel.querySelector(".demo-head .spacer")?.nextElementSibling?.remove();
    panel.querySelectorAll(".demo-head .btn").forEach((b) => b.remove());
    panel.querySelector(".demo-head")!.append(button("Close", null, () => panel.classList.remove("show"), { cls: "ghost small" }));
    this.vp.focus(undefined, true);
  }

  examplesDialog() {
    const grid = h("div", { class: "examples" });
    const replayCurrent = button("Replay the current design's build", "sparkle", () => { close(); this.replayCurrent(); }, { cls: "ghost small", disabled: !this.store.doc.nodes.length });
    const close = modal("Examples", h("div", {}, grid, h("div", { class: "examples-foot" }, replayCurrent)), []);
    // One action per example: it's built in front of you (Skip to end is always available in the replay).
    for (const ex of EXAMPLES) {
      const seen = this.seenExamples().has(ex.id);
      const card = h("div", { class: "example-card", role: "button", tabindex: "0", title: `Watch the ${ex.name.toLowerCase()} being built` },
        h("span", { class: "example-icon" }, icon(ex.icon)), h("strong", {}, ex.name), h("span", { class: "muted small" }, ex.description),
        h("span", { class: "example-watch" }, icon(ex.instant ? "play" : "sparkle"), h("span", {}, ex.instant ? "Open and try it" : "Watch it built")),
        seen ? null : h("span", { class: "example-new" }, "New"));
      const go = () => { close(); this.openExample(ex.id, true); };
      card.addEventListener("click", go);
      card.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
      grid.append(card);
    }
  }

  private seenExamples(): Set<string> {
    try { return new Set(JSON.parse(localStorage.getItem("forge:seenExamples") ?? "[]")); } catch { return new Set(); }
  }

  /** Open an example. The first time (or on request) its build is replayed; afterwards it opens instantly. */
  openExample(id: string, replay?: boolean) {
    const ex = EXAMPLES.find((e) => e.id === id);
    if (!ex) return;
    if (this.vp.sketch.active) this.vp.sketch.cancel();
    const seen = this.seenExamples();
    const play = !ex.instant && (replay ?? !seen.has(id));
    seen.add(id);
    try { localStorage.setItem("forge:seenExamples", JSON.stringify([...seen])); } catch { /* ignore */ }
    this.expanded.clear();
    if (play) {
      const intro = DEMOS.find((d) => d.exampleId === id)?.intro;
      this.replay(ex.make(), intro);
      return;
    }
    this.motion?.close();
    this.sim?.close();
    // A build replay still playing would go on adding its parts to this design: stop it first
    if (this.demo) { this.demo.stopped = true; this.demo.paused = false; this.demoPanel.classList.remove("show"); }
    const doc = ex.make();
    this.store.loadDoc(doc);
    this.framed = false;
    toast(`Opened ${ex.name}. ⌘Z brings back your previous design.`, "success", 4000);
    // A design that comes with tests opens on its first one, once its parts have been built
    const first = doc.tests?.[0];
    if (first) void (async () => {
      const t0 = performance.now();
      await sleep(300);
      while ((this.building || this.kernel.busy > 0) && performance.now() - t0 < 30000) await sleep(100);
      if (this.store.doc.tests?.some((t) => t.id === first.id)) { this.vp.view("iso"); await this.openTest(first.id); }
    })();
  }

  /** Replay how the current design is built. */
  replayCurrent() {
    const doc = structuredClone(this.store.doc);
    if (!doc.nodes.length) return;
    this.replay(doc);
  }

  private async replay(finalDoc: Doc, intro?: string) {
    // Starting a new replay stops the one that's playing.
    if (this.demo) {
      this.demo.stopped = true;
      this.demo.paused = false;
      const t0 = performance.now();
      while (this.demo && performance.now() - t0 < 4000) await sleep(50);
    }
    let speed = 1;
    try { speed = Number(localStorage.getItem("forge:replaySpeed")) || 1; } catch { /* ignore */ }
    const ctl: { paused: boolean; stopped: boolean; skip: boolean; speed: number } = { paused: false, stopped: false, skip: false, speed };
    this.demo = ctl;
    const panel = this.demoPanel;
    const text = h("div", { class: "demo-text" });
    const bar = h("div", { class: "demo-progress" }, h("span"));
    const pauseBtn = button("Pause", null, () => { ctl.paused = !ctl.paused; pauseBtn.querySelector("span")!.textContent = ctl.paused ? "Resume" : "Pause"; panel.classList.toggle("paused", ctl.paused); }, { cls: "ghost small" });
    const SPEEDS = [1, 2, 4];
    const speedBtn = button(`${ctl.speed}×`, null, () => {
      ctl.speed = SPEEDS[(SPEEDS.indexOf(ctl.speed) + 1) % SPEEDS.length] ?? 1;
      speedBtn.querySelector("span")!.textContent = `${ctl.speed}×`;
      try { localStorage.setItem("forge:replaySpeed", String(ctl.speed)); } catch { /* ignore */ }
    }, { cls: "ghost small", title: "Replay speed" });
    const controls = h("span", { class: "demo-controls" },
      speedBtn,
      pauseBtn,
      button("Skip to end", null, () => { ctl.skip = true; ctl.paused = false; }, { cls: "ghost small" }),
      button("Stop", null, () => { ctl.stopped = true; ctl.paused = false; }, { cls: "ghost small" }));
    panel.replaceChildren(
      h("div", { class: "demo-head" },
        h("span", { class: "demo-avatar" }, icon("sparkle")),
        h("strong", {}, "Build replay"),
        h("span", { class: "demo-badge", title: "A scripted replay of how this design is built, using the app's own tools" }, finalDoc.name),
        h("span", { class: "spacer" }),
        controls),
      text, bar);
    panel.classList.add("show");
    document.body.classList.add("replaying");
    const say = async (s: string, pace = 1) => {
      // Big designs (and faster speeds) show each line at once instead of typing it out.
      if (pace < 0.45) { text.textContent = s; await sleep(ctl.skip ? 0 : 120 * pace); return; }
      text.textContent = "";
      for (let i = 0; i < s.length; i += 2) {
        if (ctl.skip || ctl.stopped) { text.textContent = s; return; }
        text.textContent = s.slice(0, i + 2);
        await sleep(10 * pace);
      }
      await sleep(ctl.skip ? 0 : 120 * pace);
    };
    const director = new ReplayDirector({
      store: this.store,
      vp: this.vp,
      kernelIdle: () => !this.building && !this.buildTimer && !this.previewFrame && this.kernel.busy === 0,
      catalogButton: (kind, hole) => this.catalogButtons.get(`${kind}|${hole}`) ?? null,
      ensureCatalogVisible: (kind, hole) => {
        if (this.paletteTab !== "shapes") this.setPaletteTab("shapes"); if (!CATALOG_MAIN.some(([a, b]) => (a.kind === kind && a.hole === hole) || (b.kind === kind && b.hole === hole))) this.openMore(); },
      materialButton: (id) => this.root.querySelector<HTMLElement>(`.mat-item[data-material="${id}"]`),
      ensureMaterialsOpen: () => this.openMaterials(),
      applyMaterial: (ids, id) => this.applyMaterial(ids, id),
      openContextMenu: (x, y) => this.showContextMenu(x, y),
      say,
      progress: (f) => { (bar.firstChild as HTMLElement).style.width = `${Math.round(f * 100)}%`; },
    }, finalDoc, ctl);
    // However many steps the replay takes, one ⌘Z brings back the design from before it.
    const batch = this.store.beginBatch();
    try {
      await director.run(intro);
    } catch (e) {
      console.error(e);
      this.store.loadDoc(finalDoc);
    } finally {
      this.store.endBatch(batch);
      if (this.demo === ctl) this.demo = null;
      document.body.classList.remove("replaying");
      controls.replaceChildren(button("Close", null, () => panel.classList.remove("show"), { cls: "ghost small" }));
      if (ctl.stopped) text.textContent = "Stopped. Everything built so far is yours to edit.";
      setTimeout(() => { if (!this.demo) panel.classList.remove("show"); }, 9000);
    }
  }

  /** The properties panel is hidden by default and slides in when something is selected. */
  /** The properties panel is hidden by default; it only opens (and stays pinned) when the user asks. */
  toggleRightPanel() {
    this.setRightHidden(!this.root.classList.contains("right-hidden"));
  }

  private setRightHidden(hidden: boolean) {
    this.root.classList.toggle("right-hidden", hidden);
    this.root.querySelector(".panel-toggle")?.classList.toggle("active", !hidden);
    const tab = this.root.querySelector<HTMLElement>(".panel-tab");
    if (tab) { tab.title = hidden ? "Show properties" : "Hide properties"; tab.setAttribute("aria-expanded", String(!hidden)); }
  }


  /** Copy / mirror / pattern controls for the properties panel. */
  private mirrorMode: "flip" | "copy" | "link" = "copy";
  private copyMirrorSection(n: SceneNode): HTMLElement {
    const axisBtns = h("div", { class: "axis-chips" }, (["X", "Y", "Z"] as const).map((a, i) =>
      h("button", { class: "chip axis-" + a.toLowerCase(), title: `Mirror across the ${a} centre plane`, onclick: () => this.mirrorSelection(i as 0 | 1 | 2, this.mirrorMode) }, a)));
    return this.section("Copy & pattern",
      h("div", { class: "btn-row" },
        button("Copy", "copy", () => this.copySelection(false), { title: "Independent copy (⌘D)" }),
        button("Copy & link", "link", () => this.copySelection(true), { title: "Linked copy: edits update both (⇧⌘D)" }),
        button("Pattern", "pattern", () => this.openPattern(), { title: "Circular or linear pattern (P)" }),
      ),
      h("div", { class: "mirror-row" },
        h("span", { class: "pattern-label" }, "Mirror"),
        segmented([{ value: "flip", label: "In place" }, { value: "copy", label: "Copy" }, { value: "link", label: "Linked" }], this.mirrorMode, (m) => { this.mirrorMode = m; this.renderInspector(); }),
        axisBtns,
      ),
      n.kind === "mesh" ? h("p", { class: "muted small" }, "Imported meshes can be copied and patterned, but not mirrored.") : null,
    );
  }

  private showContextMenu(x: number, y: number) {
    const sel = this.store.selected;
    if (!sel.length) return;
    const linked = sel.some((n) => n.linkId && linkedCount(this.store.doc, n.linkId) > 1);
    const tops = this.store.selectedTop;
    contextMenu(x, y, [
      { label: "Copy", icon: "copy", hint: "⌘D", action: () => this.copySelection(false) },
      { label: "Copy & link", icon: "link", hint: "⇧⌘D", action: () => this.copySelection(true) },
      { label: "Pattern…", icon: "pattern", hint: "P", action: () => this.openPattern() },
      { sep: true },
      { label: "Mirror", icon: "mirror", chips: [0, 1, 2].map((a) => ({ label: "XYZ"[a], title: `Flip across ${"XYZ"[a]}`, action: () => this.mirrorSelection(a as 0 | 1 | 2, "flip") })) },
      { label: "Mirror copy", chips: [0, 1, 2].map((a) => ({ label: "XYZ"[a], title: `Mirrored copy across ${"XYZ"[a]}`, action: () => this.mirrorSelection(a as 0 | 1 | 2, "copy") })) },
      { label: "Mirror & link", chips: [0, 1, 2].map((a) => ({ label: "XYZ"[a], title: `Linked mirrored copy across ${"XYZ"[a]}`, action: () => this.mirrorSelection(a as 0 | 1 | 2, "link") })) },
      ...(linked ? [{ sep: true as const }, { label: "Unlink", icon: "unlink", action: () => this.unlinkSelection() }] : []),
      { sep: true },
      ...(tops.length >= 2 ? [{ label: "Group", icon: "group", hint: "⌘G", action: () => this.group() }] : []),
      ...(tops.some((t) => t.kind === "group") ? [{ label: "Ungroup", icon: "ungroup", hint: "⇧⌘G", action: () => this.ungroup() }] : []),
      ...(tops.length === 1 && tops[0].kind !== "plane" && tops[0].kind !== "curve" ? [
        { label: "Stress test…", icon: "simulate", hint: "T", action: () => this.openSim("test") },
        { label: "Generative design…", icon: "sparkle", action: () => this.openSim("design") },
        { label: "Motion…", icon: "play", action: () => this.openMotion() },
        { label: "Save to My parts", icon: "save", action: () => this.saveToMyParts(tops[0].id) },
        { sep: true as const },
      ] : []),
      { label: "Properties", icon: "panelRight", hint: "\\", action: () => this.setRightHidden(false) },
      { label: "Delete", icon: "trash", hint: "⌫", danger: true, action: () => this.deleteSelected() },
    ]);
  }

  // =================================================================== My parts (the user's own catalog)

  /** Save a part or feature into My parts, with a thumbnail and its mesh for the drop preview. */
  saveToMyParts(id: string) {
    const doc = this.store.doc;
    const n = findNode(doc.nodes, id);
    if (!n) return;
    const top = topLevelOf(doc.nodes, id)!;
    const isTop = top.id === id;
    // The shape in the node's own frame: the built solid for a part, the quick preview for a feature.
    let geo: THREE.BufferGeometry | null = null;
    if (isTop) {
      const g = this.vp.entryGeometry(id);
      if (g) geo = g.index ? g.toNonIndexed() : g.clone();
    } else {
      geo = previewGeometry(n);
      if (geo?.index) geo = geo.toNonIndexed();
      if (geo && n.mirror) geo.scale(-1, 1, 1); // the built solid is mirrored; the quick preview isn't
    }
    if (isTop && !geo) { toast("Wait for the part to finish building, then save it."); return; }
    // The stored mesh already includes any mirror, so only the rotation is applied on top of it.
    const rot = localMatrix({ position: [0, 0, 0], rotation: n.rotation });
    let anchor: Vec3 = [0, 0, 0], anchorRotated: Vec3 = [0, 0, 0];
    let mesh: Float32Array | undefined;
    let thumb = "";
    if (geo) {
      geo.computeBoundingBox();
      const b = geo.boundingBox!;
      anchor = [round3((b.min.x + b.max.x) / 2), round3((b.min.y + b.max.y) / 2), round3(b.min.z)];
      const rb = b.clone().applyMatrix4(rot);
      anchorRotated = [round3((rb.min.x + rb.max.x) / 2), round3((rb.min.y + rb.max.y) / 2), round3(rb.min.z)];
      const pos = geo.getAttribute("position").array as Float32Array;
      if (pos.length <= 3_000_000) mesh = Float32Array.from(pos);
      thumb = thumbnail(geo, isTop ? n.color : top.color, rot, n.hole);
      geo.dispose();
    }
    const name = n.name;
    const part: MyPart = { id: newId(), name, node: libraryNode(n, name), anchor, anchorRotated, mesh, thumb, created: Date.now() };
    this.paletteTab = "mine";
    try { localStorage.setItem("forge:tab", "mine"); } catch { /* ignore */ }
    const temp = () => toast(`Saved “${name}” for now, but this browser won't keep it after you close the tab. Use the back-up button in My parts.`, "error", 7000);
    this.myParts.add(part).then(
      () => (this.myParts.persistent ? toast(`Saved “${name}” to My parts. Drag it into any design.`, "success") : temp()),
      temp,
    );
  }

  /** Where a library part goes for a drop: onto a face (its bottom on the face), or on the ground as it was. */
  private myPartWorld(p: MyPart, node: SceneNode, pl: NonNullable<ReturnType<Viewport["dropMove"]>>): THREE.Matrix4 {
    const at = new THREE.Vector3().setFromMatrixPosition(pl.world);
    if (pl.targetId) return pl.world.clone().multiply(new THREE.Matrix4().makeTranslation(-p.anchor[0], -p.anchor[1], -p.anchor[2]));
    const rot = localMatrix({ position: [0, 0, 0], rotation: node.rotation });
    return new THREE.Matrix4().makeTranslation(at.x - p.anchorRotated[0], at.y - p.anchorRotated[1], at.z - p.anchorRotated[2]).multiply(rot);
  }

  private renderMyParts(): HTMLElement {
    const items = this.myParts.items;
    const fileIn = h("input", { type: "file", accept: ".json,application/json", style: { display: "none" } });
    fileIn.addEventListener("change", async () => {
      const f = fileIn.files?.[0];
      fileIn.value = "";
      if (!f) return;
      try { const n = await this.myParts.importJson(await f.text()); toast(`Added ${n} part${n === 1 ? "" : "s"} to My parts`, "success"); }
      catch (e) { toast((e as Error).message, "error"); }
    });
    const grid = h("div", { class: "cat-grid my-grid" }, items.map((p) => {
      const more = h("span", { class: "my-more", role: "button", tabindex: "0", title: "Rename or delete", "aria-label": `Options for ${p.name}` }, "⋯");
      const b = h("button", { class: "cat-btn my-part", title: `${p.name}: drag onto a part or the ground, or click to add` },
        p.thumb ? h("img", { class: "my-thumb", src: p.thumb, alt: "", draggable: false }) : h("span", { class: "cat-icon", html: shapeIcon(p.node.kind === "group" ? "box" : p.node.kind) }),
        h("span", { class: "cat-label" }, p.name), more);
      const openMenu = (x: number, y: number) => menuAt(x, y, [
        { label: "Rename…", icon: "pen", action: () => this.renameMyPart(p) },
        { label: "Delete", icon: "trash", danger: true, action: async () => { if (await confirmDialog("Delete from My parts?", `“${p.name}” will be removed from My parts. Designs that use it keep their copy.`, "Delete", true)) void this.myParts.remove(p.id); } },
      ]);
      more.addEventListener("pointerdown", (e) => { e.stopPropagation(); e.preventDefault(); });
      more.addEventListener("click", (e) => { e.stopPropagation(); const r = more.getBoundingClientRect(); openMenu(r.left, r.bottom + 4); });
      more.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); const r = more.getBoundingClientRect(); openMenu(r.left, r.bottom + 4); } });
      b.addEventListener("contextmenu", (e) => { e.preventDefault(); openMenu(e.clientX, e.clientY); });
      this.bindMyPartDrag(b, p);
      return b;
    }));
    const wrap = h("div", { class: "my-parts" },
      items.length ? grid : null,
      h("div", { class: "my-drop" + (items.length ? "" : " empty") },
        icon("bookmark"),
        h("span", {}, items.length ? "Drag a part here to save it" : "Drag a part here from the view or the Design list to save it. Then drag it into any design, like the shapes.")),
      h("div", { class: "my-foot" },
        button("Save selected", "plus", () => { const id = this.store.selection[0]; if (id) this.saveToMyParts(id); else toast("Select a part or feature first."); }, { cls: "ghost tiny", title: "Save the selected part or feature" }),
        h("span", { class: "spacer" }),
        button(null, "export", () => download(new Blob([this.myParts.exportJson()], { type: "application/json" }), "my-parts.makin-parts.json"), { cls: "ghost tiny", title: "Back up My parts to a file (to share or move to another computer)", disabled: !items.length }),
        button(null, "import", () => fileIn.click(), { cls: "ghost tiny", title: "Add parts from a My parts file" }),
        fileIn),
      this.myParts.persistent ? null : h("p", { class: "my-warn" }, "This browser isn't keeping saved parts. Use the back-up button to keep them."),
      this.renderMaterials(),
    );
    return wrap;
  }

  private renameMyPart(p: MyPart) {
    const input = h("input", { class: "modal-input", value: p.name, spellcheck: false, "aria-label": "Name" });
    const done = () => { const v = input.value.trim(); if (v) void this.myParts.rename(p.id, v.slice(0, 80)); close(); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") done(); });
    const close = modal("Rename part", input, [button("Cancel", null, () => close(), { cls: "ghost" }), button("Rename", null, done, { cls: "primary" })]);
    setTimeout(() => { input.focus(); input.select(); }, 30);
  }

  /** Library parts drag like catalog shapes: onto a part to add to it, onto the ground as a new part. Click adds it in view. */
  private bindMyPartDrag(btn: HTMLButtonElement, p: MyPart) {
    const ghostGeo = (() => {
      let g: THREE.BufferGeometry | null = null;
      return () => {
        if (!g && p.mesh) { g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(p.mesh, 3)); g.computeVertexNormals(); }
        return g;
      };
    })();
    const addInView = () => {
      const node = placeableNode(p, uniqueName(this.store.doc.nodes, p.name));
      const at = this.vp.dropPoint();
      node.position = [round3(at[0] - p.anchorRotated[0]), round3(at[1] - p.anchorRotated[1]), round3(at[2] - p.anchorRotated[2])];
      this.store.commit((d) => d.nodes.push(node));
      this.store.select([node.id]);
    };
    btn.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); addInView(); } });
    btn.addEventListener("pointerdown", (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      const node = placeableNode(p, uniqueName(this.store.doc.nodes, p.name));
      let dragging = false;
      let placement: ReturnType<Viewport["dropMove"]> = null;
      const chip = h("div", { class: "drag-chip" + (node.hole ? " hole" : "") }, h("span", {}, p.name));
      const canvas = this.vp.renderer.domElement;
      const overCanvas = (ev: PointerEvent) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".viewport-host") === canvas.parentElement;
      const ghost = (pl: NonNullable<ReturnType<Viewport["dropMove"]>>) => {
        const g = ghostGeo();
        return g ? { geometry: g, world: this.myPartWorld(p, node, pl) } : null;
      };
      const move = (ev: PointerEvent) => {
        if (!dragging) {
          if (Math.hypot(ev.clientX - down.clientX, ev.clientY - down.clientY) < 5) return;
          dragging = true;
          document.body.append(chip);
          document.body.classList.add("catalog-dragging");
          this.vp.beginDrop();
        }
        chip.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
        if (overCanvas(ev)) {
          placement = this.vp.dropMove(ev, node, ghost);
          chip.classList.toggle("on-part", !!placement?.targetId);
        } else {
          placement = null;
          this.vp.endDrop();
          this.vp.beginDrop();
        }
      };
      const end = (ev: PointerEvent, cancelled: boolean) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        chip.remove();
        document.body.classList.remove("catalog-dragging");
        if (!dragging) { if (!cancelled) addInView(); return; }
        this.vp.endDrop();
        if (cancelled || !placement || !overCanvas(ev)) return;
        this.dropFeature(node, { ...placement, world: this.myPartWorld(p, node, placement) });
      };
      const up = (ev: PointerEvent) => end(ev, false);
      const cancel = (ev: PointerEvent) => end(ev, true);
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
    });
  }

  private sim: SimPanel | null = null;
  private motion: MotionPanel | null = null;

  /** Motion simulation: fixed parts, joints, gravity, play. Opens on a saved motion test if one is named. */
  openMotion(testId: string | null = null) {
    if (this.motion?.isOpen) { if (testId) this.motion.showTest(testId); return; }
    if (this.sim?.isOpen) this.sim.close();
    this.pattern?.close();
    this.motion = new MotionPanel({
      vp: this.vp, host: this.vp.renderer.domElement.parentElement!, store: this.store,
      openSim: (mode) => this.openSim(mode),
      setActiveTest: (id) => this.setActiveTest(id),
    }, testId);
  }

  // ---------------------------------------------------------------- saved tests (tabs above the view)

  private activeTest: string | null = null;
  private testsBar: HTMLElement | null = null;

  private setActiveTest(id: string | null) {
    this.activeTest = id;
    this.renderTests();
  }

  /** Open a saved test: set it up as it was and run it. */
  async openTest(id: string) {
    const t = this.store.doc.tests?.find((x) => x.id === id);
    if (!t) return;
    if (t.kind === "motion") {
      this.openMotion(id);
      await this.motion?.restart();
    } else {
      if (!this.store.doc.nodes.some((n) => n.id === t.fea?.partId)) { toast("The part this test was run on has been deleted.", "error"); return; }
      this.openSim("test");
      await this.sim?.openSaved(t);
    }
  }

  private deleteTest(id: string) {
    if (this.activeTest === id) { this.motion?.close(); this.sim?.close(); }
    this.store.commit((d) => { d.tests = (d.tests ?? []).filter((t) => t.id !== id); if (!d.tests.length) delete d.tests; });
  }

  /** The row of saved tests at the top of the view: click one to open and run it. */
  private renderTests() {
    const host = this.vp.renderer.domElement.parentElement!;
    if (!this.testsBar) { this.testsBar = h("div", { class: "tests-bar", role: "tablist", "aria-label": "Saved simulations" }); host.appendChild(this.testsBar); }
    const tests = this.store.doc.tests ?? [];
    this.testsBar.hidden = !tests.length;
    this.testsBar.replaceChildren(...tests.map((t) => h("div", { class: "test-tab" + (t.id === this.activeTest ? " active" : "") + ` ${t.kind}`, role: "tab", "aria-selected": String(t.id === this.activeTest) },
      h("button", { class: "test-open", title: t.kind === "fea" ? "Open this stress test and run it again" : "Open this motion test and play it", onclick: () => this.openTest(t.id) },
        icon(t.kind === "fea" ? "simulate" : "play"), h("span", {}, t.name)),
      h("button", { class: "test-x", title: "Delete this test", "aria-label": `Delete ${t.name}`, onclick: () => this.deleteTest(t.id) }, "×"))));
  }

  /** Open the simulation panel (stress test or generative design) for the selected part. */
  openSim(mode: SimMode) {
    if (this.sim?.isOpen) { this.sim.setMode(mode); return; }
    if (this.motion?.isOpen) this.motion.close();
    this.pattern?.close();
    this.sim = new SimPanel({
      openMotion: () => this.openMotion(),
      setActiveTest: (id) => this.setActiveTest(id),
      saveFea: (setup, testId) => {
        let id = testId;
        this.store.commit((d) => {
          const tests = [...(d.tests ?? [])];
          const at = tests.findIndex((t) => t.id === id);
          if (at >= 0) tests[at] = { ...tests[at], fea: setup };
          else { id = newId(); tests.push({ id, name: nextTestName(d, "fea"), kind: "fea", fea: setup }); }
          d.tests = tests;
        });
        return id!;
      },
      vp: this.vp,
      host: this.vp.renderer.domElement.parentElement!,
      selectedPart: () => {
        const id = this.store.selection[0];
        const top = id ? topLevelOf(this.store.doc.nodes, id) : undefined;
        return top && this.vp.isSolidPart(top.id) ? { id: top.id, name: top.name, material: top.material } : null;
      },
      partInfo: (id) => {
        const n = this.store.doc.nodes.find((x) => x.id === id);
        return n ? { name: n.name, material: n.material } : null;
      },
      partKey: (id) => {
        const n = this.store.doc.nodes.find((x) => x.id === id);
        return n ? geometryKey(n) + JSON.stringify([n.position, n.rotation, n.visible]) : "";
      },
      addGenerated: (name, tris, fromId, hideOriginal) => {
        const b = meshBounds(tris);
        const base: Vec3 = [round3((b.min[0] + b.max[0]) / 2), round3((b.min[1] + b.max[1]) / 2), round3(b.min[2])];
        const local = new Float32Array(tris.length);
        for (let i = 0; i < tris.length; i += 3) {
          local[i] = tris[i] - base[0]; local[i + 1] = tris[i + 1] - base[1]; local[i + 2] = tris[i + 2] - base[2];
        }
        const from = this.store.doc.nodes.find((n) => n.id === fromId);
        const node = makeNode("mesh", {
          name: uniqueName(this.store.doc.nodes, name),
          data: encodeMesh(local),
          color: from?.color ?? DEFAULT_GREY,
          material: from?.material ?? "aluminium",
          position: base,
        });
        this.store.commit((d) => {
          d.nodes.push(node);
          if (hideOriginal) { const f = d.nodes.find((n) => n.id === fromId); if (f) f.visible = false; }
        });
        this.store.select([node.id]);
      },
    }, mode);
  }

  private pattern: PatternPanel | null = null;

  /** Open the pattern panel for the selected part or feature, with a live preview. */
  openPattern() {
    const n = this.store.selected[0];
    if (!n) { toast("Select a part or a feature to pattern."); return; }
    this.pattern?.close();
    const doc = this.store.doc;
    const isTop = doc.nodes.some((t) => t.id === n.id);
    const parentWorld = isTop ? new THREE.Matrix4() : parentWorldMatrix(doc.nodes, n.id);
    const local = localMatrix(n);
    // Sensible starting values: holes in a part go in a circle; parts line up with a gap.
    const width = this.sizeAlongX(n);
    const ghostsFor = (st: PatternState) => patternMatrices(st, local).map((m) => ({ node: n, world: parentWorld.clone().multiply(m) }));
    this.pattern = new PatternPanel(
      this.vp.renderer.domElement.parentElement!,
      n.name,
      isTop ? "Copies go around the design's centre (the grid origin)." : "Copies go around the part's centre.",
      { type: isTop ? "linear" : "circular", spacing: Math.round((width + 5) * 10) / 10, count: isTop ? 3 : 6 },
      (st) => this.vp.features.showPatternGhosts(ghostsFor(st), (id) => this.vp.entryGeometry(id)),
      (st) => {
        const made: string[] = [];
        this.store.commit((d) => {
          const where = findParent(d.nodes, n.id);
          if (!where) return;
          const orig = where.list[where.index];
          const linkId = st.link ? (orig.linkId ?? newId()) : undefined;
          if (linkId) orig.linkId = linkId;
          const base = orig.name.replace(/ \d+$/, "");
          patternMatrices(st, localMatrix(orig)).forEach((m, i) => {
            const c = cloneNode(orig, true);
            const { position, rotation, mirror } = decompose(m);
            c.position = position; c.rotation = rotation; c.mirror = mirror || undefined;
            c.linkId = linkId;
            c.name = `${base} ${i + 2}`;
            where.list.splice(where.index + 1 + i, 0, c);
            made.push(c.id);
          });
        });
        this.vp.features.showPatternGhosts([], () => null);
        this.pattern = null;
        toast(`Pattern created: ${made.length + 1} in total${st.link ? ", all linked" : ""}.`, "success");
      },
      () => { this.vp.features.showPatternGhosts([], () => null); this.pattern = null; },
    );
  }

  showHelp() {
    const body = h("div", { class: "help" },
      this.section("Get started",
        h("ol", { class: "steps" },
          h("li", {}, h("b", {}, "Drag shapes"), " from the left onto the grid, or onto a part to build on its face."),
          h("li", {}, h("b", {}, "Drag holes"), " onto a part to cut straight through it."),
          h("li", {}, h("b", {}, "Push and pull"), " the white handles to resize. Click a part, then click again to pick a feature inside it."),
          h("li", {}, h("b", {}, "Move"), " by dragging the selected part or feature, or press the ", h("b", {}, "Move"), " button above it for arrows."),
          h("li", {}, h("b", {}, "Round edges"), " with fillets or chamfers on any shape or part."),
          h("li", {}, h("b", {}, "Save your own parts"), " by dragging them onto the shapes panel. They appear under ", h("b", {}, "My parts"), ", ready to drag into any design."),
          h("li", {}, h("b", {}, "Simulate"), " a part: click the faces it's held by and loaded on, then run a stress test, or let generative design find a lighter shape."),
          h("li", {}, h("b", {}, "Export"), " STEP for other CAD programs, or STL / 3MF for your slicer."),
        ),
      ),
      h("div", { class: "help-cols" },
        this.section("Mouse",
          h("div", { class: "kv" },
            h("span", {}, "Orbit"), h("span", {}, "Left-drag or middle-drag"),
            h("span", {}, "Pan"), h("span", {}, "Right-drag, or ⇧ with a drag"),
            h("span", {}, "Zoom"), h("span", {}, "Scroll"),
            h("span", {}, "Select many"), h("span", {}, "⇧ Click"),
            h("span", {}, "Pick a feature"), h("span", {}, "Click a part twice"),
            h("span", {}, "Adjust a number"), h("span", {}, "Drag its label"),
            h("span", {}, "Skip snapping"), h("span", {}, "Hold ⌥ while dragging"),
          ),
        ),
        this.section("Keyboard", this.shortcutList()),
      ),
      h("p", { class: "muted small" }, "Your work autosaves in this browser. Use Save for a project file you can keep or share."),
    );
    modal("How Makin' Stuff works", body, []);
  }

  private shortcutList() {
    const rows: [string, string][] = [
      ["W / E", "Move / rotate arrows"], ["S", "Sketch"], ["H", "Toggle hole"], ["⌘G / ⇧⌘G", "Group / ungroup"],
      ["⌘D", "Duplicate"], ["⌫", "Delete"], ["Arrows", "Nudge (⇧ ×10)"], ["PgUp / PgDn", "Nudge up / down"],
      ["F", "Zoom to fit"], ["0 1 3 7", "Iso / front / right / top"], ["T", "Simulate"], ["⌘E", "Export"], ["?", "This help"],
    ];
    return h("div", { class: "kv" }, rows.flatMap(([k, v]) => [h("span", { class: "kbd" }, k), h("span", {}, v)]));
  }

  private inspectNode(n: SceneNode) {
    const top = topLevelOf(this.store.doc.nodes, n.id)!;
    const isTop = top.id === n.id;
    const def = KINDS[n.kind];
    const name = h("input", { class: "name-input", value: n.name, spellcheck: false });
    name.addEventListener("change", () => this.edit(n.id, (m) => { m.name = name.value.trim() || def.label; }));
    name.addEventListener("keydown", (e) => { if (e.key === "Enter") name.blur(); });
    const err = isTop ? this.vp.errorFor(n.id) : undefined;
    const out = h("div", {});
    put(out, 
      h("div", { class: "insp-title" }, icon(n.kind, "title-icon"), name),
      !isTop ? h("div", { class: "note" }, "Part of ", h("a", { href: "#", onclick: (e: Event) => { e.preventDefault(); this.store.select([top.id]); } }, top.name), ". Changes here update the whole group.") : null,
      err ? h("div", { class: "callout error" }, err) : null,
      n.linkId && linkedCount(this.store.doc, n.linkId) > 1
        ? h("div", { class: "callout link" }, icon("link"),
            h("span", {}, `Linked with ${linkedCount(this.store.doc, n.linkId) - 1} other cop${linkedCount(this.store.doc, n.linkId) - 1 === 1 ? "y" : "ies"}. Edits update all of them.`),
            button("Unlink", "unlink", () => this.unlinkSelection(), { cls: "ghost small" }))
        : null,
      n.kind !== "mesh"
        ? segmented(
            [
              { value: "solid", label: "Solid", icon: "solid" },
              { value: "hole", label: "Hole", icon: "hole" },
            ],
            n.hole ? "hole" : "solid",
            (v) => this.edit(n.id, (m) => { m.hole = v === "hole"; }),
            "full",
          )
        : null,
      n.hole && isTop ? h("p", { class: "muted small pad" }, "This hole isn't cutting anything yet. Drag holes from the catalog straight onto a part, or select this hole and a part and press Group.") : null,
    );

    // Dimensions
    if (def.params.length) {
      put(out, 
        this.section("Dimensions",
          h("div", { class: "fields" },
            def.params.map((p) =>
              this.field("p-" + p.key, numField(p.label, n.params[p.key] ?? def.defaults[p.key],
                (v) => this.edit(n.id, (m) => { m.params[p.key] = v; }, true),
                (v) => this.edit(n.id, (m) => { m.params[p.key] = v; }),
                { unit: p.unit, min: p.min, max: p.max, integer: p.integer, step: p.step })),
            ),
          ),
        ),
      );
    }
    if (n.kind === "profile") put(out,
      button("Edit sketch", "pen", () => this.editSketch(n.id), { cls: "primary", title: "Reopen this sketch to change its shape (or double-click it)" }),
      !n.sketch && n.points ? this.pointsEditor(n) : null,
    );
    if (n.kind === "step") put(out, h("p", { class: "muted small pad" }, "Imported STEP solid. You can move it, round its edges, group it with holes, and export it again."));
    if (n.kind === "mesh") put(out, h("p", { class: "muted small pad" }, "Imported mesh. It can be viewed, moved and exported to STL / 3MF, but it has no solid geometry, so it can't be combined or exported to STEP."));

    // Placement
    const axes: ("x" | "y" | "z")[] = ["x", "y", "z"];
    put(out, 
      this.section("Position",
        h("div", { class: "fields three" },
          axes.map((a, i) => this.field("pos-" + a, numField(a.toUpperCase(), n.position[i],
            (v) => this.edit(n.id, (m) => { m.position[i] = v; }, true),
            (v) => this.edit(n.id, (m) => { m.position[i] = v; }),
            { unit: "mm", axis: a, step: this.vp.snap || 1 }))),
        ),
      ),
      this.section("Rotation",
        h("div", { class: "fields three" },
          axes.map((a, i) => this.field("rot-" + a, numField(a.toUpperCase(), n.rotation[i],
            (v) => this.edit(n.id, (m) => { m.rotation[i] = v; }, true),
            (v) => this.edit(n.id, (m) => { m.rotation[i] = v; }),
            { unit: "°", axis: a, step: 15 }))),
        ),
      ),
    );

    // Edges
    if (def.edges) {
      put(out, 
        this.section("Edges",
          segmented(
            [{ value: "none", label: "Sharp" }, { value: "fillet", label: "Round" }, { value: "chamfer", label: "Chamfer" }],
            n.edge.type,
            (v) => this.edit(n.id, (m) => { m.edge.type = v; }),
            "full",
          ),
          n.edge.type !== "none"
            ? h("div", { class: "fields" },
                this.field("edge-size", numField(n.edge.type === "fillet" ? "Radius" : "Distance", n.edge.size,
                  (v) => this.edit(n.id, (m) => { m.edge.size = v; }, true),
                  (v) => this.edit(n.id, (m) => { m.edge.size = v; }),
                  { unit: "mm", min: 0.01, step: 0.25 })),
                h("div", { class: "num-field" }, h("label", { class: "num-label static" }, "Which edges"),
                  h("select", { class: "select", onchange: (e: Event) => this.edit(n.id, (m) => { m.edge.which = (e.target as HTMLSelectElement).value as any; }) },
                    ([["all", "All edges"], ["top", "Top edges"], ["bottom", "Bottom edges"], ["vertical", "Vertical edges"]] as const).map(([v, l]) => h("option", { value: v, selected: n.edge.which === v }, l)))),
              )
            : null,
        ),
      );
    }

    // Appearance (top-level bodies only; group children inherit the group's look)
    if (isTop && !n.hole) put(out, this.appearance([n]));

    // Copy, mirror, pattern
    put(out, this.copyMirrorSection(n));

    // Actions
    put(out, 
      h("div", { class: "actions" },
        n.kind === "group" ? button("Ungroup", "ungroup", () => this.ungroup(), { title: "Ungroup (⇧⌘G)" }) : null,
        isTop ? button("Drop to floor", "floor", () => this.dropToFloor(), { title: "Rest on the ground plane" }) : null,
        button("Delete", "trash", () => this.deleteSelected(), { cls: "danger", title: "Delete (⌫)" }),
      ),
    );
    return out;
  }

  private pointsEditor(n: SceneNode) {
    const pts = n.points ?? [];
    const list = h("div", { class: "points" });
    pts.forEach((p, i) => {
      list.append(
        h("div", { class: "point-row" },
          h("span", { class: "muted small idx" }, String(i + 1)),
          this.field(`pt-${i}-x`, numField("X", p[0], (v) => this.edit(n.id, (m) => { m.points![i][0] = v; }, true), (v) => this.edit(n.id, (m) => { m.points![i][0] = v; }), { axis: "x" })),
          this.field(`pt-${i}-y`, numField("Y", p[1], (v) => this.edit(n.id, (m) => { m.points![i][1] = v; }, true), (v) => this.edit(n.id, (m) => { m.points![i][1] = v; }), { axis: "y" })),
          button(null, "x", () => this.edit(n.id, (m) => { if (m.points!.length > 3) m.points!.splice(i, 1); else toast("A sketch needs at least 3 points"); }), { cls: "ghost tiny", title: "Remove point" }),
        ),
      );
    });
    const details = h("details", { class: "insp-section" }, h("summary", {}, `Outline points (${pts.length})`), list,
      button("Add point", "plus", () => this.edit(n.id, (m) => {
        const a = m.points![m.points!.length - 1], b = m.points![0];
        m.points!.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      }), { cls: "ghost small" }));
    return details;
  }

  private appearance(nodes: SceneNode[]) {
    const first = nodes[0];
    const setAll = (fn: (m: SceneNode) => void) => this.store.commit((d) => nodes.forEach((n) => { const m = findNode(d.nodes, n.id); if (m) fn(m); }));
    const colorInput = h("input", { type: "color", value: first.color, title: "Custom colour" });
    colorInput.addEventListener("input", () => this.store.preview((d) => nodes.forEach((n) => { const m = findNode(d.nodes, n.id); if (m) m.color = colorInput.value; })));
    colorInput.addEventListener("change", () => this.commitPreview());
    return this.section("Appearance",
      (() => {
        const ids = Object.keys(MATERIALS) as MaterialId[];
        const sel = h("select", {
          class: "mat-select", "aria-label": "Material",
          onchange: () => {
            const id = sel.value as MaterialId;
            setAll((m) => { m.color = colorForMaterial(m.material, m.color, id); m.material = id; });
          },
        }, [...new Set(ids.map((id) => MATERIALS[id].group))].map((g) => h("optgroup", { label: g },
          ids.filter((id) => MATERIALS[id].group === g).map((id) => h("option", { value: id, selected: first.material === id }, MATERIALS[id].label))))) as HTMLSelectElement;
        return h("label", { class: "mat-select-row" }, h("span", { class: "muted small" }, "Material"), sel);
      })(),
      h("div", { class: "swatches" },
        PALETTE.map((c) => h("button", { class: `sw${first.color.toLowerCase() === c ? " active" : ""}`, style: { background: c }, title: c, onclick: () => setAll((m) => { m.color = c; }) })),
        h("label", { class: "sw custom", title: "Custom colour" }, colorInput),
      ),
    );
  }

  private inspectMulti(sel: SceneNode[]) {
    const tops = this.store.selectedTop;
    const out = h("div", {},
      h("div", { class: "insp-title" }, icon("group", "title-icon"), h("h3", {}, `${sel.length} selected`)),
    );
    const canGroup = tops.length >= 2 && !tops.some((n) => containsKind(n, "mesh"));
    put(out, 
      h("div", { class: "actions" },
        button("Group", "group", () => this.group(), { cls: "primary", disabled: !canGroup, title: canGroup ? "Combine into one body; holes cut the solids (⌘G)" : "Select two or more bodies (imported meshes can't be grouped)" }),
      ),
      h("p", { class: "muted small pad" }, "Grouping fuses solids together and cuts away any holes."),
    );
    if (tops.length >= 2) {
      const al = (axis: 0 | 1 | 2, mode: "min" | "mid" | "max", iconName: string, title: string) =>
        button(null, iconName, () => this.align(axis, mode), { title, cls: "ghost" });
      put(out, this.section("Align",
        h("div", { class: "align-grid" },
          h("span", { class: "muted small" }, "X"), al(0, "min", "alignL", "Align left"), al(0, "mid", "alignC", "Align centres on X"), al(0, "max", "alignR", "Align right"),
          h("span", { class: "muted small" }, "Y"), al(1, "min", "alignL", "Align front"), al(1, "mid", "alignC", "Align centres on Y"), al(1, "max", "alignR", "Align back"),
          h("span", { class: "muted small" }, "Z"), al(2, "min", "alignL", "Align bottoms"), al(2, "mid", "alignC", "Align centres on Z"), al(2, "max", "alignR", "Align tops"),
        ),
      ));
    }
    const solids = tops.filter((n) => !n.hole);
    if (solids.length) put(out, this.appearance(solids));
    put(out, 
      h("div", { class: "actions" },
        button("Duplicate", "copy", () => this.duplicate()),
        button("Drop to floor", "floor", () => this.dropToFloor()),
        button("Delete", "trash", () => this.deleteSelected(), { cls: "danger" }),
      ),
    );
    return out;
  }

  // =================================================================== actions

  addShape(item: CatalogItem | ShapeKind) {
    const it: CatalogItem = typeof item === "string" ? solid(item, KINDS[item].label) : item;
    const node = this.catalogNode(it);
    node.position = this.vp.dropPoint();
    this.store.commit((d) => d.nodes.push(node));
    this.store.select([node.id]);
  }

  /** Where to put an imported part of this width: beside the existing design, so nothing overlaps. */
  private freeSpot(width: number): Vec3 {
    const box = this.vp.worldBox(this.store.doc.nodes.map((n) => n.id));
    if (box.isEmpty()) return this.vp.dropPoint();
    const gap = Math.max(10, width * 0.15);
    return [round3(box.max.x + gap + width / 2), round3((box.min.y + box.max.y) / 2), 0];
  }

  /** The first palette colour not already used by a body, so new shapes stand apart. */
  /** New shapes start in CAD light grey; colour and material are easy to change afterwards. */
  private nextColor(): string {
    return DEFAULT_GREY;
  }

  /** Apply a material to parts. Natural materials bring their own colour; plastics keep yours. */
  applyMaterial(ids: string[], id: MaterialId) {
    this.store.commit((d) => {
      for (const pid of ids) {
        const n = d.nodes.find((x) => x.id === pid);
        if (!n || n.kind === "mesh" && id === "resin") continue;
        n.color = colorForMaterial(n.material, n.color, id);
        n.material = id;
      }
    });
  }

  private renderMaterials(): HTMLElement {
    const ids = Object.keys(MATERIALS) as MaterialId[];
    const imgs = new Map<MaterialId, HTMLImageElement>();
    const thumbs = (this.matThumbs ??= materialThumbnails(ids, (id) => MATERIALS[id].defaultColor, 96, (id, url) => {
      thumbs[id] = url;
      const img = imgs.get(id);
      if (img) img.src = url;
    }));
    let open = false;
    try { open = localStorage.getItem("forge:materials") === "1"; } catch { /* ignore */ }
    const groups = [...new Set(ids.map((id) => MATERIALS[id].group))];
    const grid = h("div", { class: "mat-groups" }, groups.map((g) => h("div", { class: "mat-group" },
      h("div", { class: "mat-group-title" }, g),
      h("div", { class: "mat-grid" }, ids.filter((id) => MATERIALS[id].group === g).map((id) => {
        const img = h("img", { src: thumbs[id], alt: "", draggable: false }) as HTMLImageElement;
        imgs.set(id, img);
        const b = h("button", { class: "mat-item", "data-material": id, title: `${MATERIALS[id].label}: click to apply to the selected part, or drag onto a part` },
          img, h("span", {}, MATERIALS[id].label.replace(/ \(.*\)/, "")));
        this.bindMaterialDrag(b, id, () => thumbs[id]);
        return b;
      })))));
    grid.hidden = !open;
    const toggle = h("button", { class: "more-btn" + (open ? " open" : "") }, h("span", {}, "Materials"), icon("chevron"));
    this.openMaterials = () => { if (!open) toggle.click(); };
    toggle.addEventListener("click", () => {
      open = !open;
      grid.hidden = !open;
      toggle.classList.toggle("open", open);
      try { localStorage.setItem("forge:materials", open ? "1" : "0"); } catch { /* ignore */ }
    });
    return h("div", { class: "materials-section" }, toggle, grid);
  }
  private matThumbs?: Record<string, string>;
  private catalogButtons = new Map<string, HTMLButtonElement>();
  private openMore: () => void = () => {};
  private openMaterials: () => void = () => {};

  private bindMaterialDrag(btn: HTMLButtonElement, id: MaterialId, thumbOf: () => string) {
    btn.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      const ids = this.store.selectedTop.map((n) => n.id);
      if (ids.length) this.applyMaterial(ids, id); else toast("Select a part first, or drag the material onto one.");
    });
    btn.addEventListener("pointerdown", (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      let dragging = false;
      let target: string | null = null;
      const chip = h("div", { class: "drag-chip" }, h("img", { src: thumbOf(), alt: "", class: "chip-mat" }), h("span", {}, MATERIALS[id].label));
      const move = (ev: PointerEvent) => {
        if (!dragging) {
          if (Math.hypot(ev.clientX - down.clientX, ev.clientY - down.clientY) < 5) return;
          dragging = true;
          document.body.append(chip);
          document.body.classList.add("catalog-dragging");
        }
        chip.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
        const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".viewport-host");
        const hit = over ? this.vp.hitTest(ev, (pid) => this.vp.isSolidPart(pid)) : null;
        if ((hit?.id ?? null) !== target) {
          target = hit?.id ?? null;
          this.vp.setDropTarget(target);
        }
        chip.classList.toggle("on-part", !!target);
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        chip.remove();
        document.body.classList.remove("catalog-dragging");
        this.vp.setDropTarget(null);
        if (!dragging) {
          const ids = [...new Set(this.store.selection.map((sid) => topLevelOf(this.store.doc.nodes, sid)?.id).filter((x): x is string => !!x))];
          if (!ids.length) { toast("Select a part first, or drag the material onto a part."); return; }
          this.applyMaterial(ids, id);
          return;
        }
        if (target) this.applyMaterial([target], id);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
  }

  startSketch() {
    // With a construction plane selected, sketch straight onto it.
    const sel = this.store.selected[0];
    const onPlane = sel && sel.kind === "plane" ? worldMatrix(this.store.doc.nodes, sel.id) : undefined;
    this.store.select([]);
    this.vp.sketch.start(onPlane ? { onPlane } : {});
    this.renderToolbar();
  }

  /** Re-open a sketch feature in sketch mode, on its own plane. */
  editSketch(id: string) {
    const n = findNode(this.store.doc.nodes, id);
    if (!n || n.kind !== "profile") return;
    const entities = n.sketch ?? pointsToEntities(n.points ?? []);
    this.store.select([]);
    this.vp.sketch.start({ edit: { id, plane: worldMatrix(this.store.doc.nodes, id), entities, hole: n.hole } });
    this.renderToolbar();
  }

  private finishSketch(r: SketchResult) {
    this.vp.restoreUp();
    if (r.editId) {
      this.store.commit((d) => {
        const n = findNode(d.nodes, r.editId!);
        if (n) { n.sketch = r.entities; n.points = undefined; n.hole = r.hole; }
      });
      this.store.select([r.editId]);
      this.renderToolbar();
      toast("Sketch updated.", "success");
      return;
    }
    const node = makeNode("profile", {
      name: uniqueName(this.store.doc.nodes, r.hole ? "Sketch cut" : "Sketch"),
      hole: r.hole,
      color: this.nextColor(),
      sketch: r.entities,
      params: { height: 10 },
    });
    const target = r.targetId ? this.store.doc.nodes.find((n) => n.id === r.targetId) : undefined;
    if (!target) {
      const local = decompose(r.plane);
      node.position = local.position;
      node.rotation = local.rotation;
      this.store.commit((d) => d.nodes.push(node));
    } else {
      this.store.commit((d) => {
        const idx = d.nodes.findIndex((n) => n.id === target.id);
        let part = d.nodes[idx];
        if (part.kind !== "group") {
          const inner = cloneNode(part);
          inner.id = newId();
          inner.name = KINDS[part.kind].label;
          inner.position = [0, 0, 0];
          inner.rotation = [0, 0, 0];
          part = makeNode("group", { id: part.id, name: part.name, color: part.color, material: part.material, position: part.position, rotation: part.rotation, children: [inner] });
          d.nodes[idx] = part;
        }
        // A cut starts at the face and goes into the part; a boss grows out of the face.
        const world = r.plane.clone();
        if (r.hole) world.multiply(new THREE.Matrix4().makeTranslation(0, 0, -10));
        const local = toLocal(localMatrix(part), world);
        node.position = local.position;
        node.rotation = local.rotation;
        if (r.hole) node.params.height = 10 + 1; // pokes 1 mm out of the face so the cut is clean
        part.children!.push(node);
      });
      this.expanded.add(target.id);
    }
    this.store.select([node.id]);
    this.renderToolbar();
    toast(r.hole ? "Cut created. Drag the handle to set its depth." : "Sketch extruded. Drag the top handle to set its height.", "success");
  }

  deleteSelected() {
    const ids = new Set(this.store.selection);
    if (!ids.size) return;
    this.store.commit((d) => {
      const strip = (list: SceneNode[]): SceneNode[] => list.filter((n) => !ids.has(n.id)).map((n) => (n.children ? { ...n, children: strip(n.children) } : n));
      d.nodes = strip(d.nodes).filter((n) => n.kind !== "group" || (n.children && n.children.length > 0));
    });
    this.store.select([]);
  }

  duplicate() {
    this.copySelection(false);
  }

  /** Copy the selection (whole parts or features inside a part). Linked copies stay identical when edited. */
  copySelection(link: boolean) {
    const sel = this.store.selected;
    if (!sel.length) return;
    const made: string[] = [];
    this.store.commit((d) => {
      for (const n0 of sel) {
        const where = findParent(d.nodes, n0.id);
        if (!where) continue;
        const n = where.list[where.index];
        const c = cloneNode(n, true);
        c.name = uniqueName(d.nodes, n.name.replace(/ \d+$/, ""));
        // Place the copy beside the original, along X in its parent's frame
        const w = this.sizeAlongX(n) + 4;
        c.position = [round3(n.position[0] + w), n.position[1], n.position[2]];
        if (link) {
          const id = n.linkId ?? newId();
          n.linkId = id;
          c.linkId = id;
        } else {
          // A plain copy is independent all the way down: its features get their own link ids too,
          // so editing a hole in the copy never changes the original.
          c.linkId = undefined;
          const fresh = new Map<string, string>();
          const relink = (x: SceneNode) => {
            if (x.linkId) { if (!fresh.has(x.linkId)) fresh.set(x.linkId, newId()); x.linkId = fresh.get(x.linkId); }
            x.children?.forEach(relink);
          };
          c.children?.forEach(relink);
        }
        where.list.splice(where.index + 1, 0, c);
        made.push(c.id);
      }
    });
    this.store.select(made);
    toast(link ? "Linked copy made. Edits to either now update both. Right-click › Unlink to separate them." : "Copied. The copy can be edited on its own.", "success", 3800);
  }

  /** Rough width of a node along its parent's X, for placing copies next to it. */
  private sizeAlongX(n: SceneNode): number {
    const top = this.store.doc.nodes.find((t) => t.id === n.id);
    if (top) { const b = this.vp.worldBox([n.id]); if (!b.isEmpty()) return b.max.x - b.min.x; }
    const g = previewGeometry(n);
    if (g) { g.computeBoundingBox(); const b = g.boundingBox!; g.dispose(); return b.max.x - b.min.x; }
    return 10;
  }

  /**
   * Mirror across the X, Y or Z centre plane.
   * - "flip": mirror in place (about the part's own centre)
   * - "copy" / "link": a mirrored copy across the parent's centre plane (the world centre for whole parts)
   */
  mirrorSelection(axis: 0 | 1 | 2, mode: "flip" | "copy" | "link") {
    const sel = this.store.selected;
    if (!sel.length) return;
    const S = new THREE.Matrix4().makeScale(axis === 0 ? -1 : 1, axis === 1 ? -1 : 1, axis === 2 ? -1 : 1);
    const made: string[] = [];
    this.store.commit((d) => {
      for (const n0 of sel) {
        const where = findParent(d.nodes, n0.id);
        if (!where) continue;
        const n = where.list[where.index];
        let plane = S;
        const isTop = d.nodes.some((t) => t.id === n.id);
        if (mode !== "flip" && isTop) {
          // A whole part sitting across the centre plane would land on itself: mirror about its far side instead,
          // so the copy appears right beside it. Parts off to one side mirror across the centre (symmetric pairs).
          const b = this.vp.worldBox([n.id]);
          const lo = b.min.getComponent(axis), hi = b.max.getComponent(axis);
          if (!b.isEmpty() && lo < -1e-6 && hi > 1e-6) {
            const c = new THREE.Vector3().setComponent(axis, hi);
            plane = new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(S).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
          }
        }
        if (mode === "flip") {
          // About the part's own centre, in its parent's frame
          const c = this.centreInParent(n);
          plane = new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(S).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
        }
        const m = plane.clone().multiply(localMatrix(n));
        const { position, rotation, mirror } = decompose(m);
        if (mode === "flip") {
          n.position = position; n.rotation = rotation; n.mirror = mirror || undefined;
          made.push(n.id);
          continue;
        }
        const c = cloneNode(n, true);
        c.name = uniqueName(d.nodes, n.name.replace(/ \d+$/, "") + " (mirrored)");
        c.position = position; c.rotation = rotation; c.mirror = mirror || undefined;
        if (mode === "link") { const id = n.linkId ?? newId(); n.linkId = id; c.linkId = id; } else c.linkId = undefined;
        where.list.splice(where.index + 1, 0, c);
        made.push(c.id);
      }
    });
    this.store.select(made);
    const ax = "XYZ"[axis];
    toast(mode === "flip" ? `Mirrored across ${ax}.` : mode === "link" ? `Linked mirror copy across ${ax}: edits to either update both.` : `Mirror copy across ${ax}.`, "success", 3400);
  }

  /** Centre of a node's shape, expressed in its parent's frame. */
  private centreInParent(n: SceneNode): THREE.Vector3 {
    const doc = this.store.doc;
    const g = previewGeometry(n);
    let world: THREE.Vector3;
    if (doc.nodes.some((t) => t.id === n.id)) {
      const b = this.vp.worldBox([n.id]);
      world = b.isEmpty() ? new THREE.Vector3(...n.position) : b.getCenter(new THREE.Vector3());
      return world; // top level: parent frame is the world
    }
    if (g) {
      g.computeBoundingBox();
      world = g.boundingBox!.getCenter(new THREE.Vector3()).applyMatrix4(worldMatrix(doc.nodes, n.id));
      g.dispose();
    } else world = new THREE.Vector3().setFromMatrixPosition(worldMatrix(doc.nodes, n.id));
    return world.applyMatrix4(parentWorldMatrix(doc.nodes, n.id).invert());
  }

  unlinkSelection() {
    const ids = new Set(this.store.selection);
    this.store.commit((d) => {
      const walk = (list: SceneNode[]) => list.forEach((n) => { if (ids.has(n.id)) n.linkId = undefined; if (n.children) walk(n.children); });
      walk(d.nodes);
    });
    toast("Unlinked. This copy can now be edited on its own.", "success");
  }

  toggleHole() {
    const sel = this.store.selected.filter((n) => n.kind !== "mesh");
    if (!sel.length) return;
    const to = !sel[0].hole;
    this.store.commit((d) => sel.forEach((n) => { const m = findNode(d.nodes, n.id); if (m) m.hole = to; }));
  }

  group() {
    const tops = this.store.selectedTop;
    if (tops.length < 2) { toast("Select two or more bodies to group"); return; }
    if (tops.some((n) => containsKind(n, "mesh"))) { toast("Imported meshes can't be grouped yet", "error"); return; }
    const box = this.vp.worldBox(tops.map((n) => n.id));
    const c = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    const origin: Vec3 = [round3(c.x), round3(c.y), box.isEmpty() ? 0 : round3(box.min.z)];
    const firstSolid = tops.find((n) => !n.hole) ?? tops[0];
    const allHoles = tops.every((n) => n.hole);
    const ids = new Set(tops.map((n) => n.id));
    const group = makeNode("group", {
      name: uniqueName(this.store.doc.nodes, allHoles ? "Hole group" : "Group"),
      color: firstSolid.color,
      material: firstSolid.material,
      hole: allHoles,
      position: origin,
      children: tops.map((n) => {
        const k = cloneNode(n);
        k.position = [round3(n.position[0] - origin[0]), round3(n.position[1] - origin[1]), round3(n.position[2] - origin[2])];
        return k;
      }),
    });
    this.store.commit((d) => {
      const idx = d.nodes.findIndex((n) => ids.has(n.id));
      d.nodes = d.nodes.filter((n) => !ids.has(n.id));
      d.nodes.splice(Math.max(0, idx), 0, group);
    });
    this.store.select([group.id]);
  }

  ungroup() {
    const groups = this.store.selectedTop.filter((n) => n.kind === "group");
    if (!groups.length) return;
    const newIds: string[] = [];
    this.store.commit((d) => {
      for (const g of groups) {
        const idx = d.nodes.findIndex((n) => n.id === g.id);
        if (idx < 0) continue;
        const gm = localMatrix(g);
        const kids = (g.children ?? []).map((c) => {
          const k = cloneNode(c);
          const { position, rotation, mirror } = decompose(gm.clone().multiply(localMatrix(c)));
          k.position = position; k.rotation = rotation; k.mirror = mirror || undefined;
          if (!k.hole || k.kind === "group") { k.color = g.color; k.material = g.material; }
          newIds.push(k.id);
          return k;
        });
        d.nodes.splice(idx, 1, ...kids);
      }
    });
    this.store.select(newIds);
  }

  dropToFloor() {
    const tops = this.store.selectedTop;
    const moves = tops.map((n) => ({ id: n.id, dz: -this.vp.worldBox([n.id]).min.z })).filter((m) => Number.isFinite(m.dz));
    this.store.commit((d) => moves.forEach((mv) => { const n = findNode(d.nodes, mv.id); if (n) n.position[2] = round3(n.position[2] + mv.dz); }));
  }

  align(axis: 0 | 1 | 2, mode: "min" | "mid" | "max") {
    const tops = this.store.selectedTop;
    const all = this.vp.worldBox(tops.map((n) => n.id));
    const pick = (b: THREE.Box3) => {
      const lo = b.min.getComponent(axis), hi = b.max.getComponent(axis);
      return mode === "min" ? lo : mode === "max" ? hi : (lo + hi) / 2;
    };
    const target = pick(all);
    const moves = tops.map((n) => ({ id: n.id, d: target - pick(this.vp.worldBox([n.id])) }));
    this.store.commit((doc) => moves.forEach((mv) => { const n = findNode(doc.nodes, mv.id); if (n) n.position[axis] = round3(n.position[axis] + mv.d); }));
  }

  nudge(dx: number, dy: number, dz: number) {
    const tops = this.store.selectedTop;
    if (!tops.length) return;
    this.store.commit((d) => tops.forEach((n) => {
      const m = findNode(d.nodes, n.id)!;
      m.position = [round3(m.position[0] + dx), round3(m.position[1] + dy), round3(m.position[2] + dz)];
    }));
  }

  newDoc() {
    if (this.vp.sketch.active) this.vp.sketch.cancel();
    const had = this.store.doc.nodes.length > 0;
    this.store.loadDoc({ version: 1, name: "Untitled design", nodes: [] });
    if (had) toast("New design. ⌘Z brings back the previous one.", "info", 4000);
    this.vp.view("iso");
  }


  // =================================================================== files

  saveProject() {
    const d = this.store.doc;
    download(new Blob([JSON.stringify(d)], { type: "application/json" }), `${safeFilename(d.name)}.makin.json`);
    toast("Project saved to your Downloads", "success");
  }

  async importFiles(files: File[]) {
    for (const f of files) {
      const ext = f.name.split(".").pop()!.toLowerCase();
      try {
        if (ext === "json") {
          const doc = sanitizeDoc(JSON.parse(await f.text()));
          if (!doc) throw new Error("Not a Makin' Stuff project file");
          this.store.loadDoc(doc);
          setTimeout(() => this.vp.focus(), 800);
          toast(`Opened ${doc.name}`, "success");
        } else if (ext === "step" || ext === "stp") {
          if (!this.kernelReady) throw new Error("The CAD kernel is still starting, try again in a moment");
          toast(`Reading ${f.name}…`);
          const text = await f.text();
          const info = await this.kernel.inspectStep(text);
          const [[x0, y0, z0], [x1, y1]] = info.bounds;
          const dp = this.freeSpot(x1 - x0);
          const node = makeNode("step", {
            name: uniqueName(this.store.doc.nodes, f.name.replace(/\.[^.]+$/, "")),
            data: text,
            color: "#9aa4b1",
            material: "aluminium",
            position: [round3(dp[0] - (x0 + x1) / 2), round3(dp[1] - (y0 + y1) / 2), round3(-z0)],
          });
          this.store.commit((d) => d.nodes.push(node));
          this.store.select([node.id]);
          setTimeout(() => this.vp.focus([node.id]), 500);
          toast(`Imported ${f.name} (${info.solids} solid${info.solids === 1 ? "" : "s"})`, "success");
        } else if (["stl", "3mf", "obj"].includes(ext)) {
          const parts = await loadMeshFile(f);
          let minX = Infinity, maxX = -Infinity;
          for (const p of parts) for (let i = 0; i < p.positions.length; i += 3) { minX = Math.min(minX, p.positions[i]); maxX = Math.max(maxX, p.positions[i]); }
          const dp = this.freeSpot(maxX - minX);
          const nodes = parts.map((p, i) => makeNode("mesh", {
            name: uniqueName(this.store.doc.nodes, p.name),
            data: encodeMesh(p.positions),
            color: p.color && p.color !== "#ffffff" ? p.color : PALETTE[(this.store.doc.nodes.length + i) % PALETTE.length],
            material: "pla",
            position: [dp[0], dp[1], 0],
          }));
          this.store.commit((d) => d.nodes.push(...nodes));
          this.store.select(nodes.map((n) => n.id));
          setTimeout(() => this.vp.focus(nodes.map((n) => n.id)), 100);
          const tris = parts.reduce((a, p) => a + p.positions.length / 9, 0);
          toast(`Imported ${f.name} (${Math.round(tris).toLocaleString()} triangles)`, "success");
        } else {
          toast(`Can't open .${ext} files`, "error");
        }
      } catch (e) {
        toast(`${f.name}: ${(e as Error).message}`, "error", 6000);
      }
    }
  }

  exportDialog() {
    const sel = this.store.selectedTop;
    let format: "step" | "stl" | "3mf" = "3mf";
    let scope: "all" | "selection" = sel.length ? "selection" : "all";
    let fine = false;
    const nameInput = h("input", { class: "text-input", value: safeFilename(this.store.doc.name) });
    const body = h("div", { class: "export" });
    const render = () => {
      body.innerHTML = "";
      const card = (f: typeof format, title: string, desc: string, ext: string) =>
        h("button", { class: `format-card${format === f ? " active" : ""}`, onclick: () => { format = f; render(); } },
          h("span", { class: "fmt-ext" }, ext), h("strong", {}, title), h("span", { class: "muted small" }, desc));
      const targets = this.exportTargets(scope);
      const meshCount = targets.filter((n) => n.kind === "mesh").length;
      const bodies = targets.length - (format === "step" ? meshCount : 0);
      put(body, 
        h("div", { class: "format-cards" },
          card("step", "STEP", "Exact solid geometry for Fusion, SolidWorks, Onshape, FreeCAD…", ".step"),
          card("3mf", "3MF", "Best for 3D printing. Keeps colours and separate parts.", ".3mf"),
          card("stl", "STL", "Universal mesh for any slicer.", ".stl"),
        ),
        h("div", { class: "export-row" },
          h("span", { class: "muted" }, "Include"),
          segmented([{ value: "all", label: "Whole design" }, { value: "selection", label: `Selection${sel.length ? ` (${sel.length})` : ""}` }], scope, (v) => { if (v === "selection" && !sel.length) return; scope = v; render(); }),
        ),
        format !== "step"
          ? h("div", { class: "export-row" },
              h("span", { class: "muted" }, "Mesh quality"),
              segmented([{ value: "std", label: "Standard" }, { value: "fine", label: "Fine" }], fine ? "fine" : "std", (v) => { fine = v === "fine"; render(); }))
          : null,
        h("div", { class: "export-row" }, h("span", { class: "muted" }, "File name"), h("div", { class: "file-name" }, nameInput, h("span", { class: "muted" }, "." + format))),
        h("p", { class: "muted small" },
          `${bodies} ${bodies === 1 ? "body" : "bodies"} will be exported in millimetres. Holes that aren't grouped with a solid are left out.`,
          format === "step" && meshCount ? ` ${meshCount} imported mesh${meshCount === 1 ? " is" : "es are"} skipped, because STEP needs solid geometry.` : "",
        ),
      );
    };
    render();
    const go = button("Export", "export", async () => {
      go.disabled = true;
      try {
        await this.doExport(format, scope, fine, nameInput.value.trim() || "design");
        close();
      } catch (e) {
        toast((e as Error).message, "error", 6000);
      } finally {
        go.disabled = false;
      }
    }, { cls: "primary" });
    const close = modal("Export", body, [button("Cancel", null, () => close(), { cls: "ghost" }), go]);
  }

  private exportTargets(scope: "all" | "selection") {
    const list = scope === "selection" ? this.store.selectedTop : this.store.doc.nodes;
    return list.filter((n) => n.visible && !n.hole);
  }

  private async doExport(format: "step" | "stl" | "3mf", scope: "all" | "selection", fine: boolean, filename: string) {
    if (!this.kernelReady) throw new Error("The CAD kernel is still starting");
    const targets = this.exportTargets(scope);
    const solids = targets.filter((n) => n.kind !== "mesh");
    const meshes = targets.filter((n) => n.kind === "mesh");
    if (format === "step") {
      if (!solids.length) throw new Error("There are no solid bodies to export");
      toast("Writing STEP…");
      const { text, stats } = await this.kernel.exportStep(solids);
      download(new Blob([text], { type: "application/step" }), `${filename}.step`);
      if (stats && stats.notSolid.length) toast(`Exported ${filename}.step: ${stats.solids} solid bodies. Could not close: ${stats.notSolid.join(", ")}.`, "error", 8000);
      else toast(`Exported ${filename}.step: ${stats?.solids ?? solids.length} valid solid bod${(stats?.solids ?? 2) === 1 ? "y" : "ies"}${stats?.repaired ? ` (${stats.repaired} repaired)` : ""}.`, "success", 5000);
      return;
    }
    if (!targets.length) throw new Error("There's nothing to export");
    toast("Tessellating…");
    const out: ExportMesh[] = [];
    if (solids.length) {
      const res = await this.kernel.exportMeshes(solids, fine);
      for (const r of res) {
        const n = solids.find((s) => s.id === r.id)!;
        out.push({ name: n.name, color: n.color, vertices: r.mesh.vertices, triangles: r.mesh.triangles });
      }
    }
    for (const n of meshes) {
      const tri = this.vp.worldTriangles(n.id);
      if (tri) out.push({ name: n.name, color: n.color, vertices: tri, triangles: null });
    }
    const blob = format === "stl" ? writeBinarySTL(out) : write3MF(out, this.store.doc.name);
    download(blob, `${filename}.${format}`);
    toast(`Exported ${filename}.${format}`, "success");
  }

  saveImage() {
    const url = this.vp.screenshot();
    const a = h("a", { href: url, download: `${safeFilename(this.store.doc.name)}.png` });
    document.body.append(a);
    a.click();
    a.remove();
  }

  // =================================================================== input

  private bindKeys() {
    window.addEventListener("keydown", (e) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, select, textarea") || document.querySelector(".modal-back")) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      const sk = this.vp.sketch;
      if (sk.active) {
        if (sk.key(e)) e.preventDefault();
        return;
      }
      const step = (this.vp.snap || 1) * (e.shiftKey ? 10 : 1);
      if (mod && k === "z") { e.preventDefault(); e.shiftKey ? this.store.redo() : this.store.undo(); }
      else if (mod && k === "y") { e.preventDefault(); this.store.redo(); }
      else if (mod && k === "d") { e.preventDefault(); this.copySelection(e.shiftKey); }
      else if (mod && k === "g") { e.preventDefault(); e.shiftKey ? this.ungroup() : this.group(); }
      else if (mod && k === "s") { e.preventDefault(); this.saveProject(); }
      else if (mod && k === "o") { e.preventDefault(); this.fileInput.click(); }
      else if (mod && k === "e") { e.preventDefault(); this.exportDialog(); }
      else if (mod && k === "a") { e.preventDefault(); this.store.select(this.store.doc.nodes.map((n) => n.id)); }
      else if (mod) return;
      else if (k === "delete" || k === "backspace") { e.preventDefault(); this.deleteSelected(); }
      else if (k === "escape") { if (this.motion?.isOpen) this.motion.close(); else if (this.sim?.isOpen) this.sim.close(); else this.store.select([]); }
      else if (k === "t") this.openSim("test");
      else if (k === "w" || k === "m") this.vp.toggleGizmo("translate");
      else if (k === "e" || k === "r") this.vp.toggleGizmo("rotate");
      else if (e.key === "?") this.showHelp();
      else if (e.key === "\\") this.toggleRightPanel();
      else if (k === "s") this.startSketch();
      else if (k === "p") this.openPattern();
      else if (k === "h") this.toggleHole();
      else if (k === "f") this.vp.focus(this.store.selectedTop.map((n) => n.id));
      else if (k === "0") this.vp.view("iso");
      else if (k === "1") this.vp.view("front");
      else if (k === "3") this.vp.view("right");
      else if (k === "7") this.vp.view("top");
      else if (k === "arrowleft") { e.preventDefault(); this.nudge(-step, 0, 0); }
      else if (k === "arrowright") { e.preventDefault(); this.nudge(step, 0, 0); }
      else if (k === "arrowup") { e.preventDefault(); this.nudge(0, step, 0); }
      else if (k === "arrowdown") { e.preventDefault(); this.nudge(0, -step, 0); }
      else if (k === "pageup") { e.preventDefault(); this.nudge(0, 0, step); }
      else if (k === "pagedown") { e.preventDefault(); this.nudge(0, 0, -step); }
    });
  }

  private bindDrop() {
    let depth = 0;
    const host = this.root;
    const isFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    window.addEventListener("dragenter", (e) => { e.preventDefault(); if (!isFiles(e)) return; depth++; host.classList.add("dragging"); });
    window.addEventListener("dragleave", (e) => { if (!isFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) host.classList.remove("dragging"); });
    // Design-list rows dragged onto the shapes panel are saved to My parts.
    const pal = this.els.palette;
    const isPart = (e: DragEvent) => !!e.dataTransfer?.types.includes("application/x-makin-part");
    pal.addEventListener("dragover", (e) => { if (!isPart(e)) return; e.preventDefault(); e.dataTransfer!.dropEffect = "copy"; this.els.palette.classList.add("drop-here"); });
    pal.addEventListener("dragleave", (e) => { if (!pal.contains(e.relatedTarget as Node)) this.els.palette.classList.remove("drop-here"); });
    pal.addEventListener("drop", (e) => {
      if (!isPart(e)) return;
      e.preventDefault();
      e.stopPropagation();
      this.els.palette.classList.remove("drop-here");
      const id = e.dataTransfer!.getData("application/x-makin-part");
      if (id) this.saveToMyParts(id);
    });
    window.addEventListener("dragend", () => this.els.palette.classList.remove("drop-here"));
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", (e) => {
      e.preventDefault();
      depth = 0;
      host.classList.remove("dragging");
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) this.importFiles(files);
    });
  }
}

function round3(v: number) {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}



function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
