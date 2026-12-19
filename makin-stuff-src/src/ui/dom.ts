import { icons } from "./icons.ts";

type Attrs = Record<string, any>;
type Child = Node | string | null | undefined | false | Child[];

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") {
      for (const [sk, sv] of Object.entries(v)) {
        if (sk.startsWith("--")) el.style.setProperty(sk, String(sv));
        else (el.style as any)[sk] = sv;
      }
    }
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "html") el.innerHTML = v;
    else if (k in el && typeof v !== "string") (el as any)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  append(el, children);
  return el;
}

/** Like Element.append, but skips null/false children and flattens arrays. */
export function put(el: HTMLElement, ...children: Child[]) {
  append(el, children);
}

function append(el: HTMLElement, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c);
  }
}

export function icon(name: string, cls = "icon"): HTMLSpanElement {
  return h("span", { class: cls, html: icons[name] ?? "" });
}

export function button(label: string | null, iconName: string | null, onClick: (ev: MouseEvent) => void, opts: { title?: string; cls?: string; disabled?: boolean; active?: boolean } = {}) {
  return h(
    "button",
    {
      class: ["btn", opts.cls, opts.active ? "active" : "", !label ? "icon-only" : ""].filter(Boolean).join(" "),
      title: opts.title ?? label ?? undefined,
      disabled: opts.disabled,
      onclick: onClick,
    },
    iconName ? icon(iconName) : null,
    label ? h("span", {}, label) : null,
  );
}

/**
 * Evaluates simple arithmetic typed into number fields, e.g. "40/2 + 3" or "-(10 - 4) * 1.5".
 * A tiny parser rather than Function(): the page's security policy forbids eval, which used to make
 * every typed value bounce back to the old one.
 */
export function evalNumber(text: string): number | null {
  const t = text.trim().replace(/,/g, ".").replace(/\s+/g, "");
  if (!t || !/^[\d+\-*/().]+$/.test(t)) return null;
  let i = 0;
  const peek = () => t[i];
  const num = (): number => {
    if (peek() === "(") {
      i++;
      const v = expr();
      if (peek() !== ")") throw new Error("missing )");
      i++;
      return v;
    }
    if (peek() === "-") { i++; return -num(); }
    if (peek() === "+") { i++; return num(); }
    const m = /^\d*\.?\d+(?:\.\d*)?|^\d+\./.exec(t.slice(i));
    if (!m) throw new Error("number expected");
    i += m[0].length;
    const v = Number(m[0]);
    if (Number.isNaN(v)) throw new Error("bad number");
    return v;
  };
  const term = (): number => {
    let v = num();
    while (peek() === "*" || peek() === "/") {
      const op = t[i++];
      const r = num();
      v = op === "*" ? v * r : v / r;
    }
    return v;
  };
  const expr = (): number => {
    let v = term();
    while (peek() === "+" || peek() === "-") {
      const op = t[i++];
      const r = term();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  };
  try {
    const v = expr();
    if (i !== t.length) return null;
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

export interface NumFieldOpts {
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  title?: string;
  axis?: "x" | "y" | "z";
}

/**
 * A number input with a draggable label: drag left/right on the label to scrub the value.
 * `preview` fires continuously while scrubbing, `commit` once at the end or on Enter/blur.
 */
export function numField(label: string, value: number, preview: (v: number) => void, commit: (v: number) => void, o: NumFieldOpts = {}) {
  const clamp = (v: number) => {
    if (o.integer) v = Math.round(v);
    if (o.min !== undefined) v = Math.max(o.min, v);
    if (o.max !== undefined) v = Math.min(o.max, v);
    return Math.round(v * 10000) / 10000;
  };
  const input = h("input", { type: "text", inputmode: "decimal", value: fmt(value), spellcheck: false, title: o.title });
  const lab = h("label", { class: "num-label" + (o.axis ? ` axis-${o.axis}` : ""), title: "Drag to adjust" }, label);
  const wrap = h("div", { class: "num-field" }, lab, h("div", { class: "num-input" }, input, o.unit ? h("span", { class: "unit" }, o.unit) : null));
  let current = value;
  const set = (v: number) => { current = clamp(v); input.value = fmt(current); };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { input.blur(); }
    else if (e.key === "Escape") { input.value = fmt(current); input.blur(); }
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const step = (o.step ?? 1) * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
      set(current + (e.key === "ArrowUp" ? step : -step));
      commit(current);
    }
  });
  input.addEventListener("focus", () => input.select());
  input.addEventListener("change", () => {
    const v = evalNumber(input.value);
    if (v === null) { input.value = fmt(current); return; }
    set(v);
    commit(current);
  });
  lab.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    lab.setPointerCapture(e.pointerId);
    const startX = e.clientX, start = current;
    let moved = false;
    const step = o.step ?? (o.integer ? 1 : 0.5);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (Math.abs(dx) > 2) moved = true;
      if (!moved) return;
      const mult = ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1;
      const raw = start + Math.round(dx / 4) * step * mult;
      set(raw);
      preview(current);
    };
    const up = () => {
      lab.removeEventListener("pointermove", move);
      lab.removeEventListener("pointerup", up);
      if (moved) commit(current);
      else input.focus();
    };
    lab.addEventListener("pointermove", move);
    lab.addEventListener("pointerup", up);
  });
  return wrap;
}

export function fmt(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const r = Math.round(v * 1000) / 1000;
  return (Object.is(r, -0) ? 0 : r).toString();
}

export function segmented<T extends string>(options: { value: T; label: string; icon?: string; title?: string }[], value: T, onChange: (v: T) => void, cls = "") {
  return h(
    "div",
    { class: "segmented " + cls },
    options.map((o) =>
      h(
        "button",
        { class: o.value === value ? "active" : "", title: o.title ?? o.label, onclick: () => onChange(o.value) },
        o.icon ? icon(o.icon) : null,
        o.label ? h("span", {}, o.label) : null,
      ),
    ),
  );
}

let toastTimer = 0;
export function toast(message: string, kind: "info" | "error" | "success" = "info", ms = 3200) {
  let el = document.querySelector<HTMLDivElement>(".toast");
  if (!el) {
    el = h("div", { class: "toast", role: "status", "aria-live": "polite" });
    document.body.appendChild(el);
  }
  el.className = `toast show ${kind}`;
  el.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el!.classList.remove("show"), ms);
}

export function modal(title: string, body: HTMLElement, actions: HTMLElement[], onClose?: () => void) {
  const before = document.activeElement as HTMLElement | null;
  const close = () => { back.remove(); document.removeEventListener("keydown", onKey, true); before?.focus?.(); onClose?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  document.addEventListener("keydown", onKey, true);
  const back = h(
    "div",
    { class: "modal-back", onpointerdown: (e: PointerEvent) => { if (e.target === back) close(); } },
    h(
      "div",
      { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title },
      h("div", { class: "modal-head" }, h("h2", {}, title), button(null, "x", close, { title: "Close", cls: "ghost" })),
      h("div", { class: "modal-body" }, body),
      actions.length ? h("div", { class: "modal-foot" }, actions) : null,
    ),
  );
  document.body.appendChild(back);
  return close;
}

/** In-app confirmation (the browser's confirm() is blocked in some embedded views). */
export function confirmDialog(title: string, message: string, okLabel = "Continue", danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const done = (v: boolean) => { if (answered) return; answered = true; close(); resolve(v); };
    const ok = button(okLabel, null, () => done(true), { cls: danger ? "primary danger-fill" : "primary" });
    const close = modal(title, h("p", { class: "confirm-text" }, message), [button("Cancel", null, () => done(false), { cls: "ghost" }), ok], () => { if (!answered) { answered = true; resolve(false); } });
    setTimeout(() => ok.focus(), 30);
  });
}
