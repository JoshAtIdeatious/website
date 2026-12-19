// Checks for the "free or local model" path of Design with AI: node --experimental-strip-types scripts/test-ai.ts
// 1. Messages convert to the OpenAI chat format. 2. Streamed answers (tool calls, plain text, tool calls written
// as text) are read correctly. 3. The simple-mode checks catch bad calls. 4. The playbook's own worked examples
// build cleanly through the real tools and the real CAD kernel.
import fs from "fs";
import opencascade from "replicad-opencascadejs";
import * as r from "replicad";

// The app's store expects a browser: give it the little it touches
const mem = new Map<string, string>();
const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
Object.assign(globalThis, { location: { search: "", origin: "http://test" }, localStorage: storage, sessionStorage: storage, addEventListener: () => {}, document: { addEventListener: () => {}, visibilityState: "visible" }, window: globalThis });

const { toOpenAiMessages, callsFromText, streamTurnOpenAi } = await import("../src/ai/openai.ts");
const { SYSTEM_SIMPLE, TOOLS_SIMPLE, checkSimpleCall, runSimpleTool, tidySimpleCall } = await import("../src/ai/simple.ts");
const { runTool } = await import("../src/ai/tools.ts");
const { Store } = await import("../src/store.ts");
const { buildLocal, placeShape } = await import("../src/kernel/build.ts");
const { auditDesign } = await import("../src/kernel/audit.ts");

let failed = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

// ---- 1. conversion
{
  const msgs = toOpenAiMessages("SYS", [
    { role: "user", content: [{ type: "text", text: "make a plate" }] },
    { role: "assistant", content: [{ type: "text", text: "Plan." }, { type: "tool_use", id: "c1", name: "add_group", input: { name: "Plate" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: '{"id":"g1"}' }] },
  ]);
  check(msgs.length === 4 && msgs[0].role === "system" && msgs[2].tool_calls[0].function.arguments === '{"name":"Plate"}' && msgs[3].role === "tool" && msgs[3].tool_call_id === "c1", "conversation converts to OpenAI chat messages, tool results as tool messages");
}

// ---- 2. reading answers (a stand-in for the model service)
const sse = (events: any[]) => new Response(new ReadableStream({ start(c) { for (const e of events) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)); c.enqueue(new TextEncoder().encode("data: [DONE]\n\n")); c.close(); } }), { headers: { "content-type": "text/event-stream" } });
const serve = (res: () => Response) => { (globalThis as any).fetch = async () => res(); };
const ran: any[] = [];
const handlers = { onText: () => {}, onTool: async (c: any) => { ran.push(c); return { content: "ok" }; } };
const cfg = { baseUrl: "http://localhost:1/v1", model: "m" };
{
  // arguments arrive in pieces, two calls in one answer
  serve(() => sse([
    { choices: [{ delta: { content: "Plan: a plate." } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "a", function: { name: "add_group", arguments: '{"na' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'me":"Plate"}' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 1, id: "b", function: { name: "check_design", arguments: "{}" } }] } }] },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  ]));
  ran.length = 0;
  const out = await streamTurnOpenAi(cfg, "s", TOOLS_SIMPLE, [{ role: "user", content: "x" }], handlers, new AbortController().signal);
  check(out.stop === "tool_use" && ran.length === 2 && ran[0].input.name === "Plate" && ran[1].name === "check_design" && out.results.length === 2, "streamed tool calls are assembled and run in order");
}
{
  serve(() => sse([{ choices: [{ delta: { content: "All done." }, finish_reason: "stop" }] }]));
  ran.length = 0;
  const out = await streamTurnOpenAi(cfg, "s", TOOLS_SIMPLE, [{ role: "user", content: "x" }], handlers, new AbortController().signal);
  check(out.stop === "end_turn" && !ran.length && (out.content[0] as any).text === "All done.", "a plain text answer ends the turn");
}
{
  // a small model writing its tool call as text
  serve(() => sse([{ choices: [{ delta: { content: 'Sure.\n```json\n{"name": "add_group", "arguments": {"name": "Box {1}"}}\n```' }, finish_reason: "stop" }] }]));
  ran.length = 0;
  const out = await streamTurnOpenAi(cfg, "s", TOOLS_SIMPLE, [{ role: "user", content: "x" }], handlers, new AbortController().signal);
  check(out.stop === "tool_use" && ran.length === 1 && ran[0].input.name === "Box {1}", "a tool call written out as text is still picked up");
  const written = callsFromText('Plan: a plate.\nbuild_part {"name": "Plate", "solids": [{"kind": "box", "params": {"width": 6, "depth": 4, "height": 1}}]}\ncheck_design {}', new Set(["build_part", "check_design"]));
  check(written.length === 2 && written[0].name === "build_part" && written[0].input.name === "Plate" && written[1].name === "check_design", "calls written the way the playbook shows them (name then JSON) are picked up");
  const fenced = callsFromText('### JSON Call:\n```json\n{"name": "build_part", "arguments": {"name": "Deck", // the board\n "solids": [{"kind": "box", "params": {"width": 400, "depth": 150, "height": 10},}],}}\n```', new Set(["build_part"]));
  check(fenced.length === 1 && fenced[0].input.solids[0].params.width === 400, "a call with comments and trailing commas inside a code fence is read");
  const cut = callsFromText('build_part {"name": "Board", "solids": [{"kind": "box", "name": "Deck", "params": {"width": 400, "depth": 150, "height": 10}}, {"kind": "cylinder", "name": "Wheel", "params": {"diam', new Set(["build_part"]));
  check(cut.length === 1 && cut[0].input.solids.length === 1 && cut[0].input.solids[0].name === "Deck", "a call cut off part-way keeps the shapes that were complete");
  check(callsFromText('{"name":"not_a_tool","arguments":{}} and {"a":1}', new Set(["add_group"])).length === 0, "text that isn't a known tool call is left alone");
}
{
  serve(() => new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: "z", function: { name: "get_design", arguments: {} } }] }, finish_reason: "tool_calls" }] }), { headers: { "content-type": "application/json" } }));
  ran.length = 0;
  const out = await streamTurnOpenAi(cfg, "s", TOOLS_SIMPLE, [{ role: "user", content: "x" }], handlers, new AbortController().signal);
  check(out.stop === "tool_use" && ran[0]?.name === "get_design", "an answer that isn't streamed is read too");
}
{
  serve(() => new Response(JSON.stringify({ error: { message: "registry.ollama.ai/library/x does not support tools" } }), { status: 400 }));
  let msg = "";
  try { await streamTurnOpenAi(cfg, "s", TOOLS_SIMPLE, [{ role: "user", content: "x" }], handlers, new AbortController().signal); } catch (e) { msg = (e as Error).message; }
  check(/can't use tools/.test(msg), "a model without tool support gets a plain explanation");
}

// ---- 3. simple-mode checks
{
  const box = { kind: "box", params: { width: 10, depth: 10, height: 5 } };
  check(checkSimpleCall("add_shapes", { parent_id: "g", shapes: [box] }) === null, "a correct add_shapes call passes");
  check(/parent_id/.test(checkSimpleCall("add_shapes", { shapes: [box] }) ?? ""), "missing parent_id is explained");
  check(/not a shape you can use/.test(checkSimpleCall("add_shapes", { parent_id: "g", shapes: [{ kind: "loft", params: {} }] }) ?? ""), "an advanced shape is refused with the allowed list");
  check(/Missing or not a number: depth/.test(checkSimpleCall("add_shapes", { parent_id: "g", shapes: [{ kind: "box", params: { width: 10, height: 5 } }] }) ?? ""), "a missing size is named");
  check(/no param called "radius"/.test(checkSimpleCall("add_shapes", { parent_id: "g", shapes: [{ kind: "cylinder", params: { diameter: 5, height: 5, radius: 2 } }] }) ?? ""), "a made-up size name is named");
  check(/at most 6/.test(checkSimpleCall("add_shapes", { parent_id: "g", shapes: Array(7).fill(box) }) ?? ""), "too many shapes at once is refused");
  check(/three numbers/.test(checkSimpleCall("add_shapes", { parent_id: "g", shapes: [{ ...box, position: [0, 0] }] }) ?? ""), "a bad position is explained");
  check(checkSimpleCall("add_shapes", { parent_id: "g", shapes: [{ kind: "cone", params: { bottom: 10, top: 0, height: 5 } }] }) === null, "a cone may come to a point");
}

// ---- 3b. slips that are put right rather than refused
{
  const none = () => undefined;
  const a = tidySimpleCall("build_part", { name: "Plate", solids: "[{'kind': 'box', 'name': 'Plate', 'params': {'width': 60, 'depth': 40, 'height': 5}, 'position': [0, 0, 0]}" }, none);
  check(Array.isArray(a.solids) && a.solids[0].params.width === 60 && checkSimpleCall("build_part", a) === null, "a shape list sent as cut-off, single-quoted text is read");
  const b = tidySimpleCall("build_part", { name: "Spacer", solids: [{ type: "cyl", parameters: { radius: "10", height: "10" } }, { kind: "cylinder", hole: true, params: { diameter: 6, height: 12 }, position: ["0", "0", "-1"] }] }, none);
  check(b.solids.length === 1 && b.solids[0].kind === "cylinder" && b.solids[0].params.diameter === 20 && b.holes.length === 1 && b.holes[0].position[2] === -1 && checkSimpleCall("build_part", b) === null, "type/parameters/radius, numbers as text and a hole among the solids are put right");
  const lw = tidySimpleCall("build_part", { name: "Plate", solids: [{ kind: "box", params: { length: 80, width: 50, thickness: 6 } }] }, none);
  check(lw.solids[0].params.width === 80 && lw.solids[0].params.depth === 50 && lw.solids[0].params.height === 6 && checkSimpleCall("build_part", lw) === null, "length × width × thickness for a box is read as X × Y × Z");
  const c = tidySimpleCall("update_part", { name: "Base", params: { height: "6" } }, (nm) => (nm === "Base" ? "id123" : undefined));
  check(c.id === "id123" && c.params.height === 6, "a shape can be named instead of giving its id");
}

// ---- 4. the playbook's worked examples, through the real tools and kernel
const oc: any = await opencascade({ wasmBinary: fs.readFileSync("node_modules/replicad-opencascadejs/dist/replicad_single.wasm") });
r.setOC(oc);
function headless() {
  mem.clear();
  const store = new Store();
  const errors = new Map<string, string>();
  const boxes = new Map<string, { min: number[]; max: number[] }>();
  const host = {
    store,
    settle: async () => {
      errors.clear(); boxes.clear();
      for (const n of store.doc.nodes) {
        try {
          const s = await buildLocal(n);
          if (!s) continue;
          const placed = placeShape(s, n);
          const [min, max] = placed.boundingBox.bounds;
          boxes.set(n.id, { min, max });
          placed.delete();
        } catch (e) { errors.set(n.id, String((e as Error).message ?? e)); }
      }
    },
    errorFor: (id: string) => errors.get(id),
    worldBox: (ids: string[]) => {
      const bs = ids.map((id) => boxes.get(id)).filter(Boolean) as { min: number[]; max: number[] }[];
      if (!bs.length) return null;
      return { min: [0, 1, 2].map((d) => Math.min(...bs.map((b) => b.min[d]))), max: [0, 1, 2].map((d) => Math.max(...bs.map((b) => b.max[d]))) } as any;
    },
    audit: () => auditDesign(store.doc),
    focus: () => {},
  };
  return host;
}
// Pull the tool calls out of each EXAMPLE block of the playbook, exactly as written
const examples = SYSTEM_SIMPLE.split(/\nEXAMPLE \d+\. /).slice(1);
check(examples.length === 3, "the playbook has three worked examples");
const names = new Set(TOOLS_SIMPLE.map((t) => t.name));
for (const ex of examples) {
  const title = ex.split("\n")[0].replace(/"/g, "");
  const host = headless();
  let fine = true, last = "";
  const body = ex.split("\nSTRESS TESTS.")[0];
  // Each call is a tool name, then JSON running to the next blank line, call or note
  for (const m of body.matchAll(/^(build_part|check_design) (\{[\s\S]*?\})(?=\n(?:build_part|check_design|\(|\n|$)|$)/gm)) {
    const name = m[1];
    if (!names.has(name)) fine = false;
    const out = await runSimpleTool(host as any, (n, i) => runTool(host as any, n, i), name, JSON.parse(m[2]));
    if (out.is_error) { fine = false; console.log("     ", out.content); }
    last = out.content;
  }
  let ok = false, why = "";
  try { const j = JSON.parse(last); ok = j.ok === true; why = [...(j.errors ?? []), ...(j.problems ?? [])].join("; "); } catch { why = last; }
  check(fine && ok, `example builds and passes the design check: ${title}${ok ? "" : " → " + why}`);
}

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("all passed");
