// Runs the design checks on the example models: node scripts/audit.ts [exampleId]
import opencascade from "replicad-opencascadejs";
import * as r from "replicad";
import fs from "fs";
import { EXAMPLES } from "../src/examples.ts";
import { auditDesign } from "../src/kernel/audit.ts";

const oc: any = await opencascade({ wasmBinary: fs.readFileSync("node_modules/replicad-opencascadejs/dist/replicad_single.wasm") });
r.setOC(oc);
const only = process.argv[2];
for (const ex of EXAMPLES) {
  if (only && ex.id !== only) continue;
  const t0 = Date.now();
  const issues = await auditDesign(ex.make());
  console.log(`\n=== ${ex.id} (${((Date.now() - t0) / 1000).toFixed(1)} s): ${issues.length ? issues.length + " issue(s)" : "OK"}`);
  for (const i of issues) console.log("  - " + i);
}
