// How long the CAD kernel takes to add one more hole to a detailed part: node --experimental-strip-types scripts/bench-kernel.ts [exampleId]
import opencascade from "replicad-opencascadejs";
import * as r from "replicad";
import fs from "fs";
import { EXAMPLES } from "../src/examples.ts";
import { buildLocal } from "../src/kernel/build.ts";
import type { SceneNode } from "../src/model.ts";

const oc: any = await opencascade({ wasmBinary: fs.readFileSync("node_modules/replicad-opencascadejs/dist/replicad_single.wasm") });
r.setOC(oc);
const ex = EXAMPLES.find((e) => e.id.includes(process.argv[2] ?? "flange"))!;
const part = ex.make().nodes.find((n) => n.kind === "group")!;
const hole = (x: number): SceneNode => ({ ...structuredClone(part.children!.find((c) => c.hole)!), id: "new" + x, kind: "box", params: { width: 10, depth: 10, height: 200 }, position: [x, 0, -50], rotation: [0, 0, 0], edge: { type: "none", size: 0, which: "all" } } as SceneNode);
const time = async (label: string, extra: SceneNode[]) => {
  const t = Date.now();
  const s = await buildLocal({ ...part, children: [...part.children!, ...extra] });
  console.log(`${label}: ${Date.now() - t} ms${s ? "" : " (nothing built)"}`);
};
console.log(`${ex.id}: ${part.children!.length} features`);
await time("first build", []);
await time("drop a hole block on it", [hole(60)]);
await time("move that hole", [hole(62)]);
await time("drop a second hole", [hole(62), hole(-60)]);
