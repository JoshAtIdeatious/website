// Pure 2D sketch geometry, shared by the kernel (exact solids), the viewer (previews) and the sketch tool.
import type { Pt2, SketchEntity } from "../model.ts";

export const EPS = 1e-4;

export interface Seg {
  kind: "line" | "arc";
  a: Pt2;
  b: Pt2;
  m?: Pt2; // a point the arc passes through
}

export type Loop = { kind: "segs"; segs: Seg[] } | { kind: "circle"; c: Pt2; r: number };

const key = (p: Pt2) => `${Math.round(p[0] / EPS)},${Math.round(p[1] / EPS)}`;
export const same = (p: Pt2, q: Pt2) => Math.abs(p[0] - q[0]) < EPS * 2 && Math.abs(p[1] - q[1]) < EPS * 2;

/** Centre and radius of the circle through three points (null if they're in a line). */
export function circleFrom3(a: Pt2, m: Pt2, b: Pt2): { c: Pt2; r: number } | null {
  const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, m2 = m[0] ** 2 + m[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2;
  const cx = (a2 * (m[1] - b[1]) + m2 * (b[1] - a[1]) + b2 * (a[1] - m[1])) / d;
  const cy = (a2 * (b[0] - m[0]) + m2 * (a[0] - b[0]) + b2 * (m[0] - a[0])) / d;
  return { c: [cx, cy], r: Math.hypot(a[0] - cx, a[1] - cy) };
}

/** Points along an arc from a to b through m (inclusive of both ends). */
export function arcPoints(a: Pt2, m: Pt2, b: Pt2, segments = 32): Pt2[] {
  const circ = circleFrom3(a, m, b);
  if (!circ) return [a, b];
  const { c, r } = circ;
  const ang = (p: Pt2) => Math.atan2(p[1] - c[1], p[0] - c[0]);
  const a0 = ang(a), am = ang(m), a1 = ang(b);
  const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  // Counter-clockwise sweep from a to b; if m isn't on it, go clockwise instead.
  let sweep = norm(a1 - a0);
  if (norm(am - a0) > sweep) sweep = sweep - 2 * Math.PI;
  const n = Math.max(4, Math.ceil((Math.abs(sweep) / (2 * Math.PI)) * segments * 2));
  const out: Pt2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = a0 + (sweep * i) / n;
    out.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]);
  }
  out[0] = a;
  out[out.length - 1] = b;
  return out;
}

export function arcMidpoint(a: Pt2, m: Pt2, b: Pt2): Pt2 {
  const pts = arcPoints(a, m, b, 64);
  return pts[Math.floor(pts.length / 2)];
}

/** Closed profiles in a sketch. Open chains and construction geometry are ignored. */
export function findLoops(entities: SketchEntity[]): Loop[] {
  const loops: Loop[] = [];
  const segs: Seg[] = [];
  for (const e of entities) {
    if (e.construction) continue;
    if (e.t === "circle") { if (e.r > EPS) loops.push({ kind: "circle", c: e.c, r: e.r }); continue; }
    if (same(e.a, e.b)) continue;
    segs.push(e.t === "line" ? { kind: "line", a: e.a, b: e.b } : { kind: "arc", a: e.a, b: e.b, m: e.m });
  }
  // Walk the graph of segment endpoints, following unused segments until we return to the start.
  const at = new Map<string, number[]>();
  segs.forEach((s, i) => {
    for (const p of [s.a, s.b]) {
      const k = key(p);
      if (!at.has(k)) at.set(k, []);
      at.get(k)!.push(i);
    }
  });
  const used = new Set<number>();
  for (let start = 0; start < segs.length; start++) {
    if (used.has(start)) continue;
    const chain: Seg[] = [];
    const chainIdx: number[] = [];
    let cur = start;
    let from = segs[start].a;
    const origin = from;
    let closed = false;
    for (let guard = 0; guard < segs.length + 1; guard++) {
      const s = segs[cur];
      const forward = same(s.a, from);
      const oriented: Seg = forward ? { ...s } : { kind: s.kind, a: s.b, b: s.a, m: s.m };
      chain.push(oriented);
      chainIdx.push(cur);
      const end = oriented.b;
      if (same(end, origin) && chain.length >= 2) { closed = true; break; }
      if (chain.length === 1 && same(end, origin)) break;
      const next = (at.get(key(end)) ?? []).find((i) => i !== cur && !used.has(i) && !chainIdx.includes(i));
      if (next === undefined) break;
      from = end;
      cur = next;
    }
    if (closed) {
      chainIdx.forEach((i) => used.add(i));
      loops.push({ kind: "segs", segs: chain });
    }
  }
  return loops;
}

/** A loop as a polyline (for previews and inside/outside tests). */
export function loopPolyline(loop: Loop, arcSegments = 32): Pt2[] {
  if (loop.kind === "circle") {
    const n = arcSegments * 2;
    return Array.from({ length: n }, (_, i) => [loop.c[0] + loop.r * Math.cos((i / n) * 2 * Math.PI), loop.c[1] + loop.r * Math.sin((i / n) * 2 * Math.PI)] as Pt2);
  }
  const out: Pt2[] = [];
  for (const s of loop.segs) {
    const pts = s.kind === "line" ? [s.a, s.b] : arcPoints(s.a, s.m!, s.b, arcSegments);
    out.push(...pts.slice(0, -1));
  }
  return out;
}

export function pointInPolygon(p: Pt2, poly: Pt2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function polygonArea(poly: Pt2[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
  return a / 2;
}

/** How many other loops contain each loop: even = material, odd = a hole in it. */
export function loopDepths(loops: Loop[]): { loop: Loop; poly: Pt2[]; depth: number }[] {
  const polys = loops.map((l) => loopPolyline(l, 24));
  return loops.map((loop, i) => {
    const probe = interiorProbe(polys[i]);
    let depth = 0;
    polys.forEach((q, j) => {
      if (j !== i && Math.abs(polygonArea(q)) > Math.abs(polygonArea(polys[i])) && pointInPolygon(probe, q)) depth++;
    });
    return { loop, poly: polys[i], depth };
  });
}

/** A vertex nudged slightly inward: a reliable point to test containment with. */
function interiorProbe(poly: Pt2[]): Pt2 {
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
  const cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  if (pointInPolygon([cx, cy], poly)) return [cx, cy];
  const p = poly[0];
  return [p[0] + (cx - p[0]) * 0.01, p[1] + (cy - p[1]) * 0.01];
}

/** Old-style point lists become line entities. */
export function pointsToEntities(points: Pt2[]): SketchEntity[] {
  return points.map((p, i) => ({ t: "line" as const, a: [p[0], p[1]] as Pt2, b: [points[(i + 1) % points.length][0], points[(i + 1) % points.length][1]] as Pt2 }));
}
