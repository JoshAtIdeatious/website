import * as THREE from "three";
import { h, icon, button, numField, segmented } from "./dom.ts";

export interface PatternState {
  type: "circular" | "linear";
  count: number;
  angle: number; // circular: total sweep in degrees (360 = evenly around)
  axis: 0 | 1 | 2;
  spacing: number; // linear
  dir: 0 | 1 | 2;
  reverse: boolean;
  twoD: boolean;
  count2: number;
  spacing2: number;
  dir2: 0 | 1 | 2;
  link: boolean;
}

/** Extra copies' transforms (in the parent frame), given the original's local matrix. */
export function patternMatrices(st: PatternState, local: THREE.Matrix4): THREE.Matrix4[] {
  const out: THREE.Matrix4[] = [];
  if (st.type === "circular") {
    const n = Math.max(2, Math.round(st.count));
    const full = st.angle >= 359.999;
    const step = ((full ? 360 / n : st.angle / (n - 1)) * Math.PI) / 180;
    const ax = new THREE.Vector3(st.axis === 0 ? 1 : 0, st.axis === 1 ? 1 : 0, st.axis === 2 ? 1 : 0);
    for (let i = 1; i < n; i++) out.push(new THREE.Matrix4().makeRotationAxis(ax, step * i).multiply(local));
    return out;
  }
  const dirv = (d: 0 | 1 | 2, rev: boolean) => new THREE.Vector3(d === 0 ? 1 : 0, d === 1 ? 1 : 0, d === 2 ? 1 : 0).multiplyScalar(rev ? -1 : 1);
  const a = dirv(st.dir, st.reverse), b = dirv(st.dir2, false);
  const n1 = Math.max(1, Math.round(st.count)), n2 = st.twoD ? Math.max(1, Math.round(st.count2)) : 1;
  for (let j = 0; j < n2; j++) for (let i = 0; i < n1; i++) {
    if (i === 0 && j === 0) continue;
    const off = a.clone().multiplyScalar(st.spacing * i).add(b.clone().multiplyScalar(st.spacing2 * j));
    out.push(new THREE.Matrix4().makeTranslation(off.x, off.y, off.z).multiply(local));
  }
  return out;
}

/** Floating, non-blocking pattern panel with a live preview in the viewport. */
export class PatternPanel {
  el: HTMLElement;
  state: PatternState;
  constructor(
    host: HTMLElement,
    private name: string,
    private centreHint: string,
    initial: Partial<PatternState>,
    private onChange: (st: PatternState) => void,
    private onApply: (st: PatternState) => void,
    private onClose: () => void,
  ) {
    this.state = { type: "circular", count: 6, angle: 360, axis: 2, spacing: 20, dir: 0, reverse: false, twoD: false, count2: 3, spacing2: 20, dir2: 1, link: true, ...initial };
    this.el = h("div", { class: "pattern-panel" });
    host.appendChild(this.el);
    this.render();
    this.onChange(this.state);
  }

  private set(p: Partial<PatternState>, rerender = false) {
    Object.assign(this.state, p);
    if (rerender) this.render();
    else this.updateApply();
    this.onChange(this.state);
  }

  private total() {
    const st = this.state;
    return st.type === "circular" ? Math.round(st.count) : Math.round(st.count) * (st.twoD ? Math.round(st.count2) : 1);
  }

  private updateApply() {
    const b = this.el.querySelector(".pattern-apply > span:last-child");
    if (b) b.textContent = `Create ${Math.max(0, this.total() - 1)} ${this.total() - 1 === 1 ? "copy" : "copies"}`;
  }

  close() {
    this.el.remove();
    this.onClose();
  }

  private render() {
    const st = this.state;
    const axis = (v: 0 | 1 | 2, on: (a: 0 | 1 | 2) => void) =>
      segmented([{ value: "0", label: "X" }, { value: "1", label: "Y" }, { value: "2", label: "Z" }], String(v) as "0" | "1" | "2", (a) => on(Number(a) as 0 | 1 | 2), "axis-seg");
    const field = (label: string, value: number, key: keyof PatternState, o: { unit?: string; min?: number; max?: number; integer?: boolean; step?: number }) =>
      numField(label, value, (v) => this.set({ [key]: v } as any), (v) => this.set({ [key]: v } as any), o);
    const rows: (HTMLElement | null)[] = [];
    if (st.type === "circular") {
      rows.push(
        field("Count", st.count, "count", { min: 2, max: 360, integer: true, step: 1 }),
        h("div", { class: "pattern-row" }, field("Angle", st.angle, "angle", { unit: "°", min: 1, max: 360, step: 15 }),
          h("div", { class: "pattern-presets" }, [90, 180, 360].map((a) => h("button", { class: "chip" + (st.angle === a ? " active" : ""), onclick: () => this.set({ angle: a }, true) }, `${a}°`)))),
        h("div", { class: "pattern-row" }, h("span", { class: "pattern-label" }, "Around"), axis(st.axis, (a) => this.set({ axis: a }, true))),
        h("p", { class: "pattern-hint" }, this.centreHint),
      );
    } else {
      rows.push(
        field("Count", st.count, "count", { min: 1, max: 200, integer: true, step: 1 }),
        field("Spacing", st.spacing, "spacing", { unit: "mm", min: 0.01, step: 1 }),
        h("div", { class: "pattern-row" }, h("span", { class: "pattern-label" }, "Direction"), axis(st.dir, (a) => this.set({ dir: a }, true)),
          h("button", { class: "chip" + (st.reverse ? " active" : ""), title: "Reverse direction", onclick: () => this.set({ reverse: !st.reverse }, true) }, "⇄")),
        h("label", { class: "pattern-check" }, (() => { const c = h("input", { type: "checkbox" }); c.checked = st.twoD; c.addEventListener("change", () => this.set({ twoD: c.checked }, true)); return c; })(), h("span", {}, "Second direction (grid)")),
        st.twoD ? field("Count 2", st.count2, "count2", { min: 1, max: 200, integer: true, step: 1 }) : null,
        st.twoD ? field("Spacing 2", st.spacing2, "spacing2", { unit: "mm", min: 0.01, step: 1 }) : null,
        st.twoD ? h("div", { class: "pattern-row" }, h("span", { class: "pattern-label" }, "Direction 2"), axis(st.dir2, (a) => this.set({ dir2: a }, true))) : null,
      );
    }
    const link = h("input", { type: "checkbox" });
    link.checked = st.link;
    link.addEventListener("change", () => this.set({ link: link.checked }));
    this.el.replaceChildren(
      h("div", { class: "pattern-head" }, icon("pattern"), h("strong", {}, "Pattern"), h("span", { class: "pattern-name" }, this.name), h("span", { class: "spacer" }),
        button(null, "x", () => this.close(), { cls: "ghost tiny", title: "Cancel (Esc)" })),
      segmented([{ value: "circular", label: "Circular", icon: "circular" }, { value: "linear", label: "Linear", icon: "linear" }], st.type, (t) => this.set({ type: t }, true), "full"),
      h("div", { class: "pattern-fields" }, rows),
      h("label", { class: "pattern-check" }, link, h("span", {}, "Link copies"), h("em", {}, "edit one, all update")),
      h("div", { class: "pattern-foot" },
        button("Cancel", null, () => this.close(), { cls: "ghost small" }),
        button("Create", "check", () => { this.onApply(this.state); this.el.remove(); }, { cls: "primary small pattern-apply" })),
    );
    this.updateApply();
  }
}
