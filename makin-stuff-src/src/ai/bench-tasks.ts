// The fixed set of requests used to score a model on Design with AI's simple mode, and the scoring itself.
// Shared by scripts/bench-ai.ts (model services, from Node) and the in-page runner for the in-browser model.

export interface Task { level: 1 | 2 | 3; ask: string; size?: [number, number, number]; holes?: number; shapes?: number }
// size = the overall box the result should have (any orientation in X/Y), within 3%
export const TASKS: Task[] = [
  { level: 1, ask: "A plate 60 mm by 40 mm and 5 mm thick.", size: [60, 40, 5] },
  { level: 1, ask: "A round spacer: 20 mm outside diameter, 10 mm tall, with a 6 mm hole through the middle.", size: [20, 20, 10], holes: 1 },
  { level: 1, ask: "A plate 80 by 50 mm, 6 mm thick, with four M5 bolt holes, each 8 mm in from the corners.", size: [80, 50, 6], holes: 4 },
  { level: 2, ask: "An L-shaped bracket 50 mm wide. Each leg is 40 mm long and 4 mm thick. Put one M5 hole in the middle of each leg.", size: [50, 40, 40], holes: 2 },
  { level: 2, ask: "An open-topped box, 80 by 60 mm and 30 mm tall on the outside, with walls and floor 2 mm thick.", size: [80, 60, 30], holes: 1 },
  { level: 2, ask: "A hexagonal nut blank: 13 mm across the corners, 6.5 mm thick, with an 8 mm hole through it.", size: [13, 11.26, 6.5], holes: 1 }, // a hexagon 13 across corners is 11.26 across flats
  { level: 2, ask: "A desk cable tidy: a block 100 mm long, 20 mm deep and 15 mm tall with five 8 mm wide slots cut down from the top, evenly spaced along its length, each 10 mm deep.", size: [100, 20, 15], holes: 5 },
  { level: 3, ask: "A phone stand for a phone 75 mm wide and 10 mm thick: a base, a back rest leaning back about 20 degrees, and a lip at the front to stop the phone sliding off.", shapes: 3 },
  { level: 3, ask: "A shelf bracket: a 100 mm vertical leg and a 100 mm horizontal leg, both 30 mm wide and 5 mm thick, with a triangular gusset between them and two M5 screw holes in each leg.", holes: 4, shapes: 7 },
  { level: 3, ask: "A small box 60 by 40 by 25 mm with 2 mm walls and a separate lid that sits on top with a lip that fits inside the box.", shapes: 4 },
];


/** Judge what a model left in the design. `final` is check_design's answer; `nodes` the design's top-level nodes. */
export function scoreTask(task: Task, final: any, nodes: any[], failure = ""): { good: boolean; why: string } {
  const countHoles = (list: any[]): number => list.reduce((s, n) => s + (n.hole && n.visible ? 1 : 0) + (n.children ? countHoles(n.children) : 0), 0);
  const countShapes = (list: any[]): number => list.reduce((n, x) => n + (x.kind !== "group" ? 1 : 0) + (x.children ? countShapes(x.children) : 0), 0);
  const holes = countHoles(nodes), shapes = countShapes(nodes);
  const b = final.overallBox;
  const dims = b ? [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]] : null;
  const near = (a: number, c: number) => Math.abs(a - c) <= Math.max(0.3, 0.03 * c);
  const sizeOk = !task.size || (!!dims && near(dims[2], task.size[2]) && ((near(dims[0], task.size[0]) && near(dims[1], task.size[1])) || (near(dims[0], task.size[1]) && near(dims[1], task.size[0]))));
  const holesOk = task.holes === undefined || holes === task.holes;
  const shapesOk = task.shapes === undefined || shapes >= task.shapes; // hard requests have no single right size: at least this many shapes
  const built = nodes.some((n) => !n.hole) && !!dims;
  const good = built && final.ok && sizeOk && holesOk && shapesOk && !failure;
  const why = !built ? "nothing built" : [failure && `stopped: ${failure}`, !final.ok && `check: ${[...(final.errors ?? []), ...(final.problems ?? [])].slice(0, 2).join("; ").slice(0, 140)}`, !sizeOk && `size ${dims!.map((v) => +v.toFixed(1)).join(" × ")} (wanted ${task.size!.join(" × ")})`, !holesOk && `${holes} holes (wanted ${task.holes})`, !shapesOk && `only ${shapes} shapes (a real answer needs at least ${task.shapes})`].filter(Boolean).join(" | ");
  return { good, why };
}
