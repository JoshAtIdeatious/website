// Design checks, run in the real CAD kernel: things that make a model inaccurate or unprintable.
// Used by "Design with AI" (so Claude checks its own work) and by scripts/audit.ts for the examples.
import * as r from "replicad";
import { buildLocal, placeShape } from "./build.ts";
import type { SceneNode } from "../model.ts";

type B = [number[], number[]];
const bboxOf = (s: r.Shape3D): B => s.boundingBox.bounds as B;
const gapBox = (a: B, b: B) => Math.max(0, a[0][0] - b[1][0], b[0][0] - a[1][0], a[0][1] - b[1][1], b[0][1] - a[1][1], a[0][2] - b[1][2], b[0][2] - a[1][2]);
const dist = (a: r.Shape3D, b: r.Shape3D) => { const oc: any = r.getOC(); const d = new oc.BRepExtrema_DistShapeShape(a.wrapped, b.wrapped); const v = d.IsDone() ? d.Value() : NaN; d.delete?.(); return v; };
const vol = (s: r.Shape3D) => { try { return r.measureVolume(s); } catch { return 0; } };
const f = (v: number) => Math.round(v * 1000) / 1000;
const fb = (b: B) => `[${b[0].map(f).join(",")}]→[${b[1].map(f).join(",")}]`;

/** World-space shape of a node, given its ancestors (outermost first). */
async function world(n: SceneNode, ancestors: SceneNode[]): Promise<r.Shape3D | null> {
  const local = await buildLocal(n).catch(() => null);
  if (!local) return null;
  let s = placeShape(local, n);
  for (let i = ancestors.length - 1; i >= 0; i--) s = placeShape(s, ancestors[i]);
  return s;
}

const series = (name: string) => name.replace(/\bsegment\b/gi, "").replace(/\d+/g, "").replace(/\s+/g, " ").trim();
const baseLR = (name: string) => name.replace(/\b(L|R|left|right|Left|Right|P|S|port|starboard)\b/g, "#").replace(/\s+/g, " ").trim();
const sideOf = (name: string) => (/\b(L|left|Left|P|port)\b/.test(name) ? "L" : /\b(R|right|Right|S|starboard)\b/.test(name) ? "R" : null);


/** Problems found in a design, as short readable sentences (empty when it all checks out). */
export async function auditDesign(doc: { nodes: SceneNode[] }, budgetMs = Infinity): Promise<string[]> {
  const issues: string[] = [];
  const deadline = Date.now() + budgetMs;
  let stopped = false;
  const late = () => { if (!stopped && Date.now() > deadline) { stopped = true; issues.push(`(checks stopped after ${Math.round(budgetMs / 1000)} s: a large design, so only part of it was checked)`); } return stopped; };

  // Top-level parts (built once; also used to see whether a loose piece attaches to another part).
  const tops: { n: SceneNode; s: r.Shape3D; b: B }[] = [];
  for (const n of doc.nodes.filter((n) => !n.hole && n.visible)) {
    const local = await buildLocal(n).catch(() => null);
    if (local) { const s = placeShape(local, n); tops.push({ n, s, b: bboxOf(s) }); }
  }
  const touchesOtherPart = (s: r.Shape3D, b: B, own: SceneNode) => tops.some((t) => t.n !== own && gapBox(b, t.b) < 1e-3 && (dist(s, t.s) < 1e-3 || vol(s.intersect(t.s)) > 1e-4));

  // Every group: its solids, holes, pairwise contacts.
  const groups: { g: SceneNode; anc: SceneNode[] }[] = [];
  const walk = (list: SceneNode[], anc: SceneNode[]) => { for (const n of list) if (n.kind === "group") { groups.push({ g: n, anc }); walk(n.children ?? [], [...anc, n]); } };
  walk(doc.nodes, []);

  for (const { g, anc } of groups) {
    if (late()) return issues;
    const kids = (g.children ?? []).filter((k) => k.visible);
    const solids: { n: SceneNode; s: r.Shape3D; b: B }[] = [];
    for (const k of kids.filter((k) => !k.hole)) { const s = await world(k, [...anc, g]); if (s) solids.push({ n: k, s, b: bboxOf(s) }); }
    const assembly = !!g.params.assembly || solids.length > 80 || kids.some((c) => c.kind === "loft" && !c.hole);
    // Holes that cut nothing
    for (const h of kids.filter((k) => k.hole)) {
      const hs = await world(h, [...anc, g]);
      if (!hs) { issues.push(`${g.name} › ${h.name}: hole failed to build`); continue; }
      const hb = bboxOf(hs);
      let cut = 0;
      for (const so of solids) if (gapBox(hb, so.b) === 0) { try { cut += vol(hs.intersect(so.s)); } catch { /* ignore */ } if (cut > 1e-3) break; }
      if (cut <= 1e-3) issues.push(`${g.name} › ${h.name}: hole cuts nothing (at ${fb(hb)})`);
      // Solids that sit entirely inside this hole get cut away completely (holes cut every solid in their group).
      for (const so of solids) {
        if (gapBox(hb, so.b) > 0) continue;
        const v = vol(so.s);
        let lost = 0;
        try { lost = vol(hs.intersect(so.s)); } catch { /* ignore */ }
        // A part (not the body the hole is meant for) that loses most of itself to the hole was placed inside it.
        if (v > 0 && lost / v > 0.6 && so.n !== solids.reduce((a, b) => (vol(a.s) > vol(b.s) ? a : b)).n)
          issues.push(`${g.name} › ${so.n.name}: ${Math.round((100 * lost) / v)}% of it lies inside hole "${h.name}" and is cut away (holes cut every solid in their group — move it to a separate group)`);
      }
      // Pockets and cavities: walls on opposite sides should match (centred), for rotation-free boxes/slots/prisms.
      if (!h.rotation.some((v) => Math.abs(v % 90) > 1e-6)) for (const so of solids) {
        if (so.n.rotation.some((v) => Math.abs(v % 90) > 1e-6)) continue;
        const inAxes = [0, 1].filter((k) => hb[0][k] > so.b[0][k] + 1e-3 && hb[1][k] < so.b[1][k] - 1e-3);
        if (inAxes.length < 2) continue; // only holes surrounded on both horizontal axes (pockets/cavities)
        for (const k of inAxes) {
          const m1 = hb[0][k] - so.b[0][k], m2 = so.b[1][k] - hb[1][k];
          if (Math.abs(m1 - m2) > 0.3 && Math.max(m1, m2) < 12) issues.push(`${g.name} › ${h.name}: uneven walls in ${so.n.name} along ${"XYZ"[k]} (${f(m1)} vs ${f(m2)} mm)`);
        }
      }
    }
    // Contacts between solid siblings: near-miss gaps, and pieces touching nothing
    if (solids.length > 1 && solids.length <= 120) {
      const touches = new Array(solids.length).fill(false);
      const near: string[] = [];
      for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) {
        if (late()) return issues;
        if (gapBox(solids[i].b, solids[j].b) > 1) continue;
        let d = dist(solids[i].s, solids[j].s);
        if (d >= 1e-4) { try { if (vol(solids[i].s.intersect(solids[j].s)) > 1e-4) d = 0; } catch { /* ignore */ } } // one inside the other
        if (d < 1e-4) { touches[i] = touches[j] = true; }
        else if (d < 0.35 && series(solids[i].n.name) !== series(solids[j].n.name)) near.push(`${solids[i].n.name} ↔ ${solids[j].n.name}: ${f(d)} mm gap`);
      }
      near.forEach((m) => issues.push(`${g.name} › near-miss: ${m}`));
      const seriesCount = new Map<string, number>();
      solids.forEach((so) => seriesCount.set(series(so.n.name), (seriesCount.get(series(so.n.name)) ?? 0) + 1));
      solids.forEach((so, i) => {
        if (touches[i]) return;
        // Pieces fixed to another part (a hatch on the deck, a stay to the mast) are fine.
        const own = anc[0] ?? g;
        if (touchesOtherPart(so.s, so.b, own)) return;
        // Rows of separate marks (dashes, dots, studs) are meant to stand apart.
        if ((seriesCount.get(series(so.n.name)) ?? 0) >= 3 || /\b(line|mark|dash|dot|stripe|print|decal|text|letter)\b/i.test(so.n.name)) return;
        let best = Infinity, who = "";
        solids.forEach((o, j) => { if (j === i || gapBox(so.b, o.b) > 50) return; const d = dist(so.s, o.s); if (d < best) { best = d; who = o.n.name; } });
        issues.push(`${g.name} › ${so.n.name}: touches no other solid in its group${assembly ? " (assembly)" : ""} — nearest ${who || "none"} at ${Number.isFinite(best) ? f(best) : "∞"} mm`);
      });
    }
    // Mirror pairs among siblings: everything named left vs everything named right, per base name
    const sides = new Map<string, { L: SceneNode[]; R: SceneNode[] }>();
    for (const k of kids) {
      const sd = sideOf(k.name); if (!sd) continue;
      const key = series(baseLR(k.name)) + "|" + k.kind + "|" + (k.hole ? "h" : "s");
      const e = sides.get(key) ?? { L: [], R: [] }; e[sd].push(k); sides.set(key, e);
    }
    for (const [key, { L, R }] of sides) {
      if (!L.length || L.length !== R.length) continue;
      const box = async (list: SceneNode[]) => { const bb: B = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]]; for (const n of list) { const w = await world(n, [...anc, g]); if (!w) continue; const x = bboxOf(w); for (let k = 0; k < 3; k++) { bb[0][k] = Math.min(bb[0][k], x[0][k]); bb[1][k] = Math.max(bb[1][k], x[1][k]); } } return bb; };
      const A = await box(L), Bb = await box(R);
      const mirrored = (ax: number) => [0, 1, 2].every((k) => k === ax
        ? Math.abs(A[0][k] + Bb[1][k]) < 0.05 && Math.abs(A[1][k] + Bb[0][k]) < 0.05
        : Math.abs(A[0][k] - Bb[0][k]) < 0.05 && Math.abs(A[1][k] - Bb[1][k]) < 0.05);
      if (!mirrored(0) && !mirrored(1)) issues.push(`${g.name} › ${key.split("|")[0].replace("#", "L/R")}: left/right not mirror-symmetric (${fb(A)} vs ${fb(Bb)})`);
    }
  }

  // Linked sets: even spacing (circle or line)
  const sets = new Map<string, { n: SceneNode; anc: SceneNode[] }[]>();
  const walk2 = (list: SceneNode[], anc: SceneNode[]) => { for (const n of list) { if (n.linkId) { if (!sets.has(n.linkId)) sets.set(n.linkId, []); sets.get(n.linkId)!.push({ n, anc }); } if (n.children) walk2(n.children, [...anc, n]); } };
  walk2(doc.nodes, []);
  for (const members of sets.values()) {
    if (members.length < 3) continue;
    const pts = members.map((m) => m.n.position);
    const key = (m: { n: SceneNode }) => [...m.n.position, ...m.n.rotation].map((v) => v.toFixed(3)).join(",");
    const seen = new Set<string>();
    for (const m of members) { const k = key(m); if (seen.has(k)) issues.push(`duplicate: "${m.n.name}" sits exactly on top of an identical copy`); seen.add(k); }
    const flatAxis = [0, 1, 2].find((k) => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k])) < 0.01);
    if (flatAxis === undefined) continue;
    const [u, v] = [0, 1, 2].filter((k) => k !== flatAxis);
    const c = [u, v].map((k) => pts.reduce((s, p) => s + p[k], 0) / pts.length);
    const radii = pts.map((p) => Math.hypot(p[u] - c[0], p[v] - c[1]));
    const collinear = [u, v].some((k) => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k])) < 0.01);
    if (collinear) {
      const ax = Math.max(...pts.map((p) => p[u])) - Math.min(...pts.map((p) => p[u])) > 0.01 ? u : v;
      const vals = pts.map((p) => p[ax]).sort((a, b) => a - b);
      const steps = vals.slice(1).map((x, i) => x - vals[i]);
      if (Math.max(...steps) - Math.min(...steps) > 0.02) issues.push(`pattern ${members[0].n.name}…: ${members.length} in a row but unevenly spaced along ${"XYZ"[ax]} (steps ${steps.map(f).join(", ")})`);
    } else if ((() => {
      // A regular grid (rows × columns, even steps) is a valid pattern too.
      const even = (k: number) => { const vals = [...new Set(pts.map((p) => p[k].toFixed(3)))].map(Number).sort((a, b) => a - b); const st = vals.slice(1).map((x, i) => x - vals[i]); return vals.length * 1 && (st.length < 2 || Math.max(...st) - Math.min(...st) < 0.02) ? vals.length : 0; };
      const cu = even(u), cv = even(v);
      return cu && cv && cu * cv === members.length;
    })()) {
      // grid: fine
    } else if (Math.max(...radii) - Math.min(...radii) < 0.02 && members.length >= 3) {
      const ang = pts.map((p) => Math.atan2(p[v] - c[1], p[u] - c[0])).sort((a, b) => a - b);
      const steps = ang.map((a, i) => (i ? a - ang[i - 1] : a + 2 * Math.PI - ang[ang.length - 1]));
      if (Math.max(...steps) - Math.min(...steps) > 0.002) issues.push(`pattern ${members[0].n.name}…: on a circle but unevenly spaced (${steps.map((s) => f((s * 180) / Math.PI)).join("°, ")}°)`);
    }
  }

  // Top-level parts should rest on or attach to something
  if (tops.length > 1) {
    for (const t of tops) {
      if (late()) return issues;
      let best = Infinity, who = "";
      for (const o of tops) {
        if (o === t || gapBox(t.b, o.b) > 30) continue;
        let d = dist(t.s, o.s);
        if (d >= 1e-3 && gapBox(t.b, o.b) === 0) { try { if (vol(t.s.intersect(o.s)) > 1e-4) d = 0; } catch { /* ignore */ } } // embedded
        if (d < best) { best = d; who = o.n.name; }
      }
      const onGround = Math.abs(t.b[0][2]) < 1e-3;
      if (best > 1e-3 && !onGround) issues.push(`part "${t.n.name}" is floating: nearest part ${who || "none"} at ${Number.isFinite(best) ? f(best) : "∞"} mm, lowest point z=${f(t.b[0][2])}`);
      else if (best > 1e-3 && best < 0.35) issues.push(`part "${t.n.name}" almost touches ${who} (${f(best)} mm gap)`);
    }
  }

  return issues;
}
