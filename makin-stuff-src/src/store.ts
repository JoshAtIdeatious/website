import type { Doc, SceneNode } from "./model.ts";
import { cloneDoc, findNode, sanitizeDoc } from "./model.ts";
import { syncLinks } from "./links.ts";

type Listener = (reason: ChangeReason) => void;
export type ChangeReason = "doc" | "selection" | "preview" | "view";

// ?profile=name keeps a separate autosave, e.g. for trying things without touching your main design.
const PROFILE = new URLSearchParams(location.search).get("profile");
const STORAGE_KEY = "forge-cad:autosave" + (PROFILE ? `:${PROFILE}` : "");

export class Store {
  doc: Doc;
  selection: string[] = [];
  private undoStack: Doc[] = [];
  private redoStack: Doc[] = [];
  private listeners = new Set<Listener>();
  private previewBase: Doc | null = null;
  private saveTimer = 0;
  private batch: { base: Doc[]; before: Doc; token: object } | null = null;
  private saveFailed = false;
  /** Called once when autosave stops working (storage full), so the user can be told. */
  onSaveError: (msg: string) => void = () => {};
  dirty = false;
  /** True when there was no saved design: a brand-new user. */
  firstRun = false;

  constructor() {
    // Save straight away when the tab is closed or hidden, rather than losing the last few edits.
    addEventListener("pagehide", () => { if (this.dirty) this.autosave(); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && this.dirty) this.autosave(); });
    const saved = loadAutosave();
    this.firstRun = !saved;
    this.doc = saved ?? { version: 1, name: "Untitled design", nodes: [] };
  }

  on(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason: ChangeReason) {
    this.listeners.forEach((l) => l(reason));
  }

  get selected(): SceneNode[] {
    return this.selection.map((id) => findNode(this.doc.nodes, id)).filter((n): n is SceneNode => !!n);
  }

  /** Top-level nodes that are selected (children of groups are excluded). */
  get selectedTop(): SceneNode[] {
    return this.doc.nodes.filter((n) => this.selection.includes(n.id));
  }

  select(ids: string[]) {
    this.selection = ids.filter((id) => !!findNode(this.doc.nodes, id));
    this.emit("selection");
  }

  toggleSelect(id: string) {
    this.select(this.selection.includes(id) ? this.selection.filter((s) => s !== id) : [...this.selection, id]);
  }

  /** Apply an undoable change. The mutator edits `doc` in place. */
  commit(mutator: (doc: Doc) => void) {
    const before = this.previewBase ?? cloneDoc(this.doc);
    this.previewBase = null;
    const snap = cloneDoc(this.doc);
    mutator(this.doc);
    syncLinks(this.doc, snap);
    this.undoStack.push(before);
    if (this.undoStack.length > 200 && !this.batch) this.undoStack.shift();
    this.redoStack = [];
    this.afterChange();
  }

  /** True while a live (uncommitted) change is in progress, e.g. during a drag. */
  get previewing(): boolean { return !!this.previewBase; }

  /** Live change (while dragging/scrubbing). Call commit() with a no-op or final change to record it. */
  preview(mutator: (doc: Doc) => void) {
    if (!this.previewBase) this.previewBase = cloneDoc(this.doc);
    const snap = hasLinks(this.doc.nodes) ? cloneDoc(this.doc) : null;
    mutator(this.doc);
    if (snap) syncLinks(this.doc, snap);
    this.emit("preview");
  }

  cancelPreview() {
    if (!this.previewBase) return;
    this.doc = this.previewBase;
    this.previewBase = null;
    this.emit("doc");
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }

  /** Start a run of many commits (a build replay) that should undo as one step. */
  beginBatch(): object {
    const token = {};
    this.batch = { base: this.undoStack.slice(), before: cloneDoc(this.doc), token };
    return token;
  }

  /** Collapse everything since beginBatch() into a single undo step back to the design before it. */
  endBatch(token: object) {
    if (!this.batch || this.batch.token !== token) return; // a newer batch took over
    this.undoStack = [...this.batch.base, this.batch.before].slice(-200);
    this.redoStack = [];
    this.batch = null;
    this.emit("doc");
  }

  undo() {
    this.cancelPreview();
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(this.doc);
    this.doc = prev;
    this.afterChange();
  }

  redo() {
    this.cancelPreview();
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.doc);
    this.doc = next;
    this.afterChange();
  }

  /** Swap in a whole design as an undoable step, so ⌘Z brings the previous one back. */
  loadDoc(doc: Doc) {
    this.selection = [];
    this.commit((d) => {
      d.name = doc.name;
      d.nodes = doc.nodes;
      // Saved tests belong to the design they were made on
      if (doc.tests?.length) d.tests = doc.tests; else delete d.tests;
    });
  }

  replaceDoc(doc: Doc) {
    this.undoStack = [];
    this.redoStack = [];
    this.previewBase = null;
    this.doc = doc;
    this.selection = [];
    this.afterChange();
  }

  private afterChange() {
    this.selection = this.selection.filter((id) => !!findNode(this.doc.nodes, id));
    this.dirty = true;
    this.emit("doc");
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.autosave(), 400);
  }

  autosave() {
    clearTimeout(this.saveTimer);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.doc));
      this.saveFailed = false;
    } catch {
      // Storage full (large imports) or unavailable: tell the user once, so they save a project file instead.
      if (!this.saveFailed) {
        this.saveFailed = true;
        this.onSaveError("This design is too big for the browser to keep automatically. Save it as a project file (⌘S) so nothing is lost.");
      }
    }
  }
}

function loadAutosave(): Doc | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return sanitizeDoc(JSON.parse(raw));
  } catch {
    return null;
  }
}

function hasLinks(nodes: SceneNode[]): boolean {
  return nodes.some((n) => !!n.linkId || (!!n.children && hasLinks(n.children)));
}
