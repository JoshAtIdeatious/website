// Linked copies: nodes that share a `linkId` share one definition (shape, sizes, edges, features, finish).
// Each keeps its own name, position, rotation, mirroring and visibility.
import type { Doc, SceneNode } from "./model.ts";
import { newId } from "./model.ts";

/** The shared part of a node, as a stable string (child ids ignored so copies compare equal). */
export function defKey(n: SceneNode): string {
  const strip = (x: SceneNode): unknown => ({
    kind: x.kind, hole: x.hole, params: x.params, edge: x.edge, points: x.points ?? null, sketch: x.sketch ?? null,
    sections: x.sections ?? null, path: x.path ?? null, profiles: x.profiles ?? null, data: x.data ? x.data.length : 0, material: x.material, color: x.color,
    children: x.children?.map((c) => ({ ...(strip(c) as object), name: c.name, position: c.position, rotation: c.rotation, mirror: !!c.mirror, visible: c.visible })) ?? null,
  });
  return JSON.stringify(strip(n));
}

/** Copy the shared definition from `src` onto `dst`, keeping dst's identity and placement (and its children's ids where possible). */
function applyDef(src: SceneNode, dst: SceneNode) {
  dst.kind = src.kind;
  dst.hole = src.hole;
  dst.params = { ...src.params };
  dst.edge = { ...src.edge };
  dst.points = src.points?.map((p) => [p[0], p[1]]);
  dst.sketch = src.sketch ? structuredClone(src.sketch) : undefined;
  dst.sections = src.sections ? structuredClone(src.sections) : undefined;
  dst.path = src.path ? structuredClone(src.path) : undefined;
  dst.profiles = src.profiles ? structuredClone(src.profiles) : undefined;
  dst.data = src.data;
  dst.material = src.material;
  dst.color = src.color;
  if (src.children) {
    const old = dst.children ?? [];
    dst.children = src.children.map((c, i) => {
      const keep = old[i];
      const copy: SceneNode = structuredClone(c);
      copy.id = keep ? keep.id : newId();
      copy.linkId = undefined;
      if (copy.children) reId(copy, keep);
      return copy;
    });
  } else {
    dst.children = undefined;
  }
}

function reId(n: SceneNode, keep?: SceneNode) {
  n.children = n.children?.map((c, i) => {
    const k = keep?.children?.[i];
    const out = { ...c, id: k ? k.id : newId() };
    if (out.children) reId(out, k);
    return out;
  });
}

function collect(nodes: SceneNode[], out: Map<string, SceneNode[]>) {
  for (const n of nodes) {
    if (n.linkId) {
      if (!out.has(n.linkId)) out.set(n.linkId, []);
      out.get(n.linkId)!.push(n);
    }
    if (n.children) collect(n.children, out);
  }
}

/** After an edit, push the edited copy's definition to its linked siblings. */
export function syncLinks(doc: Doc, before: Doc) {
  const now = new Map<string, SceneNode[]>();
  collect(doc.nodes, now);
  if (!now.size) return;
  const prev = new Map<string, string>();
  const walk = (list: SceneNode[]) => list.forEach((n) => { if (n.linkId) prev.set(n.id, defKey(n)); if (n.children) walk(n.children); });
  walk(before.nodes);
  for (const [, group] of now) {
    if (group.length < 2) continue;
    // The source is the copy whose definition changed in this edit (a brand-new copy counts as unchanged).
    const changed = group.find((n) => prev.has(n.id) && prev.get(n.id) !== defKey(n));
    if (!changed) continue;
    const key = defKey(changed);
    for (const other of group) if (other !== changed && defKey(other) !== key) applyDef(changed, other);
  }
}

export function linkedCount(doc: Doc, linkId: string | undefined): number {
  if (!linkId) return 0;
  const m = new Map<string, SceneNode[]>();
  collect(doc.nodes, m);
  return m.get(linkId)?.length ?? 0;
}

/** "Bolt hole 3", "Wheel FL", "Handrail P (mirrored)" → the shared base name. */
function baseOf(name: string): string {
  return name.toLowerCase()
    .replace(/\(.*?\)/g, "")
    .replace(/\b(left|right|port|starboard|l|r|p|s|fl|fr|rl|rr|front|rear)\b/g, "")
    .replace(/[\d–-]+[a-z]?\b/g, "")
    .replace(/\s+/g, " ").trim();
}

/**
 * Link repeated identical parts and features (same shape, sizes and finish; only placement differs), the way a
 * CAD user models them: build one, then copy & link. Editing any of them then updates them all.
 */
export function linkRepeats(doc: Doc): Doc {
  const walk = (list: SceneNode[]) => {
    const groups = new Map<string, SceneNode[]>();
    for (const n of list) {
      if (n.kind === "mesh" || n.kind === "step" || n.linkId) continue;
      const k = baseOf(n.name) + "|" + defKey(n);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(n);
    }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const id = newId();
      for (const n of g) n.linkId = id;
    }
    for (const n of list) if (n.children) walk(n.children);
  };
  walk(doc.nodes);
  return doc;
}
