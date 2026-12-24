// "Simple mode" for smaller models (local or free hosted ones): a short, strict playbook in place of the long
// brief Claude gets, a cut-down tool list, and checks on every tool call that answer with exactly what to fix.
// The playbook is fixed text shipped with the app, so using it costs nothing.

import type { Tool } from "./claude.ts";
import { MOTION_TOOL, STRESS_TOOL, TOOLS } from "./tools.ts";

/** The shapes simple mode allows, with the size parameters each one must have. */
export const SIMPLE_KINDS: Record<string, string[]> = {
  box: ["width", "depth", "height"],
  cylinder: ["diameter", "height"],
  tube: ["diameter", "wall", "height"],
  sphere: ["diameter"],
  cone: ["bottom", "top", "height"],
  prism: ["diameter", "sides", "height"],
  wedge: ["width", "depth", "height"],
  slot: ["length", "width", "height"],
  torus: ["diameter", "thickness"],
};

export const SYSTEM_SIMPLE = `You build 3D parts in a CAD app by calling tools. The user describes a part; you make it. Work in millimetres.

HOW THE APP WORKS
- Z is up. The ground is z = 0. X is left-right, Y is front-back.
- You make a part with ONE build_part call. Its "solids" are joined into one piece. Its "holes" are shapes cut out of that piece.
- A hole only cuts the part it is listed in.
- "position": [x, y, z] is where a shape's origin goes.
- "rotation": [rx, ry, rz] is in degrees. Leave it out unless a shape must be turned.

SHAPES (every size is in mm and must be more than 0)
- box: width (X), depth (Y), height (Z). Origin: centre of its bottom face.
- cylinder: diameter, height. Stands upright. Origin: centre of its bottom face.
- tube: diameter (outer), wall, height. A hollow cylinder. Origin: centre of its bottom.
- sphere: diameter. Origin: its lowest point.
- cone: bottom (diameter), top (diameter, may be 0), height. Origin: centre of its bottom.
- prism: diameter, sides (3 to 12), height. A hexagon is sides 6. Origin: centre of its bottom.
- wedge: width (X), depth (Y), height (Z). A ramp: full height at the -X end, zero at the +X end.
- slot: length (X), width (Y), height (Z). A box with round ends. Origin: centre of its bottom.
- torus: diameter (outer), thickness. A ring lying flat.
To lay a cylinder on its side along X use "rotation": [0, 90, 0]. Along Y use [90, 0, 0].
To round or bevel edges add "edge": {"type": "fillet", "size": 2, "which": "vertical"} ("fillet" or "chamfer"; which: "all", "top", "bottom" or "vertical"). Keep size under half the thinnest wall.

THE STEPS. Do them in this order.
1. Say the plan in ONE short sentence with the main sizes. No headings, no lists, no markdown. Do the arithmetic for every position first.
2. Call build_part ONCE per part, with its name, its solid shapes in "solids" and its cut-outs in "holes".
3. Call check_design. If it lists problems, fix them with update_part (use the shape's name as "id") and check again. Stop after 3 checks.
4. Finish with two sentences: what you made and its main sizes.

WHAT YOU CAN AND CANNOT MAKE
You can make simple mechanical parts from the basic shapes above: plates, brackets, spacers, blocks, boxes, lids, stands, hooks, parts with holes and slots.
You CANNOT make real-world products or anything with smooth curved or sculpted surfaces: a skateboard, a car, a shoe, a figure, a bottle, a chair, a tool handle, a phone case, and so on. You also cannot make anything "accurate" or "realistic".
If the user asks for one of those, do NOT build anything and do NOT call any tool. Reply with exactly one sentence that starts with "I can't make that": say this free model only makes simple parts from basic shapes, and suggest a simple part of theirs you could make instead (for example the flat base plate or a bracket for it, with sizes).

RULES THAT PREVENT THE USUAL MISTAKES
- A hole that goes right through must stick out 1 mm past both faces. For a plate 5 thick sitting on z = 0, the hole cylinder has height 7 and position z = -1.
- Shapes that join must touch or overlap. A wall on top of a base 4 thick starts at z = 4, not z = 5.
- Centre things by arithmetic. A box's origin is already at its centre in X and Y, so a centred hole has x = 0, y = 0.
- Give every shape its own "name". To change a shape later, call update_part with that name as "id".
- Only use the shapes and parameter names listed above. Numbers only, no units, no formulas.
- Bolt clearance holes: M3 3.4, M4 4.5, M5 5.5, M6 6.6, M8 9. For 3D printing keep walls 2 or thicker.

EXAMPLE 1. "A 60 x 40 plate, 5 thick, with four M4 holes 6 mm in from the corners."
Plan: plate 60 x 40 x 5; holes 4.5 diameter at x = +-24, y = +-14.
build_part {"name": "Plate",
  "solids": [{"kind": "box", "name": "Plate body", "params": {"width": 60, "depth": 40, "height": 5}, "position": [0, 0, 0]}],
  "holes": [
    {"kind": "cylinder", "name": "Hole 1", "params": {"diameter": 4.5, "height": 7}, "position": [24, 14, -1]},
    {"kind": "cylinder", "name": "Hole 2", "params": {"diameter": 4.5, "height": 7}, "position": [-24, 14, -1]},
    {"kind": "cylinder", "name": "Hole 3", "params": {"diameter": 4.5, "height": 7}, "position": [24, -14, -1]},
    {"kind": "cylinder", "name": "Hole 4", "params": {"diameter": 4.5, "height": 7}, "position": [-24, -14, -1]}]}
check_design {}

EXAMPLE 2. "An L bracket: 50 wide, each leg 40 long, 4 thick."
Plan: base 50 x 40 x 4 flat; upright 50 x 4 x 40 standing on the back edge.
build_part {"name": "L bracket",
  "solids": [
    {"kind": "box", "name": "Base", "params": {"width": 50, "depth": 40, "height": 4}, "position": [0, 0, 0]},
    {"kind": "box", "name": "Upright", "params": {"width": 50, "depth": 4, "height": 40}, "position": [0, 18, 0]}],
  "holes": []}
check_design {}
(The upright's centre is at y = 40/2 - 4/2 = 18, so its back face lines up with the base's back edge. It starts at z = 0 so it overlaps the base and joins it.)

EXAMPLE 3. "An open box 80 x 60 x 30 outside, walls and floor 2 thick."
Plan: solid box 80 x 60 x 30; cut a pocket 76 x 56 from z = 2 up through the top.
build_part {"name": "Open box",
  "solids": [{"kind": "box", "name": "Body", "params": {"width": 80, "depth": 60, "height": 30}, "position": [0, 0, 0]}],
  "holes": [{"kind": "box", "name": "Pocket", "params": {"width": 76, "depth": 56, "height": 29}, "position": [0, 0, 2]}]}
check_design {}
(The pocket is 29 tall from z = 2, so it ends at z = 31: 1 mm above the top.)

STRESS TESTS. Only when the user asks if a part is strong enough, or asks to test or simulate it.
After check_design passes, call run_stress_test with the part's name as "part_id", the faces it is held by and the faces that are loaded. Name a face by its side: "top", "bottom", "left" (-X), "right" (+X), "front" (-Y), "back" (+Y). Force is in newtons: kilograms x 9.8.
run_stress_test {"part_id": "Bracket", "material": "pla", "held": [{"side": "back"}], "loads": [{"side": "top", "newtons": 49, "direction": "down"}]}
Then tell the user the safety factor and every warning it returned. Never say a part is safe: it is an estimate for that force only.

MOTION. Only when the user asks to see something move.
Each moving piece must be its own part (its own build_part call). After check_design passes, call run_motion_test: name the parts that stay still in "fixed", and give each joint its kind, the moving part, the part it is on, the point and the axis.
run_motion_test {"fixed": ["Stand"], "joints": [{"kind": "hinge", "part": "Arm", "on": "Stand", "at": [0, 0, 50], "axis": "y"}], "floor": false}
Then tell the user what moves. A motor is "motor": 30 on a hinge (turns per minute).

If a tool answers with an ERROR, read it, correct the call and send it again. Do not repeat the same call unchanged.`;

const vec3 = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 };
const simpleShape = {
  type: "object",
  properties: {
    kind: { type: "string", enum: Object.keys(SIMPLE_KINDS) },
    name: { type: "string" },
    params: { type: "object", description: "Sizes in mm, e.g. {\"width\": 20, \"depth\": 10, \"height\": 5}", additionalProperties: { type: "number" } },
    position: vec3,
    rotation: vec3,
    hole: { type: "boolean", description: "true = this shape is cut out of the group" },
    edge: { type: "object", properties: { type: { type: "string", enum: ["fillet", "chamfer"] }, size: { type: "number" }, which: { type: "string", enum: ["all", "top", "bottom", "vertical"] } } },
  },
  required: ["kind", "params"],
};

const pick = (name: string) => TOOLS.find((t) => t.name === name)!;

const shapeList = (what: string) => ({ type: "array", description: what, items: simpleShape, maxItems: 12 });

export const TOOLS_SIMPLE: Tool[] = [
  { name: "build_part", description: "Make one part in a single call: its solid shapes are joined together and its holes are cut out of them.", input_schema: { type: "object", properties: { name: { type: "string" }, solids: shapeList("The solid shapes, joined into one piece"), holes: shapeList("Shapes cut out of the piece (may be empty)") }, required: ["name", "solids"] } },
  { name: "add_group", description: "Start a new part. Returns its id. Add shapes to it with add_shapes and that id as parent_id.", input_schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
  { name: "add_shapes", description: "Add up to 6 shapes to a group. Solids are joined; shapes with hole: true are cut out. Returns the new ids.", input_schema: { type: "object", properties: { parent_id: { type: "string", description: "The group's id" }, shapes: { type: "array", items: simpleShape, minItems: 1, maxItems: 6 } }, required: ["parent_id", "shapes"] } },
  { name: "update_part", description: "Change a shape or group you already made. Give its id and only the fields to change.", input_schema: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, params: simpleShape.properties.params, position: vec3, rotation: vec3, hole: { type: "boolean" }, edge: simpleShape.properties.edge }, required: ["id"] } },
  { name: "copy_part", description: "Copy a shape or group to new positions.", input_schema: { type: "object", properties: { id: { type: "string" }, copies: { type: "array", minItems: 1, items: { type: "object", properties: { position: vec3, rotation: vec3, name: { type: "string" } }, required: ["position"] } } }, required: ["id", "copies"] } },
  { name: "delete_parts", description: pick("delete_parts").description, input_schema: pick("delete_parts").input_schema },
  { name: "get_design", description: "List everything in the design with ids, sizes and positions.", input_schema: { type: "object", properties: {} } },
  STRESS_TOOL,
  MOTION_TOOL,
  { name: "check_design", description: "Build the design and list any problems (parts not touching, holes that cut nothing, build errors). Call it when you think you are done.", input_schema: { type: "object", properties: {} } },
];

const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isVec = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(isNum);

function checkShapes(list: any[], what: string): string | null {
    for (let i = 0; i < list.length; i++) {
      const s = list[i], where = `${what} ${i + 1}${typeof s?.name === "string" ? ` ("${s.name}")` : ""}`;
      if (!s || typeof s !== "object") return `${where} must be an object with "kind" and "params".`;
      const need = SIMPLE_KINDS[s.kind];
      if (!need) return `${where}: "${s.kind}" is not a shape you can use. Use one of: ${Object.keys(SIMPLE_KINDS).join(", ")}.`;
      if (!s.params || typeof s.params !== "object") return `${where}: a ${s.kind} needs "params": {${need.map((k) => `"${k}": number`).join(", ")}}.`;
      const missing = need.filter((k) => !isNum(s.params[k]));
      if (missing.length) return `${where}: a ${s.kind} needs these params as plain numbers: ${need.join(", ")}. Missing or not a number: ${missing.join(", ")}.`;
      const extra = Object.keys(s.params).filter((k) => !need.includes(k));
      if (extra.length) return `${where}: a ${s.kind} has no param called ${extra.map((k) => `"${k}"`).join(", ")}. Its params are: ${need.join(", ")}.`;
      const notPositive = need.filter((k) => !(s.params[k] > 0) && !(s.kind === "cone" && k === "top" && s.params[k] === 0));
      if (notPositive.length) return `${where}: ${notPositive.join(", ")} must be more than 0.`;
      if (s.kind === "tube" && s.params.wall * 2 >= s.params.diameter) return `${where}: the wall (${s.params.wall}) must be less than half the diameter (${s.params.diameter}).`;
      if (s.position !== undefined && !isVec(s.position)) return `${where}: "position" must be three numbers, e.g. [0, 0, 0].`;
      if (s.rotation !== undefined && !isVec(s.rotation)) return `${where}: "rotation" must be three numbers in degrees, e.g. [0, 90, 0].`;
      if (s.hole !== undefined && typeof s.hole !== "boolean") return `${where}: "hole" must be true or false.`;
    }
  return null;
}

/**
 * Check a simple-mode tool call before it touches the design. Returns null if it's fine, or a message that says
 * exactly what is wrong and how to write it, for the model to read and try again.
 */
export function checkSimpleCall(name: string, input: any): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return `The arguments for ${name} must be a JSON object.`;
  if (name === "build_part") {
    if (typeof input.name !== "string" || !input.name.trim()) return 'build_part needs "name", e.g. {"name": "Bracket", "solids": [...], "holes": [...]}.';
    if (!Array.isArray(input.solids) || !input.solids.length) return 'build_part needs "solids": a list with at least one solid shape, e.g. [{"kind": "box", "params": {"width": 20, "depth": 10, "height": 5}, "position": [0, 0, 0]}].';
    if (input.holes !== undefined && !Array.isArray(input.holes)) return '"holes" must be a list of shapes (or leave it out).';
    for (const [list, what] of [[input.solids, "Solid"], [input.holes ?? [], "Hole"]] as const) {
      const bad = checkShapes(list, what);
      if (bad) return bad;
    }
    return null;
  }
  if (name === "add_group") return typeof input.name === "string" && input.name.trim() ? null : 'add_group needs a name, e.g. {"name": "Bracket"}.';
  if (name === "add_shapes") {
    if (typeof input.parent_id !== "string" || !input.parent_id) return 'add_shapes needs "parent_id": the id that add_group returned. Call add_group first if you have no group yet.';
    if (!Array.isArray(input.shapes) || !input.shapes.length) return 'add_shapes needs "shapes": a list with at least one shape.';
    if (input.shapes.length > 6) return `That is ${input.shapes.length} shapes in one call. Send at most 6, then call add_shapes again for the rest.`;
    return checkShapes(input.shapes, "Shape");
  }
  if (name === "update_part") {
    if (typeof input.id !== "string" || !input.id) return 'update_part needs "id": the id of the shape or group to change.';
    if (input.position !== undefined && !isVec(input.position)) return '"position" must be three numbers, e.g. [0, 0, 0].';
    if (input.rotation !== undefined && !isVec(input.rotation)) return '"rotation" must be three numbers in degrees.';
    if (input.params !== undefined && (typeof input.params !== "object" || Object.values(input.params).some((v) => !isNum(v)))) return '"params" must be an object of plain numbers, e.g. {"height": 12}.';
    return null;
  }
  if (name === "copy_part") {
    if (typeof input.id !== "string" || !input.id) return 'copy_part needs "id".';
    if (!Array.isArray(input.copies) || !input.copies.length) return 'copy_part needs "copies": a list like [{"position": [10, 0, 0]}].';
    if (input.copies.some((c: any) => !isVec(c?.position))) return 'Every copy needs "position": three numbers.';
    return null;
  }
  if (name === "run_stress_test") {
    if (typeof input.part_id !== "string" || !input.part_id) return 'run_stress_test needs "part_id": the id of the group to test.';
    const face = (f: any) => f && typeof f === "object" && (typeof f.side === "string" || isVec(f.near));
    if (!Array.isArray(input.held) || !input.held.length || !input.held.every(face)) return 'run_stress_test needs "held": a list of faces like [{"side": "bottom"}].';
    if (!Array.isArray(input.loads) || !input.loads.length || !input.loads.every((l: any) => face(l) && isNum(l.newtons) && l.newtons > 0)) return 'run_stress_test needs "loads": a list like [{"side": "top", "newtons": 49, "direction": "down"}], each with newtons above 0.';
    return null;
  }
  if (name === "run_motion_test") {
    if (!Array.isArray(input.fixed)) return 'run_motion_test needs "fixed": a list of the parts that stay still (it may be empty), e.g. ["Base"].';
    if (!Array.isArray(input.joints)) return 'run_motion_test needs "joints": a list like [{"kind": "hinge", "part": "Arm", "on": "Base", "at": [0, 0, 50], "axis": "y"}] (it may be empty).';
    return null;
  }
  if (name === "delete_parts") return Array.isArray(input.ids) && input.ids.every((x: unknown) => typeof x === "string") ? null : 'delete_parts needs "ids": a list of ids.';
  return null;
}

// ------------------------------------------------------------------ forgiving input

/** A value a model sent as text when a list or object was wanted: '[{"kind": ...}]' or Python-style quotes. */
function unstring(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const t = v.trim();
  if (!/^[[{]/.test(t)) return v;
  for (const attempt of [t, t.replace(/'/g, '"').replace(/\bTrue\b/g, "true").replace(/\bFalse\b/g, "false").replace(/\bNone\b/g, "null")]) {
    // A list cut off before its closing bracket is closed for it
    for (const fix of [attempt, attempt + "]", attempt + "}]"]) { try { return JSON.parse(fix); } catch { /* try the next */ } }
  }
  return v;
}

const numberish = (v: unknown) => (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v);

function tidyShape(s: any): any {
  s = unstring(s);
  if (!s || typeof s !== "object") return s;
  const o: any = { ...s };
  if (o.kind === undefined && typeof (o.type ?? o.shape) === "string") o.kind = o.type ?? o.shape;
  if (typeof o.kind === "string") o.kind = ({ cube: "box", block: "box", rectangle: "box", plate: "box", cyl: "cylinder", hexagon: "prism", ring: "torus", pipe: "tube" } as Record<string, string>)[o.kind.toLowerCase()] ?? o.kind.toLowerCase();
  o.params = unstring(o.params ?? o.parameters ?? o.size ?? o.dimensions);
  delete o.parameters; delete o.size; delete o.dimensions;
  if (o.params && typeof o.params === "object" && !Array.isArray(o.params)) {
    const p: any = {};
    for (const [k, v] of Object.entries(o.params)) p[({ length: o.kind === "slot" ? "length" : o.kind === "box" || o.kind === "wedge" ? "width" : "length", radius: "radius", outer_diameter: "diameter", thickness: o.kind === "torus" ? "thickness" : o.kind === "tube" ? "wall" : "height" } as Record<string, string>)[k] ?? k] = numberish(v);
    // A radius is half a diameter
    if (typeof p.radius === "number" && p.diameter === undefined && ["cylinder", "tube", "sphere", "prism"].includes(o.kind)) { p.diameter = p.radius * 2; delete p.radius; }
    if (o.kind === "prism" && p.sides === undefined) p.sides = 6;
    // "length × width × thickness" for a box means X × Y × Z
    const given = o.params as Record<string, unknown>;
    if ((o.kind === "box" || o.kind === "wedge") && given.length !== undefined && given.width !== undefined && given.depth === undefined) { p.width = numberish(given.length); p.depth = numberish(given.width); }
    o.params = p;
  }
  for (const k of ["position", "rotation"]) { o[k] = unstring(o[k]); if (Array.isArray(o[k])) o[k] = o[k].map(numberish); }
  if (o.hole === "true" || o.hole === "false") o.hole = o.hole === "true";
  o.edge = unstring(o.edge);
  if (o.edge && typeof o.edge === "object" && typeof o.edge.size === "string") o.edge.size = numberish(o.edge.size);
  return o;
}

/**
 * Put right the slips smaller models make all the time, before the call is checked: lists sent as text, numbers
 * sent as text, "parameters" for "params", a radius for a diameter, and a part named where its id was wanted.
 * `idOf` finds a shape or group by name.
 */
export function tidySimpleCall(name: string, input: any, idOf: (name: string) => string | undefined): any {
  input = unstring(input);
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const o: any = { ...input };
  const byName = (v: unknown) => (typeof v === "string" && v ? idOf(v) ?? v : v);
  for (const k of ["shapes", "solids", "holes", "copies", "ids", "held", "loads"]) {
    o[k] = unstring(o[k]);
    if (o[k] && typeof o[k] === "object" && !Array.isArray(o[k])) o[k] = [o[k]]; // one item given bare
  }
  for (const k of ["shapes", "solids", "holes"]) if (Array.isArray(o[k])) o[k] = o[k].map(tidyShape);
  if (name === "build_part" && Array.isArray(o.solids)) {
    // Holes listed among the solids belong with the holes
    const moved = o.solids.filter((x: any) => x?.hole === true);
    if (moved.length) { o.solids = o.solids.filter((x: any) => x?.hole !== true); o.holes = [...(o.holes ?? []), ...moved]; }
  }
  if (name === "add_shapes") o.parent_id = byName(o.parent_id ?? o.group ?? o.group_id ?? o.parent);
  if (name === "update_part" || name === "copy_part") {
    o.id = byName(o.id ?? o.name ?? o.part_id);
    const t = tidyShape({ kind: "", ...o });
    for (const k of ["params", "position", "rotation", "hole", "edge"]) if (t[k] !== undefined) o[k] = t[k];
  }
  if (name === "run_stress_test") o.part_id = byName(o.part_id ?? o.id ?? o.name);
  if (name === "delete_parts" && Array.isArray(o.ids)) o.ids = o.ids.map(byName);
  if (Array.isArray(o.loads)) o.loads = o.loads.map((l: any) => (l && typeof l === "object" ? { ...l, newtons: numberish(l.newtons ?? l.force ?? l.force_n) } : l));
  return o;
}

interface SimpleHost { store: { doc: { nodes: any[] } } }

/**
 * Run one simple-mode tool call: tidy it, check it, then hand it to the real tools. `run` is tools.ts runTool
 * bound to the host. build_part becomes a group plus its shapes.
 */
export async function runSimpleTool(
  host: SimpleHost, run: (name: string, input: any) => Promise<{ content: string; is_error?: boolean; added?: string[] }>, name: string, raw: any,
): Promise<{ content: string; is_error?: boolean; added?: string[] }> {
  const find = (list: any[], nm: string): string | undefined => {
    for (const n of list) {
      if (n.id === nm) return n.id;
      if (typeof n.name === "string" && n.name.toLowerCase() === nm.toLowerCase()) return n.id;
      const inner = n.children ? find(n.children, nm) : undefined;
      if (inner) return inner;
    }
    return undefined;
  };
  const input = tidySimpleCall(name, raw, (nm) => find(host.store.doc.nodes, nm));
  const wrong = checkSimpleCall(name, input);
  if (wrong) return { content: `ERROR: ${wrong}`, is_error: true };
  if (name !== "build_part") return run(name, input);
  const g = await run("add_group", { name: input.name });
  if (g.is_error) return g;
  const gid = JSON.parse(g.content).id as string;
  const added = [gid];
  const out: any = { part_id: gid, name: input.name, shapes: [] as { name: string; id: string }[] };
  for (const [list, hole] of [[input.solids, false], [input.holes ?? [], true]] as const) {
    for (let i = 0; i < list.length; i += 6) {
      const chunk = list.slice(i, i + 6).map((x: any) => ({ ...x, hole }));
      const res = await run("add_shapes", { parent_id: gid, shapes: chunk });
      if (res.is_error) return res;
      const j = JSON.parse(res.content);
      (j.ids as string[]).forEach((id, k) => { out.shapes.push({ name: chunk[k].name ?? chunk[k].kind, id }); added.push(id); });
      if (j.warnings) out.warnings = [...(out.warnings ?? []), ...j.warnings];
    }
  }
  return { content: JSON.stringify(out), added };
}

/**
 * The tools described in words, for models with no tool-call channel (the in-browser model): they answer with
 * the tool's name and its JSON, exactly as the playbook's examples show.
 */
export const TOOLS_AS_TEXT = `HOW TO CALL A TOOL
Write the tool's name, then its JSON, on a line of its own, exactly like the examples above. One tool call per reply, and nothing after it. You will then be shown the tool's answer. When the part is finished and checked, reply in plain words with no tool call.
${TOOLS_SIMPLE.map((t) => `- ${t.name}: ${t.description}`).join("\n")}`;
