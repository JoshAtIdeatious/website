// A model that runs inside the browser on the user's own graphics card (WebGPU), with nothing to install and no
// account: the first use downloads the model once and the browser keeps it. Loaded only when the user picks it.

import { ApiError } from "./claude.ts";
import type { Block, Message, StreamHandlers, Tool } from "./claude.ts";
import { finishTurn, toOpenAiMessages } from "./openai.ts";
import { TOOLS_AS_TEXT } from "./simple.ts";

export interface BrowserModel { id: string; label: string; gb: number; note: string }

/** Sizes are what the browser downloads and keeps. Both were scored with scripts/bench-ai.ts (see the README). */
export const BROWSER_MODELS: BrowserModel[] = [
  { id: "Qwen2.5-Coder-3B-Instruct-q4f16_1-MLC", label: "Small", gb: 2, note: "Works on most recent computers. Good for plates, spacers, simple boxes." },
  { id: "Qwen2.5-Coder-7B-Instruct-q4f16_1-MLC", label: "Better", gb: 5, note: "Needs a strong computer (16 GB of memory or more). Handles brackets and two-part designs more often." },
];

export function browserModelSupported(): boolean {
  return typeof navigator !== "undefined" && "gpu" in navigator;
}

let engine: any = null;
let loaded = "";
let loading: Promise<void> | null = null;

/** Download (first time) and start the model. `onProgress` gets a 0–1 share and a short description. */
export async function loadBrowserModel(id: string, onProgress: (share: number, text: string) => void): Promise<void> {
  if (loaded === id && engine) return;
  if (loading) await loading.catch(() => {});
  if (loaded === id && engine) return;
  if (!browserModelSupported()) throw new ApiError("This browser can't run a model itself (it has no WebGPU). Try a recent Chrome or Edge.", 0, "unsupported");
  loading = (async () => {
    const webllm = await import("@mlc-ai/web-llm");
    if (engine) { await engine.unload().catch(() => {}); engine = null; loaded = ""; }
    engine = await webllm.CreateMLCEngine(id, {
      initProgressCallback: (r: { progress: number; text: string }) => onProgress(r.progress ?? 0, r.text ?? ""),
    }, { context_window_size: 8192 });
    loaded = id;
  })();
  try { await loading; }
  catch (e) {
    engine = null; loaded = "";
    const msg = String((e as Error)?.message ?? e);
    throw new ApiError(/memory|device lost|out of/i.test(msg) ? "This computer ran out of graphics memory for that model. Try the Small one." : `The model couldn't start: ${msg.slice(0, 160)}`, 0, "load");
  }
  finally { loading = null; }
}

export function browserModelReady(id: string): boolean {
  return loaded === id && !!engine;
}

/** One assistant turn. Same contract as claude.ts streamTurn. Tools are described in words (TOOLS_AS_TEXT). */
export async function streamTurnBrowser(
  id: string, system: string, tools: Tool[], messages: Message[], h: StreamHandlers, signal: AbortSignal,
): Promise<{ content: Block[]; results: Block[]; stop: string }> {
  if (!browserModelReady(id)) throw new ApiError("The model isn't loaded yet.", 0, "load");
  // No tool-call channel: earlier tool calls and their answers are replayed as plain text
  const msgs = toOpenAiMessages(`${system}\n\n${TOOLS_AS_TEXT}`, messages).map((m) => {
    if (m.role === "tool") return { role: "user", content: `TOOL ANSWER: ${m.content}` };
    if (m.role === "assistant") return { role: "assistant", content: [m.content ?? "", ...(m.tool_calls ?? []).map((c: any) => `${c.function.name} ${c.function.arguments}`)].filter(Boolean).join("\n") };
    return m;
  });
  // Neighbouring user messages are merged (some chat templates insist on strict turns)
  const merged: any[] = [];
  for (const m of msgs) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role && m.role !== "system") last.content += `\n\n${m.content}`; else merged.push({ ...m });
  }
  let text = "", chars = 0, finish = "";
  h.onProgress?.({ phase: "thinking", chars });
  const stop = () => { engine?.interruptGenerate?.(); };
  signal.addEventListener("abort", stop);
  try {
    const stream = await engine.chat.completions.create({ messages: merged, stream: true, temperature: 0.2, max_tokens: 1500 });
    for await (const chunk of stream) {
      if (signal.aborted) throw new DOMException("Stopped", "AbortError");
      const d = chunk?.choices?.[0]?.delta?.content;
      if (typeof d === "string" && d) { text += d; chars += d.length; h.onText(d); h.onProgress?.({ phase: "writing", chars }); }
      if (chunk?.choices?.[0]?.finish_reason) finish = chunk.choices[0].finish_reason;
    }
  } catch (e) {
    if (signal.aborted) throw e;
    throw new ApiError(`The model stopped: ${String((e as Error)?.message ?? e).slice(0, 160)}`, 0, "generate");
  } finally {
    signal.removeEventListener("abort", stop);
  }
  return finishTurn(text, [], tools, h, finish);
}
