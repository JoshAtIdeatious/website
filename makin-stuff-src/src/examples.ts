// Example designs, built only from Makin' Stuff's own features so every part can be opened up and edited.
import { linkRepeats } from "./links.ts";
import type { Doc, EdgeMod, MaterialId, Pt2, SceneNode, ShapeKind, SketchEntity, Vec3 } from "./model.ts";
import { makeNode } from "./model.ts";

type Opts = { hole?: boolean; pos?: Vec3; rot?: Vec3; edge?: Partial<EdgeMod>; points?: Pt2[]; sketchEntities?: SketchEntity[]; color?: string; material?: MaterialId };

function part(kind: ShapeKind, name: string, params: Record<string, number>, o: Opts = {}): SceneNode {
  return makeNode(kind, {
    name,
    hole: !!o.hole,
    params: { ...params },
    position: o.pos ?? [0, 0, 0],
    rotation: o.rot ?? [0, 0, 0],
    edge: { type: "none", size: 1, which: "all", ...o.edge },
    points: o.points,
    sketch: o.sketchEntities,
    ...(o.color ? { color: o.color } : {}),
    ...(o.material ? { material: o.material } : {}),
  });
}

function group(name: string, children: SceneNode[], o: Opts = {}): SceneNode {
  return makeNode("group", {
    name,
    hole: !!o.hole,
    children,
    position: o.pos ?? [0, 0, 0],
    rotation: o.rot ?? [0, 0, 0],
    color: o.color ?? "#c9ced6",
    material: o.material ?? "pla",
  });
}

const hole = (kind: ShapeKind, name: string, params: Record<string, number>, o: Opts = {}) => part(kind, name, params, { ...o, hole: true });

// ---------------------------------------------------------------- Phone stand

function phoneStand(): Doc {
  // Every position below is worked out from the dimensions, so faces meet flush and cut-outs sit centred.
  const BASE_T = 6, LEAN = 18;                                         // base thickness, back-rest lean (°)
  const rad = (d: number) => (d * Math.PI) / 180;
  const up: [number, number] = [Math.sin(rad(LEAN)), Math.cos(rad(LEAN))]; // back rest's direction (y, z)
  const nrm: [number, number] = [Math.cos(rad(LEAN)), -Math.sin(rad(LEAN))]; // its face normal (y, z)
  // Base 80 × 90, front edge at y = -40. Lip 10 deep, flush with the front, kept inside the R10 corners.
  const LIP_BACK = -30;
  // Back rest (6 thick) set so its front face meets the base top 14 mm behind the lip: room for a phone in a case.
  const REST_Y = -14, REST_Z = 3, REST_H = 95;
  const frontAtBaseTop = REST_Y - 3 * nrm[0] + ((BASE_T - (REST_Z - 3 * nrm[1])) / up[1]) * up[0];
  const CHANNEL_MID = (LIP_BACK + frontAtBaseTop) / 2;
  // Round cut-out centred on the back rest, square to its face, 2 mm longer than the rest is thick on each side.
  const mid = REST_H / 2, cut = 10;
  const portAt: Vec3 = [0, rd(REST_Y + mid * up[0] - (cut / 2) * nrm[0]), rd(REST_Z + mid * up[1] - (cut / 2) * nrm[1])];
  return {
    version: 1,
    name: "Phone stand",
    nodes: [
      group("Phone stand", [
        part("box", "Base", { width: 80, depth: 90, height: BASE_T }, { pos: [0, 5, 0], edge: { type: "fillet", size: 10, which: "vertical" } }),
        part("box", "Back rest", { width: 80, depth: 6, height: REST_H }, { pos: [0, REST_Y, REST_Z], rot: [-LEAN, 0, 0], edge: { type: "fillet", size: 2.5, which: "all" } }),
        part("box", "Front lip", { width: 60, depth: 10, height: 18 }, { pos: [0, -35, 0], edge: { type: "fillet", size: 2, which: "top" } }),
        hole("box", "Cable notch", { width: 18, depth: 14, height: 20 }, { pos: [0, -35, BASE_T], edge: { type: "fillet", size: 3, which: "vertical" } }),
        hole("slot", "Cable slot", { length: 18, width: 9, height: BASE_T + 2 }, { pos: [0, rd(CHANNEL_MID), -1] }),
        hole("box", "Cable channel", { width: 10, depth: rd(52 - CHANNEL_MID), height: 4 }, { pos: [0, rd((52 + CHANNEL_MID) / 2), -1] }),
        hole("cylinder", "Back cut-out", { diameter: 30, height: cut }, { pos: portAt, rot: [-90 - LEAN, 0, 0] }),
        hole("slot", "Weight saver 1", { length: 26, width: 10, height: BASE_T + 2 }, { pos: [-22, 35, -1] }),
        hole("slot", "Weight saver 2", { length: 26, width: 10, height: BASE_T + 2 }, { pos: [22, 35, -1] }),
      ], { color: "#14b8a6", material: "gloss" }),
    ],
  };
}

// ---------------------------------------------------------------- Spur gear

function gearOutline(teeth: number, module: number): Pt2[] {
  const rp = (teeth * module) / 2;
  const ro = rp + module;
  const rr = rp - 1.25 * module;
  const pitch = (2 * Math.PI) / teeth;
  const pts: Pt2[] = [];
  const at = (r: number, a: number): Pt2 => [Math.round(r * Math.cos(a) * 1000) / 1000, Math.round(r * Math.sin(a) * 1000) / 1000];
  for (let i = 0; i < teeth; i++) {
    const c = i * pitch;
    // Approximate involute flanks with a few points per side.
    pts.push(at(rr, c - 0.3 * pitch));
    pts.push(at(rr + (rp - rr) * 0.6, c - 0.24 * pitch));
    pts.push(at(rp, c - 0.2 * pitch));
    pts.push(at(ro, c - 0.12 * pitch));
    pts.push(at(ro, c + 0.12 * pitch));
    pts.push(at(rp, c + 0.2 * pitch));
    pts.push(at(rr + (rp - rr) * 0.6, c + 0.24 * pitch));
    pts.push(at(rr, c + 0.3 * pitch));
  }
  return pts;
}

function gear(): Doc {
  const lightening = Array.from({ length: 6 }, (_, i) => {
    const a = (i * Math.PI) / 3 + Math.PI / 6;
    return hole("cylinder", `Lightening hole ${i + 1}`, { diameter: 8, height: 20 }, { pos: [Math.round(16 * Math.cos(a) * 1000) / 1000, Math.round(16 * Math.sin(a) * 1000) / 1000, -1] });
  });
  return {
    version: 1,
    name: "Spur gear",
    nodes: [
      group("Spur gear 24T", [
        part("profile", "Teeth (m2, 24T)", { height: 8 }, { points: gearOutline(24, 2), edge: { type: "chamfer", size: 0.5, which: "top" } }),
        part("cylinder", "Hub", { diameter: 22, height: 14 }, { edge: { type: "chamfer", size: 1, which: "top" } }),
        hole("cylinder", "Bore", { diameter: 8, height: 20 }, { pos: [0, 0, -1] }),
        hole("box", "Keyway", { width: 2.5, depth: 3, height: 20 }, { pos: [0, 4.6, -1] }),
        ...lightening,
      ], { color: "#d6a84e", material: "brass" }),
    ],
  };
}

// ---------------------------------------------------------------- Control knob

function knob(): Doc {
  const ridges = Array.from({ length: 18 }, (_, i) => {
    const a = (i * 2 * Math.PI) / 18;
    return hole("cylinder", `Grip ${i + 1}`, { diameter: 3.2, height: 12 }, { pos: [Math.round(15.6 * Math.cos(a) * 1000) / 1000, Math.round(15.6 * Math.sin(a) * 1000) / 1000, 3] });
  });
  const dBore = group("D-shaft bore", [
    part("cylinder", "Shaft", { diameter: 6.2, height: 11 }, { pos: [0, 0, -1] }),
    hole("box", "Flat", { width: 8, depth: 3, height: 14 }, { pos: [0, 3.7, -2] }),
  ], { hole: true });
  return {
    version: 1,
    name: "Control knob",
    nodes: [
      group("Knob", [
        part("cylinder", "Body", { diameter: 32, height: 16 }, { edge: { type: "fillet", size: 3, which: "top" } }),
        part("tube", "Skirt", { diameter: 36, wall: 3, height: 3 }, { edge: { type: "chamfer", size: 0.8, which: "top" } }),
        ...ridges,
        hole("sphere", "Finger dish", { diameter: 44 }, { pos: [0, 0, 14.4] }),
        dBore,
        hole("box", "Pointer", { width: 1.6, depth: 7, height: 3 }, { pos: [0, 10, 14.2] }),
      ], { color: "#2b2b2e", material: "rubber" }),
    ],
  };
}

// ---------------------------------------------------------------- Desk organiser

function organiser(): Doc {
  return {
    version: 1,
    name: "Desk organiser",
    nodes: [
      group("Organiser", [
        group("Pen cup", [
          part("prism", "Hex cup", { sides: 6, diameter: 70, height: 95 }, { edge: { type: "fillet", size: 4, which: "vertical" } }),
          hole("prism", "Hex cavity", { sides: 6, diameter: 64, height: 95 }, { pos: [0, 0, 3], edge: { type: "fillet", size: 2, which: "vertical" } }),
        ]),
        group("Tray", [
          part("box", "Tray", { width: 62, depth: 46, height: 32 }, { pos: [60, 0, 0], edge: { type: "fillet", size: 5, which: "vertical" } }),
          hole("box", "Tray cavity", { width: 56, depth: 40, height: 32 }, { pos: [60, 0, 2.5], edge: { type: "fillet", size: 3, which: "vertical" } }),
        ]),
        // Outside the tray group, so the cavity doesn't cut it away: stands on the tray floor, wall to wall.
        part("box", "Divider", { width: 2, depth: 40, height: 22 }, { pos: [70, 0, 2.5] }),
        group("Card slot", [
          part("box", "Card holder", { width: 50, depth: 14, height: 48 }, { pos: [55, 30, 0], edge: { type: "fillet", size: 3, which: "vertical" } }),
          hole("box", "Card pocket", { width: 46, depth: 4, height: 48 }, { pos: [55, 30, 6] }),
        ]),
        hole("slot", "Cable pass", { length: 20, width: 8, height: 10 }, { pos: [-36, 0, 60], rot: [0, 90, 0] }),
      ], { color: "#b07a4a", material: "wood" }),
    ],
  };
}

// ---------------------------------------------------------------- Truss bridge (1:100 scale model)
//
// A 48 m, 8-panel Warren truss with verticals, proportioned like a real two-lane highway truss:
// depth ≈ span/8 (6 m), trusses 7.6 m apart, H-section members with webs perpendicular to the truss
// plane (flanges bolt to gusset plates), floor beams at every panel point carrying five stringers,
// a 220 mm concrete deck with asphalt and F-shape barriers, top and bottom lateral X-bracing, sway struts,
// end portals with knee braces, fixed and expansion bearings, and cantilever abutments with wingwalls.

type P3 = [number, number, number];
const sub3 = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const nrm3 = (a: P3): P3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const crs3 = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const rd = (v: number, k = 1000) => { const r = Math.round(v * k) / k; return Object.is(r, -0) ? 0 : r; };

/** Euler XYZ (degrees, our convention) for a rotation whose local X, Y, Z axes point along x, y, z. */
function eulerFromAxes(x: P3, y: P3, z: P3): Vec3 {
  const m11 = x[0], m12 = y[0], m13 = z[0], m22 = y[1], m23 = z[1], m32 = y[2], m33 = z[2];
  const ry = Math.asin(Math.max(-1, Math.min(1, m13)));
  let rx: number, rz: number;
  if (Math.abs(m13) < 0.9999999) { rx = Math.atan2(-m23, m33); rz = Math.atan2(-m12, m11); }
  else { rx = Math.atan2(m32, m22); rz = 0; }
  const d = 180 / Math.PI;
  return [rd(rx * d, 100), rd(ry * d, 100), rd(rz * d, 100)];
}

/** A rolled H-section outline: depth h along local X (flanges at ±h/2), flange width b along local Y. */
function hSection(h: number, b: number, tf: number, tw: number): SketchEntity[] {
  const P: Pt2[] = [
    [-h / 2, -b / 2], [-h / 2 + tf, -b / 2], [-h / 2 + tf, -tw / 2], [h / 2 - tf, -tw / 2], [h / 2 - tf, -b / 2], [h / 2, -b / 2],
    [h / 2, b / 2], [h / 2 - tf, b / 2], [h / 2 - tf, tw / 2], [-h / 2 + tf, tw / 2], [-h / 2 + tf, b / 2], [-h / 2, b / 2],
  ].map(([x, y]) => [rd(x), rd(y)] as Pt2);
  return P.map((p, i) => ({ t: "line" as const, a: p, b: P[(i + 1) % P.length] }));
}

/** Any profile swept straight from p1 to p2; `depthDir` says which way the profile's local X faces. */
function sweep(name: string, outline: SketchEntity[], p1: P3, p2: P3, depthDir: P3, extend = 0): SceneNode {
  const z = nrm3(sub3(p2, p1));
  let x = nrm3(sub3(depthDir, z.map((v) => v * dot3(depthDir, z)) as P3));
  if (Math.hypot(...x) < 0.5) x = nrm3(crs3(z, [0, 0, 1]));
  const y = crs3(z, x);
  const len = Math.hypot(...sub3(p2, p1)) + 2 * extend;
  const start: P3 = [p1[0] - z[0] * extend, p1[1] - z[1] * extend, p1[2] - z[2] * extend];
  return part("profile", name, { height: rd(len) }, { pos: [rd(start[0]), rd(start[1]), rd(start[2])], rot: eulerFromAxes(x, y, z), sketchEntities: outline } as Opts);
}

const H_CHORD = hSection(6, 5, 0.6, 0.4);
const H_DIAG = hSection(5, 4, 0.5, 0.35);
const H_VERT = hSection(5, 3.2, 0.45, 0.3);
const H_FLOOR = hSection(8, 3.4, 0.5, 0.3);
const H_STRINGER = hSection(5, 2.6, 0.4, 0.25);
const ANGLE = (s: number, t: number): SketchEntity[] => {
  const P: Pt2[] = [[-s / 2, -s / 2], [s / 2, -s / 2], [s / 2, -s / 2 + t], [-s / 2 + t, -s / 2 + t], [-s / 2 + t, s / 2], [-s / 2, s / 2]];
  return P.map((p, i) => ({ t: "line" as const, a: p, b: P[(i + 1) % P.length] }));
};

const SPAN = 480, PANELS = 8, PW = SPAN / PANELS, ZB = 38.5, ZT = ZB + 60, TY = 38;
const node = (i: number, top: boolean): P3 => [-SPAN / 2 + i * PW, 0, top ? ZT : ZB];

function trussBridge(y: number, name: string): SceneNode {
  const at = (p: P3): P3 => [p[0], y, p[2]];
  const out: P3 = [0, 1, 0];
  const kids: SceneNode[] = [];
  kids.push(sweep("Bottom chord", H_CHORD, at(node(0, false)), at(node(PANELS, false)), out, 3));
  kids.push(sweep("Top chord", H_CHORD, at(node(1, true)), at(node(PANELS - 1, true)), out, 2));
  kids.push(sweep("End post (west)", H_CHORD, at(node(0, false)), at(node(1, true)), out));
  kids.push(sweep("End post (east)", H_CHORD, at(node(PANELS, false)), at(node(PANELS - 1, true)), out));
  for (let i = 1; i < PANELS; i++) kids.push(sweep(`Vertical U${i}–L${i}`, H_VERT, at(node(i, false)), at(node(i, true)), out));
  // Warren diagonals, alternating, symmetric about mid-span
  for (let i = 1; i < PANELS - 1; i++) {
    const up = i < PANELS / 2 ? i % 2 === 1 : (PANELS - 1 - i) % 2 === 1;
    const a = up ? node(i, true) : node(i, false);
    const b = up ? node(i + 1, false) : node(i + 1, true);
    kids.push(sweep(`Diagonal ${i}`, H_DIAG, at(a), at(b), out));
  }
  // Gusset plates on both faces of every joint (flanges are bolted between them)
  const plateT = 0.5, off = 3 + plateT / 2;
  for (let i = 0; i <= PANELS; i++) {
    kids.push(part("box", `Gusset L${i} (out)`, { width: i === 0 || i === PANELS ? 14 : 18, depth: plateT, height: 14 }, { pos: [node(i, false)[0], y + off, ZB - 4] }));
    kids.push(part("box", `Gusset L${i} (in)`, { width: i === 0 || i === PANELS ? 14 : 18, depth: plateT, height: 14 }, { pos: [node(i, false)[0], y - off, ZB - 4] }));
    if (i >= 1 && i <= PANELS - 1) {
      kids.push(part("box", `Gusset U${i} (out)`, { width: 18, depth: plateT, height: 14 }, { pos: [node(i, true)[0], y + off, ZT - 10] }));
      kids.push(part("box", `Gusset U${i} (in)`, { width: 18, depth: plateT, height: 14 }, { pos: [node(i, true)[0], y - off, ZT - 10] }));
    }
  }
  return group(name, kids, { color: "#3e6b8a", material: "gloss" });
}

function bridge(): Doc {
  const X0 = -SPAN / 2;
  // Floor system: floor beams at each panel point, stringers on top, concrete slab, asphalt, barriers
  const floorBeams = Array.from({ length: PANELS + 1 }, (_, i) =>
    sweep(`Floor beam FB${i}`, H_FLOOR, [X0 + i * PW, -TY, ZB - 1], [X0 + i * PW, TY, ZB - 1], [0, 0, 1]));
  const stringers = [-24, -12, 0, 12, 24].map((sy, k) =>
    sweep(`Stringer S${k + 1}`, H_STRINGER, [X0 - 2, sy, ZB + 5.5], [X0 + SPAN + 2, sy, ZB + 5.5], [0, 0, 1]));
  const deckZ = ZB + 8;
  const barrierProfile: Pt2[] = [[-1.9, 0], [1.9, 0], [1.9, 0.75], [1.2, 2.5], [0.75, 8.1], [-0.75, 8.1], [-1.2, 2.5], [-1.9, 0.75]];
  const barrier = (sy: number, n: string) => {
    const ents: SketchEntity[] = barrierProfile.map((p, i) => ({ t: "line", a: p, b: barrierProfile[(i + 1) % barrierProfile.length] }));
    return sweep(n, ents, [X0 - 2, sy, deckZ + 2.2], [X0 + SPAN + 2, sy, deckZ + 2.2], [0, 1, 0]);
  };
  // F-shape barrier profile is drawn in (across, up); sweep() maps local X across and local Y up.
  const deck = group("Deck", [
    part("box", "Deck slab (220 mm)", { width: SPAN + 4, depth: 90, height: 2.2 }, { pos: [0, 0, deckZ], edge: { type: "chamfer", size: 0.3, which: "top" } }),
    barrier(-42.1, "Barrier (south)"),
    barrier(42.1, "Barrier (north)"),
  ], { color: "#a9aaa6", material: "cast" });
  const surfacing = group("Surfacing", [
    part("box", "Asphalt (80 mm)", { width: SPAN + 4, depth: 80.4, height: 0.8 }, { pos: [0, 0, deckZ + 2.2] }),
  ], { color: "#3a3c40", material: "rubber" });
  const markings = group("Lane markings", [
    ...Array.from({ length: 16 }, (_, i) => part("box", `Centre line ${i + 1}`, { width: 15, depth: 0.15, height: 0.05 }, { pos: [X0 + 15 + i * 30, 0, deckZ + 3] })),
    part("box", "Edge line (south)", { width: SPAN, depth: 0.15, height: 0.05 }, { pos: [0, -37, deckZ + 3] }),
    part("box", "Edge line (north)", { width: SPAN, depth: 0.15, height: 0.05 }, { pos: [0, 37, deckZ + 3] }),
  ], { color: "#f2f2ee", material: "gloss" });

  // Bracing: top and bottom lateral X-bracing (angles), sway struts, portal frames with knee braces
  const bracing: SceneNode[] = [];
  for (let i = 0; i < PANELS; i++) {
    const xa = X0 + i * PW, xb = xa + PW;
    bracing.push(sweep(`Bottom lateral ${i + 1}a`, ANGLE(2, 0.25), [xa, -TY + 2, ZB - 2.2], [xb, TY - 2, ZB - 2.2], [0, 0, 1]));
    bracing.push(sweep(`Bottom lateral ${i + 1}b`, ANGLE(2, 0.25), [xa, TY - 2, ZB - 2.45], [xb, -TY + 2, ZB - 2.45], [0, 0, 1]));
  }
  for (let i = 1; i < PANELS - 1; i++) {
    const xa = X0 + i * PW, xb = xa + PW;
    bracing.push(sweep(`Top lateral ${i}a`, ANGLE(2, 0.25), [xa, -TY + 2, ZT + 2.2], [xb, TY - 2, ZT + 2.2], [0, 0, 1]));
    bracing.push(sweep(`Top lateral ${i}b`, ANGLE(2, 0.25), [xa, TY - 2, ZT + 2.45], [xb, -TY + 2, ZT + 2.45], [0, 0, 1]));
  }
  for (let i = 1; i < PANELS; i++) bracing.push(sweep(`Sway strut U${i}`, H_VERT, [X0 + i * PW, -TY, ZT], [X0 + i * PW, TY, ZT], [0, 0, 1]));
  for (const [xi, n] of [[1, "west"], [PANELS - 1, "east"]] as const) {
    const x = X0 + xi * PW;
    bracing.push(sweep(`Portal strut (${n})`, H_FLOOR, [x, -TY, ZT - 9], [x, TY, ZT - 9], [0, 0, 1]));
    bracing.push(sweep(`Knee brace (${n}, S)`, ANGLE(2.4, 0.3), [x, -TY + 2, ZT - 20], [x, -TY + 16, ZT - 9], [1, 0, 0]));
    bracing.push(sweep(`Knee brace (${n}, N)`, ANGLE(2.4, 0.3), [x, TY - 2, ZT - 20], [x, TY - 16, ZT - 9], [1, 0, 0]));
  }
  const bracingGroup = group("Bracing", bracing, { color: "#3e6b8a", material: "gloss" });

  // Bearings: fixed (west) and expansion (east) under each truss
  const bearings: SceneNode[] = [];
  for (const [bx, kind] of [[X0, "fixed"], [X0 + SPAN, "expansion"]] as const) {
    for (const by of [-TY, TY]) {
      const tag = `${kind === "fixed" ? "W" : "E"}${by > 0 ? "N" : "S"}`;
      bearings.push(part("box", `Masonry plate ${tag}`, { width: 10, depth: 10, height: 0.6 }, { pos: [bx, by, 33.4] }));
      bearings.push(kind === "fixed"
        ? part("box", `Elastomeric pad ${tag}`, { width: 7, depth: 8, height: 1.6 }, { pos: [bx, by, 34], edge: { type: "fillet", size: 0.4, which: "vertical" } })
        : part("cylinder", `Pot bearing ${tag}`, { diameter: 8, height: 1.6 }, { pos: [bx, by, 34], edge: { type: "chamfer", size: 0.3, which: "top" } }));
      bearings.push(part("box", `Sole plate ${tag}`, { width: 9, depth: 9, height: 0.5 }, { pos: [bx, by, 35.6] }));
    }
  }
  const bearingGroup = group("Bearings", bearings, { color: "#8f959c", material: "steel" });

  const abutment = (x: number, side: 1 | -1, n: string) => {
    const back = x + side * 7;
    return group(`Abutment (${n})`, [
      part("box", "Footing", { width: 30, depth: 110, height: 6 }, { pos: [x + side * 4, 0, 0], edge: { type: "chamfer", size: 0.6, which: "top" } }),
      part("box", "Stem", { width: 12, depth: 100, height: 27.4 }, { pos: [x + side * 2, 0, 6] }),
      part("box", "Pedestal S", { width: 12, depth: 12, height: 1 }, { pos: [x, -TY, 32.4] }),
      part("box", "Pedestal N", { width: 12, depth: 12, height: 1 }, { pos: [x, TY, 32.4] }),
      part("box", "Backwall", { width: 3, depth: 100, height: deckZ + 2.2 - 33.4 }, { pos: [back + side * 1.5, 0, 33.4] }),
      part("box", "Wingwall S", { width: 40, depth: 3, height: 22 }, { pos: [back + side * 20, -48.5, deckZ + 2.2 - 22], rot: [0, 0, side * -12] }),
      part("box", "Wingwall N", { width: 40, depth: 3, height: 22 }, { pos: [back + side * 20, 48.5, deckZ + 2.2 - 22], rot: [0, 0, side * 12] }),
      part("box", "Approach slab", { width: 40, depth: 90, height: 2.2 }, { pos: [back + side * 23, 0, deckZ] }),
    ], { color: "#b3b2ab", material: "cast" });
  };

  return {
    version: 1,
    name: "Truss bridge (1:100)",
    nodes: [
      trussBridge(-TY, "Truss (south)"),
      trussBridge(TY, "Truss (north)"),
      group("Floor system", [...floorBeams, ...stringers], { color: "#3e6b8a", material: "gloss" }),
      deck,
      surfacing,
      markings,
      bracingGroup,
      bearingGroup,
      abutment(X0, -1, "west"),
      abutment(X0 + SPAN, 1, "east"),
    ],
  };
}

// ---------------------------------------------------------------- Weld-neck flange

function flange(): Doc {
  const bolts = Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4 + Math.PI / 8;
    const x = Math.round(90 * Math.cos(a) * 1000) / 1000, y = Math.round(90 * Math.sin(a) * 1000) / 1000;
    return [
      hole("cylinder", `Bolt hole ${i + 1}`, { diameter: 18, height: 30 }, { pos: [x, y, 40] }),
      hole("cylinder", `Spot face ${i + 1}`, { diameter: 32, height: 5 }, { pos: [x, y, 42] }),
    ];
  }).flat();
  const serrations = [52, 58, 64, 70].map((r, i) => hole("torus", `Gasket groove ${i + 1}`, { diameter: 2 * r + 1.6, thickness: 1.6 }, { pos: [0, 0, 67 - 0.8] }));
  return {
    version: 1,
    name: "Weld-neck flange",
    nodes: [
      group("Flange DN100", [
        part("cone", "Hub", { bottom: 118, top: 150, height: 45 }, { edge: { type: "chamfer", size: 3, which: "bottom" } }),
        part("cylinder", "Flange disc", { diameter: 220, height: 20 }, { pos: [0, 0, 45], edge: { type: "chamfer", size: 1.5, which: "all" } }),
        part("cylinder", "Raised face", { diameter: 158, height: 2 }, { pos: [0, 0, 65] }),
        hole("cylinder", "Bore", { diameter: 102, height: 80 }, { pos: [0, 0, -5] }),
        hole("cone", "Weld bevel", { bottom: 112, top: 102, height: 6 }, { pos: [0, 0, -0.01] }),
        ...bolts,
        ...serrations,
      ], { color: "#9aa0a8", material: "steel" }),
    ],
  };
}

// ---------------------------------------------------------------- Curved shapes: lofts

type Axis = "x" | "y" | "z";
/** A loft section described in world terms: `at` along the axis, centre (u, v) and half-sizes (w along u, h along v). */
interface Sec { at: number; u: number; v: number; w: number; h: number; n?: number; nb?: number; top?: number; bottom?: number; camber?: number; rot?: number }

// For each axis: local X / Y / Z directions (right-handed) and how world (u, v) map to the section's (cx, cy).
const AXES: Record<Axis, { lx: P3; ly: P3; lz: P3; flipU: boolean }> = {
  x: { lx: [0, 1, 0], ly: [0, 0, 1], lz: [1, 0, 0], flipU: false },  // u = world Y, v = world Z
  y: { lx: [-1, 0, 0], ly: [0, 0, 1], lz: [0, 1, 0], flipU: true },  // u = world X, v = world Z
  z: { lx: [1, 0, 0], ly: [0, 1, 0], lz: [0, 0, 1], flipU: false },  // u = world X, v = world Y
};

/** A smooth loft along a world axis through shaped sections (listed in increasing `at`). */
function lf(axis: Axis, name: string, secs: Sec[], o: { startTip?: number; endTip?: number; hole?: boolean } = {}): SceneNode {
  const a = AXES[axis];
  const at0 = secs[0].at;
  const origin: P3 = [a.lz[0] * at0, a.lz[1] * at0, a.lz[2] * at0];
  return makeNode("loft", {
    name,
    hole: !!o.hole,
    position: [rd(origin[0]), rd(origin[1]), rd(origin[2])],
    rotation: eulerFromAxes(a.lx, a.ly, a.lz),
    params: { startTip: o.startTip ?? 0, endTip: o.endTip ?? 0 },
    sections: secs.map((q) => ({
      z: rd(q.at - at0), cx: rd(a.flipU ? -q.u : q.u), cy: rd(q.v), rx: q.w, ry: q.h,
      ...(q.n ? { n: q.n } : {}), ...(q.nb ? { nb: q.nb } : {}), ...(q.top ? { top: q.top } : {}), ...(q.bottom ? { bottom: q.bottom } : {}),
      ...(q.camber ? { camber: q.camber } : {}), ...(q.rot ? { rot: a.flipU ? -q.rot : q.rot } : {}),
    })),
  });
}

/** A round tube swept along a smooth curve through world points (handrails, roll hoops, the F1 halo). */
function pipe(name: string, pts: P3[], d: number): SceneNode {
  return { ...part("pipe", name, { diameter: d }), path: pts.map((p) => [rd(p[0]), rd(p[1]), rd(p[2])] as P3) };
}

/** A round bar between two points (rigging, suspension arms, stanchions). */
function rod(name: string, a: P3, b: P3, d: number): SceneNode {
  return sweep(name, [{ t: "circle", c: [0, 0], r: d / 2 }], a, b, [0, 0, 1]);
}

/** A flat plate whose outline is given in the XZ plane (x, z), thickness t across Y, centred on y. */
function plateXZ(name: string, outline: Pt2[], y: number, t: number): SceneNode {
  const pts = outline.map(([x, z]) => [x, -z] as Pt2); // sweep() maps local Y to world −Z across Y
  return sweep(name, pts.map((p, i) => ({ t: "line" as const, a: p, b: pts[(i + 1) % pts.length] })), [0, y - t / 2, 0], [0, y + t / 2, 0], [1, 0, 0]);
}

const YACHT_KEEL_BOTTOM = 3.0795; // lowest point of the keel bulb in the 1:40 model units (measured)

/**
 * Scale a whole design by k (sizes, positions, sketches, loft sections, pipe paths, edge sizes), then move it
 * up by dz (before scaling) so its lowest point rests on the ground. Ratios (sides, squareness, tapers) and
 * rotations are unchanged.
 */
function scaleDoc(doc: Doc, k: number, dz = 0): Doc {
  const NOT_LENGTH = new Set(["sides", "assembly"]);
  const walk = (n: SceneNode, top: boolean) => {
    n.position = [n.position[0] * k, n.position[1] * k, (n.position[2] + (top ? dz : 0)) * k].map((v) => rd(v)) as Vec3;
    for (const key of Object.keys(n.params)) if (!NOT_LENGTH.has(key)) n.params[key] = rd(n.params[key] * k);
    if (n.edge) n.edge = { ...n.edge, size: rd(n.edge.size * k) };
    n.points = n.points?.map((p) => [rd(p[0] * k), rd(p[1] * k)] as Pt2);
    n.sketch = n.sketch?.map((e) => e.t === "circle" ? { ...e, c: [rd(e.c[0] * k), rd(e.c[1] * k)] as Pt2, r: rd(e.r * k) }
      : e.t === "arc" ? { ...e, a: [rd(e.a[0] * k), rd(e.a[1] * k)] as Pt2, b: [rd(e.b[0] * k), rd(e.b[1] * k)] as Pt2, m: [rd(e.m[0] * k), rd(e.m[1] * k)] as Pt2 }
      : { ...e, a: [rd(e.a[0] * k), rd(e.a[1] * k)] as Pt2, b: [rd(e.b[0] * k), rd(e.b[1] * k)] as Pt2 });
    n.sections = n.sections?.map((q) => ({ ...q, z: rd(q.z * k), cx: rd(q.cx * k), cy: rd(q.cy * k), rx: rd(q.rx * k), ry: rd(q.ry * k), ...(q.camber ? { camber: rd(q.camber * k) } : {}) }));
    n.path = n.path?.map((p) => p.map((v) => rd(v * k)) as Vec3);
    n.children?.forEach((c) => walk(c, false));
  };
  doc.nodes.forEach((n) => walk(n, true));
  return doc;
}

// ---------------------------------------------------------------- Sailing yacht (1:40 model of a 12 m cruiser)

function yacht(): Doc {
  const DECK = 60, WL = 47;
  // Modelled in 1:40 units, then scaled to full size (see scaleDoc). Hull sections of a 12 m cruiser: flat, wide run aft, deepest amidships, fine V entry at the bow.
  const hullSt: Sec[] = [
    { at: 0, u: 0, v: DECK, w: 36, h: 11, n: 3, nb: 3, bottom: 0.85 },
    { at: 30, u: 0, v: DECK, w: 44, h: 17, n: 3, nb: 2.6, bottom: 0.75 },
    { at: 80, u: 0, v: DECK, w: 48.5, h: 22, n: 3, nb: 2.4, bottom: 0.62 },
    { at: 140, u: 0, v: DECK, w: 47, h: 23, n: 3, nb: 2.2, bottom: 0.5 },
    { at: 200, u: 0, v: DECK, w: 40, h: 21, n: 2.8, nb: 2, bottom: 0.4 },
    { at: 250, u: 0, v: DECK, w: 27, h: 17, n: 2.5, nb: 2, bottom: 0.32 },
    { at: 285, u: 0, v: DECK, w: 12, h: 12, n: 2.2, nb: 2, bottom: 0.3 },
  ];

  // Paint layers are the hull grown slightly; they also stand a hair proud of the transom, so they wrap it like
  // real paint instead of sharing the transom face (coplanar faces flicker on screen).
  const grow = (d: number): Sec[] => hullSt.map((q) => ({ ...q, at: q.at === 0 ? -d * 1.5 : q.at, w: q.w + d, h: q.h + d }));
  const sheer = -1.2; // deck rises 1.2° towards the bow
  const above = (name: string, dz: number) => hole("box", name, { width: 420, depth: 200, height: 200 }, { pos: [150, 0, DECK + dz], rot: [0, sheer, 0] });
  const flatAbove = (name: string, z: number) => hole("box", name, { width: 420, depth: 200, height: 200 }, { pos: [150, 0, z] });
  const flatBelow = (name: string, z: number) => hole("box", name, { width: 420, depth: 200, height: 200 }, { pos: [150, 0, z - 200] });
  const SOLE = DECK - 10; // cockpit floor, above the waterline stripe
  const cockpit = (name: string) => hole("box", name, { width: 64, depth: 44, height: 30 }, { pos: [62, 0, SOLE], edge: { type: "fillet", size: 7, which: "vertical" } });

  // Deck planking seams
  // Teak planks about 60 mm wide with 6 mm caulked seams (full size), cut 0.6 deep into the deck
  const seams = Array.from({ length: 47 }, (_, i) => hole("box", `Seam ${i + 1}`, { width: 330, depth: 0.15, height: 3 }, { pos: [150, -34.5 + i * 1.5, 0.6] }));

  // Stanchions and lifelines along both sides
  const edgeAt = (x: number) => { // half-beam at deck level, from the hull stations
    for (let k = 0; k < hullSt.length - 1; k++) if (x <= hullSt[k + 1].at) { const a = hullSt[k], b = hullSt[k + 1]; const t = (x - a.at) / (b.at - a.at); return a.w + (b.w - a.w) * t; }
    return 10;
  };
  const deckZ = (x: number) => DECK + (x - 150) * Math.tan((-sheer * Math.PI) / 180);
  /** Deck outline: the hull's half-beam at deck level, smoothly sampled, mirrored port/starboard. */
  const deckOutline = (): SketchEntity[] => {
    const xs = Array.from({ length: 40 }, (_, i) => (i / 39) * 300);
    const half = (x: number) => (x <= 285 ? edgeAt(x) - 0.4 : Math.max(0.6, 12 * (1 - (x - 285) / 18)));
    const pts: Pt2[] = [...xs.map((x) => [rd(x), rd(half(x))] as Pt2), ...xs.slice().reverse().map((x) => [rd(x), rd(-half(x))] as Pt2)];
    return pts.map((p, i) => ({ t: "line" as const, a: p, b: pts[(i + 1) % pts.length] }));
  };
  const posts = [20, 70, 120, 170, 220, 255];
  const rails: SceneNode[] = [];
  for (const side of [1, -1]) {
    const pts = posts.map((x) => [x, side * (edgeAt(x) - 2.5), deckZ(x)] as P3);
    pts.forEach((p, i) => rails.push(rod(`Stanchion ${side > 0 ? "P" : "S"}${i + 1}`, p, [p[0], p[1], p[2] + 18], 0.9)));
    for (const hgt of [9, 18]) for (let i = 0; i < pts.length - 1; i++) rails.push(rod(`Lifeline ${side > 0 ? "P" : "S"} ${hgt} ${i + 1}`, [pts[i][0], pts[i][1], pts[i][2] + hgt], [pts[i + 1][0], pts[i + 1][1], pts[i + 1][2] + hgt], 0.45));
  }
  // Bow pulpit and stern pushpit
  const bz = deckZ(280);
  rails.push(rod("Pulpit P", [262, 12, bz], [276, 8, bz + 18], 1), rod("Pulpit S", [262, -12, bz], [276, -8, bz + 18], 1), rod("Pulpit top", [276, 8, bz + 18], [276, -8, bz + 18], 1),
    rod("Pulpit bow leg", [290, 0, bz + 1], [276, 0, bz + 18], 1), // rails start exactly on the last stanchion tops (the deck is lower there than at the pulpit)
    rod("Pulpit rail P", [255, edgeAt(255) - 2.5, deckZ(255) + 18], [276, 8, bz + 18], 0.8), rod("Pulpit rail S", [255, -edgeAt(255) + 2.5, deckZ(255) + 18], [276, -8, bz + 18], 0.8));
  const sz = deckZ(4);
  rails.push(rod("Pushpit P", [4, 30, sz], [6, 28, sz + 18], 1), rod("Pushpit S", [4, -30, sz], [6, -28, sz + 18], 1), rod("Pushpit top", [6, 28, sz + 18], [6, -28, sz + 18], 1),
    rod("Pushpit rail P", [6, 28, sz + 18], [20, edgeAt(20) - 2.5, deckZ(20) + 18], 0.8), rod("Pushpit rail S", [6, -28, sz + 18], [20, -edgeAt(20) + 2.5, deckZ(20) + 18], 0.8));

  const mastX = 180, mastTop = 452;
  const WHEEL_Z = DECK + 8; // wheel centre, ~0.9 m above the cockpit floor
  const chain = (side: number): P3 => [mastX - 2, side * (edgeAt(mastX) - 3), deckZ(mastX)];
  const spreader1: [P3, P3] = [[mastX, 26, 210], [mastX, -26, 210]], spreader2: [P3, P3] = [[mastX, 17, 330], [mastX, -17, 330]];

  // Sails: cambered, twisted sections up the mast
  const mainSt: Sec[] = Array.from({ length: 5 }, (_, i) => {
    const t = i / 4, z = DECK + 33 + t * (mastTop - 12 - DECK - 33);
    const chord = 128 * (1 - t) ** 0.8 + 10;
    return { at: rd(z), u: rd(mastX - 4 - chord / 2), v: 0, w: rd(chord / 2), h: 0.45, camber: rd(chord * 0.075), rot: rd(-t * 9) };
  });
  const tack: P3 = [292, 0, deckZ(292) + 3], head: P3 = [mastX + 2, 0, 400];
  const jibSt: Sec[] = Array.from({ length: 5 }, (_, i) => {
    const t = i / 4, z = tack[2] + 4 + t * (head[2] - tack[2] - 12);
    const luffX = tack[0] + (head[0] - tack[0]) * ((z - tack[2]) / (head[2] - tack[2]));
    const chord = 120 * (1 - t) ** 0.95 + 6;
    return { at: rd(z), u: rd(luffX - 2 - chord / 2), v: 0, w: rd(chord / 2), h: 0.4, camber: rd(-chord * 0.08), rot: rd(t * 10) };
  });

  const windows: SceneNode[] = [];
  const windowHoles: SceneNode[] = [];
  for (const side of [1, -1]) for (const [k, x] of [120, 142, 164].entries()) {
    windowHoles.push(hole("slot", `Window hole ${side > 0 ? "P" : "S"}${k + 1}`, { length: 16, width: 5, height: 20 }, { pos: [x, 0, DECK + 10], rot: [side * 90, 0, 0] }));
    windows.push(part("slot", `Window ${side > 0 ? "P" : "S"}${k + 1}`, { length: 16, width: 5, height: 2 }, { pos: [x, side * 27.2, DECK + 10], rot: [side * 90, 0, 0] }));
  }
  const winch = (name: string, x: number, y: number, z: number): SceneNode[] => [
    part("cylinder", `${name} drum`, { diameter: 6.5, height: 4 }, { pos: [x, y, z], edge: { type: "chamfer", size: 0.4, which: "top" } }),
    part("cone", `${name} top`, { bottom: 5.5, top: 3.4, height: 2.5 }, { pos: [x, y, z + 4] }),
  ];

  return {
    version: 1,
    name: "Sailing yacht (12 m)",
    nodes: [
      group("Hull topsides", [lf("x", "Hull shell", hullSt, { endTip: 18 }), above("Sheer line", 0), cockpit("Cockpit well")], { color: "#17304f", material: "gloss" }),
      group("Boot stripe", [lf("x", "Stripe band", grow(0.12), { endTip: 18 }), flatAbove("Top of stripe", WL + 2.2), flatBelow("Bottom of stripe", WL)], { color: "#f3f1ea", material: "gloss" }),
      group("Antifouling", [lf("x", "Bottom paint", grow(0.18), { endTip: 18 }), flatAbove("Waterline", WL - 0.35)], { color: "#6b1d1d", material: "pla" }),
      // A flat planked deck traced from the hull's deck line, tilted to follow the sheer.
      group("Teak deck", [part("profile", "Deck planks", { height: 1.2 }, { sketchEntities: deckOutline() } as any), hole("box", "Cockpit opening", { width: 64, depth: 44, height: 10 }, { pos: [62, 0, -5], edge: { type: "fillet", size: 7, which: "vertical" } }), ...seams],
        { color: "#b08257", material: "teak", pos: [0, 0, deckZ(0)], rot: [0, sheer, 0] }),
      group("Coachroof", [
        lf("x", "Cabin", [
          { at: 104, u: 0, v: DECK + 6, w: 25, h: 10, n: 4, top: 0.82 }, { at: 122, u: 0, v: DECK + 6, w: 29, h: 11, n: 4, top: 0.82 },
          { at: 168, u: 0, v: DECK + 6, w: 27, h: 11, n: 4, top: 0.82 }, { at: 186, u: 0, v: DECK + 5, w: 18, h: 9, n: 3.5, top: 0.84 },
        ]),
        ...windowHoles,
        hole("box", "Companionway", { width: 16, depth: 18, height: 20 }, { pos: [106, 0, DECK + 4] }),
      ], { color: "#f2f0ea", material: "gloss" }),
      group("Windows", windows, { color: "#27313c", material: "resin" }),
      group("Hatch & handrails", [
        part("box", "Fore hatch", { width: 20, depth: 20, height: 2.5 }, { pos: [150, 0, DECK + 16.5], edge: { type: "fillet", size: 2, which: "vertical" } }),
        rod("Handrail P", [120, 18, DECK + 18.5], [170, 18, DECK + 18.5], 1.4), rod("Handrail S", [120, -18, DECK + 18.5], [170, -18, DECK + 18.5], 1.4),
        ...[125, 145, 165].flatMap((x) => [rod(`Rail post P ${x}`, [x, 18, DECK + 16], [x, 18, DECK + 18.5], 1.4), rod(`Rail post S ${x}`, [x, -18, DECK + 16], [x, -18, DECK + 18.5], 1.4)]),
        part("box", "Cockpit grating", { width: 56, depth: 36, height: 1.2 }, { pos: [62, 0, SOLE] }),
        part("box", "Washboards", { width: 1.6, depth: 14, height: 11 }, { pos: [113.4, 0, DECK + 3] }),
      ], { color: "#b8863f", material: "pine" }),
      group("Deck hardware", [
        // Helm: pedestal with compass binnacle, 1.1 m wheel (28 mm) on the aft side, six spokes to a hub
        part("cylinder", "Helm pedestal", { diameter: 3.4, height: 20 }, { pos: [45, 0, SOLE + 1] }),
        part("cylinder", "Binnacle", { diameter: 5.4, height: 2.2 }, { pos: [45, 0, SOLE + 21], edge: { type: "fillet", size: 0.6, which: "top" } }),
        part("cylinder", "Wheel shaft", { diameter: 1.6, height: 4.5 }, { pos: [45, 0, WHEEL_Z], rot: [0, -90, 0] }),
        part("cylinder", "Wheel hub", { diameter: 3.4, height: 2.2 }, { pos: [41.6, 0, WHEEL_Z], rot: [0, -90, 0], edge: { type: "fillet", size: 0.5, which: "all" } }),
        ...[0, 60, 120, 180, 240, 300].map((a, i) => {
          const c = Math.cos((a * Math.PI) / 180), sn = Math.sin((a * Math.PI) / 180);
          return rod(`Wheel spoke ${i + 1}`, [40.5, c * 1.4, WHEEL_Z + sn * 1.4], [40.5, c * 13.2, WHEEL_Z + sn * 13.2], 0.8);
        }),
        ...winch("Primary winch P", 78, 29, deckZ(78)), ...winch("Primary winch S", 78, -29, deckZ(78)),
        ...winch("Halyard winch P", 100, 14, DECK + 13), ...winch("Halyard winch S", 100, -14, DECK + 13),
        part("box", "Bow roller", { width: 12, depth: 4, height: 3 }, { pos: [296, 0, deckZ(296) - 1] }),
        ...rails,
      ], { color: "#c3c8cf", material: "brushed" }),
      group("Wheel rim", [part("torus", "Leather-wrapped rim", { diameter: 28, thickness: 1.5 }, { pos: [40.5, 0, WHEEL_Z], rot: [0, 90, 0] })], { color: "#3b2a1e", material: "rubber" }),
      group("Compass", [part("sphere", "Compass dome", { diameter: 4.2 }, { pos: [45, 0, SOLE + 21.6] })], { color: "#1f2830", material: "resin" }),
      group("Sliding hatch", [part("box", "Hatch", { width: 22, depth: 16, height: 1.4 }, { pos: [112, 0, DECK + 15.6], edge: { type: "fillet", size: 1, which: "vertical" } })], { color: "#2a333d", material: "resin" }),
      group("Keel & rudder", [
        lf("z", "Keel fin", [
          { at: 12, u: 146, v: 0, w: 19, h: 2.6 }, { at: 30, u: 150, v: 0, w: 21, h: 3.2 }, { at: 44, u: 154, v: 0, w: 24, h: 3.8 },
        ]),
        lf("x", "Keel bulb", [
          { at: 124, u: 0, v: 11, w: 4, h: 4 }, { at: 140, u: 0, v: 11, w: 8.5, h: 7.5 }, { at: 165, u: 0, v: 11.5, w: 8, h: 7 }, { at: 180, u: 0, v: 12, w: 5, h: 4.5 },
        ], { startTip: 10, endTip: 18 }),
        lf("z", "Rudder", [
          { at: 20, u: 24, v: 0, w: 8, h: 1.2 }, { at: 36, u: 26, v: 0, w: 10, h: 1.7 }, { at: 52, u: 27, v: 0, w: 11, h: 2 },
        ]),
      ], { color: "#2a2c30", material: "gloss" }),
      group("Spars", [
        lf("z", "Mast", [
          { at: DECK - 2, u: mastX, v: 0, w: 4.4, h: 2.9 }, { at: 330, u: mastX, v: 0, w: 4.1, h: 2.7 }, { at: mastTop, u: mastX - 0.5, v: 0, w: 2.6, h: 1.8 },
        ]),
        lf("x", "Boom", [
          { at: 44, u: 0, v: DECK + 32, w: 1.8, h: 2.8 }, { at: mastX - 4, u: 0, v: DECK + 32, w: 2, h: 3.3 },
        ]),
        rod("Vang", [150, 0, DECK + 30], [mastX - 3, 0, DECK + 8], 1.2),
        lf("y", "Lower spreaders", [{ at: -27, u: mastX, v: 210, w: 2, h: 0.6 }, { at: 27, u: mastX, v: 210, w: 2, h: 0.6 }]),
        lf("y", "Upper spreaders", [{ at: -18, u: mastX, v: 330, w: 1.6, h: 0.5 }, { at: 18, u: mastX, v: 330, w: 1.6, h: 0.5 }]),
      ], { color: "#b8bdc5", material: "brushed" }),
      group("Standing rigging", [
        rod("Forestay", [293, 0, deckZ(293) + 1], [mastX + 2, 0, 404], 0.7),
        rod("Backstay", [3, 0, deckZ(3) + 1], [mastX - 2, 0, mastTop], 0.7),
        ...[1, -1].flatMap((sd) => [
          rod(`Cap shroud ${sd > 0 ? "P" : "S"} lower`, chain(sd), sd > 0 ? spreader1[0] : spreader1[1], 0.6),
          rod(`Cap shroud ${sd > 0 ? "P" : "S"} mid`, sd > 0 ? spreader1[0] : spreader1[1], sd > 0 ? spreader2[0] : spreader2[1], 0.6),
          rod(`Cap shroud ${sd > 0 ? "P" : "S"} upper`, sd > 0 ? spreader2[0] : spreader2[1], [mastX, 0, mastTop - 6], 0.6),
          rod(`Lower shroud ${sd > 0 ? "P" : "S"}`, [mastX - 12, sd * (edgeAt(mastX - 12) - 3), deckZ(mastX - 12)], [mastX, sd * 2.5, 206], 0.6),
        ]),
      ], { color: "#d7dbe0", material: "steel" }),
      group("Sails", [lf("z", "Mainsail", mainSt), lf("z", "Genoa", jibSt)], { color: "#efebe0", material: "pla" }),
    ],
  };
}

// ---------------------------------------------------------------- Formula 1 car (1:18, 2022+ regulations)
//
// Proportions from the 2022+ technical regulations at 1:18: wheelbase 3.6 m (200 mm), overall width 2.0 m,
// max height 0.95 m, 18" wheels with 720 mm tyres (40 mm), 305/405 mm front/rear tyre widths.
// Rear axle at x = 0, front axle at x = 200, ground at z = 0.

/** A faired bar (flat aerofoil section) between two points, like modern F1 wishbones. */
function blade(name: string, a: P3, b: P3, chord: number, thick: number): SceneNode {
  const pts: Pt2[] = Array.from({ length: 16 }, (_, i) => {
    const t = (i / 16) * Math.PI * 2;
    return [rd((thick / 2) * Math.cos(t)), rd((chord / 2) * Math.sin(t))] as Pt2;
  });
  return sweep(name, pts.map((p, i) => ({ t: "line" as const, a: p, b: pts[(i + 1) % pts.length] })), a, b, [0, 0, 1]);
}

function f1(): Doc {
  const FA = 200, RA = 0;
  const wheel = (name: string, x: number, y: number, w: number) => {
    const d = 40, side = y > 0 ? 1 : -1, outer = y + side * w / 2;
    return {
      tyre: part("cylinder", `${name} tyre`, { diameter: d, height: w }, { pos: [x, outer, d / 2], rot: [side * 90, 0, 0], edge: { type: "fillet", size: w * 0.2, which: "all" } }),
      band: part("torus", `${name} compound band`, { diameter: 33, thickness: 0.8 }, { pos: [x, outer + side * 0.5, d / 2], rot: [side * 90, 0, 0] }), // 0.3 mm into the sidewall, 0.5 proud
      cover: [
        part("cylinder", `${name} wheel cover`, { diameter: 25.4, height: 1 }, { pos: [x, outer + side * 0.2, d / 2], rot: [side * 90, 0, 0], edge: { type: "chamfer", size: 0.3, which: "bottom" } }),
        part("cylinder", `${name} wheel nut`, { diameter: 4, height: 2 }, { pos: [x, outer + side * 2.2, d / 2], rot: [side * 90, 0, 0], edge: { type: "chamfer", size: 0.5, which: "bottom" } }),
      ],
    };
  };
  const wheels = [wheel("Front left", FA, 47, 17), wheel("Front right", FA, -47, 17), wheel("Rear left", RA, 44.2, 22.5), wheel("Rear right", RA, -44.2, 22.5)];

  // Body cross-sections that the suspension bolts to: the chassis/nose at the front, the gearbox casing at the rear.
  type BodySec = { at: number; v: number; w: number; h: number };
  const CHASSIS: BodySec[] = [{ at: 150, v: 22.5, w: 13.5, h: 13 }, { at: 184, v: 21.5, w: 10.5, h: 10 }, { at: 205, v: 17.5, w: 8, h: 7.5 }, { at: 226, v: 12.5, w: 6, h: 5 }];
  const GEARBOX: BodySec[] = [{ at: -16, v: 15.5, w: 6, h: 6.5 }, { at: 24, v: 17, w: 9, h: 8 }];
  const bodyAt = (secs: BodySec[], x: number): BodySec => {
    let k = 0;
    while (k < secs.length - 2 && x > secs[k + 1].at) k++;
    const a = secs[k], b = secs[k + 1], t = Math.min(1, Math.max(0, (x - a.at) / (b.at - a.at)));
    return { at: x, v: a.v + (b.v - a.v) * t, w: a.w + (b.w - a.w) * t, h: a.h + (b.h - a.h) * t };
  };
  /** A pickup point inside the body (so the arm is attached): 70% of the half-width out, `zf` of the half-height up. */
  const pickup = (secs: BodySec[], x: number, side: number, zf: number, yf = 0.7): P3 => {
    const b = bodyAt(secs, x);
    return [x, rd(side * yf * b.w), rd(b.v + zf * b.h)];
  };

  // Aero-faired suspension (flat blades), push-rod front and pull-rod rear. Outer ends sit inside the wheel;
  // inner ends are computed inside the chassis or gearbox so every arm is actually attached.
  const susp: SceneNode[] = [];
  for (const s of [1, -1]) {
    const L = s > 0 ? "L" : "R";
    susp.push(
      blade(`Front upper wishbone front ${L}`, pickup(CHASSIS, FA + 12, s, 0.45), [FA, s * 39, 26], 2.4, 0.7),
      blade(`Front upper wishbone rear ${L}`, pickup(CHASSIS, FA - 16, s, 0.45), [FA, s * 39, 26], 2.4, 0.7),
      blade(`Front lower wishbone front ${L}`, pickup(CHASSIS, FA + 14, s, -0.45), [FA, s * 39, 12], 2.6, 0.7),
      blade(`Front lower wishbone rear ${L}`, pickup(CHASSIS, FA - 20, s, -0.45), [FA, s * 39, 12], 2.6, 0.7),
      blade(`Front push-rod ${L}`, [FA, s * 38, 12.5], pickup(CHASSIS, FA - 8, s, 0.5), 1.8, 0.8),
      blade(`Front track rod ${L}`, pickup(CHASSIS, FA + 4, s, 0.1), [FA + 4, s * 39, 19], 1.6, 0.6),
      blade(`Rear upper wishbone front ${L}`, pickup(GEARBOX, RA + 14, s, 0.6, 0.8), [RA, s * 34, 29], 2.4, 0.7),
      blade(`Rear upper wishbone rear ${L}`, pickup(GEARBOX, RA - 10, s, 0.6, 0.8), [RA, s * 34, 29], 2.4, 0.7),
      blade(`Rear lower wishbone front ${L}`, pickup(GEARBOX, RA + 18, s, -0.55, 0.8), [RA, s * 34, 11], 2.6, 0.7),
      blade(`Rear lower wishbone rear ${L}`, pickup(GEARBOX, RA - 12, s, -0.55, 0.8), [RA, s * 34, 11], 2.6, 0.7),
      blade(`Rear pull-rod ${L}`, [RA, s * 34, 28.6], pickup(GEARBOX, RA + 8, s, -0.45, 0.8), 1.8, 0.8),
    );
  }

  // Front wing: full-width elements that climb steeply towards the endplates
  const fwEl = (name: string, x: number, chord: number, t: number, zIn: number, zOut: number, rot: number): SceneNode =>
    lf("y", name, [-52.9, -44, -30, -12, 0, 12, 30, 44, 52.9].map((y) => { // endplates' inner faces are at ±52.6
      const k = Math.min(1, Math.max(0, (Math.abs(y) - 12) / 40.5));
      return { at: y, u: x - (k * chord) * 0.25, v: rd(zIn + (zOut - zIn) * k ** 1.8), w: rd((chord / 2) * (1 - 0.2 * k)), h: t, camber: rd(chord * 0.045), rot: rd(rot - k * 8) };
    }));

  // Rear wing: spoon mainplane and DRS flap, 1.05 m span
  const rwEl = (name: string, x: number, chord: number, t: number, zMid: number, zTip: number, rot: number, span = 29.4): SceneNode => // endplate inner faces ±29.1
    lf("y", name, [-span, -span * 0.75, 0, span * 0.75, span].map((y) => {
      const k = Math.abs(y) / span;
      return { at: y, u: x, v: rd(zMid + (zTip - zMid) * k ** 2), w: chord / 2, h: t, camber: rd(chord * 0.06), rot };
    }));

  const floorOutline: Pt2[] = [
    [168, 12], [160, 22], [146, 33], [128, 40], [100, 42], [60, 41], [34, 36], [22, 31.5], [-4, 30], [-12, 29],
    [-12, -29], [-4, -30], [22, -31.5], [34, -36], [60, -41], [100, -42], [128, -40], [146, -33], [160, -22], [168, -12],
  ];
  const floor: SketchEntity[] = floorOutline.map((p, i) => ({ t: "line", a: p, b: floorOutline[(i + 1) % floorOutline.length] }));

  // Halo, traced from photos of real cars: from above it's a long teardrop, widest at the rear mounts on the
  // chassis sides behind the cockpit, running forward past the driver's head and rising gently, then curving
  // smoothly down at the front into a single centre pillar that lands on the chassis ahead of the cockpit.
  // Built as one continuous swept tube (the hoop) with the pillar branching down from its front.
  const TUBE = 3.1;
  const loopPt = (t: number, s: number): P3 => {
    const x = 81 + 51 * t;
    const y = s * 17.2 * Math.pow(Math.max(0, 1 - Math.pow(t, 2.6)), 0.5);
    const z = 41.2 + 6.3 * Math.pow(t, 0.75);
    return [rd(x), rd(y), rd(z)];
  };
  const ts = [0, 0.25, 0.5, 0.7, 0.85, 0.95];
  const hoop: P3[] = [[79, 16.4, 36.2], ...ts.map((t) => loopPt(t, 1)), [133, 0, 47.6], ...ts.slice().reverse().map((t) => loopPt(t, -1)), [79, -16.4, 36.2]];
  const halo: SceneNode[] = [
    group("Halo tube", [
      pipe("Hoop", hoop, TUBE),
      pipe("Centre pillar", [[131, 0, 47.6], [136, 0, 46.3], [139.3, 0, 42.5], [141.2, 0, 37], [142, 0, 33]], TUBE),
    ]),
    // Faired mounting pods where the rear legs meet the chassis
    ...[1, -1].map((s) => lf("x", `Rear mount ${s > 0 ? "L" : "R"}`, [
      { at: 72, u: s * 16.2, v: 35.6, w: 1.6, h: 1.4 },
      { at: 80, u: s * 16.4, v: 36.4, w: 2.4, h: 2.2 },
      { at: 85, u: s * 16.6, v: 36.2, w: 1.8, h: 1.6 },
    ], { startTip: 2, endTip: 2 })),
    blade("Pillar foot", [139.5, 0, 35.2], [145, 0, 33.2], 4.2, 2.2),
  ];


  return {
    version: 1,
    name: "Formula 1 car (1:18)",
    nodes: [
      group("Chassis & nose", [
        // Survival cell: narrow at the front bulkhead, widest at the cockpit, rounded-rectangle sections
        lf("x", "Survival cell", [
          { at: 58, u: 0, v: 22, w: 15, h: 14, n: 3.5, nb: 7, top: 0.7 },
          { at: 88, u: 0, v: 23, w: 18, h: 15, n: 3.5, nb: 7, top: 0.7 },
          { at: 120, u: 0, v: 23, w: 17, h: 15, n: 3.5, nb: 7, top: 0.72 },
          { at: 150, u: 0, v: 22.5, w: 13.5, h: 13, n: 3.2, nb: 6, top: 0.75 },
          { at: 184, u: 0, v: 21.5, w: 10.5, h: 10, n: 3, nb: 5, top: 0.8 },
        ]),
        lf("x", "Cockpit opening", [
          { at: 86, u: 0, v: 40, w: 12.5, h: 5, n: 3 }, { at: 106, u: 0, v: 40, w: 13.5, h: 5.2, n: 3 }, { at: 126, u: 0, v: 39.5, w: 9, h: 4.6, n: 2.4 },
        ], { hole: true }),
        // Long, low nose that runs down onto the front wing
        lf("x", "Nose", [
          { at: 182, u: 0, v: 21.5, w: 10.6, h: 10.1, n: 3, nb: 5, top: 0.8 },
          { at: 205, u: 0, v: 17.5, w: 8, h: 7.5, n: 3, nb: 4, top: 0.8 },
          { at: 226, u: 0, v: 12.5, w: 6, h: 5, n: 2.8, nb: 3.5, top: 0.85 },
          { at: 244, u: 0, v: 8.2, w: 4.6, h: 3.2, n: 2.6, nb: 3 },
        ], { endTip: 6 }),
      ], { color: "#d0102a", material: "gloss" }),
      group("Airbox & engine cover", [
        lf("x", "Engine cover", [
          { at: -16, u: 0, v: 18, w: 4, h: 4.5, n: 3 },
          { at: 8, u: 0, v: 20, w: 7, h: 7, n: 3, top: 0.75 },
          { at: 34, u: 0, v: 24, w: 10.5, h: 10, n: 3, top: 0.6 },
          { at: 60, u: 0, v: 31, w: 12.5, h: 14, n: 3.2, top: 0.45 },
          { at: 78, u: 0, v: 38.5, w: 10.5, h: 14.5, n: 3, top: 0.4 },
          { at: 90, u: 0, v: 36, w: 11, h: 11, n: 2.6, top: 0.55 },
        ], { startTip: 5 }),
        lf("x", "Airbox intake", [{ at: 80, u: 0, v: 47.2, w: 4.2, h: 3.6, n: 2.4, top: 0.55 }, { at: 94, u: 0, v: 47.2, w: 4.6, h: 3.9, n: 2.4, top: 0.55 }], { hole: true }),
        lf("x", "Shark fin", [{ at: 2, u: 0, v: 26, w: 0.4, h: 6 }, { at: 40, u: 0, v: 36, w: 0.45, h: 7 }, { at: 72, u: 0, v: 46, w: 0.45, h: 5 }]),
        plateXZ("Swan-neck pylon", [[-20, 18], [-8, 18], [-14, 44], [-20, 44]], 0, 1.4),
        lf("x", "Crash structure", [{ at: -30, u: 0, v: 18, w: 3.4, h: 3.2, n: 3 }, { at: -8, u: 0, v: 18, w: 4.2, h: 4, n: 3 }]),
      ], { color: "#d0102a", material: "gloss" }),
      ...[1, -1].map((s) => group(`Sidepod ${s > 0 ? "left" : "right"}`, [
        // Downwash sidepod: high letterbox inlet, steep top slope, deep undercut, coke-bottle narrowing
        lf("x", "Sidepod", [
          { at: 20, u: s * 14, v: 11, w: 5.5, h: 5, n: 3, nb: 8 },
          { at: 44, u: s * 20, v: 13.5, w: 11, h: 8, n: 3.4, nb: 8, top: 0.55 },
          { at: 70, u: s * 25, v: 18, w: 13.5, h: 11.5, n: 3.6, nb: 9, top: 0.6 },
          { at: 96, u: s * 27, v: 22, w: 12.5, h: 11, n: 4, nb: 9, top: 0.72 },
          { at: 116, u: s * 27, v: 24, w: 11, h: 8.5, n: 4.5, nb: 10, top: 0.85 },
        ]),
        lf("x", "Inlet", [{ at: 108, u: s * 27.5, v: 26.5, w: 9, h: 3.4, n: 5 }, { at: 124, u: s * 27.5, v: 26.5, w: 9.5, h: 3.8, n: 5 }], { hole: true }),
      ], { color: "#d0102a", material: "gloss" })),
      group("Halo", halo, { color: "#1e1f23", material: "carbon" }),
      group("Mirrors & camera", [
        ...[1, -1].flatMap((s) => [
          blade(`Mirror stalk ${s > 0 ? "L" : "R"}`, [118, s * 20, 34], [120, s * 29, 38], 2, 0.8),
          lf("x", `Mirror ${s > 0 ? "L" : "R"}`, [{ at: 117, u: s * 31, v: 38.5, w: 5.2, h: 2.2, n: 4 }, { at: 123, u: s * 31, v: 38.5, w: 5.2, h: 2.4, n: 4 }], { endTip: 1.8 }),
        ]),
        lf("x", "T-camera", [{ at: 70, u: 0, v: 53.5, w: 1.8, h: 1, n: 4 }, { at: 76, u: 0, v: 53.5, w: 1.8, h: 1, n: 4 }], { startTip: 1, endTip: 1 }),
      ], { color: "#1e1f23", material: "carbon" }),
      group("Front wing", [
        fwEl("Main plane", 246, 20, 0.8, 2.4, 7, -3),
        fwEl("Flap 1", 233, 10, 0.55, 4.6, 12.5, -10),
        fwEl("Flap 2", 226, 8.5, 0.45, 6.6, 16, -17),
        fwEl("Flap 3", 220, 7.5, 0.4, 8.4, 19, -24),
        plateXZ("Left endplate", [[258, 1], [214, 1], [212, 14], [222, 21], [246, 12], [258, 6]], 53, 0.8),
        plateXZ("Right endplate", [[258, 1], [214, 1], [212, 14], [222, 21], [246, 12], [258, 6]], -53, 0.8),
        plateXZ("Nose pillars", [[248, 1.9], [239.5, 1.9], [239.5, 7], [248, 7]], 0, 5),
      ], { color: "#1e1f23", material: "carbon" }),
      group("Rear wing", [
        rwEl("Main plane", -18, 22, 1.4, 44, 46.5, 9),
        rwEl("DRS flap", -30, 13, 0.9, 50.5, 52, 30),
        rwEl("Beam wing upper", -18, 10, 0.8, 24, 24.5, 10, 23),
        rwEl("Beam wing lower", -12, 8, 0.7, 20.5, 21, 5, 23),
        ...[1, -1].map((s) => plateXZ(`Endplate ${s > 0 ? "L" : "R"}`, [[-40, 29], [-6, 29], [-4, 42], [-8, 50], [-20, 55], [-38, 54]], s * 29.6, 1)),
      ], { color: "#1e1f23", material: "carbon" }),
      group("Floor & diffuser", [
        part("profile", "Floor", { height: 1.2 }, { pos: [0, 0, 2.4], sketchEntities: floor } as any),
        part("box", "Plank", { width: 150, depth: 11, height: 1.2 }, { pos: [80, 0, 1.2] }),
        // Gearbox casing under the engine cover: the rear suspension bolts to it
        lf("x", "Gearbox", GEARBOX.map((g) => ({ at: g.at, u: 0, v: g.v, w: g.w, h: g.h, n: 4 }))),
        part("wedge", "Diffuser", { width: 42, depth: 56, height: 15 }, { pos: [9, 0, 3.4] }),
        ...[-18, -7, 7, 18].map((y, i) => plateXZ(`Diffuser strake ${i + 1}`, [[-12, 3.6], [30, 3.6], [-12, 18.4]], y, 0.7)),
        ...[-13, -8, 8, 13].map((y, i) => plateXZ(`Floor fence ${i + 1}`, [[168, 3.6], [140, 3.6], [146, 10], [164, 7.5]], y, 0.6)),
        // Edge wings sit on the floor's outer edge (half-width 37.2 mm at x = 40, 40.6 mm at x = 120)
        ...[1, -1].map((s) => lf("x", `Floor edge wing ${s > 0 ? "L" : "R"}`, [{ at: 40, u: s * 36.6, v: 3.8, w: 2.6, h: 0.45, camber: 0.4, rot: s * 6 }, { at: 120, u: s * 40.1, v: 3.8, w: 2.6, h: 0.45, camber: 0.4, rot: s * 6 }])),
      ], { color: "#1e1f23", material: "carbon" }),
      group("Suspension", susp, { color: "#1e1f23", material: "carbon" }),
      group("Tyres", wheels.map((w) => w.tyre), { color: "#1b1b1d", material: "rubber" }),
      { ...group("Compound bands", wheels.map((w) => w.band), { color: "#f2c200", material: "gloss" }), params: { assembly: 1 } },
      group("Wheel covers", wheels.flatMap((w) => w.cover), { color: "#26282c", material: "carbon" }),
      group("Rain light", [part("box", "Rain light", { width: 1.6, depth: 5, height: 3.2 }, { pos: [-30.6, 0, 16] })], { color: "#ff2a2a", material: "gloss" }),
    ],
  };
}

// ---------------------------------------------------------------- LEGO-style minifigure (official proportions)
//
// Dimensions from the LEGO Brand Manual "Minifigure measurements" drawing (mm): head Ø10.2 × 8.5 with R2 top
// and R0.5 bottom edges, stud Ø4.9 × 1.8 (hollow Ø3.18); body 28.8 below the head (40 mm overall);
// shoulders at 27.7; legs 13.8 tall, 5.6 deep with a 3.2 × 7.8 foot; hips 15.4 wide; hands a C-clip
// Ø4.9 outside / Ø3.2 inside. The figure faces −Y.

function minifig(): Doc {
  // Measured from LEGO's own geometry (the LDraw parts library: torso 973, arm 3818/3819, hand 3820, hips 3815,
  // legs 3816/3817). 1 LDraw unit = 0.4 mm. Torso 12.8 mm tall with its top 28.8 mm above the ground, 8 mm deep,
  // 15.2 mm wide at the hips and 11.2 mm at the shoulders (sides sloping 9.78°).
  const SHOULDER = 28.8, NECK = 29.9, HEAD0 = 31.0, HEAD_H = 8.5, HEAD_R = 5.1;
  const LEG_TOP = 13.8, HIP0 = 12.4, HIP1 = 16.0;
  const torsoPts: Pt2[] = [[-7.6, 0], [7.6, 0], [5.75, SHOULDER - HIP1 - 1.0], [4.9, SHOULDER - HIP1], [-4.9, SHOULDER - HIP1], [-5.75, SHOULDER - HIP1 - 1.0]];
  const torso = sweep("Torso", torsoPts.map(([x, z], k) => ({ t: "line" as const, a: [x, -z] as Pt2, b: [torsoPts[(k + 1) % torsoPts.length][0], -torsoPts[(k + 1) % torsoPts.length][1]] as Pt2 })),
    [0, -4.0, HIP1], [0, 4.0, HIP1], [1, 0, 0]);

  // LDraw frames → model: LDraw y points down from the torso top and the figure faces −z; here z is up from the
  // ground and the figure faces −y.
  const LDU = 0.4;
  const ld = (q: P3): P3 => [rd(q[0] * LDU), rd(q[2] * LDU), rd(SHOULDER - q[1] * LDU)];
  const ldDir = (v: P3): P3 => nrm3([v[0], v[2], -v[1]]);
  // An arm's own frame: the right arm pivots at (−15.552, 9, 0) on the torso, tilted 9.782° to follow its sloping
  // side; the left arm is its mirror image.
  const ARM_TILT = (9.782 * Math.PI) / 180;
  const armVec = (s: number, v: P3, point: boolean): P3 => {
    const c = Math.cos(ARM_TILT), sn = Math.sin(ARM_TILT);
    const q: P3 = [v[0] * c - v[1] * sn + (point ? -15.552 : 0), v[0] * sn + v[1] * c + (point ? 9 : 0), v[2]];
    return s > 0 ? [-q[0], q[1], q[2]] : q;
  };
  const armPt = (s: number, v: P3) => ld(armVec(s, v, true));
  const armDir = (s: number, v: P3) => ldDir(armVec(s, v, false));
  // The hand sits in the forearm's end at (−5, 18.9, −9.9), its wrist post running back up the forearm at 45°.
  const HAND_AT: P3 = [-5, 18.9, -9.9], HX: P3 = [1, 0, 0], HY: P3 = [0, Math.SQRT1_2, Math.SQRT1_2], HZ: P3 = [0, -Math.SQRT1_2, Math.SQRT1_2];
  const handLocal = (v: P3): P3 => [0, 1, 2].map((i) => HX[i] * v[0] + HY[i] * v[1] + HZ[i] * v[2]) as P3;
  const handPt = (s: number, v: P3) => { const h = handLocal(v); return armPt(s, [HAND_AT[0] + h[0], HAND_AT[1] + h[1], HAND_AT[2] + h[2]]); };
  const handDir = (s: number, v: P3) => armDir(s, handLocal(v));
  torso.edge = { type: "fillet", size: 0.35, which: "all" };

  // Arm (LDraw 3818/3819): 4 mm thick; the upper arm hangs straight down from a rounded shoulder, then the forearm
  // angles 45° forward to the wrist opening.
  const arm = (s: number) => {
    const L = s > 0 ? "L" : "R";
    const shoulder = armPt(s, [-5, -1.5, 0]), elbow = armPt(s, [-5, 8.3, 0.7]), wrist = armPt(s, HAND_AT);
    return [
      part("sphere", `Shoulder ${L}`, { diameter: 4.4 }, { pos: [shoulder[0], shoulder[1], rd(shoulder[2] - 2.2)] }),
      // The pin the arm turns on, plugged into the torso's shoulder socket
      rod(`Shoulder pin ${L}`, armPt(s, [-5, 0, 0]), armPt(s, [4, 0, 0]), 2.4),
      rod(`Upper arm ${L}`, shoulder, elbow, 4.1),
      part("sphere", `Elbow ${L}`, { diameter: 4.1 }, { pos: [elbow[0], elbow[1], rd(elbow[2] - 2.05)] }),
      rod(`Forearm ${L}`, elbow, wrist, 3.9),
    ];
  };
  // Hand (LDraw 3820): a U-shaped clip, 4.8 mm across (a stud's width, so it clips onto a brick) and 4.4 mm deep,
  // gripping a 3.18 mm bar; the two fingers leave a 2.8 mm gap at the tip so a bar snaps in. The grip's hole runs
  // square to the wrist (tilted 14.5°), and a short Ø2.4 cuff and a Ø2 wrist post join it to the arm.
  const hand = (s: number) => {
    const L = s > 0 ? "L" : "R";
    const G: P3 = [0, -0.8229, -9.8948], A: P3 = [0, -10.64966, -2.75422]; // grip centre and axis (LDU)
    const gz = handDir(s, A), gx = handDir(s, HX);
    const gy = nrm3(crs3(gz, gx));
    const grip = handPt(s, G);
    const gripLen = 4.4, base: P3 = [0, 1, 2].map((i) => rd(grip[i] - gz[i] * gripLen / 2)) as P3;
    // Opening direction: towards the fingertips (away from the wrist), square to the grip axis
    const tip = handDir(s, [0, 0, -1]);
    const d = nrm3(sub3(tip, gz.map((v) => v * dot3(tip, gz)) as P3));
    const gapLen = 3.4, gapH = gripLen + 1.2;
    const gapAt: P3 = [0, 1, 2].map((i) => rd(grip[i] + d[i] * gapLen / 2 - gz[i] * gapH / 2)) as P3;
    const gd = nrm3(crs3(gz, gx));
    return [
      rod(`Wrist post ${L}`, handPt(s, [0, 0, 0]), handPt(s, [0, 0, 11]), 2.0),
      rod(`Cuff ${L}`, handPt(s, [0, 0, 0.5]), handPt(s, [0, 0, -4.6]), 2.4),
      part("tube", `Hand ${L}`, { diameter: 4.8, wall: 0.81, height: gripLen }, { pos: base, rot: eulerFromAxes(gx, gy, gz), edge: { type: "fillet", size: 0.25, which: "all" } }),
      hole("box", `Finger gap ${L}`, { width: 2.8, depth: gapLen, height: gapH }, { pos: gapAt, rot: eulerFromAxes(gx, gd, gz) }),
    ];
  };
  const leg = (s: number) => {
    const L = s > 0 ? "L" : "R", x = s * 3.85;
    return [
      part("box", `Upper leg ${L}`, { width: 7.6, depth: 5.6, height: LEG_TOP - 2.8 - 3.2 }, { pos: [x, 0.3, 3.2] }),
      part("cylinder", `Hip pivot ${L}`, { diameter: 5.6, height: 7.6 }, { pos: [x - 3.8, 0.3, LEG_TOP - 2.8], rot: [0, 90, 0] }),
      part("box", `Foot ${L}`, { width: 7.6, depth: 7.8, height: 3.2 }, { pos: [x, -0.8, 0], edge: { type: "fillet", size: 0.3, which: "top" } }),
      hole("cylinder", `Anti-stud (upper) ${L}`, { diameter: 4.9, height: 3 }, { pos: [x, 3.6, 8.4], rot: [90, 0, 0] }),
      hole("cylinder", `Anti-stud (lower) ${L}`, { diameter: 4.9, height: 3 }, { pos: [x, 3.6, 4.8], rot: [90, 0, 0] }),
    ];
  };
  // Face print: round eyes, and brows and a smile drawn as continuous strokes that follow the head's curve
  const onHeadPt = (deg: number, z: number, inset = 0.985): P3 => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [rd(HEAD_R * inset * Math.cos(a)), rd(HEAD_R * inset * Math.sin(a)), rd(z)];
  };
  const stroke = (name: string, pts: P3[], d: number): SceneNode[] => [
    ...pts.map((p, k) => part("sphere", `${name} ${k + 1}`, { diameter: d }, { pos: [p[0], p[1], rd(p[2] - d / 2)] })),
    ...pts.slice(1).map((p, k) => rod(`${name} segment ${k + 1}`, pts[k], p, d)),
  ];
  const faceZ = HEAD0 + HEAD_H - 4.0;
  const arc = (from: number, to: number, n: number, z: (deg: number) => number) => Array.from({ length: n }, (_, k) => { const d = from + ((to - from) * k) / (n - 1); return onHeadPt(d, z(d)); });
  const face: SceneNode[] = [
    part("sphere", "Left eye", { diameter: 1.3 }, { pos: [...onHeadPt(-19, faceZ).slice(0, 2), rd(faceZ - 0.65)] as Vec3 }),
    part("sphere", "Right eye", { diameter: 1.3 }, { pos: [...onHeadPt(19, faceZ).slice(0, 2), rd(faceZ - 0.65)] as Vec3 }),
    ...stroke("Left brow", arc(-27, -12, 5, (d) => faceZ + 1.6 + 0.25 * Math.sin(((d + 27) / 15) * Math.PI)), 0.42),
    ...stroke("Right brow", arc(12, 27, 5, (d) => faceZ + 1.6 + 0.25 * Math.sin(((d - 12) / 15) * Math.PI)), 0.42),
    ...stroke("Smile", arc(-26, 26, 11, (d) => faceZ - 2.8 + 0.95 * (d / 26) ** 2), 0.5),
  ];
  return {
    version: 1,
    name: "Minifigure",
    nodes: [
      group("Head", [
        part("cylinder", "Neck", { diameter: 6.2, height: NECK - SHOULDER + 1.1 }, { pos: [0, 0, SHOULDER] }),
        part("cylinder", "Head", { diameter: 10.2, height: HEAD_H }, { pos: [0, 0, HEAD0], edge: { type: "fillet", size: 2, which: "top" } }),
        part("cylinder", "Chin", { diameter: 10.2, height: 1.2 }, { pos: [0, 0, HEAD0], edge: { type: "fillet", size: 0.5, which: "bottom" } }),
        part("cylinder", "Top stud", { diameter: 4.9, height: 1.8 }, { pos: [0, 0, HEAD0 + HEAD_H], edge: { type: "chamfer", size: 0.3, which: "top" } }),
        hole("cylinder", "Stud hollow", { diameter: 3.18, height: 2 }, { pos: [0, 0, HEAD0 + HEAD_H + 0.3] }),
      ], { color: "#f2cd37", material: "gloss" }),
      { ...group("Face print", face, { color: "#1b1b1b", material: "gloss" }), params: { assembly: 1 } },
      group("Torso & arms", [torso, ...arm(1), ...arm(-1)], { color: "#c91a09", material: "gloss" }),
      group("Hands", [...hand(1), ...hand(-1)], { color: "#f2cd37", material: "gloss" }),
      group("Hips", [
        part("box", "Hip piece", { width: 15.4, depth: 7.2, height: HIP1 - HIP0 }, { pos: [0, 0, HIP0], edge: { type: "fillet", size: 0.3, which: "vertical" } }),
        part("box", "Crotch", { width: 1.8, depth: 5, height: 4 }, { pos: [0, 0.3, HIP0 - 3.6] }),
      ], { color: "#0055bf", material: "gloss" }),
      group("Legs", [...leg(1), ...leg(-1)], { color: "#0055bf", material: "gloss" }),
    ],
  };
}

// ---------------------------------------------------------------- Simulation demo

/**
 * Two things to try the simulations on, each with a saved test (the tabs above the view):
 * a universal joint to turn by hand, and a flat plate on two blocks to stress test in different materials.
 */
function simDemo(): Doc {
  // A car-style universal joint: two forged yokes at right angles on a cross (spider) with a bearing cup on each arm.
  const H = 70; // height of the joint's centre above the floor
  const B = 25, c = Math.cos((B * Math.PI) / 180), sn = Math.sin((B * Math.PI) / 180); // the output shaft leaves at 25°
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const alongX: Vec3 = [0, 90, 0]; // turns a cylinder to lie along +X
  const alongY: Vec3 = [-90, 0, 0]; // …along +Y
  const BRG = 89; // how far each support bearing is from the joint's centre

  // One shaft, drawn pointing along -X with its yoke ears on ±Y: flange, shaft, neck, yoke.
  const shaft = (): SceneNode[] => [
    part("cylinder", "Flange", { diameter: 56, height: 8 }, { pos: [-132, 0, 0], rot: alongX, edge: { type: "chamfer", size: 1, which: "all" } }),
    part("cylinder", "Flange boss", { diameter: 30, height: 6 }, { pos: [-124, 0, 0], rot: alongX }),
    part("cylinder", "Shaft", { diameter: 20, height: 62 }, { pos: [-124, 0, 0], rot: alongX }),
    part("cylinder", "Hub", { diameter: 26, height: 12 }, { pos: [-64, 0, 0], rot: alongX }),
    part("cone", "Neck", { bottom: 26, top: 50, height: 18 }, { pos: [-52, 0, 0], rot: alongX }),
    part("cylinder", "Yoke back", { diameter: 50, height: 8 }, { pos: [-34, 0, 0], rot: alongX }),
    ...[1, -1].flatMap((s) => [
      part("box", `Ear ${s > 0 ? 1 : 2}`, { width: 26, depth: 7, height: 22 }, { pos: [-13, s * 18.5, -11] }),
      part("cylinder", `Ear ${s > 0 ? 1 : 2} eye`, { diameter: 22, height: 7 }, { pos: [0, s > 0 ? 15 : -22, 0], rot: alongY }),
    ]),
    hole("cylinder", "Saddle", { diameter: 29.6, height: 54 }, { pos: [-15, 0, -27] }),
    hole("cylinder", "Cup bore", { diameter: 14.2, height: 48 }, { pos: [0, -24, 0], rot: alongY }),
    ...[0, 90, 180, 270].map((a, i) => hole("cylinder", `Bolt hole ${i + 1}`, { diameter: 7, height: 12 },
      { pos: [-134, r3(20 * Math.cos((a * Math.PI) / 180)), r3(20 * Math.sin((a * Math.PI) / 180))], rot: alongX })),
  ];

  const bearing = (name: string, x: number) => [
    part("box", `${name} foot`, { width: 18, depth: 78, height: 14 }, { pos: [x, 0, 0], edge: { type: "fillet", size: 4, which: "vertical" } }),
    part("box", `${name} body`, { width: 18, depth: 44, height: H }, { pos: [x, 0, 0] }),
    part("cylinder", `${name} housing`, { diameter: 44, height: 18 }, { pos: [x - 9, 0, H], rot: alongX }),
    part("cylinder", `${name} bolt 1`, { diameter: 9, height: 5 }, { pos: [x, 31, 14] }),
    part("cylinder", `${name} bolt 2`, { diameter: 9, height: 5 }, { pos: [x, -31, 14] }),
    hole("cylinder", `${name} bore`, { diameter: 20.6, height: 22 }, { pos: [x - 11, 0, H], rot: alongX }),
  ];
  const stand = group("Stand", [
    part("box", "Base", { width: 290, depth: 150, height: 6 }, { pos: [-8, 22, 0], edge: { type: "fillet", size: 8, which: "vertical" } }),
    ...bearing("Input bearing", -BRG),
    group("Output bearing", bearing("Output bearing", BRG), { rot: [0, 0, B] }),
  ], { color: "#9aa3ad", material: "aluminium" });

  const input = group("Input shaft", shaft(), { pos: [0, 0, H], color: "#4a4f57", material: "cast" });

  // The cross: four arms from a round hub, each ending in a bearing cup that sits in a yoke ear
  const cross = group("Cross", [
    part("sphere", "Hub", { diameter: 19 }, { pos: [0, 0, -9.5] }),
    part("cylinder", "Arms across", { diameter: 10, height: 30 }, { pos: [0, -15, 0], rot: alongY }),
    part("cylinder", "Arms upright", { diameter: 10, height: 30 }, { pos: [0, 0, -15] }),
    part("cylinder", "Cup 1", { diameter: 14, height: 8.5 }, { pos: [0, 14, 0], rot: alongY }),
    part("cylinder", "Cup 2", { diameter: 14, height: 8.5 }, { pos: [0, -22.5, 0], rot: alongY }),
    part("cylinder", "Cup 3", { diameter: 14, height: 8.5 }, { pos: [0, 0, 14] }),
    part("cylinder", "Cup 4", { diameter: 14, height: 8.5 }, { pos: [0, 0, -22.5] }),
  ], { pos: [0, 0, H], color: "#d7dbe0", material: "steel" });

  // The same shaft turned to point the other way, with its ears on top and bottom, then swung 25°
  const output = group("Output shaft", [group("Shaft and yoke", shaft(), { rot: [90, 0, 180] })],
    { pos: [0, 0, H], rot: [0, 0, B], color: "#4a4f57", material: "cast" });

  // A flat plate sitting across two blocks, made as one piece so it can be stress tested
  const PY = -150;
  const plate = group("Plate on blocks", [
    part("box", "Block 1", { width: 20, depth: 40, height: 20 }, { pos: [-70, 0, 0] }),
    part("box", "Block 2", { width: 20, depth: 40, height: 20 }, { pos: [70, 0, 0] }),
    part("box", "Plate", { width: 180, depth: 40, height: 4 }, { pos: [0, 0, 20] }),
  ], { pos: [0, PY, 0], color: "#c9ced6", material: "aluminium" });

  return {
    version: 1,
    name: "Simulation demo",
    nodes: [stand, input, cross, output, plate],
    tests: [
      {
        id: "demo-motion", name: "Universal joint", kind: "motion",
        motion: {
          anchored: [stand.id], gravity: true, ground: true,
          joints: [
            { id: "demo-j1", kind: "hinge", a: input.id, b: stand.id, point: [-BRG, 0, H], axis: [1, 0, 0], motor: 30 },
            { id: "demo-j2", kind: "hinge", a: cross.id, b: input.id, point: [0, 0, H], axis: [0, 1, 0] },
            { id: "demo-j3", kind: "hinge", a: output.id, b: cross.id, point: [0, 0, H], axis: [0, 0, 1] },
            { id: "demo-j4", kind: "hinge", a: output.id, b: stand.id, point: [r3(BRG * c), r3(BRG * sn), H], axis: [r3(c), r3(sn), 0] },
          ],
        },
      },
      {
        id: "demo-fea", name: "Plate under load", kind: "fea",
        fea: {
          partId: plate.id, material: "al6061", aimFor: 2, detail: "normal",
          held: [{ near: [-70, PY, 0] }, { near: [70, PY, 0] }],
          loads: [{ near: [0, PY, 24], newtons: 300, direction: "down" }],
        },
      },
    ],
  };
}

export interface Example {
  id: string;
  name: string;
  description: string;
  icon: string;
  make: () => Doc;
  /** Opens as it is rather than being built in front of you (it carries saved tests to try). */
  instant?: boolean;
}

export const EXAMPLES: Example[] = [
  { id: "simdemo", name: "Simulation demo", description: "A car-style universal joint turning under a motor, and a plate on two blocks to stress test in different materials.", icon: "simulate", make: simDemo, instant: true },
  { id: "minifig", name: "Minifigure", description: "A LEGO-style minifigure at real size: head stud, face, trapezoid torso, bent arms, C-clip hands.", icon: "cylinder", make: minifig },
  { id: "yacht", name: "Sailing yacht (12 m)", description: "V-hull with sheer, planked deck, cabin, helm, winches, rig, cambered sails, keel bulb.", icon: "sphere", make: () => scaleDoc(yacht(), 40, -YACHT_KEEL_BOTTOM) },
  { id: "f1", name: "Formula 1 car (1:18)", description: "2022+ design: shaped monocoque, downwash sidepods, 4-element wing, halo, floor, suspension.", icon: "torus", make: f1 },
  { id: "bridge", name: "Truss bridge (1:100)", description: "48 m Warren truss: H-section members, gussets, floor system, bracing, bearings, abutments.", icon: "box", make: bridge },
  { id: "flange", name: "Weld-neck flange", description: "DN100 flange: hub, bevel, bolt circle, spot faces, serrated face.", icon: "cylinder", make: flange },
  { id: "gear", name: "Spur gear", description: "24 teeth from a calculated outline, keyed bore, lightening holes.", icon: "prism", make: gear },
  { id: "knob", name: "Control knob", description: "Grip ridges, dished top, D-shaft bore and a pointer groove.", icon: "cylinder", make: knob },
  { id: "stand", name: "Phone stand", description: "Tilted back rest, cable notch, cable slot and speaker port.", icon: "wedge", make: phoneStand },
  { id: "organiser", name: "Desk organiser", description: "Hex pen cup, divided tray and a card slot, in satin wood.", icon: "tube", make: organiser },
];
// Repeated identical elements (bolt holes, wheels, legs…) are linked copies, as you'd model them in CAD.
for (const ex of EXAMPLES) { const make = ex.make; ex.make = () => linkRepeats(make()); }
