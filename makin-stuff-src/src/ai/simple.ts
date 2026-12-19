// "Simple mode" for smaller models (local or free hosted ones): a short, strict playbook in place of the long
// brief Claude gets, a cut-down tool list, and checks on every tool call that answer with exactly what to fix.
// The playbook is fixed text shipped with the app, so using it costs nothing.

import type { Tool } from "./claude.ts";
import { STRESS_TOOL, TOOLS } from "./tools.ts";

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
- A part is a GROUP. Solid shapes in a group are joined into one piece. Shapes with "hole": true are cut out of that piece.
- A hole only cuts solids in ITS OWN group. So: make a group, add the solid shapes, then add the holes to the same group.
- "position": [x, y, z] is where the shape's origin goes, measured from the group's origin.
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

THE STEPS. Do them in this order, one tool call at a time.
1. Say the plan in ONE short sentence with the main sizes. Do the arithmetic for every position first.
2. Call add_group with a name. It returns the group's id.
3. Call add_shapes with that id as "parent_id" to add the solid shapes. At most 6 shapes in one call.
4. Call add_shapes again, same "parent_id", to add the holes ("hole": true).
5. Call check_design. If it lists problems, fix them with update_part and check again. Stop after 3 checks.
6. Finish with two sentences: what you made and its main sizes.

RULES THAT PREVENT THE USUAL MISTAKES
- A hole that goes right through must stick out 1 mm past both faces. For a plate 5 thick sitting on z = 0, the hole cylinder has height 7 and position z = -1.
- Shapes that join must touch or overlap. A wall on top of a base 4 thick starts at z = 4, not z = 5.
- Centre things by arithmetic. A box's origin is already at its centre in X and Y, so a centred hole has x = 0, y = 0.
- A hole at the top level cuts nothing. Holes always go in a group.
- Never guess an id. Use the ids the tools return, or call get_design.
- Only use the shapes and parameter names listed above. Numbers only, no units, no formulas.
- Bolt clearance holes: M3 3.4, M4 4.5, M5 5.5, M6 6.6, M8 9. For 3D printing keep walls 2 or thicker.

EXAMPLE 1. "A 60 x 40 plate, 5 thick, with four M4 holes 6 mm in from the corners."
Plan: plate 60 x 40 x 5; holes 4.5 diameter at x = +-24, y = +-14.
add_group {"name": "Plate"}  ->  {"id": "g1"}
add_shapes {"parent_id": "g1", "shapes": [{"kind": "box", "name": "Plate", "params": {"width": 60, "depth": 40, "height": 5}, "position": [0, 0, 0]}]}
add_shapes {"parent_id": "g1", "shapes": [
  {"kind": "cylinder", "name": "Hole 1", "hole": true, "params": {"diameter": 4.5, "height": 7}, "position": [24, 14, -1]},
  {"kind": "cylinder", "name": "Hole 2", "hole": true, "params": {"diameter": 4.5, "height": 7}, "position": [-24, 14, -1]},
  {"kind": "cylinder", "name": "Hole 3", "hole": true, "params": {"diameter": 4.5, "height": 7}, "position": [24, -14, -1]},
  {"kind": "cylinder", "name": "Hole 4", "hole": true, "params": {"diameter": 4.5, "height": 7}, "position": [-24, -14, -1]}]}
check_design {}

EXAMPLE 2. "An L bracket: 50 wide, each leg 40 long, 4 thick."
Plan: base 50 x 40 x 4 flat; upright 50 x 4 x 40 standing on the back edge.
add_group {"name": "L bracket"}  ->  {"id": "g1"}
add_shapes {"parent_id": "g1", "shapes": [
  {"kind": "box", "name": "Base", "params": {"width": 50, "depth": 40, "height": 4}, "position": [0, 0, 0]},
  {"kind": "box", "name": "Upright", "params": {"width": 50, "depth": 4, "height": 40}, "position": [0, 18, 0]}]}
check_design {}
(The upright's centre is at y = 40/2 - 4/2 = 18, so its back face lines up with the base's back edge. It starts at z = 0 so it overlaps the base and joins it.)

EXAMPLE 3. "An open box 80 x 60 x 30 outside, walls and floor 2 thick."
Plan: solid box 80 x 60 x 30; cut a pocket 76 x 56 from z = 2 up through the top.
add_group {"name": "Open box"}  ->  {"id": "g1"}
add_shapes {"parent_id": "g1", "shapes": [{"kind": "box", "name": "Body", "params": {"width": 80, "depth": 60, "height": 30}, "position": [0, 0, 0]}]}
add_shapes {"parent_id": "g1", "shapes": [{"kind": "box", "name": "Pocket", "hole": true, "params": {"width": 76, "depth": 56, "height": 29}, "position": [0, 0, 2]}]}
check_design {}
(The pocket is 29 tall from z = 2, so it ends at z = 31: 1 mm above the top.)

STRESS TESTS. Only when the user asks if a part is strong enough, or asks to test or simulate it.
After check_design passes, call run_stress_test with the group's id, the faces it is held by and the faces that are loaded. Name a face by its side: "top", "bottom", "left" (-X), "right" (+X), "front" (-Y), "back" (+Y). Force is in newtons: kilograms x 9.8.
run_stress_test {"part_id": "g1", "material": "pla", "held": [{"side": "back"}], "loads": [{"side": "top", "newtons": 49, "direction": "down"}]}
Then tell the user the safety factor and every warning it returned. Never say a part is safe: it is an estimate for that force only.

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

export const TOOLS_SIMPLE: Tool[] = [
  { name: "add_group", description: "Start a new part. Returns its id. Add shapes to it with add_shapes and that id as parent_id.", input_schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
  { name: "add_shapes", description: "Add up to 6 shapes to a group. Solids are joined; shapes with hole: true are cut out. Returns the new ids.", input_schema: { type: "object", properties: { parent_id: { type: "string", description: "The group's id" }, shapes: { type: "array", items: simpleShape, minItems: 1, maxItems: 6 } }, required: ["parent_id", "shapes"] } },
  { name: "update_part", description: "Change a shape or group you already made. Give its id and only the fields to change.", input_schema: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, params: simpleShape.properties.params, position: vec3, rotation: vec3, hole: { type: "boolean" }, edge: simpleShape.properties.edge }, required: ["id"] } },
  { name: "copy_part", description: "Copy a shape or group to new positions.", input_schema: { type: "object", properties: { id: { type: "string" }, copies: { type: "array", minItems: 1, items: { type: "object", properties: { position: vec3, rotation: vec3, name: { type: "string" } }, required: ["position"] } } }, required: ["id", "copies"] } },
  { name: "delete_parts", description: pick("delete_parts").description, input_schema: pick("delete_parts").input_schema },
  { name: "get_design", description: "List everything in the design with ids, sizes and positions.", input_schema: { type: "object", properties: {} } },
  STRESS_TOOL,
  { name: "check_design", description: "Build the design and list any problems (parts not touching, holes that cut nothing, build errors). Call it when you think you are done.", input_schema: { type: "object", properties: {} } },
];

const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isVec = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(isNum);

/**
 * Check a simple-mode tool call before it touches the design. Returns null if it's fine, or a message that says
 * exactly what is wrong and how to write it, for the model to read and try again.
 */
export function checkSimpleCall(name: string, input: any): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return `The arguments for ${name} must be a JSON object.`;
  if (name === "add_group") return typeof input.name === "string" && input.name.trim() ? null : 'add_group needs a name, e.g. {"name": "Bracket"}.';
  if (name === "add_shapes") {
    if (typeof input.parent_id !== "string" || !input.parent_id) return 'add_shapes needs "parent_id": the id that add_group returned. Call add_group first if you have no group yet.';
    if (!Array.isArray(input.shapes) || !input.shapes.length) return 'add_shapes needs "shapes": a list with at least one shape.';
    if (input.shapes.length > 6) return `That is ${input.shapes.length} shapes in one call. Send at most 6, then call add_shapes again for the rest.`;
    for (let i = 0; i < input.shapes.length; i++) {
      const s = input.shapes[i], where = `Shape ${i + 1}${typeof s?.name === "string" ? ` ("${s.name}")` : ""}`;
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
  if (name === "delete_parts") return Array.isArray(input.ids) && input.ids.every((x: unknown) => typeof x === "string") ? null : 'delete_parts needs "ids": a list of ids.';
  return null;
}
