// Development only: score the in-browser model on the same ten requests as scripts/bench-ai.ts, in the real app.
// From the browser console on the dev server:  await forgeBench("Qwen2.5-Coder-3B-Instruct-q4f16_1-MLC")
// It clears the open design before each request.

import type { Message } from "./claude.ts";
import { loadBrowserModel, streamTurnBrowser } from "./browser-model.ts";
import { SYSTEM_SIMPLE, TOOLS_SIMPLE, runSimpleTool } from "./simple.ts";
import { designSummary, runTool } from "./tools.ts";
import type { ToolHost } from "./tools.ts";
import { TASKS, scoreTask } from "./bench-tasks.ts";

export async function benchBrowserModel(host: ToolHost, model: string, only = TASKS.length, repeats = 1, system = SYSTEM_SIMPLE): Promise<string> {
  await loadBrowserModel(model, () => {});
  const lines: string[] = [];
  let passed = 0, total = 0;
  for (const task of TASKS.slice(0, only)) {
    for (let rep = 0; rep < repeats; rep++) {
      host.store.commit((d) => { d.nodes = []; });
      const messages: Message[] = [{ role: "user", content: [{ type: "text", text: `<current_design>\n${designSummary(host)}\n</current_design>` }, { type: "text", text: task.ask }] }];
      const t0 = performance.now();
      let calls = 0, errors = 0, changed = false, autoChecks = 0, failure = "", checkedOk = false;
      try {
        for (let turn = 0; turn < 16; turn++) {
          (window as any).forgeBenchNow = `request ${TASKS.indexOf(task) + 1}, run ${rep + 1}, step ${turn + 1}, ${Math.round((performance.now() - t0) / 1000)} s`;
          const out = await streamTurnBrowser(model, system, TOOLS_SIMPLE, messages, {
            onText: () => {},
            onTool: async (c) => {
              calls++;
              if (c.name === "check_design") changed = false; else if (c.name !== "get_design") changed = true;
              const res = await runSimpleTool(host, (n, i) => runTool(host, n, i), c.name, c.input).catch((e) => ({ content: String(e?.message ?? e), is_error: true }));
              if (res.is_error) errors++;
              if (c.name === "check_design") { try { checkedOk = JSON.parse(res.content).ok === true; } catch { checkedOk = false; } } else if (c.name !== "get_design") checkedOk = false;
              return res;
            },
          }, AbortSignal.timeout(600_000));
          messages.push({ role: "assistant", content: out.content });
          if (out.stop === "tool_use" && out.results.length) { messages.push({ role: "user", content: out.results }); if (checkedOk || turn >= 11) break; continue; }
          if (changed && autoChecks < 2) {
            autoChecks++; changed = false;
            const chk = await runTool(host, "check_design", {});
            let ok = false;
            try { ok = JSON.parse(chk.content).ok === true; } catch { /* not JSON */ }
            if (ok) break;
            messages.push({ role: "user", content: [{ type: "text", text: `Automatic check of what you built:\n${chk.content}\nFix each problem with update_part (or delete_parts and build_part), then call check_design. If a problem is intended, say so in one sentence and stop.` }] });
            continue;
          }
          break;
        }
      } catch (e) { failure = String((e as Error)?.message ?? e).slice(0, 120); }
      const final = JSON.parse((await runTool(host, "check_design", {})).content);
      const { good, why } = scoreTask(task, final, host.store.doc.nodes, failure);
      total++; if (good) passed++;
      lines.push(`${good ? "PASS" : "FAIL"}  L${task.level}  ${String(Math.round((performance.now() - t0) / 1000)).padStart(4)} s  ${calls} calls, ${errors} errors  ${task.ask.slice(0, 50)}${why ? `\n        ${why}` : ""}`);
      (window as any).forgeBenchLog = lines.join("\n");
    }
  }
  lines.push(`\n${model}: ${passed} of ${total} passed`);
  (window as any).forgeBenchLog = lines.join("\n");
  return lines.join("\n");
}
