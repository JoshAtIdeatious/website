// Catalog icons, drawn from real 3D geometry: each shape is projected isometrically and every face is
// shaded by a light, so solids read as sculpted forms and holes read as that form cut into a block.

type V3 = [number, number, number];
type V2 = [number, number];

const s3 = Math.sqrt(3), s2 = Math.sqrt(2), s6 = Math.sqrt(6);
const VIEW: V3 = [1 / s3, -1 / s3, 1 / s3]; // towards the camera (front-right, above)
const RIGHT: V3 = [1 / s2, 1 / s2, 0];
const UP: V3 = [-1 / s6, 1 / s6, 2 / s6];
const LIGHT = norm([-0.35, -0.55, 1]);

function norm(v: V3): V3 { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const proj = (p: V3): V2 => [dot(p, RIGHT), -dot(p, UP)];

interface Face { pts: V3[]; normal: V3; kind: "wall" | "top" | "bottom" }
interface Palette { light: string; dark: string }

const SOLID: Palette = { light: "#d4e3ff", dark: "#1f47c9" };
const SLAB: Palette = { light: "#b9c1ce", dark: "#3b4250" };
const CAVITY: Palette = { light: "#6a7384", dark: "#11141b" };

function mix(a: string, b: string, t: number) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return "#" + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

/** Brightness for a face normal under the key light, 0..1. */
function shade(n: V3) {
  return Math.min(1, Math.max(0, 0.3 + 0.7 * Math.max(0, dot(n, LIGHT))));
}

function fill(p: Palette, n: V3) {
  return mix(p.dark, p.light, shade(n));
}

// ---------------------------------------------------------------- geometry builders (Z up, base on Z=0)

/** A prism: extrude a counter-clockwise outline from z0 to z1. */
function prism(outline: V2[], z0: number, z1: number): Face[] {
  const faces: Face[] = [];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length];
    const pts: V3[] = [[a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]];
    faces.push({ pts, normal: norm(cross(sub(pts[1], pts[0]), sub(pts[3], pts[0]))), kind: "wall" });
  }
  faces.push({ pts: outline.map(([x, y]) => [x, y, z1] as V3), normal: [0, 0, 1], kind: "top" });
  faces.push({ pts: [...outline].reverse().map(([x, y]) => [x, y, z0] as V3), normal: [0, 0, -1], kind: "bottom" });
  return faces;
}

function circle(r: number, n = 40, rot = 0): V2[] {
  return Array.from({ length: n }, (_, i) => {
    const a = rot + (i / n) * Math.PI * 2;
    return [r * Math.cos(a), r * Math.sin(a)] as V2;
  });
}

function stadium(len: number, w: number): V2[] {
  const r = w / 2, a = len / 2 - r, pts: V2[] = [];
  for (let i = 0; i <= 16; i++) { const t = -Math.PI / 2 + (i / 16) * Math.PI; pts.push([a + r * Math.cos(t), r * Math.sin(t)]); }
  for (let i = 0; i <= 16; i++) { const t = Math.PI / 2 + (i / 16) * Math.PI; pts.push([-a + r * Math.cos(t), r * Math.sin(t)]); }
  return pts;
}

const rect = (w: number, d: number): V2[] => [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];

/** A lathe between two radii (cone / frustum). */
function frustum(rb: number, rt: number, h: number, n = 40): Face[] {
  const faces: Face[] = [];
  const bot = circle(rb, n), top = circle(rt, n);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const pts: V3[] = [[bot[i][0], bot[i][1], 0], [bot[j][0], bot[j][1], 0], [top[j][0], top[j][1], h], [top[i][0], top[i][1], h]];
    const mid = (i + 0.5) / n * Math.PI * 2;
    const slope = (rb - rt) / h;
    faces.push({ pts: rt < 1e-3 ? [pts[0], pts[1], pts[2]] : pts, normal: norm([Math.cos(mid), Math.sin(mid), slope]), kind: "wall" });
  }
  if (rt > 1e-3) faces.push({ pts: top.map(([x, y]) => [x, y, h] as V3), normal: [0, 0, 1], kind: "top" });
  return faces;
}

function wedge(w: number, d: number, h: number): Face[] {
  const A: V3 = [-w / 2, -d / 2, 0], B: V3 = [w / 2, -d / 2, 0], C: V3 = [-w / 2, -d / 2, h];
  const A2: V3 = [-w / 2, d / 2, 0], B2: V3 = [w / 2, d / 2, 0], C2: V3 = [-w / 2, d / 2, h];
  const f = (pts: V3[]): Face => ({ pts, normal: norm(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0]))), kind: "wall" });
  return [f([A, B, C]), f([B2, A2, C2]), f([B, B2, C2, C]), f([A2, A, C, C2]), f([A, A2, B2, B])];
}

function torusFaces(R: number, r: number): Face[] {
  const faces: Face[] = [];
  const nu = 40, nv = 16;
  const P = (u: number, v: number): V3 => {
    const a = (u / nu) * Math.PI * 2, b = (v / nv) * Math.PI * 2;
    return [(R + r * Math.cos(b)) * Math.cos(a), (R + r * Math.cos(b)) * Math.sin(a), r + r * Math.sin(b)];
  };
  for (let u = 0; u < nu; u++) for (let v = 0; v < nv; v++) {
    const a = ((u + 0.5) / nu) * Math.PI * 2, b = ((v + 0.5) / nv) * Math.PI * 2;
    faces.push({ pts: [P(u, v), P(u + 1, v), P(u + 1, v + 1), P(u, v + 1)], normal: [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)], kind: "wall" });
  }
  return faces;
}

// ---------------------------------------------------------------- rendering

const path = (pts: V2[]) => "M" + pts.map((p) => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join("L") + "Z";

/** Painter's algorithm over visible faces, far to near. */
function drawFaces(faces: Face[], pal: Palette, extraAttrs = ""): string {
  const vis = faces.filter((f) => dot(f.normal, VIEW) > 1e-3);
  vis.sort((a, b) => depth(a) - depth(b));
  return vis.map((f) => {
    const c = fill(pal, f.normal);
    return `<path d="${path(f.pts.map(proj))}" fill="${c}" stroke="${c}" stroke-width="0.35" stroke-linejoin="round" ${extraAttrs}/>`;
  }).join("");
}

function depth(f: Face) {
  let s = 0;
  for (const p of f.pts) s += dot(p, VIEW);
  return s / f.pts.length;
}

function svgWrap(body: string, pts: V2[]): string {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const size = Math.max(x1 - x0, y1 - y0) * 1.14;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return `<svg viewBox="${(cx - size / 2).toFixed(2)} ${(cy - size / 2).toFixed(2)} ${size.toFixed(2)} ${size.toFixed(2)}" width="30" height="30" aria-hidden="true">${body}</svg>`;
}

function allPoints(faces: Face[]) {
  return faces.flatMap((f) => f.pts.map(proj));
}

/** A solid shape icon. */
function solidIcon(faces: Face[]): string {
  const edgeless = drawFaces(faces, SOLID);
  // Soft rim light along the silhouette-facing top edges
  return svgWrap(edgeless, allPoints(faces));
}

/** A hole icon: the outline cut down into a slab, with the far inner walls visible through the opening. */
function holeIcon(outline: V2[], cavity: Face[] | null = null): string {
  const W = 20, H = 5;
  const slab = prism(rect(W, W), 0, H);
  const topOpening = outline.map(([x, y]) => proj([x, y, H]));
  const inner = cavity ?? prism(outline, -2, H);
  // Inner walls you can see through the opening face away from the camera (their outward normal points away).
  const innerFaces = inner.filter((f) => f.kind === "wall" && dot(f.normal, VIEW) < -1e-3)
    .map((f) => ({ ...f, normal: [-f.normal[0], -f.normal[1], -f.normal[2]] as V3 }));
  innerFaces.sort((a, b) => depth(b) - depth(a));
  const id = "h" + Math.random().toString(36).slice(2, 8);
  const slabWalls = drawFaces(slab.filter((f) => f.kind === "wall"), SLAB);
  const top = slab.find((f) => f.kind === "top")!;
  const topFill = fill(SLAB, top.normal);
  const topPath = path(top.pts.map(proj)) + " " + path(topOpening);
  const cavityWalls = innerFaces.map((f) => {
    const c = fill(CAVITY, f.normal);
    return `<path d="${path(f.pts.map(proj))}" fill="${c}" stroke="${c}" stroke-width="0.35"/>`;
  }).join("");
  const body =
    slabWalls +
    `<path d="${topPath}" fill="${topFill}" fill-rule="evenodd"/>` +
    `<clipPath id="${id}"><path d="${path(topOpening)}"/></clipPath>` +
    `<g clip-path="url(#${id})"><path d="${path(topOpening)}" fill="#0d1016"/>${cavityWalls}</g>` +
    `<path d="${path(topOpening)}" fill="none" stroke="#e7ecf4" stroke-opacity="0.55" stroke-width="0.5"/>`;
  return svgWrap(body, allPoints(slab));
}

function sphereIcon(): string {
  const r = 9;
  const c = proj([0, 0, r]);
  const R = r;
  const body = `<defs><radialGradient id="sg" cx="0.36" cy="0.3" r="0.8"><stop offset="0" stop-color="${SOLID.light}"/><stop offset="0.45" stop-color="#6d97ff"/><stop offset="1" stop-color="${SOLID.dark}"/></radialGradient></defs>` +
    `<circle cx="${c[0]}" cy="${c[1]}" r="${R}" fill="url(#sg)"/>`;
  return svgWrap(body, [[c[0] - R, c[1] - R], [c[0] + R, c[1] + R]]);
}

function sphereHoleIcon(): string {
  const W = 20, H = 5, r = 6;
  const slab = prism(rect(W, W), 0, H);
  const opening = circle(r, 48).map(([x, y]) => proj([x, y, H]));
  const id = "sh" + Math.random().toString(36).slice(2, 8);
  const top = slab.find((f) => f.kind === "top")!;
  const cc = proj([0, 0, H]);
  const body = drawFaces(slab.filter((f) => f.kind === "wall"), SLAB) +
    `<path d="${path(top.pts.map(proj))} ${path(opening)}" fill="${fill(SLAB, top.normal)}" fill-rule="evenodd"/>` +
    `<defs><radialGradient id="${id}g" cx="0.62" cy="0.62" r="0.75"><stop offset="0" stop-color="#7c8596"/><stop offset="0.6" stop-color="#2a303b"/><stop offset="1" stop-color="#0d1016"/></radialGradient></defs>` +
    `<ellipse cx="${cc[0]}" cy="${cc[1]}" rx="${r}" ry="${(r * 0.577).toFixed(2)}" fill="url(#${id}g)"/>` +
    `<path d="${path(opening)}" fill="none" stroke="#e7ecf4" stroke-opacity="0.55" stroke-width="0.5"/>`;
  return svgWrap(body, allPoints(slab));
}

function tubeIcon(): string {
  const outer = prism(circle(8), 0, 13);
  const hole = circle(4.6, 40);
  const top = outer.find((f) => f.kind === "top")!;
  const walls = drawFaces(outer.filter((f) => f.kind === "wall"), SOLID);
  const inner = prism(hole, 0, 13).filter((f) => f.kind === "wall" && dot(f.normal, VIEW) < 0)
    .map((f) => ({ ...f, normal: [-f.normal[0], -f.normal[1], -f.normal[2]] as V3 }));
  inner.sort((a, b) => depth(b) - depth(a));
  const opening = hole.map(([x, y]) => proj([x, y, 13]));
  const id = "t" + Math.random().toString(36).slice(2, 8);
  const body = walls +
    `<path d="${path(top.pts.map(proj))} ${path(opening)}" fill="${fill(SOLID, top.normal)}" fill-rule="evenodd"/>` +
    `<clipPath id="${id}"><path d="${path(opening)}"/></clipPath><g clip-path="url(#${id})"><path d="${path(opening)}" fill="#0f1b45"/>` +
    inner.map((f) => { const c = mix("#0f1b45", "#6d8fe6", shade(f.normal)); return `<path d="${path(f.pts.map(proj))}" fill="${c}" stroke="${c}" stroke-width="0.35"/>`; }).join("") + `</g>`;
  return svgWrap(body, allPoints(outer));
}

const hexagon = circle(9, 6, Math.PI / 2);

const cache = new Map<string, string>();

/** SVG markup for a catalog item. */
/** A block whose top-front edge is rounded (fillet) or bevelled (chamfer): a side profile extruded along X. */
function edgedBlock(kind: "fillet" | "chamfer"): Face[] {
  const W = 15, D = 15, H = 12, r = 6;
  const y0 = -D / 2, y1 = D / 2;
  const prof: V2[] = [[y0, 0], [y1, 0], [y1, H], [y0 + r, H]];
  if (kind === "fillet") {
    for (let i = 1; i < 10; i++) {
      const a = (Math.PI / 2) * (i / 10);
      prof.push([y0 + r - r * Math.sin(a), H - r + r * Math.cos(a)]);
    }
  }
  prof.push([y0, H - r]);
  // prism() extrudes along Z; cycle the axes (x, y, z) ← (z, x, y) so the profile's plane becomes Y-Z.
  const cyc = ([a, b, c]: V3): V3 => [c - W / 2, a, b];
  return prism(prof, 0, W).map((f) => ({ ...f, pts: f.pts.map(cyc), normal: cyc([f.normal[0], f.normal[1], f.normal[2] + W / 2]) }));
}

export function shapeIcon(key: string): string {
  const hit = cache.get(key);
  if (hit) return hit;
  let svg: string;
  switch (key) {
    case "box": svg = solidIcon(prism(rect(15, 15), 0, 12)); break;
    case "cylinder": svg = solidIcon(prism(circle(8), 0, 14)); break;
    case "prism": svg = solidIcon(prism(hexagon, 0, 10)); break;
    case "slot": svg = solidIcon(prism(stadium(20, 8), 0, 7)); break;
    case "sphere": svg = sphereIcon(); break;
    case "cone": svg = solidIcon(frustum(9, 0, 15)); break;
    case "torus": svg = solidIcon(torusFaces(7, 3)); break;
    case "tube": svg = tubeIcon(); break;
    case "wedge": svg = solidIcon(wedge(16, 13, 12)); break;
    case "hole-box": svg = holeIcon(rect(9, 9)); break;
    case "hole-cylinder": svg = holeIcon(circle(5.2)); break;
    case "hole-prism": svg = holeIcon(circle(6, 6, Math.PI / 2)); break;
    case "hole-slot": svg = holeIcon(stadium(14, 5.6)); break;
    case "hole-sphere": svg = sphereHoleIcon(); break;
    case "hole-cone": svg = holeIcon(circle(6.5), frustum(2.5, 6.5, 5).map((f) => ({ ...f, pts: f.pts.map(([x, y, z]) => [x, y, z] as V3) }))); break;
    case "hole-wedge": svg = holeIcon(rect(10, 9)); break;
    case "fillet": svg = solidIcon(edgedBlock("fillet")); break;
    case "chamfer": svg = solidIcon(edgedBlock("chamfer")); break;
    default: svg = solidIcon(prism(rect(15, 15), 0, 12));
  }
  cache.set(key, svg);
  return svg;
}
