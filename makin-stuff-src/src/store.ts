import type { Doc, SceneNode } from "./model.ts";
import { cloneDoc, findNode } from "./model.ts";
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
  dirty = false;
  /** True when there was no saved design: a brand-new user. */
  firstRun = false;

  constructor() {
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
    if (this.undoStack.length > 200) this.undoStack.shift();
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

  undo() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(this.doc);
    this.doc = prev;
    this.afterChange();
  }

  redo() {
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
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.doc));
    } catch {
      // Storage full (large imports) or unavailable: the project file is the source of truth.
    }
  }
}

function loadAutosave(): Doc | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as Doc;
    return d && Array.isArray(d.nodes) ? d : null;
  } catch {
    return null;
  }
}

function hasLinks(nodes: SceneNode[]): boolean {
  return nodes.some((n) => !!n.linkId || (!!n.children && hasLinks(n.children)));
}
