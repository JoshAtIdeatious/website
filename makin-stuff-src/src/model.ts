// Document model: a tree of shapes. Top-level nodes are separate bodies.
// Groups combine their children: solids are fused, holes are cut away.

export type Vec3 = [number, number, number];
export type Pt2 = [number, number];

export type ShapeKind =
  | "box" | "cylinder" | "sphere" | "cone" | "torus" | "tube" | "prism" | "wedge" | "slot"
  | "profile" | "loft" | "pipe" | "sweep" | "skin" | "plane" | "curve" | "step" | "mesh" | "group";

export type MaterialId =
  | "cast" | "pine" | "brushed" | "carbon" | "pla" | "gloss" | "resin" | "aluminium" | "steel" | "brass" | "rubber" | "wood"
  | "copper" | "gold" | "rust" | "glass"
  | "oak" | "walnut" | "cherry" | "teak" | "maple" | "bamboo" | "plywood"
  | "marble" | "blackmarble" | "granite" | "terrazzo" | "concrete"
  | "leather" | "whiteleather" | "suede" | "velvet" | "linen" | "denim" | "tweed";

export type MaterialGroup = "Everyday" | "Metal" | "Wood" | "Stone" | "Leather & fabric";

export type EdgeType = "none" | "fillet" | "chamfer";
export type EdgeWhich = "all" | "top" | "bottom" | "vertical";

export interface EdgeMod {
  type: EdgeType;
  size: number;
  which: EdgeWhich;
}

/** Sketch geometry in the node's local XY plane. Construction geometry guides but never extrudes. */
export type SketchEntity =
  | { t: "line"; a: Pt2; b: Pt2; construction?: boolean }
  | { t: "arc"; a: Pt2; b: Pt2; m: Pt2; construction?: boolean } // 3-point arc: start, end, a point on it
  | { t: "circle"; c: Pt2; r: number; construction?: boolean };

/** One elliptical cross-section of a loft, at height z along the loft's local Z axis. */
export interface LoftSection {
  z: number; cx: number; cy: number; rx: number; ry: number;
  n?: number;      // squareness: 2 = ellipse, 4 = squircle, 8+ = rounded rectangle
  nb?: number;     // squareness of the lower half (e.g. flat-bottomed sidepods)
  top?: number;    // width of the top relative to the middle (taper), 1 = straight sides
  bottom?: number; // width of the bottom relative to the middle (V hulls, keels)
  camber?: number; // bend (aerofoils, sails)
  rot?: number;    // in-plane rotation in degrees (angle of attack, twist)
}

export interface SceneNode {
  id: string;
  name: string;
  kind: ShapeKind;
  hole: boolean;
  visible: boolean;
  position: Vec3;
  rotation: Vec3; // degrees, applied Z then Y then X about world axes (three.js Euler "XYZ")
  mirror?: boolean; // flipped across its local YZ plane (applied before rotation)
  linkId?: string; // linked copies share one definition: editing any of them updates all
  color: string;
  material: MaterialId;
  params: Record<string, number>;
  edge: EdgeMod;
  points?: Pt2[]; // profile outline, local XY (older sketches)
  sketch?: SketchEntity[]; // profile geometry: lines, arcs, circles
  sections?: LoftSection[]; // loft: smooth surface through elliptical sections
  path?: Vec3[]; // pipe, sweep, curve: points the centre line passes through (local)
  /** skin (loft through profiles): each profile's outline and where it sits, relative to this node. */
  profiles?: { sketch: SketchEntity[]; matrix: number[] }[];
  children?: SceneNode[]; // groups
  data?: string; // STEP text, or base64 Float32 triangle soup for meshes
}

export interface Doc {
  version: 1;
  name: string;
  nodes: SceneNode[];
  /** Saved simulations of this design (stress tests and motion), shown as tabs so they can be opened again. */
  tests?: SavedTest[];
}

/** A face named so it can be found again after the design is reopened: a side of the part, or a point on the face (mm, world). */
export interface FaceRef { side?: string; near?: Vec3 }

export interface FeaSetup {
  partId: string;
  material?: string; // engineering material id (see sim/materials.ts)
  strength?: number; // MPa, if the user set their own
  aimFor?: number; // safety factor aimed for
  detail?: "draft" | "normal" | "fine";
  held: FaceRef[];
  loads: (FaceRef & { newtons: number; direction?: string })[];
}

export interface SavedTest {
  id: string;
  name: string; // "FEA 1", "Motion 1", or whatever it was called
  kind: "fea" | "motion";
  fea?: FeaSetup;
  motion?: MotionSetup;
}

export interface MotionSetup {
  anchored: string[]; // ids of top-level parts fixed in place
  joints: import("./motion/world.ts").MotionJoint[];
  gravity: boolean;
  ground: boolean;
}

export interface ParamDef {
  key: string;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  unit?: string;
}

export interface KindDef {
  label: string;
  params: ParamDef[];
  defaults: Record<string, number>;
  edges: boolean; // supports fillet/chamfer
}

const mm = "mm";

export const KINDS: Record<ShapeKind, KindDef> = {
  box: {
    label: "Block",
    params: [
      { key: "width", label: "Width (X)", min: 0.01, unit: mm },
      { key: "depth", label: "Depth (Y)", min: 0.01, unit: mm },
      { key: "height", label: "Height (Z)", min: 0.01, unit: mm },
    ],
    defaults: { width: 20, depth: 20, height: 20 },
    edges: true,
  },
  cylinder: {
    label: "Cylinder",
    params: [
      { key: "diameter", label: "Diameter", min: 0.01, unit: mm },
      { key: "height", label: "Height", min: 0.01, unit: mm },
    ],
    defaults: { diameter: 20, height: 20 },
    edges: true,
  },
  tube: {
    label: "Tube",
    params: [
      { key: "diameter", label: "Outer diameter", min: 0.02, unit: mm },
      { key: "wall", label: "Wall", min: 0.01, unit: mm },
      { key: "height", label: "Height", min: 0.01, unit: mm },
    ],
    defaults: { diameter: 20, wall: 2, height: 20 },
    edges: true,
  },
  sphere: {
    label: "Sphere",
    params: [{ key: "diameter", label: "Diameter", min: 0.01, unit: mm }],
    defaults: { diameter: 20 },
    edges: false,
  },
  cone: {
    label: "Cone",
    params: [
      { key: "bottom", label: "Bottom diameter", min: 0, unit: mm },
      { key: "top", label: "Top diameter", min: 0, unit: mm },
      { key: "height", label: "Height", min: 0.01, unit: mm },
    ],
    defaults: { bottom: 20, top: 0, height: 20 },
    edges: true,
  },
  torus: {
    label: "Torus",
    params: [
      { key: "diameter", label: "Outer diameter", min: 0.02, unit: mm },
      { key: "thickness", label: "Thickness", min: 0.01, unit: mm },
    ],
    defaults: { diameter: 30, thickness: 6 },
    edges: false,
  },
  prism: {
    label: "Polygon",
    params: [
      { key: "sides", label: "Sides", min: 3, max: 64, step: 1, integer: true },
      { key: "diameter", label: "Diameter", min: 0.01, unit: mm },
      { key: "height", label: "Height", min: 0.01, unit: mm },
    ],
    defaults: { sides: 6, diameter: 20, height: 10 },
    edges: true,
  },
  wedge: {
    label: "Wedge",
    params: [
      { key: "width", label: "Width (X)", min: 0.01, unit: mm },
      { key: "depth", label: "Depth (Y)", min: 0.01, unit: mm },
      { key: "height", label: "Height (Z)", min: 0.01, unit: mm },
    ],
    defaults: { width: 20, depth: 20, height: 20 },
    edges: true,
  },
  slot: {
    label: "Slot",
    params: [
      { key: "length", label: "Length (X)", min: 0.02, unit: mm },
      { key: "width", label: "Width (Y)", min: 0.01, unit: mm },
      { key: "height", label: "Height (Z)", min: 0.01, unit: mm },
    ],
    defaults: { length: 30, width: 10, height: 10 },
    edges: true,
  },
  profile: {
    label: "Sketch",
    params: [{ key: "height", label: "Extrude height", min: 0.01, unit: mm }],
    defaults: { height: 10 },
    edges: true,
  },
  loft: {
    label: "Loft",
    params: [],
    defaults: {},
    edges: false,
  },
  pipe: {
    label: "Pipe",
    params: [{ key: "diameter", label: "Diameter", min: 0.01, unit: mm }],
    defaults: { diameter: 4 },
    edges: false,
  },
  sweep: {
    label: "Sweep",
    params: [{ key: "diameter", label: "Profile diameter", min: 0.01, unit: mm }, { key: "width", label: "Profile width", min: 0.01, unit: mm }, { key: "height", label: "Profile height", min: 0.01, unit: mm }],
    defaults: { shape: 0, diameter: 6, width: 8, height: 4 },
    edges: false,
  },
  skin: { label: "Loft", params: [], defaults: { ruled: 0 }, edges: false },
  plane: { label: "Plane", params: [{ key: "size", label: "Display size", min: 1, unit: mm }], defaults: { size: 60 }, edges: false },
  curve: { label: "3D curve", params: [], defaults: { smooth: 1 }, edges: false },
  step: { label: "STEP body", params: [], defaults: {}, edges: true },
  mesh: { label: "Mesh", params: [], defaults: {}, edges: false },
  group: { label: "Group", params: [], defaults: {}, edges: true },
};

export const DEFAULT_GREY = "#7f848c";

// Scanned materials default to their scan's own average colour, so they look exactly like the real thing.
export const MATERIALS: Record<MaterialId, { label: string; defaultColor: string; group: MaterialGroup }> = {
  cast: { label: "Textured grey", defaultColor: DEFAULT_GREY, group: "Everyday" },
  pla: { label: "Matte plastic (PLA)", defaultColor: "#3b82f6", group: "Everyday" },
  gloss: { label: "Glossy plastic", defaultColor: "#ef4444", group: "Everyday" },
  glass: { label: "Glass", defaultColor: "#f4f8fa", group: "Everyday" },
  resin: { label: "Clear resin", defaultColor: "#bfe3ff", group: "Everyday" },
  rubber: { label: "Rubber", defaultColor: "#2b2b2e", group: "Everyday" },
  carbon: { label: "Carbon fibre", defaultColor: "#2a2c30", group: "Everyday" },
  brushed: { label: "Brushed metal", defaultColor: "#b9bec6", group: "Metal" },
  aluminium: { label: "Brushed aluminium", defaultColor: "#c9ced6", group: "Metal" },
  steel: { label: "Polished steel", defaultColor: "#a8adb3", group: "Metal" },
  brass: { label: "Brass", defaultColor: "#d6a84e", group: "Metal" },
  copper: { label: "Copper", defaultColor: "#d4876a", group: "Metal" },
  gold: { label: "Gold", defaultColor: "#f1c86a", group: "Metal" },
  rust: { label: "Rusted steel", defaultColor: "#ac9164", group: "Metal" },
  pine: { label: "Pine", defaultColor: "#d6bb90", group: "Wood" },
  oak: { label: "Oak", defaultColor: "#a17e58", group: "Wood" },
  walnut: { label: "Walnut", defaultColor: "#6a4a34", group: "Wood" },
  cherry: { label: "Cherry", defaultColor: "#e0b084", group: "Wood" },
  teak: { label: "Teak", defaultColor: "#b08257", group: "Wood" },
  maple: { label: "Maple", defaultColor: "#e3d4b9", group: "Wood" },
  bamboo: { label: "Bamboo", defaultColor: "#d2ad80", group: "Wood" },
  plywood: { label: "Plywood", defaultColor: "#7e6141", group: "Wood" },
  wood: { label: "Satin wood", defaultColor: "#b07a4a", group: "Wood" },
  marble: { label: "White marble", defaultColor: "#adaeb6", group: "Stone" },
  blackmarble: { label: "Black marble", defaultColor: "#1c1c1c", group: "Stone" },
  granite: { label: "Granite", defaultColor: "#a1989a", group: "Stone" },
  terrazzo: { label: "Terrazzo", defaultColor: "#d6d1cb", group: "Stone" },
  concrete: { label: "Concrete", defaultColor: "#6e6659", group: "Stone" },
  leather: { label: "Tan leather", defaultColor: "#512d10", group: "Leather & fabric" },
  whiteleather: { label: "Pale leather", defaultColor: "#969380", group: "Leather & fabric" },
  suede: { label: "Suede", defaultColor: "#125f6c", group: "Leather & fabric" },
  velvet: { label: "Velvet", defaultColor: "#ae2d47", group: "Leather & fabric" },
  linen: { label: "Linen", defaultColor: "#91abcd", group: "Leather & fabric" },
  denim: { label: "Denim", defaultColor: "#4e728e", group: "Leather & fabric" },
  tweed: { label: "Wool tweed", defaultColor: "#7c7267", group: "Leather & fabric" },
};

/** Plastics, paints and dyed fabrics take any colour; every other material has its own natural colour. */
export const PAINTABLE: ReadonlySet<MaterialId> = new Set<MaterialId>(["pla", "gloss", "suede", "velvet", "linen", "whiteleather"]);

/**
 * The colour a part should have after switching material. Real materials (timber, carbon, metals…) bring their
 * own colour. Switching between plastics keeps the colour you picked.
 */
export function colorForMaterial(from: MaterialId, color: string, to: MaterialId): string {
  return PAINTABLE.has(to) && PAINTABLE.has(from) ? color : MATERIALS[to].defaultColor;
}

export const PALETTE = [
  "#3b82f6", "#ef4444", "#f59e0b", "#10b981", "#8b5cf6", "#ec4899",
  "#14b8a6", "#f97316", "#64748b", "#e5e7eb", "#1f2937", "#84cc16",
];

let idCounter = 0;
export function newId(): string {
  idCounter++;
  return Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 6) + idCounter.toString(36);
}

export function makeNode(kind: ShapeKind, overrides: Partial<SceneNode> = {}): SceneNode {
  const def = KINDS[kind];
  return {
    id: newId(),
    name: def.label,
    kind,
    hole: false,
    visible: true,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    color: DEFAULT_GREY,
    material: "cast",
    params: { ...def.defaults },
    edge: { type: "none", size: 1, which: "all" },
    ...overrides,
  };
}

// Strings (STEP / mesh data) are immutable, so sharing them between clones is safe and cheap.
export function cloneNode(n: SceneNode, freshIds = false): SceneNode {
  return {
    ...n,
    id: freshIds ? newId() : n.id,
    position: [...n.position] as Vec3,
    rotation: [...n.rotation] as Vec3,
    params: { ...n.params },
    edge: { ...n.edge },
    points: n.points?.map((p) => [p[0], p[1]] as Pt2),
    sketch: n.sketch ? structuredClone(n.sketch) : undefined,
    sections: n.sections ? structuredClone(n.sections) : undefined,
    path: n.path?.map((p) => [...p] as Vec3),
    profiles: n.profiles ? structuredClone(n.profiles) : undefined,
    children: n.children?.map((c) => cloneNode(c, freshIds)),
  };
}

/**
 * Check and repair a design read from storage or a file: fills in missing fields with defaults and drops
 * anything that isn't a shape, so one bad entry can't break every redraw. Returns null if it isn't a design.
 */
export function sanitizeDoc(raw: unknown): Doc | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<Doc>;
  if (!Array.isArray(r.nodes)) return null;
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const v3 = (v: unknown): Vec3 => (Array.isArray(v) ? [num(v[0], 0), num(v[1], 0), num(v[2], 0)] : [0, 0, 0]);
  const fix = (n: any): SceneNode | null => {
    if (!n || typeof n !== "object" || !Object.hasOwn(KINDS, n.kind)) return null;
    const def = KINDS[n.kind as ShapeKind];
    const params: Record<string, number> = { ...def.defaults };
    if (n.params && typeof n.params === "object") for (const [k, v] of Object.entries(n.params)) params[k] = num(v, params[k] ?? 0);
    const out: SceneNode = {
      ...n,
      id: typeof n.id === "string" && n.id ? n.id : newId(),
      name: typeof n.name === "string" ? n.name : def.label,
      hole: !!n.hole,
      visible: n.visible !== false,
      position: v3(n.position),
      rotation: v3(n.rotation),
      color: typeof n.color === "string" && /^#[0-9a-f]{6}$/i.test(n.color) ? n.color : DEFAULT_GREY,
      material: Object.hasOwn(MATERIALS, n.material) ? n.material : "cast",
      params,
      edge: n.edge && typeof n.edge === "object" ? { type: n.edge.type ?? "none", size: num(n.edge.size, 1), which: n.edge.which ?? "all" } : { type: "none", size: 1, which: "all" },
    };
    if (n.kind === "group") out.children = (Array.isArray(n.children) ? n.children : []).map(fix).filter((c: SceneNode | null): c is SceneNode => !!c);
    else delete out.children;
    return out;
  };
  const doc: Doc = { version: 1, name: typeof r.name === "string" && r.name.trim() ? r.name : "Untitled design", nodes: r.nodes.map(fix).filter((n): n is SceneNode => !!n) };
  const ids = new Set(doc.nodes.map((n) => n.id));
  const motion = (mo: any): MotionSetup => ({
    anchored: (Array.isArray(mo.anchored) ? mo.anchored : []).filter((id: unknown) => typeof id === "string" && ids.has(id)),
    joints: (Array.isArray(mo.joints) ? mo.joints : []).filter((j: any) => j && typeof j.id === "string" && ["hinge", "slider", "weld", "ball"].includes(j.kind) && ids.has(j.a) && (j.b === null || ids.has(j.b)) && Array.isArray(j.point) && Array.isArray(j.axis))
      .map((j: any) => ({ id: j.id, kind: j.kind, a: j.a, b: j.b, point: v3(j.point), axis: v3(j.axis), ...(typeof j.motor === "number" && Number.isFinite(j.motor) ? { motor: j.motor } : {}), ...(Array.isArray(j.limits) ? { limits: [num(j.limits[0], 0), num(j.limits[1], 0)] as [number, number] } : {}) })),
    gravity: mo.gravity !== false, ground: mo.ground !== false,
  });
  const face = (f: any): FaceRef | null => (f && typeof f === "object" ? (typeof f.side === "string" ? { side: f.side } : Array.isArray(f.near) ? { near: v3(f.near) } : null) : null);
  const tests: SavedTest[] = [];
  for (const t of Array.isArray((r as any).tests) ? (r as any).tests : []) {
    if (!t || typeof t !== "object" || typeof t.id !== "string") continue;
    const name = typeof t.name === "string" && t.name.trim() ? t.name.trim().slice(0, 40) : "Test";
    if (t.kind === "motion" && t.motion && typeof t.motion === "object") tests.push({ id: t.id, name, kind: "motion", motion: motion(t.motion) });
    else if (t.kind === "fea" && t.fea && typeof t.fea === "object" && typeof t.fea.partId === "string") {
      const f = t.fea;
      tests.push({ id: t.id, name, kind: "fea", fea: {
        partId: f.partId, material: typeof f.material === "string" ? f.material : undefined,
        strength: typeof f.strength === "number" && f.strength > 0 ? f.strength : undefined, aimFor: typeof f.aimFor === "number" && f.aimFor >= 1 ? f.aimFor : undefined,
        detail: ["draft", "normal", "fine"].includes(f.detail) ? f.detail : undefined,
        held: (Array.isArray(f.held) ? f.held : []).map(face).filter((x: FaceRef | null): x is FaceRef => !!x),
        loads: (Array.isArray(f.loads) ? f.loads : []).map((l: any) => { const fr = face(l); return fr && typeof l.newtons === "number" && l.newtons > 0 ? { ...fr, newtons: l.newtons, direction: typeof l.direction === "string" ? l.direction : undefined } : null; }).filter((x: any) => !!x),
      } });
    }
  }
  // A motion setup saved before tests had tabs becomes the first motion test
  const old = (r as any).motion;
  if (old && typeof old === "object" && !tests.some((t) => t.kind === "motion")) tests.push({ id: newId(), name: "Motion 1", kind: "motion", motion: motion(old) });
  if (tests.length) doc.tests = tests;
  return doc;
}

/** The next free name for a saved test of a kind: "FEA 1", "FEA 2", "Motion 1"… */
export function nextTestName(d: Doc, kind: "fea" | "motion"): string {
  const prefix = kind === "fea" ? "FEA" : "Motion";
  const used = new Set((d.tests ?? []).map((t) => t.name));
  for (let n = 1; ; n++) if (!used.has(`${prefix} ${n}`)) return `${prefix} ${n}`;
}

export function cloneDoc(d: Doc): Doc {
  return { ...d, nodes: d.nodes.map((n) => cloneNode(n)) };
}

/** Everything that affects a top-level node's geometry in its own local frame. */
export function geometryKey(n: SceneNode): string {
  return JSON.stringify(geomPart(n, true));
}

function geomPart(n: SceneNode, top: boolean): unknown {
  return [
    n.kind,
    n.hole,
    n.params,
    n.edge.type === "none" ? 0 : n.edge,
    n.points ?? 0,
    n.sketch ?? 0,
    n.sections ?? 0,
    n.path ?? 0,
    n.profiles ?? 0,
    n.mirror ? 1 : 0,
    n.data ? hashString(n.data) : 0,
    top ? 0 : [n.position, n.rotation, n.visible],
    n.children?.map((c) => geomPart(c, false)) ?? 0,
  ];
}

const hashCache = new Map<string, string>();
function hashString(s: string): string {
  const cached = hashCache.get(s);
  if (cached) return cached;
  let h1 = 0x811c9dc5, h2 = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = (h2 * 31 + c) | 0;
  }
  const key = s.length + ":" + (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
  if (hashCache.size > 50) hashCache.clear();
  hashCache.set(s, key);
  return key;
}

export function findNode(nodes: SceneNode[], id: string): SceneNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.children) {
      const f = findNode(n.children, id);
      if (f) return f;
    }
  }
  return undefined;
}

export function findParent(nodes: SceneNode[], id: string, parent: SceneNode | null = null): { parent: SceneNode | null; list: SceneNode[]; index: number } | undefined {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.id === id) return { parent, list: nodes, index: i };
    if (n.children) {
      const f = findParent(n.children, id, n);
      if (f) return f;
    }
  }
  return undefined;
}

export function topLevelOf(nodes: SceneNode[], id: string): SceneNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.children && findNode(n.children, id)) return n;
  }
  return undefined;
}

export function containsKind(n: SceneNode, kind: ShapeKind): boolean {
  return n.kind === kind || !!n.children?.some((c) => containsKind(c, kind));
}

export function uniqueName(nodes: SceneNode[], base: string): string {
  const names = new Set<string>();
  const walk = (list: SceneNode[]) => list.forEach((n) => { names.add(n.name); if (n.children) walk(n.children); });
  walk(nodes);
  if (!names.has(base)) return base;
  let i = 2;
  while (names.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

export function demoDoc(): Doc {
  const plate = makeNode("box", {
    name: "Plate",
    params: { width: 60, depth: 40, height: 8 },
    edge: { type: "fillet", size: 3, which: "vertical" },
  });
  const boss = makeNode("cylinder", {
    name: "Boss",
    params: { diameter: 22, height: 12 },
    position: [0, 0, 8],
  });
  const hole = makeNode("cylinder", {
    name: "Bore",
    hole: true,
    params: { diameter: 10, height: 30 },
    position: [0, 0, -5],
  });
  const screwA = makeNode("cylinder", { name: "Screw hole", hole: true, params: { diameter: 4.2, height: 30 }, position: [-22, 12, -5] });
  const screwB = makeNode("cylinder", { name: "Screw hole 2", hole: true, params: { diameter: 4.2, height: 30 }, position: [22, -12, -5] });
  const part = makeNode("group", {
    name: "Bracket",
    children: [plate, boss, hole, screwA, screwB],
    color: "#c9ced6",
    material: "aluminium",
  });
  const knob = makeNode("torus", {
    name: "Ring",
    params: { diameter: 30, thickness: 6 },
    position: [55, 0, 0],
    color: "#f59e0b",
    material: "gloss",
  });
  return { version: 1, name: "Untitled design", nodes: [part, knob] };
}
