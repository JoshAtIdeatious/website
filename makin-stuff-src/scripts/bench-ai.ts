// How well does a model build parts through Design with AI's simple mode? Runs a fixed set of requests, easy to
// hard, through the real tools and CAD kernel with no browser, and scores each result.
//
//   A model service (Ollama, LM Studio, OpenRouter, Groq…):
//     AI_BASE=http://localhost:11434/v1 AI_MODEL=qwen2.5-coder:14b [AI_KEY=…] node --experimental-strip-types scripts/bench-ai.ts
//   The Mac's built-in on-device model (macOS 26 or later; build the bridge first):
//     swiftc -O scripts/apple-model/main.swift -o /tmp/apple-ask
//     APPLE_ASK=/tmp/apple-ask node --experimental-strip-types scripts/bench-ai.ts
//   Add a number to run only the first N requests.
import fs from "fs";
import { spawnSync } from "child_process";
import opencascade from "replicad-opencascadejs";
import * as r from "replicad";

const mem = new Map<string, string>();
const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
Object.assign(globalThis, { location: { search: "", origin: "http://test" }, localStorage: storage, sessionStorage: storage, addEventListener: () => {}, document: { addEventListener: () => {}, visibilityState: "visible" }, window: globalThis });

const { streamTurnOpenAi, toOpenAiMessages } = await import("../src/ai/openai.ts");
const { SYSTEM_SIMPLE, TOOLS_SIMPLE, runSimpleTool } = await import("../src/ai/simple.ts");
const { runTool, designSummary } = await import("../src/ai/tools.ts");
const { Store } = await import("../src/store.ts");
const { buildLocal, placeShape } = await import("../src/kernel/build.ts");
const { auditDesign } = await import("../src/kernel/audit.ts");
const { TASKS, scoreTask } = await import("../src/ai/bench-tasks.ts");
type Message = import("../src/ai/claude.ts").Message;

const oc: any = await opencascade({ wasmBinary: fs.readFileSync("node_modules/replicad-opencascadejs/dist/replicad_single.wasm") });
r.setOC(oc);

function headless() {
  mem.clear();
  const store = new Store();
  const errors = new Map<string, string>();
  const boxes = new Map<string, { min: number[]; max: number[] }>();
  return {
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
}

// The Mac's built-in model has no tool-call channel: the tools are described in words, it answers with one JSON
// tool call as text, and the conversation is replayed to it each turn.
const APPLE = process.env.APPLE_ASK;
if (APPLE) {
  const toolText = "TOOLS. To use a tool, reply with ONLY one JSON object and nothing else, like {\"name\": \"add_group\", \"arguments\": {\"name\": \"Plate\"}}. One tool per reply. When you are finished, reply in plain words with no JSON.\n"
    + TOOLS_SIMPLE.map((t) => `- ${t.name}: ${t.description}`).join("\n");
  (globalThis as any).fetch = async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    const msgs: any[] = body.messages;
    const lines: string[] = [];
    for (const m of msgs.slice(1)) {
      if (m.role === "user") lines.push(`USER: ${m.content}`);
      else if (m.role === "tool") lines.push(`TOOL RESULT: ${m.content}`);
      else lines.push(`YOU: ${m.tool_calls?.length ? m.tool_calls.map((c: any) => JSON.stringify({ name: c.function.name, arguments: JSON.parse(c.function.arguments) })).join("\n") : m.content ?? ""}`);
    }
    const out = spawnSync(APPLE, [], { input: JSON.stringify({ system: `${msgs[0].content}\n\n${toolText}`, prompt: `${lines.join("\n")}\n\nYour next reply:` }), encoding: "utf8", timeout: 180_000 });
    if (out.status !== 0) return new Response(JSON.stringify({ error: { message: (out.stderr || "the built-in model failed").slice(0, 400) } }), { status: 500 });
    return new Response(JSON.stringify({ choices: [{ message: { content: out.stdout.trim() }, finish_reason: "stop" }] }), { headers: { "content-type": "application/json" } });
  };
}
const cfg = { baseUrl: APPLE ? "http://apple.invalid/v1" : process.env.AI_BASE ?? "http://localhost:11434/v1", model: APPLE ? "Apple on-device model" : process.env.AI_MODEL ?? "", key: process.env.AI_KEY };
if (!APPLE && !cfg.model) { console.error("Set AI_MODEL (and AI_BASE), or APPLE_ASK. See the top of this file."); process.exit(2); }

const only = Number(process.argv[2]) || TASKS.length;
console.log(`Model: ${cfg.model}\n`);
const rows: string[] = [];
let passed = 0;
for (const task of TASKS.slice(0, only)) {
  const host = headless();
  const messages: Message[] = [{ role: "user", content: [{ type: "text", text: `<current_design>\n${designSummary(host as any)}\n</current_design>` }, { type: "text", text: task.ask }] }];
  const t0 = Date.now();
  let calls = 0, refused = 0, toolErrors = 0, turns = 0, changed = false, autoChecks = 0, failure = "", checkedOk = false;
  try {
    for (; turns < 16; turns++) {
      const out = await streamTurnOpenAi(cfg, SYSTEM_SIMPLE, TOOLS_SIMPLE, messages, {
        onText: () => {},
        onTool: async (c) => {
          calls++;
          if (process.env.AI_DEBUG) console.log("   ·", c.name, JSON.stringify(c.input).slice(0, 300));
          if (c.name === "check_design") changed = false; else if (c.name !== "get_design") changed = true;
          const res = await runSimpleTool(host as any, (n, i) => runTool(host as any, n, i), c.name, c.input).catch((e) => ({ content: String(e?.message ?? e), is_error: true }));
          if (res.is_error) { if (res.content.startsWith("ERROR:")) refused++; else toolErrors++; if (process.env.AI_DEBUG) console.log("     ✗", res.content.slice(0, 220)); }
          if (c.name === "check_design") { try { checkedOk = JSON.parse(res.content).ok === true; } catch { checkedOk = false; } } else if (c.name !== "get_design") checkedOk = false;
          return res;
        },
      }, AbortSignal.timeout(600_000));
      messages.push({ role: "assistant", content: out.content });
      if (out.stop === "tool_use" && out.results.length) { messages.push({ role: "user", content: out.results }); if (checkedOk || turns >= 11) break; continue; }
      if (changed && autoChecks < 2) {
        autoChecks++; changed = false;
        const chk = await runTool(host as any, "check_design", {});
        let ok = false;
        try { ok = JSON.parse(chk.content).ok === true; } catch { /* not JSON */ }
        if (ok) break;
        messages.push({ role: "user", content: [{ type: "text", text: `Automatic check of what you built:\n${chk.content}\nFix each problem with update_part (or delete_parts and add_shapes), then call check_design. If a problem is intended, say so in one sentence and stop.` }] });
        continue;
      }
      break;
    }
  } catch (e) { failure = String((e as Error).message ?? e).slice(0, 120); }
  void toOpenAiMessages;
  // Score what is actually in the design
  const final = JSON.parse((await runTool(host as any, "check_design", {})).content);
  const { good, why } = scoreTask(task, final, host.store.doc.nodes, failure);
  if (good) passed++;
  const line = `${good ? "PASS" : "FAIL"}  L${task.level}  ${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s  ${String(calls).padStart(2)} calls, ${refused} refused, ${toolErrors} tool errors  ${task.ask.slice(0, 58)}${why ? `\n        ${why}` : ""}`;
  console.log(line);
  rows.push(line);
}
console.log(`\n${cfg.model}: ${passed} of ${Math.min(only, TASKS.length)} passed`);
