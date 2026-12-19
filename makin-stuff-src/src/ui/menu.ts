import { h, icon } from "./dom.ts";

export type MenuItem =
  | { sep: true }
  | { label: string; icon?: string; hint?: string; action: () => void; disabled?: boolean; danger?: boolean }
  | { label: string; icon?: string; chips: { label: string; title?: string; action: () => void }[] };

let open: HTMLElement | null = null;

export function closeMenu() {
  open?.remove();
  open = null;
}

/** A compact, modern context menu at (x, y). Rows can carry X / Y / Z chips for axis choices. */
export function contextMenu(x: number, y: number, items: MenuItem[]) {
  closeMenu();
  const el = h("div", { class: "ctx-menu", role: "menu" });
  for (const it of items) {
    if ("sep" in it) { el.append(h("div", { class: "ctx-sep" })); continue; }
    if ("chips" in it) {
      el.append(h("div", { class: "ctx-row ctx-chiprow" },
        it.icon ? icon(it.icon) : h("span", { class: "ctx-noicon" }),
        h("span", { class: "ctx-label" }, it.label),
        h("span", { class: "ctx-chips" }, it.chips.map((c) => h("button", { class: "ctx-chip", title: c.title ?? c.label, onclick: () => { closeMenu(); c.action(); } }, c.label)))));
      continue;
    }
    el.append(h("button", {
      class: "ctx-row" + (it.danger ? " danger" : ""), role: "menuitem", disabled: it.disabled,
      onclick: () => { closeMenu(); it.action(); },
    }, it.icon ? icon(it.icon) : h("span", { class: "ctx-noicon" }), h("span", { class: "ctx-label" }, it.label), it.hint ? h("span", { class: "ctx-hint" }, it.hint) : null));
  }
  document.body.appendChild(el);
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.min(x, innerWidth - r.width - 8)}px`;
  el.style.top = `${Math.min(y, innerHeight - r.height - 8)}px`;
  open = el;
  const away = (e: Event) => { if (!el.contains(e.target as Node)) { closeMenu(); cleanup(); } };
  const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { closeMenu(); cleanup(); } };
  const cleanup = () => { removeEventListener("pointerdown", away, true); removeEventListener("keydown", esc, true); };
  setTimeout(() => { addEventListener("pointerdown", away, true); addEventListener("keydown", esc, true); }, 0);
}
