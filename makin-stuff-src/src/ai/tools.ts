// The CAD tools Claude can use, and the instructions that explain the modelling system to it.
import type { Doc, EdgeMod, LoftSection, MaterialId, SceneNode, ShapeKind, SketchEntity, Vec3 } from "../model.ts";
import { KINDS, MATERIALS, cloneNode, findNode, findParent, makeNode, newId, uniqueName } from "../model.ts";
import type { Store } from "../store.ts";
import type { Tool } from "./claude.ts";
import * as THREE from "three";
import { decompose, localMatrix } from "../viewport/xform.ts";

export interface ToolHost {
  store: Store;
  /** Wait for the CAD kernel to finish building, then report errors and sizes. */
  settle(): Promise<void>;
  errorFor(id: string): string | undefined;
  worldBox(ids: string[]): { min: Vec3; max: Vec3 } | null;
  /** Geometry checks on the design (see kernel/audit.ts). */
  audit(): Promise<string[]>;
  focus(ids?: string[]): void;
  /** Run a stress test on a part and show it in the Simulate panel (not available outside the app). */
  stressTest?(spec: StressSpec): Promise<{ ok: boolean; text: string }>;
  /** Set up a motion simulation, save it as a tab, check it and play it (not available outside the app). */
  motionTest?(spec: MotionSpec): Promise<{ ok: boolean; text: string }>;
}

export interface MotionSpec {
  name?: string;
  fixed: string[]; // ids of parts that don't move
  joints: { kind: "hinge" | "slider" | "weld" | "ball"; a: string; b: string | null; point: Vec3; axis: Vec3; motor?: number }[];
  findJoints: boolean;
  gravity: boolean;
  floor: boolean;
  seconds: number;
}

export interface StressFace { side?: string; near?: [number, number, number] }
export interface StressSpec {
  partId: string; material?: string; strength?: number; aimFor?: number; detail?: "draft" | "normal" | "fine";
  held: StressFace[]; loads: (StressFace & { newtons: number; direction?: string })[];
}

const SHAPES: ShapeKind[] = ["box", "cylinder", "tube", "sphere", "cone", "torus", "prism", "wedge", "slot", "profile", "loft", "pipe"];
const MATS = Object.keys(MATERIALS) as MaterialId[];

export const SYSTEM = `You are the design engineer inside Makin' Stuff, a parametric 3D CAD app. The user describes something and you build it directly in their open design with your tools, while they watch each step appear live. Your designs must be accurate, functional and well made: the kind of model an experienced product designer would be happy to 3D print, export to other CAD software, or show a client.

HOW TO DESIGN WELL
1. Understand the object before modelling it. Recall the real thing: what it's for, how a person uses it, its standard sizes and proportions, how it's made. Design for that function (a phone stand must actually hold a phone at a usable angle; a hook must carry its load; a box lid must fit).
2. Decide a dimension plan first: overall size, wall thicknesses, key clearances, and where every feature sits. Work out every position and size from that plan with arithmetic (and trigonometry for tilted parts). Never estimate or eyeball a coordinate. Write the plan in your head, then build; you may state the key dimensions in one short sentence.
3. Build like a CAD user, in the order a person would expect to watch it: the biggest parts first (a figure's body and legs before its head, a boat's hull before its fittings), then smaller parts, then details. Within each part, add the solid shapes first (largest first) and cut its holes after. One group per real part. Use real features: holes that go through, pockets with even walls, fillets on edges people touch, chamfers on edges that go into things.
4. Repeated and symmetric elements are built once and copied (copy_part, linked by default); left/right twins use mirror_across. Patterns are exact: n items round a circle are 360/n° apart at one radius; rows have equal spacing.
5. Check your own work with check_design and fix every problem it reports (unless genuinely intended, e.g. a deliberate clearance between moving parts), then check again. Your design is only finished when it checks out.

PRECISION RULES (these are the most common mistakes: avoid all of them)
- Holes cut EVERY solid in their group. Anything that should sit inside a pocket or cavity (a divider in a tray, a shaft in a bore, an insert) must go in a different group (e.g. the parent group), or the cavity will cut it away.
- Through-cuts must pass fully through: make the cutter extend at least 1 mm beyond each face. A cutter that stops exactly on a face, or a hair short, leaves a skin or a flicker.
- Pockets and cavities are centred: equal walls on opposite sides unless there's a reason. Compute the cutter position from the body's position.
- Parts that meet must actually touch: share the exact face coordinate, or overlap by 0.2–0.5 mm so they fuse. No near-miss gaps (0.01–0.3 mm) and no floating parts: everything rests on the ground (z = 0) or attaches to something.
- Things that should be flush are flush: e.g. a lip at the front edge of a base has its front face at exactly the base's front coordinate, and stays inside any rounded corners.
- Connecting members (rods, arms, struts, stays, rails, pipes) must start and end INSIDE the parts they join: compute each endpoint from that part's actual surface (e.g. a rail between two posts runs exactly between their top centres, even on a sloping deck; a suspension arm's inner end sits inside the chassis, not beside it). If the thing it should bolt to doesn't exist yet (a gearbox, a bracket, a mounting boss), model it.
- Surface markings (bands, stripes, labels, trim) sit half-embedded: about 0.3 mm into the surface and 0.5 mm proud, so they're visible and attached.
- Two separate parts must not have coincident faces in different colours (e.g. a paint band exactly on a hull face): offset the thinner one by 0.1–0.2 mm, or make them one part.
- Rotations pivot about the shape's own local origin (base centre for most shapes). For a tilted part, compute where its faces end up, e.g. a box of height H tilted by angle a about X from base point (y0, z0) has its top at (y0 + H·sin a, z0 + H·cos a) (the sign of a sets the lean direction). A cutter meant to go through a tilted face must use the same tilt (plus 90° if its axis must be square to the face) and be centred on that face.
- Fillets and chamfers must be smaller than half the thinnest wall they touch, and smaller than the feature they're on.

ENGINEERING AND PRINTING KNOWLEDGE
- Clearance holes: M3 3.4, M4 4.5, M5 5.5, M6 6.6, M8 9 mm; counterbores about 2× the diameter; heat-set inserts need a hole about 0.1 mm under the insert's outer diameter.
- Fits for printed parts: 0.2 mm per side for a snug fit, 0.3–0.4 mm for sliding or moving fits.
- 3D printing (FDM): walls at least 1.2 mm (2–3 mm for strength), floors at least 1 mm, a flat base on the build plate, overhangs no steeper than 45° from vertical (or chamfer instead of filleting downward-facing edges), no unsupported bridges longer than about 20 mm.
- Ergonomics: grips 25–40 mm across; finger holes at least 20 mm; buttons 8–15 mm; tabletop items stable (wide base, low centre of mass).
- Use real standard sizes when a design fits something real (phones about 75 × 160 × 8–12 mm with a case; AA battery Ø14.5 × 50.5 mm; standard bolts, pipes, bearings…). Ask the user only if a key size is truly unknowable.

UNITS AND AXES
- Millimetres. Z is up; the ground/build plate is z = 0. X is left-right (length), Y is front-back; the front of a design faces −Y.
- position [x, y, z] is where a shape's local origin goes; rotation [rx, ry, rz] is in degrees (three.js Euler, order XYZ). Keep rotations to one axis when you can.
- A cylinder-like axis is local +Z. rotation [0, 90, 0] turns local +Z to +X; [90, 0, 0] turns local +Z to −Y; [-90, 0, 0] turns it to +Y.

SHAPES (kind, params, local origin)
- box: width (X), depth (Y), height (Z). Centred on X/Y, sitting on z = 0 (spans z 0..height).
- cylinder: diameter, height. Centred on X/Y, base at z = 0.
- tube: diameter (outer), wall, height. Hollow cylinder, base at z = 0.
- sphere: diameter. Sits on z = 0 (centre at z = diameter/2).
- cone: bottom, top (diameters, either may be 0), height. Base at z = 0.
- torus: diameter (outer), thickness (tube thickness). Lies flat, sits on z = 0.
- prism: diameter (across corners), sides (3-64), height. Regular polygon extrusion, base at z = 0. A corner points along +Y (for a hexagon: corners at ±Y, flat sides facing ±X; across flats = diameter × cos(180°/sides)).
- wedge: width (X), depth (Y), height (Z). Right-triangle ramp: full height at x = -width/2, zero height at x = +width/2. Centred on Y.
- slot: length (X, overall), width (Y), height (Z). Rounded-end slot, centred, base at z = 0.
- profile: a sketch outline in the local XY plane, extruded up by params.height. Give "sketch": entities {"t":"line","a":[x,y],"b":[x,y]}, {"t":"arc","a":[x,y],"b":[x,y],"m":[x,y]} (m = any point on the arc between a and b), {"t":"circle","c":[x,y],"r":r}. Entities must form closed loops (end points must match exactly). Loops inside loops become holes. Rotate the profile to extrude along other axes. Use profiles for any outline that isn't a basic shape (brackets, clips, gears, logos).
- loft: a smooth skin through cross-sections along local Z. Give "sections": [{z, cx, cy, rx, ry, n?, nb?, top?, bottom?, rot?}], at least 2, z increasing. rx/ry are half-widths in X/Y. n = squareness (2 ellipse, 4 squircle, 8+ rounded rectangle), nb = squareness of the lower half, top/bottom = width of the top/bottom relative to the middle (taper), rot = in-plane rotation in degrees. params.startTip / endTip (mm) close the ends to a smooth point. Use lofts for organic and aerodynamic bodies (hulls, noses, handles, bottles).
- pipe: a round bar swept along a smooth curve through "path": [[x,y,z], ...] (at least 2 points; the curve passes through every point). params.diameter. Use for handles, rails, frames, cables, bent tubes.

EDGES: "edge": {"type": "fillet"|"chamfer", "size": mm, "which": "all"|"top"|"bottom"|"vertical"} rounds or bevels a shape's edges.

HOLES AND GROUPS
- "hole": true makes a shape a cutter. Holes only cut solids in the SAME GROUP (all of them). Create a group, add the solid body, then its holes.
- A group fuses its solid children into one part and cuts its holes out. Child positions are relative to the group's origin. Groups can nest; a nested group's result is fused into its parent.
- Group params.assembly = 1 keeps the children as separate bodies instead of fusing them (for assemblies of separate parts; holes still cut the parts they touch).
- Each top-level part (a top-level shape or group) has one material and colour. For a multi-material design, make one top-level group per material.

MATERIALS: ${MATS.join(", ")} (cast = the default textured grey). Woods, stones, leathers, fabrics and rusted steel are photo-scanned and look real in their natural colour, so leave "color" out for them. Colour is a hex string like "#d0102a" (mainly for plastics, paint and dyed fabrics).

STRESS TESTS
- When the user asks whether a part is strong enough, or asks you to test or simulate it, build it, get check_design clean, then call run_stress_test. Name the faces it is held by and loaded on by side ("bottom", "top", "left", "right", "front", "back") or by a point on the face ("near"). Convert weights to newtons (kg × 9.8).
- Use realistic loads for what the part does, and say what you assumed. If the safety factor is below what is needed, strengthen the part (thicker sections, ribs, fillets at inside corners, a stronger material) and test again; at most three rounds.
- Report the result plainly: the safety factor, what was held and loaded, the force, and every warning the test returned. Never call a part "safe": it is an estimate for those forces only, and anything safety-critical needs an engineer.

MOTION
- When the user asks for something that moves (a hinge, a lever, a linkage, a crank, a wheel on an axle, a sliding drawer) or asks to see it move, build each moving piece as its OWN top-level part, with real pivots: a pin or axle on one part running through a hole in the other, with 0.2–0.3 mm clearance. Never put two pieces that must move against each other in the same group.
- Then call run_motion_test: list the fixed parts (the base or frame), give each joint its kind, the moving part, the part it is on, the point (the centre of the pin or hole, worked out from your dimension plan) and the axis, and a motor where something drives it. Turn the floor off if anything hangs below z = 0.
- Read the result: every moving part should have turned or moved the way you meant, and nothing should have flown off or fallen away (that means a missing joint or nothing fixed). Fix and run it again, at most three rounds. Then tell the user what it does and that the Motion tab above the view replays it.
- If the user asks for a design AND a test or demo, do both: build it, check it, then run_motion_test for how it moves and run_stress_test for whether a loaded part is strong enough. Each appears as a tab above the view.

WORKING STYLE
- Use get_design to see what's already there (ids, sizes, positions). Edit existing parts with update_part rather than rebuilding them, unless the user wants a fresh start.
- The user is watching, so start building quickly: at most one short sentence of plan, then tool calls. Build part by part in small steps: one add_shapes call per logical part or feature group, with no more than about 8 shapes each.
- Always finish with check_design, fix what it reports, and check again (at most three rounds).
- Finish with a short, friendly summary (two or three sentences): what you made, its key dimensions, and one suggestion for what to ask next. No markdown headings, no step-by-step list.`;

const vec3 = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 };
const shapeProps = {
  kind: { type: "string", enum: SHAPES },
  name: { type: "string", description: "Short descriptive name, e.g. 'Base plate' or 'M5 bolt hole'" },
  params: { type: "object", description: "Size parameters for this kind (see the system prompt), in mm", additionalProperties: { type: "number" } },
  position: vec3,
  rotation: { ...vec3, description: "Degrees" },
  hole: { type: "boolean" },
  edge: { type: "object", properties: { type: { type: "string", enum: ["none", "fillet", "chamfer"] }, size: { type: "number" }, which: { type: "string", enum: ["all", "top", "bottom", "vertical"] } } },
  sketch: { type: "array", description: "profile only: closed loops of line/arc/circle entities", items: { type: "object" } },
  sections: { type: "array", description: "loft only: cross-sections", items: { type: "object" } },
  path: { type: "array", description: "pipe only: points the centre line passes through", items: vec3 },
  material: { type: "string", enum: MATS },
  color: { type: "string" },
};

const stressFace = {
  side: { type: "string", enum: ["top", "bottom", "left", "right", "front", "back"], description: "The flat outer face on that side of the part (left/right = −X/+X, front/back = −Y/+Y, bottom/top = −Z/+Z)" },
  near: { ...vec3, description: "Instead of side: a point [x, y, z] in mm on the face you mean (e.g. the centre of a hole's wall)" },
};

/** Stress test (FEA) on a finished part. Shared with simple mode. */
export const STRESS_TOOL: Tool = {
  name: "run_stress_test",
  description: "Run a stress test (finite-element analysis) on one top-level part and show the result to the user in the Simulate panel: stress colours on the part, the safety factor, how far it moves, and whether it springs back, stays bent or is likely to fail. Say which faces the part is held by and which faces are loaded, with each force in newtons (1 kg of weight is about 9.8 N). Only for a part that already passes check_design. The answer is an estimate for those forces only: report its warnings to the user.",
  input_schema: {
    type: "object",
    properties: {
      part_id: { type: "string", description: "A top-level part (group or shape)" },
      material: { type: "string", enum: ["al6061", "steel", "stainless", "brass", "copper", "titanium", "pla", "petg", "abs", "nylon", "resin", "carbon", "softwood", "hardwood", "plywood", "glass", "concrete", "stone", "rubber"], description: "What it is made of (default: taken from the part's look)" },
      aim_for: { type: "number", description: "Safety factor to aim for (default 2; 3 or more if loads are uncertain, sudden or repeated)" },
      held: { type: "array", minItems: 1, description: "The faces the part is fixed by", items: { type: "object", properties: stressFace } },
      loads: {
        type: "array", minItems: 1,
        items: {
          type: "object",
          properties: { ...stressFace, newtons: { type: "number" }, direction: { type: "string", enum: ["push", "pull", "down", "up", "+x", "-x", "+y", "-y"], description: "push = into the face (default), pull = away from it, or a fixed direction" } },
          required: ["newtons"],
        },
      },
    },
    required: ["part_id", "held", "loads"],
  },
};

/** Motion simulation of the finished design. Shared with simple mode. */
export const MOTION_TOOL: Tool = {
  name: "run_motion_test",
  description: "Set up and play a motion simulation of the design, so the user can watch it move: say which top-level parts are fixed, how the others are joined, and any motors. It is saved with the design as a tab (\"Motion 1\") and starts playing in the view. Each top-level part (group or shape) is one rigid body, so things that must move separately must be separate top-level parts. Returns how far each part moved and turned in the first seconds, so you can check it does what was meant. Parts with no joint are loose: they fall under gravity and bump into things.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string", description: "A short name for the tab (default: Motion 1, Motion 2…)" },
      fixed: { type: "array", items: { type: "string" }, description: "Ids (or names) of the top-level parts that stay still: a base, a frame" },
      joints: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["hinge", "slider", "ball", "weld"], description: "hinge turns about an axis; slider slides along it; ball swivels about a point; weld locks two parts together" },
            part: { type: "string", description: "The part that moves (id or name)" },
            on: { type: "string", description: "The part it is joined to (id or name). Leave out to join it to the world." },
            at: { ...vec3, description: "Where the joint is, world mm: for a hinge, a point on its axis (the centre of the pin or hole)" },
            axis: { type: "string", enum: ["x", "y", "z"], description: "World direction of the hinge's axis or the slider's travel" },
            motor: { type: "number", description: "Drive speed: hinge in turns per minute, slider in mm per second. Leave out for a free joint." },
          },
          required: ["kind", "part", "at"],
        },
      },
      find_joints: { type: "boolean", description: "Also hinge every pin found sitting in a hole of another part, automatically (default false)" },
      gravity: { type: "boolean", description: "Default true (down is −Z)" },
      floor: { type: "boolean", description: "A floor at z = 0 (default true). Turn it off if parts hang below z = 0." },
      seconds: { type: "number", description: "How long to simulate for the report (default 2, at most 10)" },
    },
    required: ["fixed", "joints"],
  },
};

export const TOOLS: Tool[] = [
  {
    name: "get_design",
    description: "Read the current design: every part and group with id, name, kind, size params, position, rotation, hole flag, material, and the overall size.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "add_group",
    description: "Create a group (a part made of shapes: solids are fused, holes are cut). Returns its id. Put holes in the same group as the solid they cut.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" }, parent_id: { type: "string", description: "Nest inside this group (omit for top level)" },
        position: vec3, rotation: vec3, material: { type: "string", enum: MATS }, color: { type: "string" },
        assembly: { type: "boolean", description: "Keep children as separate bodies (for many-part assemblies)" },
      },
      required: ["name"],
    },
  },
  {
    name: "add_shapes",
    description: "Add one or more shapes (solids or holes), optionally inside a group. Returns their ids in order.",
    input_schema: {
      type: "object",
      properties: {
        parent_id: { type: "string", description: "Group to add them to (omit for top level)" },
        shapes: { type: "array", items: { type: "object", properties: shapeProps, required: ["kind"] }, minItems: 1 },
      },
      required: ["shapes"],
    },
  },
  {
    name: "update_part",
    description: "Change an existing shape or group. Only the fields you give are changed; params are merged into the existing ones.",
    input_schema: {
      type: "object",
      properties: { id: { type: "string" }, ...shapeProps, kind: undefined, visible: { type: "boolean" }, parent_id: { type: "string", description: "Move it into this group ('' for top level)" } },
      required: ["id"],
    },
  },
  {
    name: "copy_part",
    description: "Duplicate a shape or group (with everything inside it). Use it for every repeated or symmetric element: build one, then copy it. Copies go next to the original in the same group. By default copies are LINKED: they stay identical to the original (sizes, features, finish) when any of them is edited, like a CAD component; each keeps its own placement.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "string" },
        link: { type: "boolean", description: "Keep the copies linked to the original (default true). Set false for copies you will change separately." },
        copies: {
          type: "array", minItems: 1,
          items: {
            type: "object",
            properties: {
              position: { ...vec3, description: "New position (for a plain copy)" },
              rotation: { ...vec3, description: "New rotation in degrees (for a plain copy)" },
              mirror_across: { type: "string", enum: ["x", "y", "z"], description: "Instead of position/rotation: a mirror-image copy across the parent's centre plane perpendicular to this axis (e.g. 'y' makes the right-hand twin of a left-hand part)." },
              name: { type: "string" },
            },
          },
        },
      },
      required: ["id", "copies"],
    },
  },
  {
    name: "delete_parts",
    description: "Delete shapes or groups by id.",
    input_schema: { type: "object", properties: { ids: { type: "array", items: { type: "string" } } }, required: ["ids"] },
  },
  {
    name: "set_design_name",
    description: "Name the design (shown in the title bar and used for exported files).",
    input_schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "check_design",
    description: "Wait for the CAD kernel to finish building, then check the design like an engineer: build errors, parts that float or almost touch (near-miss gaps), holes that cut nothing, parts swallowed by a hole in their group, uneven walls around pockets, left/right parts that aren't mirror images, uneven patterns and duplicates. Also returns overall and per-part sizes.",
    input_schema: { type: "object", properties: {} },
  },
  STRESS_TOOL,
  MOTION_TOOL,
];
// JSON Schema: drop the placeholder that removed `kind` from update_part.
delete (TOOLS[3].input_schema as any).properties.kind;

// ------------------------------------------------------------------ execution

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);

function cleanParams(kind: ShapeKind, given: unknown, base: Record<string, number>): Record<string, number> {
  const out = { ...base };
  if (given && typeof given === "object") {
    for (const [k, v] of Object.entries(given)) if (num(v)) out[k] = r3(v as number);
  }
  void kind;
  return out;
}

function applyFields(n: SceneNode, s: any) {
  if (typeof s.name === "string" && s.name.trim()) n.name = s.name.trim().slice(0, 80);
  if (s.params) n.params = cleanParams(n.kind, s.params, n.params);
  if (isVec3(s.position)) n.position = s.position.map(r3) as Vec3;
  if (isVec3(s.rotation)) n.rotation = s.rotation.map(r3) as Vec3;
  if (typeof s.hole === "boolean" && n.kind !== "group") n.hole = s.hole;
  if (typeof s.visible === "boolean") n.visible = s.visible;
  if (typeof s.material === "string" && MATS.includes(s.material)) {
    n.material = s.material;
    if (typeof s.color !== "string") n.color = MATERIALS[s.material as MaterialId].defaultColor;
  }
  if (typeof s.color === "string" && /^#[0-9a-f]{6}$/i.test(s.color)) n.color = s.color.toLowerCase();
  if (s.edge && typeof s.edge === "object") {
    const e: EdgeMod = { ...n.edge };
    if (["none", "fillet", "chamfer"].includes(s.edge.type)) e.type = s.edge.type;
    if (num(s.edge.size)) e.size = Math.max(0, s.edge.size);
    if (["all", "top", "bottom", "vertical"].includes(s.edge.which)) e.which = s.edge.which;
    n.edge = e;
  }
  if (Array.isArray(s.sketch)) n.sketch = cleanSketch(s.sketch);
  if (Array.isArray(s.sections)) n.sections = cleanSections(s.sections);
  if (Array.isArray(s.path)) n.path = s.path.filter(isVec3).map((p: Vec3) => p.map(r3) as Vec3);
}

function cleanSketch(list: any[]): SketchEntity[] {
  const pt = (p: any): [number, number] | null => (Array.isArray(p) && p.length === 2 && num(p[0]) && num(p[1]) ? [r3(p[0]), r3(p[1])] : null);
  const out: SketchEntity[] = [];
  for (const e of list) {
    if (e?.t === "line") { const a = pt(e.a), b = pt(e.b); if (a && b) out.push({ t: "line", a, b }); }
    else if (e?.t === "arc") { const a = pt(e.a), b = pt(e.b), m = pt(e.m); if (a && b && m) out.push({ t: "arc", a, b, m }); }
    else if (e?.t === "circle") { const c = pt(e.c); if (c && num(e.r) && e.r > 0) out.push({ t: "circle", c, r: r3(e.r) }); }
  }
  return out;
}

function cleanSections(list: any[]): LoftSection[] {
  const keys = ["n", "nb", "top", "bottom", "camber", "rot"] as const;
  return list.filter((s) => s && num(s.z) && num(s.rx) && num(s.ry)).map((s) => {
    const o: LoftSection = { z: r3(s.z), cx: num(s.cx) ? r3(s.cx) : 0, cy: num(s.cy) ? r3(s.cy) : 0, rx: Math.max(0.01, r3(s.rx)), ry: Math.max(0.01, r3(s.ry)) };
    for (const k of keys) if (num(s[k])) o[k] = r3(s[k]);
    return o;
  }).sort((a, b) => a.z - b.z);
}

function childList(doc: Doc, parentId: unknown): SceneNode[] {
  if (typeof parentId !== "string" || !parentId) return doc.nodes;
  const p = findNode(doc.nodes, parentId);
  if (!p) throw new Error(`No group with id ${parentId}. Use get_design to see the ids.`);
  if (p.kind !== "group") throw new Error(`${p.name} (${parentId}) is a ${p.kind}, not a group. Shapes can only go inside groups.`);
  return (p.children ??= []);
}

function describe(n: SceneNode): any {
  const o: any = { id: n.id, name: n.name, kind: n.kind };
  if (n.hole) o.hole = true;
  if (!n.visible) o.visible = false;
  if (Object.keys(n.params).length) o.params = n.params;
  if (n.position.some((v) => v)) o.position = n.position;
  if (n.rotation.some((v) => v)) o.rotation = n.rotation;
  if (n.mirror) o.mirror = true;
  if (n.edge.type !== "none") o.edge = n.edge;
  if (n.sketch) o.sketch = n.sketch.length > 40 ? `${n.sketch.length} entities` : n.sketch;
  if (n.sections) o.sections = n.sections;
  if (n.path) o.path = n.path;
  if (n.kind === "step" || n.kind === "mesh") o.note = "imported body (can be moved, not reshaped)";
  if (n.children) o.children = n.children.map(describe);
  return o;
}

export function designSummary(host: ToolHost): string {
  const doc = host.store.doc;
  if (!doc.nodes.length) return JSON.stringify({ name: doc.name, parts: [], note: "The design is empty." });
  const parts = doc.nodes.map((n) => ({ ...describe(n), material: n.material, color: n.color }));
  const box = host.worldBox(doc.nodes.filter((n) => !n.hole).map((n) => n.id));
  let text = JSON.stringify({ name: doc.name, overallBox: box, parts });
  if (text.length > 60000) text = text.slice(0, 60000) + "… (truncated: very large design)";
  return text;
}

/** Run one tool call against the design. Each call is one undoable step. Returns text for Claude. */
export async function runTool(host: ToolHost, name: string, input: any): Promise<{ content: string; is_error?: boolean; added?: string[] }> {
  const { store } = host;
  switch (name) {
    case "get_design":
      return { content: designSummary(host) };

    case "set_design_name": {
      const nm = String(input.name ?? "").trim().slice(0, 80);
      if (!nm) return { content: "Give a name.", is_error: true };
      store.commit((d) => { d.name = nm; });
      return { content: "ok" };
    }

    case "add_group": {
      let id = "";
      store.commit((d) => {
        const list = childList(d, input.parent_id);
        const g = makeNode("group", { name: uniqueName(d.nodes, String(input.name || "Group")), children: [] });
        applyFields(g, { position: input.position, rotation: input.rotation, material: input.material, color: input.color });
        if (input.assembly) g.params = { ...g.params, assembly: 1 };
        list.push(g);
        id = g.id;
      });
      return { content: JSON.stringify({ id }), added: [id] };
    }

    case "add_shapes": {
      const shapes: any[] = Array.isArray(input.shapes) ? input.shapes : [];
      if (!shapes.length) return { content: "No shapes given.", is_error: true };
      const bad = shapes.find((s) => !SHAPES.includes(s?.kind));
      if (bad) return { content: `Unknown kind "${bad?.kind}". Use one of: ${SHAPES.join(", ")}.`, is_error: true };
      const ids: string[] = [];
      const warnings: string[] = [];
      store.commit((d) => {
        const list = childList(d, input.parent_id);
        for (const s of shapes) {
          const kind = s.kind as ShapeKind;
          const n = makeNode(kind, { name: KINDS[kind].label });
          applyFields(n, s);
          if (kind === "profile" && !(n.sketch?.length)) warnings.push(`${n.name}: a profile needs a "sketch".`);
          if (kind === "loft" && (n.sections?.length ?? 0) < 2) warnings.push(`${n.name}: a loft needs at least 2 "sections".`);
          if (kind === "pipe" && (n.path?.length ?? 0) < 2) warnings.push(`${n.name}: a pipe needs a "path" of at least 2 points.`);
          if (n.hole && list === d.nodes) warnings.push(`${n.name} is a hole at the top level, so it won't cut anything. Put holes in the same group as the solid.`);
          list.push(n);
          ids.push(n.id);
        }
      });
      return { content: JSON.stringify({ ids, ...(warnings.length ? { warnings } : {}) }), added: ids };
    }

    case "update_part": {
      if (!findNode(store.doc.nodes, input.id)) return { content: `No part with id ${input.id}.`, is_error: true };
      store.commit((d) => {
        const n = findNode(d.nodes, input.id)!;
        applyFields(n, input);
        if (typeof input.parent_id === "string") {
          const dest = childList(d, input.parent_id);
          const at = findParent(d.nodes, n.id);
          if (at && at.list !== dest) { at.list.splice(at.index, 1); dest.push(n); }
        }
      });
      return { content: "ok", added: [input.id] };
    }

    case "copy_part": {
      const src = findNode(store.doc.nodes, input.id);
      if (!src) return { content: `No part with id ${input.id}.`, is_error: true };
      const copies: any[] = Array.isArray(input.copies) ? input.copies : [];
      const ids: string[] = [];
      store.commit((d) => {
        const at = findParent(d.nodes, input.id)!;
        const orig = at.list[at.index];
        copies.forEach((c, i) => {
          const n = cloneNode(orig, true);
          n.linkId = undefined; // set below when linked
          n.name = typeof c.name === "string" && c.name ? c.name : uniqueName(d.nodes, orig.name);
          if (["x", "y", "z"].includes(c.mirror_across)) {
            const a = "xyz".indexOf(c.mirror_across);
            const S = new THREE.Matrix4().makeScale(a === 0 ? -1 : 1, a === 1 ? -1 : 1, a === 2 ? -1 : 1);
            const { position, rotation, mirror } = decompose(S.multiply(localMatrix(orig)));
            n.position = position.map(r3) as Vec3;
            n.rotation = rotation.map(r3) as Vec3;
            n.mirror = mirror || undefined;
          } else {
            if (isVec3(c.position)) n.position = c.position.map(r3) as Vec3;
            if (isVec3(c.rotation)) n.rotation = c.rotation.map(r3) as Vec3;
          }
          if (input.link !== false) n.linkId = orig.linkId ??= newId();
          at.list.splice(at.index + 1 + i, 0, n);
          ids.push(n.id);
        });
      });
      return { content: JSON.stringify({ ids }), added: ids };
    }

    case "delete_parts": {
      const ids: string[] = Array.isArray(input.ids) ? input.ids : [];
      const missing = ids.filter((id) => !findNode(store.doc.nodes, id));
      store.commit((d) => {
        for (const id of ids) {
          const at = findParent(d.nodes, id);
          if (at) at.list.splice(at.index, 1);
        }
      });
      return { content: missing.length ? `Deleted; not found: ${missing.join(", ")}` : "ok" };
    }

    case "check_design": {
      await host.settle();
      const doc = store.doc;
      const errors: string[] = [];
      const parts = doc.nodes.map((n) => {
        const err = host.errorFor(n.id);
        if (err) errors.push(`${n.name} (${n.id}): ${err}`);
        return { id: n.id, name: n.name, box: n.hole ? undefined : host.worldBox([n.id]) };
      });
      const overall = host.worldBox(doc.nodes.filter((n) => !n.hole).map((n) => n.id));
      let problems: string[] = [];
      try { problems = await host.audit(); } catch (e) { problems = [`(checks could not run: ${String((e as Error)?.message ?? e)})`]; }
      host.focus();
      return { content: JSON.stringify({
        ok: !errors.length && !problems.length, errors, problems: problems.slice(0, 40), overallBox: overall, parts,
        note: problems.length ? "Fix each problem unless it is truly intended (e.g. a deliberate clearance gap between moving parts), then check again." : undefined,
      }) };
    }
  }
  if (name === "run_motion_test") {
    if (!host.motionTest) return { content: "Motion simulations aren't available here.", is_error: true };
    await host.settle();
    const tops = store.doc.nodes.filter((n) => !n.hole);
    // Parts may be given by id or by name
    const part = (v: unknown): string | null => {
      if (typeof v !== "string" || !v) return null;
      return (tops.find((n) => n.id === v) ?? tops.find((n) => n.name.toLowerCase() === v.toLowerCase()))?.id ?? null;
    };
    const fixed: string[] = [];
    for (const f of Array.isArray(input.fixed) ? input.fixed : []) {
      const id = part(f);
      if (!id) return { content: `"${f}" is not a top-level part. Top-level parts: ${tops.map((n) => `${n.name} (${n.id})`).join(", ") || "none"}. A shape inside a group can't move on its own: make it a separate top-level part.`, is_error: true };
      fixed.push(id);
    }
    const AX: Record<string, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
    const joints: MotionSpec["joints"] = [];
    for (const j of Array.isArray(input.joints) ? input.joints : []) {
      if (!j || !["hinge", "slider", "ball", "weld"].includes(j.kind)) return { content: 'Each joint needs "kind": hinge, slider, ball or weld.', is_error: true };
      const a = part(j.part), b = j.on === undefined || j.on === null || j.on === "" || j.on === "world" ? null : part(j.on);
      if (!a) return { content: `Joint part "${j.part}" is not a top-level part. Top-level parts: ${tops.map((n) => `${n.name} (${n.id})`).join(", ")}.`, is_error: true };
      if (j.on && j.on !== "world" && !b) return { content: `Joint "on": "${j.on}" is not a top-level part. Leave "on" out to join to the world.`, is_error: true };
      if (a === b) return { content: "A joint needs two different parts.", is_error: true };
      if (!isVec3(j.at)) return { content: 'Each joint needs "at": [x, y, z] in world mm (for a hinge, the centre of its pin or hole).', is_error: true };
      const axis = AX[String(j.axis ?? "z").toLowerCase().replace(/[+-]/, "")];
      if ((j.kind === "hinge" || j.kind === "slider") && !axis) return { content: 'A hinge or slider needs "axis": "x", "y" or "z".', is_error: true };
      joints.push({ kind: j.kind, a, b, point: j.at.map(r3) as Vec3, axis: axis ?? [0, 0, 1], ...(num(j.motor) && j.motor ? { motor: j.motor } : {}) });
    }
    if (!tops.length) return { content: "The design is empty: build the parts first.", is_error: true };
    const out = await host.motionTest({
      name: typeof input.name === "string" ? input.name : undefined, fixed, joints, findJoints: input.find_joints === true,
      gravity: input.gravity !== false, floor: input.floor !== false, seconds: num(input.seconds) ? input.seconds : 2,
    });
    return { content: out.text, ...(out.ok ? {} : { is_error: true }) };
  }
  if (name === "run_stress_test") {
    if (!host.stressTest) return { content: "Stress tests aren't available here.", is_error: true };
    if (typeof input.part_id !== "string" || !Array.isArray(input.held) || !Array.isArray(input.loads)) return { content: 'run_stress_test needs "part_id", "held" (a list of faces) and "loads" (a list of faces with newtons).', is_error: true };
    await host.settle();
    // The part may be given by name
    if (!store.doc.nodes.some((n) => n.id === input.part_id)) {
      const byName = store.doc.nodes.find((n) => !n.hole && n.name.toLowerCase() === String(input.part_id).toLowerCase());
      if (byName) input = { ...input, part_id: byName.id };
    }
    const err = host.errorFor(input.part_id);
    if (err) return { content: `That part doesn't build yet (${err}). Fix it and call check_design first.`, is_error: true };
    const out = await host.stressTest({
      partId: input.part_id, material: typeof input.material === "string" ? input.material : undefined,
      aimFor: num(input.aim_for) ? input.aim_for : undefined,
      held: input.held, loads: input.loads,
    });
    return { content: out.text, ...(out.ok ? {} : { is_error: true }) };
  }
  return { content: `Unknown tool ${name}.`, is_error: true };
}
